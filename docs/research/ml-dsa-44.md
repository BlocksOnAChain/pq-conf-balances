# ML-DSA-44 and pqcb: where a PQ signature fits

*2026-12-22 · [C] code or official spec · [E] estimate, method given · [U] unverified, settling check named · pqcb code paths at commit `f13a69c`*

**Context.** pqcb is a post-quantum confidential balance token on Solana (devnet).
- Balances are hash commitments, and payloads are encrypted with X-Wing (ML-KEM-768 + X25519).
- Spending (transfer, apply, withdraw) is authorised by a hash-based Plonky3 STARK, with no Ed25519 check.
- Proofs are 55–65 KB, which takes 15–17 transactions of 4 KB per operation.

The open question is the authorisation layer around the proofs, and whether ML-DSA-44 belongs there.

## TL;DR

- **ML-DSA-44 does not reduce proof size or transaction count.** A signature cannot hide amounts or prove conservation, range or note openings.
- **Spend authority is already PQ.** It is proved in the STARK as `K = H(sk)` (Poseidon2), so a signature would add bytes and protect nothing new.
- **ML-DSA fits the classical layer that is still Ed25519.** That layer is the upgrade and mint authorities, the owner-signed instructions and the wallet's token account. The mint authority can redirect future auditor channels.
- **On Solana it is program-level only today.** There is no ML-DSA syscall, precompile or feature gate. SIMD-0759 (ML-DSA-44 typed signers) is merged with status *Idea*. A pure-SBF verify is reported at 274k–377k CU.
- **Path:**
  - Make the authorities PQ first.
  - Adopt ML-DSA owner keys through SIMD-0759.
  - Keep upload fee payers Ed25519. At 4 KB an ML-DSA fee payer would push a transfer to about 300 transactions.

## ML-DSA-44

| ML-DSA-44 ([FIPS 204](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.204.pdf), 13 Aug 2024, Tables 1–2) | Value |
|---|---|
| Design goal | SUF-CMA lattice signature |
| Security basis | Module-LWE and SelfTargetMSIS |
| Public key / signature / private key | 1,312 / 2,420 / 2,560 B |
| Security category | 2 |

It provides authentication only. It has no hiding property and cannot prove statements about secret values.

## Why it cannot replace the STARK

| STARK proves ([design §Circuits](../design/implementation-design.md)) | Signature? |
|---|---|
| `C_new = H(b − v ‖ r')` given `C_old = H(b ‖ r)` | No. The verifier would need `b` and `v` |
| `0 ≤ v ≤ b < 2^64` | No |
| `ct_aud` encrypts the true `(v, r_o)` | No |
| `K = H(sk)`, bound to recipient, mint and `C_old` | Yes in principle, but already covered at no extra cost |

A signature could substitute only if a trusted party saw the plaintext and signed the result. That is the attester model, which the [ROADMAP](../ROADMAP.md) rejects as the main path ("Attester fast path"). ML-DSA also costs space: a 3,734-byte typed signature fills 91% of a 4,096-byte transaction ([SIMD-0759 §Transaction size](https://github.com/solana-foundation/solana-improvement-documents/blob/a435124815635364ed9ee91cafc79663afa9c9d1/proposals/0759-typed-transaction-signers.md)).

## What in pqcb is still Ed25519

| Surface | Today | Impact of a broken Ed25519 key | PQ? |
|---|---|---|---|
| Transfer / Apply / Withdraw | `K` is a STARK public input; no owner check (`programs/pqcb/src/instructions/{transfer,withdraw,apply_pending_balance}.rs`) | None | **Yes** |
| One-click session key / fee payer | Fresh Ed25519 key that only pays fees and rent (`sdk/src/oneclick.ts:5`); `consume_session` needs only *a* signer (`verifier/mod.rs:102`) | Censorship; loss of the leftover fee budget | No (liveness only) |
| Owner-signed: Configure, Deposit, OpenChannel, OpenAuditorChannel, Enable/Disable credits, Close | `signer(owner)` (`util.rs:44`, `deposit.rs:22`, `open_channel.rs:19`, …) | Denial of service and griefing: bogus channels, credits disabled, rent taken from an empty account. No theft from the confidential balance | No |
| Wallet's token account (deposit source) | SPL Token, Ed25519 owner | Public tokens stolen directly | No (outside pqcb) |
| Mint authority | `UpdateMint` sets the auditor key hash and rate limit (`update_mint.rs`) | The attacker installs its own auditor key. Next-epoch auditor channels then go to it, and later amounts become readable [E, from the code and design §Encryption step 7] | No |
| Upgrade / freeze authority | Classical keypairs ([design §Security](../design/implementation-design.md)) | Upgrade means total loss: the verifier is replaced and the vault drained | No |
| Consensus | Ed25519 / BLS | Out of scope for the token | No |

ML-DSA-44 fits the last five rows. Off-chain attestations, such as a signed `/reconcile` report or a disclosure statement, have no Solana constraints.

## Solana feasibility

**Status.**
- [SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/a435124815635364ed9ee91cafc79663afa9c9d1/proposals/0759-typed-transaction-signers.md) is merged with status *Idea*.
  - A typed signer's address comes from (scheme, public key, bump).
  - The program ABI is unchanged, so `signer(owner)` would work as-is for an ML-DSA owner.
  - Verification is charged as one signature; the SIMD states that ML-DSA-44 verifies faster than Ed25519.
- Agave master [`feature-set/src/lib.rs` @ `0193360`](https://github.com/anza-xyz/agave/blob/01933600bb83b5e78e958f843741fe2e3928a9c6/feature-set/src/lib.rs) has no gate for ML-DSA, Falcon, SHAKE or typed signers.
- SIMD-0461 (Falcon syscall, [PR #461](https://github.com/solana-foundation/solana-improvement-documents/pull/461)) and SIMD-0788 (SHAKE256 syscall, [PR #788](https://github.com/solana-foundation/solana-improvement-documents/pull/788)) were closed unmerged.

**In-program cost.**
- SIMD-0788 reports ML-DSA-44 verify at **274,300 CU** with a prepared key and **377,000 CU** parsing the key at runtime (32-byte message).
  - Method: Mollusk 0.15.1 and Blueshift `solana-shake` 0.1.1, at about 10,000 CU per Keccak permutation.
  - A SHAKE256 syscall would bring it to about 175k CU.
- These figures are author-reported and not reproduced, and the verifier crate is not named [U]. Settle it by benchmarking a FIPS 204 SBF verifier under Mollusk.
- Bytes: the public key and signature inline take 3,732 B, which leaves no room beside an Ed25519 fee payer. With the key stored in an account, only the 2,420-byte signature is sent, which leaves about 1.5 KB [E: 4,096 − 2,420 − 65 − headers].

**SIMD-0759 applied to pqcb** [E: sizes from `bench/results.json`, chunk formula from `pq-alternatives-2026-12.md`]:
- **Deposit:** 486 B today. With an ML-DSA owner, 486 − 65 + 3,734 ≈ 4,155 B, which exceeds 4,096 B. It needs SIMD-0742 (8 KB, Draft) or a trimmed message.
- **Upload transactions with an ML-DSA fee payer:**
  - The usable chunk drops from about 3,866 B to about 197 B, which is about 300 transactions per transfer at 4 KB.
  - At 8 KB it is about 14, close to today's count.

**Existing on-chain PQ signatures.** Blueshift's [Winternitz vault](https://github.com/blueshift-gg/solana-winternitz-vault/tree/beb312c7a62914079d68e7eee2c1a3e44bda7a3d) is the only example found.
- It holds lamports under a WOTS key whose Keccak Merkle root seeds a PDA.
- The signature is 896 B (`close_vault.rs`: 32 × 28-byte truncated Keccak).
- Each key signs once, to split or close the vault.
- Its mainnet deployment and CU cost are [U]. Settle them by checking the program ID on an explorer and running its Mollusk tests.

## Comparison with other PQ signatures

| Scheme | pk / sig (B) | Status | Verify on Solana | Fit |
|---|---|---|---|---|
| ML-DSA-44 | 1,312 / 2,420 | FIPS 204 final | 274k–377k CU, reported, SBF | Best standardised stateless choice; heavy on bytes |
| FN-DSA-512 (Falcon) | 897 / 666 | FIPS 206 not final (SIMD-0759 §Alternatives) | 175k–267k CU, reported (SIMD-0788) | Smallest; not yet standardised |
| SLH-DSA-128s / 128f | 32 / 7,856 / 17,088 | FIPS 205 final | 21.5M / 62.7M CU, SHAKE variants (SIMD-0788) | Does not fit one transaction |
| WOTS chain (Keccak syscall) | 32 (hash) / 896–1,024 | Code ([`solana-winternitz`](https://github.com/deanmlittle/solana-winternitz/tree/6a4057fc31cca29125f98cc28fa512eaf44a11b6)) | ≈0.13M CU [E: 1,005 hashes × ~125 CU, `pq-verification-options.md`] | Cheap. Each signature must commit to the next key hash, and reusing a key on a retry breaks it |
| XMSS-SHA2_10_256 / LMS-H20-W8 | 64 / 2,500; 1,772 | RFC 8391 / 8554, NIST SP 800-208 | SHA-256 syscall [U] | Stateful; reasonable for rare authority actions |
| `K = H(sk)` in the STARK | 0 extra | Built in pqcb (devnet) | Part of the verifier | Already covers spend |

## Recommendation

1. **Do not treat ML-DSA-44 as a fix for proof size or transaction count.** Those live in the proof system and the transaction cap: WHIR, batching, 8 KB transactions.
2. **Make the authorities PQ first, where the quantum risk is real.** Two options:
   - Make the program immutable after audit.
   - Or place the upgrade and mint authority behind a PDA whose program checks an ML-DSA-44 signature (+1 transaction and about 0.3–0.4M CU per rare admin action [E]) or a WOTS/XMSS chain (about 0.13M CU [E]), then CPIs to the loader or to `UpdateMint`.
3. **Adopt ML-DSA owner keys through SIMD-0759, not custom code.**
   - No program change is needed.
   - Account PDAs use the owner address, so moving to an ML-DSA address means opening a new account and transferring to it.
   - Measure Deposit and Configure sizes with a 3,734-byte typed signature first.
4. **Keep session keys Ed25519 until 8 KB transactions are live.** Their exposure is liveness and a bounded fee budget.

**Net per operation:**
- Transfer, apply and withdraw: no change.
- Owner-signed transactions:
  - Under SIMD-0759: +3,669 B each, and Deposit then needs 8 KB.
  - As a program-level check instead: +2,420 B and about 0.3M CU.
- Admin actions: +1 transaction each.
