# Smaller pqcb proofs: P1, P2 and the salt question

*2026-12-22 · [M] measured, [E] estimate (method shown), [U] unverified (check named) · Plonky3 links point at `v0.8.0`, the version we use · 4 KB = today's v1 transaction cap, 12 KB = SIMD-0784 (PR closed unmerged 2026-12-22, moved to Discussion #787; not active) · T / A / W = transfer / apply / withdraw*

## TL;DR

- **P1 + P2 would save about 10–11.5 KB per proof, about −2 transactions per operation at 4 KB.** P1 is one salt per Merkle leaf; P2 commits R in the trace tree. Both change Plonky3. pqcb does not patch third-party code (D-049, D-058), so the path is an upstream request.
- **P1 is safe in principle:** the textbook hiding proof uses one fresh salt per leaf, however large the leaf. The 15 extra salts per quotient leaf cost about 4.1 KB and add no meaningful privacy.
- **Salt length sets privacy.** Ours is about 124 bits, slightly under Plonky3's 128-bit guidance. Raising it is expensive in today's layout and cheap under P1.
- **Stage 3 without P1/P2:** about −1 to −2 transactions at 4 KB, mostly from P3 (our code) [E].
- **Versus Token-2022 confidential transfers (ElGamal):** 1,120 B proof, about 8 transactions, about 0.23M CU, not post-quantum. About 30 % of a pqcb proof is zero-knowledge overhead [E]; P1 plus a longer salt would roughly halve it.

## What P1, P2 and P3 are

**P1: one salt per leaf (Plonky3).** `MerkleTreeHidingMmcs` salts **every matrix** ([hiding_mmcs.rs#L133-L146](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/hiding_mmcs.rs#L133-L146)). Same-height rows are then hashed into one leaf ([merkle_tree.rs#L636-L659](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/merkle_tree.rs#L636-L659)), so each of our quotient leaves holds 16 salts, all opened per query. P1 keeps one salt per hashed leaf (per height group): −4.1 KB [E].

**P2: R in the trace tree (Plonky3).** In ZK mode R gets its own Merkle tree after the quotient ([prover.rs#L352-L371](https://github.com/Plonky3/Plonky3/blob/v0.8.0/uni-stark/src/prover.rs#L352-L371)), with its own transcript step ([transcript.rs#L256-L263](https://github.com/Plonky3/Plonky3/blob/v0.8.0/uni-stark/src/transcript.rs#L256-L263)). That costs an extra path per query, about 5.9 KB of digests [M]. P2 commits R with the trace, changing prover, verifier and transcript order: −6.1 to −7.4 KB [E]. [#643](https://github.com/Plonky3/Plonky3/pull/643) gives no reason for the separate tree; its "for simplicity" refers to doubling the trace, doubling the quotient chunks and committing D base-field random polynomials instead of one extension-field R.

**P3: degree-≤4 Poseidon2 constraints (our code).** The x⁷ S-box (`circuits/src/poseidon2.rs:6-8`) gives degree-7 constraints and 16 quotient chunks. Auxiliary columns `y = (s + rc)³` bring every constraint to degree ≤ 4 and the quotient to 8 chunks. That saves −6.6 KB (−4.4 KB with P1) net of the extra columns, and lowers compute in the largest verifier units [E] (`tx-reduction.md`, P3 row). Same statement; the proof format changes, so it needs a new verifier program ID.

| Change | Bytes per proof | 4 KB, T / A / W | 12 KB |
|---|---|---|---|
| P1 | −4.1 KB | 15 / 16 / 14 | ~0 change |
| P1 + P2 | −10 to −11.5 KB | 14 / 14 / 12 | ~0–1 |
| P3 only | −6.6 KB | 14–15 / 15–16 / 13 | ~5–6 / 6 / 5 with C2 + Init/tail |
| P1 + P2 + P3 | ≈ 46 / 48 / 42 KB | **13 / 13 / 11** | ≈ 5 / 5–6 / 4–5 |

All [E] from the measured breakdown (`tx-reduction.md` §3, R4; `tx-size-12kb.md` §3.3). Today: 16 / 17 / 15 at 4 KB [M], 7–8 / 8 / 7 at 12 KB [M, LiteSVM], where compute sets the count.

## Is one salt per leaf enough? (evidence)

**Formal result.** Chiesa and Yogev, *Building Cryptographic Proofs from Hash Functions* (v1.2, [PDF](https://raw.githubusercontent.com/hash-based-snargs-book/hash-based-snargs-book/main/snargs-book.pdf)), Ch. 18, build the hiding Merkle tree with **one salt per leaf**, over an arbitrary leaf alphabet Σ. Lemma 18.6.1 bounds the advantage of a t-query attacker against the root:

> error ≤ ℓ·t / 2^s + ℓ·t / 2^(2σ)   (ℓ leaves, s-bit salt, σ-bit digest)

Lemma 18.6.3 (root plus q opened leaves) gives q·ℓ·t / 2^s + q·ℓ·t / 2^(2σ); with q = 14 queries that is about 3.8 bits more.

Both depend on salt length and leaf count, not leaf size. They build on [BCS16](https://eprint.iacr.org/2016/116), which Plonky3's salt docs cite ([hiding_mmcs.rs#L23-L28](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/hiding_mmcs.rs#L23-L28)).

**Implementations.**
- **libiop:** one leaf holds every oracle on a domain, with one 2λ-bit salt ([merkle_tree.hpp#L63-L75](https://github.com/scipr-lab/libiop/blob/a2ed2ec2f3e85f29b6035951553b02cb737c817a/libiop/bcs/merkle_tree.hpp#L63-L75), [merkle_tree.tcc#L25](https://github.com/scipr-lab/libiop/blob/a2ed2ec2f3e85f29b6035951553b02cb737c817a/libiop/bcs/merkle_tree.tcc#L25)).
- **Miden VM** ([PR #4296](https://github.com/0xMiden/miden-vm/pull/4296), open): "four fresh salt elements to each private leaf", with a written bound. It also commits its DEEP mask "alongside the chunks", a P2-like layout ([README#L230-L262](https://github.com/0xMiden/miden-vm/blob/22f4563aa9f1a07e3f8396a90a425a378a059d8a/crates/stark/vm/README.md#L230-L262)).

**Nothing in Plonky3 needs per-matrix salts.**
- Leaves are opened whole ([batch.rs#L75-L97](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/mmcs/batch.rs#L75-L97)), and salts are never reused.
- Matrices of other heights get their own digest ([merkle_tree.rs#L156-L167](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/merkle_tree.rs#L156-L167)), so P1 means one salt per height group.
- The per-matrix layout reuses the plain Merkle code via `HorizontalPair`. Neither [#450](https://github.com/Plonky3/Plonky3/issues/450) nor [#517](https://github.com/Plonky3/Plonky3/pull/517) gives a security reason for it.

**Effect.** The trace, R and FRI trees already have one salt per leaf and set the privacy level; P1 adds the quotient tree's leaves to the sum, about 1 bit [E]. This assumes Keccak behaves as a random oracle and salts are fresh CSPRNG output ([hiding_mmcs.rs#L30-L33](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/hiding_mmcs.rs#L30-L33)). A cryptographer should confirm "Lemma 18.6.3 with Σ = one height group's rows" against Plonky3's hiding design [U].

## Salt size: options and cost

**Guidance.** Salts protect privacy only. Binding, and so the 128 / 75-bit soundness rating, is independent of salt size (book §17.1, Lemma 17.1.1). `SALT_ELEMS = 4` (`circuits/src/config.rs:27`) at about 30.9 bits per BabyBear element gives **about 124 bits**.
- **Plonky3** asks for salt "at least the target security parameter" ([hiding_mmcs.rs#L27-L28](https://github.com/Plonky3/Plonky3/blob/v0.8.0/merkle-tree/src/hiding_mmcs.rs#L27-L28)).
- **Chiesa–Yogev §28.2:** s bits of salt give s bits of average-case and s/2 bits of worst-case hiding, so 128-bit worst-case needs 9 elements.

**Scaling.** Salt bytes per tree with k matrices are `16 × k × (4·E + 1) + 17`, with E salt elements. This matches the measured 289 B (k = 1) and 4,369 B (k = 16) for all three circuits [M].
- **Today's layout:** 4 trees with k = 1 plus the quotient tree with k = 16, so 5,525 B.
- **P1:** 5 trees with k = 1, so 1,445 B.

Transactions at 4 KB are `1 + ⌈(proof − 3,345) / 3,866⌉` (`tx-reduction.md`, which matched 30 measured flows), on devnet proofs of 59,324 / 64,892 / 54,620 B. Proof size varies by about ±2 KB, so each count is ±1.

| Salt elements (bits) | Layout | Salt bytes | Δ proof | Tx at 4 KB, T / A / W |
|---|---|---|---|---|
| 4 (124) | today | 5,525 | 0 | **16 / 17 / 15** [M] |
| 5 (155) | today | 6,805 | +1.3 KB | 16 / 18 / 15 |
| 8 (247) | today | 10,645 | +5.1 KB | 17 / 19 / 16 |
| 9 (278) | today | 11,925 | +6.4 KB | 18 / 19 / 16 |
| 4 (124) | P1 | 1,445 | −4.1 KB | 15 / 16 / 14 |
| 5 (155) | P1 | 1,765 | −3.8 KB | 15 / 16 / 14 |
| 8 (247) | P1 | 2,725 | −2.8 KB | 15 / 17 / 14 |
| 9 (278) | P1 | 3,045 | −2.5 KB | 15 / 17 / 14 |

All rows except the first are [E].
- **12 KB:** every row has a byte floor of 5–6, below the measured compute floor of 7–8 / 8 / 7, so salt size changes nothing [E].
- **Today's transfer count:** `instructions_devnet_v1` / `e2e_devnet_v1` give 16 (the e2e 19 includes 3 channel-open transactions). `e2e_devnet_v1_stage1` gives 17 (20 − 3) for a 61,244 B proof.

**Changing it** needs no patch: `SALT_ELEMS` is a const generic (`circuits/src/config.rs:27, :39`) that the verifier reads too (`bench/verifier-cu/streaming/src/config.rs:141`). The proof format changes, so a new verifier ID ships blue/green (D-041; `MintConfig` names its verifier, `programs/pqcb/src/state.rs:95`). The `vk_hash` label omits salt size and needs it added (`circuits/src/params.rs:99-112`). Balances are likely unaffected [U: full suite plus a devnet round]. Effort is days, bundled with P3 (ROADMAP rule 7).

**Options:**
1. Keep 4: zero cost, about 4 bits under the guidance.
2. Go to 5 with P3: meets 128-bit average-case for +0–1 transaction.
3. Go to 8–9 for 128-bit worst-case: +1–2 transactions in today's layout, but **cheaper than today** under P1.

## Risks and downsides

- **P1:** an unsalted height group leaks data while proofs still verify. Upstream treats hiding as fragile ([#2438](https://github.com/Plonky3/Plonky3/pull/2438)). The open issue [#2590](https://github.com/Plonky3/Plonky3/issues/2590) is about unmasked per-AIR LogUp terminals in `p3-batch-stark`, which pqcb does not use; it states "The trace, quotient and FRI masking are otherwise sound".
- **P2:** R enters the transcript before the constraint challenge; soundness of that is [U]. The hiding opening budget needs re-deriving ([hiding_pcs.rs#L152-L176](https://github.com/Plonky3/Plonky3/blob/v0.8.0/fri/src/hiding_pcs.rs#L152-L176)).
- **Both:** cryptographer sign-off and audit scope; fast-moving upstream code ([#2090](https://github.com/Plonky3/Plonky3/pull/2090), [#2580](https://github.com/Plonky3/Plonky3/pull/2580), [#2598](https://github.com/Plonky3/Plonky3/pull/2598), 0.9.0-rc.2); Plonky3-recursion expects R as its own commitment ([stark_layout.rs#L14](https://github.com/Plonky3/Plonky3-recursion/blob/3a69ba61f713c8400b14eb3d8f0e52caa13512c7/recursion/src/input_contract/stark_layout.rs#L14)) and one salt per matrix ([PR #484](https://github.com/Plonky3/Plonky3-recursion/pull/484)). Unlike pqcb's five patches (proofs identical, 5,286 cases, 0 mismatches), they change the proof format.

## Would Plonky3 do this upstream?

- **No proposal for P1 or P2.** A search of Plonky3 and Plonky3-recursion issues and PRs (salts, per leaf, `SALT_ELEMS`, hiding, randomization polynomial, ZK proof size) found none.
- **Main is unchanged.** [`0d80373`](https://github.com/Plonky3/Plonky3/blob/0d803737b681774186cd283b1fd2d8e493655c82/merkle-tree/src/hiding_mmcs.rs#L176) still salts per matrix and commits R separately.
- **The gain is generic.** It applies to every zero-knowledge uni-stark proof, but nothing written says it is planned.
- **Next step:** an upstream issue citing the book, libiop and the byte breakdown. Nothing has been posted.

## Stage 3 without Plonky3 changes

Q4 (fold the state change into the last verify transaction) and C1 (verifier compute cleanup) are done (D-039, D-040).

| Item | What it is | 4 KB | 12 KB | Effort |
|---|---|---|---|---|
| P3 | degree-≤4 Poseidon2, −6.6 KB | −1 to −2 | part of ~5–6 / 6 / 5 | 1–2 wk |
| C2 | parse proof sections in place (compute) | 0 | −1 | 1–2 wk |
| Init / tail | more verifier work in first and last tx | 0 | −1 / 0–1 | 3–5 d / 1–2 wk |
| P4 | blowup 256, 14 queries; −3.5 KB [M] | −1 | small | config; proving 2× slower [M] |
| P5 | fewer committed columns, ≈ −4 KB | −1 | small | 2–4 wk |
| Salt 5 elements | see salt table | +0–1 | 0 | days, bundled |

**Realistic total:** about 14–15 / 15–16 / 13 at 4 KB against 16 / 17 / 15 today, and about 5–6 / 6 / 5 at 12 KB against 7–8 / 8 / 7 [E].

## Comparison: today's Solana confidential transfers (twisted ElGamal)

**How it works.** Balances are twisted ElGamal ciphertexts over Ristretto255 ([elgamal.rs](https://github.com/solana-program/zk-elgamal-proof/blob/eac70cf565329e608b3d4b94458417434c0bfef7/zk-sdk/src/encryption/elgamal.rs#L1-L20)). A transfer carries equality (192 B), 3-handle validity (192 B) and U128 range (736 B) proofs (`solana-zk-sdk-pod` 0.1.2 `sigma_proofs.rs:13,28`, `range_proof.rs:30-31`), verified by the native ZK ElGamal Proof program at fixed 6,400 + 16,400 + 200,000 CU plus 3,300 per context close (`solana-zk-elgamal-proof-program` 4.3.2 `src/lib.rs:20-32`). The CLI stores proofs in context-state accounts (range proof via a record account, "Range proof too large…"), then sends the transfer and three closes ([command.rs#L1755-L1871](https://github.com/solana-program/token-2022/blob/23050008d15d60009e59f751df398b20ee801fa8/clients/cli/src/command.rs#L1755-L1871)): 8 transactions with `spl-token-cli` 5.3.0 (`pq-elgamal-replacement.md` §5.1).

**Status [M, read-only `getMultipleAccounts`, 2026-12-22]: enabled on both clusters.** The program rejects all instructions only while "disable" is active and "re-enable" is not (`solana-zk-elgamal-proof-program` 4.3.2 `lib.rs:175-187`; feature IDs in `agave-feature-set` 4.3.2 `lib.rs:1156, 1296-1302`). All three gates are active (enabled / disabled / re-enabled at slot):
- **Mainnet:** 315,792,000 / 347,760,000 / 424,224,000.
- **Devnet:** 346,032,000 / 388,368,000 / 455,760,000.

The disable followed a soundness bug ([post-mortem](https://solana.com/news/post-mortem-june-25-2025)) [U: bug details]. pqcb's devnet baseline with `spl-token-cli` 5.5.0 failed with "SigmaProof(PubkeyValidity, AlgebraicRelation)" (`baseline_token2022_ct_devnet`, 2026-12-15) [M, unresolved]. No open SIMD changes the program; SIMD-0153 introduced it.

| Per transfer | Token-2022 CT | pqcb today | pqcb + P3 | pqcb + P1 + P2 + P3 |
|---|---|---|---|---|
| Proof bytes | 1,120 (1,864 with context) | 59,324 [M] | ≈ 52.7 KB [E] | ≈ 46 KB [E] |
| Tx at 4 KB | 8 (CLI, built for 1,232 B legacy txs) | 16 [M] | 14–15 [E] | 13 [E] |
| Tx at 12 KB | no size change needed | 7–8 [M, LiteSVM] | ~5–6 with C2 [E] | ~5 [E] |
| Verify CU | ≈ 0.23M + transfer ix [U] | 6.49–6.55M [M, LiteSVM] | lower [E] | lower [E] |
| Transfers per 50M-CU block | ~200 [E] | ~7 [E] | ~7–8 [E] | ~8 [E] |
| Post-quantum | No: discrete log (Shor) | Yes, hash-based | Yes | Yes |
| Trusted setup | None | None | None | None |
| Hiding from | ElGamal randomness (DL-type assumption); sigma proofs "perfect zero-knowledge in the random oracle model" ([equality proof](https://github.com/solana-program/zk-elgamal-proof/blob/eac70cf565329e608b3d4b94458417434c0bfef7/zk-sdk/src/sigma_proofs/ciphertext_commitment_equality.rs#L8-L9)) | Merkle salts, R, random codewords (ROM) | same | same, fewer bytes |

**Link to salts.** A hash-based proof pays for hiding in bytes. Of the measured 58,364 B transfer, roughly 17.8 KB (about 30 %) is ZK overhead: salts 5,525 B, R tree 6,852 B, and about 5.4 KB of random-codeword columns. That excludes the ZK doubling of quotient chunks from 8 to 16 [E; check: prove once without ZK]. The overhead is about 16× ElGamal's whole proof. It falls to about 14 KB with P1 and 5-element salts, about 15 KB with 9-element salts, and about 8–9 KB with P1 + P2 [E]. The rest of the gap is soundness bytes (queries × Merkle paths), the price of hash-only security.

## FAQ

- **Does salt length change the 128 / 75-bit rating?** No; salts affect only privacy (book §17.1).
- **Is 124 bits breakable?** Not practically. With about 2^20 salted leaves per proof, the book's bound needs on the order of 2^100 hash calls [E], below the 128-bit target.
- **What does a quantum attacker change?** The book's analysis is classical. Quantum search could weaken salt hiding; no source quantifying it for this construction was found [U, cryptographer].
- **Would P1 block aggregation?** Today, yes: Plonky3-recursion reads per-matrix salts. Upstream adoption would carry over to recursion.
- **Why not keep ElGamal and add PQ later?** Ciphertexts on-chain today can be decrypted once discrete log falls (harvest now, decrypt later); later proof upgrades do not protect them.
- **Is ElGamal's privacy also only conjectured?** Its sigma proofs are perfect ZK in the ROM; its ciphertexts rest on a discrete-log-type assumption that Shor breaks. pqcb's hiding rests on the ROM for Keccak.

## Sources

- **Literature:** Chiesa & Yogev v1.2, §17.1, §18, §18.6 (Lemmas 18.6.1, 18.6.3), §28.2; BCS16.
- **Solana:** `solana-zk-sdk-pod` 0.1.2, `solana-zk-elgamal-proof-program` 4.3.2, `agave-feature-set` 4.3.2, token-2022 `2305000`, zk-elgamal-proof `eac70cf`, RPC feature accounts (2026-12-22).
- **Code:** Plonky3 `v0.8.0` and main `0d80373`; libiop `a2ed2ec`; Miden PR #4296 at `22f4563`; Plonky3-recursion `3a69ba6`.
- **pqcb:** `circuits/src/config.rs`, `circuits/src/params.rs`, `circuits/src/poseidon2.rs`, `programs/pqcb/src/state.rs`, `bench/verifier-cu/streaming/src/config.rs`, `bench/results.json`, `docs/research/tx-reduction.md`, `tx-size-12kb.md`, `pq-elgamal-replacement.md`, DECISIONS D-039 to D-041, D-049, D-058.
