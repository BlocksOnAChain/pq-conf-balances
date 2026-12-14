# PQ Confidential Balances: build spec for demo, landing page and docs

Dec 14, 2026 · @Gagi

## Summary

**Build a working devnet demo of post-quantum confidential balances on Solana, plus a landing page and a docs site that explain it as if it shipped tomorrow.** The goal is to persuade engineering teams that the design is real, measurable and close: every number on screen comes from the repo's own benchmarks, and every simulated part is labelled.

The design follows the companion implementation doc: per-account hash commitments, Plonky3 STARK proofs, ML-KEM-768 + X25519 encryption, and spend keys proved inside the circuit. The demo keeps the user flow of Token-2022 Confidential Balances (configure, deposit, transfer, apply pending balance, withdraw) \[1\].

**How Claude Code should use this spec**

1. Read this whole document first. Section 11 is the build order; section 12 is the kickoff prompt.
2. Treat each phase's acceptance criteria as the definition of done. Don't start a phase until the previous one passes.
3. When something can't be built for real, such as an on-chain verifier that goes over the compute budget, use the fallback named in section 10 and label it on screen. Never hide a fallback.
4. Keep a `DECISIONS.md` log: every deviation from this spec, with the reason.

## What we're building

| Deliverable | What it is | Who it's for |
| --- | --- | --- |
| **1. Working demo** | An on-chain program, Plonky3 circuits, a Rust/WASM crypto core, a TypeScript SDK and a CLI, running end to end on localnet and devnet | Engineers who want to see it run |
| **2. Landing page** | A dark, high-polish one-page site with an interactive "what each party sees" demo and live benchmark numbers | Decision makers and engineers deciding whether to invest |
| **3. Docs site** | Developer docs modelled on the structure of Solana's Confidential Balances docs: concepts, guides per instruction, SDK reference | Integrators and reviewers |

**Working name:** PQ Confidential Balances (package prefix `pqcb`). Rename freely.

**Honesty rules (non-negotiable)**

- **Clearly a proposal.** Every page carries a "Proposal · devnet demo · not audited" badge. Don't use the Solana Foundation's logo or wordmark, and don't present the docs as official Solana documentation. A Solana-inspired look and the words "runs on Solana devnet" are fine.
- **Measured numbers only.** Proof sizes, compute units and transaction counts on the landing page are read from `bench/results.json`, produced by the repo, with the date and commit shown.
- **Simulations are labelled.** The "quantum attacker" view is a visualisation, not a real attack, and says so.
- **No real funds.** Devnet and localnet only; mainnet program IDs are refused in config.

## System architecture

All secrets and all proving stay on the client. The chain receives only proofs, hash commitments and ciphertexts.

```text
Client (browser or CLI)
  Web app (landing, demo, docs) | Prover (Plonky3, WASM Web Worker) | Crypto core (ML-KEM + X25519, ratchet)
        |
  TypeScript SDK (v1 txs, chunked proofs)
        |  proofs + ciphertexts only
Solana devnet
  pqcb program (verifier, cap, rate limit) | Proof buffers (chunked uploads) | Vault (underlying SPL tokens)
        |  reads events                       |  measures                    |  events
  Auditor service (decrypt, supply check) | bench/results.json (feeds landing + docs) | Event indexer
```

The auditor service and the event indexer rebuild state from on-chain logs alone. The bench harness measures every instruction on the same cluster and writes the numbers the landing page and docs display.

## Repository layout

One monorepo: a Cargo workspace for Rust and a pnpm workspace for TypeScript.

```text
pqcb/
├─ programs/pqcb/            # Solana program (native Rust, no Anchor macros in the hot path)
│  ├─ src/state.rs           # MintConfig, ConfidentialAccount, ProofBuffer
│  ├─ src/instructions/      # one file per instruction
│  ├─ src/verifier/          # Plonky3 verifier port (no_std, SBF)
│  └─ tests/                 # solana-program-test / LiteSVM integration tests
├─ circuits/                 # Plonky3 AIRs: transfer, apply, withdraw
│  ├─ src/{transfer,apply,withdraw}.rs
│  ├─ src/poseidon2.rs       # parameters pinned in one place
│  └─ benches/               # proof size, prove time, native verify time
├─ crypto/                   # ML-KEM-768 + X25519 hybrid, HKDF, ratchet, AES-256-GCM
├─ prover/                   # prover library + WASM build for the browser
├─ sdk/                      # TypeScript SDK on @solana/kit (v1 transactions)
├─ cli/                      # `pqcb` CLI: scripted end-to-end flows
├─ services/auditor/         # supply-check service + auditor decrypt API
├─ bench/                    # CU + size harness; writes bench/results.json
├─ apps/web/                 # Next.js: landing page + interactive demo
├─ apps/docs/                # docs site (Fumadocs or Nextra), MDX
├─ docs/DECISIONS.md
└─ .github/workflows/        # build, test, bench on every push
```

**Key dependencies:** Plonky3 crates (BabyBear, Poseidon2, FRI, uni-stark, Keccak hasher); the RustCrypto `ml-kem`, `aes-gcm`, `hkdf` and `sha3` crates; `x25519-dalek`; `@solana/kit` 8.x for v1 transactions \[3\]; `wasm-bindgen`; Next.js, Tailwind, Framer Motion.

## On-chain program

The program wraps any SPL or Token-2022 mint. Its instruction set mirrors the 15 instructions of Token-2022 Confidential Transfers \[1\], so reviewers can compare them line by line.

### Instructions

| Token-2022 Confidential Transfer | PQCB instruction | Proof | Notes |
| --- | --- | --- | --- |
| InitializeMint | `InitializeMint` | None | Links the underlying mint and vault; sets the auditor epoch key hash, authorities, cap and rate limit, and the verifying-key hashes of the 3 circuits |
| UpdateMint | `UpdateMint` | None | Rotates the auditor epoch or changes the rate limit, behind the timelocked authority |
| ConfigureAccount | `ConfigureAccount` | None | Stores K = H(sk) and the viewing-key hash; logs the ML-KEM and X25519 public keys |
| ConfigureAccountWithRegistry | `OpenChannel`, `OpenAuditorChannel` | None | Logs a hybrid-KEM ciphertext once per counterparty and once per auditor epoch; stores the auditor key commitment A |
| ApproveAccount | `ApproveAccount` | None | Only if the mint requires approval |
| EmptyAccount | `CloseAccount` | None | Owner publishes the opening of C for balance 0, which reveals nothing |
| Deposit | `Deposit` | None | Moves underlying tokens into the vault; appends a note with a public opening; D += amount |
| ApplyPendingBalance | `ApplyPendingBalance` | STARK | Folds up to 8 pending notes into C; may skip notes it can't open |
| Transfer | `Transfer` | STARK | Replaces the sender's C; appends cm to the recipient's pending chain; logs payloads |
| Withdraw | `Withdraw` | STARK | Replaces C; releases tokens if W + v ≤ D and within the rate limit |
| Enable / DisableConfidentialCredits | same names | None | Account flag |
| Enable / DisableNonConfidentialCredits | Not needed | — | Public balances stay in the underlying token |
| TransferWithFee | Later phase | — | Out of scope for the demo |
| — | `InitProofBuffer`, `WriteProofChunk`, `CloseProofBuffer` | — | Chunked proof upload; closing refunds rent |
| — | `Freeze`, `Thaw` | None | Freeze authority is a Falcon-512 Squads smart account in production; a plain keypair on localnet, labelled as such |

### Accounts

| Account | Fields (bytes) |
| --- | --- |
| `MintConfig` (PDA: mint) | discriminator 8; version 1; underlying\_mint 32; vault 32; deposits\_total D 8; withdrawals\_total W 8; rate\_limit\_bps 2; window\_start 8; withdrawn\_in\_window 8; auditor\_epoch 4; auditor\_key\_hash 32; freeze\_authority 32; vk\_hash × 3 = 96; requires\_approval 1; bump 1 |
| `ConfidentialAccount` (PDA: mint, owner) | discriminator 8; mint 32; owner 32 (for indexing only, not an authority); balance commitment C 32; spend-key commitment K 32; viewing\_key\_hash 32; auditor commitment A 32; auditor\_epoch 4; pending accumulator P 32; pending\_count 8; applied\_count 8; flags 1; bump 1 |
| `ProofBuffer` (PDA: payer, nonce) | discriminator 8; payer 32; kind 1; expected\_len 4; written\_len 4; data (up to 64 KB) |

Commitments are 8 BabyBear elements packed into 32 bytes. If Phase 1 picks the 12-element option, they become 48 bytes and the layouts grow to match.

### Rules the program enforces

- **Fresh state:** the proof's C\_old must equal the stored C, or the instruction fails with `StaleCommitment`.
- **Binding:** public inputs include the program ID, mint, instruction tag, recipient and the epoch. Fiat-Shamir domain separation uses the same values, which blocks replay across programs, mints or recipients.
- **Unconditional limits:** W + v ≤ D and the per-window rate limit are checked before any token leaves the vault.
- **No signer authority over balances:** spend authority is proved in-circuit, and any fee payer may submit.

**Errors:** `StaleCommitment`, `ProofInvalid`, `BufferIncomplete`, `WrongMint`, `WrongRecipient`, `CapExceeded`, `RateLimited`, `AccountFrozen`, `NotApproved`, `ConfidentialCreditsDisabled`, `EpochMismatch`.

**Events (`sol_log_data`):** `ViewingKeyRegistered`, `ChannelOpened`, `AuditorChannelOpened`, `Deposited`, `Transferred` (from, to, cm, pending index, recipient payload, auditor payload), `Applied`, `Withdrawn`, `Frozen`. The indexer and the demo UI rebuild all state from these events.

## Circuits (Plonky3)

There are three AIR circuits over BabyBear: Poseidon2 inside them, Keccak-256 for the FRI Merkle tree and the transcript. All parameters live in one file, `circuits/src/params.rs`, so the Phase 1 settings sweep changes one place.

| Circuit | Private inputs | Public inputs | Constraints |
| --- | --- | --- | --- |
| Transfer | sk, b, r, v, r', r\_o, k\_a | C\_old, C\_new, K, cm, ct\_aud, A, recipient, mint, epoch, program ID | C\_old = H(b, r); K = H(sk); C\_new = H(b − v, r'); cm = H(v, r\_o); 0 ≤ v ≤ b < 2^64; ct\_aud = Enc\_{k\_a}(v, r\_o); A = H(k\_a) |
| Apply (fixed 8 slots) | sk, b, r, r', and for each slot: v\_i, r\_i, skip\_i | C\_old, C\_new, K, P\_from, P\_to, from\_index, to\_index | Each cm\_i = H(v\_i, r\_i); P\_to follows from chaining cm\_i onto P\_from; C\_new = H(b + Σ (1 − skip\_i)·v\_i, r'); sum < 2^64 |
| Withdraw | sk, b, r, r' | C\_old, C\_new, K, v, destination, mint | C\_old = H(b, r); K = H(sk); C\_new = H(b − v, r'); 0 ≤ v ≤ b |

- **Range checks:** compare 64-bit bit decomposition with 16-bit limbs plus a lookup argument, if the Plonky3 version in use has one. Keep whichever gives the smaller proof.
- **Auditor cipher:** a Poseidon2 duplex keyed by k\_a with the pending index as nonce. It produces field-element keystream that is added to (v, r\_o). This needs external review before any non-demo use (Phase 1 task).
- **Fixed shapes:** every proof of the same kind has the same trace size, so its size and compute cost are constant and predictable.
- **Tests:** happy paths; property tests over random amounts; and negative tests where each must fail to prove or verify: amount above balance, field wraparound (v = p − 1), wrong sk, wrong recipient in the public inputs, stale C\_old, tampered proof byte, and a skipped note that is still counted.
- **Benchmarks:** `cargo bench -p circuits` writes proof bytes, prove time and native verify time for each configuration in the sweep to `bench/results.json`.

## Client crypto and TypeScript SDK

**Keys must not come from an Ed25519 signature.** Today's Confidential Transfers derive the ElGamal and AES keys from the owner's signature over a fixed message. A quantum attacker who recovers the Ed25519 key could re-derive them. PQCB instead derives every key from a separate 32-byte seed, using HKDF with one label per key:

| Key | Derivation | Use |
| --- | --- | --- |
| Spend key sk | HKDF(seed, "pqcb/spend") | Proved in-circuit; K = H(sk) stored on-chain |
| Viewing keys | ML-KEM-768 and X25519 key pairs from HKDF(seed, "pqcb/view") | Receive channel secrets |
| Channel chain keys | ML-KEM + X25519 shared secrets → HKDF → ratchet chain\_{n+1} = H(chain\_n) | One key per transfer, with forward secrecy |

In the demo, the seed is generated in the browser, encrypted with a passphrase in local storage, and exportable as a 24-word backup. A production wallet would derive it from the recovery phrase on a separate path, as Anza's PQ key registry plan does for post-quantum keys.

**Proving runs on the client only.** The prover is compiled to WASM and runs in a Web Worker in the browser, and natively in the CLI. A remote prover would see balances and keys, so the demo doesn't offer one.

**SDK surface (`@pqcb/sdk`)**

```ts
const pq = createPqcbClient({ rpc, programId, prover: "wasm" });

await pq.initializeMint({ underlyingMint, auditorKeyShares, rateLimitBps: 500 });
const acct = await pq.configureAccount({ owner, mint });   // creates seed + keys
await pq.deposit({ account: acct, amount: 1_000_000n });

const r = await pq.transfer({ from: acct, to: bobAccount, amount: 250_000n,
  onProgress: (stage, pct) => ui.update(stage, pct) });
// r = { signatures: string[], proofBytes, txCount, computeUnits, proveMs }

await pq.applyPending({ account: bobAccount, max: 8 });
await pq.withdraw({ account: acct, amount: 100_000n, destination });
const bal = await pq.getBalance({ account: acct });        // decrypted locally

// auditor side
const view = await auditor.decryptTransfers({ mint, epoch, shares: [s1, s2] });
const check = await auditor.reconcileSupply({ mint });   // { vault, rebuiltTotal, ok }
```

Every write method returns the transaction signatures, proof bytes, compute units and transaction count. That way the demo UI displays real measurements, not constants. All transactions are v1, the 4,096-byte format \[3\].

## Interactive demo

The demo lives at `/demo` in the web app. It is a guided story of eight scenes; each scene can also be opened directly. Every scene marked "real" sends real transactions on devnet or localnet and links to an explorer.

| # | Scene | What happens | Real or simulated |
| --- | --- | --- | --- |
| 0 | Connect | Wallet Standard connection, which needs v1 support; otherwise a funded burner keypair. Airdrop devnet SOL, mint test tokens | Real |
| 1 | Today's design | Shows a Token-2022 Confidential Transfer's ElGamal ciphertext and range proof, and which parts rest on discrete logs | Real data, explained |
| 2 | Q-day replay | A slider moves time to "a quantum computer exists". Today's ciphertexts turn into readable amounts; PQCB commitments stay opaque | **Simulation**, labelled on screen |
| 3 | Set up | Configure account, back up the seed, deposit | Real |
| 4 | Private transfer | Live proving progress (WASM worker), proof size, each chunk transaction with explorer links, compute units read from transaction metadata | Real |
| 5 | Three views | Split screen: what the public chain sees (hashes and ciphertexts), the recipient (amount), the auditor (amount, plus a green supply-check tick) | Real |
| 6 | Apply | The recipient folds pending notes; the balance updates | Real |
| 7 | Attack lab | Five buttons, each sending a real attack that the program must reject: tampered proof (`ProofInvalid`), replay (`StaleCommitment`), redirect to another recipient (`WrongRecipient`), drain beyond deposits (`CapExceeded`), withdraw too fast (`RateLimited`) | Real rejections |
| 8 | The bill | Bytes, transactions, compute units and prove time per instruction, next to Token-2022 Confidential Transfers measured the same way. Also a projected column for 8 KB transactions (SIMD-0742) | Measured; the 8 KB column is labelled "projection" |

The attack lab will do the most to convince engineers. It shows the defence-in-depth layers working, not just being described.

## Landing page

The landing page is one long page at `/`. Its job is to make an engineer think "this is real and close" within 30 seconds, then send them to the demo.

1. **Hero.** Headline: *Confidential balances that outlive quantum computers.* Subline: *A post-quantum design for private token balances on Solana: hash-based proofs, ML-KEM encryption, the same five-step flow.* Buttons: Try the devnet demo · Read the docs · Read the design. A "Proposal · not audited" badge.
2. **The problem in one animation.** A timeline: ciphertexts written to the chain today, collected by an observer, opened at Q-day. One line under it: what's published can't be unpublished.
3. **What breaks today.** A four-card grid (ElGamal, Pedersen, Bulletproofs, Ed25519), each with "what it protects" and "what a quantum computer does to it".
4. **How it works.** An animated five-step flow: configure → deposit → transfer → apply → withdraw. Hovering a step shows what is proved and what goes on-chain.
5. **Live numbers.** A band showing proof size, transactions per transfer, compute units and in-browser prove time, read from `bench/results.json`, with the date and commit beneath.
6. **Four layers of defence.** Cap, supply check, second verifier, post-quantum authority, each with a one-line "what it stops".
7. **Side by side.** A comparison with Token-2022 Confidential Transfers: privacy after Q-day, soundness after Q-day, transactions, compute units, user flow. It should be honest: today's design uses fewer bytes.
8. **For engineers.** The SDK snippet from section 6, and links to the repo, docs and design doc.
9. **Roadmap.** Five phases and their gates.
10. **FAQ.** Why not lattices? Why not Groth16? Why a wrapper, not a Token-2022 change? Is this official? (No; it's a proposal.)

**Visual direction**

- **Colour:** near-black background (#0A0A12), with a violet-to-teal gradient accent. It is Solana-inspired, but our own palette and no Solana marks.
- **Type:** Geist or Inter for text; JetBrains Mono for hashes, ciphertexts and numbers.
- **Texture:** a subtle grid; glass cards with a faint border glow; hashes that "scramble" into place when they appear.
- **Motion:** Framer Motion, with `prefers-reduced-motion` respected everywhere.
- **Quality bars:** Lighthouse 95+ on performance and accessibility, WCAG AA contrast, works at 375 px wide.
- **Stack:** Next.js App Router, Tailwind, shadcn/ui. Deploy as static export where possible.

## Docs site

The docs site's sections mirror Solana's Confidential Balances docs: an overview with "How does it work?" and "Auditor keys", an instruction table, two Mermaid diagrams, and one guide per operation \[1\]. It goes further in two ways. Every guide has code tabs (TypeScript, Rust, CLI), and every instruction lists its measured bytes, transaction count and compute units.

| Section | Pages |
| --- | --- |
| Overview | What are PQ Confidential Balances? · How does it work? (basic and detailed Mermaid diagrams) · Auditor keys · Instruction table |
| Guides | Create a mint · Create an account · Deposit · Apply pending balance · Transfer · Withdraw · Close an account |
| Integrate | Integration guide (wallets, exchanges, indexers) · Issuer guide (auditor epochs, freeze, rate limit, supply check) · Migrating from Token-2022 Confidential Transfers |
| Concepts | Threat model · Cryptography · Proof system (Plonky3 settings) · Costs and limits · Defence in depth |
| Reference | Program instructions · Accounts · Errors · Events · SDK (generated with TypeDoc) · CLI |
| Security | Status ("not audited") · Known limitations · Responsible disclosure |

**Each guide page follows one template:** what the instruction does · accounts table · code tabs · what goes on-chain and what stays private · cost (bytes, transactions, compute units, pulled from `results.json`) · errors · next step.

Every page carries the proposal banner, and the footer links to the design doc and research paper.

## Benchmarks and what's real

The one part that may not fit is on-chain verification. If the Plonky3 verifier won't compile for Solana or goes over 1.4M CU, the demo falls back in this order and says so on screen.

| Component | Built for real | Fallback, in order | On-screen label when falling back |
| --- | --- | --- | --- |
| Circuits and proofs | Yes | — | — |
| On-chain verification | Target: Plonky3 verifier in the program | 1. Split verification across 2 transactions using the proof buffer. 2. Off-chain verifier service posts a signed attestation that the program checks | "Verified in 2 transactions" / **"Verification: off-chain attestation (demo only)"** |
| Encryption, ratchet, auditor channel | Yes | — | — |
| Threshold auditor | 2-of-3 Shamir shares held locally | — | "Demo key shares" |
| Supply check | Yes, from on-chain events | — | — |
| Post-quantum authorities | Squads Falcon-512 smart account on devnet, if available | A local keypair | "Authority: classical keypair (localnet)" |
| Q-day replay | No | Visual simulation using known demo secrets | "Simulation" |
| 8 KB transactions | No (SIMD-0742 is a draft \[4\]) | Projected from measured bytes | "Projection" |

**`bench/results.json` schema**

```json
{
  "generated_at": "2027-01-15T10:00:00Z",
  "commit": "abc1234",
  "cluster": "localnet | devnet",
  "config": { "field": "BabyBear", "blowup": 16, "grinding_bits": 20,
              "merkle_hash": "keccak256", "poseidon2_out": 8, "security_bits": 128 },
  "instructions": {
    "transfer": { "proof_bytes": 0, "tx_count": 0, "total_tx_bytes": 0,
                  "verify_cu": 0, "prove_ms_native": 0, "prove_ms_wasm": 0 },
    "apply":    { "...": "same fields" },
    "withdraw": { "...": "same fields" }
  },
  "baseline_token2022_ct": { "transfer": { "tx_count": 0, "total_tx_bytes": 0, "cu": 0 } }
}
```

Compute units come from `meta.computeUnitsConsumed` of confirmed transactions. Bytes are the serialized v1 transaction length. The Token-2022 baseline is measured on the same cluster with the SPL token CLI's confidential transfer commands.

## Build phases

Nine phases. Each one ends with checks that can be run, and Phase 1 produces the numbers that everything else displays.

1. **Phase 0 — Scaffold.** Monorepo, CI (build, test, clippy, lint), local validator script, `DECISIONS.md`.
   - Done when: CI is green on an empty skeleton, and `pnpm dev` serves a placeholder web app.
2. **Phase 1 — Circuits and measurement.** Transfer, apply and withdraw AIRs in Plonky3; negative tests; settings sweep.
   - Done when: all positive and negative tests pass, and `results.json` holds proof bytes and prove times for every configuration. **Stop here and report the numbers before continuing.**
3. **Phase 2 — Program and verifier.** Accounts, instructions, proof buffer, the Plonky3 verifier ported to SBF, or the fallback with its label.
   - Done when: the full flow passes in LiteSVM or program-test, CU is measured for every instruction, and all five attack-lab cases are rejected with the right error.
4. **Phase 3 — Crypto, SDK, WASM prover.** Hybrid KEM, ratchet, seed backup; the TypeScript SDK; the prover in a Web Worker.
   - Done when: a browser proves a transfer, and both recipient and auditor decrypt the right amount.
5. **Phase 4 — CLI and auditor service.** A scripted end-to-end flow; the supply-check service.
   - Done when: `pqcb demo e2e` runs on localnet and devnet, and reconciliation reports OK; a forged balance (in a test-only build) is flagged.
6. **Phase 5 — Interactive demo.** All eight scenes.
   - Done when: every "real" scene shows explorer links, and every simulated element is labelled.
7. **Phase 6 — Landing page.** All ten sections, with numbers bound to `results.json`.
   - Done when: Lighthouse scores 95+, it works at 375 px, and no hard-coded numbers remain.
8. **Phase 7 — Docs site.** All pages in section 9, code tabs tested by CI, TypeDoc reference generated.
   - Done when: every code sample compiles or runs in CI.
9. **Phase 8 — Devnet launch and polish.** Deploy the program to devnet; README with a 3-minute quick start; a recorded walkthrough GIF; a list of known limitations.
   - Done when: someone new runs the demo from the README in under 10 minutes.

## Kickoff prompt for Claude Code

Paste this into Claude Code at the root of an empty repo, with this spec saved as `SPEC.md` (use Export → Markdown on this doc).

```text
You are building "PQ Confidential Balances" (pqcb): a devnet demo, landing page and docs site
for a post-quantum confidential token on Solana. SPEC.md is the source of truth. Read it fully first.

Rules:
- Work phase by phase (SPEC.md section 11). Run each phase's acceptance checks and show me the
  results before starting the next phase. After Phase 1, stop and report the measured numbers.
- Never fake a number. All metrics shown in UI or docs come from bench/results.json.
- If something in SPEC.md can't be built as specified (for example the on-chain verifier exceeds
  1.4M CU), use the fallback in section 10, label it on screen, and log it in docs/DECISIONS.md.
- Devnet/localnet only. Mark every page "Proposal · devnet demo · not audited". Do not use
  Solana Foundation logos or present the docs as official Solana documentation.
- Derive no key from an Ed25519 signature. Proving happens on the client only.
- Tests first for circuits and program: include every negative case listed in section 5.

Start with Phase 0. Propose the exact crate and package versions you will pin, then scaffold.
```

## Sources

1. Solana Foundation. [Confidential Balances (Token-2022 Confidential Transfer) docs](https://solana.com/developers/docs/tokens/extensions/confidential-transfer)
2. Solana Foundation. [Privacy on Solana](https://solana.com/docs/finance/privacy)
3. Solana Foundation. [Larger Transaction Sizes (v1 transactions, 4,096 bytes)](https://solana.com/upgrades/larger-transaction-sizes)
4. Solana Foundation. [Doubling Transaction Sizes (SIMD-0742)](https://solana.com/upgrades/doubling-transaction-sizes)
5. Least Authority. [Plonky3 Security Audit Report](https://leastauthority.com/polygon-plonky3-final-audit-report)
6. J. Yano. [Full L1 On-Chain ZK-STARK+PQC Verification on Solana](https://eprint.iacr.org/2025/1741)
7. Solana Foundation. [Syscall reference](https://solana.com/docs/core/programs/syscall-reference)
8. Companion docs: "Post-quantum confidential balances on Solana: implementation design" and "Post-Quantum Confidential Transfers for Solana: A Design-Space Analysis" (shared separately)
