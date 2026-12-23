# Why hash commitments and STARKs

*Proposal · devnet demo · not audited*

> [!NOTE]
> **Verdict.** No post-quantum replacement for twisted ElGamal comes close to its ~1.1 KB per transfer. Among the options that keep Solana's account model, hash commitments plus a zero-knowledge STARK rest on the weakest assumptions (hash functions only, no trusted setup), are already verified on-chain within Solana's limits, and are not larger than the lattice alternatives. The cost is proof size: 33–45 KB per operation.

## The problem

Token-2022 Confidential Transfers encrypt balances with twisted ElGamal over Ristretto255 and prove validity with sigma protocols and Bulletproofs ([zk-elgamal-proof](https://github.com/solana-program/zk-elgamal-proof)). All of them rest on discrete log, which Shor's algorithm breaks. Two things fail at once:

- **Confidentiality, retroactively.** Ciphertexts published today carry decryption handles. An attacker can store them now and decrypt them once a quantum computer exists. Upgrading the proofs later does not protect data already on-chain.
- **Supply.** Pedersen binding also falls, so commitments can be opened to other values and proofs forged.

A fix therefore has to replace the encryption and the proof system together, and it has to do it before the data is published.

## What the design does instead

| Layer | Token-2022 CT | pqcb | Assumption |
| --- | --- | --- | --- |
| Balance | ElGamal ciphertext | C = Poseidon2(b ‖ r), about 248 bits | Hash binding and hiding |
| Validity | Sigma proofs + Bulletproofs | One zero-knowledge STARK per operation ([Plonky3](https://github.com/Plonky3/Plonky3) 0.8.0, FRI, Keccak-256 Merkle trees) | Hash functions in the random-oracle model ([Ben-Sasson, Chiesa, Spooner 2016](https://eprint.iacr.org/2016/116)) |
| Spend authority | Ed25519 owner signature | Knowledge of sk with K = H(sk), proved inside the STARK | Hash preimage resistance |
| Amount delivery | ElGamal decryption handles | X-Wing hybrid KEM (ML-KEM-768 + X25519) channel, then AES-256-GCM notes ([X-Wing draft](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/), [FIPS 203](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.203.pdf)) | ML-KEM or X25519, whichever holds |

The account model, the instruction flow (configure, deposit, apply, transfer, withdraw) and the auditor role match Token-2022. Each transfer writes only the sender's and the recipient's accounts, so transfers to different recipients run in parallel. Proving runs in the user's browser; no server sees a witness.

## Alternatives and why they lose

| Alternative | Size per transfer | Why not |
| --- | --- | --- |
| Keep ElGamal, add PQ proofs later | ~1.1 KB today | Harvest-now-decrypt-later: published ciphertexts stay exposed whatever is upgraded later |
| Pedersen commitments + Bulletproofs + ML-KEM payloads | ~1 KB | Protects confidentiality, but soundness stays discrete-log. A valid stopgap, not a post-quantum end state |
| Lattice, account model (Lether, ACM CCS 2026, research artifact) | ~51.7 KB proof plus 11–17 KiB ciphertext | Not smaller, adds a structured-lattice assumption to soundness, research code, no Solana verifier |
| Lattice, note model ([CALLA](https://github.com/BlockstreamResearch/calla)) | 13.9 KB for 1-in-2-out | Note/UTXO model with a global tree (serialises transfers), preprint, no implementation source published |
| Note pool: global Merkle tree + nullifiers | Larger proofs (one path per input) | One shared tree serialises transfers; only needed to hide addresses, which Token-2022 does not hide either |
| Pairing SNARK wrap (Groth16/PLONK) | ~260 B | Not post-quantum, trusted setup, wrap not provable on a client ([No SNARK wrap](./no-snark-wrap.md)) |
| Other hash-based provers (ZK WHIR, Binius64, Stwo, Winterfell, RISC Zero, Plonky2) | 105 KB to >1 MB, or no ZK mode | Nothing released is smaller with zero knowledge; Plonky3's own hiding WHIR measured 105–135 KB for the commitment alone at these trace sizes |
| Attester, TEE or server-side proving | Small | Adds a trusted party or a server that sees secrets |

Production privacy systems checked (Zcash, Monero, Aztec, Penumbra, Aleo, Namada, Railgun, Starknet's confidential tokens) are not post-quantum today; for example, Aztec's documentation states its note encryption does not provide post-quantum privacy, and Starknet's channel opening uses ECDH on the STARK curve.

## Why Plonky3 specifically

- **Configurable field, hash and FRI parameters.** BabyBear (p = 2³¹ − 2²⁷ + 1) products fit in 64-bit registers on Solana's SBF VM, and the verifier's Merkle and Fiat–Shamir hashing uses Keccak-256 through Solana's `sol_keccak256` syscall.
- **Zero-knowledge mode** (`HidingFriPcs`, salted Merkle trees) is part of the release ([hiding_pcs.rs](https://github.com/Plonky3/Plonky3/blob/v0.8.0/fri/src/hiding_pcs.rs)), following [Haböck and Al Kindi, ePrint 2024/1037](https://eprint.iacr.org/2024/1037).
- **A built-in security calculator** ([p3-security](https://github.com/Plonky3/Plonky3/tree/v0.8.0/security)) gives conjectured and proven bits for the exact parameters ([Security level](./security-level.md)).

## Measured cost of the choice (devnet, 4,096-byte transactions)

| | Transfer | Apply | Withdraw |
| --- | --- | --- | --- |
| Proof bytes (20 proofs, min–max) | 39,313–42,642 | 43,570–45,490 | 33,247–34,688 |
| Transactions, one wallet approval | 12 (14 to a new recipient) | 12 | 10 |
| Verification CU per proof | 4.05–4.12M | 4.72–4.76M | 3.32–3.35M |
| Browser proving, Apple M4, median | 1.7 s | 3.3 s | 0.9 s |
| Security (Plonky3 calculator) | 128 conjectured / 75 proven | same | same |

For comparison, a Token-2022 confidential transfer carries 1,120 B of proof (192 B equality, 192 B ciphertext validity, 736 B range) and costs a fixed 6,400 + 16,400 + 200,000 CU in the native proof program ([zk-elgamal-proof](https://github.com/solana-program/zk-elgamal-proof)). Most of a pqcb proof is query openings (Merkle paths and opened rows), the price of soundness from hashes alone; a smaller part is zero-knowledge overhead (salts, the masking polynomial, random codewords).

> [!TIP]
> **How to verify**
> - Devnet programs: verifier [`2UwaFCm4…6Fc14fnw9`](https://explorer.solana.com/address/2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9?cluster=devnet), pqcb [`AnrheJu2…BAom1hhtu`](https://explorer.solana.com/address/AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb?cluster=devnet). Open any operation's transactions and sum the chunk sizes and CU.
> - `solana program show 2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9 --url devnet`
> - Token-2022 CT proof sizes and CU: `zk-sdk` and `zk-elgamal-proof` program sources linked above.
> - The demo's `/demo` page runs every operation on devnet and shows signatures, bytes and CU.

## Resources

- E. Ben-Sasson, A. Chiesa, N. Spooner. *Interactive Oracle Proofs.* TCC 2016-B. [ePrint 2016/116](https://eprint.iacr.org/2016/116).
- U. Haböck, Al Kindi. *A note on adding zero-knowledge to STARKs.* 2024. [ePrint 2024/1037](https://eprint.iacr.org/2024/1037).
- Plonky3 v0.8.0: [repository](https://github.com/Plonky3/Plonky3/tree/v0.8.0), [`hiding_pcs.rs`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/fri/src/hiding_pcs.rs), [`p3-security`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/security).
- NIST. *FIPS 203: Module-Lattice-Based Key-Encapsulation Mechanism Standard.* 2024. [PDF](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.203.pdf).
- D. Connolly, P. Schwabe, B. Westerbaan. *X-Wing: general-purpose hybrid post-quantum KEM.* IETF draft. [datatracker](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/).
- Solana: [zk-elgamal-proof](https://github.com/solana-program/zk-elgamal-proof), [token-2022](https://github.com/solana-program/token-2022).
- Lattice designs: [CALLA repository and paper](https://github.com/BlockstreamResearch/calla); Lether, ACM CCS 2026 (artifact parameters; per-transaction total unverified).
- Hash-based prover benchmarks: [privacy-ethereum csp-benchmarks](https://github.com/privacy-ethereum/csp-benchmarks/tree/4ec2ff80c27542b5f2220262ddd9576c417539c1/results).
- Aztec keys and encryption: [docs.aztec.network](https://docs.aztec.network); Starknet privacy: [encryption and keys](https://docs.starknet.io/build/starknet-privacy/encryption-and-keys).

*Last checked: 2026-12-23*
