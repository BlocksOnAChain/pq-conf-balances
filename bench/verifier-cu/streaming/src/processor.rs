//! Instructions.
//!
//! ```text
//! 0 Init       accounts: 0 authority (s) | 1 session (w, owned by this program, fresh)
//!              data: refund [32] | kind u8 | chunk_size u32 | first_len u32 | short_idx u16 | proof_len u32 | proof_hash [32]
//!                    | nb u8 | nr u8 | qpf u8 | table [u32; 2nb+2nr+3] | n_pubs u16 | pubs [u32; n_pubs]
//!                    | chunk 0 bytes [first_len]   (first_len = 0: no data in Init, uniform grid)
//! 4 InitTail   as Init, with `tail_len u32` after short_idx (D-071): the grid ends with a tail
//!              chunk [proof_len - tail_len, proof_len) at the last index, besides the short chunk.
//!              The client lands it with a WriteStep in Init's transaction, so the units that need
//!              the tail section (T) can run there.
//! 1 WriteStep  accounts: 0 authority (s) | 1 session (w)
//!              data: offset u32 | max_units u8 | cu_budget u32 | chunk bytes (empty = step only)
//! 2 Close      accounts: 0 authority or refund (s) | 1 session (w) | 2 refund (w)
//!              all lamports go to the session's refund address
//! 3 Consume    accounts: 0 authority (s) | 1 session (w) | 2 refund (w)
//!              data: kind u8 | n_pubs u16 | pubs [u32; n]  -- requires Verified and the same
//!              statement, then closes the session (one use); the lamports go to refund.
//! ```
//!
//! Refund (D-050): the funding wallet, fixed at Init. It may Close (cancel the session and take
//! back its rent) and nothing else: WriteStep and Consume still require the authority. Whoever
//! signs a Close or Consume, the lamports go only to the recorded refund address, so a session
//! key that is lost (page closed) never strands the rent.
//!
//! The session account is created by the client (SystemProgram.createAccount, owner = this
//! program, space = DATA_OFF + proof_len), as for the pqcb ProofBuffer (D-012).

use alloc::vec::Vec;

use solana_program::account_info::AccountInfo;
use solana_program::entrypoint::ProgramResult;
use solana_program::msg;
use solana_program::program_error::ProgramError;
use solana_program::pubkey::Pubkey;

use crate::config::{make, Cfg, Challenge, Val};
use crate::sections::{self, Layout};
use crate::state::*;
use crate::units::{self, code, Reject, TOut};

pub const IX_INIT: u8 = 0;
pub const IX_WRITE_STEP: u8 = 1;
pub const IX_CLOSE: u8 = 2;
pub const IX_CONSUME: u8 = 3;
/// D-071: Init with a tail chunk.
pub const IX_INIT_TAIL: u8 = 4;

/// Instruction errors (not proof rejections; those set status Rejected).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SvError {
    BadInstruction = 1,
    BadAccount = 2,
    Unauthorized = 3,
    NotOpen = 4,
    ChunkAlreadyWritten = 5,
    BadChunk = 6,
    NotVerified = 7,
    StatementMismatch = 8,
    AlreadyInitialized = 9,
    /// D-050: the refund account passed to Close or Consume is not the session's refund address.
    WrongRefund = 10,
}

impl From<SvError> for ProgramError {
    fn from(e: SvError) -> Self {
        ProgramError::Custom(0x5600 + e as u32)
    }
}

// ---------------------------------------------------------------------------------------------
// CU bounds per unit, used to decide how many ready units fit in one transaction. The program
// cannot read its remaining CU on devnet (remaining_compute_units_syscall_enabled is inactive,
// bench/verifier-cu/exp-results/devnet-features.json), so the bounds are static upper bounds
// fitted to measurements (bench/verifier-cu/exp-results/streaming-*.json). A bound that is too
// low can only make a transaction run out of CU and fail atomically (no state change).
// Bounds = max over 5 proofs in exp-results/streaming-units.json (unit alone in a transaction,
// including the entrypoint, config construction and account access), plus about 6 %.
pub struct Costs {
    pub t: u64,
    /// Unit Z (periodic columns at zeta, D-038).
    pub z: u64,
    pub c: u64,
    /// Per input batch. Stage 3c.2 P2 (D-076): 0 = trace + randomisation polynomial (one tree),
    /// 1 = quotient chunks (before: 0 = randomisation, 1 = trace, 2 = quotient).
    /// R = reduced-opening terms from the opened rows, M = Merkle multi-opening check.
    pub r: [u64; MAX_NB],
    pub m: [u64; MAX_NB],
    /// Per fold unit, plus per query in it.
    pub f_base: u64,
    pub f_per_query: u64,
    pub p: [u64; MAX_NR],
    pub h: u64,
}

/// Indexed by kind (0 transfer, 1 apply, 2 withdraw). Each bound is the measured maximum over 5
/// proofs per kind plus 6 %, rounded up to 5,000 CU (SBPF v3, LiteSVM, each unit alone in one
/// transaction: `pqcb-stream-harness units 5`). F units: `f_base + f_per_query * n`, with
/// f_per_query = (bound(6-query unit) - bound(4-query unit)) / 2 rounded up to 5,000 and f_base the
/// smallest value covering both bounds. Unused trailing entries repeat a used bound.
/// `sdk/src/verifier-params.ts` is generated from these values (tests/sdk_params.rs, D-040).
/// Stage 3b.1 refit (P3, D-067): degree-4 AIR, 8 quotient chunks, +16 trace columns. The trace
/// batch units (R1, M1) grew past the D-038/D-039 bounds, the rest shrank; logs in
/// bench/stage3b/3b.1/units-*.json.
/// Stage 3b.5 refit (final 3b parameters, C2/C1 verifier): max over 20 proofs per kind, each run at
/// qpf 6, 4, 8 and 16 (the SDK's QPF_CHOICES), plus 6 %, rounded up to 5,000. F units: bound per
/// query count n (2, 4, 6, 8, 14 measured); f_per_query = (bound(n max) - bound(n min)) / (n max -
/// n min) rounded up to 5,000, f_base the smallest value covering every n. No bound went up; logs
/// in bench/stage3b/3b.5/units-q{qpf}-{kind}.json, summary in bench/results.json stage3b."3b.5".
/// Stage 3c.2 (P2, D-076): the input batches are now 0 = trace + R (one tree) and 1 = quotient.
/// r[0]/m[0] refit to the trace+R units (max over 10 proofs per kind at qpf 6, plus 6 %, rounded up
/// to 5,000; R and M units do not depend on qpf); r[1]/m[1] (and the unused trailing entries) keep
/// the 3b.5 quotient bounds, which still cover the measured quotient units. Other bounds unchanged
/// (every unit measured under them). Logs in bench/stage3c/3c.2/units-q6-{kind}.json.
/// Stage 3c.3 final refit (P1 + P2, D-077): the 3b.5 rule again, max over 20 proofs per kind, each
/// run at qpf 6, 4, 8 and 16, plus 6 %, rounded up to 5,000 (F units as in 3b.5). No bound went up;
/// the quotient Merkle units M[1] dropped most (one salt per leaf). Logs in
/// bench/stage3c/3c.3/units-q{qpf}-{kind}.json, summary in bench/results.json stage3c."3c.3".
pub const COSTS: [Costs; 3] = [
    Costs {
        t: 670_000,
        z: 345_000,
        c: 560_000,
        r: [590_000, 365_000, 365_000, 365_000],
        m: [295_000, 315_000, 315_000, 315_000],
        f_base: 60_000,
        f_per_query: 45_000,
        p: [235_000, 200_000, 235_000, 235_000, 235_000, 235_000, 235_000, 235_000],
        h: 30_000,
    },
    Costs {
        t: 680_000,
        z: 595_000,
        c: 780_000,
        r: [595_000, 365_000, 365_000, 365_000],
        m: [305_000, 325_000, 325_000, 325_000],
        f_base: 65_000,
        f_per_query: 55_000,
        p: [245_000, 215_000, 245_000, 245_000, 245_000, 245_000, 245_000, 245_000],
        h: 30_000,
    },
    Costs {
        t: 625_000,
        z: 275_000,
        c: 440_000,
        r: [490_000, 355_000, 355_000, 355_000],
        m: [275_000, 305_000, 305_000, 305_000],
        f_base: 45_000,
        f_per_query: 35_000,
        p: [225_000, 225_000, 225_000, 225_000, 225_000, 225_000, 225_000, 225_000],
        h: 25_000,
    },
];

pub fn circuit_kind(kind: u8) -> Option<pqcb_circuits::Kind> {
    match kind {
        KIND_TRANSFER => Some(pqcb_circuits::Kind::Transfer),
        KIND_APPLY => Some(pqcb_circuits::Kind::Apply),
        KIND_WITHDRAW => Some(pqcb_circuits::Kind::Withdraw),
        _ => None,
    }
}

/// The verifier configuration of `kind`: the kind's own parameters (`params_for`, D-068) and
/// transcript domain.
pub fn cfg_for(kind: u8) -> Cfg {
    let k = circuit_kind(kind).expect("valid kind");
    make(&pqcb_circuits::params::params_for(k), &pqcb_circuits::config::domain(k))
}

/// Withdraw configuration (kept for the step-1 tests).
pub fn cfg() -> Cfg {
    cfg_for(KIND_WITHDRAW)
}

/// The session kind's AIR. C1 (D-069): built at most once per WriteStep, on the first unit
/// that needs it (T, Z or C), and shared by the later units of the same step, instead of once
/// per unit. The AIR is a pure function of the kind (`Machine::new` over constants) and the
/// units only borrow it, so sharing it changes no value.
pub enum KindAir {
    Transfer(pqcb_circuits::transfer::TransferAir),
    Apply(pqcb_circuits::apply::ApplyAir),
    Withdraw(pqcb_circuits::withdraw::WithdrawAir),
}

impl KindAir {
    /// Like the per-unit construction before C1: kinds other than transfer and apply (which
    /// never pass Init) map to withdraw.
    pub fn of(kind: u8) -> Self {
        match kind {
            KIND_TRANSFER => KindAir::Transfer(Default::default()),
            KIND_APPLY => KindAir::Apply(Default::default()),
            _ => KindAir::Withdraw(Default::default()),
        }
    }
}

/// Run `$body` with `$air` bound to the session kind's AIR, built into `$cache` if not yet.
macro_rules! with_air {
    ($cache:expr, $kind:expr, $air:ident, $body:expr) => {
        match $cache.get_or_insert_with(|| KindAir::of($kind)) {
            KindAir::Transfer($air) => $body,
            KindAir::Apply($air) => $body,
            KindAir::Withdraw($air) => $body,
        }
    };
}

fn layout(h: &[u8]) -> Layout {
    Layout { nb: h[O_NB] as usize, nr: h[O_NR] as usize }
}

/// FRI queries of `kind` (its own parameters, D-068). Kinds other than 0..=2 never pass Init;
/// like `cost`, they map to withdraw.
pub fn nq_of(kind: u8) -> usize {
    let k = circuit_kind(kind.min(KIND_WITHDRAW)).expect("valid kind");
    pqcb_circuits::params::params_for(k).num_queries()
}

fn nq(h: &[u8]) -> usize {
    nq_of(h[O_KIND])
}

fn nf(h: &[u8]) -> usize {
    let qpf = h[O_QPF] as usize;
    nq(h).div_ceil(qpf)
}

fn section<'a>(h: &[u8], data: &'a [u8], i: usize) -> &'a [u8] {
    &data[table(h, i)..table(h, i + 1)]
}

fn section_landed(h: &[u8], i: usize) -> bool {
    let g = Grid::of(h);
    let (a, b) = (table(h, i), table(h, i + 1));
    (g.chunk_of(a)..=g.chunk_of(b - 1)).all(|c| chunk_set(h, c))
}

fn all_chunks(h: &[u8]) -> bool {
    (0..rd_u16(h, O_NCHUNKS) as usize).all(|c| chunk_set(h, c))
}

/// Every unit the session needs, in the order the scheduler tries them.
pub fn required_units(h: &[u8]) -> Vec<u32> {
    let l = layout(h);
    let mut v = alloc::vec![U_T, U_Z];
    v.extend((0..l.nb as u32).map(|b| U_R0 + b));
    v.extend((0..l.nb as u32).map(|b| U_M0 + b));
    v.push(U_C);
    v.extend((0..nf(h) as u32).map(|k| U_F0 + k));
    v.extend((0..l.nr as u32).map(|r| U_P0 + r));
    v.push(U_H);
    v
}

fn all_done(h: &[u8], us: &[u32]) -> bool {
    us.iter().all(|&u| unit_done(h, u))
}

/// Whether unit `u`'s inputs (sections and prerequisite units) are present.
pub fn ready(h: &[u8], u: u32) -> bool {
    let l = layout(h);
    let rs: Vec<u32> = (0..l.nb as u32).map(|b| U_R0 + b).collect();
    let fs: Vec<u32> = (0..nf(h) as u32).map(|k| U_F0 + k).collect();
    match u {
        U_T => section_landed(h, l.head()) && section_landed(h, l.tail()),
        U_Z => unit_done(h, U_T),
        U_C => unit_done(h, U_T) && unit_done(h, U_Z),
        U_H => all_chunks(h),
        _ if (U_R0..U_R0 + l.nb as u32).contains(&u) => {
            unit_done(h, U_T) && section_landed(h, l.rows((u - U_R0) as usize))
        }
        _ if (U_M0..U_M0 + l.nb as u32).contains(&u) => {
            let b = (u - U_M0) as usize;
            unit_done(h, U_R0 + b as u32) && section_landed(h, l.iprf(b))
        }
        _ if (U_F0..U_F0 + nf(h) as u32).contains(&u) => {
            unit_done(h, U_T) && all_done(h, &rs) && (0..l.nr).all(|r| section_landed(h, l.sib(r)))
        }
        _ if (U_P0..U_P0 + l.nr as u32).contains(&u) => {
            all_done(h, &fs) && section_landed(h, l.cprf((u - U_P0) as usize))
        }
        _ => false,
    }
}

/// Static CU bound of unit `u` (see the constants above).
pub fn cost(h: &[u8], u: u32) -> u64 {
    let k = &COSTS[(h[O_KIND] as usize).min(2)];
    match u {
        U_T => k.t,
        U_Z => k.z,
        U_C => k.c,
        U_H => k.h,
        _ if (U_R0..U_R0 + MAX_NB as u32).contains(&u) => k.r[(u - U_R0) as usize],
        _ if (U_M0..U_M0 + MAX_NB as u32).contains(&u) => k.m[(u - U_M0) as usize],
        _ if (U_F0..U_F0 + MAX_NF as u32).contains(&u) => {
            let f = (u - U_F0) as usize;
            let qpf = h[O_QPF] as usize;
            let nqk = (nq(h).min((f + 1) * qpf)).saturating_sub(f * qpf);
            k.f_base + k.f_per_query * nqk as u64
        }
        _ if (U_P0..U_P0 + MAX_NR as u32).contains(&u) => k.p[(u - U_P0) as usize],
        _ => u64::MAX,
    }
}

fn load_tout(h: &[u8]) -> TOut {
    let n = rd_u32(h, O_TOUT_LEN) as usize;
    // C2 (D-069): hand-written decoder, same result as `postcard::from_bytes` (the bytes are
    // the program's own T/Z output; a failure is a program bug, as before).
    crate::wire::tout(&h[O_TOUT..O_TOUT + n]).expect("T wrote it")
}

/// Run unit `u` (inputs ready). Ok(Err(reject)) = the proof failed a check. `air_cache` holds
/// the session kind's AIR across the units of one step (C1).
pub fn run_unit(cfg: &Cfg, air_cache: &mut Option<KindAir>, h: &mut [u8], data: &[u8], u: u32) -> Result<(), Reject> {
    let l = layout(h);
    let nqv = nq(h);
    match u {
        U_T => {
            let head = sections::parse_head(section(h, data, l.head()), l.nb).ok_or(Reject(code::DECODE_HEAD))?;
            let tail = sections::parse_tail(section(h, data, l.tail())).ok_or(Reject(code::DECODE_TAIL))?;
            let t = with_air!(air_cache, h[O_KIND], air, units::unit_t(cfg, air, &head, &tail, &pubs(h), l.nb, l.nr))?;
            if t.indices.len() > MAX_NQ || t.heights_desc.len() > MAX_H {
                return Err(Reject(code::FRI_PARAMS));
            }
            let blob = postcard::to_allocvec(&t).map_err(|_| Reject(code::FRI_PARAMS))?;
            if blob.len() > TOUT_CAP {
                return Err(Reject(code::FRI_PARAMS));
            }
            h[O_TOUT..O_TOUT + blob.len()].copy_from_slice(&blob);
            wr_u32(h, O_TOUT_LEN, blob.len() as u32);
            Ok(())
        }
        U_Z => {
            let mut t = load_tout(h);
            with_air!(air_cache, h[O_KIND], air, units::unit_z(cfg, air, &mut t))?;
            let blob = postcard::to_allocvec(&t).map_err(|_| Reject(code::FRI_PARAMS))?;
            if blob.len() > TOUT_CAP {
                return Err(Reject(code::FRI_PARAMS));
            }
            h[O_TOUT..O_TOUT + blob.len()].copy_from_slice(&blob);
            wr_u32(h, O_TOUT_LEN, blob.len() as u32);
            Ok(())
        }
        U_C => {
            let head = sections::parse_head(section(h, data, l.head()), l.nb).ok_or(Reject(code::DECODE_HEAD))?;
            let t = load_tout(h);
            with_air!(air_cache, h[O_KIND], air, units::unit_c(cfg, air, &head, &t, &pubs(h)))
        }
        U_H => {
            let len = rd_u32(h, O_LEN) as usize;
            let d = crate::config::keccak_slices(&[&data[..len]]);
            if d[..] != h[O_HASH..O_HASH + 32] {
                return Err(Reject(code::PROOF_HASH));
            }
            Ok(())
        }
        _ if (U_R0..U_R0 + l.nb as u32).contains(&u) => {
            let b = (u - U_R0) as usize;
            let rows = sections::parse_rows(section(h, data, l.rows(b))).ok_or(Reject(code::DECODE_INPUT))?;
            let t = load_tout(h);
            let nh = t.heights_desc.len();
            let mut ro = read_chs(h, O_RO, nqv * nh);
            units::unit_r(cfg, &t, b, &rows, &mut ro)?;
            write_chs(h, O_RO, &ro);
            Ok(())
        }
        _ if (U_M0..U_M0 + l.nb as u32).contains(&u) => {
            let b = (u - U_M0) as usize;
            let rows = sections::parse_rows(section(h, data, l.rows(b))).ok_or(Reject(code::DECODE_INPUT))?;
            let proof = sections::parse_iprf(section(h, data, l.iprf(b))).ok_or(Reject(code::DECODE_INPUT))?;
            let t = load_tout(h);
            units::unit_mb(cfg, &t, b, &rows, &proof)
        }
        _ if (U_F0..U_F0 + nf(h) as u32).contains(&u) => {
            let k = (u - U_F0) as usize;
            let qpf = h[O_QPF] as usize;
            let t = load_tout(h);
            let mut sibs = Vec::with_capacity(l.nr);
            for r in 0..l.nr {
                sibs.push(sections::parse_sib(section(h, data, l.sib(r)), r, l.nr).ok_or(Reject(code::DECODE_CP))?);
            }
            let nh = t.heights_desc.len();
            let ro = read_chs(h, O_RO, nqv * nh);
            let mut folded = read_chs(h, O_FOLDED, l.nr * nqv);
            let qs = k * qpf..nqv.min((k + 1) * qpf);
            units::unit_f(cfg, &t, qs, &sibs, &ro, &mut folded)?;
            write_chs(h, O_FOLDED, &folded);
            Ok(())
        }
        _ if (U_P0..U_P0 + l.nr as u32).contains(&u) => {
            let r = (u - U_P0) as usize;
            let sib = sections::parse_sib(section(h, data, l.sib(r)), r, l.nr).ok_or(Reject(code::DECODE_CP))?;
            let proof = sections::parse_cprf(section(h, data, l.cprf(r))).ok_or(Reject(code::DECODE_CP))?;
            let t = load_tout(h);
            let folded: Vec<Challenge> = read_chs(h, O_FOLDED, l.nr * nqv);
            units::unit_p(cfg, &t, r, &sib, &proof, &folded)
        }
        _ => unreachable!("not a unit of this session"),
    }
}

// ---------------------------------------------------------------------------------------------
// Core logic over the raw account bytes (shared by the program and the native tests).

struct Rd<'a>(&'a [u8]);
impl<'a> Rd<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], SvError> {
        if self.0.len() < n {
            return Err(SvError::BadInstruction);
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    fn u8(&mut self) -> Result<u8, SvError> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, SvError> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32, SvError> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
}

fn read_pubs(r: &mut Rd) -> Result<Vec<u32>, SvError> {
    let n = r.u16()? as usize;
    if n > MAX_PUBS {
        return Err(SvError::BadInstruction);
    }
    let mut v = Vec::with_capacity(n);
    for _ in 0..n {
        let x = r.u32()?;
        // Canonical BabyBear only (the pqcb program checks canonical commitments the same way).
        if x >= <Val as p3_field::PrimeField32>::ORDER_U32 {
            return Err(SvError::BadInstruction);
        }
        v.push(x);
    }
    Ok(v)
}

/// Init (no tail chunk).
pub fn init_core(acc: &mut [u8], authority: &[u8; 32], data: &[u8]) -> Result<(), SvError> {
    init_impl(acc, authority, data, false)
}

/// InitTail (D-071): Init whose data carries `tail_len u32` after `short_idx`.
pub fn init_tail_core(acc: &mut [u8], authority: &[u8; 32], data: &[u8]) -> Result<(), SvError> {
    init_impl(acc, authority, data, true)
}

fn init_impl(acc: &mut [u8], authority: &[u8; 32], data: &[u8], with_tail: bool) -> Result<(), SvError> {
    if acc.len() < DATA_OFF || acc[..O_STATUS + 1] != [0u8; O_STATUS + 1] {
        return Err(if acc.len() < DATA_OFF { SvError::BadAccount } else { SvError::AlreadyInitialized });
    }
    let mut r = Rd(data);
    let refund: [u8; 32] = r.take(32)?.try_into().unwrap();
    let kind = r.u8()?;
    let chunk_size = r.u32()? as usize;
    let first_len = r.u32()? as usize;
    let short = r.u16()? as usize;
    let tail = if with_tail { r.u32()? as usize } else { 0 };
    if with_tail && tail == 0 {
        return Err(SvError::BadInstruction);
    }
    let proof_len = r.u32()? as usize;
    let hash: [u8; 32] = r.take(32)?.try_into().unwrap();
    let nb = r.u8()? as usize;
    let nr = r.u8()? as usize;
    let qpf = r.u8()? as usize;
    if circuit_kind(kind).is_none() || chunk_size == 0 || proof_len == 0 || nb == 0 || nb > MAX_NB || nr == 0 || nr > MAX_NR {
        return Err(SvError::BadInstruction);
    }
    if qpf == 0 || nq_of(kind).div_ceil(qpf) > MAX_NF || nq_of(kind) > MAX_NQ {
        return Err(SvError::BadInstruction);
    }
    if first_len >= proof_len && first_len != 0 {
        return Err(SvError::BadInstruction);
    }
    let grid = Grid { first: first_len, cs: chunk_size, len: proof_len, short, tail };
    if !grid.valid() {
        return Err(SvError::BadInstruction);
    }
    let n_chunks = grid.n_chunks();
    if n_chunks > MAX_CHUNKS || acc.len() < DATA_OFF + proof_len {
        return Err(SvError::BadAccount);
    }
    let ns = 2 + 2 * nb + 2 * nr;
    if ns > MAX_SECTIONS {
        return Err(SvError::BadInstruction);
    }
    let mut tbl = Vec::with_capacity(ns + 1);
    for _ in 0..=ns {
        tbl.push(r.u32()? as usize);
    }
    // Starts at 0, strictly increasing, ends inside the proof (bytes after it are ignored,
    // as postcard::from_bytes ignores them).
    if tbl[0] != 0 || tbl.windows(2).any(|w| w[1] <= w[0]) || tbl[ns] > proof_len {
        return Err(SvError::BadInstruction);
    }
    let p = read_pubs(&mut r)?;
    let chunk0 = r.0;
    if chunk0.len() != first_len {
        return Err(SvError::BadInstruction);
    }
    let (h, d) = acc.split_at_mut(DATA_OFF);
    h.fill(0);
    if first_len > 0 {
        d[..first_len].copy_from_slice(chunk0);
        set_chunk(h, 0);
    }
    h[..8].copy_from_slice(&MAGIC);
    h[O_STATUS] = ST_OPEN;
    h[O_KIND] = kind;
    h[O_NB] = nb as u8;
    h[O_NR] = nr as u8;
    h[O_QPF] = qpf as u8;
    wr_u16(h, O_NPUBS, p.len() as u16);
    h[O_AUTHORITY..O_AUTHORITY + 32].copy_from_slice(authority);
    h[O_REFUND..O_REFUND + 32].copy_from_slice(&refund);
    h[O_HASH..O_HASH + 32].copy_from_slice(&hash);
    wr_u32(h, O_LEN, proof_len as u32);
    wr_u32(h, O_CHUNK, chunk_size as u32);
    wr_u32(h, O_FIRST, first_len as u32);
    wr_u16(h, O_SHORT, short as u16);
    wr_u32(h, O_TAIL, tail as u32);
    wr_u16(h, O_NCHUNKS, n_chunks as u16);
    for (i, t) in tbl.iter().enumerate() {
        wr_u32(h, O_TABLE + 4 * i, *t as u32);
    }
    for (i, x) in p.iter().enumerate() {
        wr_u32(h, O_PUBS + 4 * i, *x);
    }
    Ok(())
}

fn is_session(acc: &[u8]) -> bool {
    acc.len() >= DATA_OFF && acc[..8] == MAGIC
}

/// The signer must be the session's authority (WriteStep, Consume).
fn check_session(acc: &[u8], authority: &[u8; 32]) -> Result<(), SvError> {
    if !is_session(acc) {
        return Err(SvError::BadAccount);
    }
    if acc[O_AUTHORITY..O_AUTHORITY + 32] != authority[..] {
        return Err(SvError::Unauthorized);
    }
    Ok(())
}

/// The session's refund address (D-050).
pub fn refund_of(acc: &[u8]) -> [u8; 32] {
    acc[O_REFUND..O_REFUND + 32].try_into().unwrap()
}

/// Close: the signer must be the authority or the refund address, and `refund` (the account the
/// lamports go to) must be the recorded refund address (D-050).
pub fn close_core(acc: &[u8], signer: &[u8; 32], refund: &[u8; 32]) -> Result<(), SvError> {
    if !is_session(acc) {
        return Err(SvError::BadAccount);
    }
    let rf = refund_of(acc);
    if acc[O_AUTHORITY..O_AUTHORITY + 32] != signer[..] && rf != *signer {
        return Err(SvError::Unauthorized);
    }
    if rf != *refund {
        return Err(SvError::WrongRefund);
    }
    Ok(())
}

/// What one WriteStep did (for logs and tests).
#[derive(Debug, Default, Clone)]
pub struct StepReport {
    pub ran: Vec<u32>,
    pub status: u8,
    pub reject: Option<(u32, u32)>,
}

pub fn write_step_core(cfg: Option<&Cfg>, acc: &mut [u8], authority: &[u8; 32], data: &[u8]) -> Result<StepReport, SvError> {
    check_session(acc, authority)?;
    if acc[O_STATUS] != ST_OPEN {
        return Err(SvError::NotOpen);
    }
    let mut r = Rd(data);
    let offset = r.u32()? as usize;
    let max_units = r.u8()? as usize;
    let budget = r.u32()? as u64;
    let bytes = r.0;
    let (h, d) = acc.split_at_mut(DATA_OFF);
    if !bytes.is_empty() {
        let g = Grid::of(h);
        if offset >= g.len {
            return Err(SvError::BadChunk);
        }
        let idx = g.chunk_of(offset);
        if g.bounds(idx) != (offset, offset + bytes.len()) {
            return Err(SvError::BadChunk);
        }
        // Write-once: a chunk a unit may already have consumed can never change.
        if chunk_set(h, idx) {
            return Err(SvError::ChunkAlreadyWritten);
        }
        d[offset..offset + bytes.len()].copy_from_slice(bytes);
        set_chunk(h, idx);
    }
    let mut owned_cfg = None;
    let mut air_cache: Option<KindAir> = None;
    let kind = h[O_KIND];
    let (ran, reject) = schedule(h, budget, max_units, |h, u| {
        let cfg_ref: &Cfg = match cfg {
            Some(c) => c,
            None => owned_cfg.get_or_insert_with(|| cfg_for(kind)),
        };
        run_unit(cfg_ref, &mut air_cache, h, d, u)
    });
    Ok(StepReport { ran, status: h[O_STATUS], reject })
}

/// The scheduler of one WriteStep: repeatedly run the first unit (in `required_units` order)
/// that is not done, has its inputs, and whose static CU bound still fits in `budget`, until
/// none does or `max_units` ran. A rejection sets Rejected (sticky) and stops; when every unit
/// is done the session becomes Verified. `run` executes a unit; the client's planner passes one
/// that always succeeds, which reproduces the program's schedule for a valid proof.
pub fn schedule(
    h: &mut [u8],
    budget: u64,
    max_units: usize,
    mut run: impl FnMut(&mut [u8], u32) -> Result<(), Reject>,
) -> (Vec<u32>, Option<(u32, u32)>) {
    let req = required_units(h);
    let mut spent = 0u64;
    let mut ran = Vec::new();
    let mut reject = None;
    'outer: loop {
        for &u in &req {
            if ran.len() >= max_units {
                break 'outer;
            }
            if unit_done(h, u) || !ready(h, u) {
                continue;
            }
            let c = cost(h, u);
            if spent + c > budget {
                continue;
            }
            spent += c;
            ran.push(u);
            match run(h, u) {
                Ok(()) => set_unit(h, u),
                Err(Reject(c)) => {
                    h[O_STATUS] = ST_REJECTED;
                    h[O_REJECT_UNIT] = u as u8;
                    wr_u32(h, O_REJECT_CODE, c);
                    reject = Some((u, c));
                    break 'outer;
                }
            }
            continue 'outer;
        }
        break;
    }
    if h[O_STATUS] == ST_OPEN && all_done(h, &req) {
        h[O_STATUS] = ST_VERIFIED;
    }
    (ran, reject)
}

pub fn consume_core(acc: &[u8], authority: &[u8; 32], refund: &[u8; 32], data: &[u8]) -> Result<(), SvError> {
    check_session(acc, authority)?;
    if refund_of(acc) != *refund {
        return Err(SvError::WrongRefund);
    }
    if acc[O_STATUS] != ST_VERIFIED {
        return Err(SvError::NotVerified);
    }
    let mut r = Rd(data);
    let kind = r.u8()?;
    let p = read_pubs(&mut r)?;
    let h = &acc[..DATA_OFF];
    let stored: Vec<u32> = (0..rd_u16(h, O_NPUBS) as usize).map(|i| rd_u32(h, O_PUBS + 4 * i)).collect();
    if kind != h[O_KIND] || p != stored || !r.0.is_empty() {
        return Err(SvError::StatementMismatch);
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Program entry.

/// Account 2 of Close and Consume: where the session's lamports go (checked against the header).
fn refund_account<'a, 'b>(accounts: &'a [AccountInfo<'b>]) -> Result<&'a AccountInfo<'b>, ProgramError> {
    let refund = accounts.get(2).ok_or(SvError::BadAccount)?;
    if !refund.is_writable {
        return Err(SvError::BadAccount.into());
    }
    Ok(refund)
}

fn close_to(session: &AccountInfo, dest: &AccountInfo) -> ProgramResult {
    let lamports = session.lamports();
    **dest.try_borrow_mut_lamports()? = dest.lamports().checked_add(lamports).ok_or(SvError::BadAccount)?;
    **session.try_borrow_mut_lamports()? = 0;
    session.try_borrow_mut_data()?.fill(0);
    Ok(())
}

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (&tag, rest) = data.split_first().ok_or(SvError::BadInstruction)?;
    let authority = accounts.first().ok_or(SvError::BadAccount)?;
    let session = accounts.get(1).ok_or(SvError::BadAccount)?;
    if !authority.is_signer {
        return Err(SvError::Unauthorized.into());
    }
    if session.owner != program_id || !session.is_writable {
        return Err(SvError::BadAccount.into());
    }
    let key: [u8; 32] = authority.key.to_bytes();
    match tag {
        IX_INIT | IX_INIT_TAIL => {
            // A session that refunds to itself could never be closed (D-050).
            if rest.len() >= 32 && rest[..32] == session.key.to_bytes() {
                return Err(SvError::BadInstruction.into());
            }
            init_impl(&mut session.try_borrow_mut_data()?, &key, rest, tag == IX_INIT_TAIL)?
        }
        IX_WRITE_STEP => {
            let rep = write_step_core(None, &mut session.try_borrow_mut_data()?, &key, rest)?;
            let mut done = 0u32;
            for u in &rep.ran {
                done |= 1 << u;
            }
            #[cfg(target_os = "solana")]
            let hp = crate::heap::Heap.state().heap_peak;
            #[cfg(not(target_os = "solana"))]
            let hp = 0usize;
            msg!("sv ran={:#x} status={} reject={:?} heap_peak={}", done, rep.status, rep.reject, hp);
        }
        IX_CLOSE => {
            let refund = refund_account(accounts)?;
            close_core(&session.try_borrow_data()?, &key, &refund.key.to_bytes())?;
            close_to(session, refund)?;
        }
        IX_CONSUME => {
            let refund = refund_account(accounts)?;
            consume_core(&session.try_borrow_data()?, &key, &refund.key.to_bytes(), rest)?;
            // One use: the session is closed; its rent goes to the refund address.
            close_to(session, refund)?;
        }
        _ => return Err(SvError::BadInstruction.into()),
    }
    Ok(())
}
