# Create a mint

`InitializeMint` creates a pool (a `MintConfig` account) for an existing SPL or Token-2022 mint. The pool holds the underlying tokens in a vault and records the auditor, the verifier program, the freeze authority and the withdrawal rate limit.

## Accounts

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | payer | ✓ | ✓ | Pays rent for the MintConfig |
| 1 | authority | | ✓ | Can call UpdateMint and ApproveAccount |
| 2 | mint_config | ✓ | | PDA `["mint", underlying_mint]` |
| 3 | underlying_mint | | | SPL Token or Token-2022 mint |
| 4 | vault | | | Token account owned by PDA `["vault", mint_config]` |
| 5 | system program | | | |

Data: `rate_limit_bps u16 | auditor_epoch u32 | auditor_key_hash [32] | freeze_authority [32] | verifier [32] | vk_hash [3][32] | requires_approval u8`.

## Code

{{tabs:create-mint}}

The TypeScript client creates the vault's associated token account if it does not exist, then sends `InitializeMint` with `verifier` set to the client's `verifierProgram`. `UpdateMint` cannot change the verifier later.

## On-chain vs private

| On-chain | Private |
| --- | --- |
| Underlying mint, vault, rate limit, auditor epoch and key hash, freeze authority, verifier program id, circuit identifiers, `deposits_total` and `withdrawals_total` (start at 0) | The auditor's secret key and its key shares |

## Cost

{{cost:create-mint}}

## Errors

| Error | When |
| --- | --- |
| `InvalidAccount` | mint_config is not the expected PDA; the vault is not a token account of the underlying mint owned by the vault authority PDA; or the underlying mint is not owned by SPL Token or Token-2022 |
| `InvalidInstruction` | Malformed data (for example `rate_limit_bps` above 10,000) |

## Next step

[Create an account](/docs/guides/create-account/).
