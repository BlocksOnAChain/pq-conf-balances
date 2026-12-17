/**
 * TypeScript examples for every guide. The docs show the regions between `docs:<name>:start`
 * and `docs:<name>:end`; `run-all.ts` executes them in order against localnet in CI.
 */
import { generateKeyPairSigner, type Address } from "@solana/kit";
import { createAuditor, createTestMint, fundTokens, type AccountHandle } from "@pqcb/sdk";
import type { Ctx } from "./setup.js";

export async function createMint({ client, core, payer, auditorSeed }: Ctx) {
  const { mint } = await createTestMint(client.sender, 6); // a test SPL mint on localnet
  // docs:create-mint:start
  const auditorPublicKey = core.viewPublicKey(auditorSeed); // auditor's ML-KEM + X25519 key
  const { mintConfig, signature, computeUnits } = await client.initializeMint({
    underlyingMint: mint.address,
    authority: payer,
    auditorPublicKey,
    rateLimitBps: 500, // withdrawals ≤ 5% of the pool per hour
  });
  // docs:create-mint:end
  console.log("InitializeMint", mintConfig, signature, computeUnits);
  return { mint: mint.address, mintConfig };
}

export async function createAccount({ client }: Ctx, mint: Address, tokens: bigint) {
  // docs:create-account:start
  const owner = await generateKeyPairSigner();
  const { account, signatures, txCount, computeUnits } = await client.configureAccount({ owner, mint });
  // account.seed: 32 random bytes; every key derives from it (never from a signature).
  const backup = client.core.seedToWords(account.seed); // 24-word backup
  // docs:create-account:end
  const source = await fundTokens(client.sender, mint, owner.address, tokens);
  console.log("ConfigureAccount", account.address, txCount, "txs", computeUnits, "CU", signatures.length, backup.split(" ").length, "words");
  return { owner, account, source };
}

export async function deposit({ client }: Ctx, alice: { owner: Awaited<ReturnType<typeof generateKeyPairSigner>>; account: AccountHandle; source: Address }) {
  const { owner, account, source } = alice;
  // docs:deposit:start
  const r = await client.deposit({ account, owner, amount: 1_000_000n, source });
  // r.signature, r.computeUnits; the amount is public, the balance stays hidden after Apply
  // docs:deposit:end
  console.log("Deposit", r.signature, r.computeUnits);
}

export async function applyPending({ client }: Ctx, account: AccountHandle) {
  // docs:apply:start
  const notes = await client.pendingNotes(account); // decrypted locally from on-chain events
  const r = await client.applyPending({
    account,
    onProgress: (stage, pct) => console.log(stage, pct), // prepare → prove → upload (verify on-chain) → submit
  });
  console.log(`credited ${r.credited}, proof ${r.proofBytes} B, ${r.txCount} txs, ${r.computeUnits} CU`);
  // docs:apply:end
  return { notes: notes.notes.length, credited: r.credited };
}

export async function transfer({ client }: Ctx, alice: { owner: Awaited<ReturnType<typeof generateKeyPairSigner>>; account: AccountHandle }, bob: Address) {
  const { owner, account } = alice;
  // docs:transfer:start
  const r = await client.transfer({
    from: account,
    owner,
    to: bob,
    amount: 250_000n,
    onProgress: (stage, pct) => console.log(stage, pct),
  });
  // r = { signature, signatures, proofBytes, txCount, txBytes, computeUnits, proveMs, cm }
  // docs:transfer:end
  console.log("Transfer", r.signature, r.txCount, "txs", r.proofBytes, "B");
  return r;
}

export async function withdraw({ client }: Ctx, alice: { account: AccountHandle; source: Address }) {
  const { account, source } = alice;
  // docs:withdraw:start
  const r = await client.withdraw({ account, amount: 40_000n, destination: source });
  const { balance, inSync } = await client.getBalance({ account });
  // docs:withdraw:end
  console.log("Withdraw", r.signature, balance, inSync);
  return balance;
}

export async function audit(ctx: Ctx, mintConfig: Address) {
  const { client, core, auditorSeed } = ctx;
  // docs:audit:start
  const auditor = createAuditor({ rpc: client.rpc, programId: client.programId, core, seed: auditorSeed });
  const transfers = await auditor.decryptTransfers({ mint: mintConfig });
  const check = await auditor.reconcileSupply({ mint: mintConfig }); // { vault, rebuiltTotal, ok, flagged }
  // docs:audit:end
  console.log("audit", transfers.transfers.length, "transfers; ok =", check.ok);
  return check.ok;
}

export async function closeAccount({ client }: Ctx, bob: { owner: Awaited<ReturnType<typeof generateKeyPairSigner>>; account: AccountHandle; source: Address }) {
  const { owner, account, source } = bob;
  // docs:close-account:start
  // Apply pending notes first. closeAccount withdraws the rest with r' = 0, then closes.
  const r = await client.closeAccount({ account, owner, destination: source });
  // docs:close-account:end
  console.log("CloseAccount", r.signature, r.withdraw?.txCount ?? 0, "withdraw txs");
}
