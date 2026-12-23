# Events

The program logs events with `sol_log_data(["pqcb", [tag], fields…])`. They appear in transaction logs as `Program data: <base64> <base64> …`. The SDK's `parseEvents(logs, programId)` decodes them; `txEvents(tx, programId)` does the same for a fetched transaction and returns no events if the transaction failed.

## Attribution

Any program can call `sol_log_data`, so a `Program data:` line that starts with "pqcb" proves nothing on its own. `parseEvents` keeps a line only if `programId` is the program running when the line was written. It tracks this from the runtime's own `Program <id> invoke [n]` and `Program <id> success` / `failed` lines, which a program cannot write. After `Log truncated` it stops, because attribution is unknown. Indexers that parse logs themselves should do the same.

## Event list

| Tag | Event | Fields |
| --- | --- | --- |
| 1 | ViewingKeyRegistered | account · owner · viewing public key (X-Wing: ML-KEM-768 ‖ X25519, 1,216 B) |
| 2 | ChannelOpened | from · to · payload (1,169 B: version ‖ X-Wing ciphertext ‖ AES-GCM(chain_0)) |
| 3 | AuditorChannelOpened | account · epoch u32 · A · payload (1,169 B: version ‖ X-Wing ciphertext ‖ AES-GCM(k_a)) |
| 4 | Deposited | account · amount u64 · pending_deposits u64 |
| 5 | Transferred | sender · recipient · C_old · C_new · cm · pending index u64 · ct_aud · sealed note (61 B) |
| 6 | Applied | account · C_old · C_new · n u8 · deposit u64 |
| 7 | Withdrawn | account · amount u64 · destination · C_old · C_new |
| 8 | Frozen | account · frozen u8 |
| 9 | InboxPolicySet | account · policy u8 (0 Open · 1 AllowList · 2 Closed) · count u8 · allowlist (count × 32 B owner wallets) |

## Rebuilding state from events

- A **recipient** opens chain_0 from the `ChannelOpened` payload (once per sender) and decrypts each note from `Transferred`, then applies them.
- A **sender** restoring from its seed re-derives each outgoing chain_0 and finds the next ratchet index in its own `Transferred` events (the index n is in clear in the sealed note).
- A **disclosure verifier** checks one `Transferred` event against an exported note key (see [Disclose one transfer](/docs/overview/auditor-keys/#disclose-one-transfer)).
- The **auditor** opens each account's key from `AuditorChannelOpened`, decrypts `ct_aud` in each `Transferred`, and reconciles with `Deposited` and `Withdrawn`.
- An **indexer** can follow D and W, pending counts and the transfer graph without keys.
