# Create an account

`ConfigureAccount` creates a confidential account for an owner in a pool. The wallet first creates a random 32-byte **seed** and derives every key from it with HKDF. No key is derived from an Ed25519 signature.

| Key | Derivation | Stored on-chain |
| --- | --- | --- |
| Spend key sk | HKDF(seed, "pqcb/spend") | K = H(sk) |
| Viewing keys (ML-KEM-768 + X25519) | HKDF(seed, "pqcb/view") | Hash of the 1,216-byte public key; the key itself is logged |
| Auditor key k_a (per epoch) | HKDF(seed, "pqcb/auditor" ‖ mint ‖ epoch) | A = H(k_a) |

The SDK's `configureAccount` performs four steps: upload the viewing public key into a buffer, `ConfigureAccount`, upload the auditor channel payload, `OpenAuditorChannel`.

## Accounts

`ConfigureAccount` (tag 2):

| # | Account | Writable | Signer | Notes |
| --- | --- | --- | --- | --- |
| 0 | payer | ✓ | ✓ | Pays rent |
| 1 | owner | | ✓ | |
| 2 | mint_config | | | |
| 3 | account | ✓ | | PDA `["acct", mint_config, owner]` |
| 4 | key buffer | ✓ | | Buffer of kind KEYS holding ML-KEM-768 (1,184 B) ‖ X25519 (32 B); closed afterwards |
| 5 | system program | | | |

`OpenAuditorChannel` (tag 4): owner (s) · mint_config · account (w) · buffer (w) · payer (w). Data: `A [32] | epoch u32`.

## Code

{{tabs:create-account}}

## Back up the seed

The seed is the only secret needed to recover the account: the spend key, the viewing keys and the auditor key all derive from it.

- **Backup.** The demo shows the seed as 24 BIP-39 English words (an encoding of the 32 bytes, not a BIP-39 wallet phrase).
- **Browser storage.** The demo can store it in the browser, encrypted with a passphrase (PBKDF2-SHA256, 600,000 iterations, AES-256-GCM).
- **Recovery.** The balance opening (b, r) can be recovered from the seed and the account's history.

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
