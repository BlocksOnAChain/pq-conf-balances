//! Experiments for exp/pq-options (measurement only, LiteSVM; nothing deployed).
//!
//! `sweep`   : on-chain (SBF) verifier CU and proof bytes for several proof-parameter sets,
//!             using bench program MODE_PARAMS (precomputed quotient degree, D-033 variant).
//!             Also runs sets with fewer queries than 128-bit security needs, ONLY to fit the
//!             per-query CU slope (labelled insecure in the output).
//! `profile` : flat instruction profile (register tracing) of one verification; writes a PC
//!             histogram that `symbolize.py` maps to functions.
//!
//! Output: JSON on stdout and in bench/verifier-cu/exp-results/*.json.

use std::sync::{Arc, Mutex};

use litesvm::{InvocationInspectCallback, LiteSVM};
use p3_field::{PrimeCharacteristicRing, PrimeField32};
use pqcb_circuits::apply::{ApplyWitness, Note};
use pqcb_circuits::common::*;
use pqcb_circuits::params::{MerkleHash, ProofParams};
use pqcb_circuits::transfer::TransferWitness;
use pqcb_circuits::withdraw::WithdrawWitness;
use pqcb_circuits::{apply, config, prove_kind, transfer, verify_kind, withdraw, Kind, F};
use serde_json::json;
use solana_account::Account;
use solana_address::Address;
use solana_compute_budget::compute_budget::ComputeBudget;
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_program_runtime::invoke_context::InvokeContext;
use solana_signer::Signer;
use solana_transaction::sanitized::SanitizedTransaction;
use solana_transaction::Transaction;
use solana_transaction_context::IndexOfAccount;

const MODE_PARAMS: u8 = 8;
const MODE_DESER_ONLY: u8 = 9;
const HEAP: u32 = 256 * 1024;
const SCRATCH_BYTES: usize = 8 * 1024 * 1024;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn rand(&mut self) -> Rand {
        core::array::from_fn(|_| F::from_u32((self.next() % 2013265921) as u32))
    }
}

fn kind_byte(k: Kind) -> u8 {
    match k {
        Kind::Transfer => 0,
        Kind::Apply => 1,
        Kind::Withdraw => 2,
    }
}

fn make_proof(kind: Kind, p: &ProofParams, rng: &mut Rng) -> (Vec<u8>, Vec<F>, u128) {
    let ctx: Digest = rng.rand();
    let (trace, pubs) = match kind {
        Kind::Withdraw => {
            let w = WithdrawWitness { sk: rng.rand(), b: 1_000_000, r: rng.rand(), v: 250_000, r_new: rng.rand() };
            withdraw::honest_trace(&withdraw::machine(), &w, ctx)
        }
        Kind::Transfer => {
            let w = TransferWitness { sk: rng.rand(), b: 1_000_000, r: rng.rand(), v: 250_000, r_new: rng.rand(), r_o: rng.rand(), k_a: rng.rand() };
            transfer::honest_trace(&transfer::machine(), &w, ctx)
        }
        Kind::Apply => {
            let notes = (0..8)
                .map(|i| {
                    let r = rng.rand();
                    let v = 1_000 + i as u64;
                    if i < 6 { (commit_note(v, &r), Some(Note { v, r })) } else { (commit_note(v, &r), None) }
                })
                .collect();
            let w = ApplyWitness { sk: rng.rand(), b: 500, r: rng.rand(), r_new: rng.rand(), notes, deposit: 77 };
            apply::honest_trace(&apply::machine(), &w, ctx)
        }
    };
    let t = std::time::Instant::now();
    let proof = prove_kind(kind, p, trace, &pubs, config::os_seed());
    let ms = t.elapsed().as_millis();
    verify_kind(kind, p, &proof, &pubs).expect("native verify");
    (proof, pubs, ms)
}

fn native_logq(kind: Kind, p: &ProofParams, proof: &[u8]) -> usize {
    use p3_air::BaseAir;
    use p3_uni_stark::StarkGenericConfig;
    type C = config::keccak::Config;
    let cfg = config::keccak::make(p, &config::domain(kind), [0u8; 32]);
    let pr: p3_uni_stark::Proof<C> = postcard::from_bytes(proof).unwrap();
    let deg = (1usize << pr.degree_bits) >> cfg.is_zk();
    let dom = <config::keccak::Pcs as p3_commit::Pcs<config::Challenge, config::keccak::Challenger>>::natural_domain_for_degree(cfg.pcs(), deg);
    macro_rules! go {
        ($a:expr) => {{
            let a = $a;
            let layout = p3_air::symbolic::AirLayout {
                preprocessed_width: 0,
                main_width: a.width(),
                num_public_values: a.num_public_values(),
                num_periodic_columns: a.num_periodic_columns(),
                ..Default::default()
            };
            p3_uni_stark::get_log_num_quotient_chunks_for_domain::<F, _>(a, layout, dom, cfg.is_zk())
        }};
    }
    match pqcb_circuits::AnyAir::new(kind) {
        pqcb_circuits::AnyAir::Transfer(a) => go!(&a),
        pqcb_circuits::AnyAir::Apply(a) => go!(&a),
        pqcb_circuits::AnyAir::Withdraw(a) => go!(&a),
    }
}

fn account_data(kind: Kind, pubs: &[F], proof: &[u8]) -> Vec<u8> {
    let mut d = vec![kind_byte(kind)];
    d.extend_from_slice(&(pubs.len() as u32).to_le_bytes());
    for p in pubs {
        d.extend_from_slice(&p.as_canonical_u32().to_le_bytes());
    }
    d.extend_from_slice(&(proof.len() as u32).to_le_bytes());
    d.extend_from_slice(proof);
    d
}

/// Full PC sequence + text bytes (call-depth investigation).
#[derive(Default)]
struct Tracer {
    pcs: Mutex<Vec<u64>>,
    text: Mutex<Vec<u8>>,
}
struct TraceCb(Arc<Tracer>);
impl InvocationInspectCallback for TraceCb {
    fn before_invocation(&self, _: &LiteSVM, _: &SanitizedTransaction, _: &[IndexOfAccount], _: &mut InvokeContext, _: bool) {}
    fn after_invocation(&self, _: &LiteSVM, _: &SanitizedTransaction, _: &[IndexOfAccount], ic: &InvokeContext, on: bool) {
        if !on {
            return;
        }
        let t = self.0.clone();
        ic.iterate_vm_traces(&|_ctx, exe, trace| {
            let (_, text) = exe.get_text_bytes();
            *t.text.lock().unwrap() = text.to_vec();
            let mut v = t.pcs.lock().unwrap();
            v.extend(trace.iter().map(|r| r[11]));
        });
    }
}

/// PC histogram collector (instruction index within .text -> count).
#[derive(Default)]
struct Profiler {
    hist: Mutex<Vec<u64>>,
}

struct ProfCb(Arc<Profiler>);
impl InvocationInspectCallback for ProfCb {
    fn before_invocation(&self, _: &LiteSVM, _: &SanitizedTransaction, _: &[IndexOfAccount], _: &mut InvokeContext, _: bool) {}
    fn after_invocation(&self, _: &LiteSVM, _: &SanitizedTransaction, _: &[IndexOfAccount], ic: &InvokeContext, on: bool) {
        if !on {
            return;
        }
        let prof = self.0.clone();
        ic.iterate_vm_traces(&|_ctx, _exe, trace| {
            let mut h = prof.hist.lock().unwrap();
            for regs in trace.iter() {
                let pc = regs[11] as usize;
                if h.len() <= pc {
                    h.resize(pc + 1, 0);
                }
                h[pc] += 1;
            }
        });
    }
}

struct Out {
    ok: bool,
    tx_cu: u64,
    kv: std::collections::BTreeMap<String, String>,
    logs: Vec<String>,
}

fn run(so: &[u8], data: &[u8], ix: Vec<u8>, prof: Option<Arc<Profiler>>) -> Out {
    run_t(so, data, ix, prof, None)
}

fn run_t(so: &[u8], data: &[u8], ix: Vec<u8>, prof: Option<Arc<Profiler>>, tr: Option<Arc<Tracer>>) -> Out {
    let mut svm = match (&prof, &tr) {
        (None, None) => LiteSVM::new(),
        _ => LiteSVM::new_debuggable(true),
    };
    if let Some(p) = &prof {
        svm.set_invocation_inspect_callback(ProfCb(p.clone()));
    }
    if let Some(t) = &tr {
        svm.set_invocation_inspect_callback(TraceCb(t.clone()));
    }
    let mut cb = ComputeBudget::new_with_defaults(true);
    cb.compute_unit_limit = 1_000_000_000;
    cb.heap_size = HEAP;
    svm = svm.with_compute_budget(cb);
    let program = Address::new_unique();
    svm.add_program(program, so).unwrap();
    let payer = Keypair::new();
    svm.airdrop(&payer.pubkey(), 1_000_000_000_000).unwrap();
    let acc = Address::new_unique();
    svm.set_account(acc, Account { lamports: 1_000_000_000_000, data: data.to_vec(), owner: program, executable: false, rent_epoch: 0 }).unwrap();
    let sc = Address::new_unique();
    svm.set_account(sc, Account { lamports: 1_000_000_000_000, data: vec![0u8; SCRATCH_BYTES], owner: program, executable: false, rent_epoch: 0 }).unwrap();
    let ixs = vec![
        ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
        ComputeBudgetInstruction::request_heap_frame(HEAP),
        Instruction { program_id: program, accounts: vec![AccountMeta::new_readonly(acc, false), AccountMeta::new(sc, false)], data: ix },
    ];
    let msg = Message::new(&ixs, Some(&payer.pubkey()));
    let tx = Transaction::new(&[&payer], msg, svm.latest_blockhash());
    let (ok, cu, logs) = match svm.send_transaction(tx) {
        Ok(m) => (true, m.compute_units_consumed, m.logs),
        Err(e) => (false, e.meta.compute_units_consumed, e.meta.logs),
    };
    let mut kv = std::collections::BTreeMap::new();
    for l in &logs {
        if let Some(rest) = l.strip_prefix("Program log: vcu ") {
            for tok in rest.split(' ') {
                if let Some((k, v)) = tok.split_once('=') {
                    kv.insert(k.to_string(), v.to_string());
                }
            }
        }
    }
    let ok = ok && kv.get("ok").map(String::as_str) == Some("true");
    Out { ok, tx_cu: cu, kv, logs }
}

fn pp(lb: usize, g: usize, a: usize, f: usize, t: usize) -> ProofParams {
    ProofParams { log_blowup: lb, grinding_bits: g, max_log_arity: a, log_final_poly_len: f, cap_height: 0, hash: MerkleHash::Keccak256, target_bits: t, batch_pow_bits: 0, commit_pow_bits: 0, ood_pow_bits: 0 }
}

fn ix_for(p: &ProofParams, logq: usize) -> Vec<u8> {
    vec![MODE_PARAMS, logq as u8, p.log_blowup as u8, p.grinding_bits as u8, p.max_log_arity as u8, p.log_final_poly_len as u8, p.target_bits as u8]
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cmd = args.get(1).map(String::as_str).unwrap_or("sweep");
    let so = std::fs::read(std::env::var("VCU_SO").expect("VCU_SO")).unwrap();
    let outdir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../exp-results");
    std::fs::create_dir_all(&outdir).unwrap();
    let mut rng = Rng(0x5eed_cafe_f00d_9876);

    if cmd == "hashchain" {
        // CU of N chained 32-byte keccak syscalls (any account data works; the mode ignores it).
        let mut rows = Vec::new();
        for n in [0u16, 1, 100, 500, 1005, 2000] {
            let o = run(&so, &[0u8; 8], vec![10, (n & 0xff) as u8, (n >> 8) as u8], None);
            assert!(o.ok);
            println!("hashchain n={n} tx_cu={}", o.tx_cu);
            rows.push(json!({"n": n, "tx_cu": o.tx_cu}));
        }
        std::fs::write(outdir.join("hashchain.json"), serde_json::to_string_pretty(&json!({"method": "bench program MODE_HASH_CHAIN: n chained sol_keccak256 over 32 bytes, LiteSVM 0.18.4, tx compute_units_consumed", "rows": rows})).unwrap()).unwrap();
        return;
    }
    if cmd == "desercheck" {
        // Does postcard deserialization alone run on this build? (SBPF v3 investigation)
        let p = pp(5, 20, 3, 3, 128);
        for kind in [Kind::Withdraw, Kind::Transfer, Kind::Apply] {
            let (proof, pubs, _) = make_proof(kind, &p, &mut rng);
            let o = run(&so, &account_data(kind, &pubs, &proof), vec![MODE_DESER_ONLY], None);
            println!("desercheck {} ok={} tx_cu={} last={:?}", kind.name(), o.ok, o.tx_cu, o.logs.iter().rev().find(|l| l.contains("failed")));
        }
        return;
    }
    if cmd == "proofsize" {
        // Byte breakdown of a proof by component: exact postcard sizes of the three top-level
        // parts, plus an approximate tree (serde_json walk: field element = 4 B, digest byte = 1 B,
        // sequence length = 1 B) of the opening proof.
        type C = config::keccak::Config;
        fn approx(v: &serde_json::Value) -> usize {
            match v {
                serde_json::Value::Array(a) => {
                    if a.len() == 32 && a.iter().all(|x| x.as_u64().map_or(false, |n| n < 256)) { 32 + 1 } else { 1 + a.iter().map(approx).sum::<usize>() }
                }
                serde_json::Value::Object(o) => o.values().map(approx).sum(),
                serde_json::Value::Number(_) => 4,
                _ => 1,
            }
        }
        fn tree(name: &str, v: &serde_json::Value, depth: usize, max: usize, out: &mut Vec<serde_json::Value>) {
            out.push(json!({"path": name, "approx_bytes": approx(v), "len": v.as_array().map(|a| a.len())}));
            if depth >= max { return; }
            match v {
                serde_json::Value::Object(o) => for (k, c) in o { tree(&format!("{name}.{k}"), c, depth + 1, max, out) },
                serde_json::Value::Array(a) if a.len() <= 8 => for (i, c) in a.iter().enumerate() { tree(&format!("{name}[{i}]"), c, depth + 1, max, out) },
                _ => {}
            }
        }
        let mut res = Vec::new();
        for (label, p) in [("default b32 g20 a8 f8", pp(5, 20, 3, 3, 128)), ("b128 g20 a8 f8", pp(7, 20, 3, 3, 128))] {
            for kind in [Kind::Withdraw, Kind::Transfer, Kind::Apply] {
                let (proof, _pubs, _) = make_proof(kind, &p, &mut rng);
                let pr: p3_uni_stark::Proof<C> = postcard::from_bytes(&proof).unwrap();
                let a = postcard::to_allocvec(&pr.commitments).unwrap().len();
                let b = postcard::to_allocvec(&pr.opened_values).unwrap().len();
                let c = postcard::to_allocvec(&pr.opening_proof).unwrap().len();
                let mut t = Vec::new();
                tree("opening_proof", &serde_json::to_value(&pr.opening_proof).unwrap(), 0, 5, &mut t);
                println!("proofsize {label} {}: total={} commitments={} opened_values={} opening_proof={}", kind.name(), proof.len(), a, b, c);
                res.push(json!({"set": label, "kind": kind.name(), "total": proof.len(), "commitments": a, "opened_values": b, "opening_proof": c, "opening_proof_tree_approx": t}));
            }
        }
        std::fs::write(outdir.join("proofsize.json"), serde_json::to_string_pretty(&json!({"rows": res})).unwrap()).unwrap();
        return;
    }
    if cmd == "calldepth" {
        // Reconstruct the BPF call stack from the full PC trace; print the deepest stack
        // (call-target PCs) and per-depth stats. Push: CALL_REG (0x8d) or internal CALL_IMM
        // (0x85, src=1). Pop: EXIT (0x95).
        let kind = match args.get(2).map(String::as_str) { Some("transfer") => Kind::Transfer, Some("apply") => Kind::Apply, _ => Kind::Withdraw };
        let p = pp(5, 20, 3, 3, 128);
        let (proof, pubs, _) = make_proof(kind, &p, &mut rng);
        let lq = native_logq(kind, &p, &proof);
        let tr = Arc::new(Tracer::default());
        let o = run_t(&so, &account_data(kind, &pubs, &proof), ix_for(&p, lq), None, Some(tr.clone()));
        let pcs = tr.pcs.lock().unwrap();
        let text = tr.text.lock().unwrap();
        let mut stack: Vec<u64> = vec![0];
        let mut best: Vec<u64> = vec![];
        for &pc in pcs.iter() {
            let i = pc as usize * 8;
            if i + 8 > text.len() { continue; }
            let op = text[i];
            let src = text[i + 1] >> 4;
            let imm = i32::from_le_bytes([text[i + 4], text[i + 5], text[i + 6], text[i + 7]]) as i64;
            if op == 0x85 && src == 1 {
                stack.push((pc as i64 + 1 + imm) as u64);
            } else if op == 0x8d {
                stack.push(u64::MAX); // indirect; resolved by next pc below
            } else if op == 0x95 && stack.len() > 1 {
                stack.pop();
            }
            if let Some(last) = stack.last_mut() {
                if *last == u64::MAX { *last = pc; }
            }
            if stack.len() > best.len() { best = stack.clone(); }
        }
        // fix indirect entries: their value was set to the pc of the call itself; acceptable for symbolization
        println!("calldepth {} ok={} tx_cu={} traced={} max_depth={}", kind.name(), o.ok, o.tx_cu, pcs.len(), best.len() - 1);
        let mut out = String::new();
        for t in &best { out.push_str(&format!("{t}\n")); }
        std::fs::write(outdir.join(format!("calldepth-{}.stack", kind.name())), out).unwrap();
        return;
    }
    if cmd == "profile" {
        let kind = match args.get(2).map(String::as_str) { Some("transfer") => Kind::Transfer, Some("apply") => Kind::Apply, _ => Kind::Withdraw };
        // optional 3rd arg: target bits (e.g. 25 => 1 query, INSECURE, profiling the fixed part only)
        let t: usize = args.get(3).and_then(|v| v.parse().ok()).unwrap_or(128);
        let p = pp(5, 20, 3, 3, t);
        let (proof, pubs, _) = make_proof(kind, &p, &mut rng);
        let lq = native_logq(kind, &p, &proof);
        let data = account_data(kind, &pubs, &proof);
        let prof = Arc::new(Profiler::default());
        let o = run(&so, &data, ix_for(&p, lq), Some(prof.clone()));
        let o2 = run(&so, &data, vec![MODE_DESER_ONLY], Some(Arc::new(Profiler::default())));
        let h = prof.hist.lock().unwrap();
        let total: u64 = h.iter().sum();
        println!("profile {}: ok={} tx_cu={} traced_insns={} (deser-only run tx_cu={})", kind.name(), o.ok, o.tx_cu, total, o2.tx_cu);
        let mut s = String::new();
        for (pc, c) in h.iter().enumerate() {
            if *c > 0 {
                s.push_str(&format!("{pc} {c}\n"));
            }
        }
        std::fs::write(outdir.join(format!("profile-{}-t{}.hist", kind.name(), t)), s).unwrap();
        return;
    }

    // Sweep. (label, params, secure?)
    let mut sets: Vec<(String, ProofParams, bool)> = vec![
        ("default b32 g20 a8 f8".into(), pp(5, 20, 3, 3, 128), true),
        ("b16 g20 a8 f8".into(), pp(4, 20, 3, 3, 128), true),
        ("b64 g20 a8 f8".into(), pp(6, 20, 3, 3, 128), true),
        ("b128 g20 a8 f8".into(), pp(7, 20, 3, 3, 128), true),
        ("b32 g24 a8 f8".into(), pp(5, 24, 3, 3, 128), true),
        ("b64 g24 a8 f8".into(), pp(6, 24, 3, 3, 128), true),
        ("b32 g20 a2 f8".into(), pp(5, 20, 1, 3, 128), true),
        ("b32 g20 a4 f8".into(), pp(5, 20, 2, 3, 128), true),
        ("b32 g20 a16 f8".into(), pp(5, 20, 4, 3, 128), true),
        ("b32 g20 a8 f1".into(), pp(5, 20, 3, 0, 128), true),
        ("b32 g20 a8 f32".into(), pp(5, 20, 3, 5, 128), true),
    ];
    // Per-query slope (INSECURE parameter sets, measurement only): q = (t - 20) / 5.
    for q in [1usize, 6, 11, 16] {
        sets.push((format!("INSECURE q={q} b32 g20 a8 f8"), pp(5, 20, 3, 3, 20 + 5 * q), false));
    }
    // VCU_FILTER="a,b": keep only sets whose label contains one of the substrings.
    if let Ok(f) = std::env::var("VCU_FILTER") {
        let pats: Vec<String> = f.split(',').map(String::from).collect();
        sets.retain(|(l, _, _)| pats.iter().any(|p| l.contains(p.as_str())));
    }
    let kinds: Vec<Kind> = match args.get(2).map(String::as_str) {
        Some("withdraw") => vec![Kind::Withdraw],
        _ => vec![Kind::Withdraw, Kind::Transfer, Kind::Apply],
    };
    let mut rows = Vec::new();
    for (label, p, secure) in &sets {
        for &kind in &kinds {
            let (proof, pubs, prove_ms) = make_proof(kind, p, &mut rng);
            let lq = native_logq(kind, p, &proof);
            let data = account_data(kind, &pubs, &proof);
            let o = run(&so, &data, ix_for(p, lq), None);
            assert!(o.ok, "{label} {} failed: {:?}", kind.name(), o.logs.iter().rev().take(5).collect::<Vec<_>>());
            let d = run(&so, &data, vec![MODE_DESER_ONLY], None);
            // tampered proof must be rejected
            let mut bad = proof.clone();
            let mid = bad.len() / 2;
            bad[mid] ^= 1;
            let b = run(&so, &account_data(kind, &pubs, &bad), ix_for(p, lq), None);
            let row = json!({
                "set": label, "secure_128_conjectured": secure, "kind": kind.name(),
                "log_blowup": p.log_blowup, "grinding_bits": p.grinding_bits, "max_log_arity": p.max_log_arity,
                "log_final_poly_len": p.log_final_poly_len, "num_queries": p.num_queries(),
                "proof_bytes": proof.len(), "prove_ms_native": prove_ms as u64,
                "verify_tx_cu": o.tx_cu, "deser_only_tx_cu": d.tx_cu,
                "peak_live_bytes": o.kv.get("heap_peak_live").and_then(|v| v.parse::<u64>().ok()),
                "tampered_rejected": !b.ok,
            });
            println!("{}", row);
            rows.push(row);
        }
    }
    let out = json!({
        "method": "bench/verifier-cu program MODE_PARAMS (Plonky3 0.8.0 p3_uni_stark verify with precomputed quotient degree, Keccak-256 via sol_keccak256), LiteSVM 0.18.4, raised CU limit + scratch arena for measurement; tx CU from compute_units_consumed. deser_only_tx_cu = same tx but postcard deserialization only. INSECURE rows have fewer queries than 128-bit and exist only to fit CU per query.",
        "rows": rows,
    });
    let name = std::env::var("VCU_OUT").unwrap_or_else(|_| if kinds.len() == 1 { "sweep-withdraw.json".into() } else { "sweep.json".into() });
    std::fs::write(outdir.join(&name), serde_json::to_string_pretty(&out).unwrap()).unwrap();
}
