# How does it work?

Every confidential account stores a **commitment** C = H(b, r) to its balance b, where H is Poseidon2 and r is eight field elements (about 248 bits) of randomness known only to the owner. Every change to C comes with a **STARK proof**, built on the owner's device, that the change follows the rules.

## Basic flow

```mermaid
flowchart LR
  A["Configure<br/>K = H(sk), viewing key"] --> B["Deposit<br/>public amount into vault"]
  B --> C["Apply<br/>fold into C"]
  C --> D["Transfer<br/>C → C', note to recipient"]
  D --> E["Recipient applies<br/>notes → C"]
  C --> F["Withdraw<br/>C → C', tokens out"]
```

1. **Configure.** The wallet creates a random seed and derives a spend key sk, an X-Wing viewing key (ML-KEM-768 + X25519) and an auditor key from it. The account stores K = H(sk) and the hash of the viewing key.
2. **Deposit.** The underlying tokens move into the pool's vault. The amount is public and waits in `pending_deposits`.
3. **Apply.** The owner proves that the new commitment equals the old balance plus pending deposits and notes. Notes or deposits that arrive while the proof uploads stay pending for the next Apply.
4. **Transfer.** The recipient's inbox policy must admit the sender. The first transfer to a recipient also opens a channel: the sender derives the channel root from its seed, wraps it to the recipient's viewing key, and the `Transfer` logs it as `ChannelOpened`. The sender proves knowledge of sk, that the new balance is the old balance minus the amount and stays in range, and that the note commitment cm and the auditor ciphertext carry that same amount. The recipient's account stores cm in its next pending slot (8 slots), where it waits for the recipient's Apply. Every balance change also stores the new opening (b, r) on the account, encrypted under a key derived from the seed, so the seed alone restores the wallet.
5. **Withdraw.** The owner proves the balance covers the amount; the program releases tokens if the pool cap and rate limit allow it.

## Detailed transfer

```mermaid
sequenceDiagram
  participant S as Sender wallet
  participant P as Prover (WASM worker)
  participant V as Verifier program
  participant Prog as pqcb program
  participant R as Recipient wallet
  participant Au as Auditor
  S->>P: sk, (b, r), v, r', r_o, k_a, ctx
  P-->>S: proof, public inputs (C_old, C_new, K, cm, A, ct_aud, ctx)
  Note over S: one wallet approval funds a fresh session key with the exact budget, which signs the upload
  S->>V: create verify session, Init (proof hash, public inputs, chunk 0)
  S->>V: WriteStep per chunk, each runs the verification steps that are ready
  V->>V: all checks pass: session Verified
  S->>Prog: Transfer(C_old, C_new, cm, ct_aud, recipient, encrypted opening, sealed note, channel buffer on a first transfer), in the last chunk's transaction when it fits
  Prog->>Prog: checks: frozen, approval, epoch, C_old == C, recipient binding, inbox policy, pending < 8
  Prog->>Prog: rebuild public inputs from its own state, check the session is Verified for them
  Prog->>V: Consume (closes the session, single use)
  Prog->>Prog: sender C = C_new, store the encrypted opening, cm into the recipient's next free pending slot
  Prog-->>R: first transfer only: event ChannelOpened (channel payload)
  Prog-->>R: event Transferred (cm, pending index, sealed note)
  Prog-->>Au: event Transferred (ct_aud)
  R->>R: ratchet channel key, open note (v, r_o), check H(v, r_o) == cm
  Au->>Au: decrypt ct_aud with k_a, check it opens cm
```

No owner signature is needed for the upload or for `Transfer`: the proof of knowledge of sk is the authorisation, so the session key only pays fees and rent. The session key is generated fresh on the device for this one operation; no key is derived from an Ed25519 signature. At the end the verify session's rent goes back to the wallet (its refund address) and the session key sends its leftover back, ending at 0.

The program builds the public inputs from its own accounts (the sender's C, K and A, the mint's epoch, and a context digest of program, mint, recipient, epoch and every non-proof instruction byte: the encrypted opening, the sealed note and any channel payload), so a proof made for one recipient, one state or one set of bytes cannot be used for another.

## What the chain sees

| Data | Public | Private |
| --- | --- | --- |
| Sender and recipient accounts | ✓ | |
| Deposit and withdrawal amounts | ✓ | |
| Balances | | ✓ (only C) |
| Transfer amounts | | ✓ (only cm and ciphertexts) |
| Spend key, seed | | ✓ (never leave the device) |

See [Cryptography](/docs/concepts/cryptography/) for the primitives and [Proof system](/docs/concepts/proof-system/) for the circuits.
