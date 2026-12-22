# STARK-inside-SNARK and migration from Token-2022 confidential transfers

*2026-12-22 · [M] measured (`bench/results.json` key), [M-x] measured in an earlier pqcb report, [C] code or official doc, [O] mainnet read-only RPC (slot given), [E] estimate (method shown), [U] unverified (check named) · Agave `1fd59ad`, Token-2022 `2305000`, zk-elgamal-proof `eac70cf` · T / A / W = transfer / apply / withdraw*

## TL;DR

- **Q1: not viable for a post-quantum design.** A SNARK wrap gives up PQ soundness, needs a trusted setup, and the wrap cannot be proved on the client. Only a classical-soundness interim on BLS12-381 stays on file.
- **Q2: a new program is required.** Migration is possible, but every path available today reveals the migrated amount once.
- **Two pqcb findings.**
  - pqcb's `transfer_checked` passes no extra accounts, so underlying mints with transfer hooks will likely fail deposit and withdraw [E].
  - A Token-2022 permanent delegate can move tokens out of the pqcb vault, which backs every holder [C].
- **Q1 detail.** A wrap would cut a transfer from 15–17 transactions and 5.7–7.3M CU to one transaction and about 0.1M CU [E]. Every released pipeline (SP1, RISC Zero) ends in BN254, which the Ethereum Foundation says "should now be treated as insecure, including against classical, non-quantum attackers". None takes a custom Plonky3 AIR. STARK-to-STARK compression stays PQ but gives 213–283 KB [M-x], larger than today.
- **Q2 detail.** Token-2022 accepts proofs only from the native ZK ElGamal program, no primitive links an ElGamal ciphertext to a hash commitment, and migration cannot protect data already published under ElGamal.

## Q1: STARK-inside-SNARK

### Candidate stacks

| Stack | Takes a Plonky3 BabyBear proof? | Final proof | Curve / setup | Status |
|---|---|---|---|---|
| **SP1** v6.10.0 → gnark Groth16 / PLONK | Only via a guest running the pqcb verifier (Keccak precompile exists [C]) | Groth16 ~260 B, PLONK ~868 B [C] | BN254. Groth16: circuit-specific ceremony; PLONK: Aztec Ignition [C] | Released; `sp1-solana` "not audited for production use", v2.0.0 vk [C] |
| **RISC Zero** → stark2snark Groth16 | Only via a guest | Groth16 | BN254 | Released. Groth16 prover "*only* works on x86" [C]. No official Solana verifier found [U: risc0 org] |
| **Custom** Plonky3 → BN254-Poseidon2 STARK → gnark Groth16 | Via recursion. Plonky3 ships `bn254` + Poseidon2; Plonky3-recursion has no BN254 outer or gnark wrap at `3a69ba6` [C] | ~256 B | BN254, own ceremony | Not built |
| **Custom** gnark Groth16 over BLS12-381 | Directly, non-native BabyBear + Keccak | 192–384 B [E: 2 G1 + 1 G2] | BLS12-381, own ceremony | Not built. Plonky3 has no BLS12-381 field [C]. Circuit size [U] |
| **Plonky3-recursion** (STARK → STARK) | Yes, after a KoalaBear port | 213–283 KB [M-x, `aggregation-feasibility.md` §3.4] | Hash-based, transparent | Unaudited, 0.9.0-rc.2; ZK at degree 5 fails [M-x] |
| Lattice SNARKs (LaBRADOR, Greyhound) | No | 53–58 KB [M-x, `pq-alternatives-2026-12.md`] | MSIS | Research; not ZK; no SBF verifier |

SP1's own STARK is not PQ either: it assumes discrete log on a curve over KoalaBear⁷ ("at least 100 bits"), and its STARK proofs "do not currently satisfy the zero-knowledge property" [C, security model]. Its announced hash-based wrapper, VEIL, is unreleased [U].

### On-chain side

| Item | Value | Source |
|---|---|---|
| BN254 syscalls | Active: base slot 275,616,000; G2 (SIMD-0302) 425,520,000; little-endian (SIMD-0284) 425,088,000 | [O] slot 484,681,514 |
| BLS12-381 syscalls (SIMD-0388, Activated) | Active: slot 425,952,004 | [O]; [C] |
| BN254 costs | Pairing 36,364 CU + 12,121 per extra pair; G1 mul 3,840 | [C] `execution_budget.rs` L257-L271 |
| BLS12-381 costs | Pairing 25,445 + 13,023 per extra pair; G1 mul 4,627; G1/G2 validate 1,565 / 1,968 | [C] L272-L283 |
| Groth16 verify, BN254 | 78,293 / 82,704 / 108,762 CU at 1 / 2 / 8 inputs | [C] `groth16-solana` README |
| Groth16 verify, BLS12-381 | ≈85–100k CU [E: 4 pairs 64.5k + 2-input MSM ≈9.5k + validation ≈10k + parsing] | No Solana crate found [U] |
| SIMD-0650 (BN254 pairing to G_T) | Idea | [C] |

**One transaction fits:** proof (~260 B) + settle data (174–206 B [M-x]) + accounts < 1,232 B [E]. The vk compiles into the program; the ~60 public values bind via a `sol_sha256` digest [E]. Settle ≈12k CU [M-x].

### Prover side and trust

| Step | Where | Cost |
|---|---|---|
| pqcb STARK (unchanged) | Browser | T 1.37 s, 1.26 GB peak RSS [M `browser_prove_bench.stage1`] |
| Verifier as a zkVM guest | Server | Cycles [U]; proxy: 5.7–7.3M CU on-chain [M-x, `tx-reduction.md`] |
| Core + compressed | Server | SP1: 16+ cores, 16 GB+ [C] |
| Groth16 wrap | Server | SP1: "roughly 14GB of memory for Groth16 and 60GB for PLONK" [C]; RISC Zero: x86 only [C] |

- **Not on the client.** wasm32 memory caps at 4 GiB; a 16 GB native desktop could run the wrap [E], a phone or browser cannot.
- **Privacy unchanged off-client.** pqcb proofs are ZK (`config.zero_knowledge: true` [M]) and already on-chain; the wrapper sees public data plus IP and timing.
- **Trust is liveness only** (censor, not forge); keep the direct path. Breaks ROADMAP rules 1–2, not 3.

### Security and comparison

| | pqcb today | SP1 guest + Groth16 (BN254) | RISC Zero guest + Groth16 (BN254) | Custom Groth16, BLS12-381 | STARK→STARK |
|---|---|---|---|---|---|
| Proof | 53.5–64.7 KB [M `stage3a.planner`] | ~260 B [C] | ~256 B [E] | 192–384 B [E] | 213–283 KB [M-x] |
| Txs (4 KB) | T 16, A 17, W 15 [M `oneclick_devnet_v1_stage3a`] | 1 [E] | 1 [E] | 1 [E] | ~56–74 per batch [M-x/E] |
| Verify CU | 5.7–7.3M total, ≤1.25M/tx [M-x / M `instructions_devnet_v1`] | ~83k + ~12k [C + M-x] | same | ≈85–100k [E] | 31–34M per batch [E] |
| Classical soundness | 128 conj. / 75 proven [M `security`] | min(STARK, zkVM, curve); EF: treat BN254 as insecure [C] | same | min(STARK, curve); BLS12-381 level [U: draft-irtf-cfrg-pairing-friendly-curves §4] | Hash-based |
| PQ soundness | Yes | **No**: Shor recovers the setup trapdoor. Live attack, bounded by W ≤ D | No | No | Yes |
| ZK | Hiding FRI, salt ≈124 bits (`p1-p2-plonky3.md`) | Groth16 is ZK [C]; perfect ZK [U: ePrint 2016/260] | same | same | Hiding (after fixes) |
| Setup | Transparent | Succinct ceremony / Ignition [C] | RISC Zero ceremony [U] | New ceremony | Transparent |
| Effort | — | PoC 2–4 wk; production 3–6 mo [E: verifier already `no_std`] | Similar, x86 infra [E] | 4–8 mo [E: non-native gnark circuit, ceremony, verifier, audit] | 6–12 mo, upstream-bound [M-x] |

Amount confidentiality (Poseidon2, X-Wing) is unchanged in every column.

### Is a test worth it?

Only if a classical interim is wanted; BN254 fails on the EF statement and the PQ goal whatever it measures.
- **Smallest test:** run the `no_std` pqcb verifier as an SP1 guest, execute-only, on three real T/A/W proofs; record cycles. One laptop-day [E].
- **If viable:** one compressed + Groth16 run on a rented x86 box (16+ cores, 32 GB).
- **BLS12-381:** a gnark constraint count for one Plonky3 verify comes first [U].

## Q2: Migration from Token-2022 confidential transfers

### New program or extension?

| Path | Needs | Evidence |
|---|---|---|
| **Separate wrapper program (pqcb today)** | Nothing from Token-2022; wraps any SPL or Token-2022 mint | [C] `initialize_mint.rs` |
| **Token-2022 extension** | New TLV state (502 B) and instructions, plus trust in an external streaming verifier: proof context accounts must be owned by the ZK ElGamal program, and a verify (5.7–7.3M CU) cannot fit the 1.4M cap | [C] `proof-extraction/src/instruction.rs` L24-L27, L80; [M-x] |
| | Changes go through Token-2022's upgrade authority | [O] upgradeable; programdata `DoU57A…`, authority `AeLmXC…`, slot 484,682,472 |
| **Native verifier** | Validator change + SIMD, like the native ZK ElGamal program (SIMD-0153). No STARK-verify SIMD exists | [O] `NativeLoader`, slot 484,682,455; [C] |

An extension keeps the same mint but costs a Token-2022 change, an audit and maintainer buy-in. No official plan or SIMD was found [U: token-2022 issues, SIMD discussions].

### Exits from a confidential balance

| Exit | Amount | Notes |
|---|---|---|
| `ApplyPendingBalance` | — | Owner-signed, no proof [C instruction.rs L300-L316] |
| `Withdraw` | **Public** | Equality + U64 range. Fails if frozen, paused or CMB mint [C L202-L247] |
| `Transfer` | Encrypted to source, destination and auditor keys | Equality, 3-handle validity, U128 range [C L249-L293] |
| `ConfidentialMintBurn::Burn` | Encrypted to the supply key and auditor | CMB mints only [C mint_burn L150-L188] |

All 12 ZK ElGamal proof types are over Ristretto objects; none reaches a hash commitment [C `interface/src/instruction.rs` L103-L536]. Spending from an ElGamal account needs its secret key [C `command.rs` L5147-L5165], so a pqcb-owned confidential vault needs a custodian.

### Migration options

| | M1 Public bridge | M2 Custodial vault | M3 Issuer-mediated burn | M4 Cross-system proof |
|---|---|---|---|---|
| Steps | Apply → Withdraw v → pqcb Configure (once) → Deposit v → Apply | `Transfer` to a custodian-held vault key; custodian credits a pqcb note | Confidential `Burn`; issuer decrypts and credits a note backed by an aggregate public deposit | One STARK proves a Ristretto ciphertext and `cm = H(v ‖ r)` hold the same v |
| Public sees | **v**, linked to the owner | Nothing new | Batch totals | Nothing new |
| Trusted party sees | — | v (custodian) | v (issuer, already visible via auditor and supply keys) | — |
| New trust | None | Custodian | Issuer; totals checked by the auditor's reconcile | None |
| Txs / approvals | Withdraw ≥7 via CLI (3 creates + withdraw + 3 closes) [C `command.rs` L5147-L5275], +1 apply; pqcb configure 3 / 1, deposit 1 / 1, apply 17 / 1 [M `oneclick_devnet_v1_stage3a`] | ~8 (transfer-sized [M-x, `p1-p2-plonky3.md`]) + credit | Burn ≈ transfer + issuer batch | [U] |
| New pqcb code | Hook passthrough | Credit ix, custodian | Issuer-credit ix, aggregate check | Ristretto in a BabyBear AIR; no gadget [E] |
| Today | **Yes** | Build | Build; CMB mints only | Research |

Round denominations blur the balance in M1, but each migrated amount is public, and the owner links both sides: Withdraw credits the same token account [C], and the pqcb PDA derives from (mint, owner) (SPEC §Accounts).

### Mint-level questions

- **Side by side.** pqcb leaves supply unchanged and keeps D − W equal to the vault (design §Security); both systems can share a mint indefinitely.
- **CMB mints.** `Withdraw` is disabled [C], so M1 needs the issuer; M3 fits these mints.
- **Permanent delegate.** It can transfer and burn from any account of the mint, the vault included [C `processor.rs` L486, L1277]. Issuers must state a vault policy.
- **Transfer hook.** CPI `transfer_checked` carries no extra accounts [C `util.rs`], so hooks that need accounts fail [E; U: LiteSVM hook-mint test].
- **Freeze, pause, default-frozen** hit the vault as one account and halt every pqcb exit.
- **Auditor.** One ElGamal key in Token-2022 vs a threshold X-Wing epoch key in pqcb; issuers run both during the transition.
- **No forced cutover.** No instruction converts holders' balances, and freeze and pause also block `Withdraw` [C], so a deadline can only be social. Issuers set it; wallets implement M1, back up the pqcb opening and stop deriving keys from signatures.

### What migration cannot fix

- **Published ciphertexts.** Past balance and transfer ciphertexts carry decryption handles, so a CRQC recovers keys and amounts; the Pedersen commitments' perfect hiding does not help.
- **Signature-derived keys.** The standard derivation signs `solana-conf-bal/v1` with the Ed25519 signer and HKDFs both the ElGamal and AES-128-GCM-SIV keys [C `derivation.rs` L1-L30; legacy SHA3-512, `elgamal.rs` L577-L620]. Recovering the Ed25519 key from the public owner key exposes the "decryptable" balances too.
- **The migration itself.** M1 publishes v; M2 and M3 carry it under ElGamal. Only state created in pqcb afterwards is PQ-protected.
- **Old-pool soundness.** After a CRQC, Token-2022 proofs can be forged; issuers must wind down first.

### Recommendation

1. **M1 now:** no new trust or Token-2022 change; disclose that the amount becomes public; add hook passthrough. ~1–2 weeks [E].
2. **M3 for regulated issuers:** issuer-credit instruction (aggregate deposit ≥ Σ credits, checked by reconcile), DECISIONS entry, audit. ~4–6 weeks plus audit [E].
3. **Native Token-2022 integration** as a long-term discussion; it does not fix history.
4. **Not recommended:** M2 (key custodian); M4 until a Ristretto-in-AIR gadget exists.

## Open questions

- The [U] items, chiefly SP1 guest cycles, BLS12-381's level, the hook test.
- Whether Token-2022 maintainers would accept an external verifier as owner of proof context accounts.
- How an M3 credit is bound to a burned ciphertext without trust.

## Sources

- Agave [`execution_budget.rs` @ `1fd59ad`](https://github.com/anza-xyz/agave/blob/1fd59adafc64a08f7f6439c07721f908f0d5b8db/program-runtime/src/execution_budget.rs#L242-L283); [`feature-set/src/lib.rs`](https://github.com/anza-xyz/agave/blob/1fd59adafc64a08f7f6439c07721f908f0d5b8db/feature-set/src/lib.rs) (`enable_alt_bn128_syscall`, `enable_alt_bn128_g2_syscalls`, `alt_bn128_little_endian`, `enable_bls12_381_syscall`)
- SIMDs @ [`a435124`](https://github.com/solana-foundation/solana-improvement-documents/tree/a435124815635364ed9ee91cafc79663afa9c9d1/proposals): 0153, 0284, 0302, 0388, 0650
- [`groth16-solana` @ `dad4eb6`](https://github.com/Lightprotocol/groth16-solana/blob/dad4eb60852e1d1ae7473a444f0cad93c541d60d/README.md); [`sp1-solana` @ `4181cae`](https://github.com/succinctlabs/sp1-solana/blob/4181cae00d7493ede8a33066cb56683acb1dca72/README.md)
- SP1 v6.10.0 docs: [proof types](https://docs.succinct.xyz/docs/sp1/generating-proofs/proof-types), [hardware](https://docs.succinct.xyz/docs/sp1/getting-started/hardware-requirements), [security model](https://docs.succinct.xyz/docs/sp1/security/security-model)
- RISC Zero: [local proving](https://dev.risczero.com/api/generating-proofs/local-proving)
- Ethereum Foundation (J. Drake, A. Sanso): [A security warning about the BN254 curve](https://blog.ethereum.org/2026/12/06/bn254-security-warning), 2026-12-06
- Plonky3 [`bn254`](https://github.com/Plonky3/Plonky3/tree/main/bn254); [Plonky3-recursion @ `3a69ba6`](https://github.com/Plonky3/Plonky3-recursion/tree/3a69ba61f713c8400b14eb3d8f0e52caa13512c7)
- Token-2022 @ [`2305000`](https://github.com/solana-program/token-2022/tree/23050008d15d60009e59f751df398b20ee801fa8): confidential_transfer and confidential_mint_burn `instruction.rs`, `confidential/proof-extraction/src/instruction.rs`, `program/src/processor.rs`, `clients/cli/src/command.rs`
- zk-elgamal-proof @ [`eac70cf`](https://github.com/solana-program/zk-elgamal-proof/tree/eac70cf565329e608b3d4b94458417434c0bfef7): `interface/src/instruction.rs`, `zk-sdk/src/encryption/{derivation,elgamal,auth_encryption}.rs`
- In repo: `bench/results.json`; `.localenv/reports/aggregation-feasibility.md`; `docs/research/{pq-alternatives-2026-12,tx-reduction,p1-p2-plonky3,pq-elgamal-replacement}.md`; `docs/ROADMAP.md`; `docs/design/implementation-design.md`; `programs/pqcb/src/{util.rs,instructions/initialize_mint.rs}`
