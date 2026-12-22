# 12 KB vs 4 KB Solana transactions for pqcb

*Research note, 2026-12-18*

This note asks what pqcb (post-quantum confidential balances on Solana) would gain if Solana
allowed **12 KB (12,288-byte) transactions** instead of today's **4 KB (4,096-byte)** limit. It
covers what 12 KB enables, how it changes our design, and what we would need to build to use it.

Labels used throughout:
- **[M]** measured in this repository (LiteSVM or native run; how to reproduce is at the end).
- **[C]** read in code, an official spec or an official Solana statement (source given).
- **[O]** read on-chain with read-only RPC.
- **[E]** estimate (the derivation is given). **[E-sim]** output of our transaction planner, which
  replays the verifier's own scheduler with its static compute bounds.
- **[U]** unverified (the check that would settle it is named).

> **Note added with Stage 1 (D-041).** This study ran on experimental branches (`exp/tx-12kb` on
> top of `exp/tx-reduce`) that are not merged and not on GitHub; `bench/tx-12kb/` and
> `bench/tx-reduce/` exist only there. Stage 1 merged the same parameters and C1 cleanup with
> refitted compute bounds. Re-run on the Stage 1 code (`SV_TX_MAX=12288 … pqcb-stream-harness flow
> 5`, logs in `bench/stage1/flow12k_*.log`): **7–8 / 8 / 7** transactions, peak heap 231,424 B,
> every flow verified, the same as below; largest transaction 1,249,283 CU (below: 1,247,388;
> proofs are random per run). At 4 KB Stage 1 measured 16–17 / 17 / 14–15 (`bench/stage1/flow4k_*.log`).
> The `plan` command and `SV_COST_SCALE` used in section 9 were not merged, so the [E-sim] rows
> cannot be reproduced on main.

---

## TL;DR

1. **12 KB transactions do not exist on Solana and nothing proposes them.** Today v1
   transactions are capped at 4,096 B (live on mainnet and devnet). The only proposed next step is
   **8,192 B** (SIMD-0742, Draft, no feature gate, "not scheduled" per the official upgrades page).
   **Update 2026-12-21:** SIMD-0784, "Increase TxV1/TxV2 Size Limit to 12288 Bytes", was opened on 2026-12-20 as [PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784) in solana-foundation/solana-improvement-documents: status Idea, not merged; it does not change compute-unit costs, so the 1,400,000 CU per-transaction cap stays. **Update 2026-12-22:** PR #784 was closed unmerged; the proposal continues as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787).
   SIMD-0742 explicitly rejects 8,193 B even after activation, and it picked 8,192 because the
   contributors wanted a power of two. No SIMD, open SIMD pull request, feature gate, Agave or
   Firedancer code mentions any size above 8 KB [C]. Treat this note as a **what-if**: it shows how
   far larger transactions alone can take us.
2. **Measured: 12 KB would cut a transfer from 16 to 7–8 transactions** (apply 17 → 8, withdraw
   14–15 → 7). That is roughly half. Every flow verified on LiteSVM with the same deployed-style
   verifier program and real limits (1.4M CU, 256 KiB heap) [M].
3. **At 12 KB, bytes stop being the limit. Compute and unit order take over.** With unlimited
   transaction size the planner still needs **7 / 8 / 6** transactions [E-sim]. So 12 KB already
   gets within 0–1 transaction of what *any* size increase could give with today's verifier.
   16 KB, 64 KB or anything larger would add almost nothing on its own.
4. **To get the most out of 12 KB, the verifier must use less compute and schedule better.**
   - A ~30 % compute cut (zero-copy proof parsing, "C2") gives **6–7 / 7 / 6** [E-sim].
   - Smaller proofs (roadmap Stage 3) plus C2 give about **5 / 5–6 / 4–5** [E].
   - Two scheduler fixes we found here would each save about 1 more: let the first (Init)
     transaction run verification work (it carries 12 KB of proof but runs 0 units today [M]), and
     split the large units at the end of the dependency chain [E].
5. **12 KB does not make a single-transaction transfer possible.** One verification costs
   5.7–7.3M CU [M] against 1.4M per transaction. That alone forces at least 5 transactions,
   whatever the size.
6. **It does make some options much cheaper:**
   - **Proven 128-bit security** (degree-8 extension field, ~125–148 KB proofs) would take about
     **11–14 transactions** at 12 KB instead of about 33–39 at 4 KB [E]. That is close to what the
     conjectured-128 design costs today at 4 KB.
   - **Aggregation** (one recursive proof for many users) would drop from about 0.5–0.7 to about
     0.2–0.25 transactions per operation at 64 users per batch [E]. At 12 KB, settling a batch is
     limited by account locks (64 today) rather than bytes.
7. **Being ready costs almost nothing.** The verifier needs no change and no redeploy: the chunk
   size is a per-session parameter, and the same program verified 4 KB and 12 KB chunks [M]. The
   size-agnostic SDK being built in Stage 1 reads the size from feature gates; supporting 12 KB
   would be one table row once a gate exists [C]. The real work is the compute and scheduling
   work, which also pays off at 8 KB and for aggregation.

**Verdict:** 12 KB would be a large, cheap win (about 2× fewer transactions, fewer wallet
approvals, half the signature fees) but it is not on Solana's roadmap. It does not change our
architecture. It makes the compute work (C2, unit planning) the next bottleneck, which is already
on our roadmap. Plan on 4 KB now and 8 KB as the only proposed step. Keep the code size-agnostic so
any larger size is a configuration change.

---

## 1. Background in plain words

**What pqcb does.** Each confidential account holds a hash commitment to its balance (Poseidon2).
To transfer, apply incoming payments, or withdraw, the user's device builds a zero-knowledge proof
(a Plonky3 STARK, hash-based, no trusted setup). Payment details for the recipient are encrypted
with ML-KEM + X25519. Our own on-chain program checks every proof. Everything that guards
soundness and spending rights is post-quantum.

**Why a proof needs many transactions.** A proof is 53–64 KB at our 128-bit parameters [M]. A
transaction can carry at most 4,096 B. So the client uploads the proof in **chunks** into a
temporary "verify session" account. Checking the proof costs 5.7–7.3M compute units (CU) [M], but
one transaction may use at most 1.4M CU [C]. So the checking is split into **units** (named T, Z,
C, R0–R2, M0–M2, F0–F2, P0–P1, H). Each transaction writes one chunk and then runs every unit whose
inputs have arrived and whose CU still fits. A transaction that only runs units (no chunk) is a
**crank**.

**Two floors decide the count:**
- **Bytes floor:** how many chunks the proof needs. At 4 KB, one transaction carries 3,866 B of
  proof (230 B go to the signature, accounts, blockhash and headers) [M].
- **CU floor:** total CU ÷ ~1.38M usable per transaction, plus losses from packing whole units
  and from units that must wait for earlier units (the **dependency chain**: T → Z → C;
  T → R → M; all R → F → P).

At 4 KB the bytes floor is far above the CU floor, so every transaction carries a chunk and the
count is set by bytes. At 12 KB the two floors are close, and the dependency chain decides.

**Stages referred to below** (from our roadmap):
- *Today:* 128-bit parameter fix (degree-5 field, blowup 128, 16 queries).
- *Stage 1 quick win + C1:* final FRI polynomial 8 → 32, chunks sized from real transactions,
  and a compute cleanup (C1: unused RNG and runtime string formatting removed, −7 to −9 % CU).
- *C2:* zero-copy proof parsing; parsing and allocation are a large share of unit CU (serde up to
  44 % and allocation ~27 % of the Merkle unit) [M profiles]. Estimated ~−30 % CU [E].
- *Stage 3 proof shrink:* degree-4 Poseidon2 constraints, one salt per Merkle leaf, randomising
  polynomial committed with the trace. Proofs about 46 / 48 / 42 KB [E].
- *Stage 4 aggregation:* many users' proofs combined into one recursive proof that anyone can
  build, with the direct path kept.

---

## 2. Status of 12 KB on Solana

Checked 2026-12-18: Agave `master` at `e16c8b2a`, Firedancer `main` at `c1c84d91`, the SIMD
repository (all 152 proposals, all open pull requests, the 100 most recently closed), the
solana.com upgrades pages (source in `solana-foundation/solana-com`), and read-only RPC on
mainnet-beta (slot 483,077,885, Agave 4.5.1) and devnet (slot 534,487,541, Agave 4.5.0).

| Item | Status | Source |
|---|---|---|
| **12 KB (or anything above 8 KB) transactions** | **None.** No SIMD, no open SIMD PR, no feature gate, no Agave or Firedancer code | [C] SIMD proposals list and PR titles/bodies (searched for 12288, 16384, "12 KB", "16 KB", "transaction size", "size limit", "MTU"); Agave `feature-set/src/lib.rs` (no size gate other than `enable_tx_v1`) |
| v1 transactions, 4,096 B (SIMD-0385) | **Active** on mainnet (slot 447,120,000) and devnet (slot 492,480,000) | [O] feature `txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL`; [C] Agave `runtime-transaction/src/transaction_limits.rs`: `MAX_V1_TRANSACTION_SIZE = 4096`; Firedancer `src/ballet/txn/fd_txn.h`: `FD_TXN_MTU (4096UL)` |
| 8,192 B v1 transactions (SIMD-0742) | **Draft**, merged as a draft 2026-11-30. **No feature gate.** Official page: mainnet and devnet activation "Not scheduled" | [C] SIMD-0742 front matter; solana.com `upgrades/doubling-transaction-sizes.mdx` (published 2026-12-04) |
| SIMD-0742 hard cap | 8,193 B is **rejected** even with the feature active. "Contributors agreed on 8192 bytes for the next increase to keep the limit a power of two." Its motivation is room for 128 account addresses, not payload | [C] SIMD-0742 Conformance table and Motivation |
| Why 4,096 was chosen | Official page: it "matches the standard 4 KiB memory page used by validator hardware"; above the MTU a transaction spans several QUIC frames and "a single dropped frame triggers a retransmit of the whole set" | [C] solana.com `upgrades/larger-transaction-sizes.mdx` |
| Fees for larger transactions | Base fee = signatures × lamports per signature; size does not enter it. Official page: "the scheduler is expected to require higher priority fees to land" larger transactions | [C] Agave `fee/src/lib.rs` `calculate_signature_fee`; solana.com page above. The amount of any size premium is [U] |
| Block-packing cost of bytes | Cost model adds `instruction_data_len / 4` cost units (`INSTRUCTION_DATA_BYTES_COST = 140 / 30 = 4`). A 12 KB chunk adds about 3,000 units, against ~1.2M CU of verification in the same transaction | [C] Agave `cost-model/src/block_cost_limits.rs:20`, `cost_model.rs:180` |
| Transport (QUIC) | One transaction is one QUIC stream; the receive window and max stream bytes are set to `MAX_V1_TRANSACTION_SIZE`. A larger size needs these raised (SIMD-0742 lists the same work for 8 KB) | [C] Agave `core/src/validator.rs:621-622`; `streamer/src/nonblocking/quic.rs` |
| v1 wire format headroom | Instruction data length is a `u16`, so up to 65,535 B per instruction is representable | [C] SIMD-0742 Detailed Design |
| CU per transaction 1.4M; heap 256 KiB | Unchanged; no proposal to raise them found | [C] Agave `program-runtime/src/execution_budget.rs:26,35`; SIMD proposal titles |
| Remaining-CU syscall (SIMD-0049) | Withdrawn, so units keep static CU bounds | [C] front matter (checked in an earlier report) |
| Account locks 96 (SIMD-0596) / 128 (SIMD-0743) | Gates in Agave master; **not activated** on mainnet; on devnet 96 not activated and 128 has no account. Default stays 64 | [O] feature accounts `28mfE1G1…` and `u1288hz6…`; [C] `transaction_limits.rs` |
| Per writable account per block | 24M CU | [C] `block_cost_limits.rs:33`. One operation writes ≤ 7.3M CU to its session account, so it fits in one block at any size |
| Block limit 100M | Active on both | [O] `P1BCUMpA…` |
| 200 ms slots (SIMD-0525) | Active on both (from an earlier read the same day) | [O] |
| Wallet and RPC support above 4 KB | Official page for 8 KB: "every wallet, relay, and RPC provider in the path must support the larger payload" | [C] `doubling-transaction-sizes.mdx` |

**Reading of the status.** 12 KB is not proposed, and the stated preference for powers of two
means any step after 8 KB would more likely be 16 KB than 12 KB. That is an inference from the
SIMD's wording, not a plan anyone has stated [U]. Section 3 shows that, for us, 12 KB and 16 KB
would give almost the same result, because compute binds first.

---

## 3. What 12 KB does for pqcb

### 3.1 Measured: 12 KB flows on LiteSVM

Setup: the streaming verifier built for SBPF v3, LiteSVM 0.18.4, devnet feature snapshot, real
limits (1.4M CU, 256 KiB heap), 5 proofs per kind, Stage 1 parameters (final polynomial 32) with
C1. The transaction size is set with `SV_TX_MAX=12288`, and chunks are sized from real serialized
transactions. LiteSVM executes 12,288 B v1 transactions, so CU and heap are real; cluster
acceptance is not modelled (no cluster accepts them).

| | 4,096 B (live) [M] | **12,288 B [M]** | 12 KB chunks + cranks | Proof per chunk | Max CU in one tx (12 KB) | Peak heap (12 KB) | Total CU per proof |
|---|---|---|---|---|---|---|---|
| transfer | 16 | **7–8** | 5–6 + 2 | 12,058 B (first 11,569) | 1,206,810 | 123,024 | 6.47–6.52M |
| apply | 17 | **8** | 6 + 2 | 12,058 B (first 11,409) | 1,184,895 | 231,424 | 7.22–7.27M |
| withdraw | 14–15 | **7** | 5 + 2 | 12,058 B (first 11,665) | 1,247,388 | 97,216 | 5.66–5.73M |

- All 15 flows verified and every transaction succeeded (the harness asserts both).
- The 4 KB column has 0 cranks: it is purely bytes-bound. The 12 KB column has 2 cranks in every
  flow: those are the dependency tail.
- Overhead per transaction is the same 230 B, so a 12 KB transaction carries 12,058 B of proof,
  3.12× a 4 KB transaction.
- Total CU per proof is the same at both sizes (packing changes, the work does not).
- Heap does not limit 12 KB: the apply peak (231 KB of 256 KiB, 88 %) is a single unit, as at
  4 KB (230 KB).

**What one 12 KB transfer looks like** (proof 0, 59,484 B) [M]:

| Tx | Carries | CU | Units run |
|---|---|---|---|
| 1 Init | 12,288 B | 4,998 | none |
| 2 | chunk 4 (tail) | 1,186,966 | T, Z |
| 3 | chunk 1 | 1,091,941 | M0, R0, R1 |
| 4 | chunk 3 | 938,133 | C |
| 5 | chunk 2 | 1,087,345 | M1, H, R2 |
| 6 | crank | 999,635 | M2, F0 |
| 7 | crank | 1,157,284 | F1, F2, P0, P1 |

Two things stand out:
- **The Init transaction does no verification.** It carries a full 12 KB of proof but runs no
  units (5k CU). At 4 KB this does not matter; at 12 KB it wastes one of about seven compute
  slots.
- **The last two transactions are cranks.** The fold units (F) need every R unit done; the
  P units need every F unit. The largest units (T ≈ 0.84–0.9M, C ≈ 0.94–1.15M CU) cannot share a
  transaction with each other.

### 3.2 Simulated: where the floor is

The planner replays the program's scheduler with the static per-unit CU bounds. At 12 KB it
reproduces the measured flows exactly (7–8 / 8 / 7), so it is a reliable guide for "what if units
were cheaper" [E-sim]. Scaling all unit bounds stands in for compute work such as C2:

| Unit CU (vs today) | 12,288 B | Unlimited size (planner only) |
|---|---|---|
| 100 % (today, C1) | 7–8 / 8 / 7 | **7 / 8 / 6** |
| 85 % | 7 / 8 / 6 | 6 / 6 / 6 |
| 70 % (≈ C2) | **6–7 / 7 / 6** | 5 / 6 / 5 |
| 50 % | 6 / 6 / 5 | 4 / 4 / 4 |

Reading:
- **With today's verifier, unlimited bytes would save at most one transaction over 12 KB.** Bytes
  are no longer the problem at 12 KB.
- Once compute is cut, bytes start to matter a little again: at 70 % CU, 12 KB is one transaction
  behind unlimited size (6–7 / 7 / 6 vs 5 / 6 / 5); at 50 % it is 1–2 behind. A size above 12 KB
  would only pay off after large compute cuts.
- At 12 KB, compute cuts pay off only partly, because the Init slot is idle and the dependency
  tail stays. Even at half the CU, apply stays at 6.
- The rule of thumb at 12 KB is roughly `1 (Init) + ⌈total CU / 1.38M⌉ + 0–1 for the tail`
  [E, fits all rows above].

### 3.3 Transactions per operation, by stage (transfer / apply / withdraw)

| Stage | 4,096 B (live) | 12,288 B (hypothetical) | Basis |
|---|---|---|---|
| Today (128-bit fix, before the quick win) | 18 / 18 / 15 (end to end) | ≈ 8–9 / 9 / 7–8 | 4 KB [M, earlier branch]; 12 KB [E]: proofs ~4 KB larger and ~12 % more CU than the next row |
| **Stage 1: quick win + C1** | **16 / 17 / 14–15** | **7–8 / 8 / 7** | [M] both |
| + C2 zero-copy parsing (~−30 % unit CU) | 16 / 17 / 14–15 (still bytes-bound) | **6–7 / 7 / 6** | 4 KB [M] (C2 does not change bytes); 12 KB [E-sim] |
| + Init runs units and the tail units are split (new, section 5) | unchanged | ≈ 5–6 / 6 / 5 | [E]: −1 for the idle Init slot, the tail partly absorbed |
| Stage 3 proof shrink (≈ 46 / 48 / 42 KB) + C2 | 13 / 13 / 11 | ≈ 5 / 5–6 / 4–5 | 4 KB [E, earlier report]. 12 KB [E]: bytes floor 4 / 5 / 4 chunks; CU ≈ 4–4.5M after C2 and the smaller C and R2 units → 1 + 3–4 |
| Stage 3 + blowup 256 | 12 / 12 / 10 | ≈ 4–5 / 5 / 4 | [E]; proving 2× slower [M native, earlier report] |
| Aggregation, 64 users per batch | ≈ 0.5–0.7 per operation | ≈ 0.2–0.25 per operation | [E], section 4.4 |

All rows keep 128-bit conjectured security (Plonky3 0.8.0 calculator) unless they say otherwise.
End-to-end counts can add one transaction when the client puts the final pqcb instruction in its
own transaction [M, earlier e2e runs].

---

## 4. Design effects

### 4.1 Does 12 KB change any design choice?

No. The architecture stays the same: chunked upload into a verify session, streaming verifier,
units with static CU bounds, client-side proving. 12 KB changes **which limit binds**, and so
**which optimisation matters next**:

| Concern | At 4 KB | At 12 KB |
|---|---|---|
| What sets the count | Proof bytes | CU per transaction + unit dependencies |
| Most valuable optimisation | Smaller proofs (Stage 3) | Lower CU per unit (C2), smarter scheduling, then smaller proofs |
| Value of C1/C2 compute work | None for the count (only cost and margin) | Direct: about −1 transaction per ~30 % CU |
| Value of proof shrink | −3 to −4 transactions | −1 to −2 transactions |

### 4.2 A single-transaction transfer?

**Not possible at 12 KB, or at any size, with a full on-chain proof check.**
- Bytes: 53–64 KB per proof [M] is more than 12,288 B. Even a heavily compressed final STARK is
  estimated at ≥ 15 KB at 128-bit security [E, earlier single-transaction report].
- Compute: 5.7–7.3M CU per proof [M] against 1.4M per transaction [C]. With unlimited size the
  planner needs 6–8 transactions [E-sim].
- The only single-transaction routes remain the ones our rules exclude: a Groth16 wrapper (not
  post-quantum) or an attester's signature (a trusted party). 12 KB would make an attester route
  with a post-quantum signature fit more easily, but it is still trust-based, so it stays off the
  roadmap.

### 4.3 Proven 128-bit security becomes practical

Our parameters are 128-bit *conjectured* and about 75-bit *proven* in Plonky3's calculator. The
proven-128 option (degree-8 extension field, 32 queries) has measured proof sizes of 141,342 /
147,870 / 125,109 B [M, earlier branch].

| | 4,096 B | 12,288 B |
|---|---|---|
| Bytes floor (transfer / apply / withdraw) | ≈ 37 / 39 / 33 | ≈ 12 / 13 / 11 |
| CU | ≈ 10M+ per proof [E, earlier report], so CU floor ≈ 1 + 8 | same |
| Likely count | ≈ 37 / 39 / 33 (bytes-bound) | ≈ 12–14 / 13–14 / 11–12 [E] |

So at 12 KB, **proven 128 would cost about what conjectured 128 costs today at 4 KB**. That makes
it a realistic mainnet option instead of a 2.3× penalty. It still needs a verifier session layout
change (32 queries overflow the 2,048 B read-only area) and its own CU measurement [U: build the
ext8 verifier and run the 12 KB flow].

### 4.4 Aggregation and batch settlement

Aggregation estimates (from earlier work, not built): one aggregated proof ≈ 100–150 KB and
≈ 8–12M CU per batch [E]; each user's settlement record ≈ 236 B of data [C, program source].

| Per batch of 64 | 4,096 B | 12,288 B |
|---|---|---|
| Upload and verify the aggregated proof | ≈ 27–40 txs (bytes-bound) | ≈ 10–14 txs (bytes ≈ 9–13 chunks, CU floor ≈ 7–10) [E] |
| Settlement records per transaction | ≈ 13–15 (bytes-bound) | ≈ 30 with 64 account locks (locks bind, about 2 writable accounts per user); ≈ 38 with 96 locks (bytes bind again) [E] |
| Total per operation | ≈ 0.5–0.7 | ≈ 0.2–0.25 |

At 12 KB, the account-lock gates (SIMD-0596 to 96, SIMD-0743 to 128) start to matter for us:
they decide how many users one settlement transaction can update. Both are inactive today [O].
Aggregation's CU per batch is unmeasured [U: aggregation phase 1].

### 4.5 User experience

- **Wallet approvals.** One approval per transaction without a relayer: 16–17 → 7–8. With the
  planned one-click flow (one approval for the whole upload, roadmap Stage 2) it is one approval
  at both sizes, so 12 KB mostly helps the case without a relayer.
- **Latency.** Fewer round trips. If the client sends transactions one after another and waits
  for each confirmation, the time scales with the count, so about half [E]. All transactions of one
  operation write the same session account, and together they stay under the 24M per-account
  block limit, so at best an operation could land in one or two 200 ms slots at either size [E].
  Real latency depends on the client's send strategy [U: measure on devnet once the SDK pipelines
  sends].
- **Failure surface.** Fewer transactions means fewer chances of a dropped or expired transaction
  mid-upload. Retries are already safe: chunks are write-once and a failed transaction changes
  nothing [C, verifier write-once check].
- **Device side.** No change: proving time and memory are set by the proof, not the transaction
  size.

### 4.6 Cost per operation

| Cost | 4,096 B | 12,288 B |
|---|---|---|
| Base fee (signatures; Init has 2) | 17 / 18 / 15–16 signatures | 8–9 / 9 / 8 signatures: about −50 % |
| Priority fee | v1 states a total in lamports per transaction [C]. If priced per CU, unchanged (same ~6.5M CU per operation); if larger transactions carry a premium, partly offset [U] |
| Session rent | ≈ proof size + header, refunded when the session closes. Same at both sizes |
| Block-packing cost of data | ≈ 1,000 units per tx | ≈ 3,000 units per tx; negligible next to ~1.2M CU |

Lamports per signature is a cluster parameter; we did not re-read its current value [U: RPC
`getFeeForMessage`]. The ratio holds regardless.

### 4.7 Attack surface

Unchanged in substance. The verifier code and its checks are the same; only the chunk grid
(a per-session parameter, validated at Init) differs. Two points to keep:
- The client must only use a size the cluster actually accepts. Sizing from on-chain feature gates
  (as the Stage 1 SDK does) avoids rejected transactions. A wrong size costs liveness, not safety.
- The cost to an attacker of opening junk verify sessions is the session rent (D-035), which does
  not depend on transaction size.

### 4.8 Comparison with Helius's post-quantum direction

Helius's Privacy Rings transfer is one ~1.3 KB transaction today, using Groth16 and Ed25519; its
post-quantum plan names "recursive STARKs" without sizes or code [C/H, earlier comparison report].
12 KB does not change the conclusion of our earlier report:
- A post-quantum signature (ML-DSA-44 under the SIMD-0759 idea: 1,312 B key + 2,420 B signature
  [C]) plus a Groth16 proof would fit in 12 KB, but Groth16 is not post-quantum.
- A fully post-quantum single transaction (a STARK verified on-chain) does not fit, for the
  compute reason in 4.2. Any STARK design, ours or theirs, hits the 1.4M CU limit.
- So 12 KB narrows the gap in transaction count (ours 7–8, or ~5 after the work above) but does not
  allow a fully post-quantum single-transaction claim for anyone.

---

## 5. What to build to use 12 KB on day one

| # | Work | Why | Effort | Status |
|---|---|---|---|---|
| 1 | Size-agnostic SDK: size read from on-chain feature gates; chunks sized from real serialized transactions | Use any size the day it activates | In Stage 1. Adding a size is one entry in the SDK's gate table (`TX_SIZE_GATES`) once a gate ID exists: hours | In progress [C, Stage 1 SDK code] |
| 2 | Verifier | Nothing to do: the chunk grid is a session parameter (u32 offsets, u16 chunk count); the same program verified 4 KB and 12 KB chunks | 0 | Done [M] |
| 3 | One source of truth for unit CU bounds (Rust and SDK copies today) | The SDK planner must match the program exactly once cranks appear | 1 d [E] | Planned |
| 4 | C1 compute cleanup in the real verifier | −7 to −9 % CU; verdict-equivalent | 1–2 d | In Stage 1 |
| 5 | C2 zero-copy parsing | ≈ −1 transaction at 12 KB (7–8 / 8 / 7 → 6–7 / 7 / 6) | 1–2 wk + differential tests [E] | Roadmap Stage 3 |
| 6 | **Let Init run units** (new finding): Init would carry the head and tail sections so T and Z can run in the first transaction | ≈ −1 transaction at 12 KB; no effect at 4 KB | 3–5 d + security review of the Init path (write-once and status rules) [E] | Not planned. Worth adding as a parking-lot item |
| 7 | **Re-plan the tail units** (new finding): split C and the F/P fold units more finely, or relax the "F needs every R" dependency where the math allows | Removes the last crank; apply would reach 6 | 1–2 wk [E]; changes security-critical verifier code | Not planned |
| 8 | Heap check for combined units | Apply's peak is 88 % of 256 KiB. Running more units per transaction must not push it over | Part of 6–7 | — |
| 9 | Wallet and RPC support above 4 KB | Every wallet, relay and RPC in the path must accept the larger size [C] | Outside our code | Depends on the ecosystem |

**How easy is the switch itself?** Very easy, once Stage 1's SDK lands: no program redeploy, no
proof-format change, one gate entry. Getting the *full* benefit (about 5 instead of 7–8) is the
weeks of compute and scheduling work in rows 5–7. That work also pays off at 8 KB and for
aggregation, so none of it is wasted if 12 KB never comes.

---

## 6. Verdict

**How much 12 KB helps.** About 2×: 16 / 17 / 14–15 → 7–8 / 8 / 7 measured, and about 5 per
operation after compute and scheduling work. It roughly halves signature fees and approvals
without a relayer. It makes proven-128 security and aggregation much cheaper.

**What it does not solve.**
- A single-transaction, fully post-quantum transfer: compute rules it out at any size.
- Compute per operation, priority fees per CU, proving time on the device, rent.
- The need for C2 and better unit planning: at 12 KB they become the main levers.

**Fit with the roadmap.**

| Roadmap stage | Effect of 12 KB |
|---|---|
| Stage 1 (128-bit fix, quick win, C1, size-agnostic SDK) | Makes us ready. No extra work beyond the SDK gate table |
| Stage 2 (UX: one-click, lanes) | One-click matters slightly less, but remains the main UX fix because 12 KB is not coming soon |
| Stage 3 (smaller proofs, C2) | At 12 KB, C2 would matter more than the proof shrink. At 4 KB and 8 KB the order stays as planned |
| Stage 4 (aggregation) | ≈ 2.5× fewer transactions per batch; account locks (SIMD-0596/0743) become the settlement limit |
| Optional proven-128 | Becomes realistic: ≈ 12–14 transactions instead of ≈ 37–39 |

**Recommendation.** Do not plan on 12 KB: it is not proposed, and the official direction is
8 KB, powers of two, and caution about bandwidth. Keep the SDK size-agnostic (Stage 1), and add
two parking-lot items that this study found: "Init runs units" and "re-plan tail units". Both turn
any larger transaction size, including 8 KB, into fewer transactions.

---

## 7. Measured, estimated, unverified

| Claim | Label | Settling check, if not settled |
|---|---|---|
| 12 KB flows: 7–8 / 8 / 7, all verified, max CU ≤ 1,247,388, peak heap 231,424 B | [M] | — |
| 4 KB flows: 16 / 17 / 14–15 (same code and parameters) | [M] | — |
| Planner matches measured flows at 12 KB | [M] vs [E-sim] | — |
| Unlimited size: 7 / 8 / 6 (5 / 6 / 5 at 70 % CU); C2-like 70 % at 12 KB: 6–7 / 7 / 6 | [E-sim] | Build C2 and re-run the 12 KB flow |
| The verifier needs no change for 12 KB | [M] | — |
| No proposal, gate or code for > 8 KB; SIMD-0742 caps at 8,192 | [C] | Re-check the SIMD repo before any decision that depends on it |
| 8 KB "not scheduled" | [C] official page, 2026-12-04 | Watch for a gate in Agave `feature-set/src/lib.rs` |
| Cluster acceptance of > 4 KB | Not modelled | Only possible once a gate is active |
| "Init runs units" saves ≈ 1 tx; tail re-planning saves ≈ 1 | [E] | Implement in the planner first (cheap), then in the program |
| Stage 3 at 12 KB ≈ 5 / 5–6 / 4–5 | [E] | Build Stage 3 and run the 12 KB flow |
| Proven-128 at 12 KB ≈ 11–14 | [E] | Build the ext8 verifier (session layout change) and run it |
| Aggregation ≈ 0.2–0.25 per op at 12 KB | [E] | Aggregation phase 1 (size and CU of the aggregated proof) |
| Size premium in priority fees | [U] | Read the scheduler's priority code in Agave and Firedancer once larger sizes exist |
| Lamports per signature | [U] | `getFeeForMessage` on the target cluster |
| Real devnet latency per operation | [U] | Devnet run with pipelined sends |
| 12 KB vs 16 KB as the next step after 8 KB | [U] | No one has proposed either |

---

## 8. Sources

Solana (all read 2026-12-18):
- SIMD-0385 (v1 transactions), SIMD-0742 (8,192 B), SIMD-0296, SIMD-0596, SIMD-0743:
  `solana-foundation/solana-improvement-documents/proposals/`.
- Agave `master` `e16c8b2a`: `runtime-transaction/src/transaction_limits.rs`,
  `feature-set/src/lib.rs`, `cost-model/src/block_cost_limits.rs`, `cost-model/src/cost_model.rs`,
  `program-runtime/src/execution_budget.rs`, `fee/src/lib.rs`, `core/src/validator.rs`,
  `streamer/src/nonblocking/quic.rs`.
- Firedancer `main` `c1c84d91`: `src/ballet/txn/fd_txn.h`.
- solana.com upgrades pages, source in `solana-foundation/solana-com`:
  `apps/media/content/upgrades/doubling-transaction-sizes.mdx`,
  `apps/media/content/upgrades/larger-transaction-sizes.mdx`.
- Read-only RPC (`getMultipleAccounts`, `getVersion`) on mainnet-beta and devnet for the feature
  accounts named in section 2.

This repository:
- `bench/tx-12kb/` (this study's logs, branch `exp/tx-12kb`), `bench/tx-reduce/` (4 KB and C1
  measurements), `bench/verifier-cu/` (verifier, harness, planner).
- Research reports in `docs/research/`: transaction reduction (including its revision on upcoming
  formats), single-transaction PQ transfer, pq128 preparation, Helius comparison, ElGamal
  replacement (aggregation estimates). Roadmap: `docs/ROADMAP.md`.

---

## 9. How to reproduce

On branch `exp/tx-12kb` (based on `exp/tx-reduce`, which adds C1 and the `SV_TX_MAX` setting):

```sh
cd bench/verifier-cu
CARGO_BUILD_JOBS=4 bash run-stream.sh            # builds the SBPF v3 verifier and the harness

# Measured flows at 12 KB (5 proofs per kind; SV_KIND 0 transfer, 1 apply, 2 withdraw)
for k in 0 1 2; do
  SV_TX_MAX=12288 SV_RANDOM=0 SV_KIND=$k SV_OUT=flow12k-$k.json \
    ./target/release/pqcb-stream-harness flow 5
done                                             # look at the "planned-max-grid" lines

# Planner only: scale unit CU bounds (percent); SV_TX_MAX=200000 means "unlimited"
SV_TX_MAX=12288 SV_COST_SCALE=70 SV_COST_SCALE_M=70 SV_KIND=0 \
  ./target/release/pqcb-stream-harness plan 5
```

The 4 KB reference numbers are the same commands without `SV_TX_MAX` (logs in
`bench/tx-reduce/c1-flow4k-*.log`). Proofs are random per run, so counts can vary by one within
the ranges shown.
