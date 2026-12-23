# SDK

`@pqcb/sdk` is a TypeScript client on `@solana/kit`. It builds and sends every instruction, proves through a pluggable `Prover` (the WASM core in a Web Worker in browsers, in-thread in Node), keeps wallet state in a `Store`, and decrypts notes and auditor data.

**[Generated API reference (TypeDoc)](/docs/sdk-api/index.html)**: every exported function, type and constant.

## Entry points

| Import | Contents |
| --- | --- |
| `@pqcb/sdk` | `createPqcbClient`, `createAuditor`, instruction builders, account decoders, `parseEvents`, `txEvents`, `verifyDisclosure`, verify-session helpers (`stream.ts`, including `VERIFIER_IX` = `{ Init: 0, WriteStep: 1, Close: 2, Consume: 3, InitTail: 4 }`), attack-lab helpers, constants (generated `verifier-params.ts`: per-kind `NUM_QUERIES`, `PROOF_PARAMS` and `VK`) |
| `@pqcb/sdk/node` | `loadNodeCore()` (WASM core for Node), `fileStore(path)` |
| `@pqcb/sdk/wasm/web` | The browser WASM build used by the Web Worker prover |

## Client

```ts
const client = createPqcbClient({ rpc, rpcSubscriptions, programId, core, payer, verifierProgram, store?, prover?, auditorPublicKey? });
```

| Method | Returns |
| --- | --- |
| `initializeMint({ underlyingMint, authority, auditorPublicKey, rateLimitBps })` | `{ mintConfig, signature, computeUnits }` |
| `configureAccount({ owner, mint })` | `{ account, signatures, signature, txCount, computeUnits, ownerTransactions }`; `ownerTransactions` is 1 when `ConfigureAccount` and `OpenAuditorChannel` fit one transaction (D-063) |
| `deposit({ account, owner, amount, source })` | `{ signature, computeUnits, … }` |
| `applyPending({ account, max?, onProgress?, oneClick? })` | write result + `credited`, `skipped`, `applied` (notes applied, oldest first, at most `max`) |
| `transfer({ from, to, amount, onProgress?, oneClick? })` | write result + `cm`, `channelTxCount`, `channelTxBytes`, `channelPayloadBytes` (0 when no channel was opened). A first transfer to a recipient uploads the channel payload to a buffer and the `Transfer` itself opens the channel (D-082); no owner signature |
| `ensureChannel(handle, owner, to)` | `{ signatures, txBytes, payloadBytes }`; opens a channel with the owner-signed `OpenChannel` instruction, only if no usable one is on-chain (kept for compatibility; `transfer` no longer calls it) |
| `setInboxPolicy({ account, owner, policy, allow? })` | `{ signature, computeUnits }`; `policy` is `"open"`, `"allowList"` (up to 4 sender owner wallets in `allow`) or `"closed"` (D-081) |
| `restoreAccount({ owner, mint, seed, opening? })` | `{ account, channels, openingRestored, openingSource }`; rebuilds keys, the balance opening (from the on-chain `decryptable_state`, D-080) and outgoing channels from the seed alone (see [Create an account](/docs/guides/create-account/#restore-from-the-seed)) |
| `exportDisclosure({ account, signature, cluster? })` | a `Disclosure` (JSON) for one transfer of this account |
| `verifyDisclosure(disclosure)` | `{ signature, slot, mintConfig, sender, recipient, amount }`, or throws |
| `withdraw({ account, amount, destination, onProgress?, oneClick? })` | write result |
| `closeAccount({ account, owner, destination })` | `{ signature, computeUnits, withdraw }` |
| `getBalance({ account })` | `{ balance, pendingDeposits, pendingNotes, inSync, frozen }` |
| `pendingNotes(account)` | decrypted pending notes |
| `freeze({ freezeAuthority, mintConfig, account, freeze })` | `{ signature, computeUnits }` |
| `planUpload(kind, proof, pubs, mainIx)` | The upload plan of a proof without sending anything: `{ txCount, folded, qpf, cranks, order, grid }`. The planner tries every landing order when a proof has at most 8 body chunks, and qpf 4, 8 and 16 besides 6; it keeps a plan only if it needs fewer transactions (D-064). It also tries an `InitTail` grid at every qpf, whose tail chunk lands in Init's transaction, and takes it only when it needs strictly fewer transactions (Stage 3b, D-071). `grid.tail` is the tail chunk's length (0 without one) |
| `findRecoverable(wallet)`, `recoverAbandoned({ wallet, exclude? })` | Rent left by an abandoned one-click operation, and its recovery in one wallet request (see [One-click operations](#one-click-operations)) |

`applyPending`, `transfer` and `withdraw` also take `beforeSubmit` (runs once every other upload transaction has landed, right before the transaction that carries the instruction), and `withdraw` takes `afterUpload(done)` (runs after each upload transaction). `/demo` uses `beforeSubmit` to hold an Apply until a payment lands mid-upload, and `afterUpload` to stop a withdraw after 3 uploads before the page reloads (D-053, D-055). Every owner-signed transaction is simulated unsigned and signed once afterwards, so a wallet behind the `owner` signer shows one approval per transaction: 1 for `deposit`, 1 for `configureAccount` (D-061, D-063). `encryptSeed(seed, passphrase)` and `decryptSeed(blob, passphrase)` keep a seed under a passphrase (PBKDF2-SHA256, 600,000 iterations, then AES-256-GCM).

A write result is `{ signature, signatures, proofBytes, txCount, txBytes, computeUnits, proveMs }`, plus `verify` (verifier transaction count, largest CU, whether the state change was folded into the last one) for proof-bearing writes: every write reports its measured values. Failed sends throw `PqcbTxError` with `errorName` (see [Errors](/docs/reference/errors/)).

## One-click operations

Pass `oneClick: { wallet }` to `applyPending`, `transfer` or `withdraw` and the user approves once (DECISIONS D-048):

1. The SDK proves, plans the upload, and creates a fresh **session key** in memory (`generateKeyPairSigner()`: WebCrypto Ed25519, not extractable). It is never stored and never derived from a wallet signature or the seed.
2. The wallet gets **one signing request**: a transfer of the operation's exact budget to the session key. On a first transfer to a new recipient the session key also uploads the channel payload, and the `Transfer` opens the channel (D-082).
3. The session key pays for and signs every upload and verification transaction.
4. The verify session and the channel buffer record the wallet as their **refund address** (D-050): their rent goes only to the wallet, and the wallet may close them itself.
5. At the end, success or failure, the session key closes what it opened (the rent goes straight to the wallet) and sends its remaining lamports back to the wallet (`sweep`). The result's `oneClick` field reports the wallet requests, the budget, what was spent, swept (`refunded`) and returned as rent (`rentReturned`), and the session key's final balance (0).

```ts
import { walletStandardSigner } from "@pqcb/sdk";

// standardWallet: a wallet-standard Wallet; account: one of its accounts.
const wallet = walletStandardSigner({ account, feature: standardWallet.features["solana:signTransaction"], chain: "solana:devnet" });
const r = await client.transfer({ from: handle, to: recipient, amount: 250_000n, oneClick: { wallet } });
console.log(r.oneClick?.walletRequests, r.oneClick?.refunded);
```

| Piece | What it is |
| --- | --- |
| `OneClickWallet` | `{ address, signTransactions(wireTxs) }`: one wallet request that signs several transactions |
| `walletStandardSigner({ account, feature, chain })` | A `OneClickWallet` over the wallet-standard `solana:signTransaction` feature; one `signTransaction(...inputs)` call per request. Use the feature directly: `@solana/react`'s `useWalletAccountTransactionSigner` signs one transaction per call |
| `oneClickBudget(...)` | `lamports_per_signature × (planned + cleanup + 1 sweep + 10) + peak rent + rent-exempt minimum`; peak rent is the channel buffer plus the verify session, because closed rent no longer comes back to the session key |
| `OneClickOptions` | `{ wallet, onSession?, signal? }`: `onSession` reports the session key and budget before the wallet is asked; aborting `signal` stops between transactions, then cleans up and sweeps |
| `OneClickError` | Thrown when a one-click operation fails after funding; `report` says what came back |
| `keypairWalletStandard(signer)` | Test and script use only: a keypair-backed wallet that counts requests (`pqcb demo oneclick`) |
| `findRecoverable(wallet)` | `{ accounts, lamports }`: the verify sessions (this client's verifier program) and proof buffers (pqcb) whose refund address is `wallet`; each `Recoverable` is `{ kind: "verify-session" \| "proof-buffer", address, program, lamports, state }`. Read-only (`getProgramAccounts` with memcmp filters) |
| `recoverAbandoned({ wallet, exclude? })` | Closes every account `findRecoverable` returns in **one wallet request** (as many legacy transactions as needed, fee payer = the wallet); returns `{ recovered, lamports, signatures, walletRequests, walletFees, failed }`. It also cancels an operation still in progress, so run it when none is, or pass its accounts in `exclude` |

Any wallet can pay for apply, transfer (including a first transfer to a new recipient, D-082) and withdraw. The wallet transactions are legacy transactions. If the page closes mid-operation, the session key's leftover is lost, but the rent is not: run `recoverAbandoned` (see [Known limitations](/docs/security/known-limitations/)).

## Events

`parseEvents(logs, programId)` decodes pqcb events from a transaction's log lines and keeps only lines written by `programId`. `txEvents(tx, programId)` takes a `getTransaction` result and returns no events if the transaction failed. See [Events](/docs/reference/events/#attribution).

## Disclosure

```ts
const d = await client.exportDisclosure({ account, signature });          // sender or recipient
const v = await verifyDisclosure({ rpc, core, programId, disclosure: d }); // no wallet, no seed
```

`verifyDisclosure` is also exported on its own, so a verifier needs only an RPC and the WASM core. See [Disclose one transfer](/docs/overview/auditor-keys/#disclose-one-transfer).

## Core (WASM)

The channel functions of the WASM core are `pairSecret`, `sealChannel`, `openChannel`, `chainAt`, `sealNote`, `sealedIndex`, `openNote`, `noteKey` and `openNoteWithKey`. `sealChannel` returns the 1,169-byte channel payload; `noteKey` returns k_n for one note. The earlier `encapsulate` and `decapsulate` are removed.

## Auditor

```ts
const auditor = createAuditor({ rpc, programId, core, seed });   // or shares: [s1, s2]
await auditor.decryptTransfers({ mint });   // { transfers: [{ sender, recipient, amount, … }], channels }
await auditor.reconcileSupply({ mint });    // { vault, rebuiltTotal, ok, flagged, accounts }
```

## Rust

`clients/rust` (`pqcb-client`) provides the same instruction builders plus native proving (`prove::prepare_transfer`, `prepare_apply`, `prepare_withdraw`, `prepare_withdraw_all`) for Rust services. See the Rust tabs in the guides.
