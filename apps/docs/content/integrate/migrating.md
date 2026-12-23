# Migrating from Token-2022 Confidential Transfers

Post-Quantum Confidential Balances keep the Token-2022 Confidential Transfer flow, so most integration code maps one to one. What changes is the cryptography, the transaction count, and who holds what.

## Concept mapping

| Token-2022 CT | Post-Quantum Confidential Balances |
| --- | --- |
| ElGamal keypair derived from a signature | Seed → spend key, X-Wing viewing key (ML-KEM-768 + X25519), per-epoch auditor key, per-recipient pair secrets |
| `available_balance` | One commitment C = H(b, r) |
| `decryptable_available_balance` | `decryptable_state`: the opening (b, r) under AES-256-GCM with a key derived from the seed |
| `pending_balance_lo/hi`, credit counter | Up to 8 pending note commitments stored in fixed slots on the account; an Apply consumes exactly the oldest entries its proof covers |
| Proof context state accounts | Verify sessions of the verifier program (keypair accounts, uploaded in chunks) |
| Zero-knowledge proof program (on-chain sigma/range proofs) | One STARK per instruction, verified on-chain by the streaming verifier program across several transactions |
| Auditor ElGamal key on the mint | Auditor key hash + epoch on the pool; per-account auditor channel |
| (no counterpart) | Disclosure of a single transfer by exporting its note key k_n |

## Steps for a token issuer

1. Create a pool for the existing mint ([Create a mint](/docs/guides/create-mint/)). The pool wraps the mint: it holds tokens in a vault, so the Token-2022 mint itself is not changed.
2. Holders withdraw from Token-2022 confidential balances to their public balance (`withdraw-confidential-tokens`), then deposit into the pool.
3. Until everyone has moved, contain the old exposure: cap the value held in Token-2022 confidential balances, rotate auditor keys, move authorities to post-quantum accounts.

## Steps for a wallet

- Replace ElGamal key derivation with seed generation and backup; the seed alone restores the account ([Create an account](/docs/guides/create-account/#back-up-the-seed)).
- Replace local decryption of `decryptable_available_balance` with `restoreAccount` (which decrypts the opening from `decryptable_state`) and `getBalance` (which checks the opening against C and reports `decryptableStateOk`).
- Expect many more transactions per transfer (proof upload), approved once with `oneClick`; show the budget before approval (`onSession`) and progress (`onProgress`), and call `findRecoverable` at start-up to offer recovery of an abandoned operation's rent.

## What gets worse

Proofs are tens of kilobytes, not hundreds of bytes, so a transfer takes many transactions. See [Costs and limits](/docs/concepts/costs-and-limits/). This is the price of privacy and soundness that survive a quantum computer.
