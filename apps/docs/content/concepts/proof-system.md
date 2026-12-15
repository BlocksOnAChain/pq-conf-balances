# Proof system

The protocol uses [Plonky3](https://github.com/Plonky3/Plonky3) 0.8.0 uni-STARKs over the BabyBear field with its quartic extension, FRI commitments with Keccak-256 Merkle trees, and zero knowledge (`HidingFriPcs`).

## Configuration

{{config}}

The configuration was chosen from a sweep as the smallest proof with Keccak-256 Merkle trees (Solana has a Keccak syscall). The 128-bit figure is **conjectured** security under the ethSTARK conjecture (log₂ blowup × queries + grinding bits). Proven security is lower; the BabyBear quartic extension gives a challenge field of about 124 bits.

## Circuits

All three circuits share one "hash machine" AIR: a 16-column Poseidon2 state running one round per row, plus constant "register" columns for the witness and bit accumulators for range checks. Round constants are periodic columns, so they cost no proof bytes.

| Circuit | Proves | Public inputs |
| --- | --- | --- |
| transfer | H(sk) = K; C_old = H(b, r); C_new = H(b − v, r'); cm = H(v, r_o); ct_aud encrypts (v, r_o) under k_a with H(k_a) = A; range checks | C_old, C_new, K, cm, A, ct_aud, ctx |
| apply | H(sk) = K; C_old = H(b, r); each opened note matches its cm; C_new = H(b + Σv + deposits, r') | C_old, C_new, K, cm_1..cm_8, deposits, ctx |
| withdraw | H(sk) = K; C_old = H(b, r); C_new = H(b − v, r'); range checks | C_old, C_new, K, v, ctx |

Amounts are four 16-bit limbs; subtraction uses a borrow chain whose final borrow must be 0, so b − v cannot wrap. `ctx` is a digest of program id, mint, the bound account (recipient, own account or destination) and the auditor epoch, computed by the program from its own accounts.

## Verification on Solana

The target is the Plonky3 verifier compiled for the Solana runtime, in one transaction or split across two using the proof buffer. That port has not been built, and its compute cost is **unmeasured**. The demo (localnet and devnet) therefore uses the SPEC's last fallback: **Verification: off-chain attestation (demo only)**. An attestor runs the full verifier and signs

```
keccak("pqcb/attest/v1" ‖ program ‖ kind ‖ keccak(proof) ‖ public inputs)
```

and the program checks that signature with the Ed25519 precompile, hashing the uploaded proof buffer itself and building the public inputs from its own state.

## Measured

{{costs}}
