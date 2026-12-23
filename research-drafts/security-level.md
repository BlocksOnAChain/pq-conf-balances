# Security level: 128 bits conjectured, 75 bits proven

*Proposal · devnet demo · not audited*

> [!NOTE]
> **Verdict.** Every circuit (transfer, apply, withdraw) rates **128 bits conjectured and 75 bits proven** in Plonky3 0.8.0's own security calculator. The conjectured figure rests on an unproven Reed–Solomon proximity conjecture; the proven figure uses only published theorems. The query phase limits the proven figure. Proven 128 is reachable with the same stack, at roughly 3–4× today's proof size (125–148 KB, measured off-chain). That cost is the reason it waits for aggregation.

## What the two numbers mean

A STARK's soundness error is the minimum over several terms: the constraint (ALI) and DEEP checks, the batching of committed polynomials, FRI's commit phase, FRI's query phase, and the collision resistance of the Merkle hash ([ethSTARK documentation, ePrint 2021/582](https://eprint.iacr.org/2021/582)). The terms that depend on how far a cheating prover's codeword can be from Reed–Solomon codes are graded under one of three regimes ([Plonky3 `p3-security`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/security), `assumption.rs`):

| Regime | Proximity δ | Status | Bits per FRI query at blowup 2⁸ |
| --- | --- | --- | --- |
| Unique decoding | (1 − ρ)/2 | Proven | ≈ 1 |
| Johnson bound (list decoding) | 1 − √ρ − η | Proven ([Ben-Sasson et al. 2025, ePrint 2025/2055](https://eprint.iacr.org/2025/2055); [Dao, Kominers, Thaler 2026, ePrint 2026/2056](https://eprint.iacr.org/2026/2056)) | ≈ 3.9 |
| Capacity / random words | 1 − ρ − η | Conjectured ([Diamond, Gruen 2025, ePrint 2025/2010](https://eprint.iacr.org/2025/2010)) | ≈ 7.9 |

- **Conjectured 128.** With rate ρ = 2⁻⁸ (blowup 256), 14 queries and 20 bits of query grinding, the query term is about 14 × 7.9 + 20 ≈ 131 bits. The calculator caps the result at Keccak-256's 128-bit collision resistance, so "128" means "at least 128 on every other term", with no claimed margin.
- **Proven 75.** Under the Johnson bound each query buys about 3.9 bits: 14 × 3.9 + 20 ≈ 75. The unique-decoding figure is 33. The other terms (ALI, DEEP, batching over the 154-bit degree-5 extension field, commit phase) are higher, so the query phase sets the proven figure.

The per-query arithmetic above is a reading of the calculator's formulas (`fri.rs`, `assumption.rs`); the authoritative figures are the calculator's outputs, which are checked on every build.

## Parameters

| Parameter | Value | Why |
| --- | --- | --- |
| Field / challenge field | BabyBear, degree-5 extension (≈154 bits) | A degree-4 extension (≈124 bits) capped two calculator terms near 100 bits whatever the query count (measured 98–101 conjectured, 74 proven) |
| Blowup / queries / query grinding | 256 / 14 / 20 bits | q = ⌈(128 − 20) / 8⌉ = 14; fewer queries mean fewer Merkle paths |
| Grinding at batch, commit, OOD challenges | 8 / 8 / 8 bits | Without them the calculator's batching and DEEP terms fall below 128 (measured) |
| FRI arity / final polynomial | 8 / 32 (withdraw 64) | One fewer FRI round for the smallest circuit |
| Merkle hash | Keccak-256 (syscall on Solana) | 128-bit collision floor |
| Merkle salt | 5 BabyBear elements ≈ 154.5 bits | Plonky3 asks for salt at least the security target ([hiding_mmcs.rs](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/hiding_mmcs.rs)) |

## Why the conjectured figure is not enough for mainnet

Capacity-regime proximity is a conjecture: the WHIR reference implementation calls it "conjectural" with known counterexamples in general ([worldfnd/whir README](https://github.com/worldfnd/whir/blob/main/README.md)), and the calculator's random-words variant rests on [ePrint 2025/2010](https://eprint.iacr.org/2025/2010) and is unproven for this use. 2⁷⁵ is far from practical today, but it is short of a 128-bit claim. pqcb states both numbers plainly and treats proven 128 as a mainnet requirement.

## Path to proven 128

| Option | Proven / conjectured | Proof bytes T / A / W | Effect |
| --- | --- | --- | --- |
| Today | 75 / 128 | 41,695 / 44,517 / 34,069 (mean of 20) | 12 / 12 / 10 transactions on devnet |
| Degree-8 extension, blowup 128, 32 queries, grinding 20 | **128 / 128** | 141,342 / 147,870 / 125,109 (one proof each, off-chain) | 3.0–3.7× the bytes, so correspondingly more transactions (not measured on-chain); needs a larger verifier session layout |
| Aggregation (many users' proofs in one recursive proof) | 128 target per layer | ~283 KB per batch, any batch size (non-ZK proxy) | Spreads the larger proofs over many transfers ([Aggregation](./aggregation.md)) |

## Open cryptographic questions on the demo's proof format

The devnet demo runs two changes to Plonky3's proof format ([Plonky3 changes](./plonky3-changes.md)). **The answers below are a theoretical analysis against the textbook, not reviewed by a cryptographer.** "The book" is A. Chiesa and E. Yogev, [*Building Cryptographic Proofs from Hash Functions*](https://raw.githubusercontent.com/hash-based-snargs-book/hash-based-snargs-book/main/snargs-book.pdf).

1. **Does the Merkle hiding bound hold with one salt per leaf, when a leaf holds the rows of several matrices?** Yes, within the book's model. The book's hiding Merkle tree uses one salt per leaf over an arbitrary leaf alphabet Σ (§18.1). For a bounded number t of oracle queries, the single-commitment bound t/2ˢ does not depend on message length (Lemma 17.3.1). Root plus q opened leaves hide the rest up to q·ℓ·t/2ˢ + q·ℓ·t/2^(2σ) (Lemma 18.6.3; ℓ leaves, s-bit salt, σ-bit digest). With q = 14, ℓ = 2¹⁹ and s ≈ 154.5, the largest tree's term is about t·2⁻¹³¹·⁷: about 130 bits of average-case and 65 bits of worst-case hiding in the book's §28.2 terms, as for every single-salt tree upstream already uses.
2. **Does committing the masking polynomial R before the first challenge change Fiat–Shamir soundness?** No, by a generic argument: moving a prover message to an earlier prover turn cannot raise any round's round-by-round error (book Defs. 31.1.1–31.1.2), so Thm 31.2.1 and Thm 25.2.1 give the same bound. Soundness never needs R independent of the challenge. A sketch of round-by-round soundness for DEEP-ALI by [Block et al., ASIACRYPT 2023](https://eprint.iacr.org/2023/1071) has the same structure: an extra unconstrained oracle enters only the batched proximity test.
3. **Does sharing one leaf and salt between the trace and R change zero knowledge?** No. The book's Thm 26.2.1 splits the ZK error into the IOP's honest-verifier ZK error plus one Merkle term per tree. The honest-verifier view is distributed exactly as upstream (same R, same opened rows and points); the Merkle term is question 1's, with one tree fewer. Plonky3's opening budget (N ≥ 2·(q + D·points) per masked polynomial) still holds: 48 / 38 / 38 required against trace heights 256–1,024.

**Shared with upstream Plonky3, not introduced by the changes:** one Keccak-256 instance serves every tree and the transcript, where the book models separate oracles (Construction 25.1.1); the transcript absorbs no Fiat–Shamir salt (book Thm 26.2.1's t/2^(s_FS) term); salts come from a seeded ChaCha12 generator. Plonky3 cites [Haböck and Al Kindi, ePrint 2024/1037](https://eprint.iacr.org/2024/1037) §4.2 for its masking budget, and [ePrint 2024/1553](https://eprint.iacr.org/2024/1553) Theorems 2–3 for its round-by-round "proven" bound; whether those theorems model the ZK protocol with R is unverified for upstream and for the demo alike.

> [!TIP]
> **How to verify**
> - Reproduce the calculator: `p3_uni_stark::ConjecturedSecurity::compute_from_params` and `ProvenSecurity::compute_from_proof` (Plonky3 0.8.0) with blowup 256, 14 queries, query grinding 20, batch/commit/OOD grinding 8, degree-5 BabyBear extension, 5 random codewords, collision 128.
> - Formulas: [`p3-security` source](https://github.com/Plonky3/Plonky3/tree/v0.8.0/security) (`fri.rs` query and LDR terms, `assumption.rs` regimes); [uni-stark `security.rs`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/uni-stark/src/security.rs).
> - Book lemmas: Chiesa–Yogev PDF, §17.3, §18.1, §18.6, §28.2, Ch. 25, 26, 31.

## Resources

- A. Chiesa, E. Yogev. *Building Cryptographic Proofs from Hash Functions.* PDF build 2026-03-25. [PDF](https://raw.githubusercontent.com/hash-based-snargs-book/hash-based-snargs-book/main/snargs-book.pdf). Lemma 17.3.1 (p. 181); §18.1 construction (pp. 184–186); Lemmas 18.6.1, 18.6.3 (pp. 212–213); Construction 25.1.1, Thm 25.2.1 (pp. 274–278); Thm 26.2.1 (p. 297); §28.2 (pp. 312–315); Defs. 31.1.1–31.1.2, Thm 31.2.1 (pp. 382–388).
- StarkWare. *ethSTARK Documentation.* [ePrint 2021/582](https://eprint.iacr.org/2021/582).
- E. Ben-Sasson, D. Carmon, U. Haböck, S. Kopparty, S. Saraf. *On Proximity Gaps for Reed–Solomon Codes.* 2025. [ePrint 2025/2055](https://eprint.iacr.org/2025/2055).
- Q. Dao, S. D. Kominers, J. Thaler. *Reed-Solomon Codes Beyond Johnson.* 2026. [ePrint 2026/2056](https://eprint.iacr.org/2026/2056).
- B. E. Diamond, A. Gruen. *On the Distribution of the Distances of Random Words.* 2025. [ePrint 2025/2010](https://eprint.iacr.org/2025/2010).
- A. R. Block, A. Garreta, J. Katz, J. Thaler, P. R. Tiwari, M. Zając. *Fiat-Shamir Security of FRI and Related SNARKs.* ASIACRYPT 2023. [ePrint 2023/1071](https://eprint.iacr.org/2023/1071), §2.5.
- U. Haböck, Al Kindi. *A note on adding zero-knowledge to STARKs.* [ePrint 2024/1037](https://eprint.iacr.org/2024/1037), §4.2 (not checked against the budget formula).
- S. Atapoor, C. Delpech de Saint Guilhem, Al Kindi. *STARK-based Signatures from the RPO Permutation.* [ePrint 2024/1553](https://eprint.iacr.org/2024/1553), Thms 2–3 (cited by Plonky3; not checked).
- worldfnd WHIR: [README](https://github.com/worldfnd/whir/blob/main/README.md) (capacity regime described as conjectural).
- Plonky3 v0.8.0: [`p3-security`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/security), [`uni-stark/src/security.rs`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/uni-stark/src/security.rs), [`hiding_mmcs.rs`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/hiding_mmcs.rs), [`hiding_pcs.rs`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/fri/src/hiding_pcs.rs).

*Last checked: 2026-12-23*
