# Responsible disclosure

Post-Quantum Confidential Balances runs on Solana devnet and on a local validator; no deployment holds value. Please report weaknesses privately first:

- soundness bugs in the circuits (anything that lets a proof accept a false statement);
- program checks that can be bypassed (cap, rate limit, recipient binding, replay);
- ways to learn hidden amounts from public data;
- problems in the key derivation, channel or auditor encryption.

Send the report privately to the repository maintainers, with steps to reproduce (a failing test in `circuits/tests` or `programs/pqcb/tests` is ideal). Please do not open a public issue until a fix or a written decision exists.

Out of scope: the documented limitations, such as key shares held by one process and classical authorities, and anything else in [Known limitations](/docs/security/known-limitations/).
