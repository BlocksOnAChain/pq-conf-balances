# PQ confidential balances: are there better proof systems than Plonky3 FRI?

*2026-12-22 · [M] measured in an official benchmark, paper or code · [E] estimate, method given · [U] unverified, settling check named · 4 KB = today's v1 transaction cap · tx counts at 4 KB use `1 + ⌈(proof − 3,345) / 3,866⌉` (pqcb's measured chunking)*

## TL;DR

- **As released, nothing is clearly better.** Among published post-quantum, zero-knowledge, client-side provers, pqcb's 55–65 KB proof is already the smallest by a wide margin. On the [privacy-ethereum CSP benchmark](https://github.com/privacy-ethereum/csp-benchmarks/tree/4ec2ff80c27542b5f2220262ddd9576c417539c1/results), a few-Poseidon statement costs 149 KB on Plonky2 (FRI, ZK, 97 bits) and about 1.13 MB on ProveKit (WHIR, ZK, 128 bits). Binius64 (ZK, 96 bits) needs 395 KB for SHA-256-128 B [M]. Lattice designs are not smaller in an account model and have no Solana verifier.
- **Zero-knowledge WHIR, the one lead, was measured and fails.** Plonky3 0.8.0's hiding WHIR, run unmodified at pqcb's sizes (BabyBear degree 5, Keccak Merkle, log rate 7), gives **105–135 KB at the proven (Johnson) bound for the commitment alone**, about 2× today's full FRI proof. Hiding makes WHIR 3–4× larger, and the release's own security report puts hiding WHIR with our field at 0–52 proven bits, so it does not reach proven 128 either [M, see below].
- **Recommendation.** Keep the current stack. Two smaller changes use released code only: batch proofs via `p3-batch-stark` (ZK supported), and a blowup sweep above 128.
- **Solana status changed.** SIMD-0784 (12 KB) was **closed unmerged on 2026-12-22**; its author moved it to [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787). The 12 KB column below therefore has no live proposal behind it. SIMD-0742 (8 KB) is a merged Draft with no feature gate.

## Solana limits used

| Limit | Value | Status / source |
|---|---|---|
| Tx size | 4,096 B (v1), 1,232 B legacy/v0 | Active; [`transaction_limits.rs#L23-L25`](https://github.com/anza-xyz/agave/blob/01933600bb/runtime-transaction/src/transaction_limits.rs#L23-L25) |
| CU per tx / heap | 1,400,000 / 256 KiB | [`execution_budget.rs#L26-L35`](https://github.com/anza-xyz/agave/blob/01933600bb/program-runtime/src/execution_budget.rs#L26-L35) |
| CU per block / per writable account | 50M / 20M at 200 ms slots | [`slot_params.rs` `SLOT_PARAMS_200MS`](https://github.com/anza-xyz/agave/blob/01933600bb/runtime/src/slot_params.rs). `reduce_slot_time_to_200ms` is active on mainnet since slot 454,464,000. `raise_block_limit_200ms_60m` is pending (mainnet RPC `getMultipleAccounts`, slot 484,590,613) |
| 12 KB tx (SIMD-0784) | — | [PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784) closed, not merged, 2026-12-22 |
| 8 KB tx (SIMD-0742) | — | [PR #742](https://github.com/solana-foundation/solana-improvement-documents/pull/742) merged as Draft; no gate in Agave master |
| Hash syscalls | Keccak, SHA-256 active; Poseidon (BN254, Circom parameters) active since slot 278,208,000; Blake3 and big-mod-exp pending | Feature accounts read on mainnet; [`syscalls/src/lib.rs`](https://github.com/anza-xyz/agave/blob/01933600bb/syscalls/src/lib.rs) |

## Comparison table

| Candidate | Proof size | Tx @4 KB / @12 KB | Verifier CU | Client prove | Security | ZK | Maturity | Migration |
|---|---|---|---|---|---|---|---|---|
| **pqcb today** (Plonky3 0.8.0 uni-STARK, HidingFriPcs, Keccak) | 55–65 KB [M] | 15–17 [M] / 7–8 [M, LiteSVM] | 5.7–7.3M [M] | 1.37 s transfer, browser [M] | 128 conj. / 75 proven [M] | Yes | Devnet; no production ZK-Plonky3 anywhere | — |
| Same at proven 128 (34 queries) | 104–121 KB [E, D-056] | 27–33 / ~10 | 12–14M [E] | ~2× [E] | 128 proven | Yes | Same | Config only |
| ZK multilinear STARK on `p3-whir` HidingWhirPcs, Johnson | 105–135 KB PCS alone [M] | ≈28–36 / — [E, from PCS size alone] | [U] | [U] | 0–52 proven bits per the release's report [M] | PCS yes; AIR layer must be built | Released in 0.8.0; no production; **ruled out** |
| Same, capacity regime | ≈30–35 KB [E] | ≈9–10 / ≈3–4 | lower [E] | [U] | 128 conj.; conjecture has general counterexamples | As above | As above | As above |
| STIR (`p3-stir`) | 114 vs 211 KiB FRI at 2^26 [M, paper] | — | — | — | Johnson supported | **No** (`ZK = false`) | Released | Not usable as released |
| ProveKit (Spartan + WHIR, BN254 field) | ≈1.13 MB, Poseidon ×2–16 [M, CSP] | ≈292 / ≈95 | [U] | 219 ms, M1 native [M] | 128 Johnson [M] | Yes | v1.0.2, not audited per CSP metadata | Full rewrite (Noir) |
| Binius64 | 395 KB, SHA-256 128 B [M, CSP] | ≈102 / ≈34 | [U]; GF(2^128) arithmetic without carry-less multiply in SBF | 46 ms [M] | 96 [M] | Yes (Spartan + ZK wrapper) | Not audited | Full rewrite |
| Basefold / Flock; Ligero / Ligetron; Ligerito | 390 KB; 3.1 MB; 255 KiB at 2^24 [M] | ≥100 | [U] | 32–400 ms [M] | 100; 128; [U] | No; no; [U] | Research | Not better |
| Stwo (Circle STARK, M31) | [U] at our size | [U] | [U] | [U] | 96 conj. default | **No ZK mode in repo** | Production (SHARP) | Not usable without own ZK layer |
| Winterfell | 51–94 KB at its examples [M] | — | — | — | — | **No** | Unaudited research | No |
| RISC Zero STARK | 218 KB, SHA-256 [M, CSP] | ≈57 / ≈19 | [U] | 18.5 s, M1 [M] | 96 | Claimed, "no mathematical argument" | Partially audited | No |
| Plonky2 (reference) | 149 KB [M, CSP] | ≈39 / ≈13 | [U] | 1.5 s [M] | 97 | Yes | Audited | No |
| Lattice account model (Lether) | 51.7 KB proof + 11–17 KiB ciphertext [M, artifact] | ≈17–18 [E] / ≈6 | no SBF verifier [U] | "sub-second" [U] | MSIS/MLWE | Yes | Research artifact | Very large |
| Lattice notes (CALLA) | 13.9 KB, 1-in-2-out [M, preprint] | ≈4 / 2 | [U] | 89 ms, M3 Pro [M] | Structured lattices | Yes | No code published | Very large; note model is out of scope |
| LaBRADOR / Greyhound | 58 KB at 2^20 R1CS; 53 KB eval at N=2^30 [M, abstracts] | ≈16 [E] | no SBF verifier [U] | [U] | MSIS | Base protocol not ZK | Research C code | Very large |
| Lattice folding (LatticeFold+, Neo) | n/a (needs a final SNARK) | — | — | — | MSIS | — | Research | Incompatible (see below) |
| **Batch proof** (`p3-batch-stark`, apply + transfer in one proof) | ≈100–108 KB vs ≈124 KB separate [E] | ≈27–29 vs 33 / — | ≈same total [E] | ≈sum [E] | Unchanged | Yes | Released 0.8.0 | Medium: own code |
| Blowup 256/512 in today's config | trend ↓ [M sweep at 16→32]; [U] beyond 128 | [U] | ≈same | 2–4× [E] | Unchanged | Yes | Config | Small |

## Assessment per candidate

**ZK WHIR in Plonky3 0.8.0 (measured, ruled out).** `p3-whir` ships a hiding multilinear PCS ([`zk/mod.rs`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/whir/src/pcs/zk/mod.rs), [ePrint 2026/391](https://eprint.iacr.org/2026/391)). It avoids the quotient tree, the separate R tree and per-matrix salts, so it looked like a way to get proven 128 bits at today's size. Measured with the released crates (commit a21e3ed4) at pqcb's committed sizes (2^14 withdraw, 2^16 transfer, 2^17 apply), BabyBear degree 5, Keccak-256 Merkle, log rate 7, best over folding and mask settings [M]:

| Mode | 2^14 | 2^16 | 2^17 |
|---|---|---|---|
| Johnson (proven), ZK | 105 KB | 135 KB | 134 KB |
| Johnson, no ZK | 30 KB | 44 KB | 47 KB |
| Capacity (conjectured), ZK | 56 KB | 68 KB | 69 KB |

- Hiding costs a fixed 75–145 KB, mostly the openings of the mask spot checks; that makes ZK WHIR 3–4× larger than non-ZK.
- The release's security report for hiding WHIR (labelled diagnostic) gives 0–52 proven bits with the degree-5 field; a degree-8 field reaches 108.5 bits at 204 KB.
- The capacity mode is about today's size but conjectured, needs 20–25 bits of grinding and 12–16 s native proving.
- These are commitment sizes only; the masked zerocheck layer pqcb would have to write (`p3-multi-stark` is not hiding, [`contract/mod.rs#L7`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/multi-stark/src/contract/mod.rs#L7)) only adds bytes.

**worldfnd WHIR / ProveKit.** The [`whir` README](https://github.com/worldfnd/whir/blob/main/README.md) says ZK mode "requires Johnson decoding" and calls capacity "conjectural… has counterexamples". ProveKit is the only shipping hash-based ZK prover aimed at phones and browsers ([security model](https://github.com/worldfnd/provekit/blob/3cb5835fea0bd433dbe9c0267f314ee5bbccdd74/docs/src/content/docs/concepts/security-model.mdx)). Its proofs are about 1.1 MB at the configuration benchmarked, which is tuned for prover speed. It is a useful prior-art reference, not a drop-in.

**STIR.** Its argument is 1.25–2.46× smaller than FRI ([ePrint 2024/390](https://eprint.iacr.org/2024/390)), but `TwoAdicStirPcs` sets `ZK = false` ([`stir/src/pcs.rs#L688`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/stir/src/pcs.rs#L688)). WHIR supersedes it for this purpose.

**Binary-field systems (Binius64, Basefold/Flock, Ligerito).** They are fast to prove, but their proofs run to hundreds of KB, and `p3-binary-pcs` is "binding, not hiding" ([README](https://github.com/Plonky3/Plonky3/blob/v0.8.0/binary-pcs/README.md)). On SBF, GF(2^128) arithmetic has no carry-less multiply [U: profile]. None of them is better for pqcb.

**Stwo / Circle STARKs.** They are in production: the README says Stwo "powers SHARP" ([README#L37-L39](https://github.com/starkware-libs/stwo/blob/d5a6afa9be3bea86032156401d37c079ddd3204d/README.md#L37-L39)), and Stwo-Cairo proofs settle on Ethereum L1 at 96 bits conjectured by default ([README#L146](https://github.com/starkware-libs/stwo-cairo/blob/2b1fb4ded5496fb2db4e8261cd5ee5ef6b710839/README.md#L146)). The repo now includes Keccak Merkle trees, which removes the earlier hash objection. It has no hiding mode, though (no ZK/blinding code under `crates/`), so it fails the ZK requirement as released.

**Winterfell / RISC Zero.** Winterfell does "NOT [provide] perfect zero-knowledge" and is unaudited ([README#L12,#L40](https://github.com/facebook/winterfell/blob/2f78ee9bf667a561bdfcdfa68668d0f9b18b8315/README.md#L40)). RISC Zero "targets perfect zero-knowledge" but has "not written a mathematical argument" for it, and targets 96 bits ([security model](https://dev.risczero.com/api/security-model)). Its proofs are larger and its proving is server-class.

**Lattices.** These findings confirm the earlier report. Lether is the best published account-model design and is not smaller once ciphertexts are counted. CALLA is small but note-based, which the roadmap already rejects, and has no code. LaBRADOR ([ePrint 2022/1341](https://eprint.iacr.org/2022/1341)) and Greyhound ([ePrint 2024/1293](https://eprint.iacr.org/2024/1293)) are not ZK in their base form, and no SBF verifier exists for any of them. All of them add a structured-lattice soundness assumption, where pqcb's soundness today rests on hashes only.

**Lattice folding** ([LatticeFold+](https://eprint.iacr.org/2025/247), [Neo](https://eprint.iacr.org/2025/294), [SALSAA](https://eprint.iacr.org/2025/2124)). A folding prover needs the witnesses of every instance it folds. A public aggregator would therefore see balances, and folding on the device does not shrink a single proof. This does not fit pqcb's "proving on the client only" rule. Hash-based recursion over finished ZK proofs (D-057) remains the only aggregation that keeps witnesses private.

**Batch proofs (released, no patch).** `p3-batch-stark` 0.8.0 proves several AIR instances under one commitment and one FRI opening, with ZK handled ([`prover.rs#L154-L241`](https://github.com/Plonky3/Plonky3/blob/v0.8.0/batch-stark/src/prover.rs#L154-L241)). A combined "apply + transfer" proof shares Merkle paths but keeps both sets of opened values and salts. The saving is ≈15–20% per receive-and-pay pair [E, from the measured byte breakdown]: less than the parking-lot estimate of 36 → 18 transactions, which assumed a merged circuit. The same mechanism serves multi-recipient payouts.

**Syscalls.** Poseidon is active, but over BN254 with Circom parameters, so it does not match a BabyBear circuit. Keccak, already in use, is cheaper per Merkle node. Blake3 and big-mod-exp are not active. Hashing is ≤6% of verifier CU today, and most of the rest is serde, transcript formatting and an unused RNG ([`tx-reduction.md`](tx-reduction.md) §1.3). A lean verifier in pqcb's own code would cut CU for any proof system, but it does not cut transactions at 4 KB.

## Open questions

- Whether a future Plonky3 release cuts the hiding overhead of WHIR (mask spot checks) or its proven-bit accounting with small extension fields; if so, re-measure.
- Greyhound's size: the ePrint abstract says 53 KB at N=2^30, while the earlier report cited 93 KB from a different abstract. Check the CRYPTO 2024 paper's table.
- Proof size of `p3-batch-stark` for apply + transfer: run it with the two existing AIRs and the deployed config.
- Proof size at blowup 256/512 with 12–14 queries, and the browser prove time it costs (extend `bench/results.json` `sweep`).
- Status of the 12 KB proposal after [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787), and whether any `raise_block_limit_200ms_*` gate is scheduled.
