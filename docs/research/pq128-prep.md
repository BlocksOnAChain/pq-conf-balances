# pq128-prep: groundwork for the 128-bit parameter fix

Proposal · devnet demo · not audited. Preparation only: localnet and LiteSVM, no devnet
transaction.

**Status.** This work was done on an experimental branch based on the Stage 0 code (commit
`3be589d`, before the devnet switch). That branch is **not merged**. Stage 1 of the
[ROADMAP](../ROADMAP.md) is porting the code to main and regenerating every number into
`bench/results.json`; until then the numbers below are research measurements, not the deployed
system's. The deployed parameters are the "old" column: about 98–101 bits conjectured and 74 bits
proven.

- Evidence (on the experimental branch): logs in `bench/pq128-prep/logs/`, LiteSVM JSON in
  `bench/verifier-cu/exp-results/`, browser/native JSON in `bench/pq128-prep/`.
- Files cited below that are not on main yet: `circuits/tests/security.rs`,
  `apps/web/scripts/pq128-browser-prove.mjs`, the unit `Z` in the streaming verifier.
- Markers: [M] measured on that branch. [M-x] measured on another experimental branch. [E] estimate.
  [U] unverified.

## TL;DR

- **The new config fits the Solana limits, but only after one verifier change.** With ext5 the
  apply transcript unit T took **1,493,896 CU [M]**, over the 1.4M limit. I moved one computation,
  the AIR's periodic columns at zeta, out of T into a new unit Z. That computation reads only zeta
  and the AIR, never the Fiat-Shamir challenger, and the function is the same. After the split the
  largest unit is apply C at 1,171,750 CU [M]. The largest LiteSVM transaction is 1,253,066 CU [M],
  and the largest on the local validator is 1,214,726 CU [M]. Peak heap is 230,944 B of 262,144 [M].
- **Transactions per operation go down by 1** (v1, SBPF v3, Agave 4.4.2 local validator, CLI e2e)
  [M]: transfer 19 → **18**, apply 19 → **18**, withdraw 16 → **15**. Proofs are 6–9 % smaller.
- **Proving is slower.** Headless Chrome, Web Worker, median of 5 [M]: transfer 564 → 1,356 ms
  (2.4×), apply 797 → 2,514 ms (3.2×), withdraw 330 → 608 ms (1.8×). Peak browser RSS rises by
  about 130 → 440 MiB above idle. This is the main cost of the fix.
- **Tests.** Native differential: 5,700 cases, 0 mismatches. SBF differential: 198 cases, 0
  mismatches. Verifier security tests 8/8. Cargo workspace 33/0 (31 old + 2 new). SDK 18/18. CLI
  e2e passes, including the supply check. CLI attacks: 5/5 rejected. All [M].
- **Security gate** `circuits/tests/security.rs` passes at the new config: conjectured 128, proven
  75 for all three circuits. It fails at the old config (conjectured 99 / 98 / 101) [M].
- **Effort for the real fix:** about 2.5–3.5 working days [E], medium-high confidence. The code
  change is done here. Most of the work is regenerating numbers, docs, and the blue/green devnet
  rollout.
- **Blockers:** none found. Watch items: browser prove time and memory on slower devices
  [U, not measured]; apply heap at 88 % of the frame; real-devnet CU [U, settled by the Stage 1 devnet rollout].

## Item 1: on-chain verifier at the new settings

### What changed (diff 3be589d..d8a69d9, excluding results and logs)

| File | Change |
|---|---|
| `circuits/src/config.rs` | `Challenge = BinomialExtensionField<Val, 5>`. `NUM_RANDOM_CODEWORDS = 5`: p3-fri 0.8.0 `HidingFriPcs` requires at least the extension degree (`hiding_pcs.rs:158, 325`). Batch/commit PoW come from params, and `.with_ood_proof_of_work_bits(p.ood_pow_bits)`. |
| `circuits/src/params.rs` | `ProofParams` gains `batch_pow_bits`, `commit_pow_bits`, `ood_pow_bits` (serde default 0). `DEFAULT_PARAMS`: log_blowup 7, grinding 20, target 128 → 16 queries, 8/8/8. Label suffix `-p8.8.8`. |
| `bench/verifier-cu/streaming/src/config.rs` | Same field/PoW changes, plus a compile-time size check against the circuits `Challenge`. |
| `bench/verifier-cu/streaming/src/state.rs` | **Latent bug fixed:** `read_chs`/`write_chs` used a hard-coded 16-byte stride while `wr_ch` writes 4·D bytes. With ext5 that would overlap entries. Now `CH_BYTES = 4·D`. `MAX_NQ` 32 → 24, so ro/folded still fit and `DATA_OFF` stays 13,024 (16 queries used). New unit id `U_Z = 27`. |
| `bench/verifier-cu/streaming/src/units.rs` | `unit_t` no longer calls `periodic_at`. New `unit_z` calls it with the same inputs (`t.zeta`, initial trace domain from `t.degree_bits`) and stores the result in `TOut.periodic_values`. |
| `bench/verifier-cu/streaming/src/processor.rs` | Z in `required_units` (after T), `ready(Z)=T done`, `ready(C)=T and Z done`, `run_unit(Z)` rewrites the TOut blob (TOUT_CAP check kept), `Costs.z`. **COSTS refit** from 5 proofs per kind (max + 6 %, rounded up to 5k). |
| `sdk/src/stream.ts` | Line-by-line port: `NUM_QUERIES = 16`, `U_Z`, required/ready/cost, new COSTS. Fixture regenerated (`sdk/test/fixtures/stream-plan.json`). `stream.test.mjs` stall test: budget 1.25M → 1.2M. Every apply unit now fits 1.25M, so the stall is provoked below apply's largest bound. |
| `bench/verifier-cu/{program,harness-x,stream-harness}` | Compile-level follow-ups (struct fields, unit name "Z"). |
| `circuits/benches/sweep.rs` | `config.extension_degree` was hard-coded `4`. It now comes from `Challenge`, plus the PoW sites and an honest `security_model`. |
| `sdk/wasm/{web,node}/pqcb_prover_bg.wasm` | Rebuilt by `pnpm build:wasm` at the new config. |

The pqcb program source is unchanged. It checks a Verified session and the public values, never
the proof format (`programs/` is not in the diff). `flow.rs` passes against the rebuilt verifier.

### Per-unit CU and heap (LiteSVM, SBPF v3, devnet feature set, each unit alone, max over 5 proofs) [M]

Old = 3be589d `exp-results/streaming-units*.json`. New = same harness on this branch
(`units-{0,1,2}.log`).

| Unit | transfer old → new | apply old → new | withdraw old → new |
|---|---|---|---|
| T | 1,024,313 → **1,002,864** | 1,262,697 → **1,012,577** | 1,085,406 → 916,501 |
| Z (new) | — → 367,061 | — → 603,245 | — → 288,682 |
| C | 806,067 → 957,242 | 970,380 → **1,171,750** | 704,287 → 827,927 |
| R0 / R1 / R2 | 202k / 621k / 668k → 242k / 616k / 709k | 207k / 626k / 672k → 247k / 622k / 714k | 191k / 490k / 657k → 225k / 495k / 692k |
| M0 / M1 / M2 | 353k / 465k / 799k → 316k / 396k / 670k | 378k / 490k / 824k → 336k / 417k / 691k | 328k / 404k / 774k → 299k / 353k / 654k |
| F (per unit, 6 queries) | 400,628 → 456,333 (3 units, was 4) | 468,153 → 542,072 | 366,794 → 422,904 |
| P0 / P1 / P2 | 361k / 304k / 230k → 329k / 287k / 227k | 386k / 329k / 255k → 350k / 307k / 249k | 336k / 278k → 311k / 269k |
| H | 69,180 → 66,404 | 71,498 → 68,210 | 64,168 → 62,204 |
| **max unit** | 1,024,313 (T) → 1,002,864 (T) | 1,262,697 (T) → 1,171,750 (C) | 1,085,406 (T) → 916,501 (T) |
| **peak heap** | 111,168 → 115,680 | 214,800 → **229,552** | 109,056 → 92,848 |

Before the Z split, ext5 T measured transfer 1,255,073, **apply 1,493,896 (> 1.4M)**, and withdraw
1,095,747 [M] (first `units` run, before commit `8dbcd8e`). No unit exceeds 1.4M CU or 256 KiB
heap after the split.

New static bounds (processor.rs and stream.ts, identical):

| | t | z | c | r[0..2] | m[0..2] | f_base + f_q·n | p | h |
|---|---|---|---|---|---|---|---|---|
| transfer | 1,065,000 | 390,000 | 1,015,000 | 260k/655k/755k | 335k/420k/715k | 180,000 + 52,000·n | 350k/305k/245k | 75,000 |
| apply | 1,075,000 | 640,000 | 1,245,000 | 265k/660k/760k | 360k/445k/735k | 195,000 + 64,000·n | 375k/330k/265k | 75,000 |
| withdraw | 975,000 | 310,000 | 880,000 | 240k/525k/735k | 320k/375k/695k | 160,000 + 49,000·n | 335k/290k | 70,000 |

Largest bound: 1,245,000 (apply C), under the 1,380,000 WriteStep budget.

### Full flows, real limits (LiteSVM, v1 1.4M CU / 256 KiB, 3,800 B chunks, budget 1.38M, 5 proofs × 15 orders per kind) [M]

| Kind | planned txs old → new | max-grid planned old → new | in-order old → new | max CU / tx old → new | max heap old → new | proof bytes old → new |
|---|---|---|---|---|---|---|
| transfer | 19 → 18–19 | 18 → **17** | 24 → 24–25 | 1,258,825 → 1,253,066 | 129,360 → 126,464 | 67,078–68,166 → 63,540–64,884 |
| apply | 20–21 → 19 | 19 → **18** | 27–28 → 26 | 1,268,595 → 1,234,276 | 214,800 → 230,944 | 71,494–72,262 → 65,780–68,084 |
| withdraw | 17 → 16 | 16 → **15** | 22 → 21 | 1,168,183 → 1,219,463 | 113,168 → 123,360 | 58,555–59,836 → 54,683–55,996 |

Every flow verified, every transaction OK (the harness asserts this).

### End to end on a local validator (Agave 4.4.2, `--limit-ledger-size 1000000`, v1 txs, SBPF v3 builds of the pqcb program and verifier) [M]

`pnpm pqcb demo e2e` with `PQCB_TX_VERSION=1` (`bench/pq128-prep/logs/e2e-v1.log`, written into
`results.json` `e2e_localnet_v1` / `instructions_localnet_v1`):

| Step | before (3be589d) | new | Folded | Max CU / tx (new) | pqcb ix CU | Proof B | Prove (CLI, WASM in Node) |
|---|---|---|---|---|---|---|---|
| apply (deposit) | 21 | **18** | own tx, 0 cranks | 1,177,384 | 10,739 | 64,884 | 2,870 ms |
| transfer (excl. 3 channel-open txs) | 19 | **18** | yes | 1,202,221 | 10,767 | 64,884 | 1,541 ms |
| apply (note) | 19 | **18** | yes | 1,214,726 | 11,102 | 67,700 | 3,096 ms |
| withdraw | 16 | **15** | yes | 1,175,109 | 13,624 | 54,715 | 647 ms |

Supply check OK. `e2e PASSED in 189.8 s`.

### Tests [M]

| Suite | Result | Log |
|---|---|---|
| Native differential (streaming vs `verify_kind`, 3 proofs × 3 kinds, field flips) | 5,700 cases, 81 accepted / 5,619 rejected, 0 mismatches (assert per case) | `native-streaming-tests2.log` |
| grid / logq tests | 2/2, 1/1 (LOG_QUOTIENT_CHUNKS = 3 still matches the symbolic value for heights 2..27) | same |
| SBF differential (v3 .so in LiteSVM vs reference) | 198 cases, 6 accepted / 192 rejected, 0 mismatches | `sv-sbf-diff.log` |
| Verifier security tests (LiteSVM) | 8/8 | `sv-security.log` |
| CLI attacks (local validator, v1) | 5/5 rejected: tamperedProof → ProofInvalid via the on-chain verifier, replay, redirect, drain, tooFast | `attacks-v1.log` |
| Cargo workspace (`--release`, includes `flow.rs` with the v0 verifier) | 33/0 | `cargo-workspace.log` |
| SDK (`pnpm --filter @pqcb/sdk test`) | 18/18 (after the stall-test budget change; 17/18 before) | `sdk-test.log` |

Not run on this branch: the unpatched-crates.io refcheck, the legacy (Agave 3.1.14, 1,232 B)
localnet e2e, `test:demo` / `test:site`, CLI forge, docs examples, clippy.

## Item 2: browser/WASM and native proving time

Headless Chrome/148.0.7778.168, `/lab` page, Web Worker, 5 fresh pages per config
(`apps/web/scripts/pq128-browser-prove.mjs`, JSON in `bench/pq128-prep/browser-prove-{old,new}.json`).
Old = circuits `config.rs` and `params.rs` checked out from 3be589d, WASM and web rebuilt. Same
machine, same run [M].

| Op | old median (runs) | new median (runs) | new / old |
|---|---|---|---|
| transfer | 564 ms (411–1,266) | 1,356 ms (1,278–1,926) | **2.4×** |
| apply | 797 ms (672–812) | 2,514 ms (2,500–2,647) | **3.2×** |
| withdraw | 330 ms (154–549) | 608 ms (562–907) | **1.8×** |
| peak RSS of the Chrome process tree, above idle | 128–140 MiB | 439–447 MiB | ~3.4× |

RSS is sampled every 50 ms with `ps` over the whole Chrome tree. It is a proxy, not the WASM heap.

Native (`cargo bench -p pqcb-circuits --bench sweep`, `PQCB_SWEEP=default PQCB_REPS=5`, release,
Apple Silicon) [M]:

| Op | old prove / verify | new prove / verify | new / old (prove) | proof bytes old → new (max) |
|---|---|---|---|---|
| transfer | 182.0 / 1.43 ms | 408.9 / 1.60 ms (rerun 388.2 / 1.44) | 2.2× | 68,998 → 64,692 |
| apply | 226.4 / 2.42 ms | 802.2 / 3.41 ms (rerun 801.5 / 2.69) | 3.5× | 73,542 → 68,084 |
| withdraw | 134.1 / 0.90 ms | 181.1 / 1.09 ms (rerun 186.6 / 1.02) | 1.35× | 60,476 → 56,476 |

Why slower: blowup 128 makes a 4× larger LDE than blowup 32, the ext5 arithmetic is costlier, and
there is extra grinding (3 sites × 8 bits). I did not profile the share of each [U]. Withdraw's
spread comes partly from the random grinding time. Cheaper alternative, measured off-chain only:
ext5, blowup 32, 22 queries, 8/8/8 gives transfer 73,342 B and 222 ms native, 128 conjectured,
single proof [M-x, another experimental branch, `bench/pq-alternatives/README.md` there]. That is +11 KB per proof
(≈ +3 v1 txs [E]) for roughly 40 % less prove time [E from that single run]. Its on-chain
CU/heap is [U].

## Item 3: security regression test

`circuits/tests/security.rs` (commit `bb40ba9`; dev-dependency `p3-security = "=0.8.0"`). It runs
`StarkSecurityParams::from_air` → `ConjecturedSecurity::compute_from_params` /
`ProvenSecurity::compute_from_proof` (p3-uni-stark 0.8.0) per circuit. Inputs: `DEFAULT_PARAMS`,
`config::Challenge`, `NUM_RANDOM_CODEWORDS`, degree_bits from a real proof, modulus bits =
floor(D·log2 p), collision 128, max_combo 2, hiding openings, grinding sites incl. OOD. It fails if
any circuit has conjectured < 128. CI runs it, since `cargo test --workspace --release` covers
`circuits/tests` [verified in the workflow file].

New config (`security-new.log`) [M]:
```
config keccak256-b128-g20-a8-c0-f3-p8.8.8 | ext degree 5 | modulus bits 154 | queries 16 | random codewords 5
transfer log_rows  9 degree_bits 10 | conjectured 128 | proven  75 (UDR 35, LDR 75)
apply    log_rows 10 degree_bits 11 | conjectured 128 | proven  75 (UDR 35, LDR 75)
withdraw log_rows  8 degree_bits  9 | conjectured 128 | proven  75 (UDR 35, LDR 75)
```
Old config (ext 4, NRC 4, log_blowup 5, PoW 0/0/0, set by temporary edit, then reverted;
`security-old.log`) [M]:
```
transfer ... conjectured  99 | proven 74   apply ... conjectured 98 | proven 74   withdraw ... conjectured 101 | proven 74
panicked: Plonky3-calculated security below target: ["transfer: conjectured 99 < 128", "apply: conjectured 98 < 128", "withdraw: conjectured 101 < 128"]
```
A second test prints reference rows and asserts the old config stays below 128. Ext8, blowup 128,
32 queries gives 128 / 128 for all three circuits [M].

Caveat: the calculator's result is the minimum over its terms, and the collision term is 128, so
"128" means "at least 128 on every other term". The gate checks exactly that. It says nothing about
margin.

## Item 4: how the fix rolls out (summary)

The detailed task list was handed to Stage 1. In short:

- **Port, don't merge.** Take the code changes (config, params, verifier unit Z, state stride,
  SDK planner port, security test), then regenerate every result file by script. Recommended:
  bump the transcript domain (`pqcb/v1/` → `pqcb/v2/`) so old and new proofs are explicitly
  incompatible.
- **Re-run every equivalence and attack suite** on the final code: native and SBF differentials,
  the unpatched-crates.io re-check, verifier security tests, clippy, the localnet suites
  (`pqcb demo e2e | attacks | forge`, docs examples, `test:demo`, `test:site`, `test:landing`,
  `test:browser`), and the sweep.
- **Apply the corrected security wording** (README, known-limitations, proof-system,
  implementation-design, a new DECISIONS entry that supersedes D-011's security claim). Every
  number is re-read from `bench/results.json`.
- **Estimated effort:** about 2.5–3.5 working days [E].

**Devnet rollout, blue/green (never breaks the working flow).**
1. Deploy the new verifier under a **new program ID** ("green"). Measured .so size 760,512 B [M];
   at the devnet rent rate recorded in D-037 (about 2,575 lamports per byte), programdata rent is
   about 1.96 SOL [E].
2. **Reuse the deployed pqcb program** (its source is unchanged; it checks a Verified session and
   the public values, never the proof format). The verifier binding is per mint
   (`MintConfig.verifier`, set at InitializeMint, not changeable by UpdateMint), so create a **new
   mint whose verifier is the green ID**.
3. Old state stays as it is: the blue mint, blue verifier and their sessions keep working for old
   clients. Balances and pending notes cannot move from the blue mint to the green mint
   (commitments are per mint, and there is no migration instruction), so demo users start fresh.
4. **Do not upgrade the blue verifier in place:** old clients' proofs would fail at once.
5. Validate green on devnet (`pqcb demo e2e` and `attacks` with the green verifier and mint,
   v1 transactions), record `e2e_devnet_v1` / `instructions_devnet_v1` / `attacks_devnet_v1`,
   check every transaction stays under 1.4M CU and every session's heap fits.
6. Switch the site through a Vercel preview, run `test:demo` against it, then promote. This is a
   manual, confirmed step.
7. Rollback: re-promote the previous Vercel deployment. Nothing blue was modified.

## Item 5: wording

A draft of the corrected security wording (every current "128-bit" claim with file and line, the
numbers allowed, replacement text and a new DECISIONS entry) was prepared alongside this report.
It is not in this folder because Stage 1 applies it directly to the docs.

## Watch items and open checks

- **Browser cost** [M on a desktop; U elsewhere]: 2.4–3.2× slower proving and about +310 MiB
  RSS. Mobile or low-memory devices are unmeasured. Check: run `pq128-browser-prove.mjs` under
  CPU throttling or on a phone.
- **Heap margin:** apply T 229,552 B and the flow peak 230,944 B of 262,144 (88 %) [M]. Fine
  today. Larger AIRs or more periodic columns would need another split.
- **Devnet CU** [U]: local validator max 1,214,726 and LiteSVM max 1,253,066, against static
  bounds up to 1,245,000 and the 1.38M budget. Settled by the devnet validation in item 4, step 5.
- **Proven 128 (ext8, 32 queries)** does not fit the current session layout: 32 queries × 4
  heights × 32 B = 4,096 B > 2,048 B ro area (state.rs constants). It would need a `DATA_OFF`
  change (SDK `SESSION.DATA_OFF` too), and proofs about 2× larger. On-chain CU and tx count are
  [U].
- `results.json` `instructions.*` (legacy localnet section) on this branch mixes new proof bytes
  and native times (sweep) with old legacy tx counts and old `prove_ms_wasm`. Task 5 regenerates
  them all.
