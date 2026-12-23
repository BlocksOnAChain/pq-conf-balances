# Ideas that do not work, and why

> [!NOTE]
> **Verdict.** Twelve ideas considered for pqcb fail on measurements, specifications or code. Most come from two unpublished one-transaction designs (Design A and Design B, compared on [Other designs considered](./other-designs.md)); the rest from pqcb's own research. Each entry gives the reason and links the page with the full evidence.

## Summary

| Idea | Source | Fails on |
| --- | --- | --- |
| One transaction per action, today | Designs A, B | Bytes and compute |
| STARK wrapped in a pairing SNARK | Research | Not post-quantum, trusted setup, not client-provable |
| Degree-4 extension of a 31-bit field | Design B (KoalaBear⁴) | Security cap near 100 bits |
| Low blowup (16–32) to shrink proofs | Design B | More queries, larger proofs |
| Client-side recursive compression | Design B | Larger proofs, unaudited, heavier device |
| One fixed-shape circuit for all instructions | Design B | Every operation pays the largest trace |
| Proof-bearing deposit | Design B | One transaction becomes about ten |
| Counter-only note keys | Design B | AES-GCM key and nonce reuse |
| X-Wing public key stored in the account | Designs A, B | Higher rent for no gain |
| ML-DSA or Falcon spend-authorisation modes now | Design B | No syscall; bytes and CU |
| Waiting for a native verifier as the plan | Designs A, B | Does not exist; saves nothing at 4 KB |
| Unproven auditor copy (detect and freeze) | Design A | Weaker than a proved auditor ciphertext |

## One transaction per action, today

- **Bytes.** Proofs are 33,247–45,490 B; a v1 transaction is 4,096 B ([SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md)). Even at 12,288 B the proof budget for one transaction is about 11.1 KB (projection), a 3.0–4.1× gap ([Why an operation takes several transactions](./transaction-count.md)).
- **Compute.** Verification costs 3.33–4.74M CU per proof; a transaction gets 1.4M. The query-independent units alone cost 1.48M CU for a transfer before any query is checked. A smaller proof shrinks the Merkle and FRI units, not these.
- **12 KB is not live.** The 12,288-byte proposal ([PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784)) was closed unmerged and continues as [Discussion #787](https://github.com/solana-foundation/solana-improvement-documents/discussions/787).

What pqcb keeps instead: one wallet approval per operation.

## STARK wrapped in a pairing SNARK

One transaction and about 0.1M CU, but not post-quantum, a trusted setup, and a wrap that needs ~14 GB of prover memory against a browser's 4 GiB. Details: [Why the STARK is not wrapped in a SNARK](./no-snark-wrap.md).

## Degree-4 extension of a 31-bit field

Plonky3 0.8.0's calculator rated BabyBear⁴ parameters at 99 / 98 / 101 bits conjectured and 74 proven (transfer / apply / withdraw): the ~124-bit challenge field caps two terms near 100 bits whatever the query count. KoalaBear⁴ has the same size (p = 2³¹ − 2²⁴ + 1, [koala-bear](https://github.com/Plonky3/Plonky3/tree/v0.8.0/koala-bear)), so the same cap is expected (estimate; a calculator run on a KoalaBear⁴ configuration settles it). Degree 5 is needed for 128 bits conjectured ([How secure the proofs are](./proof-security.md)).

## Low blowup (16–32) to shrink proofs

Queries follow q ≈ ⌈(128 − grinding) / log₂ blowup⌉: 14 at blowup 256, 22 at blowup 32, 27 at blowup 16. About 80 % of a proof is per-query data, so fewer bits per query means larger proofs: at blowup 32 with 22 queries, proofs measured 59,836–73,606 B (older circuits). Lower blowup trades prover time for proof size in the wrong direction for Solana.

## Client-side recursive compression

A recursion-verifier circuit is far wider than the pqcb circuits. Measured Plonky3-recursion outputs were 213–283 KB, zero knowledge at degree 5 failed, and Plonky3-recursion is unaudited and built on a release candidate. Recursion pays off when it amortises many users' proofs ([Combining many proofs into one (aggregation)](./aggregation.md)), not when it re-proves one user's proof on a phone.

## One fixed-shape circuit for all instructions

pqcb runs one circuit per operation with its own parameters: withdraw is 71 columns × 256 rows, transfer and apply 95 × 512 and 95 × 1,024. Withdraw proofs are 18 % smaller than transfer proofs (34,069 vs 41,695 B mean), take 9–10 instead of 11–12 verifier transactions and prove in 911 instead of 1,675 ms in the browser. One circuit covering deposit, transfer, withdraw, reclaim and key rotation would make each of them pay the widest trace.

## Proof-bearing deposit

A deposit is one transaction today (5,970 CU, 486 B on devnet): the amount is public and stays pending until the next apply. A deposit carrying a proof would cost at least a withdraw-sized upload, 9–10 transactions at 4 KB (estimate from the withdraw flows). It only pays off if one transaction per action were possible.

## Counter-only note keys

Deriving the note key from a counter alone, with a fixed AES-GCM nonce, reuses a (key, nonce) pair whenever two devices or a wallet restored from an old backup reuse a counter. [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final) §8 forbids that: the keystream repeats, exposing the XOR of the two plaintexts, and authentication no longer holds. pqcb binds the note commitment into the key, k_n = KDF(chain_n, cm), so a reused counter still gives a fresh key.

## X-Wing public key stored in the account

Storing the 1,216 B X-Wing key in each account makes it about 2.1 KB. pqcb logs the key once when the account is configured and stores its hash, so an account is 700 B. Rent is linear in (128 + size) bytes ([solana-rent](https://docs.rs/solana-rent/latest/solana_rent/)), so the larger account costs about 2.7× more. Senders read the key from the configure log and check it against the stored hash.

## ML-DSA or Falcon spend-authorisation modes now

Solana has no ML-DSA or Falcon syscall: typed signers ([SIMD-0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md)) are an Idea and the Falcon proposal ([PR #461](https://github.com/solana-foundation/solana-improvement-documents/pull/461)) was closed unmerged. An ML-DSA-44 signer adds 1,312 B of key and 2,420 B of signature ([FIPS 204](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.204.pdf)), and a pure-SBF verify is reported at 274,300–377,000 CU ([PR #788](https://github.com/solana-foundation/solana-improvement-documents/pull/788)). Spend authority is already proved in-circuit, so a signature mode adds bytes and compute and no soundness ([Ways to verify proofs on Solana](./verifying-on-solana.md)).

## Waiting for a native verifier as the plan

No STARK-verify SIMD exists. Even with one, the bytes stay: at 4 KB the counts do not change, and at 12 KB it saves at most one transaction over 12 KB alone ([The end state: a native verifier on Solana](./native-verifier.md)). It is a protocol request with a throughput case, not a delivery plan.

## Unproven auditor copy (detect and freeze)

If the circuit does not check the auditor's copy, a sender can give the auditor a false amount, and the auditor's reconstruction stays wrong until someone notices and freezes the account. pqcb proves in-circuit that the auditor ciphertext encrypts the true amount and note randomness under the account's auditor key.

## Resources

- NIST. *SP 800-38D: Recommendation for Block Cipher Modes of Operation: GCM and GMAC.* 2007. [csrc.nist.gov](https://csrc.nist.gov/pubs/sp/800/38/d/final), §8.
- NIST. *FIPS 204: Module-Lattice-Based Digital Signature Standard.* 2024. [PDF](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.204.pdf).
- Solana SIMDs: [0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md), [0759](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md), [PR #461](https://github.com/solana-foundation/solana-improvement-documents/pull/461), [PR #784](https://github.com/solana-foundation/solana-improvement-documents/pull/784), [PR #788](https://github.com/solana-foundation/solana-improvement-documents/pull/788).
- Plonky3 v0.8.0: [`p3-security`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/security), [`koala-bear`](https://github.com/Plonky3/Plonky3/tree/v0.8.0/koala-bear); [Plonky3-recursion](https://github.com/Plonky3/Plonky3-recursion).
- [solana-rent](https://docs.rs/solana-rent/latest/solana_rent/) (rent as a function of account size).
