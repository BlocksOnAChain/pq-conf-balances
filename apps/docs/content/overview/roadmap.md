# Status and roadmap

## The goal

Confidential balances on Solana that are post-quantum on every layer:

- **Hidden amounts:** hash commitments, which a quantum computer cannot open.
- **Proofs:** hash-based STARK proofs (Plonky3); today at 128 bits conjectured and 75 bits proven in Plonky3 0.8.0's own soundness calculator (see [Proof system](/docs/concepts/proof-system/)).
- **Encryption:** ML-KEM, combined with X25519.
- **Spending rights:** proved inside the proof, not by an elliptic-curve signature.
- **Proof checking:** done on-chain by a verifier program, with no trusted checker.

Rules that always hold: nothing elliptic-curve in the trust path, no trusted setup or attestor, proving only on the user's device, devnet working at every point (new versions ship side by side with the old one), every displayed number measured, and anything else labelled as an estimate with its source.

## Where it stands

- **Done: proofs are verified on-chain.** Transfer, apply and withdraw proofs are checked by the streaming Plonky3 verifier program, split across the proof-upload transactions. The off-chain attestor of the first build is removed, and the live site (pq-conf-balances-five.vercel.app) runs this build on Solana devnet.
- **Done: honest, leaner proofs.** The proof parameters reach 128 bits conjectured and 75 bits proven in Plonky3's own soundness calculator, and a CI test fails the build below 128 conjectured. The SDK reads the transaction size from the cluster (see [Proof system](/docs/concepts/proof-system/)).
- **Done: user experience and robustness.**
  - **Apply survives incoming payments.** The account stores pending note commitments in 8 fixed slots. An Apply proof covers the oldest notes it was made for, so transfers and deposits that land while it uploads stay pending for the next Apply instead of breaking it. No entry is applied twice, skipped or reordered (see [Apply pending balance](/docs/guides/apply-pending-balance/)).
  - **X-Wing.** Channels and the auditor channel use the X-Wing hybrid KEM (ML-KEM-768 + X25519, IETF Internet-Draft `draft-connolly-cfrg-xwing-kem-11`) instead of a custom combiner (see [Cryptography](/docs/concepts/cryptography/)).
  - **Restore.** The sender derives each sender→recipient secret from its seed, so a wallet restored from its seed alone reuses its channels; the balance opening comes back from the account's encrypted on-chain state. The ratchet stays.
  - **Disclose one transfer.** The sender or the recipient can reveal one transfer's amount without revealing any other (see [Auditor keys](/docs/overview/auditor-keys/#disclose-one-transfer)).
  - **One-click.** One wallet approval per apply, transfer or withdraw, including a first transfer to a new recipient (the `Transfer` opens the channel). A per-operation session key with the exact budget signs the upload, and the rent of an abandoned operation goes back to the wallet with `recoverAbandoned` (see [SDK](/docs/reference/sdk/#one-click-operations)).
  - **The live site shows all of it.** `/demo` shows all of it on Solana devnet in ten steps, signed by a wallet generated in the browser.
- **Done: hardening.**
  - **Every instruction byte bound to the proof.** The proof's context covers the sealed note, the encrypted balance opening and the channel payload, so none of them can be swapped after proving.
  - **Seed-only restore.** Every balance change stores the opening (b, r) on the account, encrypted under a key derived from the seed.
  - **Inbox policy.** An account can accept transfers from anyone, from up to 4 listed wallets, or from no one. The policy is set with the owner's Ed25519 key (see [Known limitations](/docs/security/known-limitations/)).
- **Done: fewer approvals and transactions.**
  - **Client.** The SDK asks each signer once per transaction, folds the first proof chunk and configure's two instructions, and plans each upload. `/demo` needs 9 wallet approvals in a full run (measured on devnet).
  - **Proofs and verifier.** Degree-4 Poseidon2 constraints with 16 auxiliary columns, so the quotient has 8 chunks; parameters per circuit (blowup 256, 14 queries, withdraw with a final polynomial of 64); 5-element Merkle salts; a vk hash that names the AIR revision and the salt; hand-written proof decoders in the verifier; and `InitTail`, which lands the proof's last section in the first transaction. Security stays at 128 bits conjectured and 75 proven. Browser prove times are in [Proof system](/docs/concepts/proof-system/).
  - **Proof format, demo only.** Two changes to Plonky3's proof format, made only for this devnet demo: one salt per hashed Merkle leaf instead of one per matrix, and the zero-knowledge randomisation polynomial committed in the trace tree instead of its own tree. They are the one exception to the no-patching rule, and a mainnet design would use the unmodified format (see [Plonky3 changes](/docs/concepts/plonky3-changes/)). Measured on LiteSVM: 11–12 / 12 / 9–10 transactions for the transfer / apply / withdraw upload at 4,096 bytes (20 proofs each). On devnet a one-click apply takes 12 transactions, a first payment 13 (1 of them a channel transaction), a payment to a known recipient 12 and a withdraw 10.

## External dependencies

Four things would lower the cost per operation or raise the proven security level. Proven 128-bit security needs nothing upstream: it waits because, without aggregation, it costs too many transactions. Aggregation depends on upstream Plonky3, and 12 KB transactions depend on Solana (SIMD-0784, now a discussion). None of it is done by patching or forking third-party code; the demo's two proof-format changes would not carry over (upstream aggregation expects the unmodified format).

| What | What it would give | What it needs, and from whom |
| --- | --- | --- |
| Proven 128-bit security | 128 bits proven instead of 75. Proofs grow, so each operation takes more transactions: the measured proven-128 option has proofs of 125–148 KB, against 34–45 KB for the current proofs on devnet | Nothing upstream. Affordable only with aggregation, so it waits for aggregation |
| Proof aggregation | Many users' proofs combined into one proof, so the on-chain cost per transfer falls as the batch grows. Users still prove on their own device | Upstream Plonky3 recursion: combining private (zero-knowledge) proofs on BabyBear degree 5, the extra grinding steps proven 128 needs, a wider internal hash output, a security calculator for combined proofs, final releases and an audit. Nothing new from Solana |
| 12 KB transactions | Fewer transactions per operation. Transfers per block stay the same: compute is the limit | Solana: a larger transaction size. SIMD-0784's PR was closed unmerged on 2026-12-22 and continued as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787). The SDK reads the transaction size from the cluster, so no code change is needed |
| Native STARK-verify syscall | Verification as one native call instead of the on-chain verifier program (3.3–4.8M CU per proof today), so more confidential operations per block. Projected: no fewer transactions at 4 KB; 4 / 4 / 3 for transfer / apply / withdraw with 12 KB transactions | Solana: a SIMD (none exists yet) and implementations in Agave and Firedancer. See [Native verifier end state](/research/native-verifier) |

## Not on the roadmap, and why

- **A Groth16 wrapper** for single-transaction transfers: not post-quantum.
- **Proving on servers or in enclaves:** the server would see users' secrets.
- **A shared note tree with nullifiers:** adds global shared state and heavier proofs; only worth it if hiding senders and recipients becomes a goal.
- **Keys derived from an Ed25519 signature:** a key derived from a signature falls with the signing key.

## What the research found

- No fully post-quantum, proof-verified transfer fits in one Solana transaction, today or with any announced change: proofs are tens of kilobytes and verification needs several times the per-transaction compute limit. One transaction is possible only with a trusted attester or a non-post-quantum wrapper. "One click" is possible without either, and the SDK provides it: one approval per apply, transfer or withdraw.
- Per-account hash commitments with a client-built STARK and ML-KEM channels remain the best replacement for ElGamal found; lattice schemes are not smaller in an account model and are less mature.
- At today's transaction size the number of transactions is set by proof bytes, not by compute.

The evidence, estimates and sources for each item are on the [Research](/research) pages, in particular [Transaction count](/research/transaction-count), [Aggregation](/research/aggregation) and [Native verifier end state](/research/native-verifier).

See also [Status](/docs/security/status/) and [Known limitations](/docs/security/known-limitations/).
