# Can a post-quantum confidential transfer fit in one Solana transaction?

2026-12-18 · Research report. Read-only: nothing built, deployed or signed; RPC reads only.
Proposal · devnet demo · not audited. Statements about Helius's PQ route marked [K] are our
construction, not Helius claims. The 18 / 18 / 15 transaction counts and the 128-bit proof sizes
come from [`pq128-prep.md`](pq128-prep.md), measured on an experimental branch that is not merged.

Companion to [`pq-design-comparison.md`](pq-design-comparison.md). That report claimed: "Neither design can do a transfer in a
single transaction." This report stress-tests that claim.

**Labels.**
- **[M]** measured in this repo.
- **[C]** code, official spec or official doc (path or URL given).
- **[O]** on-chain read (read-only RPC).
- **[H]** Helius official statement (a plan or claim, not confirmed by code).
- **[K]** our construction of a Helius route. Not a Helius claim.
- **[E]** estimate (basis shown).
- **[U]** unverified (the settling check is named).

**Sources read.**
- **Helius docs (raw markdown):** `privacy.md`, `privacy/concepts/{overview,architecture,utxo}.md`,
  `privacy/security.md`, `privacy/post-quantum.md`, `privacy/guides/send.md`, `docs/llms.txt`.
- **Helius code, `helius-labs/zolana`:** a blobless read-only clone, deleted after reading. Its
  `privacy-rings` mirror has the same 444 branches.
  - `main` `docs/alt-designs/client_proof_generation.md`;
  - branch `ananas-block/pq-key-exchange-one-way` (`33a1c9bf`, 2026-12-10): `docs/pq-encryption.md`,
    `sdk-libs/transaction/examples/pq_transaction_size.rs`;
  - branch `alex/groth16-recursion` (`b090e1ae`, 2026-08-07): `docs/RECURSION.md`,
    `docs/alt-designs/recursion_proof_design.md`.
- **Solana:** Agave master `f7f230cbf` (2026-12-18) `feature-set/src/lib.rs`; Agave v4.5.1 files
  (cited in `pq-design-comparison.md`); merged SIMDs 0296, 0385, 0579, 0596, 0741, 0742, 0743, 0759.
- **Chain:** read-only `getMultipleAccounts` on feature IDs, mainnet-beta (Agave 4.5.1, slot
  483,039,456) and devnet (slot 534,452,680).
- **Specs:** RFC 8032 (Ed25519), RFC 8554 (LMS), FIPS 204 (via SIMD-0759).
- I also fetched Helius's `pq-enc-bench` branch example, which measures sizes with one ML-KEM
  ciphertext per output. ePrint 2025/1741 was refused (HTTP 403), so it is not used.
- No blogs or news were used as evidence.

---

## TL;DR

1. **v1 transactions are already live.** `enable_tx_v1` (SIMD-0385, status "Activated") is active on
   mainnet since slot 447,120,000 and on devnet since slot 492,480,000 [O]. The v1 size limit is
   4,096 B [C: SIMD-0385 l.205].
   - **8 KB (SIMD-0742) is Draft, with no feature gate** in Agave master [C].
   - No merged SIMD goes beyond 8 KB [C]. Unmerged SIMD PRs were not checked [U].
   - The per-transaction compute limit stays at 1.4M CU; no merged SIMD raises it [C].
   - Lock limits of 96 accounts (SIMD-0596) and 128 (SIMD-0743, Draft) have gates in master that are
     **inactive** on both clusters [C/O].

2. **The claim holds, sharpened.** No post-quantum *proof-verified* confidential transfer fits in one
   transaction, today or with any named upcoming change. There are two independent barriers:
   - **Bytes.** Our 128-bit proofs are 54.7–68.1 KB [M]. My floor estimate for any FRI STARK at 128-bit
     conjectured security is ~15–40 KB [E, §3]. The smallest lattice confidential-transfer proof found
     is 13.9 KB [C, earlier report]. That is above both 4,096 B and 8,192 B.
   - **Compute.** A full transfer verification sums to ~7.6M CU [M, sum of per-unit maxima]. A
     transaction gets 1.4M CU. Even with unlimited transaction size, that is ≥6 transactions.

3. **But a single-transaction transfer *is* possible, in two forms that are not fully PQ.** Both
   matter for how Helius may market it:
   - **(a) Wrap the STARK in Groth16.** About 1.3 KB and 1 transaction, as Rings does today. Helius
     already has BN254 recursion code [C]. Soundness is classical, so this is not PQ.
   - **(b) Attested fast path.** A prover or attester verifies the STARK off-chain and signs the
     result with a PQ signature that the program checks in the same transaction. A hash-based LMS
     signature is 1,772 B [C: RFC 8554] and verifies through the SHA-256 syscall in ~0.5–0.9M CU [E].
     **That fits one 4 KB transaction today, with no protocol change.** Soundness then rests on
     trusting the attester, not on a proof. Rings' current "TEE-signed proofs" pattern [H: security
     page] is this idea with a classical (secp256k1) signature [C, earlier report].

4. **Is Helius's single transaction a durable selling point? Not once it is PQ.**
   - Their 1,279 B transaction has a 192 B Groth16 proof and **one Ed25519 signature** [H:
     architecture page].
   - Rings needs the owner's signature to spend [C/H]. Under SIMD-0759 (Idea) an ML-DSA-44 signer
     carries a 1,312 B public key and a 2,420 B signature [C]. A PQ-signed Rings transfer is therefore
     ~4.8 KB **before** any STARK [E], which is over 4,096 B.
   - So a PQ Rings can stay single-transaction only through route (a) or (b), or through aggregation
     with a Helius-run prover. Aggregation gives "one RPC call" UX, but not one on-chain transaction
     per user [K/E].
   - Our spend authority is proved inside the circuit, so a PQ signature is never needed from the
     user. Only the fee payer signs, and Ed25519 there affects liveness only [C: implementation-design
     §Security].

5. **What actually matters for users is one click.** We can offer it today:
   - With in-circuit authority, any fee payer works [C: SPEC rules]. A relayer, or one wallet approval
     of an ephemeral fee-payer batch, makes our ~18 transactions a single click [E].
   - With aggregation the user sends **zero** transactions [E].

   **Recommendations:**
   1. Build the one-click path now (~3–5 days).
   2. Keep aggregation as the scaling track.
   3. Optionally prototype an *explicitly labelled* PQ-attested single-transaction fast path, bounded
      by the pool cap, with full verification always available (~2–3 weeks). It is the only route to a
      PQ-authenticated single transaction today.
   4. Do not adopt a Groth16 wrapper.

6. **Corrections to `pq-design-comparison.md`** (noted at its top):
   - Helius's in-progress PQ encryption uses per-pair channels, like ours. Our "fewer PQ bytes" win
     holds only for anonymous rings.
   - Their Ed25519-signature-derived seed is **not** broken by a quantum attacker who recovers the
     Ed25519 scalar. The deterministic signature needs the secret hash prefix [C: RFC 8032 §5.1.5–5.1.6;
     their `pq-encryption.md` states this]. The key-derivation row becomes a tie on HNDL.
   - The "TEE-signed proofs" wording is on their Security page, not the PQ page.

---

## 1. Solana feature status (live today vs coming)

| Item | What it changes | Status | Source |
|---|---|---|---|
| v1 transactions, 4,096 B (SIMD-0385) | Tx size 1,232 → 4,096 B | **Active**: mainnet slot 447,120,000; devnet 492,480,000 | [O]; SIMD-0385 "status: Activated", l.205 [C] |
| SIMD-0742: v1 size 8,192 B | Doubles tx size | **Proposal (Draft, 2026-11-30)**; no gate in Agave master `f7f230cbf` | [C] SIMD file; feature-set grep |
| SIMD-0296: larger transactions | Proposes 4,096 B (realised by v1) | Review | [C] |
| Anything > 8 KB | — | None among merged SIMDs | [C]. [U] for open PRs: unauthenticated GitHub search was rate-limited. Check `gh search prs --repo solana-foundation/solana-improvement-documents "transaction size"` |
| Per-tx CU 1.4M, heap 256 KiB | — | Unchanged; no merged SIMD raises them | [C] agave v4.5.1 `execution_budget.rs:26,35`; merged SIMD list |
| Account CU limit (SIMD-0306, 40%) | 20M per writable account at 50M per block | **Active**: mainnet 379,296,000; devnet 409,968,000 | [O] |
| SIMD-0698: 200 ms block limit → 60–100M | More block CU | **Gates exist in master; no feature accounts** on either cluster | [C] feature-set; [O] |
| SIMD-0596: v1 lock limit 96 | Batch settlement | **Gate exists, inactive** on both clusters | [C/O] |
| SIMD-0743: v1 lock limit 128 | Batch settlement | Draft; gate in master; inactive / no account | [C/O] |
| SIMD-0741: remove v0 transactions | — | Review | [C] |
| SIMD-0759: typed signers (ML-DSA-44 first) | PQ tx signatures: 1 B bump + 1,312 B pk + 2,420 B sig per signer | **Idea** | [C] SIMD-0759 l.100, 206-208 |
| SHA-512 syscall (SIMD-0512) | Another hash syscall | **Active**: mainnet 476,496,000; devnet 471,744,000 | [O] |
| SIMD-0579: Keccak-p[1600] syscall | Cheaper Keccak permutation (base 10 + 5 per round) | **Idea** | [C] |
| Poseidon syscall | BN254 field only | Active (padding fix SIMD-0359 active) | [C] `solana-poseidon` (earlier report); [O] |
| BLS12-381 (SIMD-0388), alt_bn128 G2 (SIMD-0302) | Pairing ops | Active | [O]. **Not PQ** |
| secp256r1 syscalls (SIMD-0565), big mod_exp (SIMD-0529) | — | Gates exist, inactive | [O]. Not PQ |
| STARK-verify, Poseidon2/BabyBear field ops, Falcon or ML-DSA verify syscalls | Would cut verify CU | **None.** SIMD-0461 (Falcon) and 0761 (Poseidon BLS) were closed unmerged | [C] merged list; earlier report |
| Firedancer | — | Not checked [U] | Check the firedancer repo feature map for the same gate IDs |

---

## 2. Every route to a single-transaction PQ transfer

"One tx on-chain" is not the same as "one click". A route can give the user a single approval while
still using several transactions.

| # | Route | On-chain txs per transfer | User approvals | PQ soundness? | Trust | Status | Numbers |
|---|---|---|---|---|---|---|---|
| 1 | Full STARK in one tx | 1 needed, **impossible** | 1 | Yes | None | No | Proof 54.7–68.1 KB [M] vs 4,096 B [C] / 8,192 B (Draft); verify ~7.6M CU vs 1.4M [M/C] |
| 2 | Recursive compression to a minimal final STARK | ~4–10 at 4 KB, ~2–5 at 8 KB, plus CU-bound verify ≥4–6 [E] | 1 with relayer | Yes | Compressor: liveness only | Buildable; Plonky3-recursion unaudited [C] | Floor ~15–40 KB [E, §3] |
| 3 | Native STARK-verify syscall + 8 KB tx | ≥2–5 (bytes) | 1 | Yes | None | No proposal [C] | Bytes still > 8 KB |
| 4 | **Aggregation** (anyone aggregates; direct path kept) | User sends **0**. Batch: ~30–40 upload/verify txs [E] + settle ~1/15 tx per transfer (~236 B of settle data [C: `transfer.rs:2`]) | 1 (sign and send the proof) | Yes | Aggregator can delay, not forge or see witnesses | Roadmap | ~2–3 KB and 0.15–0.3M CU per transfer at N=64 [E, earlier]; batch latency [U] |
| 5 | Pre-uploaded proof chunks + final tx (today's design) | 18 / 18 / 15 [M] | **1 possible**: relayer or one batch approval of an ephemeral fee payer [E] | Yes | None | Works today | Max 1,253,066 CU per tx [M] |
| 6 | **Attested fast path**: off-chain verify, PQ-signed attestation checked on-chain | **1** | 1 | **No**, soundness = attester honesty (bounded by cap and rate limit) | Attester (TEE or k-of-n committee) | Feasible **today** with LMS via the SHA-256 syscall; ML-DSA typed signer needs SIMD-0759 (Idea) | LMS-SHA256 W8, h=20 sig = 12 + 32·35 + 32·20 = **1,772 B** [C: RFC 8554 Table 1, §5.4]; verify ≈ 34 × 127.5 ≈ 4,300 SHA-256 calls × ~112 CU ≈ 0.5M CU + overhead → ~0.5–0.9M [E: syscall price from implementation-design ref 9]. 1-of-1 fits 4 KB; 2-of-n needs 8 KB [E] |
| 7 | Wrap the STARK in Groth16/BN254 | 1 (~1.3 KB, ~140k CU like Rings [C/H]) | 1 | **No** (BN254 is broken by Shor) | Trusted setup | Helius has BN254-in-BN254 recursion code [C: `RECURSION.md`] | — |
| 8 | Lattice proof < 4 KB | — | — | Yes | — | None found | Smallest 13.9 KB (CALLA, note-based, no implementation) [C, earlier] |
| 9 | Larger tx formats | — | — | — | — | 8 KB is Draft; nothing larger merged | See §1 |

**Conclusion.** Only route 6 (trust-based) and route 7 (not PQ) give one transaction. Route 4 gives
"zero transactions, one click" for the user with full PQ soundness. Route 5 gives "one click" today.

---

## 3. How small can a PQ final proof get? [E, basis shown]

A FRI STARK proof is dominated by its query openings: at each query, a Merkle path (32 B per level)
for every committed tree, plus the FRI layers [C: D-010].

1. **Query count.** At 128-bit conjectured security, q ≈ ⌈(128 − grinding) / log₂ blowup⌉. Our
   measured config is blowup 128, grinding 20, 16 queries [M]. This formula reproduces it.
2. **Per-query cost.** Our withdraw proof (2^8 rows, 16 queries) is ~55 KB [M], so ~3.4 KB per query.
3. **Pushing the parameters.** Blowup 2^12 with 30 bits of grinding gives q ≈ 9. Paths deepen
   ~1.3x. A non-ZK outer proof drops the salts (~12–15% [C, `pq-elgamal-replacement.md` §5.4]).
   Result: **~30–40 KB**.
4. **Extreme parameters.** Blowup 2^16 and 40 bits of grinding give q ≈ 6, still ≥3 KB per query, so
   **≥ ~15–20 KB**. The prover cost is impractical: a 2^16 blowup multiplies the LDE by 512 over today.
5. Merkle caps did not reduce size in Plonky3 0.8.0 [C: D-011]. WHIR/STIR savings have no
   like-for-like official figure [C, earlier].
6. **Settling check:** run `circuits/examples/param_frontier.rs` (on an experimental branch, not merged) with blowup 2^10–2^12, grinding
   24–30 and the hiding PCS off, on a trace of 2^12 rows (a recursion-verifier-sized proxy). This is a
   light single run, best done when the machine is idle.

**Either way the floor is well above 8 KB.** A hash-based single transaction needs a protocol change
far beyond any proposal found.

---

## 4. Helius's approach, aspect by aspect: what would be better for PQ confidential balances?

| Aspect (Helius evidence) | Better for PQ confidential balances than ours? | Trade-off | Effort to adopt |
|---|---|---|---|
| **One-transaction UX** via a 192 B Groth16 proof [H/C] | Not achievable PQ by proof (§2). The attested variant (route 6) is achievable | Soundness moves to the attester | Route 6: ~2–3 wk [E] |
| **Server-side GPU proving** ("tens of ms", "like another RPC call" [H]) in a Nitro enclave [H: security page] | **Better for weak devices.** Our 128-bit proofs take 1.36–2.5 s and ~440 MiB in a desktop browser [M]; phones are untested [U] | The enclave sees the witness; Nitro attestation is ECDSA-384 [C: AWS], so not PQ; liveness depends on the operator. SPEC forbids a remote prover | ~1–2 wk as an *optional* delegated prover; **SPEC deviation**. Not recommended for the PoC |
| **TEE attester co-signing proofs** [H/C] | As defence in depth, yes: it matches our "second independent verifier" layer [C: implementation-design §Defence in depth]. As a single-tx fast path, see route 6 | Classical secp256k1 today [C]; must become PQ (LMS or ML-DSA) | Part of route 6 |
| **Recursion** (BN254 aggregation, merge chains, forester folds [C: `RECURSION.md`]) | Same idea as our aggregation. Helius notes "Recursion is not a throughput mechanism" for Groth16 [C]. For STARKs it **is** the throughput lever | — | Already on our roadmap |
| **Per-pair PQ key exchange** (WIP: one-way pair secret per sender→recipient, ML-KEM key exchange published once, AES-256-CTR outputs [C: `pq-encryption.md`]) | **Same idea as our channels.** Borrowable detail: the pair secret is derived from the sender's root and recipient tag, so the sender restores a wallet without stored state [C] | Theirs has no key replacement and no ratchet ("a pair secret never changes" [C]); ours has a forward-secret ratchet | ~2–3 d: derive our channel root from the seed + counterparty, keep the ratchet; D-014 change |
| **Signature-derived seed** [C] | Not a quantum break (RFC 8032 prefix argument [C]). Better UX: no separate backup | Depends on wallets signing deterministically; phishing guard needed [C: spec "Derivation-input guard"]. SPEC forbids it | SPEC conflict; keep our rule, but fix its rationale (R5) |
| **Note model, tree, forester** [C] | No, except concurrency and receive UX (see the comparison report) | Larger circuits, sequencing on shared state | Not recommended |
| **Single-tx CPI composability** [H] | Valuable for DeFi. Achievable for us as "consume a verified session" in one tx after pre-verification | Two-phase flow | ~1 wk (CPI test + consume instruction) [E]; earlier [U] on CPI |
| **Owner Ed25519 signature for spend authority** [C/H] | **No.** Under SIMD-0759 it costs 3,733 B per PQ signer [C]. Ours is proved in-circuit | — | — |

---

## 5. Verdict

- **Today.** Neither design can do a PQ *proof-verified* single-transaction transfer. Rings' single
  transaction is classical: Groth16, plus a secp256k1 attester and an Ed25519 owner signature [C].
- **Soon** (SIMD-0742 8 KB, SIMD-0759 PQ signers, SIMD-0579): still no. Proofs stay above 8 KB,
  verification stays above 1.4M CU, and PQ signatures add 3.7 KB per signer.
- **Single transaction is possible only through:**
  - an attester (trust-based, PQ-authenticated with LMS today);
  - a Groth16 wrapper (not PQ);
  - or, from the user's point of view, aggregation (zero user transactions, fully PQ).
- **Helius's likely PQ selling point** [K]: "one RPC call". Server proving plus aggregation, or plus
  an attester, keeps the UX at one approval. That is the bar to match.
- **To match or beat it:** one click now (route 5 with a relayer or batch approval), aggregation
  (route 4), and optionally a labelled attested fast path (route 6). Our advantages hold: no witness
  leaves the device, no PQ signature is needed from the user, and the full-verification path is
  always open.

## 6. Recommendations

| # | Recommendation | Effort [E] | SPEC |
|---|---|---|---|
| R1 | **One-click transfer:** SDK option for an ephemeral fee payer funded in the same approval, or a relayer endpoint; one wallet approval for the whole upload; demo shows "1 approval, N txs" with N from `results.json` | 3–5 d | Within SPEC (any fee payer). A relayer service is new → DECISIONS entry |
| R2 | Aggregation phase 1 (measure). Settle a batch over several txs (lock limit 64; 96/128 gates inactive) | 4–6 wk | New instruction later → DECISIONS |
| R3 | Optional: **attested single-tx fast path.** k-of-n attesters verify the full STARK off-chain and sign with LMS (stateful; operational care needed). Program verifies LMS via the SHA-256 syscall. Path bounded by cap and rate limit, labelled "attested (trust-based)"; the streaming full-verify path stays available | 2–3 wk; prototype the CU first (~3 d) | **Deviation**: D-013 attestation was demo-only and has since been removed (D-035, D-037) → DECISIONS entry and on-screen label |
| R4 | Support 8 KB transactions in the planner when SIMD-0742 lands (the tx-reduce study covers it) | — | — |
| R5 | DECISIONS note: the SPEC's rationale for "no keys from an Ed25519 signature" is imprecise. Recovering the scalar does not give the RFC 8032 prefix. Keep the rule (deterministic-signing dependence, signature exposure, defence in depth), but correct the reason in docs | 0.5 d | Wording only |
| R6 | Borrow Helius's stateless pair-secret derivation under our ratchet | 2–3 d | D-014 change → DECISIONS |
| R7 | Do not wrap in Groth16 (not PQ); do not make remote proving the default (SPEC) | — | — |

## 7. Unverified items and checks

- **Proof floor 15–40 KB [E]:** `param_frontier` run (§3).
- **LMS verify CU [E]:** a LiteSVM micro-benchmark of an LMS-SHA256-W8-H20 verify.
- **Aggregation sizes and latency [E/U]:** aggregation phase 1.
- **Phone proving time [U]:** run `pq128-browser-prove.mjs` (experimental branch) with CPU throttling or on a device.
- **Open SIMD PRs for > 8 KB transactions or a per-tx CU raise [U]:** authenticated `gh search prs`.
- **Firedancer feature parity [U].**
- **ePrint 2025/1741 (4,437 B STARK) security level [U]:** read the paper (403 here).
- **Helius's actual STARK design [U]:** wait for their publication. Nothing STARK-related is on their
  public branches as of 2026-12-18 [C: branch list].

## 8. Sources

- **Helius docs (helius.dev/docs):**
  - `privacy/post-quantum.md`;
  - `privacy/security.md` (Hardened Groth16 Proving);
  - `privacy/concepts/architecture.md` (1,279 B breakdown; throughput);
  - `privacy/concepts/overview.md` ("tens of ms", "single transaction" composability);
  - `privacy/concepts/utxo.md`;
  - `llms.txt`.
- **Helius code (github.com/helius-labs/zolana):**
  - `ananas-block/pq-key-exchange-one-way@33a1c9bf` `docs/pq-encryption.md`;
  - `pq_transaction_size.rs`;
  - `alex/groth16-recursion@b090e1ae` `docs/RECURSION.md`, `docs/alt-designs/recursion_proof_design.md`;
  - `main@774de6e` `docs/alt-designs/client_proof_generation.md`, `docs/spec.md`.
- **Solana:**
  - anza-xyz/agave master `f7f230cbf` `feature-set/src/lib.rs` (gate IDs: `txv1aq4p…`, `s512oDwg…`,
    `28mfE1G1…`, `u1288hz6…`, `iBRL9Qs3…`/`iBRLSB8a…`, `htsptAwi…`, `poUdAqRX…`, `bn1hKNUR…`,
    `b1sgUiJ3…`, `9zGxwrbG…`, `AYZjUfsb…`, `GzNCNwQR…`);
  - solana-foundation/solana-improvement-documents `proposals/` 0296, 0385, 0579, 0596, 0741, 0742,
    0743, 0759;
  - read-only `getMultipleAccounts` on api.mainnet-beta.solana.com and api.devnet.solana.com,
    2026-12-18.
- **Standards:**
  - RFC 8032 §5.1.5–5.1.6;
  - RFC 8554 Table 1, §5.4;
  - FIPS 204 sizes as given in SIMD-0759;
  - AWS Nitro Enclaves "Verifying the root of trust".
- **This repo:** `pq128-prep.md` (per-unit CU, sizes, browser timings), `pq-elgamal-replacement.md`,
  `pq-design-comparison.md`, `docs/DECISIONS.md` D-010, D-011, D-013, D-014,
  `programs/pqcb/src/instructions/transfer.rs`, `docs/design/implementation-design.md`.

