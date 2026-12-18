# History: the unattended first build

*Proposal · devnet demo · not audited.*

The first version of this repository (phases 0–8 of `SPEC.md` §11, localnet only) was built by
Claude Code running headless and unattended on 2026-12-14. These files are the harness for that
run, kept for provenance. They are not needed to build, run or test the project.

| File | What it is |
|---|---|
| [`OVERNIGHT.md`](OVERNIGHT.md) | The prompt every headless session received: read `SPEC.md`, resume from `PROGRESS.md`, log deviations in `docs/DECISIONS.md`, localnet only, never fake a number |
| [`run-overnight.sh`](run-overnight.sh) | The loop that started fresh sessions until `PROGRESS.md` said `ALL PHASES DONE` |
| [`README-OVERNIGHT.md`](README-OVERNIGHT.md) | Operator instructions for starting the run |

Outcome: the run made one commit per phase (`phase 0` … `phase 8`; see
`git log`). The resulting status, fallbacks and blockers are in [`PROGRESS.md`](../../PROGRESS.md)
("Morning summary") and `docs/DECISIONS.md` D-001 to D-020. Devnet deployment, on-chain
verification and everything after came from later, supervised work (D-021 onwards).

The script expects to sit in the repository root next to `SPEC.md` and `PROGRESS.md`
(it runs `cd "$(dirname "$0")"`), so it does not work from this folder as is.
