# Post-quantum confidential balances on Solana: implementation design

Dec 14, 2026 · @Gagi · updated 2026-12-21 for the design as built through Stage 2 (D-043); proof system updated 2026-12-22 for Stage 3b (D-067 to D-072)

## Summary

**Post-Quantum Confidential Balances is a wrapper confidential token that keeps today's account model and swaps its cryptography. Each account holds a hash commitment to its balance instead of an ElGamal ciphertext, and every change is proved by a small STARK built with Plonky3 and verified on-chain.** Measured on devnet, a proof is 42,002–53,668 bytes (`bench/results.json` `e2e_devnet_v1` `proof_bytes`), and a proof-bearing operation takes 12–16 transactions of 4,096 bytes on the live program (`oneclick_devnet_v1` `tx_count`, not counting the 2 channel-open transactions of a first transfer to a new recipient). The docs page Costs and limits shows every measured value.

- **Only Solana features that exist today or are pending.** We use v1 transactions (4,096 bytes) \[1\], the 1.4M CU budget, and the existing Keccak and SHA-256 syscalls. Nothing depends on a lattice proof verifier or on BN254.
- **Same user flow as Confidential Transfers:** configure, deposit, transfer, apply pending balance, withdraw.
- **No global Merkle tree.** Transfers to different recipients touch different accounts, so they run in parallel.
- **Post-quantum throughout.** Soundness and spend authorisation rest on hash functions. Confidentiality rests on X-Wing (ML-KEM-768 + X25519) and AES-256.
- **Plonky3 is the proof system**, because its field, hash and proof parameters can be configured: BabyBear, Poseidon2 inside the circuit, and Keccak-256 through the syscall for verification. A STARK has been verified on Solana at about 1.1M CU \[2\] for a small 4,437-byte statement. Our proofs are larger, so a streaming verifier checks them across the upload transactions, using at most 1,168,872 CU in any one transaction (measured on program `Anrhe…` with verifier `6n9q…`, `instructions_devnet_v1` `verify_cu`; D-034, D-035, D-073).

## Goals and non-goals

|  | Item |
| --- | --- |
| Goal | Amounts and balances stay hidden from an adversary who records the chain today and gets a quantum computer later |
| Goal | No one can create tokens: confidential supply never exceeds the tokens locked in the vault |
| Goal | Only the holder of a post-quantum spend key can move a balance |
| Goal | Auditors see what policy allows; a compromised auditor key exposes one epoch |
| Goal | Every instruction fits today's transaction size and compute limits, splitting across transactions where needed |
| Non-goal | Hiding sender and recipient addresses. They stay public, as in Confidential Transfers today |
| Non-goal | Changes to Token-2022 or the validator. The design ships as an ordinary program |

## How a transfer flows

A transfer writes to two accounts and the log, and nothing else. Transfers to different recipients therefore run in parallel, which a shared Merkle tree would not allow.

```text
Sender wallet (builds STARK, encrypts payloads) -> Verify session in the verifier program
   (proof chunks over several txs; each tx runs the verification steps that are ready)
   -> PQ token program (checks the session is Verified for these public values, checks C_old is current, binds recipient and mint)
        -> Sender account: C_old replaced by C_new (K = H(sk) proved in-circuit)
        -> Recipient account: cm stored in the next of 8 pending slots
        -> Transaction log: recipient payload (61 B), auditor payload (48 B)
             -> Auditor (threshold epoch key)   -> Recipient wallet (decrypts, checks cm, runs Apply)
```

The sender's proof replaces its balance commitment and stores a note commitment in the recipient's next pending slot. The recipient and the auditor read their payloads from the log. The recipient folds pending notes into its balance with Apply whenever it chooses.

## On-chain state

A confidential account is 502 bytes and the mint config 339 bytes (`ConfidentialAccount::LEN` and `MintConfig::LEN` in `programs/pqcb/src/state.rs`). The large post-quantum public keys live in transaction logs, and the account keeps only their hashes.

| Account | Fields | Size |
| --- | --- | --- |
| Mint config (one per wrapped asset) | Underlying mint; vault; deposit counter D; withdrawal counter W; rate limit and its window; auditor epoch and hash of the auditor's X-Wing key; freeze authority and authority (classical keypairs; a post-quantum smart account is not built); hashes of the three circuit verifying keys; the verifier program's address | 339 B |
| Confidential account (one per owner) | Balance commitment C; spend-key commitment K = H(sk); hash of the viewing key; auditor key commitment A and epoch; 8 pending-note slots; pending count; applied count; pending deposits; flags | 502 B |
| Verify session (temporary, owned by the verifier program) | Proof chunks and verification state for one instruction, plus the refund address that gets its rent; closed when the instruction consumes it | Sized to the measured proof |
| Proof buffer (temporary) | A viewing key or channel payload on its way to the log, plus its refund address; closed by the instruction that uses it | 81-byte header + data |
| Vault | Token account of the underlying asset, owned by the program | Standard |

The **pending slots** hold up to 8 incoming note commitments in arrival order, so the account never grows and can't be filled with dust; a ninth transfer is refused (`PendingFull`) until the owner applies. "Apply" proves the openings of the oldest n notes, folds them and an amount of pending deposits (at most the stored total) into C, and advances the applied count. The program reads those n commitments from the account itself and builds the proof's public inputs from them, so an Apply can't apply an entry twice, skip one or change their order, and notes and deposits that land while an Apply proof uploads stay pending for the next Apply. This replaced an earlier hash chain P' = H(P ‖ cm), which broke an Apply whenever a note or deposit arrived mid-upload (D-042).

## Instructions

Three instructions need a proof. Configure and Open channel need no proof but take several transactions, because the post-quantum key or channel payload goes through a buffer into the log; everything else is one transaction. The values below are measured on devnet with 4,096-byte transactions (`bench/results.json` `e2e_devnet_v1` and `instructions_devnet_v1`, a Stage 3b run on program `AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb`; Stage 1 to 3a values kept under `*_pre3b`). Proof size, and with it the count, varies per proof. The docs page Costs and limits has the full tables.

| Instruction | Proof | Proof bytes | Devnet txs | Max verifier CU in one tx |
| --- | --- | --- | --- | --- |
| Configure account (includes opening the auditor channel) | None | - | 3 | - |
| Open channel (first transfer to a counterparty) | None | - | 2 | - |
| Deposit | None: amount is public | - | 1 (486 B) | - |
| Transfer | Plonky3 STARK | 50,756 | 14 | 1,168,872 |
| Apply pending balance | Plonky3 STARK | 52,868–53,668 | 14–16 | 1,167,259–1,167,977 |
| Withdraw | Plonky3 STARK | 42,002 | 12 | 977,450 |

Proof chunks are written to a verify session of the streaming verifier program over as many transactions as needed; each chunk transaction also runs the verification steps that are ready, within the 1.4M CU limit, and the state change rides in the last one when it fits. Since Stage 3b the verifier also has `InitTail` (D-071): Init plus a tail chunk, the proof's last section, that lands in Init's transaction so the first verification unit can run there; the SDK uses it only when it saves a transaction. The SDK reads the transaction size from the cluster (D-040), so larger transactions lower these counts without a code change; 12,288-byte transactions were proposed in SIMD-0784, whose PR was closed unmerged on 2026-12-22 and continued as a discussion; they are not active on Solana \[3\], so they are not measured on a cluster.

Anyone can pay the fee for the upload, because authorisation is proved inside the STARK. The SDK uses this for one-click operations (D-048): for each apply, transfer or withdraw the wallet approves one request, which funds a freshly generated session key with the operation's exact budget; the session key signs every upload transaction and the final instruction, and sends its leftover back at the end. A first transfer to a new recipient opens the channel inside the `Transfer` itself: the session key uploads the channel payload to a buffer, the proof binds it through ctx, and no owner signature is needed (D-081). The verify session and the channel buffer record the wallet as their refund address, so their rent goes back to the wallet, and if the page closes mid-operation the wallet closes them itself (`recoverAbandoned`, D-050). No key is derived from an Ed25519 signature. Configure, `OpenAuditorChannel` and Deposit are not one-click: each is an owner-signed transaction.

**Per-transfer bytes (devnet, `e2e_devnet_v1` and `instructions_devnet_v1`)**

| Part | Bytes | Source |
| --- | --- | --- |
| Plonky3 STARK proof | 50,756 | `e2e_devnet_v1` transfer `proof_bytes` |
| Recipient payload: version byte, ratchet index, amount and randomness under AES-256-GCM | 61 | `SEALED_NOTE_LEN`, `crypto/src/lib.rs` |
| Auditor payload `ct_aud`: amount and randomness under the in-circuit cipher | 48 | `programs/pqcb/src/instructions/transfer.rs` |
| New sender commitment and pending note commitment | 64 | instruction data |
| **All 14 transactions of a transfer over an open channel** | **54,872** | `instructions_devnet_v1` transfer `total_tx_bytes` |
| The 2 channel-open transactions of a first transfer to a new recipient (1,169-byte payload) | 1,968 | `e2e_devnet_v1` `transfer_channel_tx_bytes` |

**What sets the proof size.** The published 4,437-byte proof \[2\] covered a very small statement. Our circuits open the value of every trace column at each query, and Merkle authentication paths dominate (D-010). The parameters, blowup 256 with 14 queries and proof-of-work grinding since Stage 3b (blowup 128 with 16 queries up to Stage 3a), keep the query count low (see Proof system). The table above is the Stage 3b devnet run; with the same proofs the verifier upload takes 14 / 14–15 / 12 transactions for transfer / apply / withdraw on LiteSVM at 4,096 bytes, proofs of 47,876–51,236 / 51,268–54,148 / 41,874–42,770 bytes (`bench/results.json` `stage3b."3b.2"` and `"3b.4"`); the devnet counts in the table include the pqcb instruction, which rides in the last upload transaction when it fits and takes its own transaction otherwise (`instructions_devnet_v1` `folded`).

## Circuits

There are three small circuits, with no Merkle paths. The in-circuit hash H is Poseidon2 over the STARK's field. The verifier's own Merkle commitments use the SHA-256 or Keccak syscall to keep compute down.

**Hash output size and range checks.** A Poseidon2 collision would let someone open a commitment to two balances, so commitments and the key commitment K use at least 8 BabyBear elements (about 248 bits). Twelve elements is the conservative option against quantum collision search; it costs a few more trace columns. Round counts follow the conservative published parameters; they have had no external review. Every addition and subtraction of amounts is range-checked to 64 bits, so no value can wrap around the field.

**Transfer.** Public inputs: old and new sender commitments, sender spend-key commitment K, output note commitment cm, auditor payload, auditor key commitment A, recipient address, mint. Binding the recipient and mint into the proof stops a front-runner from reusing it to redirect funds.

```latex
\begin{aligned}
C_{\text{old}} &= H(b \,\|\, r), \quad K = H(sk) \\
C_{\text{new}} &= H(b - v \,\|\, r'), \quad \mathsf{cm} = H(v \,\|\, r_o) \\
0 \le v &\le b < 2^{64} \\
\mathsf{ct}_{\text{aud}} &= \mathrm{Enc}_{k_a}(v \,\|\, r_o), \quad A = H(k_a)
\end{aligned}
```

**Apply pending balance.** Proves the openings of the oldest n pending notes, whose commitments the program takes from the account's slots, adds the deposit amount from the instruction (at most the stored pending deposits), then sets C\_new = H(b + Σv + deposit ‖ r') with the sum below 2^64. The owner may *skip* a note it cannot open. Skipped value is never credited, so a malicious sender can only burn its own funds and cannot block the account.

**Withdraw.** Proves C\_new = H(b − v ‖ r') for a public amount v and a public destination address. The program then checks W + v ≤ D before releasing tokens from the vault.

The program rejects any proof whose C\_old is not the account's current commitment. Replays and stale proofs therefore fail, the same way concurrent spends fail in Confidential Transfers today.

## Proof system

**Plonky3 is the proof system for all three circuits.** We chose it because the field, the hash functions and the FRI parameters can all be configured. That lets the verifier use Solana's built-in hash syscalls and lets proof size be traded against compute. Plonky3 was audited by Least Authority in 2024 \[7\], and the Miden VM moved its proving to Plonky3 \[8\].

| Setting | Choice | Why |
| --- | --- | --- |
| Library | Plonky3: AIR circuits with a FRI polynomial commitment | Configurable field, hash and FRI; audited; actively used |
| Field | BabyBear (31-bit), with a degree-5 extension for challenges (was degree 4; D-038). KoalaBear was not swept (D-011) | Products fit in 64-bit registers on Solana, so no 128-bit emulation is needed |
| Hash inside the circuit | Poseidon2 over the field | Standard arithmetic-friendly hash for small fields |
| Constraint degree | 4: one auxiliary column per Poseidon2 lane holds the cube of the S-box input, so x⁷ is written y²·x; 8 quotient chunks; trace widths 95 / 95 / 71 (D-067, Stage 3b; degree 8 and 16 chunks before) | Fewer quotient chunks, so a smaller proof and less verifier compute |
| Hash for the verifier's Merkle checks and Fiat-Shamir | Keccak-256 through `sol_keccak256` | Priced the same as SHA-256 today: 85 CU, plus the larger of 10 CU or 1 CU per 2 bytes per input slice \[9\]. The proposed Keccak-p1600 syscall (SIMD-0579) should lower it further \[4\]. Switching to SHA-256 is a configuration change |
| FRI settings | Per circuit (`circuits/src/params.rs` `params_for`; D-068): blowup 256, 14 queries, folding arity 8, final polynomial 32 for transfer and apply and 64 for withdraw; 20 bits of proof-of-work grinding before the queries and 8 bits each before the batch-combination, FRI-commit and out-of-domain challenges. Merkle-leaf salts of 5 BabyBear elements. Up to Stage 3a: one set for all circuits, blowup 128, 16 queries, 4-element salts (D-038, D-039) | Fewer queries, which means a smaller proof and fewer hashes |
| Circuit identifier | `vk_hash = keccak256("pqcb/vk/v2/{kind}/{label}")`, the label naming every parameter, the salt size, the random codewords, the challenge degree and the AIR revision (D-068; v1 named the parameters only) | Two configurations that can give different proofs never share an identifier |
| Security target | 128-bit conjectured, checked with Plonky3's own calculator in CI (`circuits/tests/security.rs`); proven level recorded separately (75 bits for every circuit at its own parameters; D-038, D-068) | Stated up front so auditors can check it |
| Fiat-Shamir transcript | Plonky3's own challenger, never hand-written | Both ZK ElGamal bugs were omissions from the Fiat-Shamir transcript \[5\] |
| On-chain verifier | A port of the Plonky3 verifier to a Solana program that streams verification across the proof-upload transactions (D-034, D-035) | Keeps verification within today's compute limits |

**Not chosen.** Winterfell has the only published Solana measurement \[2\]; we did not benchmark it. Its main user, Miden, has moved to Plonky3, which makes it a long-term maintenance risk. Stwo supports only BLAKE2s and Poseidon252 Merkle hashes \[10\]. Neither has a Solana syscall, so every verifier hash would run in program code.

**Levers for proof size**, roughly in order of effect:

1. Keep the trace narrow. Every query opens the value of every trace column, so fewer columns mean fewer bytes per query; Merkle authentication paths still dominate proof size (D-010).
2. Use a higher blowup (256 since Stage 3b, 128 before), so fewer queries are needed.
3. Grind proof-of-work bits (20 before the queries is deployed), which cuts queries further.
4. Batch Merkle openings so that query paths share nodes.
5. Keep the constraint degree low: degree 4 instead of 8 halves the quotient chunks, at the cost of 16 auxiliary columns (D-067).

## Encryption

The expensive post-quantum key exchange happens once per counterparty and once per auditor epoch. After that, each transfer carries 109 bytes of ciphertext: a 61-byte sealed note for the recipient and a 48-byte auditor payload.

1. **Viewing key.** At configure, each account posts an X-Wing public key (ML-KEM-768 + X25519, 1,216 B; IETF draft draft-connolly-cfrg-xwing-kem-11) to the log and stores its hash. The 32-byte X-Wing private key is derived from the account's seed.
2. **Channel open.** The first time a sender pays a recipient, it derives the channel's root chain key from its own seed, the pair of accounts and the recipient's viewing-key hash. It wraps that root to the recipient's X-Wing key (AES-256-GCM under a key from the X-Wing shared secret) and posts the 1,169-byte payload, which starts with a format version byte. X-Wing's shared secret combines the ML-KEM and X25519 shared secrets, so an attacker has to break both.
3. **Ratchet.** Each transfer uses k\_n = KDF(chain\_n, cm), and then chain\_{n+1} = H(chain\_n). Binding cm gives every note its own key, even if a restored wallet reuses an index. A chain key stolen today, without the seed, cannot decrypt earlier transfers. The seed re-derives every channel root, so a leaked seed exposes every note on the account's channels.
4. **Recipient payload.** The amount and note randomness, under AES-256-GCM. The recipient checks them against cm before applying.
5. **Disclosing one transfer.** The sender or the recipient can hand one k\_n to a third party, who decrypts that note and checks it against the cm the transfer proof bound on-chain. k\_n reveals no other key.
6. **Wallet restore.** The seed restores the keys and the outgoing channels; the next ratchet index comes from the sender's own logged notes. The balance opening (b, r) cannot come from the seed and must be backed up with it.
7. **Auditor channel.** Once per epoch, each account opens a channel to the mint's threshold auditor key and commits A = H(k\_a). The auditor decrypts the channel and checks it against A; the supply check flags an account whose channel is missing or does not match. Freezing a flagged account is a manual `Freeze` by the freeze authority. From then on, the transfer circuit *proves* that every auditor payload encrypts the true amount. Rotating the epoch bounds what one compromised key exposes.

## Security properties

Soundness and spend authorisation rest on two hash functions: Keccak-256 in the proof system and Poseidon2 in the circuits. Note confidentiality rests on X-Wing, which the draft argues is secure if SHA3 is secure and either ML-KEM-768 or X25519 is (draft-connolly-cfrg-xwing-kem-11 §6), and on AES-256-GCM and HKDF-SHA256. The pool cap and the withdrawal rate limit hold unconditionally. Discrete logs remain in Ed25519 fee payers and one-click session keys, which affects liveness until SIMD-0759 lands, in Solana's own consensus until Quantumglow, and in the program's upgrade and freeze authorities, which are classical keypairs. A post-quantum or removed authority is not built.

| Property | Mechanism | Rests on |
| --- | --- | --- |
| Amounts stay hidden, including from future quantum attackers | Hash commitments with 248-bit randomness (8 BabyBear elements); payloads under keys from X-Wing, a hybrid KEM; AES-256 | Poseidon2; MLWE *or* ECDH; AES-256 |
| No inflation | STARK soundness; 64-bit range checks on every sum and difference; public cap W ≤ D | Keccak-256 in the proof system and Poseidon2 for commitments, at the stated conjectured and proven FRI security levels. The cap holds unconditionally |
| Only the owner can spend | K = H(sk) proved in-circuit; recipient and mint bound as public inputs | Poseidon2 preimage resistance |
| Bounded audit exposure | Threshold epoch keys; channel checked by the auditor against A; payloads proved in-circuit | MLWE; k-of-n auditor honesty |
| Program integrity | Upgrade and freeze authorities are classical keypairs without a timelock. A Falcon-512 Squads smart account with a timelock, or an immutable program, is not built | Ed25519 |
| Liveness | Any fee payer may submit | Until SIMD-0759 \[4\], fee payers sign with Ed25519. A quantum attacker could censor transactions but not steal |
| The chain underneath | Solana consensus | Ed25519 and BLS12-381 until Quantumglow, targeted for the end of 2027 \[4\]. The token can't be more quantum-safe than the chain |

**Defence in depth.** The most likely failure is a bug in a circuit or the verifier, not a broken hash: one missing range check on b − v lets the value wrap around and creates tokens. Four layers limit the damage, and none of them depends on the proofs being correct:

1. **Pool cap and rate limit.** Withdrawals can never exceed deposits (W ≤ D), and a per-hour limit, set as a share of the pool, slows any drain. This bounds total loss to the pool. It does not stop a forged proof from taking other holders' share.
2. **Supply check by the auditor (built).** Every auditor payload is proved to carry the true amount, so the auditor service rebuilds every balance and compares the total with the vault and with D − W when asked (`services/auditor`, `GET /reconcile`). The response lists flagged accounts (an account whose rebuilt balance is negative, an account without a valid auditor channel, and the sender of any transfer whose auditor payload has no valid channel, fails to decrypt or does not open the note commitment cm) and sets `ok` to false when any account is flagged or the rebuilt total, the vault and D − W do not all agree. A total mismatch on its own sets `ok` to false without naming an account. Freezing an account is a manual `Freeze` by the freeze authority; nothing freezes automatically.
3. **Two independent verifiers (not built).** The Plonky3 verifier port is the only verifier. A separately written or formally verified second verifier, run off-chain as a shadow at first, would stop a bug in one verifier alone from minting.
4. **Post-quantum or no program authority (not built).** Authorities are classical keypairs without a timelock. A timelock would leave time to react to a malicious upgrade; immutability would remove the key entirely.

## Alternatives

Two other designs are viable on Solana. Neither beats this one on size, compute and parallelism for amounts-only privacy.

| Option | When to use it | Cost on Solana |
| --- | --- | --- |
| Shielded pool: global Merkle tree + nullifiers (the direction of Helius/Anza Rings v2 \[6\]) | Only if senders and recipients must also be hidden | Larger proofs (a Merkle path per input); one tree account that every transfer writes, so transfers run one at a time; a growing nullifier set to pay rent on; more upload transactions |
| Existing Confidential Transfers + containment | For a mint that stays on Token-2022 | Not quantum-safe. Cap the value held, move authorities to Falcon-512 smart accounts, rotate auditor keys |

Lattice proofs, FHE and pairing-based SNARKs are out of scope: they don't fit Solana's limits today or are not post-quantum. The companion research paper covers them: research-paper.md.

## What is built and what is not

Built:

- **Milestone 1:** the transfer, apply and withdraw circuits in Plonky3, with proof bytes and verification CU measured on localnet and devnet (`bench/results.json`). Winterfell was not benchmarked
- Configuration sweep: blowup 16 vs 32, grinding 16–24 bits, Keccak-256 vs SHA-256 syscall, FRI arity (D-011); then the 128-bit conjectured parameters (D-038, D-039), and the Stage 3b per-circuit parameters (D-068)
- The Plonky3 verifier compiled for Solana programs (`no_std`, SBF target) and ported (D-034); since Stage 3b it reads proof sections with hand-written decoders checked against the generic ones (D-069), and any Plonky3 version change reruns those checks (D-072)
- Verification exceeds 1.4M CU, so it streams across the proof-upload transactions (D-035)
- The auditor's supply-check service (`services/auditor`)

Not built or not reviewed (known limitations of the built system):

- KoalaBear and a 12-element Poseidon2 output were not swept (D-011)
- Upgrade and freeze authorities are classical keypairs, with no timelock; the program is upgradeable
- The Poseidon2 parameters (output size, round counts) have had no external review
- There is no freeze runbook, and a flagged supply-check mismatch does not freeze anything automatically
- There is no second, independent verifier
- The in-circuit cipher for auditor payloads has had no review by an outside cryptographer
- The withdrawal rate limit and the freeze policy are per-pool settings chosen by the deployer; no issuer or compliance policy sets them
- pqcb is built independently of Helius/Anza Rings v2
- There is no independent audit and no formal verification of the circuits

The Solana and Plonky3 changes that would lower the transaction count or raise the proven security level are listed in `docs/ROADMAP.md`, section "What we are waiting for", and on the docs roadmap page.

## Sources

1. Solana Foundation. [Larger Transaction Sizes](https://solana.com/upgrades/larger-transaction-sizes)
2. J. Yano. [Full L1 On-Chain ZK-STARK+PQC Verification on Solana](https://eprint.iacr.org/2025/1741). ePrint 2025/1741
3. Solana Improvement Documents. [SIMD-0784: Increase TxV1/TxV2 Size Limit to 12288 Bytes, PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784) (opened 2026-12-20, closed unmerged 2026-12-22; continued as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787))
4. Helius. [How Solana Is Going Post-Quantum](https://www.helius.dev/blog/solana-quantum-readiness)
5. Solana Foundation. [Privacy on Solana](https://solana.com/docs/finance/privacy)
6. Solana Compass. [Helius says Rings will move to post-quantum encryption](https://solanacompass.com/news/helius-says-rings-privacy-protocol-will-move-to-post-quantum-encryption-plans-zk-stark-v2-with-anza)
7. Least Authority. [Plonky3 Security Audit Report](https://leastauthority.com/polygon-plonky3-final-audit-report). July 2024
8. Miden. [miden-crypto / Miden VM documentation](https://docs.rs/crate/miden-crypto/0.28.2) (Miden VM uses Plonky3)
9. Coinstats/BitcoinWorld. [Solana's SHA-512 feature activated; hash syscall pricing](https://coinstats.app/news/24f0837269240503dc39542c69bda342ab35ac855b920a15425db613bed11bf7_Solanas-SHA512-Feature-Activated-at-Epoch-1103-InProgram-Hashing-Now-Costs-101-Compute-Units/). December 2026; see also the [Solana syscall reference](https://solana.com/docs/core/programs/syscall-reference)
10. StarkWare. [S-two book: hash functions](https://docs.starknet.io/learn/S-two-book/how-it-works/vcs/hash_functions)
