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

## ConfidentialAccount (`"pqcbACC3"`)

Layout v3 (Stage 4, D-080, D-081), 700 bytes. Accounts of older layouts (`"pqcbACC2"`, `"pqcbACCT"`) belong to older program ids and fail to load.

| Field | Type | Meaning |
| --- | --- | --- |
| mint | Pubkey | MintConfig |
| owner | Pubkey | |
| c | [u8; 32] | Balance commitment C = H(b, r) |
| k | [u8; 32] | Spend-key commitment K = H(sk) |
| viewing_key_hash | [u8; 32] | Hash of the X-Wing public key (ML-KEM-768 ‖ X25519, 1,216 B) |
| a | [u8; 32] | Auditor key commitment A = H(k_a) |
| auditor_epoch | u32 | Epoch of the account's auditor channel |
| pending_count | u64 | Notes waiting for Apply (≤ 8) |
| applied_count | u64 | Notes applied so far |
| pending_deposits | u64 | Public deposit total waiting for Apply |
| flags | u8 | 1 frozen · 2 approved · 4 confidential credits disabled |
| bump | u8 | |
| lane | u8 | Always 0 |
| reserved | [u8; 15] | Zero bytes |
| pending | [[u8; 32]; 8] | Pending note commitments in arrival order. Slot i (i < pending_count) holds the note with pending index applied_count + i; the other slots are zero |
| decryptable_state | [u8; 68] | nonce [12] ‖ AES-256-GCM(b u64 ‖ r 8 × u32) ‖ tag [16], key HKDF-SHA256(seed, account), aad label ‖ account ‖ C. Written by every instruction that changes C and bound through ctx; all zero until the first Apply (D-080) |
| inbox_policy | u8 | 0 Open · 1 AllowList · 2 Closed (D-081) |
| allow_count | u8 | Entries used in allowlist (≤ 4) |
| allowlist | [Pubkey; 4] | Sender owner wallets admitted under AllowList |

Transfer writes each incoming cm into `pending[pending_count]`. Apply consumes a prefix `pending[0..n]`, moves the remaining notes to the front and zeroes the rest (see [Apply pending balance](/docs/guides/apply-pending-balance/)).

## Proof buffer (`"pqcbPBF2"`)

Header (81 bytes): discriminator · payer Pubkey · kind u8 · expected_len u32 · written_len u32 · refund Pubkey (offset 49), followed by the data. Used for viewing keys and channel payloads; proofs go into verify sessions owned by the verifier program (`"PQCBVS02"`, refund address at byte 8800, layout in `bench/verifier-cu/streaming/src/state.rs`).
