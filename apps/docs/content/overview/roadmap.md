# Status and roadmap

## The goal

Confidential balances on Solana that are post-quantum on every layer:

- **Hidden amounts:** hash commitments, which a quantum computer cannot open.
- **Proofs:** hash-based STARK proofs (Plonky3); today at 128 bits conjectured and 75 bits proven in Plonky3 0.8.0's own soundness calculator (see [Proof system](/docs/concepts/proof-system/)).
- **Encryption:** ML-KEM, combined with X25519.
- **Spending rights:** proved inside the proof, not by an elliptic-curve signature.
- **Proof checking:** done on-chain by a verifier program, with no trusted checker.

Rules that hold at every stage: nothing elliptic-curve in the trust path, no trusted setup or attestor, proving only on the user's device, devnet working at every point (new versions ship side by side with the old one), and every displayed number measured.

## Where it stands

- **Done: proofs are verified on-chain.** Transfer, apply and withdraw proofs are checked by the streaming Plonky3 verifier program, split across the proof-upload transactions. The off-chain attestor of the first build is removed, and the live site (pqcb-demo.vercel.app) runs this build on Solana devnet.
- **Done: honest, leaner proofs.** The proof parameters reach 128 bits conjectured and 75 bits proven in Plonky3's own soundness calculator, and a CI test fails the build below 128 conjectured; the earlier parameters, labelled "128-bit under the ethSTARK conjecture", rated 98–101 conjectured. The same stage cut the transactions per operation, lowered verifier compute, and made the SDK read the transaction size from the cluster. Browser proving is slower with the new parameters (see [Proof system](/docs/concepts/proof-system/)).
- **Done: user experience and robustness.**
  - **Apply survives incoming payments.** Each pending note has its own slot, and an Apply consumes exactly the entries its proof was made for. Transfers and deposits that arrive during the upload stay pending for the next Apply. No entry is applied twice, skipped or reordered; the pending cap stays at 8.
  - **X-Wing.** Channels use the X-Wing hybrid KEM (ML-KEM-768 + X25519) from an IETF Internet-Draft instead of a custom combiner.
  - **Pair secrets from the seed.** The sender derives each sender→recipient secret from its seed, so restoring the channels needs only the seed. The ratchet stays.
  - **Disclose one transfer.** A wallet can export one note's key so a single transfer can be shown to an auditor without revealing the others.
  - **One approval per upload.** One wallet approval covers a whole proof upload, signed by a freshly generated session key.

## What comes next

| Next | What | Why |
| --- | --- | --- |
| Parallel spends (lanes) | Several confidential accounts (lanes) per owner and mint, each with its own balance, so several spends can be in flight at once | Removes the one-spend-at-a-time limit, the main usability gap left against note-based designs |
| Smaller proofs | Lower-degree constraints, faster proof decoding, and proof-format changes that need a cryptographer's sign-off | Fewer transactions per operation |
| Aggregation | Many users' proofs combined into one recursive proof that anyone can build, with the direct path kept | The only route found to a per-transfer cost near today's confidential transfers |

## Not on the roadmap, and why

- **A Groth16 wrapper** for single-transaction transfers: not post-quantum.
- **Proving on servers or in enclaves:** the server would see users' secrets.
- **A shared note tree with nullifiers:** adds global shared state and heavier proofs; only worth it if hiding senders and recipients becomes a goal.
- **Keys derived from an Ed25519 signature:** kept out by the spec.

## What the research found

- No fully post-quantum, proof-verified transfer fits in one Solana transaction, today or with any announced change: proofs are tens of kilobytes and verification needs several times the per-transaction compute limit. One transaction is possible only with a trusted attester or a non-post-quantum wrapper. "One click" is possible without either, and the SDK provides it: one approval per upload.
- Per-account hash commitments with a client-built STARK and ML-KEM channels remain the best replacement for ElGamal found; lattice schemes are not smaller in an account model and are less mature.
- At today's transaction size the number of transactions is set by proof bytes, not by compute.

The full roadmap and the research reports, with their evidence and sources, are in the repository under `docs/ROADMAP.md` and `docs/research/`.

See also [Status](/docs/security/status/) and [Known limitations](/docs/security/known-limitations/).
