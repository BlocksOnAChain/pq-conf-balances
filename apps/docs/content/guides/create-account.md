# Create an account

`ConfigureAccount` creates a confidential account for an owner in a pool. The wallet first creates a random 32-byte **seed** and derives every key from it with HKDF. No key is derived from an Ed25519 signature.

| Key | Derivation | Stored on-chain |
| --- | --- | --- |
| Spend key sk | HKDF(seed, "pqcb/spend") | K = H(sk) |
| Viewing key (X-Wing: ML-KEM-768 + X25519) | X-Wing private key = HKDF(seed, "pqcb/view/xwing") | Hash of the 1,216-byte public key; the key itself is logged |
| Pair secret chain_0 (per recipient) | HKDF(seed, "pqcb/pair/v2" ‖ mint_config ‖ from_account ‖ to_account ‖ to_viewing_key_hash) | Not on-chain; delivered once to the recipient in a 1,169-byte channel payload wrapped to its X-Wing viewing key |
| Auditor key k_a (per epoch) | HKDF(seed, "pqcb/auditor" ‖ mint ‖ epoch) | A = H(k_a) |

The SDK's `configureAccount` uploads the viewing public key into a buffer and the auditor channel payload (k_a wrapped to the auditor's X-Wing key, 1,169 bytes) into another, then sends `ConfigureAccount` and `OpenAuditorChannel` together in one transaction that the owner signs once (D-063). Each upload's first transaction also carries its first chunk, so with 4,096-byte transactions each payload takes one transaction (D-062): configure is 3 transactions and 1 owner approval. With 1,232-byte legacy transactions each upload needs one or two more.

## Accounts

`ConfigureAccount` (tag 2):

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | payer | ✓ | ✓ | Pays rent; must be the key buffer's refund address, which gets the buffer rent back |
| 1 | owner | | ✓ | |
| 2 | mint_config | | | |
| 3 | account | ✓ | | PDA `["acct", mint_config, owner]` |
| 4 | key buffer | ✓ | | Buffer of kind KEYS holding the X-Wing public key: ML-KEM-768 (1,184 B) ‖ X25519 (32 B); closed afterwards |
| 5 | system program | | | |

`OpenAuditorChannel` (tag 4): owner (s) · mint_config · account (w) · buffer (w) · buffer refund address (w). Data: `A [32] | epoch u32`.

## Code

{{tabs:create-account}}

## Back up the seed

The seed derives the spend key, the viewing key, the auditor key and every outgoing channel root.

- **Backup.** The seed is shown as 24 BIP-39 English words (an encoding of the 32 bytes, not a BIP-39 wallet phrase).
- **Browser storage.** `encryptSeed(seed, passphrase)` encrypts it for storage (PBKDF2-SHA256, 600,000 iterations, then AES-256-GCM); `decryptSeed` reads it back.
- **Also back up the balance opening.** The opening (b, r) of C cannot come from the seed: r is fresh randomness at every update and is never logged. Keep a backup of the latest (b, r) next to the seed and refresh it after every balance change. On `/demo`, Alice's opening is kept encrypted under an AES-256-GCM key derived from the seed with HKDF-SHA256, so it can be refreshed without asking for the passphrase again (D-054). Without it the account can still receive, read and disclose notes, but spending reports a stale opening.

## Restore from the seed

`client.restoreAccount({ owner, mint, seed, opening? })` rebuilds the wallet state of an existing account (CLI: `pqcb restore <name> <24 words>`):

1. It checks the seed against the account's on-chain K and viewing-key hash.
2. If `opening` is given, it checks H(b, r) against the on-chain C.
3. It re-derives the root chain_0 of every outgoing channel from the seed. It takes the next ratchet index from the account's own `Transferred` events. A channel counts as open if its `ChannelOpened` was logged after the latest `ConfigureAccount` of both accounts; the next transfer then sends no new `OpenChannel`.
4. Incoming channel roots are reopened from the logged channel payloads when notes are read.

It returns `{ account, channels, openingRestored }`. `pnpm pqcb demo restore` runs the whole path: Alice pays Bob, her wallet is rebuilt in an empty store from the 24 words and the opening backup, and she pays Bob again without a new channel. Step 6 of `/demo` does the same in the browser: it wipes Alice's local state, restores it from the passphrase backup, and pays Bob again with no channel transaction.

## On-chain vs private

| On-chain | Private |
| --- | --- |
| Owner, K = H(sk), viewing-key hash, viewing public key (event), A = H(k_a), auditor epoch, C = H(0, 0) | Seed, sk, viewing secret keys, k_a |

## Cost

{{cost:create-account}}

## Errors

| Error | When |
| --- | --- |
| `InvalidCommitment` | K or A is not a canonical field encoding |
| `InvalidAccount` | The account is not the expected PDA |
| `InvalidInstruction` | The key buffer does not hold exactly 1,216 bytes |
| `EpochMismatch` | OpenAuditorChannel for an epoch other than the mint's current one |
| `Unauthorized` | OpenAuditorChannel signed by someone other than the owner |

If the mint has `requires_approval`, the account starts unapproved; the authority calls `ApproveAccount` before it can deposit or transfer.

## Next step

[Deposit](/docs/guides/deposit/).
