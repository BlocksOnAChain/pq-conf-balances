//! Measures the CU cost of the Plonky3 verifier inside an SBF program (docs/DECISIONS.md D-033).
//!
//! 1. Proves withdraw, transfer and apply with `pqcb_circuits` and `params_for(kind)` (the same
//!    prover the SDK/CLI use), and checks each proof with the native verifier.
//! 2. Loads the bench program (`bench/verifier-cu/program`, built by run.sh) into LiteSVM.
//! 3. Runs it with the real limits (SetComputeUnitLimit 1,400,000 + RequestHeapFrame 256 KiB).
//!    If that runs out of CU, re-runs with a raised limit (LiteSVM `with_compute_budget`,
//!    measurement only) to get the full cost, plus breakdown modes.
//! 4. Writes `onchain_verifier_cu` into bench/results.json (other keys untouched).
//!
//! Run via bench/verifier-cu/run.sh (it builds the program and passes toolchain info).
//! Localnet/LiteSVM only.

use std::collections::BTreeMap;
use std::path::PathBuf;

use litesvm::LiteSVM;
use p3_field::{PrimeCharacteristicRing, PrimeField32};
use pqcb_circuits::apply::{ApplyWitness, Note};
use pqcb_circuits::common::*;
use pqcb_circuits::params::params_for;
use pqcb_circuits::transfer::TransferWitness;
use pqcb_circuits::withdraw::WithdrawWitness;
use pqcb_circuits::{apply, config, prove_kind, transfer, verify_kind, withdraw, Kind, F};
use serde_json::{json, Value};
use solana_account::Account;
use solana_address::Address;
use solana_compute_budget::compute_budget::ComputeBudget;
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

const MODE_FULL: u8 = 0;
const MODE_PROBE_HASH: u8 = 1;
const MODE_SYMBOLIC: u8 = 2;
const MODE_CONSTRAINTS: u8 = 3;
const MODE_PROBE_CALIBRATE: u8 = 4;
const MODE_PLAIN: u8 = 5;
const MODE_PROBE_ALLOC: u8 = 6;
const MODE_PRECOMPUTED_DEGREE: u8 = 7;

const TX_CU_LIMIT: u32 = 1_400_000;
const HEAP: u32 = 256 * 1024;
/// Raised limit used only to measure the full cost when 1.4M is not enough.
const RAISED_CU_LIMIT: u64 = 1_000_000_000;
/// Writable program-owned scratch account the allocator spills into once the 256 KiB heap
/// frame is not enough (measurement runs only; see program/src/alloc.rs).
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

/// A real proof + its public values for `kind` (honest witness, default parameters).
fn make_proof(kind: Kind, rng: &mut Rng) -> (Vec<u8>, Vec<F>) {
    let ctx: Digest = rng.rand();
    let (trace, pubs) = match kind {
        Kind::Withdraw => {
            let w = WithdrawWitness { sk: rng.rand(), b: 1_000_000, r: rng.rand(), v: 250_000, r_new: rng.rand() };
            withdraw::honest_trace(&withdraw::machine(), &w, ctx)
        }
        Kind::Transfer => {
            let w = TransferWitness {
                sk: rng.rand(),
                b: 1_000_000,
                r: rng.rand(),
                v: 250_000,
                r_new: rng.rand(),
                r_o: rng.rand(),
                k_a: rng.rand(),
            };
            transfer::honest_trace(&transfer::machine(), &w, ctx)
        }
        Kind::Apply => {
            // 8 slots: 6 openable notes, 2 skipped, plus a public deposit.
            let notes = (0..8)
                .map(|i| {
                    let r = rng.rand();
                    let v = 1_000 + i as u64;
                    if i < 6 {
                        (commit_note(v, &r), Some(Note { v, r }))
                    } else {
                        (commit_note(v, &r), None)
                    }
                })
                .collect();
            let w = ApplyWitness { sk: rng.rand(), b: 500, r: rng.rand(), r_new: rng.rand(), notes, deposit: 77 };
            apply::honest_trace(&apply::machine(), &w, ctx)
        }
    };
    let proof = prove_kind(kind, &params_for(kind), trace, &pubs, config::os_seed());
    verify_kind(kind, &params_for(kind), &proof, &pubs).expect("native verify of fresh proof");
    (proof, pubs)
}

/// log2(#quotient chunks) for `kind`, computed natively with the same Plonky3 function that
/// `verify` calls (`get_log_num_quotient_chunks_for_domain`), from the proof's degree.
fn native_log_quotient_chunks(kind: Kind, proof: &[u8]) -> usize {
    use p3_air::BaseAir;
    use p3_uni_stark::StarkGenericConfig;
    type C = config::keccak::Config;
    let cfg = config::keccak::make(&params_for(kind), &config::domain(kind), [0u8; 32]);
    let p: p3_uni_stark::Proof<C> = postcard::from_bytes(proof).unwrap();
    let deg = (1usize << p.degree_bits) >> cfg.is_zk();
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

struct Run {
    ok: bool,
    tx_cu: u64,
    logs: Vec<String>,
    err: Option<String>,
    kv: BTreeMap<String, String>,
}

fn parse_kv(logs: &[String]) -> BTreeMap<String, String> {
    let mut m = BTreeMap::new();
    for l in logs {
        if let Some(rest) = l.strip_prefix("Program log: vcu ") {
            for tok in rest.split(' ') {
                if let Some((k, v)) = tok.split_once('=') {
                    m.insert(k.to_string(), v.to_string());
                }
            }
        }
    }
    m
}

struct Bench {
    so: Vec<u8>,
    program: Address,
}

impl Bench {
    /// `mode` = program mode. Probe modes need `sol_remaining_compute_units`, which is
    /// feature-gated and not in LiteSVM 0.18.4's mainnet feature list; only for those modes is
    /// that one feature activated on top of the mainnet list. MODE_PLAIN runs on the unmodified
    /// `LiteSVM::new()` environment (mainnet feature list).
    /// Measurement run: raised CU limit + scratch arena.
    fn run(&self, raised: bool, data: &[u8], mode: u8) -> Run {
        self.run_ex(raised, raised, data, mode)
    }

    fn run_ex(&self, raised: bool, scratch: bool, data: &[u8], mode: u8) -> Run {
        self.run_ix(raised, scratch, data, vec![mode])
    }

    fn run_ix(&self, raised: bool, scratch: bool, data: &[u8], ix_data: Vec<u8>) -> Run {
        let mode = ix_data[0];
        let mut svm = if mode == MODE_PLAIN {
            LiteSVM::new()
        } else {
            let mut fs = LiteSVM::mainnet_feature_set();
            fs.activate(&agave_feature_set::remaining_compute_units_syscall_enabled::id(), 0);
            LiteSVM::default()
                .with_feature_set(fs)
                .with_builtins()
                .with_lamports(1_000_000_000_000_000)
                .with_sysvars()
                .with_feature_accounts()
                .with_default_programs()
                .with_sigverify(true)
                .with_blockhash_check(true)
        };
        if raised {
            let mut cb = ComputeBudget::new_with_defaults(true);
            cb.compute_unit_limit = RAISED_CU_LIMIT;
            cb.heap_size = HEAP;
            svm = svm.with_compute_budget(cb);
        }
        svm.add_program(self.program, &self.so).unwrap();
        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 1_000_000_000_000).unwrap();
        let acc = Address::new_unique();
        svm.set_account(acc, Account { lamports: 1_000_000_000_000, data: data.to_vec(), owner: self.program, executable: false, rent_epoch: 0 })
            .unwrap();
        // With the raised budget LiteSVM ignores compute-budget instructions; we still send the
        // same ones so both runs carry identical transactions.
        let mut metas = vec![AccountMeta::new_readonly(acc, false)];
        if scratch {
            let sc = Address::new_unique();
            svm.set_account(sc, Account { lamports: 1_000_000_000_000, data: vec![0u8; SCRATCH_BYTES], owner: self.program, executable: false, rent_epoch: 0 })
                .unwrap();
            metas.push(AccountMeta::new(sc, false));
        }
        let ixs = vec![
            ComputeBudgetInstruction::set_compute_unit_limit(TX_CU_LIMIT),
            ComputeBudgetInstruction::request_heap_frame(HEAP),
            Instruction { program_id: self.program, accounts: metas, data: ix_data },
        ];
        let msg = Message::new(&ixs, Some(&payer.pubkey()));
        let tx = Transaction::new(&[&payer], msg, svm.latest_blockhash());
        match svm.send_transaction(tx) {
            Ok(m) => Run { ok: true, tx_cu: m.compute_units_consumed, kv: parse_kv(&m.logs), logs: m.logs, err: None },
            Err(e) => Run {
                ok: false,
                tx_cu: e.meta.compute_units_consumed,
                kv: parse_kv(&e.meta.logs),
                logs: e.meta.logs.clone(),
                err: Some(format!("{:?}", e.err)),
            },
        }
    }
}

fn num(kv: &BTreeMap<String, String>, k: &str) -> Value {
    match kv.get(k).and_then(|v| v.parse::<u64>().ok()) {
        Some(n) => json!(n),
        None => Value::Null,
    }
}

fn env(k: &str) -> String {
    std::env::var(k).unwrap_or_else(|_| "unknown".into())
}

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let so_path = std::env::var("VCU_SO").expect("VCU_SO (sol_keccak256 build, 256 KiB heap)");
    let so_rust_path = std::env::var("VCU_SO_RUST_KECCAK").ok();
    let bench = Bench { so: std::fs::read(&so_path).unwrap(), program: Address::new_unique() };
    let real_bench = &bench;
    let bench_rust = so_rust_path.as_ref().map(|p| Bench { so: std::fs::read(p).unwrap(), program: Address::new_unique() });

    let mut rng = Rng(0x5eed_cafe_f00d_1234);
    let mut per = serde_json::Map::new();
    let calib = {
        let (p, pubs) = make_proof(Kind::Withdraw, &mut rng);
        let r = bench.run(false, &account_data(Kind::Withdraw, &pubs, &p), MODE_PROBE_CALIBRATE);
        assert!(r.ok, "calibration failed: {:?} {:#?}", r.err, r.logs);
        r.kv["probe_cu"].parse::<u64>().unwrap()
    };
    println!("probe overhead per call: {calib} CU");

    for kind in [Kind::Withdraw, Kind::Transfer, Kind::Apply] {
        let (proof, pubs) = make_proof(kind, &mut rng);
        let data = account_data(kind, &pubs, &proof);
        let logq = native_log_quotient_chunks(kind, &proof);
        println!("== {} : proof {} bytes, {} public values, native log_quotient_chunks={}", kind.name(), proof.len(), pubs.len(), logq);
        let oom = |r: &Run| r.logs.iter().any(|l| l.contains("memory allocation failed"));
        let last_err_log = |r: &Run| r.logs.iter().rev().find(|l| l.contains("failed")).cloned();
        let ok_true = |r: &Run| r.ok && r.kv.get("ok").map(String::as_str) == Some("true");

        // 1) Real limits: 1,400,000 CU, 256 KiB heap, no scratch account, mainnet feature list.
        let real = real_bench.run(false, &data, MODE_PLAIN);
        println!("   1.4M CU / 256 KiB: ok={} tx_cu={} oom={} last={:?}", real.ok, real.tx_cu, oom(&real), last_err_log(&real));
        // 1b) Same, CU limit raised: does the 256 KiB heap run out?
        let real_cu_raised = real_bench.run_ex(true, false, &data, MODE_PLAIN);
        println!("   256 KiB heap, raised CU: ok={} tx_cu={} oom={}", real_cu_raised.ok, real_cu_raised.tx_cu, oom(&real_cu_raised));

        // 2) Full cost of the unmodified verifier (raised CU + scratch arena; measurement only).
        let full = bench.run(true, &data, MODE_PLAIN);
        println!("   unmodified verify, raised: ok={} tx_cu={} kv={:?} last={:?}", ok_true(&full), full.tx_cu, full.kv, last_err_log(&full));

        // 3) Variant: precomputed quotient degree (no symbolic AIR evaluation on chain).
        let pre_ix = vec![MODE_PRECOMPUTED_DEGREE, logq as u8];
        let pre = bench.run_ix(true, true, &data, pre_ix.clone());
        println!("   precomputed-degree variant: ok={} tx_cu={} kv={:?}", ok_true(&pre), pre.tx_cu, pre.kv);
        assert!(ok_true(&pre), "valid proof must verify on SBF (precomputed-degree variant): {:?}", pre.logs);
        let pre_real = bench.run_ix(false, false, &data, pre_ix.clone());

        // 4) Negative checks: a tampered proof byte and a wrong public value must fail
        //    (precomputed variant always; unmodified verifier when it runs to completion).
        let mut bad = proof.clone();
        let mid = bad.len() / 2;
        bad[mid] ^= 0x01;
        let bad_data = account_data(kind, &pubs, &bad);
        let mut bad_pubs = pubs.clone();
        bad_pubs[0] += F::ONE;
        let badp_data = account_data(kind, &bad_pubs, &proof);
        let t_pre = bench.run_ix(true, true, &bad_data, pre_ix.clone());
        let w_pre = bench.run_ix(true, true, &badp_data, pre_ix.clone());
        println!("   variant: tampered rejected={} ({:?}); wrong public rejected={} ({:?})", !t_pre.ok, t_pre.kv.get("verify_error"), !w_pre.ok, w_pre.kv.get("verify_error"));
        assert!(!t_pre.ok && !w_pre.ok, "negative checks must fail");
        let mut neg_unmod = Value::Null;
        if ok_true(&full) {
            let t = bench.run(true, &bad_data, MODE_PLAIN);
            let w = bench.run(true, &badp_data, MODE_PLAIN);
            println!("   unmodified: tampered rejected={} ({:?}); wrong public rejected={} ({:?})", !t.ok, t.kv.get("verify_error"), !w.ok, w.kv.get("verify_error"));
            assert!(!t.ok && !w.ok, "negative checks must fail");
            neg_unmod = json!({ "tampered_proof_rejected": !t.ok, "wrong_public_value_rejected": !w.ok,
                "tampered_error": t.kv.get("verify_error").cloned().or(t.err.clone()), "wrong_public_error": w.kv.get("verify_error") });
        }

        // 5) Breakdown (needs the feature-gated sol_remaining_compute_units probes).
        let probe = bench.run(true, &data, MODE_PROBE_HASH);
        let staged = bench.run(true, &data, MODE_FULL);
        let sym = bench.run(true, &data, MODE_SYMBOLIC);
        let cons = bench.run(true, &data, MODE_CONSTRAINTS);
        let al = bench.run(true, &data, MODE_PROBE_ALLOC);
        assert!(cons.ok, "constraints run failed: {:?}", cons.logs);
        let cons_cu: u64 = cons.kv["constraints_cu"].parse().unwrap();
        let sym_cu: Option<u64> = sym.kv.get("symbolic_cu").and_then(|v| v.parse().ok());
        if let Some(onchain) = sym.kv.get("log_quotient_chunks") {
            assert_eq!(onchain.parse::<usize>().unwrap(), logq, "on-chain and native quotient degree must agree");
        }
        println!("   symbolic: ok={} cu={:?} last={:?}; constraints cu={}", sym.ok, sym_cu, last_err_log(&sym), cons_cu);

        let breakdown = if probe.ok && staged.ok && al.ok {
            let calls: u64 = probe.kv["hash_calls"].parse().unwrap();
            let raw: u64 = probe.kv["hash_cu_raw"].parse().unwrap();
            let hash_cu = raw.saturating_sub(calls * calib);
            let al_ops: u64 = al.kv["alloc_probe_ops"].parse().unwrap();
            let al_raw: u64 = al.kv["alloc_probe_cu_raw"].parse().unwrap();
            let alloc_cu = al_raw.saturating_sub(al_ops * calib);
            let verify_cu: u64 = staged.kv["verify_cu"].parse().unwrap();
            let rest = verify_cu as i64 - hash_cu as i64 - sym_cu.unwrap() as i64 - cons_cu as i64;
            println!("   hash calls={} bytes={} cu={}; allocator ops={} cu={}", calls, probe.kv["hash_bytes"], hash_cu, al_ops, alloc_cu);
            json!({
                "staged_run_tx_cu_with_probes": staged.tx_cu,
                "stages_cu": {
                    "account_parse": num(&staged.kv, "parse_cu"),
                    "air_and_config_setup": num(&staged.kv, "setup_cu"),
                    "proof_deserialize_postcard": num(&staged.kv, "deser_cu"),
                    "p3_uni_stark_verify": verify_cu,
                },
                "verify_breakdown_cu": {
                    "keccak_syscalls": hash_cu,
                    "keccak_calls": calls,
                    "keccak_bytes": num(&probe.kv, "hash_bytes"),
                    "symbolic_quotient_degree_inference": sym_cu,
                    "constraint_eval_at_ood_point": cons_cu,
                    "fri_folding_merkle_bookkeeping_and_other_by_subtraction": rest,
                },
                "allocator_whole_instruction": {
                    "ops": al_ops,
                    "cu": alloc_cu,
                    "note": "alloc+dealloc+realloc CU of the bench allocator across the whole instruction; spread over the stages above, not an extra stage",
                },
                "heap_live_after_setup_bytes": num(&staged.kv, "heap_live_after_setup"),
                "heap_live_after_deserialize_bytes": num(&staged.kv, "heap_live_after_deser"),
            })
        } else {
            json!({
                "available": false,
                "reason": last_err_log(&staged).or(last_err_log(&probe)),
                "constraint_eval_at_ood_point": cons_cu,
                "symbolic_quotient_degree_inference_error": last_err_log(&sym),
            })
        };

        let mut entry = json!({
            "proof_bytes": proof.len(),
            "public_values": pubs.len(),
            "log_quotient_chunks": logq,
            "real_limits_1_4m_cu_256k_heap": {
                "ok": real.ok,
                "tx_cu_when_stopped": real.tx_cu,
                "out_of_heap": oom(&real),
                "error": real.err,
                "last_log": last_err_log(&real),
            },
            "real_heap_256k_raised_cu": {
                "ok": real_cu_raised.ok,
                "out_of_heap": oom(&real_cu_raised),
                "tx_cu_when_stopped": real_cu_raised.tx_cu,
            },
            "unmodified_verify": {
                "ok": ok_true(&full),
                "total_tx_cu": if ok_true(&full) { json!(full.tx_cu) } else { Value::Null },
                "ceil_total_over_1_4m": if ok_true(&full) { json!(full.tx_cu.div_ceil(TX_CU_LIMIT as u64)) } else { Value::Null },
                "error": last_err_log(&full),
                "heap_frame_high_water_bytes": num(&full.kv, "heap_peak"),
                "scratch_arena_high_water_bytes": num(&full.kv, "scratch_peak"),
                "peak_live_memory_bytes": num(&full.kv, "heap_peak_live"),
                "allocs": num(&full.kv, "allocs"),
                "negative_checks": neg_unmod,
                "breakdown": breakdown,
            },
            "precomputed_quotient_degree_variant": {
                "ok": ok_true(&pre),
                "total_tx_cu": pre.tx_cu,
                "ceil_total_over_1_4m": pre.tx_cu.div_ceil(TX_CU_LIMIT as u64),
                "peak_live_memory_bytes": num(&pre.kv, "heap_peak_live"),
                "fits_real_limits": pre_real.ok,
                "real_limits_last_log": last_err_log(&pre_real),
                "tampered_proof_rejected": !t_pre.ok,
                "wrong_public_value_rejected": !w_pre.ok,
                "tampered_error": t_pre.kv.get("verify_error").cloned().or(t_pre.err.clone()),
                "wrong_public_error": w_pre.kv.get("verify_error"),
            },
        });

        if let Some(br) = &bench_rust {
            let r = if ok_true(&full) { br.run(true, &data, MODE_PLAIN) } else { br.run_ix(true, true, &data, pre_ix.clone()) };
            println!("   rust-keccak build: ok={} tx_cu={}", ok_true(&r), r.tx_cu);
            entry["rust_keccak_build"] = json!({
                "variant": if ok_true(&full) { "unmodified_verify" } else { "precomputed_quotient_degree_variant" },
                "ok": ok_true(&r),
                "total_tx_cu": r.tx_cu,
            });
        }
        per.insert(kind.name().to_string(), entry);
    }

    let so_bytes = real_bench.so.len();
    let out = json!({
        "generated_at": env("VCU_DATE"),
        "commit": env("VCU_COMMIT"),
        "method": "LiteSVM 0.18.4 (mainnet feature list) ; bench/verifier-cu program runs unmodified p3_uni_stark::verify (Plonky3 0.8.0) for the pqcb AIRs with params_for(kind); Keccak-256 via sol_keccak256; proofs from pqcb_circuits::prove_kind; tx CU from meta.compute_units_consumed. Stage CU from sol_remaining_compute_units probes. Full cost measured with a raised LiteSVM compute limit when 1.4M is exceeded (measurement only). See docs/DECISIONS.md D-033.",
        "config": pqcb_circuits::Kind::all().map(pqcb_circuits::params::vk_label),
        "num_queries": pqcb_circuits::Kind::all().map(|k| params_for(k).num_queries()),
        "tx_cu_limit": TX_CU_LIMIT,
        "raised_cu_limit_for_measurement": RAISED_CU_LIMIT,
        "heap_frame_bytes": HEAP,
        "measurement_scratch_account_bytes": SCRATCH_BYTES,
        "probe_overhead_cu_per_call": calib,
        "sbf_arch": env("VCU_ARCH"),
        "toolchain": {
            "cargo_build_sbf": env("VCU_BUILD_SBF"),
            "platform_tools": env("VCU_PLATFORM_TOOLS"),
            "sbf_rustc": env("VCU_SBF_RUSTC"),
            "litesvm": "0.18.4",
            "plonky3": "0.8.0",
        },
        "ceil_total_over_1_4m_note": "ceil(total CU / 1,400,000): a lower bound on transactions if verification could be split perfectly; p3 verify is one call, so a split needs a resumable verifier (not built)",
        "program_so_bytes": so_bytes,
        "program_so_bytes_rust_keccak": so_rust_path.as_ref().map(|p| std::fs::metadata(p).unwrap().len()),
        "instructions": Value::Object(per),
    });

    let path = root.join("bench/results.json");
    let mut doc: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    doc["onchain_verifier_cu"] = out.clone();
    std::fs::write(&path, serde_json::to_string_pretty(&doc).unwrap() + "\n").unwrap();
    println!("{}", serde_json::to_string_pretty(&out).unwrap());
    println!("wrote onchain_verifier_cu to {}", path.display());
}
