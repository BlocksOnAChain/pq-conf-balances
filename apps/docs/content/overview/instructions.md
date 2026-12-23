# Instruction table

Every Token-2022 Confidential Transfer step has a counterpart in Post-Quantum Confidential Balances. Instruction data is a 1-byte tag followed by little-endian fields; see [Program instructions](/docs/reference/program-instructions/) for layouts.

| Tag | Instruction | Token-2022 counterpart | Proof |
| --- | --- | --- | --- |
| 0 | InitializeMint | InitializeMint (confidential transfer extension) | - |
| 1 | UpdateMint | UpdateMint | - |
| 2 | ConfigureAccount | ConfigureAccount | - |
| 4 | OpenAuditorChannel | (none) | - |
| 5 | ApproveAccount | ApproveAccount | - |
| 6 | CloseAccount | EmptyAccount + close | - |
| 7 | Deposit | Deposit | - |
| 8 | ApplyPendingBalance | ApplyPendingBalance | apply |
| 9 | Transfer | Transfer | transfer |
| 10 | Withdraw | Withdraw | withdraw |
| 11 | EnableConfidentialCredits | EnableConfidentialCredits | - |
| 12 | DisableConfidentialCredits | DisableConfidentialCredits | - |
| 13 | InitProofBuffer | (context state accounts) | - |
| 14 | WriteProofChunk | (context state accounts) | - |
| 15 | CloseProofBuffer | (context state accounts) | - |
| 16 | Freeze | FreezeAccount | - |
| 17 | Thaw | ThawAccount | - |
| 18 | SetInboxPolicy | (none) | - |

Tag 3 is unused: there is no separate channel instruction. The first `Transfer` to a recipient opens the channel.

## Measured cost

{{costs}}
