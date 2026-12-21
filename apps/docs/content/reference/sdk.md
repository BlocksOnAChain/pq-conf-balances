# SDK

`@pqcb/sdk` is a TypeScript client on `@solana/kit`. It builds and sends every instruction, proves through a pluggable `Prover` (the WASM core in a Web Worker in browsers, in-thread in Node), keeps wallet state in a `Store`, and decrypts notes and auditor data.

**[Generated API reference (TypeDoc)](/docs/sdk-api/index.html)**: every exported function, type and constant.

## Entry points

| Import | Contents |
| --- | --- |
| `@pqcb/sdk` | `createPqcbClient`, `createAuditor`, instruction builders, account decoders, `parseEvents`, verify-session helpers (`stream.ts`), attack-lab helpers, constants |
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
| `applyPending({ account, onProgress? })` | write result + `credited`, `skipped` |
| `transfer({ from, owner, to, amount, onProgress? })` | write result + `cm`, `channelTxCount` |
| `withdraw({ account, amount, destination, onProgress? })` | write result |
| `closeAccount({ account, owner, destination })` | `{ signature, computeUnits, withdraw }` |
| `getBalance({ account })` | `{ balance, pendingDeposits, pendingNotes, inSync, frozen }` |
| `pendingNotes(account)` | decrypted pending notes |
| `freeze({ freezeAuthority, mintConfig, account, freeze })` | `{ signature, computeUnits }` |

The client also exports a single note key for [disclosure](/docs/overview/auditor-keys/#disclose-one-transfer), and lets the wallet approve each proof upload once: it generates a fresh session keypair per upload and signs every upload transaction with it. See the [generated API reference](/docs/sdk-api/index.html) for the exact functions.

A write result is `{ signature, signatures, proofBytes, txCount, txBytes, computeUnits, proveMs }`, plus `verify` (verifier transaction count, largest CU, whether the state change was folded into the last one) for proof-bearing writes: every write reports its measured values. Failed sends throw `PqcbTxError` with `errorName` (see [Errors](/docs/reference/errors/)).

## Auditor

```ts
const auditor = createAuditor({ rpc, programId, core, seed });   // or shares: [s1, s2]
await auditor.decryptTransfers({ mint });   // { transfers: [{ sender, recipient, amount, … }], channels }
await auditor.reconcileSupply({ mint });    // { vault, rebuiltTotal, ok, flagged, accounts }
```

## Rust

`clients/rust` (`pqcb-client`) provides the same instruction builders plus native proving (`prove::prepare_transfer`, `prepare_apply`, `prepare_withdraw`, `prepare_withdraw_all`) for Rust services. See the Rust tabs in the guides.
