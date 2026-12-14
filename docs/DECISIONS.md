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

## D-012 — Program deviations from SPEC (Phase 2)
- **Proof buffers are client-created keypair accounts**, not PDAs: a PDA must be created by
  CPI to the System Program, which caps allocation at 10 KiB per call, and proofs are ~60–73 KB.
  The client creates the account (owner = pqcb program, space = 49 + len) and calls
  `InitProofBuffer`; `close` refunds the payer recorded in the header.
- **Viewing keys and channel payloads are uploaded through buffers** (kinds KEYS/CHANNEL):
  ML-KEM-768 public key (1,184 B) + X25519 (32 B) does not fit a 1,232-byte legacy transaction.
- **Extra MintConfig fields:** `authority`, `attestor`, `vault_bump`, `decimals`.
- **Authorities are plain keypairs** (freeze/approve/update): SPEC fallback "Authority:
  classical keypair (localnet)". No timelock.
- **Legacy 1,232-byte transactions.** The local Agave 3.1.14 validator has no larger-transaction
  feature, so proofs upload in 1,000-byte chunks: measured 62–74 transactions per proof
  (bench/results.json `onchain.tx_count_legacy_1232`). Any 4 KB / 8 KB transaction figure shown
  in UI/docs is a **projection** (bytes ÷ size), labelled as such.
- **Cap and rate-limit checks run before the proof is read**, so they hold even against a
  forged proof (attack lab #4 uses a 64-byte garbage proof and still gets CapExceeded).
- **Deposits are public** (`pending_deposits` on the account; the amount is visible in the
  token transfer anyway) and are folded into the next Apply proof as a public input.
- **Proof bytes are hashed in place** (keccak over the buffer data): copying a 70 KB proof
  onto the 32 KiB SBF heap fails with "memory allocation failed" (seen in the LiteSVM run).

## D-013 — On-chain verification: SPEC §10 last fallback (off-chain attestation, demo only)
The program does **not** run the Plonky3 verifier. An attestor key (set in `InitializeMint`)
verifies the proof off-chain with the full Plonky3 verifier and signs
`keccak("pqcb/attest/v1" ‖ program ‖ kind ‖ keccak(proof) ‖ public inputs)`. The program checks
that signature via the Ed25519 precompile + instructions sysvar, recomputes keccak(proof) from
the uploaded buffer, and builds the public inputs itself from on-chain state (C, K, A, epoch,
recipient/destination binding). Every UI/doc surface must say
"Verification: off-chain attestation (demo only)".
Why: an SBF port of the p3 verifier (FRI over a quartic extension, 22 queries × several Merkle
trees, Poseidon2 constraint evaluation at the out-of-domain point) was not attempted tonight;
its CU cost is **unmeasured**. The SPEC's first fallback (split across 2 transactions) also
needs that port.
TODO: compile the p3-uni-stark verifier for the withdraw circuit to SBF, run it in LiteSVM
with a 1.4 M CU limit and a 256 KiB heap frame, and record the CU. That number decides whether
1-tx, 2-tx or multi-tx verification is feasible.
Trust consequence: the attestor can forge state transitions; it cannot take more from the
vault than the cap and rate limit allow, because those are enforced on-chain independently of
the proof.
