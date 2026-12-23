# Verification options: on-chain program, native syscall, PQ signatures

*Proposal · devnet demo · not audited*

> [!NOTE]
> **Verdict.** Verification runs today as a **streaming verifier program** on Solana's SBF VM: 3.3–4.7M CU per proof, spread over the upload transactions, with no trusted party. A **native STARK-verify syscall** would cut that compute to one native call, but saves no transaction at 4 KB and does not exist yet. **PQ signatures (ML-DSA, Falcon)** cannot replace the proof: a signature cannot hide amounts or prove conservation. They belong to the authority layer, not the spend path.

## What each option can do

| | Streaming verifier program (live) | Native STARK-verify syscall (proposed idea) | PQ signature (ML-DSA-44 / Falcon) |
| --- | --- | --- | --- |
| Proves balance conservation, range, note openings | Yes | Yes | **No** |
| Trust | None beyond the program | None beyond validator clients | Needs a trusted signer that sees plaintext (attester model) |
| Cost per operation | 3.3–4.7M CU over 10–14 txs | Native cost, unmeasured; earlier estimate 0.04–0.07M CU from native verify time × 30 CU/µs | 2,420 B signature + 1,312 B key (ML-DSA-44); 274,300–377,000 CU pure-SBF verify (reported) |
| Transactions | 12 / 12 / 10 (devnet) | Same at 4 KB (bytes bind) | Adds bytes to every signed transaction |
| Availability | Devnet today | No SIMD | No syscall or precompile; [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) typed signers: Idea; Falcon [SIMD-0461](https://github.com/solana-foundation/solana-improvement-documents/pull/461): closed unmerged |

## The streaming verifier

The Plonky3 0.8.0 `uni-stark` verifier, split into units that run inside the upload transactions:

1. A verify session binds the circuit kind, the Keccak hash of the proof, its section table and the public values.
2. Each upload writes one chunk and runs the units whose inputs are on-chain: transcript and proof-of-work, periodic columns and constraints at the out-of-domain point, opened rows and Merkle multi-openings per batch, FRI folds and commit-phase checks, and a final check that the uploaded bytes hash to the bound value. Each unit has a static CU bound, so every transaction stays under 1.4M CU.
3. When the session is verified, the pqcb instruction checks verifier ID, kind and public values, consumes the session and applies the state change.

**Measured:** 540 LiteSVM flows at 4 KB verified, at most 1,289,977 CU in one transaction; verification per proof 4.10M / 4.74M / 3.33M CU mean (T / A / W). Making this fit required five cost-only patches to Plonky3 (an unstable call, a pinned quotient-chunk count to avoid SBF call-depth overflow, Keccak through `sol_keccak256`, a sparse dot product, direct transcript bytes) and a hand-written, bounds-checked proof decoder ([Plonky3 changes](./plonky3-changes.md)). The query-independent units alone (transcript, periodic columns, constraints) cost 1.48M CU for a transfer, more than one transaction's cap before any Merkle path is checked.

**Tamper resistance on devnet:** tampered proof, replay against a stale commitment, redirect to another recipient, drain past the pool cap and rate-limit violation are all rejected with the expected errors (5 / 5).

## A native syscall

A narrow `sol_stark_verify(vk_hash, public_inputs, proof)` would read the AIR's constraints as data from an immutable verifying-key account and run with fixed field, hash and FRI parameters in both validator clients. Effect, from the byte model in [Transaction count](./transaction-count.md):

- **Transactions:** unchanged at 4 KB (11–12 / 12 / 9–10); 4 / 4 / 3 at 12 KB against 4 / 5 / 4 with 12 KB alone.
- **Compute:** ~4M CU per proof replaced by one call; more confidential operations per block.
- **Engineering:** no streaming units, no per-unit bounds, no SBF patches; an independent second implementation of the verifier in each validator client.

What it needs, and what pqcb contributes to it, is on [Native verifier end state](./native-verifier-end-state.md).

## PQ signatures: where they fit

Spend authority is already post-quantum: the STARK proves knowledge of sk with K = H(sk) under Poseidon2, so an ML-DSA signature on a spend would add bytes and protect nothing new. What is still Ed25519:

| Surface | Effect of a broken Ed25519 key |
| --- | --- |
| Transfer / apply / withdraw | None: authority is in the proof |
| Fee payer and one-click session key | Censorship, loss of the leftover fee budget; cannot move confidential balances |
| Owner-signed setup (configure, auditor channel, inbox policy) | Can alter account setup, not spend |
| Upgrade, mint and admin authorities | Can change programs and parameters: the most important surface to move to PQ |

At 4 KB a typed ML-DSA-44 signer (1 + 1,312 + 2,420 B) fills 91 % of a transaction ([SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md)), so upload fee payers should stay Ed25519. The order is: PQ authorities first, then PQ owner keys once typed signers ship.

## Solana status (checked 2026-12-23)

| Item | Status |
| --- | --- |
| STARK-verify, BabyBear or Poseidon2 syscalls | No proposal in the SIMD repository |
| [SIMD-0579](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0579-keccak-p1600-syscall.md) Keccak-p[1600] | Idea |
| [PR #788](https://github.com/solana-foundation/solana-improvement-documents/pull/788) SHAKE256 syscall | Closed unmerged; its text reports the ML-DSA-44 CU figures above |
| [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) typed signers (ML-DSA-44 first) | Idea |
| [PR #461](https://github.com/solana-foundation/solana-improvement-documents/pull/461) Falcon verify syscall | Closed unmerged |

> [!TIP]
> **How to verify**
> - Verifier on devnet: [`2UwaFCm4…6Fc14fnw9`](https://explorer.solana.com/address/2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9?cluster=devnet); per-transaction CU is visible on each upload.
> - Attack rejections: the demo's attack lab sends each case on devnet and shows the signature and error.
> - ML-DSA sizes: [FIPS 204](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.204.pdf), Tables 1–2.

## Resources

- NIST. *FIPS 204: Module-Lattice-Based Digital Signature Standard.* 2024. [PDF](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.204.pdf).
- SIMDs: [0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md), [0579](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0579-keccak-p1600-syscall.md), [PR #461](https://github.com/solana-foundation/solana-improvement-documents/pull/461), [PR #788](https://github.com/solana-foundation/solana-improvement-documents/pull/788).
- Agave: [`execution_budget.rs`](https://github.com/anza-xyz/agave/blob/01933600bb/program-runtime/src/execution_budget.rs) (1.4M CU per transaction, compute-unit-to-time ratio).
- Plonky3 v0.8.0: [`uni-stark` verifier](https://github.com/Plonky3/Plonky3/tree/v0.8.0/uni-stark).

*Last checked: 2026-12-23*
