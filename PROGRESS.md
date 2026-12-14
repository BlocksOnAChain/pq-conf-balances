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

## Phase 1 — Circuits and measurement: NOT STARTED

## Blockers
(none yet)
