/** Runs every TypeScript docs example in order on localnet (CI: e2e-localnet job). */
import { localnet } from "./setup.js";
import * as g from "./guides.js";

const ctx = await localnet();
const { mint, mintConfig } = await g.createMint(ctx);
const alice = await g.createAccount(ctx, mint, 5_000_000n);
const bob = await g.createAccount(ctx, mint, 0n);
await g.deposit(ctx, alice);
await g.applyPending(ctx, alice.account);
await g.transfer(ctx, alice, bob.account.address);
const applied = await g.applyPending(ctx, bob.account);
if (applied.credited !== 250_000n) throw new Error(`bob credited ${applied.credited}`);
const bal = await g.withdraw(ctx, alice);
if (bal !== 710_000n) throw new Error(`alice balance ${bal}`);
if (!(await g.audit(ctx, mintConfig))) throw new Error("supply check failed");
// Bob empties his account by sending it back (a 250,000 withdrawal would exceed this hour's
// rate limit of 5% of the pool), then closes it: closeAccount withdraws 0 with r' = 0.
await ctx.client.transfer({ from: bob.account, owner: bob.owner, to: alice.account.address, amount: 250_000n });
await g.applyPending(ctx, alice.account);
await g.closeAccount(ctx, bob);
if (!(await g.audit(ctx, mintConfig))) throw new Error("supply check failed after close");
console.log("TS DOCS EXAMPLES PASSED");
process.exit(0);
