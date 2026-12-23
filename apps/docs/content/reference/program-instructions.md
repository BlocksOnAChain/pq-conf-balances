# Program instructions

Instruction data is a 1-byte tag followed by little-endian fields. Account lists use (s) for signer and (w) for writable. The source of truth is the doc comment at the top of each `programs/pqcb/src/instructions/*.rs` file; builders are in `sdk/src/instructions.ts` and `clients/rust/src/lib.rs`.

| Tag | Instruction | Data | Accounts |
| --- | --- | --- | --- |
| 0 | InitializeMint | rate_limit_bps u16 · auditor_epoch u32 · auditor_key_hash [32] · freeze_authority [32] · verifier [32] · vk_hash [3][32] · requires_approval u8 | payer (s,w) · authority (s) · mint_config PDA (w) · underlying mint · vault · system program |
| 1 | UpdateMint | auditor_epoch u32 · auditor_key_hash [32] · rate_limit_bps u16 | authority (s) · mint_config (w) |
| 2 | ConfigureAccount | K [32] | payer (s,w) · owner (s) · mint_config · account PDA (w) · key buffer (w) · system program; the payer must be the buffer's refund address |
| 3 | OpenChannel | - | owner of `from` (s) · from account · to account · buffer (w) · buffer refund address (w) |
| 4 | OpenAuditorChannel | A [32] · epoch u32 | owner (s) · mint_config · account (w) · buffer (w) · buffer refund address (w) |
| 5 | ApproveAccount | - | authority (s) · mint_config · account (w) |
| 6 | CloseAccount | - | owner (s) · account (w) · rent destination (w) |
| 7 | Deposit | amount u64 | owner (s) · mint_config (w) · account (w) · source (w) · underlying mint · vault (w) · token program |
| 8 | ApplyPendingBalance | c_old [32] · c_new [32] · n u8 · deposit u64 · decryptable_state [68] (the n note commitments are read from the account's pending slots) | mint_config · account (w) · verify session (w) · session authority (s,w) · verifier program · session refund address (w) |
| 9 | Transfer | c_old [32] · c_new [32] · cm [32] · ct_aud [48] · recipient [32] · decryptable_state [68] · payload_len u16 · payload | mint_config · sender (w) · recipient (w) · verify session (w) · session authority (s,w) · verifier program · session refund address (w) · optional: channel buffer (w) · its refund address (w) (opens the sender → recipient channel, D-081) |
| 10 | Withdraw | c_old [32] · c_new [32] · amount u64 · decryptable_state [68] | mint_config (w) · account (w) · verify session (w) · session authority (s,w) · verifier program · vault (w) · vault authority · destination (w) · underlying mint · token program · session refund address (w) |
| 11 | EnableConfidentialCredits | - | owner (s) · account (w) |
| 12 | DisableConfidentialCredits | - | owner (s) · account (w) |
| 13 | InitProofBuffer | kind u8 · expected_len u32 · refund [32] | payer (s) · buffer (w) |
| 14 | WriteProofChunk | offset u32 · bytes | payer (s) · buffer (w) |
| 15 | CloseProofBuffer | - | payer or refund (s) · buffer (w) · refund (w) |
| 16 | Freeze | - | freeze authority (s) · mint_config · account (w) |
| 17 | Thaw | - | freeze authority (s) · mint_config · account (w) |
| 18 | SetInboxPolicy | policy u8 (0 Open · 1 AllowList · 2 Closed) · count u8 · count × owner [32] (at most 4; 0 unless AllowList) | owner (s) · account (w) |

Apply, Transfer and Withdraw bind every non-proof byte through the proof's ctx (D-078): `ctx = keccak("pqcb/ctx/v2" ‖ program ‖ mint ‖ kind ‖ bound ‖ epoch ‖ aux)` reduced to 8 BabyBear words, with `aux = keccak("pqcb/ctx-aux/v2" ‖ len ‖ decryptable_state ‖ len ‖ payload ‖ len ‖ channel)`. A swapped payload, state or channel buffer fails with ProofInvalid.

## PDAs

| Account | Seeds |
| --- | --- |
| MintConfig | `["mint", underlying_mint]` |
| Vault authority | `["vault", mint_config]` |
| ConfidentialAccount | `["acct", mint_config, owner]` |

## Proof buffers

Buffers are ordinary accounts created by the client (`SystemProgram.createAccount`, owner = pqcb, space = 81 + length) because an account created by CPI is limited to 10 KiB. ConfigureAccount, OpenChannel and OpenAuditorChannel use them (kinds 3 viewing keys and 4 channel payload). InitProofBuffer records a **refund address** (the funding wallet; it must not be the buffer itself). Only the payer can write; the payer or the refund address can close, and the lamports always go to the refund address. The instruction that consumes a buffer closes it and sends its rent to that address (DECISIONS D-050). Proofs do not go into pqcb buffers: they go into verify sessions (below).

## Verify sessions (on-chain verification)

ApplyPendingBalance, Transfer and Withdraw consume a **verify session** of the streaming verifier program (`bench/verifier-cu/streaming`). The client creates the session account (owner = verifier) and fills it with the verifier's own instructions, documented at the top of `bench/verifier-cu/streaming/src/processor.rs`:

| Tag | Verifier instruction | Data | Accounts |
| --- | --- | --- | --- |
| 0 | Init | refund [32] · kind u8 · chunk layout (chunk_size, first_len, short_idx) · proof_len u32 · proof_hash [32] · section table (nb, nr, qpf, table) · n_pubs u16 · pubs · chunk 0 bytes | authority (s) · session (w) |
| 1 | WriteStep | offset u32 · max_units u8 · cu_budget u32 · chunk bytes | authority (s) · session (w) |
| 2 | Close | - | authority or refund (s) · session (w) · refund (w) |
| 3 | Consume | kind u8 · n_pubs u16 · pubs | authority (s) · session (w) · refund (w) |
| 4 | InitTail | as Init, with tail_len u32 after short_idx (D-071) | authority (s) · session (w) |

`InitTail` (Stage 3b) declares a tail chunk `[proof_len − tail_len, proof_len)` at the last chunk index, besides the one short chunk. The client lands it with a `WriteStep` in Init's transaction, so the verification units that need the proof's last section can start there. It requires `tail_len > 0`, at least one body chunk, and a short chunk that is not the tail; plain `Init` is unchanged. The SDK sends `InitTail` only when the plan needs fewer transactions with it.

The pqcb instruction builds the public values from its own state, requires the verifier program to equal `MintConfig.verifier` and the session to be owned by it, Verified, of the instruction's kind, with exactly those public values and the signing authority, and the passed refund account to equal the session's refund address, then CPIs `Consume`, which closes the session and sends its rent to the refund address.

The refund address (DECISIONS D-050) is fixed at Init and must not be the session itself. It is the wallet that funded the operation. It may only `Close`: WriteStep and Consume still need the authority. Whoever signs a Close or Consume, the lamports go only to the refund address (otherwise `WrongRefund`, 0x560a). So a one-click session key that is lost when the page closes never strands the rent: the wallet closes the session itself (`recoverAbandoned` in the SDK, `pqcb recover` in the CLI). Verification: on-chain Plonky3 verifier (split across transactions).
