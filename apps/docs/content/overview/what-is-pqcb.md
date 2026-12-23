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

## See it run

[`/demo`](/demo) runs the whole flow on Solana devnet in ten steps. Alice's actions are signed by a wallet generated in the browser (it stays there and is funded by the site's devnet faucet); Bob, Carol and the pool are set up by a second key.

0. **Setup.** Alice's wallet and the pool, with a new test token.
1. **Why post-quantum.** Token-2022 next to this design, today and after a quantum computer (a simulation).
2. **Account setup.** Configure, a passphrase backup of the seed, a deposit, a one-click Apply.
3. **Private transfer.** A one-click transfer to Bob; the first payment also opens the channel (1 approval, 2 transactions signed).
4. **Three views.** What the recipient, the auditor and the supply check each see.
5. **Apply with a payment mid-upload.** Bob's Apply holds its last transaction until Alice's second payment lands, so the overlap always happens; the Apply credits only the note it was made for, and the next Apply credits the new one.
6. **Restore and disclose.** Alice's local state is wiped and restored from the backup; she pays again with no channel transaction, and one transfer is disclosed and checked, with two forgeries refused.
7. **Attack lab.** The five attacks the program rejects.
8. **Withdraw and recover.** A one-click withdraw is stopped after 3 uploads and the page reloads; `findRecoverable` finds the stranded rent and `recoverAbandoned` returns it; then a real withdraw.
9. **Cost summary.** Alice's wallet approvals per action, and the leftover SOL returned.

Each of Alice's actions shows how many approvals a real wallet would ask for. Measured on devnet with the production program IDs (`demo_browser_devnet_stage3c` in `bench/results.json`): 9 approvals in a full run (configure 1 and deposit 1, each a single transaction the owner signs once; 1 for each one-click operation and for the recovery), the abandoned withdraw's rent recovered with a net loss of 449,600 lamports, a full run of all steps in 5.90 minutes without reading time, and 11,277,525 lamports of devnet SOL for a full run. The demo's proofs use a modified Plonky3 (two demo-only format changes that no cryptographer has reviewed; see [Plonky3 changes](/docs/concepts/plonky3-changes/)).

## Where to go next

- [How does it work?](/docs/overview/how-it-works/): the flow with diagrams.
- [Transfer guide](/docs/guides/transfer/): code in TypeScript, Rust and the CLI.
- [Costs and limits](/docs/concepts/costs-and-limits/): measured bytes, transactions and compute units.
- [Status and roadmap](/docs/overview/roadmap/): what is done and what comes next.
