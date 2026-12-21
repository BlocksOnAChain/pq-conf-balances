# PQ Confidential Balances (pqcb)

**Proposal · devnet demo · not audited.** A research prototype of post-quantum confidential token balances on Solana. This is not official Solana documentation or software, and it is not affiliated with or endorsed by the Solana Foundation. Do not use it with real funds.

**Live demo (Solana devnet): <https://pqcb-demo.vercel.app>** — landing page, `/demo` (real devnet transactions from a burner wallet funded by a small devnet faucet) and `/docs`.

![Walkthrough: landing page, the interactive demo on localnet, the attack lab, the bill and the docs](docs/walkthrough.gif)

Balances are Poseidon2 hash commitments instead of ElGamal ciphertexts; every change is proved by a Plonky3 STARK built on the client; amounts reach the recipient and the auditor through channels opened with X-Wing (ML-KEM-768 + X25519, IETF draft). The flow is the same as Token-2022 Confidential Transfers: configure, deposit, apply, transfer, withdraw.

- Design: [docs/design/implementation-design.md](docs/design/implementation-design.md) · Background: [docs/design/research-paper.md](docs/design/research-paper.md)
- Build spec: [SPEC.md](SPEC.md) · Decisions and deviations: [docs/DECISIONS.md](docs/DECISIONS.md) · Build log: [PROGRESS.md](PROGRESS.md)
- Where it's going: [docs/ROADMAP.md](docs/ROADMAP.md) · Research behind it: [docs/research/](docs/research/README.md) · How the first build was run: [docs/history/](docs/history/README.md)

## Project status

- **Stage 0 is done: every proof is verified on-chain.** Transfer, apply and withdraw proofs are checked by our streaming Plonky3 verifier program, split across the proof-upload transactions. The off-chain attestor is removed. The live demo runs this build on devnet (D-035, D-037).
- **Stage 1 is done: honest, leaner proofs.** New proof parameters (degree-5 extension field, blowup 128, 16 queries, grinding at four points) reach 128 bits *conjectured* and 75 bits *proven* in Plonky3's own soundness calculator, checked in CI (D-038). Fewer transactions per operation on devnet: apply 17, transfer 17, withdraw 15 (Stage 0: 19–20, 18, 16; transfer excludes the one-time channel opening), lower verifier compute (D-039), and an SDK that reads the transaction size from the cluster (D-040). Devnet runs a new verifier next to the old one (D-041). See the [roadmap](docs/ROADMAP.md) for Stages 2–4 (one-click transfers and lanes, smaller proofs, aggregation).
- **Stage 2a is done: Apply survives incoming transfers.** The account stores pending note commitments in 8 slots; an Apply proof covers the oldest notes it was made for, and transfers or deposits that land during its upload stay pending for the next Apply. Circuit and verifier are unchanged; devnet runs a new pqcb program for the new account layout (D-042).
- **Main research conclusions** ([docs/research/](docs/research/README.md)): keep the architecture (hash commitments + client STARK + ML-KEM channels); no fully post-quantum, proof-verified transfer fits in one Solana transaction today or with any announced change, so the route to low cost is fewer transactions, one-click UX and, later, aggregation; the earlier proof parameters rated only 98–101 bits conjectured and 74 proven in Plonky3's own calculator; Stage 1 raised them to 128 conjectured / 75 proven (D-038).
- Not audited. Devnet and localnet only.

## What is real and what is a fallback

| Part | Status |
| --- | --- |
| Circuits (transfer, apply, withdraw), zero-knowledge proofs | Real |
| On-chain program: accounts, all instructions, pool cap, rate limit, attack checks | Real (localnet and devnet `7tgfVUjbm9BLAXLUwrm9V9hF74PeDLJMwzwu5G6Un17h`) |
| X-Wing (ML-KEM-768 + X25519) channels, ratchet, auditor channel, 24-word seed backup | Real (RustCrypto `x-wing` 0.1.1, not audited) |
| Restore keys and channels from the seed; single-transfer disclosure | Real in the SDK and CLI (`pqcb restore`, `pqcb disclose`, `pqcb verify-disclosure`) |
| Proving in the browser (WASM in a Web Worker) and in the CLI | Real |
| Auditor decryption and supply check | Real |
| On-chain proof verification | **Verification: on-chain Plonky3 verifier (split across transactions)**: streaming verifier program on localnet and devnet, not audited (D-035, D-037). The off-chain attestor is removed |
| Threshold auditor | **Demo key shares** (2-of-3, one process) |
| Post-quantum authorities | **Authority: classical keypair (demo)** |
| Q-day replay | **Simulation** |
| 4 KB transactions | Measured on devnet (v1 transactions) and on an Agave 4.4.2 local validator; the default local validator (Agave 3.1.14) uses 1,232-byte legacy transactions |
| 8 KB transactions | **Projection** |
| Devnet deployment | Done: pqcb program and streaming verifier on devnet (SBPF v3, v1 transactions), site + auditor service + faucet on Vercel (D-037). The earlier attestation build stays deployed for rollback. The forged-balance scene stays localnet-only (the test build is not deployed) |

Every number shown by the site and the docs is read from [`bench/results.json`](bench/results.json), which the benchmarks and the localnet and devnet runs write.

## Prerequisites

Tested with: Node 22 (≥ 20), pnpm 11, Rust stable with `cargo build-sbf`, Agave / Solana CLI 3.1.14 (`solana-test-validator`), and Google Chrome (only for the browser tests and the GIF). The WASM prover is prebuilt in `sdk/wasm/`, so the TypeScript packages build without `wasm-bindgen`.

## Quick start (about 3 minutes once built)

```bash
pnpm install
pnpm build:program        # the program (+ a test-only build for the forged-balance demo)
pnpm -r build             # SDK, CLI, auditor service
pnpm build:site           # landing page + interactive demo + docs → apps/web/out

# terminal 1: local validator with the program preloaded
pnpm validator

# terminal 2: scripted end-to-end flow; also creates the demo auditor keys
pnpm pqcb demo e2e
pnpm auditor              # auditor service on 127.0.0.1:8787 (keep it running)

# terminal 3: the site
pnpm start                # http://127.0.0.1:3000  →  /demo  and  /docs
```

Open <http://127.0.0.1:3000/demo> and step through the scenes: create a burner wallet, configure accounts and back up the seed, deposit, prove and send a private transfer (each chunk transaction links to an explorer), see what the chain, the recipient and the auditor each see, and run the five attacks the program must reject.

Measured on a fresh `git clone` (`node scripts/fresh-clone-check.mjs`, Apple Silicon, pnpm store and cargo registry already downloaded): install 2.8 s, `build:program` 6.7 s, `-r build` 10.4 s, `build:site` 5.9 s. A machine with empty caches also has to download the Rust crates and npm packages first, so the first build takes longer.

## Devnet

The hosted demo runs on Solana devnet. Mainnet is refused by the SDK, the CLI and the service (genesis-hash check).

- Program `7tgfVUjbm9BLAXLUwrm9V9hF74PeDLJMwzwu5G6Un17h` and streaming verifier `4qSy3tj2S9hNxYEUCva1RUbYyzGnFRVCdP68sG1FJgak` (Stage 2c.1: refund address on verify sessions and proof buffers, D-050), both built for SBPF v3 (`pnpm build:program:devnet`; devnet rejects the default v0 build) (D-021, D-037, D-041, D-042, D-050). The previous program `ASzhSQu8Uj2y4jNh8Y1CWWxP4SCeE7U6mYN42QgyAtjv` with verifier `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp`, the Stage 1 program `Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu` and the Stage 0 verifier `H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd` stay deployed for rollback. Proofs are verified on-chain.
- The earlier attestation build `FxX2sBqu9eLBDYsRm2233GMvNn8ctGxbTfM4xB4r6nSd` is still deployed but no longer used by this code (D-037).
- Site and service: Vercel, configured by `vercel.json`. The build needs no Rust (the WASM prover is committed). `/api/*` is one Node function (`api/index.ts`).
- Faucet: each burner wallet gets 0.25 devnet SOL, at most 3 payouts per IP per 24 h and 4 payouts per hour overall; the last scene returns the leftover SOL (D-023).

Vercel environment variables (production):

| Variable | Kind | What |
| --- | --- | --- |
| `NEXT_PUBLIC_PQCB_RPC` | build, public | Devnet RPC URL used by the browser (the only key allowed in the bundle) |
| `PQCB_RPC` | secret | Devnet RPC URL used by the service |
| `PQCB_CLUSTER`, `PQCB_PROGRAM_ID` | plain | `devnet`, program id |
| `PQCB_VERIFIER_ID` | plain | Streaming verifier program id |
| `PQCB_AUDITOR_SHARES` | secret | Demo 2-of-3 auditor shares |
| `PQCB_FAUCET_KEYPAIR`, `PQCB_FAUCET_IP_SALT` | secret | Faucet wallet, salt for the hashed IP in the rate-limit memo |
| `PQCB_FAUCET_LAMPORTS`, `PQCB_FAUCET_PER_IP_PER_DAY`, `PQCB_FAUCET_GLOBAL_PER_HOUR` | plain | Faucet terms |

The CLI against devnet: `PQCB_RPC=<devnet rpc> PQCB_FUNDER=<keypair.json> [PQCB_TX_VERSION=1] pnpm pqcb demo e2e` (also `attacks`; `forge` is localnet-only).

## More to try

```bash
pnpm pqcb demo attacks    # tampered proof, replay, redirect, drain, too fast: all rejected
pnpm pqcb demo forge      # test-only build: a forged balance is flagged by the supply check
pnpm pqcb demo race       # a transfer and a deposit land during an Apply upload; the Apply still lands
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
| `pnpm --filter @pqcb/web test:demo` | Every `/demo` scene against localnet; with `PQCB_SITE_URL=<url>` against a deployed devnet site |
| `pnpm --filter @pqcb/web test:landing` | Lighthouse, 375 px, numbers bound to results.json |
| `pnpm --filter @pqcb/docs test:site` | Every docs page, tabs, diagrams, links |

CI (`.github/workflows/ci.yml`) runs these jobs on a local validator only; the devnet runs are manual.

## Known limitations

The full list is at `/docs/security/known-limitations/`. The main ones:

1. Nothing is audited. The on-chain STARK verifier (a Plonky3 0.8.0 port with semantics-preserving patches, D-033/D-034/D-035) runs on devnet and localnet, not mainnet. The pqcb program trusts the verifier program named in `MintConfig.verifier`. The pool cap and rate limit still bound what can leave the vault.
2. Proofs are tens of kilobytes, so each proof-bearing operation needs many transactions: on devnet with v1 (4,096-byte) transactions, apply 19–20, transfer 21 (including 3 to open a channel) and withdraw 16 (`e2e_devnet_v1`); dozens of 1,232-byte transactions on the default local validator. The [roadmap](docs/ROADMAP.md) lowers this in stages.
3. Security: Plonky3 0.8.0's own soundness calculator puts every circuit at 128 bits *conjectured* (random-words conjecture for Reed–Solomon proximity gaps) and 75 bits *proven* (Johnson-bound list decoding). Proven 128 bits needs a degree-8 challenge field and about twice the proof size (measured off-chain, not adopted). `circuits/tests/security.rs` checks the conjectured figure on every CI run (D-038).
4. The in-circuit auditor cipher has not had external review. X-Wing is an IETF individual draft (draft-connolly-cfrg-xwing-kem-11), not an RFC, and the `x-wing` 0.1.1 crate is used as released without an audit (D-044).
5. Authorities are classical keypairs; fee payers are Ed25519.
6. Senders, recipients, deposit and withdrawal amounts are public.
7. The Token-2022 comparison is only partly measured: on the local validator only configure works, and on devnet even configure fails with the tested spl-token CLIs (see PROGRESS.md and D-024).
8. Receiving needs an Apply proof, and at most 8 notes can be pending. Transfers and deposits that land while an Apply uploads stay pending for the next Apply (fixed pending slots, D-042; `pqcb demo race` shows it). One spend per account can be in flight; lanes for parallel spends are planned in roadmap Stage 2.

## Security

Not audited. A private security contact will be listed here before the repository is published; until then, do not deploy this anywhere that holds value.

## License

Apache-2.0.
