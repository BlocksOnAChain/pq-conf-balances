# Plonky3 changes

pqcb uses [Plonky3](https://github.com/Plonky3/Plonky3) 0.8.0. The devnet demo builds it with seven local changes, all kept as patched copies of the crates in `bench/verifier-cu/patches/` and applied through `[patch.crates-io]` (the full table is in `bench/verifier-cu/patches/README.md`).

- **Five verifier patches** change no proof and no verdict. They make the on-chain verifier build and run cheaply on Solana.
- **Two proof-format changes** make proofs smaller: one salt per Merkle leaf, and the randomisation polynomial committed in the trace tree. They change what a proof contains, so the prover, the browser WASM and the on-chain verifier all use them.

> [!WARNING]
> The two proof-format changes are in the **devnet demo only**. They are a recorded exception to the rule that pqcb does not patch third-party code (DECISIONS D-049, D-058, D-075). No cryptographer has reviewed them. The mainnet design basis stays the unmodified Plonky3 0.8.0 proof format.

| Change | Crate (file) | Changes proofs? | Built into |
| --- | --- | --- | --- |
| Unstable call replaced | `p3-util` (`lib.rs`, `apply_to_chunks`) | No | On-chain verifier |
| Verify variant, hoisted vanishing polynomial, public helpers | `p3-uni-stark` (`verifier.rs`) | No | On-chain verifier (and, since the transcript change below, every build) |
| Keccak through the syscall | `p3-keccak` (`lib.rs`) | No | On-chain verifier |
| Sparse dot product | `p3-matrix` (`lib.rs`) | No | On-chain verifier |
| Transcript-pattern bytes without `format!` | `p3-challenger` (`fs/pattern/sequence.rs`) | No | On-chain verifier |
| One salt per Merkle leaf | `p3-merkle-tree` (`hiding_mmcs.rs`) | **Yes** | Prover, WASM, on-chain verifier |
| Randomisation polynomial in the trace tree | `p3-commit` (`pcs/univariate.rs`), `p3-fri` (`hiding_pcs.rs`), `p3-uni-stark` (`prover.rs`, `verifier.rs`, `transcript.rs`, `config.rs`) | **Yes** | Prover, WASM, on-chain verifier |

## The five verifier patches

These five predate the proof-format changes (D-033, D-039, D-049). They are equivalences: each computes exactly what the released code computes. A differential run against the crates.io releases (with only the two proof-format changes applied, so the formats match) found 0 mismatches over 4,602 corpus cases (`stage3c."3c.2".gates.refcheck` in `bench/results.json`). Three of them only act under a `--cfg` flag that `scripts/build-verifier.sh` sets for the Solana build.

### Unstable call replaced (`p3-util`)

- **What changed.** In `apply_to_chunks`, `<[MaybeUninit<u8>]>::assume_init_ref` becomes the equivalent pointer cast.
- **Why.** The call is an unstable library feature on the Solana toolchain's rustc 1.89 (error E0658), so the verifier does not compile without it (D-033).
- **Effect on pqcb.** None on behaviour: the same operation on the same initialised bytes.
- **What it improves.** It makes the on-chain verifier build at all. There is nothing to measure.
- **Downsides and risks.** Very small: a one-line equivalence that must be re-applied on every Plonky3 upgrade.

### Verify variant, hoisted vanishing polynomial, public helpers (`p3-uni-stark`)

- **What changed.**
  - A new `verify_with_log_quotient_chunks` takes the number of quotient chunks as an argument. That number is a constant of the AIR, never of the proof. `verify` itself is unchanged.
  - Under `--cfg p3_hoist_zv`, the vanishing polynomial of each quotient-chunk domain is evaluated at zeta once instead of once per pair of domains.
  - `prepare_opening_claims`, `process_preprocessed_trace` and `OpeningClaims` become `pub`.
- **Why.** Plonky3 re-derives the chunk count on every call by evaluating the AIR symbolically. On Solana that pass exceeds the 64-frame call depth for apply, and it is expensive for the others. The streaming verifier runs the verification in units across transactions, so it needs the opening-claim steps as public functions.
- **Effect on pqcb.** The streaming verifier calls the public steps one unit at a time. The chunk count is computed natively with the same function and pinned.
- **What it improves.** In the first on-chain measurement (an older parameter set), the unmodified `verify` failed for apply with "exceeded max BPF to BPF call depth", and transfer cost 20,414,118 CU. With the variant, apply ran in 15,024,764 CU and transfer in 11,052,958 CU (`onchain_verifier_cu.instructions.*` in `bench/results.json`). The hoisting has no separate measurement in `bench/results.json`.
- **Downsides and risks.** A wrong pinned chunk count would make the verifier check the wrong quotient layout. The count comes from the same Plonky3 function, run natively, and the harness checks it against the on-chain symbolic value where that runs.

### Keccak through the syscall (`p3-keccak`)

- **What changed.** Under `--cfg p3_keccak_syscall` on the Solana target, `Keccak256Hash` calls Solana's `sol_keccak256` syscall instead of `tiny-keccak`.
- **Why.** Keccak in program code costs far more compute than the syscall.
- **Effect on pqcb.** Every Merkle hash and transcript hash in the on-chain verifier goes through the syscall. The digest is the same legacy Keccak-256.
- **What it improves.** In the first on-chain measurement, a pure-Rust Keccak build cost 38,993,536 CU for transfer against 20,414,118 CU with the syscall (`onchain_verifier_cu.instructions.transfer` in `bench/results.json`).
- **Downsides and risks.** Low: it relies on the syscall computing the same digest, which the differential checks confirm on every proof.

### Sparse dot product (`p3-matrix`)

- **What changed.** Under `--cfg p3_sparse_dot` on the Solana target, `columnwise_dot_product` uses a scalar loop that skips zero entries.
- **Why.** The periodic selector columns the verifier evaluates are mostly zero.
- **Effect on pqcb.** The same sum, computed with fewer multiplications.
- **What it improves.** Verifier compute. There is no separate measurement in `bench/results.json`.
- **Downsides and risks.** Low: zero entries add nothing to the sum.

### Transcript-pattern bytes without `format!` (`p3-challenger`)

- **What changed.** Under `--cfg p3_fast_pattern_hash`, `pattern_hash` writes the transcript-pattern bytes directly instead of rendering them with `format!`.
- **Why.** Formatting cost about a quarter of verifier unit T on Solana (D-039; there is no separate measurement in `bench/results.json`).
- **Effect on pqcb.** The same bytes, so the same Keccak-256 digest and the same transcript. `streaming/tests/pattern_render.rs` checks byte equality in CI.
- **Downsides and risks.** Low: the byte-equality test guards it.

## One salt per Merkle leaf

- **What changed.** In `p3-merkle-tree` (`src/hiding_mmcs.rs`), the hiding Merkle commitment adds the fresh random salt (5 BabyBear elements) only to the last matrix of each height, instead of to every matrix. Openings carry one salt per height group instead of one per matrix. The verifier derives the same groups from the matrix heights, requires exactly one salt per group and hashes it into the leaf before the unchanged Merkle check.
- **Why.** Plonky3 hashes the rows of all same-height matrices into one leaf, so upstream puts one salt per matrix into each leaf. Each of our quotient leaves therefore carried **8 salts at the Stage 3b layout** (8 quotient chunks), and **16 before the degree-4 constraint change** (D-067). The textbook hiding construction needs **one** fresh salt per leaf, however large the leaf:
  - Chiesa and Yogev, *Building Cryptographic Proofs from Hash Functions* (v1.2, [PDF](https://raw.githubusercontent.com/hash-based-snargs-book/hash-based-snargs-book/main/snargs-book.pdf)), Ch. 18, build the hiding Merkle tree with one salt per leaf over an arbitrary leaf alphabet. Lemma 18.6.1 bounds an attacker's advantage against the root by ℓ·t / 2^s + ℓ·t / 2^(2σ) (ℓ leaves, t oracle queries, s-bit salt, σ-bit digest), and Lemma 18.6.3, root plus q opened leaves, by q·ℓ·t / 2^s + q·ℓ·t / 2^(2σ) (q = 14 queries here, about 3.8 bits more): the bound depends on the salt length and the number of leaves, not on the leaf size.
  - Miden VM's hiding design ([PR #4296](https://github.com/0xMiden/miden-vm/pull/4296), open) adds "four fresh salt elements to each private leaf", with a written bound. libiop also uses one salt per leaf ([merkle_tree.hpp#L63-L75](https://github.com/scipr-lab/libiop/blob/a2ed2ec2f3e85f29b6035951553b02cb737c817a/libiop/bcs/merkle_tree.hpp#L63-L75)).
  - We found no security reason in Plonky3 for per-matrix salts; the layout reuses the plain Merkle code. Upstream does treat hiding as fragile ([#2438](https://github.com/Plonky3/Plonky3/pull/2438)), and an unsalted group would leak data while proofs still verify. The open issue [#2590](https://github.com/Plonky3/Plonky3/issues/2590) concerns another component: `p3-batch-stark` sends per-AIR LogUp terminals unmasked. pqcb does not use batch-stark, and the issue states "The trace, quotient and FRI masking are otherwise sound".

  The sources and the full argument are in `docs/research/p1-p2-plonky3.md` and DECISIONS D-075.
- **Effect on pqcb.** Every tree (trace and randomisation polynomial, quotient, FRI layers) still gets exactly one fresh salt per hashed leaf, drawn from the operating system's random source. The proof format changes, so the verifying-key label gains `-lay1`, later `-lay2` (`PLONKY3_LAYOUT` in `circuits/src/params.rs`). `pqcb-circuits` checks at compile time that the patched crate is in use.
- **What it improves.** It removes 2,058 bytes of quotient salts per proof (`stage3c."3c.1".layout.quotient_salt_bytes_per_proof`). Mean proof size drops by 1,711 / 2,082 / 1,975 bytes for transfer / apply / withdraw, and the quotient Merkle check (the most expensive Merkle unit) by about 42k–46k CU (`stage3c."3c.1".kinds` against `stage3b."3b.5".kinds.*.unit_max_cu`).
- **Downsides and risks.**
  - A missing or constant salt would still verify: binding does not depend on the salt. Tests can therefore only pin the shape (exactly one salt per group, each bound into its leaf), not that each salt is fresh. The guarantee rests on a written argument (D-075), checked by an independent code review, not by a cryptographer.
  - Applying Lemma 18.6.3 with a leaf made of one height group's rows is our reading of the book; no cryptographer has confirmed it for Plonky3's leaf hash.
  - See also [What both changes cost](#what-both-changes-cost).

## Randomisation polynomial in the trace tree

- **What changed.** In zero-knowledge mode Plonky3 commits a random polynomial R, which masks the FRI batch, in its own Merkle tree after the quotient, with its own transcript step. The change commits R as a second matrix in the trace's tree, before the first challenge:
  - `p3-commit` (`pcs/univariate.rs`): a new default method `commit_with_randomization`.
  - `p3-fri` (`hiding_pcs.rs`): `HidingFriPcs` implements it. The trace is randomised exactly as before and R is drawn exactly as before, with the same budget checks and random source, then both go into one tree.
  - `p3-uni-stark`: the prover commits through it; the verifier reads R's claim as matrix 1 of the trace round and rejects a proof that carries a separate R commitment; the transcript labels its first step `trace_random_commitment` and drops the step after the quotient.
- **Why.** [PR #643](https://github.com/Plonky3/Plonky3/pull/643), which added Plonky3's ZK mode, gives no reason for the separate tree; its "for simplicity" refers to doubling the trace, doubling the quotient chunks and committing D base-field random polynomials instead of one extension-field R. The separate tree costs a second authentication path and a second salt at every query. Miden VM commits its mask alongside other polynomials, a similar layout ([PR #4296](https://github.com/0xMiden/miden-vm/pull/4296)).
- **Effect on pqcb.** A proof has two input batches instead of three (trace + R, quotient), and the transcript order differs from upstream, so the verifying-key label ends in `-lay2`. R is now fixed before every challenge; upstream fixed it after the first. The streaming verifier keeps its generic batch handling; its unit cost bounds were refit.
- **What it improves.** Mean proof size drops by a further 6,595 / 6,629 / 5,772 bytes for transfer / apply / withdraw, and the sum of the per-unit compute maxima by about 0.34M–0.38M CU per proof (`stage3c."3c.2".kinds`, `proof_bytes_mean_delta_vs_3c1` and `verifier_cu_per_proof` against `baseline_3c1`).
- **Downsides and risks.**
  - Moving a prover message before a challenge only removes freedom from the prover in the interactive protocol, but nobody has checked formally that the Fiat–Shamir soundness bound Plonky3's calculator assumes carries over unchanged (D-076).
  - The hiding budget per matrix is unchanged and still met (48 / 38 / 38 required against 512 / 1,024 / 256 rows), but whether opening two matrices under one salted leaf changes the hiding bound is not proven (D-076).
  - The prover has test-only variants behind the `pqcb-negative-tests` feature, which is enabled only as a test dependency and never in the on-chain program or the WASM.
  - See also [What both changes cost](#what-both-changes-cost).

## What both changes cost

- **A demo-only exception.** pqcb's rule is to use third-party code as released (D-049, D-058). These two changes are a recorded exception for the devnet demo (D-075), approved by the project owner. The mainnet design basis stays the unmodified Plonky3 0.8.0 proof format; reaching these savings on mainnet would need the changes upstream.
- **No cryptographer review.** The security arguments are written down with code references (D-075, D-076) and passed an independent code review, but no cryptographer has reviewed them. The open items are the two above: Lemma 18.6.3 with one height group per leaf, and the Fiat–Shamir bound and hiding bound for the shared trace + R tree. A later theoretical pass found no weakening against upstream on any of them, by short arguments against the book (D-077); these too are not reviewed by a cryptographer.
- **Model assumptions shared with upstream.** Not introduced by these changes: one Keccak-256 instance serves every Merkle tree and the Fiat–Shamir transcript, where the book models separate random oracles; the transcript absorbs no Fiat–Shamir salt; salts come from ChaCha12 (`StdRng`) with related seeds.
- **No longer the upstream format.** The proofs no longer match upstream Plonky3. Plonky3-recursion expects one salt per matrix ([PR #484](https://github.com/Plonky3/Plonky3-recursion/pull/484)) and R as its own commitment ([stark_layout.rs#L14](https://github.com/Plonky3/Plonky3-recursion/blob/3a69ba61f713c8400b14eb3d8f0e52caa13512c7/recursion/src/input_contract/stark_layout.rs#L14)), so these proofs would not plug into future upstream aggregation or recursion without the same changes upstream.
- **Maintenance.** Every Plonky3 upgrade must re-apply all seven changes and, before it ships, rerun the parse, native and SBF differentials at 0 mismatches (D-072). The proof-format changes also need their negative tests (`p1_layout`, `p2_transcript`, `p2_r_batch`) and the written arguments re-checked against the new code.

Measured costs of the current proofs, with both changes in, are on [Costs and limits](/docs/concepts/costs-and-limits/) and [Proof system](/docs/concepts/proof-system/).
