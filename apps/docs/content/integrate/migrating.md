# Migrating from Token-2022 Confidential Transfers

Post-Quantum Confidential Balances keep the Token-2022 Confidential Transfer flow, so most integration code maps one to one. What changes is the cryptography, the transaction count, and who holds what.

## Concept mapping

| Token-2022 CT | Post-Quantum Confidential Balances |
| --- | --- |
| ElGamal keypair derived from a signature | Seed → spend key, X-Wing (ML-KEM-768 + X25519) viewing key, per-epoch auditor key, per-recipient pair secrets |
| `available_balance`, `decryptable_available_balance` | One commitment C = H(b, r); the wallet keeps (b, r) |
| `pending_balance_lo/hi`, credit counter | One slot per pending note commitment, at most 8; an Apply consumes exactly the entries its proof covers |
| Proof context state accounts | Verify sessions of the verifier program (keypair accounts, uploaded in chunks) |
| Zero-knowledge proof program (on-chain sigma/range proofs) | One STARK per instruction, verified on-chain by the streaming verifier program across several transactions |
| Auditor ElGamal key on the mint | Auditor key hash + epoch on the pool; per-account auditor channel |
| (no counterpart) | Disclosure of a single transfer by exporting its note key k_n |

## Steps for a token issuer

1. Create a pool for the existing mint ([Create a mint](/docs/guides/create-mint/)). The pool wraps the mint: it holds tokens in a vault, so the Token-2022 mint itself is not changed.
2. Holders withdraw from Token-2022 confidential balances to their public balance (`withdraw-confidential-tokens`), then deposit into the pool.
3. Until everyone has moved, contain the old exposure: cap the value held in Token-2022 confidential balances, rotate auditor keys, move authorities to post-quantum accounts.

## Steps for a wallet

- Replace ElGamal key derivation with seed generation and backup ([Create an account](/docs/guides/create-account/)).
- Replace local decryption of `decryptable_available_balance` with the stored opening and `getBalance` (which checks it against C).
- Expect many more transactions per transfer (proof upload), approved once; show progress (`onProgress`).

## What gets worse

Proofs are tens of kilobytes, not hundreds of bytes, so a transfer takes many transactions today. See [Costs and limits](/docs/concepts/costs-and-limits/). This is the price of privacy and soundness that survive a quantum computer.
