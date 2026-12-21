# Status and roadmap

> [!WARNING]
> **Proposal · devnet demo · not audited.** This is a research prototype. Plans on this page are intentions, not commitments, and every stage still needs review and, before any mainnet use, an audit.

## The goal

Confidential balances on Solana that are post-quantum on every layer:

- **Hidden amounts:** hash commitments, which a quantum computer cannot open.
- **Proofs:** hash-based STARK proofs (Plonky3) at a real 128-bit security level.
- **Encryption:** ML-KEM, combined with X25519.
- **Spending rights:** proved inside the proof, not by an elliptic-curve signature.
- **Proof checking:** done on-chain by a verifier program, with no trusted checker.

Rules that hold at every stage: nothing elliptic-curve in the trust path, no trusted setup or attestor, proving only on the user's device, devnet working at every point (new versions ship side by side with the old one), and every displayed number measured.

## Where it stands

- **Done: proofs are verified on-chain.** Transfer, apply and withdraw proofs are checked by the streaming Plonky3 verifier program, split across the proof-upload transactions. The off-chain attestor of the first build is removed, and the live demo runs this build on Solana devnet.
- **Done: honest, leaner proofs.** The proof parameters reach 128 bits conjectured and 75 bits proven in Plonky3's own soundness calculator, and a CI test fails the build below 128 conjectured; the earlier parameters, labelled "128-bit under the ethSTARK conjecture", rated 98–101 conjectured. The same stage cut the transactions per operation, lowered verifier compute, and made the SDK read the transaction size from the cluster. Browser proving is slower with the new parameters (see [Proof system](/docs/concepts/proof-system/)).
- **Done: an Apply that survives incoming payments.** The account stores pending note commitments in 8 slots. An Apply proof covers the oldest notes it was made for, so transfers and deposits that land while it uploads stay pending for the next Apply instead of breaking it (see [Apply pending balance](/docs/guides/apply-pending-balance/)).

- **Done in the SDK and CLI: X-Wing, wallet restore, single-transfer disclosure.** Channels use the standard X-Wing hybrid key encapsulation (ML-KEM-768 + X25519) instead of a custom combiner. A wallet restored from its seed reuses its channels, and the sender or recipient can reveal one transfer's amount without revealing any other (see [Cryptography](/docs/concepts/cryptography/) and [Auditor keys](/docs/overview/auditor-keys/#disclose-one-transfer)). Program and verifier unchanged.

## What comes next

| Stage | What | Why |
| --- | --- | --- |
| Demo showcase | The demo shows wallet restore and single-transfer disclosure step by step | The backend for both is built; the demo does not show them yet |
| User experience and robustness | One wallet approval for a whole transfer; several spends in flight per user | Closes the main usability gaps against note-based designs |
| Smaller proofs | Lower-degree constraints, faster proof decoding, and proof-format changes that need a cryptographer's sign-off | Fewer transactions per operation |
| Aggregation | Many users' proofs combined into one recursive proof that anyone can build, with the direct path kept | The only route found to a per-transfer cost near today's confidential transfers |

## Not planned, and why

- **A Groth16 wrapper** for single-transaction transfers: not post-quantum.
- **Proving on servers or in enclaves:** the server would see users' secrets.
- **A shared note tree with nullifiers:** adds global shared state and heavier proofs; only worth it if hiding senders and recipients becomes a goal.
- **Keys derived from an Ed25519 signature:** kept out by the spec.

## What the research found

- No fully post-quantum, proof-verified transfer fits in one Solana transaction, today or with any announced change: proofs are tens of kilobytes and verification needs several times the per-transaction compute limit. One transaction is possible only with a trusted attester or a non-post-quantum wrapper. "One click" is possible without either.
- Per-account hash commitments with a client-built STARK and ML-KEM channels remain the best replacement for ElGamal found; lattice schemes are not smaller in an account model and are less mature.
- At today's transaction size the number of transactions is set by proof bytes, not by compute.

The full roadmap and the research reports, with their evidence and sources, are in the repository under `docs/ROADMAP.md` and `docs/research/`.

See also [Status](/docs/security/status/) and [Known limitations](/docs/security/known-limitations/).
