# PQ Confidential Balances (pqcb)

Post-quantum confidential token balances on Solana. *Proposal · devnet demo · not audited.*

**Live demo (Solana devnet): <https://pq-conf-balances-five.vercel.app>**. `/demo` walks through ten steps with real devnet transactions, `/docs` is the documentation, `/research` the evidence behind the design.

![The landing page, the walkthrough, the attack lab and the docs](docs/walkthrough.gif)

Token-2022 Confidential Transfers rest on discrete log, which a quantum computer breaks. pqcb keeps the same flow (configure, deposit, apply, transfer, withdraw) and replaces the cryptography:

- **Balances** are Poseidon2 hash commitments instead of ElGamal ciphertexts.
- **Every change** carries a zero-knowledge Plonky3 STARK, proved on the client and verified on-chain across several transactions.
- **Amounts** reach the recipient and the auditor through X-Wing (ML-KEM-768 + X25519) channels.
- **One wallet approval** per apply, transfer or withdraw. A short-lived session key sends the rest.

How it works and what it costs: [docs/system-and-costs.md](docs/system-and-costs.md).

## Quick start

Needs Node 20 or later, pnpm 11, Rust with `cargo build-sbf`, and the Solana CLI (tested with Agave 3.1.14). The WASM prover is prebuilt in `sdk/wasm/`.

```bash
pnpm install
pnpm build:program        # the program, plus a test-only build for `pqcb demo forge`
pnpm -r build             # SDK, CLI, auditor service
pnpm build:site           # landing page, demo and docs → apps/web/out

pnpm validator            # terminal 1: local validator with the programs loaded
pnpm pqcb demo e2e        # terminal 2: full flow; also creates the local auditor keys
pnpm auditor              # terminal 2: auditor service on 127.0.0.1:8787
pnpm start                # terminal 3: http://127.0.0.1:3000
```

Other CLI demos: `pnpm pqcb demo attacks | forge | race | restore | oneclick`. To use devnet, set `PQCB_RPC=<devnet rpc> PQCB_FUNDER=<keypair.json> PQCB_TX_VERSION=1` (`forge` is localnet-only). The full CLI reference is at `/docs/reference/cli/`.

## Deploy the demo

The site and the auditor/faucet function (`api/index.ts`) deploy to Vercel from this repo with `vercel.json`. The build needs no Rust. The programs are already on devnet:

- pqcb: `DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd`
- streaming verifier: `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`

| Environment variable | Value |
| --- | --- |
| `NEXT_PUBLIC_PQCB_RPC` | Devnet RPC URL for the browser. Public: it ships in the bundle |
| `PQCB_RPC` | Devnet RPC URL for the service (secret) |
| `PQCB_CLUSTER`, `PQCB_PROGRAM_ID`, `PQCB_VERIFIER_ID` | `devnet` and the two program IDs above |
| `PQCB_AUDITOR_SHARES` | Three 2-of-3 auditor key shares, hex, comma-separated (secret) |
| `PQCB_FAUCET_KEYPAIR`, `PQCB_FAUCET_IP_SALT` | Funded devnet wallet, and the salt for hashed IPs in the rate-limit memo (secret) |
| `PQCB_FAUCET_LAMPORTS`, `PQCB_FAUCET_PER_IP_PER_DAY`, `PQCB_FAUCET_GLOBAL_PER_HOUR` | Payout size and limits. A demo run takes two payouts and returns what is left |

## Layout

| Path | What |
| --- | --- |
| `circuits/`, `prover/` | Plonky3 circuits and the WASM prover |
| `crypto/` | Keys, X-Wing channels, note encryption, auditor key shares |
| `programs/pqcb/` | The Solana program |
| `bench/verifier-cu/streaming/` | The on-chain STARK verifier; its Plonky3 patches are in `bench/verifier-cu/patches/` |
| `sdk/`, `cli/`, `clients/rust/` | TypeScript SDK, `pqcb` CLI, Rust client |
| `services/auditor/`, `api/` | Auditor and faucet service, and its Vercel function |
| `apps/web/`, `apps/docs/` | Site and docs |
| `bench/results.json` | The only source of the numbers shown on the site and in the docs |
| `docs/` | [System and costs](docs/system-and-costs.md), [design](docs/design/implementation-design.md), [decisions](docs/DECISIONS.md), [roadmap](docs/ROADMAP.md), [research notes](docs/research/README.md) |

[SPEC.md](SPEC.md) is the build spec.

## Tests

| Command | Checks |
| --- | --- |
| `cargo test --workspace --release --exclude pqcb-program` | Circuits, crypto, prover |
| `cargo test -p pqcb-program --release` (after `pnpm build:program`) | Full flow and attacks in LiteSVM |
| `pnpm -r test` | SDK and docs examples |
| `pnpm --filter @pqcb/web test:demo` | All ten demo steps on localnet; set `PQCB_SITE_URL` to test a deployed site |
| `pnpm --filter @pqcb/web test:landing`, `pnpm --filter @pqcb/docs test:site` | Landing page and docs |
| `pnpm privacy-scan` | No local paths, usernames or keys in shipped files |

CI runs on a local validator only. Devnet runs are manual.

## Known limitations

The full list is at `/docs/security/known-limitations/`. The main ones:

- **Not audited.** The demo also uses two changes to Plonky3's proof format that no cryptographer has reviewed.
- **Security level.** 128 bits conjectured and 75 bits proven, by Plonky3's own calculator.
- **Many transactions.** Proofs are tens of kilobytes, so on devnet a transfer takes 12 transactions (13 to a new recipient), an apply 12 and a withdraw 10.
- **Public metadata.** Senders, recipients, and deposit and withdrawal amounts are visible.
- **Classical keys remain.** Program authorities, fee payers and session keys are Ed25519.
- **Demo auditor.** One process holds all three auditor key shares.
- **Devnet and localnet only.** The SDK, CLI and service refuse mainnet.

Report security problems privately to the maintainers, not in a public issue.

## License

Apache-2.0.
