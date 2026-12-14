# Transfer

`Transfer` moves a hidden amount v from the sender's balance to a pending note for the recipient. The sender's commitment changes from C_old to C_new; the recipient's pending chain gains cm = H(v, r_o).

The **transfer proof** shows:

- knowledge of sk with H(sk) = K (only the owner can spend);
- C_old = H(b, r) and C_new = H(b − v, r'), with b − v ≥ 0 and all amounts in 64-bit range;
- cm = H(v, r_o);
- ct_aud encrypts (v, r_o) under k_a, and H(k_a) = A (the auditor sees the true amount);
- the context digest binds program, mint, recipient and auditor epoch.

Before the first transfer to a recipient, the SDK opens a **channel**: an ML-KEM-768 + X25519 encapsulation to the recipient's viewing key (`OpenChannel`, one per counterparty). Each later note is sealed with the next key of a SHA3 ratchet over that channel.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | mint_config | | | |
| 1 | sender account | ✓ | | C ← C_new |
| 2 | recipient account | ✓ | | P ← keccak(P ‖ cm), pending_count += 1 |
| 3 | proof buffer | ✓ | | Kind TRANSFER |
| 4 | payer | ✓ | | Receives the buffer rent |
| 5 | instructions sysvar | | | |

Data: `c_old [32] | c_new [32] | cm [32] | ct_aud [48] | recipient [32] | payload_len u16 | payload`. The payload is the sealed note (60 bytes). No owner signature is needed: the proof of knowledge of sk is the authorisation.

## Code

{{tabs:transfer}}

`onProgress` reports `prove`, `attest`, `upload` (with each chunk's signature), `submit` and `done`. Proving runs in a Web Worker in the browser and never leaves the device.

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
| `InvalidAccount` | Sender and recipient are the same account |
| `AccountFrozen` | Either account is frozen |
| `NotApproved` | Either account is not approved (pools with `requires_approval`) |
| `ConfidentialCreditsDisabled` | The recipient disabled incoming confidential transfers |
| `EpochMismatch` | The sender's auditor channel is for an old epoch |
| `StaleCommitment` | c_old is not the sender's current C (replay, or a concurrent update) |
| `WrongRecipient` | The proof was made for a different recipient |
| `PendingFull` | The recipient already has 8 pending notes |
| `InvalidCommitment` | A commitment or ciphertext word is not canonical |
| `BufferIncomplete` | The proof buffer is not fully written |
| `ProofInvalid` | The attestation does not match the proof and public inputs |

Replay, redirect and tampered-proof attempts are part of the [attack lab](/demo?scene=7).

## Next step

The recipient runs [Apply pending balance](/docs/guides/apply-pending-balance/); then [Withdraw](/docs/guides/withdraw/).
