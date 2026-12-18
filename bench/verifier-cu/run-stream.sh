#!/usr/bin/env bash
# exp/streaming-verifier: build the streaming verifier for SBPF v3 (tools v1.54) and run the
# LiteSVM measurements. Measurement only; nothing is deployed.
set -euo pipefail
cd "$(dirname "$0")"
RUSTFLAGS='--cfg getrandom_backend="unsupported" --cfg p3_keccak_syscall --cfg p3_sparse_dot --cfg p3_hoist_zv --cfg p3_fast_pattern_hash' \
  cargo build-sbf --manifest-path streaming/Cargo.toml --tools-version v1.54 --arch v3 --sbf-out-dir target/deploy-sv-v3
cargo build --release -p pqcb-stream-harness
for cmd in "$@"; do ./target/release/pqcb-stream-harness $cmd; done
