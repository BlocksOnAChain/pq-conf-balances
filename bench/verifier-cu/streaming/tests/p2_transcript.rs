//! P2 (Stage 3c.2, D-076, devnet demo only): the randomisation polynomial R committed in the
//! trace's Merkle tree and bound in the first transcript step. Plus the 3c.1 review's S2 item:
//! missing, extra and short salts at the proof level.
//!
//! On real proofs of all three kinds, each case below must be rejected by both the reference
//! verifier (`pqcb_circuits::verify_kind`, i.e. the patched `p3_uni_stark::verify`) and the
//! streaming verifier (native run of the program's processor):
//! - a tampered R opening: R(zeta) in the opened values, R's columns in the opened trace+R rows,
//!   and R's random-codeword values;
//! - R committed separately (the layout-1 / upstream format, built by the test-only prover
//!   variant `RLayout::SeparateTree`) fed to the layout-2 verifier;
//! - challenges derived with the old order (layout-2 tree, upstream transcript pattern with the
//!   randomisation step after the quotient, `RLayout::P2TreeOldOrder`);
//! - swapped commitments (trace <-> quotient) and a re-added separate R commitment;
//! - S2: one salt removed, one salt added, one salt shortened, in the combined trace+R batch,
//!   the quotient batch and a FRI commit-phase round; the proof is re-encoded whole, so the
//!   section table is recomputed and every case decodes (checked) before it is rejected.
//!
//! Controls: the test-only prover entry point with `RLayout::P2` gives proofs both verifiers
//! accept, so the rejections come from the variant, not from the entry point.
//!
//! Run: cargo test --release -p pqcb-stream-verifier --test p2_transcript -- --nocapture

use p3_field::PrimeCharacteristicRing;
use p3_uni_stark::{prove_with_r_layout_for_negative_tests, Proof, RLayout};
use pqcb_circuits::config::{self, Challenge, KeccakConfig};
use pqcb_circuits::params::params_for;
use pqcb_stream_verifier::config::Val;
use pqcb_stream_verifier::processor::circuit_kind;
use pqcb_stream_verifier::sections;
use pqcb_stream_verifier::testkit::{chunk_ranges, reference, run_native, seed_of, trace_of, Outcome, Rng, CHUNK};
use pqcb_stream_verifier::units::code;

type P = Proof<KeccakConfig>;

fn prove_variant(kind: u8, rng: &mut Rng, layout: RLayout) -> (Vec<u8>, Vec<Val>) {
    let (trace, pubs) = trace_of(kind, rng);
    let k = circuit_kind(kind).unwrap();
    let cfg = config::keccak::make(&params_for(k), &config::domain(k), seed_of(rng));
    let proof = match kind {
        0 => prove_with_r_layout_for_negative_tests(&cfg, &pqcb_circuits::transfer::TransferAir::default(), trace, &pubs, layout),
        1 => prove_with_r_layout_for_negative_tests(&cfg, &pqcb_circuits::apply::ApplyAir::default(), trace, &pubs, layout),
        _ => prove_with_r_layout_for_negative_tests(&cfg, &pqcb_circuits::withdraw::WithdrawAir::default(), trace, &pubs, layout),
    }
    .expect("proving");
    (postcard::to_allocvec(&proof).unwrap(), pubs)
}

fn de(bytes: &[u8]) -> P {
    postcard::from_bytes(bytes).unwrap()
}

fn ser(p: &P) -> Vec<u8> {
    postcard::to_allocvec(p).unwrap()
}

fn streaming(proof: &[u8], pubs: &[Val]) -> Outcome {
    let order: Vec<usize> = (0..chunk_ranges(proof.len(), CHUNK).len()).collect();
    run_native(proof, pubs, None, &order).0
}

/// Both verifiers reject. With `decodes`, the streaming rejection must also come from a check
/// after decoding (not a decode error or a refused Init), i.e. the case got past the decoders.
fn both_reject(name: &str, proof: &[u8], pubs: &[Val], decodes: bool) -> Outcome {
    assert!(!reference(proof, pubs), "{name}: reference accepted");
    let o = streaming(proof, pubs);
    assert_ne!(o, Outcome::Verified, "{name}: streaming accepted");
    if decodes {
        assert!(sections::compute_offsets(proof).is_some(), "{name}: section table");
        match o {
            Outcome::Rejected { code: c, .. } => assert!(
                ![code::DECODE_HEAD, code::DECODE_INPUT, code::DECODE_CP, code::DECODE_TAIL].contains(&c),
                "{name}: rejected by a decoder ({c})"
            ),
            other => panic!("{name}: expected a check rejection, got {other:?}"),
        }
    }
    eprintln!("  {name}: rejected (streaming {o:?})");
    o
}

fn bump(c: &mut Challenge) {
    *c += Challenge::ONE;
}

#[test]
fn p2_transcript_and_salt_negatives() {
    let mut rng = Rng(0x5eed_0076);
    let mut negatives = 0usize;
    for kind in [0u8, 1, 2] {
        // Control: the test-only entry point with the real layout verifies in both.
        let (proof, pubs) = prove_variant(kind, &mut rng, RLayout::P2);
        assert!(reference(&proof, &pubs), "kind {kind}: P2 control, reference");
        assert_eq!(streaming(&proof, &pubs), Outcome::Verified, "kind {kind}: P2 control, streaming");
        let honest = de(&proof);
        assert!(honest.commitments.random.is_none(), "layout 2 has no separate R commitment");
        assert!(honest.opened_values.random.is_some(), "R is opened at zeta");
        let fri = &honest.opening_proof.1;
        assert_eq!(fri.input_openings.len(), 2, "batches: trace+R, quotient");
        let trace_w = honest.opened_values.trace_local.len();
        let d = <Challenge as p3_field::BasedVectorSpace<Val>>::DIMENSION;
        let rc = config::NUM_RANDOM_CODEWORDS;
        // Batch 0 opens two matrices per query: trace (+ its random codewords) and R.
        for q in &fri.input_openings[0].opened_values {
            assert_eq!(q.len(), 2);
            assert_eq!(q[0].len(), trace_w + rc);
            assert_eq!(q[1].len(), d + rc);
        }
        eprintln!("kind {kind}: P2 control verified, {} B", proof.len());

        // 1a. R(zeta) in the opened values.
        let mut p = de(&proof);
        bump(&mut p.opened_values.random.as_mut().unwrap()[0]);
        both_reject(&format!("kind {kind} R(zeta) tampered"), &ser(&p), &pubs, true);
        negatives += 1;
        // 1b. R's columns in the opened trace+R rows (first and last query, first and last R column).
        let nq = fri.input_openings[0].opened_values.len();
        for q in [0, nq - 1] {
            for j in [0, d + rc - 1] {
                let mut p = de(&proof);
                p.opening_proof.1.input_openings[0].opened_values[q][1][j] += Val::ONE;
                both_reject(&format!("kind {kind} R row q{q} col{j} tampered"), &ser(&p), &pubs, true);
                negatives += 1;
            }
        }
        // 1c. R's random-codeword opening at zeta (round 0, matrix 1, point 0).
        let mut p = de(&proof);
        assert_eq!(p.opening_proof.0[0].len(), 2, "random openings: trace and R in round 0");
        bump(&mut p.opening_proof.0[0][1][0][0]);
        both_reject(&format!("kind {kind} R random-codeword opening tampered"), &ser(&p), &pubs, true);
        negatives += 1;

        // 2. R committed separately (layout 1 / upstream format) fed to the layout-2 verifier.
        let (l1, l1_pubs) = prove_variant(kind, &mut rng, RLayout::SeparateTree);
        let l1p = de(&l1);
        assert!(l1p.commitments.random.is_some(), "layout-1 proof carries a separate R commitment");
        assert_eq!(l1p.opening_proof.1.input_openings.len(), 3, "layout 1: R, trace, quotient");
        both_reject(&format!("kind {kind} layout-1 proof (R in its own tree)"), &l1, &l1_pubs, true);
        negatives += 1;
        // ...and with its separate commitment dropped, so it passes the shape check.
        let mut l1s = de(&l1);
        l1s.commitments.random = None;
        both_reject(&format!("kind {kind} layout-1 proof, R commitment dropped"), &ser(&l1s), &l1_pubs, true);
        negatives += 1;

        // 3. Layout-2 tree, challenges derived with the old (upstream) order.
        let (old, old_pubs) = prove_variant(kind, &mut rng, RLayout::P2TreeOldOrder);
        let oldp = de(&old);
        assert!(oldp.commitments.random.is_none());
        assert_eq!(oldp.opening_proof.1.input_openings.len(), 2, "old-order proof has the layout-2 tree");
        both_reject(&format!("kind {kind} old transcript order"), &old, &old_pubs, true);
        negatives += 1;

        // 4. Swapped commitments, and a re-added separate R commitment.
        let mut p = de(&proof);
        core::mem::swap(&mut p.commitments.trace, &mut p.commitments.quotient_chunks);
        both_reject(&format!("kind {kind} trace/quotient commitments swapped"), &ser(&p), &pubs, true);
        negatives += 1;
        let mut p = de(&proof);
        p.commitments.random = Some(p.commitments.trace.clone());
        both_reject(&format!("kind {kind} separate R commitment re-added"), &ser(&p), &pubs, true);
        negatives += 1;

        // 5. S2 (3c.1 review): missing, extra and short salts, re-encoded whole.
        for b in 0..2 {
            for q in [0, nq - 1] {
                let mut p = de(&proof);
                p.opening_proof.1.input_openings[b].opening_proof.0[q].pop();
                both_reject(&format!("kind {kind} in{b} q{q} salt missing"), &ser(&p), &pubs, true);
                let mut p = de(&proof);
                let s = p.opening_proof.1.input_openings[b].opening_proof.0[q][0].clone();
                p.opening_proof.1.input_openings[b].opening_proof.0[q].push(s);
                both_reject(&format!("kind {kind} in{b} q{q} salt extra"), &ser(&p), &pubs, true);
                let mut p = de(&proof);
                p.opening_proof.1.input_openings[b].opening_proof.0[q][0].pop();
                both_reject(&format!("kind {kind} in{b} q{q} salt short"), &ser(&p), &pubs, true);
                negatives += 3;
            }
        }
        for q in [0, nq - 1] {
            let mut p = de(&proof);
            p.opening_proof.1.commit_phase_openings[0].opening_proof.0[q].pop();
            both_reject(&format!("kind {kind} cp0 q{q} salt missing"), &ser(&p), &pubs, true);
            let mut p = de(&proof);
            let s = p.opening_proof.1.commit_phase_openings[0].opening_proof.0[q][0].clone();
            p.opening_proof.1.commit_phase_openings[0].opening_proof.0[q].push(s);
            both_reject(&format!("kind {kind} cp0 q{q} salt extra"), &ser(&p), &pubs, true);
            let mut p = de(&proof);
            p.opening_proof.1.commit_phase_openings[0].opening_proof.0[q][0].pop();
            both_reject(&format!("kind {kind} cp0 q{q} salt short"), &ser(&p), &pubs, true);
            negatives += 3;
        }
    }
    eprintln!("P2 + S2 negatives rejected by both verifiers: {negatives}");
}
