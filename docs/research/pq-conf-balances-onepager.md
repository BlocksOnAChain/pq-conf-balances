# Post-quantum confidential balances on Solana: our design vs Helius's direction

*Proposal · devnet demo · not audited · December 2026*

*Status note: written 2026-12-18. Since then Stage 0 has shipped: proofs are verified on-chain on
devnet and the attestor is removed (D-037). The 128-bit fix figures are from an experimental branch
and are being brought to main in Stage 1 (see [ROADMAP](../ROADMAP.md)). Details and sources:
[`pq-design-comparison.md`](pq-design-comparison.md), [`single-tx-pq-transfer.md`](single-tx-pq-transfer.md).*

## The problem

Solana's confidential balances hide amounts using elliptic-curve cryptography (ElGamal encryption and related proofs). A large quantum computer breaks this maths. Two things follow. First, anyone recording the chain today could decrypt every hidden amount later ("harvest now, decrypt later"). Second, proofs could be forged, which means tokens could be created from nothing.

## Two directions

**Ours: post-quantum confidential balances.** We keep today's account model: one confidential balance per user and token, with the same steps as now (deposit, transfer, apply incoming, withdraw).
- Each balance is stored as a *hash commitment*: a fingerprint that hides the amount but locks it in.
- The user's own device builds a *STARK* proof that the change is valid. A STARK relies only on hash functions, which quantum computers do not meaningfully break.
- A Solana program checks the whole proof on-chain.
- Amounts reach the recipient encrypted with *ML-KEM*, the NIST post-quantum standard, combined with classical X25519. An attacker has to break both.
- Senders and recipients stay public, as they are today. Only amounts are hidden.

**Helius's direction: post-quantum Solana Privacy Rings.** Helius has announced a post-quantum plan for its privacy product, but has published dates, not a design. **Everything below about their end state is our reading of that plan, not their claim.**
- **Model.** Users hold "notes" (like digital coins) in a shared tree. Spent notes are marked with "nullifiers" so they can't be spent twice. Optional anonymity hides who pays whom.
- **Proofs.** "Recursive STARKs", announced for 31 Mar 2027. Who builds them is unstated. Their product builds proofs on Helius's servers, so we assume that continues.
- **Encryption.** ML-KEM-768 with AES-256, announced for 31 Dec 2026. Work-in-progress code shows a one-time key exchange per sender→recipient pair, the same idea as ours.
- **Signatures.** Spending needs the owner's signature, which moves to post-quantum signatures following Solana's roadmap (announced Feb 2027).

## Key differences

| | Our design | Helius's PQ direction (our reading) |
|---|---|---|
| Balance model | One hidden balance per user and token | Notes in a shared tree, plus a list of spent notes |
| Who sees your private data | Only you (proofs built on your device) | Likely the prover (Helius's servers) |
| Trusted setup / trusted server | None | No setup with STARKs; server role unstated |
| Spending rights | Proved inside the proof; no post-quantum signature needed | Owner's post-quantum signature (~3.7 KB each, Solana proposal) |
| Size and transactions per transfer | ~55–68 KB proof, 15–18 transactions with the 128-bit fix (measured, local test network) | Tens of KB if the proof is checked on-chain (estimate) |
| User experience | Must "apply" incoming payments (max 8 pending); one spend at a time per account | No apply step; parallel spends; optional anonymity |
| Status | Working devnet demo, unaudited | Announced, not published |

## Can a quantum-safe transfer fit in one Solana transaction?

**Not if the full proof is checked on-chain, today or with any announced Solana change.** Two separate walls:
- **Size.** Our proofs are 55–68 KB (measured). We estimate no hash-based proof gets below ~15–40 KB. A Solana transaction holds 4 KB today; 8 KB is proposed but not yet scheduled.
- **Compute.** Checking one proof costs ~7.6M compute units (measured, summed over the verification steps). One transaction is capped at 1.4M.

There are three ways around this. Each has a cost:
- **Aggregation.** Anyone can combine many users' proofs into one and post it for all of them. The user sends no transactions of their own, and it stays fully quantum-safe. The cost is waiting for a batch.
- **Attester.** A trusted party checks the proof off-chain and posts a quantum-safe signature. That fits one transaction today, but you trust that party instead of maths.
- **Wrapper.** Shrink the STARK into a Groth16 proof (one transaction, ~1.3 KB). This is not quantum-safe.

The same walls apply to Helius's direction. In addition, every spend there carries the owner's post-quantum signature, which alone adds ~3.7 KB (Solana proposal). A one-transaction post-quantum transfer therefore needs one of the three workarounds in either design. Our design can still offer a one-click experience, because spending rights are proved inside the proof.

## Verdict

For quantum-safe confidential balances, our design is the stronger end state. Users' private data never leaves their device. No trusted party or shared state is needed. It should be cheaper to prove on phones and laptops (estimate). It is a direct upgrade path from today's Solana confidential balances. Helius's direction is better on parallel spending, receiving without an extra step, and optional anonymity.

## Next steps

- **128-bit fix.** Raise proof security to a true 128-bit level (ready; ~3 days).
- **Fewer transactions.** Use 8 KB transactions when Solana enables them; tighter proof packing.
- **One-click transfers.** One wallet approval covers all the transactions.
- **Aggregation.** One batched proof for many users, so each transfer costs about what it does today (estimate; to be measured).
- **Smoother receiving.** Incoming payments no longer block applying funds; parallel spends per user.

## Caveats

- Unaudited. Runs on devnet only; nothing here is production-ready.
- Today's demo proofs rate ~100-bit security, not the 128-bit we target. The fix is built and tested locally (it makes browser proving ~2–3× slower).
- Labelled "estimate" above means not yet measured: the aggregation savings, the minimum proof size, and everything about Helius's post-quantum design.
