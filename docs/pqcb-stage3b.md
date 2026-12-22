# pqcb at Stage 3b: system and costs

*Proposal · devnet demo · not audited · 2026-12-22 · Every figure comes from [`bench/results.json`](../bench/results.json) (key named) unless it is marked [E], an estimate from a named research note · Plonky3 0.8.0 · 4 KB = v1 transactions (4,096 B), live today · T / A / W = transfer / apply / withdraw*

pqcb is a devnet proof of concept, intended as the design basis for a mainnet product. Neither the programs nor the cryptography have been audited.

## TL;DR

- **Problem.** Token-2022 Confidential Transfers rest entirely on discrete log. A quantum computer breaks their confidentiality and their soundness at once, and ciphertexts published today can be decrypted later.
- **Design.** Balances are Poseidon2 hash commitments. Each change carries a zero-knowledge Plonky3 STARK, proved in the browser and verified on-chain across the upload transactions. Amounts travel over X-Wing (ML-KEM-768 + X25519) channels. Same flow as Token-2022.
- **Cost on devnet (4 KB).** Transfer 14 transactions, apply 14–16, withdraw 12. Proofs are 42–54 KB, verification takes 3.8–5.2M CU per proof, and each operation is one wallet approval. Security is 128 bits conjectured and 75 proven.
- **At 12 KB (projection).** The verifier needs 5 / 6 / 4 transactions on LiteSVM. SIMD-0784 is not active.

## The problem

Token-2022 Confidential Transfers use twisted ElGamal, sigma protocols and Bulletproofs, all of which rest on discrete log ([research paper](design/research-paper.md), Abstract). Shor's algorithm therefore breaks two things at once:
- **Confidentiality.** Ciphertexts already on-chain can be harvested now and decrypted later. Upgrading the proofs afterwards does not protect them.
- **Supply.** Pedersen binding falls, so commitments can be opened to other values and proofs forged.

Goals ([design](design/implementation-design.md)): amounts hidden from a harvest-now adversary, no inflation, post-quantum spend authority, bounded auditor exposure, and today's Solana limits. Addresses stay public, as in Token-2022.

## The approach and why

**Keep the account model and replace the cryptography.** Each account stores C = H(b ‖ r) (Poseidon2 over BabyBear, 8 elements, about 248 bits) and K = H(sk). Transfer, apply and withdraw each prove their transition in a small AIR, including knowledge of sk; no signature check is involved. No global tree: a transfer writes only the sender's and the recipient's accounts, so transfers to different recipients run in parallel.

**Why Plonky3.** The field, the hashes and the FRI parameters are all configurable. BabyBear products fit in 64-bit registers on SBF, and the verifier's Merkle hashing and Fiat–Shamir use Keccak-256 through the `sol_keccak256` syscall. Plonky3 was audited by Least Authority in 2024 ([design](design/implementation-design.md), Proof system).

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
| Streaming verifier | `bench/verifier-cu/streaming` | The Plonky3 0.8.0 `uni-stark` verifier, split into units and run across transactions (devnet `6n9qrRy7…DL7H`, SBPF v3) |
| SDK, CLI | `sdk/`, `cli/` | Proving, upload planning, one-click, channels, restore, disclosure |
| Auditor | `services/auditor` | Rebuilds balances from auditor payloads; `GET /reconcile` checks them against vault and D − W |

**Accounts** (`programs/pqcb/src/state.rs`):

| Account | Contents |
|---|---|
| `MintConfig` (339 B) | Underlying mint, vault, counters D / W, rate limit, auditor epoch and key hash, three vk hashes, and the verifier program ID |
| `ConfidentialAccount` (502 B) | C, K, viewing-key hash, A = H(k_a) and epoch, 8 fixed pending-note slots, applied count, pending deposits |
| Temporary accounts | The verify session (owned by the verifier) and the proof buffer (holds a key or channel payload on its way to the log). Both record a refund address and are closed when used |

**Statements.**
- *Transfer:* C_old = H(b, r), C_new = H(b − v, r'), cm = H(v, r_o), and `ct_aud` encrypts (v, r_o) under k_a with H(k_a) = A.
- *Apply:* opens the oldest n pending notes, which the program reads from the slots, and folds them plus deposits into C.
- *Withdraw:* proves the balance change for a public v.

Amounts are four 16-bit limbs with a borrow chain, so b − v cannot wrap. `ctx`, a digest of the program ID, mint, bound account and auditor epoch, is computed by the program and is a public input. A proof therefore cannot be redirected, replayed against a stale C, or consumed by another program. The devnet attack lab rejects tamperedProof, replay, redirect, drain and tooFast with the expected errors (`attacks_devnet_v1`, 5 / 5).

**Streaming verification.**
1. The client creates a verify session. `Init` (or `InitTail`) binds the circuit kind, the Keccak hash of the proof, its section table and the public values.
2. Each `WriteStep` writes one chunk and runs the units that are ready, within static per-unit CU bounds: T (transcript, challenges, PoW), Z (periodic columns at ζ), R / M (opened rows and Merkle multi-openings per input batch), C (constraints at ζ), F (FRI folds), P (commit-phase Merkle checks), H (keccak(proof) equals the hash bound at Init). Together they run every check of `p3_uni_stark::verify` exactly once (`streaming/src/units.rs`). The SDK planner (`planVerify`, `sdk/src/stream.ts`) picks the upload order.
3. When the session is Verified, the pqcb instruction checks the verifier ID, owner, kind, public values and authority, then CPIs `Consume`, which closes the session. When it fits, this instruction rides in the last chunk transaction.

The SDK reads the transaction size from the cluster's feature accounts, so a larger limit lowers the counts with no code change.

**Encryption** (`crypto/`, RustCrypto `x-wing` 0.1.1 as released, `draft-connolly-cfrg-xwing-kem-11`). Configure logs a 1,216 B X-Wing key. A first payment opens a channel: a seed-derived root wrapped under X-Wing and AES-256-GCM (1,169 B). Note keys ratchet as k_n = KDF(chain_n, cm). Each transfer then carries a 61 B sealed note for the recipient and a 48 B `ct_aud`, proved in-circuit to encrypt the true amount, for the auditor, who holds one channel per account per epoch. One k_n can be disclosed alone. No key is derived from an Ed25519 signature.

**One-click** (D-048, D-050). Per apply, transfer or withdraw, one wallet request funds a fresh Ed25519 session key with the exact budget (mostly session rent) and, on a first payment, pre-signs `OpenChannel`. The session key signs every upload and the final instruction, then sweeps the remainder back. Rent returns to the wallet as recorded refund address; `recoverAbandoned` closes abandoned accounts. The session key can only pay fees and rent; spend authority stays in the STARK.

## Plonky3: what is changed and what is built around it

pqcb does not patch or fork third-party code (D-049, D-058). The five patches below are the recorded exception. They apply only to the on-chain verifier build (`bench/verifier-cu/patches/`, `[patch.crates-io]`). The pqcb program, the prover and the SDK use unpatched crates.io 0.8.0.

| Crate | Change | Why |
|---|---|---|
| `p3-util` | Replaces `assume_init_ref` on a slice with the equivalent pointer cast | The call is unstable on the SBF toolchain's rustc 1.89 |
| `p3-uni-stark` | (a) Adds `verify_with_log_quotient_chunks`, which takes the quotient chunk count (an AIR constant) instead of re-deriving it symbolically; `verify` itself is unchanged. (b) Under `p3_hoist_zv`, evaluates Z_j(ζ) once per chunk domain. (c) Makes `prepare_opening_claims` and its companions `pub` | (a) Symbolic evaluation exceeds SBF's 64-frame call depth for apply and costs 5.6–9.4M CU elsewhere. (b) Saves compute with the same products. (c) Lets the units call these steps one at a time |
| `p3-keccak` | Under `p3_keccak_syscall`, `Keccak256Hash` goes through `sol_keccak256` | Far cheaper than Keccak in program code; same digest |
| `p3-matrix` | Under `p3_sparse_dot`, `columnwise_dot_product` skips zero entries | The periodic selector columns are sparse |
| `p3-challenger` | Under `p3_fast_pattern_hash`, writes the transcript-pattern bytes directly instead of through `format!` | `core::fmt` cost about a quarter of unit T. Byte equality is checked in CI |

A differential against the unpatched releases gave 0 mismatches: 5,187 native cases and 180 SBF cases (`stage3b."3b.4".gates`).

The following changes are in pqcb's own code, with Plonky3 used as released:

| Change | What | Why |
|---|---|---|
| Degree-4 Poseidon2 (D-067) | 16 auxiliary columns pin y = (s + rc)³ on S-box rows and 0 elsewhere. x⁷ is written as y²·x | Maximum constraint degree is 4, so the quotient has 8 chunks rather than the 16 a degree-8 AIR needs. That means smaller proofs and fewer verifier hashes, for the same statement |
| Per-kind parameters (D-068) | `params_for(kind)`: blowup 256, 14 queries (⌈(128 − 20) / 8⌉), 20-bit query PoW, 8-bit PoW at the batch, commit and OOD challenges, degree-5 challenge field, arity 8. Final polynomial 32 for T / A, 64 for W (one FRI round) | Fewer queries means fewer Merkle paths. The extra prover work is paid in the browser |
| Salt 5 (D-068) | `SALT_ELEMS` = 5 BabyBear elements, about 155 bits | Meets Plonky3's guidance that salt be at least the security target (`hiding_mmcs.rs`) |
| vk label v2 (D-068) | `keccak256("pqcb/vk/v2/{kind}/{label}")`. The label names the FRI and PoW parameters, queries, target, salt, random codewords, challenge degree and `AIR_REVISION` = 2 | Two configurations that can produce different proofs never share an identifier |
| Hand-written decoders (D-069) | `streaming/src/wire.rs` reads the postcard 1.2.0 layout directly, bounds-checked and panic-free. A parse differential over 839,489 cases found 0 mismatches (`stage3b."3b.3"`) | Removes serde overhead on SBF. There is one `unsafe` (`from_monty`, a checked transmute into `MontyField31`) |
| AIR built once per step (D-069) | `KindAir` is cached per `WriteStep` and shared by T, Z and C | Saves 28–38k CU per proof. Together with the decoders, verifier compute per proof drops 13–15 % (`stage3b."3b.3"`) |
| Stack split (D-070) | `Machine::eval` is split into five `#[inline(never)]` heap-backed section functions. The symbolic constraint dumps are byte-identical | The SBF frame limit is 4,096 B, and on SBPF v3 an oversized frame silently writes into the next one |
| `InitTail` (D-071) | Verifier tag 4. The proof's tail section lands in Init's transaction, so unit T starts in the first transaction | At 12 KB it saves one transaction for transfer and withdraw. At 4 KB it saves none, and the planner skips it. Forced once on devnet: Verified in 11 transactions (`inittail_devnet_stage3b`) |
| Plonky3 upgrade rule (D-072) | Any change to the `=0.8.0` pin must first rerun the parse, native and SBF differentials, each at 0 mismatches | Guards the `unsafe` layout assumption and the patches |

## Cost today (devnet, 4 KB)

Programs: pqcb `AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb`, verifier `6n9qrRy7XyEbqaMVMBDBquNssaabNuPfEyf2dTGNDL7H`.

| Operation | Txs | Max CU in one tx | Verify CU per proof | Proof bytes | Wallet net cost (lamports) | Approvals | Browser prove (ms) |
|---|---|---|---|---|---|---|---|
| Configure (once per account) | 3 | — | — | — | — | 1 | — |
| Deposit (public amount) | 1 | — | — | — | — | 1 | — |
| Apply deposit | 14 | 1,167,259 | 5.13–5.20M | 52,868 | 85,000 | 1 | 3,804 |
| Transfer, known recipient | 14 | 1,168,872 | 4.52–4.54M | 50,756 | 85,000 | 1 | 2,041 |
| Transfer, new recipient | 16 (2 channel) | 1,168,872 | 4.52–4.54M | 50,756 | 100,000 | 1 (2 txs signed) | 2,041 |
| Apply notes | 16 | 1,167,977 | 5.13–5.20M | 53,668 | 95,000 | 1 | 3,804 |
| Withdraw | 12 | 977,450 | 3.77–3.79M | 42,002 | 75,000 | 1 | 923 |

Sources:
- **Txs, wallet cost, approvals:** `oneclick_devnet_v1`. Counts include the pqcb instruction and channel transactions, not the wallet's funding transaction or the session's sweep. Wallet cost is fees only: the 142–172M lamports of session rent come back (`budget_lamports.peak_rent`).
- **Max CU, proof bytes, configure and deposit:** `e2e_devnet_v1`; their approvals: `demo_browser_devnet_stage3b`.
- **Verify CU per proof:** LiteSVM planned 4 KB flows, 5 proofs per kind (`stage3b."3b.3"`).
- **Prove time:** median of 5 runs, headless Chrome, one Web Worker, Apple M4 (`stage3b."3b.2".browser`); slower devices and phones are not measured.

Counts move by ±1 with proof size and with whether the pqcb instruction folds. Over 20 proofs per kind the verifier upload alone takes 13–14 / 14–15 / 11–12 transactions; all 540 flows Verified, at most 1,269,501 CU per transaction (`stage3b."3b.5"` `flows_4k`). A v1 transaction carries about 3.9 KB of proof (`chunk_bytes`), so bytes set the count at 4 KB. The full ten-step `/demo` costs 9 approvals and 11,472,525 lamports (`demo_browser_devnet_stage3b`).

**Security.** Plonky3 0.8.0's own calculator (`ConjecturedSecurity` / `ProvenSecurity`, gated in CI by `circuits/tests/security.rs`) gives each circuit **128 bits conjectured and 75 bits proven** at its own parameters (`stage3b."3b.2".kinds.*.security`). The conjectured figure rests on the Reed–Solomon proximity-gap conjecture. Keccak-256's collision input of 128 caps it, with no claimed margin. Proven 128 is deferred until aggregation makes its larger proofs affordable (D-056).

## At 12 KB (projection)

SIMD-0784 proposed 12,288-byte v1/v2 transactions with the 1.4M CU cap unchanged. Its PR #784 was closed unmerged on 2026-12-22 and continued as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787). 12 KB transactions are not active on any cluster, so these figures come from LiteSVM (devnet verifier build, devnet feature set, real CU and heap limits).

| | Transfer | Apply | Withdraw |
|---|---|---|---|
| Verifier txs, with `InitTail` | 5 | 6 | 4 |
| Flows run / Verified | 120 / 120 | 120 / 120 | 120 / 120 |
| Max CU in one tx | 1,266,571 | 1,270,137 | 1,233,832 |
| Proof bytes (mean of 20) | 50,001 | 53,228 | 41,816 |

Source: `stage3b."3b.5".kinds.*.flows_12k` and `proof_bytes_20`.

Verifier upload only: the pqcb instruction folds into the last transaction or adds one. Approvals stay at one, since the session key signs every upload. Wallet cost is not measured. Compute per proof is unchanged (`stage3b."3b.3"` 12 KB flows: 4.42–4.46M / 5.11–5.13M / 3.70–3.72M CU), so transfers per block are too.

## Future work and blockers

| Item | What it is | Estimated saving | Blocked on |
|---|---|---|---|
| One salt per Merkle leaf | `MerkleTreeHidingMmcs` salts every committed matrix, and same-height matrices are hashed into one leaf. Each quotient leaf therefore carries one salt per chunk, all opened at every query. The change keeps one fresh salt per hashed leaf (per height group), which is the construction the hiding proof assumes (Chiesa–Yogev Ch. 18) | −4.1 KB per proof [E] | An upstream Plonky3 change, since pqcb does not patch third-party code (D-049, D-058). No upstream proposal exists |
| Randomisation polynomial committed with the trace | In ZK mode Plonky3 commits the randomisation polynomial R in its own Merkle tree, so every query opens an extra authentication path. The change commits R in the trace tree, which alters the prover, the verifier and the transcript order | −6.1 to −7.4 KB per proof [E]. With the salt change, about −2 transactions per operation at 4 KB and little or none at 12 KB [E] | Same as above. The soundness of the new transcript order also needs a cryptographer's sign-off |
| Proof aggregation | An aggregator recursively combines many users' finished proofs with Plonky3-recursion, and Solana verifies one proof per batch | The combined proof is about 283 KB at any batch size (measured off-chain, non-ZK proxy). At a batch of 64, about 1.2 transactions per transfer at 4 KB and about 94 transfers per block, at proven 128 [E] | Upstream Plonky3-recursion: ZK inner proofs on BabyBear degree 5, the extra grinding proven 128 needs, a wider internal hash output, a security calculator for combined proofs, a final release (it depends on 0.9.0-rc.2), and an audit (D-057). Nothing is needed from Solana |

**Sources for the estimates.**
- Salt and R changes: [`p1-p2-plonky3.md`](research/p1-p2-plonky3.md). The research estimated them on a proof layout with a 16-chunk quotient. The current 8-chunk quotient halves the salted quotient matrices, so the salt saving on today's proofs is smaller. It has not been re-estimated. Neither change has a compute estimate.
- Aggregation: [`aggregation-proven128-path.md`](research/aggregation-proven128-path.md) §1 and §3, and D-057.

## Further reading

[Implementation design](design/implementation-design.md) · [research paper](design/research-paper.md) · [decisions](DECISIONS.md) · [roadmap](ROADMAP.md) · [research](research/README.md) · docs pages Proof system, Costs and limits, Known limitations (`apps/docs/content/`)
