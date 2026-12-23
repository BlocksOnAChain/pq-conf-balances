# pqcb roadmap

This page keeps every stage pointed at the same goal. Read it before starting a stage, and check
against it before merging one. The research behind each item is in [`docs/research/`](research/README.md).

## Where the project stands

- **Stage 0 is done.** Every transfer, apply and withdraw proof is verified on-chain by our
  streaming Plonky3 verifier program, and the off-chain attestor is gone. The live site at
  <https://pq-conf-balances-five.vercel.app> runs this build on devnet (D-035, D-037).
- **Stage 1 is done.** The proof parameters now reach 128 bits *conjectured* (75 *proven*) in
  Plonky3 0.8.0's own soundness calculator, checked in CI; earlier parameters rated about 98–101
  conjectured and 74 proven. Fewer transactions, lower verifier compute and a size-agnostic SDK
  came with it. Devnet runs a new verifier next to the Stage 0 one (D-038 to D-041).
- **Stage 2 is done.** Apply consumes exactly the pending entries its proof was made for; X-Wing
  replaces the custom KEM combiner; pair secrets derive from the seed; a single transfer can be
  disclosed with its note key; one wallet approval covers each apply, transfer or withdraw, and the
  rent of an abandoned operation goes back to the wallet (D-042, D-044 to D-050); `/demo` shows all
  of it on devnet (D-051 to D-055).
- **Stage 3a is done** (client only, D-061 to D-066): 9 wallet approvals for the whole `/demo`
  instead of 13.
- **Stage 3b is done** (own code only, D-067 to D-073): smaller proofs, per-kind parameters at
  the same 128 / 75 bits, cheaper verification and `InitTail`. On devnet a first payment takes 16
  transactions instead of 18 and a withdraw 12 instead of 15 (`oneclick_devnet_v1_stage3b`).
- **Stage 3c is done** (devnet-demo exception to the no-patching rule, D-075 to D-077): two
  changes to Plonky3's proof format, one salt per Merkle leaf and the randomisation polynomial R
  committed in the trace tree. No cryptographer has reviewed them, and the mainnet design basis
  stays the unmodified format. On devnet a first payment takes 14 transactions and a withdraw 10
  (`oneclick_devnet_v1_stage3c`). Proven 128-bit security, proof aggregation and 12 KB transactions still wait on upstream
  work: see [What we are waiting for](#what-we-are-waiting-for).
- **Stage 4 is done** (no circuit or verifier change, D-079 to D-087): every non-proof byte
  (recipient payload, on-chain encrypted balance, channel payload) is bound into the proof's
  context; the account stores its balance opening encrypted under a seed-derived key, so the 24
  words alone restore it; an owner-set inbox policy (open, allow-list, closed); the first transfer
  opens the channel and the `OpenChannel` instruction is removed; six attack-lab cases. On devnet a first payment takes 13 transactions (1 of them a channel
  transaction, signed in 1 wallet transaction) and a withdraw 10 (`oneclick_devnet_v1`); new pqcb
  program `DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd`, verifier unchanged. Summary in
  [`system-and-costs.md`](system-and-costs.md).
- Everything runs on devnet or localnet.

## The goal

**Confidential balances on Solana that are post-quantum on every layer, and good enough to take to
mainnet.** The devnet deployment is the working base for that.

"Post-quantum on every layer" means:
- **Hidden amounts:** hash commitments. Nothing a quantum computer can open.
- **Proofs:** hash-based STARK proofs (Plonky3); today at 128 bits conjectured and 75 bits proven in Plonky3 0.8.0's own soundness calculator (D-038).
- **Encryption:** ML-KEM, combined with X25519.
- **Spending rights:** proved inside the proof, not by an elliptic-curve signature.
- **Proof checking:** done on-chain by our own program. There is no trusted checker.

## Rules every stage must follow

1. **Stay post-quantum.** Nothing elliptic-curve in the trust path: no Groth16 wrapper, no
   ECDSA- or Ed25519-signed shortcuts.
2. **No trusted party as the root of trust.** No trusted setup, no attestor, no server or enclave
   that proves for users.
3. **Proving happens on the user's device.** No secret data leaves it.
4. **Devnet works at every point.** Each stage ships side by side with the old version (a new
   program or verifier ID and a new token), then the site switches over. Rollback means switching
   back.
5. **Measure before claiming.** Every number shown comes from `bench/results.json`. Estimates are
   labelled as estimates.
6. **Record every deviation from the spec as it happens.** Add a short `docs/DECISIONS.md` entry per
   change. The full docs and site rewrite happens at the end.
7. **Group proof-format changes into one stage,** so users start with fresh balances as few times as
   possible.
8. **The current work comes first.** A new idea that isn't on this page goes into the parking lot
   below, not into the current stage.

## How each item is labelled

- 🛡 **PQ / security:** makes the design stronger, more post-quantum, or makes our security claim
  true.
- ⚙ **Improvement:** cost, speed, transaction count, user experience or features. Security stays the
  same.
- ⚠ **Needs care:** an improvement that touches security-critical code. It needs extra review, and
  possibly a cryptographer's sign-off or an audit.

"Measured" below means measured in this repository.

## Stages

### Stage 0: on-chain proof checking on devnet (done)

| Item | Type | Status |
|---|---|---|
| Verify every proof on-chain with the streaming verifier, and remove the off-chain attestor | 🛡 | **Done.** Deployed blue/green on devnet: pqcb `Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu`, verifier `H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd`. The old attestation build `FxX2sBqu9eLBDYsRm2233GMvNn8ctGxbTfM4xB4r6nSd` stays deployed for rollback (D-037) |

**Why it matters:** this removes the last trusted party. It is the biggest post-quantum step so far.
**Result:** devnet e2e with v1 transactions: apply 19, transfer 21 (including 3 channel-open
transactions), apply 20, withdraw 16; all five attacks rejected (`e2e_devnet_v1_stage0`,
`attacks_devnet_v1_stage0` in `bench/results.json`; D-037).

### Stage 1: honest, leaner proofs (done)

| Item | Type | Status |
|---|---|---|
| 128-bit fix: degree-5 extension field, blowup 128, 16 queries, grinding at four points (queries 20 bits; batch combination, FRI commit and out-of-domain 8 bits each) | 🛡 | **Done.** 128 bits conjectured, 75 proven, per Plonky3 0.8.0's calculator, for all three circuits (D-038) |
| Security test in CI that fails below 128 bits conjectured | 🛡 | **Done.** `circuits/tests/security.rs` |
| Corrected security wording on the site and in the docs: conjectured against proven | 🛡 | **Done.** Proof system, known limitations, README, design doc |
| Quick win: final FRI polynomial 8 → 32; chunk size from real transactions (3,866 B per verify chunk at 4 KB) | ⚙ | **Done** (D-039, D-040) |
| Compute cleanup C1: no RNG in the verifier, transcript pattern hash without string formatting | ⚙ | **Done.** Differential tests: 5,358 native and 186 SBF cases, 0 mismatches (D-039) |
| SDK works at any transaction size: size read from feature gates, chunks sized from real transactions, verifier costs generated from the Rust constants | ⚙ | **Done.** 8 KB tested in LiteSVM (D-040) |
| Fold the state change into the last verify transaction, always when it fits (apply too) | ⚙ | **Done** (D-040) |

**Result on devnet, Stage 1 build** (v1, new verifier `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp`, pqcb
unchanged): apply 17, transfer 20 (including 3 channel-open transactions), apply 17, withdraw 15;
was 19 / 21 / 20 / 16. All five attacks rejected (`e2e_devnet_v1_stage1`, `attacks_devnet_v1_stage1`; D-041).
LiteSVM at 4 KB: 16–17 / 17 / 14–15; at 8 KB: 9 / 10–11 / 8 (D-039).
**Known cost:** slower browser proving. Median of 5 runs, headless desktop Chrome, same machine:
transfer 1.4 s, apply 2.6 s, withdraw 0.7 s, against 0.4 / 0.9 / 0.5 s for Stage 0; Chrome's memory
rises by about 450 MB while proving, against about 130 MB (`browser_prove_bench` in
`bench/results.json`). Phones are not measured.
Research: [`pq128-prep.md`](research/pq128-prep.md), [`tx-reduction.md`](research/tx-reduction.md),
[`tx-size-12kb.md`](research/tx-size-12kb.md).

### Stage 2: user experience and robustness, plus ideas from Helius (done)

| Item | Type | Status |
|---|---|---|
| Fix Apply: incoming payments during upload no longer block it (fixed pending slots) | ⚙ | **Done** (Stage 2a, D-042). The account stores pending note commitments in 8 slots; Apply proves the oldest n and a deposit amount, and later arrivals stay pending. Circuit and verifier unchanged. Devnet: new pqcb `ASzhSQu8Uj2y4jNh8Y1CWWxP4SCeE7U6mYN42QgyAtjv` with verifier `3EML…`; the mid-upload race test passes there (`race_devnet_v1`) |
| One-click transfers: one wallet approval for the whole upload | ⚙ | **Done** (Stage 2c, D-048). SDK `oneClick: { wallet }` on apply, transfer and withdraw: one wallet-standard `signTransaction` request funds a per-operation in-memory session key with the exact budget (Stage 4, D-082: a first transfer opens the channel inside the `Transfer`, no OpenChannel); the session key pays every upload transaction and sweeps every lamport back. Measured on devnet: 1 wallet request per operation, every session key swept to 0, fees 65,000–85,000 lamports per operation (`oneclick_devnet_v1`) |
| Recover the rent of an abandoned one-click operation | ⚙ | **Done** (Stage 2c.1, D-050). Verify sessions and proof buffers record the funding wallet as refund address, which may also close them; `recoverAbandoned` / `pqcb recover` take the rent back in one wallet request. Devnet: an abandoned operation's net loss fell from the whole budget (172,924,925 lamports down before recovery) to 479,600 lamports (`oneclick_devnet_v1.abandoned`). New verifier and pqcb program IDs (blue/green) |
| X-Wing standard key combiner, replacing our custom combiner | 🛡 | **Done** (Stage 2b, D-044, D-047). draft-connolly-cfrg-xwing-kem-11 (an individual draft) via RustCrypto `x-wing` 0.1.1, used as released. Channel payload 1,169 B, still 3 channel-open transactions on devnet (`e2e_devnet_v1`) |
| Stateless sender→recipient secret, derived from the user's root key | ⚙ | **Done** (Stage 2b, D-045). A wallet restored from the seed reuses its channels (devnet: second transfer, 0 channel transactions, `restore_devnet_v1`). The balance opening still has to be backed up |
| Reveal a single transfer to an auditor without revealing the others | ⚙ | **Done** (Stage 2b, D-046). SDK `exportDisclosure` / `verifyDisclosure`, CLI `disclose` / `verify-disclosure`; no circuit or program change |
| Show all of the above in the demo, step by step | ⚙ | **Done** (showcase, D-051 to D-055). `/demo` runs every item above on devnet in ten steps (`demo_browser_devnet_showcase`) |

**Done when:** all of the above run on devnet, and the site's flow still works end to end.
Research: [`pq-design-comparison.md`](research/pq-design-comparison.md) §5,
[`single-tx-pq-transfer.md`](research/single-tx-pq-transfer.md) §6.

### Stage 3: fewer transactions and approvals (3a, 3b, 3c done)

Limited to our own code (D-059), with one exception: Stage 3c changes Plonky3's proof format for
the devnet demo only (D-075). Candidates are in the research docs
([`docs/research/`](research/README.md)).

**Stage 3a done (client only, D-061 to D-066).** The SDK signs each transaction once, folds the first
upload chunk and configure's two instructions, and plans verify uploads with a landing-order search
and a queries-per-fold choice. On devnet with the production programs: 9 wallet approvals for the
whole `/demo` instead of 13 (`demo_browser_devnet_stage3a`), configure 1 approval, and a first payment
of 18 transactions instead of 19 (`oneclick_devnet_v1_stage3a`). The Init+tail plan needs a program
change and moves to Stage 3b.

**Stage 3b done (D-067 to D-073).** One proof-format change,
grouped into one stage (rule 7). It runs on new pqcb and verifier IDs (`AnrheJu2…7utMjHwb`,
`6n9qrRy7…NDL7H`); the Stage 2c.1 pair stays deployed for rollback.

| Item | Type | Status |
|---|---|---|
| P3: degree-4 Poseidon2 constraints with 16 S-box auxiliary columns; 8 quotient chunks instead of 16; widths 95 / 95 / 71 | ⚠ | **Done** (D-067). Same statement; an independent review of the constraints found it sound |
| Proof parameters per kind: blowup 256, 14 queries; withdraw final FRI polynomial 64; salt 5 field elements; vk label v2 with the AIR revision | 🛡 ⚙ | **Done** (D-068). 128 conjectured / 75 proven per kind (`circuits/tests/security.rs`). Browser apply proving +1,965 ms against Stage 3b.1, 35 ms inside the 2 s rule (Apple M4; a slower device is not measured) |
| C2 hand-written proof decoders; C1 one AIR build per verify step | ⚠ | **Done** (D-069). Parse differential 839,489 cases, 0 mismatches. The one `unsafe` is kept; Plonky3 upgrades rerun the differentials first (D-072) |
| `Machine::eval` split into heap-backed sections (SBF stack frame) | 🛡 | **Done** (D-070). No linked function over the 4,096-byte frame |
| `InitTail`: the proof's tail chunk lands in Init's transaction | ⚙ | **Done** (D-071). Saves one transaction at 12 KB on LiteSVM, none at 4 KB |

**Result on LiteSVM** (`bench/results.json` `stage3b."3b.5"`, 20 proofs per kind with the final
verifier cost bounds, pqcb instruction not counted): proofs of 50,001 / 53,228 / 41,816 B mean;
13–14 / 14–15 / 11–12 transactions at 4 KB (Stage 1: 16–17 / 17 / 14–15, D-039); 5 / 6 / 4 at
12 KB with `InitTail`. Verifier
compute per proof in the planned 4 KB flows of the 3b.3 build: 4.52–4.54M / 5.13–5.20M /
3.77–3.79M CU (`stage3b."3b.3"`; 3b.4 did not re-measure the totals).
**Devnet record** (pqcb `AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb`, verifier `6n9qrRy7XyEbqaMVMBDBquNssaabNuPfEyf2dTGNDL7H`; `oneclick_devnet_v1_stage3b`, `e2e_devnet_v1_stage3b`,
`demo_browser_devnet_stage3b`): one-click apply 14, first payment 16 (2 channel), known recipient
14, apply notes 16, withdraw 12 transactions (Stage 3a 17 / 18 / 16 / 17 / 15); proofs of 50,756 /
52,868–53,668 / 42,002 B; max verifier CU in one transaction 1,168,872; `/demo` 9 approvals,
11,472,525 lamports per full run; 5 / 5 attacks rejected. `InitTail` was forced once by a test
script (11 transactions for a withdraw); in the LiteSVM 4 KB flows it saved no transaction, so the
planner, which takes it only when it saves one, did not use it there.

**Stage 3c done (D-075 to D-077).** A devnet-demo exception to D-049/D-058, granted by the user for
these two changes only: the format is no longer upstream Plonky3's, so these proofs would not plug
into upstream aggregation or recursion, and the mainnet design basis stays the unmodified format.
A new verifier runs under the live pqcb program (`2UwaFCm4…6Fc14fnw9`); the pqcb build is
byte-identical to the live one, so it was not redeployed, and verifier `6n9qrRy7…NDL7H` stays
deployed for rollback.

| Item | Type | Status |
|---|---|---|
| P1: one salt per hashed Merkle leaf instead of one per matrix (`p3-merkle-tree` `hiding_mmcs.rs`) | ⚠ | **Done** (D-075). Not reviewed by a cryptographer; open [U] items in D-075 |
| P2: the randomisation polynomial R committed in the trace's Merkle tree (`p3-commit`, `p3-fri` `hiding_pcs.rs`, `p3-uni-stark`); layout 2, vk labels `-lay2` | ⚠ | **Done** (D-076). Not reviewed by a cryptographer; open [U] items in D-076. A test checks that a verifier rejects a proof whose R opening is skewed (`p2_r_batch.rs`) |
| Final verifier cost bounds; WASM prover rebuilt; browser prove time | ⚙ | **Done** (D-077). Thinnest margin 6.0 %; browser medians 1,675 / 3,290 / 911 ms (`stage3c."3c.3".browser_clean`, Apple M4) |

**Result on LiteSVM** (`bench/results.json` `stage3c."3c.3"`, 20 proofs per kind with the final
verifier cost bounds, pqcb instruction not counted): proofs of 41,695 / 44,517 / 34,069 B mean;
11–12 / 12 / 9–10 transactions at 4 KB; 4 / 5 / 4 at 12 KB with `InitTail`; verifier compute per
proof in the planned 4 KB flows 4.10M / 4.74M / 3.33M CU mean; at most 1,289,977 CU in one
transaction over 900 flows.
**Devnet record** (pqcb `AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb`, verifier
`2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`; `oneclick_devnet_v1_stage3c`, `e2e_devnet_v1_stage3c`,
`demo_browser_devnet_stage3c`): one-click apply 12, first payment 14 (2 channel), known recipient
12, apply notes 12, withdraw 10 transactions; proofs of 41,362 / 44,210–44,978 / 33,535 B; max
verifier CU in one transaction 1,195,302; `/demo` 9 approvals, 11,277,525 lamports per full run;
5 / 5 attacks rejected.

### Stage 4: hardening with no circuit or verifier change (done)

**Stage 4 done (D-079 to D-087).** Ideas from the v1 kit and the native-verifier proposal, built
without touching circuits, prover or verifier: the deployed verifier `2UwaFCm4…6Fc14fnw9` is reused
and only a new pqcb program is deployed (`DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd`,
`devnet_deploy_stage4`).

| Item | Type | Status |
|---|---|---|
| ctx v2: the proof context binds the recipient payload, `decryptable_state` and the channel payload | 🛡 | **Done** (D-079). A swapped payload fails with `ProofInvalid`; sixth attack `payloadSwap` rejected on devnet (`attacks_devnet_v1`, 6 / 6) |
| On-chain encrypted balance opening; seed-only restore | 🛡 | **Done** (D-080). 700-byte account `pqcbACC3` (`stage4."4.A".confidential_account`) |
| Inbox policy Open / AllowList(4) / Closed (`SetInboxPolicy`) | 🛡 | **Done** (D-081). Owner-signed with Ed25519 (liveness only); an Open inbox still accepts zero-value notes |
| First transfer opens the channel; `OpenChannel` removed | ⚙ | **Done** (D-082). First payment 13 transactions incl. 1 channel transaction, 1 wallet transaction (was 14, 2 channel, 2) |
| Site copy, demo fixes, research section, badge placement, data refresh | ⚙ | **Done** (D-083 to D-087) |

**Devnet record** (`oneclick_devnet_v1`, `e2e_devnet_v1`, `demo_browser_devnet_stage4`): one-click
apply 12, first payment 13 (1 channel), known recipient 12, apply notes 12, withdraw 10
transactions; proofs of 42,514 / 43,954–44,722 / 33,151 B; max verifier CU in one transaction
1,194,665; `/demo` 9 approvals, 13,356,675 lamports, 212 checks; 6 / 6 attacks rejected. Report:
[`system-and-costs.md`](system-and-costs.md).

## What we are waiting for

Four things would lower the cost per operation or raise the proven security level. Proven 128
needs nothing upstream; it is deferred because, without aggregation, it costs too many
transactions. Aggregation depends on upstream Plonky3; 12 KB transactions and a native STARK-verify syscall depend on Solana (SIMD-0784, now a discussion; no syscall SIMD exists).
pqcb does not patch or fork third-party code to get there (D-058); the Stage 3c demo-only format
changes would be dropped for any of these paths (D-075).

### Proven 128-bit security (D-056)

- **Today:** 128 bits conjectured / 75 proven (`bench/results.json` `security`).
- **What it costs, measured:** proven 128 roughly doubles proof size, and so roughly doubles the
  transactions per operation. The measured proven-128 option (degree-8 field, 32 queries) has
  proofs of 125,109–147,870 B (`proven128_tier_offchain`), against 33,151–44,722 B for the
  current proofs on devnet (`e2e_devnet_v1`).
- **What it needs:** the same field with 34 queries instead of 16 and a little more grinding
  (worked out against the Stage 1 to 3a parameters; not redone for Stage 3b's blowup 256).
  Proofs of 114 / 121 / 104 KB (transfer / apply / withdraw), about 29–31 / 31–33 / 27–28
  transactions at 4 KB, and about 3–4 confidential transfers per block instead of about 7:
  all estimate (research doc, `proof-security-and-aggregation.md` §4).
- **From whom:** nothing upstream for the direct path itself; it is deferred because it is only
  affordable with aggregation, below.
- Research: [`proof-security-and-aggregation.md`](research/proof-security-and-aggregation.md) §4.

### Proof aggregation (D-057)

- **What it gives:** one combined proof of about 283 KB for a whole batch; at proven 128 and a
  batch of 64, about 1.2 transactions per transfer at 4 KB and about 94 transfers per block: all
  estimate (research doc, `aggregation-proven128-path.md` §1 and §7).
- **What it needs, from upstream Plonky3 recursion:** (1) combining private (zero-knowledge) proofs
  on our field; (2) accepting the extra grinding steps proven 128 needs (capped at 115 proven
  today, estimate (research doc, `aggregation-proven128-path.md` §3)); (3) a wider internal hash
  output (capped at 123 proven today, estimate (research doc, same section));
  (4) BabyBear degree-5 support; (5) a security calculator for combined proofs; (6) final releases
  (it depends on Plonky3 0.9.0-rc.2); (7) an audit.
- **From Solana:** nothing new. Aggregation works with today's 4 KB transactions; 12 KB
  transactions only reduce the count further.
- Research: [`aggregation-proven128-path.md`](research/aggregation-proven128-path.md) §3–§4,
  [`proof-security-and-aggregation.md`](research/proof-security-and-aggregation.md) §5.

### 12 KB transactions (D-060)

- **What it gives:** about 7–8 / 8 / 7 transactions per transfer / apply / withdraw instead of
  16–17 / 17 / 14–15 at 4 KB in the same Stage 1 LiteSVM test: estimate (LiteSVM logs
  `bench/stage1/flow12k_*.log` and `flow4k_*.log`, [`tx-size-12kb.md`](research/tx-size-12kb.md);
  not in `bench/results.json`). It does not raise transfers per block: at 12 KB, compute (1.4M CU
  per transaction) is the limit. With the Stage 3c build, LiteSVM measured 4 / 5 / 4 at 12 KB
  (with `InitTail`) against 11–12 / 12 / 9–10 at 4 KB (`stage3c."3c.3"`).
- **What it needs, from Solana:** a larger transaction size. SIMD-0784 ("Increase TxV1/TxV2 Size
  Limit to 12288 Bytes", PR #784, opened 2026-12-20) was closed unmerged on 2026-12-22 and continued
  as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787), so no live proposal is behind it (D-065). The SDK reads the transaction size from
  the cluster (D-040), so no pqcb code change is needed when a cluster accepts it.
- Research: [`proof-security-and-aggregation.md`](research/proof-security-and-aggregation.md) §3,
  [`tx-size-12kb.md`](research/tx-size-12kb.md).

### Native STARK-verify syscall

- **What it gives:** one native call replaces the streaming verifier's 4.10M / 4.74M / 3.33M CU
  per proof (mean, `stage3c."3c.3".kinds.*.verifier_cu_per_proof`), the five cost-only Plonky3
  patches and the hand-written decoder. It saves no transaction at 4 KB (bytes bind) and gives
  4 / 4 / 3 at 12 KB (projection from the byte model, research page "Why an operation takes several
  transactions"). Proof bytes, the temporary session account and sequential latency stay.
- **What it needs, from Solana:** a SIMD and implementations in Agave and Firedancer that can take
  pqcb's AIR as data with matching field, hash and FRI parameters. No SIMD exists.
- Research: `/research/native-verifier/` (web app content `apps/web/content/research/native-verifier.md`).

## Before mainnet (not scheduled)

Found by [`stark-in-snark-and-migration.md`](research/stark-in-snark-and-migration.md). Not needed
for the devnet demo; each must be settled before a mainnet deployment.

| Item | Type | Severity | What to do |
|---|---|---|---|
| **Transfer-hook mints.** pqcb's `transfer_checked` CPI passes four fixed accounts (source, mint, destination, authority; `programs/pqcb/src/util.rs:160`) and no extra accounts, so deposit and withdraw would likely fail on an underlying mint with a transfer hook that needs accounts (estimate; a LiteSVM hook-mint test settles it). Devnet demo mint: not affected. Each demo run creates a classic SPL Token mint (`createTestMint`, `sdk/src/spl.ts:45`), which cannot carry Token-2022 extensions; read-only check at devnet slot 535948011: the underlying mints of the Stage 3a records (`E3S8E3QkuBWvtbyP1Bu3r8WrXYnQ7t1Qrg7kk2TxH763`, `2waV1bTBBK4jSHyw8NGaKDWw9tPVgoCU7fqgK2RBP7mT`) are owned by `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`, 82-byte accounts, no extensions, so no transfer hook. Research: [`stark-in-snark-and-migration.md`](research/stark-in-snark-and-migration.md) | ⚙ | Medium (functional) | Pass the hook's extra accounts, or refuse hook mints at pqcb mint creation |
| **Permanent-delegate mints.** A Token-2022 permanent delegate can transfer and burn from any account of the mint, the pqcb vault included, and the vault backs every holder. Devnet demo mint: not affected (same check: classic SPL Token mints, no extensions, so no permanent delegate). Research: [`stark-in-snark-and-migration.md`](research/stark-in-snark-and-migration.md) | 🛡 | High for mainnet | Refuse such mints at pqcb mint creation, or document that holders fully trust the issuer |
| **Migration from Token-2022 confidential transfers.** A new program is required: Token-2022 accepts proofs only from the native ZK ElGamal program. Every path available today reveals the migrated amount once. Data already published under ElGamal cannot be fixed. Research: [`stark-in-snark-and-migration.md`](research/stark-in-snark-and-migration.md) | 🛡 | Design | Public bridge first (the amount is revealed once); issuer-mediated batch second, for regulated issuers |

## Not doing (and why)

| Idea | Reason |
|---|---|
| Groth16 wrapper for single-transaction transfers | Not post-quantum |
| Proving on servers or in enclaves | The server sees users' secrets. The spec forbids it |
| Attester fast path, even one with a post-quantum signature | Trust-based. Could only ever be an optional, clearly labelled extra |
| Shared note tree and nullifiers (Helius's model) | Adds global shared state and heavier proofs. Only relevant if hiding senders and recipients becomes a goal |
| Keys derived from an Ed25519 signature | The spec forbids it. Keep the rule; correct the stated reason in the docs (see [`single-tx-pq-transfer.md`](research/single-tx-pq-transfer.md) R5) |

## Parking lot

- Phone proving time (not measured).
- Single-transaction calls from other programs, by consuming an already-verified session.
- Combined "receive and pay" proof (about 36 → about 18 transactions for an active user, estimated).
- Re-plan the tail units (F→P chain): about 1 transaction less per operation, estimated
  ([`tx-size-12kb.md`](research/tx-size-12kb.md)). The other half of this item, an Init
  transaction that also runs verification units, is built in Stage 3b as `InitTail` (D-071).

## Deviations recorded

Each deviation from the spec gets a short `DECISIONS.md` entry when it happens:
128-bit parameters and the security wording (D-038) · quick win and compute cleanup (D-039) ·
size-agnostic SDK (D-040) · Apply pending slots (D-042) · X-Wing (D-044) · stateless pair secret
(D-045) · selective disclosure (D-046) · one-click (D-048, D-050) · no third-party patches (D-049,
D-058) · 12 KB projections (D-060) · Stage 3b: P3 degree-4 constraints (D-067), per-kind
parameters, salt 5 and vk label v2 (D-068), C2 decoders and C1 (D-069), `Machine::eval` stack fix
(D-070), `InitTail` (D-071), Plonky3 upgrade rule and the kept `unsafe` (D-072) · Stage 3c: devnet-demo exception, one
salt per Merkle leaf (D-075), R in the trace tree (D-076), final cost bounds and devnet round
(D-077) · Stage 4: ctx v2 (D-079), on-chain encrypted balance opening (D-080), inbox policy
(D-081), channel opened by the first transfer (D-082), site copy (D-083), demo fixes and privacy
scan (D-084), research section (D-085), badge placement (D-086), site data refresh (D-087). Not yet written up: the corrected reason for the Ed25519 rule.

## Sources

In [`docs/research/`](research/README.md):
- [`pq128-prep.md`](research/pq128-prep.md)
- [`tx-reduction.md`](research/tx-reduction.md) (including its revision section)
- [`pq-design-comparison.md`](research/pq-design-comparison.md)
- [`single-tx-pq-transfer.md`](research/single-tx-pq-transfer.md)
- [`pq-elgamal-replacement.md`](research/pq-elgamal-replacement.md)
- [`tx-size-12kb.md`](research/tx-size-12kb.md) (what-if: 12 KB transactions)
- [`proof-security-and-aggregation.md`](research/proof-security-and-aggregation.md)
- [`aggregation-proven128-path.md`](research/aggregation-proven128-path.md)
- [`stark-in-snark-and-migration.md`](research/stark-in-snark-and-migration.md) (SNARK wrap and
  migration from Token-2022; source of the before-mainnet list)

Stage 0 build record: `docs/DECISIONS.md` D-033 to D-037.
