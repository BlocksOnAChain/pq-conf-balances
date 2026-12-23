# System and costs

*Proposal · devnet demo · not audited · 2026-12-23 · Every figure comes from [`bench/results.json`](../bench/results.json) (key named) unless it is marked [P], a projection (arithmetic on named keys, formula shown), or [E], an estimate from a named research note · Plonky3 0.8.0 with seven local changes: five cost-only verifier patches and two proof-format changes (devnet demo only) · 4 KB = v1 transactions (4,096 B), live today · T / A / W = transfer / apply / withdraw*

pqcb is a devnet proof of concept, intended as the design basis for a mainnet product. Neither the programs nor the cryptography have been audited. The devnet demo runs two changes to Plonky3's proof format that no cryptographer has reviewed; the mainnet design basis stays the unmodified Plonky3 0.8.0 format ([Plonky3](#5-plonky3-all-seven-changes)). Stage 4 hardens the program, SDK and site with no circuit, prover or verifier change: the deployed verifier `2UwaFCm4…6Fc14fnw9` is reused and only a new pqcb program is deployed (`DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd`, `devnet_deploy_stage4`).

## TL;DR

- **Problem.** Token-2022 Confidential Transfers rest entirely on discrete log. A quantum computer breaks their confidentiality and their soundness at once, and ciphertexts published today can be decrypted later.
- **Design.** Balances are Poseidon2 hash commitments. Each change carries a zero-knowledge Plonky3 STARK, proved in the browser and verified on-chain across the upload transactions. Amounts travel over X-Wing (ML-KEM-768 + X25519) channels. Same flow as Token-2022.
- **What Stage 4 adds.** Every non-proof byte a proof-bearing instruction logs or stores is bound into the proof's context, so a swapped payload fails the proof. The account stores its balance opening encrypted under a seed-derived key, so the 24 words alone restore a wallet. An owner-set inbox policy (open, allow-list, closed). The first transfer to a recipient opens the channel itself; `OpenChannel` is removed. The attack lab has six cases, all rejected on devnet.
- **Cost on devnet (4 KB).** Transfer 12 transactions (13 to a new recipient, 1 of them a channel transaction; Stage 3c: 14 and 2), apply 12, withdraw 10. One wallet approval and one signed wallet transaction per operation. Proofs are 33–45 KB, verification takes 3.3–4.8M CU per proof. Security is 128 bits conjectured and 75 proven.
- **At 12 KB.** The verifier needs 4 / 5 / 4 transactions on LiteSVM. 12 KB transactions are not active on any cluster.
- **Native verifier syscall.** Saves no transaction at 4 KB (bytes bind); with 12 KB transactions it gives 4 / 4 / 3 [P]. No SIMD for it exists.

## 1. The problem

Token-2022 Confidential Transfers use twisted ElGamal, sigma protocols and Bulletproofs, all of which rest on discrete log ([research paper](design/research-paper.md), Abstract). Shor's algorithm therefore breaks two things at once:
- **Confidentiality.** Ciphertexts already on-chain can be harvested now and decrypted later. Upgrading the proofs afterwards does not protect them.
- **Supply.** Pedersen binding falls, so commitments can be opened to other values and proofs forged.

Goals ([design](design/implementation-design.md)): amounts hidden from a harvest-now adversary, no inflation, post-quantum spend authority, bounded auditor exposure, and today's Solana limits. Addresses stay public, as in Token-2022.

## 2. The approach and why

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
| One transaction per operation, or a native verifier syscall, as the plan | One 12 KB transaction leaves a proof budget of about 11.1 KB [P], against measured proofs of 33–45 KB; the in-program verifier needs at least 3 / 4 / 3 transactions on compute alone; 12 KB transactions are not active and no STARK-verify SIMD exists ([§8](#8-4-kb-vs-12-kb-transactions), [§9](#9-native-verifier-syscall-tommys-proposal-and-pqcb); research page [What does not work](../apps/web/content/research/what-does-not-work.md)). The design keeps one wallet approval per operation as the UX requirement and picks up larger transactions or a syscall when they exist |

## 3. What Stage 4 changed and why

The changes come from a comparison with the v1 design kit and a native-verifier design note (Tommy's proposal, 2026-12-18). The ideas adopted are protocol hygiene that needs no circuit change; the one-transaction premise was not adopted (§2).

| Change | What | Threat or gap it closes | Decision |
|---|---|---|---|
| Context binds every byte | `ctx = reduce_p(keccak("pqcb/ctx/v2" ‖ program ‖ mint ‖ kind ‖ bound ‖ epoch ‖ aux))`, `aux = keccak("pqcb/ctx-aux/v2" ‖ len ‖ decryptable_state ‖ len ‖ payload ‖ len ‖ channel)` (`programs/pqcb/src/verifier/mod.rs`) | Up to Stage 3c the recipient's sealed note was covered only by the session key's Ed25519 signature, so a quantum attacker on that key could swap it after proving and burn the value. Now a swapped payload, encrypted balance or channel payload fails with `ProofInvalid`; so does a proof made under the v1 label. `ctx` is a public value no constraint reads, so this needs no circuit change | D-079 |
| On-chain encrypted balance | `decryptable_state` (68 B) = nonce ‖ AES-256-GCM(b ‖ r) ‖ tag, written by Apply, Transfer (sender) and Withdraw and bound through `ctx` | Restore needed a separate backup of (b, r) next to the seed; losing it lost the funds. Now the seed alone restores, and a tampered, copied or stale state is refused by the wallet | D-080 |
| Inbox policy | `SetInboxPolicy` (tag 18, owner-signed): Open, AllowList (up to 4 sender owners) or Closed, checked on every transfer before the proof (`InboxClosed` 19, `SenderNotAllowed` 20); trailing bytes and duplicate entries rejected | A holder could not refuse unsolicited notes. The policy rests on the owner's Ed25519 key (liveness only, §10) | D-081 |
| Channel opened by the first transfer | Optional accounts 7 (channel buffer) and 8 (its refund address) on `Transfer`; the Transfer logs `ChannelOpened`, its proof binds the payload, and it closes the buffer. Tag 3 (`OpenChannel`) is removed and falls through to `InvalidInstruction` | The owner-signed `OpenChannel` let a quantum attacker on the owner key log bogus channels (also to Closed inboxes) and did not bind the buffer bytes. A first payment also needed 2 wallet transactions; now 1, and any wallet can fund it | D-082 |
| Sixth attack, `payloadSwap` | The attack lab swaps the sealed note after proving | Tests the D-079 binding on devnet: rejected with `ProofInvalid` (`attacks_devnet_v1`, 6 / 6) | D-079 |
| Site copy and backup | Current state only on the site; the demo backup is the 24 words; Wipe clears the stored words | Outsider-readable copy; no passphrase layer that only protected browser storage | D-083 |
| Demo fixes | Stranded rent recovered on load and Restart, readable errors, checked amounts, path-free WASM, privacy scan in the site build | Findings of an exploratory test of the live demo | D-084 |
| Research section | `/research`: twelve pages on the design choices, with primary sources, and a permanent site-text audit | One place for the evidence behind the design | D-085 |
| Badge placement | Badge on landing, demo and research, not on docs; the cryptographer-review statement on four disclosure places only | Consistent disclosure | D-086 |
| Site data refresh | Top-level devnet keys copied from the `*_stage4` keys; localnet keys keep the Stage 3c program's values (Stage 4 localnet figures are under `stage4."4.A"`) | Site matches the deployed program | D-087 |

## 4. Implementation

| Component | Where | What it does (Stage 4 change in bold) |
|---|---|---|
| Circuits | `circuits/` | One AIR for T / A / W: a 16-lane Poseidon2 state (one round per row), witness registers, bit accumulators for 64-bit range checks. 95 / 95 / 71 columns × 512 / 1,024 / 256 rows (`stage3b."3b.2".kinds`). Unchanged |
| Prover | `prover/` → `sdk/wasm/` | Rust → WASM, one Web Worker. Proving is client-only. **ctx v2 mirrored; prover WASM otherwise unchanged** |
| pqcb program | `programs/pqcb` | Accounts, vault, pool cap W ≤ D, rate limit, freeze. Rebuilds public inputs from its own state; consumes Verified sessions. **ctx v2, `decryptable_state`, inbox policy, channel buffer on `Transfer`, tag 3 removed, layout `pqcbACC3`** |
| Streaming verifier | `bench/verifier-cu/streaming` | The patched Plonky3 0.8.0 `uni-stark` verifier, split into units and run across transactions (devnet `2UwaFCm4…6Fc14fnw9`, SBPF v3). Not redeployed |
| SDK, CLI | `sdk/`, `cli/` | Proving, upload planning, one-click, channels, restore, disclosure. **Seals payload and state before proving; `restoreAccount` from the seed; `setInboxPolicy`; `findChannel`; attack `payloadSwap`** |
| Rust client | `clients/rust` | **Re-exports the program's ctx functions; `with_channel` replaces `open_channel`; apply data `n ‖ deposit ‖ dstate`** |
| Auditor | `services/auditor` | Rebuilds balances from auditor payloads; `GET /reconcile` checks them against vault and D − W |

**Accounts** (`programs/pqcb/src/state.rs`):

| Account | Contents |
|---|---|
| `MintConfig` (339 B) | Underlying mint, vault, counters D / W, rate limit, auditor epoch and key hash, three vk hashes, and the verifier program ID. Unchanged |
| `ConfidentialAccount` (700 B, was 502; discriminator `pqcbACC3`) | C, K, viewing-key hash, A = H(k_a) and epoch, 8 pending-note slots, applied count, pending deposits, 15 reserved bytes, then `decryptable_state` [68], `inbox_policy` u8, `allow_count` u8, `allowlist` [4 × 32] (`stage4."4.A".confidential_account`). Rent-exempt minimum 5,762,880 lamports, was 4,384,800, computed with Solana's default rent, not read from a cluster |
| Temporary accounts | The verify session (owned by the verifier) and the proof buffer (holds a key or channel payload on its way to the log). Both record a refund address and are closed when used |

**Statements.**
- *Transfer:* C_old = H(b, r), C_new = H(b − v, r'), cm = H(v, r_o), and `ct_aud` encrypts (v, r_o) under k_a with H(k_a) = A.
- *Apply:* opens the oldest n pending notes, which the program reads from the slots, and folds them plus deposits into C.
- *Withdraw:* proves the balance change for a public v.

Amounts are four 16-bit limbs with a borrow chain, so b − v cannot wrap. `ctx` (v2, §3) is computed by the program and is a public input; the verifier absorbs every public value into the Fiat–Shamir transcript before the first constraint challenge. A proof therefore cannot be redirected, replayed against a stale C, consumed by another program, or reused with different logged or stored bytes. The devnet attack lab rejects tamperedProof (`ProofInvalid`), replay (`StaleCommitment`), redirect (`WrongRecipient`), drain (`CapExceeded`), tooFast (`RateLimited`) and payloadSwap (`ProofInvalid`) (`attacks_devnet_v1`, 6 / 6).

**Streaming verification.** Unchanged from Stage 3c.
1. The client creates a verify session. `Init` (or `InitTail`) binds the circuit kind, the Keccak hash of the proof, its section table and the public values.
2. Each `WriteStep` writes one chunk and runs the units that are ready, within static per-unit CU bounds: T (transcript, challenges, PoW), Z (periodic columns at ζ), R / M (opened rows and Merkle multi-openings per input batch: trace + R, then quotient), C (constraints at ζ), F (FRI folds), P (commit-phase Merkle checks), H (keccak(proof) equals the hash bound at Init). Together they run every check of the (patched) `p3_uni_stark::verify` exactly once (`streaming/src/units.rs`). The SDK planner (`planVerify`, `sdk/src/stream.ts`) picks the upload order.
3. When the session is Verified, the pqcb instruction checks the verifier ID, owner, kind, public values and authority, then CPIs `Consume`, which closes the session. When it fits, this instruction rides in the last chunk transaction.

The SDK reads the transaction size from the cluster's feature accounts, so a larger limit lowers the counts with no code change.

**Encryption** (`crypto/`, RustCrypto `x-wing` 0.1.1 as released, `draft-connolly-cfrg-xwing-kem-11`).
- Configure logs a 1,216 B X-Wing key.
- **Channel.** The first transfer to a recipient carries a seed-derived root wrapped under X-Wing and AES-256-GCM (1,169 B, `e2e_devnet_v1.transfer_channel_payload_bytes`) in a channel buffer; the Transfer logs it as `ChannelOpened` and binds it through `ctx`. Note keys ratchet as k_n = KDF(chain_n, cm).
- **Per transfer.** A 61 B sealed note for the recipient and a 48 B `ct_aud`, proved in-circuit to encrypt the true amount, for the auditor, who holds one channel per account per epoch. One k_n can be disclosed alone.
- **Balance opening.** Key = HKDF-SHA256(salt "pqcb/v1", IKM seed, info "pqcb/balance/v1" ‖ account) (`crypto/src/lib.rs`, `balance_key`). The key is reused across updates, so each encryption takes a random 96-bit nonce (NIST SP 800-38D §8.2.2); aad = label ‖ account ‖ C, so a state copied from another account or for another commitment fails. The program stores the bytes opaquely; the wallet refuses to seal an opening that does not commit to C, and on restore requires H(b, r) = on-chain C.
- No key is derived from an Ed25519 signature.

**One-click** (D-048, D-050, D-082). Per apply, transfer or withdraw, one wallet request funds a fresh Ed25519 session key with the exact budget (mostly session rent). The wallet signs only the funding transaction, including on a first payment, so any wallet can fund it. The session key signs every upload, the channel buffer and the final instruction, then sweeps the remainder back. Rent returns to the wallet as recorded refund address; `recoverAbandoned` closes abandoned accounts, and the demo runs it on load and on Restart. The session key can only pay fees and rent; spend authority stays in the STARK.

## 5. Plonky3: all seven changes

pqcb's rule is to use third-party code as released (D-049, D-058). The demo builds Plonky3 0.8.0 with seven local changes, all patched copies in `bench/verifier-cu/patches/` applied through `[patch.crates-io]`. Stage 4 changes none of them.

**Five verifier patches.** They change no proof and no verdict; they make the on-chain verifier build and run cheaply on SBF. A differential against crates.io (with only the two format changes applied, so the formats match) found 0 mismatches in 4,602 corpus cases (`stage3c."3c.2".gates.refcheck`).

| Patch | Crate | Why | Measured effect |
|---|---|---|---|
| Unstable call replaced | `p3-util` (`apply_to_chunks`) | `assume_init_ref` is an unstable feature on the Solana toolchain's rustc 1.89 (E0658) | The verifier builds; nothing to measure |
| Verify variant with a pinned quotient chunk count, hoisted vanishing polynomial, public opening-claim helpers | `p3-uni-stark` | Plonky3 re-derives the chunk count on every call by a symbolic AIR pass, which exceeds the SBF call depth for apply; the streaming verifier needs the opening-claim steps as public functions | First on-chain measurement (older parameters): unmodified `verify` 20,414,118 CU for transfer and a call-depth failure for apply; with the variant 11,052,958 and 15,024,764 CU (`onchain_verifier_cu.instructions.{transfer,apply}.{unmodified_verify,precomputed_quotient_degree_variant}.total_tx_cu`) |
| Keccak through the syscall | `p3-keccak` | Keccak in program code costs far more than `sol_keccak256` | Pure-Rust Keccak build 38,993,536 CU for transfer vs 20,414,118 with the syscall (`onchain_verifier_cu.instructions.transfer.rust_keccak_build.total_tx_cu`) |
| Sparse dot product | `p3-matrix` | The periodic selector columns are mostly zero | Same sum with fewer multiplications; no separate measurement |
| Transcript-pattern bytes written directly | `p3-challenger` | `format!` took a large share of unit T on SBF | Same bytes (CI byte-equality test); no separate measurement |

**Two proof-format changes**, in the devnet demo only, under a recorded exception (D-075, D-076). Both are built into the prover, the WASM and the verifier; the vk labels end in `-lay2` (`config.vk_labels`).

- **P1: one salt per hashed Merkle leaf** (`p3-merkle-tree`, `hiding_mmcs.rs`).
  - *Why.* Plonky3 hashes the rows of all same-height matrices into one leaf but salts every matrix, so each quotient leaf carried 8 salts. The textbook hiding Merkle tree needs one fresh salt per leaf, whatever the leaf size (Chiesa–Yogev, *Building Cryptographic Proofs from Hash Functions*, Ch. 18, Lemmas 18.6.1 and 18.6.3).
  - *Upside.* −2,058 B of quotient salts per proof (`stage3c."3c.1".layout.quotient_salt_bytes_per_proof.delta`); mean proof −1,711 / −2,082 / −1,975 B (`stage3c."3c.1".kinds.*.proof_bytes_mean_delta_vs_3b5`); a cheaper quotient Merkle unit.
  - *Downside.* A missing or constant salt would still verify, so tests pin only the shape (one salt per group, bound into its leaf), not freshness.
  - *Open crypto item.* Applying Lemma 18.6.3 with a leaf made of one height group's rows is pqcb's reading of the book; no cryptographer has confirmed it for Plonky3's leaf hash.
- **P2: the randomisation polynomial R committed in the trace tree** (`p3-commit`, `p3-fri`, `p3-uni-stark`).
  - *Why.* Plonky3 gives R its own tree after the quotient, so every query opened an extra authentication path and salt. The change commits R as a second matrix in the trace tree, before the first challenge.
  - *Upside.* A further −6,595 / −6,629 / −5,772 B mean proof (`stage3c."3c.2".kinds.*.proof_bytes_mean_delta_vs_3c1`), and the sum of per-unit CU maxima −373,844 / −383,773 / −337,338 CU per proof (`stage3c."3c.2".kinds.*.baseline_3c1.sum_of_unit_max_cu_5_proofs` minus `.verifier_cu_per_proof.sum_of_unit_max_cu_10_proofs`).
  - *Downside.* The transcript order differs from upstream; the unit cost bounds were refit.
  - *Open crypto items.* Whether the Fiat–Shamir bound in Plonky3's calculator carries over unchanged to R moved before the first challenge, and whether opening two matrices under one salted leaf changes the hiding bound. The per-matrix hiding budget is still met.
- **Both.** No cryptographer has reviewed them. The proofs no longer match upstream Plonky3, so they would not plug into future upstream aggregation or recursion without the same changes upstream. Every Plonky3 upgrade must re-apply all seven changes and rerun the differentials at 0 mismatches.

**Combined effect** (both format changes vs the unmodified format, measured on LiteSVM, verifier upload only):

| | Transfer | Apply | Withdraw | Source |
|---|---|---|---|---|
| Mean proof bytes | −8,306 | −8,711 | −7,747 | `stage3c."3c.2".kinds.*.proof_bytes_mean_delta_vs_3b5` |
| Transactions at 4 KB, upstream → demo format | 13–14 → 11–12 | 14–15 → 12 | 11–12 → 9–10 | `stage3b."3b.5".kinds.*.flows_4k`, `stage3c."3c.3".kinds.*.flows_4k` |
| Transactions at 12 KB, upstream → demo format | 5 → 4 | 6 → 5 | 4 → 4 | `…flows_12k.txs_planned_init_tail` |

The full what / why / effect / downsides text per change is on the docs page **Plonky3 changes** (`apps/docs/content/concepts/plonky3-changes.md`) and in D-075 and D-076.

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

## 6. Cost today (devnet, 4 KB)

Programs: pqcb `DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd`, verifier `2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9`.

| Operation | Txs | Max CU in one tx | pqcb instruction CU | Verify CU per proof | Proof bytes | Wallet net cost (lamports) | Approvals | Browser prove (ms) |
|---|---|---|---|---|---|---|---|---|
| Configure (once per account) | 3 | — | — | — | — | — | 1 | — |
| Deposit (public amount) | 1 | 5,970 | — | — | — | — | 1 | — |
| Apply deposit | 12 | 1,160,981 | 12,508 | 4.72–4.76M | 44,722 | 75,000 | 1 | 3,290 |
| Transfer, known recipient | 12 | — | — | 4.05–4.12M | 42,514 | 75,000 | 1 | 1,675 |
| Transfer, new recipient | 13 (1 channel) | 1,167,757 | 15,995 | 4.05–4.12M | 42,514 | 85,000 | 1 (1 tx signed) | 1,675 |
| Apply notes | 12 | 1,161,427 | 12,504 | 4.72–4.76M | 43,954 | 75,000 | 1 | 3,290 |
| Withdraw | 10 | 1,194,665 | 16,517 | 3.32–3.35M | 33,151 | 65,000 | 1 | 911 |

Sources:
- **Txs, wallet cost, approvals:** `oneclick_devnet_v1` (`tx_count`, `wallet_net_cost_lamports`, `wallet_requests`, `wallet_transactions_signed`). Counts include the pqcb instruction and channel transactions, not the wallet's funding transaction or the session's sweep. Wallet cost is fees only: the 122–151M lamports of session rent come back (`budget_lamports.peak_rent`, 121,952,000–150,673,550).
- **Max CU, pqcb instruction CU, proof bytes, deposit CU:** `e2e_devnet_v1.steps[*]` (`verify_max_cu_per_tx`, `pqcb_instruction_cu`, `proof_bytes`, `compute_units`). The e2e transfer is a first transfer to a new recipient, so its pqcb instruction includes logging the 1,169 B channel payload and closing the buffer; there is no e2e figure for a known-recipient transfer. Configure and deposit approvals: `demo_browser_devnet_stage4.wallet_approvals`.
- **Verify CU per proof:** LiteSVM planned 4 KB flows, all transactions of one flow, 20 proofs per kind (`stage3c."3c.3".kinds.*.verifier_cu_per_proof.total_cu_flow_4k_planned_max_grid`). Same circuits and verifier as Stage 3c.
- **Prove time:** median of 5 runs, headless Chrome, one Web Worker, Apple M4 (`stage3c."3c.3".browser_clean.kinds.*.prove_ms_median`); same prover as Stage 3c. Slower devices and phones are not measured.

**Stage 3c → Stage 4 on devnet:**

| | Stage 3c | Stage 4 | Source |
|---|---|---|---|
| First payment to a new recipient (one-click) | 14 txs, 2 channel, 2 wallet txs, 90,000 lamports | **13 txs, 1 channel, 1 wallet tx, 85,000 lamports** | `oneclick_devnet_v1_stage3c` → `oneclick_devnet_v1` |
| Known recipient / apply / withdraw (one-click) | 12 / 12 / 10 | 12 / 12 / 10 | same |
| Proof bytes T / A (deposit, notes) / W (e2e) | 41,362 / 44,978, 44,210 / 33,535 | 42,514 / 44,722, 43,954 / 33,151 | `e2e_devnet_v1_stage3c` → `e2e_devnet_v1` |
| Max CU in one tx T / A (deposit, notes) / W | 1,150,858 / 1,160,961, 1,161,030 / 1,195,302 | 1,167,757 / 1,160,981, 1,161,427 / 1,194,665 | same, `verify_max_cu_per_tx` |
| pqcb instruction CU T (new recipient) / A (deposit, notes) / W | 11,945 / 11,903, 11,897 / 14,414 | 15,995 / 12,508, 12,504 / 16,517 | same, `pqcb_instruction_cu` |
| Channel transaction bytes (first transfer) | 1,968 in 2 txs | 1,588 in 1 tx | `transfer_channel_tx_bytes`, `transfer_channel_open_tx_count` |
| Session rent peak (refunded) | 121–148M | 122–151M | `oneclick_devnet_v1*.operations[*].budget_lamports.peak_rent` |
| Full `/demo` run (devnet round) | 9 approvals, 11,277,525 lamports, 5.90 min, 180 checks | 9 approvals, 13,356,675 lamports, 6.56 min, 212 checks | `demo_browser_devnet_stage3c` → `demo_browser_devnet_stage4` |
| Attacks on devnet | 5 / 5 rejected | 6 / 6 rejected | `attacks_devnet_v1_stage3c` → `attacks_devnet_v1` |

Proof sizes differ only because every proof is fresh (random salts and masks); counts move by ±1 with proof size and with whether the pqcb instruction folds. Over 20 proofs per kind the verifier upload alone takes 11–12 / 12 / 9–10 transactions; all 540 flows Verified, at most 1,289,977 CU per transaction (`stage3c."3c.3".kinds.*.flows_4k`). A v1 transaction carries 3.6–3.8 KB of proof (`e2e_devnet_v1.steps[*].chunk_bytes` 3,578–3,791), so bytes set the count at 4 KB.

The devnet-round `/demo` ran a local build of the devnet site against the Stage 4 program with the extra restart-recovery checks on (`demo_browser_devnet_stage4.source`); its abandoned-withdraw recovery found and recovered 117,994,225 lamports at a net loss of 449,600 (`.abandoned_recovery`). **Production run.** After the push, the same test ran once against the production site (pqcb-demo.vercel.app, program `DZRv2…`, verifier `2Uwa…`) with default settings: 196 passed / 0 failed, full run 6.68 min, 9 wallet approvals, run cost 13,341,675 lamports, attacks 6 / 6 rejected, restore from the 24 words passed (production check record; this run is not in `bench/results.json`). Its check count is lower because the restart-recovery checks run only on localnet or when enabled.

## 7. Localnet and LiteSVM (Stage 4 program, measured)

Localnet uses legacy 1,232-byte transactions, so its transaction counts are not comparable with devnet's 4 KB counts. The top-level localnet keys (`instructions`, `e2e_localnet`, `oneclick_localnet`, `restore_localnet`, `onchain`) still hold the Stage 3c program's values (D-087); the Stage 4 figures are below.

| | Before (Stage 3c program) | Stage 4 | Key |
|---|---|---|---|
| Transfer instruction CU (LiteSVM) | 11,958 | 12,984 | `stage4."4.A".onchain_litesvm` |
| Withdraw instruction CU (LiteSVM) | 20,500 | 16,598 | same |
| Apply instruction CU (LiteSVM) | 11,939 | 12,559 | same |
| SetInboxPolicy CU (LiteSVM) | — | 2,526 | `stage4."4.A".cu_litesvm_stage4_test` |
| Max verifier CU in one transaction (LiteSVM) | 1,277,026 | 1,275,636 | `stage4."4.A".onchain_litesvm` |
| Transfer that opens a channel, pqcb instruction CU (localnet) | 12,013 (no channel) | 16,057 | `stage4."4.A".e2e_localnet` |
| First transfer, channel transactions (localnet, legacy) | 3 | 2 | `stage4."4.A".e2e_localnet.transfer_channel_open_tx_count_*` |
| First transfer, all transactions (localnet, legacy) | 47 | 46 | `stage4."4.A".e2e_localnet.*.transfer.tx_count` |
| First payment, wallet transactions signed (one-click, localnet) | 2 | 1 | `stage4."4.A".oneclick_localnet` |
| Verifier transactions T / A / W (LiteSVM, legacy) | 51 / 55 / 42 | 52 / 55 / 41 | `stage4."4.A".onchain_litesvm.tx_count_legacy_1232_*` |

## 8. 4 KB vs 12 KB transactions

**Byte model.** An operation sends P + F + n·h bytes in n transactions of at most S bytes: P = proof bytes; h = 230 B overhead per upload transaction (3,866 B of proof per 4,096 B transaction); F = one-time bytes per operation (session creation, Init metadata and public values, the folded pqcb instruction).

- **F** = total tx bytes − P − n·h = 46,264 − 42,514 − 12·230 = **990 B** (T), 47,631 − 43,954 − 12·230 = **917 B** (A), 36,038 − 33,151 − 9·230 = **817 B** (W) [P], from `instructions_devnet_v1.*.{total_tx_bytes,tx_count}` and `e2e_devnet_v1.steps[transfer | apply (note) | withdraw].proof_bytes`. F includes the 68 B `decryptable_state`.
- **Bytes floor:** n = ⌈(P + F) / (S − 230)⌉. **Compute floor** (in-program verifier): ⌈verify CU / 1.4M⌉ = 3 / 4 / 3. The verifier's units are ordered, so the real count can exceed both floors.
- **Validation.** At 4 KB the bytes floor over the min / max of 20 proofs (`stage3c."3c.3".kinds.*.proof_bytes_20`) gives 11–12 / 12–13 / 9–10 against the measured 11–12 / 12 / 9–10 (the largest apply proof lands 15 B past the 12-transaction boundary once Stage 4's F is included). In the upstream format (`stage3b."3b.5".kinds.*.proof_bytes_20`) it gives 13–14 / 14–15 / 11–12, equal to the measured ranges.

**Transactions per operation** (demo format; [M] measured, key named; [P] byte model above):

| Scenario | Transfer | Transfer, new recipient | Apply | Withdraw |
|---|---|---|---|---|
| Today: 4 KB, in-program verifier | 12 [M] | 13 [M] | 12 [M] | 10 [M] |
| 8 KB, in-program verifier | not measured | not measured | not measured | not measured |
| 12 KB, in-program verifier | 4 [M] | 5 (4 [M] + 1 channel) [P] | 5 [M] | 4 [M] |
| Native verifier, 4 KB | 11–12 [P] | 12–13 [P] | 12–13 [P] | 9–10 [P] |
| Native verifier, 8 KB | 6 [P] | 7 [P] | 6 [P] | 5 [P] |
| Native verifier, 12 KB | 4 [P] | 5, or 4 with the channel inline [P] | 4 [P] | 3 [P] |

Today's row: `oneclick_devnet_v1`. 12 KB in-program row: LiteSVM, devnet verifier build and feature set, verifier upload only (`stage3c."3c.3".kinds.*.flows_12k.txs_planned_init_tail`); the pqcb instruction folds into the last transaction or adds one. In the upstream proof format: 13–14 / 14–15 / 11–12 at 4 KB [M], 5 / 6 / 4 at 12 KB [M], 5 / 5 / 4 with a native verifier at 12 KB [P].

**Reading.**
- At 4 KB, bytes bind: a native verifier alone saves no transaction.
- 12 KB alone does most of the work. A native verifier on top removes the compute floor and unit ordering, saving at most one more (apply 5 → 4, withdraw 4 → 3).
- Fees follow n: one-click fees fit (n + 3) × 5,000 lamports, plus 5,000 for closing a first transfer's channel buffer (`oneclick_devnet_v1.operations[*].wallet_net_cost_lamports`); a 12 KB transfer would cost about 35,000–40,000 [P].

**One transaction per operation.** One transaction must hold the proof plus the overhead and the one-time data: budget ≈ S − h − F.

| | Transfer | Apply | Withdraw |
|---|---|---|---|
| Budget at 12 KB [P] | **11,068 B** | 11,141 B | 11,241 B |
| Budget at 12 KB, first transfer with the 1,169 B channel inline [P] | 9,899 B | — | — |
| Budget at 4 KB [P] | 2,876 B | 2,949 B | 3,049 B |
| Measured proofs, demo format (min–max of 20) | 39,313–42,642 B | 43,570–45,490 B | 33,247–34,688 B |
| Measured proofs, upstream format (min–max of 20) | 47,395–51,236 B | 51,268–54,148 B | 40,593–42,770 B |

The gap is **3.0–4.1×** (demo format) and 3.6–4.9× (upstream format) [P]. Without a native verifier the compute floor (3 / 4 / 3) rules out one transaction at any size. The budget is slightly conservative: F includes session creation and Init metadata that a one-transaction design would not send.

**Solana status (December 2026).** 4,096 B v1 transactions (SIMD-0385) are activated. 8,192 B (SIMD-0742) is a draft. 12,288 B: PR #784 (SIMD-0784) was closed unmerged on 2026-12-22 and continued as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787); not active on any cluster. Sources and a how-to-verify list: research page [Why an operation takes several transactions](../apps/web/content/research/transaction-count.md).

## 9. Native verifier syscall (Tommy's proposal) and pqcb

Tommy's proposal (2026-12-18) describes a narrow `sol_stark_verify(vk_hash, public_inputs, proof)` syscall: constraints as data in immutable verifying-key accounts, field, extension, hash and FRI parameters fixed by the syscall, implemented in both Agave and Firedancer. **No SIMD for it exists** in the [SIMD repository](https://github.com/solana-foundation/solana-improvement-documents/tree/main/proposals) (proposals listing read 2026-12-23). The two are complementary: pqcb already provides everything except fast verification.

**What pqcb already provides:** the account model (commitment, spend-key hash, pending slots, pool cap, rate limit, freeze, parallel transfers), the three circuits, the browser prover, X-Wing channels with ratcheted note keys and a proved auditor ciphertext, the auditor service, context binding of every non-proof byte, seed-only restore, the inbox policy, one approval per operation, and a six-case attack lab.

**What the syscall would replace:**
- the streaming verifier program: ordered units with static CU bounds, 4.10M / 4.74M / 3.33M CU per proof (mean, `stage3c."3c.3".kinds.*.verifier_cu_per_proof.total_cu_flow_4k_planned_max_grid.mean`), replaced by one native call whose cost a SIMD would set (unmeasured);
- the five cost-only Plonky3 patches, the hand-written decoder, the stack split and the per-unit bounds;
- one program implementation of the verifier, replaced by an independent native implementation per validator client, which the program could check as a differential reference.

**What it does not change:**
- **Bytes bound the count at 4 KB.** Proofs stay 33–45 KB, so a native verifier saves 0 transactions at 4 KB (§8).
- **Session rent.** Any multi-transaction path needs a temporary account holding the whole proof: 122–151M lamports peak today, refunded (`oneclick_devnet_v1.operations[*].budget_lamports.peak_rent`).
- **Latency.** The uploads stay sequential transactions (end-to-end latency not measured).
- **Format fit.** The syscall's fixed parameters must match BabyBear degree-5, Keccak-256 and pqcb's FRI variant, or pqcb must port; its constraints-as-data format must express pqcb's AIR (degree-4 Poseidon2 with auxiliary columns, periodic columns). The two demo format changes must be upstream or dropped (+7.7–8.7 KB per proof).

**With 12 KB transactions as well:** 4 / 4 / 3 transactions (demo format), 5 / 5 / 4 (upstream format) [P, §8]. One transaction per operation would additionally need proofs of at most ~11.1 KB, which needs a smaller proof system or aggregation. Analysis: research page [The end state: a native verifier on Solana](../apps/web/content/research/native-verifier.md).

## 10. Security

**Proof security.** Plonky3 0.8.0's own calculator (`ConjecturedSecurity` / `ProvenSecurity`, gated in CI by `circuits/tests/security.rs`) gives each circuit, at its own parameters, **128 bits conjectured and 75 bits proven** (`security.circuits`, `stage3c."3c.2".security_calculator`). The conjectured figure rests on the Reed–Solomon proximity-gap conjecture; Keccak-256's collision input of 128 caps it, with no claimed margin. The calculator models the FRI parameters and the batched-function count, which the two format changes leave unchanged. Open items for a cryptographer: P1's use of Lemma 18.6.3, and P2's Fiat–Shamir and hiding bounds (§5). Stage 4 changes no circuit, parameter or verifier. Proven 128 is deferred until aggregation makes its larger proofs affordable (D-056).

**What Stage 4 closes.**
- **Post-quantum integrity of every logged or stored byte.** The recipient payload, the encrypted balance and the channel payload are bound through `ctx`; a quantum attacker who forges the session key's Ed25519 signature can no longer swap them (`ProofInvalid`; LiteSVM tests and devnet `payloadSwap`).
- **Channel opening** no longer rests on the owner's Ed25519 key: it is authorised by the transfer's proof, after the recipient's inbox check. The owner-signed path is gone (tag 3 → `InvalidInstruction`).
- **Seed-only recovery.** No separate opening backup to lose. The flip side: a seed thief can now read every note and spend, without anything else.

**What still rests on Ed25519.**
- **Owner-signed setup:** `ConfigureAccount`, `OpenAuditorChannel` and `SetInboxPolicy`. A quantum attacker on the owner key could change the inbox policy or the account's setup: a liveness effect only, no value moves and no amount is revealed (D-081).
- **Fee payers and one-click session keys:** liveness (censoring fee-paying transactions) until post-quantum fee payers exist.
- **Program upgrade and freeze authorities:** classical keypairs; a post-quantum or removed authority is not built.

**Not fixed.** An Open inbox still accepts 8 zero-value notes until the recipient applies them (a minimum transfer proved in-circuit needs a circuit change). With the demo open in two tabs, loading the second closes the first tab's running action (D-084).

## 11. Tests

| Test | Result | Source |
|---|---|---|
| cargo workspace (incl. `stage4_ctx_binding_decryptable_state_inbox`, `stage4_channel_opened_inside_transfer`) | 57 / 0 | `stage4."4.A".suite` |
| Verifier workspace, devnet `.so` | 34 / 0 | `stage4."4.A".suite.bench_tests_passed` |
| SDK unit | 73 / 73 | `stage4."4.C".sdk_tests` |
| LiteSVM flow (incl. `removed_open_channel_tag_rejected`) | 10 / 10 | `stage4."4.C".litesvm_flow_tests` |
| Localnet CLI attacks (6, incl. payloadSwap) and seed-only restore | PASS (restore after a demo-check fix) | `stage4."4.A".suite.attacks_cli`, `.restore_cli` |
| Devnet CLI: e2e, one-click, reconcile | PASS | `stage4."4.C".devnet_round` |
| Devnet attacks | 6 / 6 rejected | `attacks_devnet_v1` |
| Devnet `/demo` test (local devnet site build, restart recovery on) | 212 / 0 (1 rerun after a test-side fix, D-084) | `demo_browser_devnet_stage4` |
| Production `/demo` test (pqcb-demo.vercel.app) | 196 / 0, run once | production check record (not in `bench/results.json`) |
| Deployed program | On-chain dump equals the local build; verifier dump matches the Stage 3c record | `devnet_deploy_stage4` |
| Independent review of the Stage 4 program changes | Sound with should-fix items; all fixed before deploy (OpenChannel removal, stricter `SetInboxPolicy` parsing, Wipe clears words) | D-081, D-082, D-083 |

## 12. Future work and blockers

| Item | What it is | Estimated saving | Blocked on |
|---|---|---|---|
| Proof aggregation | An aggregator recursively combines many users' finished proofs with Plonky3-recursion, and Solana verifies one proof per batch | The combined proof is about 283 KB at any batch size (measured off-chain, non-ZK proxy). At a batch of 64, about 1.2 transactions per transfer at 4 KB, at proven 128 [E] | Upstream Plonky3-recursion: ZK inner proofs on BabyBear degree 5, the grinding proven 128 needs, a combined-proof security calculator, a final release, and an audit (D-057). Recursion expects upstream's proof format, so the two demo format changes would have to be upstream first, or dropped |
| 12 KB transactions | v1/v2 transactions of 12,288 bytes with the 1.4M CU cap unchanged | 4 / 5 / 4 verifier transactions instead of 11–12 / 12 / 9–10 (LiteSVM, §8) | SIMD-0784: PR closed unmerged on 2026-12-22, continued as Discussion #787; not active on any cluster. No pqcb code change needed |
| Native STARK-verify syscall | Tommy's proposal (§9) | Replaces ~3.3–4.8M CU of verification per proof; 0 transactions at 4 KB, 4 / 4 / 3 with 12 KB [P] | No SIMD; implementations in Agave and Firedancer; parameter and AIR-format fit (§9) |
| Proven 128 bits | Plonky3's calculator gives 75 proven bits today. A degree-8 field with 32 queries reaches 128 / 128 | None: proofs grow to 125–148 KB (measured off-chain, `proven128_tier_offchain`), so each operation takes correspondingly more transactions | Aggregation (D-056); also a session-layout change in the verifier |
| Minimum transfer in-circuit | A proved floor on v | Zero-value inbox spam costs 8 × `min_transfer` | Circuit change |
| Proof-authorised account setup | Fold `SetInboxPolicy`, `ConfigureAccount` and `OpenAuditorChannel` into a proof (for example the next spend's `ctx`) | No account change rests on Ed25519 | Design and a circuit or protocol change |
| Post-quantum admin and timelocked upgrades | Replace the classical upgrade and freeze authorities | Removes the remaining classical authority keys | Design; no PQ signature syscall today |
| Separate allow-list account | v1-style `AllowList {list}` account instead of 4 fixed entries | Allow-lists of any length | One more account per transfer |

**Sources for the estimates.** Aggregation: [`aggregation-proven128-path.md`](research/aggregation-proven128-path.md) §1 and §3, and D-057. Proven 128: [`proof-security-and-aggregation.md`](research/proof-security-and-aggregation.md) §4 and D-056. The untested items: research page [Proposed improvements](../apps/web/content/research/proposed-improvements.md) and D-081.

## 13. Further reading

[implementation design](design/implementation-design.md) · [research paper](design/research-paper.md) · [decisions](DECISIONS.md) (D-079 to D-087) · [roadmap](ROADMAP.md) · [repo research notes](research/README.md) · [P1/P2 research note](research/p1-p2-plonky3.md) · site research pages (`apps/web/content/research/`): [transaction count](../apps/web/content/research/transaction-count.md), [native verifier](../apps/web/content/research/native-verifier.md), [Plonky3 changes](../apps/web/content/research/plonky3-changes.md), [what does not work](../apps/web/content/research/what-does-not-work.md), [proposed improvements](../apps/web/content/research/proposed-improvements.md), [other designs](../apps/web/content/research/other-designs.md) · docs pages Proof system, Plonky3 changes, Costs and limits, Known limitations, Threat model (`apps/docs/content/`)
