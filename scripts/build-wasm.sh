#!/usr/bin/env bash
# Build the pqcb prover/crypto core to WASM and generate JS bindings for the SDK.
#   web  -> sdk/wasm/web   (ES module, loaded in a Web Worker)
#   node -> sdk/wasm/node  (CommonJS, used by the CLI, auditor and attestor services)
# Requires: rustup target wasm32-unknown-unknown, wasm-bindgen-cli 0.2.130.
set -euo pipefail
cd "$(dirname "$0")/.."
# Panic locations carry source paths: remap local prefixes so the shipped .wasm has none
# (scripts/remap-flags.sh; checked by scripts/privacy-scan.mjs).
RUSTFLAGS="$(bash scripts/remap-flags.sh) ${RUSTFLAGS:-}" cargo build -p pqcb-prover --target wasm32-unknown-unknown --release
WASM="${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/pqcb_prover.wasm"
wasm-bindgen --target web --out-dir sdk/wasm/web "$WASM"
wasm-bindgen --target nodejs --out-dir sdk/wasm/node "$WASM"
# The nodejs target emits CommonJS; the SDK package is "type": "module".
echo '{ "type": "commonjs" }' > sdk/wasm/node/package.json
ls -l sdk/wasm/web/*.wasm sdk/wasm/node/*.wasm
