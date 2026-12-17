//! Native test support (not compiled for SBF): real withdraw proofs from the existing prover,
//! the client-side Init payload, a native driver over the same `processor` core the program
//! runs, and a named map of every proof field (for tamper tests).

use alloc::string::String;
use alloc::vec::Vec;

use p3_field::{PrimeCharacteristicRing, PrimeField32};
use pqcb_circuits::common::{Digest, Rand};
use pqcb_circuits::params::DEFAULT_PARAMS;
use pqcb_circuits::apply::{self, ApplyWitness, Note};
use pqcb_circuits::transfer::{self, TransferWitness};
use pqcb_circuits::withdraw::{self, WithdrawWitness};
use pqcb_circuits::{prove_kind, verify_kind, Kind, F};

use crate::config::keccak_slices;
use crate::processor::{init_core, write_step_core, StepReport};
use crate::sections::{self, Layout};
use crate::state::*;

pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    pub fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn rand(&mut self) -> Rand {
        core::array::from_fn(|_| F::from_u32((self.next() % 2013265921) as u32))
    }
    pub fn shuffle<T>(&mut self, v: &mut [T]) {
        for i in (1..v.len()).rev() {
            let j = self.below(i + 1);
            v.swap(i, j);
        }
    }
}

/// A real withdraw proof (D-011 default parameters) from the kit's prover, and its public values.
pub fn withdraw_proof(rng: &mut Rng) -> (Vec<u8>, Vec<F>) {
    let ctx: Digest = rng.rand();
    withdraw_proof_ctx(rng, ctx)
}

fn withdraw_proof_ctx(rng: &mut Rng, ctx: Digest) -> (Vec<u8>, Vec<F>) {
    let b = 1_000_000 + rng.below(1_000_000) as u64;
    let v = 1 + rng.below(b as usize) as u64;
    let w = WithdrawWitness { sk: rng.rand(), b, r: rng.rand(), v, r_new: rng.rand() };
    let (trace, pubs) = withdraw::honest_trace(&withdraw::machine(), &w, ctx);
    let mut seed = [0u8; 32];
    for (i, s) in seed.iter_mut().enumerate() {
        *s = (rng.next() >> (i % 8)) as u8;
    }
    let proof = prove_kind(Kind::Withdraw, &DEFAULT_PARAMS, trace, &pubs, seed);
    (proof, pubs)
}

/// Session kind byte from the number of public values (withdraw 36, transfer 60, apply 100;
/// the test helpers below use it so one code path serves the three circuits).
pub fn kind_of_pubs(n: usize) -> u8 {
    match n {
        n if n == transfer::N_PUB => KIND_TRANSFER,
        n if n == apply::N_PUB => KIND_APPLY,
        _ => KIND_WITHDRAW,
    }
}

fn seed_of(rng: &mut Rng) -> [u8; 32] {
    let mut seed = [0u8; 32];
    for (i, s) in seed.iter_mut().enumerate() {
        *s = (rng.next() >> (i % 8)) as u8;
    }
    seed
}

/// A real proof of `kind` (D-011 default parameters) from the kit's prover, and its public
/// values. Witnesses are random but honest; apply mixes openable notes, a skipped note and a
/// deposit, like the circuit tests.
pub fn proof_of(kind: u8, rng: &mut Rng) -> (Vec<u8>, Vec<F>) {
    let ctx: Digest = rng.rand();
    match kind {
        KIND_TRANSFER => {
            let b = 1_000_000 + rng.below(1_000_000) as u64;
            let v = 1 + rng.below(b as usize) as u64;
            let w = TransferWitness { sk: rng.rand(), b, r: rng.rand(), v, r_new: rng.rand(), r_o: rng.rand(), k_a: rng.rand() };
            let (trace, pubs) = transfer::honest_trace(&transfer::machine(), &w, ctx);
            (prove_kind(Kind::Transfer, &DEFAULT_PARAMS, trace, &pubs, seed_of(rng)), pubs)
        }
        KIND_APPLY => {
            let n = 1 + rng.below(8);
            let notes = (0..n)
                .map(|i| {
                    let r = rng.rand();
                    if i == 1 {
                        (pqcb_circuits::common::commit_note(rng.next() % 1000, &r), None)
                    } else {
                        let v = 1 + rng.below(100_000) as u64;
                        (pqcb_circuits::common::commit_note(v, &r), Some(Note { v, r }))
                    }
                })
                .collect();
            let w = ApplyWitness { sk: rng.rand(), b: rng.below(1_000_000) as u64, r: rng.rand(), r_new: rng.rand(), notes, deposit: rng.below(5_000) as u64 };
            let (trace, pubs) = apply::honest_trace(&apply::machine(), &w, ctx);
            (prove_kind(Kind::Apply, &DEFAULT_PARAMS, trace, &pubs, seed_of(rng)), pubs)
        }
        _ => withdraw_proof_ctx(rng, ctx),
    }
}

/// The reference: exactly what the kit runs (`pqcb_circuits::verify_kind`, i.e.
/// `postcard::from_bytes` + `p3_uni_stark::verify`), for the kind implied by `pubs.len()`.
pub fn reference(proof: &[u8], pubs: &[F]) -> bool {
    let k = crate::processor::circuit_kind(kind_of_pubs(pubs.len())).unwrap();
    verify_kind(k, &DEFAULT_PARAMS, proof, pubs).is_ok()
}

pub const CHUNK: usize = 3_800;
pub const QPF: u8 = 6;

/// Init instruction payload (after the tag byte).
pub fn init_payload(proof: &[u8], pubs: &[F], layout: Layout, table: &[u32], grid: Grid, qpf: u8) -> Vec<u8> {
    let mut d = Vec::new();
    d.push(kind_of_pubs(pubs.len()));
    d.extend_from_slice(&(grid.cs as u32).to_le_bytes());
    d.extend_from_slice(&(grid.first as u32).to_le_bytes());
    d.extend_from_slice(&(proof.len() as u32).to_le_bytes());
    d.extend_from_slice(&keccak_slices(&[proof]));
    d.push(layout.nb as u8);
    d.push(layout.nr as u8);
    d.push(qpf);
    for t in table {
        d.extend_from_slice(&t.to_le_bytes());
    }
    d.extend_from_slice(&(pubs.len() as u16).to_le_bytes());
    for p in pubs {
        d.extend_from_slice(&p.as_canonical_u32().to_le_bytes());
    }
    d.extend_from_slice(&proof[..grid.first]);
    d
}

/// Uniform grid of `chunk`-byte chunks (no data in Init).
pub fn uniform(len: usize, chunk: usize) -> Grid {
    Grid { first: 0, cs: chunk, len }
}

/// Budget every WriteStep passes in the measured flows (1.4M limit minus a margin for the
/// entrypoint, account access and the write itself).
pub const BUDGET: u32 = 1_380_000;

/// WriteStep payload (after the tag byte).
pub fn step_payload(offset: usize, max_units: u8, budget: u32, bytes: &[u8]) -> Vec<u8> {
    let mut d = Vec::with_capacity(9 + bytes.len());
    d.extend_from_slice(&(offset as u32).to_le_bytes());
    d.push(max_units);
    d.extend_from_slice(&budget.to_le_bytes());
    d.extend_from_slice(bytes);
    d
}

pub fn chunk_ranges(len: usize, chunk: usize) -> Vec<(usize, usize)> {
    uniform(len, chunk).ranges()
}

/// Outcome of a native streaming run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// Init refused the table/payload (the client could not start a session).
    InitRefused,
    Verified,
    Rejected { unit: u32, code: u32 },
    /// Still open after every chunk and all cranks (e.g. a chunk never landed).
    Incomplete,
}

/// Run a session natively: Init with `table` (canonical if None), write the chunks listed in
/// `order` (indices into the chunk list; chunks not listed are never written), then crank.
pub fn run_native(proof: &[u8], pubs: &[F], table: Option<(Layout, Vec<u32>)>, order: &[usize]) -> (Outcome, Vec<StepReport>) {
    let (o, reps, _) = run_native_with(proof, pubs, table, order, uniform(proof.len(), CHUNK), u32::MAX);
    (o, reps)
}

/// As `run_native`, with a chunk grid (chunk 0 rides in Init when `grid.first > 0`; `order`
/// then lists the other chunks) and the per-step CU budget the program schedules against.
/// Returns the number of cranks (empty steps) needed after the last chunk.
pub fn run_native_with(
    proof: &[u8],
    pubs: &[F],
    table: Option<(Layout, Vec<u32>)>,
    order: &[usize],
    grid: Grid,
    budget: u32,
) -> (Outcome, Vec<StepReport>, usize) {
    let authority = [7u8; 32];
    let Some((layout, tbl)) = table.or_else(|| sections::compute_offsets(proof)) else {
        return (Outcome::InitRefused, Vec::new(), 0);
    };
    let mut acc = alloc::vec![0u8; DATA_OFF + proof.len()];
    if init_core(&mut acc, &authority, &init_payload(proof, pubs, layout, &tbl, grid, QPF)).is_err() {
        return (Outcome::InitRefused, Vec::new(), 0);
    }
    let ranges = grid.ranges();
    let cfg = crate::processor::cfg_for(kind_of_pubs(pubs.len()));
    let mut reps = Vec::new();
    for &i in order {
        let (a, b) = ranges[i];
        match write_step_core(Some(&cfg), &mut acc, &authority, &step_payload(a, 255, budget, &proof[a..b])) {
            Ok(r) => {
                let st = r.status;
                reps.push(r);
                if st != ST_OPEN {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let mut cranks = 0;
    loop {
        if acc[O_STATUS] != ST_OPEN {
            break;
        }
        match write_step_core(Some(&cfg), &mut acc, &authority, &step_payload(0, 255, budget, &[])) {
            Ok(r) => {
                let progressed = !r.ran.is_empty();
                reps.push(r);
                if !progressed {
                    break;
                }
                cranks += 1;
            }
            Err(_) => break,
        }
    }
    let out = match acc[O_STATUS] {
        ST_VERIFIED => Outcome::Verified,
        ST_REJECTED => Outcome::Rejected { unit: acc[O_REJECT_UNIT] as u32, code: rd_u32(&acc, O_REJECT_CODE) },
        _ => Outcome::Incomplete,
    };
    (out, reps, cranks)
}

/// Client upload-order policy. The program's scheduler is deterministic (static unit costs,
/// the step's budget), so the client can simulate it natively and pick the order.
///   1. chunks holding head and tail (T's inputs), then chunks holding opened rows and FRI
///      siblings (R and F inputs), in proof order;
///   2. the Merkle-proof-only chunks; the one sent last is chosen, by simulation, so that no
///      crank is needed after it (fewest cranks, then lowest chunk index, if none reaches 0).
/// Returns (order, cranks the simulation needed).
pub fn plan_order(proof: &[u8], pubs: &[F], grid: Grid, budget: u32) -> (Vec<usize>, usize) {
    let (layout, tbl) = sections::compute_offsets(proof).expect("decodes");
    let chunks_of = |s: usize| -> Vec<usize> {
        let (a, b) = (tbl[s] as usize, tbl[s + 1] as usize);
        (grid.chunk_of(a)..=grid.chunk_of(b - 1)).collect()
    };
    let start = if grid.first > 0 { 1 } else { 0 };
    let mut order: Vec<usize> = Vec::new();
    let mut push = |v: Vec<usize>, order: &mut Vec<usize>| {
        for c in v {
            if c >= start && !order.contains(&c) {
                order.push(c);
            }
        }
    };
    push(chunks_of(layout.head()), &mut order);
    push(chunks_of(layout.tail()), &mut order);
    for b in 0..layout.nb {
        push(chunks_of(layout.rows(b)), &mut order);
    }
    for r in 0..layout.nr {
        push(chunks_of(layout.sib(r)), &mut order);
    }
    let n = grid.n_chunks();
    push((start..n).collect(), &mut order);
    // Candidates for the last chunk: those after the rows/siblings phase.
    let mut best: Option<(usize, Vec<usize>)> = None;
    for last in (start..n).rev() {
        let mut o: Vec<usize> = order.iter().copied().filter(|&c| c != last).collect();
        o.push(last);
        let (out, _, cranks) = run_native_with(proof, pubs, None, &o, grid, budget);
        if out != Outcome::Verified {
            continue;
        }
        if best.as_ref().is_none_or(|(c, _)| cranks < *c) {
            best = Some((cranks, o));
        }
        if cranks == 0 {
            break;
        }
    }
    let (c, o) = best.expect("some order verifies");
    (o, c)
}

/// Every named proof field as a byte range, from re-serializing each field of each section
/// (postcard concatenates fields, so cumulative lengths are the field boundaries).
pub fn field_map(proof: &[u8]) -> Vec<(String, usize, usize)> {
    use alloc::format;
    let (layout, t) = sections::compute_offsets(proof).expect("decodes");
    let t: Vec<usize> = t.iter().map(|&x| x as usize).collect();
    let mut out = Vec::new();
    let mut push = |name: String, start: &mut usize, len: usize| {
        out.push((name, *start, *start + len));
        *start += len;
    };
    let ser = |v: &dyn erased::Ser| v.len();
    let head = sections::parse_head(&proof[t[0]..t[1]], layout.nb).unwrap();
    let mut s = t[0];
    push("head.commitments".into(), &mut s, ser(&head.commitments));
    push("head.opened_values".into(), &mut s, ser(&head.opened_values));
    push("head.rand_opened".into(), &mut s, ser(&head.rand_opened));
    push("head.batch_pow_witness".into(), &mut s, ser(&head.batch_pow_witness));
    push("head.commit_phase_commits".into(), &mut s, ser(&head.commit_phase_commits));
    push("head.commit_pow_witnesses".into(), &mut s, ser(&head.commit_pow_witnesses));
    let l = t[1] - s;
    push("head.input_openings_len".into(), &mut s, l);
    for b in 0..layout.nb {
        let i = layout.rows(b);
        push(format!("in{b}.opened_rows"), &mut t[i].clone(), t[i + 1] - t[i]);
        let i = layout.iprf(b);
        let p = sections::parse_iprf(&proof[t[i]..t[i + 1]]).unwrap();
        let mut s = t[i];
        push(format!("in{b}.salts"), &mut s, ser(&p.0));
        let l = t[i + 1] - s;
        push(format!("in{b}.merkle_nodes"), &mut s, l);
    }
    for r in 0..layout.nr {
        let i = layout.sib(r);
        let mut s = t[i];
        if r == 0 {
            push("cp.len".into(), &mut s, ser(&layout.nr));
        }
        let l = t[i + 1] - s;
        push(format!("cp{r}.sibling_values"), &mut s, l);
        let i = layout.cprf(r);
        let p = sections::parse_cprf(&proof[t[i]..t[i + 1]]).unwrap();
        let mut s = t[i];
        push(format!("cp{r}.salts"), &mut s, ser(&p.0));
        let l = t[i + 1] - s;
        push(format!("cp{r}.merkle_nodes"), &mut s, l);
    }
    let i = layout.tail();
    let tail = sections::parse_tail(&proof[t[i]..t[i + 1]]).unwrap();
    let mut s = t[i];
    push("tail.final_poly".into(), &mut s, ser(&tail.final_poly));
    push("tail.query_pow_witness".into(), &mut s, ser(&tail.query_pow_witness));
    push("tail.degree_bits".into(), &mut s, ser(&tail.degree_bits));
    push("tail.ood_pow_witness".into(), &mut s, ser(&tail.ood_pow_witness));
    out.retain(|(_, a, b)| b > a);
    out
}

mod erased {
    pub trait Ser {
        fn len(&self) -> usize;
    }
    impl<T: serde::Serialize> Ser for T {
        fn len(&self) -> usize {
            postcard::to_allocvec(self).expect("serialize").len()
        }
    }
}
