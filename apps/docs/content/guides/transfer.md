# Transfer

`Transfer` moves a hidden amount v from the sender's balance to a pending note for the recipient. The sender's commitment changes from C_old to C_new; the recipient's account stores cm = H(v, r_o) in its next pending slot.

The **transfer proof** shows:

- knowledge of sk with H(sk) = K (only the owner can spend);
- C_old = H(b, r) and C_new = H(b − v, r'), with b − v ≥ 0 and all amounts in 64-bit range;
- cm = H(v, r_o);
- ct_aud encrypts (v, r_o) under k_a, and H(k_a) = A (the auditor sees the true amount);
- the context digest binds program, mint, recipient, auditor epoch, the recipient payload, the new encrypted balance and, on a first transfer, the channel payload.

The recipient's inbox policy must admit the sender: `Open` admits anyone, `AllowList` up to four sender wallets, `Closed` nobody (`InboxClosed`, `SenderNotAllowed`).

The first transfer to a recipient also opens a **channel** (once per sender–recipient pair). The sender derives the channel root chain_0 from its seed and wraps it to the recipient's X-Wing viewing key; the SDK uploads this 1,169-byte channel payload to a buffer, and the `Transfer` logs it as `ChannelOpened` before `Transferred`. The proof binds the payload through ctx, so no owner signature is needed and the bytes cannot be swapped. If a usable channel is already on-chain, for example after a restore, no payload is uploaded. Each note is sealed with its own key from a SHA3 ratchet over that channel (see [Cryptography](/docs/concepts/cryptography/#channels-and-the-ratchet)).

**One approval.** With a wallet, pass `oneClick: { wallet }`. The SDK proves, plans the upload, and asks the wallet once. That one request signs a transfer of the operation's exact budget to a fresh session key generated on the device; a first transfer to a new recipient needs nothing more (1 approval, 1 transaction signed). The session key signs the channel-buffer and proof-chunk transactions and the final `Transfer`, and pays their fees and rent. The verify session's and the channel buffer's rent goes back to the wallet, their refund address, and the session key sends its leftover back and ends at 0. It holds no spending power: only a proof of knowledge of sk moves a balance.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | mint_config | | | |
| 1 | sender account | ✓ | | C ← C_new |
| 2 | recipient account | ✓ | | pending[pending_count] ← cm, pending_count += 1 |
| 3 | verify session | ✓ | | Owned by `MintConfig.verifier`, Verified for kind TRANSFER and these public values; consumed (closed) here |
| 4 | session authority | ✓ | ✓ | Must match the session's authority |
| 5 | verifier program | | | Must equal `MintConfig.verifier` |
| 6 | session refund address | ✓ | | Must equal the session's refund address; receives the session rent |
| 7 | channel buffer (optional) | ✓ | | First transfer to a recipient only: a complete pqcb buffer of kind CHANNEL holding the channel payload; logged as `ChannelOpened`, then closed |
| 8 | channel buffer refund address (optional) | ✓ | | Passed together with 7; must equal the buffer's refund address; receives the buffer rent |

Accounts 7 and 8 are passed together or not at all.

Data: `c_old [32] | c_new [32] | cm [32] | ct_aud [48] | recipient [32] | decryptable_state [68] | payload_len u16 | payload`. `decryptable_state` is the sender's new balance opening, encrypted under its seed-derived key (see [Cryptography](/docs/concepts/cryptography/#balance-opening-on-chain)). The payload is the sealed note (61 bytes: version byte 2, index n, AES-256-GCM of v ‖ r_o). No owner signature is needed: the proof of knowledge of sk is the authorisation.

## Code

{{tabs:transfer}}

The proof is verified on-chain in a verify session before the transfer runs (see [Proof system](/docs/concepts/proof-system/)); when it fits, `Transfer` rides in the same transaction as the last proof chunk. `onProgress` reports `prepare`, `prove`, `upload` (with each verifier transaction's signature), `submit` and `done`. Proving runs in a Web Worker in the browser and never leaves the device.

## On-chain vs private

| On-chain | Private |
| --- | --- |
| Sender, recipient, C_old, C_new, cm, ct_aud, the sealed note, the pending index, the sender's encrypted balance opening (68 bytes) | Amount, both balances, r, r', r_o, sk |

## Cost

{{cost:transfer}}

The first transfer to a new recipient also sends the channel-buffer upload transactions; the `Transfer` itself opens the channel.

To show one transfer's amount to someone else, the sender or the recipient can export that note's key; see [Disclose one transfer](/docs/overview/auditor-keys/#disclose-one-transfer).

## Errors

| Error | When |
| --- | --- |
| `InvalidAccount` | Sender and recipient are the same account; or the verifier program is not `MintConfig.verifier`, or the session is not owned by it; or the refund account is not the session's refund address |
| `AccountFrozen` | Either account is frozen |
| `NotApproved` | Either account is not approved (pools with `requires_approval`) |
| `ConfidentialCreditsDisabled` | The recipient disabled incoming confidential transfers |
| `EpochMismatch` | The sender's auditor channel is for an old epoch |
| `StaleCommitment` | c_old is not the sender's current C (replay, or a concurrent update) |
| `WrongRecipient` | The proof was made for a different recipient |
| `InboxClosed` | The recipient's inbox policy is Closed |
| `SenderNotAllowed` | The recipient's inbox policy is AllowList and the sender's owner wallet is not on it |
| `PendingFull` | The recipient already has 8 pending notes |
| `InvalidCommitment` | A commitment or ciphertext word is not canonical |
| `Unauthorized` | The session authority did not sign; or account 8 is not the channel buffer's refund address |
| `NotEnoughAccountKeys` | Only one of the optional accounts 7 and 8 is passed |
| `ProofInvalid` | The session is not Verified, or was verified for another kind, other public values or another authority; this includes a payload, encrypted opening or channel payload other than the one proved |

Replay, redirect and tampered-proof attempts are part of the [attack lab](/demo?scene=7).

## Next step

The recipient runs [Apply pending balance](/docs/guides/apply-pending-balance/); then [Withdraw](/docs/guides/withdraw/).
