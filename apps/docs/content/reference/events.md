# Events

The program logs events with `sol_log_data(["pqcb", [tag], fields…])`. They appear in transaction logs as `Program data: <base64> <base64> …`. `parseEvents(logs)` in `sdk/src/events.ts` decodes them.

| Tag | Event | Fields |
| --- | --- | --- |
| 1 | ViewingKeyRegistered | account · owner · viewing public key (X-Wing, 1,216 B) |
| 2 | ChannelOpened | from · to · channel payload carrying the pair secret, encrypted to the recipient's X-Wing key |
| 3 | AuditorChannelOpened | account · epoch u32 · A · payload (X-Wing ciphertext ‖ AES-GCM(k_a)) |
| 4 | Deposited | account · amount u64 · pending_deposits u64 |
| 5 | Transferred | sender · recipient · C_old · C_new · cm · pending index u64 · ct_aud · sealed note |
| 6 | Applied | account · C_old · C_new · n u8 · deposit u64 |
| 7 | Withdrawn | account · amount u64 · destination · C_old · C_new |
| 8 | Frozen | account · frozen u8 |

## Rebuilding state from events

- A **recipient** decrypts its notes from `ChannelOpened` (once per sender) and `Transferred` (each note), then applies them.
- A **sender** restoring from its seed re-derives each pair secret and reads its note indices from its own `Transferred` events.
- A party given one note key k_n decrypts that one `Transferred` note and checks it against cm.
- The **auditor** opens each account's key from `AuditorChannelOpened`, decrypts `ct_aud` in each `Transferred`, and reconciles with `Deposited` and `Withdrawn`.
- An **indexer** can follow D and W, pending counts and the transfer graph without keys.
