# Why not wrap the STARK in a pairing SNARK

*Proposal · devnet demo · not audited*

> [!NOTE]
> **Verdict.** Wrapping each STARK in Groth16 or PLONK would make a transfer one transaction and about 0.1M CU. It fails three hard requirements: the result is **not post-quantum**, it needs a **trusted setup**, and the wrap **cannot be proved on the user's device**. Recursion that stays hash-based (STARK-to-STARK) keeps the security but produces larger proofs (213–283 KB) than today's.

## What a wrap would give

A pairing SNARK proves "this STARK verifies" in a few hundred bytes. On Solana, BN254 and BLS12-381 pairing syscalls are active, and a Groth16 verify costs 78,293 / 82,704 / 108,762 CU for 1 / 2 / 8 public inputs on BN254 ([groth16-solana](https://github.com/LightProtocol/groth16-solana)). Proof (~260 B), settlement data and accounts fit one 1,232-byte transaction. That is the appeal: one transaction instead of 10–14, and ~0.1M CU instead of 3.3–4.7M.

## Why it fails

| Requirement | Pairing wrap | Evidence |
| --- | --- | --- |
| Post-quantum soundness | **No.** Pairing-based SNARKs rest on discrete-log-type assumptions over elliptic curves, which Shor's algorithm breaks; a quantum attacker who recovers the setup trapdoor can forge proofs, so supply is no longer protected. BLS12-381 is no better than BN254 here | Groth16 and PLONK constructions; for BN254 the Ethereum Foundation has also warned about its classical security level ([statement, 2026-12-06](https://blog.ethereum.org/2026/12/06/bn254-security-warning)) |
| Transparent setup | **No.** Groth16 needs a circuit-specific ceremony; PLONK reuses a universal one (SP1's PLONK wrap uses Aztec Ignition) | [SP1 proof types](https://docs.succinct.xyz/docs/sp1/generating-proofs/proof-types) |
| Proving on the client | **No.** SP1 quotes "roughly 14GB of memory for Groth16 and 60GB for PLONK"; RISC Zero's Groth16 prover runs only on x86. A browser's wasm32 memory is capped at 4 GiB | [SP1 hardware requirements](https://docs.succinct.xyz/docs/sp1/getting-started/hardware-requirements), [RISC Zero local proving](https://dev.risczero.com/api/generating-proofs/local-proving) |
| No new trusted party | Moving the wrap to a server adds a liveness dependency (it cannot forge or read secrets, since the inner proof is already zero-knowledge and public, but it can censor) | Design property |

None of the released pipelines takes a custom Plonky3 AIR directly; the pqcb verifier would have to run as a zkVM guest (SP1, RISC Zero), and both end in BN254. SP1's own STARK layer also assumes discrete log on a curve and does not currently provide zero knowledge ([SP1 security model](https://docs.succinct.xyz/docs/sp1/security/security-model)).

## Options compared

| | pqcb today | zkVM guest + Groth16 (BN254) | Custom Groth16 over BLS12-381 | STARK → STARK recursion |
| --- | --- | --- | --- | --- |
| Proof per operation | 33–45 KB | ~260 B | 192–384 B (estimate) | 213–283 KB (measured, non-ZK proxy) |
| Transactions | 10–14 | 1 | 1 | ~56–74 per batch |
| Verify CU | 3.3–4.7M per proof | ~83k + ~12k settle | ≈85–100k (estimate) | 31–34M per batch (estimate) |
| Post-quantum soundness | Yes | No | No | Yes |
| Setup | Transparent | Ceremony | New ceremony | Transparent |
| Client-provable | Yes (browser) | No | No | Inner proof yes; recursion on a server |

Amount confidentiality (Poseidon2 commitments, X-Wing channels) would be unchanged in every column; what a wrap breaks is soundness, the protection against minting from nothing.

## What remains on file

A classical interim (wrap kept only until a quantum threat is credible) is the one variant that is technically possible. It contradicts the post-quantum goal and adds a server prover, so it is not planned. Hash-based recursion is used where it pays off: aggregating many users' proofs ([Aggregation](./aggregation.md)), not re-proving one user's proof on a phone.

> [!TIP]
> **How to verify**
> - Groth16 CU on Solana: [groth16-solana README](https://github.com/LightProtocol/groth16-solana).
> - Pairing syscall costs: Agave [`execution_budget.rs`](https://github.com/anza-xyz/agave/blob/01933600bb/program-runtime/src/execution_budget.rs) (BN254 and BLS12-381 entries).
> - Prover memory: SP1 and RISC Zero documentation linked above.

## Resources

- J. Groth. *On the Size of Pairing-based Non-interactive Arguments.* EUROCRYPT 2016. [ePrint 2016/260](https://eprint.iacr.org/2016/260).
- A. Gabizon, Z. J. Williamson, O. Ciobotaru. *PLONK.* 2019. [ePrint 2019/953](https://eprint.iacr.org/2019/953).
- P. W. Shor. *Polynomial-Time Algorithms for Prime Factorization and Discrete Logarithms on a Quantum Computer.* SIAM J. Comput. 1997. [arXiv quant-ph/9508027](https://arxiv.org/abs/quant-ph/9508027).
- Succinct SP1: [proof types](https://docs.succinct.xyz/docs/sp1/generating-proofs/proof-types), [hardware](https://docs.succinct.xyz/docs/sp1/getting-started/hardware-requirements), [security model](https://docs.succinct.xyz/docs/sp1/security/security-model); [sp1-solana](https://github.com/succinctlabs/sp1-solana).
- RISC Zero: [local proving](https://dev.risczero.com/api/generating-proofs/local-proving), [security model](https://dev.risczero.com/api/security-model).
- Light Protocol: [groth16-solana](https://github.com/LightProtocol/groth16-solana).
- Ethereum Foundation: [A security warning about the BN254 curve](https://blog.ethereum.org/2026/12/06/bn254-security-warning), 2026-12-06.
- [Plonky3-recursion](https://github.com/Plonky3/Plonky3-recursion) (STARK-to-STARK; unaudited per its README).

*Last checked: 2026-12-23*
