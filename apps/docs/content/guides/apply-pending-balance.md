# Apply pending balance

`ApplyPendingBalance` folds everything pending (up to 8 incoming notes plus the pending deposit total) into the account's balance commitment, with an **apply proof**.

Incoming transfers do not touch the recipient's C. The program appends each note commitment cm to a Keccak chain P = keccak(P ‖ cm) on the recipient's account. Apply supplies all pending cm values; the program recomputes the chain and requires it to equal the stored P, then resets it. At most 8 notes can be pending; a ninth incoming transfer fails with `PendingFull` until the owner applies.

The proof shows: knowledge of sk with H(sk) = K; C_old = H(b, r); each note the owner can open satisfies H(v_i, r_i) = cm_i (notes it cannot open are skipped and not credited); and C_new = H(b + Σv_i + deposits, r') with no overflow.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | mint_config | | | |
| 1 | account | ✓ | | |
| 2 | proof buffer | ✓ | | Kind APPLY; closed, rent back to its payer |
| 3 | payer | ✓ | | Receives the buffer rent |
| 4 | instructions sysvar | | | For the attestation check |

Data: `c_old [32] | c_new [32] | n u8 | cm_1..cm_n [n × 32]`.

> [!FALLBACK]
> In the demo (localnet and devnet) the instruction must follow an Ed25519 instruction carrying the attestor's signature (Verification: off-chain attestation, demo only).

## Code

{{tabs:apply}}

## On-chain vs private

| On-chain | Private |
| --- | --- |
| C_old, C_new, the pending cm values, the deposit total folded in | The balance, the note amounts and randomness, sk |

## Cost

{{cost:apply}}

## Errors

| Error | When |
| --- | --- |
| `AccountFrozen` | The account is frozen |
| `StaleCommitment` | c_old is not the current C (another update landed first) |
| `InvalidInstruction` | n does not equal the pending count, or n > 8 |
| `InvalidCommitment` | The cm list does not reproduce P, or a value is not canonical |
| `BufferIncomplete` | The proof buffer is not fully written |
| `ProofInvalid` | The attestation does not match the proof and public inputs |

## Next step

[Transfer](/docs/guides/transfer/).
