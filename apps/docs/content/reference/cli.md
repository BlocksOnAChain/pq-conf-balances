# CLI

`pqcb` runs against a local validator (default `http://127.0.0.1:8899`) or Solana devnet. Set `PQCB_RPC` to choose; any non-loopback URL must answer with devnet's genesis hash, and mainnet is refused.

- **Devnet funding.** On devnet, `PQCB_FUNDER` names a keypair file that funds each run's ephemeral fee-payer keypair (1 SOL by default, swept back at the end).
- **Transaction format.** `PQCB_TX_VERSION=1` switches to 4,096-byte v1 transactions.
- **Where to run it.** Run it from the repository root with `pnpm pqcb …`. Proving runs locally (the WASM core in Node).

| Command | Does |
| --- | --- |
| `pqcb mint create [--rate-limit-bps 500]` | Creates a test SPL mint and a pool for it |
| `pqcb account create <name> [--tokens N]` | New owner keypair, funded token account, ConfigureAccount + auditor channel; prints the 24-word backup |
| `pqcb deposit <name> <amount>` | Deposit from the account's token account |
| `pqcb apply <name>` | Apply pending notes and deposits |
| `pqcb transfer <from> <to> <amount>` | Confidential transfer |
| `pqcb withdraw <name> <amount>` | Withdraw to the account's token account |
| `pqcb balance <name>` | Locally decrypted balance, checked against the on-chain C |
| `pqcb audit` | Decrypt all transfers and run the supply check for the CLI's pool |
| `pqcb account close <name>` | Withdraw everything with r' = 0, then CloseAccount |
| `pqcb restore <name> <24 words>` | Rebuild a named account's keys and outgoing channels from its seed; keeps the balance opening already in the wallet file if it still matches C, otherwise the account can only receive and disclose |
| `pqcb disclose <name> <transfer signature> [--out file]` | Export the single-transfer disclosure (JSON) of one transfer the account sent or received |
| `pqcb verify-disclosure <file>` | Check a disclosure against the chain; needs no wallet. Prints `VALID` or `INVALID` |
| `pqcb demo e2e` | Scripted end-to-end flow; writes measured numbers to `bench/results.json` |
| `pqcb demo attacks` | The five attack-lab cases; each must be rejected |
| `pqcb demo forge` | Test-only build: a forged balance must be flagged by the auditor (localnet only: the test build is not deployed to devnet) |
| `pqcb demo race` | An Apply survives a transfer and a deposit that land during its upload |
| `pqcb demo restore` | Alice pays Bob, her wallet is rebuilt from the seed in an empty store, she pays Bob again without a new channel, and one transfer is disclosed and verified; writes the disclosure to `.pqcb/disclosure-<cluster>.json` and, when it passes, measured numbers to `bench/results.json` |
| `pqcb demo oneclick` | One-click apply, transfer (new and existing recipient) and withdraw with a keypair-backed test wallet that counts wallet requests; then an aborted operation (cleaned up and swept), then an abandoned one (page closed after 3 upload transactions) that the wallet recovers with `recoverAbandoned`; writes budget, spend, refunds and the abandoned-operation loss to `bench/results.json`. The other CLI commands sign everything with one keypair, so they need no one-click mode |
| `pqcb recover [<name>] [--keypair <file>] [--dry-run]` | Find and close abandoned one-click verify sessions and proof buffers whose refund address is the wallet (D-050), in one request; the wallet is `--keypair`, the named account's owner, or the CLI payer. `--dry-run` only lists them |
| `pqcb reconcile` | Supply check for the pool in `.pqcb/localnet.json` / `.pqcb/devnet.json` (written by `pqcb demo e2e`) |

State lives in `.pqcb/` (git-ignored): `cli.json` (`cli-devnet.json` on devnet) for the CLI pool and named accounts, `wallets-cli.json` (`wallets-cli-devnet.json`) for seeds and openings, `localnet.json` / `devnet.json` for the site's verifier program id and auditor shares. These keys are devnet and localnet keys and hold nothing of value.

## Amounts

Amounts are whole base units of the underlying mint (the test mint has 6 decimals, so `1000000` is 1 token).

## Example session

{{tabs:transfer}}
