#!/usr/bin/env bash
# Runs Claude Code headless in repeated fresh sessions until PROGRESS.md says ALL PHASES DONE.
# Each session reads PROGRESS.md and resumes, so a session ending early loses nothing.
# Usage: ./run-overnight.sh        (optional: MAX_RUNS=20 ./run-overnight.sh)
set -u
cd "$(dirname "$0")"

MAX_RUNS="${MAX_RUNS:-15}"
LOG="overnight.log"

# Tools Claude may use without asking. Add a command here if the log shows it was denied.
ALLOWED="Read,Write,Edit,Glob,Grep,TodoWrite,\
Bash(cargo:*),Bash(rustup:*),Bash(rustc:*),Bash(wasm-pack:*),\
Bash(pnpm:*),Bash(npm:*),Bash(npx:*),Bash(node:*),\
Bash(solana:*),Bash(solana-test-validator:*),Bash(solana-keygen:*),Bash(spl-token:*),\
Bash(git:*),Bash(ls:*),Bash(mkdir:*),Bash(cat:*),Bash(cp:*),Bash(mv:*),Bash(rm:*),\
Bash(grep:*),Bash(find:*),Bash(sed:*),Bash(head:*),Bash(tail:*),Bash(wc:*),\
Bash(curl:*),Bash(sleep:*),Bash(pkill:*),Bash(python3:*)"

[ -d .git ] || { git init -q && git add -A && git commit -qm "spec" || true; }

for i in $(seq 1 "$MAX_RUNS"); do
  if grep -q "ALL PHASES DONE" PROGRESS.md 2>/dev/null; then
    echo "All phases done at $(date)" | tee -a "$LOG"; break
  fi
  echo "=== Session $i started $(date) ===" | tee -a "$LOG"
  if claude -p "$(cat OVERNIGHT.md)" --allowedTools "$ALLOWED" >> "$LOG" 2>&1; then
    sleep 15
  else
    # Usually a usage limit or network error: wait before retrying.
    echo "Session $i exited with an error at $(date); waiting 20 min" | tee -a "$LOG"
    sleep 1200
  fi
done
echo "Finished at $(date). Read PROGRESS.md." | tee -a "$LOG"
