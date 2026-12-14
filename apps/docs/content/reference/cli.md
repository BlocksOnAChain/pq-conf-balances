# CLI

`pqcb` runs against a local validator only; it refuses non-loopback RPC URLs. Run it from the repository root with `pnpm pqcb …`. Proving runs locally (the WASM core in Node).

| Command | Does |
| --- | --- |
| `pqcb mint create [--rate-limit-bps 500]` | Creates a test SPL mint and a PQCB pool for it |
| `pqcb account create <name> [--tokens N]` | New owner keypair, funded token account, ConfigureAccount + auditor channel; prints the 24-word backup |
| `pqcb deposit <name> <amount>` | Deposit from the account's token account |
| `pqcb apply <name>` | Apply pending notes and deposits |
| `pqcb transfer <from> <to> <amount>` | Confidential transfer |
| `pqcb withdraw <name> <amount>` | Withdraw to the account's token account |
| `pqcb balance <name>` | Locally decrypted balance, checked against the on-chain C |
| `pqcb audit` | Decrypt all transfers and run the supply check for the CLI's pool |
| `pqcb account close <name>` | Withdraw everything with r' = 0, then CloseAccount |
| `pqcb demo e2e` | Scripted end-to-end flow; writes measured numbers to `bench/results.json` |
| `pqcb demo attacks` | The five attack-lab cases; each must be rejected |
| `pqcb demo forge` | Test-only build: a forged balance must be flagged by the auditor |
| `pqcb reconcile` | Supply check for the demo pool |

State lives in `.pqcb/` (git-ignored): `cli.json` for the CLI pool and named accounts, `wallets-cli.json` for seeds and openings, `localnet.json` for the demo's attestor key and auditor shares. These are localnet throwaway keys.

## Amounts

Amounts are whole base units of the underlying mint (the test mint has 6 decimals, so `1000000` is 1 token).

## Example session

{{tabs:transfer}}
