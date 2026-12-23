#!/usr/bin/env bash
# Build the streaming Plonky3 verifier program (bench/verifier-cu/streaming; D-034, D-035).
#   (no argument)  SBPF v0, platform tools v1.54 -> target/deploy-verifier/        (localnet,
#                  Agave 3.1.14 test validator, legacy transactions)
#   devnet         SBPF v3, platform tools v1.54 -> target/deploy-verifier-devnet/ (devnet's format)
# The verifier builds in its own workspace (bench/verifier-cu), which carries the Plonky3 patches
# listed in bench/verifier-cu/patches (D-033/D-034). Five change no verdict; P1 (p3-merkle-tree,
# D-075) and P2 (p3-commit, p3-fri, p3-uni-stark; D-076), Stage 3c, devnet demo only, change the
# proof format and are patched in the root workspace too, so the prover and the WASM core build the
# same crates. The pqcb program links no Plonky3.
# cargo build-sbf writes <out>/pqcb_stream_verifier-keypair.json on the first build (the program
# id); later builds keep it. Nothing is deployed here.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
case "${1:-localnet}" in
  localnet) OUT="$ROOT/target/deploy-verifier"; ARCH=() ;;
  devnet) OUT="$ROOT/target/deploy-verifier-devnet"; ARCH=(--arch v3) ;;
  *) echo "usage: build-verifier.sh [devnet]" >&2; exit 2 ;;
esac
RUSTFLAGS='--cfg getrandom_backend="unsupported" --cfg p3_keccak_syscall --cfg p3_sparse_dot --cfg p3_hoist_zv --cfg p3_fast_pattern_hash' \
  cargo build-sbf --manifest-path "$ROOT/bench/verifier-cu/streaming/Cargo.toml" --tools-version v1.54 ${ARCH[@]+"${ARCH[@]}"} --sbf-out-dir "$OUT"
echo "verifier program id: $(solana-keygen pubkey "$OUT/pqcb_stream_verifier-keypair.json")"
