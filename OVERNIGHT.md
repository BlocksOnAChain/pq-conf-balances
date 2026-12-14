You are building "PQ Confidential Balances" (pqcb) UNATTENDED overnight. Nobody will answer questions.
SPEC.md in this folder is the source of truth.

Every session:
1. Read SPEC.md, then PROGRESS.md (create it if missing) and docs/DECISIONS.md.
2. Continue from the first unfinished phase in SPEC.md section 11. Do not redo finished work.
3. Before this session ends, update PROGRESS.md so the next session can resume.

Rules:
- Never stop to ask. Pick the most reasonable option, log it in docs/DECISIONS.md, keep going.
- After each phase: run its acceptance checks, write the results (commands, pass/fail, measured
  numbers) in PROGRESS.md, then `git add -A && git commit -m "phase N: <summary>"`.
- After Phase 1, record the measured proof sizes and prove times in PROGRESS.md and CONTINUE.
- Never fake a number. UI and docs metrics come only from bench/results.json.
- If something can't be built as specified, use the fallback in SPEC.md section 10, label it on
  screen, and log it in docs/DECISIONS.md.
- LOCALNET ONLY tonight. Use solana-test-validator. Skip the devnet deploy in Phase 8 and leave a
  TODO in PROGRESS.md. Never use real funds or mainnet.
- Mark every page "Proposal · devnet demo · not audited". No Solana Foundation logos; don't present
  the docs as official Solana documentation.
- Derive no key from an Ed25519 signature. Proving happens on the client only.
- Stay inside this repository. No sudo. Don't modify global config or files outside this folder.
- If a task fails after 3 genuinely different attempts, write it under "Blockers" in PROGRESS.md
  with the error and what you tried, then move on to the next task you can do.
- When every phase is done to the localnet level, put the line ALL PHASES DONE at the top of
  PROGRESS.md and write a short morning summary under it: what works, what is a fallback,
  blockers, and how to run the demo.
