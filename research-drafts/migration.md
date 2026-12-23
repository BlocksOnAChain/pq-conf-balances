# Migrating from Token-2022 confidential transfers

*Proposal · devnet demo · not audited*

> [!NOTE]
> **Verdict.** Migration needs a new program: Token-2022 accepts proofs only from the native ZK ElGamal proof program, and no primitive links an ElGamal ciphertext to a hash commitment. pqcb wraps the existing mint, so both systems can run side by side. **Every path available today reveals the migrated amount once** (to the public, a custodian or the issuer), and no migration protects ciphertexts already published under ElGamal.

## Why not an extension of Token-2022

| Path | What it needs |
| --- | --- |
| Separate wrapper program (pqcb) | Nothing from Token-2022; wraps any SPL or Token-2022 mint through a vault |
| Token-2022 extension | New account state and instructions, and Token-2022 would have to trust an external verifier: proof context accounts must be owned by the ZK ElGamal program, and a STARK verify (3.3–4.7M CU) cannot fit one 1.4M-CU instruction ([token-2022](https://github.com/solana-program/token-2022), `confidential/proof-extraction`) |
| Native verifier | A validator change and SIMD, as the ZK ElGamal program needed ([SIMD-0153](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0153-elgamal-proof-program.md)); no STARK-verify SIMD exists |

## Migration paths

| | M1 Public bridge | M2 Custodial vault | M3 Issuer-mediated burn | M4 Cross-system proof |
| --- | --- | --- | --- | --- |
| Steps | Apply → Withdraw v (public) → pqcb deposit → apply | Confidential transfer to a custodian's ElGamal key; custodian credits a pqcb note | Confidential burn (mint-burn mints); issuer credits notes backed by an aggregate public deposit | One proof shows an ElGamal ciphertext and a hash commitment hold the same v |
| Who sees v | **Everyone**, linked to the owner | Custodian | Issuer (already sees it via auditor and supply keys); public sees batch totals | Nobody new |
| New trust | None | Custodian | Issuer; totals checked by the auditor's reconciliation | None |
| Available today | **Yes** | Needs a credit instruction and custodian | Needs an issuer-credit instruction; mint-burn mints only | Research: no Ristretto gadget in a BabyBear AIR |

M1 is the only path with no new trust and no Token-2022 change. Rounding to denominations blurs a balance but each migrated amount is public, and the owner is linked on both sides (the withdrawal credits the owner's token account; the pqcb account derives from mint and owner).

## Concept mapping

| Token-2022 CT | pqcb |
| --- | --- |
| ElGamal keypair derived from an Ed25519 signature | Independent seed → spend key, X-Wing viewing key, auditor channels, note keys; no key derived from a signature |
| `available_balance`, `decryptable_available_balance` | Commitment C = H(b ‖ r); the wallet holds (b, r) |
| Pending balance and credit counter | Up to 8 pending note commitments in fixed slots; apply consumes the oldest |
| Proof context accounts | Verify sessions of the verifier program |
| Native sigma and range proofs | One STARK per instruction, verified on-chain across the uploads |
| Auditor ElGamal key on the mint | Auditor key hash and epoch on the pool; per-account auditor channel |
| — | Disclosure of a single transfer by exporting its note key |

**Recovery.** On devnet today the wallet backs up the seed and the balance opening (b, r). The next release stores the opening on-chain as a 68-byte AES-256-GCM ciphertext under a seed-derived key, bound into each proof's context, so a wallet restores from the seed alone (tested on localnet, not yet deployed).

## Mint-level checks for issuers

- **Side by side.** pqcb leaves supply unchanged and keeps its deposits minus withdrawals equal to the vault balance; both systems can share a mint indefinitely.
- **Mint-burn mints** disable `Withdraw`, so M1 needs the issuer; M3 fits them.
- **Permanent delegate.** A Token-2022 permanent delegate can move or burn tokens from any account of the mint, including the vault that backs every pqcb holder. Issuers must state a vault policy.
- **Transfer hooks.** pqcb's vault transfers pass no extra accounts, so hooks that need accounts will likely fail deposit and withdraw (unverified; a hook-mint test would settle it).
- **Freeze, pause, default-frozen** apply to the vault as one account and halt every pqcb exit.
- **No forced cutover.** No instruction converts holders' balances; a deadline can only be set by the issuer.

## What migration cannot fix

- **Published ciphertexts.** Past balance and transfer ciphertexts carry decryption handles; a quantum attacker recovers keys and amounts. The commitments' perfect hiding does not help.
- **ElGamal keys.** Each ElGamal secret key is recoverable from its public key with Shor's algorithm, which exposes every ciphertext under it. The AES-encrypted "decryptable" balance is derived from an Ed25519 signature over a fixed message ([zk-sdk](https://github.com/solana-program/zk-elgamal-proof)); recovering the Ed25519 scalar alone does not reproduce that deterministic signature, because RFC 8032 nonces also use the secret hash prefix ([RFC 8032 §5.1.6](https://www.rfc-editor.org/rfc/rfc8032#section-5.1.6)). pqcb avoids the question by deriving no key from a signature.
- **The migration transaction itself.** M1 publishes v; M2 and M3 carry it under ElGamal. Only state created in pqcb afterwards is post-quantum protected.
- **Old-pool soundness.** After a quantum computer exists, Token-2022 proofs can be forged; issuers need to wind the old pool down before then.

> [!TIP]
> **How to verify**
> - Token-2022 confidential-transfer instructions and proof-context ownership: [token-2022](https://github.com/solana-program/token-2022) `interface/src/extension/confidential_transfer/instruction.rs` and `confidential/proof-extraction/src/instruction.rs`.
> - All 12 ZK ElGamal proof types operate on Ristretto objects: [zk-elgamal-proof](https://github.com/solana-program/zk-elgamal-proof) `interface/src/instruction.rs`.
> - Program owners: `solana account ZkE1Gama1Proof11111111111111111111111111111` shows a native-loader program.

## Resources

- Solana: [token-2022](https://github.com/solana-program/token-2022), [zk-elgamal-proof](https://github.com/solana-program/zk-elgamal-proof), [SIMD-0153](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0153-elgamal-proof-program.md).
- P. W. Shor. *Polynomial-Time Algorithms for Prime Factorization and Discrete Logarithms on a Quantum Computer.* 1997. [arXiv quant-ph/9508027](https://arxiv.org/abs/quant-ph/9508027).
- S. Josefsson, I. Liusvaara. *RFC 8032: Edwards-Curve Digital Signature Algorithm (EdDSA).* 2017. [rfc-editor](https://www.rfc-editor.org/rfc/rfc8032).
- NIST. *FIPS 203 (ML-KEM).* [PDF](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.203.pdf); X-Wing [IETF draft](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/).

*Last checked: 2026-12-23*
