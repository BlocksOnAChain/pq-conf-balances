#!/usr/bin/env bash
# Start a local solana-test-validator with the pqcb program preloaded.
# Localnet only: this script never talks to devnet or mainnet.
#   target/deploy/pqcb_program.so         -> the real program
#   target/deploy-forge/pqcb_program.so   -> TEST-ONLY build (feature "test-forge"), separate id
#   target/deploy-verifier/pqcb_stream_verifier.so -> the streaming Plonky3 verifier (D-035)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LEDGER="${LEDGER:-$ROOT/test-ledger}"

# Ports: RPC_PORT (default 8899; WebSocket = RPC_PORT + 1). FAUCET_PORT, GOSSIP_PORT and
# DYNAMIC_PORT_RANGE are passed through when set (to run next to another local validator).
ARGS=(--ledger "$LEDGER" --reset --quiet --rpc-port "${RPC_PORT:-8899}" --bind-address 127.0.0.1)
# Ledger history: the auditor and the SDK read transaction history (getSignaturesForAddress /
# getTransaction). solana-test-validator keeps 10,000 shreds by default, which a long localnet
# session (e2e + attacks + forge + docs examples) can exceed; keep 1,000,000 (D-036).
ARGS+=(--limit-ledger-size "${LIMIT_LEDGER_SIZE:-1000000}")
[ -n "${FAUCET_PORT:-}" ] && ARGS+=(--faucet-port "$FAUCET_PORT")
[ -n "${GOSSIP_PORT:-}" ] && ARGS+=(--gossip-port "$GOSSIP_PORT")
[ -n "${DYNAMIC_PORT_RANGE:-}" ] && ARGS+=(--dynamic-port-range "$DYNAMIC_PORT_RANGE")
for DIR in deploy deploy-forge; do
  SO="$ROOT/target/$DIR/pqcb_program.so"
  KP="$ROOT/target/$DIR/pqcb_program-keypair.json"
  if [ -f "$SO" ] && [ -f "$KP" ]; then
    PID=$(solana-keygen pubkey "$KP")
    ARGS+=(--upgradeable-program "$PID" "$SO" none)
    echo "Preloading $DIR program $PID"
  elif [ "$DIR" = deploy ]; then
    echo "No program build found ($SO); run: pnpm build:program"
  fi
done
VSO="$ROOT/target/deploy-verifier/pqcb_stream_verifier.so"
VKP="$ROOT/target/deploy-verifier/pqcb_stream_verifier-keypair.json"
if [ -f "$VSO" ] && [ -f "$VKP" ]; then
  VID=$(solana-keygen pubkey "$VKP")
  ARGS+=(--upgradeable-program "$VID" "$VSO" none)
  echo "Preloading verifier program $VID"
else
  echo "No verifier build found ($VSO); run: pnpm build:program"
fi
exec solana-test-validator "${ARGS[@]}"
