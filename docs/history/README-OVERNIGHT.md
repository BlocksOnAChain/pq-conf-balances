# Running the pqcb build overnight

1. Put SPEC.md, OVERNIGHT.md and run-overnight.sh in a new empty folder, e.g. ~/pqcb.
2. Make sure these are installed and on PATH: claude (Claude Code, logged in), Rust + cargo,
   Node 20+ and pnpm, Solana CLI (solana-test-validator), git.
3. Do a 2-minute test first, while you're still there:
     cd ~/pqcb && chmod +x run-overnight.sh
     MAX_RUNS=1 ./run-overnight.sh
   Watch overnight.log. If you see a tool being denied, add it to ALLOWED in the script.
   Stop it with Ctrl+C once you see it scaffolding.
4. Start the real run in tmux so it survives closing the terminal, and keep the machine awake:
     tmux new -s pqcb
     # macOS:
     caffeinate -dimsu ./run-overnight.sh
     # Linux:
     systemd-inhibit --what=idle:sleep ./run-overnight.sh
   Detach with Ctrl+B then D. Leave the laptop plugged in (lid open on macOS unless an external
   display is attached).
5. In the morning: `tmux attach -t pqcb`, then read PROGRESS.md (summary at the top),
   docs/DECISIONS.md and `git log`.
