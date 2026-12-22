//! pqcb verifier CU bench (measurement only, docs/DECISIONS.md D-033). Not deployed.
//!
//! Runs the unmodified Plonky3 0.8.0 `p3_uni_stark::verify` for the pqcb circuits
//! (`pqcb_circuits::{transfer,apply,withdraw}` AIRs) inside an SBF program, with the default
//! proof configuration of D-011 (BabyBear + quartic extension, hiding FRI, Keccak-256 Merkle
//! and transcript, blowup 32, 20 grinding bits, arity 8, final poly 8, 22 queries).
//!
//! The only difference from `pqcb_circuits::config::keccak` is the byte hasher: Keccak-256 is
//! computed by the `sol_keccak256` syscall (implementation-design.md, "Proof system") instead
//! of tiny-keccak. Both are legacy Keccak-256, so digests are identical; the harness checks
//! that real proofs verify and a tampered proof is rejected.
//!
//! Input: account 0 holds `[kind u8][n_pubs u32][pubs u32 x n][proof_len u32][proof]`.
//! Instruction data: `[mode u8]`. Results are logged as `vcu key=value` lines.
//! Proposal · devnet demo · not audited.

#![allow(deprecated)]

pub mod alloc;

use p3_air::symbolic::AirLayout;
use p3_air::BaseAir;
use p3_baby_bear::BabyBear;
use p3_challenger::{HashChallenger, SerializingChallenger32};
use p3_commit::ExtensionMmcs;
use p3_dft::Radix2DitParallel;
use p3_field::extension::BinomialExtensionField;
use p3_field::PrimeCharacteristicRing;
use p3_fri::{FriParameters, HidingFriPcs};
use p3_merkle_tree::MerkleTreeHidingMmcs;
use p3_symmetric::{CompressionFunctionFromHasher, CryptographicHasher, SerializingHasher};
use p3_uni_stark::{Proof, StarkConfig, StarkGenericConfig};
use pqcb_circuits::params::{params_for, ProofParams};
use pqcb_circuits::{AnyAir, Kind};
use rand::rngs::StdRng;
use rand::SeedableRng;
use solana_program::account_info::AccountInfo;
use solana_program::compute_units::sol_remaining_compute_units;
use solana_program::entrypoint::ProgramResult;
use solana_program::msg;
use solana_program::program_error::ProgramError;
use solana_program::pubkey::Pubkey;

#[cfg(all(target_os = "solana", feature = "custom-heap"))]
#[global_allocator]
static A: alloc::Heap = alloc::Heap;

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process);

// ---------------------------------------------------------------------------------------------
// Keccak-256 via the syscall, with optional per-call CU probing.

/// Counters for mode PROBE (heap-allocated; the hasher holds its address).
#[derive(Default)]
pub struct HashStats {
    pub calls: u64,
    pub bytes: u64,
    pub cu_raw: u64,
}

/// Keccak-256 byte hasher. `stats` = 0 (no probing) or the address of a `HashStats`.
#[derive(Copy, Clone, Debug, Default)]
pub struct SolKeccak256 {
    pub stats: usize,
}

#[inline(always)]
fn keccak_slices(slices: &[&[u8]]) -> [u8; 32] {
    #[cfg(not(feature = "rust-keccak"))]
    {
        solana_program::keccak::hashv(slices).to_bytes()
    }
    #[cfg(feature = "rust-keccak")]
    {
        p3_keccak::Keccak256Hash.hash_iter_slices(slices.iter().copied())
    }
}

impl SolKeccak256 {
    #[inline(always)]
    fn run(&self, slices: &[&[u8]]) -> [u8; 32] {
        if self.stats == 0 {
            return keccak_slices(slices);
        }
        let before = sol_remaining_compute_units();
        let out = keccak_slices(slices);
        let after = sol_remaining_compute_units();
        let st = unsafe { &mut *(self.stats as *mut HashStats) };
        st.calls += 1;
        st.bytes += slices.iter().map(|s| s.len() as u64).sum::<u64>();
        st.cu_raw += before - after;
        out
    }
}

impl CryptographicHasher<u8, [u8; 32]> for SolKeccak256 {
    const PREFER_CONTIGUOUS_INPUT: bool = true;

    fn hash_iter<I>(&self, input: I) -> [u8; 32]
    where
        I: IntoIterator<Item = u8>,
    {
        let buf: Vec<u8> = input.into_iter().collect();
        self.run(&[&buf])
    }

    fn hash_iter_slices<'a, I>(&self, input: I) -> [u8; 32]
    where
        I: IntoIterator<Item = &'a [u8]>,
    {
        let mut slices: [&[u8]; 4] = [&[]; 4];
        let mut it = input.into_iter();
        let mut n = 0;
        for s in it.by_ref() {
            if n == 4 {
                // more than 4 slices: fall back to a heap list
                let mut v: Vec<&[u8]> = slices.to_vec();
                v.push(s);
                v.extend(it);
                return self.run(&v);
            }
            slices[n] = s;
            n += 1;
        }
        self.run(&slices[..n])
    }

    fn hash_slice(&self, input: &[u8]) -> [u8; 32] {
        self.run(&[input])
    }
}

// ---------------------------------------------------------------------------------------------
// Configuration: identical to pqcb_circuits::config::keccak except ByteHash.

pub type Val = BabyBear;
pub type Challenge = BinomialExtensionField<Val, 5>;
pub type Dft = Radix2DitParallel<Val>;
pub type ByteHash = SolKeccak256;
#[cfg(not(feature = "fast-leaf"))]
pub type FieldHash = SerializingHasher<ByteHash>;
#[cfg(feature = "fast-leaf")]
pub type FieldHash = FastFieldHash;

/// exp/pq-options: same bytes as `SerializingHasher<ByteHash>` (each BabyBear element as
/// `into_bytes()`, i.e. its unique u32 in little-endian), but written 4 bytes at a time into a
/// pre-sized buffer instead of collected byte by byte. Identical digests.
#[derive(Copy, Clone, Debug)]
pub struct FastFieldHash {
    inner: ByteHash,
}

impl FastFieldHash {
    pub fn new(inner: ByteHash) -> Self {
        Self { inner }
    }
}

impl CryptographicHasher<Val, [u8; 32]> for FastFieldHash {
    fn hash_iter<I>(&self, input: I) -> [u8; 32]
    where
        I: IntoIterator<Item = Val>,
    {
        use p3_field::RawDataSerializable;
        let it = input.into_iter();
        let mut buf: Vec<u8> = Vec::with_capacity(4 * it.size_hint().0);
        for e in it {
            buf.extend_from_slice(&e.into_bytes());
        }
        self.inner.hash_slice(&buf)
    }
}
pub type Compress = CompressionFunctionFromHasher<ByteHash, 2, 32>;
pub type ValMmcs = MerkleTreeHidingMmcs<
    Val,
    u8,
    FieldHash,
    Compress,
    StdRng,
    2,
    32,
    { pqcb_circuits::config::SALT_ELEMS },
>;
pub type ChallengeMmcs = ExtensionMmcs<Val, Challenge, ValMmcs>;
pub type Challenger = SerializingChallenger32<Val, HashChallenger<u8, ByteHash, 32>>;
pub type Pcs = HidingFriPcs<Val, Dft, ValMmcs, ChallengeMmcs, StdRng>;
pub type Config = StarkConfig<Pcs, Challenge, Challenger>;

/// Same construction as `pqcb_circuits::config::keccak::make` (verifier side, seed unused).
pub fn make(p: &ProofParams, domain: &[u8], byte_hash: ByteHash) -> Config {
    let seed = [0u8; 32];
    let field_hash = FieldHash::new(byte_hash);
    let compress = Compress::new(byte_hash);
    let mut s2 = seed;
    s2[0] ^= 0x5a;
    let val_mmcs = ValMmcs::new(field_hash, compress, p.cap_height, StdRng::from_seed(seed));
    let challenge_mmcs = ChallengeMmcs::new(val_mmcs.clone());
    let fri_params = FriParameters {
        log_blowup: p.log_blowup,
        log_final_poly_len: p.log_final_poly_len,
        max_log_arity: p.max_log_arity,
        num_queries: p.num_queries(),
        batch_proof_of_work_bits: p.batch_pow_bits,
        commit_proof_of_work_bits: p.commit_pow_bits,
        query_proof_of_work_bits: p.grinding_bits,
        mmcs: challenge_mmcs,
    };
    let pcs = Pcs::new(
        Dft::default(),
        val_mmcs,
        fri_params,
        pqcb_circuits::config::NUM_RANDOM_CODEWORDS,
        StdRng::from_seed(s2),
    );
    let challenger = Challenger::from_hasher(domain.to_vec(), byte_hash);
    Config::new(pcs, challenger).with_ood_proof_of_work_bits(p.ood_pow_bits)
}

// ---------------------------------------------------------------------------------------------

pub const MODE_FULL: u8 = 0;
pub const MODE_PROBE_HASH: u8 = 1;
pub const MODE_SYMBOLIC: u8 = 2;
pub const MODE_CONSTRAINTS: u8 = 3;
pub const MODE_PROBE_CALIBRATE: u8 = 4;
/// Deserialize + verify with no `sol_remaining_compute_units` probes at all: the headline
/// number, runnable on LiteSVM's mainnet feature set (that syscall is feature-gated).
pub const MODE_PLAIN: u8 = 5;
/// Like MODE_FULL, but the allocator measures its own CU (every alloc/dealloc/realloc probed).
pub const MODE_PROBE_ALLOC: u8 = 6;
/// Variant (D-033): like MODE_PLAIN but via `verify_with_log_quotient_chunks` with the AIR's
/// quotient-chunk count given in data[1] (precomputed off-chain), skipping symbolic AIR evaluation.
pub const MODE_PRECOMPUTED_DEGREE: u8 = 7;
/// Experiment (exp/pq-options): like MODE_PRECOMPUTED_DEGREE, but the proof parameters come from
/// the instruction data instead of `params_for(kind)`: data = [8, log_q, log_blowup, grinding_bits,
/// max_log_arity, log_final_poly_len, target_bits]. Hash stays Keccak-256 (syscall), cap 0.
pub const MODE_PARAMS: u8 = 8;
/// Experiment: parse the account and postcard-deserialize the proof, then stop (no verify).
pub const MODE_DESER_ONLY: u8 = 9;
/// Experiment: N chained Keccak-256 syscalls over 32 bytes (h = keccak(h)), N = u16 LE in
/// data[1..3]. The core of a Winternitz (WOTS) hash-chain signature check.
pub const MODE_HASH_CHAIN: u8 = 10;

pub fn kind_from_u8(k: u8) -> Option<Kind> {
    match k {
        0 => Some(Kind::Transfer),
        1 => Some(Kind::Apply),
        2 => Some(Kind::Withdraw),
        _ => None,
    }
}

fn rd_u32(d: &[u8], at: usize) -> Result<u32, ProgramError> {
    d.get(at..at + 4)
        .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
        .ok_or(ProgramError::InvalidAccountData)
}

#[inline(always)]
fn cu() -> u64 {
    sol_remaining_compute_units()
}

macro_rules! dispatch_air {
    ($air:expr, |$a:ident| $body:expr) => {
        match $air {
            AnyAir::Transfer($a) => $body,
            AnyAir::Apply($a) => $body,
            AnyAir::Withdraw($a) => $body,
        }
    };
}

/// (bump high-water, live bytes now, peak live) of our allocator.
fn heap_now() -> (usize, usize, usize) {
    #[cfg(all(target_os = "solana", feature = "custom-heap"))]
    {
        let st = A.state();
        return (st.heap_peak, st.live, st.peak_live);
    }
    #[allow(unreachable_code)]
    (0, 0, 0)
}

fn heap_report() {
    #[cfg(all(target_os = "solana", feature = "custom-heap"))]
    {
        let st = A.state();
        msg!(
            "vcu heap_peak={} scratch_peak={} heap_peak_live={} used_scratch={} allocs={} large_steps={} alloc_probe_ops={} alloc_probe_cu_raw={}",
            st.heap_peak,
            st.arena_peak,
            st.peak_live,
            st.in_scratch,
            st.allocs,
            st.large_steps,
            st.probe_ops,
            st.probe_cu_raw
        );
    }
}

/// Parse the input account: (kind, public values, proof bytes).
fn parse<'a>(d: &'a [u8]) -> Result<(Kind, Vec<Val>, &'a [u8]), ProgramError> {
    let kind = kind_from_u8(*d.first().ok_or(ProgramError::InvalidAccountData)?).ok_or(ProgramError::InvalidAccountData)?;
    let n = rd_u32(d, 1)? as usize;
    let mut pubs = Vec::with_capacity(n);
    for i in 0..n {
        pubs.push(Val::from_u32(rd_u32(d, 5 + 4 * i)?));
    }
    let off = 5 + 4 * n;
    let plen = rd_u32(d, off)? as usize;
    let proof_bytes = d.get(off + 4..off + 4 + plen).ok_or(ProgramError::InvalidAccountData)?;
    Ok((kind, pubs, proof_bytes))
}

/// Measurement only: if a second, writable account is passed, continue allocating in its data
/// (see alloc.rs). The real-limits run passes no such account.
fn maybe_scratch(accounts: &[AccountInfo]) -> ProgramResult {
    if let Some(s) = accounts.get(1) {
        if s.is_writable {
            let mut d = s.try_borrow_mut_data()?;
            let (ptr, len) = (d.as_mut_ptr(), d.len());
            #[cfg(all(target_os = "solana", feature = "custom-heap"))]
            A.set_arena(ptr, len);
            let _ = (ptr, len);
        }
    }
    Ok(())
}

fn process_plain(accounts: &[AccountInfo], logq: Option<usize>) -> ProgramResult {
    process_plain_with(accounts, logq, None)
}

fn params_from(data: &[u8]) -> Result<ProofParams, ProgramError> {
    let g = |i: usize| data.get(i).copied().map(|b| b as usize).ok_or(ProgramError::InvalidInstructionData);
    Ok(ProofParams {
        log_blowup: g(2)?,
        grinding_bits: g(3)?,
        max_log_arity: g(4)?,
        log_final_poly_len: g(5)?,
        cap_height: 0,
        hash: pqcb_circuits::params::MerkleHash::Keccak256,
        target_bits: g(6)?,
        ..params_for(pqcb_circuits::Kind::Transfer)
    })
}

/// `params`: None = the kind's own parameters (`params_for`, D-068); Some = MODE_PARAMS override.
fn process_plain_with(accounts: &[AccountInfo], logq: Option<usize>, params: Option<&ProofParams>) -> ProgramResult {
    maybe_scratch(accounts)?;
    let acc = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let d = acc.try_borrow_data()?;
    let (kind, pubs, proof_bytes) = parse(&d)?;
    let air = AnyAir::new(kind);
    let domain = pqcb_circuits::config::domain(kind);
    let own = params_for(kind);
    let config = make(params.unwrap_or(&own), &domain, SolKeccak256 { stats: 0 });
    let proof: Proof<Config> = postcard::from_bytes(proof_bytes).map_err(|_| ProgramError::Custom(2))?;
    let res = match logq {
        None => dispatch_air!(&air, |a| p3_uni_stark::verify(&config, a, &proof, &pubs)),
        Some(lq) => dispatch_air!(&air, |a| p3_uni_stark::verify_with_log_quotient_chunks(&config, a, &proof, &pubs, lq)),
    };
    drop(proof);
    heap_report();
    match res {
        Ok(()) => {
            msg!("vcu ok=true");
            Ok(())
        }
        Err(e) => {
            msg!("vcu ok=false verify_error={:?}", e);
            Err(ProgramError::Custom(1))
        }
    }
}

pub fn process(_program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mode = *data.first().ok_or(ProgramError::InvalidInstructionData)?;
    if mode == MODE_PLAIN {
        return process_plain(accounts, None);
    }
    if mode == MODE_HASH_CHAIN {
        let n = u16::from_le_bytes([*data.get(1).unwrap_or(&0), *data.get(2).unwrap_or(&0)]);
        let mut h = [7u8; 32];
        for _ in 0..n {
            h = solana_program::keccak::hashv(&[&h]).to_bytes();
        }
        msg!("vcu ok=true h0={}", h[0]);
        return Ok(());
    }
    if mode == MODE_DESER_ONLY {
        maybe_scratch(accounts)?;
        let acc = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
        let d = acc.try_borrow_data()?;
        let (_kind, _pubs, proof_bytes) = parse(&d)?;
        let proof: Proof<Config> = postcard::from_bytes(proof_bytes).map_err(|_| ProgramError::Custom(2))?;
        drop(proof);
        heap_report();
        msg!("vcu ok=true");
        return Ok(());
    }
    if mode == MODE_PARAMS {
        let logq = *data.get(1).ok_or(ProgramError::InvalidInstructionData)? as usize;
        let params = params_from(data)?;
        return process_plain_with(accounts, Some(logq), Some(&params));
    }
    if mode == MODE_PRECOMPUTED_DEGREE {
        let logq = *data.get(1).ok_or(ProgramError::InvalidInstructionData)? as usize;
        return process_plain(accounts, Some(logq));
    }
    maybe_scratch(accounts)?;
    #[cfg(all(target_os = "solana", feature = "custom-heap"))]
    if mode == MODE_PROBE_ALLOC {
        A.state().probe = true;
    }
    let t0 = cu();
    let acc = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let d = acc.try_borrow_data()?;
    let kind = kind_from_u8(*d.first().ok_or(ProgramError::InvalidAccountData)?).ok_or(ProgramError::InvalidAccountData)?;
    let n = rd_u32(&d, 1)? as usize;
    let mut pubs = Vec::with_capacity(n);
    for i in 0..n {
        pubs.push(Val::from_u32(rd_u32(&d, 5 + 4 * i)?));
    }
    let off = 5 + 4 * n;
    let plen = rd_u32(&d, off)? as usize;
    let proof_bytes = d.get(off + 4..off + 4 + plen).ok_or(ProgramError::InvalidAccountData)?;

    if mode == MODE_PROBE_CALIBRATE {
        // cost of one probe call, measured as the delta between two consecutive probes
        let a = cu();
        let b = cu();
        msg!("vcu probe_cu={}", a - b);
        return Ok(());
    }

    let t1 = cu();
    let stats: usize = if mode == MODE_PROBE_HASH { Box::into_raw(Box::new(HashStats::default())) as usize } else { 0 };
    let air = AnyAir::new(kind);
    let domain = pqcb_circuits::config::domain(kind);
    let config = make(&params_for(kind), &domain, SolKeccak256 { stats });
    let t2 = cu();
    let h_setup = heap_now();

    match mode {
        MODE_SYMBOLIC => {
            // Quotient-degree inference, which `verify` runs on every call (symbolic AIR eval).
            // Same arguments as verify_with_preprocessed: base degree from the proof.
            let proof: Proof<Config> = postcard::from_bytes(proof_bytes).map_err(|_| ProgramError::Custom(2))?;
            let deg = (1usize << proof.degree_bits) >> config.is_zk();
            drop(proof);
            let s0 = cu();
            let logq = dispatch_air!(&air, |a| {
                let layout = AirLayout {
                    preprocessed_width: 0,
                    main_width: a.width(),
                    num_public_values: a.num_public_values(),
                    num_periodic_columns: a.num_periodic_columns(),
                    ..Default::default()
                };
                p3_uni_stark::get_log_num_quotient_chunks_for_domain::<Val, _>(
                    a,
                    layout,
                    <Pcs as p3_commit::Pcs<Challenge, Challenger>>::natural_domain_for_degree(config.pcs(), deg),
                    config.is_zk(),
                )
            });
            let s1 = cu();
            msg!("vcu symbolic_cu={} log_quotient_chunks={}", s0 - s1, logq);
            heap_report();
            return Ok(());
        }
        MODE_CONSTRAINTS => {
            // AIR evaluation at the out-of-domain point (VerifierConstraintFolder) with the
            // proof's real opened values. alpha/zeta and the periodic-column values are not the
            // transcript values (evaluating the periodic polynomials at zeta happens elsewhere in
            // verify), so the final equality fails; the folding work is the same.
            let proof: Proof<Config> = postcard::from_bytes(proof_bytes).map_err(|_| ProgramError::Custom(2))?;
            let ov = &proof.opened_values;
            let trace_domain = <Pcs as p3_commit::Pcs<Challenge, Challenger>>::natural_domain_for_degree(
                config.pcs(),
                (1usize << proof.degree_bits) >> config.is_zk(),
            );
            let zeta = Challenge::from_u32(123_456_789);
            let alpha = Challenge::from_u32(987_654_321);
            let zeros;
            let next = match &ov.trace_next {
                Some(v) => v.as_slice(),
                None => {
                    zeros = vec![Challenge::ZERO; ov.trace_local.len()];
                    &zeros
                }
            };
            let nper = dispatch_air!(&air, |a| a.num_periodic_columns());
            let periodic: Vec<Challenge> = (0..nper).map(|i| Challenge::from_u32(1000 + i as u32)).collect();
            let s0 = cu();
            let r = dispatch_air!(&air, |a| p3_uni_stark::verify_constraints::<Config, _, ()>(
                a,
                &ov.trace_local,
                next,
                None,
                None,
                &periodic,
                &pubs,
                trace_domain,
                zeta,
                alpha,
                Challenge::ZERO,
            ));
            let s1 = cu();
            msg!("vcu constraints_cu={} constraints_ok={}", s0 - s1, r.is_ok());
            heap_report();
            return Ok(());
        }
        _ => {}
    }

    // MODE_FULL / MODE_PROBE_HASH: the real verifier.
    let proof: Proof<Config> = postcard::from_bytes(proof_bytes).map_err(|e| {
        msg!("vcu decode_error={:?}", e);
        ProgramError::Custom(2)
    })?;
    let t3 = cu();
    let h_deser = heap_now();
    msg!("vcu heap_live_after_setup={} heap_live_after_deser={} heap_peak_after_deser={}", h_setup.1, h_deser.1, h_deser.0);
    let res = dispatch_air!(&air, |a| p3_uni_stark::verify(&config, a, &proof, &pubs));
    let t4 = cu();
    drop(proof);
    msg!(
        "vcu kind={} mode={} parse_cu={} setup_cu={} deser_cu={} verify_cu={} proof_bytes={} ok={}",
        kind.name(),
        mode,
        t0 - t1,
        t1 - t2,
        t2 - t3,
        t3 - t4,
        plen,
        res.is_ok()
    );
    if stats != 0 {
        let st = unsafe { &*(stats as *const HashStats) };
        msg!("vcu hash_calls={} hash_bytes={} hash_cu_raw={}", st.calls, st.bytes, st.cu_raw);
    }
    heap_report();
    match res {
        Ok(()) => Ok(()),
        Err(e) => {
            msg!("vcu verify_error={:?}", e);
            Err(ProgramError::Custom(1))
        }
    }
}
