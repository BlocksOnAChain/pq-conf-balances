# Integration guide

For wallets, exchanges and indexers. All examples use `@pqcb/sdk` on `@solana/kit`.

## Wallets

- **Keys.** Generate a fresh 32-byte seed per confidential account (or derive it from the recovery phrase on a separate path). Never derive it from a signature: that would tie every protocol key to the wallet signing deterministically and to every place the signature is exposed.
- **Local state.** Per account, the wallet must keep the seed and the current opening (b, r) of C. Channel state is a cache: outgoing pair secrets re-derive from the seed, incoming channel roots reopen from the logged X-Wing ciphertexts, and note indices are in clear in the logged sealed notes. The opening cannot be restored from the seed (r is fresh randomness at every update), so back it up with the seed. The SDK's `Store` interface persists this (`localStorageStore` in browsers, `fileStore` in Node).
- **Proving.** Prove on the device only. The browser build runs the prover in a Web Worker (`public/prover-worker.js` + the WASM in `@pqcb/sdk/wasm/web`); the SDK's `Prover` interface takes `transfer`, `apply` and `withdraw` calls. Do not send witnesses to a server: they contain the balance and sk.
- **Transactions.** A proof is uploaded in chunks before the final instruction. On 1,232-byte legacy transactions that is about one transaction per kilobyte of proof. The user approves the whole proof upload once: the SDK generates a fresh session keypair for the upload and signs every chunk transaction and the final instruction with it (no owner signature is needed for chunks, `Transfer`, `ApplyPendingBalance` or `Withdraw`). Never derive the session key from a signature. `OpenChannel` (sent by the first transfer to a new recipient), `Deposit` and the account instructions still need the owner's signature, each as its own approval.
- **Concurrency.** Two operations on the same account race on C: the second fails with `StaleCommitment`. Serialize operations per account, then re-read and retry.
- **Incoming notes.** Watch `Transferred` events for the account (`client.pendingNotes(account)` decrypts them) and apply before 8 accumulate. Notes that arrive while an Apply uploads stay pending for the next one; nothing needs to be retried.
- **Disclosure.** To show a single transfer to an auditor or counterparty, export that note's key k_n ([Auditor keys](/docs/overview/auditor-keys/#disclose-one-transfer)). Never export a chain key: it opens every later note of the channel.

## Exchanges

- **Deposits from users** arrive as confidential transfers to the exchange's account; the amounts are visible to the exchange after it decrypts its notes, and to the auditor. Credit users after `ApplyPendingBalance` lands.
- **Hot wallet sizing.** Withdrawals from the pool are rate-limited per hour (`rate_limit_bps` of the pool). Plan large exits ahead, or use confidential transfers between accounts, which are not rate-limited.
- **Reconciliation.** Use `client.getBalance({ account })`, which checks the local opening against the on-chain C (`inSync`).

## Indexers

The program logs events with `sol_log_data(["pqcb", [tag], fields…])`. `parseEvents(logs)` from the SDK decodes them; see [Events](/docs/reference/events/). An indexer can track, without any keys: account creation, deposits and withdrawals (amounts public), which accounts transfer to which, pending counts and the pool totals D and W. It cannot see balances or transfer amounts.

## Code

{{tabs:audit}}
