# What should replace ElGamal to make Solana confidential balances post-quantum?

2026-12-18 · Research report (read-only on main; experiments measured on an experimental branch,
not merged) · Proposal · devnet demo · not audited

*Status note: the security finding in TL;DR item 3 (current parameters about 99–101 bits
conjectured, 74 proven) is being fixed in ROADMAP Stage 1. "pqcb as built" below is the
pre-Stage-0 localnet build; Stage 0 has since put the streaming verifier on devnet (D-037).*

Labels used throughout: **[M]** measured in this repo, **[C]** cited from code or an official/primary
source (named), **[E]** my estimate (method stated), **[U]** unverified (with the check that would settle it).

---

## Revision (re-check against primary sources), 2026-12-18

Parts of the first pass were incomplete: the private-payment survey and the hash-based survey
lost part of their source extraction, and the lattice papers had been read only in part, because
the ePrint PDFs sit behind a Cloudflare challenge. This revision re-checks those parts against
primary sources.

ePrint full texts were still not readable, and no workaround was used. The lattice re-check
therefore uses:
- the official artifact repos (Lether, LaZer, labrador);
- CALLA's full paper PDF, published in its official repo;
- Gao et al.'s author copy;
- IBM Research publication pages, which give abstracts only.

**Sections affected by incomplete reads, all now re-checked:**
- §1 table rows (a3), (b) and (c);
- §3 point 2;
- the §5.1 "Other systems" table (Monero and Starknet rows; Aztec and Zcash re-confirmed);
- the hash-based STIR bullet and the lattice bullet in §5.2;
- §5.4 (a) and (b);
- the §2.2 block limits, re-verified as requested;
- the §5.3 scaling proxy. Its first run failed on a large grid (cause not confirmed). The smaller
  grid that was reported ran successfully and is unchanged.

**Changed claims (old → new, with source):**

| # | Old | New | Source |
|---|---|---|---|
| 1 | Lether: "~68 KB per transaction, 51 KB of it proof [C, abstract]" | Proof **~50.5 KiB (~51.7 KB)** [C, `Lether-artifact/demos/Lether/params.h` l.55-56, checked directly]. Ciphertext 16.53 KiB total, 11.14 KiB for a single recipient [C, `scripts/ref-ah-mmpke-params.sage`]. **Per-transaction total [U].** Our sum gives ≈ 68 KB. CALLA's paper separately estimates Lether at **107 KB for 1→2 with anonymity set 2, plus 54 KB per output** (Table 1, p.3, "our estimates"). Lether's own Table 1 (ePrint 2026/076) would settle it | Lether artifact; CALLA `calla.pdf` |
| 2 | Lether prove/verify "a fraction of a second" [C] | The artifact README says only "sub-second on a standard desktop-class machine". No numbers [U] | Lether-artifact README |
| 3 | CALLA "no public code" | The repo contains the paper and a Lean 4 formalization. **No implementation source is published**; the paper says it was "implemented in C on top of LaZer" (§6.1). Sizes confirmed: 13.9 KB for 1→2 = 13.4 KB proof + 0.50 KB commitments (Table 6). Verify takes 3.3 ms (CT) or 4.0 ms (CA); proving takes 89 ms (CA), on an M3 Pro (Tables 2–3). Security is at least 128-bit core-SVP. Not peer-reviewed (ePrint only) | github.com/BlockstreamResearch/calla (file list checked) |
| 4 | MatRiCT / MatRiCT+ sizes "[U] / ~101 KB derived" | From CALLA's re-benchmark (ring size 1, balance proof only, 1→2): **MatRiCT+ 52.4 KB** at 89-bit; **MatRiCT 100.9 KB** at ≤93-bit; Gao et al. 74.3 KB at 101-bit. The original papers are still unreadable | CALLA Tables 2, 4, 6 |
| 5 | Greyhound "53 KB for N=2^30" | **93 KB** | IBM Research abstract (CRYPTO 2024) |
| 6 | ZK-LaBRADOR toolkit "succinct proofs under 100KB" | The abstract says LaBRADOR-based schemes have "output sizes under 100KB for arbitrarily large statements". That is not a measured size for the ZK variant | IBM Research abstract (CCS 2026) |
| 7 | STIR "~35% smaller than FRI at equal proven security (ZisK)" | soundcalc's ZisK report has "Final" (FRI, 51 queries, 2^18, rate 1/16, 372 KiB) and "Final_Compressed" (STIR, initial log-degree 18, 240 KiB), both at 128-bit JBR. These are **two different circuits, not a like-for-like PCS comparison**. The 35% figure is withdrawn | `ethereum/soundcalc/reports/zisk.md` §Final and §Final_Compressed (read directly) |
| 8 | Starknet STRK20 confidentiality "[U]" | **Not PQ.** The docs say: "Channel open uses ECDH on the STARK curve"; auditor escrow uses the same pattern | docs.starknet.io/build/starknet-privacy/encryption-and-keys (read directly); starkware-libs/starknet-privacy `utils.cairo` |
| 9 | Monero 2-in/2-out proof part "~1.8 KB"; FCMP++ size "[U]" | Current: 2 × 576 B CLSAG + 640 B BP+ = **~1.8 KB** (unchanged). FCMP++: **~7.6–8.8 KB for 2 inputs** (6–8 tree layers), derived from the formula in monero-oxide `ringct/fcmp++/src/lib.rs:188-190`. The paper never mentions "quantum"; its forward secrecy covers linkability against a DL oracle, not amounts. Not deployed (PR #9436 still open) | monero-oxide (fcmp++ branch), fcmp-plus-plus-paper `fcmp++.tex` l.677-687 |
| 10 | Aztec "PQ roadmap only" | Also: the docs say Poseidon2 note encryption "doesn't provide post-quantum privacy"; keys are Grumpkin ECDH with AES-128 | docs.aztec.network (API docs; keys page) |
| 11 | WHIR size for our AIR "run blocked here" | Still [U]. The third-party WHIR reference code was not built here. A run of `worldfnd/whir` (`-d 16 --zk --hash Keccak`) would settle it | — |

**Claims confirmed unchanged:**
- **Mainnet and devnet limits (the requested check).**
  - All four slot-time gates are active on both clusters. `reduce_slot_time_to_200ms` has been active
    on mainnet since slot 454,464,000 and on devnet since slot 487,296,000 (read-only
    `getMultipleAccounts`; feature IDs from agave master `feature-set/src/lib.rs`).
  - Mainnet RPC reports Agave **4.5.1**. In the v4.5.1 tag, the 200 ms params are 12M CU per
    writable account and 30M per block (`runtime/src/slot_params.rs:175`). `cost_limits()`
    multiplies both by 100/60 when `raise_block_limits_to_100m` is active (l.94-118, called from
    `bank.rs:5139`). That gate has been active on mainnet since slot 435,888,000 and on devnet since
    475,200,000.
  - **Effective values today on both clusters: 50M CU per block and 20M CU per writable account.**
    Agave master states the same values directly (`SLOT_PARAMS_200MS`, l.170-174). The block data
    limit is 5,242,880 entry bytes and 16,384 data shreds per slot.
  - **Proposed only:** SIMD-0698's 60M–100M gates for 200 ms have **no feature account on either
    cluster**.
  - Per-transaction limits are confirmed in v4.5.1: 1.4M CU and a 256 KiB heap
    (`program-runtime/src/execution_budget.rs:26,35`).
  - **Small refinement:** observed slot times over 10 minutes are 219 ms (mainnet) and 240 ms
    (devnet). Real mainnet throughput is therefore about 228M CU/s, not the nominal 250M. Every share
    in §2.2 rises by about 10%, and the ceiling drops from ~40 to ~37 PQ transfers per second. No
    conclusion changes.
- **Other confirmations:**
  - SMILE ~30 KB for 2-in-2-out with 2^15 anonymity (abstract).
  - Gao et al. relative sizes (author copy).
  - LaBRADOR 58 KB for 2^20 constraints (abstract).
  - LaZer requires AVX-512 and has no audit statement (README, checked directly).
  - Lether parameters N=16, T=60, d=64, log q=46 (artifact; one demo script uses m=26).
  - ZIP 2005, read in full: "does not by itself make the protocol secure against quantum
    adversaries"; "The situation with respect to Privacy is unchanged for any pool".
  - No audited or deployed lattice confidential-transfer scheme was found.
  - All Plonky3 measurements and security-calculator results (unaffected).

**Does the recommendation change? No.** The lattice corrections weaken the lattice case. The best
account-based scheme's proof alone is ~51.7 KB, before ~11–17 KiB of ciphertext per balance or
transfer, and one independent estimate puts it at 107 KB. The smallest scheme (CALLA) has no published
implementation. The STIR correction removes the only quantified FRI→STIR saving, so "WHIR/STIR could
shrink proofs" is now a hypothesis to measure, not a planned saving. Network figures move by ~10%
because of observed slot times.

---

## TL;DR (for a team lead)

1. **There is no post-quantum drop-in for ElGamal that is anywhere near today's size.** Today's
   Confidential Transfers carry about 1.1 KB of proof per transfer because one 32-byte elliptic-curve
   point carries ~128 bits of security on its own. That compactness comes from exactly the maths a
   quantum computer breaks. Every post-quantum option we found costs tens of kilobytes per transfer:
   - hash-based STARK (our design): 55–75 KB at a properly computed 128-bit *conjectured* level,
     125–170 KB at 128-bit *proven* level [M];
   - best published lattice design that keeps account balances (Lether, ACM CCS 2026): ~51.7 KB of
     proof alone [C, artifact `params.h`] plus ~11–17 KiB of ciphertext; per-transaction total [U]
     (~68 KB by our sum, 107 KB by CALLA's estimate); research code only;
   - smallest lattice confidential transaction (CALLA): 13.9 KB, but note-based (not account
     balances), a two-week-old preprint with no published implementation source [C, paper + repo].
   No production privacy system (Zcash, Monero, Aztec, Penumbra, Aleo, Midnight, Namada, Railgun) is
   post-quantum today [C], so nobody has a smaller answer in production.

2. **Recommendation: keep the current architecture — per-account hash commitments + a STARK + hybrid
   ML-KEM encryption. It is the best available replacement for ElGamal.** It rests on the most
   conservative assumptions (hash functions only for soundness), uses audited/maintained libraries,
   needs no protocol change, keeps today's account model and parallelism, and is the only PQ design
   already verified fully on-chain on Solana (our streaming verifier). Lattices are not smaller in an
   account model, are less mature, add a structured-lattice assumption to soundness, and have no
   Solana verifier.

3. **But three things must change before it is "mainnet standard":**
   - **Fix the security level (new finding).** Plonky3's own security calculator rates our current
     proof parameters at **~99–101 bits conjectured and ~74 bits proven, not the 128 bits we
     advertise** [M]. The binding terms are the 124-bit extension field and missing grinding sites,
     not the query count. Moving to a degree-5 extension field (+ blowup 128, 16 queries, small
     grinding at three sites) gives **128-bit conjectured at 62.5 KB for a transfer** — slightly
     *smaller* than today [M]. A 128-bit *proven* level costs about 2x (141 KB) [M].
   - **Plan for aggregation to fix the network cost.** One transfer = ~60 KB and ~6M compute units
     (CU) of verification. If PQ transfers filled whole blocks, Solana could carry only ~8 per block
     (~40 per second; mainnet now runs ~200 ms slots with a 50M CU block limit) [E, from M and C]. The fix is not a different primitive but amortisation: a
     permissionless aggregator recursively combines many users' proofs into one proof (no witness
     leaves the user's device). At 64 transfers per batch this is about 2–3 KB and ~0.2–0.3M CU per
     transfer [E], comparable to today's Confidential Transfers (~0.22M CU of proof verification [C]).
   - **Keep a direct (non-aggregated) path** so the aggregator can delay but never block or steal.

4. **Staging is possible but not "fully PQ".** Because Pedersen commitments are perfectly hiding, a
   design with Pedersen commitments + Bulletproofs + ML-KEM payloads (no ElGamal) would protect
   confidentiality against harvest-now-decrypt-later at ~1 KB per transfer, reusing the existing ZK
   ElGamal proof program for range proofs. Its soundness stays discrete-log and must be migrated
   before a quantum computer exists. It is a valid stopgap, not an end state; it does not meet the
   project's "fully PQ" goal.

5. **Effort and demo.** Parameter fix: ~2–3 person-weeks including re-measuring the on-chain verifier;
   it can be shown in the current demo (proof format changes, flow does not). Aggregation: ~4–6
   person-months to a mainnet-candidate prototype, dominated by recursion engineering and audit risk
   (Plonky3-recursion is explicitly unaudited) — not demo-able now; a measured off-chain prototype
   (aggregated proof size and on-chain CU) is ~4–6 weeks. No restart is needed: circuits, SDK,
   program, streaming verifier and demo are reused.

---

## 1. Comparison table

Per transfer, at 128-bit target unless noted. "Today" means deployable on Solana mainnet's current
feature set.

| Design | Confidentiality PQ? | Soundness / spend auth PQ? | Bytes per transfer | Txs (4 KB v1) | On-chain CU | Client proving | Maturity | Feasible today? |
|---|---|---|---|---|---|---|---|---|
| Token-2022 CT (baseline) | No (ElGamal, HNDL) | No (DL sigma + Bulletproofs) | 1,120 B proof, 1,864 B proof data [C] | 8 via CLI (4 proof-verify, 1 transfer, 3 close) [C] | ~222,800 for proofs (6,400 + 16,400 + 200,000) [C] + transfer ix | ms | Audited; production | Yes |
| **(a0) pqcb as built** (ext4, b32, q22) | Yes | Yes (hash), but **~99 bits conj. / 74 proven** [M] | 68.8 KB proof [M] | 19 measured (localnet, streaming verifier) [M] | 6.06M verify [M] | 0.25 s native, 0.42 s WASM [M] | Unaudited | Yes (devnet pending) |
| **(a1) pqcb, fixed params** (ext5, b128, q16, pow 20/8/8/8) | Yes | Yes, **128 conj.** / 75 proven [M] | **62.5 KB** [M] | ~17 [E: ceil(B/3,800)] | ~5.2–6M [E, from b128 ext4 M=5.22M; ext5 arithmetic overhead unmeasured] | 0.37 s native [M] | Unaudited | Yes, after verifier update |
| (a2) pqcb, proven-128 (ext8, b128, q32) | Yes | Yes, **128 proven** [M] | 141 KB [M] | ~38 [E] | ~10M+ [E] | 0.5 s native [M] | Unaudited | Yes, costly |
| (a3) (a1) with WHIR/STIR instead of FRI | Yes | Yes | [U]: no like-for-like official comparison found (soundcalc's ZisK FRI 372 KiB vs STIR 240 KiB are different circuits) | [U] | unmeasured | — | Research code ("academic prototype") [C] | Needs a new AIR frontend |
| **(d) aggregated via recursion** (N per batch) | Yes | Yes (hash), aggregator trusted for liveness only | ~(100–150 KB)/N + ~350 B public data [E] → ~2–3 KB at N=64 | amortised <1 | ~(8–12M)/N + ~15k → ~0.15–0.3M at N=64 [E] | client proof + aggregator recursion | Plonky3-recursion unaudited [C] | Yes (no protocol change) |
| (b) lattice account model (Lether) | Yes (MLWE) | Yes (MSIS/MLWE) | 51.7 KB proof [C] + 11.1–16.5 KiB ciphertext [C]; total [U] (68 KB our sum; 107 KB CALLA estimate); refresh every 60 txs [C] | ~18–28 [E] | no Solana verifier; unmeasured | "sub-second" (README; no numbers) [C] | Research artifact (LaZer, AVX-512) [C] | No verifier; years |
| (c) lattice notes (CALLA) / shielded pool | Yes | Yes (structured lattices) | 13.9 KB 1-in-2-out (13.4 KB proof) [C] | ~4 [E] | unmeasured on Solana (3.3–4 ms native verify [C]) | 89 ms, M3 Pro [C] | Preprint, no implementation published [C] | No |
| (c') hash-based shielded pool (Merkle tree + nullifiers) | Yes | Yes | larger than (a): adds a Merkle path per input [C: research-paper §5] | more | more | more | — | Yes, but serialises on the tree |
| (e) Pedersen + Bulletproofs + ML-KEM (staged) | **Yes** (perfectly hiding + perfect-ZK proofs + hybrid KEM) | **No** (DL) | ~1.2 KB proof data + ~110 B payloads [C/E] | ~4–6 [E] | ~0.2M [C] | ms | Primitives audited; composition new | Yes |
| (f) protocol help: SIMD-0742 8 KB txs | — | — | same | ~halves tx count [E] | same | — | SIMD Draft [C] | No |
| (f) protocol help: native STARK-verify syscall/program | — | — | same | same | large CU cut [E] | — | No SIMD found [U] | No |

Notes: "Txs" for (a) counts upload + verify (the state change rides in the last verify tx). The
Token-2022 sizes and CU constants are from `solana-zk-sdk` / `spl-token-confidential-transfer-proof-generation`
/ `solana-zk-elgamal-proof-program 4.3.2 src/lib.rs:20-32` (see [`proof-size-comparison.md`](proof-size-comparison.md)
for line references).

---

## 2. The network and cost question, with numbers

### 2.1 Per transfer, today's measured design

| Quantity | Token-2022 CT | pqcb (a0) measured | pqcb (a1) fixed params | Source |
|---|---|---|---|---|
| Proof bytes | 1,120 B | 68.8 KB | 62.5 KB | [C] / [M] / [M] |
| Transactions | 8 (CLI) | 19 | ~17 | [C] / [M] / [E] |
| Signature fees (5,000 lamports each, `solana-fee-structure-4.1.0/src/lib.rs:101,125`) | 40,000 lamports | 95,000 lamports | ~85,000 lamports | fee rule [C, see §6.4] |
| Verification CU | ~0.22M | ~6.06M | ~5.2–6M | [C] / [M] / [E] |
| Temporary rent locked | context-state accounts, refunded | proof buffer ~0.19 SOL for 74 KB, refunded on close | same order | [M, read-only RPC in `pq-verification-options.md`] |
| Wire bytes | ~3–4 KB [E] | ~76 KB (19 × ~4 KB) | ~68 KB [E] | |

User-visible cost: base fees are ~0.0001 SOL per PQ transfer versus ~0.00004 SOL today [C rule,
E arithmetic]. The real cost is **priority fees under congestion**, which scale with CU requested
(compute-unit price × CU limit [C]); a PQ transfer requests ~25x the CU of a Token-2022 transfer, so
under a fee market it pays ~25x the priority fee [E]. Rent is not a user cost (refunded).

### 2.2 Network share at scale [E, from M]

Capacity: mainnet now runs ~200 ms slots (slot-time gate active at slot 454,464,000; ~217 ms
observed), and Agave master scales the block limit with slot time to **50M CU per block and 20M CU
per writable account** (`runtime/src/slot_params.rs:94-178`, SIMD-0525) [C]. Per second this is the
same 250M CU/s as 100M per 400 ms. (This corrects `pq-verification-options.md` §2, which used 100M
per block.) SIMD-0698 (raise the 200 ms limit toward 100M) is Draft [C]. Shares below are of
250M CU/s:

| PQ transfers/s | (a0) CU share of all block capacity | (d) at N=64 | Token-2022 CT |
|---|---|---|---|
| 1 | 2.4% | ~0.1% | ~0.09% |
| 10 | 24% | ~1% | ~0.9% |
| 40 | ~97% (ceiling: ~8 transfers per 50M-CU block) | ~4% | ~3.6% |
| 100 | impossible | ~10% | ~9% |

Bytes: at 10 transfers/s, (a0) adds ~760 KB/s of transaction data, ~165 KB per 217 ms block [E].
The block data limit at 200 ms slots is 5,242,880 entry bytes / 16,384 data shreds per slot
(`cost-model/src/shred_limit.rs`) [C], so bytes bind later than CU (~3% of block data at 10/s) [E].
The data still lands permanently on every archival node.

### 2.3 Write locks and parallelism [C: `programs/pqcb/src`]

- Verify steps write-lock only the per-proof session account → fully parallel across users.
- The final transaction write-locks the sender and recipient accounts; Transfer does **not** write the
  mint config (only Deposit/Withdraw do: `save_mint` calls in `deposit.rs:42`, `withdraw.rs:87`).
  So unrelated transfers run in parallel, as in Token-2022.
- **Hot recipients are the bottleneck.** At most 8 pending notes per account (D-008); a merchant must
  run Apply (another ~17–19 transactions) every 8 incoming payments. Token-2022's default maximum
  pending credit counter is 65,536 [C, `spl-token-2022-interface-4.0.0/.../confidential_transfer/mod.rs:26`].
  Raising our limit needs Apply to consume more notes per proof (larger trace) or a pending
  accumulator proof; aggregation also helps. Aggregation helps here too (one Apply can be batched).
- Each 1.4M-CU verify transaction uses up to 2.8% of a 50M block; the 20M per-account limit only
  matters for the session account (unique per proof) and for a hot recipient's final transactions
  (~1.2M CU each → at most ~16 per block per recipient [E]).

### 2.4 Answer to the worry

The worry is justified for the per-transfer design at scale: ~25x the CU and ~20–60x the bytes of
today's CT. It is acceptable for a launch with modest volume (1–5 transfers/s is 2–12% of block CU)
and unacceptable as a high-volume payment rail. Changing the primitive does not fix it — every PQ
primitive costs tens of KB. **Aggregation does**: it brings per-transfer CU back to today's CT order of
magnitude while keeping hash-only soundness. SIMD-0742 (8 KB transactions, Draft) would halve the
transaction count but not CU or bytes.

---

## 3. Recommendation, argued

**Primary: hash commitments + Plonky3 STARK + hybrid ML-KEM/X25519 (the current architecture), with
corrected parameters now and recursive aggregation as the scaling path.**

Why this beats the alternatives:

1. **Assumptions.** Soundness and spend authorisation rest only on hash functions (Keccak-256,
   Poseidon2). Lattice CT schemes rest soundness on MSIS/MLWE as well; NIST still recommends ML-KEM but
   selected HQC as "a fallback in case ML-KEM proves to be vulnerable" and its additional signature
   call prefers schemes "not based on structured lattices" [C, NIST news Mar 2025; Moody MPTS 2026
   slides]. Our design already confines lattices to confidentiality, hedged with X25519.
2. **Size.** The account-model lattice design is not smaller: 51.7 KB of proof plus 11–17 KiB of
   ciphertext (107 KB by CALLA's estimate) vs 62.5 KB [C/M]. Only a note-based lattice preprint is
   smaller (13.9 KB), and it changes the account model, has no published implementation,
   and needs a lattice verifier on Solana with no syscall support.
3. **Maturity.** Plonky3 is maintained, has an audit report in its repo, ships its own security
   calculator, and our verifier already runs on SBPF v3 within 1.4M CU per transaction [M]. Lattice
   CT code is research-grade (LaZer requires AVX-512) [C].
4. **Solana fit.** Per-account commitments keep Token-2022's parallelism; shielded pools serialise on a
   global tree.
5. **Scales with aggregation** without changing the primitive or the trust model for soundness.

**What I would not do:** switch to lattices; switch proof system family for a hoped-for 10x (no
hash-based system has official evidence of 10x smaller proofs at proven 128-bit [C, see §5.3]); or
rely on unverified protocol changes.

**Optional interim (if leadership wants PQ confidentiality on mainnet before the PQ build is
audited):** design (e). It stops harvest-now-decrypt-later at ~1 KB, but its soundness is classical;
it needs a hard migration deadline before a quantum computer exists, and the pool cap (W ≤ D) to bound
damage. It is not the end state.

---

## 4. Effort and demo assessment [E]

### 4.1 Parameter fix (a1) — recommended now

| Step | Work | Effort |
|---|---|---|
| 1 | Switch challenge field to BabyBear degree-5 (KoalaBear degree-5 is the alternative named in Plonky3's code); `NUM_RANDOM_CODEWORDS` ≥ 5; wire batch, FRI-commit and OOD grinding; blowup 128, 16 queries | 2–3 days (circuits/config.rs, params.rs; experiment code exists in `circuits/examples/param_frontier.rs`) |
| 2 | Streaming verifier: degree-5 extension arithmetic, new grinding checks, re-measure CU and heap per step on SBPF v3; re-plan unit bounds (max tx today 1.27M of 1.4M) | 1–1.5 weeks |
| 3 | WASM prover rebuild, browser timing, SDK chunk planner, results.json, docs (security section must state conjectured vs proven per Plonky3's calculator) | 3–4 days |
| Risk | ext5 arithmetic raises verifier CU; if a step exceeds 1.4M, units must be split (planner supports it) | |

Total ~2–3 person-weeks. **Demo: yes**, shown in the current demo after re-measurement; flow and UI
unchanged, numbers come from `bench/results.json`. A proven-128 tier (ext8, ~141 KB, ~38 txs) can be
offered as a second config for the pitch.

### 4.2 Aggregation (d) — recommended as the scaling roadmap

| Phase | Work | Effort |
|---|---|---|
| 1 | Measure: client proofs in a recursion-friendly config (Poseidon2 Merkle), Plonky3-recursion verifier circuit for our 3 AIRs, final Keccak-Merkle layer; record aggregated proof size, aggregation time, on-chain CU | 4–6 weeks |
| 2 | Program: `SubmitBatch` that verifies one proof via the streaming verifier and applies N state updates (each still checks C_old, binding, pending chain); keep the direct path | 3–4 weeks |
| 3 | Aggregator service (permissionless, anyone can run), fee model, failure handling (one stale C_old must not sink the batch: drop-and-reprove) | 4–6 weeks |
| 4 | Audit prep: recursion circuits are new soundness-critical code | months, external |

~4–6 person-months to a mainnet candidate. **Demo now: no.** Phase 1 output (measured numbers) could
be added to the pitch in ~6 weeks without changing the demo flow.

### 4.3 Reuse

Circuits (AIRs), Poseidon2 parameters, crypto (ML-KEM/X25519 channels, auditor cipher), program logic
(stale-commitment checks, cap, rate limit, pending chain), streaming verifier and planner, SDK, CLI,
demo UI — all reused. Nothing requires a restart.

### 4.4 Alternatives' effort, for completeness

Lattice account model: 18–30 months including a Solana lattice verifier and cryptanalysis review [E,
consistent with research-paper.md]. Staged design (e): ~6–8 weeks prototype reusing the ZK ElGamal
proof program's range-proof instruction [E].

---

## 5. Detailed findings

### 5.1 Confidential balances on their own

**Solana Confidential Transfers** (from official code; full byte tables and line references in
[`proof-size-comparison.md`](proof-size-comparison.md) §2):
- Accounts hold twisted-ElGamal ciphertexts (64 B) for pending (lo/hi) and available balances, plus an
  AES "decryptable balance" (36 B). Incoming transfers add homomorphically to pending; the owner runs
  ApplyPendingBalance (no ZK proof) to fold pending into available.
- Transfer carries three proofs: ciphertext–commitment equality (192 B), batched 3-handle ciphertext
  validity (192 B), batched U128 range proof (736 B) = 1,120 B proof, 1,864 B with public context.
  Withdraw: equality + U64 range = 1,256 B.
- Verification in the native ZK ElGamal proof program at fixed CU: 6,400 / 16,400 / 200,000 for the
  three transfer proofs; 111,000 for U64 range; 3,300 per context close [C, `solana-zk-elgamal-proof-program-4.3.2/src/lib.rs:20-32`].
- The CLI sends 8 transactions per transfer (proof context accounts, transfer, closes) [C,
  `spl-token-cli-5.3.0/src/command.rs:1680-1750`].
- The sigma proofs state "computational soundness (by the hardness of discrete log) and perfect
  zero-knowledge in the random oracle model" [C, `solana-zk-sdk-7.0.1/src/sigma_proofs/*.rs` headers].
- Auditor: an ElGamal key on the mint receives a decrypt handle for each transfer amount.
- 2025 bugs and program status: see §6.2.

**Other systems** (secondary survey, primary sources: ZIP 225, ZIP 2005, Monero source, project docs/code):

| System | Amount hiding / proof | Size | PQ? |
|---|---|---|---|
| Zcash Sapling | Jubjub commitments / Groth16 BLS12-381 | 192 B per spend/output proof; 2-in/2-out bundle ≈ 2.7 KB [C/D, ZIP 225] | No. ZIP 2005 (Final) "quantum recoverability" for a new pool only; explicitly not PQ privacy [C] |
| Zcash Orchard | Pallas / halo2-IPA | 2,720 + 2,272·n B proof; 2 actions 7,264 B [C/D] | No |
| Monero | Pedersen / CLSAG + Bulletproofs+ | ~1.8 KB proof part for 2-in/2-out [D, from rctTypes.h] | No; FCMP++ (~7.6–8.8 KB proof for 2 inputs [D, monero-oxide formula]; forward secrecy covers linkability only) not on mainnet (PR #9436 open) [C] |
| Penumbra, Namada | Groth16 (BLS12-377 / BLS12-381) | 192 B proofs [C] | No |
| Aztec, Aleo, Midnight, Mina | Honk/Plonk-KZG, Varuna-KZG, Plonk-KZG, Kimchi | — | No; Aztec docs mention a PQ "roadmap" only [C] |
| Railgun, Privacy Pools | Groth16 BN254 | 256 B | No |
| Starknet STRK20 | notes + Stwo STARK proofs, client-side; notes encrypted via ECDH on the STARK curve [C] | proving "±30 seconds on a strong laptop" [C]; proof size [U] | Confidentiality **No** (ECDH); soundness plausibly PQ, no official claim |

Conclusion: no production PQ confidential-payment system exists to copy or benchmark against.

### 5.2 Post-quantum readiness on its own

- **What breaks:** Shor breaks discrete log → ElGamal keys (all history decryptable: harvest-now-
  decrypt-later), Pedersen binding, sigma and Bulletproof soundness (forgery/inflation), Ed25519.
  Grover only square-roots symmetric/hash search; 256-bit keys and hashes remain adequate (as assumed
  in research-paper.md §3; the 128-bit collision cap is applied in all calculations here).
- **NIST standard sizes** [C, FIPS 203 Table 3, FIPS 204 Table 2, FIPS 205 Table 2, Falcon spec v1.2
  Table 3.3]: ML-KEM-768 ek 1,184 B / ct 1,088 B; ML-DSA-44 pk 1,312 B / sig 2,420 B; SLH-DSA-128s
  sig 7,856 B (128f 17,088 B); Falcon-512 pk 897 B / sig 666 B. FN-DSA is still "Draft FIPS 206" in
  NIST's 2026 slides [C]; HQC selected in 2025, draft underway [C].
- **Hash-based proofs (secondary survey + own measurements):**
  - The "up to capacity" proximity conjectures behind aggressive FRI/WHIR parameters have published
    counterexamples; WHIR's reference repo says "Capacity is conjectural… has counterexamples… Use
    Johnson for production" and its ZK mode "Requires Johnson decoding" [C, worldfnd/whir README,
    `src/decoding.rs`]. Plonky3 now uses the refined "random words" conjecture (ePrint 2025/2010) and
    labels the old ethSTARK formula "not a soundness bound or a guide to deployment parameters" [C,
    `p3-security-0.8.0/src/fri.rs`]. Its docs add that the cited paper "recommends proven bounds for
    deployment" [C, `p3-uni-stark-0.8.0/src/security.rs`].
  - Ethereum Foundation targets 128-bit *provable* security for zkEVM proofs by end of 2026 [C, EF blog
    2025-12-18, as reported by the secondary survey; not re-read — U].
  - STIR vs FRI: EF soundcalc's ZisK report lists "Final" (FRI, 372 KiB) and "Final_Compressed" (STIR,
    240 KiB), both 128-bit and 2^18, but they are different circuits, so this is not a like-for-like
    PCS comparison [C, `ethereum/soundcalc reports/zisk.md`, read directly]. STIR's repo: "academic
    prototype… NOT ready for production use" [C].
  - Recursion: Plonky3-recursion README: "hasn't been audited yet… do not recommend… production" [C].
    zkVM sub-KB proofs come only from Groth16/PLONK wrapping over BN254, which is not PQ [C, SP1 docs].
- **Lattice-based (secondary survey, abstracts + official artifacts; paper tables not readable — PDFs behind a
  Cloudflare challenge; re-checked via artifacts and CALLA's paper, see Revision):** see rows (b)/(c).
  Lether: account-based, additively homomorphic refreshable multi-recipient encryption; 50.5 KiB proof
  [C, artifact]; anonymity set 16 in the artifact (a variant without anonymity is unmeasured [U]);
  refresh every 60 txs; 11.14 KiB single-recipient ciphertext [C, artifact script]. LaBRADOR 58 KB
  (2^20 constraints) and Greyhound 93 KB (N=2^30) [C, abstracts]; LNP22
  linear-size proofs are the better fit for small statements but their size for our relation is [U].
  Yilei Chen's 2024 quantum LWE algorithm was withdrawn by the author ("Step 9 … contains a bug") [C].
- **MPC-in-the-head / VOLE-in-the-head:** FAEST signatures 3.9–5.9 KB for an AES statement [C]; no
  confidential-transfer construction found.
- **Solana PQ roadmap:** see §6.3.

### 5.3 Our proof size and security, measured (new)

Run: `cargo run --release -p pqcb-circuits --example param_frontier` and `--example security_sweep`
on an experimental branch (not merged); raw output in `bench/pq-alternatives/README.md` on that branch. Security numbers are
Plonky3's own (`p3-uni-stark 0.8.0` `ConjecturedSecurity` / `ProvenSecurity`, backed by `p3-security
0.8.0`, which cites ePrint 2021/582, 2020/654, 2024/1553, 2025/2010, 2025/2055, 2026/2056).

**Why the current config is ~100 bits, not 128.** Term breakdown for the transfer AIR (142
constraints, max degree 8, 16 quotient chunks, 302 batched functions):

| Term | Legacy (ethSTARK) | Conjectured (random words) | Proven (Johnson, best m) |
|---|---|---|---|
| AIR composition | 116.9 | 116.9 | 107.9 |
| DEEP-ALI | 109.9 | 109.9 | 100.9 |
| FRI query phase | 130.0 | 128.4 | 74.8 (whole LDT) |
| FRI commit phase | — | 106.2 | (in LDT) |
| Batch combination | **100.8** | **100.8** | 74.9 |
| Hash collision cap | 128 | 128 | 128 |

The query count (22 × 5 + 20 = 130) was sized for the FRI query term only. The other terms are bounded
by the size of the challenge field (BabyBear⁴ ≈ 2^123.6) divided by the number of batched polynomials
and constraints. Grinding at the batch, commit and OOD sites lifts ext4 to 115 [M]; ext5 reaches 128 [M].

**Frontier (transfer; apply and withdraw follow the same pattern):**

| Config | Proof | Conjectured | Proven |
|---|---|---|---|
| ext4 b32 q22 (current) | 68.8 KB | 99 | 74 |
| ext4 b32 q22 + pow 16 at 3 sites | 68.3 KB | 115 | 74 |
| ext5 b32 q22 | 74.3 KB | 128 | 74 |
| **ext5 b128 q16 + pow 8/8/8** | **62.5 KB** | **128** | 75 |
| ext5 b32 q36 + pow | 114 KB | 128 | 109 |
| ext8 b128 q32 | 141 KB | 128 | **128** |
| ext8 b32 q44 | 167 KB | 128 | 128 |

Apply: 68.3 KB at the recommended config (74.3 KB today); withdraw 55.1 KB (58.6 KB today) [M].
Native prove time stays under ~1 s; verify 1–3 ms native [M].

**Scaling proxy for aggregation** (generic degree-3 AIR, ext5 b128 q16): width 80 × 2^9 rows 54.7 KB,
2^12 65.6 KB, 2^14 73.4 KB; width 240 × 2^14 92.3 KB [M]. A 32x taller and 3x wider trace costs
~1.7x the bytes, which is why one aggregated proof can amortise well. A real recursive verifier
circuit is larger than these proxies; its size is [U] until aggregation phase 1 measures it.

### 5.4 Candidate designs in detail

**(a) Current design, optimised.** Levers left after the parameter fix: lookup-based range checks to
narrow the trace (opened rows are ~36% of bytes; unmeasured); WHIR/STIR (saving unquantified: no
like-for-like official comparison found; needs a multilinear/sumcheck AIR frontend — Plonky3 has `p3-whir`/`p3-stir`
crates, end-to-end AIR path [U]); SIMD-0742 (halves txs). Merkle digests cannot shrink below 32 B
without lowering the collision cap; ZK salts (~12–15%) are required to keep balances hidden.

**(b) Lattice homomorphic encryption + lattice ZK.** Structurally closest to ElGamal (on-chain
homomorphic pending balance without a receiver proof). Costs: ~11 KiB per encrypted balance (vs 64 B),
mandatory refresh every 60 txs, ~51.7 KB proofs (Lether artifact); no Solana verifier (NTT-heavy code, no syscall);
soundness on structured lattices. Not better on any axis that matters here.

**(c) Shielded pool / notes.** Hides parties too, which the SPEC does not require and which changes
compliance posture. Adds Merkle paths in-circuit and a global tree that serialises writes. Only
worth it if sender/recipient privacy becomes a requirement.

**(d) Aggregation.** Trust: an aggregator cannot forge (it must produce a valid recursive proof of
valid client proofs) or learn witnesses (clients send ZK proofs, not witnesses); it can delay or
censor, mitigated by the direct path and by allowing anyone to aggregate. UX: latency of batch
formation (seconds to a minute [E]); a stale C_old (sender spent meanwhile) requires the aggregator to
drop that proof — the per-account model already rejects stale proofs. Decentralisation: same as any
relayer. Maturity is the main risk.

**(e) Staged: PQ confidentiality now, PQ soundness later.** Replace ElGamal by Pedersen commitments
(perfectly hiding) for balances and notes; deliver openings via ML-KEM+X25519+AES payloads; keep
Bulletproofs range proofs and DL equality proofs (both perfect ZK per the zk-sdk headers for sigma
proofs [C]; Bulletproofs' perfect special HVZK is stated in the Bulletproofs paper, Thm 3 [U — paper
not readable here; check ePrint 2017/1066 §4]). Range proofs could reuse the ZK ElGamal proof program's
`VerifyBatchedRangeProofU128`, which takes Pedersen commitments only. Gaps: the auditor payload is not
provably correct (verifiable ML-KEM encryption with DL proofs is not available); a bad payload can
grief a recipient unless pending notes are kept per slot with skip (as pqcb does). After a quantum
computer, commitments can be opened to any value → inflation, bounded only by the pool cap. Migration
to the STARK path must complete before that point.

**(f) Protocol support.** SIMD-0742 (8 KB tx) halves tx count; a STARK-verify syscall or native
program (none proposed [U]) would cut ~6M CU to a small fixed cost; a Poseidon2/BabyBear syscall would
make recursion-friendly proofs cheap to verify on-chain. Larger per-tx CU or heap: no proposal found
(SIMD PRs #370/#295 closed) [C, prior report]. None should be on the critical path.

**(g) Other.** FHE (committee trust, large ciphertexts) and MPC networks (committee trust, PQ posture
undocumented) do not meet "fully PQ" without trusted parties (research-paper.md D6/D7).

---

## 6. Solana facts used (official code, read-only RPC; collected by a secondary survey, spot-checked)

### 6.1 Confidential Transfer state [C, `spl-token-2022-interface-4.0.0/src/extension/confidential_transfer/`]
- Instructions → proofs: ConfigureAccount: PubkeyValidity; Withdraw: CiphertextCommitmentEquality +
  BatchedRangeProofU64; Transfer: Equality + BatchedGroupedCiphertext3HandlesValidity +
  BatchedRangeProofU128; TransferWithFee adds PercentageWithCap, 2-handle validity and U256 range;
  ApplyPendingBalance and Deposit: no proof (`instruction.rs` l.81, 200-257, 316, 409-414).
- ConfidentialTransferAccount 295 B (+4 TLV); pending lo 16 bits / hi 32 bits; default max pending
  credits 65,536 (`mod.rs` l.23-26, 101-156). Mint extension 65 B incl. auditor ElGamal key.
- Context-state accounts: 33 B + context (range 297 B, 3-handle 385 B, equality 161 B).

### 6.2 ZK ElGamal proof program status [C, feature accounts via read-only RPC; IDs from `agave-feature-set-4.3.2`]
- Enabled on mainnet 2025-01-23 (slot 315,792,000); disabled 2025-06-19 (slot 347,760,000);
  re-enabled 2026-06-04 (slot 424,224,000). Re-enabled on devnet 2026-04-15.
- The official post-mortem page (solana.com/news/post-mortem-june-25-2025) could not be fetched
  (bot check); the bug descriptions are therefore [U] here (research-paper.md cites it as a
  Fiat-Shamir transcript omission).
- Note: D-024 records that devnet's ZK ElGamal program rejects current CLI proofs; unresolved [U].

### 6.3 PQ roadmap [C, SIMD repo; Anza blog as official statement]
| SIMD | Title | Status |
|---|---|---|
| 0742 | TxV1 size limit 8,192 B | Draft |
| 0759 | Typed transaction signers (ML-DSA-44 first) | Idea |
| 0579 | Keccak-p[1600] syscall | Idea |
| 0461 | Falcon verification syscall | PR closed unmerged |
| 0761 | Poseidon syscall for BLS12-381 scalar field | PR closed unmerged |
| 0772 | Post-quantum consensus safety | PR open |
No SIMD found for Poseidon2/BabyBear, STARK verification, or transactions above 8 KB (search was
rate-limited; [U] until an authenticated `gh search prs` run). Existing Poseidon syscall supports only
BN254 (`solana-poseidon-5.0.1/src/lib.rs:97-108`). Anza's "Solana's Post-Quantum Path in the AI Era"
(2026-12-03) describes Falcon-512 transaction signing, a hash-based consensus vote scheme, ML-KEM for
validator connections and a key registry; it does not mention confidential transfers or STARKs
(read through a summariser; re-read before quoting).

### 6.4 Fees, rent, limits [C]
- Base fee 5,000 lamports per signature; priority fee = ceil(CU price [µlamports] × CU limit / 10^6)
  (`solana-compute-budget-4.4.1/src/compute_budget_limits.rs:61-69`).
- Rent: (128 + bytes) × lamports_per_byte; mainnet rate now 2,575 (SIMD-0437 step active since
  2026-12-09). getMinimumBalanceForRentExemption: 4,096 B → 10,876,800; 65,536 B → 169,084,800;
  100,000 B → 257,829,600 lamports (mainnet = devnet).
- Transaction size: legacy 1,232 B; v1 4,096 B (SIMD-0385 active on mainnet and devnet).
- Block: 50M CU and 20M per writable account at 200 ms slots; 5,242,880 entry bytes per slot.
- Per-transaction 1.4M CU and 256 KiB heap: from `solana-program-runtime 4.3.2 execution_budget.rs`
  (prior report), not re-checked on master here.

---

## 7. What is measured, estimated, unverified

- **Measured (this repo):** proof sizes and Plonky3-calculated security for 33 configs × circuit;
  scaling proxy; streaming verifier tx counts and CU (prior reports); Token-2022 constants are cited
  from code, not measured (the local baseline run failed, D-024).
- **Estimated:** tx counts for new configs (ceil(bytes/3,800)); verifier CU with ext5/ext8; all
  aggregation figures; network-share table; effort.
- **Unverified:** aggregated proof size and CU (needs phase-1 build); ext5 verifier CU on SBPF;
  Lether's per-transaction total and a variant without anonymity (68 KB by our sum vs 107 KB by
  CALLA's estimate); WHIR/STIR size for our AIR (third-party code not built here); the Bulletproofs perfect-HVZK theorem text; the June 2025 post-mortem text; ePrint
  full texts of Lether, MatRiCT(+), SMILE, LNP22, LaBRADOR and Greyhound (Cloudflare challenge, not
  bypassed).

---

## 8. Sources

Repository: `docs/design/implementation-design.md`, `docs/design/research-paper.md`,
`docs/DECISIONS.md` (D-005, D-006, D-008, D-010, D-011, D-024), `bench/results.json`,
[`proof-size-comparison.md`](proof-size-comparison.md), [`pq-verification-options.md`](pq-verification-options.md),
the Stage 0 build report (summarised in D-035), `programs/pqcb/src/instructions/{deposit,withdraw,transfer}.rs`;
experiments `circuits/examples/{security_sweep,param_frontier,size_scaling}.rs` and
`bench/pq-alternatives/README.md` on an experimental branch (not merged).

Code (local cargo registry): `p3-security-0.8.0` (`src/lib.rs`, `fri.rs`, `stark.rs`, `assumption.rs`),
`p3-uni-stark-0.8.0/src/security.rs`, `p3-fri-0.8.0/src/config.rs`, `p3-baby-bear-0.8.0/src/baby_bear.rs:67-94`
(degree 4/5/8 extensions), `solana-zk-elgamal-proof-program-4.3.2/src/lib.rs:20-32`,
`solana-zk-sdk-7.0.1/src/sigma_proofs/*`, `src/range_proof/mod.rs`.

Primary/official (read in the secondary survey unless noted): FIPS 203/204/205 (csrc.nist.gov); Falcon spec v1.2;
NIST HQC announcement (Mar 2025) and Moody MPTS 2026 slides; ePrint abstracts 2019/1287, 2021/545,
2021/564, 2021/1674, 2026/076 (Lether) + github.com/dingdangdangwhx/Lether-artifact, 2026/3211 (CALLA),
2022/284, 2022/1341, 2024/1293, 2024/1846 + github.com/lazer-crypto/lazer, 2026/1289, 2024/555
(withdrawn); arXiv 2611.34417 (Northstar); https://zips.z.cash/zip-0225, https://zips.z.cash/zip-2005;
monero-project/monero `src/ringct/rctTypes.h`, PR #9436; protocol.penumbra.zone; docs.aztec.network;
docs.starknet.io (privacy); ethereum.org/roadmap/future-proofing; github.com/WizardOfMenlo/whir
(worldfnd), github.com/WizardOfMenlo/stir, github.com/Plonky3/Plonky3-recursion,
github.com/starkware-libs/stwo, github.com/ethereum/soundcalc (`reports/zisk.md`, `summary.md`);
docs.succinct.xyz (proof types). Blogs and news were not used as evidence.

Added in the revision: github.com/BlockstreamResearch/calla (`calla.pdf` Tables 1–4, 6;
§6.1); github.com/dingdangdangwhx/Lether-artifact (`demos/Lether/params.h` l.55-56,
`scripts/ref-ah-mmpke-params.sage`, README); github.com/lazer-crypto/lazer README; github.com/lattice-dogs/labrador;
Gao et al. author copy (www4.comp.polyu.edu.hk/~shanggao); IBM Research publication pages (SMILE,
LNP22, LaBRADOR, Greyhound, ZK toolkit — abstracts); github.com/ethereum/soundcalc `reports/zisk.md`
§Final/§Final_Compressed; docs.starknet.io/build/starknet-privacy/encryption-and-keys;
starkware-libs/starknet-privacy; monero-oxide `ringct/fcmp++/src/lib.rs:188-190`; kayabaNerve
fcmp-plus-plus-paper `fcmp++.tex`; docs.aztec.network (poseidon2_encrypt API, keys, note discovery);
https://zips.z.cash/zip-2005 (full); anza-xyz/agave tag v4.5.1 `runtime/src/slot_params.rs:94-178`,
`runtime/src/bank.rs:5136-5142`, `program-runtime/src/execution_budget.rs:26,35`, master
`runtime/src/slot_params.rs:170-174` and `feature-set/src/lib.rs`; read-only RPC getMultipleAccounts /
getRecentPerformanceSamples / getVersion on api.mainnet-beta.solana.com and api.devnet.solana.com
(2026-12-18).
