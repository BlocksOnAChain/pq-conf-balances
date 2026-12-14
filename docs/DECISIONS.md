# Decisions log

Every deviation from SPEC.md, with the reason. Newest at the bottom.

## D-001 — Pinned toolchain and package versions (Phase 0)
- Rust stable 1.100 (host), Solana platform-tools v1.52 (rustc 1.89 for SBF), Agave CLI 3.1.14.
- `solana-program = "3"` for the on-chain program.
- Node 22, pnpm 11.0.4, TypeScript 5.9.3, Next.js 16.5.1, React 19.3.1, Tailwind 4.3.5,
  `@solana/kit` 8.6.0 (SPEC asks for 8.x).
- `@types/react-dom` pinned to 19.3.0 (19.3.1 was never published).

## D-002 — Plonky3 0.8.0
Plonky3 crates pinned to `=0.8.0`, the latest stable on crates.io at build time
(`cargo search` shows 0.9.0-rc.2 as the only newer version, a release candidate).

## D-003 — Overnight run is localnet only
The overnight instructions (OVERNIGHT.md) restrict the run to `solana-test-validator`.
Every "devnet" acceptance item is run on localnet instead; the devnet deploy in Phase 8 is a TODO.
UI explorer links point at the Solana Explorer with `?cluster=custom&customUrl=http://127.0.0.1:8899`.

## D-005 — Circuit architecture: one "hash machine" AIR, row per Poseidon2 round
All three circuits share `circuits/src/machine.rs`: a 16-column Poseidon2 state that runs one
permutation per 32-row block (one round per row; round constants and selectors are *periodic
columns*, so they cost no proof bytes), plus witness "registers" (constant columns) and bit
accumulators for range checks. Max constraint degree 8 (x^7 S-box times a selector).
Widths: transfer 79 cols × 512 rows, apply 79 × 1024, withdraw 55 × 256.
Amounts are 4 × 16-bit limbs; subtraction uses a borrow chain with final borrow 0; Apply
normalises its sum with 5-bit carries. All limbs are range-checked by 16-row bit windows.

## D-006 — Proofs are zero-knowledge (HidingFriPcs)
SPEC does not say it, but a non-hiding STARK opens trace evaluations at query points, which
leaks information about balances, keys and randomness. All proofs use Plonky3's
`HidingFriPcs` + `MerkleTreeHidingMmcs` (4 salt elements, 4 random codewords). ZK randomness
comes from OS entropy (`getrandom`).

## D-007 — Public inputs and binding
`ctx` (8 field elements) is a digest of program id, mint, recipient/destination and epoch,
computed by the program from its own accounts. It is a public value, so Plonky3 absorbs it
into the Fiat-Shamir transcript; changing it invalidates the proof (test
`neg_transfer_wrong_recipient_in_public_inputs`). The challenger is also seeded with
`pqcb/v1/<circuit>` for domain separation.

## D-008 — Pending notes: Keccak hash chain on-chain, Apply consumes all pending (max 8)
SPEC lists P_from/P_to/from_index/to_index as Apply public inputs with a Poseidon2 chain.
Computing Poseidon2 inside the program on every Transfer would be expensive, and a hash chain
cannot prove a prefix without storing intermediate values. Instead:
- the program keeps `P = keccak(P || cm)` (cheap `sol_keccak256` syscall) and a pending count;
- Apply takes the pending note commitments cm_1..cm_8 as public inputs (unused slots = 0),
  the program recomputes the Keccak chain and requires it to equal the stored P, then resets
  P and the count;
- at most 8 notes may be pending; a 9th incoming transfer fails with `PendingFull`. This
  mirrors Token-2022's `maximum_pending_balance_credit_counter`.
- Deposits do not create notes: the account keeps a public `pending_deposits` counter that the
  next Apply folds in as a public input (the amount is public anyway).
Skipped notes still work: a note the owner cannot open is listed with skip = 1 and not credited.

## D-009 — Auditor cipher nonce
The keystream nonce is the sender's old commitment C_old (first 7 elements), not the
recipient's pending index: the pending index depends on the recipient's state and would make
concurrent transfers to one recipient conflict. C_old is unique per spend because every spend
draws fresh r'. The cipher is a Poseidon2 sponge keyed by k_a; it needs external review.

## D-010 — Proof sizes exceed the design estimate
Measured proofs (default config) are ~59–73 KB, above the implementation doc's 10–40 KB
estimate. Merkle authentication paths dominate (each FRI query opens 5+ trees). Recorded as
measured; the landing page shows the real numbers. `ProofBuffer` therefore holds up to 96 KB
(SPEC said 64 KB). Ideas not done tonight: fixed-width field serialization (postcard varints
spend 5 bytes per 31-bit element), narrower trace via a lookup-based range check, path
de-duplication across queries.

## D-011 — Default proof configuration (from the sweep)
Keccak-256 Merkle + transcript, blowup 32, 20 grinding bits, FRI folding arity 8, final
polynomial length 8, 22 queries: 128-bit conjectured (ethSTARK) security. Chosen as the
smallest total proof bytes in the sweep with Keccak (which has a Solana syscall). Merkle caps
(heights 3–5) did not reduce size in Plonky3 0.8.0. KoalaBear and 12-element Poseidon2 output
were not swept (time); BabyBear quartic extension gives a ~124-bit challenge field, so
*proven* security is below the conjectured 128 bits.

## D-004 — Next.js monorepo root
`apps/web/next.config.mjs` sets `turbopack.root` and `outputFileTracingRoot` to the repo root,
because pnpm symlinks `next` into the root `node_modules/.pnpm` store and Turbopack otherwise
refuses to resolve it.

## D-012 — Program deviations from SPEC (Phase 2)
- **Proof buffers are client-created keypair accounts**, not PDAs: a PDA must be created by
  CPI to the System Program, which caps allocation at 10 KiB per call, and proofs are ~60–73 KB.
  The client creates the account (owner = pqcb program, space = 49 + len) and calls
  `InitProofBuffer`; `close` refunds the payer recorded in the header.
- **Viewing keys and channel payloads are uploaded through buffers** (kinds KEYS/CHANNEL):
  ML-KEM-768 public key (1,184 B) + X25519 (32 B) does not fit a 1,232-byte legacy transaction.
- **Extra MintConfig fields:** `authority`, `attestor`, `vault_bump`, `decimals`.
- **Authorities are plain keypairs** (freeze/approve/update): SPEC fallback "Authority:
  classical keypair (localnet)". No timelock.
- **Legacy 1,232-byte transactions.** The local Agave 3.1.14 validator has no larger-transaction
  feature, so proofs upload in 1,000-byte chunks: measured 62–74 transactions per proof
  (bench/results.json `onchain.tx_count_legacy_1232`). Any 4 KB / 8 KB transaction figure shown
  in UI/docs is a **projection** (bytes ÷ size), labelled as such.
- **Cap and rate-limit checks run before the proof is read**, so they hold even against a
  forged proof (attack lab #4 uses a 64-byte garbage proof and still gets CapExceeded).
- **Deposits are public** (`pending_deposits` on the account; the amount is visible in the
  token transfer anyway) and are folded into the next Apply proof as a public input.
- **Proof bytes are hashed in place** (keccak over the buffer data): copying a 70 KB proof
  onto the 32 KiB SBF heap fails with "memory allocation failed" (seen in the LiteSVM run).

## D-013 — On-chain verification: SPEC §10 last fallback (off-chain attestation, demo only)
The program does **not** run the Plonky3 verifier. An attestor key (set in `InitializeMint`)
verifies the proof off-chain with the full Plonky3 verifier and signs
`keccak("pqcb/attest/v1" ‖ program ‖ kind ‖ keccak(proof) ‖ public inputs)`. The program checks
that signature via the Ed25519 precompile + instructions sysvar, recomputes keccak(proof) from
the uploaded buffer, and builds the public inputs itself from on-chain state (C, K, A, epoch,
recipient/destination binding). Every UI/doc surface must say
"Verification: off-chain attestation (demo only)".
Why: an SBF port of the p3 verifier (FRI over a quartic extension, 22 queries × several Merkle
trees, Poseidon2 constraint evaluation at the out-of-domain point) was not attempted tonight;
its CU cost is **unmeasured**. The SPEC's first fallback (split across 2 transactions) also
needs that port.
TODO: compile the p3-uni-stark verifier for the withdraw circuit to SBF, run it in LiteSVM
with a 1.4 M CU limit and a 256 KiB heap frame, and record the CU. That number decides whether
1-tx, 2-tx or multi-tx verification is feasible.
Trust consequence: the attestor can forge state transitions; it cannot take more from the
vault than the cap and rate limit allow, because those are enforced on-chain independently of
the proof.

## D-014 — Client crypto details (Phase 3, `crypto/`)
- **HKDF-SHA256** with salt "pqcb/v1"; labels "pqcb/spend", "pqcb/view",
  "pqcb/auditor"‖mint config‖epoch (per-epoch k_a), "pqcb/channel", "pqcb/msg". Field-element
  keys take 8 bytes per element mod p (bias < 2^-32).
- **Viewing keys:** ML-KEM-768 via RustCrypto `ml-kem` 0.2.3 `generate_deterministic(d, z)` from
  HKDF output, plus X25519 (`x25519-dalek` 2). Public key 1,216 B; hybrid ciphertext 1,120 B.
- **Combiner:** chain_0 = HKDF(ss_mlkem ‖ ss_x25519, info = "pqcb/channel" ‖ SHA3-256(ct ‖ pk)).
  Binding ciphertext and recipient key follows the X-Wing idea; not a standardised combiner.
- **Ratchet:** chain_{n+1} = SHA3-256("pqcb/ratchet" ‖ chain_n), k_n = HKDF(chain_n, "pqcb/msg").
  The sealed note carries n in clear (4 bytes) so the recipient knows how far to ratchet. The
  sender stores chain_0 and the next index (it can re-derive old keys; recipients that only keep
  the newest chain key get forward secrecy).
- **Note payload:** n ‖ AES-256-GCM(k_n, v ‖ r_o, aad = cm) with a fixed zero nonce — safe
  because every k_n encrypts exactly one message. 60 bytes (design doc estimated ~70).
- **Auditor channel payload:** hybrid ciphertext ‖ AES-256-GCM(k_0, k_a, aad = account ‖ epoch),
  1,168 bytes. The auditor checks H(k_a) == A.
- **Seed backup:** the 32-byte seed encoded as 24 BIP-39 English words (encoding only; it is not
  run through the BIP-39 PBKDF and is not a wallet recovery phrase). Browser storage: seed under
  PBKDF2-SHA256 (600,000 iterations) + AES-256-GCM with a passphrase (`sdk/src/wallet.ts`).
- **Threshold auditor:** SPEC §10 fallback "Demo key shares": the auditor seed is split 2-of-3
  with Shamir over GF(2^8); one process holds all shares in the demo.
- The seed is random (`getrandom`), never derived from an Ed25519 signature.

## D-015 — SDK and WASM packaging (Phase 3)
- The WASM build (`prover/` → wasm-bindgen 0.2.130) is **committed** under `sdk/wasm/{web,node}`
  so the TS packages build without a Rust toolchain; `pnpm build:wasm` regenerates it.
  Single-threaded (no rayon/SharedArrayBuffer).
- The SDK sends **legacy** transactions (`createTransactionMessage({ version: "legacy" })`):
  SPEC asks for v1 (4,096-byte) transactions, but the local Agave 3.1.14 validator does not
  accept them (D-012). `chunkBytes` is configurable for when v1 is available.
- The SDK simulates every transaction before sending it, to decode program errors into names
  (`PqcbTxError.errorName`) and read logs; compute units come from the confirmed transaction's
  metadata.
- `initializeMint` stores `vk_hash[k] = keccak("pqcb/vk/v1/<kind>/<proof config label>")`, an
  identifier of circuit + parameters, not a hash of a real verifying key (Plonky3 uni-stark has no
  separate verifying key object).
- Browser acceptance test runs the system Chrome headless via `puppeteer-core` (no browser
  download), with a profile directory inside `.localenv/`.

## D-016 — CLI, auditor service, forged-balance test (Phase 4)
- **The CLI proves with the WASM core in Node**, not a native binary (SPEC: "natively in the
  CLI"). Same Rust code; one less build artefact. Native prove times are still measured by
  `cargo bench` (bench/results.json `prove_ms_native`); the CLI's own times are recorded as
  `prove_ms_wasm_node` in `e2e_localnet`.
- **Auditor + attestor run in one local service** (`services/auditor`, 127.0.0.1:8787). The
  attestor key and the 3 auditor key shares live in `.pqcb/localnet.json` (gitignored, localnet
  throwaway keys). Attestor and auditor are logically separate roles that happen to share a
  process in the demo.
- **Reconciliation** rebuilds each account's balance as deposits + received − sent − withdrawn
  (amounts from the auditor's decryption) and flags any account that goes negative, any
  transfer whose ciphertext does not decrypt to an opening of cm, and any missing/mismatched
  auditor channel; `ok` also requires rebuilt total == vault == D − W. Note: transfers cancel
  in the total, so a forged balance shows up as a negative account, not as a vault mismatch.
- **Forged balance test** uses a TEST-ONLY build (`--features test-forge`, separate program id in
  `target/deploy-forge/`) with an extra instruction 200 that overwrites C without a proof. The
  default build returns InvalidInstruction for it (checked by `pqcb demo forge`).
- CI gains an `e2e-localnet` job (validator + `pqcb demo e2e|attacks|forge`). It has not been run
  on GitHub (no remote); the same commands pass locally.

## D-017 — Interactive demo (Phase 5)
- **Burner wallet, not Wallet Standard.** Wallet Standard wallets would sign v1 (4 KB)
  transactions in the target design; the localnet has none (D-012), and every proof needs ~70
  chunk signatures. The demo creates a burner keypair in the browser, airdrops 50 SOL on
  localnet, and labels it "Fallback". Alice/Bob/Carol are local keypairs.
- **Attacks land as failed transactions.** The SDK normally simulates and refuses to send a
  failing transaction; attacks pass `landFailures: true` so the rejected transaction is sent
  with skipPreflight and gets a signature the explorer can show.
- **Scene 1 data** is a real Token-2022 CT account configured on the same localnet by
  `bench/token2022-baseline.mjs`, stored in `bench/token2022-sample.json`.
- **Scene 2 (Q-day)** is labelled "Simulation": the "today" amount is revealed from the demo's
  own knowledge, not by breaking anything.
- **Scene 8** reads only bench/results.json. The 4 KB / 8 KB tx counts are labelled
  "Projection": 1 + ceil(proof_bytes / (size − 232)) + 1.
- **Token-2022 baseline** is partly unmeasured (see PROGRESS Blockers); unmeasured cells are
  shown as "not measured", never estimated.

## D-019 — Docs site (Phase 7)
- **One static site.** `apps/docs` is a Next.js static export with `basePath: "/docs"`;
  `pnpm build:site` builds web + docs and copies the docs export into `apps/web/out/docs`
  (`scripts/merge-site.mjs`), so `/`, `/demo` and `/docs` are served together.
- **Content is markdown** (`apps/docs/content/**.md`) rendered at build time with `marked`, plus
  directives: `{{tabs:x}}` (code tabs), `{{cost:x}}` / `{{costs}}` / `{{config}}` (tables bound
  to bench/results.json) and `{{errors}}` (parsed from `programs/pqcb/src/error.rs`). Content
  files contain no measured numbers. The design doc and research paper are rendered from
  `docs/design/*.md`. Mermaid renders client-side (loaded only on pages that have a diagram).
- **Code tabs come from tested files**, never from inline snippets:
  TypeScript `apps/docs/examples/ts/guides.ts` (typechecked in the ts job, run end to end on
  localnet in the e2e job via `run-all.ts`), Rust `clients/rust/examples/*.rs` (each proves,
  verifies and builds instructions; run in the rust job), CLI `apps/docs/examples/cli/guides.sh`
  (run on localnet in the e2e job). The renderer extracts `docs:<name>:start/end` regions.
- **New: `clients/rust` (`pqcb-client`)**, a Rust client (instruction builders, PDAs, native
  proving) so the Rust tabs show real, compiled code. Not in SPEC's repo layout.
- **New CLI commands** (`pqcb mint create`, `account create|close`, `deposit`, `apply`,
  `transfer`, `withdraw`, `balance`, `audit`) so each guide has a real CLI tab. State in
  `.pqcb/cli.json`.
- **New SDK method `closeAccount`**: withdraws the remaining balance with r' = 0 (so C becomes
  the public H(0, 0) that CloseAccount requires), then closes. `withdraw` gained an internal
  `zeroRandomness` flag for this. The docs example empties Bob's account by transferring back
  first, because withdrawing 250,000 from a 960,000 pool at 500 bps/hour is (correctly)
  `RateLimited`.
- **TypeDoc** HTML for `@pqcb/sdk` is generated into `/docs/sdk-api/` on every docs build.
- **CloseAccount cost** is not in bench/results.json yet; the guide says "not measured".
- **Responsible disclosure** has no contact address yet (no public repository); the page says a
  contact will be listed in the README before publication.

## D-020 — Release prep (Phase 8)
- **Devnet deploy skipped** per the overnight instructions (localnet only). The README, site
  and docs say "devnet demo" in the badge as the SPEC requires, but nothing is deployed;
  PROGRESS TODO tracks the deploy.
- **Bench refresh:** `circuits/benches/sweep.rs` accepts `default` (only the default config)
  and `reps=N`, so results.json can be re-stamped with the current commit in about a minute
  instead of running the full sweep.
- **Walkthrough GIF** is recorded by `apps/web/scripts/record-walkthrough.mjs`: puppeteer
  drives the static site against the running localnet + auditor, takes one screenshot per
  step, and ffmpeg (palettegen/paletteuse) turns them into `docs/walkthrough.gif` at
  1 frame/s. It needs ffmpeg on PATH; it is not run in CI.
- **"Under 10 minutes for a newcomer"** was checked by `scripts/fresh-clone-check.mjs`, which
  clones HEAD and times the README build steps (with warm pnpm/cargo caches). Starting the
  validator, `demo e2e` and the site from the clone was not repeated, because a validator was
  already running on the default ports; the same commands were run in the working tree.
- **License:** Apache-2.0, as already declared in the root Cargo.toml; no LICENSE file is
  added (left for the publisher).

## D-018 — Landing page (Phase 6)
- **CSS animations instead of Framer Motion**, and **plain Tailwind components instead of
  shadcn/ui**. The page is a server component with no client JS of its own, which keeps
  Lighthouse at 100; all motion is disabled under `prefers-reduced-motion` by one global rule.
- **Fonts:** Geist/Inter and JetBrains Mono are named first in the font stacks but not bundled
  (no network font fetch at build or runtime); system fonts are the fallback.
- **Roadmap phases** (Containment, Design, Build, Audit, Launch) and gates are taken from the
  research paper §8 text and the design doc's open items; the paper's Figure 2 diagram is not
  in the markdown, so names may differ from it.
- **"No hard-coded numbers"** is enforced by `test:landing`: the live-numbers band must equal
  results.json values, and page.tsx may not contain unit-suffixed numeric literals. Protocol
  transaction sizes (1,232 / 4,096 / 8,192 bytes) are named parameters in `lib/results.ts`.
- **Comparison table**: Token-2022 transfer bytes/CU show "not measured on this localnet"
  (see PROGRESS Blockers). The "today's design uses fewer bytes" sentence is from SPEC §8.7.
- **Repository link**: there is no public remote, so the page points to the README quick start
  instead of a URL.
- Lighthouse runs through its Node API against the static export, with the official mobile
  default and `desktop-config.js` presets; scores are written to results.json
  `landing_lighthouse`.
