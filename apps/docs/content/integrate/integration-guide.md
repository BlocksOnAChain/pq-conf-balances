# Integration guide

For wallets, exchanges and indexers. All examples use `@pqcb/sdk` on `@solana/kit`.

## Wallets

- **Keys.** Generate a fresh 32-byte seed per confidential account (or derive it from the recovery phrase on a separate path). Never derive it from a signature: a quantum attacker who recovers the Ed25519 key would recover every key derived from it.
- **Local state.** A wallet must keep, per account: the seed, the current opening (b, r) of C, each outgoing channel's chain key and next index, and each incoming channel's root. The SDK's `Store` interface persists this (`localStorageStore` in browsers, `fileStore` in Node). If the opening is lost, it can be rebuilt from the seed and the account's event history.
- **Proving.** Prove on the device only. The browser build runs the prover in a Web Worker (`public/prover-worker.js` + the WASM in `@pqcb/sdk/wasm/web`); the SDK's `Prover` interface takes `transfer`, `apply` and `withdraw` calls. Do not send witnesses to a server: they contain the balance and sk.
- **Transactions.** A proof is uploaded in chunks before the final instruction. On 1,232-byte legacy transactions that is about one transaction per kilobyte of proof. Ask the user to approve the whole operation once; the SDK signs the chunk transactions with the fee payer only (no owner signature is needed for chunks or for Transfer).
- **Concurrency.** Two operations on the same account race on C: the second fails with `StaleCommitment`. Serialize operations per account, then re-read and retry.
- **Incoming notes.** Watch `Transferred` events for the account (`client.pendingNotes(account)` decrypts them) and apply before 8 accumulate.

## Exchanges

- **Deposits from users** arrive as confidential transfers to the exchange's account; the amounts are visible to the exchange after it decrypts its notes, and to the auditor. Credit users after `ApplyPendingBalance` lands.
- **Hot wallet sizing.** Withdrawals from the pool are rate-limited per hour (`rate_limit_bps` of the pool). Plan large exits ahead, or use confidential transfers between accounts, which are not rate-limited.
- **Reconciliation.** Use `client.getBalance({ account })`, which checks the local opening against the on-chain C (`inSync`).

## Indexers

The program logs events with `sol_log_data(["pqcb", [tag], fields…])`. `parseEvents(logs)` from the SDK decodes them; see [Events](/docs/reference/events/). An indexer can track, without any keys: account creation, deposits and withdrawals (amounts public), which accounts transfer to which, pending counts and the pool totals D and W. It cannot see balances or transfer amounts.

## Code

{{tabs:audit}}
