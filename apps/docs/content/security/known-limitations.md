# Known limitations

1. **Unaudited on-chain verifier.** Proofs are verified on-chain by a separate streaming verifier program, split across many transactions. It is a port of the Plonky3 0.8.0 verifier, built with local patches that do not change verification semantics (`bench/verifier-cu/patches`), and it is not audited. The pqcb program trusts whichever verifier program `MintConfig.verifier` names; it is set at `InitializeMint` and `UpdateMint` cannot change it. A production deployment should fix it in the program instead (not done here). A verifier bug could accept a false proof; the pool cap and rate limit still bound what can leave the vault, and the supply check would flag the result.
2. **Verifier not on devnet yet.** On localnet the verifier is an SBPF v0 build and uses legacy 1,232-byte transactions. Devnet needs an SBPF v3 build (`scripts/build-verifier.sh devnet`) and v1 4,096-byte transactions; that build exists but has not been deployed or run on devnet.
3. **Proof size.** Proofs are tens of kilobytes, larger than the design's estimate, so each proof-bearing operation takes dozens of 1,232-byte transactions. Larger transactions would help; the docs show them only as projections.
4. **Conjectured security.** The 128-bit figure assumes the ethSTARK conjecture; proven security is lower.
5. **Auditor cipher.** The in-circuit Poseidon2 keystream cipher has not been reviewed by a cryptographer.
6. **Hybrid combiner.** The ML-KEM + X25519 combiner follows the X-Wing idea but is not a standardised construction.
7. **Classical authorities.** Upgrade, freeze and update authorities are plain keypairs (localnet and devnet), without a timelock.
8. **Ed25519 fee payers.** Every transaction still needs an Ed25519 fee payer. A quantum attacker could censor transactions but not spend.
9. **Metadata.** Senders, recipients, deposit and withdrawal amounts, and timing are public.
10. **Wallet state.** Losing the stored opening (b, r) requires rebuilding it from the seed and the event history; losing the seed loses the funds.
11. **Pending limit.** At most 8 incoming notes can wait before the recipient must apply.
12. **Single-threaded browser prover.** Prove times are for one thread in a Web Worker.
13. **Token-2022 baseline.** The side-by-side comparison has only partial Token-2022 measurements: on localnet deposit fails with InvalidInstructionData, and on devnet even configure fails (the ZK ElGamal proof program rejects the spl-token CLI's pubkey-validity proof). Unmeasured cells are marked.
