# Aggregation: the path to proven 128 bits and lower cost per transfer

*Proposal · devnet demo · not audited*

> [!NOTE]
> **Verdict.** Recursive aggregation is the only option found that fixes transactions per transfer, transfers per block and proven security together. Users keep proving on their own devices; an untrusted aggregator combines many finished proofs into one, and Solana verifies that one. A measured off-chain test shows a combined proof of **~283 KB regardless of batch size**. It is blocked on upstream [Plonky3-recursion](https://github.com/Plonky3/Plonky3-recursion): no zero-knowledge inner proofs on the needed field, a proven-security cap, no final release and no audit.

## How it works

1. Each user proves their transfer in the browser, exactly as today.
2. An aggregator (anyone can run one) recursively verifies N users' proofs inside one outer STARK and compresses it into a final Keccak-based proof.
3. Solana verifies the final proof once and settles the N state changes.
4. The direct path stays: if no aggregator responds, the user submits as today. The aggregator never sees witnesses and cannot forge; at worst it delays.

## What is measured

The transfer circuit was ported to KoalaBear (the field Plonky3-recursion supports at degree 5) and aggregated at N = 2, 4, 8 and 16 with Plonky3-recursion on Plonky3 0.9.0-rc.2.

| Measurement | Value | Note |
| --- | --- | --- |
| Final combined proof | ~283 KB at every N tested | Non-ZK inner proofs used as a cost proxy |
| Aggregation time | ~5 s at N = 16 | Apple Silicon, 8 threads, single runs |
| Inner proof, ZK, Poseidon2 Merkle | 91.8–96.5 KB, 208–334 ms native | KoalaBear port, 34 queries |
| ZK verifier circuit size vs non-ZK | ~1.35× larger (witness rows) | |
| Inner proven security with recursion's constraints | **115 bits** (34, 40 or 50 queries) | Recursion rejects batch and OOD grinding |
| Same with batch grinding 20 | 128 (Keccak) / 123 (Poseidon2 Merkle) | Not accepted by recursion today |

## What it would give (estimates)

Method: a batch uploads ~283 KB, about 74 transactions at 4 KB (283 KB ÷ ~3,866 B of proof per transaction) or about 25 at 12 KB, plus settlement of about one transaction per 20–29 users; verifying it is estimated at 31–34M CU (measured 115–122 CU per proof byte, scaled). Per transfer = batch cost ÷ N. Transfers per block = 50M CU ÷ CU per transfer.

| | Direct, today | Batch of 16 | Batch of 64 |
| --- | --- | --- | --- |
| Transactions per transfer, 4 KB | 12 (measured) | ~4.7 | **~1.2** |
| Transactions per transfer, 12 KB | 4–6 (LiteSVM) | ~1.7 | ~0.45 |
| CU per transfer | ~4.1M (measured) | ~2.1M | ~0.53M |
| Transfers per 50M-CU block | ~12 | ~23 | **~94** |
| Security target | 128 conj. / 75 proven | 128 proven per layer | 128 proven per layer |

- **Break-even** with today's direct transfer (~12 transactions) is about N ≈ 6–7 ((74 + N/25) ÷ N = 12).
- **Latency rises:** wait for the batch to fill, ~5–20 s of aggregation, then the upload. End-to-end time is not measured.
- **A batch spans blocks:** 31–34M CU exceeds the 20M CU per writable account per block ([slot_params.rs](https://github.com/anza-xyz/agave/blob/01933600bb/runtime/src/slot_params.rs)), so a verifier runs several batches in separate accounts.
- **Nothing new is needed from Solana.** Larger transactions or more account locks only make it cheaper.

## Why it is the route to proven 128

Proven 128 on the direct path costs 125–148 KB per proof (measured off-chain), 3–4× today's bytes and transactions ([Security level](./security-level.md)). Under aggregation that cost is paid once per batch: the final proof size does not grow with N, so the per-transfer cost of the stronger parameters shrinks with batch size.

## What blocks it (upstream)

| # | Needed from Plonky3-recursion | Status found |
| --- | --- | --- |
| 1 | Zero-knowledge inner proofs on a degree-5 field | Circuit build fails with ZK inner proofs at degree 5; upstream examples state ZK is not yet supported for KoalaBear quintic aggregation |
| 2 | BabyBear degree 5 | Only KoalaBear at degree 5; otherwise the whole stack (circuits, commitments, verifier, test vectors) moves to KoalaBear |
| 3 | Batch and OOD grinding in the recursive verifier | Rejected in code, capping inner proofs at 115 proven bits |
| 4 | A wider internal hash output | The 8-element Poseidon2 digest caps at 123 proven bits |
| 5 | A security calculator for the combined proof | None; 128 proven for the outer layer cannot be claimed without it |
| 6 | Final releases | Depends on Plonky3 0.9.0-rc.2; latest stable Plonky3 is 0.8.0 |
| 7 | An audit | README: not audited, not recommended for production ([README](https://github.com/Plonky3/Plonky3-recursion/blob/3a69ba61f713c8400b14eb3d8f0e52caa13512c7/README.md)) |

On the pqcb side: an on-chain verifier for multi-table batch-STARKs with lookups (the current verifier handles single-AIR uni-STARKs), batch settlement, and exposing public values from the outer proof. Recursion also expects upstream's proof format (per-matrix salts, R as its own commitment), so the demo's two format changes would have to be upstreamed or dropped ([Plonky3 changes](./plonky3-changes.md)).

> [!TIP]
> **How to verify**
> - Plonky3-recursion at commit [`3a69ba6`](https://github.com/Plonky3/Plonky3-recursion/tree/3a69ba61f713c8400b14eb3d8f0e52caa13512c7): supported field configurations, the grinding rejections in the recursive FRI and STARK verifiers, and the README's audit statement.
> - Recompute the estimates from the method paragraph: (74 + N/25) ÷ N transactions per transfer at 4 KB.

## Resources

- [Plonky3-recursion](https://github.com/Plonky3/Plonky3-recursion) @ [`3a69ba6`](https://github.com/Plonky3/Plonky3-recursion/tree/3a69ba61f713c8400b14eb3d8f0e52caa13512c7); [PR #484](https://github.com/Plonky3/Plonky3-recursion/pull/484) (hiding in recursion).
- [Plonky3](https://github.com/Plonky3/Plonky3) releases 0.8.0 and 0.9.0-rc.2; [`p3-security`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/security).
- E. Ben-Sasson, D. Carmon, U. Haböck, S. Kopparty, S. Saraf. *On Proximity Gaps for Reed–Solomon Codes.* [ePrint 2025/2055](https://eprint.iacr.org/2025/2055) (proven-regime bounds used by the calculator).
- Agave: [`slot_params.rs`](https://github.com/anza-xyz/agave/blob/01933600bb/runtime/src/slot_params.rs) (50M CU per block, 20M per writable account at 200 ms slots).

*Last checked: 2026-12-23*
