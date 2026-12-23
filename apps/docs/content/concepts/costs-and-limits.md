# Costs and limits

Every number on this page comes from `bench/results.json`, produced by this repository's benchmarks, localnet runs and devnet runs.

## Per instruction

{{costs}}

## Why so many transactions

A proof is uploaded in chunks into a verify session of the on-chain verifier program; each chunk transaction also runs the verification steps that are ready, and the instruction that uses the proof rides in the last one when it fits. With a wallet the whole operation is one approval: the wallet signs the transaction that funds a freshly generated session key (a first transfer to a new recipient opens the channel inside the `Transfer`, D-082), and the session key signs every upload transaction, the final instruction and the sweep of its leftover back to the wallet (see [SDK](/docs/reference/sdk/#one-click-operations)).

- **Localnet.** The local validator (Agave 3.1.14) accepts only 1,232-byte legacy transactions, so each chunk transaction carries about one kilobyte of proof.
- **Devnet.** Solana devnet accepts v1 transactions of up to 4,096 bytes. The SDK reads the size limit from the cluster's feature gates and fills each chunk transaction up to it, so the devnet column above is measured, not projected.
- **LiteSVM.** With the current proofs (D-067 to D-077), the verifier's upload takes 11–12 / 12 / 9–10 transactions for transfer / apply / withdraw at 4,096 bytes, the pqcb instruction not counted (20 proofs each, final verifier cost bounds, `stage3c."3c.3".kinds` in `bench/results.json`). LiteSVM can also run 12,288-byte transactions: there, with `InitTail` landing the proof's tail in the first transaction, it takes 4 / 5 / 4. On devnet, where transactions are 4,096 bytes, the measured counts, pqcb instruction included (it rides in the last upload transaction when it fits), are 11 / 12 / 9 (`instructions_devnet_v1`, one run each; a first transfer to a new recipient adds 2 channel transactions); 12,288-byte transactions are not available on devnet.

> [!NOTE]
> The 12,288-byte column is a **Projection** (proof bytes ÷ per-transaction payload), not a measurement. 12,288-byte transactions were proposed in SIMD-0784, whose PR was closed unmerged on 2026-12-22 and continued as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787); they are not active on Solana. The proposal keeps the 1,400,000 CU per-transaction limit, which this byte-only projection does not model.

The proof size itself is dominated by Merkle authentication paths in FRI queries.

## Limits

| Limit | Value | Where |
| --- | --- | --- |
| Pending notes per account | 8, one slot each (then `PendingFull`); entries that arrive during an Apply count until it lands | `MAX_PENDING` in `programs/pqcb/src/state.rs` |
| Buffer size (keys, channel payloads) | 96 KiB | `MAX_BUFFER_DATA` |
| Withdrawal rate-limit window | 3,600 seconds | `RATE_WINDOW_SECS` |
| Withdrawals per window | `rate_limit_bps` × (D − W) / 10,000 | Withdraw |
| Amounts | u64; balances range-checked in 16-bit limbs | circuits |

## Rent

Buffers are closed by the instruction that consumes them, and their rent goes to the refund address recorded in the buffer header. Verify sessions are closed by `Consume` when the pqcb instruction uses them, and their rent goes to the session's refund address. Both refund addresses are the funding wallet, which can also close an abandoned buffer or session itself (D-050). Confidential accounts and the MintConfig hold rent until closed.
