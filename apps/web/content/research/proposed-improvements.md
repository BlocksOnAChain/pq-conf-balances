# Proposed improvements, not yet tested

> [!NOTE]
> **Verdict.** These improvements are expected to help but are not in the devnet demo: each needs a Solana protocol change, a circuit or proof-format change, an upstream release, or tooling work. Each entry gives the source, the expected effect, why it is not built and what would test it. Design A and Design B are the unpublished designs compared on [Other designs considered](./other-designs.md).

| Item | Source | Blocked on | Expected effect |
| --- | --- | --- | --- |
| Native `sol_stark_verify` syscall | Design A | Solana (no SIMD) | ~4M CU per proof becomes one native call; 0–1 fewer transactions |
| 12 KB transactions | Designs A, B | Solana (no active proposal) | 11–12 / 12 / 9–10 → 4 / 5 / 4 verifier transactions (LiteSVM) |
| Minimum transfer proved in-circuit | Designs A, B | Circuit change | Makes zero-value inbox spam cost real tokens |
| Split PQ admin authorities, upgrade timelock, per-account window, extension allowlist | Designs A, B | Program work; a PQ signer for admins | Closes classical-authority and hostile-mint gaps |
| Proof-authorised configure and auditor channel | Design B | Circuit or flow change | Removes the last Ed25519-authorised account changes |
| Reclaim of skipped notes | Designs A, B | Circuit change | Refund instead of burn |
| KoalaBear port | Research | Circuit rework, format break | Possibly fewer columns and quotient chunks; net size unknown |
| STIR / WHIR | Design A | Upstream zero-knowledge support | Unknown; hiding WHIR measured larger |
| Audited recursive aggregation | Research | Upstream Plonky3-recursion, audit | ~1.2 transactions per transfer at batch 64 (estimate) |
| Requirement IDs and generated constants | Design B | Tooling | Removes a class of cross-component mismatches |

## Native `sol_stark_verify` syscall

- **What.** A syscall `sol_stark_verify(vk_hash, public_inputs, proof)` in Agave and Firedancer that reads the circuit's constraints as data from an immutable verifying-key account.
- **Expected effect.** Projection: 11–12 / 12 / 9–10 transactions at 4 KB (unchanged, since bytes bind) and 4 / 4 / 3 at 12 KB, against 4 / 5 / 4 with 12 KB alone. The real gain is compute: verification costs 3.33–4.74M CU per proof today. It also removes the streaming verifier's per-unit CU bounds and the Plonky3 patches the SBF build needs ([The end state: a native verifier on Solana](./native-verifier.md)).
- **Why not built.** A validator change; a program cannot add a syscall, and no SIMD exists.
- **What would test it.** A SIMD with a reference implementation; a LiteSVM run with a mock native verifier over a fully uploaded proof (counts at 4, 8 and 12 KB); a native benchmark of `p3_uni_stark::verify` on pqcb proofs to price the syscall.

## 12 KB transactions

- **What.** Transactions of 12,288 B with the 1.4M CU cap unchanged.
- **Expected effect.** Measured on LiteSVM: the verifier upload takes 4 / 5 / 4 transactions instead of 11–12 / 12 / 9–10, and 5 / 6 / 4 with the unmodified Plonky3 proof format. One-click fees would be about 35,000–40,000 lamports per transfer instead of 75,000 (projection).
- **Why not built.** Not active on any cluster: the proposal ([PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784)) was closed unmerged and continues as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787). The SDK reads the size from feature accounts, so a new limit needs one table entry once a feature gate exists.
- **What would test it.** One devnet one-click round after the gate activates, compared with the LiteSVM counts.

## Minimum transfer proved in-circuit

- **What.** The transfer circuit proves v ≥ `min_transfer` (a public input from the mint configuration) whenever a note is sent.
- **Expected effect.** Eight zero-value transfers can fill a recipient's eight pending slots until the recipient applies them. A floor makes that cost 8 × `min_transfer`. It complements the owner-set inbox policy, which the program enforces.
- **Why not built.** A circuit change: a new verifying key and a proof-format break for users.
- **What would test it.** A negative circuit test (v < `min_transfer` rejected), the security calculator unchanged at 128 / 75 bits, and the proof-size and verifier-CU deltas.

## Split PQ admin authorities, upgrade timelock, per-account window, extension allowlist

- **What.** Separate post-quantum authorities for pause, freeze, caps, auditor rotation and circuit upgrade; circuit and verifier upgrades behind a 7-day timelock; a per-account withdrawal window next to the pool window; an allowlist of underlying-mint extensions (no transfer fee, permanent delegate or transfer hook).
- **Expected effect.** Closes the classical-authority gap and the hostile-mint cases; a per-account window stops one holder from exhausting the pool window for everyone.
- **Why not built.** The timelock, window and allowlist are program work. A post-quantum admin needs a PQ signer, and Solana has none ([SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md) typed signers: Idea). The alternatives are a STARK proof of admin-key knowledge per action or a PQ smart account.
- **What would test it.** LiteSVM tests: an upgrade before the timelock fails, a withdrawal over the account window fails, and mint initialisation rejects hook, fee and permanent-delegate mints.

## Proof-authorised configure and auditor channel

- **What.** `ConfigureAccount`, `OpenAuditorChannel` and `SetInboxPolicy` are authorised by the owner's Ed25519 signature. Authorising them by proof would leave no account change resting on Ed25519.
- **Expected effect.** A broken Ed25519 key could delay an account, never alter its setup.
- **Why not built.** A standalone authorisation proof is a full STARK upload, about a withdraw's 9–10 transactions (estimate). Folding the change into the next spend's context avoids that but delays when it takes effect; that design is not worked out.
- **What would test it.** Attack-lab cases: a configure or auditor-channel write signed only by a stolen Ed25519 key is rejected.

## Reclaim of skipped notes

- **What.** A recipient may skip a note it cannot open; today its value is burned. A skip record would let the sender reclaim the amount by proving the note's opening.
- **Expected effect.** A malformed or unreadable note becomes a refund, not a loss.
- **Why not built.** A new account and a claim path in the transfer circuit: a wider trace and a larger proof, size unmeasured.
- **What would test it.** A branch with the claim path; proof size, the security calculator, and an end-to-end skip-then-reclaim run.

## KoalaBear port

- **What.** Move the field from BabyBear to KoalaBear (p = 2³¹ − 2²⁴ + 1), keeping a degree-5 extension.
- **Expected effect.** KoalaBear's Poseidon2 S-box is x³ against BabyBear's x⁷ ([Plonky3 v0.8.0](https://github.com/Plonky3/Plonky3/tree/v0.8.0/koala-bear)): constraint degree 3 without the 16 auxiliary columns pqcb uses today, and probably 4 quotient chunks instead of 8 (estimate). Against that, partial rounds rise from 13 to 20, which may cross a power-of-two row count. Plonky3-recursion supports KoalaBear at degree 5, which helps aggregation. Net effect on proof size: unknown.
- **Why not built.** A full circuit rework, a new prover, verifier and verifying keys, and a format break.
- **What would test it.** Port the circuits on a branch; check 128 bits conjectured in the calculator; measure proof bytes, browser prove time and verifier CU per operation.

## STIR / WHIR

- **What.** Replace FRI with STIR or WHIR as the low-degree test.
- **Expected effect.** STIR's argument is 1.25–2.46× smaller than FRI in its paper ([ePrint 2024/390](https://eprint.iacr.org/2024/390)), but Plonky3 0.8.0's STIR has no zero-knowledge mode. Plonky3 0.8.0's hiding WHIR, measured at pqcb's sizes, gave 105–135 KB for the commitment alone, about twice today's whole proof.
- **Why not built.** No zero-knowledge, audited STIR or WHIR in this stack is smaller than today's FRI proof.
- **What would test it.** Re-measure when a Plonky3 release cuts the hiding overhead: proof bytes at 128 bits conjectured on the pqcb circuits, then SBF verifier CU.

## Audited recursive aggregation

- **What.** An aggregator recursively combines many users' finished proofs; Solana verifies one proof per batch; the direct path stays.
- **Expected effect.** One ~283 KB proof per batch; at a batch of 64 and proven 128 bits, about 1.2 transactions per transfer at 4 KB (estimate). Also the route to proven 128 bits at an acceptable cost ([Combining many proofs into one (aggregation)](./aggregation.md)).
- **Why not built.** Upstream Plonky3-recursion lacks zero-knowledge inner proofs on BabyBear degree 5, the extra grinding proven 128 needs, a wider internal hash, a combined-proof security calculator, a final release and an audit. It also expects upstream's proof format, so the demo's two format changes would have to be upstreamed or dropped.
- **What would test it.** An off-chain batch of real pqcb proofs, then on-chain verification of the combined proof on LiteSVM.

## Requirement IDs and generated constants

- **What.** Requirement IDs referenced by tests, and public-input order, hash-domain tags, error codes and budgets generated from one source, with CI that regenerates and diffs them.
- **Expected effect.** Removes mismatches of public-input order and domains between program, circuits and SDK; makes an audit traceable from requirement to test.
- **Why not built.** Tooling across circuits, programs and SDK with no behaviour change.
- **What would test it.** CI fails when generated code drifts or a requirement has no covering test.

## Resources

- G. Arnon, A. Chiesa, G. Fenzi, E. Yogev. *STIR: Reed–Solomon Proximity Testing with Fewer Queries.* 2024. [ePrint 2024/390](https://eprint.iacr.org/2024/390).
- Solana SIMDs: [0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md), [PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784), [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787).
- Plonky3 v0.8.0: [repository](https://github.com/Plonky3/Plonky3/tree/v0.8.0), [`koala-bear`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/koala-bear); [Plonky3-recursion](https://github.com/Plonky3/Plonky3-recursion).
