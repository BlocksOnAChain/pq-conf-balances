# Integration guide

For wallets, exchanges and indexers. All examples use `@pqcb/sdk` on `@solana/kit`.

## Wallets

- **Keys.** Generate a fresh 32-byte seed per confidential account (or derive it from the recovery phrase on a separate path). Never derive it from a signature: a quantum attacker who recovers the Ed25519 key would recover every key derived from it.
- **Local state.** A wallet keeps, per account: the seed, the current opening (b, r) of C, each outgoing channel's chain key and next index, and each incoming channel's root. The SDK's `Store` interface persists this (`localStorageStore` in browsers, `fileStore` in Node). Everything except the seed is a cache: `client.restoreAccount({ owner, mint, seed })` decrypts (b, r) from the account's on-chain `decryptable_state`, checks it against C, and rebuilds the channels from the logs. The seed is the only backup; the optional `opening` argument accepts an older (b, r) backup. See [Restore from the seed](/docs/guides/create-account/#restore-from-the-seed).
- **Proving.** Prove on the device only. The browser build runs the prover in a Web Worker (`public/prover-worker.js` + the WASM in `@pqcb/sdk/wasm/web`); the SDK's `Prover` interface takes `transfer`, `apply` and `withdraw` calls. Do not send witnesses to a server: they contain the balance and sk.
- **Transactions.** A proof is uploaded in chunks before the final instruction. On devnet with 4,096-byte v1 transactions each upload carries about 3.6–3.7 KB of proof. No owner signature is needed for chunks, verification, Transfer, Apply or Withdraw: spend authority is the proof.
- **One approval per operation.** Pass `oneClick: { wallet: walletStandardSigner({ account, feature, chain }) }` to `applyPending`, `transfer` or `withdraw`. The wallet signs one request: the funding of a per-operation session key with the operation's exact budget, also on a first transfer to a new recipient, which the `Transfer` opens itself. The session key pays every upload transaction and sweeps every lamport back at the end (see [SDK](/docs/reference/sdk/#one-click-operations)). Measured on devnet and localnet: one wallet request for each of apply, transfer (new and existing recipient) and withdraw. `ConfigureAccount`, `OpenAuditorChannel` and `Deposit` are not one-click: each is an owner-signed transaction. If the user closes the page mid-operation, the rent stays in accounts that only the wallet can recover: call `client.findRecoverable(wallet.address)` when the app starts and offer `client.recoverAbandoned({ wallet })` (one wallet request). Only the session key's leftover (unspent fees and the rent-exempt minimum) and the fees are lost. Show the budget before the user approves (`onSession`).
- **Inbox policy.** `setInboxPolicy` (owner-signed) sets who may send notes to the account: Open (default), AllowList (up to 4 sender wallets) or Closed. A transfer to an account that refuses the sender fails with `InboxClosed` or `SenderNotAllowed` before any proof is checked; show the error rather than retrying. The policy rests on the owner's Ed25519 key (see [Known limitations](/docs/security/known-limitations/)).
- **Concurrency.** Two operations on the same account race on C: the second fails with `StaleCommitment`. Serialize operations per account, then re-read and retry.
- **Incoming notes.** Watch `Transferred` events for the account (`client.pendingNotes(account)` decrypts them) and apply before 8 accumulate. Notes that arrive while an Apply uploads stay pending for the next one; nothing needs to be retried.
- **Disclosure.** To show a single transfer to an auditor or counterparty, export that note's key k_n ([Auditor keys](/docs/overview/auditor-keys/#disclose-one-transfer)). Never export a chain key: it opens every later note of the channel.

## Exchanges

- **Deposits from users** arrive as confidential transfers to the exchange's account; the amounts are visible to the exchange after it decrypts its notes, and to the auditor. Credit users after `ApplyPendingBalance` lands.
- **Hot wallet sizing.** Withdrawals from the pool are rate-limited per hour (`rate_limit_bps` of the pool). Plan large exits ahead, or use confidential transfers between accounts, which are not rate-limited.
- **Reconciliation.** Use `client.getBalance({ account })`, which checks the local opening against the on-chain C (`inSync`).

## Indexers

The program logs events with `sol_log_data(["pqcb", [tag], fields…])`. `parseEvents(logs, programId)` from the SDK decodes them and keeps only lines written by the pqcb program; any program can log a line that starts with "pqcb", so attribute every line to its program (see [Events](/docs/reference/events/#attribution)); the event list is there too. An indexer can track, without any keys: account creation, deposits and withdrawals (amounts public), which accounts transfer to which, pending counts and the pool totals D and W. It cannot see balances or transfer amounts.

## Code

{{tabs:audit}}
