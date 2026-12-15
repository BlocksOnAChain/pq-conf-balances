# Known limitations

1. **No on-chain verifier.** The program checks an Ed25519 attestation from a trusted attestor instead of verifying the STARK. A dishonest attestor could approve false state changes; the pool cap and rate limit still bound what can leave the vault, and the supply check would flag the result. The compute cost of an on-chain Plonky3 verifier is unmeasured.
2. **Proof size.** Proofs are tens of kilobytes, larger than the design's estimate, so each proof-bearing operation takes dozens of 1,232-byte transactions. Larger transactions would help; the docs show them only as projections.
3. **Conjectured security.** The 128-bit figure assumes the ethSTARK conjecture; proven security is lower.
4. **Auditor cipher.** The in-circuit Poseidon2 keystream cipher has not been reviewed by a cryptographer.
5. **Hybrid combiner.** The ML-KEM + X25519 combiner follows the X-Wing idea but is not a standardised construction.
6. **Classical authorities.** Upgrade, freeze and update authorities are plain keypairs (localnet and devnet), without a timelock.
7. **Ed25519 fee payers.** Every transaction still needs an Ed25519 fee payer. A quantum attacker could censor transactions but not spend.
8. **Metadata.** Senders, recipients, deposit and withdrawal amounts, and timing are public.
9. **Wallet state.** Losing the stored opening (b, r) requires rebuilding it from the seed and the event history; losing the seed loses the funds.
10. **Pending limit.** At most 8 incoming notes can wait before the recipient must apply.
11. **Single-threaded browser prover.** Prove times are for one thread in a Web Worker.
12. **Token-2022 baseline.** The side-by-side comparison has only partial Token-2022 measurements: on localnet deposit fails with InvalidInstructionData, and on devnet even configure fails (the ZK ElGamal proof program rejects the spl-token CLI's pubkey-validity proof). Unmeasured cells are marked.
