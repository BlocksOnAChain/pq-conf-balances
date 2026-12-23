# Research

*Proposal · devnet demo · not audited*

How pqcb (post-quantum confidential balances on Solana) was designed, what was measured, and what is still open. Every figure is either measured on devnet or LiteSVM, or labelled as an estimate or projection with its method; every cryptographic claim links to a paper, textbook, specification or source file.

| Page | Verdict | Key number |
| --- | --- | --- |
| [Why hash commitments and STARKs](./why-hash-commitments-and-starks.md) | No PQ replacement for ElGamal is small; hash commitments + a ZK STARK rest on the weakest assumptions and already verify on-chain | 33–45 KB per proof vs 1,120 B for Token-2022 CT |
| [Security level](./security-level.md) | 128 bits conjectured, 75 proven in Plonky3's calculator; the query phase limits the proven figure | Proven 128 costs 125–148 KB per proof |
| [Changes to Plonky3](./plonky3-changes.md) | Five cost-only verifier patches; two demo-only format changes (one salt per leaf, R in the trace tree), not reviewed by a cryptographer | −7.7 to −8.7 KB per proof, about −2 transactions |
| [Transaction count](./transaction-count.md) | At 4 KB bytes set the count, not compute; 12 KB does most of the work | 12 / 12 / 10 today → 4 / 5 / 4 at 12 KB (LiteSVM) |
| [No SNARK wrap](./no-snark-wrap.md) | A pairing wrap gives one transaction but is not PQ, needs a trusted setup and cannot be proved on a client | ~14 GB prover memory for SP1's Groth16 wrap |
| [Verification options](./verification-options.md) | Streaming verifier program today; a native syscall cuts compute, not transactions; PQ signatures cannot replace the proof | 3.3–4.7M CU per proof |
| [Aggregation](./aggregation.md) | The only route to proven 128 and low per-transfer cost; blocked upstream | ~283 KB per batch at any size; ~1.2 tx per transfer at N = 64 (estimate) |
| [Migration](./migration.md) | Needs a new program; every path today reveals the migrated amount once | 4 paths, 1 available today |
| [Native verifier end state](./native-verifier-end-state.md) | pqcb and a native STARK-verify syscall are complementary; proof bytes remain the last gap | One-transaction budget ≈ 11.2 KB |
| [Alternative designs](./alternative-designs.md) | One-transaction designs share the core but not the evidence; their protocol-hygiene ideas are being adopted | Fixed verifier units alone: 1.48M CU > 1.4M cap |

*Last checked: 2026-12-23*
