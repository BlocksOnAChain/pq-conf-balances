//! Native test support (not compiled for SBF): real withdraw proofs from the existing prover,
//! the client-side Init payload, a native driver over the same `processor` core the program
//! runs, and a named map of every proof field (for tamper tests).

use alloc::string::String;
use alloc::vec::Vec;

use p3_field::{PrimeCharacteristicRing, PrimeField32};
use pqcb_circuits::common::{Digest, Rand};
use pqcb_circuits::params::params_for;
use pqcb_circuits::apply::{self, ApplyWitness, Note};
use pqcb_circuits::transfer::{self, TransferWitness};
use pqcb_circuits::withdraw::{self, WithdrawWitness};
use pqcb_circuits::{prove_kind, verify_kind, Kind, F};

use crate::config::keccak_slices;
use crate::processor::{init_core, init_tail_core, schedule, write_step_core, StepReport, IX_INIT, IX_INIT_TAIL, SvError};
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

fn withdraw_trace_ctx(rng: &mut Rng, ctx: Digest) -> (p3_matrix::dense::RowMajorMatrix<F>, Vec<F>) {
    let b = 1_000_000 + rng.below(1_000_000) as u64;
    let v = 1 + rng.below(b as usize) as u64;
    let w = WithdrawWitness { sk: rng.rand(), b, r: rng.rand(), v, r_new: rng.rand() };
    withdraw::honest_trace(&withdraw::machine(), &w, ctx)
}

fn withdraw_proof_ctx(rng: &mut Rng, ctx: Digest) -> (Vec<u8>, Vec<F>) {
    let (trace, pubs) = withdraw_trace_ctx(rng, ctx);
    let proof = prove_kind(Kind::Withdraw, &params_for(Kind::Withdraw), trace, &pubs, seed_of(rng));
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

/// 32 seed bytes for the prover's ZK randomness, drawn from `rng` (reproducible tests).
pub fn seed_of(rng: &mut Rng) -> [u8; 32] {
    let mut seed = [0u8; 32];
    for (i, s) in seed.iter_mut().enumerate() {
        *s = (rng.next() >> (i % 8)) as u8;
    }
    seed
}

/// An honest trace of `kind` and its public values, from random witnesses (apply mixes
/// openable notes, a skipped note and a deposit, like the circuit tests). Stage 3c.2: split out
/// of `proof_of` (same draws in the same order) so tests can prove with other prover variants.
pub fn trace_of(kind: u8, rng: &mut Rng) -> (p3_matrix::dense::RowMajorMatrix<F>, Vec<F>) {
    let ctx: Digest = rng.rand();
    match kind {
        KIND_TRANSFER => {
            let b = 1_000_000 + rng.below(1_000_000) as u64;
            let v = 1 + rng.below(b as usize) as u64;
            let w = TransferWitness { sk: rng.rand(), b, r: rng.rand(), v, r_new: rng.rand(), r_o: rng.rand(), k_a: rng.rand() };
            transfer::honest_trace(&transfer::machine(), &w, ctx)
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
            apply::honest_trace(&apply::machine(), &w, ctx)
        }
        _ => withdraw_trace_ctx(rng, ctx),
    }
}

/// A real proof of `kind` (D-011 default parameters) from the kit's prover, and its public
/// values. Witnesses are random but honest (`trace_of`).
pub fn proof_of(kind: u8, rng: &mut Rng) -> (Vec<u8>, Vec<F>) {
    let (trace, pubs) = trace_of(kind, rng);
    let k = crate::processor::circuit_kind(kind.min(KIND_WITHDRAW)).expect("valid kind");
    (prove_kind(k, &params_for(k), trace, &pubs, seed_of(rng)), pubs)
}

/// The reference: exactly what the kit runs (`pqcb_circuits::verify_kind`, i.e.
/// `postcard::from_bytes` + `p3_uni_stark::verify`), for the kind implied by `pubs.len()`.
pub fn reference(proof: &[u8], pubs: &[F]) -> bool {
    let k = crate::processor::circuit_kind(kind_of_pubs(pubs.len())).unwrap();
    verify_kind(k, &params_for(k), proof, pubs).is_ok()
}

pub const CHUNK: usize = 3_800;
pub const QPF: u8 = 6;

/// Init instruction payload (after the tag byte).
/// Refund address the native runs record (D-050); any 32 bytes work natively.
pub const TEST_REFUND: [u8; 32] = [9u8; 32];

/// Init payload (after the tag byte) with the test refund address.
pub fn init_payload(proof: &[u8], pubs: &[F], layout: Layout, table: &[u32], grid: Grid, qpf: u8) -> Vec<u8> {
    init_payload_for(&TEST_REFUND, proof, pubs, layout, table, grid, qpf)
}

/// The Init instruction for `grid`: InitTail when it has a tail chunk (D-071).
pub fn init_tag(grid: Grid) -> u8 {
    if grid.tail > 0 { IX_INIT_TAIL } else { IX_INIT }
}

/// The grid fields of the Init / InitTail payload: chunk_size, first_len, short_idx and (InitTail
/// only) tail_len.
pub fn grid_fields(d: &mut Vec<u8>, grid: Grid) {
    d.extend_from_slice(&(grid.cs as u32).to_le_bytes());
    d.extend_from_slice(&(grid.first as u32).to_le_bytes());
    d.extend_from_slice(&(grid.short as u16).to_le_bytes());
    if grid.tail > 0 {
        d.extend_from_slice(&(grid.tail as u32).to_le_bytes());
    }
}

/// Run the Init instruction `init_tag(grid)` natively.
pub fn init_for(acc: &mut [u8], authority: &[u8; 32], data: &[u8], grid: Grid) -> Result<(), SvError> {
    if grid.tail > 0 { init_tail_core(acc, authority, data) } else { init_core(acc, authority, data) }
}

/// Init payload (after the tag byte): refund [32] first (D-050), then the statement and grid.
/// Send it with `init_tag(grid)`.
pub fn init_payload_for(refund: &[u8; 32], proof: &[u8], pubs: &[F], layout: Layout, table: &[u32], grid: Grid, qpf: u8) -> Vec<u8> {
    let mut d = Vec::new();
    d.extend_from_slice(refund);
    d.push(kind_of_pubs(pubs.len()));
    grid_fields(&mut d, grid);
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
    Grid { first: 0, cs: chunk, len, short: SHORT_LAST, tail: 0 }
}

/// Budget every WriteStep passes in the measured flows (1.4M limit minus a margin for the
/// entrypoint, account access and the write itself).
pub const BUDGET: u32 = 1_380_000;

/// Budget of the WriteStep that lands the tail chunk in Init's transaction (D-071): `BUDGET`
/// less a margin for the account creation and Init in the same transaction.
pub const INIT_TAIL_BUDGET: u32 = 1_330_000;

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
    if init_for(&mut acc, &authority, &init_payload(proof, pubs, layout, &tbl, grid, QPF), grid).is_err() {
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

/// The program's schedule for a valid proof, without running any unit: Init with `table` and
/// `grid` (public values are only counted), then land `order` with `budgets[i]` (the last value
/// repeats) and crank until Verified. Returns the units each step ran and the cranks needed.
/// With a tail chunk (D-071) the tail lands first, in Init's transaction, with
/// `INIT_TAIL_BUDGET`; that step is the first entry of the result and `order` must not list it.
pub fn simulate(kind: u8, n_pubs: usize, layout: Layout, table: &[u32], grid: Grid, order: &[usize], budgets: &[u32]) -> (Vec<Vec<u32>>, usize) {
    simulate_q(kind, n_pubs, layout, table, grid, order, budgets, QPF)
}

/// Init payload the simulations use: test refund, zero hash, zero public values and chunk 0.
pub fn sim_init_data(kind: u8, n_pubs: usize, layout: Layout, table: &[u32], grid: Grid, qpf: u8) -> Vec<u8> {
    let mut d = Vec::new();
    d.extend_from_slice(&TEST_REFUND);
    d.push(kind);
    grid_fields(&mut d, grid);
    d.extend_from_slice(&(grid.len as u32).to_le_bytes());
    d.extend_from_slice(&[0u8; 32]);
    d.push(layout.nb as u8);
    d.push(layout.nr as u8);
    d.push(qpf);
    for t in table {
        d.extend_from_slice(&t.to_le_bytes());
    }
    d.extend_from_slice(&(n_pubs as u16).to_le_bytes());
    d.extend(core::iter::repeat_n(0u8, 4 * n_pubs));
    d.extend(core::iter::repeat_n(0u8, grid.first));
    d
}

/// `simulate` at a chosen queries-per-fold value.
#[allow(clippy::too_many_arguments)]
pub fn simulate_q(kind: u8, n_pubs: usize, layout: Layout, table: &[u32], grid: Grid, order: &[usize], budgets: &[u32], qpf: u8) -> (Vec<Vec<u32>>, usize) {
    let mut acc = alloc::vec![0u8; DATA_OFF + grid.len];
    init_for(&mut acc, &[7u8; 32], &sim_init_data(kind, n_pubs, layout, table, grid, qpf), grid).expect("init");
    let h = &mut acc[..DATA_OFF];
    let mut steps = Vec::new();
    if let Some(t) = grid.tail_index() {
        set_chunk(h, t);
        steps.push(schedule(h, INIT_TAIL_BUDGET as u64, 255, |_, _| Ok(())).0);
    }
    for (k, &i) in order.iter().enumerate() {
        set_chunk(h, i);
        let b = *budgets.get(k).or(budgets.last()).unwrap();
        steps.push(schedule(h, b as u64, 255, |_, _| Ok(())).0);
    }
    // Cranks are step-only transactions, so they get the largest budget of the plan. A schedule
    // that stalls before Verified (a unit that fits no budget) reports usize::MAX.
    let crank_budget = *budgets.iter().max().unwrap_or(&BUDGET);
    let mut cranks = 0;
    while h[O_STATUS] == ST_OPEN {
        let ran = schedule(h, crank_budget as u64, 255, |_, _| Ok(())).0;
        if ran.is_empty() {
            return (steps, usize::MAX);
        }
        steps.push(ran);
        cranks += 1;
    }
    (steps, cranks)
}

/// An upload plan: the grid, the landing order (chunk 0 rides in Init when grid.first > 0) and
/// the cranks the schedule needs after the last chunk (0 = verification completes in the last
/// chunk's transaction).
#[derive(Clone, Debug)]
pub struct Plan {
    pub grid: Grid,
    pub order: Vec<usize>,
    pub cranks: usize,
}

/// Client upload-order policy. The program's scheduler is deterministic (static unit costs,
/// the step's budget), so the client simulates it (`simulate`) and picks the order:
///   1. chunks holding head and tail (T's inputs), then chunks holding opened rows and FRI
///      siblings (R and F inputs), in proof order;
///   2. the Merkle-proof-only chunks; the one sent last is chosen so that no crank is needed
///      after it (fewest cranks, then highest chunk index).
/// With `cap_last = Some(c)`, the grid's short chunk is also placed (every body position is
/// tried) so that the last chunk is at most `c` bytes: the final transaction then has room for
/// the instruction that consumes the session. `budget_last` is the last step's budget.
pub fn plan(kind: u8, n_pubs: usize, layout: Layout, table: &[u32], base: Grid, budget: u32, budget_last: u32, cap_last: Option<usize>) -> Option<Plan> {
    let mut grids = Vec::new();
    match cap_last {
        None => grids.push(base),
        Some(_) => {
            let k0 = (base.first > 0) as usize;
            let kt = (base.tail > 0) as usize;
            for s in (k0..base.n_chunks() - kt).rev() {
                grids.push(Grid { short: s, ..base });
            }
        }
    }
    let mut best: Option<Plan> = None;
    for grid in grids {
        let chunks_of = |s: usize| -> Vec<usize> {
            let (a, b) = (table[s] as usize, table[s + 1] as usize);
            (grid.chunk_of(a)..=grid.chunk_of(b - 1)).collect()
        };
        let start = (grid.first > 0) as usize;
        let tail = grid.tail_index();
        let mut order: Vec<usize> = Vec::new();
        let push = |v: Vec<usize>, order: &mut Vec<usize>| {
            for c in v {
                if c >= start && Some(c) != tail && !order.contains(&c) {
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
        let lasts: Vec<usize> = match cap_last {
            Some(c) => {
                let s = grid.short_index();
                let (a, b) = grid.bounds(s);
                if b - a > c {
                    continue;
                }
                vec![s]
            }
            None => (start..n).rev().filter(|&c| Some(c) != tail).collect(),
        };
        for last in lasts {
            let mut o: Vec<usize> = order.iter().copied().filter(|&c| c != last).collect();
            o.push(last);
            let mut budgets = alloc::vec![budget; o.len()];
            *budgets.last_mut().unwrap() = budget_last;
            let (_, cranks) = simulate(kind, n_pubs, layout, table, grid, &o, &budgets);
            if cranks != usize::MAX && best.as_ref().is_none_or(|p| cranks < p.cranks) {
                best = Some(Plan { grid, order: o, cranks });
            }
            if cranks == 0 {
                return best;
            }
        }
    }
    best
}

/// `plan` without a size cap on the last chunk; returns (order, cranks) for `grid`.
pub fn plan_order(proof: &[u8], pubs: &[F], grid: Grid, budget: u32) -> (Vec<usize>, usize) {
    let (layout, tbl) = sections::compute_offsets(proof).expect("decodes");
    let p = plan(kind_of_pubs(pubs.len()), pubs.len(), layout, &tbl, grid, budget, budget, None).expect("a plan");
    (p.order, p.cranks)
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
