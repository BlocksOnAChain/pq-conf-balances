# pqcb roadmap

*Written 2026-12-18, status updated 2026-12-21*

This page keeps every stage pointed at the same goal. Read it before starting a stage, and check
against it before merging one. The research behind each item is in [`docs/research/`](research/README.md).

## Where the project stands

- **Stage 0 is done.** Every transfer, apply and withdraw proof is verified on-chain by our
  streaming Plonky3 verifier program, and the off-chain attestor is gone. The live site at
  <https://pqcb-demo.vercel.app> runs this build on devnet (D-035, D-037).
- **Stage 1 is done.** The proof parameters now reach 128 bits *conjectured* (75 *proven*) in
  Plonky3 0.8.0's own soundness calculator, checked in CI; earlier parameters rated about 98–101
  conjectured and 74 proven. Fewer transactions, lower verifier compute and a size-agnostic SDK
  came with it. Devnet runs a new verifier next to the Stage 0 one (D-038 to D-041).
- **Stage 2 is done, except lanes.** Apply consumes exactly the pending entries its proof was
  made for; X-Wing replaces the custom KEM combiner; pair secrets derive from the seed;
  a single transfer can be disclosed with its note key; one wallet approval covers a proof upload
  (D-043). Lanes stay a future item.
- Everything runs on devnet or localnet. No third-party audit has been done.

## The goal

**Confidential balances on Solana that are post-quantum on every layer, and good enough to take to
mainnet.** The devnet deployment is the working base for that.

"Post-quantum on every layer" means:
- **Hidden amounts:** hash commitments. Nothing a quantum computer can open.
- **Proofs:** hash-based STARK proofs (Plonky3); today at 128 bits conjectured and 75 bits proven in Plonky3 0.8.0's own soundness calculator (D-038).
- **Encryption:** ML-KEM, combined with X25519.
- **Spending rights:** proved inside the proof, not by an elliptic-curve signature.
- **Proof checking:** done on-chain by our own program. There is no trusted checker.

## Rules every stage must follow

1. **Stay post-quantum.** Nothing elliptic-curve in the trust path: no Groth16 wrapper, no
   ECDSA- or Ed25519-signed shortcuts.
2. **No trusted party as the root of trust.** No trusted setup, no attestor, no server or enclave
   that proves for users.
3. **Proving happens on the user's device.** No secret data leaves it.
4. **Devnet works at every point.** Each stage ships side by side with the old version (a new
   program or verifier ID and a new token), then the site switches over. Rollback means switching
   back.
5. **Measure before claiming.** Every number shown comes from `bench/results.json`. Estimates are
   labelled as estimates.
6. **Record every deviation from the spec as it happens.** Add a short `docs/DECISIONS.md` entry per
   change. The full docs and site rewrite happens at the end.
7. **Group proof-format changes into one stage,** so users start with fresh balances as few times as
   possible.
8. **The current work comes first.** A new idea that isn't on this page goes into the parking lot
   below, not into the current stage.

## How each item is labelled

- 🛡 **PQ / security:** makes the design stronger, more post-quantum, or makes our security claim
  true.
- ⚙ **Improvement:** cost, speed, transaction count, user experience or features. Security stays the
  same.
- ⚠ **Needs care:** an improvement that touches security-critical code. It needs extra review, and
  possibly a cryptographer's sign-off or an audit.

"Measured" below means measured in this repository. Items marked *experimental branch* were
measured on a branch that is not merged; the stage that adopts them re-measures on main and
writes the numbers to `bench/results.json`.

## Stages

### Stage 0: on-chain proof checking on devnet (done)

| Item | Type | Status |
|---|---|---|
| Verify every proof on-chain with the streaming verifier, and remove the off-chain attestor | 🛡 | **Done.** Deployed blue/green on devnet: pqcb `Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu`, verifier `H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd`. The old attestation build `FxX2sBqu9eLBDYsRm2233GMvNn8ctGxbTfM4xB4r6nSd` stays deployed for rollback (D-037) |

**Why it matters:** this removes the last trusted party. It is the biggest post-quantum step so far.
**Result:** devnet e2e with v1 transactions: apply 19, transfer 21 (including 3 channel-open
transactions), apply 20, withdraw 16; all five attacks rejected (`e2e_devnet_v1`,
`attacks_devnet_v1` in `bench/results.json`; D-037).

### Stage 1: honest, leaner proofs (done)

| Item | Type | Status |
|---|---|---|
| 128-bit fix: degree-5 extension field, blowup 128, 16 queries, grinding at four points (queries 20 bits; batch combination, FRI commit and out-of-domain 8 bits each) | 🛡 | **Done.** 128 bits conjectured, 75 proven, per Plonky3 0.8.0's calculator, for all three circuits (D-038) |
| Security test in CI that fails below 128 bits conjectured | 🛡 | **Done.** `circuits/tests/security.rs` |
| Corrected security wording on the site and in the docs: conjectured against proven | 🛡 | **Done.** Proof system, known limitations, README, design doc |
| Quick win: final FRI polynomial 8 → 32; chunk size from real transactions (3,866 B per verify chunk at 4 KB) | ⚙ | **Done** (D-039, D-040) |
| Compute cleanup C1: no RNG in the verifier, transcript pattern hash without string formatting | ⚙ | **Done.** Differential tests: 5,358 native and 186 SBF cases, 0 mismatches (D-039) |
| SDK works at any transaction size: size read from feature gates, chunks sized from real transactions, verifier costs generated from the Rust constants | ⚙ | **Done.** 8 KB tested in LiteSVM (D-040) |
| Fold the state change into the last verify transaction, always when it fits (apply too) | ⚙ | **Done** (D-040) |

**Result on devnet, Stage 1 build** (v1, new verifier `3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp`, pqcb
unchanged): apply 17, transfer 20 (including 3 channel-open transactions), apply 17, withdraw 15;
was 19 / 21 / 20 / 16. All five attacks rejected (`e2e_devnet_v1`, `attacks_devnet_v1`; D-041).
LiteSVM at 4 KB: 16–17 / 17 / 14–15; at 8 KB: 9 / 10–11 / 8 (D-039).
**Known cost:** slower browser proving. Median of 5 runs, headless desktop Chrome, same machine:
transfer 1.4 s, apply 2.6 s, withdraw 0.7 s, against 0.4 / 0.9 / 0.5 s for Stage 0; Chrome's memory
rises by about 450 MB while proving, against about 130 MB (`browser_prove_bench` in
`bench/results.json`). Phones are not measured.
Research: [`pq128-prep.md`](research/pq128-prep.md), [`tx-reduction.md`](research/tx-reduction.md),
[`tx-size-12kb.md`](research/tx-size-12kb.md).

### Stage 2: user experience and robustness, plus ideas from Helius (done, except lanes)

| Item | Type | Status |
|---|---|---|
| Fix Apply: incoming payments during upload no longer block it (fixed pending slots) | ⚙ | **Done** (Stage 2a, D-042). The account stores pending note commitments in 8 slots; Apply proves the oldest n and a deposit amount, and later arrivals stay pending. Circuit and verifier unchanged. Account layout v2 leaves room for lanes. Devnet: new pqcb `ASzhSQu8Uj2y4jNh8Y1CWWxP4SCeE7U6mYN42QgyAtjv` with verifier `3EML…`; the mid-upload race test passes there (`race_devnet_v1`) |
| One-click transfers: one wallet approval for the whole upload | ⚙ | **Done, backend** (Stage 2c, D-048). SDK `oneClick: { wallet }` on apply, transfer and withdraw: one wallet-standard `signTransaction` request funds a per-operation in-memory session key with the exact budget (plus OpenChannel on a first transfer to a new recipient); the session key pays every upload transaction and sweeps every lamport back. Measured on devnet: 1 wallet request per operation, every session key swept to 0, fees 85,000–105,000 lamports per operation (`oneclick_devnet_v1`). Abandoned-page rent: **recoverable** (Stage 2c.1, D-050): verify sessions and proof buffers record the funding wallet as refund address, which may only close them; `recoverAbandoned` / `pqcb recover` take the rent back in one wallet request. Devnet: an abandoned operation's net loss fell from the whole budget (172,924,925 lamports down before recovery) to 479,600 lamports (`oneclick_devnet_v1.abandoned`). New verifier and pqcb program IDs (blue/green) |
| Lanes: several spends in flight per user | ⚙ | Closes the main UX gap against a note-based design. Account layout v2 already fits it (D-042): one account per (mint, owner, lane), lane 0 keeps today's address |
| X-Wing standard key combiner, replacing our custom combiner | 🛡 | **Done, backend** (Stage 2b, D-044). draft-connolly-cfrg-xwing-kem-11 (an individual draft) via RustCrypto `x-wing` 0.1.1, unaudited; audit or audited implementation before mainnet. Channel payload 1,169 B, still 3 channel-open transactions on devnet (`e2e_devnet_v1`) |
| Stateless sender→recipient secret, derived from the user's root key | ⚙ | **Done, backend** (Stage 2b, D-045). A wallet restored from the seed reuses its channels (devnet: second transfer, 0 channel transactions, `restore_devnet_v1`). The balance opening still has to be backed up |
| Reveal a single transfer to an auditor without revealing the others | ⚙ | **Done, backend** (Stage 2b, D-046). SDK `exportDisclosure` / `verifyDisclosure`, CLI `disclose` / `verify-disclosure`; no circuit or program change |
| Show all of the above in the demo, step by step | ⚙ | **Next.** Separate stage: frontend only, on the 2b and 2c SDK (wallet connect, one-click) |

**Done when:** all of the above except lanes run on devnet, and the site's flow still works end to end.
Research: [`pq-design-comparison.md`](research/pq-design-comparison.md) §5,
[`single-tx-pq-transfer.md`](research/single-tx-pq-transfer.md) §6.

### Stage 3: smaller proofs (about 4–6 weeks)

| Item | Type | Note |
|---|---|---|
| Rewrite our Poseidon2 constraints to degree 4 or less (half the quotient chunks) | ⚙ | Our own circuit code, within the spec |
| Faster proof decoding (zero-copy parsing) | ⚙ | Fewer transactions once 8 KB is live |
| One salt per Merkle leaf; commit the randomising polynomial in the trace tree | ⚠ | Needs a modified Plonky3. Cryptographer sign-off required |

**Target:** about **13 / 13 / 11** transactions at 4 KB, about **6–8** at 8 KB [estimated].
Research: [`tx-reduction.md`](research/tx-reduction.md) (its "Stage 2").

### Stage 4: aggregation (start with 4–6 weeks of measuring)

| Item | Type | Note |
|---|---|---|
| Combine many users' proofs into one recursive proof that anyone can build; keep the direct path | ⚠ | The only route to near today's cost. New security-critical code, so it needs an audit before mainnet |

**Target:** under 1 transaction and about 2–3 KB per transfer at 64 per batch [estimated].
**First milestone:** measured size, time and CU.
Research: [`pq-elgamal-replacement.md`](research/pq-elgamal-replacement.md) §1(d).

## Optional security upgrade (decide later)

| Item | Type | Note |
|---|---|---|
| Proven 128 bits (degree-8 extension field) instead of conjectured | 🛡 | About 141 KB per proof [measured size, experimental branch] and about 38 transactions [estimated]. Needs a change to the verifier session layout |

## Not doing (and why)

| Idea | Reason |
|---|---|
| Groth16 wrapper for single-transaction transfers | Not post-quantum |
| Proving on servers or in enclaves | The server sees users' secrets. The spec forbids it |
| Attester fast path, even one with a post-quantum signature | Trust-based. Could only ever be an optional, clearly labelled extra |
| Shared note tree and nullifiers (Helius's model) | Adds global shared state and heavier proofs. Only relevant if hiding senders and recipients becomes a goal |
| Keys derived from an Ed25519 signature | The spec forbids it. Keep the rule; correct the stated reason in the docs (see [`single-tx-pq-transfer.md`](research/single-tx-pq-transfer.md) R5) |

## Parking lot

- Phone proving time (measure before deciding whether Stage 3 has to come sooner).
- Single-transaction calls from other programs, by consuming an already-verified session.
- Combined "receive and pay" proof (about 36 → about 18 transactions for an active user, estimated).
- Init transaction also runs verification units. It carries a full chunk of proof but runs no unit
  today; about 1 transaction less per operation, estimated. Helps at every transaction size
  ([`tx-size-12kb.md`](research/tx-size-12kb.md)).
- Re-plan the tail units (F→P chain) to remove crank transactions. About 1 transaction less per
  operation, estimated. Helps at every transaction size ([`tx-size-12kb.md`](research/tx-size-12kb.md)).

## Deviations to write up

Each one gets a short `DECISIONS.md` entry at the time it happens:
128-bit parameters and the security wording · quick win and compute cleanup · size-agnostic SDK ·
Apply pending slots · lanes · one-click / relayer · X-Wing · stateless pair secret · selective
disclosure · Stage 3 Plonky3 changes · aggregation instruction · corrected reason for the Ed25519
rule.

## Sources

In [`docs/research/`](research/README.md):
- [`pq128-prep.md`](research/pq128-prep.md)
- [`tx-reduction.md`](research/tx-reduction.md) (including its revision section)
- [`pq-design-comparison.md`](research/pq-design-comparison.md)
- [`single-tx-pq-transfer.md`](research/single-tx-pq-transfer.md)
- [`pq-elgamal-replacement.md`](research/pq-elgamal-replacement.md)
- [`tx-size-12kb.md`](research/tx-size-12kb.md) (what-if: 12 KB transactions)

Stage 0 build record: `docs/DECISIONS.md` D-033 to D-037 and the "On-chain verification" sections
of [`PROGRESS.md`](../PROGRESS.md).
