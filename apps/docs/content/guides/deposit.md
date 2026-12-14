# Deposit

`Deposit` moves underlying tokens from the owner's token account into the pool vault. The amount is public (it is a normal token transfer), adds to the account's `pending_deposits` and to the pool's `deposits_total` (D). The next [Apply](/docs/guides/apply-pending-balance/) folds it into the hidden balance.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | owner | | ✓ | Owner of the confidential account and of the source token account |
| 1 | mint_config | ✓ | | D += amount |
| 2 | account | ✓ | | pending_deposits += amount |
| 3 | source | ✓ | | Owner's token account of the underlying mint |
| 4 | underlying mint | | | |
| 5 | vault | ✓ | | |
| 6 | token program | | | SPL Token or Token-2022 |

Data: `amount u64`.

## Code

{{tabs:deposit}}

## On-chain vs private

| On-chain | Private |
| --- | --- |
| Amount, source, account, new `pending_deposits`, D | The balance it will join |

## Cost

{{cost:deposit}}

## Errors

| Error | When |
| --- | --- |
| `Unauthorized` | Signer is not the account owner |
| `WrongMint` | Vault or underlying mint do not match the pool |
| `AccountFrozen` | The account is frozen |
| `NotApproved` | The pool requires approval and the account is not approved |
| `Overflow` | pending_deposits or D would overflow u64 |

## Next step

[Apply pending balance](/docs/guides/apply-pending-balance/).
