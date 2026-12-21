# Accounts

Layouts are in `programs/pqcb/src/state.rs`; the SDK decoders are `decodeMintConfig` and `decodeConfidentialAccount` in `sdk/src/accounts.ts`. Every account starts with an 8-byte discriminator.

## MintConfig (`"pqcbMINT"`)

| Field | Type | Meaning |
| --- | --- | --- |
| version | u8 | Layout version |
| underlying_mint | Pubkey | The wrapped SPL / Token-2022 mint |
| vault | Pubkey | Token account holding deposits |
| deposits_total (D) | u64 | Sum of all deposits |
| withdrawals_total (W) | u64 | Sum of all withdrawals; W ≤ D always |
| rate_limit_bps | u16 | Hourly withdrawal limit as a share of D − W |
| window_start | i64 | Start of the current rate-limit window (unix seconds) |
| withdrawn_in_window | u64 | Withdrawn so far in the window |
| auditor_epoch | u32 | Current auditor epoch |
| auditor_key_hash | [u8; 32] | Hash of the auditor's public key for this epoch |
| freeze_authority | Pubkey | Can freeze and thaw accounts |
| vk_hash | [[u8; 32]; 3] | Identifiers of the transfer, apply and withdraw circuits and parameters |
| requires_approval | u8 | New accounts need ApproveAccount |
| bump | u8 | |
| authority | Pubkey | Can UpdateMint and ApproveAccount |
| verifier | Pubkey | Program id of the streaming verifier whose Verified sessions the pool accepts; set at InitializeMint |
| vault_bump | u8 | |
| decimals | u8 | Of the underlying mint |

## ConfidentialAccount

The exact field order, sizes and discriminator are in `state.rs`.

| Field | Type | Meaning |
| --- | --- | --- |
| mint | Pubkey | MintConfig |
| owner | Pubkey | |
| c | [u8; 32] | Balance commitment C = H(b, r) |
| k | [u8; 32] | Spend-key commitment K = H(sk) |
| viewing_key_hash | [u8; 32] | Hash of the X-Wing public key |
| a | [u8; 32] | Auditor key commitment A = H(k_a) |
| auditor_epoch | u32 | Epoch of the account's auditor channel |
| pending slots | 8 slots of [u8; 32] | Pending note commitments, one per slot, in arrival order |
| pending_count | u64 | Notes waiting for Apply (≤ 8) |
| applied_count | u64 | Notes applied so far |
| pending_deposits | u64 | Public deposit total waiting for Apply |
| flags | u8 | 1 frozen · 2 approved · 4 confidential credits disabled |
| bump | u8 | |

## Proof buffer (`"pqcbPBUF"`)

Header (49 bytes): discriminator · payer Pubkey · kind u8 · expected_len u32 · written_len u32, followed by the data. Used for viewing keys and channel payloads; proofs go into verify sessions owned by the verifier program (`"PQCBVS01"`, layout in `bench/verifier-cu/streaming/src/state.rs`).
