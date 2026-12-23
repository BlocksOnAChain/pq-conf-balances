# Cryptography

| Purpose | Primitive | Implementation |
| --- | --- | --- |
| Balance and note commitments | Poseidon2 (width 16, BabyBear), 8-element output | pqcb circuits |
| Proofs | Plonky3 uni-STARK, FRI, Keccak-256 Merkle trees | Plonky3 0.8.0 |
| Viewing keys and channels | X-Wing hybrid KEM (ML-KEM-768 + X25519), IETF draft `draft-connolly-cfrg-xwing-kem-11` | RustCrypto `x-wing` 0.1.1 |
| Key derivation | HKDF-SHA256, salt "pqcb/v1" | pqcb crypto crate |
| Pair secrets | HKDF of the sender's seed, the pair and the recipient's viewing-key hash | pqcb crypto crate |
| Ratchet | chain_{n+1} = SHA3-256("pqcb/ratchet" ‖ chain_n) | pqcb crypto crate |
| Note payloads | AES-256-GCM, one key per message | pqcb crypto crate |
| Balance opening on chain | AES-256-GCM under HKDF(seed, "pqcb/balance/v1" ‖ account), random 96-bit nonce | pqcb crypto crate |
| Auditor ciphertext | Poseidon2 keystream under k_a, nonce = sender's C_old | in-circuit |
| Seed backup | 24 BIP-39 words (encoding); optional SDK helper `encryptSeed`: PBKDF2-SHA256 + AES-256-GCM at rest | pqcb crypto crate, SDK |
| Threshold auditor | Shamir 2-of-3 over GF(2^8) | pqcb crypto crate |
| Upload signing (one-click) | A fresh Ed25519 session key per apply, transfer or withdraw: WebCrypto, non-extractable, memory only, funded with the operation's exact budget; pays fees and rent only | SDK |

## Commitments

C = H(b, r) with b split into 16-bit limbs and r eight field elements (about 248 bits). A note is cm = H(v, r_o). The commitment to an empty account is H(0, 0), a public constant.

## Hybrid KEM: X-Wing

Viewing keys and channels use **X-Wing**, a hybrid KEM built from ML-KEM-768 and X25519. It is specified in the IETF Internet-Draft [draft-connolly-cfrg-xwing-kem-11](https://datatracker.ietf.org/doc/html/draft-connolly-cfrg-xwing-kem-11). The draft is an individual submission (Independent Submission stream), not an RFC.

- **Sizes.** Public key 1,216 bytes (ML-KEM-768 encapsulation key, 1,184 B, then X25519 public key, 32 B). Ciphertext 1,120 bytes. Private key 32 bytes. Shared secret 32 bytes (draft §5.1).
- **Combiner.** The shared secret is SHA3-256 over the ML-KEM shared secret, the X25519 shared secret, the X25519 ciphertext, the X25519 public key and a fixed label (draft §5.3).
- **Security claim.** The draft says, informally, that X-Wing is secure if SHA3 is secure and either X25519 or ML-KEM-768 is secure (draft §6).
- **Viewing key.** The wallet derives the 32-byte X-Wing private key as HKDF(seed, "pqcb/view/xwing"). The draft expands it with SHAKE256 into the ML-KEM-768 and X25519 keys (draft §5.2).
- **Implementation.** The RustCrypto `x-wing` crate, version 0.1.1, used as released. Neither the crate nor this code has had a third-party audit. A test checks the three test vectors of draft-11 Appendix C.

## Channels and the ratchet

Each sender→recipient pair has one channel, opened by the first `Transfer` between them; the proof binds the channel payload, and no other instruction opens a channel.

1. **Pair secret.** The sender derives the channel root chain_0 from its own seed. A wallet restored from the seed derives the same chain_0 again.
2. **Delivery.** chain_0 reaches the recipient once, wrapped to the recipient's X-Wing viewing key. `ChannelOpened` logs the wrapped value, the **channel payload** (1,169 bytes). The recipient opens it with its own seed.
3. **Ratchet.** Each note n has its own key, which also depends on the note commitment cm.

```
chain_0  = HKDF(seed, "pqcb/pair/v2" ‖ mint_config ‖ from_account ‖ to_account ‖ to_viewing_key_hash)
(ct, ss) = X-Wing.Encapsulate(recipient viewing key)
k_wrap   = HKDF(ss, "pqcb/wrap/v2" ‖ kind)                  kind = 1 for a pair channel
payload  = 0x02 ‖ ct ‖ AES-256-GCM(k_wrap, chain_0, aad = 0x02 ‖ kind ‖ mint ‖ from ‖ to)

chain_{n+1} = SHA3-256("pqcb/ratchet" ‖ chain_n)
k_n         = HKDF(chain_n, "pqcb/msg/v2" ‖ cm)
note        = 0x02 ‖ n ‖ AES-256-GCM(k_n, v ‖ r_o, aad = 0x02 ‖ n ‖ cm)
```

All HKDF calls are HKDF-SHA256 with salt "pqcb/v1". All chain_0 inputs are 32 bytes, so the encoding is unambiguous. The recipient's viewing-key hash is an input, so a recipient that registers a new viewing key gets a new chain_0.

- **Channel payload.** 1 + 1,120 + 48 = 1,169 bytes: the version byte, the X-Wing ciphertext, then chain_0 under AES-256-GCM with its tag. The AAD binds it to (mint, from, to), so a payload copied to another pair, or changed in any bit, fails to decrypt.
- **Sealed note.** 61 bytes: the version byte, the index n (u32, little-endian), then v ‖ r_o (40 bytes) under AES-256-GCM with its tag. n is in clear so the recipient knows how far to ratchet. The AAD authenticates the clear header and binds cm.
- **Nonces.** Channel payloads and sealed notes use AES-GCM with an all-zero nonce. This is safe because each of these keys encrypts one message: k_wrap comes from a fresh encapsulation, and k_n binds cm, which carries fresh randomness r_o. So two notes never share a key, even if a restored wallet reuses an index n.
- **Format version.** Channel payloads, auditor payloads and sealed notes start with version byte 2. Readers reject any other value.

**What the ratchet protects, and what it does not.** A holder that keeps only the newest chain key, and not the seed, cannot decrypt earlier notes from that key. The seed, however, re-derives every outgoing chain_0 and opens every incoming channel payload, so a leaked seed exposes every note on the account's channels. The SDK's wallet state stores the seed and each channel's chain_0, so stolen wallet state exposes every note too.

**Disclosing one note.** Exporting k_n reveals exactly one note: k_n is an HKDF output of chain_n and cm, so it does not give chain_n or any other note key. See [Auditor keys](/docs/overview/auditor-keys/#disclose-one-transfer).

## Balance opening on chain

Every instruction that changes C also writes the new opening (b, r) to the account's `decryptable_state` (68 bytes), so the seed alone restores a spendable wallet.

```
k_bal = HKDF(seed, "pqcb/balance/v1" ‖ account)
state = nonce [12] ‖ AES-256-GCM(k_bal, b ‖ r, aad = "pqcb/balance/v1" ‖ account ‖ C)
```

- **Nonce.** k_bal encrypts every update of the account, so the nonce is 96 random bits (the random construction of NIST SP 800-38D §8.2.2), not zero.
- **Binding.** The aad binds the account and the commitment C, so a state copied from another account or from an older C fails to open. The SDK also checks that the decrypted (b, r) opens the on-chain C before using it.
- **Integrity.** The 68 bytes are part of the proof's context, so they cannot be replaced after proving.

## Auditor channel

The wallet sends its per-epoch auditor key k_a to the auditor's X-Wing key with the same wrap, kind 2, and aad = 0x02 ‖ 2 ‖ account ‖ epoch. `OpenAuditorChannel` logs it; it is also 1,169 bytes.

## Auditor ciphertext

ct_aud = (v, r_o) + Poseidon2-keystream(k_a, C_old). C_old is unique per spend because every spend draws a fresh r', so concurrent transfers to one recipient do not reuse a nonce. The cipher has had no external cryptographic review.

## No key from a signature

Today's Confidential Transfers derive ElGamal and AES keys from an Ed25519 signature over a fixed message. Post-Quantum Confidential Balances derive no key from any signature: every protocol key comes from the separate 32-byte seed through HKDF, and the one-click session key that signs a proof upload is fresh randomness generated on the device. The rule removes the dependence on wallets signing deterministically and keeps signature exposure from touching protocol keys.
