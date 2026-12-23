# Changes to Plonky3 in the devnet demo

*Proposal · devnet demo · not audited*

> [!NOTE]
> **Verdict.** The demo builds [Plonky3](https://github.com/Plonky3/Plonky3) 0.8.0 with seven local changes. Five are verifier patches that change no proof and no verdict; they make an on-chain verifier possible and affordable on Solana. Two change the proof format: **one salt per hashed Merkle leaf** and **the masking polynomial R committed in the trace tree**. Together they cut proofs by 7.7–8.7 KB and about two transactions per operation. They are not upstream, not reviewed by a cryptographer, and not the basis for a mainnet design, which stays on the unmodified 0.8.0 format.

## Summary

| Change | Crate | Changes proofs? | Measured effect |
| --- | --- | --- | --- |
| Unstable call replaced | `p3-util` | No | Verifier compiles with Solana's toolchain |
| Verify variant with a pinned quotient-chunk count; public opening-claim helpers | `p3-uni-stark` | No | Apply verifiable at all; transfer 20.4M → 11.1M CU (first measurement, older parameters) |
| Keccak through `sol_keccak256` | `p3-keccak` | No | Transfer 39.0M → 20.4M CU (same measurement) |
| Sparse dot product | `p3-matrix` | No | Fewer multiplications on mostly-zero selector columns (not separately measured) |
| Transcript-pattern bytes written directly | `p3-challenger` | No | Removes `format!` from the transcript unit (not separately measured) |
| **One salt per hashed leaf** (P1) | `p3-merkle-tree` | **Yes** | −2,058 B of quotient salts; mean proof −1,711 / −2,082 / −1,975 B (T / A / W) |
| **R in the trace tree** (P2) | `p3-commit`, `p3-fri`, `p3-uni-stark` | **Yes** | Further mean −6,595 / −6,629 / −5,772 B; −0.34 to −0.38M CU per proof |

The five verifier patches are equivalences. A differential run against the crates.io releases (with only P1 and P2 applied, so formats match) found 0 mismatches over 4,602 corpus cases.

## One salt per hashed Merkle leaf (16 → 8 → 1)

**What upstream does.** In zero-knowledge mode Plonky3 salts every committed matrix ([hiding_mmcs.rs](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/hiding_mmcs.rs)), then hashes the rows of all same-height matrices into one leaf ([merkle_tree.rs](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/merkle_tree.rs)). A leaf therefore carries one salt per matrix, and every query opens all of them. pqcb's quotient polynomial is split into chunks of equal height:

- **16 salts per quotient leaf** with the original Poseidon2 constraints of degree 7 (16 quotient chunks);
- **8** after rewriting Poseidon2's x⁷ S-box with auxiliary columns so every constraint has degree ≤ 4 (8 chunks; same statement);
- **1** with P1: the salt goes only into the last matrix of each height group. The verifier derives the groups from the matrix heights, requires exactly one salt per group and hashes it into the leaf before the unchanged Merkle check.

**Why one salt is enough.**

- *The textbook construction uses one salt per leaf.* Chiesa and Yogev build the hiding Merkle tree with one fresh salt per leaf over an arbitrary alphabet Σ ([book](https://raw.githubusercontent.com/hash-based-snargs-book/hash-based-snargs-book/main/snargs-book.pdf), §18.1). The single-commitment hiding bound t/2ˢ does not depend on message length for a bounded attacker (Lemma 17.3.1). Root plus q opened leaves hide the rest up to **q·ℓ·t/2ˢ + q·ℓ·t/2^(2σ)** (Lemma 18.6.3): salt length and leaf count matter, leaf width does not. With q = 14, ℓ ≤ 2¹⁹ leaves and a 154.5-bit salt, the term is at most t·2⁻¹³¹·⁷ per tree.
- *Upstream already relies on single-salt trees.* The trace, R and FRI trees each hold one matrix per height, so they always had one salt per leaf. P1 adds one such tree (the quotient); P2 removes one (R). Net, the summed hiding term equals the upstream layout's.
- *Other hash-based systems do the same.* libiop stores every oracle on a domain in one leaf with one salt ([merkle_tree.hpp](https://github.com/scipr-lab/libiop/blob/a2ed2ec2f3e85f29b6035951553b02cb737c817a/libiop/bcs/merkle_tree.hpp#L63-L75)); Miden VM's hiding proposal adds "four fresh salt elements to each private leaf" ([PR #4296](https://github.com/0xMiden/miden-vm/pull/4296), open).
- *Plonky3 records no security reason for per-matrix salts;* the layout reuses the plain Merkle code. Hiding is treated as fragile upstream ([PR #2438](https://github.com/Plonky3/Plonky3/pull/2438) made hiding MMCSs mandatory in `HidingFriPcs`). The open [issue #2590](https://github.com/Plonky3/Plonky3/issues/2590) concerns `p3-batch-stark` sending LogUp terminals unmasked, which pqcb does not use; it states that "the trace, quotient and FRI masking are otherwise sound".

**Salt length.** Salts affect privacy only; binding, and so the 128 / 75-bit soundness rating, does not depend on them (book §17.1). Plonky3 asks for salt "at least the target security parameter"; pqcb uses 5 BabyBear elements, about 154.5 bits. One salt per leaf also makes longer salts cheap: under P1 a longer salt costs one element per opened leaf per tree, not one per matrix.

## The masking polynomial R in the trace tree

**What upstream does.** Plonky3's ZK mode commits a random polynomial R, which masks the batched FRI polynomial, in its own Merkle tree after the quotient. Each query opens a second authentication path and salt for it. [PR #643](https://github.com/Plonky3/Plonky3/pull/643), which added ZK mode, gives no reason for the separate tree; its "for simplicity" refers to doubling the trace and quotient chunks and using D base-field random polynomials.

**What P2 does.** R is drawn exactly as before and committed as a second matrix in the trace tree, before the first challenge. Proofs have two input batches (trace + R, quotient) instead of three; the transcript order differs from upstream, and a proof carrying a separate R commitment is rejected. This matches the textbook BCS construction, one tree per IOP round with the round's oracles in one leaf (book Construction 25.1.1); Miden commits its mask alongside other polynomials similarly.

**Why soundness and ZK are unaffected (argument, not reviewed).** Moving a prover message earlier only removes prover freedom; it cannot raise any round-by-round error (book Defs. 31.1.1–31.1.2, Thm 31.2.1, Thm 25.2.1). The honest-verifier view is distributed as upstream's, and Plonky3's opening budget per masked polynomial is unchanged (48 / 38 / 38 required against heights 256–1,024). Details: [Security level](./security-level.md#open-cryptographic-questions-on-the-demos-proof-format).

## Effect on pqcb (measured)

| | Upstream format | With P1 + P2 | Change |
| --- | --- | --- | --- |
| Mean proof bytes T / A / W (20 each) | 50,001 / 53,228 / 41,816 | 41,695 / 44,517 / 34,069 | −8,306 / −8,711 / −7,747 |
| Verifier transactions at 4 KB (LiteSVM, all flows) | 13–14 / 14–15 / 11–12 | 11–12 / 12 / 9–10 | about −2 |
| Verifier transactions at 12 KB (LiteSVM) | 5 / 6 / 4 | 4 / 5 / 4 | 0 to −1 |
| Security (Plonky3 calculator) | 128 / 75 | 128 / 75 | none (the calculator counts the same batched functions) |

## Upsides and downsides

| Upsides | Downsides |
| --- | --- |
| 16–19 % smaller proofs; about two fewer transactions per operation at 4 KB | The format diverges from upstream: [Plonky3-recursion](https://github.com/Plonky3/Plonky3-recursion) expects per-matrix salts ([PR #484](https://github.com/Plonky3/Plonky3-recursion/pull/484)) and R as its own commitment ([stark_layout.rs](https://github.com/Plonky3/Plonky3-recursion/blob/3a69ba61f713c8400b14eb3d8f0e52caa13512c7/recursion/src/input_contract/stark_layout.rs#L14)), so these proofs cannot feed upstream aggregation |
| Lower verifier compute (quotient Merkle unit −42k to −46k CU; R path gone) | No cryptographer has reviewed the arguments; the audit of Plonky3 does not cover them |
| Both changes are generic to any ZK uni-STARK and could be proposed upstream | A missing or constant salt would still verify, so tests can pin the shape (one salt per group) but not freshness |
| | Every Plonky3 upgrade must re-apply all seven changes and rerun parse, native and SBF differentials |

> [!TIP]
> **How to verify**
> - Compare upstream [`hiding_mmcs.rs`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/hiding_mmcs.rs) (salt per matrix), [`uni-stark/src/prover.rs`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/uni-stark/src/prover.rs) (separate R commitment) and [`transcript.rs`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/uni-stark/src/transcript.rs).
> - Count salt bytes in a postcard-serialised proof: for the quotient tree, 14 × (1 + g × (1 + 5 × 4)) + 1 bytes with g salts per leaf: g = 8 gives 2,367 B, g = 1 gives 309 B.
> - Book: Lemma 17.3.1 (p. 181), Lemma 18.6.3 (p. 213), Construction 25.1.1 (p. 274).

## Resources

- A. Chiesa, E. Yogev. *Building Cryptographic Proofs from Hash Functions.* [PDF](https://raw.githubusercontent.com/hash-based-snargs-book/hash-based-snargs-book/main/snargs-book.pdf). §17.1, Lemma 17.3.1; §18.1; Lemmas 18.6.1, 18.6.3; Construction 25.1.1; Thm 25.2.1; Thm 26.2.1; Defs. 31.1.1–31.1.2, Thm 31.2.1.
- E. Ben-Sasson, A. Chiesa, N. Spooner. *Interactive Oracle Proofs.* TCC 2016-B. [ePrint 2016/116](https://eprint.iacr.org/2016/116) (cited by Plonky3 for salted Merkle hiding).
- U. Haböck, Al Kindi. *A note on adding zero-knowledge to STARKs.* [ePrint 2024/1037](https://eprint.iacr.org/2024/1037).
- A. R. Block et al. *Fiat-Shamir Security of FRI and Related SNARKs.* ASIACRYPT 2023. [ePrint 2023/1071](https://eprint.iacr.org/2023/1071).
- Plonky3: [PR #643 "Zk treatment"](https://github.com/Plonky3/Plonky3/pull/643); [PR #2438](https://github.com/Plonky3/Plonky3/pull/2438); [issue #2590](https://github.com/Plonky3/Plonky3/issues/2590); v0.8.0 sources linked above.
- Plonky3-recursion: [PR #484](https://github.com/Plonky3/Plonky3-recursion/pull/484); [`stark_layout.rs` @ 3a69ba6](https://github.com/Plonky3/Plonky3-recursion/blob/3a69ba61f713c8400b14eb3d8f0e52caa13512c7/recursion/src/input_contract/stark_layout.rs#L14).
- libiop: [`merkle_tree.hpp` @ a2ed2ec](https://github.com/scipr-lab/libiop/blob/a2ed2ec2f3e85f29b6035951553b02cb737c817a/libiop/bcs/merkle_tree.hpp#L63-L75). Miden VM: [PR #4296](https://github.com/0xMiden/miden-vm/pull/4296).

*Last checked: 2026-12-23*
