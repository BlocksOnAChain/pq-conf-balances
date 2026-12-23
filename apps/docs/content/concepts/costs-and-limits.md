# Costs and limits

Numbers on this page are measured on Solana devnet, LiteSVM and a local validator, except rows marked **Projection**.

## Per instruction

{{costs}}

## Why so many transactions

A proof is uploaded in chunks into a verify session of the on-chain verifier program; each chunk transaction also runs the verification steps that are ready, and the instruction that uses the proof rides in the last one when it fits. With a wallet the whole operation is one approval: the wallet signs the transaction that funds a freshly generated session key (a first transfer to a new recipient opens the channel inside the `Transfer`), and the session key signs every upload transaction, the final instruction and the sweep of its leftover back to the wallet (see [SDK](/docs/reference/sdk/#one-click-operations)).

- **Localnet.** The local validator (Agave 3.1.14) accepts only 1,232-byte legacy transactions, so each chunk transaction carries about one kilobyte of proof.
- **Devnet.** Solana devnet accepts v1 transactions of up to 4,096 bytes. The SDK reads the size limit from the cluster's feature gates and fills each chunk transaction up to it. The devnet counts include the pqcb instruction, which rides in the last upload transaction when it fits (one run each).
- **LiteSVM.** Over 20 proofs per kind, the verifier's upload alone takes 11–12 / 12 / 9–10 transactions for transfer / apply / withdraw at 4,096 bytes. LiteSVM can also run 12,288-byte transactions, with `InitTail` landing the proof's tail in the first transaction.

## 4,096-byte vs 12,288-byte transactions

{{cost:tx-sizes}}

At 4,096 bytes the count is set by proof bytes, so a native verifier would save no transaction there; at 12,288 bytes it saves at most one. One transaction per operation needs a proof several times smaller than today's (compare the last two rows). 12,288-byte transactions were proposed in SIMD-0784, whose PR was closed unmerged on 2026-12-22 and continued as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787); they are not active on Solana. The model and its validation are in [Why an operation takes several transactions](/research/transaction-count).

The proof size itself is dominated by Merkle authentication paths in FRI queries.

## Limits

| Limit | Value | Where |
| --- | --- | --- |
| Pending notes per account | 8, one slot each (then `PendingFull`); entries that arrive during an Apply count until it lands | `MAX_PENDING` |
| Buffer size (keys, channel payloads) | 96 KiB | `MAX_BUFFER_DATA` |
| Withdrawal rate-limit window | 3,600 seconds | `RATE_WINDOW_SECS` |
| Withdrawals per window | `rate_limit_bps` × (D − W) / 10,000 | Withdraw |
| Amounts | u64; balances range-checked in 16-bit limbs | circuits |

## Rent

Buffers are closed by the instruction that consumes them, and their rent goes to the refund address recorded in the buffer header. Verify sessions are closed by `Consume` when the pqcb instruction uses them, and their rent goes to the session's refund address. Both refund addresses are the funding wallet, which can also close an abandoned buffer or session itself. Confidential accounts and the MintConfig hold rent until closed.

{{cost:account-rent}}
