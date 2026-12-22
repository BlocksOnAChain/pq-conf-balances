# Aggregation with proven 128-bit security: the ideal end state and how to get there

*Proposal · devnet demo · not audited · 2026-12-21. Numbers are marked **(measured)** or **(estimate)**.*

## 1. The ideal end state

Each user still creates a proof on their own device. An **aggregator** (a server anyone can run) combines 16–64 users' finished proofs into one proof, and Solana checks only that one. Every layer has **128 bits of proven security**: the figure that relies only on proven maths, not on an unproven assumption.

**What the user sees:** they sign no Solana transaction per transfer. They hand their proof to an aggregator and wait for the batch to land. If no aggregator responds, the app falls back to today's direct path.

| Per transfer | Today (direct, 4 KB) | Batch of 16, 4 KB | Batch of 16, 12 KB | Batch of 64, 4 KB | Batch of 64, 12 KB |
|---|---|---|---|---|---|
| Transactions | 17 (measured) | ~4.7 | ~1.7 | **~1.2** | **~0.45** |
| Transfers per block | ~7 | ~24 | ~24 | **~94** | **~94** |
| Wait, at 1 transfer per second | seconds | ~25–40 s | ~25–35 s | ~1.5 min | ~1.5 min |

All batch figures are estimates.\* Bigger transactions cut the transaction count. They do not raise transfers per block, because that limit is compute (Solana's unit of work), not size.

## 2. Can a transfer ever be one transaction?

**Not when each user's proof is checked on its own (the direct path), at any transaction size.** Two limits block it:
- **Compute:** checking one proof costs about 6.5M compute units (measured). One transaction may use at most 1.4M, so a check needs at least 5 transactions.
- **Size:** a proof is 55–64 KB (measured). The largest transaction size anyone has proposed is 12 KB.

| Transactions per transfer, and transfers per block | 4 KB (live) | 12 KB (proposed) |
|---|---|---|
| Today: 128 conjectured, 75 proven | 17 (measured); ~7 | 7–8 (measured, local test); ~7 |
| Direct path at proven 128 | ~29–31; 3–4 | ~10–11; 3–4 |
| Aggregation, batch of 64, proven 128 | ~1.2; ~94 | ~0.45; ~94 |

All entries are estimates unless marked.

**Two "what if Solana changed" cases. They apply to the direct path only, not to aggregation:**
- *A built-in for checking STARK proofs.* Not proposed. Compute would no longer be the limit, but the proof is still about 5× a 12 KB transaction, so about 6 transactions (estimate).
- *A higher compute cap per transaction.* Not proposed. Size still binds: about 6 transactions at 12 KB, and about 7 transfers per block (estimate).

**Shortcuts we exclude.** These do give one transaction, but break our requirements:
- *A Groth16 wrapper* (a small elliptic-curve proof around the STARK) is not post-quantum.
- *A TEE or an attester* (a trusted server that vouches for the proof) adds a trusted party.

## 3. What Plonky3 would need to change

Plonky3-recursion is the only tool that can combine our kind of proof. Our test found seven gaps. **We never patch third-party code, so we wait for upstream on each one.**

| # | Upstream change | Why we need it | How we'd know it's done |
|---|---|---|---|
| 1 | Combine **private (zero-knowledge) proofs** on our field | Without it, the aggregator would see data derived from users' secrets. Today the build fails (measured), and hiding fixes are still open upstream (PR #484) | An upstream test combines private proofs on our field, and our test passes |
| 2 | Accept **extra grinding steps** (proof-of-work in two more places) | Proven 128 needs them. Today the recursive checker rejects them in code, which caps us at **115 proven** (measured) | Those rejections are removed, and our proofs with grinding combine |
| 3 | Allow a **wider internal hash output** | Its 8-element output caps security at **123 proven** (measured) | A 9+ element output, or Keccak inner trees, is supported |
| 4 | Support **our field** (BabyBear, degree 5) | Today it supports only KoalaBear at degree 5. Without this we must port everything to KoalaBear, which changes all keys and commitments | A BabyBear degree-5 entry appears in its configuration list |
| 5 | A **security calculator** for combined proofs | We can't claim 128 proven for the outer layer until it can be computed | An upstream calculator, or a derivation a cryptographer has reviewed |
| 6 | **Final releases** | It depends on a pre-release (Plonky3 0.9.0-rc.2). The latest stable release is 0.8.0, and recursion has had no commits since 2026-10-17 | Plonky3 0.9 final and a tagged recursion release |
| 7 | An **audit** | Its README: "hasn't been audited yet … we do not recommend its use in any production software" | A published audit report |

## 4. What Solana needs

**For aggregation, nothing new from Solana.** It works on Solana as it runs today, with 4 KB transactions. The items below are optional and only make it cheaper. The built-in and compute-cap cases in section 2 concern the direct path only. One limit shapes the design: an account can absorb at most 20M compute units per block (Agave source). Checking one batch costs about 31–34M (estimate), so a batch spans at least 2 blocks. To fill blocks, we run 3 or more batches at once in separate accounts.

Optional helpers:

| Solana change | Status | What it gives us |
|---|---|---|
| 12 KB transactions (SIMD-0784) | Proposal opened 2026-12-20; PR closed unmerged 2026-12-22, continued as Discussion #787 | Upload per batch drops from 74 to ~26 transactions (estimate) |
| 8 KB transactions (SIMD-0742) | Draft, no feature gate, not scheduled | About half the upload transactions |
| More accounts per transaction: 96 / 128 (SIMD-0596 / SIMD-0743) | Draft, not active | More users settled per transaction at 12 KB: ~45 / ~61 instead of ~29 (estimate) |
| A Solana built-in for STARK or Poseidon2 checking | Not proposed | Would cut on-chain compute sharply |

## 5. Changes already in place to make Plonky3 work on Solana

Our on-chain checker is built with five locally patched Plonky3 0.8.0 crates. They sit in a separate build workspace. Our main program, the prover and the SDK use the unpatched crates.io releases. These patches stay as a **recorded exception to the no-patching rule**.

| Crate | What it changes | Why |
|---|---|---|
| `p3-util` | Swaps one unstable Rust call for an equivalent pointer cast | It does not compile with the Solana toolchain's Rust version |
| `p3-uni-stark` | (a) Accepts one constant computed off-chain (the number of quotient chunks), which is then cross-checked. (b) Computes one repeated value once instead of many times | (a) Recomputing it on-chain overflows Solana's 64-level call-depth limit and costs 5.6–9.4M compute units. (b) Saves compute; same result |
| `p3-keccak` | Hashes through Solana's built-in Keccak function | Much cheaper than Keccak in program code; same digest |
| `p3-matrix` | Skips zero entries in one sum | Saves compute on mostly-zero columns; same result |
| `p3-challenger` | Writes the transcript label bytes directly instead of formatting text | Formatting cost about a quarter of one verifier step; byte-identical output, checked by a test |

**Results are unchanged.** Every patch leaves the verdict the same. The latest check against the unpatched crates.io releases: **5,286 cases, 0 mismatches** (measured). On Solana itself: 186 cases, 0 mismatches.

**One doc fix is needed.** The patches README says "the deployed program" uses the unpatched crates. That holds for our main program, but the deployed checker program is built from the patched workspace.

## 6. What we would build once upstream is ready

| Component | Change | Severity | Effort (estimate) |
|---|---|---|---|
| On-chain checker for the combined proof | New. The combined proof has several tables and "lookup" arguments, and checking it runs across many transactions and at least 2 blocks | **Rewrite** | 8–12 weeks |
| Aggregator service | New: queue, batching (close at N proofs or after T seconds), combining, upload, settlement | **Large** | 4–6 weeks |
| Batch settle instruction | Apply each user's result from a checked batch. Skip outdated entries instead of failing the batch | Medium | 2–3 weeks |
| SDK | Send the proof to an aggregator. On timeout, fall back to the direct path | Medium | 1–2 weeks |
| Circuits | Proven-128 settings, plus a second proof format for the aggregator | Medium | 1–2 weeks |
| KoalaBear port | Only if upstream never supports our field (item 4) | Large | +3–4 weeks |
| One-time balance reset | The proof format changes, so users withdraw and re-deposit once | Medium, one-off | 1 week |

Plus about 2 weeks for tests and CI. The security gate moves from "conjectured ≥ 128" to "proven ≥ 128".

## 7. Timeline and risks

- **Now (4–6 weeks, no upstream needed):** proven 128 on the direct path, the batch settle design, and the SDK fallback.
- **Devnet prototype (~3–4 months after upstream item 1, plus item 4 or a port decision):** runs next to today's path, never replacing it.
- **Mainnet candidate (6–12 months from today):** set by upstream releases and audits, not by our engineering.
- **12 KB** can be switched on at any step once Solana activates it. It is one entry in the SDK.

**Top 3 risks:**
1. **Upstream never supports our field.** Then a full KoalaBear port and a key reset are needed.
2. **Private-proof combining keeps showing security bugs** (recent upstream reports #482 and #484). Non-private proofs can never be used in production.
3. **The new on-chain checker costs more than estimated.** Transactions per transfer and transfers per block scale with it.

---
\*Method, all estimates unless marked:
- The combined final proof is 283 KB (measured, the same at batches of 2 and 16).
- Checking it costs 31–34M compute units, scaled from our checker's measured cost per byte.
- Upload is 283 KB ÷ the proof bytes per transaction: 74 at 4 KB, ~26 at 12 KB. Settlement adds ~20–29 users per transaction, at ~12k compute units each (measured for one transfer).
- Transfers per block = 50M (verified in Agave source) ÷ compute per transfer.
- Wait = batch fill time + about 6 s to combine 16 proofs or about 25 s for 64 (measured without privacy, plus 35 % for privacy) + upload.
- The full outer security bound and the new checker's real cost are unverified until built.
