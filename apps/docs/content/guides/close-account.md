# Close an account

`CloseAccount` deletes a confidential account and returns its rent. It is allowed only when the balance commitment equals the public commitment to zero, H(0, 0), and nothing is pending. This reveals only that the balance is zero (Token-2022's EmptyAccount + close).

To get there, apply any pending notes and deposits, then withdraw the whole balance with r' = 0 so that C_new = H(0, 0). If the balance is already 0 but C has random r, withdraw 0 with r' = 0. The SDK's `closeAccount` and `pqcb account close` do both steps.

The withdrawal is subject to the pool cap and rate limit like any other: emptying a large balance may need several hours, or a transfer to another account first.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | owner | | ✓ | |
| 1 | account | ✓ | | Must hold C = H(0, 0), no pending notes, no pending deposits |
| 2 | destination | ✓ | | Receives the rent lamports |

## Code

{{tabs:close-account}}

## On-chain vs private

| On-chain | Private |
| --- | --- |
| That the balance was zero; the closing withdrawal's amount | Nothing else is revealed |

## Cost

{{cost:close-account}}

## Errors

| Error | When |
| --- | --- |
| `Unauthorized` | Signer is not the owner |
| `NotEmpty` | C ≠ H(0, 0), or notes or deposits are pending |

## Next step

[Integration guide](/docs/integrate/integration-guide/).
