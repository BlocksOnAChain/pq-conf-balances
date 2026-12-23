# Why it's built this way (landing-page cards)

Six cards for the site landing page. Each: title, one line, one number, link.

1. **Post-quantum on every layer**
   Balances are hash commitments, validity is a hash-based STARK, spend authority is proved in-circuit, amounts travel over ML-KEM-768 + X25519.
   *Number:* 0 elliptic-curve assumptions in soundness or spend authority. → [Why hash commitments and STARKs](/research/why-hash-commitments-and-starks/)

2. **Verified on Solana, no trusted party**
   Every proof is checked by an on-chain verifier program across the upload transactions, within the 1.4M CU per-transaction cap.
   *Number:* 540 / 540 test flows verified, ≤ 1.29M CU per transaction. → [Verification options](/research/verification-options/)

3. **Honest about security**
   Plonky3's own calculator, checked on every build.
   *Number:* 128 bits conjectured, 75 proven; proven 128 measured at 125–148 KB per proof. → [Security level](/research/security-level/)

4. **Proved on your device**
   The prover runs in the browser; no server sees a witness, no setup ceremony.
   *Number:* 1.7 s per transfer proof (Apple M4, one Web Worker). → [No SNARK wrap](/research/no-snark-wrap/)

5. **Bytes set the transaction count**
   33–45 KB proofs over 4 KB transactions; one wallet approval per operation.
   *Number:* 12 transactions per transfer today, 4 at 12 KB (LiteSVM). → [Transaction count](/research/transaction-count/)

6. **A clear path to the end state**
   12 KB transactions, a native verifier syscall, then smaller proofs or aggregation.
   *Number:* one-transaction proof budget ≈ 11.2 KB. → [Native verifier end state](/research/native-verifier-end-state/)

*Proposal · devnet demo · not audited · Last checked: 2026-12-23*
