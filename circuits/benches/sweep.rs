//! `cargo bench -p pqcb-circuits` — Phase 1 settings sweep.
//!
//! For every configuration in `params::sweep()` and each circuit, measures proof bytes
//! (postcard-serialized `p3_uni_stark::Proof`; max and min over reps, since ZK salts and
//! varint encoding make the size vary slightly), native prove time and native verify time,
//! then merges the results into `bench/results.json` (keys `config`, `sweep`, and the
//! `proof_bytes` / `prove_ms_native` fields of `instructions.*` for the default config).
//!
//! Env: PQCB_SWEEP=default -> only measure each kind at its own params_for(kind) (D-068). PQCB_REPS=n (default 3).

use std::time::Instant;

use pqcb_circuits::apply::{self, ApplyWitness, Note};
use pqcb_circuits::common::*;
use pqcb_circuits::params::{self, params_for, ProofParams};
use pqcb_circuits::transfer::{self, TransferWitness};
use pqcb_circuits::withdraw::{self, WithdrawWitness};
use pqcb_circuits::{config::os_seed, prove_kind, verify_kind, AnyAir, Kind, F};
use p3_field::PrimeCharacteristicRing;
use serde_json::{json, Value};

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

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v[v.len() / 2]
}

fn measure(kind: Kind, p: &ProofParams, reps: usize) -> Value {
    let (trace, pubs) = trace_for(kind);
    let mut prove_ms = Vec::new();
    let mut verify_ms = Vec::new();
    let mut bytes = 0usize;
    let mut bytes_min = usize::MAX;
    for _ in 0..reps {
        let t = Instant::now();
        let proof = prove_kind(kind, p, trace.clone(), &pubs, os_seed());
        prove_ms.push(t.elapsed().as_secs_f64() * 1e3);
        bytes = bytes.max(proof.len());
        bytes_min = bytes_min.min(proof.len());
        let t = Instant::now();
        verify_kind(kind, p, &proof, &pubs).expect("bench proof must verify");
        verify_ms.push(t.elapsed().as_secs_f64() * 1e3);
    }
    let m = AnyAir::new(kind);
    json!({
        "circuit": kind.name(),
        "config": p.label(),
        "hash": p.hash.name(),
        "blowup": 1usize << p.log_blowup,
        "grinding_bits": p.grinding_bits,
        "fri_arity": 1usize << p.max_log_arity,
        "num_queries": p.num_queries(),
        "conjectured_bits_ethstark": p.log_blowup * p.num_queries() + p.grinding_bits,
        "trace_rows": m.machine().rows(),
        "trace_width": m.machine().width(),
        "proof_bytes": bytes,
        "proof_bytes_min": bytes_min,
        "prove_ms_native": (median(prove_ms) * 10.0).round() / 10.0,
        "verify_ms_native": (median(verify_ms) * 100.0).round() / 100.0,
        "reps": reps,
    })
}

fn now_utc() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    // Civil-from-days (Howard Hinnant).
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, (rem % 3600) / 60, rem % 60)
}

fn commit() -> String {
    std::process::Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "unknown".into())
}

fn main() {
    // `cargo bench` passes `--bench`. Also accepts `cargo bench -p pqcb-circuits -- default reps=3`
    // as an alternative to the PQCB_SWEEP / PQCB_REPS env vars.
    let args: Vec<String> = std::env::args().collect();
    let arg_reps = args.iter().find_map(|a| a.strip_prefix("reps=").and_then(|n| n.parse().ok()));
    let reps: usize = arg_reps.or_else(|| std::env::var("PQCB_REPS").ok().and_then(|s| s.parse().ok())).unwrap_or(3);
    let only_default = args.iter().any(|a| a == "default") || std::env::var("PQCB_SWEEP").map(|s| s == "default").unwrap_or(false);
    let configs = if only_default { vec![] } else { params::sweep() };
    let mut rows = Vec::new();
    for p in &configs {
        for kind in Kind::all() {
            let r = measure(kind, p, reps);
            eprintln!("{}", r);
            rows.push(r);
        }
    }
    if only_default {
        for kind in Kind::all() {
            let r = measure(kind, &params_for(kind), reps);
            eprintln!("{}", r);
            rows.push(r);
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let path = root.join("bench/results.json");
    let mut doc: Value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    let d = params_for(Kind::Transfer);
    doc["generated_at"] = json!(now_utc());
    doc["commit"] = json!(commit());
    if doc.get("cluster").is_none() {
        doc["cluster"] = json!("localnet");
    }
    doc["config"] = json!({
        "field": "BabyBear",
        "extension_degree": <pqcb_circuits::config::Challenge as p3_field::BasedVectorSpace<F>>::DIMENSION,
        "batch_pow_bits": d.batch_pow_bits,
        "commit_pow_bits": d.commit_pow_bits,
        "ood_pow_bits": d.ood_pow_bits,
        "blowup": 1usize << d.log_blowup,
        "grinding_bits": d.grinding_bits,
        "fri_arity": 1usize << d.max_log_arity,
        "final_poly_len": 1usize << d.log_final_poly_len,
        "num_queries": d.num_queries(),
        "label": d.label(),
        "vk_labels": Kind::all().map(params::vk_label),
        "final_poly_len_withdraw": 1usize << params_for(Kind::Withdraw).log_final_poly_len,
        "merkle_hash": d.hash.name(),
        "poseidon2_out": params::OUT,
        "security_bits": d.target_bits,
        "security_model": "target for the query count (ethSTARK formula); Plonky3 0.8.0 calculator gate in circuits/tests/security.rs (conjectured >= 128; proven is lower)",
        "zero_knowledge": true,
        "proof_serialization": "postcard(p3_uni_stark::Proof) 0.8.0",
    });
    doc["prover_machine"] = json!(format!("{} {} (native, release build)", std::env::consts::OS, std::env::consts::ARCH));
    if !doc["instructions"].is_object() {
        doc["instructions"] = json!({});
    }
    for kind in Kind::all() {
        if let Some(r) = rows.iter().find(|r| r["circuit"] == kind.name() && r["config"] == params_for(kind).label()) {
            let e = &mut doc["instructions"][kind.name()];
            if !e.is_object() {
                *e = json!({});
            }
            e["proof_bytes"] = r["proof_bytes"].clone();
            e["proof_bytes_min"] = r["proof_bytes_min"].clone();
            e["prove_ms_native"] = r["prove_ms_native"].clone();
            e["verify_ms_native"] = r["verify_ms_native"].clone();
            e["trace_rows"] = r["trace_rows"].clone();
            e["trace_width"] = r["trace_width"].clone();
        }
    }
    if !only_default {
        doc["sweep"] = json!(rows);
        doc["sweep_generated_at"] = doc["generated_at"].clone();
    }
    std::fs::write(&path, serde_json::to_string_pretty(&doc).unwrap() + "\n").unwrap();
    eprintln!("wrote {}", path.display());
}
