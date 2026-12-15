# Program instructions

Instruction data is a 1-byte tag followed by little-endian fields. Account lists use (s) for signer and (w) for writable. The source of truth is the doc comment at the top of each `programs/pqcb/src/instructions/*.rs` file; builders are in `sdk/src/instructions.ts` and `clients/rust/src/lib.rs`.

| Tag | Instruction | Data | Accounts |
| --- | --- | --- | --- |
| 0 | InitializeMint | rate_limit_bps u16 · auditor_epoch u32 · auditor_key_hash [32] · freeze_authority [32] · attestor [32] · vk_hash [3][32] · requires_approval u8 | payer (s,w) · authority (s) · mint_config PDA (w) · underlying mint · vault · system program |
| 1 | UpdateMint | auditor_epoch u32 · auditor_key_hash [32] · rate_limit_bps u16 | authority (s) · mint_config (w) |
| 2 | ConfigureAccount | K [32] | payer (s,w) · owner (s) · mint_config · account PDA (w) · key buffer (w) · system program |
| 3 | OpenChannel | - | owner of `from` (s) · from account · to account · buffer (w) · payer (w) |
| 4 | OpenAuditorChannel | A [32] · epoch u32 | owner (s) · mint_config · account (w) · buffer (w) · payer (w) |
| 5 | ApproveAccount | - | authority (s) · mint_config · account (w) |
| 6 | CloseAccount | - | owner (s) · account (w) · rent destination (w) |
| 7 | Deposit | amount u64 | owner (s) · mint_config (w) · account (w) · source (w) · underlying mint · vault (w) · token program |
| 8 | ApplyPendingBalance | c_old [32] · c_new [32] · n u8 · cm × n [32] | mint_config · account (w) · proof buffer (w) · payer (w) · instructions sysvar |
| 9 | Transfer | c_old [32] · c_new [32] · cm [32] · ct_aud [48] · recipient [32] · payload_len u16 · payload | mint_config · sender (w) · recipient (w) · proof buffer (w) · payer (w) · instructions sysvar |
| 10 | Withdraw | c_old [32] · c_new [32] · amount u64 | mint_config (w) · account (w) · proof buffer (w) · payer (w) · instructions sysvar · vault (w) · vault authority · destination (w) · underlying mint · token program |
| 11 | EnableConfidentialCredits | - | owner (s) · account (w) |
| 12 | DisableConfidentialCredits | - | owner (s) · account (w) |
| 13 | InitProofBuffer | kind u8 · expected_len u32 | payer (s) · buffer (w) |
| 14 | WriteProofChunk | offset u32 · bytes | payer (s) · buffer (w) |
| 15 | CloseProofBuffer | - | payer (s,w) · buffer (w) |
| 16 | Freeze | - | freeze authority (s) · mint_config · account (w) |
| 17 | Thaw | - | freeze authority (s) · mint_config · account (w) |

## PDAs

| Account | Seeds |
| --- | --- |
| MintConfig | `["mint", underlying_mint]` |
| Vault authority | `["vault", mint_config]` |
| ConfidentialAccount | `["acct", mint_config, owner]` |

## Proof buffers

Buffers are ordinary accounts created by the client (`SystemProgram.createAccount`, owner = pqcb, space = 49 + length) because an account created by CPI is limited to 10 KiB. Kinds: 0 transfer, 1 apply, 2 withdraw, 3 viewing keys, 4 channel payload. The instruction that consumes a buffer closes it and refunds the payer recorded in its header.

## Attestation (localnet fallback)

ApplyPendingBalance, Transfer and Withdraw must be preceded, in the same transaction, by an Ed25519 precompile instruction from the pool's `attestor` key over `keccak("pqcb/attest/v1" ‖ program ‖ kind ‖ keccak(proof) ‖ public inputs)`. Verification: off-chain attestation (demo only).
