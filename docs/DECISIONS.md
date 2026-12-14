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

## D-005 — Circuit architecture: one "hash machine" AIR, row per Poseidon2 round
All three circuits share `circuits/src/machine.rs`: a 16-column Poseidon2 state that runs one
permutation per 32-row block (one round per row; round constants and selectors are *periodic
columns*, so they cost no proof bytes), plus witness "registers" (constant columns) and bit
accumulators for range checks. Max constraint degree 8 (x^7 S-box times a selector).
Widths: transfer 79 cols × 512 rows, apply 79 × 1024, withdraw 55 × 256.
Amounts are 4 × 16-bit limbs; subtraction uses a borrow chain with final borrow 0; Apply
normalises its sum with 5-bit carries. All limbs are range-checked by 16-row bit windows.

## D-006 — Proofs are zero-knowledge (HidingFriPcs)
SPEC does not say it, but a non-hiding STARK opens trace evaluations at query points, which
leaks information about balances, keys and randomness. All proofs use Plonky3's
`HidingFriPcs` + `MerkleTreeHidingMmcs` (4 salt elements, 4 random codewords). ZK randomness
comes from OS entropy (`getrandom`).

## D-007 — Public inputs and binding
`ctx` (8 field elements) is a digest of program id, mint, recipient/destination and epoch,
computed by the program from its own accounts. It is a public value, so Plonky3 absorbs it
into the Fiat-Shamir transcript; changing it invalidates the proof (test
`neg_transfer_wrong_recipient_in_public_inputs`). The challenger is also seeded with
`pqcb/v1/<circuit>` for domain separation.

## D-008 — Pending notes: Keccak hash chain on-chain, Apply consumes all pending (max 8)
SPEC lists P_from/P_to/from_index/to_index as Apply public inputs with a Poseidon2 chain.
Computing Poseidon2 inside the program on every Transfer would be expensive, and a hash chain
cannot prove a prefix without storing intermediate values. Instead:
- the program keeps `P = keccak(P || cm)` (cheap `sol_keccak256` syscall) and a pending count;
- Apply takes the pending note commitments cm_1..cm_8 as public inputs (unused slots = 0),
  the program recomputes the Keccak chain and requires it to equal the stored P, then resets
  P and the count;
- at most 8 notes may be pending; a 9th incoming transfer fails with `PendingFull`. This
  mirrors Token-2022's `maximum_pending_balance_credit_counter`.
- Deposits do not create notes: the account keeps a public `pending_deposits` counter that the
  next Apply folds in as a public input (the amount is public anyway).
Skipped notes still work: a note the owner cannot open is listed with skip = 1 and not credited.

## D-009 — Auditor cipher nonce
The keystream nonce is the sender's old commitment C_old (first 7 elements), not the
recipient's pending index: the pending index depends on the recipient's state and would make
concurrent transfers to one recipient conflict. C_old is unique per spend because every spend
draws fresh r'. The cipher is a Poseidon2 sponge keyed by k_a; it needs external review.

## D-010 — Proof sizes exceed the design estimate
Measured proofs (default config) are ~59–73 KB, above the implementation doc's 10–40 KB
estimate. Merkle authentication paths dominate (each FRI query opens 5+ trees). Recorded as
measured; the landing page shows the real numbers. `ProofBuffer` therefore holds up to 96 KB
(SPEC said 64 KB). Ideas not done tonight: fixed-width field serialization (postcard varints
spend 5 bytes per 31-bit element), narrower trace via a lookup-based range check, path
de-duplication across queries.

## D-011 — Default proof configuration (from the sweep)
Keccak-256 Merkle + transcript, blowup 32, 20 grinding bits, FRI folding arity 8, final
polynomial length 8, 22 queries: 128-bit conjectured (ethSTARK) security. Chosen as the
smallest total proof bytes in the sweep with Keccak (which has a Solana syscall). Merkle caps
(heights 3–5) did not reduce size in Plonky3 0.8.0. KoalaBear and 12-element Poseidon2 output
were not swept (time); BabyBear quartic extension gives a ~124-bit challenge field, so
*proven* security is below the conjectured 128 bits.

## D-004 — Next.js monorepo root
`apps/web/next.config.mjs` sets `turbopack.root` and `outputFileTracingRoot` to the repo root,
because pnpm symlinks `next` into the root `node_modules/.pnpm` store and Turbopack otherwise
refuses to resolve it.
