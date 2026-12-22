//! Security regression test (D-038): Plonky3 0.8.0's own soundness calculator
//! (`p3_uni_stark::StarkSecurityParams::from_air`, `ConjecturedSecurity`, `ProvenSecurity`,
//! backed by p3-security 0.8.0) on each pqcb circuit at the configured parameters
//! (each kind at its own `params::params_for(kind)` (D-068), `config::Challenge`,
//! `config::NUM_RANDOM_CODEWORDS`).
//!
//! Fails if any circuit's conjectured security is below 128 bits. Prints proven bits (they are
//! below 128 at the default parameters; the proven-128 tier needs a degree-8 field, see
//! `old_and_proven_tiers_for_reference`).
//!
//! Inputs, as in `circuits/examples/security_sweep.rs` (exp/pq-alternatives):
//! - trace domain: the honest trace height of each circuit; degree_bits: read from a real proof;
//! - modulus bits: floor(log2 |challenge field|) = floor(D * log2 p);
//! - collision resistance: 128 (Keccak-256 Merkle commitments, classical birthday bound);
//! - max_combo 2 (local + next rotations); hiding openings with NUM_RANDOM_CODEWORDS codewords;
//! - grinding: query/commit PoW in the FRI regime, batch-combination and out-of-domain PoW sites.
//!
//! Run: cargo test --release -p pqcb-circuits --test security -- --nocapture

use p3_air::symbolic::AirLayout;
use p3_baby_bear::BabyBear;
use p3_field::coset::TwoAdicMultiplicativeCoset;
use p3_field::extension::BinomialExtensionField;
use p3_field::{BasedVectorSpace, ExtensionField, PrimeCharacteristicRing, PrimeField32};
use p3_fri::FriParameters;
use p3_matrix::Matrix;
use p3_uni_stark::{ConjecturedSecurity, OpeningShape, Proof, ProvenSecurity, StarkSecurityParams};
use pqcb_circuits::apply::{self, ApplyWitness, Note};
use pqcb_circuits::common::*;
use pqcb_circuits::config::{self, Challenge};
use pqcb_circuits::params::{params_for, ProofParams};
use pqcb_circuits::transfer::{self, TransferWitness};
use pqcb_circuits::withdraw::{self, WithdrawWitness};
use pqcb_circuits::{prove_kind, AnyAir, Kind, F};

const TARGET_BITS: usize = 128;
/// Proven-security floor of the stage 3b gate (stage3b-agent-rules.md: 128 conjectured, 75 proven).
const PROVEN_FLOOR_BITS: usize = 75;
const COLLISION_BITS: usize = 128;

fn rand_elems(seed: u32) -> Rand {
    core::array::from_fn(|i| F::from_u32(seed.wrapping_mul(2654435761).wrapping_add(i as u32 * 97) % 2013265921))
}

fn trace_for(kind: Kind) -> (p3_matrix::dense::RowMajorMatrix<F>, Vec<F>) {
    let ctx = rand_elems(99);
    match kind {
        Kind::Transfer => {
            let w = TransferWitness { sk: rand_elems(1), b: 1_000_000, r: rand_elems(2), v: 250_000, r_new: rand_elems(3), r_o: rand_elems(4), k_a: rand_elems(5) };
            transfer::honest_trace(&transfer::machine(), &w, ctx)
        }
        Kind::Withdraw => {
            let w = WithdrawWitness { sk: rand_elems(1), b: 1_000_000, r: rand_elems(2), v: 100_000, r_new: rand_elems(3) };
            withdraw::honest_trace(&withdraw::machine(), &w, ctx)
        }
        Kind::Apply => {
            let notes = (0..8)
                .map(|i| {
                    let r = rand_elems(10 + i);
                    (commit_note(1000 + i as u64, &r), Some(Note { v: 1000 + i as u64, r }))
                })
                .collect();
            let w = ApplyWitness { sk: rand_elems(1), b: 1_000_000, r: rand_elems(2), r_new: rand_elems(3), notes, deposit: 0 };
            apply::honest_trace(&apply::machine(), &w, ctx)
        }
    }
}

/// floor(log2 |EF|) for a degree-D extension of BabyBear.
fn modulus_bits<EF: BasedVectorSpace<BabyBear>>() -> usize {
    let d = <EF as BasedVectorSpace<BabyBear>>::DIMENSION as f64;
    (d * (BabyBear::ORDER_U32 as f64).log2()).floor() as usize
}

#[derive(Debug, Clone, Copy)]
struct Bits {
    conjectured: usize,
    proven: usize,
    proven_udr: usize,
    proven_ldr: usize,
}

/// Plonky3's calculator for `kind` with challenge field `EF`, FRI/PoW parameters `p`, `nrc`
/// random codewords, a trace of 2^log_rows rows and a proof of `degree_bits`.
fn bits<EF>(kind: Kind, p: &ProofParams, nrc: usize, log_rows: usize, degree_bits: usize) -> Bits
where
    EF: ExtensionField<BabyBear> + BasedVectorSpace<BabyBear>,
{
    let fri = FriParameters {
        log_blowup: p.log_blowup,
        log_final_poly_len: p.log_final_poly_len,
        max_log_arity: p.max_log_arity,
        num_queries: p.num_queries(),
        batch_proof_of_work_bits: p.batch_pow_bits,
        commit_proof_of_work_bits: p.commit_pow_bits,
        query_proof_of_work_bits: p.grinding_bits,
        mmcs: (),
    };
    let grinding = p3_security::GrindingSites { out_of_domain: p.ood_pow_bits, ..fri.grinding_sites() };
    let air = AnyAir::new(kind);
    macro_rules! mk {
        ($a:expr) => {
            StarkSecurityParams::from_air::<BabyBear, EF, _>(
                fri.security_regime(),
                $a,
                AirLayout::from_air::<BabyBear>($a),
                TwoAdicMultiplicativeCoset::new(BabyBear::ONE, log_rows).unwrap(),
                modulus_bits::<EF>(),
                COLLISION_BITS,
                2,
                OpeningShape::hiding(nrc),
                grinding,
            )
        };
    }
    let sp = match &air {
        AnyAir::Transfer(a) => mk!(a),
        AnyAir::Apply(a) => mk!(a),
        AnyAir::Withdraw(a) => mk!(a),
    };
    let conjectured = ConjecturedSecurity::compute_from_params(&sp, degree_bits).security_bits;
    let pr = ProvenSecurity::compute_from_proof(degree_bits, &sp);
    Bits { conjectured, proven: pr.security_bits(), proven_udr: pr.unique_decoding_bits, proven_ldr: pr.list_decoding_bits }
}

/// (log_rows, degree_bits of a real proof at the kind's own parameters) for `kind`.
fn shape(kind: Kind) -> (usize, usize) {
    let (trace, pubs) = trace_for(kind);
    let log_rows = trace.height().trailing_zeros() as usize;
    let proof = prove_kind(kind, &params_for(kind), trace, &pubs, [7u8; 32]);
    let p: Proof<config::KeccakConfig> = postcard::from_bytes(&proof).unwrap();
    (log_rows, p.degree_bits)
}

#[test]
fn configured_params_reach_128_bits_conjectured() {
    let mut failures = Vec::new();
    for kind in Kind::all() {
        let p = params_for(kind);
        let (log_rows, degree_bits) = shape(kind);
        let b = bits::<Challenge>(kind, &p, config::NUM_RANDOM_CODEWORDS, log_rows, degree_bits);
        println!(
            "{:8} config {} | ext degree {} | modulus bits {} | queries {} | random codewords {}",
            kind.name(),
            p.label(),
            <Challenge as BasedVectorSpace<BabyBear>>::DIMENSION,
            modulus_bits::<Challenge>(),
            p.num_queries(),
            config::NUM_RANDOM_CODEWORDS
        );
        println!(
            "{:8} log_rows {:2} degree_bits {:2} | conjectured {:3} | proven {:3} (UDR {}, LDR {})",
            kind.name(),
            log_rows,
            degree_bits,
            b.conjectured,
            b.proven,
            b.proven_udr,
            b.proven_ldr
        );
        if b.conjectured < TARGET_BITS {
            failures.push(format!("{}: conjectured {} < {}", kind.name(), b.conjectured, TARGET_BITS));
        }
        if b.proven < PROVEN_FLOOR_BITS {
            failures.push(format!("{}: proven {} < {}", kind.name(), b.proven, PROVEN_FLOOR_BITS));
        }
    }
    assert!(failures.is_empty(), "Plonky3-calculated security below target: {failures:?}");
}

/// Reference rows, not a gate: the pre-fix config (degree 4, blowup 32, 22 queries, no site
/// grinding) and the proven-128 tier (degree 8, blowup 128, 32 queries). Uses the same trace
/// shapes as the configured parameters (degree_bits = log_rows + 1 under ZK, as at the default).
#[test]
fn old_and_proven_tiers_for_reference() {
    let old = ProofParams { log_blowup: 5, target_bits: 128, batch_pow_bits: 0, commit_pow_bits: 0, ood_pow_bits: 0, ..params_for(Kind::Transfer) };
    let p128 = ProofParams { log_blowup: 7, target_bits: 7 * 32 + 20, batch_pow_bits: 0, commit_pow_bits: 0, ood_pow_bits: 0, ..params_for(Kind::Transfer) };
    assert_eq!(old.num_queries(), 22);
    assert_eq!(p128.num_queries(), 32);
    for kind in Kind::all() {
        let (log_rows, degree_bits) = shape(kind);
        let o = bits::<BinomialExtensionField<BabyBear, 4>>(kind, &old, 4, log_rows, degree_bits);
        let t = bits::<BinomialExtensionField<BabyBear, 8>>(kind, &p128, 8, log_rows, degree_bits);
        println!("{:8} old ext4 b32 q22      : conjectured {:3} proven {:3}", kind.name(), o.conjectured, o.proven);
        println!("{:8} tier ext8 b128 q32 g20: conjectured {:3} proven {:3}", kind.name(), t.conjectured, t.proven);
        // The old config must fail the gate above; if Plonky3's calculator ever changes so that it
        // passes, this test flags it for review.
        assert!(o.conjectured < TARGET_BITS, "{}: old config now computes {} bits", kind.name(), o.conjectured);
    }
}
