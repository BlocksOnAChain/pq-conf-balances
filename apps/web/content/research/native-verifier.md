# The end state: a native verifier on Solana

Everything below the "Today" rows is a projection or a proposal.

> [!NOTE]
> **Verdict.** pqcb and a proposed native STARK-verify syscall are complementary. pqcb already provides everything except fast verification: accounts, circuits, a browser prover, encryption, an auditor and an attack-tested program. The syscall would replace pqcb's streaming verifier program (3.3–4.8M CU per proof), its five cost-only Plonky3 patches and its hand-written proof decoder, and give an independent second implementation of the verifier in each validator client. It does **not** reduce transactions at 4 KB; with 12 KB transactions it gives 4 / 4 / 3 (demo format) or 5 / 5 / 4 (upstream format). It does not change what proof bytes impose: the number of transactions at 4 KB, the temporary session account that holds the whole proof, and the latency of sending transactions one after another. One transaction per operation additionally needs proofs of at most about 11.1 KB (projection), which requires a smaller proof system or aggregation.

## The proposed syscall

Design A, one of the two unpublished one-transaction designs compared on [Other designs considered](./other-designs.md), proposes a narrow `sol_stark_verify(vk_hash, public_inputs, proof)` syscall:

- constraints are data, stored in immutable verifying-key accounts addressed by `vk_hash`, so new circuits need no validator change;
- field, extension, hash and FRI parameters are fixed by the syscall, which keeps it small enough to implement and audit twice;
- it ships in both Agave and Firedancer.

No SIMD for it exists in the [SIMD repository](https://github.com/solana-foundation/solana-improvement-documents/tree/main/proposals) (December 2026).

## What pqcb already provides

| Layer | What exists (devnet) |
| --- | --- |
| Account model | Per-account Poseidon2 commitment C = H(b ‖ r), spend-key hash, 8 pending-note slots, pool cap (withdrawals ≤ deposits), rate limit, freeze; transfers touch only sender and recipient, so they run in parallel |
| Circuits | Transfer, apply, withdraw as small AIRs (95 / 95 / 71 columns × 512 / 1,024 / 256 rows), degree-4 constraints, per-kind parameters |
| Client prover | Rust → WASM in a Web Worker: 1.7 / 3.3 / 0.9 s on an Apple M4; no witness leaves the device |
| Encryption | X-Wing channel per sender–recipient pair, ratcheted note keys bound to the note commitment, 61 B note + 48 B auditor ciphertext per transfer; the auditor ciphertext is proved correct in-circuit |
| Auditor | Threshold epoch key, balance reconstruction, supply reconciliation against the vault, single-transfer disclosure |
| Hardening | Context digest (program, mint, account, epoch, recipient payload, encrypted balance, channel payload) as a public input; replay, redirect, drain, rate-limit, tampered-proof and payload-swap attacks rejected; one wallet approval per operation |
| Accounts and recovery | On-chain encrypted balance opening, restore from the seed alone, inbox policy (open, allow-list, closed), channel opened by the first transfer |

## What the syscall replaces and what it gives

| Today | With the syscall |
| --- | --- |
| Streaming verifier program: verification split into ordered units with static CU bounds, 4.10M / 4.74M / 3.33M CU per proof (mean) | One native call; cost set by the SIMD (an earlier estimate from native verify time × 30 CU/µs was 0.04–0.07M CU; unmeasured on current proofs) |
| Five cost-only Plonky3 patches, a hand-written proof decoder, stack-frame workarounds | Not needed on-chain |
| One implementation of the verifier, in a program | An independent native implementation per validator client, checkable against the program as a differential reference |
| ~12 confidential transfers per 50M-CU block, compute-bound (estimate: 50M ÷ ~4.1M CU per transfer) | Bounded by bytes instead (5,242,880 B of entries per slot ÷ ~45 KB per transfer ≈ 115, estimate) |

## Effect on transactions (from the byte model on [Why an operation takes several transactions](./transaction-count.md))

| Scenario | Demo format T / A / W | Upstream format T / A / W | Label |
| --- | --- | --- | --- |
| Today: 4 KB, program verifier | 11–12 / 12 / 9–10 | 13–14 / 14–15 / 11–12 | Measured |
| 12 KB, program verifier | 4 / 5 / 4 | 5 / 6 / 4 | Measured (LiteSVM) |
| Syscall, 4 KB | 11–12 / 12 / 9–10 | 13–14 / 14–15 / 11–12 | Projection |
| Syscall, 12 KB | **4 / 4 / 3** | **5 / 5 / 4** | Projection |

At 4 KB bytes bind, so the syscall changes nothing; at 12 KB it saves one transaction where the compute floor or unit ordering bound. The byte model, its inputs and the per-cell labels are on [Why an operation takes several transactions](./transaction-count.md).

## What the syscall does not change

- **Proof bytes.** The proof is still 33–45 KB and must still be uploaded, so the transaction count at 4 KB is unchanged.
- **The temporary session account.** Any multi-transaction path needs an account that holds the whole proof until it is verified. Today that account locks 122–151M lamports of rent per operation on devnet, all refunded when it closes.
- **Latency.** Uploads are still sent one after another; only the final verification gets faster. End-to-end time is not measured.

## What remains: proof bytes

A one-transaction operation at 12 KB has a proof budget of about **11.1 KB**, and about 9.9 KB for a first transfer that carries its 1,169 B channel inline (projections; budget ≈ S − overhead − one-time data, values on [Why an operation takes several transactions](./transaction-count.md)). Measured proofs are 33–45 KB (demo) and 41–54 KB (upstream): **3.0–4.9× too large**. Two routes:

- **A smaller proof system.** STIR's argument is 1.25–2.46× smaller than FRI in its paper ([Arnon et al., ePrint 2024/390](https://eprint.iacr.org/2024/390)), but Plonky3's STIR has no ZK mode; Plonky3 0.8.0's hiding WHIR ([Chiesa, Fenzi, Weissenberg, ePrint 2026/391](https://eprint.iacr.org/2026/391)) measured 105–135 KB for the commitment alone at these sizes. Neither is usable as released.
- **Aggregation.** One ~283 KB proof per batch; about 1.2 transactions per transfer at N = 64 on 4 KB, ~0.45 at 12 KB (estimates, [Combining many proofs into one (aggregation)](./aggregation.md)). A syscall would verify the batch proof natively too, if its fixed parameters cover the recursion's final proof.

## The end-state stack, step by step

| Step | What it needs | Transactions T / A / W | What pqcb's measurements contribute |
| --- | --- | --- | --- |
| 0. Today | Nothing | 12 / 12 / 10 (devnet) | A working fully on-chain PQ path at real limits |
| 1. +12 KB transactions | A size SIMD with a feature gate ([PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784) closed, [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787)); no pqcb code change | 4–5 / 5–6 / 4 | LiteSVM counts with the devnet verifier: the case for 12 KB from a non-signature workload |
| 2. +Native syscall | A SIMD and implementations in Agave and Firedancer; a constraints-as-data format that can express pqcb's AIR (degree-4 Poseidon2 with auxiliary columns, periodic columns); fixed parameters matching BabyBear⁵ or a port | 4 / 4 / 3 | The compute profile per unit (what the syscall must absorb), 20-proof corpora per kind for conformance testing, the patch list showing what an SBF verifier needs |
| 3. +Upstream format | Either the two format changes adopted upstream or dropped (+7.7–8.7 KB per proof) | 5 / 5 / 4 if dropped | Measured size of both formats; written arguments for upstreaming |
| 4. +Smaller proofs or aggregation | ZK STIR/WHIR smaller than FRI at 128 bits, or audited ZK aggregation in Plonky3-recursion | ~1 per operation, or ~1.2 / ~0.45 per transfer amortised | Off-chain aggregation measurements; the proof-size budget a one-transaction design must meet |
| 5. Proven 128 | Aggregation (to amortise ~125–148 KB proofs) and a combined-proof calculator | Per batch | Off-chain proven-128 proof sizes |

**Blockers stated plainly:** no syscall SIMD, no active size increase above 4 KB, no ZK proof system smaller than today's FRI proofs in Plonky3, aggregation blocked upstream, and no audit of pqcb's programs, circuits or format changes.

> [!TIP]
> **How to verify**
> - Recompute the syscall rows: n = ⌈(P + F) / (S − 230)⌉ with the proof sizes and the F values on [Why an operation takes several transactions](./transaction-count.md).
> - SIMD status: [proposals listing](https://github.com/solana-foundation/solana-improvement-documents/tree/main/proposals), [PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784).
> - Block data limit and CU limits: Agave [`slot_params.rs`](https://github.com/anza-xyz/agave/blob/01933600bb/runtime/src/slot_params.rs).

## Resources

- G. Arnon, A. Chiesa, G. Fenzi, E. Yogev. *STIR: Reed–Solomon Proximity Testing with Fewer Queries.* 2024. [ePrint 2024/390](https://eprint.iacr.org/2024/390).
- A. Chiesa, G. Fenzi, G. Weissenberg. *Zero-Knowledge IOPPs for Constrained Interleaved Codes.* 2026. [ePrint 2026/391](https://eprint.iacr.org/2026/391).
- Plonky3 v0.8.0: [`stir`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/stir), [`whir`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/whir); [Plonky3-recursion](https://github.com/Plonky3/Plonky3-recursion).
- Solana: [SIMD proposals](https://github.com/solana-foundation/solana-improvement-documents/tree/main/proposals), [Agave](https://github.com/anza-xyz/agave), [Firedancer](https://github.com/firedancer-io/firedancer).

