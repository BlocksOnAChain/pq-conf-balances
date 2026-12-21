# Program instructions

Instruction data is a 1-byte tag followed by little-endian fields. Account lists use (s) for signer and (w) for writable. The source of truth is the doc comment at the top of each `programs/pqcb/src/instructions/*.rs` file; builders are in `sdk/src/instructions.ts` and `clients/rust/src/lib.rs`.

| Tag | Instruction | Data | Accounts |
| --- | --- | --- | --- |
| 0 | InitializeMint | rate_limit_bps u16 · auditor_epoch u32 · auditor_key_hash [32] · freeze_authority [32] · verifier [32] · vk_hash [3][32] · requires_approval u8 | payer (s,w) · authority (s) · mint_config PDA (w) · underlying mint · vault · system program |
| 1 | UpdateMint | auditor_epoch u32 · auditor_key_hash [32] · rate_limit_bps u16 | authority (s) · mint_config (w) |
| 2 | ConfigureAccount | K [32] | payer (s,w) · owner (s) · mint_config · account PDA (w) · key buffer (w) · system program |
| 3 | OpenChannel | - | owner of `from` (s) · from account · to account · buffer (w) · payer (w) |
| 4 | OpenAuditorChannel | A [32] · epoch u32 | owner (s) · mint_config · account (w) · buffer (w) · payer (w) |
| 5 | ApproveAccount | - | authority (s) · mint_config · account (w) |
| 6 | CloseAccount | - | owner (s) · account (w) · rent destination (w) |
| 7 | Deposit | amount u64 | owner (s) · mint_config (w) · account (w) · source (w) · underlying mint · vault (w) · token program |
| 8 | ApplyPendingBalance | c_old [32] · c_new [32] · which pending entries the proof covers (note commitments are read from the account) | mint_config · account (w) · verify session (w) · session authority (s,w) · verifier program |
| 9 | Transfer | c_old [32] · c_new [32] · cm [32] · ct_aud [48] · recipient [32] · payload_len u16 · payload | mint_config · sender (w) · recipient (w) · verify session (w) · session authority (s,w) · verifier program |
| 10 | Withdraw | c_old [32] · c_new [32] · amount u64 | mint_config (w) · account (w) · verify session (w) · session authority (s,w) · verifier program · vault (w) · vault authority · destination (w) · underlying mint · token program |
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

Buffers are ordinary accounts created by the client (`SystemProgram.createAccount`, owner = pqcb, space = 49 + length) because an account created by CPI is limited to 10 KiB. ConfigureAccount, OpenChannel and OpenAuditorChannel use them (kinds 3 viewing keys and 4 channel payload). The instruction that consumes a buffer closes it and refunds the payer recorded in its header. Proofs do not go into pqcb buffers: they go into verify sessions (below).

## Verify sessions (on-chain verification)

ApplyPendingBalance, Transfer and Withdraw consume a **verify session** of the streaming verifier program (`bench/verifier-cu/streaming`). The client creates the session account (owner = verifier) and fills it with the verifier's own instructions, documented at the top of `bench/verifier-cu/streaming/src/processor.rs`:

| Tag | Verifier instruction | Data | Accounts |
| --- | --- | --- | --- |
| 0 | Init | kind u8 · chunk layout (chunk_size, first_len, short_idx) · proof_len u32 · proof_hash [32] · section table (nb, nr, qpf, table) · n_pubs u16 · pubs · chunk 0 bytes | authority (s) · session (w) |
| 1 | WriteStep | offset u32 · max_units u8 · cu_budget u32 · chunk bytes | authority (s) · session (w) |
| 2 | Close | - | authority (s,w) · session (w) |
| 3 | Consume | kind u8 · n_pubs u16 · pubs | authority (s,w) · session (w) |

The pqcb instruction builds the public values from its own state, requires the verifier program to equal `MintConfig.verifier` and the session to be owned by it, Verified, of the instruction's kind, with exactly those public values and the signing authority, then CPIs `Consume`, which closes the session and returns its rent to the authority. Verification: on-chain Plonky3 verifier (split across transactions).
