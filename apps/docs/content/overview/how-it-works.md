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

1. **Configure.** The wallet creates a random seed and derives a spend key sk, an X-Wing (ML-KEM-768 + X25519) viewing key and an auditor key from it. The account stores K = H(sk) and the hash of the viewing key.
2. **Deposit.** The underlying tokens move into the pool's vault. The amount is public and waits in `pending_deposits`.
3. **Apply.** The owner proves that the new commitment equals the old balance plus the pending deposits and notes the proof was made for. Anything that arrives while the proof uploads stays pending for the next Apply.
4. **Transfer.** The sender proves knowledge of sk, that the new balance is the old balance minus the amount and stays in range, and that the note commitment cm and the auditor ciphertext carry that same amount. The recipient's account stores cm in its next free pending slot.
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
  Note over S: one wallet approval funds a fresh session key, which signs the upload
  S->>V: create verify session, Init (proof hash, public inputs, chunk 0)
  S->>V: WriteStep per chunk, each runs the verification steps that are ready
  V->>V: all checks pass: session Verified
  S->>Prog: Transfer(C_old, C_new, cm, ct_aud, recipient, sealed note), in the last chunk's transaction when it fits
  Prog->>Prog: checks: frozen, approval, epoch, C_old == C, recipient binding, pending < 8
  Prog->>Prog: rebuild public inputs from its own state, check the session is Verified for them
  Prog->>V: Consume (closes the session, single use)
  Prog->>Prog: store cm in the recipient's next free pending slot
  Prog-->>R: event Transferred (cm, pending index, sealed note)
  Prog-->>Au: event Transferred (ct_aud)
  R->>R: ratchet channel key, open note (v, r_o), check H(v, r_o) == cm
  Au->>Au: decrypt ct_aud with k_a, check it opens cm
```

No owner signature is needed for the upload or for `Transfer`: the proof of knowledge of sk is the authorisation, so the session key only pays fees and rent. The session key is generated fresh on the device; no key is derived from an Ed25519 signature.

The program builds the public inputs from its own accounts (the sender's C, K and A, the mint's epoch, and a context digest of program, mint, recipient and epoch), so a proof made for one recipient or one state cannot be used for another.

## What the chain sees

| Data | Public | Private |
| --- | --- | --- |
| Sender and recipient accounts | ✓ | |
| Deposit and withdrawal amounts | ✓ | |
| Balances | | ✓ (only C) |
| Transfer amounts | | ✓ (only cm and ciphertexts) |
| Spend key, seed | | ✓ (never leave the device) |

See [Cryptography](/docs/concepts/cryptography/) for the primitives and [Proof system](/docs/concepts/proof-system/) for the circuits.
