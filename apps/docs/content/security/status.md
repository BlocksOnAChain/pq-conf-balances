# Status

- Post-Quantum Confidential Balances runs on Solana devnet (program `DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd`, verifier `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`) and on a local validator. There is no mainnet deployment, and the SDK, the CLI and the auditor service refuse mainnet RPCs.
- **External review.** No third-party audit or cryptographic review has been done of the circuits, the program, the on-chain verifier port, the in-circuit auditor cipher or the client cryptography. The security level of the proofs is 128 bits conjectured and 75 bits proven (see [Proof system](/docs/concepts/proof-system/)).

## What each component is

| Component | Status |
| --- | --- |
| Circuits and proofs (Plonky3, zero knowledge) | Built; positive and negative tests pass. Degree-4 Poseidon2 constraints with auxiliary columns, parameters per circuit, 5-element salts. Two demo-only changes to the Plonky3 proof format (one salt per hashed Merkle leaf; the randomisation polynomial in the trace tree), which no cryptographer has reviewed: see [Plonky3 changes](/docs/concepts/plonky3-changes/) |
| Program (accounts, instructions, cap, rate limit, attack checks) | Built; tested in LiteSVM, on a local validator and on Solana devnet |
| Apply with fixed pending slots | Built into the program: an Apply consumes exactly the oldest pending entries its proof was made for |
| Encryption: X-Wing channels (1,169-byte payloads with a version byte), cm-bound note keys, ratchet, auditor channel | Built; the RustCrypto `x-wing` 0.1.1 crate is used as released, with no third-party audit |
| Pair secrets derived from the seed, restore, single-transfer disclosure | Built in the SDK and the CLI |
| One-click: one wallet approval per apply, transfer or withdraw (including a first transfer to a new recipient, whose channel the `Transfer` opens), per-operation session key with an exact budget, recovery of abandoned rent | Built in the SDK and the CLI; the program and verifier record the wallet as refund address |
| Context binding | Built: the proof's context covers every non-proof instruction byte (sealed note, encrypted balance opening, channel payload), so swapped bytes fail with `ProofInvalid` |
| Balance opening on chain | Built: every balance change stores (b, r) encrypted under a seed-derived key, so the seed alone restores a spendable wallet |
| Inbox policy | Built: Open, AllowList (up to 4 sender wallets) or Closed, set by an owner-signed `SetInboxPolicy`; authorised by the classical Ed25519 key |
| Event attribution | Built: `parseEvents(logs, programId)` keeps only lines written by the pqcb program |
| Live walkthrough | `/demo` runs the whole flow on devnet in ten steps, signed by a wallet generated in the browser |
| Supply check | Built |
| On-chain proof verification | Built: streaming Plonky3 verifier program, split across transactions; deployed on Solana devnet and tested on a local validator. No off-chain attestor |
| Threshold auditor | 2-of-3 Shamir key shares, all held by one service process |
| Authorities (upgrade, update, freeze) | Classical keypairs, no timelock |
| Larger transactions | 12,288-byte transactions (SIMD-0784) are not active on Solana: the proposal's PR was closed unmerged on 2026-12-22 and continued as Discussion #787; on LiteSVM the verifier upload takes 4 / 5 / 4 transactions at that size |

See [Known limitations](/docs/security/known-limitations/) and [Status and roadmap](/docs/overview/roadmap/).
