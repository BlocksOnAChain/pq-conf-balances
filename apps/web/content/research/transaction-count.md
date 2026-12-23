# Why an operation takes several transactions


> [!NOTE]
> **Verdict.** At today's 4,096-byte transaction limit the count is set by **proof bytes**, not by verification compute: 33–45 KB of proof at ~3.9 KB per transaction. 12 KB transactions alone would cut the verifier upload to 4 / 5 / 4 transactions (measured on LiteSVM). A native verifier would save nothing at 4 KB and at most one more at 12 KB. One transaction per operation would need a proof of at most about 11.1 KB (projection), 3–4× smaller than today's.

## Measured today (devnet, one wallet approval per operation)

| Operation | Transactions | Proof bytes | Verify CU per proof | Wallet fees (lamports) |
| --- | --- | --- | --- | --- |
| Transfer, known recipient | 12 | 42,514 | 4.05–4.12M | 75,000 |
| Transfer, new recipient | 13 (1 uploads the channel payload) | 42,514 | 4.05–4.12M | 85,000 |
| Apply | 12 | 43,954–44,722 | 4.72–4.76M | 75,000 |
| Withdraw | 10 | 33,151 | 3.32–3.35M | 65,000 |
| Configure / deposit | 3 / 1 | — | — | — |

Counts include the final pqcb instruction (folded into the last upload when it fits), not the wallet's funding transaction or the closing sweep. The temporary session account (122–151M lamports of rent, holding the whole proof) is refunded. Over 20 proofs per kind, the verifier upload alone takes 11–12 / 12 / 9–10 transactions; all 540 LiteSVM flows verified, with at most 1,289,977 CU in any transaction against Solana's 1.4M cap ([execution_budget.rs](https://github.com/anza-xyz/agave/blob/01933600bb/program-runtime/src/execution_budget.rs)).

## Why: a byte model that reproduces the counts

An operation sends P + F + n·h bytes in n transactions of at most S bytes:

- **P** = proof bytes; **h** = 230 B overhead per upload transaction (signature, header, accounts, blockhash, framing), measured as 3,866 B of proof per 4,096 B transaction;
- **F** = one-time bytes per operation (session creation, Init metadata and public values, the pqcb instruction with its payload and encrypted balance): **990 / 917 / 817 B** for T / A / W. Computed from the devnet run as F = all transaction bytes − P − n·h (transfer 46,264 − 42,514 − 12·230; apply 47,631 − 43,954 − 12·230; withdraw 36,038 − 33,151 − 9·230).

Every projection on this site uses these values; other pages link here rather than repeat them.

**Bytes floor:** n = ⌈(P + F) / (S − h)⌉. **Compute floor** (in-program verifier): ⌈verify CU / 1.4M⌉ = 3 / 4 / 3. The verifier's units are ordered (transcript → constraints, openings → Merkle → FRI), so the real count can exceed both floors.

**Validation.** At 4 KB the bytes floor over the min / mean / max of 20 proofs gives 11–12 / 12–13 / 9–10 (demo format) and 13–14 / 14–15 / 11–12 (upstream format). The measured LiteSVM ranges are 11–12 / 12 / 9–10 and 13–14 / 14–15 / 11–12. The one difference is the largest apply proof, which lands 15 B past the 12-transaction boundary. At 4 KB bytes bind; compute does not.

## Projections

Each cell carries its label: [M] measured (LiteSVM with the devnet verifier build and feature set, or devnet where stated), [P] projection from the byte model above. "Native verifier" means a hypothetical syscall that verifies an uploaded proof in one call; none exists.

| Scenario | Transfer | Transfer, new recipient | Apply | Withdraw |
| --- | --- | --- | --- | --- |
| Today: 4 KB, in-program verifier | 11–12 [M] | 13 [M, devnet] | 12 [M] | 9–10 [M] |
| 12 KB, in-program verifier | 4 [M] | 5 [P: 4 measured + 1 channel transaction] | 5 [M] | 4 [M] |
| Native verifier, 4 KB | 11–12 [P] | 12–13 [P] | 12–13 [P] | 9–10 [P] |
| Native verifier, 8 KB | 6 [P] | 7 [P] | 6 [P] | 5 [P] |
| Native verifier, 12 KB | 4 [P] | 5 [P] (4 if the channel rides in the transfer) | 4 [P] | 3 [P] |

The 12 KB measured cells are the verifier upload only. The new-recipient column adds today's one channel transaction.

With the unmodified upstream proof format (+7.7–8.7 KB per proof): 13–14 / 14–15 / 11–12 at 4 KB [M], 5 / 6 / 4 at 12 KB [M], 5 / 5 / 4 with a native verifier at 12 KB [P].

**Reading.**
- A native verifier alone saves no transaction at 4 KB: bytes already bind.
- 12 KB alone does most of the work. A native verifier on top removes the compute floor and unit ordering, saving at most one more.
- What a native verifier changes is compute: ~4.1M CU per transfer today, almost unchanged at 12 KB (4.01–4.06M). Fewer CU per operation means more confidential operations per block.
- Fees scale with n: one-click fees fit (n + 3) × 5,000 lamports in every measured operation, plus 5,000 for closing a first transfer's channel buffer; a 12 KB transfer would cost about 35,000–40,000 [P].
- Any multi-transaction path still needs a temporary account holding the whole proof.

## The proof size one transaction would need

One 12,288-byte transaction must hold the proof plus everything an upload and the one-time data hold today: **budget ≈ S − h − F**.

| | Transfer | Apply | Withdraw |
| --- | --- | --- | --- |
| Budget at 12 KB [P] | **11,068 B** | 11,141 B | 11,241 B |
| Budget at 12 KB, first transfer with the 1,169 B channel inline [P] | 9,899 B | — | — |
| Budget at 4 KB [P] | 2,876 B | 2,949 B | 3,049 B |
| Measured proofs, demo format | 39,313–42,642 B | 43,570–45,490 B | 33,247–34,688 B |

The gap is **3.0–4.1×** (demo format) and 3.6–4.9× (upstream format), projected. Without a native verifier the compute floor (3 / 4 / 3 transactions) rules out one transaction at any size. About 80 % of a FRI proof is per-query data; at 128 bits conjectured, q ≈ ⌈(128 − grinding) / log₂ blowup⌉, so shrinking 4× needs far fewer queries, which needs blowups of 2¹⁰ and beyond with prohibitive prover cost. An estimated floor for any FRI STARK at this level is ~15–40 KB (estimate; settling check: a parameter sweep at blowup 2¹⁰–2¹², grinding 24–30). Routes below that are a different proof system or aggregation ([Combining many proofs into one (aggregation)](./aggregation.md)).

## Solana status (December 2026)

| Item | Status |
| --- | --- |
| 4,096 B v1 transactions ([SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md)) | Activated |
| 8,192 B ([SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md)) | Draft |
| 12,288 B ([PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784)) | Closed unmerged in December 2026; continued as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787) |
| Keccak-p[1600] syscall ([SIMD-0579](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0579-keccak-p1600-syscall.md)) | Idea; would lower the in-program verifier's hash cost |
| Native STARK-verify syscall | No proposal in the SIMD repository |

The SDK reads the transaction size from the cluster's feature accounts, so a larger limit lowers counts without a code change.

> [!TIP]
> **How to verify**
> - Recompute n = ⌈(P + F) / (S − h)⌉ with h = 230 and the F values above, for S = 4,096 / 8,192 / 12,288.
> - On devnet, open a transfer's transactions in the explorer (verifier [`2UwaFCm4…`](https://explorer.solana.com/address/2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9?cluster=devnet)) and sum bytes and CU per transaction.
> - SIMD statuses: `status:` front matter of each proposal file; `gh api repos/solana-foundation/solana-improvement-documents/pulls/784`.

## Resources

- Agave: [`execution_budget.rs`](https://github.com/anza-xyz/agave/blob/01933600bb/program-runtime/src/execution_budget.rs) (1.4M CU, 256 KiB heap); [`transaction_limits.rs`](https://github.com/anza-xyz/agave/blob/01933600bb/runtime-transaction/src/transaction_limits.rs#L23-L25); [`slot_params.rs`](https://github.com/anza-xyz/agave/blob/01933600bb/runtime/src/slot_params.rs).
- SIMDs: [0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md), [0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md), [0579](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0579-keccak-p1600-syscall.md), [PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784), [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787).
- StarkWare. *ethSTARK Documentation.* [ePrint 2021/582](https://eprint.iacr.org/2021/582) (query count and proof structure).

