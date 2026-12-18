# Fully post-quantum, on-chain-verified confidential balances: path to devnet and mainnet

Updated 2026-12-17 · Measured on an experimental branch (its verifier-CU work is on main under `bench/verifier-cu/`) · Proposal · devnet demo · not audited

> **Status note.** This report chose the streaming verifier. It has since been built (D-034),
> wired into the flow for all three circuits (D-035) and deployed on devnet (D-037). The per-block
> and per-account limits quoted below differ from later reports (which cite 50M per block and
> 20M per writable account from `slot_params.rs`, and 24M per account from `block_cost_limits.rs`);
> read the cited source before relying on any of these values.

## TL;DR

**The goal.** Every transfer, apply and withdraw is accepted only if the Solana program itself checks the STARK proof. No trusted attestor, and no classical signature in the soundness path. Soundness then rests on hashes only, and privacy already rests on post-quantum primitives. This must run on devnet now and have a credible route to mainnet.

**What the measurements say.**

1. **The verifier now runs on SBPF v3, the format devnet and mainnet require for new deployments.** The earlier "call depth exceeded" failure came from my own patch: a raw `extern "C"` syscall declaration that recursed on v3. It is fixed. On v3, real proofs verify and tampered proofs are rejected:

   | v3, CU per proof | withdraw | transfer | apply |
   | --- | --- | --- | --- |
   | Default parameters | 5.26M | 6.06M | 7.38M |
   | Blowup 128 | 4.41M | 5.22M | 6.41M |

   Before the optimizations, the same verifier cost 14.8M / 20.4M / failed (D-033).
2. **Nothing in the protocol blocks mainnet.** Read-only RPC queries of the feature accounts show these are **active on both devnet and mainnet**:
   - SBPF v3 deployment and execution;
   - deployment of v0, v1 and v2 is **disabled**;
   - 4,096-byte v1 transactions;
   - the 100M CU block limit and the raised per-account CU limit.

   The 1.4M CU per-transaction cap and the 256 KiB heap are hard constants, and no proposal to raise them was found. So verification must be split across transactions.
3. **The transaction count is set by uploading the proof, not by verifying it.**
   - A proof is 50–72 KB, and one v1 transaction carries about 3,800 bytes of it. Upload alone is therefore 14–20 transactions.
   - Those same transactions have 14–20 × 1.4M CU of compute budget that goes unused today, about 3–4 times what verification needs.

**Best solution: a streaming verifier.** Each upload transaction writes its proof chunk and then runs the next slice of verification, using the data already on-chain. The last transaction finishes verification and applies the state change.

- **Total transactions per operation ≈ ceil(proof bytes / 3,800).** That is **14–20 (target 14–17)**, versus 18–22 today with the trusted attestor. It is fewer transactions than the current insecure flow, and it removes the attestor.
- Verification adds no transactions of its own; at most one is kept in reserve for the final step.
- **If SIMD-0742 (8 KB transactions, still a Draft) activates, this halves to about 7–8 (estimate: ceil(bytes / about 7,900)).**

All estimated totals below assume this design; the streaming verifier itself is **not built yet**.

**Transactions per operation (v1, 4 KB):**

| Operation | Today (attested, devnet measured) | Streaming verifier, default params (est.) | + blowup 128 (est.) | + SIMD-0742 8 KB (est., Draft) |
| --- | --- | --- | --- | --- |
| withdraw | 18 | 16 | **14** | 7 |
| transfer | 20 (+3 the first time to a new recipient, for the channel) | 19 | **16** | 8 |
| apply | 22 | 19–20 (proof 72.2–72.8 KB) | **17** | 8 |

The estimated columns are ceil(measured proof bytes / 3,800); verification work fits inside those transactions. The today column is from bench/results.json `e2e_devnet_v1` (devnet runs with the attestor).

**Plan (effort figures are estimates).**

| Phase | Work | Demo can then claim | Effort |
| --- | --- | --- | --- |
| 1 | Streaming verifier for withdraw on SBPF v3 (LiteSVM, with devnet's feature set): zero-copy proof reader, step scheduler, negative tests | "A post-quantum STARK verified by Solana's VM within 1.4M CU per transaction, in about 14 transactions including upload" | 2–3 weeks |
| 2 | All three circuits, including fixing apply's memory use; wire into `programs/pqcb`; remove the attestor; SDK sends verify-with-chunk transactions | "Every state change verified on-chain; no attestor" (localnet) | 2–3 weeks |
| 3 | Devnet deploy (v3 build path already exists: `build:program:devnet`); measure real CU, transactions and latency | The same claim **live on devnet**, with numbers from `bench/results.json` | about 1 week |
| 4 | Mainnet track: audits, post-quantum upgrade authority or immutability, parameter review | (Pitch only) | Months; external |

---

## 1. The devnet blocker: SBPF v3

**What failed.** The optimized verifier built for v3 (platform-tools v1.54, `--arch v3`, the same flags as `build:program:devnet`, D-021) died with "exceeded max BPF to BPF call depth" after about 0.82M CU.

**How I found the cause.**
- I reconstructed the BPF call stack from LiteSVM's register trace (`harness-x calldepth`). A push is a CALL_REG, or a CALL_IMM with src = 1; a pop is EXIT, the same rules as solana-sbpf 0.23.0 `interpreter.rs:538–606`.
- Then I symbolized the stack (`stacksym.py`). The deepest stack (`exp-results/calldepth-withdraw-v3.stack`) shows `p3_keccak::sbf_syscall::keccak` repeated 59 times.

**Root cause.**
- My vendored `p3-keccak` declared `sol_keccak256` as a bare `extern "C"` symbol.
- On v3, syscalls are static (SIMD-0178): solana-sbpf `program.rs` has `static_syscalls()` true for v3 and later.
- solana-program reaches syscalls through `solana_define_syscall::define_syscall!`. On static-syscall targets, that macro calls a function pointer equal to the murmur3 hash of the name (`solana-define-syscall-5.4.0/src/lib.rs:7–27`). The bare symbol did not resolve that way and recursed instead.

**Fix.** Declare it with the same macro (`patches/p3-keccak/src/lib.rs`, commit `d4a029c`).

**Result on v3** (LiteSVM 0.18.4, mainnet feature list, `exp-results/sweep-opt3-v3.json`):

| Params | withdraw | transfer | apply | Peak live memory (w / t / a) |
| --- | --- | --- | --- | --- |
| Default (blowup 32, 22 queries) | 5,256,329 | 6,060,662 | 7,377,151 | 195 / 235 / 474 KB |
| Blowup 128 (16 queries) | 4,411,652 | 5,223,373 | 6,411,681 | 161 / 207 / 446 KB |
| 1 query (INSECURE, fixed part only) | 1,797,717 | 2,268,376 | 3,229,875 | 60 / 127 / 359 KB |

- Every run checks that a valid proof verifies and that a proof with one flipped byte is rejected.
- v3 is about 4% cheaper than v0 here.
- Measured in LiteSVM, not on devnet; Phase 3 measures devnet.

## 2. What devnet and mainnet actually run

**Method.** Read-only `getMultipleAccounts` on the feature accounts. Feature IDs come from agave-feature-set 4.3.2 `src/lib.rs`. Output is in `exp-results/feature-status.txt`, and the script is `featq.py`.

| Feature (SIMD) | Devnet | Mainnet |
| --- | --- | --- |
| `enable_sbpf_v3_deployment_and_execution` (SIMD-0178/0189/0377) | active since slot 461,808,000 | active since slot 428,976,000 |
| `disable_sbpf_v0_v1_v2_deployment` (SIMD-0500) | active, slot 528,768,000 | active, slot 479,952,000 |
| `enable_tx_v1` (4,096-byte transactions, SIMD-0385) | active, slot 492,480,000 | active, slot 447,120,000 |
| `raise_block_limits_to_100m` (SIMD-0286) | active | active |
| `raise_account_cu_limit` (SIMD-0306) | active | active |
| `enable_request_heap_frame_ix`, `requestable_heap_size` | active | active |
| `remaining_compute_units_syscall_enabled` | inactive | pending (account exists, not activated) |

The last row matters only for my profiling probes; the measured verifier runs don't use it.

**Hard per-transaction limits** (solana-program-runtime 4.3.2 `src/execution_budget.rs`):

| Limit | Value | Line |
| --- | --- | --- |
| CU per transaction | 1,400,000 | 26 |
| Heap | 256 KiB | 35 |
| Call depth | 64 | 24 |

No SIMD or open PR raises the CU cap or the heap (survey of the SIMD repository; PRs #370 and #295 were closed without merging).

**Per-block and per-account limits.** A secondary reading of Agave master `runtime/src/slot_params.rs` gave 100M CU per block and 40M per writable account at 400 ms slots. **This was not re-checked by the author**; the local cost-model 2.2.1 still has 48M / 12M. Either value allows 8 or more 1.4M-CU transactions on one account per block.

**Other proposals:**
- **SIMD-0742** (8,192-byte transactions): status **Draft**.
- **SIMD-0759** (typed signers, ML-DSA-44 fee payers): **open PR**.
- **SIMD-0579** (Keccak-p1600 syscall): status **Idea**.

## 3. Cutting transactions: every lever, quantified

### 3.1 The key lever: verify inside the upload transactions

**How uploads work today.**
- 1 transaction creates and initializes the buffer, carrying no proof data.
- ceil(len / 3,800) chunk transactions follow, sent 8 at a time.
- 1 main transaction finishes (`sdk/src/tx.ts:166–189`, `sdk/src/client.ts:150–160`, `V1_CHUNK_BYTES = 3,800` in `sdk/src/constants.ts:83`).
- That matches devnet: 18 / 20 / 22 transactions.
- Each chunk transaction uses about 762 CU (`WriteProofChunk`, results.json `onchain.cu`). The rest of its 1.4M budget is unused.

**The design.**
- **Proof layout.** Reorder the uploaded bytes so that a header comes first: commitments, opened values at ζ, FRI commitments, final polynomial and grinding witnesses. The header is about 4–5 KB (`proofsize.json`: commitments 100 B, opened values 2.9–3.6 KB).
- **Work in every chunk transaction.** Each transaction writes its chunk, then runs the program's `VerifyStep`. That step does as much pending work as fits in the budget, and only work whose input bytes are already present, tracked by a chunk bitmap.
- **The units of work:**
  1. Transcript replay and the constraint check at ζ: about 1.2–1.8M CU in total, splittable.
  2. Per-tree Merkle multiproof checks.
  3. Per-query reduced openings and fold chains: about 0.17–0.21M CU per query.
- **Out-of-order arrival is fine.** Chunks can land in any order; a step whose data is missing simply defers that work.
- **The final transaction** carries the main instruction (and the last chunk). It finishes any remaining work and applies the state change only if every unit has passed.

**Why it fits** (all on v3):

| | withdraw | transfer | apply |
| --- | --- | --- | --- |
| Verification needed | 5.3M | 6.1M | 7.4M |
| Budget in the upload transactions (16 / 19 / 19–20 tx) | 22M | 26M | 26–28M |

**Merge the ends.** The create-and-init transaction can carry the first chunk, and the main transaction the last one. That saves the 2 non-data transactions.

**Estimated total: ceil(bytes / 3,800) transactions**, with one spare in case the final step needs it.

**Not measured:** the overhead of making Plonky3's verification resumable, and how evenly the work splits. Phase 1 settles both.

### 3.2 Proof size, since it now sets the transaction count

**Where the bytes go** (withdraw, default params, 58 KB; approximate tree in `exp-results/proofsize.json`):

| Component | Bytes |
| --- | --- |
| Merkle multiproofs (3 input trees + 2 FRI rounds) | about 24 KB |
| Opened rows | about 17.6 KB |
| Zero-knowledge salts | about 6.8 KB |
| FRI sibling values | about 5.6 KB |
| Opened values at ζ | 2.9 KB |

**The levers:**

| Lever | Effect | Evidence |
| --- | --- | --- |
| Fixed-width field serialization (D-010 idea) | **0**: already fixed 4 bytes per element in Plonky3 0.8.0 | `p3-monty-31-0.8.0/src/monty_31.rs:167–178` |
| Blowup 32 → 128 (22 → 16 queries) | −14% bytes, −16% CU | **Measured**, `sweep-opt2-all.json`, `sweep-opt3-v3.json` |
| Blowup 64 | −10% bytes | **Measured** |
| Grinding 20 → 24 bits | −1 query, about −5% bytes; client grinding 16× longer (native 0.3–5.5 s, noisy) | **Measured** (native); WASM not measured |
| FRI arity 2 / 4 / 16 vs 8 | 8 is best (arity 2 is +27% bytes) | **Measured** |
| Final polynomial 1 / 32 vs 8 | 32: −1 to −3% | **Measured** |
| Keccak vs SHA-256 | Same digest size, same syscall price; no change | Syscall cost code, solana-syscalls 4.3.2 `lib.rs` around line 2744 |
| Shorter Merkle digests | Rejected: the 32-byte digest backs the hash security the design rests on | Design goal |
| Narrower trace, e.g. lookup-based range checks (D-010 idea) | Shrinks the 17.6 KB of opened rows; **not measured**; a circuit change | Estimate |
| Fewer salt elements | Rejected: ZK hiding needs the entropy (D-006) | Design rule |

**Bottom line.** At 128-bit conjectured security with the same circuits, proofs stay about 50–62 KB. With blowup 128 that is withdraw 49.8 KB, transfer 58.6 KB, apply 62.0 KB, which is 14 / 16 / 17 transactions.

Proven security stays below the 128-bit conjectured figure: D-011 notes the BabyBear quartic challenge field gives about 124 bits.

### 3.3 Verifier compute (matters for the final step and for headroom)

**Measured so far** (commit `c748fb3`, plus the v3 fix): four changes that give identical results.
1. Leaf hashing writes 4 bytes at a time.
2. Plonky3's transcript Keccak goes through the syscall.
3. The dense interpolation skips zero entries.
4. The vanishing-polynomial evaluation in quotient recomposition is hoisted out of the loop.

Together they cut 40–49%.

**Still available (estimated from the v3 profile shares in `profile-v3-*-t25.hist`):**

| Change | Estimated saving |
| --- | --- |
| Precompute 56 constant base-field inverses in quotient recomposition | about −0.3M per proof |
| Precompute the transcript pattern hash and text formatting | about −0.2M |
| Zero-copy proof reading instead of postcard decoding | about −0.6M to −0.9M; also cuts heap |
| Closed-form evaluation of the one-hot selector columns (apply) | about −0.8M, and removes most of apply's 359 KB fixed memory |

With these, the fixed part would be about 1.2M (withdraw), about 1.6M (transfer) and about 2M (apply): one or two steps each.

**Apply's memory must be fixed in any on-chain variant.**
- Today its fixed setup needs about 359 KB (each step must stay under the 256 KiB heap).
- The cause is that `Machine::build_periodic` materialises 33 one-hot columns of 1,024 rows (`circuits/src/machine.rs:161–188`).
- The fix: describe them sparsely and evaluate each at ζ with the Lagrange basis formula L_i(ζ) = x_i(ζⁿ − sⁿ) / (n · sⁿ · (ζ − x_i)). Same constraints, same proofs.

### 3.4 Other levers

- **Address lookup tables.** No gain: chunk transactions touch only 3 accounts, so per-transaction overhead is already about 220 B (the 3,800-byte chunk transaction serialises to 4,021 B, D-022).
- **Parallel submission and latency.**
  - Chunks already go 8 at a time.
  - All verify steps write-lock the verification state, so they run one after another, but many fit in one block (§2 limits).
  - Expected latency is a few slots after signing. **Not measured**; Phase 3 measures it.
- **Fees.**
  - Each transaction pays one signature fee; the count is in the table above.
  - With CU limits of up to 1.4M per transaction, any priority fee scales with the CU requested.
  - Proof-buffer rent is about 0.19 SOL for 74 KB on both clusters (read-only `getMinimumBalanceForRentExemption`: 74,049 B = 191,005,775 lamports) and is refunded when the buffer closes (D-012).
  - I did not re-verify the fee schedule.
- **Aggregating several users' proofs** (Plonky3-recursion: Apache-2.0; its README says it is unaudited and "we do not recommend its use in production").
  - It would amortize one about 50–60 KB proof over N operations without exposing witnesses.
  - But it needs an aggregator, adds latency, and depends on recursion code that is unaudited.
  - Client-side recursive proving cost is **unmeasured**.
  - A later scaling step, not for the PoC.
- **SIMD-0742 (8 KB transactions).** About halves every count above. It is a Draft; plan for it, don't depend on it.

## 4. Mainnet readiness: what else stands in the way

| Item | Status | Evidence / what settles it |
| --- | --- | --- |
| SBPF v3, v1 transactions, block limits on mainnet | **Active** | §2 RPC queries |
| Verifier on v3 | Works in LiteSVM | §1; devnet measurement is Phase 3 |
| Program deploy rent | about 2.41 SOL for a 0.94 MB program, about 4.82 SOL if max length is doubled (both clusters) | Read-only `getMinimumBalanceForRentExemption`. The production program should not link the prover (today's bench .so is 935,664 B) |
| Patched Plonky3 code plus the streaming state machine | **Unaudited, new code** | Needs differential tests against the native verifier and an external audit. The design calls for two independent audits and a second verifier as a shadow ("Defence in depth") |
| Audit coverage of Plonky3 0.8.0 | Unverified | The design cites a 2024 Least Authority audit; whether it covers 0.8.0's verifier needs checking against that report's scope |
| Upgrade and freeze authority | Plain keypairs today (D-012) | The design requires a post-quantum authority or an immutable program. Making the program immutable after audit is available now. The design's "Falcon-512 Squads" option comes from a blog source: **unverified** |
| Fee payers | Ed25519 until SIMD-0759 (open PR) | Affects liveness only (design "Security properties") |
| Poseidon2 parameters and the auditor cipher | Need external review | Design open items |
| Proven vs conjectured security | about 124-bit challenge field (D-011) | Parameter review |
| WASM proving time at blowup 128 | Not measured | Browser bench |

## 5. What the demo can honestly claim

| After | Claim | Not to claim |
| --- | --- | --- |
| Now | "Proofs are hash-based STARKs; verification: off-chain attestation (demo only). The Plonky3 verifier itself runs on SBPF v3 at 4.4–7.4M CU per proof (LiteSVM)" | On-chain or post-quantum verification |
| Phase 1 | "A withdraw proof verified by Solana's VM, streamed across about 14 transactions of ≤1.4M CU each, including upload" | Devnet; all instructions |
| Phase 2 | "All state changes verified on-chain; no attestor; fewer transactions than the attested flow" (localnet) | Audited |
| Phase 3 | The same claim **on devnet**, with explorer links; counts and CU from `bench/results.json` | Mainnet-ready. Also not that the chain is post-quantum: fee payers and consensus still use classical signatures |

## 6. Measured vs estimated

**Measured** (LiteSVM unless noted):
- v0 and v3 verifier CU and peak live memory per parameter set.
- Fixed and per-query cost.
- Proof sizes and their breakdown.
- Keccak syscall cost per chained hash (about 125 CU, `hashchain.json`).
- Feature activation and rent (read-only RPC, devnet and mainnet).

**Estimated:**
- The streaming verifier's transaction counts. They rest on the measured proof bytes and CU, but the resumable code isn't built.
- The further CU cuts in §3.3.
- Latency.
- Fees beyond the signature count.
- Effort.

**Unverified:**
- The per-account and per-block limits on Agave master (secondary reading, not re-checked).
- Plonky3 0.8.0 audit scope.
- The Yano ePrint 2025/1741 figures: the paper was not readable (HTTP 403 and a Cloudflare challenge).
- The Squads Falcon availability.

## 7. Earlier findings (still valid)

These come from the first pass (commit `c748fb3`).

- **Flat profile.** Plonky3 0.8.0's transcript-pattern code hashes rendered text with pure-Rust Keccak (`p3-challenger-0.8.0/src/fs/pattern/sequence.rs:113–124`). Byte-by-byte leaf serialization was our own glue.
- **Apply's dense periodic-column interpolation** (`p3-commit-0.8.0/src/domain.rs:402–441`) cost 3.9M of 11.6M.
- **Hash-based attestor (a bridge only).** About 0.13M CU per signer (Winternitz w = 16, 1,005 hashes at about 125 CU each). It is still trusted, so it is not "verified". The Falcon syscall SIMD-0461 was closed without merging.
- **Recursion and other proof systems** are not needed for the PoC; see §3.4.

## Sources

**Repository** (experimental branch; the `bench/verifier-cu/` files are also on main):
- `SPEC.md` §10–11
- `docs/design/implementation-design.md`
- `docs/DECISIONS.md` D-005, D-006, D-010, D-011, D-012, D-013, D-021, D-022, D-033
- `bench/results.json` (`e2e_devnet_v1`, `onchain`, `onchain_verifier_cu`)
- `sdk/src/tx.ts`, `sdk/src/client.ts`, `sdk/src/constants.ts`
- `circuits/src/machine.rs`

**Experiments** (`bench/verifier-cu/`):
- `harness-x/src/main.rs` (sweep, profile, hashchain, calldepth, proofsize, desercheck)
- `program/src/lib.rs`, `run-exp.sh`, `symbolize.py`, `callers.py`, `stacksym.py`
- `patches/p3-keccak`, `patches/p3-matrix`, `patches/p3-uni-stark`
- `exp-results/`: `sweep-opt3-v3.json`, `sweep-opt3.json`, `sweep-opt2-all.json`, `sweep-opt1-all.json`, `sweep-withdraw-baseline.json`, `proofsize.json`, `hashchain.json`, `feature-status.txt`, `featq.py`, `calldepth-withdraw-v3.stack`, `profile-v3-*-t25.hist`

The unstripped `.so` files needed to symbolize the profiles are not committed; rebuild them with `run-exp.sh`.

**Agave / Solana code** (local cargo registry):
- solana-program-runtime 4.3.2 `src/execution_budget.rs`
- solana-syscalls 4.3.2 `src/lib.rs`
- solana-sbpf 0.23.0 `src/interpreter.rs`, `src/program.rs`
- solana-define-syscall 5.4.0 `src/lib.rs`
- agave-feature-set 4.3.2 `src/lib.rs`
- solana-cost-model 2.2.1 `src/block_cost_limits.rs`
- litesvm 0.18.4

**Plonky3 0.8.0 code:**
- p3-monty-31 `monty_31.rs`
- p3-challenger `fs/pattern/*`
- p3-commit `domain.rs`
- p3-matrix `lib.rs`, `interpolation.rs`
- p3-uni-stark `verifier.rs`

**RPC (read-only):**
- https://api.devnet.solana.com and https://api.mainnet-beta.solana.com
- `getMultipleAccounts` (feature accounts) and `getMinimumBalanceForRentExemption`

**SIMDs** (https://github.com/solana-foundation/solana-improvement-documents):
- `proposals/`: 0742, 0579, 0385, 0286, 0306, 0178, 0189, 0377, 0500
- PRs: #759 (open), #461 (closed), #370 (closed), #295 (closed)

**Other:** https://github.com/Plonky3/Plonky3-recursion (README).
