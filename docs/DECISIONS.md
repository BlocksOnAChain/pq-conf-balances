# Decisions log

Every deviation from SPEC.md, with the reason. Newest at the bottom.

## D-001 — Pinned toolchain and package versions (Phase 0)
- Rust stable 1.100 (host), Solana platform-tools v1.52 (rustc 1.89 for SBF), Agave CLI 3.1.14.
- `solana-program = "3"` for the on-chain program.
- Node 22, pnpm 11.0.4, TypeScript 5.9.3, Next.js 16.5.1, React 19.3.1, Tailwind 4.3.5,
  `@solana/kit` 8.6.0 (SPEC asks for 8.x).
- `@types/react-dom` pinned to 19.3.0 (19.3.1 was never published).

## D-002 — Plonky3 0.8.0
Plonky3 crates pinned to `=0.8.0`, the latest stable on crates.io at build time
(`cargo search` shows 0.9.0-rc.2 as the only newer version, a release candidate).

## D-003 — Overnight run is localnet only
The overnight instructions (OVERNIGHT.md) restrict the run to `solana-test-validator`.
Every "devnet" acceptance item is run on localnet instead; the devnet deploy in Phase 8 is a TODO.
UI explorer links point at the Solana Explorer with `?cluster=custom&customUrl=http://127.0.0.1:8899`.

## D-004 — Next.js monorepo root
`apps/web/next.config.mjs` sets `turbopack.root` and `outputFileTracingRoot` to the repo root,
because pnpm symlinks `next` into the root `node_modules/.pnpm` store and Turbopack otherwise
refuses to resolve it.
