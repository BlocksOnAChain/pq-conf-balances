# Cryptography

| Purpose | Primitive | Implementation |
| --- | --- | --- |
| Balance and note commitments | Poseidon2 (width 16, BabyBear), 8-element output | `circuits/src/common.rs` |
| Proofs | Plonky3 uni-STARK, FRI, Keccak-256 Merkle trees | `circuits/` |
| Viewing keys and channels | ML-KEM-768 + X25519 hybrid KEM | `crypto/` (RustCrypto `ml-kem`, `x25519-dalek`) |
| Key derivation | HKDF-SHA256, salt "pqcb/v1" | `crypto/` |
| Ratchet | chain_{n+1} = SHA3-256("pqcb/ratchet" ‖ chain_n) | `crypto/` |
| Note payloads | AES-256-GCM, one key per message | `crypto/` |
| Auditor ciphertext | Poseidon2 keystream under k_a, nonce = sender's C_old | in-circuit |
| Seed backup | 24 BIP-39 words (encoding) and PBKDF2-SHA256 + AES-256-GCM at rest | `crypto/`, `sdk/src/wallet.ts` |
| Threshold auditor | Shamir 2-of-3 over GF(2^8) | `crypto/` |

## Commitments

C = H(b, r) with b split into 16-bit limbs and r eight field elements (about 248 bits). A note is cm = H(v, r_o). The commitment to an empty account is H(0, 0), a public constant.

## Hybrid channel

To open a channel the sender encapsulates to the recipient's ML-KEM-768 key and to its X25519 key, and combines both shared secrets:

```
chain_0 = HKDF(ss_mlkem ‖ ss_x25519, info = "pqcb/channel" ‖ SHA3-256(ct ‖ pk))
k_n     = HKDF(chain_n, "pqcb/msg")
```

The ciphertext (1,120 bytes) is logged once per sender–recipient pair. Each note payload is `n ‖ AES-256-GCM(k_n, v ‖ r_o, aad = cm)`; the zero nonce is safe because each k_n encrypts exactly one message. Confidentiality holds if either ML-KEM-768 or X25519 holds. The combiner binds the ciphertext and recipient key in the X-Wing style; it is not a standardised combiner.

## Auditor ciphertext

ct_aud = (v, r_o) + Poseidon2-keystream(k_a, C_old). C_old is unique per spend because every spend draws a fresh r', so concurrent transfers to one recipient do not reuse a nonce. The cipher needs external review (design doc open item).

## No key from a signature

Today's Confidential Transfers derive ElGamal and AES keys from an Ed25519 signature over a fixed message. Post-Quantum Confidential Balances derive nothing from signatures: a future attacker who recovers an Ed25519 key learns nothing about the seed.
