//! 3c.2 review N1 (Stage 3c.3, D-076, devnet demo only): R's columns must be part of the FRI
//! batch combination.
//!
//! The honest controls already catch a verifier that drops R's terms while the prover keeps them
//! (the reduced openings would no longer match the prover's first FRI layer). What they cannot
//! catch is the same omission in code shared by prover and verifier. This test closes that gap
//! with the test-only prover skew `p3_fri::PQCB_NEG_SKEW_ROUND0_MATRIX1` (feature
//! `pqcb-negative-tests`, dev-dependency only): the prover adds one to R's first claimed value at
//! zeta *before* binding it, so the transcript, the Merkle openings and the decoders all stay
//! consistent, and only R's term in the batch combination is wrong. R does not enter the
//! constraint identity, so a verifier that left R's columns out of the batch combination would
//! accept this proof. Both the reference and the streaming verifier must reject it, and the
//! streaming rejection must come from the FRI consistency checks (FOLD / FINAL_POLY_MISMATCH).
//!
//! Run: cargo test --release -p pqcb-stream-verifier --test p2_r_batch -- --nocapture

use core::sync::atomic::Ordering;
use p3_uni_stark::{prove_with_r_layout_for_negative_tests, Proof, RLayout};
use pqcb_circuits::config::{self, KeccakConfig};
use pqcb_circuits::params::params_for;
use pqcb_stream_verifier::config::Val;
use pqcb_stream_verifier::processor::circuit_kind;
use pqcb_stream_verifier::testkit::{chunk_ranges, reference, run_native, seed_of, trace_of, Outcome, Rng, CHUNK};
use pqcb_stream_verifier::units::code;

fn prove(kind: u8, rng: &mut Rng) -> (Vec<u8>, Vec<Val>) {
    let (trace, pubs) = trace_of(kind, rng);
    let k = circuit_kind(kind).unwrap();
    let cfg = config::keccak::make(&params_for(k), &config::domain(k), seed_of(rng));
    let proof = match kind {
        0 => prove_with_r_layout_for_negative_tests(&cfg, &pqcb_circuits::transfer::TransferAir::default(), trace, &pubs, RLayout::P2),
        1 => prove_with_r_layout_for_negative_tests(&cfg, &pqcb_circuits::apply::ApplyAir::default(), trace, &pubs, RLayout::P2),
        _ => prove_with_r_layout_for_negative_tests(&cfg, &pqcb_circuits::withdraw::WithdrawAir::default(), trace, &pubs, RLayout::P2),
    }
    .expect("proving");
    (postcard::to_allocvec(&proof).unwrap(), pubs)
}

fn streaming(proof: &[u8], pubs: &[Val]) -> Outcome {
    let order: Vec<usize> = (0..chunk_ranges(proof.len(), CHUNK).len()).collect();
    run_native(proof, pubs, None, &order).0
}

#[test]
fn r_claim_skew_rejected_by_fri() {
    let mut rng = Rng(0x5eed_00e1);
    for kind in [0u8, 1, 2] {
        // Control: same entry point, no skew.
        p3_fri::PQCB_NEG_SKEW_ROUND0_MATRIX1.store(false, Ordering::SeqCst);
        let (proof, pubs) = prove(kind, &mut rng);
        assert!(reference(&proof, &pubs), "kind {kind}: control, reference");
        assert_eq!(streaming(&proof, &pubs), Outcome::Verified, "kind {kind}: control, streaming");

        // Skewed R claim, bound consistently in the transcript.
        p3_fri::PQCB_NEG_SKEW_ROUND0_MATRIX1.store(true, Ordering::SeqCst);
        let (bad, bad_pubs) = prove(kind, &mut rng);
        p3_fri::PQCB_NEG_SKEW_ROUND0_MATRIX1.store(false, Ordering::SeqCst);
        let p: Proof<KeccakConfig> = postcard::from_bytes(&bad).unwrap();
        assert!(p.opened_values.random.is_some(), "kind {kind}: R opened at zeta");
        assert!(!reference(&bad, &bad_pubs), "kind {kind}: reference accepted a skewed R claim");
        let o = streaming(&bad, &bad_pubs);
        match o {
            Outcome::Rejected { code: c, .. } => assert!(
                [code::FOLD, code::FINAL_POLY_MISMATCH].contains(&c),
                "kind {kind}: expected a FRI consistency rejection, got code {c}"
            ),
            other => panic!("kind {kind}: expected a rejection, got {other:?}"),
        }
        eprintln!("kind {kind}: control verified; skewed R claim rejected (streaming {o:?})");
    }
}
