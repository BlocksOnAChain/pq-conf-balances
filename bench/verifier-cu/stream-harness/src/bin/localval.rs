//! exp/streaming-verifier: the streaming verifier against a local solana-test-validator
//! (127.0.0.1:8899 only). Fresh in-memory throwaway keypairs, airdropped SOL. Real transaction
//! sizes, CU from transaction metadata (getTransaction), send-to-confirmed latency.
//! Usage: localval <program-id> [n-proofs]
//! The kit's validator is Agave 3.1.14 (no v1 transactions, D-012/D-022), so uploads use legacy
//! 1,232-byte transactions; one v1 transaction is attempted to record the validator's answer.
use std::time::{Duration, Instant};

use base64::Engine;
use pqcb_stream_verifier::processor::{IX_INIT, IX_WRITE_STEP};
use pqcb_stream_verifier::sections;
use pqcb_stream_verifier::state::*;
use pqcb_stream_verifier::testkit::{init_payload_for, plan_order, step_payload, proof_of, Rng, BUDGET, QPF};
use serde_json::{json, Value};
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::{v1::{Message as V1Message, TransactionConfig}, Hash, Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

fn rpc_url() -> String {
    std::env::var("SV_RPC").unwrap_or("http://127.0.0.1:8899".into())
}
const LEGACY_MAX: usize = 1232;

fn rpc(method: &str, params: Value) -> Value {
    let r: Value = ureq::post(&rpc_url())
        .send_json(json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
        .expect("rpc")
        .into_json()
        .unwrap();
    r
}

fn blockhash() -> Hash {
    let r = rpc("getLatestBlockhash", json!([{"commitment": "confirmed"}]));
    r["result"]["value"]["blockhash"].as_str().unwrap().parse().unwrap()
}

fn budget_ixs() -> Vec<Instruction> {
    use solana_compute_budget_interface::ComputeBudgetInstruction as C;
    vec![C::set_compute_unit_limit(1_400_000), C::request_heap_frame(256 * 1024)]
}

fn v1() -> bool {
    std::env::var("SV_V1").is_ok()
}

fn max_tx() -> usize {
    if v1() { 4096 } else { LEGACY_MAX }
}

/// Legacy (compute-budget instructions) or, with SV_V1, a v1 transaction (limits in the config).
fn legacy(ixs: &[Instruction], signers: &[&Keypair], bh: Hash) -> VersionedTransaction {
    if v1() {
        let cfg = TransactionConfig::empty().with_compute_unit_limit(1_400_000).with_heap_size(256 * 1024).with_loaded_accounts_data_size_limit(1 << 20);
        let msg = V1Message::try_compile_with_config(&signers[0].pubkey(), ixs, bh, cfg).unwrap();
        return VersionedTransaction::try_new(VersionedMessage::V1(msg), signers).unwrap();
    }
    let mut all = budget_ixs();
    all.extend_from_slice(ixs);
    let msg = Message::new_with_blockhash(&all, Some(&signers[0].pubkey()), &bh);
    VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap()
}

fn size(tx: &VersionedTransaction) -> usize {
    wincode::serialize(tx).unwrap().len()
}

struct Sent {
    sig: String,
    ok: bool,
    cu: u64,
    bytes: usize,
    latency_ms: u128,
    err: Value,
    logs: Vec<String>,
}

/// Send and wait for `confirmed`.
fn send(tx: &VersionedTransaction) -> Sent {
    let raw = wincode::serialize(tx).unwrap();
    let b64 = base64::engine::general_purpose::STANDARD.encode(&raw);
    let t0 = Instant::now();
    let r = rpc("sendTransaction", json!([b64, {"encoding": "base64", "skipPreflight": true, "maxRetries": 5}]));
    let Some(sig) = r["result"].as_str().map(String::from) else {
        return Sent { sig: String::new(), ok: false, cu: 0, bytes: raw.len(), latency_ms: 0, err: r["error"].clone(), logs: vec![] };
    };
    loop {
        let s = rpc("getSignatureStatuses", json!([[sig]]));
        let v = &s["result"]["value"][0];
        if !v.is_null() && matches!(v["confirmationStatus"].as_str(), Some("confirmed") | Some("finalized")) {
            break;
        }
        if t0.elapsed() > Duration::from_secs(60) {
            return Sent { sig, ok: false, cu: 0, bytes: raw.len(), latency_ms: t0.elapsed().as_millis(), err: json!("timeout"), logs: vec![] };
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let latency_ms = t0.elapsed().as_millis();
    let t = rpc("getTransaction", json!([sig, {"commitment": "confirmed", "maxSupportedTransactionVersion": 1, "encoding": "json"}]));
    let meta = &t["result"]["meta"];
    let logs = meta["logMessages"].as_array().map(|a| a.iter().map(|l| l.as_str().unwrap_or("").to_string()).collect()).unwrap_or_default();
    Sent { sig, ok: meta["err"].is_null(), cu: meta["computeUnitsConsumed"].as_u64().unwrap_or(0), bytes: raw.len(), latency_ms, err: meta["err"].clone(), logs }
}

fn units_from_logs(logs: &[String]) -> (u32, Option<u64>) {
    for l in logs {
        if let Some(rest) = l.strip_prefix("Program log: sv ") {
            let mut ran = 0;
            let mut hp = None;
            for tok in rest.split(' ') {
                if let Some(v) = tok.strip_prefix("ran=0x") {
                    ran = u32::from_str_radix(v, 16).unwrap_or(0);
                }
                if let Some(v) = tok.strip_prefix("heap_peak=") {
                    hp = v.parse().ok();
                }
            }
            return (ran, hp);
        }
    }
    (0, None)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let program: Address = args.get(1).expect("program id").parse().unwrap();
    let n: usize = args.get(2).and_then(|v| v.parse().ok()).unwrap_or(1);
    let version = rpc("getVersion", json!([]))["result"].clone();
    let mut rng = Rng(0x10ca_1000);
    let auth = Keypair::new();
    let a = rpc("requestAirdrop", json!([auth.pubkey().to_string(), 100_000_000_000u64]));
    let asig = a["result"].as_str().unwrap().to_string();
    loop {
        let s = rpc("getSignatureStatuses", json!([[asig]]));
        if s["result"]["value"][0]["confirmationStatus"].as_str().is_some_and(|c| c != "processed") {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let ix = |tag: u8, session: &Address, rest: &[u8]| Instruction {
        program_id: program,
        accounts: vec![AccountMeta::new_readonly(auth.pubkey(), true), AccountMeta::new(*session, false)],
        data: [vec![tag], rest.to_vec()].concat(),
    };
    let mut runs = vec![];
    for pi in 0..n {
        let (proof, pubs) = proof_of(std::env::var("SV_KIND").ok().and_then(|v| v.parse().ok()).unwrap_or(2), &mut rng);
        let session = Keypair::new();
        let bh = blockhash();
        // Largest legacy chunk.
        let mut cs = 64;
        while size(&legacy(&[ix(IX_WRITE_STEP, &session.pubkey(), &step_payload(0, 255, BUDGET, &proof[..cs + 1]))], &[&auth], bh)) <= max_tx() {
            cs += 1;
        }
        let grid = Grid { first: 0, cs, len: proof.len(), short: SHORT_LAST, tail: 0 };
        let (order, planned_cranks) = plan_order(&proof, &pubs, grid, BUDGET);
        let (layout, tbl) = sections::compute_offsets(&proof).unwrap();
        let space = DATA_OFF + proof.len();
        let rent = rpc("getMinimumBalanceForRentExemption", json!([space]))["result"].as_u64().unwrap();
        let create = solana_system_interface::instruction::create_account(&auth.pubkey(), &session.pubkey(), rent, space as u64, &program);
        let init = ix(IX_INIT, &session.pubkey(), &init_payload_for(&auth.pubkey().to_bytes(), &proof, &pubs, layout, &tbl, grid, QPF));
        let t_all = Instant::now();
        let mut txs = vec![];
        let s = send(&legacy(&[create, init], &[&auth, &session], blockhash()));
        assert!(s.ok, "init: {:?} {:?}", s.err, s.logs);
        txs.push(json!({"label": "init", "sig": s.sig, "ok": s.ok, "cu": s.cu, "bytes": s.bytes, "latency_ms": s.latency_ms}));
        let mut cranks = 0;
        let mut labels: Vec<(String, Vec<u8>)> = order.iter().map(|&i| {
            let (a, b) = grid.bounds(i);
            (format!("chunk{i}"), step_payload(a, 255, BUDGET, &proof[a..b]))
        }).collect();
        let mut k = 0;
        loop {
            let (label, payload) = if k < labels.len() {
                labels[k].clone()
            } else {
                cranks += 1;
                ("crank".to_string(), step_payload(0, 255, BUDGET, &[]))
            };
            let s = send(&legacy(&[ix(IX_WRITE_STEP, &session.pubkey(), &payload)], &[&auth], blockhash()));
            let (ran, hp) = units_from_logs(&s.logs);
            eprintln!("proof {pi} {label:8} ok {} cu {:8} bytes {:5} latency {:4} ms units {:?}", s.ok, s.cu, s.bytes, s.latency_ms, pqcb_stream_harness::units_of(ran));
            txs.push(json!({"label": label, "sig": s.sig, "ok": s.ok, "cu": s.cu, "bytes": s.bytes, "latency_ms": s.latency_ms, "units": pqcb_stream_harness::units_of(ran), "heap_peak": hp, "err": s.err}));
            assert!(s.ok, "{label}: {:?} {:?}", s.err, s.logs);
            k += 1;
            let acc = rpc("getAccountInfo", json!([session.pubkey().to_string(), {"encoding": "base64", "commitment": "confirmed", "dataSlice": {"offset": 0, "length": 16}}]));
            let d = base64::engine::general_purpose::STANDARD.decode(acc["result"]["value"]["data"][0].as_str().unwrap()).unwrap();
            if d[O_STATUS] != ST_OPEN {
                assert_eq!(d[O_STATUS], ST_VERIFIED, "status");
                break;
            }
            if k > labels.len() + 40 {
                panic!("stalled");
            }
        }
        labels.clear();
        let total_ms = t_all.elapsed().as_millis();
        let max_cu = txs.iter().map(|t| t["cu"].as_u64().unwrap()).max().unwrap();
        let max_bytes = txs.iter().map(|t| t["bytes"].as_u64().unwrap()).max().unwrap();
        let lat: Vec<u64> = txs.iter().map(|t| t["latency_ms"].as_u64().unwrap()).collect();
        eprintln!("proof {pi}: {} txs (cranks {cranks}, planned {planned_cranks}), Verified, max cu {max_cu}, max bytes {max_bytes}, total {total_ms} ms", txs.len());
        let med = { let mut l = lat.clone(); l.sort(); l[l.len() / 2] };
        let lmax = *lat.iter().max().unwrap();
        runs.push(json!({"proof": pi, "proof_bytes": proof.len(), "chunk": cs, "txs": txs.len(), "cranks": cranks, "planned_cranks": planned_cranks,
            "final_status": "Verified", "max_cu": max_cu, "max_tx_bytes": max_bytes, "total_wall_ms": total_ms,
            "latency_ms_median": med, "latency_ms_max": lmax, "per_tx": txs}));
    }
    // One v1 transaction (crank on a fresh session would fail anyway; a plain write-step on a
    // nonexistent account is enough to see whether the validator accepts the format).
    let cfg = TransactionConfig::empty().with_compute_unit_limit(200_000).with_loaded_accounts_data_size_limit(1 << 20);
    let dummy = Keypair::new();
    let msg = V1Message::try_compile_with_config(&auth.pubkey(), &[solana_system_interface::instruction::transfer(&auth.pubkey(), &dummy.pubkey(), 1_000_000)], blockhash(), cfg).unwrap();
    let v1 = VersionedTransaction::try_new(VersionedMessage::V1(msg), &[&auth]).unwrap();
    let raw = wincode::serialize(&v1).unwrap();
    let r = rpc("sendTransaction", json!([base64::engine::general_purpose::STANDARD.encode(&raw), {"encoding": "base64"}]));
    eprintln!("v1 transfer: {}", r);
    let out = json!({
        "what": "streaming verifier on a local solana-test-validator (127.0.0.1:8899), legacy 1,232-byte transactions (validator has no v1), .so loaded at genesis (--bpf-program), see program_so, CU from getTransaction meta, latency = sendTransaction to confirmed",
        "validator_version": version, "program_so": std::env::var("SV_SO_LABEL").unwrap_or_default(), "budget": BUDGET, "qpf": QPF,
        "v1_attempt": {"bytes": raw.len(), "rpc_answer": r}, "runs": runs});
    let path = pqcb_stream_harness::root().join("exp-results/localval/results-localval.json");
    std::fs::write(&path, serde_json::to_string_pretty(&out).unwrap()).unwrap();
    eprintln!("-> {}", path.display());
}
