# Auditor keys

A pool can name an auditor who can read every transfer amount, and nobody else can. The auditor cannot spend or move funds.

## How the auditor learns amounts

1. The issuer creates an auditor key pair (X-Wing: ML-KEM-768 + X25519) and records `auditor_key_hash` and an `auditor_epoch` in the mint (`InitializeMint`, rotated with `UpdateMint`).
2. When an account is configured, its wallet derives a per-epoch auditor key k_a from its seed and sends it to the auditor through an X-Wing channel (`OpenAuditorChannel`). The account stores A = H(k_a).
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

The auditor seed is split 2-of-3 with Shamir over GF(2^8); any two shares rebuild it. The auditor service on devnet and localnet holds all three shares in one process, so the threshold does not yet spread trust across separate holders.

## Epochs

Rotating the auditor (`UpdateMint` with a new epoch and key hash) makes transfers from accounts on the old epoch fail with `EpochMismatch` until the owner opens a channel for the new epoch. Old epochs stay readable by the old key only.

## Disclose one transfer

The pool's auditor reads every transfer. Sometimes one transfer has to be shown to someone else, such as an outside auditor, a tax authority or a counterparty, without showing them anything more. The wallet does this by exporting the per-transfer note key k_n:

1. Each note is sealed with its own key, k_n = HKDF(chain_n, "pqcb/msg"), where chain_n is the n-th step of the channel's SHA3 ratchet (see [Cryptography](/docs/concepts/cryptography/)). The sender and the recipient can both compute it.
2. The wallet hands over k_n and the transfer's signature. Nothing is sent on-chain.
3. The receiver of the key reads the `Transferred` event, decrypts the sealed note with k_n (AES-256-GCM, with cm as associated data), gets (v, r_o), and checks H(v, r_o) = cm against the on-chain cm.

k_n opens only that note. It is a one-way HKDF output of chain_n, and chain_n is never exported, so k_n gives no way to compute any other chain key or note key. Disclosure needs no circuit or program change: it uses the sealed note and cm that every transfer already logs.

See the [Issuer guide](/docs/integrate/issuer-guide/) for running the auditor service.
