# Defence in depth

The most likely failure is a bug in a circuit or the verifier, not a broken hash: one missing range check on b − v lets the value wrap around and creates tokens. Four layers limit the damage, and none of them depends on the proofs being correct.

| Layer | What it stops | Status |
| --- | --- | --- |
| 1. Pool cap and rate limit | Withdrawals can never exceed deposits (W ≤ D); an hourly limit slows any drain | Built; checked before the proof (attack lab: `CapExceeded`, `RateLimited`) |
| 2. Supply check | The auditor rebuilds every balance from proved payloads and compares the total with the vault; a mismatch is flagged | Built: the auditor service runs the check on request (`pnpm auditor`, `GET /reconcile`; `pnpm pqcb demo forge` shows a forged balance flagged). Freezing a flagged account is a manual `Freeze` by the freeze authority; nothing freezes automatically |
| 3. Two independent verifiers | A bug in one verifier alone cannot mint | Not built (one on-chain verifier only) |
| 4. Post-quantum or no program authority | A stolen upgrade key cannot replace the program; a timelock leaves time to react | Not built: authorities are classical keypairs without a timelock |

Layer 1 bounds total loss to the pool. It does not stop a forged proof from taking other holders' share of the pool; layer 2 is what detects that.

## Seeing it work

The live site's [attack lab](/demo?scene=7) sends six attack transactions that the program rejects:

- a tampered proof (`ProofInvalid`);
- a replay (`StaleCommitment`);
- a redirect to another recipient (`WrongRecipient`);
- a withdrawal beyond deposits (`CapExceeded`);
- a withdrawal above the hourly limit (`RateLimited`);
- a transfer whose recipient payload was swapped after proving (`ProofInvalid`).

The drain and rate-limit attacks use proofs that never get examined: the limits fail first.
