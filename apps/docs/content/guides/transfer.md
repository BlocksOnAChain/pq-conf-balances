# Transfer

`Transfer` moves a hidden amount v from the sender's balance to a pending note for the recipient. The sender's commitment changes from C_old to C_new; the recipient's account stores cm = H(v, r_o) in its next free pending slot.

The **transfer proof** shows:

- knowledge of sk with H(sk) = K (only the owner can spend);
- C_old = H(b, r) and C_new = H(b − v, r'), with b − v ≥ 0 and all amounts in 64-bit range;
- cm = H(v, r_o);
- ct_aud encrypts (v, r_o) under k_a, and H(k_a) = A (the auditor sees the true amount);
- the context digest binds program, mint, recipient and auditor epoch.

Before the first transfer to a recipient, the SDK opens a **channel** (`OpenChannel`, one per counterparty, signed by the owner): it derives the pair secret from the sender's seed and the recipient, and delivers it to the recipient in a channel payload, encrypted to the recipient's X-Wing (ML-KEM-768 + X25519) viewing key. Each note is sealed with the next key of a SHA3 ratchet over that channel. See [Cryptography](/docs/concepts/cryptography/).

**One approval.** The wallet approves the whole proof upload once. The SDK generates a fresh session keypair on the device for that upload; it signs the chunk transactions and the final `Transfer` and pays fees and rent. It holds no spending power: only a proof of knowledge of sk moves a balance. No key is derived from an Ed25519 signature. The first transfer to a new recipient also sends `OpenChannel`, which the owner signs; that is a separate approval from the upload's.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | mint_config | | | |
| 1 | sender account | ✓ | | C ← C_new |
| 2 | recipient account | ✓ | | cm stored in the next free pending slot; pending count + 1 |
| 3 | verify session | ✓ | | Owned by `MintConfig.verifier`, Verified for kind TRANSFER and these public values; consumed (closed) here |
| 4 | session authority | ✓ | ✓ | Must match the session's authority; receives the session rent |
| 5 | verifier program | | | Must equal `MintConfig.verifier` |

Data: `c_old [32] | c_new [32] | cm [32] | ct_aud [48] | recipient [32] | payload_len u16 | payload`. The payload is the sealed note (60 bytes). No owner signature is needed: the proof of knowledge of sk is the authorisation.

## Code

{{tabs:transfer}}

The proof is verified on-chain in a verify session before the transfer runs (see [Proof system](/docs/concepts/proof-system/)); when it fits, `Transfer` rides in the same transaction as the last proof chunk. `onProgress` reports `prepare`, `prove`, `upload` (with each verifier transaction's signature), `submit` and `done`. Proving runs in a Web Worker in the browser and never leaves the device.

## On-chain vs private

| On-chain | Private |
| --- | --- |
| Sender, recipient, C_old, C_new, cm, ct_aud, the sealed note, the pending index | Amount, both balances, r, r', r_o, sk |

## Cost

{{cost:transfer}}

The first transfer to a new recipient also sends the channel-opening transactions (buffer upload + `OpenChannel`).

## Errors

| Error | When |
| --- | --- |
| `InvalidAccount` | Sender and recipient are the same account; or the verifier program is not `MintConfig.verifier`, or the session is not owned by it |
| `AccountFrozen` | Either account is frozen |
| `NotApproved` | Either account is not approved (pools with `requires_approval`) |
| `ConfidentialCreditsDisabled` | The recipient disabled incoming confidential transfers |
| `EpochMismatch` | The sender's auditor channel is for an old epoch |
| `StaleCommitment` | c_old is not the sender's current C (replay, or a concurrent update) |
| `WrongRecipient` | The proof was made for a different recipient |
| `PendingFull` | The recipient already has 8 pending notes |
| `InvalidCommitment` | A commitment or ciphertext word is not canonical |
| `Unauthorized` | The session authority did not sign |
| `ProofInvalid` | The session is not Verified, or was verified for another kind, other public values or another authority |

Replay, redirect and tampered-proof attempts are part of the [attack lab](/demo?scene=7).

## Next step

The recipient runs [Apply pending balance](/docs/guides/apply-pending-balance/); then [Withdraw](/docs/guides/withdraw/).
