# Responsible disclosure

Post-Quantum Confidential Balances is a research proposal running on Solana devnet and a local validator, with no deployment that holds value. Even so, please report weaknesses privately first:

- soundness bugs in the circuits (anything that lets a proof accept a false statement);
- program checks that can be bypassed (cap, rate limit, recipient binding, replay);
- ways to learn hidden amounts from public data;
- problems in the key derivation, channel or auditor encryption.

Send the report privately to the repository maintainers (a security contact will be listed in the README before the repository is published), with steps to reproduce (a failing test in `circuits/tests` or `programs/pqcb/tests` is ideal). Please do not open a public issue until a fix or a written decision exists.

Out of scope: the demo fallbacks that are already documented (off-chain attestation, demo key shares, classical authorities) and anything in [Known limitations](/docs/security/known-limitations/).
