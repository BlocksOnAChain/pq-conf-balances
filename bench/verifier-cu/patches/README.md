# Local Plonky3 0.8.0 patches

The first five patches below are used only by `bench/verifier-cu` through `[patch.crates-io]`
(`bench/verifier-cu/Cargo.toml`), which includes the deployed on-chain verifier program. They do
not change any proof or verdict. See docs/DECISIONS.md D-033 and D-049. Since Stage 3c.2 (D-076) the
`p3-uni-stark` patch also carries P2 and is therefore applied in the root workspace and refcheck too;
its five-patch parts stay cfg-gated (`p3_hoist_zv`, set only by the SBF build scripts) or
visibility-only/additive, so they still change no proof or verdict there.

The sixth, `p3-merkle-tree` (P1, Stage 3c.1, D-075), and the P2 changes of Stage 3c.2 (D-076: new
patches `p3-commit` and `p3-fri`, plus P2 code added to the existing `p3-uni-stark` patch) change the
proof format. The paragraph below applies to all of them.

`p3-merkle-tree` (P1) changes the proof format. It is a devnet-demo
exception to D-049/D-058, approved by the user on 2026-12-22, and it is not the mainnet design: the
Stage 3b format (upstream Plonky3 0.8.0) stays the mainnet design basis. No cryptographer has
reviewed it. Because prover and verifier must agree on the format, it is patched in **every**
workspace that proves or verifies: the root `Cargo.toml` (circuits, the WASM `pqcb-prover` and so
the SDK, the CLI and services; the pqcb program does not link Plonky3), `bench/verifier-cu/Cargo.toml`
(the on-chain streaming verifier and its harnesses) and `bench/verifier-cu/refcheck/Cargo.toml`.
`pqcb-circuits` asserts the crate's `PQCB_SALT_PER_LEAF` marker at compile time
(`circuits/src/config.rs`), so a build against the unpatched crate fails instead of producing
incompatible proofs.

| Crate | Change | Why | Effect on verification |
| --- | --- | --- | --- |
| `p3-util` 0.8.0 | `apply_to_chunks`: `buf.get_unchecked(..n).assume_init_ref()` becomes the equivalent pointer cast `&*(... as *const [MaybeUninit<u8>] as *const [u8])` | `<[MaybeUninit<T>]>::assume_init_ref` is unstable on the SBF toolchain's rustc 1.89 (platform-tools v1.52/v1.54): `error[E0658]: use of unstable library feature maybe_uninit_slice` | None. Same operation on the same initialised prefix |
| `p3-uni-stark` 0.8.0 | (a) `verify_with_preprocessed` now calls a private `verify_inner(..., None)`. New additive `verify_with_log_quotient_chunks(config, air, proof, pubs, log_q)` calls `verify_inner(..., Some(log_q))`; that value replaces the one call to `get_log_num_quotient_chunks_for_domain`. (b) Under `--cfg p3_hoist_zv`, `Z_j(zeta)` is evaluated once per quotient chunk domain instead of once per (i, j) pair. `process_preprocessed_trace`, `prepare_opening_claims` and `OpeningClaims` (with its fields) become `pub` | (a) Measurement variant: the symbolic AIR pass recurses past SBF's 64-frame call-depth limit for the apply circuit, and it costs 5.6–9.4M CU for withdraw/transfer. (b) Saves verifier compute; the streaming verifier calls these steps one unit at a time across transactions | (a) None for `verify` (identical path with `None`). The variant skips only the re-derivation of an AIR constant; every proof check is unchanged. The harness computes `log_q` natively with the same function and checks it against the on-chain symbolic value where that runs. (b) None. Same products in the same field; the visibility change touches no code |
| `p3-keccak` 0.8.0 | Under `--cfg p3_keccak_syscall` on `target_os = "solana"`, `Keccak256Hash` hashes through the `sol_keccak256` syscall (declared with `solana-define-syscall` 5.4, a Solana-target dependency added to `Cargo.toml`) instead of `tiny-keccak` | Keccak in program code costs far more compute than the syscall | None. The syscall computes the same legacy Keccak-256 digest |
| `p3-matrix` 0.8.0 | Under `--cfg p3_sparse_dot` on `target_os = "solana"`, `columnwise_dot_product` uses a scalar loop that skips zero matrix entries | Much cheaper for the sparse periodic selector columns | None. Zero entries add nothing to the sum |
| `p3-challenger` 0.8.0 | `fs/pattern/sequence.rs`: under `--cfg p3_fast_pattern_hash`, `pattern_hash` writes the transcript-pattern bytes directly instead of `format!("{p:#}")` | `core::fmt` rendering on every call cost about a quarter of verifier unit T on SBF (D-039) | None. Identical bytes, so the same Keccak-256 digest and transcript; `streaming/tests/pattern_render.rs` checks byte equality natively and runs in CI |
| `p3-merkle-tree` 0.8.0 (P1, D-075) | `hiding_mmcs.rs`: `MerkleTreeHidingMmcs` adds `SALT_ELEMS` fresh CSPRNG salt columns only to the last matrix of each height (in input order, `salt_carriers`) instead of to every matrix; the other matrices get a zero-width `SaltColumns` block. Openings carry one salt per height group (`salts[g]`, `salts[q][g]`) instead of one per matrix; `verify_batch` / `verify_multi_batch` derive the same carriers from the matrix heights, require exactly one salt per group and re-attach it before the unchanged inner Merkle check. New public items: `salt_carriers`, `SaltColumns`, `PQCB_SALT_PER_LEAF`. Three new unit tests (`p1_*`). Salt length unchanged (5 elements) | The inner tree hashes the rows of all same-height matrices into one leaf (`merkle_tree.rs` `MerkleTree::new`), so upstream puts k salts into a leaf built from k matrices; our quotient leaves held 8. One salt per leaf is the textbook hiding construction (Chiesa–Yogev Ch. 18, one salt per leaf over any leaf alphabet). Smaller proofs (bench/results.json `stage3c."3c.1"`) | **Changes the proof format** (fewer salts) and the vk label (`-lay1`, `circuits/src/params.rs` `PLONKY3_LAYOUT`). Binding and soundness are unchanged (salts affect hiding only). Hiding rests on every hashed leaf still holding one fresh salt; a missing or constant salt would still verify, so tests cannot catch it: the argument is written in D-075. No longer matches upstream Plonky3, so it would not plug into upstream aggregation/recursion (Plonky3-recursion reads per-matrix salts) |

| `p3-commit` 0.8.0 (P2, D-076) | `pcs/univariate.rs`: new default method `UnivariateStarkPcs::commit_with_randomization(evaluations, randomization_domains)` (default: `Pcs::commit(evaluations)`, i.e. no `R`, for non-hiding PCSs). New marker `PQCB_R_WITH_TRACE` | The uni-stark prover needs the PCS (which owns the RNG) to commit the trace and `R` in one tree | **Part of P2, changes the proof format** (see the `p3-uni-stark` P2 row) |
| `p3-fri` 0.8.0 (P2, D-076) | `hiding_pcs.rs`: `HidingFriPcs` overrides `commit_with_randomization`: the trace matrices randomized exactly as in `commit`, then one `R` matrix per domain drawn exactly as in `get_opt_randomization_poly_commitment` (`domain.size()` rows of `num_random_codewords + D` uniform values), same budget checks and RNG, committed in **one** inner tree. New marker `PQCB_R_WITH_TRACE`. Verification code unchanged (it already handles several matrices per round and checks the hiding budget per matrix) | Same | Same |
| `p3-uni-stark` 0.8.0, P2 part (D-076) | `prover.rs`: under ZK the trace is committed with `commit_with_randomization` (`R` = matrix 1 of the trace tree); no separate `R` tree; the trace round opens `[trace at zeta (, zeta_next)], [R at zeta]`; `commitments.random` is `None`. `verifier.rs`: `R`'s claim is matrix 1 of the trace round; a proof with `commitments.random` present is rejected (`RandomizationError`). `transcript.rs`: `StarkShape::randomization_in_trace` (set by `new`); under ZK the first step is labelled `trace_random_commitment` and the randomisation step after the quotient is gone, so `R` is bound before `alpha` and the pattern fingerprint differs from upstream. `config.rs`: `StarkOpeningLayout::new` = trace 0, quotient 1, preprocessed 2. New marker `PQCB_R_WITH_TRACE`; 3 new transcript unit tests (`p2_*`). Test-only, behind the `pqcb-negative-tests` feature (enabled only as a dev-dependency of the streaming crate): `prove_with_r_layout_for_negative_tests` with `RLayout::{SeparateTree, P2TreeOldOrder}` to build proofs the verifier must reject | Upstream gives `R` its own tree "for simplicity" (Plonky3 PR #643), which costs an extra authentication path and salt per query. Miden VM commits its DEEP mask alongside the chunks (P2-like). Smaller proofs (bench/results.json `stage3c."3c.2"`) | **Changes the proof format** (one input batch fewer, no `R` commitment), the transcript order and the vk label (`-lay2`). Soundness argument and opening budget in D-076 (not reviewed by a cryptographer). Like P1, no longer upstream-compatible; Plonky3-recursion expects `R` as its own commitment |

`p3-merkle-tree` needs no `--cfg` flag: P1 is always on where the patch is applied. P2 likewise needs
no flag. `pqcb-circuits` asserts all four markers at compile time (`circuits/src/config.rs`).

`scripts/build-verifier.sh` and `run-stream.sh` set `--cfg p3_keccak_syscall --cfg p3_sparse_dot --cfg p3_hoist_zv --cfg p3_fast_pattern_hash`. The SBF build also needs:

- `RUSTFLAGS='--cfg getrandom_backend="unsupported"'`. `pqcb-circuits` depends on getrandom 0.4
  for prover entropy, and getrandom has no Solana backend. The verifier never draws randomness.
- `tracing` with `max_level_off`. Otherwise p3's `#[instrument]` callsite statics land in
  writable `.data.*` sections, and the loader rejects them with "Section or symbol name
  `.data._ZN12p3_un` is longer than `16` bytes".
