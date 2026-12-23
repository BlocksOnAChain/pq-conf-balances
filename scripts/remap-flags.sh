#!/usr/bin/env bash
# Print rustc --remap-path-prefix flags so built artifacts (the prover WASM, SBF programs) carry no
# local absolute paths in panic locations: the repo root becomes /build, CARGO_HOME /cargo,
# RUSTUP_HOME /rustup and the home directory /home. rustc applies the last matching prefix, so the
# broadest (home) comes first. Usage: RUSTFLAGS="$(bash scripts/remap-flags.sh) ..." cargo ...
# scripts/privacy-scan.mjs checks the result.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REAL_HOME="$(eval echo "~$(id -un)")"
flags=()
for h in "$REAL_HOME" "${HOME:-}"; do [ -n "$h" ] && flags+=("--remap-path-prefix=$h=/home"); done
flags+=("--remap-path-prefix=$ROOT=/build")
[ -n "${RUSTUP_HOME:-}" ] && flags+=("--remap-path-prefix=$RUSTUP_HOME=/rustup")
flags+=("--remap-path-prefix=${CARGO_HOME:-$REAL_HOME/.cargo}=/cargo")
echo "${flags[*]}"
