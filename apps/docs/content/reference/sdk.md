# SDK

`@pqcb/sdk` is a TypeScript client on `@solana/kit`. It builds and sends every instruction, proves through a pluggable `Prover` (the WASM core in a Web Worker in browsers, in-thread in Node), keeps wallet state in a `Store`, and decrypts notes and auditor data.

**[Generated API reference (TypeDoc)](/docs/sdk-api/index.html)**: every exported function, type and constant.

## Entry points

| Import | Contents |
| --- | --- |
| `@pqcb/sdk` | `createPqcbClient`, `createAuditor`, instruction builders, account decoders, `parseEvents`, `txEvents`, `verifyDisclosure`, verify-session helpers (`stream.ts`), attack-lab helpers, constants |
| `@pqcb/sdk/node` | `loadNodeCore()` (WASM core for Node), `fileStore(path)` |
| `@pqcb/sdk/wasm/web` | The browser WASM build used by the Web Worker prover |

## Client

```ts
const client = createPqcbClient({ rpc, rpcSubscriptions, programId, core, payer, verifierProgram, store?, prover?, auditorPublicKey? });
```

| Method | Returns |
| --- | --- |
| `initializeMint({ underlyingMint, authority, auditorPublicKey, rateLimitBps })` | `{ mintConfig, signature, computeUnits }` |
| `configureAccount({ owner, mint })` | `{ account, signatures, signature, txCount, computeUnits }` |
| `deposit({ account, owner, amount, source })` | `{ signature, computeUnits, … }` |
| `applyPending({ account, max?, onProgress? })` | write result + `credited`, `skipped`, `applied` (notes applied, oldest first, at most `max`) |
| `transfer({ from, owner, to, amount, onProgress? })` | write result + `cm`, `channelTxCount`, `channelTxBytes`, `channelPayloadBytes` (0 when no channel was opened) |
| `ensureChannel(handle, owner, to)` | `{ signatures, txBytes, payloadBytes }`; opens a channel only if no usable one is on-chain (`transfer` calls it) |
| `restoreAccount({ owner, mint, seed, opening? })` | `{ account, channels, openingRestored }`; rebuilds keys and outgoing channels from the seed (see [Create an account](/docs/guides/create-account/#restore-from-the-seed)) |
| `exportDisclosure({ account, signature, cluster? })` | a `Disclosure` (JSON) for one transfer of this account |
| `verifyDisclosure(disclosure)` | `{ signature, slot, mintConfig, sender, recipient, amount }`, or throws |
| `withdraw({ account, amount, destination, onProgress? })` | write result |
| `closeAccount({ account, owner, destination })` | `{ signature, computeUnits, withdraw }` |
| `getBalance({ account })` | `{ balance, pendingDeposits, pendingNotes, inSync, frozen }` |
| `pendingNotes(account)` | decrypted pending notes |
| `freeze({ freezeAuthority, mintConfig, account, freeze })` | `{ signature, computeUnits }` |

A write result is `{ signature, signatures, proofBytes, txCount, txBytes, computeUnits, proveMs }`, plus `verify` (verifier transaction count, largest CU, whether the state change was folded into the last one) for proof-bearing writes: every write reports its measured values. Failed sends throw `PqcbTxError` with `errorName` (see [Errors](/docs/reference/errors/)).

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
