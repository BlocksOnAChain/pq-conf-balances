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
The first build was restricted to `solana-test-validator`.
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
**Done in D-028:** neither 1-tx nor 2-tx is feasible (9.2M–20.4M CU, heap > 256 KiB).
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
- **Token-2022 baseline** is partly unmeasured (see D-024); unmeasured cells are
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
- **Devnet deploy skipped** (first build was localnet only). The README, site
  and docs say "devnet demo" in the badge as the SPEC requires, but nothing is deployed.
  Deployed later, see D-037.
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
  (see D-024). The "today's design uses fewer bytes" sentence is from SPEC §8.7.
- **Repository link**: there is no public remote, so the page points to the README quick start
  instead of a URL.
- Lighthouse runs through its Node API against the static export, with the official mobile
  default and `desktop-config.js` presets; scores are written to results.json
  `landing_lighthouse`.

## D-021 — Devnet deployment (2026-12-15)
Devnet was authorised for this step; mainnet stays refused everywhere.
- **Cluster guard.** `sdk/src/cluster.ts` (`detectCluster`): a loopback RPC host is localnet; any
  other host must answer `getGenesisHash` with devnet's `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`.
  Mainnet's genesis hash and unknown clusters throw. Used by the CLI (`initCluster`), the service
  (before its first request) and the web app (before the burner is funded). The old "localnet only"
  guards in `cli/src/env.ts`, `services/auditor/src/index.ts` and `apps/web/src/lib/demo/session.ts`
  are replaced by it. Localnet keeps working with the same defaults.
- **SBPF v3 build for devnet.** Deploying the localnet build (`cargo build-sbf`, default `--arch v0`)
  to devnet failed in the loader with "Detected sbpf_version required by the executable which are
  not enabled". The devnet artefact is therefore built with `pnpm build:program:devnet`
  (`--arch v3`, platform-tools v1.54, because v1.52 ships no `sbpfv3` sysroot) into
  `target/deploy-devnet/`. Same source, same program id. Localnet keeps the v0 build: the kit's
  Agave 3.1.14 validator and CLI are what the localnet tests use. Why devnet wants v3 is inferred
  from Agave's `disable_sbpf_v0_v1_v2_deployment` feature gate (read via DeepWiki, not checked
  against devnet's feature set): **unverified**; the observed fact is only the loader error above.
- **Deploy tool.** The kit's Solana CLI 3.1.14 cannot parse an SBPF v3 ELF ("Failed to parse ELF
  file: invalid file header", also with `--skip-feature-verify`). Installing a newer Agave CLI was
  not permitted in this session, so `scripts/deploy-devnet.mjs` performs the loader-v3 first deploy
  (InitializeBuffer, Write × 127, DeployWithMaxDataLen) with @solana/kit. The deployed programdata
  hash equals the local ELF hash (bench/results.json `devnet_deploy`). `max_data_len` = ELF length,
  so a larger future build needs `ExtendProgram` first.
- **Cost of the failed first attempt:** about 0.0007 SOL of fees (deployer balance 5.000 SOL before,
  4.99929 SOL after); its buffer was closed and the rent refunded.
- **The forge scene and `pqcb demo forge` stay localnet-only.** The test-forge build is not
  deployed to devnet; `FORGE_PROGRAM_ID()` throws on devnet.
- **Authority label** is now "Authority: classical keypair (demo)" (was "(localnet)"): the
  authorities are plain keypairs on devnet too. Same SPEC §10 fallback, just not localnet-specific.

## D-022 — v1 (4,096-byte) transactions on devnet
- Devnet accepts v1 transactions: a 3,182-byte v1 memo transaction from the deployer finalized
  (signature in bench/results.json `devnet_deploy.v1_transactions`). The local Agave 3.1.14
  validator still does not (D-012).
- The SDK gains `txVersion: "legacy" | 1` (default legacy). v1 messages set the compute-unit
  limit and the loaded-accounts-data limit explicitly, because @solana/kit 8.6 documents that an
  unset v1 limit budgets zero; the CU limit is re-signed from the simulation (× 1.2 + 5,000).
  `V1_CHUNK_BYTES` = 3,800 (a chunk transaction serialises to 4,021 bytes, `sdk/test/v1size.test.mjs`).
  `getTransaction` now asks for `maxSupportedTransactionVersion: 1` (SDK, auditor).
- The CLI keeps legacy by default; `PQCB_TX_VERSION=1` switches. The devnet site is built with
  `NEXT_PUBLIC_PQCB_TX_VERSION=1`. Both devnet runs are recorded (`e2e_devnet`, `e2e_devnet_v1`).
- The bill scene keeps its 4 KB / 8 KB projection columns (the localnet numbers) and adds a
  measured "v1 4 KB, devnet" column.

## D-023 — Hosted service and faucet (Vercel)
- **One Vercel function**, `api/index.ts` (fetch handler), serves every `/api/*` route; `vercel.json`
  rewrites `/api/<route>` to it. The logic is `services/auditor/src/service.ts`, shared with the
  local Node server. Checked against Vercel's documented limits (functions/limitations): bundle
  250 MB uncompressed (the WASM core is 2.7 MB), request body 4.5 MB (an attest request is about
  100 KB of base64), Hobby max duration 300 s (`maxDuration` 60 set; a faucet payout waits at most
  45 s for confirmation), memory 2 GB. It fits; no other host is used.
- **Build on Vercel without Rust.** `installCommand` builds `@pqcb/sdk` and `@pqcb/auditor` right
  after `pnpm install`, so `sdk/dist` exists before both the site build and the function build,
  whatever order Vercel runs them in; `build:site` also builds the SDK first. The root
  package.json became `"type": "module"` and depends on the two workspace packages so the function
  can import them. The WASM prover is the committed `sdk/wasm/` build (D-015).
- **Keys.** The attestor key is new (devnet only, generated in `.localenv/devnet/`). The brief named
  only the attestor and faucet keys as Vercel secrets; the service also needs the auditor's
  2-of-3 demo key shares and a salt for the faucet's IP hash, so those are Vercel "sensitive"
  variables too (deviation). `PQCB_RPC` (server Helius URL) is server-only; the only key in the
  client bundle is the browser Helius URL (`NEXT_PUBLIC_PQCB_RPC`).
- **Faucet instead of a 50 SOL airdrop.** `POST /api/faucet {address}` pays a fixed amount per
  burner from the faucet wallet. Rate limits are enforced from on-chain data, so they hold across
  stateless function instances: each payout carries the memo `pqcb-faucet:v1:<h>` with h = a salted
  SHA-256 of the client IP (the IP is never stored), and before paying the service reads the
  faucet's recent signatures (`getSignaturesForAddress` returns each memo) and counts payouts per
  hash in the last 24 h and overall in the last hour. Also refused: addresses that already hold the
  payout amount, and payouts that would leave the faucet under 0.01 SOL. Tested locally: the third
  payout for one IP got HTTP 429.
  Concurrent requests from different IPs can briefly exceed the hourly limit by the number of
  requests in flight (not atomic); the per-IP limit has an in-instance lock only.
- **Amount from measurement.** Net cost of one CLI devnet run: e2e 7,645,200 lamports (legacy) and
  6,630,200 (v1); attacks 10,828,925 (legacy) and 8,873,925 (v1). The burner must also hold one
  proof buffer's rent while it is open (about 0.19 SOL for a 74 KB buffer at devnet's rent), so the
  payout is 0.25 SOL. The demo's last scene has a "Return leftover SOL" button that sends the rest
  back to the faucet; the browser test uses it and prints the run's real cost: 9,023,925 lamports
  against production (`demo_browser_devnet`), so 0.25 SOL is kept.
- **Attack buffers are now closed.** A rejected attack transaction used to leave its proof buffer
  open; on devnet the first CLI attack run therefore spent 852,966,775 lamports, mostly buffer rent
  that could not be recovered (the burner's key was not kept). `runAttack` now closes leftover
  buffers (CloseProofBuffer), and the CLI keeps sweeping the burner back to the funder even when a
  run throws. A crashed v1 e2e run (auditor `getTransaction` without v1 support, fixed) lost its
  burner's ~0.99 SOL the same way, before that fix.

## D-024 — Token-2022 baseline on devnet
`bench/token2022-baseline.mjs` now runs on devnet too (`PQCB_RPC`, `PQCB_FUNDER`). On devnet even
`configure-confidential-transfer-account` fails: the ZK ElGamal proof program rejects the CLI's
proof ("proof verification failed: SigmaProof(PubkeyValidity, AlgebraicRelation)"), and every later
step fails for lack of a configured account (custom error 0x30). Tried spl-token-cli 5.5.0, 5.3.0
and 5.1.0, all the same. Recorded as `baseline_token2022_ct_devnet` with the program logs; nothing is
estimated. A likely cause is a proof-format change between these CLIs and devnet's ZK ElGamal proof
program, but that is **unverified**. Scene 1 keeps the localnet sample (labelled localnet).

## D-025 — Commit author for Vercel deployments
Vercel blocked the first production deployment because the commit author
(`…@Dragans-Mac-mini.local`) matched no Git account. On the user's decision, this repository's
local git config now authors commits with a GitHub no-reply address. The next commit deployed normally.

## D-026 — Design and copy polish (landing, docs, demo)
On the user's design feedback (2026-12-15). Style, layout and wording only: no fact, number, flow,
program, SDK, CLI, service, transaction or test meaning changed; every metric still comes from
`bench/results.json`.
- **Palette (deviates from SPEC "Visual direction").** The violet-to-teal gradient accent is
  replaced by one periwinkle accent (`#8ea8ff` for text and highlights, `#4263eb` for primary
  buttons) on the same near-black ground (#0A0A12), used identically on the landing page, docs and
  demo. Contrast on the background: accent 8.6:1, body muted text 7.9:1, subtle text 6.2:1; white on
  the button colour 5.0:1 (WCAG AA). Status colours: green for "Real", amber for the proposal badge,
  fallbacks, simulation and projection, rose for failures. Still no Solana marks.
- **Name.** User-visible titles, headings, metadata, navigation and prose say "Post-Quantum
  Confidential Balances" (or "the protocol", "the pool"); `pqcb` remains only as the command,
  package names, identifiers, env vars, URLs and file names.
- **Removed, as the user asked:** the footer line "A research proposal. Not official Solana
  documentation, not affiliated with or endorsed by the Solana Foundation" and the "Dec 14, 2026 ·
  @Gagi" byline on rendered pages (stripped by the docs loader; the design-doc sources keep it). The
  badge on every page, the docs banner and the FAQ answer "Is this official? No" remain.
- **No em dashes** in visible text. Docs content, sources and component strings use "-" or are
  rephrased; the docs loader also normalises em/en dashes in the design doc and research paper at
  render time (their repo sources are unchanged), and the demo normalises the dash in
  results.json source strings when it displays them.
- **Landing page.** Same ten sections and content, varied layouts (statement and timeline, row
  table, interactive five-step selector, full-width numbers band, numbered list, comparison table,
  code and link list, roadmap timeline, accordion FAQ). The "Honestly: ..." sentence now reads
  "Trade-off. Today's design uses fewer bytes per transfer. Post-Quantum Confidential Balances use
  larger proofs, and in return keep privacy and soundness after Q-day." (same fact). The how-it-works
  step details show one step at a time (hover, focus or click), as SPEC section 4 describes.
- **Docs.** Header matching the landing page (brand to home, Docs / Demo / Design with the current
  one marked); sidebar marks the current page and section and lists the page's sections; "On this
  page" and the sidebar's section list highlight the section in view (scroll-spy); collapsible menu on
  small screens; styled list markers, term lists, callouts (`> [!NOTE]`, `[!WARNING]`,
  `[!FALLBACK]`, `[!TIP]`), restyled tables, tabs, pager and Mermaid theme. A few long paragraphs were
  split into short paragraphs or lists with the same sentences.
- **Demo ordering (deviates from SPEC "each scene can also be opened directly").** On the user's
  decision, the real, dependent scenes 0, 3, 4, 5, 6 and 7 must be completed in order: each is
  disabled, with a reason ("Complete Set up first"), until the previous one is done; inside a scene
  the next action is the only primary button and later actions are locked. Explainer scenes 1, 2
  and 8 open at any time. A direct link to a locked scene lands on the next unfinished step with a
  notice. Progress is tracked in the browser (`progress` in localStorage, UI only; sessions saved
  before this are inferred from their recorded transactions). Creating a new burner resets progress.
  After the pool exists, "Create test mint + pool" is disabled (a second pool would orphan the
  configured accounts); the other actions stay re-runnable as secondary buttons. The five attacks
  can be run in any order; the next one is highlighted. The Bill's "Return leftover SOL" warns that
  unfinished real steps then need a new burner. What each step sends and measures is unchanged.
- **Tests.** `test:demo` additionally checks that scenes 3-7 are disabled before Connect, that
  clicking a locked scene does nothing, that a direct link to a locked scene lands on Connect with a
  notice, that the pool, deposit and apply actions are locked before their prerequisites, and that
  scenes 4 and 5 stay locked until set up and transfer are done. `PQCB_SHOTS=<dir>` saves a
  screenshot of each state; `apps/web/scripts/shots.mjs` screenshots the static pages.

## D-027 — Landing Lighthouse check: median of three mobile runs

- **Why.** The GitHub Actions `site` job failed on 5383b44: Lighthouse mobile performance 76 (TBT
  1,150 ms) on the Ubuntu runner, while the same commit scored 100 (TBT 10 ms) locally. The landing
  page's JavaScript was unchanged by D-026 (8 scripts, 180,041 vs 180,713 bytes gzip before and after),
  so the drop comes from the runner's CPU under Lighthouse's simulated mobile throttling.
- **Change.** `apps/web/scripts/landing-test.mjs` runs the mobile audit three times and uses the run
  with the median performance score. The bar stays at 95 for performance and accessibility; desktop
  still runs once. The page itself is unchanged.
- **Update (Stage 2a).** Three runs were not enough: the CI `site` job on `0264796` failed with
  mobile runs of 74, 87 and 100 (median 87, TBT 520 ms) while the landing page code was unchanged.
  Mobile now runs five times and uses the median. If that median is under 95, five more runs are
  made once and the lower median of all ten is used; the log prints every run. The bar stays at 95
  (SPEC Phase 6 acceptance), desktop still runs once, and the page is unchanged.

## D-028 — Demo rework: strict order, recorded outcomes, wording (2026-12-17)
On the user's feedback on `/demo` (12 points). UI state, gating, layout and copy only: the
program, SDK, CLI, service, transaction contents, proofs, measurements and the five attacks are
unchanged; every metric still comes from `bench/results.json` or live transaction metadata.
- **Strict order for every step (deviates from SPEC "each scene can also be opened directly";
  replaces D-026's "explainer scenes viewable any time").** All nine steps, explainers included,
  are completed in order. Steps before the current one can be reopened to review them; later
  steps are disabled with a reason. Explainers 1 and 2 are completed with "Continue"; step 2 also
  needs its second state viewed; reaching step 8 completes the flow, after which every step opens.
  A direct link to a locked step lands on the current step with a notice. Inside a step only the
  next valid action is enabled; the others say what must happen first.
- **One-shot actions and recorded outcomes.** Connect, pool, configure, deposit, both applies,
  transfer, views and "Return leftover SOL" run once; afterwards the step shows the recorded
  outcome (amounts, measurements, explorer links) instead of a button. Outcomes are kept in
  localStorage next to the progress (`outcomes`, UI only). The five attacks run in a fixed order
  on the first pass (they are independent; the screen says so) and can be run again afterwards,
  after a check that the session keypair still holds enough SOL for one proof buffer's rent plus
  fees (rent from `getMinimumBalanceForRentExemption`, largest measured proof in results.json).
- **Note 9 root cause.** "InvalidAccountForFee" came from the session keypair having 0 lamports:
  "Return leftover SOL" (D-023) leaves it at exactly 0, but Apply (and every other action) stayed
  enabled. Devnet (Agave 4.5.0) answers a simulation whose fee payer has 0 lamports with
  `InvalidAccountForFee`; localnet (3.1.14) answers `AccountNotFound` (probe: simulate a System
  transfer from a fresh keypair on both). Reproduced on the deployed pre-fix site: after the full
  flow and the return, clicking Apply on step 6 again showed the same error. Fixed by the
  one-shot rule above, by disabling every on-chain action once the SOL is returned, and by a
  plain-language message for fee-payer errors.
- **Restart** moved out of step 0: a "Restart demo" button in the demo header (and on the last
  step) asks for confirmation, returns leftover devnet SOL first (best effort), clears progress,
  outcomes and keys, and reloads at step 0 with every other step locked.
- **Wording.** "burner wallet/keypair" becomes "ephemeral session keypair" (user-visible text;
  code identifiers unchanged). "Q-day" becomes the research paper's own defined term, "a
  cryptographically relevant quantum computer (CRQC)" (research paper, Abstract), on the landing
  page, metadata and demo; the research paper's single "Q-day" is rewritten at render time by the
  docs loader ("attacks that only start once a CRQC exists"), its source file is unchanged. Step
  names: "Connect" becomes "Session", "Q-day replay" becomes "Harvest now, decrypt later" (the
  research paper's G1 threat), "Set up" becomes "Account setup", "Apply" becomes "Apply pending
  balance", "The bill" becomes "Cost summary" (deviate from SPEC scene names). Labels: "Real ·
  Solana devnet" / "Real data, explained" / "Real rejections" become "Devnet" or "Localnet",
  "Recorded on localnet", "Measured" (deviates from SPEC's "Real or simulated" column wording);
  "Simulation", "Projection" and "Fallback" stay. Other uses of "real" as a selling word were
  removed from the landing page and docs.
- **Layout.** Each step leads with its key message, a short "Basis" line (this project's proposal,
  a deployed standard, or a simulation) and references to the design doc, research paper and docs
  sections (anchors checked in the built site); addresses are truncated with copy and explorer
  links; hashes, ciphertexts, sizes and transaction lists sit in a collapsible "Technical details"
  panel. The GitHub repository is private (unauthenticated requests return 404), so no source
  links are added. solana.com answered 429 to automated requests, so it is not linked either.
- **Step 2 (simulation).** The 0-100 slider is replaced by a two-state control ("Today" / "A CRQC
  exists"); switching shows at once a Token-2022 amount becoming readable while this design's
  commitment stays hidden. Still labelled "Simulation" and based on a known demo secret: the
  amount is the one Alice sends Bob in step 4 (250,000 base units by default, or the visitor's own
  amount on revisit), stated on screen as illustrative.
  **Correction found while reworking it:** the earlier scene said the "today" ciphertext opens
  because the demo knows its secret amount, and showed a ciphertext from
  `bench/token2022-sample.json`. That account only got through
  `configure-confidential-transfer-account` (the baseline's deposit, apply and transfer failed on
  localnet, `baseline_token2022_ct`), so its ElGamal ciphertexts are all-zero bytes and hold no
  transfer. The step now shows the account's real ElGamal public key instead of a ciphertext, and
  step 1 says the account was freshly configured. The sample file's own `note` ("after a
  confidential transfer") is inaccurate; it is generated data and is left unchanged and unshown.
- **Progress treatment.** The page-level busy banner and the header progress bar are removed. The
  running action shows an inline status line (stage, upload count, elapsed seconds) and proof
  stages (prove, attest, upload, submit); the spinner stops under prefers-reduced-motion (global
  rule in globals.css).
- **Tests.** `test:demo` now checks the locking of every step, one enabled action at a time,
  the locked-link notice, recorded outcomes on revisit, that one-shot actions (Apply included)
  cannot be clicked after completion, re-running an attack after completion (localnet) or attacks
  disabled after the SOL is returned (devnet), restart (confirm, reset, lock), and that every
  reference link returns 200.

## D-029 — Demo visual redesign, layout only (2026-12-17)
On the user's request to make `/demo` look as clean as two reference demos (layout patterns only;
no branding, wording or look copied, no Solana marks). Cosmetic: the program, SDK, CLI, service,
transactions, proofs, measurements, attacks and every D-028 behaviour (strict order and locking, one
enabled action at a time, locked-link notice, restart with confirm/reset/lock, recorded outcomes on
revisit, one-shot actions not clickable after completion, post-return disabling, attack re-run
fee-payer check) are unchanged. `test:demo` assertions are unchanged and pass.
- **Hero.** Eyebrow, one headline with one accent word, one sentence, a one-line note of what the
  demo uses (cluster, demo keys kept in this browser, proofs in a Web Worker). The three fallback
  labels sit together in one neutral "Demo assumptions" row (texts unchanged, still visible on
  every step) with a link to Security: Status. The badge shows once: in the nav from 1024 px, in
  the hero below that (the nav hides it on small screens).
- **Stepper.** The vertical list becomes nine numbered segments with a progress bar per step,
  an "n / 9" counter (or "Flow complete") and Restart demo. Done, current and locked are shown by
  style; the lock reason is given once, for the next locked step, plus each locked segment's
  tooltip. Numbers only below 1024 px, so it fits 375 px without scrolling.
- **Step card.** Micro-label "Step n of 8", status chip, title, key message, points, the step's
  actions as a numbered checklist, a one-line provenance note, then Back and Continue (pill; quiet
  and locked until the step is complete). Basis and references moved to the card's footer
  ("Basis", "Sources"); their content is unchanged.
- **Session state panel** beside the card (below it on small screens): viewpoint chips (Public
  chain, Alice, Bob, Auditor) showing only outcomes the steps already recorded in localStorage
  (D-028), calm empty states otherwise, and tiles for the transfer's proof bytes, transaction
  count and compute units (live transaction metadata) and attacks rejected. It fetches and sends
  nothing. Alice's 1,000,000 deposit is the fixed amount the deposit action sends.
- **Attack lab** becomes a scoreboard: one row per attack with what it tries, the expected error
  in monospace, its status, the failed transaction once run, and an "n / 5 rejected" counter. Run
  order, enabling, re-runs and the fee-payer check are the same code.
- **Stat tiles** for measured values: the proof-carrying outcomes (steps 3, 4, 6) and a strip for
  one private transfer on the cost summary (bench/results.json).
- **Technical disclosure.** One "Accounts, transactions and raw values" disclosure per step with a
  count (e.g. "3 accounts · 100 transactions"; deposit counted as one transaction,
  sdk/src/client.ts deposit returns `txCount: 1`). Its contents are unchanged.
- **Colour and type.** Status labels are neutral chips whose colour is only a dot (texts
  unchanged: Devnet/Localnet, Measured, Recorded sample, Simulation, Projection, Fallback); larger
  body text, monospace micro-labels, larger numerals, pill buttons in the landing page's accent.
  The coloured legend under the steps becomes one calm sentence with the same chips, now also
  explaining Measured. "Transactions in this session" is renamed "Session log" (it lists one entry
  per recorded action, not per transaction).

## D-030 — Demo trim: less text, Continue last, one technical section (2026-12-17)
On the user's feedback on `/demo` after D-029. Cosmetic: program, SDK, transactions, attacks, step
locking, restart and recorded outcomes are unchanged; status chips (Devnet/Localnet, Simulation,
Projection, Recorded sample, Fallback, the badge and the Demo assumptions row) stay visible.
- **Continue is last.** Each step is one card: heading, key message, points, actions, exhibit, one
  "Technical details" disclosure, then Back and Continue. Steps 1 and 2 no longer put content below
  the button.
- **Scroll and focus.** Changing step scrolls the card under the sticky header (`scroll-mt-24`) and
  focuses its title (`#step-title`, tabIndex -1); smooth only without prefers-reduced-motion.
- **One pointer.** The review notice and its "Go to the current step" link are removed; Continue
  and the stepper remain.
- **Removed explainers.** Lock-hint line, footer label legend, per-step provenance box, faucet
  terms (faucet errors still surface through the action error, session.ts `devnet faucet: ...`),
  "Optional", "Switch between the two states", order-based lock reasons ("... first", "Runs
  after ..."), placeholders ("Recorded after ...", "Available after ..."). Continue's lock reason is
  a tooltip, except step 2's "Switch to “A CRQC exists”" gate. Locked stepper segments carry
  `data-state="locked"` and an aria-label with the reason.
- **Session state** shows only viewpoints, rows and tiles that have a value; one "No state yet"
  at the start.
- **One technical section per step** holding the raw values, then Basis and Sources (all
  references still linked). The global session log moves into the Cost summary's section.
- **Tests.** `test:demo` assertions on removed text now check the same behaviour another way:
  revisit keeps the current step reachable (stepper `data-state`), the devnet funded amount is
  read from the connect outcome, the cost summary's Projection chip is checked with its disclosure
  open. New: focus lands on the step title after Continue.

## D-031 — Proof-upload robustness; attacks in any order (2026-12-17)
Root cause of the failed production replay (D-030 run): chunk simulations ran at `confirmed`
without `minContextSlot`, so a lagging RPC node had not seen the new buffer (`owned` → InvalidAccount,
util.rs:53); `upload` threw, other chunks kept landing and the buffer's rent was stranded, leaving the
session too poor for the next attacks. Program, instruction encodings and attack semantics unchanged.
- **Up-to-date view (sdk/src/tx.ts).** `send` takes `minContextSlot` (Solana RPC simulateTransaction
  config; @solana/rpc-api 8.6 `minContextSlot?: Slot`). `upload` reads the create tx's slot
  (getSignatureStatuses) and passes it to every chunk; a chunk whose simulation fails with
  InvalidAccount or JSON-RPC -32016 (min context slot not reached) is retried, 3 tries, 300/500 ms.
  Failed simulations log their context slot. Chunk size, concurrency and CU sizing unchanged.
- **No stranded buffer.** On any chunk failure the other workers stop, the buffer is closed
  (CloseProofBuffer, best effort, same retry) and an `UploadError` carrying the buffer is thrown.
- **Attacks (sdk/src/attacks.ts).** Only the final transaction's error is the program's answer;
  earlier failures throw `AttackSetupError` with the real error instead of "Not rejected with X".
  The replay's first buffer joins the leftovers; leftovers are also closed after a setup failure.
  Preflight (nothing sent): Alice's saved opening must match her on-chain C. Each replay lands a
  real transfer to Bob, and transfer.rs checks PendingFull (MAX_PENDING 8) before the attestation,
  so a full queue would turn tamperedProof's ProofInvalid into PendingFull: a replay runs only if it
  leaves one slot free (7 replays per session), and Alice's balance must be ≥ 1.
- **Attack lab UI.** `checkFeePayer()` before every attack run. Attacks run in any order from the
  start, one at a time (all buttons and navigation are disabled while one runs); each can be run
  again. Step 7 still completes when all five have run (flow.ts unchanged).
- **Tests.** SDK unit test `sdk/test/upload.test.mjs` (mocked RPC). `test:demo` runs the attacks in
  the order drain, replay, tamperedProof, tooFast, redirect, repeats replay and drain, and on
  localnet reloads, reruns tooFast and tamperedProof, runs 7 replays, checks the 8th shows the
  limit message and tamperedProof still gets ProofInvalid.

## D-032 — Program logs the error name on failure (2026-12-17)
Explorers showed failed pqcb transactions only as `custom program error: 0x5`. The program now
writes one log line first, e.g. `Program log: Error: CapExceeded (5)`.
- **Where.** `programs/pqcb/src/lib.rs`: the `entrypoint!` macro is replaced by its expansion
  (solana-program-entrypoint 3.1.1 lib.rs:125-139, plus `custom_heap_default!` /
  `custom_panic_default!`). The result is converted to the u64 exactly as before; when it is not
  `SUCCESS`, a `#[cold] #[inline(never)]` `log_error` decodes it (`ProgramError::from(u64)`) and,
  for `Custom(code)`, logs `PqcbError::name(code)` with `msg!` (solana-msg 3.1.0, `sol_log` of a
  `format!` string). Error codes, instruction formats, account layouts and checks are unchanged.
- **Compute units unchanged on success.** Two simpler shapes were measured and rejected: wrapping
  `process_instruction` (+2 CU per successful instruction, v0) and logging inside
  `From<PqcbError> for ProgramError` (changed CU, -3 to -11, because it reshapes every handler).
  Passing the `ProgramError` to a cold function cost +2 CU on the v3 build. The chosen shape is
  checked with a new A/B mode in `tests/flow.rs`: `PQCB_AB_SO=<old .so>` replays every transaction
  of the flow test on a clone of the LiteSVM state running the old build and asserts equal CU when
  it succeeds. Result: 0 differences over 798 successful transactions (v3, against the deployed
  ELF ce1da493…) and 788 (v0, against the HEAD build 778eb967…). Both baselines were rebuilt from
  HEAD and are byte-identical to the deployed / previous artefacts. bench/results.json CU numbers
  therefore stay valid and were not re-stamped.
- **Test.** `expect_err` in `tests/flow.rs` now also requires the log line
  `Program log: Error: <Name> (<code>)` for every attack in the flow (ProofInvalid 1,
  StaleCommitment 0, WrongRecipient 4, CapExceeded 5, RateLimited 6, AccountFrozen 7).
- **Devnet upgrade.** The devnet ELF grew from 126,200 to 129,888 bytes, so ProgramData had to be
  extended first. Devnet rejects `ExtendProgram` below 10,240 bytes (SIMD-0431, loader log:
  "ExtendProgram requires a minimum of 10240 additional bytes"), so it was extended by 10,240
  (`3xxP8VDTXYNox3WLS4GYvJZKg82M4DvYmxqMSyh9TxguuvY2eyZCS7batJcuXtbxA7fMrGaMYrZCLtPWBtKJQ5u4`),
  then buffer + 130 writes + `Upgrade`
  (`5HJk6ZmYjY2xxiwRJBxbvdgrXknHXan6Y8QDGgJN48QWGvijgK8HMFekhhU36jnnAKrL8fz7756QahV7mC5mdFLc`).
  After the upgrade ProgramData is 129,933 bytes (45 + ELF), so the loader shrank it back and
  refunded the excess. Net cost 10,166,600 lamports (deployer 2,760,711,550 → 2,750,544,950);
  buffer closed by the upgrade. On-chain ELF sha256 5c51952c… equals the local
  `target/deploy-devnet` build. Done with a one-off @solana/kit script (same loader calls as
  `scripts/deploy-devnet.mjs`, which only does first deploys); not committed.
  `bench/results.json devnet_deploy` still describes the original deploy (elf_sha256 ce1da493…,
  126,200 bytes); it was not edited.
- **Devnet check.** A transaction with an unknown tag
  (`3Kt1HozJdhPcQ72rfVZ16qPnePM9jmDHyHv35j9xzrzTdnQu6Auher8vZfHS7qxgaGcGe3MKsfkj4WHJrRrDcBFY`,
  fee 5,000 lamports) logs `Program log: Error: InvalidInstruction (12)` before
  `custom program error: 0xc`. The five attack errors were checked in LiteSVM with the same v3
  ELF, not on devnet.

## D-033 — On-chain verifier CU measured (the D-013 TODO): not 1-tx, not 2-tx

Measurement only. `programs/pqcb`, the circuits, the prover, the SDK and the proof format are
unchanged. Verification stays on the D-013 attestation fallback, now backed by a measurement.
Numbers: bench/results.json `onchain_verifier_cu` (commit eab3ab3), written by
`bench/verifier-cu/run.sh`.

- **Method.** `bench/verifier-cu` is a separate Cargo workspace. Its SBF program runs Plonky3
  0.8.0 `p3_uni_stark::verify` for the pqcb AIRs with `DEFAULT_PARAMS` (D-011: Keccak-256 Merkle
  and transcript, blowup 32, 20 grinding bits, arity 8, final poly 8, 22 queries). The config
  is `pqcb_circuits::config::keccak` with one change: Keccak-256 runs through the `sol_keccak256`
  syscall (implementation design, "Proof system"). The harness proves each kind with
  `pqcb_circuits::prove_kind` (the same prover the SDK uses), checks the proof natively, and
  runs it in LiteSVM 0.18.4. Build: `cargo build-sbf` 3.1.14, platform-tools v1.52 (rustc 1.89),
  `--arch v0` (the localnet arch). Program size: 928,040 bytes.
- **Real limits** (1,400,000 CU, `RequestHeapFrame` 256 KiB, LiteSVM's mainnet feature list):
  **all three circuits fail, out of heap first.** The allocator returns null after 0.84M to
  1.14M CU ("memory allocation failed, out of memory"). Raising only the CU limit gives the same
  failure.
- **Full cost (measurement only).** CU limit raised to 1e9 in LiteSVM. The runtime cannot give a
  heap frame above 256 KiB (`MAX_HEAP_FRAME_BYTES`, solana-program-runtime 4.3.2; LiteSVM panics
  with "invalid heap size"). So the bench allocator spills into a writable, program-owned 8 MiB
  scratch account once the heap is full. Transaction CU from `compute_units_consumed`:

  | Circuit | Proof B | Unmodified `verify` | Peak live memory | Precomputed-degree variant | Peak live (variant) |
  | --- | --- | --- | --- | --- | --- |
  | withdraw | 59,996 | 14,817,822 CU | 280,944 B | 9,197,676 CU | 193,808 B |
  | transfer | 69,126 | 20,414,118 CU | 439,984 B | 11,052,958 CU | 237,504 B |
  | apply | 72,390 | **fails: "exceeded max BPF to BPF call depth"** | n/a | 15,024,764 CU | 473,824 B |

  Proofs are re-generated with fresh ZK randomness on every run, so sizes and CU vary slightly
  between runs.
- **Where the CU goes** (withdraw / transfer; `sol_remaining_compute_units` probes, probe overhead
  of 106 CU per call subtracted):
  - postcard deserialization: 0.83M / 0.92M;
  - `verify` itself: 13.89M / 19.39M, made up of:
    - symbolic quotient-degree inference: **5.62M / 9.36M**;
    - Keccak syscalls: 0.13M / 0.16M (1,016 / 1,230 calls);
    - AIR evaluation at the OOD point: 0.13M / 0.20M;
    - FRI folding, opening reductions, Merkle bookkeeping and other field arithmetic, by
      subtraction: **8.01M / 9.66M**.

  The bench allocator's own cost across the whole instruction is 0.49M / 0.65M, spread over the
  stages above. A comparison build using p3-keccak's pure-Rust Keccak costs 30.3M / 39.0M, so
  the syscall halves the bill. Apply's AIR evaluation at the OOD point is 0.35M.
- **Apply blocker.** `verify` re-derives the quotient degree on every call by evaluating the AIR
  symbolically (`get_log_num_quotient_chunks_for_domain`). That pass recurses over the constraint
  expression tree, and for apply it goes past SBF's 64-frame call-depth limit (`MAX_CALL_DEPTH`,
  solana-program-runtime 4.3.2). The degree is a constant of the AIR, not of the proof. The
  **variant** takes it as an argument instead: `verify_with_log_quotient_chunks`, an additive
  patch to a vendored p3-uni-stark (bench workspace only). It is computed natively with the same
  function, and matches the on-chain value (3) where that runs. No proof check is removed. A real
  verifier would pin it in the verifying key.
- **Correctness checks on SBF.** Real proofs verify. A flipped proof byte is rejected
  (`InvalidOpeningArgument(InputError(CapMismatch))`, or a decode error), and so is a changed
  public value (`InvalidOpeningArgument(InvalidPowWitness(Query))`). This holds for the
  unmodified verifier (withdraw, transfer) and for the variant (all three).
- **Build blockers and local patches** (bench workspace only; see
  `bench/verifier-cu/patches/README.md`):
  1. `p3-util` uses `<[MaybeUninit]>::assume_init_ref`, which is unstable on the SBF rustc 1.89
     (E0658). It is replaced by the identical pointer cast. Every installed platform-tools version
     (v1.52, v1.54) ships rustc 1.89.
  2. getrandom 0.4 (prover entropy, pulled in by pqcb-circuits) has no Solana backend.
     `--cfg getrandom_backend="unsupported"` fixes it; the verifier never draws randomness.
  3. `tracing` callsite statics from p3's `#[instrument]` create writable `.data.*` sections,
     which the loader rejects. Fixed with `tracing/max_level_off`.
  4. The default entrypoint heap is 32 KiB, so the bench uses its own allocator over the 256 KiB
     frame, with state at the start of the heap (SBF has no writable statics).

  The build warns about 4 functions with stack frames over 4 KiB (Poseidon1 constant setup and
  one `Machine::eval` instance). None of the flagged symbols is in the final binary. A scan of the
  final binary's disassembly finds no `r10` offset beyond 4,096 in any of its 278 functions.
- **Conclusion.**
  - **1-tx is infeasible**: 9.2M to 20.4M CU against 1.4M, and 194 to 474 KB of live memory
    against 256 KiB.
  - **2-tx (SPEC §10 fallback 1) is infeasible**: 2 × 1.4M = 2.8M, below the smallest measured
    total (9.2M).
  - **Multi-tx** needs at least ⌈total / 1.4M⌉ transactions: 11 / 15 / n.a. unmodified, and
    7 / 8 / 11 with the precomputed degree (`ceil_total_over_1_4m`). That is a lower bound for a
    perfectly resumable verifier, which does not exist: `verify` is one call. A split needs a
    resumable verifier that keeps the transcript and intermediate state in an account. Its
    overhead and any per-block or per-account CU caps are **not measured**.
  - So SPEC §10's fallback order lands on fallback 2. The existing label "Verification: off-chain
    attestation (demo only)" stays.
- **Unverified / not done.**
  - SBPF v3 (the devnet arch) was not measured.
  - The 8.0M / 9.7M FRI and other bucket is not broken down further; that needs probes inside
    p3-fri.
  - Size and CU levers are not measured: zero-copy proof parsing, a narrower trace, cheaper field
    arithmetic.
  - The probe runs enable the feature-gated `sol_remaining_compute_units`
    (`remaining_compute_units_syscall_enabled`, not in LiteSVM 0.18.4's mainnet list). The headline
    runs do not use it.

## D-034 — Streaming on-chain verifier for withdraw (exp/streaming-verifier): go

Prototype and measurement only, on branch `exp/streaming-verifier`. `programs/pqcb`, the
circuits, the prover, the SDK, the apps and the proof format are unchanged. The kit stays on the
D-013 attestation path until step 2 wires this in. Numbers: bench/results.json
`streaming_verifier`, written by `bench/verifier-cu/exp-results/streaming-summary.py` from the
measurement files under `bench/verifier-cu/exp-results/`.

- **Deviation.** SPEC §10's fallbacks are 1 transaction, then 2 transactions, then off-chain
  attestation. D-033 showed 1 and 2 are infeasible. This adds a third route that SPEC does not
  list: the full `p3_uni_stark::verify` checks split into units, run by the proof-upload
  transactions themselves, with state in a verification-session account (a ProofBuffer, D-012,
  plus verifier state). No attestor.
- **Method.** `bench/verifier-cu/streaming` (program, SBPF v3, platform-tools v1.54) and
  `bench/verifier-cu/stream-harness` (LiteSVM 0.18.4, devnet feature set from a read-only
  snapshot at slot 534067563, v1 transactions with 1.4M CU and a 256 KiB heap in the message
  config). D-011 `DEFAULT_PARAMS`. The units reproduce `verify` (transcript, quotient and
  constraint check, per-batch reduced openings and Merkle checks, FRI folding and final-poly
  check, commit-phase Merkle checks), plus keccak(proof) = the hash declared at Init. Public
  values are the 36 the program builds in `withdraw.rs`. The degree is pinned
  (`withdraw_log_quotient_chunks`), checked against the symbolic derivation for degree_bits
  0..=27.
- **Result: go** on every criterion of the step-1 brief:
  - max 1,246,847 CU per transaction (margin 153,153 to 1.4M);
  - max heap peak 113,232 B (limit 262,144);
  - max transaction 4,096 B (v1);
  - program 703,800 B.
- **Transactions.**
  - 16 transactions to upload and fully verify a withdraw proof: Init carries chunk 0, then
    15 chunk transactions, no extra crank. Verification finishes in the last chunk
    transaction. 10 of 10 proofs, 57,659–60,156 B.
  - The client must order the chunks: head and tail first, Merkle-proof bytes last.
    `testkit::plan_order` simulates the deterministic scheduler to pick the order.
  - Naive orders need 1–5 cranks: 18–22 transactions in total.
  - The withdraw instruction itself is step 2. If it needs its own transaction, a withdraw
    costs 17 transactions, against 18 today with attestation (`e2e_devnet_v1`). That figure is
    an **estimate** until step 2 measures the withdraw instruction.
- **Equivalence.** The verdicts match the reference in every run:
  - native differential: 4,904 cases over 10 proofs, 0 mismatches. Cases cover flips in every
    proof field, wrong public values, truncation, extension, chunk orders and missing chunks;
  - SBF differential in LiteSVM: 310 cases, 0 mismatches, with the same rejecting unit and code
    as native;
  - unpatched crates.io p3 re-check of the native corpus: 4,824 cases, 0 mismatches.
- **State machine.** 8 LiteSVM tests cover:
  - authority-only access;
  - one-shot Init;
  - write-once grid chunks;
  - no Verified while a chunk is missing;
  - Consume bound to kind and public values, single use;
  - Close refund for abandoned and rejected sessions;
  - the hash binding;
  - binding to the public inputs.
- **Local validator.** The kit's Agave 3.1.14 test validator does not load the v3 build
  ("Program is not deployed"). It also rejects v1 transactions: the RPC fails to deserialize
  them. The same source built as SBPF v0 verified end to end there: 62–63 legacy 1,232-byte
  transactions, 0 cranks, max 1,091,873 CU from transaction metadata, median confirmation
  2.1 s.
- **Plonky3 patches.** One new patch, in the bench workspace only: in p3-uni-stark,
  `process_preprocessed_trace`, `OpeningClaims` and `prepare_opening_claims` become `pub`. It
  changes visibility only. The D-033 patches are unchanged.
- **Unverified.** These need a devnet run in step 2:
  - a 4,096-byte v1 transaction with 1.4M CU and a 256 KiB heap on devnet;
  - devnet validators' CU, which may differ from LiteSVM;
  - per-account and per-block CU caps under load.

  Also not done:
  - blowup 128;
  - the transfer and apply circuits.

## D-035 — On-chain STARK verification replaces the attestation (exp/onchain-verify, step 2)

Supersedes D-013 on this branch. The pqcb program no longer trusts an attestor key: every
transfer, apply and withdraw proof is verified on-chain by the streaming Plonky3 verifier of
D-034, now extended to all three circuits. Localnet / LiteSVM only; nothing is deployed to
devnet (the devnet keys in bench/results.json still describe the attestation build on main).

- **Two programs.** `bench/verifier-cu/streaming` builds the verifier program
  (`scripts/build-verifier.sh`: SBPF v0 into `target/deploy-verifier` for localnet, `--arch v3`
  with platform-tools v1.54 into `target/deploy-verifier-devnet` from `build:program:devnet`).
  `scripts/localnet.sh` preloads it. The client opens a session account owned by the verifier,
  sends Init (chunk 0, proof hash, section table, public values) and WriteStep transactions;
  each step writes one chunk and runs the verification units that are ready within its CU
  budget. The session becomes Verified only when every `p3_uni_stark::verify` check passed.
- **pqcb consumes the session.** `verifier::consume_session` (programs/pqcb/src/verifier/mod.rs)
  checks: verifier program == `MintConfig.verifier` and executable, session owned by it,
  status Verified, same circuit kind, same public values (built from on-chain state exactly as
  before), session authority == the transaction signer. Then it CPIs Consume, which closes the
  session, so a session is single use. All earlier checks (stale commitment, cap, rate limit,
  freeze, pending chain, recipient/mint binding) are unchanged and run first. The public values
  include the ctx digest, which binds the program id, so a session verified for one program
  cannot be consumed by another.
- **Trust.** `MintConfig.attestor` became `MintConfig.verifier` (same 32 bytes in
  InitializeMint). The issuer chooses the verifier program at mint creation; a production
  build would hardcode it. The verifier is a port of Plonky3 0.8.0 with the semantics-preserving
  patches listed in D-033/D-034; it is not audited.
- **Folding.** The SDK plans the upload (`sdk/src/stream.ts`, a port of `testkit::plan`,
  checked against a Rust fixture) and, when the plan allows it, puts the pqcb instruction in
  the same transaction as the last chunk ("folded"). The last chunk is the grid's short chunk,
  sized to leave room for the pqcb instruction.
- **Label (deviation from SPEC §10).** SPEC fallback 1 is "split across 2 transactions"; the
  measured cost (D-033) needs many. The label is "Verification: on-chain Plonky3 verifier
  (split across transactions)" (`VERIFICATION_LABEL`), and the old "off-chain attestation"
  label is gone from the UI.
- **Interfaces.** Removed: the attestor service endpoint `/attest`, `attestationMessage` (WASM),
  the Ed25519 / instructions-sysvar path, `sdk/src/attestor.ts`. Added: WASM `proofSections`
  (from the new `circuits::sections`, cross-checked against the verifier's decoder), SDK
  `verifyAndSubmit`, `verifierProgram` config. Proof format and prover unchanged.
- **Validators.** The kit's Agave 3.1.14 cannot load SBPF v3 or accept v1 transactions, so the
  default localnet runs the v0 build with legacy 1,232-byte transactions (`e2e_localnet`). The
  v3 build with v1 4,096-byte transactions was run on an in-kit Agave 4.4.2
  solana-test-validator (`e2e_localnet_v1`, `instructions_localnet_v1`). LiteSVM numbers for v3
  are in `bench/verifier-cu/exp-results/streaming-flows-*.json`.
- **Numbers** (bench/results.json, written by `pqcb demo e2e` and programs/pqcb/tests/flow.rs):
  see `e2e_localnet`, `e2e_localnet_v1`, `instructions`, `instructions_localnet_v1`, `onchain`.

## D-036 — Planner stall bug, localnet ports (step 2 tooling)

- **Planner bug found in the localnet e2e.** `testkit::simulate` (and its TS port) counted a
  schedule that stalls before Verified (a unit that fits no remaining budget) as "0 cranks".
  The apply proof's tail section sits in the last chunk, so a folded plan that sent that chunk
  last could never run T: the session stayed Open and the pqcb instruction failed with
  ProofInvalid (the program behaved correctly). Fix: cranks get the plan's largest budget, a
  stall returns `usize::MAX` / `Infinity`, and the planner never picks such a plan. Regression
  test in `sdk/test/stream.test.mjs`; the fixture was regenerated.
- **Ports.** Another local validator used 8899 during this work, so `scripts/localnet.sh` now
  honours `RPC_PORT`, `FAUCET_PORT`, `GOSSIP_PORT`, `DYNAMIC_PORT_RANGE` (defaults unchanged), and
  `apps/docs/examples/ts/setup.ts` honours `PQCB_RPC` / `PQCB_WS` like the CLI.
- **Ledger history.** `solana-test-validator` keeps 10,000 shreds by default. After e2e, attacks
  and forge on one validator, `getFirstAvailableBlock` was 522 at slot 535 and the docs
  examples' supply check found no early transactions. `scripts/localnet.sh` now passes
  `--limit-ledger-size ${LIMIT_LEDGER_SIZE:-1000000}`.
- **CI.** The `sbf` job builds the verifier (`scripts/build-verifier.sh`) before the program's
  LiteSVM flow test, which now loads it.

## D-037 — Devnet switch to the on-chain-verified build (step 3), blue/green

- **Blue/green.** The verified build and the streaming verifier are deployed at NEW program ids;
  the attestation build `FxX2sBqu9eLBDYsRm2233GMvNn8ctGxbTfM4xB4r6nSd` and its mint config are
  left as they are (not upgraded, not closed), so switching back only needs the old site env.
  - pqcb (verified): `Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu`, programdata
    `EuUjnqpLQgYJ9p8kimjTc6uqS8Pn7uSV8F2c8S4jakfH`, 124,112 B ELF, sha256 `45a1a5f1…49327fb`,
    deploy tx `ufxdtVqp…77Bue` (slot 534,446,348).
  - verifier: `H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd`, programdata
    `9UJsvCfE7GXtNeHvA27mhYHaTEqh27uEmGZZ95DHZaaz`, 778,224 B ELF, sha256 `a91c1d59…62116f4b`,
    deploy tx `mQTyv1SH…oSFR` (slot 534,446,213).
  - The on-chain programdata hashes equal the local `pnpm build:program:devnet` artifacts.
  - Cost (deployer): verifier 2,008,709,575 + pqcb 321,101,175 lamports. Devnet charges
    `getMinimumBalanceForRentExemption` ≈ 2,575 lamports per byte, not the 6,960 default.
  - SDK/CLI defaults: `DEVNET_PROGRAM_ID` = Ekhb…, new `DEVNET_VERIFIER_ID` = H5wk…;
    `DEVNET_ATTESTATION_PROGRAM_ID` names the old one. `PQCB_PROGRAM_ID` / `PQCB_VERIFIER_ID`
    still override them.
- **Deploy precheck.** `scripts/deploy-devnet.mjs` required buffer + program + programdata rent
  up front. DeployWithMaxDataLen drains the buffer to the payer before it pays the programdata
  (solana-bpf-loader-program 4.4.1 `src/lib.rs:282-288`), so the peak is
  max(buffer, programdata) + program rent + fees.
- **Devnet RPC lag (three SDK fixes, found by the first devnet runs).** The Helius devnet RPC is
  load-balanced; nodes can be a few slots apart. Localnet (one node) cannot show this.
  1. A verifier step was re-signed with a CU limit from its simulation (14,154 CU) and failed
     on-chain with "exceeded CUs meter" (tx `39PvhwprRVRkmJe5cdHv…`): the simulating node saw less
     session state than the leader. Verifier (`heavy`) transactions now keep the full 1.4M
     limit. With no CU price set, the limit does not change the fee.
  2. A simulation returned `BlockhashNotFound` for a blockhash another node had returned. Sender
     now drops the cached blockhash and re-simulates (up to 5 tries, `BLOCKHASH_TRIES`).
     Simulation sends nothing, so this is safe.
  3. `configureAccount` simulated as `BufferIncomplete` on a node that had not seen all key
     chunks. `upload()` now returns `lastSlot` (highest slot of its writes), and instructions that
     consume a buffer (configure, auditor channel, channel open) or a verify session (every
     step after Init, cranks, the pqcb instruction) simulate with `minContextSlot` = the highest
     slot landed so far, retried on JSON-RPC -32016 like chunk writes (D-031).
- **Devnet runs** (v1 transactions, faucet wallet as `PQCB_FUNDER`, swept back): e2e passed
  (configure 6, deposit 1, apply 19, transfer 21 incl. 3 channel txs, apply 20, withdraw 16;
  reconcile ok); all 5 attacks rejected with the expected errors. Numbers and signatures in
  `bench/results.json` (`e2e_devnet_v1`, `attacks_devnet_v1`, `instructions_devnet_v1`,
  `devnet_deploy`). The attestation-build numbers are kept as `*_attestation`. `demo forge`
  stays localnet-only (test-forge build).

## D-038 — 128-bit conjectured security per Plonky3's own calculator (Stage 1; supersedes D-011's security claim)

D-011 called blowup 32 / 22 queries / 20-bit grinding over the degree-4 BabyBear extension
"128-bit conjectured (ethSTARK)". Plonky3 0.8.0's soundness calculator (`p3-uni-stark`
`ConjecturedSecurity` / `ProvenSecurity`), which also counts the batch-combination and DEEP-ALI
terms, gives those parameters 99 / 98 / 101 bits conjectured and 74 proven (transfer / apply /
withdraw). The roughly 124-bit degree-4 field capped two terms near 100 bits whatever the query
count. D-011 stays as history; this entry replaces its security claim.

- **Parameters** (`circuits/src/params.rs` `DEFAULT_PARAMS`, `circuits/src/config.rs`): degree-5
  challenge field (`BinomialExtensionField<BabyBear, 5>`, about 154 bits), `NUM_RANDOM_CODEWORDS`
  5 (p3-fri 0.8.0 `HidingFriPcs` needs at least the extension degree), blowup 128, 16 queries,
  20-bit query proof-of-work, 8-bit proof-of-work at the batch-combination, FRI-commit and
  out-of-domain challenges. Result: **128 bits conjectured, 75 proven** for all three circuits
  (`bench/stage1/security.log`).
- **CI gate.** `circuits/tests/security.rs` runs the calculator per circuit from a real proof's
  degree and fails if any circuit is below 128 conjectured. `cargo test --workspace` (CI `rust`
  job) runs it. The calculator reports the minimum over its terms and its collision input is 128
  (Keccak-256), so 128 means "at least 128", with no claimed margin.
- **Proof format and transcript.** The transcript domain is now `pqcb/v2/<circuit>` (was v1).
  Old proofs fail under the new parameters anyway; the bump makes the break explicit. The HKDF
  salt "pqcb/v1" in `crypto/` is unrelated and unchanged.
- **Verifier changes (no check removed).**
  - Unit Z: the AIR's periodic columns at zeta moved out of unit T (they read only zeta and the
    AIR, never the challenger). With the degree-5 field, T alone measured 1,493,896 CU for apply,
    over 1.4M (exp/pq128-prep). C now waits for T and Z.
  - Session state stride follows the challenge degree (`CH_BYTES = 4·D`). `read_chs`/`write_chs`
    had a hard-coded 16-byte stride that would have overlapped entries at degree 5 (latent bug).
    `MAX_NQ` 32 → 24 keeps `DATA_OFF` = 13,024 (16 queries used; Init rejects more than 24).
  - Static CU bounds refit (see D-039 for the final values).
- **Equivalence** (bench/stage1/): native differential 5,358 cases / 0 mismatches (also with the
  patched `p3_hoist_zv` + `p3_fast_pattern_hash` paths enabled natively), SBF differential 186
  cases / 0 mismatches, unpatched crates.io refcheck 5,286 cases / 0 mismatches, verifier
  security tests 8/8.
- **Cost.** Browser proving is slower: blowup 128 means a 4× larger low-degree extension than
  blowup 32, plus degree-5 arithmetic and extra grinding. Measured numbers: `wasm_prover`,
  `instructions.*.prove_ms_*` in bench/results.json, against the `*_stage0` keys.
- **Not adopted: proven 128 bits.** Degree-8 field, blowup 128, 32 queries gives 128 / 128 in the
  same calculator (`security.log` reference rows), at 141,342 / 147,870 / 125,109 B per proof
  (one proof each, final polynomial 8, exp/pq-alternatives `bench/pq-alternatives/README.md`).
  It would need a session-layout change (32 queries × 4 heights × 32 B exceeds the ro area) and
  about twice the transactions. On the roadmap as an optional upgrade.

## D-039 — Final FRI polynomial 32 and verifier compute cleanup (Stage 1)

- **Final polynomial 8 → 32** (`log_final_poly_len` 3 → 5). Smaller proofs, same calculator
  result (128 conjectured / 75 proven, `bench/stage1/security.log`); transfer now has 2 FRI
  rounds instead of 3. Updates D-011's final-polynomial choice.
- **No RNG in the verifier** (`bench/verifier-cu/streaming/src/config.rs` `VerifierNoRng`). In
  p3-merkle-tree 0.8.0 and p3-fri 0.8.0 the RNG of the hiding MMCS/PCS is read only by the
  prover (`commit`, `commit_quotient`, `get_opt_randomization_poly_commitment`); `Clone`
  reseeds it, which with ChaCha cost about 25k CU in every unit on SBF. The verifier now uses a
  type that returns zeros and is never used to prove.
- **Transcript pattern hash without `core::fmt`** (new local patch `patches/p3-challenger`, only
  with `--cfg p3_fast_pattern_hash`, set by `scripts/build-verifier.sh`). p3-challenger 0.8.0
  `pattern_hash` renders the transcript pattern with `format!("{p:#}")` on every call (about a
  quarter of unit T on SBF). The patch writes the identical bytes directly; the native test
  `streaming/tests/pattern_render.rs` checks byte equality and runs in CI. The digest is the same
  Keccak-256 of the same bytes, so the transcript is unchanged.
- **CU bounds refit** to the measured maxima over 5 proofs per kind + 6 %
  (`processor.rs` COSTS, `bench/stage1/units_*.log`). Largest unit: apply C 1,148,792 CU (bound
  1,220,000). Peak heap 230,032 B (apply) of 262,144. Total verify CU per proof
  6.50–6.55M / 7.26–7.30M / 5.74–5.78M (transfer / apply / withdraw).
- **LiteSVM flows** (SBPF v3, devnet feature set, 4,096 B v1, 5 proofs each, planned max grid,
  every flow verified, every tx OK): transfer 16–17, apply 17, withdraw 14–15 transactions;
  largest tx 1,249,450 CU. Same verifier at 8,192 B (`SV_TX_MAX=8192`, SIMD-0742 is a Draft with
  no gate): 9 / 10–11 / 8 (`bench/stage1/flow8k_*.log`). LiteSVM executes 8 KB transactions;
  cluster acceptance is not modelled.

## D-040 — SDK independent of transaction size; one source for verifier costs; always fold (Stage 1)

- **No hard-coded 4,096 or chunk sizes.** `sdk/src/constants.ts` no longer exports
  `V1_CHUNK_BYTES` / `LEGACY_CHUNK_BYTES` (`sdk/test/v1size.test.mjs` removed). The new
  `sdk/src/txsize.ts` gives the base limit per transaction format (legacy 1,232; v1 4,096) and
  `detectMaxTxBytes(rpc, version, gates)`, which reads the Feature accounts in `TX_SIZE_GATES`
  (today only SIMD-0385 `txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL` → 4,096) and returns the
  largest active size. If the RPC call fails, it falls back to the base size. SIMD-0742 (8 KB) is a
  Draft with no gate, so there is no 8,192 entry yet; adding one row turns it on. A client can still
  force a size with `maxTxBytes` in its config (validated by `Sender.setMaxTxBytes`).
- **Chunks measured from real transactions.** `Sender.room()` builds the actual signed
  transaction, then pads the growing instruction until the size is exactly the limit (it replaces a
  `-2` heuristic that was one byte off). Measured payload per chunk: legacy upload 1,023 / verify
  970; v1 3,875 / 3,866; 8 KB 7,971 / 7,962 (`sdk/test/txsize.test.mjs`).
- **One source for verifier costs.** `sdk/src/verifier-params.ts` (COSTS, unit IDs, LIMITS,
  session layout, NUM_QUERIES, QPF, STEP_BUDGET) is generated from the Rust constants by
  `bench/verifier-cu/streaming/tests/sdk_params.rs`; the test fails if the file and the Rust
  constants differ (`PQCB_WRITE_SDK_PARAMS=1` rewrites it). CI runs it with `pattern_render`
  (`.github/workflows/ci.yml`, sbf job).
- **Always fold the pqcb instruction into the last verify transaction when it fits.** The client
  computes the unfolded plan and folded plans with n and n+1 body chunks, then keeps the one with
  fewest transactions; on a tie it keeps the folded plan. Apply (deposit) now folds too.
  `FINAL_STEP_BUDGET` 1,250,000 → 1,330,000: the pqcb instruction measured 10.7–21.1k CU on
  SBPF v3 (localnet and devnet e2e; the high end is withdraw on devnet) and 20–23k on legacy, so
  1.33M + 23k stays under 1.4M. Largest folded transaction seen: 1,247,267 CU (devnet withdraw).
- **CLI** prints the detected size (`client.maxTxBytes()`), not a constant.
- **Demo test race (not an app bug).** "step 2 CRQC" failed once in step 3. On unmodified
  e33cb91, `test:demo` passed 168 / 0 including that check, so it is flaky: the click could land
  while the D-030 smooth `scrollIntoView` was still moving the page. `apps/web/scripts/demo-test.mjs`
  now waits until the scroll position has been still for 10 frames before clicking. Two more
  read-right-after-click races showed up in Stage 1 runs and are fixed the same way: the attack
  lock check reads the busy marker and the button states in one evaluate (the queue-limit replay
  fails at setup and can finish between two reads), and "revisit step 3" waits up to 10 s for the
  three outcomes to render.

## D-041 — Stage 1 on devnet: new verifier next to the old one (green rollout)

- **What was deployed.** Only the streaming verifier, at a new program id
  `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp` (SBPF v3, 767,192 B, sha256 `ce0bb326…0ee7`;
  the on-chain programdata was dumped and matches). The pqcb program is reused: the Stage 1 devnet
  build is byte-identical to the deployed `Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu`
  (sha256 `45a1a5f1…9327fb`), because each MintConfig names its verifier (D-035). The Stage 0
  verifier `H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd` and the attestation build
  `FxX2sBqu9eLBDYsRm2233GMvNn8ctGxbTfM4xB4r6nSd` were not upgraded or closed. Stage 0 proofs
  cannot pass the new verifier and Stage 1 proofs cannot pass the old one (different field,
  parameters and transcript domain `pqcb/v2`), so the two can run side by side without confusion.
- **Deviation from the D-037 tooling.** Deployed with the Agave 4.4.2 CLI (`solana program deploy
  --use-rpc`), which parses SBPF v3, instead of `scripts/deploy-devnet.mjs`. Same loader, same result.
- **Devnet runs** (v1, `PQCB_VERIFIER_ID` set to the new id): e2e passed (apply 17, transfer 20
  incl. 3 channel txs, apply 17, withdraw 15; largest transaction 1,247,267 CU), all 5 attacks
  rejected with the expected errors, auditor reconcile ok. Numbers and signatures:
  `e2e_devnet_v1`, `attacks_devnet_v1`, `devnet_deploy` in `bench/results.json`; Stage 0 values kept
  as `*_stage0`.
- **Site.** `test:demo` passed against a local build of the devnet site, with a local service
  configured like production but pointing at the new verifier. A Vercel preview of the commit was
  built for validation; previews are behind Vercel SSO, so it was not exercised end to end.
- **Switching production** needs the `PQCB_VERIFIER_ID` production variable set to the new id
  before the push to main (Vercel docs, Environment variables: "Existing deployments keep their original values, even when a function reads the variable at runtime"). Rollback: promote the previous
  production deployment again (it keeps the old variable and talks to `H5wk…`).
- `sdk/src/cluster.ts`: `DEVNET_VERIFIER_ID` is the new id; `DEVNET_VERIFIER_ID_STAGE0` names the old one.

## D-042 — Apply consumes a fixed prefix of stored pending slots (Stage 2a; supersedes the chain part of D-008)

- **The bug.** Apply required `n == pending_count` and the Keccak chain over the listed notes to
  equal the stored P, and it folded the whole `pending_deposits` (`apply_pending_balance.rs:41-49`
  before this change). An Apply upload takes about 17 transactions, so a transfer or deposit that
  landed in between made the final transaction fail and the upload was lost.
- **The mechanism.** The account stores the pending note commitments themselves, in arrival order,
  in 8 fixed slots (`pending[0..pending_count]`), instead of the chain value P.
  - Transfer writes `cm` into `pending[pending_count]` and increments the count. `PendingFull`
    still rejects a 9th note. The `Transferred` event's pending index is still
    `applied_count + pending_count` (slot `i` holds index `applied_count + i`).
  - Apply data is `c_old | c_new | n u8 | deposit u64`; it no longer carries the commitments. The
    program requires `n ≤ pending_count` and `deposit ≤ pending_deposits` (new error
    `PendingMismatch`), builds the proof's public values from the stored `pending[0..n]` (zeros
    after) and from `deposit`, and after the verified session is consumed it shifts the unapplied
    slots to the front, zeroes the rest, and sets `applied_count += n`, `pending_count -= n`,
    `pending_deposits -= deposit`.
  - A proof therefore stays valid while new notes and deposits arrive: they land after the proved
    prefix and stay pending for the next Apply. The client proves against the snapshot it read
    (`n = pending_count`, `deposit = pending_deposits`, or fewer notes with `max`, as SPEC's
    `applyPending({ max })` suggests).
- **Security, compared with the chain.** The proof is bound to exactly what is applied: the public
  values are the stored commitments and the deposit amount that the state update then removes.
  - *No double apply.* Applied slots are removed from the account. A replayed proof fails
    `StaleCommitment` (C changed), and its public values would be rebuilt from the slots now stored.
  - *No skipping and no reordering.* Only a prefix can be applied: slot `i` of the proof is
    `pending[i]`. A proof made over `[cm_2]` or `[cm_2, cm_1]` does not match the rebuilt public
    values, so the verified session is refused (`ProofInvalid`). The owner may still mark a note as
    not credited inside the circuit (skip bit, D-008); the note is consumed either way, so it
    cannot be applied later.
  - *No forged entries.* Apply reads the commitments only from the account, and only Transfer
    writes them, after its own proof is verified. Before, the instruction supplied them and the
    chain check bound them; now there is nothing to supply.
  - *Cap of 8.* `pending_count ≤ 8` at all times, as before. Arrivals during an Apply upload count
    against the cap until the Apply lands and frees the applied slots; a sender that hits the cap
    gets `PendingFull`, as it would without the Apply in flight.
  - *Deposits.* Deposit-only Apply (`n = 0`) works as before. A deposit that lands mid-upload stays
    in `pending_deposits` for the next Apply.
  - The circuit and the verifier are unchanged (the Apply circuit already takes `cm_1..cm_8` and the
    deposit as public inputs and treats zero slots as unused). Verifier
    `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp` is reused.
- **Account layout v2** (discriminator `pqcbACC2`, 502 bytes, was `pqcbACCT`, 262 bytes): P (32 B)
  is removed; 8 × 32-byte `pending` slots, a `lane` byte and 15 reserved zero bytes are added.
  - *Lanes later without another migration (roadmap 2d, not built).* Lanes are separate accounts,
    one per (mint, owner, lane) (`docs/research/pq-design-comparison.md` R3). Each needs exactly this
    layout (its own C, slots, counts and deposits). Lane 0 keeps today's PDA seeds
    `["acct", mint, owner]`; lanes ≥ 1 can add the lane byte as a fourth seed, so existing accounts
    keep their address. The `lane` field (always 0 now) lets the program and wallets tell lanes
    apart; the reserved bytes leave room for a small per-lane field.
  - The new discriminator makes an old-layout account fail to load loudly instead of being
    misread.
  - Rent-exempt deposit grows with the 240 extra bytes (measured value in `bench/results.json`).
- **Deviations from SPEC.** The `ConfidentialAccount` row (P replaced by slots; `lane` and reserved
  bytes added) and the Apply public inputs keep the D-008 deviation (Keccak/Poseidon2 chain
  endpoints are no longer used at all). The account seeds are unchanged.
- **Rollout (devnet, green).** New pqcb program `ASzhSQu8Uj2y4jNh8Y1CWWxP4SCeE7U6mYN42QgyAtjv`
  (SBPF v3, 124,768 B, sha256 `1f806097…19dec`; the on-chain dump matches), deploy signature and
  rent figures in `devnet_deploy_stage2a`. The verifier `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp`
  is reused: circuits, prover and verifier sources are unchanged since the commit it was deployed
  from. Every run makes a fresh mint and pool. The Stage 1 pqcb
  `Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu` and the older programs are not upgraded or closed,
  so rolling back is a configuration change. `sdk/src/cluster.ts`: `DEVNET_PROGRAM_ID` is the new
  id, `DEVNET_PROGRAM_ID_STAGE1` the old one.
- **Runs.** Devnet (v1) e2e, the five attacks, `pqcb demo race` and auditor reconcile pass
  (`e2e_devnet_v1`, `attacks_devnet_v1`, `race_devnet_v1`); transaction counts are the same as
  Stage 1 (kept as `*_stage1`). `test:demo` against a local build of the devnet site passed
  132 / 0 on a re-run after one failure of the "revisit step 3" re-render check. Production switches by setting `PQCB_PROGRAM_ID` to the new id
  before the push; `PQCB_VERIFIER_ID` stays `3EML…`.

## D-043 — Docs describe the design after Stage 2; disclaimer labels removed from the docs (user decision)

- **What changed.** README.md, `docs/ROADMAP.md`, `docs/design/implementation-design.md` and
  `apps/docs/content/**` now describe the design as it is after Stage 2: Apply with fixed pending
  slots (Stage 2a), X-Wing (ML-KEM-768 + X25519, IETF Internet-Draft
  `draft-connolly-cfrg-xwing-kem`) replacing the D-014 combiner, sender→recipient pair secrets
  derived from the seed under the unchanged ratchet, single-transfer disclosure by exporting k_n,
  and one wallet approval per proof upload with a freshly generated session key. Lanes, smaller
  proofs and aggregation are described as future work only.
- **Ahead of the code.** These docs were written before the Stage 2 code landed on main. Mechanism
  details that were not final (account layout, field names, discriminator, error names, SDK function
  names) are written generically. Every measured number still comes from `bench/results.json`, whose
  `commit` field is `8c3675e` (the Stage 1 code commit); Stage 2 changes with no measurement state no number.
- **Disclaimers removed.** By user decision, the "Proposal · devnet demo · not audited" banners,
  the "not official / not endorsed" text and similar disclaimers were removed from the docs, the
  research reports' headers and the docs site. This **conflicts with CLAUDE.md** ("Label every page
  'Proposal · devnet demo · not audited'"). The user decided:
  - The docs and the docs site (`/docs`) carry no banner or badge. The docs-site header badge,
    banner and footer badge (`apps/docs/src/components/Shell.tsx`), the docs home lead
    (`apps/docs/src/app/page.tsx`), the meta description (`apps/docs/src/app/layout.tsx`) and the
    TypeDoc title (`apps/docs/package.json`) no longer say it. CI now checks that the banner is
    absent on every docs page (`apps/docs/scripts/site-test.mjs`).
  - Only the apps/web demo site keeps its badge (`apps/web/src/components/Badge.tsx`), and CI still
    asserts it there (`apps/web/scripts/landing-test.mjs`, `apps/web/scripts/demo-test.mjs`).
  - The dated research reports keep their body text as written; only their header banners were
    removed.
- **What stays true.** The docs make no audit claim. The status and known-limitations pages state
  that no third-party audit or cryptographic review has been done, and keep the real limits:
  128 bits conjectured / 75 proven, one spend at a time per account, the Apply step and the pending
  cap of 8, public senders and recipients, multi-transaction operations, browser proving cost.
- **Correction found while writing.** The docs used to say the balance opening (b, r) can be rebuilt
  from the seed and the event history. It cannot: r is fresh randomness at every update
  (`core.randomElems()` in `sdk/src/client.ts`) and is never logged. The docs now say the wallet
  must keep (b, r) next to the seed.
- **Note (2026-12-21).** Parts of this entry are superseded since `docs-stage2` was merged onto the
  built Stage 2 (merge `fd7ecc7`, branch `docs-stage2-final`):
  - "Lanes, smaller proofs and aggregation are described as future work only": lanes are removed
    from the docs and from `docs/ROADMAP.md`, except the account struct's `lane` field (always 0),
    which the accounts reference lists because it is in `programs/pqcb/src/state.rs`; smaller proofs (Stage 3) are not decided and appear
    only in `docs/ROADMAP.md` (D-059); proven 128 bits, aggregation and 12 KB transactions are
    described only as upstream dependencies, in "What we are waiting for" (D-056, D-057, D-060).
  - "Ahead of the code": no longer true. The docs now describe the merged code and cite its names
    (instruction layouts, field and error names, HKDF labels, SDK functions) and Stage 2
    measurements (`oneclick_devnet_v1`, `demo_browser_devnet_showcase` in `bench/results.json`).
  - The docs site's transaction-size projection moved from 8,192 to 12,288 bytes (D-060).
  - The disclaimer decision and "What stays true" still hold.

## D-044 — X-Wing replaces the custom hybrid combiner (Stage 2b; supersedes D-014 for viewing keys and channels)

Numbering: D-043 is used on the unmerged `docs-stage2` branch, so Stage 2b starts at D-044.

- **KEM.** Viewing keys, pair channels and the auditor channel use X-Wing,
  `draft-connolly-cfrg-xwing-kem-11` (IETF individual draft, Independent Submission stream; not an
  RFC). Implementation: RustCrypto `x-wing` **0.1.1**, pinned `=0.1.1`, used as released (no
  patch, no fork). Features `zeroize` and `getrandom`; `hazmat` is not enabled (in 0.1.1 it only
  changes documentation, `src/lib.rs:108-109`).
  - The crate README cites draft -06. The construction in §5 is unchanged from -06 to -11 apart from
    editorial changes, and the crate's vectors equal -11 Appendix C (prep report §2).
    `crypto/tests/xwing_draft11.rs` checks the 3 Appendix C vectors, which were extracted from the
    -11 text itself (`crypto/tests/xwing-draft11-vectors.json`): key generation from sk, pk,
    `EncapsulateDerand`, ct, ss, and decapsulation.
  - Viewing key: sk = HKDF(seed, "pqcb/view/xwing", 32) → `DecapsulationKey::from(sk)`, which
    expands sk with SHAKE256 (draft-11 §5.2). Public key 1,216 B, ciphertext 1,120 B: the same
    sizes as D-014, so the program's checks (`configure_account.rs` needs 1,184 + 32 B) hold.
    The public key *value* differs for the same seed (`view_key_pinned` test pins it).
  - Encapsulation is randomized from the OS RNG (`Encapsulate::encapsulate`, getrandom 0.4, the
    same backend the crate already used). `EncapsulationKey::try_from` runs the FIPS 203 §7.2
    modulus check that draft-11 §4 requires; D-014's code (ml-kem 0.2 `from_bytes`) did not
    (`encapsulation_key_check` test).
  - Decapsulation uses the default `DecapsulationKey`, which accepts non-contributory X25519 as
    draft-11 §5.5 specifies; the crate notes CFRG may choose one behaviour before the RFC
    (`src/lib.rs:288-314`). The format version byte (D-047) is the hook if that changes.
- **Wrap.** A 32-byte secret goes to an X-Wing key as
  `version(0x02) ‖ ct(1,120) ‖ AES-256-GCM(k_wrap, secret, aad = version ‖ kind ‖ ctx)` = 1,169 B,
  with `k_wrap = HKDF(ss, "pqcb/wrap/v2" ‖ kind)`, kind 1 = pair channel (ctx = mint ‖ from ‖ to),
  kind 2 = auditor channel (ctx = account ‖ epoch). The zero nonce is safe: every k_wrap comes from
  a fresh encapsulation. A payload for another key, another (mint, from, to) or kind, or with any
  flipped bit fails AES-GCM (`pair_channel_roundtrip_and_negatives`); D-014's channel instead
  returned an unrelated chain_0 on a wrong ciphertext (ML-KEM implicit rejection).
- **Dependencies.** `ml-kem` 0.2 and `x25519-dalek` 2 are removed from the workspace; `x-wing`
  brings `ml-kem` 0.3.8, `x25519-dalek` 3.0.0, `sha3` 0.12, `shake` 0.1, `kem` 0.3. `sha3` 0.10
  stays for the ratchet and keccak. `pqcb-crypto` builds for `wasm32-unknown-unknown` unchanged.
- **Not audited.** Neither `x-wing` 0.1.1 nor `ml-kem` claims an independent audit (their
  READMEs). Accepted for the devnet product (user decision); before mainnet, audit the crypto
  layer or move to an audited/verified implementation (e.g. libcrux).
- **Deviation from SPEC:** the "Client crypto" rows for viewing keys and channels (SPEC is not
  edited; this entry records it).
- **Note (2026-12-21).** The numbering line ("D-043 is used on the unmerged `docs-stage2` branch")
  is out of date: `docs-stage2` is merged (`fd7ecc7`) and D-043 is on main. The "Not audited"
  bullet still holds as a fact; how it is worded in the docs follows D-043 (stated on the status
  and known-limitations pages and in the README's known-limitations list).

## D-045 — Stateless pair secret from the seed; cm-bound note keys (Stage 2b)

- **Pair secret.** chain_0 of the channel (from → to) =
  `HKDF-SHA256(salt "pqcb/v1", IKM = seed, info = "pqcb/pair/v2" ‖ mint_config ‖ from_account ‖
  to_account ‖ to_viewing_key_hash)`, 32 B. All info fields are 32 B, so the encoding is
  unambiguous; the label is new; the recipient's on-chain viewing-key hash makes a re-keyed
  recipient get a new secret. Root is the 32-byte random seed only: no key comes from an Ed25519
  signature. Same idea as Helius's WIP pair secret, rooted in our seed (prep report §3b).
- **Delivery.** Once per pair, `OpenChannel` logs `sealChannel(recipient key, chain_0, mint, from,
  to)` (D-044 wrap, kind 1), 1,169 B (was the bare 1,120-B ciphertext). Measured channel-open
  transaction counts are in `bench/results.json`.
- **Ratchet unchanged:** chain_{n+1} = SHA3-256("pqcb/ratchet" ‖ chain_n).
- **Note key binds cm:** `k_n = HKDF(chain_n, "pqcb/msg/v2" ‖ cm)` (was "pqcb/msg"). cm = H(v, r_o)
  with fresh r_o, so two notes never share a key even if a restored sender reuses an index n; with
  the fixed zero nonce, a reused (key, nonce) pair would otherwise break AES-GCM. Sealed note =
  `version ‖ n ‖ AES-256-GCM(k_n, v ‖ r_o, aad = version ‖ n ‖ cm)`, 61 B (the clear header is now
  authenticated).
- **Restore (SDK `restoreAccount`).** From the seed: checks K and the viewing-key hash on-chain,
  re-derives each outgoing chain_0, and takes the next index from the sender's own `Transferred`
  events (clear n). A channel counts as open if a `ChannelOpened(from, to)` was written after the
  latest `ConfigureAccount` of both accounts; then no new `OpenChannel` is sent. Incoming roots
  reopen from the logged payloads (every payload is tried, newest first). The balance opening
  (b, r) cannot come from the seed (r is fresh randomness at every update and is not logged), so
  `restoreAccount` takes it from the backup and checks it against C; without it the account can
  receive, read and disclose, and spending reports a stale opening.
- **Consequence:** no forward secrecy inside a pair against a leaked seed: the seed re-derives
  every outgoing chain_0 and opens every incoming channel. The SDK's wallet state holds the seed
  and each channel's chain_0 (`sdk/src/wallet.ts`, `AccountState`), so stolen wallet state exposes
  every channel note too. What the ratchet still gives: one k_n per note, bound to its cm, so a
  disclosed k_n opens only that note (D-046).
- **Deviation from SPEC:** "Channel chain keys" row.

## D-046 — Single-transfer disclosure; event attribution (Stage 2b)

- **Export** (`client.exportDisclosure`, CLI `pqcb disclose`): JSON
  `{ pqcbDisclosure: 1, program, mintConfig, signature, sender, recipient, pendingIndex, cm, n, kn,
  amount }`. Sender (re-derived chain_0) and recipient (reopened channel) both produce the same k_n.
  Nothing on-chain; no circuit or program change.
- **Verify** (`verifyDisclosure`, CLI `pqcb verify-disclosure`, no wallet): the disclosure must name
  the verifier's own program id; the transaction must exist and have succeeded; exactly one
  `Transferred` event written by that program must match sender, recipient, cm and pending index;
  the note's clear index must equal n; k_n must open the note (AES-GCM, aad binds cm); the opened
  (v, r_o) must satisfy H(v, r_o) = cm — the Transfer proof bound cm on-chain, so a key that
  decrypts to another amount is rejected (AES-GCM is not key-committing); the claimed amount must
  equal v; and the mint is checked from a still-existing sender or recipient account (its mint
  field and its PDA seeds). If both accounts are closed, verification refuses (mint unknown).
- **What it reveals:** one note. k_n is an HKDF output of chain_n and cm, so it yields neither
  chain_n nor any other chain_m; the export never contains chain_n or the seed; r_o is fresh per
  note. Tests: `disclosure_reveals_one` (Rust), `restore-disclosure.test.mjs` (key opens no other
  note; tampered key, another note's key, wrong cm, wrong n, wrong amount, wrong program, failed
  transaction, spoofed event, wrong version byte, closed accounts — all refused).
- **Event attribution (pre-existing gap, fixed).** `parseEvents` accepted any `Program data:` line
  starting with "pqcb", whoever wrote it. `programs/pqcb/tests/flow.rs`
  `event_spoof_from_another_program` runs a test-only program (`programs/test-log-spoof`, never
  deployed) that writes a byte-identical pqcb `ChannelOpened(Alice → Bob)` in two successful
  transactions, alone and next to a real pqcb Deposit; the old parser returned the forged event for
  both. `parseEvents(logs, programId)` now keeps a line only while `programId` is the running
  program (tracked from the runtime's `invoke [n]` / `success` / `failed` lines, which programs
  cannot write), stops at `Log truncated`, and `txEvents` drops failed transactions. The SDK test
  `events.test.mjs` parses the recorded LiteSVM logs. All SDK, auditor and CLI readers use it.

## D-047 — Stage 2b rollout: clean break on new mints, same program; format version 2

- **Client-only.** The program never checks a channel payload's length (`open_channel.rs:29-30`,
  `open_auditor_channel.rs:35-39`; `read_buffer` checks kind and completeness only, `util.rs`),
  accepts any note payload length (`transfer.rs`, `payload_len u16`), and requires a 1,216-B viewing
  key (= X-Wing). `programs/pqcb/src` is unchanged, so program `ASzhSQu8Uj2y4jNh8Y1CWWxP4SCeE7U6mYN42QgyAtjv`
  and verifier `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp` stay; nothing is deployed.
- **Clean break.** Stage 2a accounts, channels and mints are not readable by the 2b SDK (no
  dual-format code is kept). New mints are created with the X-Wing auditor key; `configureAccount`
  refuses a mint whose auditor-key hash does not match, so old mints are refused by design. The
  demo already creates a fresh mint per session.
- **Format version.** Channel payloads, auditor payloads and sealed notes start with version
  byte 2; readers reject any other value (`Version` error). Migration hook for mainnet.
- **Demo sessions.** A browser session saved by an older build (no `format: 2` in its saved state)
  is discarded at load and the demo starts at step 0 (`apps/web/src/lib/demo/session.ts`); the demo
  test checks it.
- **Auditor service.** Its public key is derived at runtime from the same auditor seed
  (`PQCB_AUDITOR_SHARES`) by the new WASM, so no environment variable changes; the service and the
  site ship together in one Vercel deployment.
- **Devnet result (v1, live program `ASzh…`, no deploy).** e2e on mint config
  `GsmgEZUQBZsGjrrukPctubyxNfLzb4pFnfuRpFf86wQ1`: apply 17, transfer 19 (including 3 channel-open
  transactions, payload 1,169 B, 2,146 B of transactions), apply 17, withdraw 15; Stage 2a was
  17 / 20 (3 channel-open, payload 1,120 B) / 17 / 15 (`e2e_devnet_v1` vs `e2e_devnet_v1_stage2a`).
  The X-Wing wrap adds 49 B per channel and no transaction; the transfer's one-transaction
  difference follows the proof size (59,324 B vs 61,084 B), which varies per proof.
  All 5 attacks rejected (`attacks_devnet_v1`). `demo restore` on mint config
  `Hvm838UzGfQvPKDs6dCZNFnCEefGQ5fm61as26VKb7hA`: restored wallet's second transfer 16 transactions,
  0 channel-open; the disclosure verified in a fresh `pqcb verify-disclosure` process, and a copy
  with the amount changed was refused (`restore_devnet_v1`). Auditor reconcile ok.

## D-048 — One-click operations with a per-operation session key (Stage 2c, backend)

A user with a wallet approves once and a whole apply, transfer or withdraw completes.
Client-only: `programs/pqcb/src` and the verifier are unchanged, so program
`ASzhSQu8Uj2y4jNh8Y1CWWxP4SCeE7U6mYN42QgyAtjv` and verifier `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp` stay.

- **Security check (before building).** The session key gains no power beyond paying fees and rent:
  - Transfer, Apply and Withdraw do not check the account owner. They require a Verified session whose
    authority is the signer (`verifier/mod.rs:97-109`), whose public values the program rebuilds from
    on-chain state, and which binds the recipient (`transfer.rs:66`, ctx) or the amount and destination
    (`withdraw.rs:71-77`). Spend authority is the STARK (knowledge of sk with H(sk) = K). Any fee payer
    could already submit these; the session key is in the same position as today's keypair payer.
  - Owner-only instructions check `account.owner == signer`: `deposit.rs:26`, `open_channel.rs:23`,
    `open_auditor_channel.rs:29`, `close_account.rs`, `credits.rs`; ConfigureAccount derives the account
    PDA from the owner (`configure_account.rs:33`).
  - Another key's verify session: the verifier refuses Init-ed sessions of another authority for
    WriteStep, Close and Consume (`bench/verifier-cu/streaming/src/processor.rs:469-476`), and pqcb's
    `consume_session` compares the session authority with the signer (`verifier/mod.rs:109`).
  - Another payer's proof buffer: `proof_buffer.rs:47` (write), `util.rs:138` (close; the rent goes
    only to the buffer's payer).
  - Tested in LiteSVM, `programs/pqcb/tests/flow.rs` `session_key_powers`.
  - What a leaked session key can do: spend its own budget, withhold or close its own sessions and
    buffers (the operation then fails), and overwrite its own channel buffer before OpenChannel lands
    (the wallet's OpenChannel signature does not bind the buffer's bytes). It lives in the same client
    process as the seed, so whoever can read it can also read the seed.
- **Session key.** `generateKeyPairSigner()` (@solana/kit 8.6: WebCrypto `crypto.subtle.generateKey`
  Ed25519, extractable = false, `@solana/keys` `generateKeyPair`). One per operation, memory only, never
  stored, never derived from a wallet signature or the seed.
- **Which transactions need the wallet.** Only the funding transfer, and for a first transfer to a new
  recipient, OpenChannel (the owner must sign it). Of open_channel's 3 transactions only the last
  (OpenChannel) needs the owner: CreateAccount + InitProofBuffer and WriteProofChunk need the buffer's
  payer (`proof_buffer.rs:23,43`), which is the session key. OpenChannel names the buffer by address only,
  so the SDK picks the buffer keypair first, builds OpenChannel (fee payer = wallet, rent recipient =
  session key) and puts it in the same wallet request as the funding transfer.
- **One request.** The wallet-standard `solana:signTransaction` feature takes several inputs in one call
  (`signTransaction(...inputs)`, @solana/wallet-standard-features 1.5.0 `signTransaction.d.ts`).
  `walletStandardSigner` makes exactly one such call per request. @solana/react 8.7's
  `useWalletAccountTransactionSigner` signs one transaction per call
  (`SOLANA_ERROR__SIGNER__WALLET_MULTISIGN_UNIMPLEMENTED` for more), so the SDK takes the feature itself.
  Whether a wallet shows one pop-up for a multi-input request is the wallet's UI; the spec does not
  say. Wallet transactions are legacy (every wallet lists it in `supportedTransactionVersions`); the
  session key's own transactions keep the client's format (v1 on devnet). Wallet-paid transactions
  are paid by the wallet, so a wallet that modifies them (priority fee, guard instructions) cannot
  drain the budget.
- **Blockhash lifetime.** A transaction is processed only while its blockhash is among the last 150
  (`MAX_PROCESSING_AGE = MAX_RECENT_BLOCKHASHES / 2`, solana-clock 4.0.0 `lib.rs:150-155`). The
  pre-signed OpenChannel lands after the funding and the channel-buffer transactions (3 on legacy,
  2 on v1), seconds after the approval. If it expires anyway (or the funding does, because the approval took too long), the SDK
  asks the wallet once more and counts it (`walletRequests`); the funding never landed in that case.
  Durable nonces do not help: the nonce value is set from the blockhash at InitializeNonceAccount
  (solana-system-program 4.3.2 `system_instruction.rs:190-191`), so the wallet cannot sign against it in
  the same first request. Pre-signing all ~60 upload transactions with the wallet is rejected for the
  same 150-block limit and because the session key makes it unnecessary.
- **Budget.** `total = lamports_per_signature × (planned + cleanup + 1 sweep + 10 margin) + peak rent +
  rent-exempt minimum of a 0-byte account`. Fee = signatures × lamports_per_signature + prioritization fee
  (solana-fee 4.3.2 `lib.rs:29-56`); the SDK sets no compute-unit price, so the second term is 0.
  lamports_per_signature is read from the cluster (`getFeeForMessage` of the one-signature funding
  message). Planned signatures come from the upload plan (`planVerify`, the D-040 single source of
  verifier costs) computed after proving, before the wallet is asked. Peak rent is the larger of the
  verify session and the channel buffer: OpenChannel closes the buffer (rent back to the session key)
  before the verify session is created. The floor is needed because an account may not go from
  rent-exempt to rent-paying (agave svm-rent-collector 2.2.1 `svm_rent_collector.rs:117-136`, litesvm
  0.18.4 `utils/rent.rs:134-151`); moving to 0 lamports is allowed, which is what the sweep does. The
  margin (50,000 lamports at 5,000 per signature) covers cranks beyond the plan (at most 8) and a
  landed failed transaction. Unit test: a ledger replay over folded, unfolded + 8 cranks, channel and
  failure plans never drops below the floor (`sdk/test/oneclick.test.mjs`).
- **Sweep.** The session key builds a one-transfer message, asks the cluster its fee, and sends balance −
  fee to the wallet, so it ends at 0. Balances are read with `minContextSlot` of its last transaction
  (D-037 lagging nodes).
- **Failure and page close.** Memory only, as the user chose. On any error or `AbortSignal`, the session
  key closes its verify session and channel buffer (if they exist) and sweeps, and the SDK throws
  `OneClickError` with the report. If the page closes mid-operation nothing comes back: the verify session
  can be closed only by its authority (`processor.rs` Close requires the authority signature) and a proof
  buffer only by its payer, so with the key gone the program offers no recovery path (D-031's "never strand
  a buffer" cannot be met here without a program change; not made). **Maximum loss = the budget**, almost
  all of it verify-session rent (localnet legacy: budget 481,852,800 lamports, wallet net cost 481,857,800 with
  the funding fee, `oneclick_localnet.abandoned`).
  A program change that lets the owner reclaim an abandoned session is a design decision for the user.
- **Post-quantum note.** The session key is an ordinary Ed25519 key like every Solana wallet and
  transaction signature today. It adds no new quantum weakness: it holds only the budget, lives for one
  operation, and spend authority stays in the hash-based STARK.
- **API.** `transfer / applyPending / withdraw({ …, oneClick: { wallet, onSession?, signal? } })`;
  `owner` is optional for a one-click transfer (the wallet must be the owner when a channel is opened).
  `walletStandardSigner({ account, feature, chain })`; `keypairWalletStandard(signer)` for tests and
  scripts only. Results carry `oneClick` (wallet requests, budget, funded, spent, refunded, final
  session-key balance, signatures). Keypair-payer flows are unchanged (`verifyAndSubmit` = `planVerify`
  + `runVerify` with the client's payer). The CLI keeps one keypair, which already signs everything;
  `pqcb demo oneclick` exercises the one-click path with a test wallet.
- **Not covered.** ConfigureAccount (owner + KEYS buffer) and an auditor-epoch change
  (OpenAuditorChannel) are not one-click; deposit is one wallet-signed transaction already.
- **Localnet result (legacy 1,232-byte, `oneclick_localnet`).** One wallet request for apply,
  transfer to a new recipient (2 transactions signed in it), transfer to an existing recipient, apply
  of notes and withdraw. Each session key ended at 0 lamports; spend 300,000–350,000 lamports of fees
  per operation against fee budgets of 355,000–405,000; the wallet's net cost per operation was the
  session key's fees plus its own funding (and OpenChannel) fee. Abort after 3 upload transactions:
  session closed, 481,802,800 of 481,852,800 lamports swept back.
- **Devnet result (v1 4,096-byte session-key transactions, live program, no deploy,
  `oneclick_devnet_v1`).** One wallet request per operation (2 transactions signed in it for the
  transfer to a new recipient); every session key ended at 0 lamports. Budget vs spend per operation:
  apply 194,438,900 / 95,000; transfer to a new recipient 188,768,300 / 105,000; transfer to an existing
  recipient 191,220,300 / 90,000; apply of notes 198,970,900 / 95,000; withdraw 177,042,500 / 85,000
  (wallet net cost 90,000–115,000 per operation). Abort: 177,429,500 of 177,454,500 swept back. The five
  attacks were rejected again on the same program (`attacks_devnet_v1`; Stage 2b values kept as
  `attacks_devnet_v1_stage2b`) and the auditor reconcile was OK. The abandoned-page test runs on localnet
  only.

## D-049 — No patching or forking of third-party code; the five Plonky3 patches are a recorded exception (2026-12-21)

- **Decision (user, 2026-12-21).** pqcb never patches or forks third-party code (Plonky3, @solana/kit,
  wallet-standard and so on). Dependencies are used as released. If something would need a patch, the
  work stops and the question goes to the user.
- **Recorded exception.** The five local Plonky3 0.8.0 patches the on-chain verifier is built with stay:
  `p3-util`, `p3-uni-stark`, `p3-keccak`, `p3-matrix`, `p3-challenger` (`bench/verifier-cu/patches/`,
  `[patch.crates-io]` in `bench/verifier-cu/Cargo.toml:15`). They are deployed (verifier
  `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp`) and verified not to change results: unpatched
  crates.io refcheck 5,286 cases / 0 mismatches, SBF differential 186 cases / 0 mismatches (D-038).
  What each does and why: the proof-system docs page, section "Plonky3 modifications", and
  `bench/verifier-cu/patches/README.md`.
- **No new patches.** Upgrading or extending Plonky3 (for example for recursion or proven 128 bits,
  `docs/research/aggregation-proven128-path.md`) waits for upstream releases.
- **Docs fixed with it.** `bench/verifier-cu/patches/README.md` said the deployed program uses the
  unpatched crates; true for the pqcb program, not for the verifier. SIMD-0784 (12,288-byte v1/v2
  transactions, PR #784, opened 2026-12-20, status Idea, not merged, 1.4M CU cap unchanged) noted in
  `docs/research/tx-size-12kb.md` and `docs/research/proof-security-and-aggregation.md`.

## D-050 — Refund address on verify sessions and proof buffers: abandoned one-click rent is recoverable (Stage 2c.1, 2026-12-21)

- **Problem.** With D-048 the verify session and the channel buffer of a one-click operation are owned
  by the session key, which only lives in the page. If the page closed mid-operation the rent (most of
  the budget) was stranded: only the lost key could close them. Localnet before: 481,857,800 lamports
  lost per abandoned operation (`oneclick_localnet.abandoned`, Stage 2c).
- **Decision.** Both accounts record a **refund address**, set once at creation (the funding wallet).
  - Verifier (`bench/verifier-cu/streaming`): session magic `PQCBVS02`; `refund [32]` is the first field
    of Init data and is stored at byte `O_REFUND = 8800` (the unused bytes between the RO array, which
    ends at 8800, and `O_FOLDED` = 8928, so `DATA_OFF` stays 13024; const asserts in `state.rs`).
    Init rejects refund == the session account. Close accounts: `authority or refund (s) | session (w)
    | refund (w)`; Consume accounts: `authority (s) | session (w) | refund (w)`. The refund account must
    equal the stored address (new error `WrongRefund` = 0x560a) and must be writable; all lamports go
    to it. The refund key can only Close: WriteStep and Consume still require the authority, and
    Consume still requires Verified status and the same statement.
  - pqcb: proof-buffer discriminator `pqcbPBF2`, header 81 bytes with `refund` at offset 49.
    InitProofBuffer data gains `refund [32]` (refund != buffer). WriteProofChunk stays payer-only.
    CloseProofBuffer accounts: `payer or refund (s) | buffer (w) | refund (w)`; lamports go only to the
    refund. OpenChannel / OpenAuditorChannel slot 4 is now the buffer refund address (was the payer)
    and the buffer rent goes there. ApplyPendingBalance, Transfer and Withdraw take the session refund
    address as their last account (indices 5, 6, 10); pqcb checks it against the session header
    (`InvalidAccount` otherwise) before the Consume CPI.
  - SDK: one-click passes the wallet as refund for the verify session and the channel buffer;
    `findRecoverable(wallet)` (getProgramAccounts with memcmp on magic and refund offset) and
    `recoverAbandoned({ wallet, exclude? })` (one wallet request, as many legacy transactions as needed,
    fee payer the wallet). CLI: `pqcb recover [<name>] [--keypair <file>] [--dry-run]`. Without
    one-click the refund defaults to the authority / payer, so the non-one-click paths behave as before.
- **Security argument.** The refund key gains exactly one power: destroying an unconsumed session or
  buffer and taking its rent, which it funded. It cannot write proof bytes, step the verifier or
  consume; it cannot make a false statement pass (status and statement checks unchanged). A third key
  can close nothing. No signer can send the lamports anywhere but the recorded refund. A session the
  refund closed cannot be consumed afterwards, in a later transaction or in the same one (data is
  zeroed, so the magic check fails with `BadAccount`; after the transaction the 0-lamport account is
  removed by the runtime). Tests: `bench/verifier-cu/stream-harness/tests/security.rs` (6 new) and
  `programs/pqcb/tests/flow.rs::one_click_refund_recovery`.
- **Deviations from the plan (all keep the security requirements).**
  - `O_REFUND` placed in existing free bytes at 8800 rather than after the header, so `DATA_OFF` and
    every later offset stay unchanged (smaller diff in the verifier).
  - Explicit guards refund != session and refund != buffer added (a refund equal to the account being
    closed would burn the lamports into a zeroed account).
  - ConfigureAccount sends the key-buffer rent to its payer and now requires that payer to be the
    buffer's refund address (`Unauthorized` otherwise).
  - One-click budget: peak rent is now the sum of channel-buffer rent and verify-session rent, because
    closed rent goes to the wallet and no longer funds the next account. `OneClickReport.rentReturned`
    added; `spent = funded - refunded - rentReturned`.
  - Test hook `afterUpload` in the SDK verify options (used by `pqcb demo oneclick` to abandon an
    operation after 3 upload transactions on both clusters; the abandoned test used to run on localnet
    only).
  - The session key's own leftover (unspent fees and the rent-exempt minimum) is still lost with the key;
    recovering it would need the key.
  - Testing: the localnet `test:demo` run (browser demo against a localnet build) was skipped before
    devnet by user decision; the demo UI is unchanged. The demo test ran against a local
    devnet-configured build at the end instead.
- **Rollout.** Blue/green: new verifier and pqcb program IDs and new mints on devnet; the live programs
  (pqcb `ASzhSQu8Uj2y4jNh8Y1CWWxP4SCeE7U6mYN42QgyAtjv`, verifier
  `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp`) are left untouched for rollback.
- **Localnet result (`oneclick_localnet`, 1,232-byte legacy transactions).** Abandoned after 3 upload
  transactions: budget 475,166,200 lamports; wallet down 475,171,200 before recovery;
  `recoverAbandoned` closed 1 account and returned 473,920,320 lamports in 1 wallet request (fee
  5,000); the session key kept 1,205,880; wallet net loss 1,255,880 lamports (was the whole budget).
- **Devnet result (green programs, v1 4,096-byte session-key transactions, `oneclick_devnet_v1`).**
  Deployed verifier `4qSy3tj2S9hNxYEUCva1RUbYyzGnFRVCdP68sG1FJgak` (768,024 B, sha256 `cf6df1be…cd28`)
  and pqcb `7tgfVUjbm9BLAXLUwrm9V9hF74PeDLJMwzwu5G6Un17h` (126,616 B, sha256 `691fbb54…807d`); the
  dumped on-chain bytes match the local builds. One-click: 1 wallet request per operation, every
  session key ended at 0, rent of every closed session and buffer returned to the wallet. Abandoned
  after 3 upload transactions: budget 172,919,925; wallet down 172,924,925 before recovery; recovery
  returned 172,450,325 in 1 wallet request (fee 5,000); session key kept 449,600; wallet net loss
  479,600 lamports. 5 / 5 attacks rejected (`attacks_devnet_v1`); auditor reconcile OK. The Stage 2c
  devnet values (programs ASzh… / 3EML…) are kept as `oneclick_devnet_v1_stage2c` and
  `attacks_devnet_v1_stage2c`.

## D-051 — Stage 2 showcase: ten-step demo, format-3 sessions, one navigation helper in the test (2026-12-21)

- **What.** `/demo` (apps/web) shows the whole Stage 2 design on devnet in ten steps instead of the
  eight scenes of SPEC §6 / D-028: 0 Demo setup, 1 Why post-quantum (merged explainer, simulation),
  2 Account setup (configure, passphrase backup, deposit, one-click Apply), 3 Private transfer
  (one-click, first payment opens the channel), 4 Three views, 5 Apply with a payment mid-upload,
  6 Restore and disclose, 7 Attack lab (five attacks plus "Run all five"), 8 Withdraw and recover,
  9 Cost summary. Steps 2-8 are on-chain; step 9 keeps the projection label. The D-028 locking rules
  are unchanged (each step needs the previous one; only the next action is enabled).
- **Why.** The plan (`showcase-prep.md`) and the user brief ask for the restore, the disclosure, the
  mid-upload race and the abandoned-withdraw recovery to run for real in the page; eight scenes could
  not hold them without overloaded steps. Deep dives are `<details>` collapsed by default.
- **Sessions.** `SESSION_FORMAT` 3 (`apps/web/src/lib/demo/session.ts`). A session saved by an older
  build (other step order, no wallet) is discarded at load and the demo starts at step 0; the demo test
  checks this with a format-2 session.
- **Flaky "revisit step 3" check (root cause).** A step change smooth-scrolls the card to the top
  (D-030); Puppeteer computes the click point once, so a stepper click during that scroll could land
  beside its target. `demo-test.mjs` now navigates only through `goStep(k)`: wait until the page has not
  scrolled for 10 animation frames, click, wait for the heading, wait again. `PQCB_DEMO_REVISIT_LOOPS=n`
  repeats the revisit; `PQCB_DEMO_RAW_CLICKS=1` skips the waits to reproduce the old behaviour.
- **Test modes.** `PQCB_DEMO_TIMED=1` runs only the visitor's required path and prints the wall time;
  `PQCB_DEMO_STOP_AFTER=k` stops after step k. `record-walkthrough.mjs` follows the new order (step 8
  is shown, not run, because it needs a real reload).

## D-052 — Alice's demo wallet, wallet-approval labels, no SDK addition (showcase, 2026-12-21)

- **No wallet picker (user brief, decision 1).** Alice's actions are signed by a demo-generated wallet:
  `keypairWalletStandard(Alice.owner)` from `@pqcb/sdk` over her owner key. The SDK documents that
  helper as "TEST AND SCRIPT USE ONLY"; here it stands in for a browser wallet on devnet test funds, and
  the page says so ("demo wallet … stays in this browser"). It is not labelled "Fallback". Bob, Carol and
  the pool setup are paid by the demo key, as before.
- **Labels (decision 2).** Every action of Alice that a real wallet would approve shows "With a real
  wallet: N approval(s) (T transactions signed)". For one-click operations N and T are
  `OneClickReport.walletRequests` / `walletTransactions` from the SDK result (never hard-coded). For
  configure and deposit (not one-click) the owner signer is wrapped in a counter
  (`countingOwner`, session.ts) that counts each `signTransactions` request; on v1 the SDK's `Sender`
  signs once to simulate and again with a sized compute limit (`sdk/src/tx.ts`), so N is 2 per owner
  transaction on devnet and 1 on localnet (legacy). The label shows the counted value and explains it.
  The cost summary totals the labels. The demo test parses every label.
- **SDK addition dropped (decision 3).** No SDK change was needed: the counts come from the existing
  `OneClickReport` and the wrapper above.
- **Faucet (decision 9).** A run takes two faucet payouts (demo key and Alice's wallet). Faucet code
  defaults and Vercel env are unchanged; the per-IP limit (default 2 per day) must allow two per visitor
  when the limits are set before sharing. "Return SOL" returns both leftovers.

## D-053 — Mid-upload race is held with `beforeSubmit`, and the page says so (showcase, 2026-12-21)

- Step 5 starts Alice's one-click 40,000 transfer to Bob when Bob's Apply reports its first upload, and
  Bob's Apply waits in the SDK `beforeSubmit` hook until that transfer has landed (user brief, decision
  6). Without the hold the overlap depends on timing. The step description says the last transaction
  waits, and that on mainnet arrivals are random. The outcome records pending count before, at the hold
  and after (1 → 2 → 1), the credited amount (only note 1), and a second Apply credits the 40,000.
- Optional mid-upload deposit by Bob (decision 7), off by default; Bob is minted 100,000 test tokens at
  pool setup for it.

## D-054 — Restore backup: passphrase-encrypted seed plus a seed-keyed opening (showcase, 2026-12-21)

*Superseded by D-080 (Stage 4): the opening is stored on-chain encrypted under a seed-derived key; the demo backup is the seed only.*

- `restoreAccount` needs the balance opening (b, r) when the balance is not zero, and r is never on
  chain. The demo keeps two blobs in local storage (`apps/web/src/lib/demo/backup.ts`): the seed under
  the visitor's passphrase (SDK `encryptSeed`, PBKDF2-SHA256 600,000 → AES-256-GCM) and the opening
  under an AES-GCM key from HKDF-SHA256(seed, "pqcb-demo", "pqcb-demo/opening-backup/v1"), refreshed
  after each of Alice's balance changes. No key comes from an Ed25519 signature. A wallet would keep the
  opening in its own encrypted backup; this is a demo storage choice, not a protocol change.
- The wipe removes Alice's account state from the wallet store; restore decrypts with the passphrase,
  calls `restoreAccount` (checks K, viewing-key hash and C) and re-derives the channel to Bob.

## D-055 — Abandoned withdraw paused with `afterUpload`; cancel path shown from measurements (showcase, 2026-12-21)

- Step 8 pauses Alice's one-click withdraw in the SDK `afterUpload` hook after 3 uploads, then the
  visitor reloads the page for real (decision 8). After the reload `findRecoverable(wallet)` lists the
  stranded session/buffer rent and `recoverAbandoned` returns it (D-050); then a real one-click
  withdraw of 10,000 runs.
- The cancel (abort) path is not run live, to keep the run under 10 minutes; the collapsed deep dive
  shows `oneclick_devnet_v1.abort` from bench/results.json.
- The transfer amount cap in step 3 is 800,000: the tooFast attack withdraws the pool's remaining rate
  limit plus one (`sdk/src/attacks.ts`; the demo pool has `rateLimitBps: 500`, 5%), so Alice must keep
  more than that after the transfers.

## D-056 — Proof security stays at 128 bits conjectured / 75 proven; proven 128 is deferred (2026-12-21)

- **Context.** The deployed parameters are a BabyBear degree-5 extension field, log_blowup 7
  (blowup 128), 16 FRI queries, 20 bits of query proof-of-work and 8 bits each at the
  batch-combination, FRI-commit and out-of-domain steps (`bench/results.json` `security`,
  config `keccak256-b128-g20-a8-c0-f5-p8.8.8`). Plonky3 0.8.0's calculator rates every circuit at
  128 bits conjectured and 75 proven (`circuits/tests/security.rs`, D-038).
  `docs/research/proof-security-and-aggregation.md` §4 describes the proven-128 option: the same
  field, 34 queries instead of 16 and a little more grinding, confirmed at 128 proven by Plonky3's
  calculator and by `soundcalc` (per that doc). Proofs grow from 55–65 KB (`e2e_devnet_v1`) to
  114 / 121 / 104 KB (transfer / apply / withdraw); transactions at 4 KB grow from 17 / 17 / 15 to
  about 29–31 / 31–33 / 27–28; compute per proof from 5.7–7.3M CU to about 12–14M CU, so about
  3–4 confidential transfers fit in a block instead of about 7: all estimate (research doc, §4).
  The proven-128 option in `bench/results.json` is `proven128_tier_offchain` (degree-8 field,
  32 queries, 125,109–147,870 B proofs), which supports the same conclusion: proofs roughly double.
- **Decision (user, 2026-12-21).** Keep 128 bits conjectured / 75 proven with the parameters above.
  Proven 128 is deferred.
- **Reason.** Without aggregation, proven 128 nearly doubles the transactions per operation and
  halves the transfers per block (research doc §4 and §7). Aggregation, which would make it
  affordable, is itself deferred (D-057).
- **Consequences.** The docs keep the wording "128 bits conjectured / 75 proven". The CI gate stays
  "conjectured ≥ 128". Proven 128 is listed under "What we are waiting for" in `docs/ROADMAP.md` and
  on the docs roadmap page. No circuit, verifier or SDK change.

## D-057 — Proof aggregation is deferred until upstream Plonky3 recursion supports what pqcb needs (2026-12-21)

- **Context.** Aggregation (an aggregator combines many users' finished proofs into one proof that
  Solana checks) is the only option found that cuts both transactions per transfer and transfers per
  block: the combined proof is about 283 KB whatever the batch size, and at a batch of 64 a
  transfer costs about 1.2 transactions at 4 KB (both estimate (research doc))
  (`docs/research/proof-security-and-aggregation.md` §5,
  `docs/research/aggregation-proven128-path.md` §1). It would be built on Plonky3-recursion, the only
  tool that can combine this kind of proof.
- **Decision (user, 2026-12-21).** Aggregation is deferred until upstream Plonky3 recursion supports
  what pqcb needs. pqcb waits for these seven upstream items (`aggregation-proven128-path.md` §3):
  1. combining private (zero-knowledge) proofs on our field (today the build fails; hiding fixes
     are open upstream, PR #484);
  2. accepting the extra grinding steps proven 128 needs (today rejected in code, capping the
     result at 115 proven, estimate (research doc, §3));
  3. a wider internal hash output (the 8-element output caps it at 123 proven, estimate
     (research doc, §3));
  4. support for our field, BabyBear degree 5 (today only KoalaBear degree 5);
  5. a security calculator for combined proofs;
  6. final releases (it depends on Plonky3 0.9.0-rc.2; the latest stable Plonky3 is 0.8.0);
  7. an audit (its README advises against production use).
- **Solana.** Aggregation needs nothing new from Solana: it works with today's 4 KB transactions.
  12 KB transactions (SIMD-0784) and the other listed Solana changes only reduce the transaction
  count further (`aggregation-proven128-path.md` §4).
- **Reason.** Every item above is upstream work; D-049 / D-058 rule out patching or forking
  Plonky3 to get there.
- **Consequences.** No aggregation code is written. `docs/ROADMAP.md` and the docs roadmap page list
  these items under "What we are waiting for". The direct path stays the only path.

## D-058 — No patching or forking of third-party code from now on (confirms D-049, 2026-12-21)

- **Context.** D-049 recorded the rule and the exception on the same day; the user confirmed it
  again when deferring proven 128 and aggregation (D-056, D-057).
- **Decision (user, 2026-12-21).** pqcb does not patch or fork Plonky3 or any other library. The
  five existing local Plonky3 0.8.0 patches (`p3-util`, `p3-uni-stark`, `p3-keccak`, `p3-matrix`,
  `p3-challenger` in `bench/verifier-cu/patches/`, documented in its README and on the docs page
  Proof system) stay as the recorded exception. No new patches. Upgrades wait for upstream releases.
- **Reason.** User decision, as recorded in D-049.
- **Consequences.** Same as D-049. Any change that would need a patch stops and goes to the user.
  This is also why aggregation waits for upstream (D-057).

## D-059 — Stage 3 is not decided; whatever it becomes stays in our own code (2026-12-21)

- **Context.** `docs/ROADMAP.md` listed a Stage 3 ("smaller proofs") with a schedule, including one
  item that needs a modified Plonky3.
- **Decision (user, 2026-12-21).** Stage 3 is not decided. Whatever it becomes is limited to pqcb's
  own code: no third-party changes (D-058).
- **Consequences.** `docs/ROADMAP.md` records only this decision for Stage 3 and links the
  research docs; it lists no candidates. The docs site carries no Stage 3 content.

## D-060 — Transaction-size projections at 12,288 bytes (SIMD-0784) instead of 8,192 (SIMD-0742) (2026-12-21)

- **Context.** SPEC.md:195 and :253 specify an 8 KB (SIMD-0742) projection column. SIMD-0742 is a
  draft with no feature gate (`docs/research/aggregation-proven128-path.md` §4). SIMD-0784
  ("Increase TxV1/TxV2 Size Limit to 12288 Bytes", PR #784 in solana-improvement-documents) was
  opened on 2026-12-20, is open and not merged, has status Idea, and keeps the 1,400,000 CU
  per-transaction cap.
- **Decision (user, 2026-12-21).** The docs and the docs site project transaction-size comparisons at
  12,288 bytes (SIMD-0784, labelled an open proposal) instead of 8,192 bytes.
- **Deviation from SPEC.** SPEC.md:195 and :253 (SPEC is not edited; this entry records it). Already
  in the docs site's cost tables (`apps/docs/src/components/measured.tsx`) and in the docs; 8 KB stays
  only in historical measurements (the LiteSVM runs of D-039 / D-040).
- **Open follow-up.** apps/web still shows the 8,192-byte projection (`apps/web/src/app/page.tsx`
  landing page, `apps/web/src/components/demo/scenes/cost.tsx`, `apps/web/src/lib/results.ts`). That
  is a separate code change, not part of this docs entry.

## D-061 — The SDK asks each signer once per transaction: simulate unsigned, sign after (Stage 3a, 2026-12-22)

- **Context.** For v1 transactions `Sender.send` signed twice: once at the maximum compute limit to
  simulate, and again with a limit sized from the simulation (`sdk/src/tx.ts` before this change,
  lines 245 and 265). The simulation ran with `sigVerify: false`, so the first signature was never
  needed. A wallet behind the owner signer therefore showed 2 approvals per owner transaction on
  devnet (D-052): configure 4, deposit 2 (`demo_browser_devnet_showcase.wallet_approvals`).
- **Decision (user, Stage 3a scope).** `Sender.send` simulates the unsigned transaction
  (`@solana/kit` 8.6.0 `compileTransaction` + `getBase64EncodedWireTransaction`; every required
  signature slot is encoded as 64 zero bytes, so the wire length is the signed length) and signs once,
  after the simulation passed: v1 non-heavy with the sized limit, heavy and legacy with the fixed one.
  A transaction whose simulation fails is not signed, except with `landFailures`, which signs it once
  and sends it so the rejection lands with a signature (attack lab). BlockhashNotFound retries no
  longer re-sign. `measure` and `room` compile without signing.
- **Evidence.** `sdk/test/sign-once.test.mjs` (8 tests): one request per signer for v1, legacy and
  heavy transactions; the simulated transaction carries no signature and has the signed length; the
  signed v1 transaction carries the sized limit; BlockhashNotFound retries do not sign; a failed
  simulation is never signed; `landFailures` signs once and returns the signature. The attack lab
  (`pnpm pqcb demo attacks`, 5 / 5) is the regression check for `landFailures`.
- **Consequences.** Deposit is 1 approval; configure is 1 with D-063. `WriteResult.ownerTransactions`
  (deposit) and the configure result's `ownerTransactions` report the owner-signed transactions; the
  demo's approval note is built from them (`apps/web/src/components/demo/wallet-ui.tsx`
  `notOneClickNote`), and the "signs each one twice" text is removed. Sessions saved before Stage 3a
  have no `ownerTransactions`; their labels show the counted approvals without the note. No program
  change.

## D-062 — Uploads carry their first chunk in the create transaction (Stage 3a, 2026-12-22)

- **Context.** `Sender.upload` sent create + InitProofBuffer, then one WriteProofChunk per chunk.
  The 1,169-byte channel payload therefore took 2 upload transactions plus OpenChannel: 3 channel
  transactions for a first payment (`oneclick_devnet_v1_stage2c.operations[1].channel_tx_count`).
  Configure's two uploads (X-Wing key, 1,216 B; auditor channel payload) took 2 each.
- **Decision (user, Stage 3a scope).** The first transaction also carries a WriteProofChunk of as
  many bytes as fit (`Sender.uploadHead`, measured with `Sender.room`): all of a small payload on v1,
  part of it on legacy, none if nothing fits (then the old shape). The rest goes in chunk writes as
  before. `Sender.uploadTxCount(len, head, chunk)` gives the count; the one-click budget uses it
  (`client.ts`, the channel's `signatures`). OpenChannel itself stays a separate, wallet-signed
  transaction pre-signed in the funding request, so the D-048 one-click flow is unchanged.
- **Why the program accepts it.** `proof_buffer.rs` `init` stores the header with `written_len = 0`;
  `write` loads that header in the same transaction (instructions see earlier instructions' account
  writes), checks the payer and the bounds, and copies the bytes. No program change.
- **Evidence.** LiteSVM `folded_uploads_and_configure` (`programs/pqcb/tests/flow.rs`): the X-Wing
  key upload is one transaction of 1,621 B (1,656 CU), the auditor payload 1,525 B, the channel
  payload 1,574 B, all within 4,096 B and over the 1,232 B legacy limit; a write signed by a key other
  than the buffer's payer fails with Unauthorized and creates nothing; OpenChannel then reads the
  buffer and closes it. `sdk/test/upload.test.mjs` (6 tests): the 1,169-byte payload is one v1
  transaction; on legacy the first transaction stays within 1,232 B and the count follows
  `uploadTxCount`; every byte is written exactly once; the stale-view retry and close-on-failure
  paths still hold.
- **Consequences.** v1: channel open 3 → 2 transactions; each configure upload 2 → 1. Legacy
  uploads also lose one write when the first chunk is large enough. Devnet counts: D-066.

## D-063 — ConfigureAccount and OpenAuditorChannel in one transaction (Stage 3a, 2026-12-22)

- **Context.** `configureAccount` sent keys upload, ConfigureAccount, auditor upload,
  OpenAuditorChannel: two owner-signed transactions. Decision O4 of the Stage 3 brief made the fold
  conditional on a LiteSVM test.
- **Decision.** Both buffers are uploaded first, then `[ConfigureAccount, OpenAuditorChannel]` go in
  one transaction when it fits `maxTxBytes` (the SDK measures it; otherwise two, as before). The
  auditor payload depends only on the account address and the epoch, not on the configure
  transaction.
- **Evidence.** LiteSVM `folded_uploads_and_configure`: the folded transaction is 509 B and
  13,694 CU, so it also fits a legacy transaction; OpenAuditorChannel reads the account that
  ConfigureAccount created earlier in the same transaction (`open_auditor_channel.rs:27-30`), and the
  account ends with the owner, A = H(k_a), the epoch and the viewing-key hash; both buffers are
  closed. Negative cases fail atomically and leave no account: the wrong epoch (EpochMismatch) and
  OpenAuditorChannel signed by a key other than the owner (Unauthorized). No program change.
- **Consequences.** Configure is 1 owner approval and, on v1, 3 transactions (keys upload, auditor
  upload, configure + auditor channel) instead of 6. The result's `signatures` order changes (both
  uploads, then the folded transaction).

## D-064 — Planner: exhaustive landing-order search and queries-per-fold choice in the SDK (Stage 3a, 2026-12-22)

- **Context.** The exhaustive order search and the qpf choice existed only in the
  `exp/stage3-measure` Rust harness (`stream-harness/src/lib.rs` `plan_exhaustive`; qpf as an
  [E-sim]). The Init+tail planner is not in 3a: it moves to 3b with the program change that allows a
  second short chunk (Stage 3 brief, decision 4).
- **Decision (user, Stage 3a scope).** `planExhaustive` (`sdk/src/stream.ts`) runs the heuristic
  `plan`, and when that plan needs cranks or there is none and the grid has at most 8 body chunks
  (`PERM_MAX`), tries every landing order (Heap's algorithm); with a capped last chunk the short chunk
  stays last at every body position. `planVerify` computes today's plan (heuristic, QPF 6) as the
  baseline and replaces it only with a plan of strictly fewer transactions from `planExhaustive` at
  qpf 6, 4, 8 or 16 (`QPF_CHOICES`). `client.planUpload` returns a plan without sending anything
  (`baseline: true` gives the pre-3a plan). `WriteResult.verify.qpf` records the value used.
- **Why these qpf values.** The verifier accepts any qpf with ceil(16 / qpf) ≤ 8
  (`streaming/src/processor.rs` Init) and schedules by static bounds, so a fold unit must not cost
  more than its bound. LiteSVM, devnet verifier build (SBPF v3), 3 proofs per kind, each unit alone
  with the CU cap raised (measurement only): at qpf 4, 8 and 16 every fold unit used at most 92.9 % of
  its bound (transfer), 90.3 % (apply), 87.7 % (withdraw), the same ratios as at today's 6; heap peak
  at most 18,336 B (`bench/results.json` `stage3a.qpf_units`). Other values
  were not measured and are not offered.
- **Evidence.** Fixture parity (`sdk/test/stream.test.mjs`, from `plan_fixture.rs`): the TS search
  returns the same crank count, order and short position as an independent Rust search on 15 grids
  with at most 8 body chunks (the heuristic needed 1-2 cranks on 11 of them and found no plan on 4;
  the search removed one crank on 6), and the TS scheduler equals the Rust one at qpf 2, 4, 8 and 16. SDK planner on 15
  real proofs (5 per kind, stream harness `dumpproofs`), including the pqcb instruction's size
  (`bench/results.json` `stage3a.planner`): at 4,096 B nothing changes (16-17 / 17 / 15; every 4 KB
  grid has more than 8 body chunks, and no other qpf saves a transaction); at 12,288 B the baseline is
  8-9 / 9 / 8 and the new plan 8-9 / 9 / 7 (transfer −1 on 2 of 5 proofs from the order search,
  withdraw −1 on 5 of 5 from qpf 8). All 30 plans then ran on LiteSVM under real limits exactly as
  planned (stream harness `runplans`; the pqcb instruction itself is not sent there, its room is the
  1,330,000 final-step budget): every session Verified, max 1,266,633 CU, no transaction over the
  limit.
- **Consequences.** No devnet change today (4 KB). The SDK's 12 KB counts include the pqcb
  instruction, so they are one higher than the harness counts without it in `stage3_measure`
  (7-8 / 8 / 7). Planning time stays under 15 ms per proof in Node.

## D-065 — SIMD-0784 status: closed unmerged, continued as a discussion; apps/web projections at 12 KB (Stage 3a, 2026-12-22)

- **Context.** D-060 labelled SIMD-0784 "an open proposal". PR #784 in
  solana-improvement-documents was closed without merging on 2026-12-22 (GitHub API, read
  2026-12-22: `state: closed`, `merged: false`, `closed_at: 2026-12-22T00:55:07Z`); its author
  continued it as Discussion #787 ("SIMD-0784: Increase TxV1/TxV2 Transaction Size Limit to 12,288
  Bytes for Multi-Signer ML-DSA-44", page title read 2026-12-22). apps/web still projected at
  8,192 bytes (D-060 open follow-up).
- **Decision (user, 2026-12-22).** Keep the 12 KB comparisons everywhere. Every "open proposal"
  wording now says the PR was closed unmerged and continued as Discussion #787, and that 12 KB
  transactions are not active on Solana (README, ROADMAP, implementation design, docs site status,
  costs-and-limits, roadmap and known-limitations pages, `measured.tsx`, three research notes).
  apps/web projects at 12,288 bytes with the same formula as the docs site, on the proof bytes in
  `bench/results.json` (`TX_SIZE.simd0784` in `apps/web/src/lib/results.ts`; landing page; demo cost
  table).
- **Consequences.** D-060's follow-up is closed. SPEC.md:195 and :253 still say 8 KB; SPEC is not
  edited (D-060 records the deviation). 8 KB stays only in historical measurements (D-039, D-040).

## D-066 — Stage 3a devnet record; localnet `test:demo` cut short (Stage 3a, 2026-12-22)

- **Context.** Stage 3a (D-061 to D-064) changes the client only; production programs pqcb `7tgf…Un17h`
  and verifier `4qSy…FJgak` are unchanged and were not redeployed.
- **Measured on devnet (production IDs, v1 transactions).** `pnpm pqcb demo oneclick`
  (`oneclick_devnet_v1_stage3a`, against `oneclick_devnet_v1_stage2c`): first payment to a new
  recipient 18 transactions (was 19; channel open 2, was 3), repeat payment 16 (16), apply 17 (17),
  apply of notes 17 (17), withdraw 15 (15); one wallet request per operation (2 transactions signed on
  a first payment: funding and `OpenChannel`). Configure 3 transactions and 1 owner approval for each
  of Alice and Bob; deposit 1 transaction, 1 approval. Abandoned withdraw: 174,924,900 lamports
  recovered with 1 wallet request, net loss 479,600. Reconcile OK. `pnpm pqcb demo attacks`
  (`attacks_devnet_v1_stage3a`): 5 / 5 rejected with the expected errors. `test:demo` against a local
  build of the devnet site and a local service with the production IDs (`demo_browser_devnet_stage3a`):
  180 / 0 on the first run, no rerun; Alice's approvals 9 (configure 1, deposit 1, every one-click
  operation 1, recover 1), was 13 (`demo_browser_devnet_showcase`); full run 6.50 min, timed run 5.60
  min, 11,702,525 lamports per full run.
- **Records.** The CLI writes `oneclick_devnet_v1` and `attacks_devnet_v1`; the round moved the new
  values to `*_stage3a` and restored the earlier ones, so `bench/results.json` only gains keys
  (`stage3a`, `oneclick_devnet_v1_stage3a`, `attacks_devnet_v1_stage3a`,
  `demo_browser_devnet_stage3a`). The what-is page cites `demo_browser_devnet_stage3a`.
- **Deviation (coordinator, 2026-12-22).** The localnet `test:demo` of the full suite was stopped
  after 129 / 0 checks (through the attack lab, after the configure and deposit checks that Stage 3a
  changes) because the devnet `test:demo` covers the same steps; every other suite part ran in full.

## D-067 — P3: degree-4 Poseidon2 constraints with S-box auxiliary columns (Stage 3b.1, 2026-12-22)

- **Change (supersedes the degree and widths in D-005).** `circuits/src/machine.rs` commits one
  auxiliary column per Poseidon2 lane (16, after the range accumulators). One constraint per lane
  pins every aux cell on every row: `y_0 - (full + part) * (s_0 + rc_0)^3 = 0` and
  `y_i - full * (s_i + rc_i)^3 = 0` for `i >= 1` (`full`, `part` = the periodic 0/1 round
  selectors). So `y = x^3` where the transition applies the S-box and `y = 0` on every other cell.
  The S-box output `x^7` is written `y^2 * x`, so the round constraints have degree 1 + 3 = 4 and
  the AIR's maximum constraint degree is 4 (was 8). Quotient: 1 << (log2_ceil(4 + 1 - 1) + 1) = 8
  chunks (was 16). Widths: transfer 95 × 512, apply 95 × 1024, withdraw 71 × 256 (each +16).
  Same statement; the proof format changes (new opened-value and quotient shapes).
- **Why.** Smaller proofs and cheaper verification (`stage3-measure.md` P3; measured here in
  `bench/results.json` `stage3b."3b.1"`). Built from the `deg4` spike (`exp/stage3-measure`), with
  one hardening: the spike's `sel * (y - x^3)` left the aux cells of unused rows and lanes free; the
  form above pins them to 0 at the same degree and constraint count. No feature flag remains; the
  degree-7 path is removed.
- **Carried through.** Streaming verifier `LOG_QUOTIENT_CHUNKS` 3 → 2 (`units.rs`, checked against
  the symbolic derivation by `tests/logq.rs`); `processor.rs` COSTS refit by the existing rule
  (trace-batch unit R1 exceeded its old bound for all three kinds; logs `bench/stage3b/3b.1/`), so
  `sdk/src/verifier-params.ts` and `sdk/test/fixtures/stream-plan.json` are regenerated; the
  checked-in WASM prover (`sdk/wasm/*/pqcb_prover_bg.wasm`) is rebuilt. The SDK stall test now
  takes its budget from COSTS (it hard-coded the old apply C bound).
- **Not changed here.** FRI/security parameters (128 conjectured / 75 proven per kind, unchanged).
  The vk hash is `keccak("pqcb/vk/v1/{kind}/{label}")` with a parameters-only label, so P3 does
  not change it; adding the AIR revision to the label is step 3b.2.
- **Open (step 3b.4).** The SBF build warns that `Machine::eval`'s frame is 5,440 bytes (4,096 limit;
  4,800 before P3 per `stage3-measure.md`).

## D-068 — Proof parameters per kind: blowup 256 / 14 queries, withdraw final polynomial 64, salt 5, vk label v2 (Stage 3b.2, 2026-12-22)

- **Parameters (supersede D-038's blowup and query count and D-039's single final polynomial).**
  `circuits/src/params.rs` drops the single `DEFAULT_PARAMS` for `params_for(kind)`:
  - all kinds (P4): blowup 256 (log 8, was 128), 14 queries (ceil((128 - 20) / 8), was 16);
    20 query-PoW bits, 8 PoW bits at the batch, commit and out-of-domain sites, arity 8, cap 0,
    Keccak-256, degree-5 challenge field, all unchanged;
  - transfer and apply: final FRI polynomial 32 (log 5, unchanged);
  - withdraw (Q3): final FRI polynomial 64 (log 6). Withdraw's LDE is 2^12, so with arity 8 FRI
    stops after one fold round instead of two. Transfer and apply keep log 5 (log 6 makes their
    proofs bigger, `stage3-measure.md` Q3).
  Plonky3 0.8.0's calculator (`circuits/tests/security.rs`, each kind at its own parameters):
  128 conjectured, 75 proven for transfer, apply and withdraw. The test now also fails below
  75 proven.
- **Salt.** `config::SALT_ELEMS` 4 → 5 BabyBear elements per Merkle-leaf salt (155 bits, was
  about 124). The streaming verifier and the v0 measurement program take the constant from
  `pqcb-circuits`; nothing else pins it.
- **Per kind everywhere.** The prover (`prove_kind` call sites, WASM `pqcb-prover`), the native
  verifier (`verify_kind` callers), the streaming verifier (`processor.rs` `cfg_for`, and the query
  count `nq_of(kind)` used by Init, the scheduler and the F units), the v0 measurement program, the
  SDK planner (`stream.ts` `numQueries(kind)`) and the generated `sdk/src/verifier-params.ts`
  (now `NUM_QUERIES` per kind, `PROOF_PARAMS`, `VK`) all pick parameters by proof kind. Today every
  kind has 14 queries; only the final polynomial differs.
- **vk label v2 (replaces D-015's `pqcb/vk/v1/{kind}/{params label}`).** `vk_hash(kind) =
  keccak256("pqcb/vk/v2/{kind}/{vk_label(kind)}")` with
  `vk_label = {params label}-q{queries}-t{target bits}-s{salt elems}-z{random codewords}-e{challenge degree}-air{AIR_REVISION}`,
  e.g. transfer `keccak256-b256-g20-a8-c0-f5-p8.8.8-q14-t128-s5-z5-e5-air2`. `AIR_REVISION` = 2
  (1 = degree-8 Poseidon2 up to stage 3a, 2 = P3, D-067); bump it on any constraint or column
  change. The old label missed the AIR, the salt, and the query target. The formula lives once in
  Rust (`params::vk_label_of` / `vk_hash_of`); the WASM core exports `vkLabel(kind)` / `vkHash(kind)`
  (replacing `proofConfig()`), `createMint` stores `core.vkHash(k)`, and the generated
  `verifier-params.ts` carries the same hashes. Tests: `circuits/tests/vk.rs` (AIR revision 1 vs 2,
  salt 4 vs 5, withdraw vs transfer parameters, every parameter field, the v1 hash all give
  different hashes; Keccak is legacy Keccak-256), `streaming/tests/vk_agree.rs` (the on-chain
  verifier's FRI parameters, random codewords and challenge degree are the label's inputs), and
  `sdk/test/core.test.mjs` (WASM vk = generated constants = keccak of the preimage). The program
  stores `MintConfig.vk_hash` as given at mint creation (SPEC, Accounts); the verifier does not read
  it.
- **COSTS.** Unchanged from D-067's refit: no unit's 5-proof maximum exceeded its bound under the new
  parameters (`bench/stage3b/3b.2/units-*.json`). Withdraw T, Z, C and F2 are within 6 % of their
  bounds; the 3b.5 refit over more proofs covers them.
- **Measured** (`bench/results.json` `stage3b."3b.2"`, LiteSVM): proof bytes (10 per kind, mean)
  50,084 / 53,316 / 42,348; transactions at 4 KB (planned max grid) 14 / 14-15 / 12; browser prove
  time (headless Chrome, M4) adds +1,061 / +1,965 / +395 ms vs 3b.1 and +678 / +1,063 / +273 ms vs
  main (medians), inside the 2 s rule with 35 ms to spare on apply.
- **Breaks.** Every proof and vk hash changes; old proofs fail the new verifier (new parameters
  and salt shapes). Shipped only with the new verifier and pqcb IDs (3b.5).

## D-069 — C2 hand-written proof decoders (sections, Head, TOut) and C1 AIR built once per step (Stage 3b.3, 2026-12-22)

- **C2 (verifier binary only; proof format unchanged).** The streaming verifier decodes the head
  section, the rows, the input-batch proofs, the commit-phase siblings and proofs, and the `TOut`
  carry-over in the session account with hand-written decoders (`bench/verifier-cu/streaming/src/wire.rs`)
  instead of postcard + serde. They read the postcard 1.2.0 layout directly: varints as
  `try_take_varint_u64` (at most 10 bytes, 10th byte <= 1; non-minimal encodings are accepted
  because postcard accepts them), `Option` tags 0/1 only, field elements as 4 raw Montgomery
  bytes rejected unless `< P`, Merkle caps rejected unless their length is a power of two, and
  the `OpenedValues` preprocessed-shape checks. Trailing bytes: sections must end exactly at the
  table boundary (as before); `TOut` ignores bytes after the value (as `postcard::from_bytes` did).
  Every read is bounds-checked, nothing indexes attacker bytes directly, no input can reach a
  panic, and a `Vec` length the remaining bytes cannot hold is rejected before allocating. The
  tail section and the client-side `compute_offsets` keep the generic decoders, which also stay
  as `sections::reference`. Built from the `c2` spike (`exp/stage3-measure` 7ab5e77), extended to
  Head and TOut (the former 3c item), with no feature flag.
- **One `unsafe`.** `wire::from_monty` turns a checked `m < P` into a `Val` by `transmute`:
  `MontyField31` is `#[repr(transparent)]` over its u32 Montgomery value (p3-monty-31 0.8.0
  monty_31.rs:34-44) and its own `Deserialize` stores the same value after the same check, but
  its `new_monty` is `pub(crate)`. The safe route (`Val::new(m)` times 2^-32) costs a 64-bit
  modulo per element on SBF. Compile-time size assertions and the test `monty_values_match_serde`
  pin it. No third-party code is patched.
- **Parse differential** (`streaming/tests/c2_parse.rs`, 2 real proofs per kind with the D-068
  parameters, plus the TOut blobs T and Z write for them): hand vs generic decoder give the same
  rejection or the same value on the honest bytes, every truncation, a mutation at every byte,
  extensions, overlong / 11-byte / 10th-byte / 0 / ±1 / 2^32 / u64::MAX varints at every varint,
  every Option tag value, P - 1 / P / P + 1 / u32::MAX at every field element, and 10 preprocessed
  opening shapes: 839,489 cases (head 105,921; rows 204,560; iprf 287,612; sib 55,071; cprf
  99,405; tout 86,920), 0 mismatches. Mutation probes (varint 10th-byte rule, `< P`, Option tag,
  `nb` check, power-of-two cap, each preprocessed check) each make the test fail.
- **C1 leftover.** The session kind's AIR (`Machine::new`, built in T, Z and C) is now built at
  most once per WriteStep (`processor::KindAir`, cached like the config) and shared by the units of
  that step. It cannot be shared across transactions without storing it, so it saves one build per
  transaction that runs two of T, Z, C. In every planned flow T and Z share a transaction, so it
  saves one build per proof: −27.9k / −31.8k / −38.2k CU per proof (withdraw / transfer / apply,
  planned 4 KB flows). The AIR is a pure function of the kind and units only borrow it.
- **Measured** (`bench/results.json` `stage3b."3b.3"`, LiteSVM, the same proofs as 3b.2): units-alone
  CU per proof −13.5 % to −14.9 %; planned 4 KB flows transfer 5.27-5.29M → 4.52-4.54M, apply
  5.95-6.04M → 5.13-5.20M, withdraw 4.45-4.47M → 3.77-3.79M; transactions at 4 KB unchanged
  (14 / 14-15 / 12). COSTS bounds are unchanged (static; the 3b.5 refit can lower them).
- **SBF stack.** The decoders add no function over the 4,096-byte frame; the four warnings are
  the ones 3b.1 and 3b.2 reported (`Machine::eval` 5,440 B and three `p3_poseidon1` / `p3_baby_bear`
  functions), left for 3b.4.

## D-070 — `Machine::eval` split into five heap-backed section functions (SBF stack frame; Stage 3b.4, 2026-12-22)

- **Problem.** The SBF builds (v0 and v3, platform tools v1.54) warned that
  `pqcb_circuits::machine::Machine::eval` uses a 5,440-byte frame against the 4,096-byte limit.
  On SBPF v3 locals sit upward from `r10 - 4096`, so an oversized frame reads and writes the
  next frame with no fault (`.localenv/reports/verifier-stack-check.md`). The flagged instance was
  the `SymbolicAirBuilder` one (called from `get_log_num_quotient_chunks_for_domain` and
  `get_constraint_layout` via `prove_kind` / `verify_kind`); it was not linked into the verifier
  `.so`, whose only `Machine::eval` (the verifier-folder instance, called from
  `processor::run_unit`) had no load above `r10` before the change either. In the rlib the
  flagged instance had 207 loads above `r10`, up to `r10 + 1312` (1,312 + 32 = 5,440 - 4,096).
- **Decision.** Pure refactor in our own code (`circuits/src/machine.rs`): `eval` reads the
  window once and calls `eval_rounds`, `eval_first_row`, `eval_boundaries`, `eval_registers`
  and `eval_ranges` (each `#[inline(never)]`) in the old section order. Every 16-element state
  (`full`, `part`, `input_expr`'s result) is a `Box<[Expr; 16]>` built from a `Vec` without a
  stack copy (`boxed_state`). No constraint, degree or order changed; no third-party code
  touched.
- **Evidence.** (1) The symbolic constraints of all three AIRs, printed with `{:?}` before and
  after, are byte-identical (158 / 166 / 126 constraints; sha256 of the dumps transfer
  `2f2f075d…`, apply `5e66bf82…`, withdraw `cd4fcc74…`). (2) The SBF builds no longer warn about
  any `pqcb_circuits` function. (3) In the rlib, all 23 `Machine` functions (`new`, `generate`, 3 instances each of
  `eval`, the 5 sections and `input_expr`) have 0 loads above `r10`; the only accesses above it are
  outgoing-argument stores (at most `r10 + 48`). (4) Circuit tests, native differential (5,187
  cases, 0 mismatches), SBF v3 differential (180 cases, 0 mismatches), LiteSVM security 14/14,
  `full_flow_and_attack_lab` pass.
- **Third-party frames.** `p3_poseidon1::utils::compute_optimized_constants` (17,024 B),
  `Poseidon1Constants::to_optimized` (9,088 B) and `p3_baby_bear::default_babybear_poseidon1_24`
  (8,128 B) still warn when their crates compile, but none of them, and no `poseidon1` symbol at
  all, is in the linked verifier `.so` (checked on the unstripped build, whose `.text` is
  byte-identical to the deployable stripped `.so`). Nothing calls them on the verifier path, so
  no workaround is needed.
- The checked-in prover WASM is not rebuilt: the constraints and therefore the proofs are
  unchanged.

## D-071 — InitTail: a tail chunk that lands in Init's transaction, next to the short chunk (Stage 3b.4, 2026-12-22)

- **Context.** Init+tail (D-064 moved it to 3b) lands the proof's tail section in the first
  transaction, `[create, Init(chunk 0), WriteStep(tail)]`, so unit T can start there. On the old
  grid the tail had to be the grid's one short chunk, so a proof had a grid only when the uniform
  remainder happened to cover the tail section and fit (the spike found none for some proofs:
  `proofs_without_grid`), and the final transaction lost its short chunk for the pqcb instruction.
- **Decision.** New verifier instruction `InitTail` (tag 4): Init's data with `tail_len u32` after
  `short_idx`. The grid (`streaming/src/state.rs` `Grid`, header field `tail_len` at offset 204,
  formerly reserved) is chunk 0, the body (chunks of `chunk_size` with one short chunk, the
  remainder, at `short_idx`; SHORT_LAST = the last body chunk), then the tail chunk
  `[proof_len - tail_len, proof_len)` at the last index. Checks: `tail_len > 0`, at least one body
  chunk (`first_len < proof_len - tail_len`), `short_idx` names a body chunk (never the tail).
  The tail chunk follows every existing chunk rule (exact bounds, write-once, authority, Open
  session). Plain `Init` is unchanged (tail 0), so existing clients and sessions behave as before.
  The proof format, the units, COSTS and the account size are unchanged; the session layout uses
  the reserved bytes (the magic stays `PQCBVS02`, and 3b deploys a new verifier ID anyway).
- **Clients.** testkit (`init_tag`, `grid_fields`, `simulate_q`; the tail step runs first with
  `INIT_TAIL_BUDGET` = 1,330,000, i.e. `BUDGET` less 50,000 for create + Init in the same
  transaction), the stream harness (`init_tail_grid`, `planned-init-tail` flows, `runplans`), and
  the SDK (`Grid.tail`, `verifierInitData` → InitTail, planners skip the tail index, `triggers`
  skips the tail step, `planVerify` adds InitTail candidates at every qpf and takes one only with
  strictly fewer transactions; Init's transaction is then sent "heavy" because it runs units).
  `INIT_TAIL_BUDGET` reaches the SDK through `verifier-params.ts` (generated, D-040).
- **Measured** (`bench/results.json` `stage3b."3b.4"`, LiteSVM, devnet build, same 5 proofs per
  kind as 3b.3, pqcb instruction not counted, as before):
  4,096 B: planned-max-grid 14 / 14-15 / 12, Init+tail 14 / 14-15 / 12 (no change);
  12,288 B: planned-max-grid 6-7 / 7 / 5, Init+tail **5 / 6 / 5**. Every proof had an InitTail
  grid (0 fallbacks). All 135 flows at 4 KB and 90 at 12 KB (every order) verified; max
  1,169,067 CU per transaction, largest transaction exactly the limit. SDK planner (dummy pqcb instruction, so indicative only):
  12 KB transfer 7-8 → 6 and apply 8 → 7 against its baseline, withdraw 6 → 6; all 30 SDK plans
  ran on LiteSVM exactly as planned. 12 KB needs SIMD-0784 (closed unmerged; Discussion #787).
- **Tests.** `stream-harness/tests/init_tail.rs` (7, LiteSVM, pass at 4,096 and 12,288 B):
  flows per kind with the program running exactly the simulated units in every transaction;
  tail before Init (whole transaction rolled back); wrong signer, a system-owned account, and
  another authority's session; replayed tail, different tail bytes, a body chunk extended into
  the tail, a window across the boundary, a truncated and an extended tail; no Verified without
  the tail; tampered tail ends Rejected; InitTail parameter checks and the two Init forms not
  interchangeable. Mutation probes (short at the tail index, empty tail, unbounded tail write)
  each make a test fail. `streaming/tests/grid.rs` covers tail grids (5,858 grids). The SDK
  fixture (`plan_fixture.rs`) adds 18 InitTail cases; TS = Rust.

## D-072 — Plonky3 upgrade rule and the kept unsafe conversion (Stage 3b.5, 2026-12-22)

- **Kept by user decision (2026-12-22).** The one `unsafe` in the C2 decoders stays:
  `wire::from_monty` (`bench/verifier-cu/streaming/src/wire.rs`) turns a u32 Montgomery value
  into a `Val` by `transmute`, after the caller has checked `m < P` (D-069). It relies on
  p3-monty-31 0.8.0's `MontyField31` being `#[repr(transparent)]` over its u32 Montgomery value
  (monty_31.rs:34-44); `new_monty` is `pub(crate)`, and the safe public route (`Val::new(m)` times
  2^-32) costs a 64-bit modulo per element on SBF. Compile-time size assertions in `wire.rs` and
  the test `monty_values_match_serde` (`streaming/tests/c2_parse.rs`) pin it. No safe-route rebuild
  is planned.
- **Rule.** Any change of the Plonky3 version (the `=0.8.0` pins: root `Cargo.toml`
  `[workspace.dependencies]`, D-002, and the `p3-*` pins of the `bench/verifier-cu` member crates
  with their `[patch.crates-io]` patches, D-033) must rerun, before it can ship:
  1. the C2 parse differential: in `bench/verifier-cu`,
     `cargo +1.97.1 test --release -p pqcb-stream-verifier --test c2_parse` (includes
     `monty_values_match_serde`);
  2. the native differential: `cargo +1.97.1 test --release -p pqcb-stream-verifier --test differential`;
  3. the SBF differential on the rebuilt `.so`: `sbf_matches_reference_and_native` in
     `bench/verifier-cu/stream-harness/tests/sbf_differential.rs`
     (`cargo +1.97.1 test --release -p pqcb-stream-harness --test sbf_differential`, after
     building the `.so` as `run-stream.sh` does).
  Each must report 0 mismatches. A layout change in `MontyField31` that the size assertions miss
  would show up there as a value mismatch.
- **Where the rule is written.** This entry, and a comment above the Plonky3 pins in the root
  `Cargo.toml` and above `[patch.crates-io]` in `bench/verifier-cu/Cargo.toml` (comment lines
  only; no dependency changed).
- Docs: the proof-system page and known limitations name the `unsafe` and this rule.

## D-073 — Final verifier cost bounds for Stage 3b; devnet round on new IDs; site data refresh (Stage 3b.5, 2026-12-22)

- **COSTS refit.** `processor.rs` `COSTS` refit with the D-038/D-067 rule (max + 6 %, rounded up to
  5,000) over a larger sample: 20 proofs per kind, each unit alone in one transaction (CU cap 10M,
  measurement only), at every queries-per-fold value the SDK may choose (6, 4, 8, 16), devnet
  verifier build (SBPF v3). Deviation from the D-067 wording: with 14 queries the fold units carry
  2, 4, 6, 8 or 14 queries (not 4 and 6), so `f_per_query` is fitted between the smallest and
  largest query count, and `f_base` is the smallest multiple of 5,000 covering every measured
  count. No bound went up; the thinnest margin is now 6.0 % (withdraw Z had 1.7 % after 3b.2).
  `sdk/src/verifier-params.ts` and the planner fixture are regenerated. 900 flows (4 KB and 12 KB,
  20 proofs per kind) verify under real limits, max 1,270,137 CU per transaction. Effect: 4 KB
  counts unchanged on the 3b.4 proofs (13–14 / 14–15 / 11–12 over 20 proofs); 12 KB with
  `InitTail` 5 / 6 / 4 (withdraw was 5). Numbers: `bench/results.json` `stage3b."3b.5"`.
- **Devnet round (first attempt stopped, then funded).** The first attempt stopped before any deploy:
  the deployer held 421,996,075 lamports, the verifier's programdata alone needs 2,009,254,475
  lamports of rent at its 780,120-byte size, and taking that from the faucet (also the live
  site's faucet) would have dropped it below the 8 SOL floor kept since Stage 2c.1. The user then
  funded the deployer directly; nothing came from the faucet for the deploy.
- **Deploy (blue/green).** New verifier `6n9qrRy7XyEbqaMVMBDBquNssaabNuPfEyf2dTGNDL7H` and new pqcb
  `AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb`, next to `4qSy…` / `7tgf…`, which stay for
  rollback. The pqcb source is unchanged since Stage 2c.1 (the build is byte-identical to `7tgf…`,
  D-050); it is deployed under a new ID anyway so the live pair stays untouched until the switch.
  Dumped on-chain bytes equal the local builds (sha256 `1ea23da2…2761` verifier, `691fbb54…807d`
  pqcb); the SBPF v3 stack scan of the dumped verifier is clean. `devnet_deploy_stage3b`.
- **Round, once each on the new IDs.** `test:demo` against a local devnet build: 180 / 0, 9
  approvals, 11,472,525 lamports per full run. CLI e2e, one-click (apply 14, first payment 16,
  known recipient 14, apply notes 16, withdraw 12 transactions; 17 / 18 / 16 / 17 / 15 in 3a),
  reconcile OK, 5 / 5 attacks rejected. The deployer played the faucet's role in the round; 2 SOL
  went to the faucet afterwards (`devnet_deploy_stage3b.faucet_refill_after_round`).
- **`InitTail` over a real RPC.** In the LiteSVM 4 KB flows it saved no transaction, so the planner
  (which takes it only when it saves one) did not use it there; on devnet it was forced once by a
  test script built from SDK exports (`.localenv`, not shipped; no SDK or program change): a
  withdraw proof verified in 11 transactions, max 977,744 CU, the init transaction carrying
  Init + tail + the first steps (`inittail_devnet_stage3b`). Production use of `InitTail` waits
  for 12 KB transactions.
- **Site data refresh.** The top-level keys the site and docs read now hold the 3b values: `config`
  and the proof fields of `instructions` from `PQCB_SWEEP=default cargo bench -p pqcb-circuits`;
  `onchain`, `e2e_localnet`, `restore_localnet`, `oneclick_localnet`, `landing_lighthouse` and the
  localnet transaction fields of `instructions` from the 3b.5 full suite; `e2e_devnet_v1`,
  `instructions_devnet_v1`, `oneclick_devnet_v1`, `attacks_devnet_v1` from the devnet round;
  `instructions.*.prove_ms_wasm` and `wasm_prover` from `test:browser`. The values they replace are
  kept under `*_pre3b`. The SDK's `DEVNET_PROGRAM_ID` / `DEVNET_VERIFIER_ID` (CLI defaults) name
  the new pair, the old pair is kept as `*_STAGE2C1`. The hosted site and service take their IDs
  from the Vercel environment (`PQCB_PROGRAM_ID`, `PQCB_VERIFIER_ID`), so they flip only at the
  environment switch.
- **Full suite extra.** Because the devnet round could not follow at first, the full suite also ran the localnet CLI
  flows (e2e, attacks, forge, restore, one-click, disclosure, reconcile) on a local validator. The
  localnet `test:demo` stayed excluded.
- **Pre-3b comparison data removed (user decision, 2026-12-22).** The site shows only the current version: the `*_pre3b` keys, `pre3b_note`, the SDK's old devnet ID constants and the before/after comparisons on the docs site were removed; git history keeps them.

## D-074 — Browser apply prove time above the 2 s guideline accepted (Stage 3b.5, 2026-12-22)

- **Guideline.** Stage 3b may add at most about 2 s of browser prove time per kind against 3b.1
  (`stage3b."3b.2".browser.rule`; 3b.1 medians 980 / 1,839 / 528 ms, transfer / apply / withdraw).
  3b.2 met it on medians with 35 ms of margin on apply (+1,965 ms). The single `test:browser` run
  of 3b.5 proved apply in 4,233 ms (`instructions.apply.prove_ms_wasm`), +2,394 ms against 3b.1,
  about 0.4 s over the guideline.
- **Clean medians (this entry).** Same machine (Apple M4) and method as 3b.2: headless Chrome 148,
  `/lab`, 1 warm-up + 5 runs, WASM built from the 4744726 source, nothing else of ours running
  (`stage3b."3b.5".browser_clean`). Min / median / max: transfer 1,949 / 2,009 / 2,121 ms; apply
  3,795 / 3,868 / 4,263 ms; withdraw 836 / 890 / 1,315 ms. Against 3b.1: +1,029 / +2,029 / +362
  ms, so apply is 29 ms over the guideline on medians; transfer and withdraw are under it. The
  medians are within 5 % of the figures the docs cite (2,041 / 3,804 / 923 ms), so the docs keep
  citing `stage3b."3b.2".browser`.
- **User decision (2026-12-22).** The user accepts the overrun. P4 (blowup 256, 14 queries, D-068)
  stays. No slower-device check is run; the docs already say a slower device is not measured.

## D-075 — Devnet-demo exception to D-049/D-058: Plonky3 changes P1 and P2; P1 one salt per hashed Merkle leaf (Stage 3c.1, 2026-12-22)

- **Exception (user decision, 2026-12-22).** Two Plonky3 changes are built into the **devnet demo
  only** (Stage 3c), on top of the five existing patches (D-033, D-049):
  - **P1**, one salt per hashed Merkle leaf (this entry);
  - **P2**, the randomisation polynomial R committed with the trace (Stage 3c.2, its own entry).
  The Stage 3b proof format (upstream Plonky3 0.8.0) stays the **mainnet design basis**. No
  cryptographer has reviewed P1 or P2, and none will for the demo; the docs say so. D-049/D-058
  otherwise stand: no other patch, and nothing of P1/P2 goes to mainnet without upstream adoption
  or a review.
- **P1 change.** Vendored `p3-merkle-tree` 0.8.0 in `bench/verifier-cu/patches/p3-merkle-tree`,
  only `src/hiding_mmcs.rs` changed (README row there). Upstream `MerkleTreeHidingMmcs::commit` adds
  `SALT_ELEMS` random columns to **every** matrix; the inner tree then hashes the rows of all
  same-height matrices into one leaf, so our quotient leaves (8 chunks) carried 8 salts. P1 adds
  salt columns only to the last matrix of each height (`salt_carriers`); the others get a zero-width
  `SaltColumns` block. Openings carry one salt per height group; verification derives the same
  carriers from the heights. Salt length unchanged: 5 BabyBear elements (D-068).
- **Prover and verifier build the same crate.** `[patch.crates-io] p3-merkle-tree` in the root
  `Cargo.toml` (circuits, the WASM `pqcb-prover`, hence SDK, CLI and services), in
  `bench/verifier-cu/Cargo.toml` (on-chain streaming verifier, harnesses) and in
  `bench/verifier-cu/refcheck/Cargo.toml` (which otherwise keeps unpatched crates.io; without P1 the
  corpus cannot verify). `circuits/src/config.rs` asserts the crate's `PQCB_SALT_PER_LEAF` marker
  at compile time, so nothing that links `pqcb-circuits` builds against the unpatched crate. The
  pqcb program does not link Plonky3 (`cargo tree -i p3-merkle-tree`: dev-dependency only), so its
  build is unchanged.
- **Proof format and vk label.** Fewer salts per opening, so P1 proofs fail the 3b verifier and 3b
  proofs fail the P1 verifier (different salt counts). New `params::PLONKY3_LAYOUT = 1`, an argument
  of `vk_label_of`: the label gains `-lay1` (e.g. transfer
  `keccak256-b256-g20-a8-c0-f5-p8.8.8-q14-t128-s5-z5-e5-air2-lay1`). Layout 0 omits the field, so it
  reproduces the shipped 3b label and hash exactly (`circuits/tests/vk.rs`). The preimage format
  `pqcb/vk/v2/...` is unchanged (same pattern as D-068's label fields). `sdk/src/verifier-params.ts`
  regenerated; prover WASM rebuilt (sha256 `670c59ac…0dc1`). Our own decoders (C2, D-069) read salts
  as a generic `Vec<Vec<Vec<Val>>>` and needed no change; COSTS unchanged (every unit under its
  bound over 5 proofs per kind; M2 is about 42–46k CU lower).
- **Written argument: every hashed leaf of every tree still carries a fresh CSPRNG salt.**
  Line numbers: patched crate `bench/verifier-cu/patches/p3-merkle-tree/src/`, upstream crates at
  0.8.0.
  1. *One salt per leaf inside the MMCS.* `commit` (hiding_mmcs.rs:267-298) computes
     `salt_carriers` of the input heights (:273, defined :121-125): matrix i carries a salt iff no
     later matrix has its height, so each distinct height has exactly one carrier. The carrier gets
     `RowMajorMatrix::rand(&mut *rng, height, SALT_ELEMS)` (:282), one fresh salt row per matrix
     row. The inner tree sorts matrices by descending height, stably (merkle_tree.rs:126), and
     hashes the concatenated rows of the matrices of one height into one leaf (:132 first layer,
     :158 injected layers, equal padded height). The geometry gate
     `validate_commit_reachable_heights` (mmcs/geometry.rs:116-135; `height != expected_height` at
     :128), run by every commit and verification, admits exactly one height per power-of-two size,
     so "equal padded height" and "equal height" select the same matrices. Every leaf is therefore
     built from one height group and contains **exactly one** salt (its carrier's salt row).
     Openings split it back out for carriers only (:307, :360); verification rebuilds carriers from
     the dimensions, requires exactly one salt per carrier and re-attaches it before the unchanged
     inner check (:330-344, :376-402, `attach_salts` :191-216). *(Corrected in Stage 3c.2 after the
     independent 3c.1 review: the text said "at least one" for non-power-of-two heights, which the
     gate rules out; line numbers re-pinned after the doc-comment fix in the same file.)*
  2. *Every tree goes through this MMCS.* `circuits/src/config.rs:50` makes `ValMmcs` the hiding
     MMCS; `ChallengeMmcs` (FRI) wraps a clone of it (:65), and the clone forks the RNG with a fresh
     seed drawn from the original (hiding_mmcs.rs:98-103). Trace: p3-uni-stark prover.rs:228
     `pcs.commit` → `HidingFriPcs::commit` (p3-fri hiding_pcs.rs:229-259) → `TwoAdicFriPcs`
     (two_adic_pcs.rs:458 `self.mmcs.commit`). Quotient: prover.rs:337 `commit_quotient` (p3-commit
     pcs/univariate.rs:158-178) → `HidingFriPcs::commit_ldes` (hiding_pcs.rs:575-583) →
     two_adic_pcs.rs:957 `self.mmcs.commit`. R: prover.rs:354 →
     `get_opt_randomization_poly_commitment` (hiding_pcs.rs:707-730) → two_adic_pcs.rs:458. FRI
     commit phase: p3-fri prover.rs:293 `params.mmcs.commit_matrix` → `commit(vec![m])` (p3-commit
     mmcs.rs:53-54) → `ExtensionMmcs::commit` (adapters/extension_mmcs.rs:45-48) → `ValMmcs` with one
     matrix. Measured on real proofs (`streaming/tests/p1_layout.rs`): batch 0 = R (1 matrix), 1 =
     trace (1 matrix), 2 = quotient (8 matrices of one height), every commit-phase round 1 matrix; each
     opens exactly one 5-element salt per query.
  3. *Fresh.* Real proofs seed the RNGs with 32 bytes of OS entropy (`config::os_seed`,
     `getrandom`, config.rs:89-93; `prover/src/lib.rs:305, :328, :337`); the MMCS RNG is `StdRng`
     (`CryptoRng`). This is unchanged from 3b; P1 only stops drawing the 7 extra salts per quotient
     row.
  **Why tests cannot catch a missing salt.** The verifier checks `hash(row ‖ salt)` along the path
  against a root the prover chose. A zero, constant, reused or absent salt (with the verifier
  deriving the same layout) gives a consistent root and opening, so the proof verifies: binding and
  soundness do not depend on the salt (Chiesa–Yogev §17.1), only hiding does, and hiding is a property
  of the salt's distribution, which no verifier sees. The tests here pin the shape (one 5-element
  salt per height group, `p1_layout.rs`, and the crate's `p1_*` tests) and that each salt is bound
  into its leaf (any changed element is rejected), not its randomness.
  **Evidence that one salt per leaf suffices** (cited from `.localenv/reports/p1-p2-plonky3.md`
  and `docs/research/p1-p2-plonky3.md`, not re-fetched in this step): the textbook hiding Merkle
  tree uses one salt per leaf over an arbitrary leaf alphabet, with an advantage bound that depends
  on salt length and leaf count, not leaf size (Chiesa & Yogev, *Building Cryptographic Proofs from
  Hash Functions*, Ch. 18: Lemma 18.6.1 bounds root hiding by ℓ·t/2ˢ + ℓ·t/2^(2σ); Lemma 18.6.3,
  root plus openings of q leaves, by q·ℓ·t/2ˢ + q·ℓ·t/2^(2σ), with q = 14 queries here, a factor of
  14, about 3.8 bits); Miden VM PR #4296 salts each private leaf once
  ("four fresh salt elements to each private leaf"). Upstream treats hiding as fragile (Plonky3 PR
  #2438; issue #2590, open, reports that p3-batch-stark sends per-AIR LogUp terminals unmasked,
  which pqcb does not use, and states "The trace, quotient and FRI masking are otherwise sound"),
  and a missing salt still verifies, which is why this argument, not a test, is the gate. That Lemma
  18.6.3 applies with Σ = one height group's rows under Plonky3's construction is unreviewed [U:
  cryptographer].
- **Measured** (`bench/results.json` `stage3c."3c.1"`, LiteSVM, SBPF v3, 20 proofs per kind):
  proof bytes (mean) 48,290 / 51,146 / 39,841 (3b.5: 50,001 / 53,228 / 41,816), so −1.7 to
  −2.1 KB; the quotient salts alone shrink by 2,058 B per proof (14 × 7 × 21 B). Transactions at
  4 KB (planned max grid) 13 / 13–14 / 11 (3b.5: 13–14 / 14–15 / 11–12); at 12 KB with InitTail
  4–5 / 5–6 / 4 (3b.5: 5 / 6 / 4). All 900 flows verified, max 1,269,291 CU per transaction.
  The −4.1 KB estimate of the P1/P2 research note assumed 16 quotient chunks and 4-element salts;
  after P3 (8 chunks) the saving is half.
- **Not mainnet.** The changed format no longer matches upstream Plonky3, so these proofs would not
  plug into upstream aggregation or recursion (Plonky3-recursion reads per-matrix salts).

## D-076 — P2: the randomisation polynomial R committed in the trace's Merkle tree (Stage 3c.2, 2026-12-22)

- **Scope.** Devnet demo only, under the D-075 exception to D-049/D-058; on top of P1. The Stage 3b
  format stays the mainnet design basis. No cryptographer has reviewed P2; the argument below is
  ours, from the code.
- **Change.** Upstream Plonky3 0.8.0 (ZK mode) commits R in its own Merkle tree after the quotient
  (uni-stark prover.rs#L352-L371) and absorbs that commitment in its own transcript step after the
  quotient commitment (transcript.rs#L256-L263). Plonky3 PR #643 ("Zk treatment", merged
  2025-04-24) gives no reason for the separate tree; its "for simplicity" refers to doubling the
  trace, doubling the quotient chunks and committing `SC::Challenge::D` base-field random
  polynomials instead of one extension-field R. The separate tree costs a second authentication
  path and salt per query. P2 puts R into the
  trace's tree as a second matrix of the same height, so one path and one P1 salt per query open
  both. Prior art for a mask committed with other polynomials: Miden VM commits its DEEP mask
  "alongside the chunks" (PR #4296, crates/stark/vm/README.md#L230-L262, cited from
  `docs/research/p1-p2-plonky3.md`, not re-fetched).
  Patches (README row each, `bench/verifier-cu/patches/`):
  - `p3-commit`: new default trait method `UnivariateStarkPcs::commit_with_randomization`
    (default = `Pcs::commit`, so no R for non-hiding PCSs).
  - `p3-fri`: `HidingFriPcs` overrides it (hiding_pcs.rs:747-796). It randomizes the trace exactly
    like `commit` and draws R exactly like `get_opt_randomization_poly_commitment`
    (`DenseMatrix::rand(domain.size(), num_random_codewords + D)`, :779). Same budget checks and
    RNG, one inner tree. The verifier code is unchanged.
  - `p3-uni-stark` (the existing patch, extended): prover, verifier, transcript,
    `StarkOpeningLayout` (trace 0, quotient 1, preprocessed 2).
  - Markers `PQCB_R_WITH_TRACE` in all three crates, asserted in `circuits/src/config.rs`.
  - Wired into all three workspaces (root, `bench/verifier-cu`, refcheck).
  - `PLONKY3_LAYOUT = 2`, so vk labels end in `-lay2`.
  - The streaming verifier keeps its generic batch handling. Unit T rejects a separate R
    commitment (units.rs, `RANDOMIZATION`). The input batches are now 0 = trace + R and
    1 = quotient. COSTS r[0]/m[0] were refit, and `verifier-params.ts` and the planner fixture
    regenerated.
- **Transcript order and why the challenges stay bound to R and the trace** (patched files under
  `bench/verifier-cu/patches/`, line numbers as of this commit):
  1. *Prover.* R is committed together with the trace before the transcript starts:
     `pcs.commit_with_randomization([(ext_trace_domain, trace)], [ext_trace_domain])`
     (p3-uni-stark prover.rs:301). The shape is built by `StarkShape::new`, which sets
     `randomization_in_trace = has_randomization` (transcript.rs:217). Its first step is labelled
     `trace_random_commitment` (`trace_label`, transcript.rs:224-231, used at :259). The separate
     randomisation step after the quotient is absent (`separate_random_step`, :235-237, :301).
     `constraint_phase` absorbs the combined commitment and only then draws `alpha`
     (prover.rs:355; transcript.rs:444-457). The quotient is committed (prover.rs:420), then
     `ood_phase` absorbs it, grinds and draws `zeta` with no R step (prover.rs:482). The opening
     round of the trace tree claims `[trace at zeta, zeta_next], [R at zeta]` (prover.rs:505-509).
  2. *Verifier.* `verify_inner` rejects any proof that carries a separate R commitment, and any
     ZK proof without R's opening (verifier.rs:632). It builds the same shape
     (`StarkShape::new`, :702). It absorbs `commitments.trace` under the same label before drawing
     `alpha` (:716; transcript.rs:628). It draws `zeta` after the quotient commitment, rejecting a
     commitment at the old R step (`UnexpectedRandomCommitment`, verifier.rs:726;
     transcript.rs:676-682). R's claim (zeta, R(zeta)) is matrix 1 of the trace round, on the
     trace domain (verifier.rs:431-436). The PCS verifier
     (:758 → p3-fri hiding_pcs.rs:369, per-matrix budget, then two_adic_pcs.rs:861-864) absorbs
     every claimed opening, R(zeta) included, before it draws the FRI batching challenge. It then
     checks R's opened rows by Merkle against the same root absorbed before `alpha`.
  3. *Binding.* Every challenge (`alpha`, the out-of-domain grind and `zeta`, the FRI batching
     challenge, the folding challenges, the query indices) is drawn after a commitment that
     binds R's whole codeword, by collision resistance of the Merkle hash, with leaf widths
     fixed by verifier-side dimensions. Upstream drew `alpha` before R was committed. P2 only
     moves R's commitment earlier. R is sampled independently of every challenge (prover RNG,
     drawn inside `commit_with_randomization` before `alpha` exists). Its only role is to mask
     the FRI batch polynomial; it does not enter the constraint identity. So the P2 prover has
     strictly less adaptivity than the upstream one: in the interactive protocol, every P2
     prover strategy is an upstream strategy that sends R early. The pattern label differs from
     upstream, so the Fiat-Shamir seed differs too. A transcript replayed in the upstream order
     draws different challenges (unit test `p2_upstream_order_draws_other_challenges`) and is
     rejected (`p2_transcript.rs`, old-order case).
  4. **Unverified [U]:** that the round-by-round / Fiat-Shamir (BCS) soundness bound Plonky3's
     calculator assumes carries over unchanged when a prover message moves before a challenge.
     The interactive argument above is standard, but nobody has checked it formally for this
     protocol. The settling check is a cryptographer review. `security.rs` still reports 128
     conjectured / 75 proven per kind, but it models FRI parameters, not tree layout.
- **Hiding opening budget, re-derived.** `HidingFriPcs` requires, per committed matrix,
  `N >= 2 * (num_queries + D * points)` (hiding_pcs.rs:145-150; N = mask height = trace height,
  checked by the verifier at :369 as `domain.size() / 2`). It is checked at commit (:759 for R)
  and at open, per matrix. With num_queries = 14 and D = 5:
  - trace, 2 points (zeta, zeta_next): 2 · (14 + 10) = 48;
  - R, 1 point: 2 · (14 + 5) = 38;
  - each quotient chunk, 1 point: 38.

  The trace heights N are 512 (transfer), 1,024 (apply) and 256 (withdraw) (`security.rs`:
  log_rows 9 / 10 / 8), so every requirement holds with margin ≥ 5×. **The budget is unchanged
  from layout 1.** Sharing the tree changes neither which rows are disclosed nor how often:
  FRI opens every input batch at the same reduced query index, so before P2 the R tree and the
  trace tree were already opened at the same 14 rows. Now one leaf discloses both rows. What is
  disclosed about R is the same as upstream and as layout 1 (3c.2 review S1 corrected this
  sentence): at zeta, R's D = 5 values (`opened_values.random`) and its `num_random_codewords`
  random-codeword values, which `HidingFriPcs::open` splits off the caller's view but stores in
  the proof (`opened_values_rand`, hiding_pcs.rs:677-701); and at each of the 14 query rows, R's
  full row (D + `num_random_codewords` values) in the opened trace+R leaf. The budget above
  counts exactly these disclosures, so it still holds (48 / 38 / 38 against N 512 / 1,024 / 256).
  The per-matrix checks run unchanged, now with two matrices in round 0. **Unverified [U]:** whether disclosing both rows under one leaf (one salt instead of
  two) changes the statistical hiding bound beyond P1's one-salt-per-leaf argument (D-075). The
  settling check is a cryptographer review. P2 does not change the R distribution, which stays
  "statistically ZK" as upstream notes (prover.rs comment above the R commitment).
- **Tests (gate).**
  - `streaming/tests/p2_transcript.rs`, real proofs of all three kinds: 87 cases rejected by
    both the reference and the streaming verifier, plus 3 honest controls verified. The cases:
    - a tampered R opening (R(zeta), R's opened row columns, R's random-codeword value);
    - a genuine layout-1 proof, R in its own tree, built by the test-only prover variant (also
      with its R commitment dropped);
    - challenges derived in the old order (layout-2 tree, upstream pattern);
    - trace/quotient commitments swapped;
    - a separate R commitment re-added;
    - the 3c.1 review's S2 item: missing, extra and short salts in both batches and FRI round 0,
      re-encoded so they get past the decoders (asserted).

    The variants come from `prove_with_r_layout_for_negative_tests`. It sits behind the crate
    feature `pqcb-negative-tests`, enabled only as a dev-dependency of the streaming crate,
    never in the SBF program or the WASM.
  - 3 new transcript unit tests (`p2_*`).
  - Added in Stage 3c.3 (3c.2 review N1): `streaming/tests/p2_r_batch.rs`. A verifier that
    drops R's columns from the FRI batch combination while the prover keeps them already fails
    the honest controls (its reduced openings no longer match the prover's first FRI layer). The
    remaining gap was the same omission in code shared by prover and verifier. The test closes
    it with a test-only prover skew in the `p3-fri` patch (`PQCB_NEG_SKEW_ROUND0_MATRIX1`, same
    `pqcb-negative-tests` feature, dev-dependency only): R's first claimed value at zeta is
    bumped before it is bound, so the transcript, the Merkle openings and the decoders stay
    consistent and only R's batch term is wrong. Both verifiers reject it for all three kinds,
    the streaming one at the FRI final-polynomial check (code 52, `FINAL_POLY_MISMATCH`), and the
    unskewed controls verify. Not mutation-tested (no verifier was modified to drop R's terms).
  - `p1_layout` still passes: one salt per height group in each batch, including the combined
    trace+R batch (2 matrices, one height, one salt).
  - Upstream p3-uni-stark and p3-fri test suites pass on the patched crates, including the ZK
    tests.
- **Measured** (`bench/results.json` `stage3c."3c.2"`, LiteSVM, SBPF v3, 20 proofs per kind):
  - Proof bytes (mean) 41,695 / 44,517 / 34,069 (transfer / apply / withdraw). That is
    −6.6 / −6.6 / −5.8 KB against P1 alone (48,290 / 51,146 / 39,841).
  - Transactions at 4 KB (planned max grid) 11–12 / 12 / 9–10 (3c.1: 13 / 13–14 / 11).
  - At 12 KB with InitTail 4 / 5 / 4 (3c.1: 4–5 / 5–6 / 4).
  - All 900 flows verified, max 1,289,977 CU per transaction.
  - Sum of the per-unit CU maxima 4.13M / 4.75M / 3.39M (3c.1: 4.50M / 5.14M / 3.73M).
- **Not mainnet.** As for P1: the format no longer matches upstream Plonky3. Plonky3-recursion
  expects R as its own commitment, so these proofs would not plug into upstream aggregation or
  recursion.

## D-077 — Final verifier cost bounds for Stage 3c; verifier-only devnet deploy; site data refresh (Stage 3c.3, 2026-12-23)

- **COSTS refit.** `processor.rs` `COSTS` refit with the D-073 rule (max + 6 %, rounded up to 5,000;
  `f_per_query` fitted between the smallest and largest query count) over 20 proofs per kind at
  every queries-per-fold value the SDK may choose (6, 4, 8, 16), each unit alone in one transaction,
  devnet verifier build (SBPF v3), P1 + P2 proofs. No bound went up; T, Z, M1, P and H came down, the most
  the quotient Merkle unit M1 (−45,000 to −50,000 CU, P1); C, R, the fold bounds and withdraw Z are unchanged. Thinnest margin 6.01 / 6.03 / 6.12 % (transfer / apply /
  withdraw), folds 7.7 / 8.33 / 6.96 %. `sdk/src/verifier-params.ts` and the planner fixture are
  regenerated. 900 flows (4 KB and 12 KB, 20 proofs per kind) verify under real limits, at most
  1,289,977 CU per transaction. Numbers: `bench/results.json` `stage3c."3c.3"`.
- **Review fix-ups.** D-076 now states what is disclosed about R (its values at zeta and its random
  codeword values, stored in the proof; its full row at each of the 14 query rows) and that the
  hiding budget still holds. A new test, `bench/verifier-cu/streaming/tests/p2_r_batch.rs`, checks
  that a proof whose round-0 opening of R is skewed inside the FRI batch is rejected by the
  reference verifier and by the streaming verifier (code 52) for every kind, with an unskewed control
  that verifies. The skew needs a test-only hook in the p3-fri patch (`pqcb-negative-tests`
  feature, `PQCB_NEG_SKEW_ROUND0_MATRIX1`), enabled only as a dev-dependency of the streaming
  crate; `cargo tree -e normal,features` shows it is off in the verifier and prover builds. The test
  is not mutation-tested against a verifier that drops R from the batch.
- **WASM rebuilt.** The hook adds 12 `cfg`-gated lines to `two_adic_pcs.rs`, so panic locations in the
  prover WASM shift: the committed WASM (sha256 `6a4e003a…56e3`) differs from the 3c.2 build in 8
  bytes, all panic line numbers; the code is unchanged.
- **Browser prove time.** Clean medians, method as `stage3b."3b.5".browser_clean` (5 runs per kind
  after a warm-up, headless Chrome, Apple M4): 1,675 / 3,290 / 911 ms
  (`stage3c."3c.3".browser_clean`). `instructions.*.prove_ms_wasm` and `wasm_prover` take these
  medians instead of a `test:browser` run (one run per kind).
- **Deploy (blue/green, verifier only).** The local pqcb devnet build is byte-identical to the live
  `AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb` (sha256 `691fbb54…807d` on both), so only a new
  verifier was deployed: `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`, dumped bytes equal the
  local build (sha256 `7b704e02…ef13`, 779,712 B), SBPF v3 stack scan of the dump clean. New mints
  name it in `MintConfig.verifier`; verifier `6n9q…` stays deployed for rollback. The deployer paid
  (6,042,987,875 lamports before, 3,993,059,250 after the round); nothing came from the faucet.
  `devnet_deploy_stage3c`.
- **Round, once each on the new verifier.** `test:demo` against a local devnet build: 180 / 0, 9
  approvals, 11,277,525 lamports per full run. CLI e2e, one-click (apply 12, first payment 14,
  known recipient 12, apply notes 12, withdraw 10 transactions), reconcile OK, 5 / 5 attacks
  rejected. The deployer played the faucet's role in the round; the faucet was not touched and got
  no refill.
- **Site data refresh.** The top-level keys hold the 3c values: `config` and the proof fields of
  `instructions` from `PQCB_SWEEP=default cargo bench -p pqcb-circuits`; `onchain`, `e2e_localnet`,
  `restore_localnet`, `oneclick_localnet`, `landing_lighthouse` and the localnet transaction fields
  of `instructions` from the 3c.3 full suite; `e2e_devnet_v1`, `instructions_devnet_v1`,
  `oneclick_devnet_v1`, `attacks_devnet_v1` and `instructions_devnet_v1_verifier_id` from the devnet
  round (copies of the `*_stage3c` keys). No `*_pre3c` keys (the site shows only the current
  version). The SDK's `DEVNET_VERIFIER_ID` names `2UwaFCm4…`; `DEVNET_PROGRAM_ID` is unchanged.
  The hosted site and service take their IDs from the Vercel environment, so they flip only when
  `PQCB_VERIFIER_ID` is changed there.
- **Labels.** The landing page (live numbers, FAQ), the demo's cost scene, the README and the docs
  site say that the demo uses a modified Plonky3, demo-only and not reviewed by a cryptographer. The
  docs site has a new page, Plonky3 changes, for all seven patches. The docs-site test bans some
  label strings (D-043), so its pages use other wording.
- **Model assumptions shared with upstream, not introduced by P1/P2.** One Keccak-256 instance serves
  every Merkle tree and the Fiat–Shamir transcript (`circuits/src/config.rs:46-52`), where Chiesa–Yogev
  model separate random oracles (Construction 25.1.1); the transcript absorbs no Fiat–Shamir salt
  (the book's ZK theorem, Thm 26.2.1, uses one); salts come from `StdRng` (ChaCha12) with related
  seeds for the MMCS and the PCS (`config.rs:63-64`). A later theoretical pass found no weakening
  against upstream for the three open questions (Lemma 18.6.3 with one height group per leaf; the
  Fiat–Shamir bound with R before `alpha`; hiding of the shared trace + R leaf), by short arguments
  of its own against the book (`.localenv/reports/3c-crypto-questions.md`); these are not reviewed
  by a cryptographer.
- **Off-plan items in 3c.3.** The test-only hook in the p3-fri patch; the WASM rebuild; lowered
  COSTS bounds; the CLI e2e run in the devnet round (so the top-level e2e keys are fresh);
  `prove_ms_wasm` from the clean medians; a README table fix in `bench/verifier-cu/patches`; a sweep
  run for `config` and the proof fields of `instructions`; the deployer as faucet in the round.

## D-078 — Local path removed from the baseline error text (hotfix, 2026-12-23)
- **Why.** `bench/results.json` `baseline_token2022_ct.transfer.error` held the raw error of the
  failed `spl-token` CLI command (commit 32f1249), which included absolute local keypair paths. The
  web app imports `results.json` (`apps/web/src/lib/results.ts`), so the string reached the
  production JS bundle, and the cost step rendered its first 120 characters.
- **What.** That one value is now `"not measured: spl-token CLI command failed"`; the key and shape
  are kept and no number changed. The cost step (`apps/web/src/components/demo/scenes/cost.tsx`)
  no longer renders raw baseline error text: a row with an error shows the fixed "not measured: the
  spl-token CLI command failed", and the devnet line falls back to the same text when it has no
  program logs (the on-chain program logs are still shown).
- **Check.** The built site (`pnpm build:site`) has no `/Users/`, user name or local directory name.

## D-079 — ctx v2: every non-proof byte of a proof-bearing instruction is bound (Stage 4.A1, 2026-12-23)

- **Gap closed.** Up to Stage 3c, `ctx = keccak("pqcb/ctx/v1" ‖ program ‖ mint ‖ kind ‖ bound ‖
  epoch)` did not cover the recipient's sealed note: transfer logged `payload` without any check
  (`transfer.rs` before this change). Only the session key's Ed25519 signature covered it, so a
  quantum attacker on that key could swap the note after proving; the proof still verified and the
  recipient could only skip the note (value burned). v1 kit C-S9 binds every non-proof byte.
- **No circuit change (A0).** `ctx` is a public value that no constraint reads: the transfer,
  apply and withdraw machines reference public values only through `Check::eq_pub` and
  `Src::Pub` at the offsets of C_old, C_new, K, cm, A, ct_aud and the cm slots
  (`circuits/src/transfer.rs:47,72,77`, `apply.rs:58,64`, `withdraw.rs:37`); `P_CTX` is only
  written into the public vector (`transfer.rs:293`, `apply.rs:256`, `withdraw.rs:156`). The
  verifier absorbs all public values into the Fiat–Shamir transcript before `alpha`
  (`bench/verifier-cu/patches/p3-uni-stark/src/verifier.rs:715-719`, `constraint_phase(…,
  public_values)`). So adding bytes to the ctx hash input changes no AIR, prover parameter, vk or
  verifier; the deployed verifier `2UwaFCm4…` is reused.
- **Definition** (`programs/pqcb/src/verifier/mod.rs`, mirrored in `prover/src/lib.rs` for the WASM):
  `ctx = reduce_p(keccak("pqcb/ctx/v2" ‖ program ‖ mint ‖ kind ‖ bound ‖ epoch ‖ aux))`,
  `aux = keccak("pqcb/ctx-aux/v2" ‖ u32 len ‖ decryptable_state ‖ u32 len ‖ payload ‖ u32 len ‖ channel)`.
  Transfer: aux over the sender's new decryptable_state (D-080) and the sealed note (channel empty
  until A4). Apply and withdraw: aux over the new decryptable_state. Every other data byte was
  already a public value (C_old, C_new, cm, ct_aud, amount / deposit limbs, the applied cm prefix)
  or bound as `bound` (recipient, withdraw destination, apply account). The new label means no
  proof made under v1 can satisfy a v2 statement.
- **Client order.** The SDK (and the Rust client) now compute cm = H(v, r_o), seal the note and the
  new decryptable_state, then prove; after proving they check that the proof's cm and C_new match
  what was sealed.
- **Tests.** `programs/pqcb/tests/flow.rs::stage4_ctx_binding_decryptable_state_inbox` (LiteSVM,
  real proofs verified on-chain): payload swapped after proving (same and other length),
  decryptable_state swapped (transfer, withdraw, apply), and a proof made under the v1 label are
  rejected with ProofInvalid; the honest instruction then consumes the same Verified session.
  Pinned vectors shared by the program (`verifier::tests::ctx_v2_vectors`) and the SDK against the
  WASM (`sdk/test/stage4.test.mjs`). Attack lab: sixth attack `payloadSwap` (expects ProofInvalid).
- **Not covered.** Accounts are not hashed into ctx beyond `bound`; the session refund address
  only receives rent. Instructions without a proof (ConfigureAccount, OpenChannel,
  OpenAuditorChannel, SetInboxPolicy) stay Ed25519-authorised.
  *Superseded in part by D-082:* OpenChannel no longer exists (tag 3 → `InvalidInstruction`); the
  channel payload is posted by the first `Transfer` and bound through `aux`, so the Ed25519-authorised
  list is ConfigureAccount, OpenAuditorChannel and SetInboxPolicy.
- **Account and format break.** New program ID required (agent C). SDK `DEVNET_PROGRAM_ID` unchanged
  until then.

## D-080 — On-chain encrypted balance opening (`decryptable_state`); seed-only restore (Stage 4.A2, 2026-12-23)

- **Field.** ConfidentialAccount layout v3 (`pqcbACC3`, 700 bytes, was 502) appends
  `decryptable_state [68]` = nonce [12] ‖ AES-256-GCM(b u64 ‖ r 8×u32) ‖ tag [16], written by every
  instruction that replaces C (apply, transfer for the sender, withdraw; deposit does not change C)
  and bound through ctx (D-079). Configure writes zeros; the all-zero state opens only H(0, 0).
- **Key.** `HKDF-SHA256(salt "pqcb/v1", IKM = seed, info = "pqcb/balance/v1" ‖ account)`, from the
  seed only, never from an Ed25519 signature (`crypto/src/lib.rs` `balance_key`). The key is reused
  across updates, so the nonce is random (96-bit random IV construction, NIST SP 800-38D §8.2.2).
  aad = label ‖ account ‖ C, so a state copied from another account or for another commitment fails.
- **Checks.** The program stores the bytes opaquely and cannot check them (it has no key). The
  wallet checks twice: `sealBalance` refuses an opening that does not commit to C before anything
  is sent, and `openBalance` / `restoreAccount` decrypt and require H(b, r) = on-chain C. A
  tampered, foreign or stale state is refused with an error; because it is in ctx, it cannot be
  swapped after proving.
- **Effect.** `restoreAccount` needs only the seed (the `opening` argument remains for old
  backups). Known limitation 11 and D-054 are superseded: the demo backup is the passphrase-encrypted
  seed only; the restore scene, `pqcb demo restore` and `pqcb restore` read the opening from chain.
  *Superseded in part by D-083:* the demo backup is the 24 words only (no passphrase-encrypted seed
  in the demo); `encryptSeed` remains an optional SDK helper.
- **Cost.** +68 bytes of instruction data per spend and +198 bytes of account (with D-081); rent and
  CU figures are in `bench/results.json` `stage4."4.A"`.
- **Tests.** crypto `balance_state_roundtrip_and_tamper` (every flipped byte, other account, other
  C, other seed); prover `balance_state_opens_only_its_commitment`; LiteSVM: the state written by
  apply, transfer and withdraw restores (b, r) from the seed; a flipped byte or another account's
  state does not; SDK `restore-disclosure.test.mjs` seed-only restore and tampered / stale / missing
  state refused.

## D-081 — Inbox policy Open / AllowList / Closed (Stage 4.A3, 2026-12-23)

- **Field.** ConfidentialAccount v3 appends `inbox_policy u8 | allow_count u8 | allowlist [4 × 32]`
  (owner wallets). Transfer calls `admits(sender.owner)` before the proof is examined: Closed →
  `InboxClosed` (19); AllowList without the sender → `SenderNotAllowed` (20).
- **Instruction.** `SetInboxPolicy` (tag 18): `policy u8 | count u8 | count × 32`, accounts
  `owner (s) | account (w)`; count must be 0 unless AllowList, at most 4. Logs `InboxPolicySet` (event 9).
- **Allowlist size 4.** Fixed-size keeps the account fixed-length and the check a bounded scan
  (4 × 32-byte compares). v1 points to a separate list account (`AllowList {list: Pubkey}`, v1 SPEC
  §InboxPolicy), which allows any length at the cost of another account per transfer; that variant
  is listed as proposed, not built. 4 covers the "known counterparties only" case.
- **Classical-auth limitation.** Like ConfigureAccount and the credit switches, the owner authorises
  with Ed25519. A quantum attacker on the owner key could change the policy: a liveness effect
  only (no value moves, no amount is revealed). v1 authorises `set_inbox_policy` by a proof; folding
  it into the next spend's ctx is listed as proposed, not built.
- **What it does not fix.** An Open account still accepts 8 zero-value notes until an apply
  (`min_transfer` in-circuit needs a circuit change; proposed, not built).
- **Tests.** LiteSVM: non-owner → Unauthorized; policy 3, 5 entries, Open with an entry →
  InvalidInstruction; Closed rejects a transfer that has a valid Verified session; AllowList
  without the sender rejects it; AllowList with the sender admits it and consumes the same session.
  SDK: encoding, limits, event parsing.
- **Stricter parsing (Stage 4.C1, 4.R N2, 2026-12-23).** SetInboxPolicy rejects trailing bytes after
  the list and duplicate allowlist entries (InvalidInstruction); a refused call changes nothing.
  LiteSVM negatives in `stage4_ctx_binding_decryptable_state_inbox`.

## D-082 — The first transfer opens the channel itself; no OpenChannel step (Stage 4.A4, 2026-12-23)

- **Change.** Transfer takes two optional accounts: 7 a CHANNEL buffer (the 1,169-byte sealed
  chain_0) and 8 its recorded refund address. With them, the buffer's bytes become the `channel`
  field of ctx aux (D-079), the program logs `ChannelOpened(sender, recipient, payload)` before
  `Transferred`, and closes the buffer to its refund address (`close_buffer`; another destination →
  Unauthorized). Exactly one of the two accounts → NotEnoughAccountKeys.
- **Why.** v1 opens the channel inside the first transfer, authorised by the proof. Before this,
  `OpenChannel` was owner-signed (Ed25519), so a first payment needed the owner's wallet, an extra
  transaction, and a classical signature that a quantum attacker on the owner key could forge to log
  bogus channels (griefing, D-048 notes). Its signature also did not bind the buffer's bytes
  (D-050 notes: the payer could overwrite the buffer before OpenChannel landed). Now the STARK (sk)
  authorises the channel and binds its bytes: a swapped buffer fails with ProofInvalid.
- **SDK.** `transfer` (keypair and one-click) uploads the payload and passes the buffer to the
  Transfer; `owner` is no longer needed (ignored if given). One-click: the wallet signs only the
  funding (1 transaction instead of 2) and any wallet can fund a first payment; the session key
  uploads the buffer with the wallet as refund address, and the landed Transfer returns its rent.
  ~~`ensureChannel` and the `OpenChannel` instruction stay for compatibility (attack lab, race demo).~~
  Superseded by the removal below (4.R S1).
- **OpenChannel removed (Stage 4.C1, 4.R S1, 2026-12-23).** The review found the owner-signed
  `OpenChannel` (tag 3) still routed, so the forgery path named under "Why" stayed open on-chain
  (griefing only: extra ChannelOpened events, also to Closed inboxes, since it skipped `admits`).
  Stage 4 deploys a new program ID anyway, so the instruction is gone: route, handler
  (`open_channel.rs`) and the tag constant (renamed `REMOVED_OPEN_CHANNEL`, kept at 3 so every
  other tag keeps its number; tag 3 falls through to InvalidInstruction). A channel now opens only
  inside a Transfer, through its proof, after the recipient's inbox check. Removed from the SDK
  (`openChannelIx`, `TAG.OpenChannel`, `ensureChannel`, the unused `openChannelSignature` field),
  the CLI (race: Carol's mid-upload transfer opens its channel itself; attacks: an honest 10,000
  transfer Alice → Bob opens the channel first), the Rust client (`open_channel` replaced by
  `with_channel`, which appends the buffer and refund accounts to a Transfer) and the demo's attack
  lab and one-click card. New SDK `findChannel(account, to)`: the cached or on-chain channel without
  sending anything; `prepareTransfer` uses it when the channel is not cached. The WASM export
  `openChannel` (decrypts a logged channel payload; prover/src/lib.rs) keeps its name, so the prover
  WASM is unchanged. Tests: LiteSVM `removed_open_channel_tag_rejected` (tag 3 with any data or
  accounts → InvalidInstruction, buffer untouched; tags 2 and 4 still dispatch), and the old
  OpenChannel cases in `session_key_powers`, `one_click_refund_recovery` and `folded_uploads_and_configure` now
  expect InvalidInstruction.
- **Tests.** LiteSVM `stage4_channel_opened_inside_transfer`: buffer with other bytes → ProofInvalid;
  proof bound to a channel but no buffer → ProofInvalid; missing refund account → error; wrong
  refund → Unauthorized; a KEYS buffer → InvalidAccount; honest path logs ChannelOpened then
  Transferred, closes the buffer, and the recipient's restore opens the note.
- **Cost** (`bench/results.json` `stage4."4.A"`, localnet). Channel transactions of a first
  transfer 2 (was 3: OpenChannel gone); e2e first transfer 46 transactions (was 47). One-click first
  payment: 1 wallet transaction signed (was 2). The Transfer that opens the channel costs 16,057 CU
  (12,013 without a channel before), for logging the 1,169-byte payload and closing the buffer.
  Totals move by ±1–2 transactions between runs with the proof size.

## D-083 — Site copy shows the current state only; demo backup is the 24 words; landing without the roadmap section (Stage 4 copy pass, 2026-12-23)

- **Decision (user).** The demo, the landing page and the docs site are written for an outside
  tester: no decision IDs, no stage or phase labels, no "not yet / planned", no internal process
  notes. The modified-Plonky3 / no-cryptographer note and the "Proposal · devnet demo · not
  audited" badge stay. Audit: `.localenv/reports/stage4-copy-audit.md`.
- **Deviation from SPEC line 153.** The demo no longer encrypts the seed with a passphrase.
  Step 3 (account setup) shows the 24 words and keeps them in browser storage for the demo; step 7
  restores from the 24 words alone (`core.wordsToSeed` + `restoreAccount`, balance opening from the
  on-chain `decryptable_state`, D-080). The passphrase only protected browser storage (wallet UX,
  not pqcb). `encryptSeed` / `decryptSeed` stay in the SDK. Saved-session format 4 discards older
  sessions. demo-test: the wrong-passphrase refusal is replaced by two refusals: an unknown word
  (BIP-39 word list) and another account's valid 24 words (K mismatch on-chain).
- **Deviation from SPEC line 211.** The landing page has no roadmap section (nine sections); the
  footer links the docs "Status and roadmap" page. landing-test checks nine sections.
- **Also.** Displayed step numbers run 1–10 (internal ids, `?step=` and test ids stay 0–9);
  attack counts in prose come from the SDK's `ATTACKS.length`; "With a real wallet" labels read
  "Wallet approvals: N".
- **Wipe clears the stored words (Stage 4.C1, 4.R N3, 2026-12-23).** Step 7's "Wipe" now also
  removes the stored 24 words from browser storage; until a reload they stay only in the page's
  memory, behind the "Paste the words from step 3" button. demo-test checks that no backup is left
  in storage after the wipe and reads the words for its negatives from the paste button.
- **Demo copy audit (Stage 4.C1b, 2026-12-23).** Demo scenes carry no repo paths, commit hashes,
  raw timestamps or provenance blocks: the cost step reads "Measured on Solana devnet and
  localnet, <month year>" (month from `generated_at`), the Token-2022 baseline source lines and the
  devnet re-run date are gone, the abort numbers read "Measured on devnet", and the
  modified-Plonky3 note is "Proofs use modified Plonky3." (supersedes the no-cryptographer
  sentence kept above).

## D-084 — Demo recovers stranded rent on load and on Restart; readable errors; checked amounts; path-free WASM; privacy scan (Stage 4 fix pass, 2026-12-23)

- **Context.** Exploratory test of the live demo (`.localenv/reports/demo-exploratory-test.md`):
  a reload during a one-click action left its verify session and channel buffer holding the
  budget's rent, the retry failed with a raw `{"InstructionError":[0,{"Custom":1}]}`, and Restart
  forgot the only key that could close them (F1–F3). The amount box stripped non-digits (`1.5` → 15,
  F4) and a disabled button gave no reason (F5). The served prover WASM held 54 absolute local
  paths (dependency panic locations).
- **Decision.**
  - On load of a resumed session, and on Restart before the keys are forgotten, the demo closes
    every verify session and proof buffer whose refund address is Alice's wallet or the demo key
    (SDK `recoverAbandoned`, D-050) and says how much rent came back. Actions wait for it. Step 8's
    deliberately abandoned withdraw is left for step 8 while it is pending. Limitation: with the
    demo open in two tabs, loading the second closes the first tab's running action.
  - Errors: known pqcb, verifier and System-program errors get a sentence; raw transaction errors
    stay in the console.
  - Amounts are checked as typed, with an inline reason (empty, not digits, zero, over the demo's
    800,000 cap, over Alice's balance).
  - `scripts/remap-flags.sh` remaps local prefixes in `build:wasm` and `build:program[:devnet]`
    (`scripts/build-program.sh`). The verifier build is unchanged so it keeps reproducing the
    deployed verifier; its `.so` holds no local path (only the public `/Users/runner/work/platform-tools/`
    of the prebuilt SBF std).
  - `scripts/privacy-scan.mjs` runs in `build:site` and the docs `test:site`.
- **Test fix (Stage 4.C3, 2026-12-23).** The reload check's `serviceConfig` read `${SITE}/api/config`,
  which a local static site does not serve (the local service answers `/config`), so the first
  devnet test:demo run stopped after 57 passing checks. demo-test now takes `PQCB_SERVICE_URL`
  (service served apart from the site); Vercel keeps `/api/config`. Rerun once: 212/0.


## D-085 — Research section in the web app; permanent site-text audit (Stage 4.C4, 2026-12-23)

- **Context.** The evidence behind the design (proof system choice, security level, Plonky3
  changes, transaction count, verification options, aggregation, migration, native-verifier end
  state, other designs, ideas that do not work, proposed improvements) lived only in repo reports.
  The built site still carried 212 internal strings (repository paths, results keys, raw
  timestamps, stage language, commit hashes, decision IDs, bylines) on rendered pages.
- **Decision.**
  - Top-level `/research` index and twelve pages in the web app (static export; markdown in
    `apps/web/content/research/`, loader `apps/web/src/lib/research.ts`, `marked`), linked from the
    web and docs navigation; landing strip "Why it's built this way" with figures computed from
    `bench/results.json` (`apps/web/src/lib/why.ts`). Each research page carries the badge and one
    line "Sources and Solana status checked in December 2026."
  - `scripts/site-text-audit.mjs` scans the visible text and hrefs of every built page for those
    seven classes; it runs in the docs `test:site` and web `test:landing` (not in `build:site`, so
    the hosted build is unaffected). Result: 0 hits.
  - Allowlist: the TypeDoc pages under `docs/sdk-api/` render SDK source comments that still hold
    decision IDs, stage words and two results paths. They are allowlisted per rule in the script
    until the `sdk/src` comments are cleaned (follow-up; comments only, no code change).
- **Not covered.** Client-rendered demo strings are not in the static HTML; they are checked by
  a scan of the built JS chunks at ship time.

## D-086 — Badge and cryptographer-review statement placement (user decision, Stage 4, 2026-12-23)

- **Decision.**
  - The badge "Proposal · devnet demo · not audited" is shown on the landing page, `/demo` and every
    research page, not on docs pages: D-043 stands, and the docs site test still enforces it.
  - The statement that no cryptographer has reviewed the demo's Plonky3 changes appears once per
    place where it is a disclosure: docs Known limitations, the docs Status table, the docs Plonky3
    changes page, and the verdict of the research page "What changed in Plonky3, and why". It is
    removed elsewhere (landing note, demo cost step, other docs and research pages), which keep a
    short "Modified Plonky3" note.

## D-087 — Site data refresh for Stage 4 (Stage 4.C5, 2026-12-23)

- **Decision.** As in D-077, the top-level devnet keys the site reads (`e2e_devnet_v1`,
  `instructions_devnet_v1`, `oneclick_devnet_v1`, `attacks_devnet_v1`) are copies of the
  `*_stage4` keys from the Stage 4 devnet round (pqcb `DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd`,
  verifier `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`, unchanged). `generated_at` is the end of
  that round, `commit` the build that was deployed (61f26e5). No `*_pre4` keys; the `*_stage3c`
  keys keep the previous values.
- **Not refreshed.** The localnet keys (`instructions`, `e2e_localnet`, `oneclick_localnet`,
  `restore_localnet`, `onchain`) keep the Stage 3c values: Stage 4 changed no circuit, and agent A's
  Stage 4 localnet figures are recorded under `stage4."4.A"` (before/after) rather than in the
  full key shapes. The landing numbers come from `instructions` (localnet) and say so.
- **Docs and research** quote the Stage 4 devnet figures: a first payment to a new recipient takes
  13 transactions (1 channel transaction, 1 wallet transaction signed; Stage 3c: 14, 2, 2), wallet
  fees 85,000 lamports (Stage 3c: 90,000).

## D-088 — Wait out RPC rate limits; no WebSocket in the devnet demo (2026-12-23)

- **Problem.** On the public devnet RPC, account setup failed on the hosted demo. The upload sends up
  to 8 transactions at once, each confirmed over a WebSocket; the endpoint answered 429 to HTTP
  requests and to the WebSocket handshake, nothing retried, and one refusal ended the upload.
- **Decision.** `sdk/src/rpc.ts` retries 429 answers (7 tries, exponential backoff, `Retry-After`
  honoured, all requests to that endpoint pause together) and paces requests to `api.devnet.solana.com` below its
  published limits. The web demo and the auditor service use it. `rpcSubscriptions` is now
  optional: without it, `Sender` confirms by polling, with one status call for all pending
  transactions. The devnet demo leaves it out; localnet and the CLI keep the WebSocket.
- **Helius.** Requests to `devnet.helius-rpc.com` are paced to the free plan (10 per second, 1
  transaction send per second). Sends that do not fit go to the public endpoint, within its own
  limits. Reads and simulations stay on Helius, so they come from one provider.
- **Cost.** On the public endpoint alone, uploads are slower when the pace applies.
