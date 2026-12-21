# What are Post-Quantum Confidential Balances?

Post-Quantum Confidential Balances are private token balances on Solana that stay private, and stay sound, after a large quantum computer exists.

It keeps the account model and the five-step flow of Token-2022 Confidential Transfers (configure, deposit, apply, transfer, withdraw) and swaps the cryptography underneath:

| | Token-2022 Confidential Transfers | Post-Quantum Confidential Balances |
| --- | --- | --- |
| Balance on-chain | Twisted ElGamal ciphertexts | A Poseidon2 hash commitment C = H(b, r) |
| Proofs | Sigma protocols and Bulletproofs (discrete log) | A Plonky3 STARK per state change (hash-based) |
| Amount to the recipient | ElGamal ciphertext under the recipient key | A note sealed with a key from a channel opened with X-Wing (ML-KEM-768 + X25519) |
| Amount to the auditor | ElGamal ciphertext under the auditor key | A ciphertext the proof shows carries the true amount, under a per-epoch auditor key |
| Encryption keys | Derived from an Ed25519 signature | Derived from a separate 32-byte seed |

## What it is for

- **Issuers** that need amount privacy with an auditor (payroll, B2B settlement, treasury).
- **Wallets and exchanges** that want to offer confidential transfers without "harvest now, decrypt later" exposure.
- **Selective disclosure.** A holder can reveal one transfer to an outside auditor or counterparty without revealing any other (see [Auditor keys](/docs/overview/auditor-keys/)).

## What it is not

- It hides **amounts and balances**, not who sends to whom. Sender and recipient accounts are public, as in Token-2022.
- It runs on Solana devnet and a local validator, not on mainnet. See [Status](/docs/security/status/).
- Proofs are checked by an on-chain verifier program, split across transactions (Verification: on-chain Plonky3 verifier (split across transactions)). Each proof-bearing operation takes many transactions; with a wallet it is one approval, and a per-operation session key sends the rest. See [Known limitations](/docs/security/known-limitations/).

## Where to go next

- [How does it work?](/docs/overview/how-it-works/): the flow with diagrams.
- [Transfer guide](/docs/guides/transfer/): code in TypeScript, Rust and the CLI.
- [Costs and limits](/docs/concepts/costs-and-limits/): measured bytes, transactions and compute units.
- [Status and roadmap](/docs/overview/roadmap/): what is done and what comes next.
