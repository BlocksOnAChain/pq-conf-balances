# Proof size: pqcb STARK vs Token-2022 Confidential Transfers vs signatures

Date: 2026-12-17. Read-only research. Proposal · devnet demo · not audited.

> **Status note.** A snapshot from before Stage 0 and the 128-bit fix. The transaction counts here
> are from the attestor era (proofs checked off-chain). For on-chain-verified counts see
> `bench/results.json` (`e2e_devnet_v1`) and [`tx-reduction.md`](tx-reduction.md). The `config`
> block's "128-bit conjectured (ethSTARK)" is the claim [`pq128-prep.md`](pq128-prep.md) later
> found to be about 98–101 bits in Plonky3's calculator; Stage 1 fixes it.

## TL;DR

| What | Bytes per transfer | Transactions per transfer | Status |
| --- | --- | --- | --- |
| **pqcb transfer proof (STARK, hash-only)** | **~69 KB** (68,934-69,222 B) | 20 on devnet with 4 KB v1 txs (attestor era, measured); 70-73 with 1,232 B legacy txs (measured); streaming on-chain verifier: withdraw 16 (measured in LiteSVM), transfer not yet measured | Measured |
| **Token-2022 confidential transfer (ElGamal + sigma + Bulletproofs)** | **1,120 B** of proof; **1,864 B** proof data incl. public inputs | 8 as sent by `spl-token` CLI 5.3.0 (4 proof-verify, 1 transfer, 3 close) | Cited from official code; not measured in this repo |
| **Ed25519 signature (every Solana tx)** | 64 B (+32 B pubkey) | 0 extra | Cited (RFC 8032, solana-signature) |
| **ECDSA secp256k1 signature** | 64 B compact (Solana precompile, +1 B recovery id); up to ~72 B DER | 0 extra | Cited (SEC 1, solana-secp256k1-program) |
| PQ signature reference: ML-DSA-44 / -65 / -87 | 2,420 / 3,309 / 4,627 B (pk 1,312 / 1,952 / 2,592 B) | n/a | Cited (FIPS 204 Table 2) |
| PQ signature reference: SLH-DSA-128s / -128f | 7,856 / 17,088 B (pk 32 B) | n/a | Cited (FIPS 205 Table 2) |

Ratios: our transfer proof is ~62x the Token-2022 proof bytes (69,222 / 1,120), ~37x its full proof data (69,222 / 1,864), and ~1,080x an Ed25519 signature.

**These do not do the same job.** A signature only says "the key holder authorised this". The Token-2022 proofs show that encrypted amounts are well-formed and non-negative, under discrete-log assumptions on Curve25519/Ristretto that a large quantum computer breaks (Shor). Our STARK proves the whole state transition (old commitment opens to the balance, new balance = old - amount, amount and balance in range, ownership via secret key, auditor ciphertext correct) and relies only on hash functions (Keccak-256 commitments, Poseidon2 inside the circuit). That hash-only security is the reason for the size.

---

## 1. Our numbers (measured)

### 1.1 Proof sizes

From `bench/results.json` (main checkout), default config (D-011):

| Kind | `proof_bytes` | `proof_bytes_min` | `total_tx_bytes` (legacy) | `tx_count` legacy 1,232 B | devnet v1 4,096 B `tx_count` |
| --- | --- | --- | --- | --- | --- |
| transfer | 69,222 | 66,086 | 82,855 | 70 | 20 |
| apply | 73,606 | 73,350 | 89,950 | 76 | 22 |
| withdraw | 59,836 | 59,420 | 69,406 | 59 | 18 |

- Keys: `instructions.*`, `instructions_devnet_v1.*` (`bench/results.json`). The devnet v1 counts are from runs with the off-chain attestor (verification not on chain).
- Streaming on-chain verifier (`bench/results.json` -> `streaming_verifier`, now on main): withdraw upload + full verify in **16** v1 transactions with the planned order, 0 cranks, max 1,246,847 CU/tx, proofs 57,659-60,156 B. Transfer and apply counts under the streaming verifier were not measured yet at the time (they came with D-035).
- `config` in `bench/results.json`: BabyBear field, degree-4 extension, Keccak-256 Merkle, blowup 32, 22 queries, 20 grinding bits, FRI arity 8, `zero_knowledge: true`, 128-bit *conjectured* (ethSTARK) security. D-011 notes the ~124-bit challenge field means proven security is below 128.
- D-010 (`docs/DECISIONS.md`): measured 59-73 KB, above the design doc's 10-40 KB estimate; "Merkle authentication paths dominate".

### 1.2 Where the bytes go (measured)

Run: `cargo run --release --locked -p pqcb-circuits --example proof_breakdown` on an experimental branch whose `circuits/src` was identical to main (the `proof_breakdown` example is not merged). Output for one transfer proof of 68,934 B:

| Component | Bytes | Share | What it is |
| --- | --- | --- | --- |
| Merkle authentication paths | 30,602 | 44% | 956 Keccak digests x 32 B. Each of the 22 queries must prove its opened data sits in 6 committed trees: 3 input trees (random/hiding codewords, main trace, quotient) + 3 FRI folding rounds. Shared nodes are already de-duplicated (218 digests per input tree, not 22 x full height). |
| Opened values at query points | 25,086 | 36% | The actual numbers being spot-checked, 4 B per field element: quotient rows 11,639 B (16 matrices x 8 columns), main trace rows 7,349 B (83 columns opened; D-005 lists 79 circuit columns), hiding codewords 749 B, FRI sibling values 5,349 B. |
| Zero-knowledge salts | 7,992 | 12% | Random salt (4 field elements) on every opened Merkle leaf so openings leak nothing about balances or keys (D-006). The quotient tree alone is 6,007 B because it has 16 separately salted matrices. |
| Out-of-domain opened values | 3,640 | 5% | Trace and quotient evaluated at the random point zeta (extension-field elements). |
| Hiding-PCS opened values | 1,257 | 2% | Openings of the random polynomials that mask the trace (ZK). |
| Commitments, FRI commitments, final polynomial, PoW witness, lengths | ~357 | <1% | 100 + 100 + 129 B, remainder ~28 B. |

Withdraw (59,163 B): 24,520 B Merkle (41%), 22,599 B opened values, 7,595 B salts. It has 2 FRI rounds instead of 3 and a narrower trace (59 opened columns, 256 rows), hence smaller. Apply (72,966 B): 33,930 B Merkle; its trace is 1,024 rows, so each path is one level taller.

The older approximate breakdown in `bench/verifier-cu/exp-results/proofsize.json` (withdraw 58,235 / transfer 68,998 / apply 72,390 B; commitments 100 B; opened values 2,872 / 3,640 B) agrees with these totals.

### 1.3 Why it is that size (plain English)

1. **Hash-based proofs work by spot-checking.** The prover commits to a big table (the execution trace, stretched 32x by "blowup") with a Merkle tree, and the verifier asks to see 22 random spots. Each spot gives log2(32) = 5 bits of conjectured security: 22 x 5 = 110, plus 20 bits of proof-of-work grinding = 130 >= the 128-bit target (D-011, `security_model` in results.json). Fewer spots would mean less security.
2. **Each spot costs a lot.** For every spot the proof must include the whole opened row (83 trace columns, 128 quotient values, FRI siblings) and a Merkle path of 32-byte hashes proving the row is the committed one, in 6 different trees. 22 spots x 6 trees is where 80% of the bytes go.
3. **32-byte digests are the security.** With only hashes, collision resistance is what makes a forgery impossible, so digests cannot be shortened ([`pq-verification-options.md`](pq-verification-options.md) §3.2: "Shorter Merkle digests: rejected"; this is a design rule, not a measurement).
4. **Zero-knowledge adds ~15%.** Salts on every leaf plus masking polynomials (D-006) stop the opened rows from leaking balances, keys or randomness. A non-hiding STARK would be smaller but would leak.
5. **Elliptic-curve proofs are small for a reason we cannot use.** One 32-byte curve point carries ~128 bits of security on its own, so a sigma proof is just 3-7 such points (equality proof 192 B = 6 x 32 B) and a Bulletproof range proof is logarithmic (736 B for 128 bits). That compactness comes from the discrete-log structure, which is exactly what a quantum computer breaks.

Measured levers that remain (from [`pq-verification-options.md`](pq-verification-options.md) §3.2, sweep files under `bench/verifier-cu/exp-results/`): blowup 128 (22 -> 16 queries) cuts ~14% (transfer 60,108 B, measured in `proofsize.json`); 24 grinding bits cuts ~5%; narrower trace (lookup range checks) is unmeasured. At the 128-bit target with these circuits, proofs stay ~50-62 KB.

---

## 2. Today's Solana Confidential Transfers (cited from official code)

Sources: crates as published to crates.io by the Solana/Anza maintainers, read from the local cargo registry:
- `solana-zk-sdk` 4.0.0 (repo `solana-program/zk-elgamal-proof`, `zk-sdk/`)
- `spl-token-confidential-transfer-proof-generation` 0.5.1 (repo `solana-program/token-2022`, `confidential/proof-generation/`)
- `spl-token-cli` 5.3.0 and `spl-token-client` 0.16.0 (repo `solana-program/token-2022`, `clients/cli`, `clients/rust-legacy`)

### 2.1 Building blocks

| Item | Bytes | Source |
| --- | --- | --- |
| Ristretto point / scalar | 32 | `solana-zk-sdk-pod-0.1.2/src/lib.rs:11-15` (`UNIT_LEN`, `RISTRETTO_POINT_LEN`, `SCALAR_LEN`) |
| ElGamal pubkey | 32 | `solana-zk-sdk-4.0.0/src/encryption/mod.rs:44` |
| ElGamal ciphertext (commitment + decrypt handle) | 64 | `encryption/mod.rs:41` |
| AE (decryptable balance) ciphertext | 36 | `encryption/mod.rs:35` |
| Ciphertext-commitment equality proof | 192 | `sigma_proofs/mod.rs:29` |
| Batched grouped-ciphertext 3-handles validity proof | 192 | `sigma_proofs/mod.rs:44` |
| Range proof U64 / U128 / U256 (Bulletproofs) | 672 / 736 / 800 | `range_proof/mod.rs:52-74` |

### 2.2 What a confidential transfer carries

`TransferProofData` (`proof-generation-0.5.1/src/transfer.rs:69`) holds three proofs: equality, batched 3-handle ciphertext validity, and `BatchedRangeProofU128Data` (transfer amount split 16 + 32 bits, remaining balance 64 bits; `lib.rs:22-26`).

| Proof | Proof bytes | Public context bytes | Total | Struct source |
| --- | --- | --- | --- | --- |
| Equality | 192 | 128 (pubkey 32 + ciphertext 64 + commitment 32) | 320 | `proof_data/ciphertext_commitment_equality.rs` |
| Ciphertext validity (3 handles, batched) | 192 | 352 (3 pubkeys + 2 x 128 B grouped ciphertexts) | 544 | `proof_data/batched_grouped_ciphertext_validity/handles_3.rs` |
| Range U128 | 736 | 264 (8 commitments x 32 + 8 bit-lengths) | 1,000 | `proof_data/batched_range_proof/{mod.rs:36,51-52, batched_range_proof_u128.rs:32-37}` |
| **Sum** | **1,120** | 744 | **1,864** | |

Withdraw (`withdraw.rs:51`): equality (320) + `BatchedRangeProofU64Data` (264 + 672 = 936) = 1,256 B. Apply-pending-balance carries no ZK proof.

### 2.3 Transactions

`spl-token-cli-5.3.0/src/command.rs:1680-1750` (confidential transfer without fee):
- 3 `confidential_transfer_create_context_state_account` calls; the range proof one passes `split_account_creation_and_proof_verification = true`, which sends account creation and proof verification as **2 separate transactions** (`spl-token-client-0.16.0/src/token.rs:2586-2610`, comment: "Some proof instructions are right at the transaction size limit"). So 4 txs to verify proofs.
- 1 `confidential_transfer_transfer` tx.
- 3 `confidential_transfer_close_context_state_account` txs (rent refund).
- **Total: 8 transactions** as the CLI sends them. Withdraw by the same reading: 3 + 1 + 2 = 6.

Not verified: whether the three close instructions (or the small proofs) can be packed into fewer transactions by a custom client. Check: build one tx with multiple `CloseContextState` ixs against a local validator.

### 2.4 Measured in this repo

`bench/token2022-baseline.mjs` + `results.json.baseline_token2022_ct`: only **configure** succeeded (2 txs, 768 B, 9,956 CU). Deposit/apply failed with `InvalidInstructionData` and transfer panicked in the CLI, so **there is no measured Token-2022 transfer size in this repo**; section 2 figures are from code. Check to settle: rerun the baseline with a CLI version that matches the validator's Token-2022 program and record `total_tx_bytes` for transfer.

---

## 3. Signatures (cited)

| Scheme | Signature | Public key | Source |
| --- | --- | --- | --- |
| Ed25519 | 64 B | 32 B | RFC 8032 §8 (lines 1279-1280 of rfc8032.txt: "Ed25519 ... public keys are 32 octets; signatures are 64 octets"); `solana-signature-3.6.0/src/lib.rs:31` `SIGNATURE_BYTES = 64`; `ed25519-dalek-2.2.0/src/constants.rs:13,19` |
| ECDSA secp256k1 (Solana precompile) | 64 B (r, s) + 1 B recovery id | 64 B uncompressed (20 B Ethereum address in the ix) | `solana-secp256k1-program-3.1.1/src/lib.rs:809-813` |
| ECDSA (generic DER) | up to ~72 B | 33 B compressed | SEC 1 v2 `ECDSA-Sig-Value ::= SEQUENCE { r INTEGER, s INTEGER, ... }`. The 72 B maximum is my derivation from DER encoding of two 256-bit integers (2 x (2 + 33) + 2), not a number stated in the spec. |
| ML-DSA-44 / 65 / 87 (FIPS 204) | 2,420 / 3,309 / 4,627 B | 1,312 / 1,952 / 2,592 B | FIPS 204 Table 2 |
| SLH-DSA-SHA2/SHAKE-128s / 128f (FIPS 205) | 7,856 / 17,088 B | 32 B | FIPS 205 Table 2 |

Falcon / FN-DSA not included: its FIPS was not read for this report.

Context: an Ed25519 signature is required on every pqcb transaction too; replacing it with a PQ signature is a separate (protocol-level) question. Note the hash-based PQ signature SLH-DSA-128f (17 KB) is the same family of trade-off as our STARK: hash-only security costs kilobytes.

---

## 4. What is measured vs cited vs unverified

- **Measured (this repo):** pqcb proof sizes and tx counts (`bench/results.json`); byte breakdown per component (`proof_breakdown` run, experimental branch); streaming-verifier withdraw 16 txs (`bench/results.json`, LiteSVM, devnet feature set).
- **Cited from official code/specs:** all Token-2022 / ZK ElGamal sizes and the 8-tx CLI flow; Ed25519, secp256k1, ML-DSA, SLH-DSA sizes.
- **Unverified:** (1) a measured on-chain Token-2022 confidential-transfer byte total (baseline script failed); (2) the minimum tx count for Token-2022 with a custom client; (3) pqcb transfer/apply tx counts under the streaming verifier (expected ~ceil(bytes / 3,866) by the step-1 capacity model, not measured); (4) why 83 trace columns are opened vs 79 in D-005 (likely added columns, not checked).
