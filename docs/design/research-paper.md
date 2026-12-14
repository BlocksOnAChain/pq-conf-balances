# Post-Quantum Confidential Transfers for Solana: A Design-Space Analysis

Dec 14, 2026 · @Gagi

> **Reading guide.** Each design is labelled by what can run on Solana today or in the near future: **Chosen**, **Use now**, **Stopgap** or **Explore only** (see Table 2 and Section 5). "Explore only" designs don't fit Solana's 4 KB transactions and 1.4M CU budget, or lack an on-chain verifier; they are kept here as research context. The chosen design, D8, is specified in implementation-design.md.

## Abstract

Solana's Token-2022 Confidential Transfer extension hides balances and transfer amounts using twisted ElGamal encryption, sigma protocols and Bulletproofs range proofs \[4\]. All of these rest on the discrete-logarithm problem. A cryptographically relevant quantum computer (CRQC) therefore breaks the extension's confidentiality and its soundness at the same moment. Its on-chain ciphertexts can also be harvested today and decrypted later.

We map the threats onto the extension's components and define four security goals. We then evaluate seven candidate designs against eight criteria, using published measurements of proof size and on-chain verification cost. We find that only one design covers all four threats with tooling mature enough to deploy in 6–12 months. It is a lock-and-mint confidential token that uses hash-based note commitments, STARK proofs \[26\], hybrid ML-KEM encryption and post-quantum spend authorisation. A 4.4 KB STARK proof has already been verified on Solana L1 at a median 1.11M compute units, within the 1.4M budget \[11\].

We give the construction, a security argument per goal, a staged deployment plan, and an upgrade path to lattice-in-STARK designs \[14\] that would restore on-chain homomorphic balances.

## 1. Introduction

Confidential tokens on public chains are moving from experiment to institutional infrastructure. On Solana, Confidential Transfers returned to mainnet on 17 June 2026, after a year-long shutdown caused by a Fiat-Shamir soundness bug \[2\]\[1\]. The extension is now enabled on regulated stablecoins such as PYUSD and USDG \[3\]. Over the same period, estimates of the quantum resources needed to break 256-bit elliptic-curve discrete logs fell to under 1,200 logical qubits \[5\]. In early December 2026, AI-assisted cryptanalysis led US agencies to urge an immediate move to post-quantum cryptography \[33\], and BN254 was declared insecure even against classical attackers \[30\].

Privacy systems face a sharper version of the quantum problem than signature systems do. A stolen signing key can sometimes be rescued by an emergency migration. A ciphertext already published on-chain cannot be unpublished \[28\]. A confidential token that will hold billions of dollars therefore has to move to post-quantum encryption *before* a CRQC exists, not when one is announced.

**Contributions.**

1. A component-level quantum exposure analysis of Token-2022 Confidential Transfers (Section 2).
2. A threat model with four security goals that keeps "harvest now" separate from attacks that only start at Q-day (Section 3).
3. An evaluation of seven candidate designs against eight criteria, using published size and compute measurements (Sections 4–6).
4. A concrete construction for Solana that keeps today's user flow, with a security argument per goal (Section 7).
5. A gated deployment plan, and a survey of the 20 most relevant papers and the teams already working on the problem (Sections 8–9).

## 2. Background

### 2.1 Token-2022 Confidential Transfers

A confidential transfer runs across two programs. Token-2022 holds the account state, and the native ZK ElGamal Proof Program verifies the proofs \[1\]. Each account registers a twisted ElGamal public key. A ciphertext is a Pedersen commitment to the amount plus a decryption handle tied to that key. Because ciphertexts add up homomorphically, incoming transfers can be credited on-chain without decrypting anything. The owner then folds the pending balance into the available balance with an explicit "apply" instruction. An optional auditor ElGamal key on the mint can decrypt every transfer amount, but not full balances, and cannot move tokens \[3\]. Sender and recipient addresses stay public.

The proof system has been audited by Least Authority \[36\] and in a Code4rena contest \[2\]. It has still suffered two soundness bugs. In June 2025, a missing element in the Fiat-Shamir transcript let anyone construct arbitrary proofs that the program would accept \[1\]\[35\].

### 2.2 Quantum exposure of each component

| Component | Hard problem | Effect of a CRQC |
| --- | --- | --- |
| Twisted ElGamal ciphertexts | Discrete log on Curve25519 | The secret key falls out of the public key, so every historical balance and amount is decrypted |
| Auditor ElGamal key | Discrete log | One break exposes a whole mint's transfer history |
| Pedersen commitments + sigma proofs | Discrete-log binding | Commitments can be opened to other values, so proofs can be forged \[16\] |
| Bulletproofs range proofs | Discrete log | Out-of-range amounts verify, so tokens are created from nothing |
| Ed25519 authorisation (confidential keys derived from it) | Discrete log | Account takeover, including the confidential keys |
| AES balance cache | Symmetric | Grover halves the security level; 256-bit keys are enough |

### 2.3 Post-quantum primitives

NIST finalised ML-KEM (FIPS 203), ML-DSA (FIPS 204) and SLH-DSA (FIPS 205) in August 2024. FN-DSA, based on Falcon, is still a draft, with FIPS 206 expected in late 2026 or early 2027 \[34\]. On Solana the sizes that matter are a 666-byte Falcon-512 signature, a 2,420-byte ML-DSA-44 signature and a 7,856-byte SLH-DSA-128s signature, against 64 bytes for Ed25519 \[6\]. Transaction v1 raised the size limit from 1,232 to 4,096 bytes \[9\], and SIMD-0742 proposes 8,192 bytes, with no activation scheduled \[10\].

On 30 November 2026, Anthropic published an AI-found quantum algorithm against *structured* lattice problems. It is asymptotic and impractical at deployed key sizes, and it does not improve attacks on unstructured lattices \[29\]. Even so, it is a reason to prefer hash-based soundness and hybrid encryption wherever the cost is small.

## 3. Threat model and security goals

**Adversary.** We consider two adversaries. A *harvesting adversary* records all on-chain data from today and gains a CRQC at an unknown later time T. An *active adversary* holds a CRQC after T and can submit transactions. Both may also use AI-assisted tools to find implementation bugs at any time. We do not assume SHA-2, SHA-3 or Poseidon2 are broken; Grover gives only a square-root speed-up against them.

**Security goals.**

| Goal | Statement | Threat it answers |
| --- | --- | --- |
| G1 Confidentiality | Amounts and balances stay hidden from the harvesting adversary after T | Harvest now, decrypt later |
| G2 Soundness | No adversary can make the total of confidential notes exceed the backing deposits | Forged proofs and minting |
| G3 Authorisation | Only the holder of a post-quantum spend key can spend a note | Ed25519 key theft |
| G4 Bounded auditability | Auditors can decrypt only what policy allows; one compromised key exposes a bounded epoch | Auditor key compromise |

G1 is the only goal that must hold *retroactively*: data published before migration stays exposed forever. G2 and G3 must hold from T onward, or earlier if an implementation bug lets someone forge proofs. This asymmetry drives the urgency \[28\].

## 4. Methodology

We scored each candidate on eight criteria. Four are the security goals G1–G4. The other four are practical:

- **Maturity:** whether there is an audited implementation, a library, or only a paper.
- **Solana fit:** whether proofs and ciphertexts fit the 4,096-byte transaction and the 1.4M compute-unit budget, directly or through chunked uploads.
- **Flow parity:** whether wallets and auditors keep today's configure → deposit → transfer → apply → withdraw sequence.
- **Time to ship:** our estimate for a well-staffed team, including two independent audits.

Sizes and timings come from the cited papers and measurements. Time-to-ship figures are engineering judgement, not measurements. Literature was gathered by web search on 14 December 2026, and papers were read at the level of their abstracts and summaries, not in full. This is the main limitation of the method.

## 5. Design space

**D1 — Existing extension plus post-quantum signatures. \[Stopgap: usable now, not quantum-safe\]** Keep Confidential Transfers, but authorise through Falcon-512 smart accounts or the PQ Key Registry targeted for 31 March 2027 \[6\]. This meets G3 only. Smart accounts still need an Ed25519 fee payer, so assets cannot be stolen but can still be frozen \[6\].

**D2 — Lattice account model. \[Explore only: \~68 KB per transfer, no Solana verifier\]** Lether is a post-quantum, account-based private payment protocol in the style of Zether. It uses additively homomorphic multi-recipient lattice encryption with periodic refresh \[12\]. It is the closest match to today's extension, but a transaction is about 68 KB, including a 51 KB proof \[12\].

**D3 — Lattice confidential assets (UTXO). \[Explore only: \~14 KB per transfer, no Solana verifier\]** CALLA reaches 13.9 KB for a 1-input, 2-output transfer and about 4 ms verification, under MSIS, MLWE and binary-error LWE \[13\]. Earlier lattice RingCT systems were larger: SMILE needs about 30 KB for 2-in, 2-out \[19\], and MatRiCT and MatRiCT+ came before it \[17\]\[18\].

**D4 — Hash-based notes, STARK proofs and hybrid KEM. \[Use now: fallback if senders and recipients must be hidden\]** Amounts live in hash commitments in an on-chain Merkle tree. A STARK proves conservation, range and ownership, and each note is encrypted to its recipient and auditor with ML-KEM-768 + X25519 and AES-256. Soundness rests on hash functions alone \[26\].

**D5 — Lattice encryption proved inside a STARK. \[Explore only: proof of concept, size on Solana unmeasured\]** Northstar proves lattice-encryption relations inside a Plonky3 STARK. Its prover runs in about 500 ms, and it is an unaudited proof of concept \[14\]. It keeps on-chain homomorphic addition while getting soundness from hashes.

**D6 — Fully homomorphic encryption. \[Explore only: large ciphertexts, committee trust\]** The Circle Research–Inco confidential ERC-20 uses FHE \[16\]. It needs a threshold decryption committee and still needs ZK proofs for validity.

**D7 — MPC network. \[Explore only: post-quantum posture undocumented\]** Arcium's C-SPL tokens rely on MPC clusters not colluding; Arcium has run on Solana mainnet alpha since February 2026 \[39\]. We found no public documentation of its post-quantum posture.

**D8 — Per-account hash commitments + STARK. \[Chosen\]** This variant uses the same assumptions as D4 but keeps today's account model. Each account holds one hash commitment to its balance, and incoming transfers append to a fixed-size pending hash chain. There is no shared Merkle tree, so transfers run in parallel and the circuits carry no Merkle paths. Its proofs use Plonky3 and are estimated at 10–40 KB per transfer, pending measurement: about 3–11 transactions today and 2–5 under SIMD-0742 \[10\]. Specified in implementation-design.md.

**Excluded.** Groth16 over BN254, because the curve is now treated as insecure \[30\]\[31\]. Pairing-based SNARKs in general, because pairings fall to Shor's algorithm.

## 6. Comparative evaluation

### 6.1 Measured sizes and costs

Only a STARK has a measured on-chain verification cost on Solana. Every lattice design needs chunked proof upload and a native verifier before it is practical there.

**Table 1.** Published sizes against Solana's limits (v1 transaction: 4,096 bytes; compute budget: 1.4M CU).

| Artifact | Size | Verification | Assumption | Source |
| --- | --- | --- | --- | --- |
| Ed25519 signature | 64 B | Native | Discrete log (broken by CRQC) | \[6\] |
| Falcon-512 signature | 666 B | Prototype on Solana | NTRU lattice | \[6\] |
| ML-DSA-44 signature | 2,420 B | Prototype on Solana | Module lattice | \[6\] |
| SLH-DSA-128s signature | 7,856 B | \~0.5M CU on Solana devnet | Hash | \[6\]\[11\] |
| STARK proof (Winterfell, \~128-bit) | 4,437 B | \~1.1M CU on Solana devnet | Hash | \[11\] |
| CALLA 1-in/2-out transaction | 13.9 KB | \~4 ms (CPU) | MSIS / MLWE | \[13\] |
| SMILE 2-in/2-out transaction | \~30 KB | Not reported here | Structured lattice | \[19\] |
| LaBRADOR succinct proof | \~50–60 KB | Linear-time verifier | Module-SIS | \[22\] |
| Lether transaction (proof) | \~68 KB (51 KB) | Fraction of a second (CPU) | Lattice | \[12\] |

### 6.2 Decision matrix

**Table 2.** Candidates scored on the eight criteria and labelled by what can run on Solana. D8 is chosen; D4 is the fallback if senders and recipients must also be hidden; D1 is a stopgap only.

| Design | Use on Solana | G1 | G2 | G3 | G4 | Maturity | Solana fit | Flow parity | Time to ship |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **D8 Per-account hash commitments + STARK** | Chosen | Yes | Yes (hash) | Yes (in-circuit key) | Yes | Libraries + Solana measurement | Yes: est. 10–40 KB, 3–11 txs today | Identical | 6–12 mo |
| D4 Hash notes in a shared tree + STARK | Use now | Yes | Yes (hash) | Yes | Yes | Libraries + Solana measurement | Yes, more txs; tree serialises transfers | Close | 6–12 mo |
| D1 Existing + PQ signatures | Stopgap | No | No | Yes | No | High | Yes | Identical | Weeks |
| D2 Lattice account (Lether) | Explore only | Yes | Yes (structured lattice) | Yes | Yes | Paper | No (68 KB) | Identical | 18–30 mo |
| D3 Lattice UTXO (CALLA) | Explore only | Yes | Yes (structured lattice) | Yes | Yes | Paper | No (\~14 KB, no verifier) | Close | 18–24 mo |
| D5 Lattice-in-STARK (Northstar) | Explore only | Yes | Yes (hash) | Yes | Yes | Proof of concept | Unmeasured | Identical | 12–24 mo |
| D6 FHE | Explore only | If LWE-based | Needs ZK too | Depends | Committee | Medium | No (ciphertext size) | Close | 9–18 mo |
| D7 MPC (Arcium) | Explore only | Undocumented | Committee | Depends | Committee | Mainnet alpha | Yes | Close | 3–6 mo |

## 7. Proposed construction

> **Status: Use now (fallback).** This section specifies D4, the shared-tree variant. The chosen design is D8, specified in implementation-design.md. D8 has the same security assumptions, smaller circuits and parallel transfers.

### 7.1 Architecture

The mint is a separate Solana program that wraps an existing SPL or Token-2022 asset. On-chain it stores only hash commitments, nullifiers and post-quantum ciphertexts, and it accepts only hash-based STARK proofs.

*Diagram: Hash-based proofs guard supply; post-quantum encryption guards privacy (Figure 1. Architecture of the post-quantum confidential mint)*

A deposit locks tokens in the vault and creates a note. A transfer spends notes and creates new ones. The STARK decides whether value is conserved, and the public pool cap bounds the loss if it is ever wrong.

### 7.2 Notes and the proved relation

A note is a value v owned by a spend key. It is committed with fresh randomness and spent by revealing a nullifier that cannot be linked to its commitment:

```latex
\begin{aligned}
\mathsf{cm} &= H(\mathsf{pk}_{\text{spend}} \,\|\, v \,\|\, \rho \,\|\, r) \\
\mathsf{nf} &= H(\mathsf{nk} \,\|\, \rho) \\
\textstyle\sum_i v_i^{\text{in}} &= \textstyle\sum_j v_j^{\text{out}}, \qquad 0 \le v < 2^{64}
\end{aligned}
```

For each transfer, the STARK proves five things: knowledge of each input note's opening; membership of each input in the published Merkle root; correct derivation of each nullifier; conservation of value; and the 64-bit range of every output. H is a STARK-friendly hash such as Poseidon2, or Keccak once the SIMD-0579 syscall lands \[6\]. Each output note is encrypted to its recipient and to the current auditor epoch key with ML-KEM-768 + X25519 and AES-256-GCM.

### 7.3 Instruction mapping

**Table 3.** Every step of today's extension has a direct counterpart.

| Confidential Transfer step | Post-quantum mint step |
| --- | --- |
| Configure account (ElGamal key) | Register an ML-KEM viewing key and a spend key (Falcon, ML-DSA or hash preimage) |
| Deposit | Lock tokens in the vault; mint a note; increase the public deposit counter D |
| Transfer | Upload the proof in chunks; spend input notes; append output notes |
| Apply pending balance | Merge incoming notes into one note (optional; cuts proving cost later) |
| Withdraw | Burn notes; release tokens; increase the withdrawal counter W, rejected if W > D |

### 7.4 Security argument

**Table 4.** Each goal and the assumption it rests on. None depends on discrete logs.

| Goal | Mechanism | Rests on |
| --- | --- | --- |
| G1 Confidentiality | Hiding hash commitments; hybrid KEM note encryption | Hash pseudorandomness; MLWE *or* ECDH (hybrid) |
| G2 Soundness | STARK knowledge soundness; unique nullifiers; public cap W ≤ D | Collision-resistant hash in the quantum random oracle model; the cap holds even if proofs are forged |
| G3 Authorisation | Spend key proved inside the STARK, or a post-quantum signature | Hash preimage resistance; NTRU or module lattices |
| G4 Bounded auditability | Threshold auditor keys per epoch; encryption per note | MLWE plus threshold trust |

Two gaps remain open. First, the circuit does not yet prove that the auditor ciphertext encrypts the committed values, which needs verifiable encryption at reasonable cost. Second, until SIMD-0759 lands, each transaction still needs an Ed25519 fee payer, so an attacker with a CRQC could block transactions but not steal funds \[6\].

## 8. Deployment roadmap

Containment of the existing extension's exposure can start this month, and a production post-quantum mint is realistic by about December 2027.

*Diagram: Exposure is capped in weeks; the post-quantum mint ships in about a year (Figure 2. Deployment roadmap: five phases, four gates)*

The dates are planning estimates. They assume the build-or-partner decision is made by March 2027 and that the PQ Key Registry meets its 31 March 2027 target \[6\]. Joining the Helius/Anza Rings v2 effort \[32\] instead would shorten Design and Build, and Audit would become a review of their system.

## 9. Related work and ongoing efforts

**Lattice confidential transactions.** Work on post-quantum confidential transactions has gone from MatRiCT \[17\] and MatRiCT+ \[18\] through SMILE \[19\], the balance proofs of Gao et al. \[20\] and the aggregable LACT+ \[21\], to CALLA \[13\] and the account-based Lether \[12\]. These rest on a line of lattice proof systems: Lantern \[25\], LaBRADOR \[22\], the LaZer library \[23\] and its zero-knowledge extension of LaBRADOR \[24\]. Transactions have shrunk from hundreds of kilobytes to about 14 KB, which is still above Solana's single-transaction limit.

**Institutional designs.** JPMorganChase has proposed a post-quantum encrypted-table ledger built for audit, which cites Solana Confidential Transfers \[15\], and Northstar, which proves lattice encryption inside STARKs \[14\]. Visa and Circle researchers survey the quantum exposure of stablecoins. They point out that broken Pedersen binding lets confidential balances be falsified without touching any signing key \[16\].

**Hash-based proofs on Solana.** Yano measured full on-chain verification of a STARK and an SLH-DSA signature on Solana \[11\]. This is the only published Solana compute measurement for a post-quantum proof.

**Surveys and threat analyses.** Survey work maps Solana's Confidential Balances onto twisted ElGamal confidentiality and Bulletproofs soundness, both exposed to quantum attack \[4\]. Analysis of Ethereum privacy argues that migrating privacy is more urgent than migrating signatures \[28\]. Google provides the current resource estimates for breaking elliptic curves \[5\], and range-proof designs are surveyed in \[27\].

**Teams working on this now.**

| Team | Work | Status |
| --- | --- | --- |
| Helius with Anza | Rings v2: fully post-quantum privacy on recursive zk-STARKs; v1 encryption moving to post-quantum \[32\] | Targeted for Q1 2027 |
| Anza / Solana Foundation | PQ Key Registry, SIMD-0759 typed signers, SIMD-0579 Keccak syscall, SIMD-0742 \[6\]\[7\] | Q1 2027 targets |
| Solana Post-Quantum Working Group | Ecosystem migration coordination, formed 9 December 2026 \[38\] | Active |
| Squads | Falcon-512 smart-account signing on mainnet \[6\] | Broader rollout early Q1 2027 |
| JPMorganChase, Blockstream, IBM | Northstar \[14\], CALLA \[13\], LaZer \[23\] | Research and libraries |
| Arcium | C-SPL over MPC \[39\] | Mainnet alpha |

No team has published a post-quantum replacement for the Token-2022 extension itself. Rings v2 is the closest effort on Solana.

## 10. Discussion and limitations

**Implementation risk dominates.** The extension studied here has already had two soundness bugs \[1\]. The likeliest way the proposed design fails is a bug, not a quantum computer. We therefore rely on a public pool cap, a minimal fixed set of circuits, formal verification and two independent audits. We also recommend a second, independent proof check on each state change, the defence-in-depth approach some L2s describe \[37\].

**Structured lattices.** The proposed design uses ML-KEM only for confidentiality, and it hedges with X25519. A future break of structured lattices would therefore expose data only if X25519 also fell. Soundness never depends on lattices \[29\].

**Composability.** A lock-and-mint token is a new asset. Exchanges, DeFi protocols and issuers have to accept it, or redemption has to stay instant and 1:1. Regulators also expect issuers to keep freeze and redemption powers throughout a migration \[16\].

**What the design does not hide.** Like today's extension, it hides amounts, not who is transacting. Hiding sender and recipient would need anonymity sets and nullifier privacy, which would change both the compliance posture and the circuits.

**Limitations of this study.** Papers were assessed from abstracts and summaries. Most sizes come from the papers themselves, not reproduced runs. The only Solana compute figures are from devnet. Time-to-ship figures are estimates.

## 11. Conclusion

Token-2022 Confidential Transfers cannot be made quantum-safe by replacing one component, because the same discrete-log assumption protects its privacy and its supply. A lock-and-mint design with hash-based notes, STARK proofs, hybrid ML-KEM encryption and post-quantum authorisation meets all four security goals. It fits Solana's current limits, keeps the user flow, and can ship in 6–12 months. Because harvested ciphertexts can never be recovered, containment of today's exposure should start now. Coordination with the Helius/Anza Rings v2 effort is the most important decision to make in the first quarter of 2027.

## References

1. Solana Foundation. [Post Mortem: ZK ElGamal Proof Program Bug, June 2025](https://solana.com/news/post-mortem-june-25-2025). 2025.
2. Solana Compass. [Confidential Transfers return to Solana mainnet after year-long security pause](https://solanacompass.com/news/confidential-transfers-return-to-solana-mainnet-after-year-long-security-pause). June 2026.
3. Solana Foundation. [Privacy on Solana](https://solana.com/docs/finance/privacy). Documentation, accessed December 2026.
4. [Quantum Disruption: An SoK of How Post-Quantum Attackers Reshape Blockchain Security and Performance](https://arxiv.org/html/2512.13333). arXiv 2512.13333.
5. Google Quantum AI et al. [Securing Elliptic Curve Cryptocurrencies against Quantum Vulnerabilities](https://arxiv.org/pdf/2603.28846). arXiv 2603.28846, 2026. See also the [Google Research blog](https://research.google/blog/safeguarding-cryptocurrency-by-disclosing-quantum-vulnerabilities-responsibly/).
6. Helius. [How Solana Is Going Post-Quantum: A Technical Overview](https://www.helius.dev/blog/solana-quantum-readiness). December 2026.
7. Anza. [Solana's Post-Quantum Path in the AI Era](https://www.anza.xyz/blog/solanas-post-quantum-path-in-the-ai-era). December 2026.
8. DefiLlama. [Solana quantum readiness](https://defillama.com/quantum-readiness/solana). Accessed December 2026.
9. Solana Foundation. [Larger Transaction Sizes](https://solana.com/upgrades/larger-transaction-sizes). 2026.
10. Solana Foundation. [Doubling Transaction Sizes (SIMD-0742)](https://solana.com/upgrades/doubling-transaction-sizes). December 2026.
11. J. Yano. [Full L1 On-Chain ZK-STARK+PQC Verification on Solana: A Measurement Study](https://eprint.iacr.org/2025/1741). ePrint 2025/1741.
12. H. Wang, M. F. Esgin, R. Steinfeld, S.-M. Yiu. [Lether: Practical Post-Quantum Account-Based Private Blockchain Payments](https://eprint.iacr.org/2026/076). ePrint 2026/076.
13. D. Zakharov et al. (Blockstream Research). [CALLA: Confidential Assets from Lattice Lookup Arguments](https://eprint.iacr.org/2026/3211). ePrint 2026/3211.
14. Y. W. Zhu, S. Eloul, Y. Satsangi, R. Otter (JPMorganChase). [Northstar](https://arxiv.org/pdf/2611.34417). arXiv 2611.34417, 2026.
15. Y. W. Zhu et al. (JPMorganChase). [A Practical Post-Quantum Distributed Ledger Protocol for Financial Institutions](https://arxiv.org/abs/2603.05005). arXiv 2603.05005, 2026.
16. P. Chatzigiannis, S. Chakraborty, N. Alamati, D. V. Le. [SoK: Stablecoins in the Quantum Era](https://arxiv.org/pdf/2610.02435). arXiv 2610.02435, 2026.
17. M. F. Esgin et al. [MatRiCT](https://eprint.iacr.org/2019/1287). ACM CCS 2019; ePrint 2019/1287.
18. M. F. Esgin, R. Steinfeld, R. K. Zhao. [MatRiCT+](https://eprint.iacr.org/2021/545). ePrint 2021/545.
19. V. Lyubashevsky, N. K. Nguyen, G. Seiler. [SMILE](https://ia.cr/2021/564). CRYPTO 2021.
20. S. Gao et al. [Lattice-Based Zero-Knowledge Proofs for Blockchain Confidential Transactions](https://ia.cr/2021/1674). PKC 2025.
21. J. Alupotha, X. Boyen, M. McKague. [LACT+](https://doi.org/10.3390/cryptography7020024). Cryptography 7(2), 2023.
22. W. Beullens, G. Seiler. [LaBRADOR: Compact Proofs for R1CS from Module-SIS](https://eprint.iacr.org/2022/1341). CRYPTO 2023.
23. V. Lyubashevsky, G. Seiler, P. Steuer. [The LaZer Library](https://eprint.iacr.org/2024/1846). ACM CCS 2024.
24. B. Biasioli et al. [A Toolkit for Succinct Lattice-Based Zero Knowledge Proofs](https://eprint.iacr.org/2026/1289). ePrint 2026/1289.
25. N. K. Nguyen. [Lattice-Based Zero-Knowledge Proofs Under a Few Dozen Kilobytes (Lantern)](https://www.research-collection.ethz.ch/bitstream/handle/20.500.11850/574844/1/PhD_Thesis-3.pdf). PhD thesis, ETH Zurich, 2022.
26. E. Ben-Sasson et al. [Scalable, Transparent, and Post-Quantum Secure Computational Integrity](https://eprint.iacr.org/2018/046). ePrint 2018/046.
27. [SoK: Zero-Knowledge Range Proofs](https://eprint.iacr.org/2024/430). AFT 2024; ePrint 2024/430.
28. [Post-Quantum Threats to Ethereum Privacy](https://ethresear.ch/t/post-quantum-threats-to-ethereum-privacy/24450). ethresear.ch, 2026.
29. PQShield. [Did Anthropic break PQC? No, far from it](https://pqshield.com/publications/did-anthropic-break-pqc-no-far-from-it-and-here-is-why/). December 2026.
30. Solana Compass. [Ethereum Foundation warns BN254 is insecure](https://solanacompass.com/news/ethereum-foundation-warns-bn254-is-insecure-what-it-means-for-solanas-zk-compression-and-groth16-apps). December 2026.
31. Solana Compass. [Solana developers publish BLS12-381 migration guide for ZK apps](https://solanacompass.com/news/solana-developers-say-consensus-doesnt-rely-on-bn254-publish-bls12-381-migration-guide-for-zk-apps). December 2026.
32. Solana Compass. [Helius says Rings will move to post-quantum encryption, plans zk-STARK v2 with Anza](https://solanacompass.com/news/helius-says-rings-privacy-protocol-will-move-to-post-quantum-encryption-plans-zk-stark-v2-with-anza). December 2026.
33. The Register. [Ethereum Foundation flags BN254 as insecure](https://www.theregister.com/a/5314941). December 2026.
34. Encryption Consulting. [FN-DSA (FIPS 206)](https://www.encryptionconsulting.com/education-center/fn-dsa-fips-206/). 2026.
35. zkSecurity. [Uncovering the Phantom Challenge Soundness Bug in Solana's ZK ElGamal Proof Program](https://blog.zksecurity.xyz/posts/solana-phantom-challenge-bug/). 2025.
36. Least Authority. [Token-2022 Confidential Transfer Security Audit](https://leastauthority.com/blog/audit-of-anza-technology-confidential-transfers-in-solana-token-2022-program/). November 2025.
37. Cointelegraph. [BN254 explained: what Ethereum's warning means for crypto](https://cointelegraph.com/news/bn254-explained-what-ethereums-warning-means-for-crypto?rand=50490). December 2026.
38. TechFlow. [How Solana reshapes on-chain security for post-quantum](https://www.techflowpost.com/en-US/article/36081/solana-quantum-readiness). December 2026.
39. Solana Compass. [Arcium project page](https://solanacompass.com/projects/arcium). Accessed December 2026.
