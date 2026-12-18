# Reducing transactions per operation (pqcb, post-128-bit-fix)

*Proposal · devnet demo · not audited.* All measurements here were made on an experimental branch
that is not merged (LiteSVM, native and localnet only); its evidence files under `bench/tx-reduce/`
live on that branch. **Stage names in this report are its own:** its "Stage 1 quick wins" are in
[ROADMAP](../ROADMAP.md) Stage 1, its "Stage 2" proof-format changes (P1–P3, C2) are ROADMAP
Stage 3, and aggregation is ROADMAP Stage 4. The revision section (R1–R5) overrides the first
version where they differ.

## Revision: upcoming transaction formats (2026-12-18)

Same rules as below: [M] measured here, [M-x] another branch, [E] estimate, [U] unverified
(the settling check is named). New evidence is in `bench/tx-reduce/` on the experimental branch
(README "Revision" section).

### R1. Correction to the premise: v1 transactions are already live

v1 4,096-byte transactions (SIMD-0385) are **active on mainnet and devnet today**. They are also
in heavy use. Nothing is waiting on them. Evidence:

- **Feature gate.** `txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL` is active on mainnet since
  slot 447,120,000 and on devnet since slot 492,480,000. Read-only `getMultipleAccounts`, 2026-12-18.
- **Agave code.** In master (`f7f230c`), `runtime-transaction/src/transaction_limits.rs`:
  - `MAX_V1_TRANSACTION_SIZE = 4096` and legacy/v0 1,232;
  - the limit is applied unconditionally, with no other size gate;
  - v1 allows 12 signatures and 128 static accounts;
  - TPU QUIC stream windows are sized to `MAX_V1_TRANSACTION_SIZE` (`core/src/validator.rs:621`,
    `streamer/src/nonblocking/quic.rs`).
- **Firedancer.** `src/ballet/txn/fd_txn.h` (main): `FD_TXN_MTU 4096`, `FD_TXN_MTU_V0 1232`, and
  "V1 ... only transaction format that supports an MTU greater than 1232".
- **On-chain use** [M] (`onchain-v1-sample.txt`, read-only `getBlock`):
  - mainnet: 6 finalised blocks from slot 483,044,410 down: 3,156 transactions, of which **1,793
    are v1 and 626 are v1 transactions larger than 1,232 B**. Largest 3,403 B. An earlier sample
    of 4 blocks had one of 3,822 B.
  - devnet: 6 blocks: 111 v1 transactions, largest 2,806 B (3,552 B in the earlier sample).
- **Not seen yet: a full 4,096 B transaction on a public cluster** [U].
  - Our localnet and LiteSVM flows use 4,096 B transactions.
  - D-022 landed a 3,182 B v1 transaction on devnet.
  - Check: read the sizes of the Stage 0 devnet chunk transactions (signatures in `bench/results.json`
    `e2e_devnet_v1`), or the 128-bit rollout's devnet run.

**So the "4 KB" column below is what runs today.** The first version of this report already
planned on v1. What is not live is the next size step.

### R2. Feature status: live today vs coming

Gate status was read on 2026-12-18 for all 300 gates in Agave master `feature-set/src/lib.rs`:
`features_status` from read-only RPC on both clusters. 41 gates are not active on both.

| Item | Status | Source | Matters to us? |
|---|---|---|---|
| v1 transactions, 4,096 B (SIMD-0385) | **Active** on mainnet and devnet | gate above; SIMD "Activated" | Yes: today's chunk size (3,866 B of proof per transaction) |
| 8,192 B v1 transactions (SIMD-0742) | **Proposal only: Draft** (merged as a draft 2026-11-30). **No feature gate** in Agave master, and master enforces 4,096 B | SIMD front matter; `transaction_limits.rs` | Yes: about halves the bytes-bound count. Timing: **no official date found** [U]. solana.com/upgrades/doubling-transaction-sizes returned HTTP 429 to every fetch. Check: read that page, and watch for a gate in `feature-set/src/lib.rs` |
| SIMD-0296 larger transactions | Review | front matter | superseded in practice by 0385/0742 |
| v1 account locks 96 (SIMD-0596) / 128 (SIMD-0743) | Gates in code (`transaction_limits.rs:44-55`). 0596: not activated on either cluster (account exists, no data). 0743: no account on devnet, not activated on mainnet. Both SIMDs are Draft | RPC; SIMD front matter | Not for chunk transactions (about 3 accounts). Yes for aggregation's batch state-update transactions (more users per transaction) |
| Remove v0 (SIMD-0741) | Review | front matter | tooling only |
| CU per transaction 1.4M; heap 256 KiB | Constants, no proposal found | `execution_budget.rs:26,35` (v4.5.1); SIMD title scan of all 152 proposals | Binds once bytes stop binding |
| Remaining-CU syscall (SIMD-0049) | **Withdrawn** | front matter | So units keep static CU bounds |
| 200 ms slots (SIMD-0525) | **Active** on both. 200 ms gate: mainnet slot 454,464,000, devnet 487,296,000 | RPC on the four `iBRL…` gates; SIMD "Activated" | Latency only. One operation's about 6.5M CU on one session account fits the per-account block limit (24M in code, `block_cost_limits.rs:33`) even if every transaction lands in one block |
| Block limit 100M (`raise_block_limits_to_100m`) / 200 ms-slot variants (SIMD-0698) | 100M gate **active** (mainnet 435,888,000; devnet 475,200,000). The five `raise_block_limit_200ms_*` gates are in code with no account on either cluster; SIMD-0698 is Draft | RPC; front matter | No (throughput, not per-transaction) |
| big_mod_exp (SIMD-0529), blake3, secp256r1 (SIMD-0565) syscalls | Gates exist, **not activated** | RPC | No: none is a BabyBear/Poseidon2/FRI primitive |
| Keccak-p[1600] syscall (SIMD-0579) | Idea, no gate | front matter | No: Keccak syscalls are ≈ 6 % of unit M2's CU [M, `profile-transfer-M2`] |
| Any BabyBear/Poseidon2/STARK syscall | **None** in proposals or gates. Open PR #709 defines a *process* for crypto syscalls | SIMD repo PR list | Would be a new proposal |
| Firedancer | Same 4,096 B v1 MTU; also tracks the 96-lock gate (`fd_txn.h:73-81`) | `fd_txn.h` | No behaviour difference found for our transactions [U: no Firedancer-specific CU measurement] |

### R3. Measured: CU hygiene (C1) and 8 KB flows

C1 is now built. It changes no verification check:
- The verifier's RNG is a no-op type. Before this, ChaCha ran on every MMCS clone.
- The pattern hash is rendered without `core::fmt` (patched p3-challenger behind
  `--cfg p3_fast_pattern_hash`). A test checks it produces exactly the bytes of
  `format!("{p:#}")`.
- The static unit bounds are refit (max + 6 %).
- Tests after C1 [M]:
  - native differential, logq, grid and render tests: pass (`c1-native-tests.log`);
  - SBF differential and the 8 security tests: pass (`c1-sbf-tests.log`).

Total verify CU per proof (SBPF v3, LiteSVM, final poly 32, 5 proofs) [M]:

| | before C1 | after C1 | change |
|---|---|---|---|
| transfer | 7.06–7.11M | 6.49–6.55M | −8 % (T unit 995k → 840k) |
| apply | 7.82–7.87M | 7.26–7.31M | −7 % |
| withdraw | 6.26–6.33M | 5.70–5.76M | −9 % |

Flows. `SV_TX_MAX` sets the grid's transaction size, and `planned-max-grid` is used. Every flow
verified and every transaction succeeded [M]:

| | 4,096 B (live) | 8,192 B (SIMD-0742) | 8 KB bytes floor | 8 KB CU floor ⌈CU / 1.38M⌉ | 8 KB max CU / tx, peak heap |
|---|---|---|---|---|---|
| transfer | **16** | **9** (8 chunks + 1 crank) | 8 | 5 | 1,242,256; 123 KB |
| apply | **17** | **10–11** (1–2 cranks) | 9 | 6 | 1,198,198; 230 KB |
| withdraw | **14–15** | **8** (1 crank) | 7 | 5 | 1,247,394; 97 KB |

- **LiteSVM 0.18.4 executes 8,192 B v1 transactions, so CU and heap are real.** Cluster
  acceptance of 8 KB is not modelled (master rejects it today).
- **The verifier needs no change for 8 KB.** The chunk grid is a session parameter set at Init.
  The same `.so` verified both sizes [M].
- **At 8 KB the extra transactions are cranks, not a byte or total-CU limit.** Heavy units become
  ready only after their bytes land, and the last ones form a dependency tail.
- Planner-only simulation, scaling every static unit bound (`plan8k-uniform-scale.txt`) [E-sim]:

  | Unit bounds | transfer | apply | withdraw |
  |---|---|---|---|
  | 90 % | 8–9 | 9–10 | 8 |
  | 70 % | **8** | 8–9 | 8 |
  | 50 % | 8 | 8–9 | **7** |

  So a ~30 % unit-CU cut (C2: zero-copy parsing, since serde + alloc is up to ~70 % of Merkle
  units [M profile]) removes the cranks for transfer. Apply stays at 8–9 even at 15 %, so its
  remaining crank is structural (unit dependency or granularity), not CU [E-sim].
  Check: build C2 and re-run `flow` at `SV_TX_MAX=8192`.

### R4. Revised plan and tx counts per operation (transfer / apply / withdraw)

| Stage | 4,096 B v1 (live today) | 8,192 B v1 (when SIMD-0742 activates) | Basis |
|---|---|---|---|
| Today (pq128-prep) | 18 / 18 / 15 (e2e; planner 18–19 / 19 / 16) | n/a | [M-x] |
| **128-bit fix + quick win** (final poly 32, max grid) + C1 | **16 / 17 / 14–15** | **9 / 10–11 / 8** | [M] both |
| + C2 zero-copy (~30 % unit CU) and finer apply units | 16 / 17 / 14–15 (still bytes-bound) | **8 / 8–9 / 7–8** | [E-sim] |
| Stage 2 (P1 salt, P2 R-in-trace, P3 degree-4 AIR; proofs ≈ 46 / 48 / 42 KB) | **13 / 13 / 11** | bytes floor 6 / 7 / 6; with C2 about **6–7 / 7 / 6** | [E] (P3 also shrinks C and R2, the largest units) |
| Stage 2 + blowup 256 | 12 / 12 / 10 | ≈ 6 / 6 / 5–6 | [E]; prove time 2× [M native] |
| Aggregation (N = 64) | ≈ 0.5–0.7 per op | ≈ 0.3–0.4 per op (half the verification transactions); 96/128 account locks pack more users per state-update transaction | [E] |

**What to build now, so we are ready the day 8 KB activates:**

1. **Size-parametric SDK (1–2 d).**
   - `sdk/src/tx.ts:186` hard-codes `4096 : 1232`, and `V1_CHUNK_BYTES = 3,800` is a constant.
   - Make the maximum transaction size a cluster setting.
   - Size chunks from real serializations, as the harness's `max_grid` does. That alone gives
     the measured −1 transaction today (3,866 B chunks).
   - Once SIMD-0742 has a gate ID, read the feature account (read-only RPC) and switch
     automatically, falling back to 4,096.
2. **One source of truth for unit bounds (1 d).** `COSTS` exists twice (`processor.rs`,
   `stream.ts`). Generate the SDK copy from the Rust fixture, as `stream-plan.json` already does
   for the planner.
3. **C1 into the real verifier (1–2 d).** It is measured, verdict-equivalent (differentials
   pass), −7 to −9 % CU, and needs a DECISIONS entry (like the logq pin, D-033).
4. **C2 zero-copy parsing, plus splitting apply's large units (1–2 wk).** No effect at 4 KB. It
   is what turns 8 KB into the bytes floor (8 / 8–9 / 7–8).
5. **Proof-size stage 2 (4–6 wk + review).** This helps in both formats: 13 / 13 / 11 → about
   6–7 / 7 / 6.

**What changed vs the first version:**
- v1 is confirmed live and heavily used: code, RPC and on-chain sample. The premise that it is
  coming is corrected.
- The 8 KB step is now **measured** on LiteSVM (9 / 10–11 / 8), instead of estimated as 7–8.
  The limit there is the unit dependency tail (cranks), not bytes.
- C1 is built and measured: −7 to −9 % CU, verdicts unchanged.
- The verifier is already size-agnostic. Readiness work is in the SDK (size constant, chunk
  sizing, COSTS duplication).
- 200 ms slots are active. This cuts latency per transaction; the count is unaffected.

### R5. Devnet: what can be shown when

| When | Shown on devnet | Label |
|---|---|---|
| Now (with the 128-bit rollout) | Fully on-chain verified transfer/apply/withdraw in **16 / 17 / 14–15** v1 transactions (quick win) | measured |
| Now | "Ready for 8 KB": the same verifier program verifies 8 KB chunks in LiteSVM (9 / 10–11 / 8) | **projection** (SIMD-0742 Draft; devnet rejects > 4,096 B) |
| After stage 2 | about 13 / 13 / 11 on devnet | measured once built |
| When SIMD-0742 activates on devnet | 8 KB flows live: about 9 / 10–11 / 8, or 8 / 8–9 / 7–8 with C2 | measured then |
| Aggregation | localnet prototype first | — |

---

## First version (2026-12-18, superseded where R1–R5 say so)

Proposal · devnet demo · not audited. Research and localnet/LiteSVM/native measurements only. No
devnet or mainnet transaction.

- Measured on an experimental branch built on the 128-bit prep branch, not merged.
- Evidence: `bench/tx-reduce/` on that branch (README there lists every file and command).
- Markers: **[M]** measured here. **[M-x]** measured on another branch (named). **[E]** estimate
  (the derivation is given). **[U]** unverified (the check that settles it is named).

## TL;DR (for a team lead)

- **The count is set by proof bytes, not by compute or heap.** One v1 transaction carries at most
  3,866 B of proof; the proof is 55–68 KB. The proof therefore needs 15–18 transactions. Verifying
  it needs only 6.3–8.3M CU, which would fit in 5–6 transactions [M]. Heap peaks at 230 KB of 256 KB
  in one unit, so it limits how we split units, not how many transactions we need [M].
  Formula: `txs = 1 + ceil((proof bytes − first chunk) / 3,866)`. It matches all 30 measured
  LiteSVM flows.
- **Quick win, measured: −2 transactions for transfer and apply, −1 for withdraw.**
  - Final FRI polynomial length 8 → 32 (`log_final_poly_len` 3 → 5).
  - SDK chunk size 3,800 → 3,866 B.
  - Result: **transfer 16, apply 17, withdraw 14–15** (was 18–19 / 19 / 16 with today's SDK).
    LiteSVM, SBPF v3, devnet feature set, 5 proofs each, all verified [M].
  - Plonky3's own calculator still gives 128 bits conjectured [M].
  - Total CU also drops about 5 %, and prove time is unchanged [M].
  - Effort: 1–2 days [E]. Ship it with the 128-bit fix. Both change the proof format and need the
    same new-verifier-ID devnet deployment, so it adds no rollout work.
- **Medium term (weeks): about 12–13 per operation [E].** Three proof-format changes, each
  derived from the measured byte breakdown:
  - P1: one salt per Merkle leaf instead of one per matrix. −4.1 KB.
  - P2: commit the ZK randomisation polynomial in the trace tree, not its own tree. −6.0 to −7.4 KB.
  - P3: rewrite the Poseidon2 constraints to degree ≤ 4. This halves the quotient chunks. −4.4 KB.
  - Result: transfer 13, apply 13, withdraw 11 [E]. Blowup 256 would remove one more, but proving
    gets 2× slower [M size, E count].
  - P1 and P2 fork Plonky3 internals. They need a cryptographer's sign-off and a DECISIONS entry.
- **Floor for one 128-bit hash-based proof per operation in 4 KB transactions: about 10–12 [E].**
  Going much lower needs one of two things:
  - **SIMD-0742 (8 KB v1 transactions).** Status Draft; no feature gate in Agave master [verified].
    It would give about 6–7 transactions, and then CU becomes the limit.
  - **Recursive aggregation of N users' proofs.** About 0.5–0.7 transactions per operation at
    N = 64 [E, from the pq-elgamal-replacement estimate]. Months of work, and Plonky3-recursion is
    unaudited and built on p3 0.9.0-rc.2.
- **Devnet now:** the quick win (16 / 17 / 14–15) works on devnet today. It uses only active
  features: v1 4,096-byte transactions (SIMD-0385, active on devnet and mainnet [verified via RPC]),
  1.4M CU and 256 KiB heap. Stage 2 also runs on today's devnet. 8 KB and aggregation do not.

## 1. What drives the count today

### 1.1 Per operation (pq128-prep config, LiteSVM v1/SBPF v3, 5 proofs each)

| Op | Proof bytes [M] | Bytes floor (formula) | Total verify CU / proof [M] | CU floor ⌈CU / 1.38M⌉ | Peak heap [M] | Planned txs, 3,800 grid [M] | Planned, 3,866 grid [M] | e2e local validator [M-x pq128-prep] |
|---|---|---|---|---|---|---|---|---|
| transfer | 63,540–64,884 | 17 | 7.28–7.33M | 6 | 116 KB | 18–19 | 17 | 18 |
| apply | 65,780–68,084 | 18 | 8.12–8.19M | 6 | 230 KB | 19 | 18 | 18 |
| withdraw | 54,683–55,996 | 15 | 6.36–6.43M | 5 | 93 KB | 16 | 15 | 15 |

Sources: `bench/pq128-prep/logs/flow-{0,1,2}.log` on the 128-bit prep experimental branch (`total_cu`,
`max_heap`, grid lines); `units-{0,1,2}.log`.

- **Bytes-bound.** Every transaction carries a chunk. Planned = bytes floor + 0 cranks.
- **CU use is about 30 %.** Example: 7.3M used of 17 × 1.4M = 23.8M available.
- **Per transaction, CU sets how units are packed, not how many transactions there are.**
  - The largest units are T (about 1.0M) and C (0.96–1.18M). They cannot share a transaction.
  - The largest transaction is 1.18–1.25M of 1.4M [M-x].
- **Heap does not bind.** The 230 KB peak is a single unit (apply T/Z/C) [M-x].
- **Per-transaction overhead is 230 B.** A 4,096 B transaction carries a 3,866 B chunk.
  - The overhead is the signature, about three account keys, the blockhash, the v1 config and the
    instruction header.
  - This is near the floor. v1 has no address lookup tables (SIMD-0385 text), and they would not
    help with three accounts anyway.
- **The first chunk is smaller** (3,217–3,473 B), because Init carries the public values and the
  section table.

### 1.2 Where the bytes go (transfer, 58,364 B, final poly 32) [M]

`bench/tx-reduce/breakdown-final5.txt`:

| Part | Bytes | Share | Note |
|---|---|---|---|
| Quotient tree (16 chunk matrices × width 10) | 20,772 | 36 % | values 10,513; **salts 4,369 (16 salts per leaf)**; digests 5,890 |
| FRI commit-phase rounds (2) | 11,495 | 20 % | sibling values 3,234; salts 578; digests 7,683 |
| Trace tree (79 + 5 random columns) | 11,588 | 20 % | values 5,409; salts 289; digests 5,890 |
| Randomisation-polynomial tree (width 10) | 6,852 | 12 % | values 673; salts 289; **digests 5,890 for one extra tree** |
| Out-of-domain values | 4,884 | 8 % | trace 79 × 2 points × 20 B + quotient chunks |
| Final poly, commitments, PoW, lengths | ~2,773 | 5 % | final poly 641 |

- The field elements are already fixed 4-byte. p3-monty-31 0.8.0 `Serialize` writes `to_le_bytes`
  in binary formats (`monty_31.rs:167`). So the varint idea in D-010 is obsolete.
- Opened values, salts and digests are uniformly random, so general-purpose compression has
  nothing to remove. Bit-packing 31-bit elements would save at most 1/32 of the values, about
  0.6 KB [E].
- 16 quotient matrices: the AIR's max constraint degree is 8, so
  `log2_ceil(8 + 1 − 1) = 3` → 8 chunks, doubled by ZK to 16 (`p3-uni-stark-0.8.0/src/symbolic.rs`,
  `prover.rs:209`). Each chunk also gets 5 random columns (`hiding_pcs.rs` `get_quotient_ldes`,
  ePrint 2024/1037 §4.2).

### 1.3 Where the CU goes (transfer units, SBF instruction profiles) [M]

Files: `bench/tx-reduce/profile-transfer-*.txt`. Unit CU minus traced instructions = syscall CU.

| Unit (CU) | Top costs |
|---|---|
| T (994k) | Runtime string formatting ≈ 24 % (`core::fmt::write`, `pad_integral`, `LowerHex`, `TypeTag::fmt`): p3-challenger 0.8.0 `pattern_hash()` renders the whole transcript pattern into a String on every call (`fs/pattern/sequence.rs:114-123`, documented "not in hot paths"). Also serde 11 %, quintic_mul 9 %, `fill_packed_shifted_powers` 9 %, challenger sample 8 % |
| C (962k) | `recompose_quotient_from_chunks` 39 % (scales with the 16 chunks); `Machine::eval` 18 %; serde 13 %; quintic_mul 11 % |
| M2 (672k) | **serde/postcard ≈ 44 %**, allocator + Vec building + drops ≈ 27 %, hiding-MMCS verify 17 %. Keccak syscalls ≈ 38k CU ≈ 6 % |
| R2 (715k) | `unit_r` 50 % (scales with the quotient width of 160); serde 22 % |
| F0 (390k) | quintic_mul 22 %, serde 19 %, batch inverse 14 % |
| Z (378k) | periodic columns 17 %, batch inverse 15 % |

- **Every unit spends 24,960 instructions in `chacha20::quarter_round`.** The verifier builds the
  hiding MMCS/PCS with `StdRng::from_seed` (streaming `config.rs`, same as circuits `make`) even
  though verification never draws randomness. Over the roughly 15 units, that is about 0.37M CU
  per proof [E: 24,960 × units].
- So CU can drop a lot without touching soundness [E]:
  - pin the pattern hash, as `log_quotient_chunks` already is;
  - drop the RNG;
  - parse zero-copy instead of through postcard/serde.
- This does not cut transactions today. It matters once bytes stop binding (8 KB transactions,
  aggregation).

## 2. Solana limits that matter

| Limit | Value | Status | Evidence |
|---|---|---|---|
| v1 transaction size | 4,096 B (legacy 1,232) | **Active on devnet and mainnet** | SIMD-0385 "status: Activated", table "transaction size 4096"; feature `txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL` (`agave v4.5.1 feature-set/src/lib.rs:1493`). Read-only `getAccountInfo` on 2026-12-18: devnet activated at slot 492,480,000 (now 534.4M, core 4.5.0); mainnet activated at slot 447,120,000 (now 483.0M, core 4.5.1) |
| v1 address lookup tables | none | by design | SIMD-0385: "does not include address lookup tables" |
| 8,192 B v1 transactions | — | **Draft, not implemented** | SIMD-0742 "status: Draft", created 2026-11-30; no matching gate in Agave master `feature-set/src/lib.rs` (grep 0742 / 8192: none) |
| SIMD-0296 larger transactions | — | Review | proposal front matter |
| CU per transaction | 1,400,000 | constant | `program-runtime/src/execution_budget.rs:26` `MAX_COMPUTE_UNIT_LIMIT` (v4.5.1) |
| Heap frame | 256 KiB | constant | same file:35 `MAX_HEAP_FRAME_BYTES` |
| Call depth | 64 | constant | same file:24 |
| Keccak syscall price | 85 + Σ max(10, len/2) per slice | active | `syscalls/src/lib.rs` `SyscallHash` (v4.5.1); `sha256_base_cost: 85`, `sha256_byte_cost: 1` |
| Keccak-p[1600] syscall | — | **Idea** | SIMD-0579 front matter. It would not help: we already use `sol_keccak256`, and hashing is ≤ 6 % of M-unit CU [M] |
| Per writable account per block | 24M CU | constant in code | `cost-model/src/block_cost_limits.rs:33` (v4.5.1). One operation writes about 7M CU to its session: fits |
| Block | 60M (100M under SIMD-0286) | 100M reported active | `block_cost_limits.rs:26-28`; activation read in `pq-verification-options.md` [M-x, experimental branch] |
| Loaded account data | 64 MiB max; v1 must set it explicitly | active | `execution_budget.rs:40`; SIMD-0385 config mask; D-022 |

No proposal was found to raise the 1.4M CU or 256 KiB limits (consistent with
pq-verification-options.md). This is not proof that none exists [U: search the SIMD repo again before
committing to a CU-bound design].

## 3. Levers

Txs are per operation (T/A/W). "Base" is today's pq128-prep with the SDK grid (18–19 / 19 / 16).
SPEC = inside SPEC as written, else a deviation (DECISIONS entry needed). Every row keeps 128-bit
conjectured security per the Plonky3 0.8.0 calculator, unless the row says otherwise.

| # | Lever | Bytes / CU effect | Txs after (T/A/W) | Effort | Risk | Security | SPEC | Devnet/mainnet today |
|---|---|---|---|---|---|---|---|---|
| Q1 | SDK chunk 3,800 → 3,866 (max grid) | +66 B per tx | 17 / 18 / 15 [M] | hours | low; check `v1size.test.mjs` (4,021 B at 3,800 → about 4,087 B) | none | yes | yes |
| Q2 | Final poly 8 → 32 (`log_final_poly_len` 5) | T −4.1 KB, A −4.0 KB, W −0.2 KB (mean of 6) [M]; CU −5 % [M] | with Q1: **16 / 17 / 14–15 [M]** | 1–2 d incl. COSTS refit, differentials, e2e | low | calculator 128 / proven 75, unchanged [M] | params (D-011 update) | yes |
| Q3 | Per-kind final poly: withdraw log 6 | W 51.3 KB mean vs 54.9 [M] | W 14 [E, formula] | +0.5 d | low | calc. not re-run for W at log 6 [U] | params | yes |
| Q4 | Planner: always fold the pqcb ix | e2e apply(deposit) put it in its own tx [M-x] | −1 in that case | 1–2 d | low | none | yes | yes |
| C1 | CU hygiene: pinned pattern hash, no RNG in the verifier, cache `Machine` | ≈ −0.6M CU per proof (≈ 8 %) [E from profile] | 0 now (bytes-bound) | 2–4 d | low; differentials must stay 0 mismatches | none (same checks) | yes (like D-033 logq pin) | yes |
| C2 | Zero-copy proof parsing in units | serde 11–44 % + alloc ≈ 27 % of unit CU [M profile] → maybe −30 % total [E] | 0 now; needed for 8 KB / aggregation | 1–2 wk | medium (new parser = audit surface) | none if differential-tested | yes | yes |
| P1 | One salt per Merkle leaf group (Plonky3 MMCS fork) | quotient salts 4,369 → 289: −4.1 KB [E, exact arithmetic on M breakdown] | 15 / 16 / 14 [E] | 3–5 d + review | medium: fork of `MerkleTreeHidingMmcs` and the streaming M units | hiding needs one ≥ 124-bit salt per hashed leaf; same-height matrices share one leaf hash [U: cryptographer sign-off] | **deviation** | yes |
| P2 | Commit randomisation poly R with the trace (one tree fewer) | −(batch-0 digests + salt + root) = T −6.2, A −7.4, W −6.1 KB [E from M breakdown] | with P1: 14 / 14 / 12 [E] | 1–2 wk + review | medium-high: uni-stark prover/verifier and transcript change, streaming T/R0/M0 rework | R is challenge-independent, and committing it earlier only removes prover freedom [U: cryptographer sign-off] | **deviation** | yes |
| P3 | Poseidon2 constraints at degree ≤ 4 (16 aux columns `y = (s + rc)^3`) | quotient 16 → 8 chunks: values −5.3 KB, OOD −0.8 KB; trace +1.7 KB → −4.4 KB (−6.6 KB without P1) [E]; C/R2 CU drop (both scale with chunks) [E]; prover faster (half-size quotient domain) [U] | with P1+P2: **13 / 13 / 11 [E]** | 1–2 wk (machine.rs, witness gen, verifier AIR) | medium | none (same statement; new AIR needs differentials and negative tests) | yes (D-005 update) | yes |
| P4 | Blowup 256 (14 queries) | −3.5 to −3.8 KB (mean of 6) [M] | −1 → 12 / 12 / 10 [E] | config | low | calculator 128 [M] | params | yes, but native prove 2× (transfer 394 → 762 ms, apply 782 → 1,483 ms [M]); browser ~5 s for apply [E from the 2.4–3.2× browser/native ratios] |
| P5 | Fewer committed columns (55 constant register columns in transfer; lookup range checks, SPEC §Circuits invites them) | ≈ −4 KB [E, large spread] | −1 [E] | 2–4 wk | medium-high | none | yes | yes |
| ✗ | Merkle caps 1–5 | +0.6 to +5 KB (no gain at 16 queries) [M] | — | — | — | — | — | — |
| ✗ | FRI arity 2/4/16 | arity 2/4 larger, 16 neutral [M] | — | — | — | — | — | — |
| ✗ | More grinding (24/26 bits) | g24: still 16 queries; g26: 15 queries, −2 to −4 KB, but native prove 2.6–5 s [M] | — | — | browser time | calc 128 | — | — |
| ✗ | Shorter digests / fewer salt elements | collision term 128 needs 32-byte digests; salts are the ZK guarantee | — | — | — | **lowers security** | — | — |
| ✗ | Generic compression | data is uniformly random | — | — | — | — | — | — |
| A1 | Combined apply+transfer (and apply+withdraw) circuit: the sender sweeps its pending notes in the same proof | one proof ≈ apply size + ~2–4 KB [E] | an active user's "receive then send" goes from 16 + 17 to ~17–18 txs [E] | 1–2 wk | medium (new circuit) | none | **deviation** (new instruction/circuit) | yes |
| A2 | SIMD-0742 8 KB v1 transactions | chunk ≈ 7,960 B [E] | Q-stage: 8 / 9 / 8; with P1–P3: 6 / 7 / 6, but CU floor 6 / 6 / 5 → CU-bound; needs C1/C2 [E] | SDK constant + planner | none | none | protocol | **no: Draft, no feature gate** |
| A3 | Recursive aggregation (Plonky3-recursion: N user proofs → 1, Keccak-Merkle outer layer for on-chain) | ≈ (100–150 KB)/N + ≈ 350 B per op [E, pq-elgamal-replacement §(d)] | ≈ 0.5–0.7 tx/op at N = 64 [E]; ≈ 2–3 at N = 16 [E] | months (pq-elgamal-replacement: 4–6 person-months to a mainnet candidate) | high: recursion code unaudited (its README); it depends on p3 `0.9.0-rc.2`, we are on 0.8.0; inner proofs need a Poseidon2 config; ext-5 support [U] | soundness unchanged (verified on-chain); aggregator affects liveness only, keep the direct path | **deviation** | the program side yes; the aggregator is an off-chain service |
| ✗ | Single proof for N users without recursion (batch-stark) | the prover would see every user's witness | — | — | **breaks privacy** | — | — | — |

## 4. Measurements done here

1. **Lever sweep** (`circuits/examples/tx_levers.rs`; `bench/tx-reduce/tx_levers.txt`, `tx_levers_reps.txt`) [M].
   - Each variant: the smallest query count that Plonky3 0.8.0's calculator scores ≥ 128
     conjectured, then a real proof, verified natively.
   - Mean sizes over 6 proofs:

   | Variant | transfer | apply | withdraw | native prove T / A / W (median) |
   |---|---|---|---|---|
   | base (pq128-prep: b128, q16, arity 8, final 8) | 64,372 | 66,857 | 55,089 | 394 / 782 / 211 ms |
   | final 16 (log 4) | 60,385 | 66,996 | 54,801 | 385 / 771 / 181 |
   | **final 32 (log 5)** | **60,257** | **62,833** | **54,887** | 394 / 789 / 256 |
   | final 64 (log 6) | 59,970 | 62,567 | 51,278 | 392 / 752 / 184 |
   | arity 16 + final 32 | 61,825 | 63,687 | 52,451 | 390 / 777 / 194 |
   | b256 q14 | 59,750 | 62,710 | 51,702 | 779 / 1,461 / 388 |
   | b256 q14 + final 32 | 56,641 | 58,993 | 51,425 | 762 / 1,483 / 424 |

   - Single proofs vary by about ±2 KB, because the pruned Merkle paths depend on the random query
     positions. That spread alone moves the count by 1 (base transfer: 17 or 18).
2. **Streaming verifier at final 32** (`bench/tx-reduce/f5-*`). SBPF v3 build of the verifier
   (760,512 B), LiteSVM 0.18.4, devnet feature snapshot, 1.4M CU, 256 KiB heap, 5 proofs per kind,
   15 orders each [M]:

   | Kind | Planned txs (3,800 grid) | **Planned (3,866 grid)** | Max CU / tx | Peak heap | Total CU / proof (base → final 32) | Largest unit |
   |---|---|---|---|---|---|---|
   | transfer | 17–18 | **16** | 1,254,626 | 116,160 | 7.41–7.45M → **7.06–7.11M** | T 994,540 |
   | apply | 18 | **17** | 1,183,700 | 230,032 | 8.26–8.29M → **7.82–7.87M** | C 1,177,571 |
   | withdraw | 16 | **14–15** | 1,205,997 | 93,456 | 6.54–6.57M → **6.26–6.33M** | T 934,705 |

   - Every flow verified and every transaction succeeded (the harness asserts both).
   - Transfer now has 2 FRI rounds (no P2 unit), and the F units got cheaper (transfer F0
     456k → 390k).
   - The static COSTS bounds were not refitted. They are still the pq128-prep values (higher than
     measured), so the plans are conservative.
3. **Security gate at final 32** (`bench/tx-reduce/security-final5.log`) [M]: conjectured 128,
   proven 75 for all three circuits (unchanged). Test passes.
4. **SBF profiles** of 6 transfer units (section 1.3) [M].

Not run on the final-32 config: native/SBF differentials, refcheck, harness security tests, SDK,
CLI e2e and attacks. All of these are needed before shipping Q2. I made no browser measurement
(prove time is the same natively, so I expect the same in the browser [E]).

## 5. Ranked plan and target counts

| Stage | Contents | Target txs T / A / W | Basis | Effort | Demo on devnet |
|---|---|---|---|---|---|
| 0 (today, pq128-prep) | — | 18 / 18 / 15 (e2e); planner 18–19 / 19 / 16 | [M-x] | — | after the 128-bit rollout |
| **1 Quick wins (days)** | Q2 final 32 + Q1 3,866 grid; Q4 always fold; Q3 withdraw final 64; C1 CU hygiene | **16 / 17 / 14** (Q1+Q2 measured 16 / 17 / 14–15) | [M] for 16 / 17 / 14–15; W 14 [E] | 3–5 d. Fold into the 128-bit fix: the same green-verifier deployment, DECISIONS entry updating D-011, COSTS refit | **Yes, today.** Only active features. "Fully verified on-chain in 16 transactions" |
| **2 Medium (weeks)** | P3 degree-4 AIR (within SPEC); P1 + P2 Plonky3 fork (deviation + cryptographer review); C2 zero-copy parsing | **13 / 13 / 11** (worst-case sizes) | [E] from the measured breakdown | 4–6 wk + external review of P1/P2 | Yes: same limits; a new verifier ID again (blue/green as in pq128-prep item 4) |
| 2b (optional) | P4 blowup 256 and/or P5 narrower trace | 12 / 12 / 10 → ~11 / 11 / 9 | [E]; P4 size [M] | +1–4 wk | Yes, but P4 doubles prove time |
| 3 Long term | A1 combined apply+send (cuts operations, not txs per operation); A2 when SIMD-0742 activates (≈ 6–7, CU-bound → C2 required); A3 recursive aggregation with a direct fallback path | ≈ 6–7 with 8 KB; ≈ 0.5–0.7 per op amortised at N = 64 | [E] | A1 1–2 wk; A2 small once active; A3 months | A1 yes; A2 no (Draft); A3 a localnet prototype first (pq-elgamal-replacement phase 1: 4–6 wk) |

Why this order:
- Stage 1 is measured, free in security and prove time, and rides on a deployment we must make
  anyway.
- Stage 2 is the last big single-proof gain. After it, a single 128-bit hash-based proof sits near
  40–48 KB, which is 11–13 transactions of 4 KB.
- After that, only bigger transactions or amortisation move the number, and both need the CU work
  (C1/C2) to pay off.

## 6. Unverified items and the check for each

- P1/P2 savings are exact arithmetic on measured components, but the forks are not built. Check:
  implement them in a vendored p3 under `[patch]`, run `tx_levers`, then the differentials.
- P1/P2 soundness and ZK. Check: cryptographer review against ePrint 2024/1037 and the Plonky3
  hiding-PCS design.
- P3 size, CU and prove time. Check: build the degree-4 machine and run `tx_levers` plus the units.
- C1/C2 CU savings, estimated from profiles. Check: implement and re-run `units 5`.
- Withdraw final 64: calculator and on-chain CU. Check: `tests/security.rs` with per-kind params,
  then the units/flow.
- Aggregated proof size and CU, and whether the recursion repo supports ext-5. Check:
  pq-elgamal-replacement aggregation phase 1.
- Real-devnet CU versus LiteSVM. Check: the 128-bit fix rollout on devnet (Stage 1).
- Whether any proposal raises 1.4M CU or 256 KiB. Check: search the SIMD repo proposals.
