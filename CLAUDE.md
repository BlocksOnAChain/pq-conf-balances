# pqcb: PQ Confidential Balances

Read these before doing anything:
- SPEC.md: the build spec and source of truth (phases, acceptance criteria, honesty rules).
- docs/design/implementation-design.md: the chosen design (accounts, circuits, encryption, security).
- docs/design/research-paper.md: background and why other designs were rejected. Context only.
- docs/system-and-costs.md: how the current system works and what it costs. docs/DECISIONS.md: why.
- docs/ROADMAP.md: where the project is going (stages, rules, not-doing list); research behind it in docs/research/.

Standing rules:
- Follow SPEC.md section 11 phase by phase; record results in docs/DECISIONS.md; commit after each phase.
- Never fake a number: UI and docs metrics come only from bench/results.json.
- Localnet/devnet only. Label every page "Proposal · devnet demo · not audited". No Solana Foundation logos.
- Derive no key from an Ed25519 signature. Proving happens on the client only.
- Log every deviation from the spec in docs/DECISIONS.md.
