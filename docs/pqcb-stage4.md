# pqcb at Stage 4: system and costs

*Proposal · devnet demo · not audited · Every figure comes from [`bench/results.json`](../bench/results.json) (key named) unless it is marked [E], an estimate, or TBD-DEVNET, a devnet figure filled in from the Stage 4 devnet round · Plonky3 0.8.0 with two local proof-format changes (devnet demo only) · 4 KB = v1 transactions (4,096 B) · T / A / W = transfer / apply / withdraw*

pqcb is a devnet proof of concept, intended as the design basis for a mainnet product. Neither the programs nor the cryptography have been audited. Stage 4 hardens the program, SDK and site with no circuit, prover or verifier change: the deployed verifier `2UwaFCm4…6Fc14fnw9` is reused and only a new pqcb program is deployed (program ID: TBD-DEVNET). The system before Stage 4 is described in [`pqcb-stage3c.md`](pqcb-stage3c.md); everything there still holds except what this page changes.

## TL;DR

- **Problem and design.** Unchanged: Poseidon2 hash commitments, one zero-knowledge Plonky3 STARK per change, proved in the browser and verified on-chain across the upload transactions, X-Wing (ML-KEM-768 + X25519) channels. Same flow as Token-2022.
- **What Stage 4 adds.** Every non-proof byte an instruction logs or stores is bound into the proof's context. The account stores its balance opening encrypted under a seed-derived key, so the 24 words alone restore a wallet. An owner-set inbox policy (open, allow-list, closed). The first transfer to a recipient opens the channel inside the `Transfer`; the `OpenChannel` instruction is removed. The attack lab has six cases.
- **Cost on devnet (4 KB).** Transfer TBD-DEVNET transactions (TBD-DEVNET to a new recipient), apply TBD-DEVNET, withdraw TBD-DEVNET; one wallet approval and one signed wallet transaction per operation. Proof sizes and verifier compute are those of Stage 3c (same circuits and verifier): 33–45 KB, 3.3–4.8M CU per proof, 128 bits conjectured and 75 proven.

## What changed and why

| Change | What | Why | Decision |
|---|---|---|---|
| Context binds every byte | `ctx = keccak("pqcb/ctx/v2" ‖ program ‖ mint ‖ kind ‖ bound ‖ epoch ‖ aux)`, `aux = keccak("pqcb/ctx-aux/v2" ‖ len ‖ decryptable_state ‖ len ‖ payload ‖ len ‖ channel)` | A relayer or front-runner can no longer swap the recipient payload, the stored encrypted balance or the channel payload of a valid proof: the proof fails (`ProofInvalid`). `ctx` is a public value the circuit does not constrain, so binding more into it needs no circuit change | D-079 |
| On-chain encrypted balance | `decryptable_state` (68 B): nonce ‖ AES-256-GCM(b ‖ r) ‖ tag under HKDF-SHA256(seed, "pqcb/balance/v1" ‖ account), AAD label ‖ account ‖ C; written by Apply, Transfer and Withdraw and bound through `ctx` | Restore needs the seed only (the earlier design needed a separate backup of (b, r)); a tampered, copied or stale state is refused by the wallet | D-080 |
| Inbox policy | `SetInboxPolicy` (tag 18, owner Ed25519 signature): Open, AllowList (up to 4 sender owners) or Closed; checked on every transfer before the proof (`InboxClosed`, `SenderNotAllowed`) | Lets a holder refuse unsolicited notes. Owner-signed, so it rests on a classical key (documented as a known limitation) | D-081 |
| Channel opened by the first transfer | Optional channel buffer on `Transfer`; the `Transfer` logs `ChannelOpened` and its proof binds the payload. Tag 3 (`OpenChannel`) is removed and fails with `InvalidInstruction` | One wallet transaction for a first payment (was 2), and no Ed25519-signed path that logs a channel | D-082 |
| Site and docs copy | Current state only, no decision IDs or stage language on the site, 24-word restore in the demo, steps shown 1–10, attack counts from `ATTACKS` | Outsider perspective | D-083 |
| Demo fixes | Stranded rent recovered on reload and restart, readable errors, checked amounts, step 5 deposit explained | Exploratory-test findings | D-084 |
| Research section | `/research`: twelve pages on the design choices, security level, Plonky3 changes, transaction count, verification options, aggregation, migration, the native-verifier end state, other designs, ideas that do not work and proposed improvements | One place for the evidence behind the design, with primary sources linked | — |

## Implementation

Components are those of Stage 3c. Changed:

| Component | Where | Stage 4 change |
|---|---|---|
| pqcb program | `programs/pqcb` | ctx v2, `decryptable_state`, inbox policy, channel buffer on `Transfer`, tag 3 removed; account layout `pqcbACC3` |
| SDK, CLI | `sdk/`, `cli/` | Seals the payload and state before proving; `restoreAccount` from the seed; `setInboxPolicy`; first transfer uploads the channel payload; attack lab `payloadSwap` |
| Rust client | `clients/rust` | Re-exports the program's ctx functions; apply data `n ‖ deposit ‖ dstate` |
| Site | `apps/web`, `apps/docs` | Research section, landing strip, copy cleanup, permanent site-text audit |

**Accounts** (`programs/pqcb/src/state.rs`):

| Account | Contents |
|---|---|
| `MintConfig` (339 B) | Unchanged |
| `ConfidentialAccount` (700 B, was 502) | Stage 3c fields plus `decryptable_state` (68 B), inbox policy, allow-list count and up to 4 allowed sender owners (`stage4."4.A".confidential_account`). Rent-exempt minimum 5,762,880 lamports, was 4,384,800 (computed with the default rent, not read from a cluster) |

**Attack lab.** tamperedProof, replay, redirect, drain, tooFast and payloadSwap, each rejected with the expected error. Localnet: PASS, 6 attacks (`stage4."4.A".suite.attacks_cli`). Devnet: TBD-DEVNET (`attacks_devnet_v1` refreshed).

## Cost

### Localnet and LiteSVM (measured, Stage 4 program)

| | Before (Stage 3c) | Stage 4 | Key |
|---|---|---|---|
| Transfer instruction CU (LiteSVM) | 11,958 | 12,984 | `stage4."4.A".onchain_litesvm` |
| Withdraw instruction CU (LiteSVM) | 20,500 | 16,598 | same |
| Apply instruction CU (LiteSVM) | 11,939 | 12,559 | same |
| SetInboxPolicy CU (LiteSVM) | — | 2,526 | `stage4."4.A".cu_litesvm_stage4_test` |
| Transfer that opens a channel, pqcb instruction CU (localnet) | — | 16,057 | `stage4."4.A".e2e_localnet.after.transfer` |
| First transfer, channel transactions (localnet, legacy 1,232 B) | 3 | 2 | `stage4."4.A".restore_localnet` |
| First payment, wallet transactions signed (one-click, localnet) | 2 | 1 | `stage4."4.A".oneclick_localnet` |
| Max verifier CU in one transaction (LiteSVM) | 1,277,026 | 1,275,636 | `stage4."4.A".onchain_litesvm` |

Localnet uses legacy 1,232-byte transactions, so its transaction counts are not comparable with devnet's 4 KB counts.

### Devnet (4 KB)

Programs: pqcb TBD-DEVNET, verifier `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`.

| Operation | Txs | Max CU in one tx | Verify CU per proof | Proof bytes | Wallet net cost (lamports) | Approvals | Browser prove (ms) |
|---|---|---|---|---|---|---|---|
| Configure (once per account) | TBD-DEVNET | — | — | — | — | 1 | — |
| Deposit (public amount) | TBD-DEVNET | — | — | — | — | 1 | — |
| Apply deposit | TBD-DEVNET | TBD-DEVNET | 4.72–4.76M | TBD-DEVNET | TBD-DEVNET | 1 | 3,290 |
| Transfer, known recipient | TBD-DEVNET | TBD-DEVNET | 4.05–4.12M | TBD-DEVNET | TBD-DEVNET | 1 | 1,675 |
| Transfer, new recipient | TBD-DEVNET | TBD-DEVNET | 4.05–4.12M | TBD-DEVNET | TBD-DEVNET | 1 (1 tx signed) | 1,675 |
| Apply notes | TBD-DEVNET | TBD-DEVNET | 4.72–4.76M | TBD-DEVNET | TBD-DEVNET | 1 | 3,290 |
| Withdraw | TBD-DEVNET | TBD-DEVNET | 3.32–3.35M | TBD-DEVNET | TBD-DEVNET | 1 | 911 |

Sources:
- **Txs, wallet cost, approvals:** TBD-DEVNET (`oneclick_devnet_v1` from the Stage 4 round).
- **Max CU, proof bytes, configure and deposit:** TBD-DEVNET (`e2e_devnet_v1` from the Stage 4 round).
- **Verify CU per proof, prove time:** unchanged from Stage 3c (same circuits, prover and verifier): `stage3c."3c.3".kinds.*.verifier_cu_per_proof`, `stage3c."3c.3".browser_clean`.
- **Full `/demo` run:** TBD-DEVNET approvals and lamports (`demo_browser_devnet_*` from the Stage 4 round).

**Security.** Unchanged: 128 bits conjectured and 75 bits proven per circuit (`stage3c."3c.2".security_calculator`). Stage 4 changes no circuit, parameter or verifier.

## At 12 KB (projection)

Unchanged from Stage 3c: 4 / 5 / 4 verifier transactions on LiteSVM (`stage3c."3c.3".kinds.*.flows_12k`). 12 KB transactions are not active on any cluster.

## Future work and blockers

Unchanged from Stage 3c (aggregation, 12 KB transactions, proven 128 bits). The full list of proposed but untested improvements, ideas that do not work, and the native-verifier end state is on the site's Research section (`/research`).
