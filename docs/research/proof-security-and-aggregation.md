# Proof security and aggregation: where we stand

*Proposal · devnet demo · not audited · 2026-12-21. Numbers are marked **(measured)** or **(estimate)**.*

## 1. What this is

pqcb is a set of post-quantum confidential balances on Solana: amounts are hidden, and a future quantum computer cannot break them. Each user creates a proof on their own device. The proof is a STARK, a hash-based certificate that the transfer is valid and reveals nothing else. Our Solana program checks it on-chain. One proof is too big for one transaction, so it is checked across many.

## 2. Where we are today

**Security: 128 bits conjectured, 75 bits proven** (measured, Plonky3's calculator, checked in CI).
- *Conjectured 128:* forging takes about 2^128 work, **if** an unproven maths assumption holds.
- *Proven 75:* the figure using only proven theorems. 2^75 work is far from practical today, but short of the 128 we want to claim for mainnet.

**Transactions per operation** (measured, devnet): transfer 17 (+3 once per new recipient), apply 17, withdraw 15.

**Why so many.** Two limits set the count:
- *Size:* a transaction is at most 4 KB, of which about 3.9 KB can carry proof data. Proofs are 55–64 KB.
- *Compute:* checking one proof costs 5.7–7.3M compute units (CU, Solana's unit of work), and the cap is 1.4M CU per transaction. So even unlimited transaction size would need at least 5 transactions.

## 3. Our plan to cut transactions

**Stage 3, all in our own code:**
- Simplify our Poseidon2 hash constraints, which saves about 6.6 KB per proof.
- Read the proof on-chain without copying it, which saves about 30% of compute.
- Let the first transaction do checking work too, and re-plan the last checking steps.

All of these are estimates; none is built yet.

**12 KB transactions.** SIMD-0784 ("Increase TxV1/TxV2 Size Limit to 12288 Bytes") was opened on 2026-12-20 as [PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784): status Idea, and the 1,400,000 CU per-transaction cap stays; it was closed unmerged on 2026-12-22 and continued as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787). We measured what they would give in a local Solana test VM.

| Transfer / apply / withdraw | 4 KB (live) | 12 KB |
|---|---|---|
| Today | 17 / 17 / 15 (measured) | 7–8 / 8 / 7 (measured) |
| After Stage 3 | about 14–15 / 15–16 / 13 (estimate*) | about 5–6 / 6 / 5 (estimate) |

At 12 KB, compute becomes the limit instead of bytes.

## 4. Proven 128 bits

**What it takes:** the same field, 34 spot-checks ("queries") per proof instead of 16, and a little more proof-of-work ("grinding"). Two independent calculators confirm 128 proven: Plonky3's and the Ethereum Foundation's `soundcalc`.

**What it changes:**

| | Today | Proven 128 |
|---|---|---|
| Proof size, transfer / apply / withdraw | 61 / 64 / 55 KB | 114 / 121 / 104 KB (measured) |
| Transactions at 4 KB | 17 / 17 / 15 | 29–31 / 31–33 / 27–28 (estimate) |
| Transactions at 4 KB, after Stage 3 | about 14–15 / 15–16 / 13 | about 26–28 / 27–29 / 23–25 (estimate*) |
| Transactions at 12 KB | 7–8 / 8 / 7 | about 10–11 (estimate); about 9–10 after Stage 3 (estimate*) |
| Compute per proof | 5.7–7.3M CU | about 12–14M CU (estimate) |
| Browser proving time | 1.4 / 2.6 / 0.7 s (measured) | about the same, plus 0.3–1 s (estimate) |

**Effect on the network.** Each Solana block can hold about 50M CU of work in total. At ~7M CU per proof, about **7 confidential transfers fit in a block**. At proven 128, about **3–4** fit. These are ceilings for a block with nothing else in it. Bigger transactions do not change this, because the limit is compute, not size.

**Why it matters.** Papers in 2025–26 disproved the strong original form of the assumption behind "conjectured". The narrower form we rely on is unproven but not broken, and no practical attack is known. The bar is moving to proven security: the Ethereum Foundation requires 128 proven by the end of 2026 for its L1 zkEVMs. 75 proven is fine for a devnet demo but weak for mainnet.

## 5. Aggregation

**What it is.** An aggregator combines many users' finished proofs into one proof that checks them all. Solana then checks only that one proof. Users still prove on their own device. The aggregator never sees secrets and cannot forge transfers; at worst it can delay them. The direct path stays as a fallback.

**What it solves.** The combined proof stays about **283 KB whatever the batch size** (measured). So the on-chain cost per transfer falls as batches grow:

| | Direct today | Batch of 16 | Batch of 64 |
|---|---|---|---|
| Transactions per transfer, 4 KB | 15–18 | ~4.7 | **~1.25** |
| Transactions per transfer, 12 KB | 7–8 | — | **~0.4** (estimate*) |
| Transfers per block | ~7 | ~22 | **~80** |

All batch figures are estimates. Break-even is a batch of about 6–8; below that, the direct path is cheaper. Aggregation is the only option we found that fixes both transactions per transfer and transfers per block.

**Why we are blocked.** We would build on Plonky3-recursion, the only tool that can combine our kind of proof. Our test found that it does not yet do what we need:
1. It cannot combine **private (zero-knowledge) proofs** on the field we need.
2. It supports only a related field (KoalaBear), not ours (BabyBear). We would have to port our circuits to it.
3. It **caps security at 115 bits proven**, because its checker does not accept the extra grinding step that 128 requires.
4. No Solana checker exists for the combined proof format. We would build one, at an estimated 31–34M CU per batch.

Plonky3-recursion is also **unaudited**: its own README advises against production use. It depends on a pre-release (0.9.0-rc.2). So we are waiting for upstream to add private-proof support on the right field and the grinding step, and to ship a final, audited release.

## 6. Alternatives we checked

- **Other proof systems and zkVMs** (SP1, RISC Zero, Pico, ZisK, Miden, OpenVM, Stwo). Each combines only its own proofs, so using one would mean rewriting our circuits.
- **A Solana built-in ("syscall") for STARK checking.** None is proposed. The proposed Keccak syscall would save only about 6% of compute.
- **Groth16 wrapper.** It is elliptic-curve based, so it is not post-quantum.
- **Bigger transactions (12 KB).** They cut transactions per operation by about half. They do not raise transfers per block, because the limit there is compute.

## 7. Current direction

This is the working direction, not yet a formal decision:
- Keep 128 conjectured / 75 proven for now. This is fine for devnet, and we say "75 proven" plainly.
- Do the Stage 3 cuts in our own code.
- Defer proven 128 and aggregation until upstream Plonky3-recursion supports private proofs on our field, adds the grinding step, and ships a final, audited release. Proven 128 on its own nearly doubles transactions and halves block throughput; aggregation is what makes it affordable.

---
\*Our arithmetic from measured inputs:
- The Stage 3 saving grows with the query count (×34/16).
- At 12 KB, a transaction carries about 12 KB of proof, and the count is limited by compute (1.4M CU per transaction).
- The 12 KB aggregation figure is the 283 KB proof spread over transactions of about 12 KB each (~24 per batch), plus settlement, divided by 64.
