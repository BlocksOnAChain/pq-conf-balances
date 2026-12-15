# Threat model

## Adversaries

| Adversary | Capability | What the protocol guarantees |
| --- | --- | --- |
| Passive observer, today | Reads every transaction and log | Learns accounts, deposit and withdrawal amounts, and who transferred to whom; not balances or transfer amounts |
| Harvest-now-decrypt-later | Stores the ledger; later has a quantum computer | Same as above: commitments are hashes, notes are under ML-KEM + X25519 and AES-256 |
| Quantum attacker with Ed25519 keys | Signs as any Ed25519 key | Cannot spend: spending needs knowledge of sk with H(sk) = K, proved in the STARK. Can censor fee-paying transactions until post-quantum fee payers exist |
| Malicious sender | Crafts proofs and payloads | Cannot inflate (range checks, W ≤ D), cannot lie to the auditor (ct_aud bound to cm in the proof) |
| Circuit or verifier bug | Accepts a false proof | Limited by the [defence-in-depth layers](/docs/concepts/defence-in-depth/): cap, rate limit, supply check |

## Assumptions

| Property | Rests on |
| --- | --- |
| Amounts hidden | Poseidon2 commitments with random r; ML-KEM-768 **or** X25519 (hybrid); AES-256-GCM |
| No inflation | STARK soundness (Keccak-256 and Poseidon2), 64-bit range checks; the W ≤ D cap holds unconditionally |
| Only the owner spends | Poseidon2 preimage resistance (K = H(sk)) |
| Auditor sees true amounts | The transfer proof binds ct_aud to cm; auditor key shares are held honestly |
| Program integrity | Program authority; on localnet a classical keypair |

## Out of scope

- Hiding the sender or recipient (see the research paper's shielded-pool discussion).
- The security of Solana consensus itself.
- The **demo's trusted attestor**: on localnet an attestor signs that proofs verify. It could approve false state transitions; the cap and rate limit still bound what leaves the vault. See [Known limitations](/docs/security/known-limitations/).
