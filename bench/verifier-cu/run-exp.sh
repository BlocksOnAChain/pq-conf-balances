#!/usr/bin/env bash
# exp/pq-options experiments (measurement only, LiteSVM; nothing deployed). Builds:
#   target/deploy       baseline (D-030 program + MODE_PARAMS/DESER_ONLY/HASH_CHAIN modes)
#   target/deploy-opt3  + fast-leaf, p3_keccak_syscall, p3_sparse_dot, p3_hoist_zv (digest-identical changes)
# then runs harness-x: `sweep all` (CU vs proof parameters), `hashchain`, and `profile <kind> [target_bits]`
# (flat instruction profile; symbolize with symbolize.py / callers.py against the unstripped .so).
set -euo pipefail
cd "$(dirname "$0")"
TOOLS="${VCU_TOOLS:-v1.52}"; ARCH="${VCU_ARCH:-v0}"
B='--cfg getrandom_backend="unsupported"'
RUSTFLAGS="$B" cargo build-sbf --manifest-path program/Cargo.toml --tools-version "$TOOLS" --arch "$ARCH" --sbf-out-dir target/deploy
RUSTFLAGS="$B --cfg p3_keccak_syscall --cfg p3_sparse_dot --cfg p3_hoist_zv" \
  cargo build-sbf --manifest-path program/Cargo.toml --tools-version "$TOOLS" --arch "$ARCH" --features fast-leaf --sbf-out-dir target/deploy-opt3
cargo build --release -p pqcb-verifier-bench-x
VCU_SO="$PWD/target/deploy/pqcb_verifier_bench.so" VCU_OUT=sweep-baseline.json ./target/release/pqcb-verifier-bench-x sweep all
VCU_SO="$PWD/target/deploy-opt3/pqcb_verifier_bench.so" VCU_OUT=sweep-opt3-all.json ./target/release/pqcb-verifier-bench-x sweep all
VCU_SO="$PWD/target/deploy-opt3/pqcb_verifier_bench.so" ./target/release/pqcb-verifier-bench-x hashchain
