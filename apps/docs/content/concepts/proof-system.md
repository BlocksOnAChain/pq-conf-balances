# Proof system

The protocol uses [Plonky3](https://github.com/Plonky3/Plonky3) 0.8.0 uni-STARKs over the BabyBear field with a degree-5 extension for challenges, FRI commitments with Keccak-256 Merkle trees, and zero knowledge (`HidingFriPcs`).

## Configuration

{{config}}

Keccak-256 Merkle trees were chosen because Solana has a Keccak syscall.

**Security.** Plonky3 0.8.0's own soundness calculator (`p3-uni-stark` `ConjecturedSecurity` / `ProvenSecurity`, run by `circuits/tests/security.rs` in CI) gives each circuit **128 bits conjectured** and **75 bits proven** at these parameters. The conjectured figure rests on the random-words conjecture for Reed–Solomon proximity gaps; the proven figure uses only results with a published proof (Johnson-bound list decoding). The calculator reports the minimum over its terms, and its collision-resistance input is 128 (Keccak-256), so "128" means at least 128 on every other term, with no claimed margin above it.

How the parameters get there: the degree-5 field (about 154 bits) lifts the batch-combination and DEEP-ALI terms above 128. Blowup 128 with 16 queries and 20 bits of query grinding covers the low-degree test, and 8 bits of grinding at the batch-combination, FRI-commit and out-of-domain challenges cover the remaining terms. The test fails the build if any circuit drops below 128 bits conjectured.

Earlier parameters (degree-4 field, blowup 32, 22 queries, no site grinding) were described here as "128-bit under the ethSTARK conjecture" (log₂ blowup × queries + grinding bits). The same calculator gives them 98–101 bits conjectured and 74 proven: the ethSTARK formula leaves out the batch-combination and DEEP-ALI terms, which the roughly 124-bit degree-4 field capped near 100 bits whatever the query count (D-038).

**Cost of the 128-bit parameters.** Browser proving is slower: median of 5 runs in headless desktop Chrome, transfer 1.4 s, apply 2.6 s, withdraw 0.7 s, against 0.4 / 0.9 / 0.5 s with the earlier parameters on the same machine, and Chrome's memory rises by about 450 MB while proving, against about 130 MB (`browser_prove_bench` in `bench/results.json`). Proofs are slightly smaller and each operation takes fewer transactions (final FRI polynomial 32, D-039). Phones are not measured yet.

**Proven 128 bits** needs a degree-8 field and 32 queries (128 / 128 in the same calculator). Proofs would be about twice as large (about 125–148 KB, measured off-chain only), which means roughly twice the transactions per operation, and the verifier's session layout would need to change. It is an optional upgrade on the [roadmap](/docs/overview/roadmap/), not adopted.

## Circuits

All three circuits share one "hash machine" AIR: a 16-column Poseidon2 state running one round per row, plus constant "register" columns for the witness and bit accumulators for range checks. Round constants are periodic columns, so they cost no proof bytes.

| Circuit | Proves | Public inputs |
| --- | --- | --- |
| transfer | H(sk) = K; C_old = H(b, r); C_new = H(b − v, r'); cm = H(v, r_o); ct_aud encrypts (v, r_o) under k_a with H(k_a) = A; range checks | C_old, C_new, K, cm, A, ct_aud, ctx |
| apply | H(sk) = K; C_old = H(b, r); each opened note matches its cm; C_new = H(b + Σv + deposits, r') | C_old, C_new, K, cm_1..cm_8, deposits, ctx |
| withdraw | H(sk) = K; C_old = H(b, r); C_new = H(b − v, r'); range checks | C_old, C_new, K, v, ctx |

Amounts are four 16-bit limbs; subtraction uses a borrow chain whose final borrow must be 0, so b − v cannot wrap. `ctx` is a digest of program id, mint, the bound account (recipient, own account or destination) and the auditor epoch, computed by the program from its own accounts.

## Verification on Solana

**Verification: on-chain Plonky3 verifier (split across transactions).** A second program, the streaming verifier (`bench/verifier-cu/streaming`, built by `scripts/build-verifier.sh`), runs the Plonky3 0.8.0 verifier logic on-chain. A proof does not fit one transaction, so the verifier works on a **verify session**, an account the client creates with the verifier as owner:

1. `Init` records the circuit kind, the proof's Keccak hash, its section table and the public values, and can carry the first proof chunk.
2. Each `WriteStep` transaction writes one chunk and runs the verification units that are ready, within a compute budget. One unit checks that the uploaded bytes hash to the declared proof hash.
3. When every unit passes, the session status becomes Verified; a failed check sets it to Rejected.

`Transfer`, `ApplyPendingBalance` and `Withdraw` then take the session, its authority (signer) and the verifier program. The pqcb program builds the public values from its own state, requires the verifier to be `MintConfig.verifier`, the session to be owned by it, Verified, of the right kind, with exactly those public values and that authority, and calls the verifier's `Consume`, which closes the session (single use). When it fits, the pqcb instruction rides in the same transaction as the last proof chunk. Because `ctx` includes the program id, a session verified for one program cannot be consumed by another.

The verifier is not audited; see [Known limitations](/docs/security/known-limitations/).

## Measured

{{costs}}
