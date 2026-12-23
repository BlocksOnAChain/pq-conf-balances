# Threat model

## Adversaries

| Adversary | Capability | What the protocol guarantees |
| --- | --- | --- |
| Passive observer, today | Reads every transaction and log | Learns accounts, deposit and withdrawal amounts, and who transferred to whom; not balances or transfer amounts |
| Harvest-now-decrypt-later | Stores the ledger; later has a quantum computer | Same as above: commitments are hashes, notes are under keys delivered with X-Wing (ML-KEM-768 + X25519) and AES-256 |
| Quantum attacker with Ed25519 keys | Signs as any Ed25519 key | Cannot spend: spending needs knowledge of sk with H(sk) = K, proved in the STARK. Can censor fee-paying transactions until post-quantum fee payers exist. With the owner's key, can change owner-signed settings (inbox policy, confidential credits, auditor channel): a liveness effect, no value moves |
| Malicious sender | Crafts proofs and payloads | Cannot inflate (range checks, W ≤ D), cannot lie to the auditor (ct_aud bound to cm in the proof). With an Open inbox, can fill the recipient's 8 pending slots with zero-value notes |
| Relayer or session-key holder that swaps bytes | Replaces the sealed note, the encrypted balance opening or the channel payload after proving | Rejected with `ProofInvalid`: these bytes are bound into the proof's context |
| Thief of the seed | Holds the account's 32-byte seed | Can read every note on the account's channels (the seed re-derives every channel root) and can spend: the seed also decrypts the balance opening (b, r) stored on the account. See [Known limitations](/docs/security/known-limitations/) |
| Thief of a one-click session key | Holds the in-memory key of one operation | Can take the lamports the key holds at that moment (at most the operation's budget) and make the operation fail. Cannot take rent already locked in its verify session or channel buffer: those close only to the wallet's refund address. Cannot move a balance, change a recipient or amount, or use another key's verify session. Whoever can read it can also read the seed in the same client |
| Holder of one disclosed note key k_n | Decrypts that one note | Learns that transfer's amount only: k_n is an HKDF output of chain_n and cm, so it gives no way to compute chain_n or another note's key |
| Circuit or verifier bug | Accepts a false proof | Limited by the [defence-in-depth layers](/docs/concepts/defence-in-depth/): cap, rate limit, supply check |

## Assumptions

| Property | Rests on |
| --- | --- |
| Amounts hidden | Poseidon2 commitments with random r; X-Wing, which the draft states is secure if SHA3 holds and ML-KEM-768 **or** X25519 holds; AES-256-GCM; the secrecy of the seed |
| No inflation | STARK soundness (Keccak-256 and Poseidon2), 64-bit range checks, a correct verifier program at `MintConfig.verifier`; the W ≤ D cap holds unconditionally |
| Only the owner spends | Poseidon2 preimage resistance (K = H(sk)) |
| Auditor sees true amounts | The transfer proof binds ct_aud to cm; auditor key shares are held honestly |
| Program integrity | Program authority; on localnet and devnet a classical keypair |
| Proof verification | The verifier program named in `MintConfig.verifier`, set at `InitializeMint` (fixing it in the program itself is not done). It is a port of the Plonky3 0.8.0 verifier with patches that do not change verification semantics, with no third-party review; on devnet it runs as an SBPF v3 build with v1 transactions. See [Known limitations](/docs/security/known-limitations/) |

## Out of scope

- Hiding the sender or recipient (see the research paper's shielded-pool discussion).
- The security of Solana consensus itself.
