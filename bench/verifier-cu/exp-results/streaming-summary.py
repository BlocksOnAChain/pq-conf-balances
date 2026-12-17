#!/usr/bin/env python3
"""exp/streaming-verifier: summarise the measurement files into streaming-results.json and the
`streaming_verifier` key of bench/results.json. Every number is copied or aggregated from the
files named in `sources`; nothing is typed in by hand."""
import json, os, re, subprocess, datetime
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
CU_LIMIT, HEAP_LIMIT, V1_MAX = 1_400_000, 256 * 1024, 4096


def load(p):
    with open(os.path.join(HERE, p)) as f:
        return json.load(f)


def test_line(p):
    with open(os.path.join(HERE, p)) as f:
        return f.read().strip().splitlines()


units = load("streaming-units.json")
flows = load("streaming-flows.json")
local = load("localval/results-localval.json")

per_unit = defaultdict(lambda: {"cu": [], "heap": []})
for r in units["rows"]:
    if "unit" in r:
        per_unit[r["unit"]]["cu"].append(r["cu"])
        per_unit[r["unit"]]["heap"].append(r["heap_peak"] or 0)
unit_table = {u: {"cu_min": min(v["cu"]), "cu_max": max(v["cu"]), "heap_peak_max": max(v["heap"]), "n": len(v["cu"])}
              for u, v in sorted(per_unit.items())}

by_order = defaultdict(list)
for f in flows["flows"]:
    key = "random" if f["order_name"].startswith("random") else f["order_name"]
    by_order[key].append(f)
orders = {}
for k, fs in by_order.items():
    orders[k] = {
        "flows": len(fs),
        "all_verified": all(f["verified"] and f["all_ok"] for f in fs),
        "txs_min": min(f["txs"] for f in fs), "txs_max": max(f["txs"] for f in fs),
        "cranks_max": max(f["cranks"] for f in fs),
        "max_cu": max(f["max_cu"] for f in fs),
        "max_heap_peak": max(f["max_heap_peak"] for f in fs),
        "max_tx_bytes": max(f["max_tx_bytes"] for f in fs),
        "total_cu_max": max(f["total_cu"] for f in fs),
    }
best = by_order["planned-max-grid"]
all_flows = flows["flows"]
max_cu = max(f["max_cu"] for f in all_flows)
max_heap = max(f["max_heap_peak"] for f in all_flows)
max_bytes = max(f["max_tx_bytes"] for f in all_flows)
example = best[0]

so = os.path.join(HERE, "..", "target", "deploy-sv-v3", "pqcb_stream_verifier.so")


def count(p, pat):
    for l in test_line(p):
        m = re.search(pat, l)
        if m:
            return {k: int(v) for k, v in m.groupdict().items()}
    return None


native = count("streaming-differential-native.txt", r"cases=(?P<cases>\d+) accepted=(?P<accepted>\d+) rejected=(?P<rejected>\d+)")
sbf = count("streaming-differential-sbf.txt", r"cases=(?P<cases>\d+) accepted=(?P<accepted>\d+) rejected=(?P<rejected>\d+)")
ref = count("streaming-refcheck.txt", r"cases=(?P<cases>\d+) accepted=(?P<accepted>\d+) mismatches=(?P<mismatches>\d+)")
sec = count("streaming-security.txt", r"(?P<passed>\d+) passed; (?P<failed>\d+) failed")
logq = count("streaming-logq.txt", r"(?P<passed>\d+) passed; (?P<failed>\d+) failed")

go = (max_cu <= CU_LIMIT and max_heap <= HEAP_LIMIT and max_bytes <= V1_MAX
      and all(o["all_verified"] for o in orders.values())
      and sec["failed"] == 0 and ref["mismatches"] == 0)

commit = subprocess.run(["git", "-C", ROOT, "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
out = {
    "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
    "commit_measured": commit,
    "what": "Streaming on-chain verifier for the withdraw STARK (exp/streaming-verifier, D-031). Full p3_uni_stark::verify checks, split into units run by the proof-upload transactions. SBPF v3 (platform-tools v1.54), LiteSVM 0.18.4 with the devnet feature snapshot, v1 transactions (1.4M CU, 256 KiB heap in the message config). Not audited.",
    "params": "D-011 DEFAULT_PARAMS (Keccak-256 via syscall, blowup 32, 20 grinding bits, arity 8, final poly 8, 22 queries)",
    "go": go,
    "limits": {"cu_per_tx": CU_LIMIT, "heap_bytes": HEAP_LIMIT, "v1_tx_bytes": V1_MAX},
    "max_cu_per_tx": max_cu, "cu_margin": CU_LIMIT - max_cu,
    "max_heap_peak_bytes": max_heap, "max_tx_bytes": max_bytes,
    "txs_to_upload_and_verify": {"best": orders["planned-max-grid"]["txs_max"], "uniform_3800_planned": orders["planned"]["txs_max"],
                                 "worst_measured_order": max(o["txs_max"] for o in orders.values())},
    "txs_withdraw_today_attestation_devnet_v1": "bench/results.json e2e_devnet_v1 steps[withdraw].tx_count",
    "orders": orders,
    "per_unit_cu": unit_table,
    "per_unit_sum_max_cu": sum(v["cu_max"] for v in unit_table.values()),
    "example_planned_max_grid": {"proof_bytes": example["proof_bytes"], "grid": example["grid"],
                                  "per_tx": [{k: t[k] for k in ("label", "cu", "bytes", "units")} for t in example["per_tx"]]},
    "proof_bytes_range": [min(f["proof_bytes"] for f in all_flows), max(f["proof_bytes"] for f in all_flows)],
    "binary_bytes_v3": os.path.getsize(so),
    "tests": {"native_differential": native, "sbf_differential": sbf, "unpatched_crates_io_refcheck": ref,
              "state_machine_security": sec, "log_quotient_chunks_pin": logq},
    "local_validator": {
        "validator": local["validator_version"], "program_so": local["program_so"],
        "note": "Agave 3.1.14 test-validator: no v1 transactions and does not load the v3 build (exp-results/localval/v3-attempt.txt); run uses the same source built as SBPF v0 and legacy 1,232-byte transactions",
        "v1_attempt": local["v1_attempt"]["rpc_answer"].get("error", {}).get("message"),
        "runs": [{k: r[k] for k in ("proof_bytes", "chunk", "txs", "cranks", "final_status", "max_cu", "max_tx_bytes", "latency_ms_median", "latency_ms_max", "total_wall_ms")} for r in local["runs"]],
    },
    "sources": ["bench/verifier-cu/exp-results/streaming-units.json", "streaming-flows.json", "localval/results-localval.json",
                "streaming-differential-native.txt", "streaming-differential-sbf.txt", "streaming-refcheck.txt",
                "streaming-security.txt", "streaming-logq.txt", "target/deploy-sv-v3/pqcb_stream_verifier.so"],
}
# today's count, read from bench/results.json
res_path = os.path.join(ROOT, "bench", "results.json")
with open(res_path) as f:
    res = json.load(f)
today = next(s["tx_count"] for s in res["e2e_devnet_v1"]["steps"] if s["step"] == "withdraw")
out["txs_withdraw_today_attestation_devnet_v1"] = today

with open(os.path.join(HERE, "streaming-results.json"), "w") as f:
    json.dump(out, f, indent=2)
res["streaming_verifier"] = out
with open(res_path, "w") as f:
    json.dump(res, f, indent=2, ensure_ascii=False)
    f.write("\n")
print(json.dumps({k: out[k] for k in ("go", "max_cu_per_tx", "cu_margin", "max_heap_peak_bytes", "max_tx_bytes", "txs_to_upload_and_verify", "txs_withdraw_today_attestation_devnet_v1", "binary_bytes_v3", "tests")}, indent=1))
