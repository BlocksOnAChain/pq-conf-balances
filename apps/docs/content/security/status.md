# Status

> [!WARNING]
> **Proposal · devnet demo · not audited.** No part of the protocol has been audited. Do not use it with mainnet funds.

- It runs on Solana devnet (program `Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu`, verifier `H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd`) and on a local validator. There is no mainnet deployment, and the code refuses mainnet RPCs.
- These pages are not official Solana documentation and are not endorsed by the Solana Foundation.

## What is built and what is a fallback

| Component | Status |
| --- | --- |
| Circuits and proofs (Plonky3, zero knowledge) | Built; positive and negative tests pass |
| Program (accounts, instructions, cap, rate limit, attack checks) | Built; tested in LiteSVM, on a local validator and on Solana devnet |
| Encryption, ratchet, auditor channel | Built |
| Supply check | Built |
| On-chain proof verification | Built: streaming Plonky3 verifier program, split across transactions (Verification: on-chain Plonky3 verifier (split across transactions)); deployed on Solana devnet and tested on a local validator; not audited. The off-chain attestor of the first build is removed |
| Threshold auditor | **Demo key shares** (2-of-3, held by one process) |
| Post-quantum authorities | **Fallback: classical keypair (demo)** |
| Larger transactions | **Projection** only |

See [Known limitations](/docs/security/known-limitations/) and [Status and roadmap](/docs/overview/roadmap/).
