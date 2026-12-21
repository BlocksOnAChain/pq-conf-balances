# Status

- Post-Quantum Confidential Balances runs on Solana devnet (Stage 1 deployment: program `Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu`, verifier `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp`) and on a local validator. There is no mainnet deployment, and the SDK, the CLI and the auditor service refuse mainnet RPCs.
- **External review.** No third-party audit or cryptographic review has been done of the circuits, the program, the on-chain verifier port, the in-circuit auditor cipher or the client cryptography. The security level of the proofs is 128 bits conjectured and 75 bits proven (see [Proof system](/docs/concepts/proof-system/)).

## What each component is

| Component | Status |
| --- | --- |
| Circuits and proofs (Plonky3, zero knowledge) | Built; positive and negative tests pass |
| Program (accounts, instructions, cap, rate limit, attack checks) | Built; tested in LiteSVM, on a local validator and on Solana devnet |
| Apply with fixed pending slots | Built into the program: an Apply consumes exactly the pending entries its proof was made for |
| Encryption: X-Wing channels, ratchet, auditor channel | Built |
| Pair secrets derived from the seed | Built into the SDK |
| Single-transfer disclosure (export of one note key) | Built into the SDK |
| One wallet approval per proof upload (fresh session key); `OpenChannel` on the first transfer to a new recipient is signed by the owner | Built into the SDK |
| Supply check | Built |
| On-chain proof verification | Built: streaming Plonky3 verifier program, split across transactions (Verification: on-chain Plonky3 verifier (split across transactions)); deployed on Solana devnet and tested on a local validator. No off-chain attestor |
| Threshold auditor | 2-of-3 Shamir key shares, all held by one service process |
| Authorities (upgrade, update, freeze) | Classical keypairs, no timelock |
| Larger transactions | 8,192-byte transactions are not active on Solana; the docs show them only as a projection |

See [Known limitations](/docs/security/known-limitations/) and [Status and roadmap](/docs/overview/roadmap/).
