# Cryptography

| Purpose | Primitive | Implementation |
| --- | --- | --- |
| Balance and note commitments | Poseidon2 (width 16, BabyBear), 8-element output | `circuits/src/common.rs` |
| Proofs | Plonky3 uni-STARK, FRI, Keccak-256 Merkle trees | `circuits/` |
| Viewing keys and channels | X-Wing hybrid KEM (ML-KEM-768 + X25519), IETF draft `draft-connolly-cfrg-xwing-kem` | `crypto/` |
| Key derivation | HKDF-SHA256, salt "pqcb/v1" | `crypto/` |
| Pair secrets | Derived from the sender's seed and the recipient | `crypto/` |
| Ratchet | chain_{n+1} = SHA3-256("pqcb/ratchet" ‖ chain_n) | `crypto/` |
| Note payloads | AES-256-GCM, one key per message | `crypto/` |
| Auditor ciphertext | Poseidon2 keystream under k_a, nonce = sender's C_old | in-circuit |
| Seed backup | 24 BIP-39 words (encoding) and PBKDF2-SHA256 + AES-256-GCM at rest | `crypto/`, `sdk/src/wallet.ts` |
| Threshold auditor | Shamir 2-of-3 over GF(2^8) | `crypto/` |
| Upload signing | A fresh random session keypair (Ed25519) per approved upload; pays fees and rent only | `sdk/` |

## Commitments

C = H(b, r) with b split into 16-bit limbs and r eight field elements (about 248 bits). A note is cm = H(v, r_o). The commitment to an empty account is H(0, 0), a public constant.

## Hybrid KEM: X-Wing

Viewing keys and channels use **X-Wing**, the general-purpose hybrid KEM built on ML-KEM-768 and X25519 that is specified in the IETF Internet-Draft [draft-connolly-cfrg-xwing-kem](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/). X-Wing derives its shared secret with SHA3-256 over both component shared secrets, the X25519 ciphertext and public key, and a fixed label, so confidentiality holds if either ML-KEM-768 or X25519 holds. The draft fixes the public key at 1,216 bytes and the ciphertext at 1,120 bytes. The draft is an individual submission and not yet an RFC; the protocol does not depend on a custom combiner.

## Channels and the ratchet

Each sender→recipient pair has one channel, opened once with `OpenChannel`:

1. **Pair secret.** The sender derives the pair's root secret chain_0 from its own seed and the recipient. A wallet restored from the seed derives the same chain_0 again, so the sender keeps no channel secret that the seed cannot restore.
2. **Delivery.** chain_0 reaches the recipient once, encrypted to the recipient's X-Wing viewing key in a channel payload that `OpenChannel` logs on-chain. The recipient recovers it from the log with its own seed.
3. **Ratchet.** Each note n uses its own key:

```
chain_{n+1} = SHA3-256("pqcb/ratchet" ‖ chain_n)
k_n         = HKDF(chain_n, "pqcb/msg")
```

Each note payload is `n ‖ AES-256-GCM(k_n, v ‖ r_o, aad = cm)`; n is in clear so the recipient knows how far to ratchet. The zero nonce is safe because each k_n encrypts exactly one message.

**What the ratchet protects, and what it does not.** A holder that keeps only the newest chain key cannot decrypt earlier notes if that key leaks. The seed, however, can re-derive every pair secret, so a leaked seed exposes every note of the account's channels.

**Disclosing one note.** Exporting k_n reveals exactly one note: k_n is a one-way HKDF output of chain_n and does not let anyone compute chain_n or any other key. See [Auditor keys](/docs/overview/auditor-keys/#disclose-one-transfer).

## Auditor ciphertext

ct_aud = (v, r_o) + Poseidon2-keystream(k_a, C_old). C_old is unique per spend because every spend draws a fresh r', so concurrent transfers to one recipient do not reuse a nonce. The cipher has had no external cryptographic review.

## No key from a signature

Today's Confidential Transfers derive ElGamal and AES keys from an Ed25519 signature over a fixed message. Post-Quantum Confidential Balances derive no key from any signature: every protocol key comes from the separate 32-byte seed through HKDF, and the session key that signs a proof upload is fresh randomness generated on the device. The rule removes the dependence on wallets signing deterministically and keeps signature exposure from touching protocol keys.
