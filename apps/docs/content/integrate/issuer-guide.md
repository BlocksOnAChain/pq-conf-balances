# Issuer guide

How an issuer runs a pool: auditor epochs, freeze, rate limit and the supply check.

## Roles

| Role | Holds | Can do |
| --- | --- | --- |
| Authority | A keypair (target: a Falcon-512 Squads smart account with a 7-day timelock) | UpdateMint (auditor epoch and key, rate limit), ApproveAccount |
| Freeze authority | A keypair (same target) | Freeze, Thaw |
| Auditor | Auditor seed, split 2-of-3 | Decrypt transfer amounts; run the supply check |
| Attestor (demo fallback) | An Ed25519 key | Sign that a proof verified off-chain |

> [!FALLBACK]
> In the demo (localnet and devnet) all authorities are plain keypairs: **Authority: classical keypair (demo)**. The attestor exists only because the on-chain verifier is not built yet (Verification: off-chain attestation, demo only).

## Auditor epochs

Rotate the auditor with `UpdateMint(auditor_epoch + 1, new_key_hash, rate_limit_bps)`. Each account must then run `OpenAuditorChannel` for the new epoch before it can transfer again (`EpochMismatch` until then). Use a new epoch when an auditor key share may be compromised or when the auditor changes.

## Rate limit

`rate_limit_bps` caps withdrawals per one-hour window at that share of the pool (D − W). It limits how fast value can leave even if a proof is forged. Set it with your compliance team: too low, and large legitimate exits wait; too high, and a drain empties the pool before the supply check reacts.

## Supply check and freeze

Run the auditor service continuously:

```
pnpm auditor                # HTTP on 127.0.0.1:8787: /reconcile, /transfers, /config
pnpm auditor reconcile      # one-shot, exit code 0 when OK
```

The check rebuilds every balance from public deposits and withdrawals and decrypted transfers, and requires `rebuilt total == vault == D − W` with no negative account. On a failure, freeze the flagged accounts:

{{tabs:audit}}

```ts
await client.freeze({ freezeAuthority, mintConfig, account, freeze: true });
```

Frozen accounts cannot deposit, apply, transfer, receive or withdraw.

## Approval

Pools created with `requires_approval` start new accounts unapproved; `ApproveAccount` (authority) enables them. Use it for KYC-gated tokens.
