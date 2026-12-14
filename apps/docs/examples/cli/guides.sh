#!/usr/bin/env bash
# CLI examples for every guide. The docs show the regions between `docs:<name>:start/end`.
# CI runs this whole file on localnet (needs `pnpm validator` and `pnpm pqcb demo e2e` once).
set -euo pipefail

# docs:create-mint:start
pnpm pqcb mint create --rate-limit-bps 500
# docs:create-mint:end

# docs:create-account:start
pnpm pqcb account create alice --tokens 5000000
pnpm pqcb account create bob
# docs:create-account:end

# docs:deposit:start
pnpm pqcb deposit alice 1000000
# docs:deposit:end

# docs:apply:start
pnpm pqcb apply alice
pnpm pqcb balance alice
# docs:apply:end

# docs:transfer:start
pnpm pqcb transfer alice bob 250000
# docs:transfer:end

pnpm pqcb apply bob

# docs:withdraw:start
pnpm pqcb withdraw alice 40000
pnpm pqcb balance alice
# docs:withdraw:end

# docs:audit:start
pnpm pqcb audit
# docs:audit:end

# docs:close-account:start
pnpm pqcb transfer bob alice 250000   # empty the account (or withdraw, within the rate limit)
pnpm pqcb apply alice
pnpm pqcb account close bob           # withdraws 0 with r' = 0, then closes
# docs:close-account:end
