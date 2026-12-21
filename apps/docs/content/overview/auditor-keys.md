# Auditor keys

A pool can name an auditor who can read every transfer amount, and nobody else can. The auditor cannot spend or move funds.

## How the auditor learns amounts

1. The issuer creates an auditor key pair (an X-Wing key, ML-KEM-768 + X25519, derived from the auditor seed) and records `auditor_key_hash` and an `auditor_epoch` in the mint (`InitializeMint`, rotated with `UpdateMint`).
2. When an account is configured, its wallet derives a per-epoch auditor key k_a from its seed and sends it to the auditor wrapped to the auditor's X-Wing key (`OpenAuditorChannel`, a 1,169-byte payload bound to the account and epoch). The account stores A = H(k_a).
3. Every transfer carries ct_aud, a Poseidon2-keystream encryption of (v, r_o) under k_a. The transfer proof shows that ct_aud decrypts to the same v and r_o as the note commitment cm, and that k_a matches A.
4. The auditor opens each account's channel, checks H(k_a) == A, decrypts every ct_aud, and checks that it opens cm.

Because the proof binds ct_aud to cm, a sender cannot show the auditor one amount and send another.

## Supply check

With every amount known, the auditor rebuilds each account's balance as deposits + received − sent − withdrawn and compares the total with the vault:

```
rebuilt total == vault balance == deposits_total − withdrawals_total
```

It flags any account that goes negative, any transfer whose ciphertext does not open cm, and any account without a valid auditor channel. A forged balance (simulated with a test-only build in `pnpm pqcb demo forge`, localnet only) shows up as a negative account.

## Threshold keys

The auditor seed is split 2-of-3 with Shamir over GF(2^8); any two shares rebuild it. The auditor service on devnet and localnet holds all three shares in one process, so the threshold does not spread trust across separate holders.

## Epochs

Rotating the auditor (`UpdateMint` with a new epoch and key hash) makes transfers from accounts on the old epoch fail with `EpochMismatch` until the owner opens a channel for the new epoch. Old epochs stay readable by the old key only.

## Disclose one transfer

The pool's auditor reads every transfer. Sometimes one transfer has to be shown to someone else, such as an outside auditor, a tax authority or a counterparty. The sender or the recipient of a transfer can prove its amount to anyone, without sharing a seed or any other note. This needs no auditor and nothing on-chain.

- **Export.** `client.exportDisclosure({ account, signature })` (CLI: `pqcb disclose <name> <signature>`) returns a JSON disclosure: `{ pqcbDisclosure: 1, program, mintConfig, signature, sender, recipient, pendingIndex, cm, n, kn, amount }`. `kn` is the note key k_n. The sender gets it from its re-derived channel root, the recipient from the logged channel payload.
- **Verify.** `verifyDisclosure({ rpc, core, programId, disclosure })` (CLI: `pqcb verify-disclosure <file>`) needs only an RPC and the WASM core. It checks that:
  1. the disclosure names the verifier's own program id;
  2. the transaction exists and succeeded, and has exactly one `Transferred` event written by that program with the same sender, recipient, cm and pending index;
  3. the note's clear index equals n, and k_n opens the note (AES-256-GCM; the AAD binds cm);
  4. the opened (v, r_o) gives H(v, r_o) = cm, which the transfer proof bound on-chain, so a key that decrypts to another amount is refused (AES-GCM alone does not commit to its key);
  5. the claimed amount equals v;
  6. the sender or recipient account still exists, holds the disclosed mint and is the expected PDA. If both accounts are closed, verification refuses because the mint cannot be checked.
- **What it reveals.** One note. k_n is an HKDF output of chain_n and cm, so it gives neither chain_n nor any other note key. The export never contains chain_n or the seed.
- **What it trusts.** Like any RPC read, the verifier trusts its RPC node's answers.

See the [Issuer guide](/docs/integrate/issuer-guide/) for running the auditor service.
