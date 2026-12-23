# pqcb: system and costs

*Proposal · devnet demo · not audited · Every figure comes from [`bench/results.json`](../bench/results.json) (key named) unless it is marked [E], an estimate from a named research note · Plonky3 0.8.0 with two local proof-format changes (devnet demo only) · 4 KB = v1 transactions (4,096 B), live today · T / A / W = transfer / apply / withdraw*

pqcb is a devnet proof of concept, intended as the design basis for a mainnet product. Neither the programs nor the cryptography have been audited. The devnet demo runs two changes to Plonky3's proof format that no cryptographer has reviewed; the mainnet design basis stays the unmodified Plonky3 0.8.0 format ([Plonky3 changes](#plonky3-what-is-changed-and-what-is-built-around-it)).

## TL;DR

- **Problem.** Token-2022 Confidential Transfers rest entirely on discrete log. A quantum computer breaks their confidentiality and their soundness at once, and ciphertexts published today can be decrypted later.
- **Design.** Balances are Poseidon2 hash commitments. Each change carries a zero-knowledge Plonky3 STARK, proved in the browser and verified on-chain across the upload transactions. Amounts travel over X-Wing (ML-KEM-768 + X25519) channels. Same flow as Token-2022.
- **Cost on devnet (4 KB).** Transfer 12 transactions (13 to a new recipient), apply 12, withdraw 10. Proofs are 33–45 KB, verification takes 3.3–4.8M CU per proof, and each operation is one wallet approval. Security is 128 bits conjectured and 75 proven.
- **At 12 KB (projection).** The verifier needs 4 / 5 / 4 transactions on LiteSVM. SIMD-0784 is not active.

## The problem

Token-2022 Confidential Transfers use twisted ElGamal, sigma protocols and Bulletproofs, all of which rest on discrete log ([research paper](design/research-paper.md), Abstract). Shor's algorithm therefore breaks two things at once:
- **Confidentiality.** Ciphertexts already on-chain can be harvested now and decrypted later. Upgrading the proofs afterwards does not protect them.
- **Supply.** Pedersen binding falls, so commitments can be opened to other values and proofs forged.

Goals ([design](design/implementation-design.md)): amounts hidden from a harvest-now adversary, no inflation, post-quantum spend authority, bounded auditor exposure, and today's Solana limits. Addresses stay public, as in Token-2022.

## The approach and why

**Keep the account model and replace the cryptography.** Each account stores C = H(b ‖ r) (Poseidon2 over BabyBear, 8 elements, about 248 bits) and K = H(sk). Transfer, apply and withdraw each prove their transition in a small AIR, including knowledge of sk; no signature check is involved. No global tree: a transfer writes only the sender's and the recipient's accounts, so transfers to different recipients run in parallel.

**Why Plonky3.** The field, the hashes and the FRI parameters are all configurable. BabyBear products fit in 64-bit registers on SBF, and the verifier's Merkle hashing and Fiat–Shamir use Keccak-256 through the `sol_keccak256` syscall. Plonky3 was audited by Least Authority in 2024 ([design](design/implementation-design.md), Proof system); that audit does not cover pqcb's local changes.

| Rejected | Reason |
|---|---|
| Keep ElGamal, add PQ later | Harvested ciphertexts stay exposed; migration later needs a new program and reveals each amount once ([`stark-in-snark-and-migration.md`](research/stark-in-snark-and-migration.md)) |
| Lattice encryption or proofs | Not smaller in an account model, less mature, no Solana verifier ([`pq-elgamal-replacement.md`](research/pq-elgamal-replacement.md), [`pq-alternatives-2026-12.md`](research/pq-alternatives-2026-12.md)) |
| Note pool: global Merkle tree and nullifiers | One shared tree serialises transfers; a Merkle path per input enlarges proofs. Needed only to hide addresses ([design](design/implementation-design.md), Alternatives) |
| SNARK wrap (Groth16 or PLONK) for one-transaction verification | Not post-quantum, needs a trusted setup, and the wrap cannot be proved on the client ([`stark-in-snark-and-migration.md`](research/stark-in-snark-and-migration.md)) |
| Attester, TEE or server-side proving | Adds a trusted party, or a server that sees users' secrets ([ROADMAP](ROADMAP.md), Not doing) |
| Other PQ provers (zero-knowledge WHIR, Binius, Stwo, Winterfell) | Nothing published is smaller; ZK WHIR measured 105–135 KB for the commitment alone; Stwo's Merkle hashes have no syscall ([`pq-alternatives-2026-12.md`](research/pq-alternatives-2026-12.md), design) |

## Implementation

| Component | Where | What it does |
|---|---|---|
| Circuits | `circuits/` | One AIR for T / A / W: a 16-lane Poseidon2 state (one round per row), witness registers, bit accumulators for 64-bit range checks. 95 / 95 / 71 columns × 512 / 1,024 / 256 rows (`stage3b."3b.2".kinds`) |
| Prover | `prover/` → `sdk/wasm/` | Rust → WASM, one Web Worker. Proving is client-only |
| pqcb program | `programs/pqcb` | Accounts, vault, pool cap W ≤ D, rate limit, freeze. Rebuilds public inputs from its own state; consumes Verified sessions |
| Streaming verifier | `bench/verifier-cu/streaming` | The Plonky3 0.8.0 `uni-stark` verifier (with the two format changes), split into units and run across transactions (devnet `2UwaFCm4…6Fc14fnw9`, SBPF v3) |
| SDK, CLI | `sdk/`, `cli/` | Proving, upload planning, one-click, channels, restore, disclosure |
| Auditor | `services/auditor` | Rebuilds balances from auditor payloads; `GET /reconcile` checks them against vault and D − W |

**Accounts** (`programs/pqcb/src/state.rs`):

| Account | Contents |
|---|---|
| `MintConfig` (339 B) | Underlying mint, vault, counters D / W, rate limit, auditor epoch and key hash, three vk hashes, and the verifier program ID |
| `ConfidentialAccount` (700 B) | C, K, viewing-key hash, A = H(k_a) and epoch, 8 fixed pending-note slots, applied count, pending deposits, `decryptable_state` (68 B), inbox policy and up to 4 allowed sender owners. Rent-exempt minimum 5,762,880 lamports (computed with the default rent) |
| Temporary accounts | The verify session (owned by the verifier) and the proof buffer (holds a key or channel payload on its way to the log). Both record a refund address and are closed when used |

**Statements.**
- *Transfer:* C_old = H(b, r), C_new = H(b − v, r'), cm = H(v, r_o), and `ct_aud` encrypts (v, r_o) under k_a with H(k_a) = A.
- *Apply:* opens the oldest n pending notes, which the program reads from the slots, and folds them plus deposits into C.
- *Withdraw:* proves the balance change for a public v.

Amounts are four 16-bit limbs with a borrow chain, so b − v cannot wrap. `ctx` is computed by the program and is a public input, so a proof cannot be redirected, replayed against a stale C, or consumed by another program. It also binds every non-proof byte the instruction logs or stores (D-079):

```
ctx = keccak("pqcb/ctx/v2" ‖ program ‖ mint ‖ kind ‖ bound ‖ epoch ‖ aux)
aux = keccak("pqcb/ctx-aux/v2" ‖ len ‖ decryptable_state ‖ len ‖ payload ‖ len ‖ channel)
```

A relayer or front-runner that swaps the recipient payload, the stored encrypted balance or the channel payload of a valid proof gets `ProofInvalid`. The devnet attack lab rejects tamperedProof, replay, redirect, drain, tooFast and payloadSwap with the expected errors (`attacks_devnet_v1`, 6 / 6).

**Balance restore** (D-080). `decryptable_state` is nonce ‖ AES-256-GCM(b ‖ r) ‖ tag under HKDF-SHA256(seed, "pqcb/balance/v1" ‖ account). Apply, transfer and withdraw write it, so the 24 words alone restore a wallet. The wallet refuses a tampered, copied or stale state.

**Inbox policy** (D-081). `SetInboxPolicy` sets Open, AllowList (up to 4 sender owners) or Closed, checked on every transfer before the proof. It is authorised by the owner's Ed25519 signature, so it rests on a classical key.

**Streaming verification.**
1. The client creates a verify session. `Init` (or `InitTail`) binds the circuit kind, the Keccak hash of the proof, its section table and the public values.
2. Each `WriteStep` writes one chunk and runs the units that are ready, within static per-unit CU bounds: T (transcript, challenges, PoW), Z (periodic columns at ζ), R / M (opened rows and Merkle multi-openings per input batch: trace + R, then quotient), C (constraints at ζ), F (FRI folds), P (commit-phase Merkle checks), H (keccak(proof) equals the hash bound at Init). Together they run every check of the (patched) `p3_uni_stark::verify` exactly once (`streaming/src/units.rs`). The SDK planner (`planVerify`, `sdk/src/stream.ts`) picks the upload order.
3. When the session is Verified, the pqcb instruction checks the verifier ID, owner, kind, public values and authority, then CPIs `Consume`, which closes the session. When it fits, this instruction rides in the last chunk transaction.

The SDK reads the transaction size from the cluster's feature accounts, so a larger limit lowers the counts with no code change.

**Encryption** (`crypto/`, RustCrypto `x-wing` 0.1.1 as released, `draft-connolly-cfrg-xwing-kem-11`). Configure logs a 1,216 B X-Wing key. The first `Transfer` to a recipient opens the channel (D-082): a seed-derived root wrapped under X-Wing and AES-256-GCM (1,169 B), bound into the proof. Note keys ratchet as k_n = KDF(chain_n, cm). Each transfer then carries a 61 B sealed note for the recipient and a 48 B `ct_aud`, proved in-circuit to encrypt the true amount, for the auditor, who holds one channel per account per epoch. One k_n can be disclosed alone. No key is derived from an Ed25519 signature.

**One-click** (D-048, D-050). Per apply, transfer or withdraw, one wallet request funds a fresh Ed25519 session key with the exact budget (mostly session rent). The session key signs every upload and the final instruction, then sweeps the remainder back. Rent returns to the wallet as recorded refund address; `recoverAbandoned` closes abandoned accounts. The session key can only pay fees and rent; spend authority stays in the STARK.

## Plonky3: what is changed and what is built around it

pqcb's rule is to use third-party code as released (D-049, D-058). The demo builds Plonky3 0.8.0 with seven local changes, all patched copies in `bench/verifier-cu/patches/` applied through `[patch.crates-io]`:

- **Five verifier patches** (`p3-util`, `p3-uni-stark`, `p3-keccak`, `p3-matrix`, `p3-challenger`) change no proof or verdict. They make the on-chain verifier compile and run cheaply on SBF (an unstable call replaced, a verify variant that takes the quotient chunk count, Keccak through the syscall, a sparse dot product, transcript-pattern bytes written directly). A differential against crates.io (with only the two format changes applied) found 0 mismatches in 4,602 cases (`stage3c."3c.2".gates.refcheck`).
- **Two proof-format changes**, in the devnet demo only, under a recorded exception (D-075):
  - **One salt per Merkle leaf** (`p3-merkle-tree`, D-075). Plonky3 salts every matrix, and same-height matrices share a leaf, so each quotient leaf carried 8 salts. The change keeps one fresh salt per hashed leaf, the construction the hiding proof assumes (Chiesa–Yogev Ch. 18).
  - **The randomisation polynomial R committed in the trace tree** (`p3-commit`, `p3-fri`, `p3-uni-stark`, D-076). Plonky3 gives R its own tree, so every query opened an extra path. The change commits R with the trace, before the first challenge.

  They are built into the prover, the WASM and the verifier, and the vk labels end in `-lay2`. No cryptographer has reviewed them; the proofs no longer match upstream Plonky3, so they would not plug into future upstream aggregation; and every Plonky3 upgrade must re-apply them. The mainnet design basis stays the unmodified 0.8.0 format.

What each change does, why, what it improves (measured) and what it costs: the docs page **Plonky3 changes** (`apps/docs/content/concepts/plonky3-changes.md`), with the arguments in D-075 and D-076.

The following changes are in pqcb's own code:

| Change | What | Why |
|---|---|---|
| Degree-4 Poseidon2 (D-067) | 16 auxiliary columns pin y = (s + rc)³ on S-box rows and 0 elsewhere. x⁷ is written as y²·x | Maximum constraint degree is 4, so the quotient has 8 chunks rather than the 16 a degree-8 AIR needs. That means smaller proofs and fewer verifier hashes, for the same statement |
| Per-kind parameters (D-068) | `params_for(kind)`: blowup 256, 14 queries (⌈(128 − 20) / 8⌉), 20-bit query PoW, 8-bit PoW at the batch, commit and OOD challenges, degree-5 challenge field, arity 8. Final polynomial 32 for T / A, 64 for W (one FRI round) | Fewer queries means fewer Merkle paths. The extra prover work is paid in the browser |
| Salt 5 (D-068) | `SALT_ELEMS` = 5 BabyBear elements, about 155 bits | Meets Plonky3's guidance that salt be at least the security target (`hiding_mmcs.rs`) |
| vk label v2 (D-068, D-075, D-076) | `keccak256("pqcb/vk/v2/{kind}/{label}")`. The label names the FRI and PoW parameters, queries, target, salt, random codewords, challenge degree, `AIR_REVISION` = 2 and `PLONKY3_LAYOUT` = 2 (`-lay2`) | Two configurations that can produce different proofs never share an identifier |
| Hand-written decoders (D-069) | `streaming/src/wire.rs` reads the postcard 1.2.0 layout directly, bounds-checked and panic-free. Parse differential: 706,378 cases, 0 mismatches (`stage3c."3c.2".gates`) | Removes serde overhead on SBF. There is one `unsafe` (`from_monty`, a checked transmute into `MontyField31`) |
| AIR built once per step (D-069) | `KindAir` is cached per `WriteStep` and shared by T, Z and C | Saves compute in every step that evaluates constraints |
| Stack split (D-070) | `Machine::eval` is split into five `#[inline(never)]` heap-backed section functions | The SBF frame limit is 4,096 B, and on SBPF v3 an oversized frame silently writes into the next one |
| `InitTail` (D-071) | Verifier tag 4. The proof's tail section lands in Init's transaction, so unit T starts in the first transaction | Saves a transaction at 12 KB; at 4 KB it saves none, and the planner skips it |
| Unit cost bounds (D-073, D-077) | Static per-unit CU bounds: the maximum over 20 proofs per kind at four queries-per-fold settings, plus 6 % | The program cannot read its remaining CU on devnet |
| Plonky3 upgrade rule (D-072) | Any change to the `=0.8.0` pin must first rerun the parse, native and SBF differentials, each at 0 mismatches | Guards the `unsafe` layout assumption and the patches |

## Cost today (devnet, 4 KB)

Programs: pqcb `DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd`, verifier `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`.

| Operation | Txs | Max CU in one tx | Verify CU per proof | Proof bytes | Wallet net cost (lamports) | Approvals | Browser prove (ms) |
|---|---|---|---|---|---|---|---|
| Configure (once per account) | 3 | — | — | — | — | 1 | — |
| Deposit (public amount) | 1 | — | — | — | — | 1 | — |
| Apply deposit | 12 | 1,160,981 | 4.72–4.76M | 44,722 | 75,000 | 1 | 3,290 |
| Transfer, known recipient | 12 | 1,167,757 | 4.05–4.12M | 42,514 | 75,000 | 1 | 1,675 |
| Transfer, new recipient | 13 (1 channel) | 1,167,757 | 4.05–4.12M | 42,514 | 85,000 | 1 (1 tx signed) | 1,675 |
| Apply notes | 12 | 1,161,427 | 4.72–4.76M | 43,954 | 75,000 | 1 | 3,290 |
| Withdraw | 10 | 1,194,665 | 3.32–3.35M | 33,151 | 65,000 | 1 | 911 |

Sources:
- **Txs, wallet cost, approvals:** `oneclick_devnet_v1`. Counts include the pqcb instruction and channel transactions, not the wallet's funding transaction or the session's sweep. Wallet cost is fees only: the session rent comes back (`budget_lamports.peak_rent`).
- **Max CU, proof bytes, configure and deposit:** `e2e_devnet_v1`; its transfer is the first one, to a new recipient.
- **Verify CU per proof, prove time** (LiteSVM, 20 proofs per kind; median of 5 runs in headless Chrome on an Apple M4, slower devices not measured): `stage3c."3c.3".kinds.*.verifier_cu_per_proof`, `stage3c."3c.3".browser_clean`.
- **Full `/demo` run:** 9 approvals, 13,356,675 lamports, 6.56 min, 212 checks passed (`demo_browser_devnet_stage4`).

Counts move by ±1 with proof size and with whether the pqcb instruction folds. Over 20 proofs per kind the verifier upload alone takes 11–12 / 12 / 9–10 transactions; all 540 flows Verified, at most 1,289,977 CU per transaction (`stage3c."3c.3".kinds.*.flows_4k`). A v1 transaction carries about 3.9 KB of proof (`chunk_bytes`), so bytes set the count at 4 KB.

**Security.** Plonky3 0.8.0's own calculator (`ConjecturedSecurity` / `ProvenSecurity`, gated in CI by `circuits/tests/security.rs`) gives each circuit **128 bits conjectured and 75 bits proven** at its own parameters (`stage3c."3c.2".security_calculator`). The conjectured figure rests on the Reed–Solomon proximity-gap conjecture. Keccak-256's collision input of 128 caps it, with no claimed margin. The calculator models the FRI parameters and the batched-function count, which the two format changes leave unchanged; whether its Fiat–Shamir bound carries over unchanged to the moved R commitment is an open item for a cryptographer (D-076). Proven 128 is deferred until aggregation makes its larger proofs affordable (D-056).

## At 12 KB (projection)

SIMD-0784 proposed 12,288-byte v1/v2 transactions with the 1.4M CU cap unchanged. Its PR #784 was closed unmerged on 2026-12-22 and continued as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787). 12 KB transactions are not active on any cluster, so these figures come from LiteSVM (devnet verifier build, devnet feature set, real CU and heap limits).

| | Transfer | Apply | Withdraw |
|---|---|---|---|
| Verifier txs, with `InitTail` | 4 | 5 | 4 |
| Flows run / Verified | 120 / 120 | 120 / 120 | 120 / 120 |
| Max CU in one tx | 1,281,548 | 1,266,854 | 1,262,711 |
| Proof bytes (mean of 20) | 41,695 | 44,517 | 34,069 |

Source: `stage3c."3c.3".kinds.*.flows_12k` and `proof_bytes_20`.

Verifier upload only: the pqcb instruction folds into the last transaction or adds one. Approvals stay at one, since the session key signs every upload. Wallet cost is not measured. Compute per proof barely changes (12 KB flows: 4.01–4.06M / 4.66–4.69M / 3.32–3.33M CU, `stage3c."3c.3".kinds.*.verifier_cu_per_proof`), so transfers per block barely change either.

## Future work and blockers

| Item | What it is | Estimated saving | Blocked on |
|---|---|---|---|
| Proof aggregation | An aggregator recursively combines many users' finished proofs with Plonky3-recursion, and Solana verifies one proof per batch | The combined proof is about 283 KB at any batch size (measured off-chain, non-ZK proxy). At a batch of 64, about 1.2 transactions per transfer at 4 KB and about 94 transfers per block, at proven 128 [E] | Upstream Plonky3-recursion: ZK inner proofs on BabyBear degree 5, the extra grinding proven 128 needs, a wider internal hash output, a security calculator for combined proofs, a final release (it depends on 0.9.0-rc.2), and an audit (D-057). Recursion also expects upstream's proof format (one salt per matrix, R as its own commitment), so the demo's two format changes would have to be upstream first, or dropped. Nothing is needed from Solana |
| 12 KB transactions | v1/v2 transactions of 12,288 bytes with the 1.4M CU cap unchanged | 4 / 5 / 4 verifier transactions instead of 11–12 / 12 / 9–10 (LiteSVM projection above) | SIMD-0784: PR closed unmerged on 2026-12-22, continued as Discussion #787; not active on any cluster. The SDK picks up a larger limit from the feature accounts with no code change |
| Proven 128 bits | Plonky3's calculator gives 75 proven bits today. A degree-8 field with 32 queries reaches 128 / 128 | None: proofs grow to 125–148 KB (measured off-chain, `proven128_tier_offchain`), so each operation takes correspondingly more transactions | Aggregation, which makes the larger proofs affordable (D-056); also a session-layout change in the verifier |

**Sources for the estimates.** Aggregation: [`aggregation-proven128-path.md`](research/aggregation-proven128-path.md) §1 and §3, and D-057. Proven 128: [`proof-security-and-aggregation.md`](research/proof-security-and-aggregation.md) §4 and D-056.

## Further reading

[Implementation design](design/implementation-design.md) · [research paper](design/research-paper.md) · [decisions](DECISIONS.md) · [roadmap](ROADMAP.md) · [research](research/README.md) · [P1/P2 research note](research/p1-p2-plonky3.md) · docs pages Proof system, Plonky3 changes, Costs and limits, Known limitations (`apps/docs/content/`)
