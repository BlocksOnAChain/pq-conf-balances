#!/usr/bin/env bash
# Measure the on-chain (SBF) cost of the Plonky3 verifier for the pqcb circuits in LiteSVM and
# write bench/results.json `onchain_verifier_cu`. docs/DECISIONS.md D-033. LiteSVM only:
# nothing is deployed and no cluster is contacted.
set -euo pipefail
cd "$(dirname "$0")"
ARCH="${VCU_ARCH:-v0}"
TOOLS="${VCU_TOOLS:-v1.52}"
# getrandom 0.4 (pulled in by pqcb-circuits for prover-side entropy) has no Solana backend.
# The verifier never asks for randomness, so select getrandom's "unsupported" backend.
export RUSTFLAGS='--cfg getrandom_backend="unsupported"'
cargo build-sbf --manifest-path program/Cargo.toml --tools-version "$TOOLS" --arch "$ARCH" --sbf-out-dir target/deploy
cargo build-sbf --manifest-path program/Cargo.toml --tools-version "$TOOLS" --arch "$ARCH" --features rust-keccak --sbf-out-dir target/deploy-rust-keccak
unset RUSTFLAGS
PT_RUSTC="$HOME/.cache/solana/$TOOLS/platform-tools/rust/bin/rustc"
export VCU_SO="$PWD/target/deploy/pqcb_verifier_bench.so"
export VCU_SO_RUST_KECCAK="$PWD/target/deploy-rust-keccak/pqcb_verifier_bench.so"
export VCU_ARCH="sbpf-$ARCH"
export VCU_PLATFORM_TOOLS="$TOOLS"
export VCU_BUILD_SBF="$(cargo build-sbf --version | head -1)"
export VCU_SBF_RUSTC="$("$PT_RUSTC" --version)"
export VCU_COMMIT="$(git rev-parse --short HEAD)"
export VCU_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cargo run --release -p pqcb-verifier-bench-harness
