# Proof system

The protocol uses [Plonky3](https://github.com/Plonky3/Plonky3) 0.8.0 uni-STARKs over the BabyBear field with a degree-5 extension for challenges, FRI commitments with Keccak-256 Merkle trees, and zero knowledge (`HidingFriPcs`). The devnet demo builds Plonky3 with two local changes to the proof format (one salt per Merkle leaf, and the randomisation polynomial committed in the trace tree). They are demo-only and no cryptographer has reviewed them; the mainnet design basis stays the unmodified format (see [Plonky3 changes](/docs/concepts/plonky3-changes/)).

## Configuration

{{config}}

Keccak-256 Merkle trees were chosen because Solana has a Keccak syscall.

**Security.** Plonky3 0.8.0's own soundness calculator (`p3-uni-stark` `ConjecturedSecurity` / `ProvenSecurity`, run by `circuits/tests/security.rs` in CI) gives each circuit **128 bits conjectured** and **75 bits proven** at these parameters. The conjectured figure rests on the random-words conjecture for Reed–Solomon proximity gaps; the proven figure uses only results with a published proof (Johnson-bound list decoding). The calculator reports the minimum over its terms, and its collision-resistance input is 128 (Keccak-256), so "128" means at least 128 on every other term, with no claimed margin above it.

How the parameters get there: the degree-5 field (about 154 bits) lifts the batch-combination and DEEP-ALI terms above 128. Blowup 256 with 14 queries (⌈(128 − 20) / 8⌉) and 20 bits of query grinding covers the low-degree test, and 8 bits of grinding at the batch-combination, FRI-commit and out-of-domain challenges cover the remaining terms. The test runs each circuit at its own parameters and fails the build if any circuit drops below 128 bits conjectured or 75 proven.

**Parameters per circuit (D-068).** Each circuit picks its parameters through `params_for(kind)` in `circuits/src/params.rs`; the prover, the on-chain verifier and the SDK all use it. Transfer and apply: blowup 256, 14 queries, final FRI polynomial 32. Withdraw: the same, with a final FRI polynomial of 64, so its FRI stops after one fold round instead of two. Merkle-leaf salts are 5 BabyBear elements (`SALT_ELEMS` in `circuits/src/config.rs`).

**vk hash.** A mint stores one vk hash per circuit: `keccak256("pqcb/vk/v2/{kind}/{label}")`. The label names the FRI and grinding parameters, the query count, the security target, the salt size, the number of random codewords, the challenge-field degree, the AIR revision (2) and the Plonky3 proof layout (2, the two [Plonky3 changes](/docs/concepts/plonky3-changes/)), for example `keccak256-b256-g20-a8-c0-f5-p8.8.8-q14-t128-s5-z5-e5-air2-lay2` for transfer (`vk_label_of` in `circuits/src/params.rs`; the hashes are `VK` in `sdk/src/verifier-params.ts`).

**Browser prove time.** Median of 5 runs in headless desktop Chrome on one Apple M4 machine (`stage3c."3c.3".browser_clean` in `bench/results.json`): transfer 1,675 ms, apply 3,290 ms, withdraw 911 ms. A slower device is not measured.

**Proven 128 bits** has two routes. A degree-8 field with 32 queries reaches 128 / 128 in the same calculator, with proofs of 125–148 KB (`proven128_tier_offchain` in `bench/results.json`, measured off-chain only, one proof each), and the verifier's session layout would need to change. The research also describes keeping the degree-5 field with 34 queries and a little more grinding, which also reaches 128 proven (`docs/research/proof-security-and-aggregation.md` §4; its size figures are estimates in that report, not in `bench/results.json`). The measured degree-8 proofs are 125–148 KB, against 33,535–44,978 bytes for the current proofs on devnet (`e2e_devnet_v1`), so each operation would take correspondingly more transactions. It is not adopted: proven 128 bits is deferred until proof aggregation makes the extra transactions affordable (see [What we are waiting for](/docs/overview/roadmap/#what-we-are-waiting-for)).

## Circuits

All three circuits share one "hash machine" AIR: a 16-column Poseidon2 state running one round per row, plus constant "register" columns for the witness and bit accumulators for range checks. Round constants are periodic columns, so they cost no proof bytes.

The AIR also commits 16 auxiliary columns, one per Poseidon2 lane, that hold the cube of the S-box input (D-067). One constraint per lane pins every auxiliary cell: it equals x³ where the round applies the S-box to that lane, and 0 everywhere else. The S-box output x⁷ is then written y²·x, so every constraint has degree at most 4, and the quotient has 8 chunks. The auxiliary columns do not change the statement proved. Trace widths are 95 / 95 / 71 columns for transfer / apply / withdraw, at 512 / 1,024 / 256 rows (`stage3b."3b.2".kinds` in `bench/results.json`).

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

The devnet demo builds Plonky3 0.8.0 with seven local changes (`bench/verifier-cu/patches/`, applied through `[patch.crates-io]`). Five are verifier patches that change no proof or verdict: they make the on-chain verifier compile and run cheaply on Solana. Two change the proof format to make proofs smaller: one salt per Merkle leaf, and the randomisation polynomial committed in the trace tree. Those two are built into the prover, the browser WASM and the on-chain verifier.

> [!WARNING]
> The two proof-format changes are in the devnet demo only, as a recorded exception to the rule that pqcb does not patch third-party code (DECISIONS D-049, D-058, D-075). No cryptographer has reviewed them, and the proofs no longer match upstream Plonky3. The mainnet design basis stays the unmodified Plonky3 0.8.0 format.

What each change does, why, what it improves and what it costs: [Plonky3 changes](/docs/concepts/plonky3-changes/).

**Own proof decoders.** The verifier reads the proof sections with hand-written decoders in our own code (`bench/verifier-cu/streaming/src/wire.rs`, D-069) instead of postcard and serde. A parse differential compares them with the generic decoders on real proofs and on truncated and mutated bytes: 706,378 cases, 0 mismatches (`stage3c."3c.2".gates.c2_parse_differential`). The decoders contain one `unsafe` conversion: a checked u32 Montgomery value becomes a BabyBear element by `transmute`, which relies on Plonky3 0.8.0's `MontyField31` layout. Because of that, any change of Plonky3 version must rerun the parse differential and the native and SBF differentials before it ships (D-072).

## Measured

{{costs}}
