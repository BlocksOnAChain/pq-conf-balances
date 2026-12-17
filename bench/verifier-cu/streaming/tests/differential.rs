//! Differential tests: the streaming verifier (native, same processor core as the program)
//! against the kit's reference verifier (`pqcb_circuits::verify_kind` = postcard::from_bytes +
//! unmodified `p3_uni_stark::verify`). Every case asserts identical accept/reject.
//! Run: cargo test --release -p pqcb-stream-verifier -- --nocapture

use pqcb_stream_verifier::sections;
use pqcb_stream_verifier::testkit::*;

fn all(proof: &[u8]) -> Vec<usize> {
    (0..chunk_ranges(proof.len(), CHUNK).len()).collect()
}

/// Corpus for the unpatched-crates.io cross-check (bench/verifier-cu/refcheck): every case's
/// bytes, public values and verdicts, appended when SV_CORPUS names a file.
fn record(proof: &[u8], pubs: &[pqcb_circuits::F], r: bool, s: bool) {
    use p3_field::PrimeField32;
    use std::io::Write;
    let Ok(path) = std::env::var("SV_CORPUS") else { return };
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
    let mut b = Vec::new();
    b.extend((proof.len() as u32).to_le_bytes());
    b.extend(proof);
    b.extend((pubs.len() as u32).to_le_bytes());
    for p in pubs {
        b.extend(p.as_canonical_u32().to_le_bytes());
    }
    b.push(r as u8);
    b.push(s as u8);
    f.write_all(&b).unwrap();
}

fn check(name: &str, proof: &[u8], pubs: &[pqcb_circuits::F], counts: &mut (usize, usize, usize)) -> Outcome {
    let r = reference(proof, pubs);
    let (o, _) = run_native(proof, pubs, None, &all(proof));
    let s = o == Outcome::Verified;
    record(proof, pubs, r, s);
    assert_eq!(r, s, "{name}: reference={r} streaming={o:?}");
    counts.0 += 1;
    if r {
        counts.1 += 1;
        eprintln!("accepted-by-both: {name}");
    } else {
        counts.2 += 1
    }
    o
}

#[test]
fn differential_suite() {
    let mut rng = Rng(0x9e3779b97f4a7c15);
    let n_proofs: usize = std::env::var("SV_PROOFS").ok().and_then(|v| v.parse().ok()).unwrap_or(3);
    let mut counts = (0usize, 0usize, 0usize); // cases, accepted, rejected
    let mut per_field: std::collections::BTreeMap<String, (usize, usize)> = Default::default();
    let kinds: Vec<u8> = std::env::var("SV_KINDS").unwrap_or("0,1,2".into()).split(',').map(|k| k.trim().parse().unwrap()).collect();
    for kind in kinds {
    for pi in 0..n_proofs {
        let (proof, pubs) = proof_of(kind, &mut rng);
        // Valid proof, in order / reversed / random orders.
        assert_eq!(check("valid", &proof, &pubs, &mut counts), Outcome::Verified);
        let mut order = all(&proof);
        order.reverse();
        let (o, _) = run_native(&proof, &pubs, None, &order);
        assert_eq!(o, Outcome::Verified, "reversed order");
        counts.0 += 1; counts.1 += 1;
        for _ in 0..4 {
            let mut order = all(&proof);
            rng.shuffle(&mut order);
            let (o, _) = run_native(&proof, &pubs, None, &order);
            assert_eq!(o, Outcome::Verified, "random order {order:?}");
            counts.0 += 1; counts.1 += 1;
        }
        // Missing chunk: never verified (reference has no notion of it; the bytes are absent).
        for _ in 0..3 {
            let mut order = all(&proof);
            let drop = rng.below(order.len());
            order.remove(drop);
            let (o, _) = run_native(&proof, &pubs, None, &order);
            assert_ne!(o, Outcome::Verified, "missing chunk {drop}");
            counts.0 += 1; counts.2 += 1;
        }
        // Byte flips in every named field: first, middle, last byte and random bytes.
        let fields = field_map(&proof);
        for (name, a, b) in &fields {
            let mut pos = vec![*a, (a + b) / 2, b - 1];
            for _ in 0..if pi == 0 { 6 } else { 2 } {
                pos.push(a + rng.below(b - a));
            }
            for p in pos {
                for mask in [0x01u8, 0x80, 0xff] {
                    let mut t = proof.clone();
                    t[p] ^= mask;
                    let o = check(&format!("{name}@{p}^{mask:#x}"), &t, &pubs, &mut counts);
                    let e = per_field.entry(name.clone()).or_default();
                    e.0 += 1;
                    if o == Outcome::Verified { e.1 += 1 }
                    // Same tampered bytes with the ORIGINAL table (adversarial hint).
                    let tbl = sections::compute_offsets(&proof);
                    let (o2, _) = run_native(&t, &pubs, tbl, &all(&t));
                    assert!(o2 != Outcome::Verified || reference(&t, &pubs), "{name}: stale table accepted");
                }
            }
        }
        // Wrong public values (each one, +1).
        for i in 0..pubs.len() {
            let mut p2 = pubs.clone();
            p2[i] += pqcb_circuits::F::ONE;
            check(&format!("pub{i}"), &proof, &p2, &mut counts);
        }
        // Truncated and extended proofs.
        for cut in [1usize, 2, 16, 100, proof.len() / 2] {
            check(&format!("truncate{cut}"), &proof[..proof.len() - cut], &pubs, &mut counts);
        }
        for ext in [1usize, 7, 3_800] {
            let mut t = proof.clone();
            t.extend((0..ext).map(|i| (i * 31 + 5) as u8));
            check(&format!("extend{ext}"), &t, &pubs, &mut counts);
        }
        eprintln!("kind {kind} proof {pi}: {} B, fields {}, cases so far {:?}", proof.len(), fields.len(), counts);
    }
    }
    for (k, (n, acc)) in &per_field {
        eprintln!("field {k:28} flips {n:4} accepted-by-both {acc}");
    }
    eprintln!("TOTAL cases={} accepted={} rejected={}", counts.0, counts.1, counts.2);
}

use p3_field::PrimeCharacteristicRing;
