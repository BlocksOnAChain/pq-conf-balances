# Proof system

The protocol uses [Plonky3](https://github.com/Plonky3/Plonky3) 0.8.0 uni-STARKs over the BabyBear field with its quartic extension, FRI commitments with Keccak-256 Merkle trees, and zero knowledge (`HidingFriPcs`).

## Configuration

{{config}}

The configuration was chosen from a sweep as the smallest proof with Keccak-256 Merkle trees (Solana has a Keccak syscall). The 128-bit figure is **conjectured** security under the ethSTARK conjecture (log₂ blowup × queries + grinding bits). Proven security is lower; the BabyBear quartic extension gives a challenge field of about 124 bits. A parameter fix to a true 128-bit conjectured level is in progress (see the [roadmap](/docs/overview/roadmap/)).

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
