# pqcb vs Helius Solana Privacy Rings: post-quantum confidential transfers

2026-12-18 · Research report (read-only; nothing built, nothing deployed, no transactions sent) ·
Proposal · devnet demo · not audited

> **Partly superseded.** This was the first comparison. Read [`pq-design-comparison.md`](pq-design-comparison.md)
> and [`single-tx-pq-transfer.md`](single-tx-pq-transfer.md) first; where they differ, they win.
> Known corrections to this report:
>
> 1. **Key derivation (§1 table, §3.1, §4).** The claim that a quantum attacker who recovers the
>    Ed25519 scalar can recompute the key-derivation signature is **wrong**: RFC 8032 signing also
>    uses the secret hash prefix, which the public key does not reveal (RFC 8032 §5.1.5–5.1.6).
>    Helius's signature-derived seed is not a harvest-now-decrypt-later hole on that basis. Our
>    independent-seed rule stays, for other reasons (see `single-tx-pq-transfer.md` R5).
> 2. **"TEE-signed proofs" wording (§2.1).** That wording is on Helius's Security page
>    (`privacy/security.md`, "Hardened Groth16 Proving"), not on the post-quantum page.
> 3. **PQ encryption.** Helius's in-progress PQ encryption (a public zolana branch) uses a one-time
>    ML-KEM key exchange per sender→recipient pair, the same channel idea as ours.
> 4. **Our status and numbers are pre-Stage 0 and pre-128-bit-fix.** The devnet demo now verifies
>    every proof on-chain (D-037); the 19 / 19 / 16 transaction counts and ~74 KB per transfer were
>    measured on localnet before the 128-bit fix.
>
> Everything here about Helius's future PQ design is our reading of their public plan, not their claim.

Labels: **[M]** measured in this repo · **[O]** read from chain (read-only RPC) · **[C]** confirmed in
code or official spec (file and line given) · **[H]** claimed by Helius docs, not confirmed by code ·
**[E]** my estimate (method given) · **[U]** unverified, with the check that would settle it.

Helius code read: `helius-labs/zolana` at `774de6e` (2026-12-18), shallow read-only clone, deleted
after reading. Helius docs read in raw markdown: `privacy/post-quantum.md`, `privacy.md`,
`concepts/{overview,architecture,utxo,encryption}.md`, `security.md`, `addresses.md`, `privacy/llms.txt`.

---

## TL;DR (for a team lead)

1. **The Helius page is a roadmap, not a design.** It promises three things:
   - ML-KEM-768 next to AES-256 for encryption, by 2026-12-31;
   - post-quantum signatures, following Solana's roadmap, by February 2027;
   - a move from Groth16/BN254 to "recursive STARKs" by 2027-03-31.

   There are no sizes, no CU figures, no circuit or verifier design, and no code for any of the three.
   **Today none of the three layers in Rings is post-quantum**:
   - encryption is X25519 + AES-256-CTR [C];
   - proofs are Groth16 over BN254 [C];
   - spend authority is Ed25519 [C];
   - the "TEE hardening" signature is secp256k1 [C].

2. **On our use case, PQ confidential transfers, our design is better.** It is post-quantum on all
   three layers, it is transparent (no trusted setup, no TEE, no attester), it proves on the client,
   and its keys are not derived from an Ed25519 signature. Rings fails each of these today, by its
   own spec. Our design already does what the Helius STARK milestone has to solve: a hash-based
   proof verified on Solana within the real limits. We measured 16–19 v1 transactions and at most
   1.27M CU per transaction [M].

3. **Rings is far better on cost, maturity and product breadth. Say this plainly.**
   - **Cost.** A Rings transfer takes 1 transaction, ~1.0–1.3 KB and ~140k CU [C/O]. Ours takes 19
     transactions, ~74 KB and ~6M CU [M]. That is ~40x the CU and ~60x the bytes.
   - **Maturity.** Rings has three audits, a 15-contribution trusted-setup ceremony, and a program
     live and in use on mainnet [O].
   - **Breadth.** Rings has an anonymity mode, CPI composability, a merge service, an address
     registry, and concurrent spends from one balance.

   That cost advantage comes entirely from Groth16 and elliptic curves. Rings loses it once it goes
   post-quantum, unless it wraps the STARK in a pairing SNARK, which would again not be PQ.

4. **Things worth borrowing (both small):**
   - replace our bespoke ML-KEM + X25519 combiner with the X-Wing hybrid KEM, the one Rings already
     uses for its prover channel;
   - add a "disclose one transfer" key export, which our ratchet keys already support.

   **Things to leave alone for this PoC:**
   - TEE attestation, server-side proving and Groth16: they conflict with our SPEC and our PQ goal;
   - signature-derived keys: the SPEC forbids them;
   - the UTXO/global-tree model: it is a SPEC change, and it is only worth it if we also want to hide
     sender and recipient.

---

## 1. Comparison table

| Axis | pqcb (ours) | Helius Rings today | Rings after its PQ roadmap |
|---|---|---|---|
| Status | Devnet demo (attestation build); on-chain STARK verifier on branch, localnet only [M]. *Since then: on-chain verification on devnet (D-037)* | Mainnet program deployed and active; devnet also live [O] (docs disagree with each other: `privacy/llms.txt`, last updated 2026-09-23, says "devnet only"; `addresses.md` lists mainnet [H]) | Proposed. Dates only, no design [H] |
| Confidentiality vs harvest-now-decrypt-later | **PQ.** ML-KEM-768 + X25519 hybrid, AES-256-GCM; hash commitments; random seed [C: D-014] | **Not PQ.** Note keys: X25519 ECDH → HKDF → AES-256-CTR [C: spec §AES Key derivation]; viewing key derived from an Ed25519 signature [C: spec §Solana wallet]; ring auditor key X25519 [C] | ML-KEM-768 added to encryption [H]. ~~Still exposed if keys keep deriving from the Ed25519 signature~~ **[Corrected, see note 1 at the top]** |
| Soundness (no forging or inflation) | **PQ.** Plonky3 STARK, Keccak/Poseidon2 [C]; **~99 bits conjectured / ~74 proven today, 128 conjectured after the param fix** [M] | **Not PQ.** Groth16 BN254 [C] + secp256k1 attester signature [C]; a quantum attacker breaks both | "Recursive STARKs" [H]; parameters, size and verifier unknown [U] |
| Spend authority | **PQ.** K = H(sk) proved in-circuit; Ed25519 only pays fees [C: SPEC] | **Not PQ.** Ed25519 owner signature [C] | Follows Solana PQ signatures [H] |
| Trusted setup | None (transparent) | Yes. Groth16 ceremony, 15 contributions per circuit [H, records linked] | None after STARKs, if the attester is dropped [U] |
| Trusted third party | None on the on-chain-verify branch [M]; the devnet build still uses an off-chain attestor (D-013) | **Helius attester signature required** on every default-ring proof; the program rejects proofs without it [C, O: devnet txs fail with 7091 `MissingAttestation`] | Unknown [U] |
| Where proving happens | Client only (WASM 0.42 s, native 0.25 s) [M] | Helius prover in an AWS Nitro enclave, GPU, "tens of ms" [H]. **The enclave sees the witness** (amounts, nullifier secret) [C: prover-server.md] | Unknown [U] |
| On-chain verification | Full STARK verify on-chain, streamed over 16–19 v1 txs, max 1.27M CU per tx, peak heap 214,800 B of 256 KiB [M] | Groth16 pairing + secp256k1 recover in 1 tx: `verify_groth16` 79,504 CU, whole transfer 140,380 CU [C: CU_BENCHMARK §17]; a sampled mainnet tx used 146,874 CU in 1,000 B [O] | A STARK is tens of KB [M, our data], so it cannot fit in one 4,096 B tx without a non-PQ wrapper [E] |
| Bytes per transfer | 73,982 B over 19 txs; proof ~67–69 KB [M] | 1,279 B for 2-in/4-out [H]; 1,000 B observed [O] | Unknown [U] |
| Throughput limit | No shared writable account for transfers (parallel), but ~6.06M CU each → **~8 per 50M-CU block network-wide** [E from M] | One tree account per transfer, so the 20M CU per-account limit applies [C: Agave] → **~142 per block per tree** (Helius says 86 using 12M; see §3.4); more trees scale it [H] | Unknown |
| Receive / concurrency | Pending chain capped at 8; Apply proof needed [C: D-008]; one in-flight spend per account (`StaleCommitment`) | No pending cap; balance split across UTXOs, which can be spent concurrently; merges needed past 40 inputs [H] | Same model [U] |
| Auditor / compliance | Threshold (2-of-3 in demo) per-epoch auditor; circuit proves the auditor payload encrypts the true amount; supply reconciliation [C: SPEC, D-014] | Default ring has none. Custom Rings: auditor X25519 key, "proven disclosure", freeze, co-signer, permanent delegate [C: spec] | Unknown |
| Privacy scope | Amounts and balances; addresses public (SPEC non-goal) | Asset and amount (confidential); optional sender/recipient anonymity in Custom Rings via relayer [H/C] | Same |
| Token-2022 / SPL | Wrapper with vault; SPL and Token-2022 accepted [C: `programs/pqcb/src/util.rs:18,150`] | Interface PDA escrow per mint; SOL, SPL, Token-2022 [H] | Same |
| Composability | Multi-tx session; state change rides the last verify tx; CPI from third-party programs not designed or tested [U] | CPI into SPP in one tx; "ZK programs" for private escrow [H]; swap example program in repo [C] | Unknown (multi-tx STARK would break single-tx CPI) [E] |
| Audits | None | Certora, OtterSec, zkSecurity (Aug–Nov 2026) [H, PDFs linked in repo] | — |

---

## 2. What Helius proposes and ships, exactly

### 2.1 The post-quantum page (official statement of their plan) [H]

| Component | Target | What it says |
|---|---|---|
| Encryption | 2026-12-31 | "combining AES-256 with ML-KEM-768"; addresses harvest-now-decrypt-later |
| Solana signatures | Feb 2027 | Follows Solana's roadmap; private txs "currently use Ed25519" |
| ZK proofs | 2027-03-31 | "transition from Groth16 proofs over BN254 to recursive STARKs"; Groth16 currently "hardened with TEE-signed proofs" **[Corrected, see note 2: that wording is on the Security page]** |

The page gives no proof system name, field, hash, security level, proof size, verifier design,
transaction count, CU figure or code. The STARK plan has no public code: grepping the repo at
`774de6e` for `stark|plonky` finds nothing relevant [C].

### 2.2 What the code and spec confirm today [C, zolana `774de6e`]

- **Model.** UTXO shielded pool: "Private Solana Token Accounts" in a shared state Merkle tree, with
  nullifiers. A UTXO commitment is a Poseidon hash of owner hash, asset, amount and a 31-byte
  blinding (`docs/spec.md` §UTXO; doc `utxo.md`). One circuit per input/output shape, 1–49 inputs.
- **Proofs.** Groth16 via `groth16-solana 0.3.1` (`Cargo.toml:120`), verified on-chain in the same
  transaction. `verify_groth16` costs 79,504 CU; a 2-in/2-out transfer costs 140,380 CU in total
  (`program-tests/shielded-pool/CU_BENCHMARK.md` §17).
- **Attestation ("hardened Groth16").** Spec §Proof Attestation:
  - The prover signs `SHA-256("zolana/attester/v1" || vk_delta_g2 || public_input_hash || proof)`.
  - "The only scheme is `Secp256k1`". The program checks it with `secp256k1_recover`
    (`programs/shielded-pool/src/instructions/verifier.rs:13,42,54`).
  - Stated purpose: "keeps a forged Groth16 proof (known setup trapdoor) from verifying … It does
    not cover circuit bugs."
  - The default build rejects every proof until the deployment's prover key is set.
  - On devnet, recent failed transactions carry error 7091 `MissingAttestation` [O].
- **Prover.** A Rust service in an AWS Nitro enclave (`docs/prover-server.md`).
  - The client attests the enclave, then encrypts the witness to it with HPKE using the X-Wing KEM
    (ML-KEM-768 + X25519).
  - KMS secrets travel over TLS with `X25519MLKEM768` only (`prover/prover-server/src/nitro/kms.rs:2,276-280`).
  - **This channel is the only post-quantum cryptography in the codebase today.** The spec says
    "Users can generate client side proofs as well" (§Architecture), but default-ring proofs without
    the attester signature are rejected. In practice, client proving needs Helius's attester.
- **Keys.** Spec §Shielded Keypair, §Derivation seed and §Solana wallet:
  - `derivation_seed := Ed25519_sign(signing_sk, derivation_message)`;
  - `nullifier_secret` and the X25519 `viewing_sk` are both expanded from that seed with HKDF;
  - spend authority is the Ed25519 signer, checked by the program or in-circuit.
- **Encryption.** Spec §AES Key derivation:
  - a per-transaction X25519 key is derived from `tx_viewing_secret` and the first nullifier;
  - `ECDH(tx_viewing_sk, recipient_viewing_pk)` → HKDF-SHA256 → AES-256-CTR;
  - integrity comes from recomputing the UTXO hash.
  - No ML-KEM in note encryption at `774de6e` (the ML-KEM-768 deadline is 13 days away).
- **Auditor.** Custom Ring config holds "the auditor X25519 key" (§create_ring_config).
  `ring_transact` "checks that the encrypted UTXOs decrypt under the ring auditor key" (§Instructions).

### 2.3 What the chain shows [O]

- `ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW` is an executable upgradeable program on mainnet
  (Agave 4.5.1) and on devnet.
- The mainnet state tree `777pvSGe…` has finalized transactions in the current minute.
- One sampled mainnet Rings transaction (`3uiYyfwk…`) used 1,000 bytes and 146,874 CU, single
  transaction, no error. Which instruction it was is not decoded [U]; decoding its data against the
  spec layout would settle it.

---

## 3. Detailed analysis

### 3.1 Confidentiality, including harvest-now-decrypt-later

**Ours.** The seed is random, never signature-derived (SPEC §Client crypto; D-014). Viewing keys
are hybrid ML-KEM-768 + X25519, notes use AES-256-GCM, and commitments are Poseidon2 hashes with
fresh randomness. Our proofs use `HidingFriPcs` (D-006). Breaking confidentiality requires breaking
ML-KEM **and** X25519, or the hash.

**Rings today.**
- Groth16 is zero-knowledge and the commitments are Poseidon hashes, so the proofs and commitments
  are not where it leaks.
- The leak is the ciphertexts: X25519 ECDH only. A recorded ciphertext plus a future discrete-log
  break recovers every amount [C].
- **[Corrected, see note 1 at the top: the next four points rest on a wrong premise.]**
  **The deeper problem is key derivation.** `viewing_sk` and `nullifier_secret` come from an
  Ed25519 signature over a fixed message [C]. The Ed25519 public key is on-chain. A quantum attacker
  who recovers `signing_sk` can recompute the signature, because RFC 8032 signing is deterministic,
  which is how the spec achieves its "reconstructs the keypair" property. From that the attacker
  re-derives every viewing key.
- **Adding ML-KEM-768 does not close this if the ML-KEM keys also derive from that seed.** The
  roadmap does not say how they will be derived [U]. Check: their ML-KEM key derivation, once it is
  published in `docs/spec.md`.
- This is exactly the risk our SPEC rule "Keys must not come from an Ed25519 signature" exists to
  prevent.

**Verdict.** Ours is PQ today. Rings is not. ~~Its roadmap item fixes the ciphertext layer but not
the key layer unless key derivation also changes.~~ **[Corrected, see note 1.]**

### 3.2 Soundness

**Ours.** Hash-only (Keccak-256 Merkle + transcript, Poseidon2 in the AIR). Honest caveat: today's
parameters are ~99–101 bits conjectured and ~74 bits proven by Plonky3's own calculator, not 128
[M, `pq-elgamal-replacement.md` §5.3]. The prepared fix (ext5, blowup 128, 16 queries, grinding) gives
128 conjectured at 62.5 KB [M]. Proven-128 costs ~141 KB [M].

**Rings today.** Groth16 over BN254 is forgeable by anyone who solves discrete log in the pairing
groups. The attester signature does not help against a quantum attacker:
- it is secp256k1 [C];
- its public key is a constant compiled into the program [C];
- Shor's algorithm recovers its private key the same way.

The attester defends against a *classical* leaked setup trapdoor, which is what their spec says it
is for [C]. The Helius page words it as an independent check "until the post-quantum transition".
That is accurate for setup-trapdoor risk, but not a quantum mitigation.

**Rings roadmap.** "Recursive STARKs" would be hash-based and PQ, but nothing is published.
Unanswered: field, hash, security level (conjectured or proven), and above all **how the final proof
is verified on Solana**. Our measurements show a single hash-based proof for these statements is
55–75 KB at 128-bit conjectured [M]. Recursion amortises proofs across many transfers. It does not
make one final STARK fit in one 4,096 B transaction: the prior survey found that sub-KB proofs come
only from Groth16/PLONK wrapping, which is not PQ [C, cited in `pq-elgamal-replacement.md` §5.2].
So Rings will need either a multi-transaction verifier like ours, an aggregator, or a non-PQ wrapper
[E]. Check: the design Helius publishes for the STARK milestone.

### 3.3 Trust assumptions

| Assumption | pqcb | Rings |
|---|---|---|
| Trusted setup | none | Groth16 ceremony (multi-party; honest if one of 15 contributors per circuit was honest) [H] |
| Attester / TEE | none on the on-chain-verify branch [M]. The devnet build uses an off-chain attestor (D-013), which the branch removes | Every default-ring proof needs Helius's attester signature [C] → **liveness depends on Helius's prover**; witness privacy depends on AWS Nitro + Helius's enclave image |
| Remote prover sees secrets | never (SPEC: "Proving runs on the client only") | the enclave decrypts the witness, which includes `nullifier_secret` (a "private proof input on every spend path" [C]) |
| Indexer | our event indexer rebuilds state from logs | Photon indexer; anyone can run one [H] |

Rings has a sound product reason for this: GPU proving in tens of ms. Its own alt-design notes say
P256 client proving "is too slow" (`docs/alt-designs/client_proof_generation.md`) [C]. For a
"best possible" PQ design, though, a TEE that sees the witness and gates liveness is a trust
assumption we should not import.

### 3.4 Limits, cost and throughput (Agave checked)

- **Per-transaction limits** [C, agave `v4.5.1` `program-runtime/src/execution_budget.rs`]:
  `MAX_COMPUTE_UNIT_LIMIT = 1_400_000` (l.26), `MAX_HEAP_FRAME_BYTES = 256 * 1024` (l.35). Our
  verifier fits: max 1,264,837 CU per transaction and peak heap 214,800 B [M]. The v1 transaction
  size of 4,096 B is per D-022 and the prior reports; Helius docs state the same limit [H].
- **Block and account limits** [C, `runtime/src/slot_params.rs`]:
  - `SLOT_PARAMS_200MS` base is 12M per account and 30M per block (l.175);
  - `cost_limits()` multiplies by 100/60 when `raise_block_limits_to_100m` is active (l.94-118);
  - the SIMD-0525 test pins 20M per account and 50M per block (l.363);
  - the prior report confirmed the gate is active on mainnet and devnet.
- **Helius's numbers are slightly off.** Their architecture page uses the 12M base and gets ~86
  transfers per block per tree. With 20M it is ~142 per block per tree (20M / 140k) [E].
- **Ours.** ~6.06M CU per transfer → ~8 transfers per 50M block network-wide [E from M]. Each
  transfer write-locks only its own session and then the two accounts, so there is no shared
  hotspot. But the per-transfer cost dominates.
- **Bottom line.** Rings is ~40x cheaper in CU per transfer, ~60x in bytes and 19x in transactions
  [C/O vs M]. All of that comes from elliptic-curve SNARKs, the thing that has to go. A PQ Rings
  will be in our cost class unless it aggregates. Recursive aggregation is also our own recommended
  scaling path (`pq-elgamal-replacement.md` §4.2) [E].

### 3.5 Account model and UX

- **Rings advantages.**
  - No pending cap.
  - Concurrent spends from one balance (multiple UTXOs).
  - Single-transaction UX.
  - Pay-by-Solana-address registry.
  - Anonymity option.
  - Multi-asset pool, where the asset is hidden too.

  These are real UX and product advantages [H/C].
- **Our advantages.**
  - Per-account commitments: no global tree, no nullifier set, no forester, no fragmentation or
    merges.
  - Same flow as Token-2022 Confidential Transfers.
- **Our weaknesses.**
  - Pending cap of 8 (D-008).
  - One in-flight spend per account.
  - 16–19 transactions per operation.

For the PoC scope (amounts-only privacy on a Token-2022-like flow), the account model is the right
fit and is what the SPEC mandates. A UTXO pool is worth it only if sender/recipient hiding becomes a
goal (implementation-design.md §Fallback).

### 3.6 Auditor and compliance

Both have proven disclosure: our circuit proves the auditor payload encrypts the true amount, and
Rings' `ring_transact` checks outputs decrypt under the auditor key [C both]. The differences:
- ours has threshold per-epoch keys plus continuous supply reconciliation;
- Rings has richer policy (freeze, co-signer, permanent delegate, allowlists) [H/C];
- Rings' auditor key is X25519, so it is not PQ [C].

Rings' per-transaction viewing key (disclose one transfer) is a neat selective-disclosure feature.
Our ratchet already yields a per-transfer key `k_n` (D-014), so we can match it cheaply (see §4).

### 3.7 Maturity and effort

- **Rings.** Three audits, a ceremony and mainnet deployment [H/O].
- **Ours.** Unaudited; the streaming verifier is not yet on devnet.
- **Effort to adopt Rings' approach for PQ.** There is nothing PQ to adopt today. Their PQ proof
  system does not exist publicly.
- **Effort for us to reach their feature breadth.** Large, and outside the SPEC.

---

## 4. What to borrow

Only items that improve our design on its own goals. Effort and impact are [E].

| # | Idea (from Rings) | Evidence in Rings | Effort | Impact | SPEC conflict? |
|---|---|---|---|---|---|
| 1 | **Use the X-Wing hybrid KEM (ML-KEM-768 + X25519) instead of our bespoke combiner.** D-014 says ours "follows the X-Wing idea; not a standardised combiner" | Prover channel derives its HPKE keypair "with the `DeriveKeyPair` of the X-Wing HPKE KEM" (`docs/prover-server.md` l.101); `hpke 0.15.2` features `mlkem`, `x25519` (`Cargo.toml:232`) | 3–5 days: crypto crate, WASM rebuild, test vectors, channel-open payload size re-measure | Medium. Removes custom crypto from the audit surface. X-Wing is an IETF Internet-Draft, not an RFC [U: check datatracker status before adopting] | No conflict (SPEC says ML-KEM + X25519 → HKDF). It changes the D-014 combiner, so **log a DECISIONS.md entry** |
| 2 | **"Disclose one transfer" key export.** Share `k_n` for a single note, as Rings' transaction viewing key decrypts only that transaction | Spec §Transaction Viewing Key; doc `encryption.md` §Selective Disclosure [C/H] | 1–2 days (SDK + CLI + docs page); no circuit or program change | Medium for the compliance story; low technical risk (the recipient checks the opening against cm, so a shared `k_n` reveals only that note) | Not in the SPEC → **deviation (addition), needs a DECISIONS.md entry** |
| 3 | Per-function CU profile table in docs, like their `CU_BENCHMARK.md` | §17 table [C] | ~1 day; numbers must come from `bench/results.json` (honesty rule) | Low–medium (reviewer credibility) | None if sourced from results.json |

**Deliberately not borrowed, with reasons:**
- **TEE attestation / remote GPU prover.** It conflicts with the SPEC ("Proving runs on the client
  only"). A remote prover sees the witness, the attester gates liveness, and secp256k1 adds no PQ
  value. Our on-chain verifier already removes the attestor (D-013 was the demo fallback).
- **Groth16 + trusted setup.** Not PQ; the very thing Helius is migrating away from.
- **Keys derived from an Ed25519 signature.** The SPEC forbids it. (§3.1's reasoning is corrected in note 1.)
- **UTXO pool / global tree / anonymity.** A SPEC architecture change, justified only if hiding
  sender and recipient becomes a goal. For mainnet planning, note the real UX wins: concurrent spends
  and no pending cap. Our answers are aggregation and a larger or batched Apply, already in the
  roadmap, not a model switch.
- **"Recursive STARKs".** Not a borrow: it is the same aggregation path our prior report already
  recommends (§4.2 there), and Helius has published nothing to copy.

**Where Helius could borrow from us** (useful if the team talks to them; not a recommendation to
engage): a measured on-chain STARK verifier on Solana within 1.4M CU per transaction, and
signature-independent PQ key derivation.

---

## 5. Measured vs claimed vs unverified

| Item | Status |
|---|---|
| pqcb tx counts 19/19/16, max 1,264,837 CU per tx, 73,982 B per transfer | [M] `bench/results.json` `instructions_localnet_v1` of the Stage 0 branch, before the devnet switch |
| pqcb ~6.06M CU per transfer, security 99/74 bits, fix to 128 conj. at 62.5 KB | [M] `pq-elgamal-replacement.md` |
| Rings transfer 140,380 CU; `verify_groth16` 79,504 CU | [C] `CU_BENCHMARK.md` §17 (mollusk replay, their benchmark) |
| Rings mainnet tx 1,000 B / 146,874 CU; program live on both clusters; devnet 7091 failures | [O] read-only RPC, 2026-12-18 |
| Rings 1,279 B for 2-in/4-out; "tens of ms" GPU proving; ~86 transfers per block per tree | [H]. The 86 is wrong by Agave's current limits (~142) [C/E] |
| Rings not PQ today (X25519, Groth16 BN254, Ed25519, secp256k1 attester; keys from an Ed25519 signature) | [C] zolana spec and code at `774de6e` |
| Rings ML-KEM by 2026-12-31, PQ signatures Feb 2027, recursive STARKs by 2027-03-31 | [H] roadmap only |
| Rings audits (3) and ceremony (15 contributions) | [H]. Audit PDFs and ceremony records are linked; not opened here [U: read the PDFs and `spr-ceremony` verification.json] |
| Whether ML-KEM keys in Rings will derive from the Ed25519-signature seed | [U]: check their spec once the ML-KEM change lands |
| How Rings will verify a STARK on Solana (txs, CU, wrapper) | [U]: check their STARK design when published |
| Whether pqcb instructions can be invoked via CPI by third-party programs | [U]: read `programs/pqcb/src` entry checks and add a LiteSVM CPI test |
| X-Wing standardisation status | [U]: IETF datatracker |

---

## 6. Sources

**Helius (official docs; claims marked [H]):**
- https://www.helius.dev/docs/privacy/post-quantum
- https://www.helius.dev/docs/privacy/security.md
- https://www.helius.dev/docs/privacy/concepts/architecture.md
- https://www.helius.dev/docs/privacy/concepts/utxo.md
- https://www.helius.dev/docs/privacy/concepts/encryption.md
- https://www.helius.dev/docs/privacy/concepts/overview.md
- https://www.helius.dev/docs/privacy/addresses.md
- https://www.helius.dev/docs/privacy/llms.txt

**Helius code** (https://github.com/helius-labs/zolana @ `774de6e`):
- `docs/spec.md` (§Abstract, §Architecture, §Shielded Keypair, §ViewingKey, §Transaction Viewing
  Key, §Derivation seed, §Solana wallet, §AES Key derivation, §SPP Proof, §Proof Attestation,
  §Instructions, §create_ring_config);
- `docs/prover-server.md`;
- `docs/alt-designs/client_proof_generation.md`;
- `programs/shielded-pool/src/instructions/verifier.rs`;
- `program-tests/shielded-pool/CU_BENCHMARK.md`;
- `Cargo.toml:120,232`;
- `prover/prover-server/src/nitro/kms.rs`.

**On-chain (read-only RPC, mainnet-beta and devnet public endpoints):**
- `getAccountInfo ring1GaLCuJnkUMVkX2JeZLTTX17wKsV4fZmPVzXANW`;
- `getSignaturesForAddress 777pvSGe5LaBd9nCczvE2FXEauiwtfGJ5XRpjKyniGor`;
- `getTransaction 3uiYyfwkYCnz5MmYRrMt4uHLYzMMjSUinRM1fSr2AZ8kytJr4g6daDoriPcuyAoneen6XuRjw3uHgPF218vKoAaQ`.

**Agave `v4.5.1`:** `program-runtime/src/execution_budget.rs:26,35`; `runtime/src/slot_params.rs:94-118,171-175,363`.

**This repo:**
- `SPEC.md` (§Summary, §System architecture, §Rules, §Circuits, §Client crypto);
- `docs/design/implementation-design.md`;
- `docs/DECISIONS.md` D-006, D-008, D-009, D-013, D-014, D-022;
- [`pq-elgamal-replacement.md`](pq-elgamal-replacement.md) (incl. its revision),
  [`proof-size-comparison.md`](proof-size-comparison.md), [`pq-verification-options.md`](pq-verification-options.md),
  the Stage 0 build report (summarised in D-035);
- `bench/results.json` (main at the time, and the Stage 0 branch).

Nothing was built.
