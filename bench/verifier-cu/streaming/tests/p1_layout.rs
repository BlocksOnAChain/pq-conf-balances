//! P1 (Stage 3c, D-075, devnet demo only): one salt per hashed Merkle leaf.
//!
//! On real proofs of all three kinds:
//! - layout: every input batch opens, per query, exactly one `SALT_ELEMS`-long salt per distinct
//!   matrix height in the batch (one per hashed leaf), and every FRI commit-phase opening exactly
//!   one. At layout 2 (Stage 3c.2, P2, D-076) the batches are 0 = trace + randomisation polynomial
//!   (two matrices of one height in one tree, so one salt) and 1 = quotient chunks (8 matrices of
//!   one height, one salt); each matrix carries its random-codeword columns;
//! - negative: changing one element of any salt (each batch and round, first and last query,
//!   every group) or one opened value of any input batch makes both the reference verifier
//!   (`pqcb_circuits::verify_kind`) and the streaming verifier reject.
//!
//! Tests cannot show that a salt is fresh randomness: an all-zero or reused salt still verifies.
//! The written argument for freshness is in docs/DECISIONS.md D-075.
//!
//! Run: cargo test --release -p pqcb-stream-verifier --test p1_layout -- --nocapture

use std::collections::BTreeSet;

use p3_field::PrimeCharacteristicRing;
use pqcb_stream_verifier::config::Val;
use pqcb_stream_verifier::processor::cfg_for;
use pqcb_stream_verifier::sections::{self, Layout};
use pqcb_stream_verifier::testkit::{chunk_ranges, proof_of, reference, run_native, Outcome, Rng, CHUNK};
use pqcb_stream_verifier::units;

const SALT: usize = pqcb_circuits::config::SALT_ELEMS;

fn ser<T: serde::Serialize>(t: &T) -> Vec<u8> {
    postcard::to_allocvec(t).unwrap()
}

fn tout(kind: u8, proof: &[u8], pubs: &[Val], l: Layout, t: &[u32]) -> units::TOut {
    let sec = |i: usize| &proof[t[i] as usize..t[i + 1] as usize];
    let cfg = cfg_for(kind);
    let head = sections::parse_head(sec(l.head()), l.nb).unwrap();
    let tail = sections::parse_tail(sec(l.tail())).unwrap();
    match kind {
        0 => units::unit_t(&cfg, &pqcb_circuits::transfer::TransferAir::default(), &head, &tail, pubs, l.nb, l.nr),
        1 => units::unit_t(&cfg, &pqcb_circuits::apply::ApplyAir::default(), &head, &tail, pubs, l.nb, l.nr),
        _ => units::unit_t(&cfg, &pqcb_circuits::withdraw::WithdrawAir::default(), &head, &tail, pubs, l.nb, l.nr),
    }
    .expect("honest T")
}

/// `proof` with section `i` replaced by `new` (same length).
fn splice(proof: &[u8], t: &[u32], i: usize, new: &[u8]) -> Vec<u8> {
    let (a, b) = (t[i] as usize, t[i + 1] as usize);
    assert_eq!(b - a, new.len(), "same-length re-encoding");
    let mut p = proof.to_vec();
    p[a..b].copy_from_slice(new);
    p
}

fn both_reject(name: &str, proof: &[u8], pubs: &[Val]) {
    assert!(!reference(proof, pubs), "{name}: reference accepted");
    let order: Vec<usize> = (0..chunk_ranges(proof.len(), CHUNK).len()).collect();
    let (o, _) = run_native(proof, pubs, None, &order);
    assert_ne!(o, Outcome::Verified, "{name}: streaming accepted");
}

#[test]
#[allow(clippy::needless_range_loop)] // b, q and r also index sections and the TOut
fn p1_one_salt_per_leaf_and_tampering_rejected() {
    let mut rng = Rng(0x5eed_0075);
    let mut negatives = 0usize;
    for kind in [0u8, 1, 2] {
        let (proof, pubs) = proof_of(kind, &mut rng);
        assert!(reference(&proof, &pubs), "honest proof verifies");
        let (l, t) = sections::compute_offsets(&proof).expect("offsets");
        let sec = |i: usize| &proof[t[i] as usize..t[i + 1] as usize];
        let to = tout(kind, &proof, &pubs, l, &t);
        assert_eq!(to.batches.len(), l.nb);
        let nq = to.indices.len();

        for b in 0..l.nb {
            let rows = sections::parse_rows(sec(l.rows(b))).unwrap();
            let (salts, _) = sections::parse_iprf(sec(l.iprf(b))).unwrap();
            let heights: Vec<usize> = to.batches[b].mats.iter().map(|m| m.log_domain).collect();
            let groups = heights.iter().collect::<BTreeSet<_>>().len();
            eprintln!(
                "kind {kind} batch {b}: {} matrices, log domains {:?}, salts per query {}",
                heights.len(),
                heights,
                salts[0].len()
            );
            assert_eq!(rows.len(), nq);
            assert_eq!(salts.len(), nq);
            for q in 0..nq {
                assert_eq!(rows[q].len(), heights.len(), "one opened row per matrix");
                assert_eq!(salts[q].len(), groups, "kind {kind} batch {b} q{q}: one salt per height group");
                assert!(salts[q].iter().all(|s| s.len() == SALT), "salt length");
            }
            // Negative: one salt element of each group, first and last query.
            for q in [0, nq - 1] {
                for g in 0..groups {
                    let (mut s2, pr) = sections::parse_iprf(sec(l.iprf(b))).unwrap();
                    s2[q][g][SALT - 1] += Val::ONE;
                    let bad = splice(&proof, &t, l.iprf(b), &ser(&(s2, pr)));
                    both_reject(&format!("kind {kind} in{b} salt q{q} g{g}"), &bad, &pubs);
                    negatives += 1;
                }
                // Negative: one opened value of the last matrix (the salt carrier's row).
                let mut r2 = rows.clone();
                let m = r2[q].len() - 1;
                r2[q][m][0] += Val::ONE;
                let bad = splice(&proof, &t, l.rows(b), &ser(&r2));
                both_reject(&format!("kind {kind} in{b} opened q{q}"), &bad, &pubs);
                negatives += 1;
            }
        }
        for r in 0..l.nr {
            let (salts, _) = sections::parse_cprf(sec(l.cprf(r))).unwrap();
            assert_eq!(salts.len(), nq);
            for q in 0..nq {
                assert_eq!(salts[q].len(), 1, "kind {kind} round {r} q{q}: one salt per leaf");
                assert_eq!(salts[q][0].len(), SALT);
            }
            for q in [0, nq - 1] {
                let (mut s2, pr) = sections::parse_cprf(sec(l.cprf(r))).unwrap();
                s2[q][0][0] += Val::ONE;
                let bad = splice(&proof, &t, l.cprf(r), &ser(&(s2, pr)));
                both_reject(&format!("kind {kind} cp{r} salt q{q}"), &bad, &pubs);
                negatives += 1;
            }
            eprintln!("kind {kind} round {r}: 1 matrix, salts per query 1");
        }
        eprintln!("kind {kind}: {} B, nb {}, nr {}, queries {nq}", proof.len(), l.nb, l.nr);
    }
    eprintln!("P1 negatives rejected by both verifiers: {negatives}");
}
