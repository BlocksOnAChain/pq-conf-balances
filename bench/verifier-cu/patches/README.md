# Local Plonky3 0.8.0 patches (verifier workspace)

Used only by `bench/verifier-cu` through `[patch.crates-io]` (`bench/verifier-cu/Cargo.toml:15`),
which includes the deployed on-chain verifier program. The root workspace (the pqcb program), the
prover and the SDK keep using the unpatched crates.io releases. See docs/DECISIONS.md D-033 and D-049.

| Crate | Change | Why | Effect on verification |
| --- | --- | --- | --- |
| `p3-util` 0.8.0 | `apply_to_chunks`: `buf.get_unchecked(..n).assume_init_ref()` becomes the equivalent pointer cast `&*(... as *const [MaybeUninit<u8>] as *const [u8])` | `<[MaybeUninit<T>]>::assume_init_ref` is unstable on the SBF toolchain's rustc 1.89 (platform-tools v1.52/v1.54): `error[E0658]: use of unstable library feature maybe_uninit_slice` | None. Same operation on the same initialised prefix |
| `p3-uni-stark` 0.8.0 | `verify_with_preprocessed` now calls a private `verify_inner(..., None)`. New additive `verify_with_log_quotient_chunks(config, air, proof, pubs, log_q)` calls `verify_inner(..., Some(log_q))`; that value replaces the one call to `get_log_num_quotient_chunks_for_domain` | Measurement variant: the symbolic AIR pass recurses past SBF's 64-frame call-depth limit for the apply circuit, and it costs 5.6–9.4M CU for withdraw/transfer | None for `verify` (identical path with `None`). The variant skips only the re-derivation of an AIR constant; every proof check is unchanged. The harness computes `log_q` natively with the same function and checks it against the on-chain symbolic value where that runs |
| `p3-uni-stark` 0.8.0 (also) | Under `--cfg p3_hoist_zv`, `Z_j(zeta)` is evaluated once per quotient chunk domain instead of once per (i, j) pair. `process_preprocessed_trace`, `prepare_opening_claims` and `OpeningClaims` (with its fields) become `pub` | Saves verifier compute; the streaming verifier calls these steps one unit at a time across transactions | None. Same products in the same field; the visibility change touches no code |
| `p3-keccak` 0.8.0 | Under `--cfg p3_keccak_syscall` on `target_os = "solana"`, `Keccak256Hash` hashes through the `sol_keccak256` syscall (declared with `solana-define-syscall` 5.4, a Solana-target dependency added to `Cargo.toml`) instead of `tiny-keccak` | Keccak in program code costs far more compute than the syscall | None. The syscall computes the same legacy Keccak-256 digest |
| `p3-matrix` 0.8.0 | Under `--cfg p3_sparse_dot` on `target_os = "solana"`, `columnwise_dot_product` uses a scalar loop that skips zero matrix entries | Much cheaper for the sparse periodic selector columns | None. Zero entries add nothing to the sum |
| `p3-challenger` 0.8.0 | `fs/pattern/sequence.rs`: under `--cfg p3_fast_pattern_hash`, `pattern_hash` writes the transcript-pattern bytes directly instead of `format!("{p:#}")` | `core::fmt` rendering on every call cost about a quarter of verifier unit T on SBF (D-039) | None. Identical bytes, so the same Keccak-256 digest and transcript; `streaming/tests/pattern_render.rs` checks byte equality natively and runs in CI |

`scripts/build-verifier.sh` and `run-stream.sh` set `--cfg p3_keccak_syscall --cfg p3_sparse_dot --cfg p3_hoist_zv --cfg p3_fast_pattern_hash`. The SBF build also needs:

- `RUSTFLAGS='--cfg getrandom_backend="unsupported"'`. `pqcb-circuits` depends on getrandom 0.4
  for prover entropy, and getrandom has no Solana backend. The verifier never draws randomness.
- `tracing` with `max_level_off`. Otherwise p3's `#[instrument]` callsite statics land in
  writable `.data.*` sections, and the loader rejects them with "Section or symbol name
  `.data._ZN12p3_un` is longer than `16` bytes".
