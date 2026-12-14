#!/usr/bin/env bash
# Start a local solana-test-validator with the pqcb program preloaded.
# Localnet only: this script never talks to devnet or mainnet.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LEDGER="${LEDGER:-$ROOT/test-ledger}"
SO="$ROOT/target/deploy/pqcb_program.so"
KP="$ROOT/target/deploy/pqcb_program-keypair.json"

ARGS=(--ledger "$LEDGER" --reset --quiet --rpc-port 8899 --bind-address 127.0.0.1)
if [ -f "$SO" ] && [ -f "$KP" ]; then
  PID=$(solana-keygen pubkey "$KP")
  ARGS+=(--upgradeable-program "$PID" "$SO" none)
  echo "Preloading pqcb program $PID"
else
  echo "No program build found ($SO); run: cargo build-sbf --manifest-path programs/pqcb/Cargo.toml"
fi
# Raise compute limit per tx is fixed at 1.4M by the runtime; we do not change it.
exec solana-test-validator "${ARGS[@]}"
