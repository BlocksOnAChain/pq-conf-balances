# Threat model

## Adversaries

| Adversary | Capability | What the protocol guarantees |
| --- | --- | --- |
| Passive observer, today | Reads every transaction and log | Learns accounts, deposit and withdrawal amounts, and who transferred to whom; not balances or transfer amounts |
| Harvest-now-decrypt-later | Stores the ledger; later has a quantum computer | Same as above: commitments are hashes, notes are under X-Wing (ML-KEM-768 + X25519) and AES-256 |
| Quantum attacker with Ed25519 keys | Signs as any Ed25519 key | Cannot spend: spending needs knowledge of sk with H(sk) = K, proved in the STARK. Can censor fee-paying transactions until post-quantum fee payers exist |
| Malicious sender | Crafts proofs and payloads | Cannot inflate (range checks, W ≤ D), cannot lie to the auditor (ct_aud bound to cm in the proof) |
| Holder of one disclosed note key k_n | Decrypts that one note | Learns that transfer's amount only: k_n gives no way to compute other note keys |
| Circuit or verifier bug | Accepts a false proof | Limited by the [defence-in-depth layers](/docs/concepts/defence-in-depth/): cap, rate limit, supply check |

## Assumptions

| Property | Rests on |
| --- | --- |
| Amounts hidden | Poseidon2 commitments with random r; ML-KEM-768 **or** X25519 (X-Wing); AES-256-GCM; the seed stays secret (it derives every pair secret) |
| No inflation | STARK soundness (Keccak-256 and Poseidon2), 64-bit range checks, a correct verifier program at `MintConfig.verifier`; the W ≤ D cap holds unconditionally |
| Only the owner spends | Poseidon2 preimage resistance (K = H(sk)) |
| Auditor sees true amounts | The transfer proof binds ct_aud to cm; auditor key shares are held honestly |
| Program integrity | Program authority; on localnet and devnet a classical keypair |
| Proof verification | The verifier program named in `MintConfig.verifier`, set at `InitializeMint` (fixing it in the program itself is not done). It is a port of the Plonky3 0.8.0 verifier with patches that do not change verification semantics, with no third-party review; on devnet it runs as an SBPF v3 build with v1 transactions. See [Known limitations](/docs/security/known-limitations/) |

## Out of scope

- Hiding the sender or recipient (see the research paper's shielded-pool discussion).
- The security of Solana consensus itself.
