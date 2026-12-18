# PQ confidential balances on Solana: our end-state design vs the Helius direction

> **Corrections, 2026-12-18 (later the same day).** See [`single-tx-pq-transfer.md`](single-tx-pq-transfer.md).
> These corrections override the text below. Body passages they contradict are marked
> **[Corrected, see note N at the top]**.
>
> 1. **Single transaction.** The claim "no single-transaction PQ transfer" holds for
>    *proof-verified* transfers. Two barriers apply: bytes (proofs ≥ ~15–40 KB against 4,096 B or the
>    Draft 8,192 B) and compute (~7.6M CU against 1.4M per transaction).
>    A single transaction *is* possible in two weaker forms: with a PQ-signed attester (LMS
>    signature, 1,772 B, trust-based, feasible today), or with a Groth16 wrapper (not PQ).
>    v1 transactions (SIMD-0385) are already **active** on mainnet and devnet.
> 2. **PQ bytes per transfer.** Helius's in-progress PQ encryption
>    (zolana branch `ananas-block/pq-key-exchange-one-way`, `docs/pq-encryption.md`) uses a one-time
>    ML-KEM key exchange per sender→recipient pair, then symmetric AES. That is the same channel idea
>    as ours. The "≥1,088 B of ML-KEM per output" argument in TL;DR item 2 and §3.1 applies only to
>    anonymous rings. For amounts-only privacy this axis is a **tie**.
> 3. **Key derivation.** Their Ed25519-signature-derived seed is **not** re-derivable by a quantum
>    attacker who recovers the Ed25519 scalar. RFC 8032 nonces use the secret hash prefix, which the
>    public key does not reveal (RFC 8032 §5.1.5–5.1.6; their `pq-encryption.md` makes the same
>    argument). The "Ours better" rows on key derivation and HNDL in §2 and §3.1 become a **tie**.
>    Our independent seed remains a defensible SPEC rule, but its stated rationale should be
>    corrected (single-tx report R5).
> 4. **Source of the "TEE-signed proofs" wording.** It is on Helius's Security page
>    (`privacy/security.md`, "Hardened Groth16 Proving"), not on the PQ page. The earlier report
>    quoted the right words but cited the wrong page.
> 5. **Verdict.** Unchanged in direction: our end-state is still better on client cost, shared-state
>    sequencing, witness privacy, auditor design and the Token-2022 upgrade path. It is no longer ahead
>    on PQ ciphertext bytes or key derivation. New point in our favour: a PQ Rings transfer needs the
>    owner's PQ signature (ML-DSA-44 under SIMD-0759 adds 3,733 B), while ours proves spend authority
>    in-circuit.

2026-12-18 · Research report. Read-only: nothing built, nothing deployed, no transactions sent.
Proposal · devnet demo · not audited. Everything said here about Helius's end state is our reading
of their public plan and code, not a Helius claim.

> **Reading note (added when this report moved into the repo).** Items marked [M] that cite
> `pq128-prep.md` (the 128-bit configuration: 18 / 18 / 15 transactions, 54.7–68.1 KB proofs,
> browser timings) were measured on an experimental branch that is not merged; Stage 1 of
> [`ROADMAP.md`](../ROADMAP.md) brings that configuration to main and re-measures it. Status lines
> that say the devnet demo uses the attestation build describe 2026-12-18 morning: Stage 0 has
> since put on-chain verification on devnet (D-037).


**Premise.** Neither system is post-quantum today. This report does not ask which one is. It asks:
*what is the best way to replace ElGamal, and what is the best end-state design for PQ confidential
balances on Solana?* It compares the two **end-state designs** and the ideas behind them, judged
against mainnet standards.

**Labels.**
- **[M]** measured in this repo.
- **[C]** read in code or an official spec or doc (file and line, or URL, given).
- **[O]** read from chain (read-only RPC).
- **[H]** Helius official statement, not confirmed by code.
- **[K]** *our construction of the Helius direction.* Helius has not published a PQ design. Every
  [K] item is our inference from their stated plan plus their current code. It is **not a Helius claim**.
- **[E]** estimate (basis shown).
- **[U]** unverified (the check that would settle it is named).

**What I read.**
- This repo: `SPEC.md`, `docs/design/*`, `docs/DECISIONS.md`, `programs/pqcb/src/instructions/{apply_pending_balance,transfer}.rs`,
  and the reports `pq-elgamal-replacement.md`, `pq128-prep.md`, `helius-pq-comparison.md`,
  `pq-verification-options.md` and `proof-size-comparison.md`.
- Helius: `helius-labs/zolana` `docs/spec.md` at `774de6e`, which is still `main` HEAD (2026-12-18).
  I fetched it read-only through the GitHub contents API and deleted it after reading. Also the
  Helius page https://www.helius.dev/docs/privacy/post-quantum, re-read today.
- Agave `v4.5.1` (`runtime/src/bank.rs`, `feature-set/src/lib.rs`, `accounts-db/src/account_locks.rs`),
  fetched read-only and deleted.
- AWS Nitro Enclaves docs.

**Correction to the earlier report.** `helius-pq-comparison.md` §2.1 says the Helius PQ page calls
Groth16 "hardened with TEE-signed proofs". Re-read today, the page does not mention TEE or
attestation. The attester is real, but the evidence for it is their code and spec
(`docs/spec.md` §Proof Attestation) [C], not the PQ page.

---

## TL;DR (for a team lead)

1. **The two directions agree on how to replace ElGamal.**
   - Hash commitments (Poseidon-family) replace ElGamal ciphertexts and Pedersen commitments.
   - ML-KEM-768 + AES-256 carries amounts to the recipient.
   - A hash-based STARK proves the balance is correct. Neither design needs homomorphic encryption.

   The choice is therefore not between primitives. It is between **two balance models** and **who
   builds the proofs**.

2. **Verdict: for PQ confidential *balances* (amounts hidden, the successor to Token-2022
   Confidential Transfers), our end-state is the better design.** That end-state is per-account hash
   commitments + client STARK + hybrid KEM channels + 128-bit parameters + permissionless recursive
   aggregation with a direct path. It wins on five axes, all structural:
   - **Smaller client circuits, so cheaper proving on phones and browsers.** We prove no Merkle paths.
     A 2-in/2-out note-pool spend needs about 10x the hash permutations of our transfer, which means a
     ~16x taller trace [E, basis in §3.3].
   - **Fewer PQ bytes per transfer.** Sender and recipient are public in our model, so one ML-KEM
     exchange per counterparty is amortised over a ratchet: ~60 B per note [C]. A note pool that hides
     parties cannot use channels without linking them, so it pays ≥1,088 B of ML-KEM ciphertext per
     recipient output [C: FIPS 203]. Even after aggregation, that ciphertext stays on-chain.
     **[Corrected, see note 2 at the top: Helius's in-progress PQ encryption also uses per-pair
     channels, so for amounts-only privacy this axis is a tie.]**
   - **No shared state to sequence.** There is no global tree, no nullifier set and no forester
     role. Competing aggregators conflict only when they touch the same account. In a pool, every batch
     on a tree must chain on the tree root.
   - **A cheap auditor whose payload is proved correct.** One ML-KEM channel per epoch plus a
     symmetric in-circuit cipher. Proving an ML-KEM encryption in-circuit, per output, is the hard
     alternative [K/U].
   - **A drop-in upgrade path from Token-2022 Confidential Transfers.** Same instructions, same
     per-(mint, owner) account, same pending/apply semantics [C: SPEC instruction table].

3. **Where the Helius direction is better.**
   - **Concurrency per owner.** Many notes can be spent in parallel. We allow one in-flight spend per
     account.
   - **Receiving.** Notes need no Apply step and have no pending cap. We cap pending notes at 8 and need
     an Apply proof (18 transactions [M]).
   - **Optional sender and recipient anonymity.** Their policy rings offer it [C]. Their default ring
     is amount-only like ours: "owners are public" [C, spec §Default Ring].
   - **Fewer account locks when settling a batch.** About 2 tree accounts, against 2 accounts per
     transfer for us.
   - **Product breadth and maturity today:** CPI, merge service, registry, audits, mainnet.

   **New finding in our code:** an Apply proof is invalidated by any transfer or deposit that lands
   while it is uploading. The program requires `n == pending_count` and the recomputed chain to equal
   the stored P [C: `apply_pending_balance.rs:41-49`]. For a busy recipient this is a real liveness
   problem.

4. **Recursion: the same idea in both, so nothing to borrow, but the variant matters.**
   - "Recursive STARKs" [H] is the same lever as our aggregation roadmap.
   - The right variant is: **the user's device proves its own leaf (no witness leaves it), anyone can
     aggregate, and a direct path stays open.**
   - A Helius-run prover would be the fastest for users. But a TEE would see every witness, and its
     attestation root is ECDSA P-384 [C: AWS docs], so that root is not PQ.
   - **No design gives a single-transaction PQ transfer.** Our smallest measured 128-bit-conjectured
     proof is ~54.7 KB [M]. A v1 transaction is 4,096 B, and 8,192 B under SIMD-0742 (Draft). Only
     amortisation hides this from the user.

5. **Recommendations (none changes the architecture).** Ordered:
   1. Do the 128-bit fix as planned [prep done].
   2. **Pending slots instead of a pure hash chain.** Apply then consumes a prefix and survives
      concurrent incoming transfers. Program + SDK only, no circuit change, ~3–5 days [E]. Changes
      D-008.
   3. **Multi-lane accounts** for parallel spends: PDA (mint, owner, lane). Program + SDK, ~3–5 days
      [E]. Changes the SPEC account seeds.
   4. X-Wing combiner and a per-transfer disclosure key, carried over from the earlier report.
   5. Aggregation phase 1 (measure) as the scaling path. Design it so a batch settles across several
      transactions, because of the 64-account lock limit [C/O].
   6. **Later, optional:** a combined "spend with pending" circuit that folds received notes into a
      transfer and removes most separate Apply runs. ~2–3 weeks [E].
   7. **Do not** adopt the global tree or nullifiers unless hiding parties becomes a requirement. If it
      does, the best PQ design is a note pool on *our* proof stack, accepting per-output ML-KEM cost.

---

## 1. The two end-state designs, side by side

| Layer | **Ours: pqcb end-state** (after 128-bit fix + aggregation) | **Helius direction, our construction [K]** (note pool + nullifiers + recursive STARKs + ML-KEM) |
|---|---|---|
| Balance state | One account per (mint, owner): `C = H(b‖r)` (Poseidon2, 8 BabyBear elements), `K = H(sk)`, pending chain P, cap 8 [C: SPEC, D-008] | UTXO notes in a shared sparse Merkle tree (height 32) + nullifiers (indexed tree, height 40) + queue + 11-byte nullifier PDAs [C: zolana spec §SPP Accounts] |
| Commitment hash | Poseidon2 over BabyBear [C] | Today: Poseidon over BN254 [C: spec §UTXO Hash, BN254 field noted in §SPP Proof]. End-state: a STARK-friendly hash over the STARK's field [K]. See §2.1 on migration |
| Amount delivery | Hybrid ML-KEM-768 + X25519 channel once per counterparty, ratchet, AES-256-GCM 60 B per note [C: D-014] | ML-KEM-768 + AES-256 [H]. Today: one X25519 ephemeral key per tx, ECDH per recipient, AES-256-CTR, `111 + 84·R` B [C: spec §AES Key derivation, §Sizes]. End-state: one ML-KEM encapsulation per recipient output [K] |
| Key derivation | Random 32-byte seed, HKDF per role; never from Ed25519 [C: SPEC §Client crypto] | Today: `derivation_seed = Ed25519_sign(signing_sk, "TSPP/derive/v1")` [C: spec §Solana wallet]. The PQ plan does not say [U]. A PQ end-state must change it [K] |
| What the proof shows | Old/new balance openings, K = H(sk), range, note commitment, auditor payload correct [C: SPEC §Circuits] | Per input: Merkle inclusion + nullifier non-inclusion + nullifier derivation; conservation; range; owner authorisation [C: spec §SPP Proof] |
| Proof system | Plonky3 uni-STARK, ext5, blowup 128, 16 queries, 128 conjectured / 75 proven [M: pq128-prep] | "recursive STARKs" [H]. Parameters unpublished [U] |
| Who proves | User device (WASM/native). Aggregator recursively combines client proofs [E: roadmap] | Variants (§3.2): (A) user leaf + aggregator; (B) Helius prover proves everything (as today: "Prover — generates Groth16 proofs" [C]); (C) per-transfer recursion only |
| On-chain verification | Streaming verifier over v1 txs, ≤1.4M CU each: 18/18/15 txs, max 1,253,066 CU per tx [M]. Aggregated: one verify per batch [E] | Same constraints. A STARK cannot fit one tx (§3.4), so a multi-tx verifier or aggregation is needed [K] |
| Tree / state maintenance | None | UTXO append on-chain; nullifier batch insertion by a ZKP from `forester_authority` (a permissioned role) [C: spec §Instructions]. End-state: these batch proofs must also be PQ [K] |
| Auditor | Per-epoch threshold key; ML-KEM channel once per epoch; circuit proves `ct_aud = Enc_{k_a}(v, r_o)` with `A = H(k_a)` [C: SPEC, D-014] | Today: ring auditor X25519 key; ring_transact checks outputs decrypt under it [C]. End-state [K]: auditor ML-KEM; proving correctness needs either in-circuit ML-KEM or our channel trick (§3.5) |
| Privacy scope | Amounts and balances; parties public (SPEC non-goal) | Default ring: amounts and assets hidden, owners public [C]. Policy rings: optional anonymity [C] |

---

## 2. Idea-by-idea comparison table

| Hard problem | Our idea | Helius-direction idea [K unless marked] | Better | Why (evidence) |
|---|---|---|---|---|
| Replace ElGamal ciphertexts / Pedersen | Hash commitment per account | Hash commitment per note | Tie | Same assumption (hash binding/hiding) [C both] |
| Prove balance without homomorphism | STARK proves old→new opening | STARK proves inputs→outputs conservation | Tie in idea; ours has smaller circuits | Ours has no Merkle paths [C: D-005 widths] vs inclusion + non-inclusion per input [C: spec] |
| PQ amount delivery | Channel + ratchet, ~60 B per note | Per-output ML-KEM (≥1,088 B) | **Ours** for amounts-only; required for theirs under anonymity. **[Corrected, see note 2: tie for amounts-only]** | FIPS 203 ct 1,088 B [C]; channels link parties, which a pool that hides parties cannot allow [E, logic] |
| Key derivation vs HNDL | Independent seed | Ed25519-signature seed today [C] | **Ours** **[Corrected, see note 3: tie]** | A quantum attacker recovers `signing_sk` and re-signs the fixed message (RFC 8032 is deterministic, as their spec notes) [C] |
| Concurrent spends by one owner | One spend per account in flight (`StaleCommitment`) | Parallel spends of disjoint notes [C: spec §Concurrency] | **Theirs** | Ours can borrow it with lanes (§5) |
| Receive while spending | Transfer proof binds only `C_old`, not P, so incoming notes do not break a spend [C: D-009]. **But an incoming note breaks an in-flight Apply** [C: `apply_pending_balance.rs:41-49`] | Receiving is a tree append; a spend references a recent root (500-slot history [C]) | **Theirs** | Fixable on ours without a circuit change (§5, R2) |
| Receive UX | Apply proof every ≤8 notes (18 txs) [M] | None; merges later (merge service) [C] | **Theirs** | Pending cap D-008 |
| State growth | Fixed ~250 B per (mint, owner); refundable | Nullifier tree grows per spent note; nullifier PDAs temporary; tree accounts | **Ours** | spec §SPP Accounts [C] |
| Write-lock hotspots | None shared; hot recipient only | Tree account written by every tx: 20M CU per account per block [C: Agave, see §3.2] | **Ours** | Multiple trees mitigate theirs [C] |
| Aggregator contention | Batches conflict only on shared accounts | Batches on one tree chain on the root | **Ours** | Structural [E] |
| Batch settle footprint | 2 writable accounts per transfer; 64-lock limit → several settle txs per batch | Tree accounts only | **Theirs** | `DEFAULT_TX_ACCOUNT_LOCKS = 64` [C]; SIMD-0596 (96) inactive [O] |
| Trusted setup | None | None after STARKs [K] | Tie (end-state) | — |
| Witness exposure | Never leaves the device [C: SPEC] | Variant B: the TEE sees the witness [C today: prover-server.md] | **Ours** | — |
| Provable auditor | Symmetric cipher proved in-circuit; ML-KEM once per epoch | Needs an equivalent; ML-KEM in-circuit is costly [U] | **Ours** | §3.5 |
| Anonymity option | Not supported | Supported (policy rings) | **Theirs** | Only if it becomes a goal |
| Token-2022 CT successor | Same flow and account model | New wallet model (notes, indexer, forester) | **Ours** | SPEC instruction mapping [C] |
| Composability | Multi-tx; CPI untested [U] | Single-tx CPI today [C]; lost when proofs stop fitting one tx [K] | Tie (end-state) | §3.6 |

---

## 3. Detailed analysis per axis

### 3.1 Replacing ElGamal

**Commitments.** Both directions put a hash commitment where ElGamal sat. Ours is
`C = Poseidon2(b‖r)` over BabyBear, packed as 8 elements (~248 bits) [C: SPEC §Accounts]. Theirs
today is `utxo_hash = Poseidon(domain, tree_id, asset, amount, data_hash, ring_hash, owner_utxo_hash)`
over BN254 [C: spec §UTXO Hash].

Both are hiding under fresh randomness. Both are binding under collision resistance, which is a
hash assumption and survives Shor. **Neither idea is better here.**

**A migration problem specific to their direction [K, reasoning shown].**
- Their tree holds BN254-field Poseidon hashes [C].
- A STARK over a 31-bit field (BabyBear, KoalaBear or M31, the fields used by Plonky3 and Stwo
  [C: implementation-design §Proof system]) would have to evaluate BN254 Poseidon with non-native
  arithmetic to spend existing notes.
- The practical options are a new tree (users migrate notes) or a large-field STARK. Either is real
  work. Our design has no legacy tree.
- [U] Which field Helius picks; check their STARK design when it is published.

**Encrypting amounts.** Both use ML-KEM-768 with AES-256 [C ours; H theirs]. The difference is how
often a KEM ciphertext is needed:
- **Ours.** One hybrid ML-KEM+X25519 encapsulation per counterparty (1,120 B, once). After that, a
  ratchet key per note, so each note payload is 60 B [C: D-014].
- **Theirs today.** One ephemeral X25519 key per tx and an ECDH per recipient slot, so
  `111 + 84·R` B [C]. ML-KEM is a KEM: each recipient public key needs its own ~1,088 B ciphertext
  [C: FIPS 203 Table 3]. A PQ version therefore adds ≥1,088 B per recipient slot unless it adopts
  channels [K].
- **Channels in the default ring.** Owners are already public there [C], so channels would cost
  nothing in privacy.
- **Channels in an anonymous ring.** There a channel identifier links sender and recipient, so the
  per-output KEM is unavoidable. **For amounts-only privacy the channel idea is strictly better. It is
  ours, and it is borrowable by them.**

**Harvest-now-decrypt-later and key derivation.** **[Corrected, see note 3 at the top: the
re-derivation argument below is wrong. Recovering the Ed25519 scalar does not give the RFC 8032
secret prefix, so the signature cannot be recomputed. This axis is a tie.]**
- Their seed comes from an Ed25519 signature over a fixed message. Their spec says this is so "any
  wallet that signs off-chain messages reconstructs the keypair" [C].
- That same property lets a quantum attacker who recovers `signing_sk` from the on-chain public key
  re-derive `viewing_sk` and `nullifier_secret`.
- If the ML-KEM keys are derived from the same seed, adding ML-KEM does not close HNDL [U: their key
  derivation once the ML-KEM change lands].
- **Our independent seed is the right idea** [C: SPEC rule]. Honest cost: a separate backup (24 words
  in the demo) [C: D-014]. The end-state for both should derive the PQ seed from the wallet recovery
  phrase on a separate path, as SPEC already notes for production wallets [C].

**Proving balances without homomorphic encryption.** Both rely on a ZK proof over openings. Ours
proves a balance update. Theirs proves conservation over notes. **Same idea.** The cost difference
comes from the balance model (§3.3).

### 3.2 Balance model

**Concurrency.**
- *Ours.* A spend proof binds `C_old`. A second spend in flight fails with `StaleCommitment` [C: SPEC
  rules]. So it is one spend in flight per account, as in Token-2022 CT.
  - Incoming transfers do not break a spend: the transfer proof does not include the recipient's P,
    and the auditor nonce is `C_old` precisely to avoid conflicts [C: D-009].
  - **Gap (new finding).** Apply requires `n == pending_count` and the recomputed Keccak chain to equal
    the stored P [C: `programs/pqcb/src/instructions/apply_pending_balance.rs:41-49`, also
    after Stage 0]. The deposit amount is also a public input taken from `pending_deposits`
    [C: l.63 at the Stage 0 commit].
  - Any transfer or deposit that lands during Apply's ~18-transaction upload therefore makes it fail.
    The user must re-prove (2.5 s in the browser [M]) and re-upload.
  - A busy merchant may never get an Apply through. Token-2022 CT does not have this problem: its
    apply needs no proof.
- *Theirs.* Disjoint notes can be spent in parallel, and receiving never invalidates a spend: proofs
  reference any of the last 500 slots' roots [C: spec §SPP Accounts, §Concurrency].
  - The cost is fragmentation, handled by merges (up to ~49 inputs per merge under the 4,096 B limit
    [C: spec §transact sizes]) or by a merge service [C].

**Write locks (checked against Agave).**
- Per-transaction limits: 1.4M CU and 256 KiB heap [C: `execution_budget.rs:26,35`, v4.5.1].
- Per block: 50M CU, and 20M CU per writable account. The 12M/30M base for 200 ms slots is scaled by
  100/60 under `raise_block_limits_to_100m`, which is active on both clusters [C/O: cited in
  `pq-elgamal-replacement.md` Revision, `runtime/src/slot_params.rs:94-118,175`].
- *Theirs.* Every transact writes its tree account(s) [C: spec §transact step 6].
  - Per-tree throughput is 20M ÷ (CU of the tree-writing tx). Today that is ~142 per block at ~140k
    CU [C/E, earlier report].
  - In a PQ end-state the verify steps can write only a session account, as ours do. Only the final
    tx locks the tree, so the tree cap depends on the append cost [K].
  - A Poseidon2-over-BabyBear append has no syscall (the existing Poseidon syscall is BN254 only
    [C: `solana-poseidon-5.0.1/src/lib.rs:97-108`, earlier report]), so its CU is [U].
  - Several trees scale it [C: up to 2 input trees per transact].
- *Ours.* No shared writable account in Transfer: Transfer does not write MintConfig [C: earlier
  report §2.3]. The only hotspot is a recipient receiving many transfers in one block.

**State growth.**
- *Ours.* One fixed account per (mint, owner), refundable on close. The pending chain never grows
  [C: implementation-design §On-chain state].
- *Theirs.* The nullifier tree grows by one leaf per spent note, forever. That is bounded by tree
  capacity (height 40), and new trees are created when one fills. Nullifier PDAs (11 B) exist until
  the forester inserts them, and their rent comes from the tree's fee balance [C: spec].
  - A PQ end-state without a forester (nullifier PDAs only, never closed) would leave
    (128 + 11) × 2,575 ≈ 358k lamports of rent locked per spent note [E: rent rate from
    `pq-elgamal-replacement.md` §6.4].

**UX.**

| | Ours | Theirs |
|---|---|---|
| Receive | Note lands in pending; Apply proof needed (18 txs, 2.5 s prove) every ≤8 notes [M] | Spendable once appended; nothing to do [C] |
| Spend after receiving | Apply, then Transfer (≥36 txs) [M] | One transact over the received note [C] |
| Merge | Not needed | Needed past the circuit's input count; merge service [C] |
| Pending cap | 8 [C: D-008] | None |

**Privacy scope.** Ours hides amounts and balances only, by design [C: SPEC non-goal]. Theirs hides
amounts and assets in the default ring with owners public [C], and offers anonymity in policy rings
[C]. **Their default product has the same privacy scope as ours.** The note pool's anonymity
capability matters only if anonymity becomes a requirement. It also changes the compliance posture
[C: research-paper §10].

### 3.3 Proof architecture

**Our end-state, measured where possible.**

| Stage | Transfer | Apply | Withdraw | Source |
|---|---|---|---|---|
| 128-bit fix: proof bytes | 63.5–64.9 KB | 65.8–68.1 KB | 54.7–56.0 KB | [M] pq128-prep |
| v1 txs (local validator e2e) | 18 | 18 | 15 | [M] |
| Max CU per tx | 1,202,221 | 1,214,726 | 1,175,109 | [M] |
| Browser prove (median, desktop) | 1,356 ms | 2,514 ms | 608 ms | [M] |
| Browser peak RSS above idle | ~440 MiB | ~440 MiB | — | [M] |
| Aggregated, N=64 | ~2–3 KB and ~0.15–0.3M CU per transfer | same order | same order | [E] `pq-elgamal-replacement.md` §1(d); Plonky3-recursion "hasn't been audited yet" [C: README] |

**Their direction: three ways to build "recursive STARKs" [K].**

| Variant | Who proves | Client cost | Trust | Per-transfer chain cost |
|---|---|---|---|---|
| (A) User proves its leaf; permissionless aggregator recursively folds | User device + aggregator | High: leaf includes Merkle inclusion (32 levels) + non-inclusion (40 levels) per input [C: tree heights] | Aggregator can delay, not forge or see witnesses | Same order as our (d), plus ≥1,088 B KEM ct per output if anonymous [E] |
| (B) Helius prover proves leaf and recursion | Helius GPU, in a TEE | Minimal | TEE sees the witness (as today [C: prover-server.md]); Nitro attestation is "ECDS 384" [C: AWS docs], so the confidentiality root is not PQ; liveness depends on Helius | Same as (A) |
| (C) Recursion per transfer, used only to compress | Either | — | — | No gain. A recursive verifier circuit is larger than our leaf AIRs, and our size proxy grows with trace (width 80 × 2^14 → 73.4 KB; 240 × 2^14 → 92.3 KB [M]). One recursive proof is ≥ one leaf proof |

**Client cost of a note-pool leaf [E, basis shown].**
- Our machine AIR runs one Poseidon2 permutation per 32-row block [C: D-005]. Transfer uses 512 rows,
  so ≤16 permutation blocks.
- A 2-in/2-out pool spend at their tree heights needs about 2 × (32 inclusion + ~41 non-inclusion
  + ~5 for UTXO hash and nullifier) + 2 × ~3 for outputs ≈ 160 permutations. That is ~10x, or a
  2^13-row trace (~16x rows).
- Using our proxy, proof size rises only ~1.2x (2^12 → 65.6 KB, 2^14 → 73.4 KB [M]).
- Prove time and memory scale roughly with rows. Our browser transfer, 1.36 s and ~440 MiB at 2^9
  rows, would become tens of seconds and several GiB [E]. That is near or over the 4 GiB limit of
  32-bit WASM.
- A different AIR layout (one permutation per row) would change these constants [U: build a pool
  leaf AIR and run the browser-prove script `pq128-browser-prove.mjs`, which is on an
  experimental branch, not merged].
- This is the real reason Helius proves server-side today. Their own alt-design note says client
  proving "is too slow" [C: `docs/alt-designs/client_proof_generation.md`, earlier report].

**Is a single-transaction PQ path possible?** Not in either design:
- A FRI proof at 128-bit conjectured security is ≥ ~54.7 KB even for a tiny AIR [M].
- A v1 transaction is 4,096 B [C: D-022]. SIMD-0742 (8,192 B) is Draft [C].
- No STARK-verify syscall or SIMD was found [U: earlier report].
- Recursion reduces the *amortised* cost, not the size of one proof.
- With aggregation the user sends no transaction of their own. The aggregator lands the batch, which
  is the closest a PQ design gets to a "1-tx UX" [E].

**Latency.**
- Direct path: our 18 txs land in seconds on a local validator (e2e 189.8 s for the whole multi-step
  flow [M]). Devnet latency [U]. Stage 0 has since run the flow on devnet (D-037), but
  this report does not quote its latency.
- Aggregated path: batch formation plus recursion time, unmeasured for both [U: aggregation phase 1].

**Batch settlement on Solana (new constraint).**
- v1 transactions may lock at most 64 accounts. `DEFAULT_TX_ACCOUNT_LOCKS = 64` [C:
  `accounts-db/src/account_locks.rs:14`]. Agave raises v1 to 96 under feature `28mfE1G1…`
  ("SIMD-0596") [C: `bank.rs:3881-3897`, `feature-set/src/lib.rs:1604-1606, 2751-2752`]. That feature
  account is not activated on mainnet or devnet [O: System-owned, 0 bytes].
- An aggregated batch in our model writes 2 accounts per transfer and ~236 B of public data per
  transfer (`c_old, c_new, cm, ct_aud, recipient, payload` [C: `transfer.rs:2`]). One verified batch
  therefore settles over several transactions, ~15 transfers each by bytes [E].
- A pool batch writes tree accounts only, so the account limit does not bind. Their bytes per
  transfer are larger, though, once ML-KEM ciphertexts are included [E].
- Net: still amortised in both; this is a design detail for our `SubmitBatch`, not a blocker.

### 3.4 Trust and decentralisation

| | Ours (end-state) | Theirs (end-state, by variant) [K] |
|---|---|---|
| Trusted setup | None [C] | None once Groth16 goes. The attester's stated purpose (setup trapdoor) disappears [C: spec §Proof Attestation] |
| Who sees witnesses | Nobody | (A) nobody; (B) Helius TEE |
| Liveness | Aggregator can delay; anyone can aggregate; direct path always open [E: roadmap] | (A) same, but batches serialise per tree root; (B) depends on Helius |
| Maintenance roles | None | Forester (`forester_authority`, permissioned today [C]) for nullifier batches; must become PQ and ideally permissionless [K] |
| Program authority | Falcon-512 smart account or immutable (design) [C: implementation-design] | Protocol and role authorities [C: spec §Authority Governance] |

### 3.5 Compliance, composability, upgrade path

**Auditor.**
- *Our idea.* The auditor key exchange is ML-KEM, once per epoch, checked by the auditor at channel
  open. Each transfer then carries a 48 B Poseidon2-cipher payload that the circuit *proves* encrypts
  the true amount [C: SPEC §Circuits, D-009, `transfer.rs:2` `ct_aud [48]`]. The cipher still needs
  external review [C: SPEC].
- *Theirs today.* `ring_transact` checks outputs decrypt under the ring auditor's X25519 key [C].
- *PQ end-state [K].* Either prove an ML-KEM encryption per output in-circuit (ML-KEM arithmetic is
  mod 3329, non-native to a 31-bit field; cost [U]) or adopt our channel trick. Under anonymity, a
  per-account auditor commitment would be a linkable tag unless it is kept inside a private leaf
  (more in-circuit work) [E].
- **Our idea is the cheaper and more portable one.**

**Composability.** Rings does single-tx CPI today [C: spec §Ring Program Interface]. Once proofs
stop fitting one tx, both designs need "verify in a session, then CPI to consume the verified
session" [K/E]. Our CPI support is [U] (needs a LiteSVM CPI test, as noted earlier). **Tie in the
end-state.**

**Token-2022 / SPL.** Both wrap SPL and Token-2022 mints behind a vault [C both].

**Upgrade path from Token-2022 CT.**
- Ours mirrors the 15 CT instructions and the per-(mint, owner) account, keeps pending/apply and a
  mint-level auditor [C: SPEC §Instructions]. It is the natural basis for a future CT v2 extension or
  wrapper.
- A note pool changes the wallet model: note selection, indexer sync, merges, tree roots.
- Moving balances is the same in both: withdraw from CT to public, then deposit.

### 3.6 Maturity, effort and risk

| | Ours | Helius direction [K for the PQ work] |
|---|---|---|
| Today | Devnet demo (attestation build); full on-chain STARK verifier on localnet; 128-bit fix code done on a branch [M]. *Since then: Stage 0 put the on-chain verifier on devnet (D-037).* | Groth16 product on mainnet with three audits and a ceremony [H/O] |
| To PQ end-state | 128-bit fix ~2.5–3.5 d [E: pq128-prep]; aggregation ~4–6 person-months to a mainnet candidate [E]; audits | New STARK circuits (inclusion, non-inclusion, conservation, policies); on-chain STARK verifier (we have one); tree commitment migration (§3.1); PQ forester batch proofs; PQ key derivation; per-output ML-KEM or channels; PQ auditor encryption; recursion. Target 2027-03-31 [H]. Effort [U] |
| Main risks | Recursion unaudited [C]; Apply liveness gap (§3.2); browser cost on low-end devices [U] | All of ours, plus tree migration and much larger client circuits, or TEE trust |

---

## 4. Verdict and hybrid options

**Best end-state for PQ confidential balances: ours.** It is better on:
- client cost;
- PQ bytes per transfer **[Corrected, see note 2: tie for amounts-only]**;
- state growth;
- shared-state sequencing;
- witness privacy;
- a provable auditor;
- the upgrade path from Token-2022 CT.

These are properties of the account model plus channels, not of implementation maturity.

**The Helius direction is better on:**
- concurrent spends per owner;
- the receive flow (no Apply, no cap);
- batch-settle account footprint;
- the anonymity option.

It is also far ahead on product maturity today.

**Recursion is a tie in idea.** The variant matters: a client-proved leaf plus a permissionless
aggregator plus a direct path is the right one for both.

**Hybrid options:**
1. **Our model plus note-like features (recommended).** This keeps the account model and borrows the
   three things notes do better:
   - Apply that survives incoming notes (pending slots);
   - parallel spends (lanes);
   - eventually, spending pending notes directly (combined circuit).

   It closes most of the UX gap at low cost, with no new trust and no Merkle paths.
2. **A note pool on our proof stack.** This is correct only if hiding parties becomes a requirement.
   Reuse our verifier, crypto and machine AIR. Accept per-output ML-KEM and Merkle-path circuits.
3. **What the Helius direction could borrow from us** (for any conversation with them; not a
   recommendation to engage):
   - signature-independent PQ key derivation;
   - KEM channels for the default ring;
   - the per-epoch auditor channel with an in-circuit symmetric cipher;
   - a measured streaming STARK verifier within 1.4M CU per transaction [M].

---

## 5. Recommendations with effort

| # | Recommendation | Effort [E] | Impact | SPEC / DECISIONS |
|---|---|---|---|---|
| R1 | Execute the 128-bit fix as prepared (`pq128-prep.md` item 4) | 2.5–3.5 d | Honest 128-bit conjectured; −1 tx per op [M] | New D-0xx (drafted; added with Stage 1) |
| R2 | **Pending slots.** Store up to 8 `cm` slots in the account (+256 B) alongside or instead of the hash chain. Apply consumes the first n ≤ `pending_count` slots and shifts the rest. Snapshot `pending_deposits` by passing the folded deposit amount and requiring it ≤ the stored value. **Circuit unchanged**: it already takes `cm_1..cm_8` and deposit limbs as public inputs [C: `apply_pending_balance.rs:56-63`] | 3–5 d (program, SDK, tests, re-measure) | Removes the Apply invalidation by concurrent transfers/deposits (§3.2) | **Deviation from D-008 and the SPEC ConfidentialAccount layout → new DECISIONS entry** |
| R3 | **Lanes.** ConfidentialAccount PDA (mint, owner, lane u8). Each lane has its own C and P. Wallet spends from lanes in parallel and can direct incoming to any lane. No circuit change | 3–5 d | Parallel spends per owner (borrowed from notes) | **Deviation (SPEC PDA seeds) → DECISIONS entry**. Optional for the demo |
| R4 | X-Wing combiner; "disclose one transfer" key export (from `helius-pq-comparison.md` §4) | 3–5 d + 1–2 d | Less custom crypto; selective disclosure | D-014 change / addition → DECISIONS entries |
| R5 | Aggregation phase 1 (measure). Design `SubmitBatch` to settle one verified batch over several txs (64-lock limit; ~15 transfers per settle tx by bytes [E]). Keep the direct path | 4–6 wk (then 4–6 person-months total) | Brings per-transfer cost to Token-2022 CT order [E] | New instruction → DECISIONS entry when built |
| R6 | Later: combined "spend with pending" circuit (fold pending notes into a Transfer) | 2–3 wk | Receive-then-pay goes from ≥36 to ~18 txs [E from M] | New circuit/instruction → DECISIONS entry |
| — | Not recommended: global tree, nullifiers, server/TEE proving, signature-derived keys | — | — | Would conflict with SPEC (client-only proving, key rule, account model) |

**Sequencing with the current work.**
- R1 first (after Stage 0, per the prep plan).
- R2 is the most valuable mainnet-direction change. It does not affect the current single-user demo,
  so it can follow R1.
- R3, R4 and R6 are optional for the PoC.
- R5 is the scaling track.

---

## 6. Measured / claimed / constructed / unverified

| Item | Label | Source |
|---|---|---|
| 128-bit config: 18/18/15 txs, max 1,253,066 CU per tx (LiteSVM), proofs 54.7–68.1 KB, browser 1.36/2.51/0.61 s, ~440 MiB | [M] | `pq128-prep.md` |
| Size proxy: 80 × 2^12 → 65.6 KB, 80 × 2^14 → 73.4 KB, 240 × 2^14 → 92.3 KB | [M] | `pq-elgamal-replacement.md` §5.3 |
| Apply invalidated by concurrent transfer/deposit | [C] | `programs/pqcb/src/instructions/apply_pending_balance.rs:41-49,63` (main) |
| Transfer data layout (~236 B public data plus payload) | [C] | `programs/pqcb/src/instructions/transfer.rs:2` |
| Rings tree heights 32/40, nullifier queue, PDAs, forester role, 500-slot roots | [C] | zolana `docs/spec.md` §SPP Accounts, §Instructions (`774de6e`) |
| Rings default ring: owners public; policy rings: anonymity | [C] | spec §Default Ring, §Operations |
| Rings seed from Ed25519 signature | [C] | spec §Derivation seed, §Solana wallet |
| Rings ciphertext `111 + 84·R` B, X25519 per tx | [C] | spec §AES Key derivation, §Sizes |
| Rings plan: ML-KEM-768 + AES-256 by 2026-12-31; recursive STARKs by end of Q1 2027 | [H] | helius.dev/docs/privacy/post-quantum (re-read 2026-12-18) |
| ML-KEM-768 ciphertext 1,088 B | [C] | FIPS 203 Table 3 (via `pq-elgamal-replacement.md` §5.2) |
| v1 account-lock limit 64; SIMD-0596 (96) not active | [C]/[O] | agave v4.5.1 `account_locks.rs:14`, `bank.rs:3881-3897`; RPC getAccountInfo `28mfE1G1…` |
| 50M block / 20M per account; 1.4M CU and 256 KiB per tx | [C]/[O] | agave v4.5.1 via `pq-elgamal-replacement.md` Revision |
| Nitro attestation signed with ECDSA-384 | [C] | docs.aws.amazon.com/enclaves/latest/user/verify-root.html |
| Plonky3-recursion unaudited; supports 2-to-1 aggregation | [C] | Plonky3-recursion README (`3a69ba6`) |
| Helius PQ end-state (variants A/B/C, tree migration, PQ forester, auditor) | [K] | Our construction (§1, §3) |
| Pool leaf ≈ 10x permutations, 2^13 rows, tens of seconds and GiB in the browser | [E] | D-005 machine layout + tree heights + measured scaling |
| Aggregated ~2–3 KB, 0.15–0.3M CU per transfer | [E] | `pq-elgamal-replacement.md` §1(d) |
| R2–R6 effort | [E] | Judgement from the code touched |
| Helius ML-KEM key derivation; STARK field and parameters; how they verify on Solana | [U] | Their spec once published |
| CU of an on-chain Poseidon2/BabyBear tree append | [U] | Benchmark in LiteSVM |
| Our CPI support | [U] | LiteSVM CPI test |
| Aggregation latency and real sizes | [U] | Aggregation phase 1 |
| Pool-leaf browser cost | [U] | Build the AIR and run `apps/web/scripts/pq128-browser-prove.mjs` (experimental branch, not merged) |

---

## 7. Sources

- **This repo:**
  - `SPEC.md` (§Summary, §Instructions, §Accounts, §Rules, §Circuits, §Client crypto);
  - `docs/design/implementation-design.md`, `docs/design/research-paper.md`;
  - `docs/DECISIONS.md` D-005, D-006, D-008, D-009, D-013, D-014, D-022;
  - `programs/pqcb/src/instructions/apply_pending_balance.rs`, `transfer.rs`;
  - the reports in this folder: [`pq-elgamal-replacement.md`](pq-elgamal-replacement.md),
    [`pq128-prep.md`](pq128-prep.md), [`helius-pq-comparison.md`](helius-pq-comparison.md),
    [`pq-verification-options.md`](pq-verification-options.md),
    [`proof-size-comparison.md`](proof-size-comparison.md).
- **Helius:**
  - https://www.helius.dev/docs/privacy/post-quantum;
  - https://github.com/helius-labs/zolana/blob/774de6e106b0b38bd8decdc22ebe7afcf2f1bd25/docs/spec.md
    (§Abstract, §Architecture, §Operations, §Concurrency & Balance Fragmentation, §Default Ring,
    §UTXO, §UTXO Hash, §Nullifier, §Derivation seed, §Solana wallet, §AES Key derivation, §Sizes,
    §SPP Proof, §SPP Accounts, §Instructions/`transact`).
- **Agave v4.5.1:**
  - `runtime/src/bank.rs:3881-3897`;
  - `feature-set/src/lib.rs:84,191,1604-1606,2751-2752`;
  - `accounts-db/src/account_locks.rs:14`;
  - earlier-cited `runtime/src/slot_params.rs`, `program-runtime/src/execution_budget.rs`.
- **Read-only RPC (2026-12-18):** `getAccountInfo 28mfE1G1NQXsPZCEFSUe2YdX35v3ZVSKvqZBKQfq7HFp` on
  api.mainnet-beta.solana.com (4.5.1) and api.devnet.solana.com (4.5.0).
- **Other official sources:**
  - AWS Nitro Enclaves, "Verifying the root of trust";
  - Plonky3-recursion README (github.com/Plonky3/Plonky3-recursion);
  - NIST FIPS 203.
- No blogs or news were used as evidence.

Nothing was cloned, built or run beyond small read-only fetches and two RPC reads.
