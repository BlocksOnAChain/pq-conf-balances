# Apply pending balance

`ApplyPendingBalance` folds the oldest n pending notes (up to 8) and an amount of the pending deposits into the account's balance commitment, with an **apply proof**.

Incoming transfers do not touch the recipient's C. The account has 8 fixed **pending slots**. Each incoming transfer stores its note commitment cm in the next free slot, in arrival order. At most 8 notes can be pending; a ninth incoming transfer fails with `PendingFull` until the owner applies.

Apply always consumes a prefix: the first n slots, `pending[0..n]`. The instruction does not carry the commitments. The program reads them from the account and uses them, with zeros in the unused slots, as the proof's public inputs. After the proof checks out it removes those n notes, moves the remaining notes to the front, and subtracts the applied deposit amount from `pending_deposits`.

So a proof stays valid while it uploads. A transfer that lands during the upload takes the next slot after the proved notes and counts toward the 8-slot limit until this Apply lands; a deposit that lands then adds to `pending_deposits`. Both stay pending for the next Apply. Only the balance commitment C must not change in between (one spend per account in flight).

The SDK proves against the state it reads when you call `applyPending`: all stored notes and the whole `pending_deposits`. Pass `max` to apply at most that many notes (the oldest first); the deposit total is still applied in full.

**Guarantees.** No entry is applied twice: applied entries are removed, and a replayed Apply fails with `StaleCommitment` because C has changed. No entry is skipped or reordered: a proof covers the oldest pending notes in arrival order, and any other selection or order does not match the public inputs the program builds, so the verified session is rejected (`ProofInvalid`).

With a wallet, pass `oneClick: { wallet }` to `applyPending`: the wallet approves once, and a per-operation session key uploads the proof and sends the instruction (see [Integration guide](/docs/integrate/integration-guide/)).

The proof shows: knowledge of sk with H(sk) = K; C_old = H(b, r); each note the owner can open satisfies H(v_i, r_i) = cm_i (notes it cannot open are skipped and not credited; a skipped note is still removed from its slot); and C_new = H(b + Σv_i + deposits, r') with no overflow.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | mint_config | | | |
| 1 | account | ✓ | | |
| 2 | verify session | ✓ | | Owned by `MintConfig.verifier`, Verified for kind APPLY and these public values; consumed (closed) here |
| 3 | session authority | ✓ | ✓ | Must match the session's authority |
| 4 | verifier program | | | Must equal `MintConfig.verifier` |
| 5 | session refund address | ✓ | | Must equal the session's refund address; receives the session rent |

Data: `c_old [32] | c_new [32] | n u8 | deposit u64 | decryptable_state [68]`. `decryptable_state` is the new balance opening, encrypted under the seed-derived key (see [Cryptography](/docs/concepts/cryptography/#balance-opening-on-chain)). n is the number of stored notes to apply, from the front; deposit is the amount of `pending_deposits` to fold in. The program requires n ≤ `pending_count` and deposit ≤ `pending_deposits`.

The proof is verified on-chain in the verify session first; see [Proof system](/docs/concepts/proof-system/).

## Code

{{tabs:apply}}

## On-chain vs private

| On-chain | Private |
| --- | --- |
| C_old, C_new, the applied cm values (already stored on the account), n, the deposit amount folded in, the encrypted balance opening (68 bytes) | The balance, the note amounts and randomness, sk |

## Cost

{{cost:apply}}

## Errors

| Error | When |
| --- | --- |
| `AccountFrozen` | The account is frozen |
| `StaleCommitment` | c_old is not the current C (another update landed first) |
| `PendingMismatch` | n is larger than `pending_count`, or deposit is larger than `pending_deposits` |
| `InvalidInstruction` | The instruction data is too short |
| `InvalidCommitment` | c_new is not a canonical field element |
| `InvalidAccount` | The verifier program is not `MintConfig.verifier`, or the session is not owned by it; or the refund account is not the session's refund address |
| `Unauthorized` | The session authority did not sign |
| `ProofInvalid` | The session is not Verified, or was verified for another kind, other public values (for example, other pending notes or another order) or another authority |

## Next step

[Transfer](/docs/guides/transfer/).
