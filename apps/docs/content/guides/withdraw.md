# Withdraw

`Withdraw` releases v underlying tokens from the vault to a token account and replaces C with C_new = H(b − v, r'). The amount is public. The **withdraw proof** shows knowledge of sk, C_old = H(b, r), b − v ≥ 0, and binds the destination token account.

Two limits are checked **before** the proof is examined, so they hold even against a forged proof:

1. **Pool cap:** W + v ≤ D, where D and W are the pool's public deposit and withdrawal totals. Fails with `CapExceeded`.
2. **Rate limit:** withdrawals in the current one-hour window may not exceed `rate_limit_bps` of the pool (D − W). Fails with `RateLimited`.

With a wallet, pass `oneClick: { wallet }` to `withdraw`: one approval, and a per-operation session key uploads the proof and sends `Withdraw`. If the page closes mid-upload, the wallet takes the verify-session rent back with `recoverAbandoned` (`pqcb recover`); step 9 of `/demo` shows it.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | mint_config | ✓ | | W += v; rate-limit window |
| 1 | account | ✓ | | C ← C_new |
| 2 | verify session | ✓ | | Owned by `MintConfig.verifier`, Verified for kind WITHDRAW and these public values; consumed (closed) here |
| 3 | session authority | ✓ | ✓ | Must match the session's authority |
| 4 | verifier program | | | Must equal `MintConfig.verifier` |
| 5 | vault | ✓ | | |
| 6 | vault authority | | | PDA `["vault", mint_config]` |
| 7 | destination | ✓ | | Token account bound in the proof |
| 8 | underlying mint | | | |
| 9 | token program | | | |
| 10 | session refund address | ✓ | | Must equal the session's refund address; receives the session rent |

Data: `c_old [32] | c_new [32] | amount u64 | decryptable_state [68]`. `decryptable_state` is the new balance opening, encrypted under the seed-derived key (see [Cryptography](/docs/concepts/cryptography/#balance-opening-on-chain)).

## Code

{{tabs:withdraw}}

## On-chain vs private

| On-chain | Private |
| --- | --- |
| Amount, destination, C_old, C_new, new W, the encrypted balance opening (68 bytes) | Remaining balance, r, r', sk |

## Cost

{{cost:withdraw}}

## Errors

| Error | When |
| --- | --- |
| `WrongMint` | Vault or underlying mint do not match the pool |
| `InvalidAccount` | Wrong vault authority; the verifier program is not `MintConfig.verifier`, or the session is not owned by it; or the refund account is not the session's refund address |
| `AccountFrozen` | The account is frozen |
| `StaleCommitment` | c_old is not the current C |
| `CapExceeded` | W + v > D |
| `RateLimited` | More than the hourly share of the pool |
| `InvalidCommitment` | c_new is not canonical |
| `Unauthorized` | The session authority did not sign |
| `ProofInvalid` | The session is not Verified, or was verified for another kind, other public values or another authority |

## Next step

[Close an account](/docs/guides/close-account/).
