# Proof system

The protocol uses [Plonky3](https://github.com/Plonky3/Plonky3) 0.8.0 uni-STARKs over the BabyBear field with a degree-5 extension for challenges, FRI commitments with Keccak-256 Merkle trees, and zero knowledge (`HidingFriPcs`).

## Configuration

{{config}}

Keccak-256 Merkle trees were chosen because Solana has a Keccak syscall.

**Security.** Plonky3 0.8.0's own soundness calculator (`p3-uni-stark` `ConjecturedSecurity` / `ProvenSecurity`, run by `circuits/tests/security.rs` in CI) gives each circuit **128 bits conjectured** and **75 bits proven** at these parameters. The conjectured figure rests on the random-words conjecture for Reed–Solomon proximity gaps; the proven figure uses only results with a published proof (Johnson-bound list decoding). The calculator reports the minimum over its terms, and its collision-resistance input is 128 (Keccak-256), so "128" means at least 128 on every other term, with no claimed margin above it.

How the parameters get there: the degree-5 field (about 154 bits) lifts the batch-combination and DEEP-ALI terms above 128. Blowup 256 with 14 queries (⌈(128 − 20) / 8⌉) and 20 bits of query grinding covers the low-degree test, and 8 bits of grinding at the batch-combination, FRI-commit and out-of-domain challenges cover the remaining terms. The test runs each circuit at its own parameters and fails the build if any circuit drops below 128 bits conjectured or 75 proven.

**Parameters per circuit (Stage 3b, D-068).** Each circuit picks its parameters through `params_for(kind)` in `circuits/src/params.rs`; the prover, the on-chain verifier and the SDK all use it. Transfer and apply: blowup 256, 14 queries, final FRI polynomial 32. Withdraw: the same, with a final FRI polynomial of 64, so its FRI stops after one fold round instead of two. Merkle-leaf salts are 5 BabyBear elements (`SALT_ELEMS` in `circuits/src/config.rs`). Stage 1 to 3a used one parameter set for all three circuits: blowup 128, 16 queries, final polynomial 32 and 4-element salts (D-038, D-039).

**vk hash.** A mint stores one vk hash per circuit: `keccak256("pqcb/vk/v2/{kind}/{label}")`. The label names the FRI and grinding parameters, the query count, the security target, the salt size, the number of random codewords, the challenge-field degree and the AIR revision (2 since Stage 3b), for example `keccak256-b256-g20-a8-c0-f5-p8.8.8-q14-t128-s5-z5-e5-air2` for transfer (`vk_label_of` in `circuits/src/params.rs`; the hashes are `VK` in `sdk/src/verifier-params.ts`). Up to Stage 3a the preimage was `pqcb/vk/v1/{kind}/{parameter label}`, which did not name the AIR or the salt (D-068).

Earlier parameters (degree-4 field, blowup 32, 22 queries, no site grinding) were described here as "128-bit under the ethSTARK conjecture" (log₂ blowup × queries + grinding bits). The same calculator gives them 98–101 bits conjectured and 74 proven: the ethSTARK formula leaves out the batch-combination and DEEP-ALI terms, which the roughly 124-bit degree-4 field capped near 100 bits whatever the query count (D-038).

**Cost of the 128-bit parameters (Stage 1).** Browser proving is slower: median of 5 runs in headless desktop Chrome, transfer 1.4 s, apply 2.6 s, withdraw 0.7 s, against 0.4 / 0.9 / 0.5 s with the earlier parameters on the same machine, and Chrome's memory rises by about 450 MB while proving, against about 130 MB (`browser_prove_bench` in `bench/results.json`). Proofs are slightly smaller and each operation takes fewer transactions (final FRI polynomial 32, D-039). Phones are not measured.

**Cost of the Stage 3b parameters.** Blowup 256 makes proofs smaller but proving slower. Median of 5 runs in headless desktop Chrome on one Apple M4 machine (`stage3b."3b.2".browser` in `bench/results.json`): transfer 2,041 ms, apply 3,804 ms, withdraw 923 ms, against 1,363 / 2,741 / 650 ms for the Stage 3a build on the same machine. The rule for this step allowed at most 2 seconds more per circuit than the step before (3b.1); apply added 1,965 ms, 35 ms inside it. A slower device is not measured.

**Proven 128 bits** has two routes. A degree-8 field with 32 queries reaches 128 / 128 in the same calculator, with proofs of 125–148 KB (`proven128_tier_offchain` in `bench/results.json`, measured off-chain only, one proof each), and the verifier's session layout would need to change. The research also describes keeping the degree-5 field with 34 queries and a little more grinding, which also reaches 128 proven (`docs/research/proof-security-and-aggregation.md` §4, worked out against the Stage 1 to 3a parameters with 16 queries; its size figures are estimates in that report, not in `bench/results.json`). Proven 128 roughly doubles the proof size: the measured degree-8 proofs are about 2.3–2.4 times the Stage 1 to 3a proofs on devnet (54,620–64,892 bytes, `e2e_devnet_v1_pre3b`), which means roughly twice the transactions per operation. It is not adopted: proven 128 bits is deferred until proof aggregation makes the extra transactions affordable (see [What we are waiting for](/docs/overview/roadmap/#what-we-are-waiting-for)).

## Circuits

All three circuits share one "hash machine" AIR: a 16-column Poseidon2 state running one round per row, plus constant "register" columns for the witness and bit accumulators for range checks. Round constants are periodic columns, so they cost no proof bytes.

Since Stage 3b the AIR also commits 16 auxiliary columns, one per Poseidon2 lane, that hold the cube of the S-box input (D-067). One constraint per lane pins every auxiliary cell: it equals x³ where the round applies the S-box to that lane, and 0 everywhere else. The S-box output x⁷ is then written y²·x, so every constraint has degree at most 4 (it was 8), and the quotient has 8 chunks instead of 16. The statement is the same. Trace widths are 95 / 95 / 71 columns for transfer / apply / withdraw (79 / 79 / 55 before), at 512 / 1,024 / 256 rows (`stage3b."3b.2".kinds` in `bench/results.json`).

| Circuit | Proves | Public inputs |
| --- | --- | --- |
| transfer | H(sk) = K; C_old = H(b, r); C_new = H(b − v, r'); cm = H(v, r_o); ct_aud encrypts (v, r_o) under k_a with H(k_a) = A; range checks | C_old, C_new, K, cm, A, ct_aud, ctx |
| apply | H(sk) = K; C_old = H(b, r); each opened note matches its cm; C_new = H(b + Σv + deposits, r') | C_old, C_new, K, cm_1..cm_8, deposits, ctx |
| withdraw | H(sk) = K; C_old = H(b, r); C_new = H(b − v, r'); range checks | C_old, C_new, K, v, ctx |

Amounts are four 16-bit limbs; subtraction uses a borrow chain whose final borrow must be 0, so b − v cannot wrap. `ctx` is a digest of program id, mint, the bound account (recipient, own account or destination) and the auditor epoch, computed by the program from its own accounts.

## Verification on Solana

**Verification: on-chain Plonky3 verifier (split across transactions).** A second program, the streaming verifier (`bench/verifier-cu/streaming`, built by `scripts/build-verifier.sh`), runs the Plonky3 0.8.0 verifier logic on-chain. A proof does not fit one transaction, so the verifier works on a **verify session**, an account the client creates with the verifier as owner:

1. `Init` records the circuit kind, the proof's Keccak hash, its section table and the public values, and can carry the first proof chunk. `InitTail` (Stage 3b, D-071) does the same and also declares a tail chunk, the proof's last section, which a `WriteStep` lands in the same transaction so the first verification unit can run there. The SDK uses it only when it saves a transaction.
2. Each `WriteStep` transaction writes one chunk and runs the verification units that are ready, within a compute budget. One unit checks that the uploaded bytes hash to the declared proof hash.
3. When every unit passes, the session status becomes Verified; a failed check sets it to Rejected.

`Transfer`, `ApplyPendingBalance` and `Withdraw` then take the session, its authority (signer) and the verifier program. The pqcb program builds the public values from its own state, requires the verifier to be `MintConfig.verifier`, the session to be owned by it, Verified, of the right kind, with exactly those public values and that authority, and calls the verifier's `Consume`, which closes the session (single use). When it fits, the pqcb instruction rides in the same transaction as the last proof chunk. Because `ctx` includes the program id, a session verified for one program cannot be consumed by another.

The verifier port has had no third-party review; see [Known limitations](/docs/security/known-limitations/).

## Plonky3 modifications

The on-chain verifier program is built with five locally patched Plonky3 0.8.0 crates (`bench/verifier-cu/patches/`, applied through `[patch.crates-io]` in `bench/verifier-cu/Cargo.toml`). The pqcb program, the prover and the SDK use the unpatched crates.io releases. `scripts/build-verifier.sh` sets the four `--cfg` flags named below. These patches are a recorded exception to the rule that pqcb never patches third-party code (DECISIONS D-049); no new ones are made, and an upgrade or extension of Plonky3 waits for upstream releases.

| Crate | What it changes | Why |
| --- | --- | --- |
| `p3-util` | One unstable Rust call (`assume_init_ref` on a slice) becomes the equivalent pointer cast | It does not compile with the Solana toolchain's Rust 1.89 (D-033) |
| `p3-uni-stark` | (a) An added verify variant, `verify_with_log_quotient_chunks`, that takes the number of quotient chunks (a constant of the AIR, never of the proof) instead of re-deriving it by symbolic evaluation of the AIR; `verify` itself is unchanged; (b) under `p3_hoist_zv`, the vanishing polynomial of each quotient chunk domain at zeta is evaluated once instead of once per pair of domains; (c) `process_preprocessed_trace`, `prepare_opening_claims` and `OpeningClaims` are made public, with no change to their code | (a) Re-deriving it on-chain exceeds Solana's 64-frame call depth for apply and costs 5.6–9.4M CU for withdraw and transfer (D-033); (b) saves compute, same products; (c) the streaming verifier calls these steps one unit at a time across transactions |
| `p3-keccak` | Under `p3_keccak_syscall` on the Solana target, Keccak-256 goes through Solana's `sol_keccak256` syscall (declared with `solana-define-syscall`) instead of `tiny-keccak` | Far cheaper than Keccak in program code; same legacy Keccak-256 digest |
| `p3-matrix` | Under `p3_sparse_dot` on the Solana target, the column-wise dot product (`columnwise_dot_product`) skips zero matrix entries | Saves compute on mostly-zero columns; same sum |
| `p3-challenger` | Under `p3_fast_pattern_hash`, the transcript-pattern bytes are written directly instead of through `format!` | Formatting cost about a quarter of verifier unit T (D-039); byte-identical, checked natively in CI (`streaming/tests/pattern_render.rs`) |

**Verification results are unchanged.** At the Stage 1 parameters, a differential check against the unpatched crates.io releases gave 5,286 cases with 0 mismatches, and the SBF build on Solana's VM gave 186 cases with 0 mismatches (D-038, `bench/stage1/`). At the Stage 3b parameters the same checks gave 5,187 native cases and 180 SBF cases, 0 mismatches (`stage3b."3b.4".gates` in `bench/results.json`).

**Own proof decoders (Stage 3b).** The verifier reads the proof sections with hand-written decoders in our own code (`bench/verifier-cu/streaming/src/wire.rs`, D-069) instead of postcard and serde. A parse differential compares them with the generic decoders on real proofs and on truncated and mutated bytes: 839,489 cases, 0 mismatches (`stage3b."3b.3".c2_parse_differential`). The decoders contain one `unsafe` conversion: a checked u32 Montgomery value becomes a BabyBear element by `transmute`, which relies on Plonky3 0.8.0's `MontyField31` layout. Because of that, any change of Plonky3 version must rerun the parse differential and the native and SBF differentials before it ships (D-072).

## Measured

{{costs}}
