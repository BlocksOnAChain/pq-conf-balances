# Post-quantum confidential balances on Solana: implementation design

Dec 14, 2026 · @Gagi · updated 2026-12-21 for the design as built through Stage 2 (D-043)

## Summary

**Post-Quantum Confidential Balances is a wrapper confidential token that keeps today's account model and swaps its cryptography. Each account holds a hash commitment to its balance instead of an ElGamal ciphertext, and every change is proved by a small STARK built with Plonky3 and verified on-chain.** This design first estimated a transfer's proof at 10–40 KB (about 3–11 transactions at 4 KB). The measured proofs are larger, tens of kilobytes, so each proof-bearing operation takes more transactions; the measured values are in `bench/results.json` and on the docs page Costs and limits. The estimates below are kept as the design's original estimates and marked "est.".

- **Only Solana features that exist today or are pending.** We use v1 transactions (4,096 bytes) \[1\], the 1.4M CU budget, and the existing Keccak and SHA-256 syscalls. Nothing depends on a lattice proof verifier or on BN254.
- **Same user flow as Confidential Transfers:** configure, deposit, transfer, apply pending balance, withdraw.
- **No global Merkle tree.** Transfers to different recipients touch different accounts, so they run in parallel.
- **Post-quantum throughout.** Soundness and spend authorisation rest on hash functions. Confidentiality rests on ML-KEM-768 + X25519 and AES-256.
- **Plonky3 is the proof system**, because its field, hash and proof parameters can be configured: BabyBear, Poseidon2 inside the circuit, and Keccak-256 through the syscall for verification. A STARK has been verified on Solana at about 1.1M CU \[2\], but that proof covered a small 4,437-byte statement, so our own circuits must be measured.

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
Sender wallet (builds STARK, encrypts payloads) -> Proof buffer (chunks over several txs; last tx verifies)
   -> PQ token program (verifies Plonky3 STARK, checks C_old is current, binds recipient and mint)
        -> Sender account: C_old replaced by C_new (K = H(sk) proved in-circuit)
        -> Recipient account: cm stored in the next free pending slot
        -> Transaction log: recipient payload (~70 B), auditor payload (~40 B)
             -> Auditor (threshold epoch key)   -> Recipient wallet (decrypts, checks cm, runs Apply)
```

The sender's proof replaces its balance commitment and adds a note to the recipient's pending slots. The recipient and the auditor read their payloads from the log. The recipient folds pending notes into its balance with Apply whenever it chooses.

## On-chain state

Each confidential account stores a few hundred bytes (exact layout in `programs/pqcb/src/state.rs`). The large post-quantum public keys live in transaction logs, and the account keeps only their hashes.

| Account | Fields | Approx. size |
| --- | --- | --- |
| Mint config (one per wrapped asset) | Underlying mint; vault; deposit counter D; withdrawal counter W; auditor epoch and hash of the auditor's ML-KEM + X25519 key; freeze authority (post-quantum smart account); hash of the circuit verifying key | \~250 B |
| Confidential account (one per owner) | Balance commitment C; spend-key commitment K = H(sk); hash of the viewing key; auditor key commitment A; pending note slots (8); pending count; applied count; pending deposits; flags | A few hundred bytes |
| Verify session (temporary, owned by the verifier program) | Proof chunks and verification state for one instruction; closed when the instruction consumes it, which refunds the rent | Sized to the measured proof |
| Vault | Token account of the underlying asset, owned by the program | Standard |

**Pending slots.** Each incoming note commitment goes into its own slot, in arrival order, up to 8; a ninth incoming transfer fails until the owner applies, so the account never grows and can't be filled with dust. "Apply" proves the openings of the pending entries that exist when it starts, folds them into C, and the program removes exactly those entries when it lands. The program builds the proof's public inputs from the stored slots, so an Apply can't apply an entry twice, skip one or change their order. Transfers and deposits that arrive during the upload stay pending for the next Apply.

## Instructions

Three instructions need a proof, and their size depends on the proof size, estimated at 10–40 KB. Everything else fits in one transaction.

| Instruction | Proof | Approx. bytes | Txs today (4 KB) | Txs after SIMD-0742 (8 KB) | Compute |
| --- | --- | --- | --- | --- | --- |
| Configure account | None | \~1.5 KB (keys go to the log) | 1 | 1 | Low |
| Open channel (once per counterparty; once per auditor epoch) | None | \~1.4 KB | 1 | 1 | Low |
| Deposit | None: amount is public and the note opening is published | \~0.4 KB | 1 | 1 | Low |
| Transfer | Plonky3 STARK | \~10–40 KB (est.) | 3–11 | 2–5 | \~0.5–1.5M CU (est.) |
| Apply pending balance | Plonky3 STARK | \~10–40 KB (est.) | 3–11 | 2–5 | \~0.5–1.5M CU (est.) |
| Withdraw | Plonky3 STARK | \~10–40 KB (est.) | 3–11 | 2–5 | \~0.5–1.5M CU (est.) |

Proof chunks are written to a verify session of the streaming verifier program over as many transactions as needed; each chunk transaction also runs the verification steps that are ready, within the 1.4M CU limit, and the state change rides in the last one when it fits. Anyone can pay the fee, because authorisation is proved inside the STARK. The SDK uses this for one-click operations: the wallet approves once, and a freshly generated session key signs every upload transaction. No key is derived from an Ed25519 signature.

**Per-transfer byte budget (estimate)**

| Part | Bytes |
| --- | --- |
| Plonky3 STARK proof (estimate; Milestone 1 measures it) | \~10,000–40,000 |
| Recipient payload: amount, randomness, AES-256-GCM tag and nonce | \~70 |
| Auditor payload: amount and randomness under a STARK-friendly cipher | \~40 |
| New sender commitment and pending note commitment | 64 |
| Per-transaction overhead (fee-payer signature, accounts, blockhash), \~300 B each | \~900–3,300 |
| **Total** | **\~11–44 KB** |

**Why the range is wide.** The published 4,437-byte proof \[2\] covered a very small statement. Our circuits must open the value of every trace column at each query, and that dominates proof size. A narrow trace, a blowup of 16–32 and 20+ bits of grinding push the result toward the low end (see Proof system).

## Circuits

There are three small circuits, with no Merkle paths. The in-circuit hash H is Poseidon2 over the STARK's field. The verifier's own Merkle commitments use the SHA-256 or Keccak syscall to keep compute down.

**Hash output size and range checks.** A Poseidon2 collision would let someone open a commitment to two balances, so commitments, nullifiers and the key commitment K use at least 8 BabyBear elements (about 248 bits). Twelve elements is the conservative option against quantum collision search; it costs a few more trace columns. Round counts follow the conservative published parameters and get an external review. Every addition and subtraction of amounts is range-checked to 64 bits, so no value can wrap around the field.

**Transfer.** Public inputs: old and new sender commitments, sender spend-key commitment K, output note commitment cm, auditor payload, auditor key commitment A, recipient address, mint. Binding the recipient and mint into the proof stops a front-runner from reusing it to redirect funds.

```latex
\begin{aligned}
C_{\text{old}} &= H(b \,\|\, r), \quad K = H(sk) \\
C_{\text{new}} &= H(b - v \,\|\, r'), \quad \mathsf{cm} = H(v \,\|\, r_o) \\
0 \le v &\le b < 2^{64} \\
\mathsf{ct}_{\text{aud}} &= \mathrm{Enc}_{k_a}(v \,\|\, r_o), \quad A = H(k_a)
\end{aligned}
```

**Apply pending balance.** Proves the openings of the pending notes it covers (the program supplies their commitments from the account's slots), then sets C\_new = H(b + Σv ‖ r') with the sum below 2^64. The owner may *skip* a note it cannot open. Skipped value is never credited, so a malicious sender can only burn its own funds and cannot block the account.

**Withdraw.** Proves C\_new = H(b − v ‖ r') for a public amount v and a public destination address. The program then checks W + v ≤ D before releasing tokens from the vault.

The program rejects any proof whose C\_old is not the account's current commitment. Replays and stale proofs therefore fail, the same way concurrent spends fail in Confidential Transfers today.

## Proof system

**Plonky3 is the proof system for all three circuits.** We chose it because the field, the hash functions and the FRI parameters can all be configured. That lets the verifier use Solana's built-in hash syscalls and lets proof size be traded against compute. Plonky3 was audited by Least Authority in 2024 \[7\], and the Miden VM moved its proving to Plonky3 \[8\].

| Setting | Choice | Why |
| --- | --- | --- |
| Library | Plonky3: AIR circuits with a FRI polynomial commitment | Configurable field, hash and FRI; audited; actively used |
| Field | BabyBear (31-bit), with a degree-5 extension for challenges (was degree 4; D-038). Measure KoalaBear as the alternative | Products fit in 64-bit registers on Solana, so no 128-bit emulation is needed |
| Hash inside the circuit | Poseidon2 over the field | Standard arithmetic-friendly hash for small fields |
| Hash for the verifier's Merkle checks and Fiat-Shamir | Keccak-256 through `sol_keccak256` | Priced the same as SHA-256 today: 85 CU, plus the larger of 10 CU or 1 CU per 2 bytes per input slice \[9\]. The proposed Keccak-p1600 syscall (SIMD-0579) should lower it further \[4\]. Switching to SHA-256 is a configuration change |
| FRI settings | Blowup 16–32; proof-of-work grinding of 20+ bits; batched Merkle openings | Fewer queries, which means a smaller proof and fewer hashes |
| Security target | 128-bit conjectured, checked with Plonky3's own calculator in CI (`circuits/tests/security.rs`); proven level recorded separately (75 bits at the deployed parameters; D-038) | Stated up front so auditors can check it |
| Fiat-Shamir transcript | Plonky3's own challenger, never hand-written | Both ZK ElGamal bugs were omissions from the Fiat-Shamir transcript \[5\] |
| On-chain verifier | A port of the Plonky3 verifier to a Solana program that streams verification across the proof-upload transactions (D-034, D-035) | Keeps verification within today's compute limits |

**Not chosen.** Winterfell has the only published Solana measurement \[2\], so we use it as a benchmark baseline in Milestone 1. Its main user, Miden, has moved to Plonky3, which makes it a long-term maintenance risk. Stwo supports only BLAKE2s and Poseidon252 Merkle hashes \[10\]. Neither has a Solana syscall, so every verifier hash would run in program code.

**Levers for proof size**, roughly in order of effect:

1. Keep the trace narrow. The opened column values at each query dominate proof size.
2. Use a higher blowup (16–32), so fewer queries are needed.
3. Grind 20+ bits of proof-of-work, which cuts queries further.
4. Batch Merkle openings so that query paths share nodes.

## Encryption

The expensive post-quantum key exchange happens once per counterparty and once per auditor epoch. After that, each transfer carries about 110 bytes of symmetric ciphertext.

1. **Viewing key.** At configure, each account posts an X-Wing public key (ML-KEM-768 + X25519, IETF Internet-Draft `draft-connolly-cfrg-xwing-kem`) to the log and stores its hash.
2. **Channel open.** The first time a sender pays a recipient, it derives the pair secret chain\_0 from its own seed and the recipient, and delivers it in an X-Wing ciphertext to the recipient's key (1,120 bytes, logged). X-Wing combines the ML-KEM and X25519 shared secrets, so an attacker has to break both. Because chain\_0 comes from the seed, a restored wallet rebuilds its channels from the seed alone.
3. **Ratchet.** Each transfer uses k\_n = KDF(chain\_n), and then chain\_{n+1} = H(chain\_n). A chain key stolen today cannot decrypt earlier transfers; the seed, which derives chain\_0, can.
4. **Recipient payload.** The amount and note randomness, under AES-256-GCM. The recipient checks them against cm before applying.
5. **Disclosing one transfer.** A holder can hand one k\_n to a third party, who decrypts that note and checks it against cm. k\_n reveals no other key.
6. **Auditor channel.** Once per epoch, each account opens a channel to the mint's threshold auditor key and commits A = H(k\_a). The auditor decrypts the channel at once and checks it against A. If they don't match, the freeze authority freezes the account. From then on, the transfer circuit *proves* that every auditor payload encrypts the true amount. Rotating the epoch bounds what one compromised key exposes.

## Security properties

Soundness and spend authorisation rest on two hash functions: Keccak-256 in the proof system and Poseidon2 in the circuits. Confidentiality needs only one of ML-KEM or X25519 to hold. The pool cap and the withdrawal rate limit hold unconditionally. Discrete logs remain only in Ed25519 fee payers, which affects liveness until SIMD-0759 lands, and in Solana's own consensus until Quantumglow. The program's authority must be post-quantum or removed.

| Property | Mechanism | Rests on |
| --- | --- | --- |
| Amounts stay hidden, including from future quantum attackers | Hash commitments with 256-bit randomness; payloads under keys from a hybrid KEM; AES-256 | Poseidon2; MLWE *or* ECDH; AES-256 |
| No inflation | STARK soundness; 64-bit range checks on every sum and difference; public cap W ≤ D | Keccak-256 in the proof system and Poseidon2 for commitments, at the stated conjectured and proven FRI security levels. The cap holds unconditionally |
| Only the owner can spend | K = H(sk) proved in-circuit; recipient and mint bound as public inputs | Poseidon2 preimage resistance |
| Bounded audit exposure | Threshold epoch keys; channel checked at open; payloads proved in-circuit | MLWE; k-of-n auditor honesty |
| Program integrity | Upgrade authority held in a Falcon-512 Squads smart account with a 7-day timelock, or the program made immutable after audits; post-quantum freeze authority | Falcon (NTRU lattices), or no key at all |
| Liveness | Any fee payer may submit | Until SIMD-0759 \[4\], fee payers sign with Ed25519. A quantum attacker could censor transactions but not steal |
| The chain underneath | Solana consensus | Ed25519 and BLS12-381 until Quantumglow, targeted for the end of 2027 \[4\]. The token can't be more quantum-safe than the chain |

**Defence in depth.** The most likely failure is a bug in a circuit or the verifier, not a broken hash: one missing range check on b − v lets the value wrap around and creates tokens. Four layers limit the damage, and none of them depends on the proofs being correct:

1. **Pool cap and rate limit.** Withdrawals can never exceed deposits (W ≤ D), and a per-hour limit, set as a share of the pool, slows any drain. This bounds total loss to the pool. It does not stop a forged proof from taking other holders' share.
2. **Continuous supply check by the auditor.** Every auditor payload is proved to carry the true amount, so the auditor can rebuild every balance and compare the total with the vault every block. A mismatch triggers a freeze within minutes.
3. **Two independent verifiers.** The Plonky3 verifier port, plus a separately written or formally verified second verifier. Run the second one off-chain as a shadow at first, and move it on-chain if the compute budget allows.
4. **Post-quantum or no program authority.** The 7-day timelock leaves time to react to a malicious upgrade; immutability removes the key entirely.

## Fallback and stopgap

Two other designs are viable on Solana. Neither beats this one on size, compute and parallelism for amounts-only privacy.

| Option | When to use it | Cost on Solana |
| --- | --- | --- |
| Shielded pool: global Merkle tree + nullifiers (the direction of Helius/Anza Rings v2 \[6\]) | Only if senders and recipients must also be hidden | Larger proofs (a Merkle path per input); one tree account that every transfer writes, so transfers run one at a time; a growing nullifier set to pay rent on; more upload transactions |
| Existing Confidential Transfers + containment | Now, until this design ships | Not quantum-safe. Cap the value held, move authorities to Falcon-512 smart accounts, rotate auditor keys |

Lattice proofs, FHE and pairing-based SNARKs are out of scope: they don't fit Solana's limits today or are not post-quantum. The companion research paper covers them: research-paper.md.

## Open items

The three circuits are built and their proof size and verification compute are measured on localnet and devnet (`bench/results.json`). Items still open are unticked.

- [ ] **Milestone 1:** build the transfer, apply and withdraw circuits in Plonky3; measure proof bytes and verification CU on devnet, with Winterfell as the baseline
- [ ] Configuration sweep: BabyBear vs KoalaBear, blowup 16 vs 32, grinding 16–24 bits, Keccak-256 vs SHA-256 syscall, 8 vs 12-element Poseidon2 output. Pick the smallest proof that verifies within 1.4M CU, or within 2 transactions
- [x] Confirm the Plonky3 verifier compiles for Solana programs (`no_std`, SBF target) and port it (D-034)
- [x] Verification exceeds 1.4M CU, so it streams across the proof-upload transactions (D-035)
- [ ] Move upgrade and freeze authorities to a Falcon-512 Squads smart account with a 7-day timelock; decide whether to make the program immutable after audits
- [ ] Fix Poseidon2 parameters (output size, round counts) and get them reviewed externally
- [ ] Build the auditor's supply-check service and the freeze runbook
- [ ] Build the second, independent verifier; run it off-chain as a shadow first
- [ ] Choose the in-circuit cipher for auditor payloads and get it reviewed by an outside cryptographer
- [ ] Set the withdrawal rate limit and freeze policy with the issuer and compliance
- [ ] Decide whether to partner with Helius/Anza on Rings v2 or build independently
- [ ] Two independent audits plus formal verification of the circuits before mainnet
- [ ] Back SIMD-0742 (8 KB transactions), SIMD-0579 (Keccak-p1600 syscall) and SIMD-0759 (post-quantum fee payers) in the Solana Post-Quantum Working Group

## Sources

1. Solana Foundation. [Larger Transaction Sizes](https://solana.com/upgrades/larger-transaction-sizes)
2. J. Yano. [Full L1 On-Chain ZK-STARK+PQC Verification on Solana](https://eprint.iacr.org/2025/1741). ePrint 2025/1741
3. Solana Foundation. [Doubling Transaction Sizes (SIMD-0742)](https://solana.com/upgrades/doubling-transaction-sizes)
4. Helius. [How Solana Is Going Post-Quantum](https://www.helius.dev/blog/solana-quantum-readiness)
5. Solana Foundation. [Privacy on Solana](https://solana.com/docs/finance/privacy)
6. Solana Compass. [Helius says Rings will move to post-quantum encryption](https://solanacompass.com/news/helius-says-rings-privacy-protocol-will-move-to-post-quantum-encryption-plans-zk-stark-v2-with-anza)
7. Least Authority. [Plonky3 Security Audit Report](https://leastauthority.com/polygon-plonky3-final-audit-report). July 2024
8. Miden. [miden-crypto / Miden VM documentation](https://docs.rs/crate/miden-crypto/0.28.2) (Miden VM uses Plonky3)
9. Coinstats/BitcoinWorld. [Solana's SHA-512 feature activated; hash syscall pricing](https://coinstats.app/news/24f0837269240503dc39542c69bda342ab35ac855b920a15425db613bed11bf7_Solanas-SHA512-Feature-Activated-at-Epoch-1103-InProgram-Hashing-Now-Costs-101-Compute-Units/). December 2026; see also the [Solana syscall reference](https://solana.com/docs/core/programs/syscall-reference)
10. StarkWare. [S-two book: hash functions](https://docs.starknet.io/learn/S-two-book/how-it-works/vcs/hash_functions)
