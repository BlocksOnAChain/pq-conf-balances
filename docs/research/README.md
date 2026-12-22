# Research reports

These reports are the research behind the [roadmap](../ROADMAP.md). They were written between
2026-12-17 and 2026-12-18, before or during Stage 0, and moved into the repository afterwards with
local paths and process notes removed. Each keeps its evidence labels and sources.

**Evidence labels.** [M] measured in this repository · [M-x] measured on another branch ·
[C] read in code or an official spec or doc (file and line, or URL) · [O] read from chain
(read-only RPC) · [H] a Helius official statement, not confirmed by code · [K] our construction of
Helius's direction, **not** a Helius claim · [E] estimate (basis shown) · [U] unverified (the
settling check is named).

**Experimental branches.** Several reports measured code on branches that are not merged and are
not on GitHub. They say "experimental branch, not merged" where they cite one. Numbers from those
branches are research measurements: a stage that adopts the code re-measures it on main and writes
the result to `bench/results.json`, which is the only source for numbers on the site and in the docs.

**Helius.** Every statement about Helius's future post-quantum design is our reading of their
public plan, docs and code at the cited commits. Helius has not published a PQ design.

## Start here

| Report | Question it answers | Status |
|---|---|---|
| [`pq-conf-balances-onepager.md`](pq-conf-balances-onepager.md) | In plain language: what is our post-quantum design, how does it differ from Helius's announced direction, and can a PQ transfer fit in one transaction? | Current summary |
| [`proof-security-and-aggregation.md`](proof-security-and-aggregation.md) | For readers with no context: what is our proof security level, how many transactions each operation takes, what proven 128-bit security would change, and what aggregation would solve? | Current summary |
| [`aggregation-proven128-path.md`](aggregation-proven128-path.md) | What would aggregation plus proven 128-bit security take, what do Plonky3 and Solana need, and can a transfer ever be one transaction? | Current summary |
| [`pq-design-comparison.md`](pq-design-comparison.md) | Which end-state design is better for PQ confidential balances on Solana: our per-account model, or a note pool with nullifiers and recursive STARKs? | Current. Its top-of-file corrections override the body; contradicted passages are marked |
| [`single-tx-pq-transfer.md`](single-tx-pq-transfer.md) | Can a post-quantum, proof-verified confidential transfer fit in one Solana transaction, today or with announced changes? Which routes give "one click"? | Current. Source of the corrections in the two comparison reports |

## Security and proof parameters

| Report | Question it answers | Status |
|---|---|---|
| [`pq128-prep.md`](pq128-prep.md) | What security do our proof parameters really give (about 98–101 bits conjectured, 74 proven), and what does a true 128-bit conjectured configuration cost on-chain and in the browser? | Current. The fix is being built in ROADMAP Stage 1 |
| [`proof-size-comparison.md`](proof-size-comparison.md) | How big is our STARK proof against Token-2022 Confidential Transfer proofs and signatures, and where do the bytes go? | Snapshot from before Stage 0 (attestor-era transaction counts) |
| [`p1-p2-plonky3.md`](p1-p2-plonky3.md) | How much would one salt per Merkle leaf (P1) and committing R with the trace (P2) shrink our proofs, is one salt per leaf safe, and what salt size should we use? Compared with Token-2022 confidential transfers | Current (2026-12-22). P1 and P2 need upstream Plonky3 changes; none is proposed |

## Cost and transaction count

| Report | Question it answers | Status |
|---|---|---|
| [`tx-reduction.md`](tx-reduction.md) | What sets the number of transactions per operation, and which levers reduce it at 4 KB and 8 KB transaction sizes? | Current. Its revision section (R1–R5) overrides its first version. Its stage names differ from the roadmap's (explained at its top) |
| [`tx-size-12kb.md`](tx-size-12kb.md) | What would 12 KB transactions (against today's 4 KB) change for transaction count, compute, proven-128 security and aggregation, and what would we need to build? | Current. A what-if: no Solana proposal goes above 8 KB. Written for readers without project context |
| [`pq-verification-options.md`](pq-verification-options.md) | How can every proof be verified on-chain within Solana's per-transaction limits? | Historical. It chose the streaming verifier, which Stage 0 shipped (D-034, D-035, D-037) |

## Alternatives and competitors

| Report | Question it answers | Status |
|---|---|---|
| [`pq-elgamal-replacement.md`](pq-elgamal-replacement.md) | What should replace ElGamal to make Solana confidential balances post-quantum? Hash-based STARKs, lattice schemes, staged designs and aggregation compared | Current. Its revision section overrides its first pass |
| [`helius-pq-comparison.md`](helius-pq-comparison.md) | First comparison with Helius Solana Privacy Rings, today and after their announced PQ roadmap | **Partly superseded** by `pq-design-comparison.md` and `single-tx-pq-transfer.md`. Its key-derivation argument is wrong; see the note at its top |
| [`ml-dsa-44.md`](ml-dsa-44.md) | Where does a post-quantum signature (ML-DSA-44) fit in pqcb, which parts are still Ed25519, and what can Solana verify today? | Current (2026-12-22) |
| [`pq-alternatives-2026-12.md`](pq-alternatives-2026-12.md) | Are there better post-quantum, zero-knowledge proof systems than Plonky3 FRI for pqcb (WHIR, STIR, Binius, Stwo, lattices, batch proofs)? | Current (2026-12-22). Zero-knowledge WHIR measured and ruled out |
| [`stark-in-snark-and-migration.md`](stark-in-snark-and-migration.md) | Can a pqcb STARK be wrapped in a SNARK so a transfer verifies in one transaction, and how would users migrate from Token-2022 confidential transfers? | Current (2026-12-22). A SNARK wrap is not post-quantum; migration needs a new program and reveals the amount once. Its two pqcb findings are on the [roadmap](../ROADMAP.md#before-mainnet-not-scheduled) |

## Conclusions so far

1. **Keep the architecture.** Per-account hash commitments, a client-built STARK verified on-chain,
   and hybrid ML-KEM + X25519 channels are the best available replacement for ElGamal. Lattice
   schemes are not smaller in an account model and are less mature (`pq-elgamal-replacement.md`).
2. **Our security claim must be fixed.** Plonky3's calculator rates the deployed parameters at about
   98–101 bits conjectured and 74 proven. A degree-5 extension field with blowup 128 and 16 queries
   gives 128 conjectured and 75 proven, at similar proof size, with 2–3× slower browser proving
   (`pq128-prep.md`, experimental branch).
3. **No fully PQ, proof-verified transfer fits in one transaction,** today or with any announced
   Solana change: proofs are tens of KB against 4 KB (8 KB proposed), and verification needs several
   million CU against 1.4M per transaction. One transaction is possible only with a trusted attester
   or a non-PQ wrapper. "One click" is possible with a relayer or a single batch approval, and
   aggregation can bring the per-user cost near today's (`single-tx-pq-transfer.md`).
4. **The transaction count is set by proof bytes, not compute,** at 4 KB. Measured levers reach about
   16 / 17 / 14–15 transactions; proof-format changes are estimated to reach about 13 / 13 / 11; 8 KB
   transactions and aggregation go further (`tx-reduction.md`). Stage 3b's own-code changes
   measured 13–14 / 14–15 / 11–12 on LiteSVM (`bench/results.json` `stage3b."3b.5"`).
5. **Against a note-pool design** (Helius's direction, our reading), ours is better on client cost,
   shared-state sequencing, witness privacy, auditor design and the Token-2022 upgrade path; the note
   pool is better on parallel spends, receiving without Apply and optional anonymity. PQ ciphertext
   bytes and key derivation are a tie for amounts-only privacy (`pq-design-comparison.md`, as
   corrected).
6. **A real Apply liveness bug:** any transfer or deposit that lands while an Apply proof is
   uploading invalidates it (`pq-design-comparison.md` §3.2). Fix planned in ROADMAP Stage 2.

## Known inconsistencies between reports

- **Per-writable-account CU limit per block.** `pq-design-comparison.md` and
  `pq-elgamal-replacement.md` cite 20M (Agave `runtime/src/slot_params.rs`, scaled by 100/60);
  `tx-reduction.md` cites 24M (`cost-model/src/block_cost_limits.rs:33`); `pq-verification-options.md`
  quotes a secondary reading of 40M. Not reconciled here. None of the conclusions depends on the
  exact value (one operation writes about 6.5–7M CU to its session account). Check: read both files
  at the Agave version running on the target cluster.
- **"Earlier report" / "prior report"** in `pq-design-comparison.md` and `single-tx-pq-transfer.md`
  means `helius-pq-comparison.md` or `pq-elgamal-replacement.md`.

## Not included

- The Stage 0 build reports (streaming-verifier prototype and on-chain verification in the flow):
  their results are recorded in `docs/DECISIONS.md` D-034 to D-037 and in `PROGRESS.md`.
- The draft of the corrected security wording: Stage 1 applies it directly to the docs.
