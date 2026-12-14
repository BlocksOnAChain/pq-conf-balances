# Events

The program logs events with `sol_log_data(["pqcb", [tag], fields…])`. They appear in transaction logs as `Program data: <base64> <base64> …`. `parseEvents(logs)` in `sdk/src/events.ts` decodes them.

| Tag | Event | Fields |
| --- | --- | --- |
| 1 | ViewingKeyRegistered | account · owner · viewing public key (ML-KEM-768 ‖ X25519, 1,216 B) |
| 2 | ChannelOpened | from · to · hybrid ciphertext (1,120 B) |
| 3 | AuditorChannelOpened | account · epoch u32 · A · payload (hybrid ciphertext ‖ AES-GCM(k_a)) |
| 4 | Deposited | account · amount u64 · pending_deposits u64 |
| 5 | Transferred | sender · recipient · C_old · C_new · cm · pending index u64 · ct_aud · sealed note |
| 6 | Applied | account · C_old · C_new · n u8 · deposit u64 |
| 7 | Withdrawn | account · amount u64 · destination · C_old · C_new |
| 8 | Frozen | account · frozen u8 |

## Rebuilding state from events

- A **recipient** decrypts its notes from `ChannelOpened` (once per sender) and `Transferred` (each note), then applies them.
- The **auditor** opens each account's key from `AuditorChannelOpened`, decrypts `ct_aud` in each `Transferred`, and reconciles with `Deposited` and `Withdrawn`.
- An **indexer** can follow D and W, pending counts and the transfer graph without keys.
