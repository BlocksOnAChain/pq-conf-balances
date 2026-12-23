#!/usr/bin/env bash
# Build the pqcb program (SBF) with local path prefixes remapped (scripts/remap-flags.sh), so the
# .so carries no local absolute paths. Nothing is deployed here.
#   (no argument)  localnet: target/deploy, the test-forge build in target/deploy-forge, the log-spoof
#                  test program in target/deploy-spoof, then the verifier (scripts/build-verifier.sh)
#   devnet         SBPF v3, platform tools v1.54 -> target/deploy-devnet, then the devnet verifier
# The verifier build is left without remapping: it must reproduce the deployed verifier's bytes, and
# it holds no local path (privacy-scan.mjs checks every .so in target/deploy*).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export RUSTFLAGS="$(bash scripts/remap-flags.sh) ${RUSTFLAGS:-}"
case "${1:-localnet}" in
  localnet)
    cargo build-sbf --manifest-path programs/pqcb/Cargo.toml --sbf-out-dir target/deploy
    cargo build-sbf --manifest-path programs/pqcb/Cargo.toml --features test-forge --sbf-out-dir target/deploy-forge
    cargo build-sbf --manifest-path programs/test-log-spoof/Cargo.toml --sbf-out-dir target/deploy-spoof
    env -u RUSTFLAGS bash scripts/build-verifier.sh
    ;;
  devnet)
    cargo build-sbf --manifest-path programs/pqcb/Cargo.toml --tools-version v1.54 --arch v3 --sbf-out-dir target/deploy-devnet
    env -u RUSTFLAGS bash scripts/build-verifier.sh devnet
    ;;
  *) echo "usage: build-program.sh [devnet]" >&2; exit 2 ;;
esac
