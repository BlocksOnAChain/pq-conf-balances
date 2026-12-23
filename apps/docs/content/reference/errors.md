# Errors

{{errors}}

When an instruction fails with one of these errors, the program logs one line with the name and
code before it returns, for example `Program log: Error: CapExceeded (5)`. Explorers show that
line next to the runtime's `custom program error: 0x5`. Successful instructions log nothing extra.

## Meaning

| Name | Meaning |
| --- | --- |
| `StaleCommitment` | The instruction's c_old is not the account's current C: a replay, or another update landed first. Re-read and re-prove. |
| `ProofInvalid` | The verify session is not Verified, or was verified for another circuit kind, other public values or another authority (including instruction bytes bound through ctx, such as a swapped payload or encrypted opening). |
| `BufferIncomplete` | A buffer (viewing keys or channel payload) has fewer bytes written than declared. |
| `WrongMint` | An account belongs to a different pool or mint. |
| `WrongRecipient` | The proof was made for a different recipient (or destination). |
| `CapExceeded` | A withdrawal would make W exceed D. |
| `RateLimited` | A withdrawal would exceed this window's share of the pool. |
| `AccountFrozen` | The account is frozen. |
| `NotApproved` | The pool requires approval and the account is not approved. |
| `ConfidentialCreditsDisabled` | The recipient has disabled incoming confidential transfers. |
| `EpochMismatch` | The sender's auditor channel is for an old epoch, or a channel is opened for the wrong epoch. |
| `PendingFull` | The recipient already has 8 pending notes. |
| `InvalidInstruction` | Malformed instruction data, or an unknown tag (including the test-only tag 200 on the default build). |
| `InvalidAccount` | An account is not the expected PDA, owner or type. |
| `Unauthorized` | The wrong signer. |
| `NotEmpty` | CloseAccount on an account whose C is not H(0, 0) or that has pending items. |
| `InvalidCommitment` | A commitment or ciphertext word is not a canonical field element. |
| `Overflow` | An arithmetic overflow in a public counter. |
| `PendingMismatch` | Apply asked for more pending notes or a larger deposit amount than the account holds. |
| `InboxClosed` | The recipient's inbox policy is Closed: it accepts no transfers. |
| `SenderNotAllowed` | The recipient's inbox policy is AllowList and the sender's owner wallet is not on the list. |

The streaming verifier program has its own codes, `0x5600` + n (`SvError`): 1 BadInstruction, 2 BadAccount, 3 Unauthorized, 4 NotOpen, 5 ChunkAlreadyWritten, 6 BadChunk, 7 NotVerified, 8 StatementMismatch, 9 AlreadyInitialized, 10 `WrongRefund` (0x560a: a Close or Consume named a refund account other than the session's recorded refund address). A proof that fails verification does not raise an error: it sets the session to Rejected, and the pqcb instruction then fails with `ProofInvalid`.
