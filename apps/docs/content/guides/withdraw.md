# Withdraw

`Withdraw` releases v underlying tokens from the vault to a token account and replaces C with C_new = H(b − v, r'). The amount is public. The **withdraw proof** shows knowledge of sk, C_old = H(b, r), b − v ≥ 0, and binds the destination token account.

Two limits are checked **before** the proof is examined, so they hold even against a forged proof:

1. **Pool cap:** W + v ≤ D, where D and W are the pool's public deposit and withdrawal totals. Fails with `CapExceeded`.
2. **Rate limit:** withdrawals in the current one-hour window may not exceed `rate_limit_bps` of the pool (D − W). Fails with `RateLimited`.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | mint_config | ✓ | | W += v; rate-limit window |
| 1 | account | ✓ | | C ← C_new |
| 2 | proof buffer | ✓ | | Kind WITHDRAW |
| 3 | payer | ✓ | | Receives the buffer rent |
| 4 | instructions sysvar | | | |
| 5 | vault | ✓ | | |
| 6 | vault authority | | | PDA `["vault", mint_config]` |
| 7 | destination | ✓ | | Token account bound in the proof |
| 8 | underlying mint | | | |
| 9 | token program | | | |

Data: `c_old [32] | c_new [32] | amount u64`.

## Code

{{tabs:withdraw}}

## On-chain vs private

| On-chain | Private |
| --- | --- |
| Amount, destination, C_old, C_new, new W | Remaining balance, r, r', sk |

## Cost

{{cost:withdraw}}

## Errors

| Error | When |
| --- | --- |
| `WrongMint` | Vault or underlying mint do not match the pool |
| `InvalidAccount` | Wrong vault authority |
| `AccountFrozen` | The account is frozen |
| `StaleCommitment` | c_old is not the current C |
| `CapExceeded` | W + v > D |
| `RateLimited` | More than the hourly share of the pool |
| `InvalidCommitment` | c_new is not canonical |
| `BufferIncomplete` / `ProofInvalid` | Proof buffer incomplete, or attestation mismatch |

## Next step

[Close an account](/docs/guides/close-account/).
