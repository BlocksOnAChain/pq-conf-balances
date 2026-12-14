# Status

**Proposal · devnet demo · not audited.**

- No part of PQCB has been audited. Do not use it with real funds.
- It runs on a local validator. A devnet deployment is pending; there is no mainnet deployment.
- These pages are not official Solana documentation and are not endorsed by the Solana Foundation.

## What is real in the demo

| Component | Status |
| --- | --- |
| Circuits and proofs (Plonky3, zero knowledge) | Built; positive and negative tests pass |
| Program (accounts, instructions, cap, rate limit, attack checks) | Built; tested in LiteSVM and on a local validator |
| Encryption, ratchet, auditor channel | Built |
| Supply check | Built |
| On-chain proof verification | **Fallback: off-chain attestation (demo only)** |
| Threshold auditor | **Demo key shares** (2-of-3, held by one process) |
| Post-quantum authorities | **Fallback: classical keypair (localnet)** |
| Larger transactions | **Projection** only |

See [Known limitations](/docs/security/known-limitations/).
