//! Measurements for exp/streaming-verifier. Writes JSON to exp-results/.
//!   units [n]   : each unit alone in one transaction (CU cap raised to 10M, measurement only)
//!   flow  [n]   : full uploads under real limits (1.4M CU, 256 KiB heap), several chunk orders
//!   dumpproofs [n] : n real proofs per kind with their public values, as JSON to $SV_OUT (stage 3a)
//!   runplans    : run the upload plans in $SV_PLANS (made by the SDK planner from dumpproofs) under
//!                 real limits and report transactions, cranks and CU (stage 3a, D-064)
use pqcb_stream_harness::*;
use pqcb_stream_verifier::state::*;
use pqcb_stream_verifier::testkit::{chunk_ranges, plan_order, proof_of, uniform, Rng, BUDGET, CHUNK, QPF};

/// SV_KIND: 0 transfer, 1 apply, 2 withdraw (default). Output files get a suffix for 0 and 1.
fn kind() -> u8 {
    std::env::var("SV_KIND").ok().and_then(|v| v.parse().ok()).unwrap_or(2)
}
fn out_name(base: &str) -> String {
    match kind() {
        0 => base.replace(".json", "-transfer.json"),
        1 => base.replace(".json", "-apply.json"),
        _ => base.to_string(),
    }
}
use serde_json::json;
use solana_signer::Signer;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cmd = args.get(1).map(String::as_str).unwrap_or("units");
    let n: usize = args.get(2).and_then(|v| v.parse().ok()).unwrap_or(3);
    let qpf: u8 = std::env::var("SV_QPF").ok().and_then(|v| v.parse().ok()).unwrap_or(QPF);
    let mut rng = Rng(0x51ed_270b_c0ff_ee01);
    match cmd {
        "units" => {
            let mut rows = vec![];
            for pi in 0..n {
                let (proof, pubs) = proof_of(kind(), &mut rng);
                let mut env = Env::with_budget_override(Some(10_000_000));
                let auth = env.new_signer();
                let session = solana_keypair::Keypair::new();
                let o = env.init_tx(&auth, &session, &proof, &pubs, None, uniform(proof.len(), CHUNK), qpf);
                assert!(o.ok, "{:?} {:?}", o.err, o.logs);
                // Land every chunk with budget 0 (no unit runs), then one unit per transaction.
                let mut write_cu = vec![];
                for (a, b) in chunk_ranges(proof.len(), CHUNK) {
                    let o = env.write_step(&auth, &session.pubkey(), a, 0, 0, &proof[a..b]);
                    assert!(o.ok && o.ran == 0, "{:?}", o.logs);
                    write_cu.push(o.cu);
                }
                let (_, tbl) = pqcb_stream_verifier::sections::compute_offsets(&proof).unwrap();
                loop {
                    let o = env.write_step(&auth, &session.pubkey(), 0, 1, u32::MAX, &[]);
                    if !o.ok { panic!("{:?} {:?}", o.err, o.logs); }
                    if o.ran == 0 { break; }
                    let u = units_of(o.ran)[0].clone();
                    eprintln!("proof {pi} unit {u:4} cu {:8} heap_peak {:?}", o.cu, o.heap_peak);
                    rows.push(json!({"proof": pi, "unit": u, "cu": o.cu, "heap_peak": o.heap_peak, "tx_bytes": o.size}));
                    if env.status(&session.pubkey()) != Some(ST_OPEN) { break; }
                }
                let st = env.status(&session.pubkey());
                assert_eq!(st, Some(ST_VERIFIED));
                rows.push(json!({"proof": pi, "proof_bytes": proof.len(), "section_table": tbl, "write_only_cu": write_cu}));
            }
            let out = json!({"what": "streaming verifier, one unit per transaction, CU cap raised to 10M (measurement only), devnet feature set, SBPF v3", "qpf": qpf, "rows": rows});
            std::fs::write(root().join("exp-results").join(out_name("streaming-units.json")), serde_json::to_string_pretty(&out).unwrap()).unwrap();
        }
        "profile" => {
            // profile <unit-name>: histogram of that unit's transaction (CU cap 10M).
            let target = args.get(2).cloned().unwrap_or("M2".into());
            let (proof, pubs) = proof_of(kind(), &mut rng);
            let prof = std::sync::Arc::new(Profiler::default());
            let mut env = Env::build(Some(10_000_000), Some(prof.clone()));
            let auth = env.new_signer();
            let session = solana_keypair::Keypair::new();
            assert!(env.init_tx(&auth, &session, &proof, &pubs, None, uniform(proof.len(), CHUNK), qpf).ok);
            for (a, b) in chunk_ranges(proof.len(), CHUNK) {
                assert!(env.write_step(&auth, &session.pubkey(), a, 0, 0, &proof[a..b]).ok);
            }
            // Advance unit by unit; profile the target's transaction only. The target runs when
            // it is next in scheduler order, so profile the transaction that ran it.
            loop {
                prof.hist.lock().unwrap().clear();
                prof.on.store(true, std::sync::atomic::Ordering::SeqCst);
                let o = env.write_step(&auth, &session.pubkey(), 0, 1, u32::MAX, &[]);
                prof.on.store(false, std::sync::atomic::Ordering::SeqCst);
                assert!(o.ok && o.ran != 0, "{:?}", o.logs);
                if units_of(o.ran)[0] == target {
                    let h = prof.hist.lock().unwrap();
                    let mut s = String::new();
                    for (pc, c) in h.iter().enumerate() {
                        if *c > 0 { s.push_str(&format!("{pc} {c}\n")); }
                    }
                    let path = root().join(format!("exp-results/streaming-profile-{}{target}.hist", ["transfer-", "apply-", ""][kind() as usize]));
                    std::fs::write(&path, s).unwrap();
                    eprintln!("unit {target} cu {} -> {}", o.cu, path.display());
                    break;
                }
            }
        }
        "dumpproofs" => {
            // Stage 3a (D-064): proofs for the SDK planner measurement (sdk planUpload), one JSON file.
            use p3_field::PrimeField32;
            let mut v = vec![];
            for k in [0u8, 1, 2] {
                for _ in 0..n {
                    let (proof, pubs) = proof_of(k, &mut rng);
                    let hex: String = proof.iter().map(|b| format!("{b:02x}")).collect();
                    v.push(json!({"kind": k, "proofHex": hex, "pubs": pubs.iter().map(|x| x.as_canonical_u32()).collect::<Vec<_>>()}));
                }
            }
            std::fs::write(std::env::var("SV_OUT").expect("SV_OUT"), serde_json::to_string(&v).unwrap()).unwrap();
        }
        "runplans" => {
            // Stage 3a (D-064): each plan = { kind, proofHex, pubs, grid {first, cs, len, short},
            // order, qpf, budget, budgetLast, folded, txCount }. Init (chunk 0 rides in it), the
            // chunks in order (the last with budgetLast when folded), then cranks until the session
            // leaves Open. The pqcb instruction that the SDK puts next to the last chunk is not sent
            // (this harness has no pqcb program); its room is the budgetLast margin.
            use p3_field::PrimeCharacteristicRing;
            let plans: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(std::env::var("SV_PLANS").expect("SV_PLANS")).unwrap()).unwrap();
            let max = v1_max();
            let mut rows = vec![];
            for (pi, p) in plans.iter().enumerate() {
                let hex = p["proofHex"].as_str().unwrap();
                let proof: Vec<u8> = (0..hex.len() / 2).map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap()).collect();
                let pubs: Vec<pqcb_circuits::F> = p["pubs"].as_array().unwrap().iter().map(|x| pqcb_circuits::F::from_u32(x.as_u64().unwrap() as u32)).collect();
                let g = &p["grid"];
                let grid = Grid { first: g["first"].as_u64().unwrap() as usize, cs: g["cs"].as_u64().unwrap() as usize, len: g["len"].as_u64().unwrap() as usize, short: g["short"].as_u64().unwrap() as usize, tail: g["tail"].as_u64().unwrap_or(0) as usize };
                assert_eq!(grid.len, proof.len());
                let order: Vec<usize> = p["order"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as usize).collect();
                let qpf = p["qpf"].as_u64().unwrap() as u8;
                let budget = p["budget"].as_u64().unwrap() as u32;
                let budget_last = p["budgetLast"].as_u64().unwrap() as u32;
                let folded = p["folded"].as_bool().unwrap();
                let mut env = Env::new();
                let auth = env.new_signer();
                let session = solana_keypair::Keypair::new();
                let mut txs = vec![env.init_tx(&auth, &session, &proof, &pubs, None, grid, qpf)];
                assert!(txs[0].ok, "plan {pi}: init failed {:?} {:?}", txs[0].err, txs[0].logs);
                let ranges = grid.ranges();
                for (j, &c) in order.iter().enumerate() {
                    let (a, b) = ranges[c];
                    let bud = if folded && j + 1 == order.len() { budget_last } else { budget };
                    let o = env.write_step(&auth, &session.pubkey(), a, 255, bud, &proof[a..b]);
                    let ok = o.ok;
                    txs.push(o);
                    assert!(ok, "plan {pi}: chunk {c} failed {:?}", txs.last().unwrap().logs);
                }
                let after_last = env.status(&session.pubkey());
                let mut cranks = 0;
                while env.status(&session.pubkey()) == Some(ST_OPEN) && cranks < 40 {
                    let o = env.write_step(&auth, &session.pubkey(), 0, 255, budget, &[]);
                    let progressed = o.ok && o.ran != 0;
                    txs.push(o);
                    cranks += 1;
                    if !progressed {
                        break;
                    }
                }
                let verified = env.status(&session.pubkey()) == Some(ST_VERIFIED);
                let max_cu = txs.iter().map(|t| t.cu).max().unwrap();
                // The SDK sends Init without the 4-byte heap-frame config value this harness puts in
                // every transaction (sdk/src/tx.ts: Init is not "heavy"), so Init counts 4 bytes less.
                // With a tail chunk (D-071) the first transaction runs units, so the SDK sends it
                // "heavy" (with the heap-frame value) and it counts in full.
                let max_size = txs.iter().enumerate().map(|(i, t)| if i == 0 && grid.tail == 0 { t.size - 4 } else { t.size }).max().unwrap();
                // SDK count: verifier txs + the pqcb instruction alone when not folded.
                let sdk_txs = txs.len() + usize::from(!folded);
                let planned = p["txCount"].as_u64().unwrap() as usize;
                let ok = verified && txs.iter().all(|t| t.ok) && max_size <= max && sdk_txs == planned && (!folded || (cranks == 0 && after_last == Some(ST_VERIFIED)));
                eprintln!("plan {pi} kind {} len {} qpf {qpf} folded {folded} planned {planned} ran {sdk_txs} cranks {cranks} verified {verified} max_cu {max_cu} max_tx_bytes {max_size} ok {ok}", p["kind"], proof.len());
                rows.push(json!({"kind": p["kind"], "proof_bytes": proof.len(), "qpf": qpf, "folded": folded, "planned_txs": planned, "ran_txs": sdk_txs, "cranks": cranks, "verified": verified, "max_cu": max_cu, "max_tx_bytes": max_size, "ok": ok}));
                assert!(ok, "plan {pi} did not run as planned");
            }
            if let Ok(out) = std::env::var("SV_OUT") {
                std::fs::write(out, serde_json::to_string_pretty(&json!({"tx_max": max, "rows": rows})).unwrap()).unwrap();
            }
            eprintln!("runplans: {} plans ran as planned", rows.len());
        }
        "flow" => {
            let budget: u32 = std::env::var("SV_BUDGET").ok().and_then(|v| v.parse().ok()).unwrap_or(BUDGET);
            let n_random: usize = std::env::var("SV_RANDOM").ok().and_then(|v| v.parse().ok()).unwrap_or(10);
            let mut flows = vec![];
            let mut summary: std::collections::BTreeMap<String, Vec<usize>> = Default::default();
            for pi in 0..n {
                let (proof, pubs) = proof_of(kind(), &mut rng);
                let g0 = uniform(proof.len(), CHUNK);
                let nchunks = g0.n_chunks();
                let gmax = Env::new().max_grid(&proof, &pubs, qpf);
                let (p0, c0) = plan_order(&proof, &pubs, g0, budget);
                let (p1, c1) = plan_order(&proof, &pubs, gmax, budget);
                eprintln!("proof {pi} max grid {gmax:?}; planned cranks: uniform {c0}, max {c1}");
                let mut orders: Vec<(String, Grid, Vec<usize>)> = vec![
                    ("planned-max-grid".into(), gmax, p1),
                    ("planned".into(), g0, p0),
                    ("in-order".into(), g0, (0..nchunks).collect()),
                ];
                let mut ht = vec![0, nchunks - 1];
                ht.extend(1..nchunks - 1);
                orders.push(("head-tail-first".into(), g0, ht));
                orders.push(("reverse".into(), g0, (0..nchunks).rev().collect()));
                // D-071: Init + tail chunk (InitTail), planned the same way on its own max grid.
                match Env::new().init_tail_grid(&proof, &pubs, qpf) {
                    Some(gt) => {
                        let (pt, ct) = plan_order(&proof, &pubs, gt, budget);
                        eprintln!("proof {pi} init-tail grid {gt:?}; planned cranks {ct}");
                        orders.push(("planned-init-tail".into(), gt, pt));
                    }
                    None => eprintln!("proof {pi}: no init-tail grid"),
                }
                for k in 0..n_random {
                    let mut o: Vec<usize> = (0..nchunks).collect();
                    rng.shuffle(&mut o);
                    orders.push((format!("random{k}"), g0, o));
                }
                for (name, grid, order) in orders {
                    let mut env = Env::new();
                    let f = run_flow(&mut env, &proof, &pubs, &order, grid, qpf, budget);
                    let verified = f.final_status == Some(ST_VERIFIED);
                    let all_ok = f.txs.iter().all(|(_, t)| t.ok);
                    let max_cu = f.txs.iter().map(|(_, t)| t.cu).max().unwrap();
                    let max_heap = f.txs.iter().filter_map(|(_, t)| t.heap_peak).max().unwrap_or(0);
                    let max_size = f.txs.iter().map(|(_, t)| t.size).max().unwrap();
                    let total_cu: u64 = f.txs.iter().map(|(_, t)| t.cu).sum();
                    let ntx = f.txs.len();
                    eprintln!("proof {pi} {name:16} txs {ntx:2} (cranks {}) verified {verified} all_ok {all_ok} max_cu {max_cu} max_heap {max_heap} max_tx_bytes {max_size} total_cu {total_cu}", f.cranks);
                    let key = if name.starts_with("random") { "random".to_string() } else { name.clone() };
                    summary.entry(key).or_default().push(ntx);
                    flows.push(json!({
                        "proof": pi, "proof_bytes": proof.len(), "order_name": name, "grid": {"first_in_init": grid.first, "chunk": grid.cs, "short": grid.short, "tail": grid.tail}, "order": order,
                        "txs": ntx, "cranks": f.cranks, "verified": verified, "all_ok": all_ok,
                        "max_cu": max_cu, "max_heap_peak": max_heap, "max_tx_bytes": max_size, "total_cu": total_cu,
                        "litesvm_wall_ms": f.wall_ms,
                        "per_tx": f.txs.iter().map(|(l, t)| json!({"label": l, "ok": t.ok, "cu": t.cu, "bytes": t.size, "heap_peak": t.heap_peak, "units": units_of(t.ran), "err": t.err})).collect::<Vec<_>>(),
                    }));
                    assert!(verified && all_ok, "flow failed");
                }
            }
            for (k, v) in &summary {
                eprintln!("{k:16} txs min {} max {} (n={})", v.iter().min().unwrap(), v.iter().max().unwrap(), v.len());
            }
            let out = json!({"what": "streaming verifier full flows, real limits (v1 tx: 1.4M CU, 256 KiB heap), devnet feature set, SBPF v3, LiteSVM 0.18.4", "chunk_bytes": CHUNK, "qpf": qpf, "budget": budget, "summary_txs": summary, "flows": flows});
            let name = std::env::var("SV_OUT").unwrap_or(out_name("streaming-flows.json"));
            std::fs::write(root().join("exp-results").join(name), serde_json::to_string_pretty(&out).unwrap()).unwrap();
        }
        _ => panic!("unknown command"),
    }
}
