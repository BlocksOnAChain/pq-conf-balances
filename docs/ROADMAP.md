# pqcb roadmap

*Proposal · devnet demo · not audited · written 2026-12-18, status updated 2026-12-18*

This page keeps every stage pointed at the same goal. Read it before starting a stage, and check
against it before merging one. The research behind each item is in [`docs/research/`](research/README.md).

## Where the project stands

- **Stage 0 is done.** Every transfer, apply and withdraw proof is verified on-chain by our
  streaming Plonky3 verifier program, and the off-chain attestor is gone. The live demo at
  <https://pqcb-demo.vercel.app> runs this build on devnet (D-035, D-037).
- **Stage 1 is in progress** (128-bit parameter fix, quick win, compute cleanup, size-agnostic SDK,
  honest security wording). Until it lands, the deployed proof parameters rate about 98–101 bits
  *conjectured* and about 74 bits *proven* in Plonky3 0.8.0's own soundness calculator, not the
  128 bits that parts of the docs still state (see [`research/pq128-prep.md`](research/pq128-prep.md)).
- Nothing is audited. Everything runs on devnet or localnet only.

## The goal

**Confidential balances on Solana that are post-quantum on every layer, and good enough to take to
mainnet.** This demo is the proof of concept for that.

"Post-quantum on every layer" means:
- **Hidden amounts:** hash commitments. Nothing a quantum computer can open.
- **Proofs:** hash-based STARK proofs (Plonky3) at a real 128-bit security level.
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

### Stage 1: honest, leaner proofs (in progress, about 1–1.5 weeks)

| Item | Type | Evidence today |
|---|---|---|
| 128-bit fix: degree-5 extension field, blowup 128, 16 queries, grinding at three points | 🛡 | Built and tested on an experimental branch. Conjectured 128 bits on Plonky3's calculator, proven about 75 [measured, experimental branch] |
| Security test in CI that fails below 128 bits conjectured | 🛡 | Built on an experimental branch [measured] |
| Corrected security wording on the site and in the docs: conjectured against proven | 🛡 | Draft written |
| Quick win: final FRI polynomial 8 → 32, chunk size 3,866 B | ⚙ | Still 128 bits conjectured [measured, experimental branch] |
| Compute cleanup: remove the unused RNG and the runtime string formatting | ⚙ | 7–9% less CU [measured, experimental branch] |
| SDK works at any transaction size; chunks sized from real transactions | ⚙ | 8 KB transactions tested in LiteSVM [measured, experimental branch] |

**Target:** about **16 / 17 / 14–15** transactions (transfer / apply / withdraw) at 4 KB, down from
18 / 18 / 15 with the 128-bit fix alone [measured locally, experimental branch]. Ready for 8 KB
transactions on the day Solana activates them (9 / 10–11 / 8, measured in LiteSVM).
**Known cost:** browser proving is about 2–3× slower, with roughly 440 MB peak memory [measured,
desktop Chrome]. Phones are not measured yet.
**Done when:** devnet runs the new verifier, all suites pass, `bench/results.json` is updated, and
the site claims match the measured security.
Research: [`pq128-prep.md`](research/pq128-prep.md), [`tx-reduction.md`](research/tx-reduction.md).

### Stage 2: user experience and robustness, plus ideas from Helius (about 2–3 weeks)

| Item | Type | Note |
|---|---|---|
| Fix Apply: incoming payments during upload no longer block it (fixed pending slots) | ⚙ | Real bug: Apply requires `n == pending_count` and the recomputed chain to equal the stored P (`programs/pqcb/src/instructions/apply_pending_balance.rs:41-49`) |
| One-click transfers: one wallet approval for the whole upload | ⚙ | Matches the "one approval" experience we expect from Helius (our reading of their plan) |
| Lanes: several spends in flight per user | ⚙ | Closes the main UX gap against a note-based design |
| X-Wing standard key combiner, replacing our custom combiner | 🛡 | Less custom crypto. Check the IETF draft status first. From Helius |
| Stateless sender→recipient secret, derived from the user's root key | ⚙ | Wallet restore needs no saved state. From Helius |
| Reveal a single transfer to an auditor without revealing the others | ⚙ | Compliance feature |

**Done when:** all of the above run on devnet, and the demo flow still works end to end.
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

Stage 0 build record: `docs/DECISIONS.md` D-033 to D-037 and the "On-chain verification" sections
of [`PROGRESS.md`](../PROGRESS.md).
