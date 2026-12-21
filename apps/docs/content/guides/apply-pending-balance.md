# Apply pending balance

`ApplyPendingBalance` folds pending incoming notes (up to 8) and pending deposits into the account's balance commitment, with an **apply proof**.

Incoming transfers do not touch the recipient's C. The account stores each pending note commitment cm in its own slot, in arrival order, and keeps a public total of pending deposits. At most 8 notes can be pending; a ninth incoming transfer fails with `PendingFull` until the owner applies.

An Apply proof is made for the pending entries that exist when the owner starts it, and applies exactly those:

- The program builds the proof's public inputs from the stored slots and from the deposit amount in the instruction, which must not exceed the stored pending deposits. It never takes note commitments from the instruction, so only notes written by a verified `Transfer` can be applied.
- When the Apply lands, the program removes exactly the notes the proof covered and subtracts exactly that deposit amount from the pending deposits.
- Transfers and deposits that arrive while the proof is uploading (an upload is many transactions) stay pending for the next Apply. They count toward the cap of 8 until this Apply lands.

**Guarantees.** No entry is applied twice: applied entries are removed, and a replayed Apply fails because C has changed. No entry is skipped or reordered: a proof covers the oldest pending notes in arrival order, and any other selection or order does not match the public inputs the program builds, so the verified session is rejected.

The proof shows: knowledge of sk with H(sk) = K; C_old = H(b, r); each note the owner can open satisfies H(v_i, r_i) = cm_i (notes it cannot open are skipped and not credited); and C_new = H(b + Σv_i + deposit, r') with no overflow, where deposit is the amount in the instruction.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | mint_config | | | |
| 1 | account | ✓ | | |
| 2 | verify session | ✓ | | Owned by `MintConfig.verifier`, Verified for kind APPLY and these public values; consumed (closed) here |
| 3 | session authority | ✓ | ✓ | Must match the session's authority; receives the session rent |
| 4 | verifier program | | | Must equal `MintConfig.verifier` |

Data: `c_old [32] | c_new [32]`, how many pending notes the proof covers (the oldest ones), and the deposit amount it folds in. The note commitments themselves are read from the account, not from the instruction.

The proof is verified on-chain in the verify session first (Verification: on-chain Plonky3 verifier (split across transactions)); see [Proof system](/docs/concepts/proof-system/).

## Code

{{tabs:apply}}

## On-chain vs private

| On-chain | Private |
| --- | --- |
| C_old, C_new, the applied cm values, the deposit amount folded in, what stays pending | The balance, the note amounts and randomness, sk |

## Cost

{{cost:apply}}

## Errors

| Error | When |
| --- | --- |
| `AccountFrozen` | The account is frozen |
| `StaleCommitment` | c_old is not the current C (another update landed first) |
| Pending check (rejected) | The instruction claims more notes, or a larger deposit, than is pending |
| `InvalidCommitment` | c_new is not canonical |
| `InvalidAccount` | The verifier program is not `MintConfig.verifier`, or the session is not owned by it |
| `Unauthorized` | The session authority did not sign |
| `ProofInvalid` | The session is not Verified, or was verified for another kind, other public values (for example, other pending notes or another order) or another authority |

## Next step

[Transfer](/docs/guides/transfer/).
