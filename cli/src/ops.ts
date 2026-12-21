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
 *   pqcb restore <name> <24 words>          rebuild keys and channels from the seed (D-045)
 *   pqcb disclose <name> <signature> [--out file]   single-transfer disclosure (D-046)
 *   pqcb verify-disclosure <file>           check a disclosure; needs no wallet
 *   pqcb recover [<name>] [--keypair <file>] [--dry-run]
 *                                           take back the rent of abandoned one-click verify sessions and
 *                                           proof buffers whose refund address is the wallet (D-050): the
 *                                           owner of <name>, a Solana keypair file, or the CLI payer
 */
import path from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createKeyPairSignerFromBytes, type Address, type KeyPairSigner } from "@solana/kit";
import { createAuditor, createPqcbClient, createTestMint, fundTokens, keypairWalletStandard, loadAccount, toHex, verifyDisclosure, type Disclosure, type PqcbClient } from "@pqcb/sdk";
import { fileStore, loadNodeCore } from "@pqcb/sdk/node";
import { airdrop, auditorSeed, currentCluster, explorerTx, newSecretHex, PROGRAM_ID, readState, REPO, rpcs, signerFromHex, txVersion, VERIFIER_ID } from "./env.js";

const cliState = () => path.join(REPO, currentCluster() === "localnet" ? ".pqcb/cli.json" : `.pqcb/cli-${currentCluster()}.json`);
const fmt = (n: bigint | number) => n.toLocaleString("en-US");

interface CliState {
  programId: string;
  payer: string;
  verifier: string;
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
  const client = createPqcbClient({
    rpc,
    rpcSubscriptions,
    programId: s.programId as Address,
    core,
    payer,
    verifierProgram: (s.verifier ?? VERIFIER_ID()) as Address,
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
    // Reuse the auditor keys from the demo state so a running auditor service applies.
    const prev = readState();
    const s: CliState = {
      programId: PROGRAM_ID(),
      payer: newSecretHex(),
      verifier: VERIFIER_ID(),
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
  if (cmd === "restore") {
    // Rebuild a named account's wallet from its 24 words: keys and channels come from the seed.
    // The balance opening (b, r) is not derivable from the seed; the one already in the wallet
    // file is kept if it still matches the chain (otherwise the account can receive and disclose only).
    const s = load();
    const a = acct(s, a1);
    const words = argv.slice(2).join(" ");
    if (words.split(/\s+/).length !== 24) throw new Error("usage: pqcb restore <name> <24 words>");
    const { client } = await clientFor(s);
    const prev = await loadAccount(client.store, a.address as Address);
    const owner = await signerFromHex(a.ownerKey);
    const opening = prev ? { b: prev.balance, r: prev.r } : undefined;
    let r;
    try {
      r = await client.restoreAccount({ owner: owner.address, mint: s.underlyingMint as Address, seed: client.core.wordsToSeed(words), opening });
    } catch (e) {
      if (!opening || !String(e).includes("opening")) throw e;
      r = await client.restoreAccount({ owner: owner.address, mint: s.underlyingMint as Address, seed: client.core.wordsToSeed(words) });
    }
    console.log(`${a1}: restored keys and ${r.channels} outgoing channel(s) from the seed; balance opening ${r.openingRestored ? "kept from the wallet" : "unknown (receive and disclose only)"}`);
    return 0;
  }
  if (cmd === "disclose") {
    const s = load();
    const a = acct(s, a1);
    if (!a2) throw new Error("usage: pqcb disclose <name> <transfer signature> [--out file]");
    const { client } = await clientFor(s);
    const d = await client.exportDisclosure({ account: a.address as Address, signature: a2, cluster: currentCluster() });
    const file = flag(argv, "--out", "");
    const json = JSON.stringify(d, null, 2) + "\n";
    if (file) {
      writeFileSync(file, json);
      console.log(`disclosure of ${fmt(BigInt(d.amount))} (${d.sender} → ${d.recipient}) written to ${file}`);
    } else process.stdout.write(json);
    return 0;
  }
  if (cmd === "verify-disclosure") {
    if (!a1) throw new Error("usage: pqcb verify-disclosure <file>");
    const d = JSON.parse(readFileSync(a1, "utf8")) as Disclosure;
    const { rpc } = rpcs();
    try {
      const v = await verifyDisclosure({ rpc, core: loadNodeCore(), programId: PROGRAM_ID(), disclosure: d });
      console.log(`VALID: ${v.sender} → ${v.recipient} transferred ${fmt(v.amount)} (mint config ${v.mintConfig}, slot ${v.slot})`);
      console.log(`  ${explorerTx(v.signature)}`);
      return 0;
    } catch (e) {
      console.log(`INVALID: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }
  if (cmd === "recover") {
    const args = argv.slice(1);
    const kpFile = args.includes("--keypair") ? flag(args, "--keypair", "") : "";
    const name = a1 && !a1.startsWith("--") ? a1 : undefined;
    const st = existsSync(cliState()) ? load() : null;
    let wallet: KeyPairSigner;
    if (kpFile) wallet = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(kpFile, "utf8")) as number[]));
    else if (st && name) wallet = await signerFromHex(acct(st, name).ownerKey);
    else if (st) wallet = await signerFromHex(st.payer);
    else throw new Error("no wallet: pass --keypair <file>, or run `pqcb mint create` first to use the CLI payer");
    const { rpc, rpcSubscriptions } = rpcs();
    const client = createPqcbClient({ rpc, rpcSubscriptions, programId: (st?.programId ?? PROGRAM_ID()) as Address, verifierProgram: (st?.verifier ?? VERIFIER_ID()) as Address, core: loadNodeCore(), payer: wallet, txVersion: txVersion() });
    const found = await client.findRecoverable(wallet.address);
    const states = ["", "open", "verified", "rejected"];
    console.log(`wallet ${wallet.address}: ${found.accounts.length} recoverable account(s), ${fmt(found.lamports)} lamports`);
    for (const x of found.accounts) console.log(`  ${x.kind} ${x.address} ${fmt(x.lamports)} lamports (${x.kind === "verify-session" ? (states[x.state] ?? x.state) : `buffer kind ${x.state}`})`);
    if (args.includes("--dry-run") || found.accounts.length === 0) return 0;
    const r = await client.recoverAbandoned({ wallet: keypairWalletStandard(wallet).wallet });
    console.log(`recovered ${r.recovered.length} account(s), ${fmt(r.lamports)} lamports to ${wallet.address}; ${r.walletRequests} wallet request, ${r.signatures.length} transaction(s), fees ${fmt(r.walletFees)}`);
    for (const sig of r.signatures) console.log(`  ${explorerTx(sig)}`);
    for (const f of r.failed) console.log(`  failed (${f.accounts.length} account(s)): ${f.error}`);
    return r.failed.length === 0 ? 0 : 1;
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
