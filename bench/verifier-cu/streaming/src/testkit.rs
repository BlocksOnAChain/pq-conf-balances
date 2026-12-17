//! Native test support (not compiled for SBF): real withdraw proofs from the existing prover,
//! the client-side Init payload, a native driver over the same `processor` core the program
//! runs, and a named map of every proof field (for tamper tests).

use alloc::string::String;
use alloc::vec::Vec;

use p3_field::{PrimeCharacteristicRing, PrimeField32};
use pqcb_circuits::common::{Digest, Rand};
use pqcb_circuits::params::DEFAULT_PARAMS;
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

/// The reference: exactly what the kit runs (`pqcb_circuits::verify_kind`, i.e.
/// `postcard::from_bytes` + `p3_uni_stark::verify`).
pub fn reference(proof: &[u8], pubs: &[F]) -> bool {
    verify_kind(Kind::Withdraw, &DEFAULT_PARAMS, proof, pubs).is_ok()
}

pub const CHUNK: usize = 3_800;
pub const QPF: u8 = 6;

/// Init instruction payload (after the tag byte).
pub fn init_payload(proof: &[u8], pubs: &[F], layout: Layout, table: &[u32], chunk: usize, qpf: u8) -> Vec<u8> {
    let mut d = Vec::new();
    d.push(KIND_WITHDRAW);
    d.extend_from_slice(&(chunk as u32).to_le_bytes());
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
    d
}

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
    (0..len.div_ceil(chunk)).map(|i| (i * chunk, ((i + 1) * chunk).min(len))).collect()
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
    let authority = [7u8; 32];
    let Some((layout, tbl)) = table.or_else(|| sections::compute_offsets(proof)) else {
        return (Outcome::InitRefused, Vec::new());
    };
    let mut acc = alloc::vec![0u8; DATA_OFF + proof.len()];
    if init_core(&mut acc, &authority, &init_payload(proof, pubs, layout, &tbl, CHUNK, QPF)).is_err() {
        return (Outcome::InitRefused, Vec::new());
    }
    let ranges = chunk_ranges(proof.len(), CHUNK);
    let cfg = crate::processor::cfg();
    let mut reps = Vec::new();
    for &i in order {
        let (a, b) = ranges[i];
        match write_step_core(Some(&cfg), &mut acc, &authority, &step_payload(a, 255, u32::MAX, &proof[a..b])) {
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
    loop {
        if acc[O_STATUS] != ST_OPEN {
            break;
        }
        match write_step_core(Some(&cfg), &mut acc, &authority, &step_payload(0, 255, u32::MAX, &[])) {
            Ok(r) => {
                let progressed = !r.ran.is_empty();
                reps.push(r);
                if !progressed {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let out = match acc[O_STATUS] {
        ST_VERIFIED => Outcome::Verified,
        ST_REJECTED => Outcome::Rejected { unit: acc[O_REJECT_UNIT] as u32, code: rd_u32(&acc, O_REJECT_CODE) },
        _ => Outcome::Incomplete,
    };
    (out, reps)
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
        let i = layout.input(b);
        let o = sections::parse_input(&proof[t[i]..t[i + 1]]).unwrap();
        let mut s = t[i];
        push(format!("in{b}.opened_rows"), &mut s, ser(&o.opened_values));
        push(format!("in{b}.salts"), &mut s, ser(&o.opening_proof.0));
        let l = t[i + 1] - s;
        push(format!("in{b}.merkle_nodes"), &mut s, l);
    }
    for r in 0..layout.nr {
        let i = layout.cp(r);
        let c = sections::parse_cp(&proof[t[i]..t[i + 1]], r, layout.nr).unwrap();
        let mut s = t[i];
        if r == 0 {
            push("cp.len".into(), &mut s, ser(&layout.nr));
        }
        push(format!("cp{r}.sibling_values"), &mut s, ser(&c.sibling_values));
        push(format!("cp{r}.salts"), &mut s, ser(&c.opening_proof.0));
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
