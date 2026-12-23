# Research

How the design was chosen, what was measured, and what is still open. Figures are measured on Solana devnet or LiteSVM, or labelled as estimates or projections; cryptographic claims link to papers, specifications or source code.

- **[Why hash-based proofs (STARKs)](./why-starks.md)** Why balances are hash commitments and every change is proved by a zero-knowledge STARK, and what that costs in proof size.
- **[How secure the proofs are](./proof-security.md)** The two security figures (128 bits conjectured, 75 proven), what each means, and what proven 128 would cost.
- **[What changed in Plonky3, and why](./plonky3-changes.md)** The seven local changes to Plonky3: five verifier patches that change no proof, and two proof-format changes.
- **[Why an operation takes several transactions](./transaction-count.md)** Why proof bytes, not compute, set the transaction count, and what larger transactions or a native verifier would change.
- **[Why the STARK is not wrapped in a SNARK](./no-snark-wrap.md)** Why a pairing SNARK wrap, which would give one transaction, fails the post-quantum, setup and client-proving requirements.
- **[Ways to verify proofs on Solana](./verifying-on-solana.md)** The on-chain verifier program today, a native verifier syscall, and why post-quantum signatures cannot replace the proof.
- **[Combining many proofs into one (aggregation)](./aggregation.md)** How combining many users' proofs into one would lower cost per transfer and reach proven 128 bits, and what blocks it.
- **[Moving from Token-2022 confidential transfers](./migration.md)** How holders could move from Token-2022 confidential transfers, what each path reveals, and what migration cannot fix.
- **[The end state: a native verifier on Solana](./native-verifier.md)** What the design already provides, what a native STARK verifier would replace, and the remaining gap in proof size.
- **[Other designs considered](./other-designs.md)** Two one-transaction designs and a live privacy system, compared on measurements, and the ideas adopted from them.
- **[Ideas that do not work, and why](./what-does-not-work.md)** Twelve ideas that fail on measurements or specifications, each with the reason.
- **[Proposed improvements, not yet tested](./proposed-improvements.md)** Improvements that need a protocol change, a circuit change or an upstream release, with what would test each.
