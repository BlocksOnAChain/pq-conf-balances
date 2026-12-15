/**
 * Per-operation CLI commands (used by the docs' CLI tabs). Localnet or devnet.
 * State: .pqcb/cli-<cluster>.json (payer, pool, named accounts); wallet secrets: .pqcb/wallets-cli.json.
 *
 *   pqcb mint create [--rate-limit-bps 500]
 *   pqcb account create <name> [--tokens 5000000]
 *   pqcb deposit <name> <amount>
 *   pqcb apply <name>
 *   pqcb transfer <from> <to> <amount>
 *   pqcb withdraw <name> <amount>
 *   pqcb balance <name>
 *   pqcb audit
 *   pqcb account close <name>
 */
import path from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type Address, type KeyPairSigner } from "@solana/kit";
import { createAuditor, createLocalAttestor, createPqcbClient, createTestMint, fundTokens, fromHex, toHex, type PqcbClient } from "@pqcb/sdk";
import { fileStore, loadNodeCore } from "@pqcb/sdk/node";
import { airdrop, auditorSeed, currentCluster, explorerTx, newSecretHex, PROGRAM_ID, readState, REPO, rpcs, signerFromHex, txVersion } from "./env.js";

const cliState = () => path.join(REPO, currentCluster() === "localnet" ? ".pqcb/cli.json" : `.pqcb/cli-${currentCluster()}.json`);
const fmt = (n: bigint | number) => n.toLocaleString("en-US");

interface CliState {
  programId: string;
  payer: string;
  attestor: string;
  auditorShares: string[];
  underlyingMint?: string;
  mintConfig?: string;
  accounts: Record<string, { address: string; ownerKey: string; token: string }>;
}

function load(): CliState {
  if (!existsSync(cliState())) throw new Error("no .pqcb/cli.json; run `pqcb mint create` first");
  return JSON.parse(readFileSync(cliState(), "utf8")) as CliState;
}
function save(s: CliState) {
  mkdirSync(path.dirname(cliState()), { recursive: true });
  writeFileSync(cliState(), JSON.stringify(s, null, 2));
}

async function clientFor(s: CliState): Promise<{ client: PqcbClient; payer: KeyPairSigner }> {
  const core = loadNodeCore();
  const { rpc, rpcSubscriptions } = rpcs();
  const payer = await signerFromHex(s.payer);
  const attestor = await createLocalAttestor(core, s.programId as Address, fromHex(s.attestor));
  const client = createPqcbClient({
    rpc,
    rpcSubscriptions,
    programId: s.programId as Address,
    core,
    payer,
    attestor,
    txVersion: txVersion(),
    store: fileStore(path.join(REPO, currentCluster() === "localnet" ? ".pqcb/wallets-cli.json" : `.pqcb/wallets-cli-${currentCluster()}.json`)),
    auditorPublicKey: core.viewPublicKey(auditorSeed(core, s.auditorShares)),
  });
  return { client, payer };
}

function acct(s: CliState, name: string | undefined) {
  const a = name ? s.accounts[name] : undefined;
  if (!a) throw new Error(`unknown account "${name}"; create it with \`pqcb account create ${name ?? "<name>"}\``);
  return a;
}

function flag(args: string[], name: string, dflt: string): string {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
}

const amount = (x: string | undefined) => {
  if (!x || !/^\d+$/.test(x)) throw new Error("amount must be a whole number of base units");
  return BigInt(x);
};

const out = (label: string, r: { signature: string; txCount?: number; computeUnits?: number; proofBytes?: number; txBytes?: number }) => {
  const parts = [r.txCount !== undefined ? `${r.txCount} txs` : "", r.txBytes ? `${fmt(r.txBytes)} B` : "", r.computeUnits ? `${fmt(r.computeUnits)} CU` : "", r.proofBytes ? `proof ${fmt(r.proofBytes)} B` : ""].filter(Boolean);
  console.log(`${label}: ${parts.join(", ")}`);
  console.log(`  ${explorerTx(r.signature)}`);
};

export async function ops(argv: string[]): Promise<number | null> {
  const [cmd, a1, a2, a3] = argv;
  if (cmd === "mint" && a1 === "create") {
    const core = loadNodeCore();
    const { rpc, rpcSubscriptions } = rpcs();
    // Reuse the attestor + auditor keys from the demo state so a running auditor service applies.
    const prev = readState();
    const s: CliState = {
      programId: PROGRAM_ID(),
      payer: newSecretHex(),
      attestor: prev?.attestor ?? newSecretHex(),
      auditorShares:
        prev?.auditorShares ??
        (() => {
          const sh = core.splitShares(core.newSeed());
          return [0, 1, 2].map((i) => toHex(sh.slice(33 * i, 33 * i + 33)));
        })(),
      accounts: {},
    };
    const { client, payer } = await clientFor(s);
    await airdrop(rpc, rpcSubscriptions, payer.address, 100);
    const { mint } = await createTestMint(client.sender, 6);
    const bps = Number(flag(argv, "--rate-limit-bps", "500"));
    const init = await client.initializeMint({ underlyingMint: mint.address, authority: payer, auditorPublicKey: core.viewPublicKey(auditorSeed(core, s.auditorShares)), rateLimitBps: bps });
    s.underlyingMint = mint.address;
    s.mintConfig = init.mintConfig;
    save(s);
    console.log(`underlying mint ${mint.address} (test mint, 6 decimals)`);
    console.log(`mint config     ${init.mintConfig} (rate limit ${bps} bps / hour)`);
    out("InitializeMint", { ...init, txCount: 1 });
    return 0;
  }
  if (cmd === "account" && a1 === "create") {
    const s = load();
    if (!a2) throw new Error("usage: pqcb account create <name> [--tokens N]");
    const { client } = await clientFor(s);
    const ownerKey = newSecretHex();
    const owner = await signerFromHex(ownerKey);
    const token = await fundTokens(client.sender, s.underlyingMint as Address, owner.address, amount(flag(argv, "--tokens", "0")));
    const cfg = await client.configureAccount({ owner, mint: s.underlyingMint as Address });
    s.accounts[a2] = { address: cfg.account.address, ownerKey, token };
    save(s);
    console.log(`${a2}: account ${cfg.account.address}, token account ${token}`);
    console.log(`backup (24 words, ${currentCluster()} throwaway): ${client.core.seedToWords(cfg.account.seed)}`);
    out("ConfigureAccount + auditor channel", cfg);
    return 0;
  }
  if (cmd === "account" && a1 === "close") {
    const s = load();
    const a = acct(s, a2);
    const { client } = await clientFor(s);
    const owner = await signerFromHex(a.ownerKey);
    const r = await client.closeAccount({ account: a.address as Address, owner, destination: a.token as Address });
    if (r.withdraw) out("Withdraw (all, r' = 0)", r.withdraw);
    out("CloseAccount", r);
    delete s.accounts[a2!];
    save(s);
    return 0;
  }
  if (cmd === "deposit") {
    const s = load();
    const a = acct(s, a1);
    const { client } = await clientFor(s);
    out("Deposit", await client.deposit({ account: a.address as Address, owner: await signerFromHex(a.ownerKey), amount: amount(a2), source: a.token as Address }));
    return 0;
  }
  if (cmd === "apply") {
    const s = load();
    const a = acct(s, a1);
    const { client } = await clientFor(s);
    const r = await client.applyPending({ account: a.address as Address });
    out(`ApplyPendingBalance (credited ${fmt(r.credited)})`, r);
    return 0;
  }
  if (cmd === "transfer") {
    const s = load();
    const from = acct(s, a1);
    const to = acct(s, a2);
    const { client } = await clientFor(s);
    out("Transfer", await client.transfer({ from: from.address as Address, owner: await signerFromHex(from.ownerKey), to: to.address as Address, amount: amount(a3) }));
    return 0;
  }
  if (cmd === "withdraw") {
    const s = load();
    const a = acct(s, a1);
    const { client } = await clientFor(s);
    out("Withdraw", await client.withdraw({ account: a.address as Address, amount: amount(a2), destination: a.token as Address }));
    return 0;
  }
  if (cmd === "audit") {
    const s = load();
    const core = loadNodeCore();
    const { rpc } = rpcs();
    const auditor = createAuditor({ rpc, programId: s.programId as Address, core, seed: auditorSeed(core, s.auditorShares) });
    const t = await auditor.decryptTransfers({ mint: s.mintConfig as Address });
    for (const x of t.transfers) console.log(`transfer ${x.sender} → ${x.recipient}: ${x.amount === null ? "UNDECRYPTABLE" : fmt(x.amount)}`);
    const r = await auditor.reconcileSupply({ mint: s.mintConfig as Address });
    console.log(`vault ${fmt(r.vault)} · rebuilt ${fmt(r.rebuiltTotal)} · flagged ${r.flagged.length} · supply check ${r.ok ? "OK" : "FAILED"}`);
    return r.ok ? 0 : 1;
  }
  if (cmd === "balance") {
    const s = load();
    const a = acct(s, a1);
    const { client } = await clientFor(s);
    const b = await client.getBalance({ account: a.address as Address });
    console.log(`${a1}: ${fmt(b.balance)} (pending deposits ${fmt(b.pendingDeposits)}, pending notes ${b.pendingNotes})${b.inSync ? " ✓ matches on-chain commitment" : " ✗ out of sync"}`);
    return b.inSync ? 0 : 1;
  }
  return null;
}
