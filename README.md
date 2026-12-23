# PQ Confidential Balances (pqcb)

Post-quantum confidential token balances on Solana, running on devnet. The SDK, the CLI and the service refuse mainnet RPCs.

**Live on Solana devnet: <https://pqcb-demo.vercel.app>** — landing page, `/demo` (a ten-step walkthrough with real devnet transactions; Alice's wallet is generated in the browser and funded by a small devnet faucet), `/research` and `/docs`.

**New to pqcb? Start with [pqcb at Stage 4: system and costs](docs/pqcb-stage4.md).** Earlier stages: [Stage 3c](docs/pqcb-stage3c.md).

![Walkthrough: landing page, the interactive walkthrough on localnet, the attack lab, the bill and the docs](docs/walkthrough.gif)

Balances are Poseidon2 hash commitments instead of ElGamal ciphertexts; every change is proved by a Plonky3 STARK built on the client and verified on-chain; amounts reach the recipient and the auditor through channels opened with X-Wing (ML-KEM-768 + X25519, IETF Internet-Draft). The flow is the same as Token-2022 Confidential Transfers: configure, deposit, apply, transfer, withdraw. With a wallet, each apply, transfer or withdraw takes one approval: a fresh session key, funded with the operation's exact budget, signs the multi-transaction proof upload and sends what is left back to the wallet.

- Design: [docs/design/implementation-design.md](docs/design/implementation-design.md) · Background: [docs/design/research-paper.md](docs/design/research-paper.md)
- Build spec: [SPEC.md](SPEC.md) · Decisions and deviations: [docs/DECISIONS.md](docs/DECISIONS.md) · Build log: [PROGRESS.md](PROGRESS.md)
- Roadmap and what we are waiting for: [docs/ROADMAP.md](docs/ROADMAP.md) · Research behind it: [docs/research/](docs/research/README.md) · How the first build was run: [docs/history/](docs/history/README.md)

## Project status

- **Every proof is verified on-chain.** Transfer, apply and withdraw proofs are checked by our streaming Plonky3 verifier program, split across the proof-upload transactions; no off-chain attestor (D-035, D-037).
- **Proof parameters, per circuit (D-068):** degree-5 extension field, blowup 256, 14 queries, 20 grinding bits plus 8 at the batch-combination, FRI-commit and out-of-domain points, final FRI polynomial 32 (64 for withdraw), 5-element Merkle salts and a vk hash that names the AIR revision. Every circuit reaches 128 bits *conjectured* and 75 bits *proven* in Plonky3 0.8.0's own soundness calculator, checked in CI (`security` in `bench/results.json`; D-038).
- **Circuits and verifier:** degree-4 Poseidon2 constraints with 16 auxiliary columns and 8 quotient chunks (D-067); hand-written proof decoders and one AIR build per verify step (D-069); the verifier's `Machine::eval` split to fit the SBF stack frame (D-070); `InitTail`, which lands the proof's tail in the first transaction (D-071); an SDK that reads the transaction size from the cluster (D-040).
- **Modified Plonky3, demo only.** The devnet demo uses two changes to Plonky3's proof format: one salt per Merkle leaf instead of one per matrix (D-075), and the zero-knowledge randomisation polynomial committed in the trace tree instead of its own tree (D-076). They make proofs smaller and verification cheaper, but no cryptographer has reviewed them and upstream Plonky3 does not accept this format, so a mainnet design would use the unmodified format. What each change does, its measured effect and its risks: `/docs/concepts/plonky3-changes/`.
- **Transactions per operation.** On devnet a one-click apply takes 12 transactions (also 12 for an apply of incoming notes), a first payment to a new recipient 13 including 1 channel-payload transaction, a payment to a known recipient 12 and a withdraw 10, each one wallet approval and one signed wallet transaction (`oneclick_devnet_v1`). On LiteSVM the verifier upload takes 11–12 / 12 / 9–10 transactions for transfer / apply / withdraw at 4,096 bytes over 20 proofs each, the pqcb instruction not counted (`stage3c."3c.3".kinds.*.flows_4k`).
- **Fewer approvals, client only.** The SDK signs each transaction once, folds the first proof chunk and configure's two instructions, and plans each upload: 9 wallet approvals for the whole `/demo` (`demo_browser_devnet_stage3c.wallet_approvals`; D-061 to D-066).
- **User experience and robustness:**
  - Apply survives incoming transfers: the account stores pending note commitments in 8 fixed slots, an Apply proof covers the oldest notes it was made for, and transfers or deposits that land during its upload stay pending for the next Apply (D-042).
  - Channels and the auditor channel use X-Wing (`draft-connolly-cfrg-xwing-kem-11`). A channel payload is a 1,169-byte wrap that starts with a format version byte, and every note key k_n is bound to the note commitment cm (D-044, D-045, D-047).
  - Sender→recipient pair secrets are derived from the seed, so a wallet restores its keys and channels from the seed, and its spendable balance from the seed plus a backup of the balance opening (D-045).
  - A single transfer can be disclosed by exporting its note key k_n; the key opens that note and no other. Events are attributed to the program that wrote them, so a forged event from another program is ignored (D-046).
  - One-click: one wallet approval per apply, transfer or withdraw, including a first transfer to a new recipient (the `Transfer` opens the channel, D-082). A per-operation session key with an exact budget signs the upload. If the page closes mid-operation, the wallet takes the rent back with `recoverAbandoned` or `pqcb recover` (D-048, D-050).
  - `/demo` runs all of it on devnet in ten steps (D-051 to D-055).
  - No key is ever derived from an Ed25519 signature.
- **Main research conclusions** ([docs/research/](docs/research/README.md)): keep the architecture (hash commitments + client STARK + ML-KEM channels); no fully post-quantum, proof-verified transfer fits in one Solana transaction today or with any announced change, so the built route to lower cost is fewer transactions and one-click UX.
- Devnet and localnet only.

## What is built

| Part | Status |
| --- | --- |
| Circuits (transfer, apply, withdraw), zero-knowledge proofs | Real |
| On-chain program: accounts, all instructions, pool cap, rate limit, attack checks | Real (localnet and devnet `DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd`) |
| X-Wing (ML-KEM-768 + X25519) channels, seed-derived pair secrets, ratchet, auditor channel, 24-word seed backup | Real (RustCrypto `x-wing` 0.1.1, used as released) |
| Restore keys and channels from the seed; single-transfer disclosure | Real in the SDK and CLI (`pqcb restore`, `pqcb disclose`, `pqcb verify-disclosure`) and on `/demo` |
| One-click apply, transfer and withdraw: one wallet approval, per-operation session key, recovery of abandoned rent | Real in the SDK and CLI (`pqcb demo oneclick`, `pqcb recover`) and on `/demo` |
| Proving in the browser (WASM in a Web Worker) and in the CLI | Real |
| Auditor decryption and supply check | Real |
| On-chain proof verification | **Verification: on-chain Plonky3 verifier (split across transactions)**: streaming verifier program on localnet and devnet (D-035, D-037). The off-chain attestor is removed |
| Threshold auditor | 2-of-3 key shares, all held by one process |
| Post-quantum authorities | Not built: authorities are classical keypairs |
| Q-day replay (on the site) | **Simulation** |
| 4 KB transactions | Measured on devnet (v1 transactions) and on an Agave 4.4.2 local validator; the default local validator (Agave 3.1.14) uses 1,232-byte legacy transactions |
| 12 KB transactions (SIMD-0784: PR closed unmerged on 2026-12-22, continued as Discussion #787; not active on Solana) | Not measured on a cluster; the docs' cost tables show a **Projection** |
| Devnet deployment | Done: pqcb program and streaming verifier on devnet (SBPF v3, v1 transactions), site + auditor service + faucet on Vercel (D-037). The forged-balance check (`pqcb demo forge`) is localnet-only (the test build is not deployed) |

Every number shown by the site and the docs is read from [`bench/results.json`](bench/results.json), which the benchmarks and the localnet and devnet runs write.

## Prerequisites

Tested with: Node 22 (≥ 20), pnpm 11, Rust stable with `cargo build-sbf`, Agave / Solana CLI 3.1.14 (`solana-test-validator`), and Google Chrome (only for the browser tests and the GIF). The WASM prover is prebuilt in `sdk/wasm/`, so the TypeScript packages build without `wasm-bindgen`.

## Quick start (about 3 minutes once built)

```bash
pnpm install
pnpm build:program        # the program (+ a test-only build for `pqcb demo forge`)
pnpm -r build             # SDK, CLI, auditor service
pnpm build:site           # landing page + interactive walkthrough + docs → apps/web/out

# terminal 1: local validator with the program preloaded
pnpm validator

# terminal 2: scripted end-to-end flow; also creates the local auditor keys
pnpm pqcb demo e2e
pnpm auditor              # auditor service on 127.0.0.1:8787 (keep it running)

# terminal 3: the site
pnpm start                # http://127.0.0.1:3000  →  /demo  and  /docs
```

Open <http://127.0.0.1:3000/demo> and go through the ten steps: set up Alice's wallet and a pool, configure her account and back up its 24 words, deposit and apply, send a one-click private transfer (each transaction links to an explorer), see what the recipient, the auditor and the supply check each see, apply while a payment lands mid-upload, restore from the backup and disclose one transfer, run the six attacks the program must reject, withdraw and recover the rent of an abandoned operation, and read the cost summary.

Measured on a fresh `git clone` (`node scripts/fresh-clone-check.mjs`, Apple Silicon, pnpm store and cargo registry already downloaded): install 2.8 s, `build:program` 6.7 s, `-r build` 10.4 s, `build:site` 5.9 s. A machine with empty caches also has to download the Rust crates and npm packages first, so the first build takes longer.

## Devnet

The hosted site runs on Solana devnet. Mainnet is refused by the SDK, the CLI and the service (genesis-hash check).

- Program `DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd` and streaming verifier `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9` (per-kind proof parameters, hand-written proof decoders, `InitTail`, the demo-only Plonky3 format changes; D-067 to D-077), both built for SBPF v3 (`pnpm build:program:devnet`; devnet rejects the default v0 build) (D-021, D-037, D-041, D-042, D-050). Proofs are verified on-chain.
- Site and service: Vercel, configured by `vercel.json`. The build needs no Rust (the WASM prover is committed). `/api/*` is one Node function (`api/index.ts`).
- Faucet: a `/demo` run takes two payouts of devnet SOL (`PQCB_FAUCET_LAMPORTS` each), one for Alice's wallet and one for the key that sets up the pool and pays for Bob and Carol; the service enforces a per-IP limit per 24 hours and a global limit per hour, set with `PQCB_FAUCET_PER_IP_PER_DAY` and `PQCB_FAUCET_GLOBAL_PER_HOUR` (`services/auditor/src/service.ts`); the last step returns the leftover SOL of both (D-023, D-052).

Vercel environment variables (production):

| Variable | Kind | What |
| --- | --- | --- |
| `NEXT_PUBLIC_PQCB_RPC` | build, public | Devnet RPC URL used by the browser (the only key allowed in the bundle) |
| `PQCB_RPC` | secret | Devnet RPC URL used by the service |
| `PQCB_CLUSTER`, `PQCB_PROGRAM_ID` | plain | `devnet`, program id |
| `PQCB_VERIFIER_ID` | plain | Streaming verifier program id |
| `PQCB_AUDITOR_SHARES` | secret | 2-of-3 auditor key shares |
| `PQCB_FAUCET_KEYPAIR`, `PQCB_FAUCET_IP_SALT` | secret | Faucet wallet, salt for the hashed IP in the rate-limit memo |
| `PQCB_FAUCET_LAMPORTS`, `PQCB_FAUCET_PER_IP_PER_DAY`, `PQCB_FAUCET_GLOBAL_PER_HOUR` | plain | Faucet terms |

The CLI against devnet: `PQCB_RPC=<devnet rpc> PQCB_FUNDER=<keypair.json> [PQCB_TX_VERSION=1] pnpm pqcb demo e2e` (also `attacks`; `forge` is localnet-only).

## More to try

```bash
pnpm pqcb demo attacks    # tampered proof, replay, redirect, drain, too fast: all rejected
pnpm pqcb demo forge      # test-only build: a forged balance is flagged by the supply check
pnpm pqcb demo race       # a transfer and a deposit land during an Apply upload; the Apply still lands
pnpm pqcb demo restore    # rebuild a wallet from its seed, pay again without a new channel, disclose one transfer
pnpm pqcb demo oneclick   # one wallet approval per apply / transfer / withdraw; an abandoned operation's rent is recovered
pnpm pqcb recover --dry-run   # list rent a wallet can take back from abandoned one-click operations
pnpm pqcb mint create && pnpm pqcb account create alice --tokens 5000000 && pnpm pqcb deposit alice 1000000
pnpm pqcb apply alice && pnpm pqcb balance alice
```

The CLI reference is at `/docs/reference/cli/`.

## Repository layout

| Path | What |
| --- | --- |
| `circuits/` | Plonky3 AIRs (transfer, apply, withdraw), parameters, settings sweep (`cargo bench -p pqcb-circuits`) |
| `crypto/` | Seed, HKDF key derivation, X-Wing channels and pair secrets, ratchet, AES-GCM notes, Shamir shares |
| `prover/` | WASM bindings (`pnpm build:wasm`) |
| `programs/pqcb/` | Native Solana program; `tests/flow.rs` runs the full flow and attack lab in LiteSVM |
| `clients/rust/` | Rust client: instruction builders and native proving; `examples/` are the docs' Rust tabs |
| `sdk/` | `@pqcb/sdk` TypeScript client on `@solana/kit` |
| `cli/` | `pqcb` CLI (localnet or devnet) |
| `services/auditor/` | Auditor + faucet service (`/reconcile`, `/transfers`, `/faucet`, `/config`); local server and the Vercel function `api/index.ts` share `src/service.ts` |
| `apps/web/` | Landing page, `/demo`, `/lab` (Next.js static export) |
| `apps/docs/` | Docs site at `/docs`; `examples/` hold the tested TypeScript and CLI tabs |
| `bench/` | `results.json` (the only source of displayed numbers) and the Token-2022 baseline script |
| `docs/` | Design doc and research paper (`design/`), decisions log, [roadmap](docs/ROADMAP.md), [research reports](docs/research/README.md), [history](docs/history/README.md) of the first unattended build |

## Tests

| Command | Checks |
| --- | --- |
| `cargo test --workspace --release --exclude pqcb-program` | Circuits (positive and negative), crypto, prover |
| `cargo build-sbf … && cargo test -p pqcb-program --release` | Full flow + attack lab in LiteSVM, compute units |
| `pnpm -r test` | SDK, docs TypeScript examples |
| `node apps/docs/scripts/test-examples.mjs rust` | Docs Rust examples prove, verify and build instructions |
| `pnpm pqcb demo e2e \| attacks \| forge` | End to end on localnet |
| `pnpm --filter @pqcb/docs test:examples:localnet` | Docs TypeScript and CLI examples on localnet |
| `pnpm --filter @pqcb/web test:browser` | Browser proving (`/lab`), recipient and auditor decrypt |
| `pnpm --filter @pqcb/web test:demo` | All ten `/demo` steps against localnet; with `PQCB_SITE_URL=<url>` against a deployed devnet site |
| `pnpm --filter @pqcb/web test:landing` | Lighthouse, 375 px, numbers bound to results.json |
| `pnpm --filter @pqcb/docs test:site` | Every docs page, tabs, diagrams, links; then the privacy scan |
| `pnpm privacy-scan` | Every shipped artifact (site exports, SDK dist, every `.wasm`, `bench/results.json`, `target/deploy*/*.so`) has no absolute home path, local username, repo-local directory name, keypair array or token; `pnpm build:site` runs it too |

Rust builds that ship (`pnpm build:wasm`, `pnpm build:program[:devnet]`) remap local path prefixes (`scripts/remap-flags.sh`: repo → `/build`, `CARGO_HOME` → `/cargo`, home → `/home`), so panic locations carry no local paths. The verifier build is not remapped: it has to reproduce the deployed verifier's bytes.

CI (`.github/workflows/ci.yml`) runs these jobs on a local validator only; the devnet runs are manual.

## Known limitations

The full list is at `/docs/security/known-limitations/`. The main ones:

1. No third-party audit has been done. The on-chain STARK verifier (a Plonky3 0.8.0 port; five patches only change cost, D-033/D-034/D-035, and two demo-only changes alter the proof format and have had no cryptographer's review, D-075/D-076) runs on devnet and localnet, not mainnet. The pqcb program trusts the verifier program named in `MintConfig.verifier`. The pool cap and rate limit still bound what can leave the vault.
2. Proofs are tens of kilobytes, so each proof-bearing operation needs many transactions: on devnet with v1 (4,096-byte) transactions, apply 12, transfer 12 (13 for a first transfer to a new recipient, including 1 that uploads the channel payload) and withdraw 10 (`oneclick_devnet_v1`); dozens of 1,232-byte transactions on the default local validator. With a wallet each of these operations is one approval (1 transaction signed in it, also for a first transfer to a new recipient); the session key sends and pays for the rest. What would reduce the count further is listed under "What we are waiting for" in the [roadmap](docs/ROADMAP.md).
3. Security: Plonky3 0.8.0's own soundness calculator puts every circuit at 128 bits *conjectured* (random-words conjecture for Reed–Solomon proximity gaps) and 75 bits *proven* (Johnson-bound list decoding). A measured proven-128 option, a degree-8 field with 32 queries, has 125–148 KB proofs (`proven128_tier_offchain`, off-chain only); the current parameters give proofs of 34–45 KB on devnet (`e2e_devnet_v1`, D-068). The research describes another route, 34 queries and a little more grinding on the same field ([docs/research/proof-security-and-aggregation.md](docs/research/proof-security-and-aggregation.md) §4). Not adopted; deferred until aggregation (D-056). `circuits/tests/security.rs` checks the conjectured figure on every CI run (D-038).
4. The in-circuit auditor cipher has not had external review. X-Wing is an IETF individual draft (`draft-connolly-cfrg-xwing-kem-11`), not an RFC, and the `x-wing` 0.1.1 crate is used as released, with no third-party audit (D-044).
5. Authorities are classical keypairs; fee payers and one-click session keys are Ed25519.
6. Senders, recipients, deposit and withdrawal amounts are public.
7. The Token-2022 comparison is only partly measured: on the local validator only configure works, and on devnet even configure fails with the tested spl-token CLIs (see PROGRESS.md and D-024).
8. Receiving needs an Apply proof, and at most 8 notes can be pending. Transfers that land while an Apply uploads stay pending for the next Apply and keep their slot, counting toward the 8, until it lands; deposits that land then add to `pending_deposits`, which has no slot limit (fixed pending slots, D-042; `pqcb demo race` shows it). One spend per account can be in flight.
9. The seed restores keys and channels, but not the balance opening (b, r): r is fresh randomness at every update, so the wallet must back it up next to the seed (`restoreAccount` takes it). A leaked seed, or stolen wallet state, exposes every note of the account's channels (D-045).
10. If the page closes during a one-click operation, the session key is lost with it. The wallet takes back the verify-session and buffer rent with `recoverAbandoned`; the session key's own leftover and the fees stay lost: 449,600 lamports net on devnet in the `/demo` run (`demo_browser_devnet_stage3c.abandoned_recovery`, D-050).

## Security

Report weaknesses privately to the repository maintainers, not in a public issue; see `/docs/security/disclosure/`. No deployment holds value, and the code refuses mainnet RPCs.

## License

Apache-2.0.
