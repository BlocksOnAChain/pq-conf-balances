# PROGRESS

Resume rule: continue from the first phase below that is not marked DONE.

## Phase 0 — Scaffold: DONE (2026-12-14)
Checks run (all pass):
- `cargo build --workspace --all-targets` — ok
- `cargo clippy --workspace --all-targets -- -D warnings` — ok
- `cargo test --workspace` — ok (no tests yet)
- `cargo build-sbf --manifest-path programs/pqcb/Cargo.toml` — ok (skeleton .so in target/deploy)
- `pnpm install && pnpm -r build && pnpm -r typecheck` — ok
- `pnpm dev` → `curl http://127.0.0.1:3000/` returns the placeholder page with the proposal badge
- CI: `.github/workflows/ci.yml` (rust build/clippy/test, sbf build, ts build/typecheck/test, bench).
  Not run on GitHub (no remote); the same commands pass locally.
- Local validator: `pnpm validator` → `scripts/localnet.sh`

## Phase 1 — Circuits and measurement: DONE (2026-12-14)
Code: `circuits/src/{machine,poseidon2,params,common,transfer,apply,withdraw,config}.rs`.
Design notes: docs/DECISIONS.md D-005..D-011.

Checks:
- `cargo test -p pqcb-circuits --release` — 20/20 pass (1 unit + 19 integration), 0.4 s.
- `cargo test -p pqcb-circuits` (debug; Plonky3 checks every constraint row) — 20/20 pass.
  Negative tests fail at the intended constraint (verified with --nocapture):
  amount > balance (borrow, row 0), field wraparound v = p−1 (range window, row 15),
  wrong sk (K check, row 95), wrong recipient / stale C_old (verifier rejects: transcript
  binding), tampered proof bytes (4/4 rejected), skipped note still counted (sum update,
  row 127), wrong note opening (row 127), wrong auditor ciphertext (row 287),
  apply overflow past 2^64 (last row carry).
- Poseidon2 in-circuit rounds equal `p3_baby_bear::default_babybear_poseidon2_16`.
- `cargo bench -p pqcb-circuits` — 38 configurations × 3 circuits written to
  `bench/results.json` (`sweep` array, 114 rows; `instructions.*` hold the default config).
- `cargo clippy -p pqcb-circuits --all-targets -- -D warnings` — clean.

Measured (default config keccak256-b32-g20-a8-c0-f3, ZK on, 22 queries, Apple-silicon
native release build; source: bench/results.json, 3 reps, bytes = max over reps):

| circuit  | trace     | proof bytes (min–max) | prove ms (native, median) | verify ms (native) |
|----------|-----------|-----------------------|---------------------------|--------------------|
| transfer | 512 × 79  | 67,462 – 70,086       | 133.4                     | 1.30               |
| apply    | 1024 × 79 | 71,526 – 73,222       | 232.5                     | 2.24               |
| withdraw | 256 × 55  | 58,779 – 59,099       | 151.7                     | 0.96               |

Prove time is dominated by the 20-bit grinding (random), so it varies run to run.
Sweep range: transfer 64.6 KB (best) to ~98 KB (blowup 16, arity 2). These are well above the
design doc's 10–40 KB estimate (D-010).

## Blockers
(none yet)
