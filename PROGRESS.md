ALL PHASES DONE

## Current status (2026-12-23)

- **SPEC phases 0–8: done** (2026-12-14 localnet, 2026-12-15 devnet). The morning summary below is
  the record of that first build; its "Fallbacks" list is out of date where noted here.
- **Stage 0 of the roadmap: done.** Proofs are verified on-chain by the streaming Plonky3 verifier;
  the attestor (the D-013 fallback) is removed (D-033 to D-036). Devnet switched blue/green to the
  on-chain-verified build: pqcb `Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu`, verifier
  `H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd`; the attestation build stays deployed for rollback
  (D-037). Devnet e2e (v1): apply 19, transfer 21 incl. 3 channel txs, apply 20, withdraw 16
  transactions; all 5 attacks rejected (`e2e_devnet_v1`, `attacks_devnet_v1`).
- **Stage 1 of the roadmap: done** (D-038 to D-041). Proof parameters at 128 bits conjectured /
  75 proven in Plonky3 0.8.0's calculator (CI test), final polynomial 32, verifier compute
  cleanup, size-agnostic SDK, always-fold. Devnet runs the new verifier
  `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp` with the same pqcb program; the Stage 0 verifier
  `H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd` stays deployed for rollback. Devnet e2e (v1):
  apply 17, transfer 20 incl. 3 channel txs, apply 17, withdraw 15; all 5 attacks rejected.
  Plan and later stages: [docs/ROADMAP.md](docs/ROADMAP.md). Research: [docs/research/](docs/research/README.md).
- **Stage 2a of the roadmap: done** (D-042). An Apply proof no longer breaks when a transfer or
  deposit lands during its upload: the account stores pending note commitments in 8 slots and Apply
  consumes the oldest n it was proved for. Circuit and verifier unchanged. New account layout v2, so
  devnet runs a new pqcb program `ASzhSQu8Uj2y4jNh8Y1CWWxP4SCeE7U6mYN42QgyAtjv` with verifier
  `3EML…`; the Stage 1 program `Ekhb…` stays deployed for rollback. Devnet e2e (v1): apply 17,
  transfer 20 incl. 3 channel txs, apply 17, withdraw 15; all 5 attacks rejected; the mid-upload
  race test passes (`race_devnet_v1`).
- **Stage 2b (backend) of the roadmap: done** (D-044 to D-047). X-Wing (draft-11, RustCrypto
  `x-wing` 0.1.1, unaudited) replaces the custom ML-KEM + X25519 combiner; the pair secret is
  derived from the sender's seed, so a wallet restored from the seed reuses its channels; each note
  key binds the note commitment; single-transfer disclosure (`exportDisclosure` /
  `verifyDisclosure`, CLI `disclose` / `verify-disclosure`); event parsing now attributes log lines
  to the program that wrote them. Client-only: program `ASzh…` and verifier `3EML…` unchanged, new
  mints (clean break). Devnet e2e (v1): apply 17, transfer 19 incl. 3 channel txs (payload 1,169 B),
  apply 17, withdraw 15; 5 / 5 attacks rejected; restore + second transfer with 0 channel txs;
  disclosure verified in a fresh process. Not yet shown in the demo UI (separate stage).
- **Stage 3a of the roadmap: done** (D-061 to D-066, client only): 9 demo approvals instead of 13;
  see the Stage 3a section below.
- **Stage 3b of the roadmap: done** (D-067 to D-074): proof and verifier changes in our own code;
  live on devnet with pqcb `Anrhe…` and verifier `6n9q…`. See the Stage 3b section below.
- **Stage 3c of the roadmap: built, devnet round done, not shipped** (D-075 to D-077): two
  demo-only changes to Plonky3's proof format (devnet-demo exception to D-049/D-058; no
  cryptographer has reviewed them); new verifier `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`
  under the live pqcb program. Waits for the user's review and the environment switch. See the
  Stage 3c section below.
- **Still fallbacks:** demo auditor key shares (2-of-3 in one process), classical authority
  keypairs, Q-day/CRQC is a simulation, 8 KB transactions are a projection, ephemeral session
  keypairs in the demo.
- **Open:** Token-2022 baseline beyond configure (see Blockers); security contact and LICENSE file
  (see TODO); no audit.

## Morning summary (2026-12-14, localnet only; historical)

**What works**
- Plonky3 circuits for transfer, apply and withdraw. Measured: transfer proof 69,222 B,
  181 ms native and 421 ms WASM. All numbers are in `bench/results.json`.
- Native Solana program, 18 instructions, on `solana-test-validator`. The scripted flow passes:
  configure → deposit → apply → transfer → apply note → withdraw. The supply check passes.
  All 5 attacks are rejected on-chain (ProofInvalid, StaleCommitment, WrongRecipient,
  CapExceeded, RateLimited).
- Crypto: hybrid ML-KEM-768 + X25519 channels, ratchet, AES-GCM notes, 24-word seed backup.
  The TS SDK runs on @solana/kit. The WASM prover runs in a Web Worker. There is also a Rust
  client, the `pqcb` CLI, and the auditor + attestor service.
- Site:
  - landing page (Lighthouse 100/100);
  - `/demo`, 9 scenes (0–8), browser-tested against localnet;
  - `/docs`, 28 content pages (31 routes). Its TS, Rust and CLI tabs are run in tests.
- README with a quick start, known limitations and `docs/walkthrough.gif`.

**Fallbacks (labelled on screen, logged in DECISIONS)**
- Verification: off-chain attestation (Ed25519 precompile), not an on-chain STARK verifier
  (D-013).
- Demo key shares: a 2-of-3 Shamir auditor in one process.
- Classical authority keypairs.
- Q-day is a simulation.
- The 4 KB / 8 KB transaction figures are projections.
- The demo uses burner wallets.

**Blockers / TODO**
- Token-2022 CT baseline: only configure is measured; deposit fails with
  InvalidInstructionData (see Blockers).
- Devnet: done — program deployed, CLI runs recorded, site + service live at
  https://pqcb-demo.vercel.app (see "Devnet" below).
- No measurement yet of the SBF verifier's compute-unit cost.

**How to run the demo** (details in README.md)
```
pnpm install && pnpm build:program && pnpm -r build && pnpm build:site
pnpm validator                 # terminal 1
pnpm pqcb demo e2e && pnpm auditor   # terminal 2
pnpm start                     # terminal 3 → http://127.0.0.1:3000/demo
```

---

# PROGRESS

Resume rule: continue from the first phase below that is not marked DONE.

## Phase 0 — Scaffold: DONE (2026-12-14)
Checks run (all pass):
- `cargo build --workspace --all-targets` — ok
- `cargo clippy --workspace --all-targets -- -D warnings` — ok
- `cargo test --workspace` — ok (no tests yet)
- `cargo build-sbf --manifest-path programs/pqcb/Cargo.toml` — ok (skeleton .so in target/deploy)
- `pnpm install && pnpm -r build && pnpm -r typecheck` — ok
- `pnpm dev` → `curl http://127.0.0.1:3000/` returns the placeholder page with the proposal badge
- CI: `.github/workflows/ci.yml` (rust build/clippy/test, sbf build, ts build/typecheck/test, bench).
  Not run on GitHub (no remote); the same commands pass locally.
- Local validator: `pnpm validator` → `scripts/localnet.sh`

## Phase 1 — Circuits and measurement: DONE (2026-12-14)
Code: `circuits/src/{machine,poseidon2,params,common,transfer,apply,withdraw,config}.rs`.
Design notes: docs/DECISIONS.md D-005..D-011.

Checks:
- `cargo test -p pqcb-circuits --release` — 20/20 pass (1 unit + 19 integration), 0.4 s.
- `cargo test -p pqcb-circuits` (debug; Plonky3 checks every constraint row) — 20/20 pass.
  Negative tests fail at the intended constraint (verified with --nocapture):
  amount > balance (borrow, row 0), field wraparound v = p−1 (range window, row 15),
  wrong sk (K check, row 95), wrong recipient / stale C_old (verifier rejects: transcript
  binding), tampered proof bytes (4/4 rejected), skipped note still counted (sum update,
  row 127), wrong note opening (row 127), wrong auditor ciphertext (row 287),
  apply overflow past 2^64 (last row carry).
- Poseidon2 in-circuit rounds equal `p3_baby_bear::default_babybear_poseidon2_16`.
- `cargo bench -p pqcb-circuits` — 38 configurations × 3 circuits written to
  `bench/results.json` (`sweep` array, 114 rows; `instructions.*` hold the default config).
- `cargo clippy -p pqcb-circuits --all-targets -- -D warnings` — clean.

Measured (default config keccak256-b32-g20-a8-c0-f3, ZK on, 22 queries, Apple-silicon
native release build; source: bench/results.json, 3 reps, bytes = max over reps):

| circuit  | trace     | proof bytes (min–max) | prove ms (native, median) | verify ms (native) |
|----------|-----------|-----------------------|---------------------------|--------------------|
| transfer | 512 × 79  | 67,462 – 70,086       | 133.4                     | 1.30               |
| apply    | 1024 × 79 | 71,526 – 73,222       | 232.5                     | 2.24               |
| withdraw | 256 × 55  | 58,779 – 59,099       | 151.7                     | 0.96               |

Prove time is dominated by the 20-bit grinding (random), so it varies run to run.
Sweep range: transfer 64.6 KB (best) to ~98 KB (blowup 16, arity 2). These are well above the
design doc's 10–40 KB estimate (D-010).

## Phase 2 — Program and verifier: DONE (2026-12-14), verification = SPEC §10 fallback
Code: `programs/pqcb/src/{lib,error,state,util}.rs`, `instructions/*` (18 instructions),
`verifier/mod.rs`. Test: `programs/pqcb/tests/flow.rs` (LiteSVM 0.18.4, real Plonky3 proofs,
real SBF build). Decisions: D-012 (deviations), D-013 (attestation fallback).

Checks:
- `cargo build-sbf --manifest-path programs/pqcb/Cargo.toml` — ok (target/deploy/pqcb_program.so)
- `cargo test -p pqcb-program --release` — 2/2 pass. Full flow: init mint → configure
  Alice/Bob/Carol → auditor channels → deposit 1,000,000 → apply → transfer 250,000 → Bob
  apply (b = 250,000) → withdraw 40,000 (vault 960,000) → second transfer → freeze.
- Attack lab, each rejected with the right error:
  1 tampered proof byte → ProofInvalid (attestor also refuses to sign it);
  2 replayed transfer → StaleCommitment; 3 redirect to Carol → WrongRecipient (and rewriting
  the claimed recipient → ProofInvalid); 4 drain 2,000,000 → CapExceeded (garbage proof);
  5 withdraw 20,000 when 8,000 left in the hour → RateLimited. Plus frozen → AccountFrozen.
- `cargo clippy --workspace --all-targets --release -- -D warnings` — clean (only cargo's
  unused-workspace-dependency notices).

Measured CU (LiteSVM, bench/results.json `onchain.cu`): InitializeMint 12,150;
ConfigureAccount 9,033; OpenAuditorChannel 4,204; Deposit 5,344; ApplyPendingBalance ~40.7k;
Transfer ~40.4k; Withdraw ~44.2k; WriteProofChunk 762; Freeze 2,132. These include the
Ed25519-attestation check, NOT a Plonky3 verifier. Transactions per proof at 1,232 bytes:
transfer 71, apply 74, withdraw 62 (vary with proof size).

## Phase 3 — Crypto, SDK, WASM prover: DONE (2026-12-14)
Code: `crypto/` (hybrid KEM, ratchet, notes, auditor channel, 24-word backup, 2-of-3 shares),
`prover/` (wasm-bindgen API), `sdk/` (@pqcb/sdk on @solana/kit 8.6.0: accounts, instructions,
events, wallet, attestor, client, auditor), `apps/web/public/prover-worker.js` + `/lab` page.
Decisions: D-014 (crypto), D-015 (packaging, legacy txs).

Checks:
- `cargo test -p pqcb-crypto --release` — 7/7 pass (sizes, deterministic keys, channel +
  ratchet round trip, wrong-key/wrong-aad rejection, tampered X25519 half, auditor channel,
  24 words, Shamir any-two).
- `cargo test -p pqcb-prover --release` — 1/1 (prove transfer, verify, auditor decrypts).
- `pnpm build:wasm` — wasm32 build + wasm-bindgen (web + node), 2,723,227-byte .wasm.
- `pnpm --filter @pqcb/sdk test` — 5/5 pass in Node (WASM core): transfer proof 322 ms in Node.
- `pnpm --filter @pqcb/web build && pnpm --filter @pqcb/web test:browser` — **PASS** in headless
  Chrome (system Chrome via puppeteer-core): the Web Worker proved a 123,457 transfer
  (66,374-byte proof), proof verifies, recipient decrypts 123,457, auditor decrypts 123,457,
  H(k_a) == A, note opens cm.
- `cargo clippy --workspace --all-targets --release -- -D warnings` — clean; `pnpm -r typecheck` — clean.

Measured browser prove times (bench/results.json `instructions.*.prove_ms_wasm`, one run,
single-threaded WASM, headless Chrome on this Mac): transfer 473 ms, apply 626 ms, withdraw 399 ms.

## Phase 4 — CLI and auditor service: DONE on localnet (2026-12-14); devnet DONE (2026-12-15)
Code: `cli/src/{index,env,demo}.ts`, `services/auditor/src/index.ts`, `sdk/src/{spl,attacks}.ts`,
`programs/pqcb/src/instructions/test_forge.rs` (feature-gated). Decisions: D-016.

How to run (localnet):
```
pnpm build:program && pnpm -r build     # program (+ test-only build), SDK, CLI, services
pnpm validator                          # terminal 1: solana-test-validator with both programs
pnpm pqcb demo e2e                      # terminal 2
pnpm pqcb demo attacks
pnpm pqcb demo forge
pnpm auditor                            # HTTP service on 127.0.0.1:8787 (/reconcile, /attest)
```

Checks (all on solana-test-validator, Agave 3.1.14):
- `pnpm pqcb demo e2e` — **PASSED** (99 s): configure Alice/Bob, deposit 1,000,000, apply,
  transfer 250,000, Bob applies (decrypts 250,000), withdraw 40,000; balances Alice 710,000 /
  Bob 250,000, both match on-chain commitments; auditor decrypts the transfer (250,000) and
  reconciles: vault 960,000 = rebuilt total 960,000 → OK.
- `pnpm pqcb demo attacks` — **ALL REJECTED**: tamperedProof→ProofInvalid, replay→StaleCommitment,
  redirect→WrongRecipient, drain→CapExceeded, tooFast→RateLimited.
- `pnpm pqcb demo forge` — **FLAGGED**: on the test-only build Mallory deposits 1,000, forges C to
  1,000,000, sends a valid 500,000 transfer; reconciliation flags her (balance −499,000) and
  fails the supply check. The production build rejects instruction 200 (InvalidInstruction).
- `pnpm auditor reconcile` — ok; service `GET /reconcile` returns ok; `POST /attest` with a bad
  proof returns 422 "ProofInvalid".

Measured on localnet (bench/results.json `e2e_localnet`, one run; tx counts include buffer
create + chunk writes): configure 8 txs / 14,785 CU (configure + auditor channel ixs);
deposit 1 tx / 11,413 CU; apply 73 txs / 40,573 CU / 70,726 B proof; transfer 75 txs (incl. 3
for the first channel open) / 40,547 CU / 68,358 B; withdraw 62 txs / 45,597 CU / 59,003 B.
WASM-in-Node prove: apply 900 ms, transfer 870 ms, withdraw 197 ms (single runs; grinding
makes these vary).

Devnet runs of `pqcb demo e2e` and `attacks`: done 2026-12-15 (see "Devnet").

Re-run after adding byte tracking (latest `e2e_localnet`): apply 75 txs / 88,813 B on the wire /
41,533 CU; transfer 74 txs (incl. channel open) / 85,025 B / 40,083 CU; withdraw 63 txs /
73,890 B / 46,126 CU. `instructions.*.total_tx_bytes` now filled from this run.

## Phase 5 — Interactive demo `/demo`: DONE on localnet (2026-12-14)
Code: `apps/web/src/app/demo/page.tsx`, `apps/web/src/components/demo/scenes.tsx`,
`apps/web/src/lib/demo/session.ts`, `apps/web/src/lib/results.ts`, `apps/web/src/components/ui.tsx`,
`bench/token2022-baseline.mjs`. Decisions: D-017.

How to run:
```
pnpm validator      # terminal 1
pnpm pqcb demo e2e  # once, writes .pqcb/localnet.json (attestor key + auditor shares)
pnpm auditor        # terminal 2
pnpm --filter @pqcb/web build && pnpm --filter @pqcb/web start   # http://127.0.0.1:3000/demo
```

Checks:
- `pnpm --filter @pqcb/web test:demo` (headless Chrome, real localnet + service) — **PASSED**,
  29/29 checks: connect + pool; configure (24-word backup shown); deposit; apply (18 s incl.
  upload); transfer 250,000 (76 explorer links for chunk txs); three views: recipient 250000,
  auditor 250000, supply check ✓; Bob apply 0 → 250,000; all 5 attacks rejected with a landed
  failed transaction (ProofInvalid, StaleCommitment, WrongRecipient, CapExceeded, RateLimited);
  bill shows "Projection"; Q-day labelled "Simulation"; no horizontal overflow at 375 px.
- `pnpm --filter @pqcb/web build` — static export OK (`/demo`, `/lab`).

Token-2022 baseline (`node bench/token2022-baseline.mjs <spl-token>`): configure measured
(2 txs, 768 B, 9,956 CU); deposit/apply/transfer/withdraw **not measured** — see Blockers. The
bill scene shows those cells as "not measured" with the error.

## Phase 6 — Landing page: DONE (2026-12-14)
Code: `apps/web/src/app/page.tsx`, `apps/web/src/components/site.tsx`, `apps/web/src/app/globals.css`,
`apps/web/scripts/landing-test.mjs`. Decisions: D-018.

Checks (`pnpm --filter @pqcb/web build && pnpm --filter @pqcb/web test:landing`) — **PASSED**:
- Lighthouse mobile: performance 100, accessibility 100 (FCP/LCP 1.2 s, TBT 0, CLS 0).
- Lighthouse desktop: performance 100, accessibility 100 (FCP/LCP 0.3 s).
- 375 px: no horizontal overflow. Proposal badge present. 10 sections.
- Live-numbers band equals results.json (transfer proof 70.1 KB, 70 txs, 40,083 CU, 473 ms in
  browser, commit shown); no unit-suffixed numeric literals in page.tsx.
- Motion: CSS only, off under prefers-reduced-motion.
Note: results.json `commit` still names the Phase 0 bench commit; Phase 8 refreshes it.

## Phase 7 — Docs site: DONE (2026-12-14)
Code: `apps/docs/` (Next.js static export at /docs; content in `apps/docs/content/`), code-tab
sources `apps/docs/examples/{ts,cli}/`, `clients/rust/` (new `pqcb-client` crate + examples),
`cli/src/ops.ts` (per-operation CLI), SDK `closeAccount`, `scripts/merge-site.mjs`. Decisions: D-019.

Pages: all of SPEC §9 — Overview (4, with two Mermaid diagrams), Guides (7, each with the
template: what it does · accounts · TS/Rust/CLI tabs · on-chain vs private · cost from
results.json · errors · next step), Integrate (3), Concepts (5), Reference (6, incl. TypeDoc at
/docs/sdk-api/), Security (3), plus the design doc and research paper. Proposal banner on every
page; footer links to the design doc and research paper.

Checks:
- `node apps/docs/scripts/test-examples.mjs offline` — **PASSED**: TS examples typecheck; all 7
  Rust examples build, prove, verify (e.g. transfer proof → 7x chunks, withdraw-all leaves
  C = H(0, 0)).
- `pnpm --filter @pqcb/docs test:examples:localnet` — **PASSED** on localnet: TS `run-all`
  (create mint → 2 accounts → deposit → apply → transfer 250,000 → Bob applies 250,000 →
  withdraw 40,000 → audit OK → Bob transfers back → close Bob → audit OK) and the CLI script
  (same flow via `pnpm pqcb …`; audit "supply check OK"; close 839 CU).
- `pnpm build:site && pnpm --filter @pqcb/docs test:site` — **PASSED**: 31 pages load with
  banner + footer links, guide template sections and three tabs present, both Mermaid diagrams
  render without errors, 32 internal links resolve, TypeDoc output present, no console errors,
  no overflow at 375 px.
- `cargo clippy --workspace --all-targets -D warnings` clean; `pnpm -r typecheck` clean.
- CI: rust job runs the Rust examples; e2e-localnet job runs the TS + CLI examples; new `site`
  job builds the merged site and runs the landing (Lighthouse) and docs tests.

## Phase 8 — Release: DONE on localnet (2026-12-14); devnet deploy DONE (2026-12-15)
- **README.md**: what is real vs. fallback, prerequisites, 3-minute quick start, CLI extras,
  layout, test matrix, known limitations, security/devnet TODOs, walkthrough GIF.
- **Bench refreshed** at commit dd3caf2: `cargo bench -p pqcb-circuits -- default reps=3` →
  transfer 69,222 B / 181.3 ms, apply 73,606 B / 245.3 ms, withdraw 59,836 B / 71.3 ms
  (native); `test:browser` PASSED and re-measured WASM: 421 / 878 / 514 ms.
- `pnpm pqcb demo e2e` PASSED (104.1 s): configure 8 txs / 17,785 CU; deposit 1 tx / 473 B /
  11,413 CU; apply 74 txs; transfer 76 txs / 41,027 CU; apply(note) 76 txs / 89,566 B /
  42,074 CU; withdraw 61 txs / 72,032 B / 48,405 CU; supply check OK.
  `demo attacks`: 5/5 rejected. `demo forge`: flagged by reconciliation; production build
  rejects tag 200.
- `node scripts/fresh-clone-check.mjs` (clone of HEAD, warm caches): install 2.8 s,
  build:program 6.7 s, `-r build` 10.4 s, build:site 5.9 s, total 25.9 s — all ok.
- After the final edits: `test:demo` PASSED (all scenes + 5 attacks on localnet),
  `test:landing` PASSED, docs `test:site` PASSED (31 pages, 32 links).
- `docs/walkthrough.gif` recorded with `pnpm --filter @pqcb/web record:walkthrough`
  (49 frames, 2.09 MB).
- Fix: the /demo transfer scene no longer hard-codes "~68 KB / ~70 chunks"; it reads
  results.json.

## Blockers
- **Token-2022 confidential-transfer baseline beyond configure.** `spl-token
  deposit-confidential-tokens` fails on the local validator with `InstructionError(0,
  InvalidInstructionData)`. Tried: spl-token-cli 5.5.0 (system), 5.3.0 and 5.1.0 (installed in
  `.localenv/`); the validator's bundled Token-2022 is v7.0.0 (from the dumped program). Likely a
  CLI/program instruction-layout mismatch; next try: load a matching Token-2022 .so with
  `--upgradeable-program` / `--bpf-program` in `scripts/localnet.sh`, or a CLI release paired
  with token-2022 v7.0.0. Not verified. Transfer/withdraw then fail for lack of balance.

## TODO (not blocking)
- ~~SBF Plonky3 verifier CU probe (D-013).~~ Done, see "On-chain verifier CU" below (D-028).
- Devnet deploy (Phase 8): done 2026-12-15 (see "Devnet").
- Security contact in README/docs disclosure page; LICENSE file.

## Devnet (2026-12-15, attestation build; superseded by the 2026-12-18 switch below)

**Program.** `FxX2sBqu9eLBDYsRm2233GMvNn8ctGxbTfM4xB4r6nSd` (programdata
`CrPSahWGSMTmai3AzcoZBJsFvrJ171HLcFakYoTXHGJj`, upgrade authority = deployer
`AKfSF7SEDDHPiwJdp4MfWMV5tis8qp84TAnXRJ1Qdipw`). SBPF v3 build (`pnpm build:program:devnet`),
126,200-byte ELF, sha256 `ce1da493…8e8dd2` equals the on-chain programdata. Deploy tx
`5NwbPYdsqwD546LBEVocYeeVAfHtqVj4mCKSF6xShEVA3f4RqqXLPDrvCFFYp8x4LQ2VmEAQHtRJZXsaFGn223Rv`
(slot 533,339,903), cost 326,487,775 lamports. The test-forge build is not deployed (D-021).

**CLI e2e on devnet** (`bench/results.json` `e2e_devnet`, `e2e_devnet_v1`; supply check OK in both):

| step | localnet legacy txs / bytes / CU | devnet legacy txs / bytes / CU | devnet v1 txs / bytes / CU |
| --- | --- | --- | --- |
| apply (deposit) | 74 / 87,420 / 40,941 | 72 / 84,986 / 39,818 | 22 / 78,195 / 41,514 |
| transfer (incl. channel open) | 74 / 85,121 / 40,131 | 75 / 86,002 / 40,331 | 23 / 74,968 / 40,107 |
| apply (note) | 76 / 89,950 / 42,266 | 76 / 89,950 / 42,154 | 22 / 77,779 / 41,578 |
| withdraw | 59 / 69,406 / 44,301 | 61 / 71,744 / 40,471 | 18 / 63,808 / 46,887 |

Run time 83 s (legacy) and 59 s (v1); net cost of one run 7,645,200 and 6,630,200 lamports.
Final signatures: legacy `3ATSFLqQ…xH9Z`, v1 `KDYY3Ksc…a8yS` (full values in results.json).

**v1 (4,096-byte) transactions:** accepted on devnet (probe tx
`4BGCKD4NRBPTX8wVxfpamQxp4aHw3EePoMVHnfcPX5g6nGC7Av9gopYfQpWbtFBbjPXvC9euc7N3hY8dwJENTRJ8`,
3,182 bytes) and used for the `_v1` runs above (D-022).

**Attacks on devnet:** all five rejected with the expected errors in both formats
(`attacks_devnet`, `attacks_devnet_v1`, each with its failed-transaction signatures); net cost
10,828,925 (legacy) and 8,873,925 (v1) lamports after closing leftover proof buffers (D-023).

**Token-2022 baseline on devnet:** fails at configure (ZK ElGamal proof program rejects the
proof), every later step fails with custom error 48; recorded with program logs in
`baseline_token2022_ct_devnet` (D-024).

**Hosted service.** `api/index.ts` (one Vercel function) + `vercel.json`. Tested locally against
devnet: `/health`, `/config`, `/reconcile` 200; bad address 400; per-IP faucet limit returns 429
on the third payout. Vercel production env vars set. Faucet 0.25 SOL per burner, 3 per IP per
24 h, 4 per hour overall, 0.01 SOL reserve.

**Build check.** Fresh `git clone` with no cargo on PATH, running the exact `vercel.json`
install and build commands: build OK, `/api` module imports, browser RPC key present in the
bundle, server RPC key absent, all 174 HTML pages carry the label.

**Localnet regression (same commit):** `pqcb demo e2e` PASSED (113.6 s), `attacks` ALL REJECTED,
`forge` FLAGGED, and `test:demo` (every scene + 5 attacks in Chrome) PASSED.

**Hosted deployment: done.** The first push (`46506c4`, deployment
`dpl_49yUdrYaE43EJV2qoLAU9K47zfBT`) was BLOCKED by Vercel ("couldn't find a Git account for the
commit author"); commits are now authored as the GitHub user `BlocksOnAChain` (repo-local git config, per
the user's decision) and `2833736` deployed: `dpl_8cQ4CQXS6Hxy4AGeRQUq3hYJQdh6` READY.
Checks against https://pqcb-demo.vercel.app:
- `/`, `/demo`, `/docs/`, `/api/health` return 200; `/api/config` reports cluster devnet and the
  program id; the landing hero says the demo runs on Solana devnet; badge present.
- Live JS bundle: browser RPC key present, server RPC key absent.
- `PQCB_SITE_URL=https://pqcb-demo.vercel.app pnpm --filter @pqcb/web test:demo`: DEMO TEST
  PASSED — every scene, 27 devnet explorer links, recipient and auditor views, all five attacks
  rejected on-chain, leftover SOL returned. Measured browser-run cost 9,023,925 lamports
  (funded 250,000,000, returned 240,976,075; `demo_browser_devnet` in results.json). The
  0.25 SOL payout stays: it is about 28 times the net cost and covers the open proof buffer's rent.

## Design and copy polish (2026-12-15, D-026)

Landing, docs and demo restyled on the user's feedback; content, numbers and flows unchanged.
One accent colour across the site, "Post-Quantum Confidential Balances" in titles and navigation,
no em dashes or byline in rendered pages, the footer disclaimer line removed (badge, banner and
FAQ answer kept). The demo's dependent scenes (0, 3-7) are now strictly sequential; explainers
(1, 2, 8) open at any time. Checks on this commit: `pnpm -r typecheck` OK; `test:landing` PASSED
(Lighthouse mobile and desktop: performance 100, accessibility 100; no overflow at 375 px; band
equals results.json); `test:site` PASSED (31 pages, 32 internal links); reduced-motion check 0
animated elements on / and /demo; `test:demo` on localnet PASSED (47 checks, including the new
locking checks and all five attacks rejected).

## Demo rework (2026-12-17, D-028)

`/demo` reworked on the user's 12-point feedback; protocol, transactions, proofs and measurements
unchanged. All nine steps (explainers included) run in a fixed order; completed steps reopen for
review with their recorded outcomes; one-shot actions are not clickable once done; attacks can be
re-run after the first pass with a fee-payer check; restart lives in the demo header (and the last
step) and asks for confirmation. "burner" and "Q-day" replaced ("ephemeral session keypair",
"CRQC"), "Real" labels replaced by "Devnet"/"Localnet"/"Measured". Step 2 is a two-state
simulation. Each step leads with its key message and links to the design doc, research paper and
docs; addresses and raw values sit in "Technical details". Note 9 ("InvalidAccountForFee" on a
second Apply) reproduced on the deployed pre-fix site and fixed (D-028). Correction: the Token-2022
sample account holds no transfer (only configure succeeded on localnet); the demo no longer says
otherwise. Check results are in the commit message and the run report.

## Named program errors (2026-12-17, D-032)

Failed instructions now log `Program log: Error: <Name> (<code>)` before the runtime's
`custom program error: 0x…`, so explorers name the error. Success-path CU unchanged: the new
`PQCB_AB_SO` mode of `tests/flow.rs` replays every flow transaction against the previous build
and found 0 CU differences (798 successful transactions on the v3 build, 788 on v0).
`cargo test -p pqcb-program --release` 2/2 pass (attack errors also checked for the log line).
Devnet program upgraded in place (same id and authority; ProgramData extended, then upgraded;
net 0.0102 SOL); a failing devnet transaction shows `Error: InvalidInstruction (12)`.

## On-chain verifier CU (2026-12-17, D-033)

The D-013 TODO, measured in LiteSVM. Nothing was deployed and no cluster was contacted.
`bench/verifier-cu/run.sh` builds a separate SBF bench program. It runs the Plonky3 0.8.0
verifier on real withdraw, transfer and apply proofs (`DEFAULT_PARAMS`, Keccak-256 via
`sol_keccak256`, SBPF v0, 928,040-byte .so) and writes bench/results.json `onchain_verifier_cu`.
- **At the real limits (1.4M CU, 256 KiB heap) no circuit verifies.** The heap runs out after
  0.84M to 1.14M CU.
- **Full cost** (raised CU limit, scratch-account memory; measurement only):
  - withdraw: 14.8M CU, 281 KB peak live memory;
  - transfer: 20.4M CU, 440 KB;
  - apply: the unmodified verifier fails with "exceeded max BPF to BPF call depth" (symbolic
    AIR pass).
- **Variant with the AIR's quotient degree precomputed:** 9.2M / 11.1M / 15.0M CU. In
  withdraw/transfer, symbolic degree inference alone is 5.6M / 9.4M CU. Keccak syscalls are about
  1% of the total.
- **Verdict:** 1-tx and 2-tx are both infeasible. Multi-tx needs at least 7 to 15 transactions,
  plus a resumable verifier that does not exist yet. The attestation fallback (D-013) and its
  label stay.
- **Checks on SBF:** real proofs verify; a flipped proof byte and a changed public value are
  rejected.
- **Tests:** `cargo test --workspace --release` passes before and after (circuits 2+19,
  crypto 7, program flow 2, prover 1). The bench program has its own workspace and does not change
  the root workspace or CI.

## On-chain verification in the flow (2026-12-17, exp/onchain-verify, D-035 / D-036)

The attestor is removed. Transfer, apply and withdraw proofs are verified on-chain by the
streaming Plonky3 verifier program (D-034, extended to all three circuits). The pqcb
instruction consumes a Verified session bound to kind, public values and signer. Localnet and
local validator only; devnet still runs the attestation build from main.
- **v1 + SBPF v3** (Agave 4.4.2 test validator in `.localenv`, `e2e_localnet_v1`): transfer 19,
  apply 19 (21 when the planner cannot fold), withdraw 16 transactions; the state change rides
  in the last verification transaction. Max 1,265,712 CU per transaction.
- **Legacy + SBPF v0** (kit Agave 3.1.14, `e2e_localnet`): transfer 70, apply 75, withdraw 62.
- **pqcb instruction CU** (LiteSVM `onchain`): about 11–14k, down from about 41–44k with the
  Ed25519 attestation.
- **Equivalence:** native differential 8,804 cases, SBF differential 396, unpatched refcheck
  8,684, all 0 mismatches.
- All suites pass before and after; see the step-2 report for counts.

## Devnet switch to on-chain verification (2026-12-18, step 3, D-037)

Merged main (D-030..D-032) into exp/onchain-verify, then deployed blue/green on devnet: pqcb
`Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu` and verifier
`H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd`. The attestation build `FxX2…` is untouched.
- **Devnet (v1):** e2e passed (apply 19, transfer 21 incl. 3 channel txs, apply 20, withdraw 16
  transactions; reconcile ok), all 5 attacks rejected. See `e2e_devnet_v1`, `attacks_devnet_v1`.
- **SDK fixes for a load-balanced RPC:** verifier transactions keep the full CU limit; retry on
  BlockhashNotFound; `minContextSlot` floors after uploads and session steps.
- Local suites (cargo, clippy, verifier, SBF differential, SDK, site, localnet CLI flows,
  test:demo, Agave 4.4.2 v1 e2e) pass on the merge and after the SDK fixes.

## Stage 1: honest, leaner proofs (2026-12-18, D-038 to D-041)

- **Security:** degree-5 extension, blowup 128, 16 queries, grinding 20 + 8/8/8. Plonky3 0.8.0
  calculator: 128 conjectured / 75 proven for transfer, apply and withdraw (was 99 / 98 / 101
  conjectured, 74 proven). `circuits/tests/security.rs` runs in CI. Proof transcript domain is now
  `pqcb/v2/<kind>`, so old and new proofs cannot be confused.
- **Quick win and C1:** final polynomial 32; verifier without RNG and without `core::fmt` in the
  pattern hash; CU bounds refit. Equivalence: native differential 5,358 cases, SBF differential 186,
  unpatched refcheck 5,286, all 0 mismatches.
- **SDK:** transaction size from feature gates, chunks measured from real transactions, verifier
  costs generated from Rust (`sdk/src/verifier-params.ts`, checked in CI), always fold.
- **Transactions (v1 4 KB, proof operations):** localnet Agave 4.4.2: apply 17, transfer 16 (+3
  channel), apply 17, withdraw 15; devnet: 17 / 17 (+3) / 17 / 15 (Stage 0 devnet: 19 / 18 (+3) /
  20 / 16). Legacy localnet, several runs: apply 67, transfer 64–65 (+4), withdraw 57–58 (Stage 0
  `instructions_stage0`: 76 / 72 / 61). Counts vary by one between runs (proofs are randomized).
  LiteSVM planned max grid: 4 KB 16–17 / 17 / 14–15, 8 KB 9 / 10–11 / 8, 12 KB 7–8 / 8 / 7.
- **Suites:** cargo build/clippy/tests, verifier tests, SDK, site, landing, localnet CLI e2e /
  attacks / forge / reconcile, docs examples, Agave 4.4.2 v1 e2e and attacks, test:demo on
  localnet and against a local devnet build, devnet e2e / attacks / reconcile: all pass.
- **Devnet rollout:** new verifier only (pqcb build byte-identical, reused). `H5wk…`, `Ekhb…`,
  `FxX2…` untouched. Old-key results kept as `*_stage0` in `bench/results.json`.

## Stage 2a: Apply survives incoming transfers (2026-12-21, D-042)

- **Bug fixed.** Apply required `n == pending_count` and a matching Keccak chain, and folded all
  pending deposits, so any transfer or deposit landing during its ~17-transaction upload made the
  final transaction fail.
- **Mechanism.** `ConfidentialAccount` layout v2 (`pqcbACC2`, 502 B): 8 stored pending slots replace
  the chain value P; a `lane` byte and 15 reserved bytes leave room for lanes without another layout
  change. Apply data is `c_old | c_new | n | deposit`; the program builds the proof's public values
  from the stored `pending[0..n]` and the named deposit, then shifts the rest forward. New error
  `PendingMismatch`. SDK: `applyPending({ max })`, `pendingNotes` reads the slots. CLI:
  `pqcb demo race`. Circuit, prover and verifier unchanged.
- **Tests.**
  - LiteSVM `apply_pending_slots_race_and_negatives`: Apply survives a transfer and a deposit that
    land mid-upload, and a deposit landing during a deposit-only Apply; late arrivals apply next.
    Rejected: skip (ProofInvalid), reorder (ProofInvalid), forged note (ProofInvalid), n beyond
    pending (PendingMismatch), deposit beyond pending (PendingMismatch), deposit and count not
    matching the proof (ProofInvalid), double apply (StaleCommitment). Cap: a 9th note during an
    in-flight Apply gets PendingFull and lands once the Apply frees slots.
  - Full local suite: cargo tests 34 / 0, security test (128 conjectured), clippy, SBF builds,
    verifier `sdk_params` / `pattern_render`, SDK tests 24 / 0, site build, landing, docs site and
    examples, localnet CLI e2e / attacks / forge / race, auditor reconcile, `test:demo` localnet
    168 / 0.
  - Devnet (v1): e2e, 5 / 5 attacks rejected, race, reconcile ok (`e2e_devnet_v1`,
    `attacks_devnet_v1`, `race_devnet_v1`); Stage 1 values kept as `*_stage1`.
  - `test:demo` against a local build of the devnet site (service on the new program): 131 / 1
    ("revisit step 3" re-render check, no SDK call), then 132 / 0 on the single re-run.
- **Cost.** Rent-exempt deposit per account 1,004,250 → 1,622,250 lamports on devnet
  (`devnet_deploy_stage2a`). Transaction counts unchanged.
- **CI.** The landing Lighthouse check runs mobile five times (median), with one retry of five more
  if the median is under 95; the bar stays 95 (D-027 update).

## Stage 2b (backend): X-Wing, restore, single-transfer disclosure (2026-12-21, D-044 to D-047)

- **Crypto.** X-Wing KEM via RustCrypto `x-wing` 0.1.1 as released (ml-kem 0.2 and
  x25519-dalek 2 removed); `crypto/tests/xwing_draft11.rs` passes the three draft-11 Appendix C
  vectors. Channel payload = version ‖ X-Wing ct ‖ AES-256-GCM(chain_0) = 1,169 B (was 1,120 B);
  chain_0 = HKDF(seed, "pqcb/pair/v2" ‖ mint ‖ from ‖ to ‖ to_vk_hash); k_n = HKDF(chain_n,
  "pqcb/msg/v2" ‖ cm); sealed note 61 B. Version byte 2 everywhere.
- **SDK / CLI.** `restoreAccount` (seed + balance-opening backup), `ensureChannel` reuses an
  on-chain channel, `exportDisclosure` / `verifyDisclosure`, `parseEvents(logs, programId)` and
  `txEvents`; CLI `restore`, `disclose`, `verify-disclosure`, `demo restore`. Demo UI: only the
  API rename, and old saved sessions reset to step 0.
- **Event spoof (pre-existing gap).** LiteSVM `event_spoof_from_another_program`: a test-only
  program logs a byte-identical pqcb `ChannelOpened`; the old parser accepted it (alone and next to
  a real Deposit), the new one ignores it (`sdk/test/events.test.mjs`).
- **Tests.** Full local suite: cargo tests 40 / 0, security test (128 conjectured), clippy, SBF
  builds, verifier `sdk_params` / `pattern_render`, SDK tests 34 / 0, site build, landing, docs site
  and examples, localnet e2e / attacks / forge / restore / verify-disclosure (valid; tampered
  refused) / reconcile, `test:demo` localnet 169 / 0.
- **Devnet (v1, no deploy).** See D-047: e2e, 5 / 5 attacks, restore, disclosure, reconcile
  (`e2e_devnet_v1`, `attacks_devnet_v1`, `restore_devnet_v1`); Stage 2a values kept as `*_stage2a`.


## Stage 2c (backend): one-click apply, transfer and withdraw (2026-12-21, D-048, D-049)

- **Design.** One wallet-standard `signTransaction` request per operation funds a fresh in-memory
  Ed25519 session key (CSPRNG, non-extractable, never derived from a signature or the seed) with the
  exact budget: fees for the planned transactions + cleanup + sweep + 10 spare signatures, the peak
  rent, and a rent-exempt floor. On a first transfer to a new recipient the owner-signed OpenChannel
  is pre-signed in the same request (2 transactions, 1 approval). The session key signs every upload
  and verify transaction, then sweeps every lamport back to the wallet with no second prompt.
- **Security check.** The session key can only pay fees and rent: owner-only instructions refuse it,
  another key's verify session and proof buffer are refused, recipient and withdraw destination are
  bound by the proof (LiteSVM `session_key_powers`). No program change.
- **SDK / CLI.** `oneClick: { wallet, onSession?, signal? }` on `transfer`, `applyPending`,
  `withdraw`; `walletStandardSigner`, `keypairWalletStandard` (tests and scripts), `oneClickBudget`;
  `verifyAndSubmit` split into `planVerify` + `runVerify`. Keypair-payer flows unchanged. CLI keeps
  one keypair; `pqcb demo oneclick` runs the one-click path with a test wallet.
- **Failure.** Errors and aborts close the session and buffer and sweep. A closed page loses the
  budget (no recovery path without a program change; open point for the user).
- **Tests.** SDK 40 / 0 (6 new one-click tests: budget formula, never-short ledger replay, one
  request for 2 transactions, legacy-only wallets refused, transaction shape, sweep to 0), cargo tests
  41 / 0, security test (128 conjectured / 75 proven), clippy, docs site and examples, localnet e2e /
  attacks / forge / restore / disclosure / one-click / reconcile, `test:demo` localnet 169 / 0.
- **Devnet (v1, live program, no deploy).** One-click: 1 wallet request per operation, every session
  key swept to 0 (`oneclick_devnet_v1`); 5 / 5 attacks rejected (`attacks_devnet_v1`, Stage 2b values
  kept as `attacks_devnet_v1_stage2b`); reconcile OK; `test:demo` against a local build of the devnet
  site (service on the live program) 133 / 0. The demo UI is unchanged.
- **Docs.** SDK reference, integration guide, known limitations (session-key maximum loss), threat
  model, CLI reference; Plonky3 modifications section on the proof-system page; D-049 (no patching of
  third-party code; the five Plonky3 patches are a recorded exception); SIMD-0784 notes; the
  aggregation path report under docs/research.
- **Next.** Demo showcase stage (frontend only, on the 2b and 2c SDK).

## Stage 2c.1: recover rent from abandoned one-click operations (2026-12-21, D-050)

- **Change.** Verify sessions (verifier magic `PQCBVS02`, refund at byte 8800) and pqcb proof buffers
  (`pqcbPBF2`, 81-byte header, refund at 49) record a refund address at creation: the funding wallet.
  The refund key may only close; Close and Consume (and every buffer close) send the lamports only to
  that address. pqcb passes the session refund on Apply / Transfer / Withdraw. SDK `findRecoverable` /
  `recoverAbandoned` (one wallet request), CLI `pqcb recover`. Demo UI unchanged.
- **Tests (local).** Verifier: native differential 5,358 cases (81 accepted / 5,277 rejected,
  identical to the reference), SBF differential 186 cases, 0 mismatches; stream security tests 14 / 0
  (6 new: refund recorded, refund can only close, refund cancels mid-upload, no third key and lamports
  only to refund, consume needs authority + Verified + same statement and pays refund, a closed session
  cannot be consumed). pqcb LiteSVM flow 6 / 0 (new `one_click_refund_recovery`). Full suite once:
  cargo 42 / 0, security test (128 conjectured / 75 proven), clippy, SDK 43 / 0 (3 new recover
  tests), docs site and examples (rust and localnet), localnet e2e / attacks (5 / 5) / forge / restore
  / disclosure (valid and tampered) / one-click with abandoned-then-recovered / reconcile. The
  localnet `test:demo` was skipped by user decision (demo UI unchanged).
- **Devnet (green: pqcb `7tgfVUjbm9BLAXLUwrm9V9hF74PeDLJMwzwu5G6Un17h`, verifier
  `4qSy3tj2S9hNxYEUCva1RUbYyzGnFRVCdP68sG1FJgak`; live ASzh… / 3EML… untouched).** One-click: 1 wallet
  request per operation, session keys at 0. Abandoned after 3 upload transactions: wallet down
  172,924,925 lamports, `recoverAbandoned` returned 172,450,325 in 1 request, net loss 479,600
  (`oneclick_devnet_v1.abandoned`). 5 / 5 attacks rejected; reconcile OK. `test:demo` against a local
  build of the devnet site (local service on the green IDs): 132 / 1 on the first run (the known flaky
  "revisit step 3" check), 133 / 0 on the one allowed rerun. Deploy record: `devnet_deploy_stage2c1`.
- **Production switch (not done; needs the user).** Set `PQCB_PROGRAM_ID` / `PQCB_VERIFIER_ID` to the
  green IDs in Vercel, then push `stage2c1` (fast-forward of main). Rollback: promote the previous
  deployment and set the env back to ASzh… / 3EML… (both stay deployed).

## Stage 2 showcase: the whole Stage 2 design in the demo (2026-12-21, D-051 to D-055)

- **Change (frontend and tests only; no program, SDK or service change).** `/demo` has ten steps:
  setup, why post-quantum, account setup (configure, passphrase backup, deposit, one-click Apply),
  private transfer (one-click, opens the channel), three views, Apply with a payment landing mid-upload
  (held with `beforeSubmit`, said on screen), restore and disclose, attack lab with "Run all five",
  withdraw with an abandoned operation recovered after a real page reload, cost summary. Alice acts
  through a demo-generated wallet (no picker); each of her actions shows "With a real wallet: N
  approval(s)" from the SDK result. Deep dives are collapsed by default. Session format 3 resets older
  saved sessions. `demo-test.mjs` rewritten; every stepper click goes through `goStep` (waits until
  scrolling stops before and after), the root cause of the flaky "revisit step 3" check.
- **Tests (local).** Localnet `test:demo` with 5 revisit loops 211 / 0 (an earlier run stopped at
  "Run all five" on Puppeteer's 180 s protocol timeout, fixed in the test; no app change). Full suite
  once: cargo 42 / 0, security test, stream-verifier tests, clippy, SDK 43 / 0, typecheck and lint,
  docs examples (rust, TypeScript, localnet), site build, landing 14 / 0, docs site test, localnet e2e /
  attacks (5 / 5) / forge / restore / disclosure (valid and tampered) / one-click / reconcile: all pass.
- **Devnet (production IDs pqcb `7tgf…Un17h`, verifier `4qSy…FJgak`; nothing redeployed).**
  `test:demo` against a local build of the devnet site and a local service with the production IDs
  and faucet wallet: 179 / 0 on the first run, no rerun, revisit loop 5 / 5. Approvals: configure 4
  (v1 signs twice per owner transaction), deposit 2, every one-click operation 1, recover 1; 13 in
  total. Abandoned withdraw: 176,160,900 lamports found and recovered, net loss 479,600. Full run
  6.63 min; timed run (required path only, instant clicks) 5.84 min. Run cost about 0.0118 SOL from two
  0.25 SOL payouts, the rest returned. Record: `demo_browser_devnet_showcase`.
- **Ship.** No env change: push `showcase` (fast-forward of main). The per-IP faucet limit must allow
  two payouts per visitor when limits are set before sharing.

## Decisions recorded (2026-12-21, D-056 to D-060)

- Recorded in `docs/DECISIONS.md`: security stays 128 conjectured / 75 proven, proven 128 deferred
  (D-056); aggregation deferred until upstream Plonky3 recursion is ready (D-057); no third-party
  patches, confirming D-049 (D-058); Stage 3 not decided, own code only (D-059); 12,288-byte
  projections instead of SPEC's 8,192 (D-060). `docs/ROADMAP.md` and the docs roadmap page show
  Stage 2 done and a "What we are waiting for" section. Docs only; no code change.

## Stage 3a: fewer approvals and transactions, client only (2026-12-22, D-061 to D-066)

- **Change (SDK, demo labels, CLI counters, docs; no program change, nothing redeployed).** The SDK
  simulates unsigned and signs each transaction once (D-061); uploads carry their first chunk in the
  create transaction (D-062); configure sends ConfigureAccount and OpenAuditorChannel in one
  transaction (D-063); the verify planner searches landing orders and the queries-per-fold value and
  keeps today's plan unless the new one is shorter (D-064). SIMD-0784 is described as closed unmerged
  and continued as Discussion #787; apps/web projects at 12 KB (D-065). Moved to 3b (needs a program
  change): the Init+tail plan. Not in scope: folding `OpenChannel`.
- **Tests (local).** Full suite once: cargo 43 / 0 (incl. the new LiteSVM `folded_uploads_and_configure`
  with its negative cases), security test, stream-verifier tests, clippy, SDK 61 / 0, typecheck, lint,
  docs examples (rust, localnet), site build, landing and docs site tests, localnet e2e, attacks
  (5 / 5), forge, restore, disclosure (valid and tampered), one-click, reconcile: all pass. Localnet
  `test:demo` stopped at 129 / 0 by decision (D-066). Planner: fixture parity with a Rust search; 30
  plans on real proofs ran on LiteSVM exactly as planned (`stage3a.planner`).
- **Devnet (production IDs).** `test:demo` 180 / 0 on the first run, no rerun; approvals 9 (was 13).
  One-click: first payment 18 transactions (was 19), repeat 16, apply 17, withdraw 15; configure 3
  transactions and 1 approval; deposit 1; abandoned withdraw recovered, net loss 479,600 lamports;
  attacks 5 / 5. Records: `demo_browser_devnet_stage3a`, `oneclick_devnet_v1_stage3a`,
  `attacks_devnet_v1_stage3a`. At 4 KB the planner changes nothing; at 12 KB it saves one transaction
  on some transfers and on every measured withdraw (LiteSVM only).
- **Ship.** No env change: push `stage3a` (fast-forward of main after rebase).

## Stage 3b: own-code proof and verifier changes (2026-12-22, D-067 to D-072)

Branch `stage3b`, one step per agent, each gated before the next. Numbers below are LiteSVM
measurements from `bench/results.json` `stage3b."3b.1"`..`"3b.4"` (5 proofs per kind unless
stated; proof bytes from 10 proofs; transaction counts exclude the pqcb instruction, as before).
Nothing is deployed yet.

- **3b.1, P3 (fc86c1c, D-067).** Degree-4 Poseidon2 constraints: one S-box auxiliary column per lane
  (16), each pinned on every row; the maximum constraint degree falls from 8 to 4, so 8 quotient
  chunks instead of 16 (`LOG_QUOTIENT_CHUNKS` 3 → 2). Widths 95 / 95 / 71 (were 79 / 79 / 55).
  COSTS refit, SDK params and fixture regenerated, WASM rebuilt. Gates: circuits 24 / 24 incl. 5 new
  aux tests (with mutation checks), security 128 / 75 per kind, native differential 5,358 cases and
  SBF 186 cases with 0 mismatches, an independent review of the constraints (sound, no blocking
  finding). Test counts for 3b.1 and 3b.2 are from the step handoff notes; `bench/results.json`
  holds their security results and measurements. Proof bytes mean 53,076 / 56,180 / 46,570; 14 / 15 / 13 transactions at 4 KB.
- **3b.2, parameters (0a54b9e, D-068).** `params_for(kind)` replaces `DEFAULT_PARAMS`: blowup 256 and
  14 queries for all kinds, final polynomial 32 (transfer, apply) or 64 (withdraw); salt 5 BabyBear
  elements; vk preimage `pqcb/vk/v2/{kind}/{label}` with queries, target, salt, random codewords,
  challenge degree and AIR revision 2. WASM exports `vkLabel(kind)` / `vkHash(kind)` instead of
  `proofConfig()`. Gates: security 128 conjectured / 75 proven per kind (the test also fails below
  75 proven), new vk tests (circuits 4, verifier 1, SDK 1), native differential 5,187 and SBF 180
  cases with 0 mismatches, SDK 62 / 62. Proof bytes mean 50,084 / 53,316 / 42,348; 14 / 14–15 / 12
  transactions at 4 KB. Browser prove medians (headless Chrome, Apple M4): 2,041 / 3,804 / 923 ms,
  +1,061 / +1,965 / +395 ms against 3b.1, inside the 2 s rule with 35 ms to spare on apply. A slower
  device is not measured.
- **3b.3, verifier compute (f9f97ee C2, 929906e C1, 490e4ef bench).** Hand-written decoders for the
  proof sections, Head and TOut (`streaming/src/wire.rs`), with one `unsafe` conversion; the AIR is
  built once per WriteStep (D-069). Gates: C2 parse differential 839,489 cases, 0 mismatches, with
  mutation probes; native 5,187 and SBF 180 cases, 0 mismatches; SDK 62 / 62. Units-alone CU per
  proof −12.8 % to −15.2 % on the same proofs; planned 4 KB flows 4.52–4.54M / 5.13–5.20M /
  3.77–3.79M CU per proof; transactions at 4 KB unchanged (14 / 14–15 / 12); at 12 KB 6–7 / 7 / 5.
- **3b.4, stack fix and Init+tail (ba85c86 D-070, 33772e5 D-071, bc4a3d1 bench, bc07e17 scan
  script; 6df9b0c clippy style fix).** `Machine::eval` split into five heap-backed sections:
  symbolic constraints byte-identical before and after, no linked function over the 4,096-byte
  frame, 0 loads above `r10` in the final devnet `.so` (sha256 `fc9e8ba1…`). New verifier
  instruction `InitTail` (tag 4, header offset 204): the tail chunk lands in Init's transaction next
  to the short chunk; the SDK uses it only when it saves a transaction. Gates: circuits, security,
  vk, native 5,187 and SBF 180 cases with 0 mismatches; Init+tail LiteSVM tests 7 / 7 at 4,096 and
  12,288 B with 3 / 3 mutation probes caught; LiteSVM security 14 / 14; SDK 67 / 67; planner
  fixture TS = Rust. Transactions: 4 KB 14 / 14–15 / 12 (Init+tail changes nothing); 12 KB with
  Init+tail 5 / 6 / 5 (6–7 / 7 / 5 without).
- **3b.5, integration and docs.** D-072 records the kept `unsafe` and the rule that any Plonky3
  version change reruns the C2 parse, native and SBF differentials first; the same rule is a comment
  above the Plonky3 pins in `Cargo.toml` and `bench/verifier-cu/Cargo.toml`. README, ROADMAP
  (Stage 3b, a "Before mainnet" list from the new research note), the design doc and the docs site
  describe the 3b proof system; `docs/research/stark-in-snark-and-migration.md` added. COSTS refit
  over 20 proofs per kind at qpf 6 / 4 / 8 / 16 (D-073): no bound went up, thinnest margin 6.0 %
  (withdraw Z was 1.7 %); 900 flows verify under real limits; 4 KB 13–14 / 14–15 / 11–12, 12 KB
  with InitTail 5 / 6 / 4 (`stage3b."3b.5"`). Full suite once: cargo 52 / 0, verifier workspace
  31 / 0 (differentials on the devnet `.so`), clippy `-D warnings`, SDK 67 / 67, site and docs
  tests, and on a local validator e2e, attacks 5 / 5, forge, restore, one-click, disclosure and
  reconcile all pass. v3 stack check clean on the final verifier `.so` (`1ea23da2…`).
- **Devnet record** (new pqcb `AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb`, new verifier `6n9qrRy7XyEbqaMVMBDBquNssaabNuPfEyf2dTGNDL7H`, deployed next to
  `7tgf…` / `4qSy…`, which stay for rollback; the dumped program bytes equal the local builds,
  sha256 `1ea23da2…2761` / `691fbb54…807d`). `test:demo` against a local devnet build: 180 / 0
  checks, no rerun, 9 approvals, full run 6.49 min, 11,472,525 lamports, abandoned withdraw
  recovered with a net loss of 464,600 (`demo_browser_devnet_stage3b`). CLI one-click: apply 14,
  first payment 16 (2 channel), known recipient 14, apply notes 16, withdraw 12 transactions
  (Stage 3a 17 / 18 / 16 / 17 / 15), wallet net cost 75,000–100,000 lamports per operation (was
  90,000–110,000), 1 wallet request each (`oneclick_devnet_v1`). e2e and reconcile OK; 5 / 5 attacks
  rejected (`attacks_devnet_v1`). Forced `InitTail` over a real RPC (test script only, no SDK
  change): a withdraw proof verified in 11 transactions, max 977,744 CU (`inittail_devnet_stage3b`).
  The deployer funded the round; 2 SOL went back to the faucet afterwards (D-073).

## Stage 3c: demo-only Plonky3 proof-format changes (2026-12-23, D-075 to D-077)

Devnet demo only: the user granted an exception to the no-patching rule (D-049/D-058) for these two
changes. No cryptographer has reviewed them, the format is no longer upstream Plonky3's, and the
mainnet design basis stays the unmodified format. What each change does, why, its measured effect
and its risks: `apps/docs/content/concepts/plonky3-changes.md`. Measurements:
`bench/results.json` `stage3c`.

- **3c.1, P1 (282ad9e, 8a4340b bench, 00dbe5f review fixes; D-075).** One salt per hashed Merkle
  leaf instead of one per matrix (`p3-merkle-tree` `hiding_mmcs.rs`). Gates: circuits 32 / 32,
  patched crate 119 / 119 incl. 3 new tests, native differential 5,187 and SBF 180 cases with 0
  mismatches, C2 parse differential 794,561 cases with 0 mismatches, 46 tampered salts or openings
  rejected by both verifiers, LiteSVM security 14 / 14, SDK 67 / 67, v3 stack scan clean.
  Independent review: sound. Proof bytes mean 48,290 / 51,146 / 39,841; 13 / 13–14 / 11
  transactions at 4 KB (`stage3c."3c.1"`).
- **3c.2, P2 (d878d74, dd66428 bench; D-076).** The randomisation polynomial R committed in the
  trace's Merkle tree instead of its own (`p3-commit`, `p3-fri` `hiding_pcs.rs`, `p3-uni-stark`);
  layout 2, vk labels `-lay2`. Gates: circuits 32 / 32, patched crates (p3-uni-stark 125, p3-fri
  147), native differential 4,674 and SBF 162 cases with 0 mismatches, C2 parse differential
  706,378 cases with 0 mismatches, 87 transcript and tamper negatives rejected by both verifiers,
  LiteSVM security 14 / 14, SDK 67 / 67, v3 stack scan clean. Independent review: sound, with open
  [U] items listed in D-076.
- **3c.3, integration (58f1ce0 review fixes, d0b9344 bench, 0c6725c devnet; D-077).** D-076
  corrected on what is disclosed about R; a new test checks that a proof whose R opening is skewed
  inside the FRI batch is rejected by both verifiers (`p2_r_batch.rs`, through a test-only hook in
  the p3-fri patch that normal builds do not compile). COSTS refit over 20 proofs per kind at qpf
  6 / 4 / 8 / 16: no bound went up, several came down, thinnest margin 6.0 %; 900 flows verify
  under real limits, at most 1,289,977 CU per transaction; proof bytes mean 41,695 / 44,517 /
  34,069; 11–12 / 12 / 9–10 transactions at 4 KB, 4 / 5 / 4 at 12 KB with `InitTail`
  (`stage3c."3c.3"`). Browser prove medians 1,675 / 3,290 / 911 ms (Apple M4, headless Chrome,
  `stage3c."3c.3".browser_clean`). Full suite once: cargo 52 / 0, verifier workspace 34 / 0 with
  the devnet `.so`, clippy `-D warnings`, SDK 67 / 67, site and docs tests, and on a local
  validator e2e, attacks 5 / 5, forge, restore, one-click, disclosure and reconcile all pass.
- **Devnet record** (pqcb `AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb`, not redeployed: the
  local build is byte-identical to the live dump; new verifier
  `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`, dumped bytes equal the local build, sha256
  `7b704e02…ef13`, v3 stack scan clean; `6n9q…` stays for rollback; `devnet_deploy_stage3c`).
  `test:demo` against a local devnet build: 180 / 0 checks, no rerun, 9 approvals, full run 5.90
  min, 11,277,525 lamports, abandoned withdraw recovered with a net loss of 449,600
  (`demo_browser_devnet_stage3c`). CLI one-click: apply 12, first payment 14 (2 channel), known
  recipient 12, apply notes 12, withdraw 10 transactions, wallet net cost 65,000–90,000 lamports per
  operation, 1 wallet request each (`oneclick_devnet_v1`). e2e and reconcile OK; 5 / 5 attacks
  rejected (`attacks_devnet_v1`). The deployer funded the deploy and played the faucet's role; the
  faucet was not touched.

## Stage 4.A: bind every byte, on-chain opening, inbox policy, channel in transfer (2026-12-23, D-079 to D-082)

Branch `stage4`, local only (no deploy; new program id comes with the devnet round). No circuit,
AIR, prover-parameter or verifier change: ctx is a public value absorbed into the transcript
(D-079 evidence).

- **A1 ctx v2 (D-079).** ctx binds the decryptable_state, the recipient payload and the channel
  bytes through `aux`; new label `pqcb/ctx/v2` rejects v1-label proofs. Swapped payload or state →
  ProofInvalid (LiteSVM); sixth attack `payloadSwap` in the SDK, CLI and demo.
- **A2 decryptable_state (D-080).** 68-byte AES-256-GCM opening per account (seed-derived HKDF key,
  never Ed25519), written by Apply, Transfer and Withdraw; restore needs the seed only. Tampered,
  copied or stale state is refused.
- **A3 inbox policy (D-081).** Open / AllowList (4) / Closed, `SetInboxPolicy` (tag 18, owner
  Ed25519: classical-auth limitation). Closed and not-allowed transfers fail before the session is
  consumed.
- **A4 channel in transfer (D-082).** Optional CHANNEL buffer on Transfer; the proof binds it;
  OpenChannel no longer sent by `transfer`. One-click first payment: 1 wallet transaction (was 2),
  channel transactions 2 (was 3).
- **Measured** (`stage4."4.A"`): ConfidentialAccount 700 B (was 502). LiteSVM CU: Transfer 12,984
  (was 11,958), Apply 12,559 (11,939), Withdraw 16,598 (20,500), SetInboxPolicy 2,526. Localnet
  e2e: first transfer 46 transactions (was 47), pqcb Transfer instruction 16,057 CU with the channel
  (was 12,013). Total transaction counts vary by ±1–2 between runs with proof size.
- **Suite once** (`.localenv/stage4a/f1`): cargo 57 / 0, verifier workspace 34 / 0 with the devnet
  `.so`, clippy `-D warnings`, SDK 73 / 0, site and docs tests; localnet e2e, attacks (6), forge,
  one-click, disclosure, reconcile and docs examples pass. Restore first failed on a demo check that
  read the opening after the next transfer; fixed in the check, rerun passes.

### Stage 4 copy pass (P2, D-083)

Site copy is now current-state only (demo, landing, docs): decision IDs, stage labels and plans
removed from user-facing text; landing roadmap section removed (footer links the docs roadmap).
Demo restore uses the 24 words only (no passphrase); displayed steps 1–10; attack counts from
`ATTACKS.length`. Main hotfix 7c0c3b5 merged; Stage 4 decisions renumbered D-079–D-082.
Tests: web typecheck, build:site, docs site test, docs typecheck (incl. examples), test:landing
pass. test:demo not run (needs a validator or devnet; agent C).

### Stage 4 fix pass (D-084)

Demo: stranded rent of an interrupted action is recovered on reload and on Restart (F1, F2), readable
errors (F3), amounts checked as typed with an inline reason (F4, F5), step 5 explains the deposit and
links its transaction (F6, F7), amounts formatted (F9), session-key note (F10). Prover WASM rebuilt
with path remapping (0 local paths; sha 5f0b0f53…, was edf8f962…). `scripts/privacy-scan.mjs` in
`build:site` and `test:site`. Results: `.localenv/reports/4.FIX.md`.


### Stage 4.C devnet (C1, C1b, C2, C3; D-081 to D-084 updates)

C1: OpenChannel removed from the program (tag 3 → InvalidInstruction), SDK, CLI, Rust client and demo;
SetInboxPolicy rejects trailing bytes and duplicate entries; the demo's Wipe clears the stored words.
C1b: demo copy without repo paths, commit hashes, timestamps or provenance blocks. Tests: LiteSVM flow
10/10, SDK 73/73, clippy -D warnings, web typecheck and lint. C2: new pqcb program
`DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd` on devnet (dump sha256 = local build 519ad06e…; SBPF v3
stack scan clean; privacy scan passed); verifier 2Uwa reused (dump sha256 7b704e02…). C3 on devnet:
CLI e2e, one-click, reconcile pass; attacks 6/6 rejected; test:demo 212/0 (restart recovery included,
one rerun after a test-side fix). First payment to a new recipient: 1 channel transaction and 1 wallet
transaction (Stage 3c: 2 and 2). Results under `*_stage4` keys and `stage4."4.C"`; the site's
top-level keys are unchanged.

### Stage 4.C docs and final step (C4, C5; D-085 to D-087)

C4 (branch stage4-docs, merged): `/research` section (12 pages) and landing strip, landing without the
engineers and FAQ sections, docs without OpenChannel and with the inbox policy and six attacks,
`docs/pqcb-stage4.md`, permanent site-text audit in docs `test:site` and web `test:landing` (D-085).
C5: site data refresh, top-level devnet keys from `*_stage4` (D-087); Stage 4 devnet figures in docs,
research, README and roadmap; badge and cryptographer-review placement per the user (D-086).
Tests on the merged tree: web and docs typecheck (lint is the same `tsc --noEmit`), devnet `build:site`
with privacy scan (1,094 files), docs `test:site` (33 pages, 49 links; audit 267 pages, 0 hits),
`test:landing` 21/0 (Lighthouse 100 mobile and desktop). Not pushed; production keeps Anrhe…/2Uwa…
until the Vercel env and the push.
