# Alternative designs compared

*Proposal · devnet demo · not audited*

> [!NOTE]
> **Verdict.** Two one-transaction designs for PQ confidential transfers share pqcb's cryptographic core (Poseidon2 commitments, a client-side ZK Plonky3 STARK, X-Wing payloads, in-circuit spend authority). Their one-transaction premise does not survive pqcb's measurements: proofs are 3–4× too large and verification about 3× too expensive for one transaction. Several of their protocol-hygiene ideas are better than pqcb's original design and are being adopted. Helius's Privacy Rings is far cheaper today but is not post-quantum on any layer; its public roadmap targets that for 2027.

## The designs

| | pqcb (devnet) | Design A: one transaction with a native verifier | Design B: one transaction with an in-program verifier |
| --- | --- | --- | --- |
| Transaction model | Proof uploaded over 10–14 txs, verified by a streaming program; one wallet approval | One tx per action; native `sol_stark_verify` syscall; 12 KB transactions | One tx per action; verifier compiled into the program; assumes 12 KB transactions at launch |
| Proof target | 33–45 KB measured | ~9.1 KB (target, unmeasured) | ≤ 10.5 KB spend, ≤ 11.5 KB apply; ≤ 1.25M CU verify (budgets, unmeasured) |
| Field | BabyBear, degree-5 extension | Plonky3, unspecified | KoalaBear, degree-4 extension |
| Circuits | Transfer, apply, withdraw, each with its own parameters | — | One fixed-shape Spend (deposit, transfer, withdraw, reclaim, rotation) + Apply |
| Payload encryption | One-time 1,169 B X-Wing channel per pair; then 61 B note + 48 B auditor ciphertext | Fresh hybrid KEM per reader per transfer (~2,360 B) | Channel opened inside the first transfer; counter-derived note keys with a fixed nonce |
| Auditor copy | Proved correct in-circuit | Not proved; mismatch detected later, answered with a freeze | Proved in-circuit |
| Accounts | 502 B; X-Wing key logged once, hash stored | — | ~2.1 KB with the X-Wing key stored on-chain |

Both designs are internal proposals, not public; their figures are their own targets.

## Where the measurements disagree with the one-transaction premise

| Claim | Evidence against it |
| --- | --- |
| A ~9–11 KB proof at 128 bits conjectured | The smallest pqcb proof (withdraw: 71 columns, 256 rows, 14 queries) is 33,247–34,688 B. About 80 % of a FRI proof is per-query data, and q ≈ ⌈(128 − grinding)/log₂ blowup⌉: reaching ~10 KB needs q ≈ 3–4, i.e. blowups far beyond practical prover cost. Estimated floor for any FRI STARK at this level: ~15–40 KB |
| ≤ 1.25M CU verification in a program | The query-independent units alone (transcript, periodic columns, constraints at ζ) cost 1.48M CU for a transfer, 1.93M for apply, before any Merkle or FRI check; full verification is 3.3–4.7M |
| KoalaBear degree 4 at 128 bits | Plonky3's calculator capped BabyBear degree 4 (same ≈2¹²⁴ challenge field as KoalaBear⁴) near 100 bits conjectured whatever the query count (98–101 measured). A run of the calculator on a KoalaBear⁴ configuration would settle it for KoalaBear |
| Low blowup (16–32) to shrink proofs | Fewer bits per query means more queries: blowup 32 needs 22 queries, blowup 16 needs 27, against 14 at blowup 256 |
| 12 KB transactions at launch | [PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784) closed unmerged 2026-12-22; [SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md) (8 KB) is a Draft |
| A cited 4,437 B / ~1.1M CU STARK on Solana ([ePrint 2025/1741](https://eprint.iacr.org/2025/1741)) | Its abstract describes a Winterfell 0.12 prototype (Winterfell states it does not provide perfect zero knowledge), artifacts uploaded in ≤900-byte chunks and finalised in two steps, i.e. not one transaction. Statement size and security level are not in the abstract (unverified; the paper's parameter table would settle it) |

Further design-level concerns: counter-derived note keys with a fixed AES-GCM nonce reuse a (key, nonce) pair if two devices or a restored backup reuse a counter, which [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final) §8 forbids; pqcb binds the note commitment into the key (k_n = KDF(chain_n, cm)). A single Spend circuit makes every withdraw pay the widest trace (pqcb's withdraw proof is 18 % smaller and takes 9–10 instead of 11–12 transactions). A proof-bearing deposit turns a one-transaction deposit into ~10 in any multi-transaction reality. An unproven auditor copy lets a sender give the auditor a false amount until someone notices.

## Where they are better, and what is being adopted

| Idea (source) | Status in pqcb |
| --- | --- |
| Bind every non-proof instruction byte (recipient payload, encrypted state, channel) into the proof's context (B) | Being added; a new attack case (payload swap) is rejected (localnet-tested) |
| On-chain encrypted balance opening, so restore needs only the seed (B) | Being added: 68 B AES-256-GCM, seed-derived key, bound into the context; account grows 502 → 700 B (localnet-tested) |
| Inbox policy Open / AllowList / Closed (B) | Being added (owner-signed) |
| Channel opened inside the first transfer instead of a separate owner-signed instruction (B) | Being added: first payment needs one wallet transaction instead of two (localnet-tested) |
| Minimum transfer proved in-circuit against zero-value inbox spam (A, B) | Proposed; needs a circuit change |
| Split PQ admin authorities, 7-day upgrade timelock, per-account withdrawal window, extension allowlist (A, B) | Proposed; PQ admin needs a PQ signer Solana does not have yet |
| Sender reclaim of skipped notes (A, B) | Proposed; widens the transfer circuit |
| Native verifier syscall (A) | Complementary, see [Native verifier end state](./native-verifier-end-state.md) |
| Requirement IDs and generated constants (B) | Proposed tooling |

## Helius Privacy Rings (public design)

| | Privacy Rings (today) | pqcb |
| --- | --- | --- |
| Encryption | X25519 + AES | X-Wing (ML-KEM-768 + X25519) + AES-256-GCM |
| Proofs | Groth16 over BN254, trusted-setup ceremony | ZK STARK, transparent |
| Spend authority | Ed25519 | Proved in-circuit (hash-based) |
| Cost per transfer | 1 transaction, ~1–1.3 KB, ~140k CU (as read 2026-12-18) | 12 transactions, 41 KB, ~4.1M CU |
| Maturity | Audited, live on mainnet, anonymity mode, composability | Devnet, not audited |

Helius's [post-quantum page](https://www.helius.dev/docs/privacy/post-quantum) (re-read 2026-12-23) lists ML-KEM-768 with AES-256 by 2026-12-31, PQ signatures following Solana's roadmap by February 2027, and recursive STARKs replacing Groth16/BN254 by 2027-03-31, with no sizes or CU figures. Rings' cost advantage comes from pairings and elliptic curves; a post-quantum Rings faces the same proof-size and verification limits described on [Transaction count](./transaction-count.md). A public branch of its code ([zolana](https://github.com/helius-labs/zolana)) uses a one-time ML-KEM exchange per sender–recipient pair, the same channel idea as pqcb's (as read 2026-12-18).

> [!TIP]
> **How to verify**
> - Query and blowup arithmetic: [Plonky3 `p3-security`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/security) (`queries`, `queries_error`).
> - KoalaBear modulus 2³¹ − 2²⁴ + 1: [Plonky3 `koala-bear`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/koala-bear).
> - Helius roadmap: the post-quantum page linked above.

## Resources

- NIST. *SP 800-38D: Recommendation for Block Cipher Modes of Operation: GCM and GMAC.* 2007. [csrc.nist.gov](https://csrc.nist.gov/pubs/sp/800/38/d/final), §8.
- StarkWare. *ethSTARK Documentation.* [ePrint 2021/582](https://eprint.iacr.org/2021/582).
- Plonky3 v0.8.0: [`p3-security`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/security), [`koala-bear`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/koala-bear).
- Solana SIMDs: [PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784), [SIMD-0742](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0742-increase-txv1-size-limit.md).
- Helius: [Post-quantum roadmap](https://www.helius.dev/docs/privacy/post-quantum); [zolana repository](https://github.com/helius-labs/zolana).
- J. Yano. *Full L1 On-Chain ZK-STARK+PQC Verification on Solana: A Measurement Study.* 2025. [ePrint 2025/1741](https://eprint.iacr.org/2025/1741) (abstract read).
- Winterfell: [README](https://github.com/facebook/winterfell) (zero-knowledge statement).

*Last checked: 2026-12-23*
