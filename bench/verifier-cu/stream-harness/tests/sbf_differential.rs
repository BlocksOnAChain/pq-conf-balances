//! Differential subset on the real program: the SBPF v3 build in LiteSVM (devnet feature set,
//! v1 transactions, real 1.4M CU / 256 KiB limits) against (a) the kit's reference verifier
//! (`verify_kind` = postcard::from_bytes + unmodified p3_uni_stark::verify) and (b) the native
//! processor core used by the full differential suite. Asserts identical accept/reject, and
//! the same rejecting unit and code as native. Build the .so first (run-stream.sh).
use p3_field::PrimeCharacteristicRing;
use pqcb_circuits::F;
use pqcb_stream_harness::*;
use pqcb_stream_verifier::sections;
use pqcb_stream_verifier::state::*;
use pqcb_stream_verifier::testkit::*;

fn sbf(proof: &[u8], pubs: &[F]) -> (Option<u8>, Option<(u32, u32)>) {
    let grid = uniform(proof.len(), CHUNK);
    let order: Vec<usize> = (0..grid.n_chunks()).collect();
    let mut env = Env::new();
    let table = sections::compute_offsets(proof);
    if table.is_none() {
        return (None, None);
    }
    let f = run_flow_with(&mut env, proof, pubs, table, &order, grid, QPF, BUDGET);
    assert!(f.txs.iter().skip(1).all(|(_, t)| t.ok), "a transaction failed (CU/heap?)");
    let rej = f.txs.iter().rev().find_map(|(_, t)| t.logs.iter().find_map(|l| parse_reject(l)));
    (f.final_status, rej)
}

fn parse_reject(l: &str) -> Option<(u32, u32)> {
    let r = l.split("reject=Some((").nth(1)?;
    let mut it = r.split(|c| c == ',' || c == ')').map(str::trim);
    Some((it.next()?.parse().ok()?, it.next()?.parse().ok()?))
}

#[test]
fn sbf_matches_reference_and_native() {
    let n: usize = std::env::var("SV_SBF_PROOFS").ok().and_then(|v| v.parse().ok()).unwrap_or(1);
    let mut rng = Rng(0x5bf0_d1ff);
    let (mut cases, mut acc) = (0usize, 0usize);
    let kinds: Vec<u8> = std::env::var("SV_KINDS").unwrap_or("0,1,2".into()).split(',').map(|k| k.trim().parse().unwrap()).collect();
    for _ in 0..n {
      for &kind in &kinds {
        let (proof, pubs) = proof_of(kind, &mut rng);
        let np = pubs.len();
        let mut set: Vec<(String, Vec<u8>, Vec<F>)> = vec![("valid".into(), proof.clone(), pubs.clone())];
        for (name, a, b) in field_map(&proof) {
            for (p, m) in [((a + b) / 2, 0x01u8), (a, 0xff)] {
                let mut t = proof.clone();
                t[p] ^= m;
                set.push((format!("{name}@{p}^{m:#x}"), t, pubs.clone()));
            }
        }
        for i in [0usize, 8, 20, np - 1] {
            let mut q = pubs.clone();
            q[i] += F::ONE;
            set.push((format!("pub{i}"), proof.clone(), q));
        }
        for cut in [1usize, 100] {
            set.push((format!("truncate{cut}"), proof[..proof.len() - cut].to_vec(), pubs.clone()));
        }
        let mut t = proof.clone();
        t.extend([9u8; 7]);
        set.push(("extend7".into(), t, pubs.clone()));

        for (name, t, q) in set {
            let r = reference(&t, &q);
            let grid = uniform(t.len(), CHUNK);
            let order: Vec<usize> = (0..grid.n_chunks()).collect();
            let (nat, _, _) = run_native_with(&t, &q, None, &order, grid, BUDGET);
            let (st, rej) = sbf(&t, &q);
            let s = st == Some(ST_VERIFIED);
            assert_eq!(r, s, "{name}: reference={r} sbf={st:?}");
            assert_eq!(nat == Outcome::Verified, s, "{name}: native={nat:?} sbf={st:?}");
            if let Outcome::Rejected { unit, code } = nat {
                assert_eq!(rej, Some((unit, code)), "{name}: same rejecting unit/code");
            }
            cases += 1;
            acc += r as usize;
        }
        eprintln!("SBF differential kind {kind}: cumulative cases={cases}");
      }
    }
    eprintln!("SBF differential: cases={cases} accepted={acc} rejected={}", cases - acc);
}
