# Auditor keys

A PQCB mint can name an auditor who can read every transfer amount, and nobody else can. The auditor cannot spend or move funds.

## How the auditor learns amounts

1. The issuer creates an auditor key pair (ML-KEM-768 + X25519) and records `auditor_key_hash` and an `auditor_epoch` in the mint (`InitializeMint`, rotated with `UpdateMint`).
2. When an account is configured, its wallet derives a per-epoch auditor key k_a from its seed and sends it to the auditor through a hybrid-KEM channel (`OpenAuditorChannel`). The account stores A = H(k_a).
3. Every transfer carries ct_aud, a Poseidon2-keystream encryption of (v, r_o) under k_a. The transfer proof shows that ct_aud decrypts to the same v and r_o as the note commitment cm, and that k_a matches A.
4. The auditor opens each account's channel, checks H(k_a) == A, decrypts every ct_aud, and checks that it opens cm.

Because the proof binds ct_aud to cm, a sender cannot show the auditor one amount and send another.

## Supply check

With every amount known, the auditor rebuilds each account's balance as deposits + received − sent − withdrawn and compares the total with the vault:

```
rebuilt total == vault balance == deposits_total − withdrawals_total
```

It flags any account that goes negative, any transfer whose ciphertext does not open cm, and any account without a valid auditor channel. A forged balance (simulated with a test-only build in `pnpm pqcb demo forge`) shows up as a negative account.

## Threshold keys

In the design, the auditor key is held k-of-n. The demo splits the auditor seed 2-of-3 with Shamir over GF(2^8) and keeps all three shares in one local service: **Demo key shares**.

## Epochs

Rotating the auditor (`UpdateMint` with a new epoch and key hash) makes transfers from accounts on the old epoch fail with `EpochMismatch` until the owner opens a channel for the new epoch. Old epochs stay readable by the old key only.

See the [Issuer guide](/docs/integrate/issuer-guide/) for running the auditor service.
