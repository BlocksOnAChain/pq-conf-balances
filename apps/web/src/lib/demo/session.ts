"use client";
/**
 * Demo session (showcase, D-051): a demo key that pays for the demo's infrastructure and for Bob's
 * and Carol's actions, a demo-generated wallet for Alice (the visitor), three personas, a fresh test
 * mint and pool, and an SDK client that proves in the Web Worker; each proof is verified on-chain by
 * the streaming verifier program (D-035). Runs on localnet or devnet (chosen at build time,
 * lib/cluster.ts); mainnet is refused. Keys are generated for the demo and kept in localStorage.
 *
 * Alice's wallet is her account owner key. It signs where a real wallet would ask for an approval:
 * one-click operations go through the SDK's wallet interface (`keypairWalletStandard` over the demo
 * key, one signing request per operation, D-048), and every request is counted, so each action can
 * show how many approvals a real wallet would show. On devnet both the demo key and Alice's wallet
 * are funded by the service faucet.
 */
import {
  AccountRole,
  airdropFactory,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpcSubscriptions,
  type Address,
  type KeyPairSigner,
  type Signature,
  type TransactionPartialSigner,
} from "@solana/kit";
import {
  AccountHandle,
  createPqcbClient,
  createRateLimitedRpc,
  createTestMint,
  detectCluster,
  explorerUrl,
  feeForMessage,
  fromB64,
  fromHex,
  fundTokens,
  keypairWalletStandard,
  loadAccount,
  localStorageStore,
  saveAccount,
  sendWireAndConfirm,
  sessionSpace,
  toHex,
  tokenAmount,
  transferSolIx,
  walletSignerOf,
  walletTransaction,
  type OneClickReport,
  type OneClickWallet,
  type PqcbClient,
  type PqcbCore,
} from "@pqcb/sdk";
import { getWorkerProver, type WorkerProver } from "@/lib/prover";
import { BUILD_CLUSTER, BUILD_DEFAULTS, BUILD_TX_VERSION } from "@/lib/cluster";
import { INS } from "@/lib/results";
import { makeBackup, seedFromWords, type Backup } from "@/lib/demo/backup";

export interface DemoConfig {
  rpcUrl: string;
  wsUrl: string;
  serviceUrl: string;
}

export const DEFAULT_CONFIG: DemoConfig = BUILD_DEFAULTS;

export interface ServiceConfig {
  programId: Address;
  /** Streaming verifier program (D-035). */
  verifier: Address;
  auditorPublicKey: string; // b64
  verification: string;
  keyShares: string;
  cluster?: "localnet" | "devnet";
  faucet?: { address: Address; lamports: string; perIpPerDay: number; globalPerHour: number } | null;
}

export interface Persona {
  name: "Alice" | "Bob" | "Carol";
  /** Account owner. Alice's is her demo-generated wallet. */
  owner: KeyPairSigner;
  ownerHex: string;
  token?: Address;
  account?: Address;
}

/**
 * Demo progress (UI only, D-026, D-028, D-051): which actions this browser has completed, so the
 * demo can lock later steps until earlier ones are done. `read:N` marks an explainer step as read;
 * `crqc` records that step 1 was switched to its second state; `returned` records that the leftover
 * devnet SOL went back to the faucet. Nothing on-chain depends on it.
 */
export type ProgressKey =
  | "connect"
  | "pool"
  | "configure"
  | "backup"
  | "deposit"
  | "applyAlice"
  | "transfer"
  | "views"
  | "applyBob"
  | "applyBob2"
  | "wipe"
  | "restore"
  | "sendAgain"
  | "disclose"
  | "abandon"
  | "recover"
  | "withdraw"
  | "crqc"
  | "returned"
  | `read:${number}`
  | `attack:${string}`;

/** Base fee per signature (lamports); the SDK sets no priority fee. */
const LAMPORTS_PER_SIGNATURE = 5000n;

export interface TxRecord {
  label: string;
  signature: Signature;
  cu?: number;
  at: number;
}

/** Approvals a real wallet would show for one of Alice's actions, as measured (D-051). */
export interface Approvals {
  /** Signing requests the SDK made to Alice's wallet (one pop-up each). */
  requests: number;
  /** Transactions signed over those requests. */
  transactions: number;
  /** true when the count comes from the SDK's one-click report (`walletRequests`). */
  oneClick: boolean;
}

/** JSON-safe copy of the SDK's `OneClickReport` (bigints as decimal strings). */
export type OneClickOutcome = {
  [K in keyof OneClickReport]: OneClickReport[K] extends bigint ? string : K extends "budget" ? Record<string, string | number> : OneClickReport[K];
};

export function toOneClickOutcome(r: OneClickReport): OneClickOutcome {
  const big = (o: object) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));
  return { ...(big(r) as object), budget: big(r.budget) } as OneClickOutcome;
}

/** Separate storage per cluster, so localnet keys never mix with devnet ones. */
const LS = `pqcb-demo:${BUILD_CLUSTER}:`;
export const WALLET_LS = BUILD_CLUSTER === "localnet" ? "pqcb-demo-wallet:" : `pqcb-demo-wallet:${BUILD_CLUSTER}:`;
const save = (k: string, v: unknown) => localStorage.setItem(LS + k, JSON.stringify(v));
/**
 * Saved-session format. 3 = showcase (D-051): ten steps, Alice's demo wallet, new progress keys.
 * 4 = Stage 4: account layout v3 on a new program id, and the backup holds the 24 words only. A
 * session saved by an older build (format 2 or 3, or none) is discarded and the demo starts at step 0.
 */
const SESSION_FORMAT = 4;
function dropOldSession() {
  const s = localStorage.getItem(LS + "state");
  if (!s) return;
  let format: unknown;
  try {
    format = (JSON.parse(s) as { format?: unknown }).format;
  } catch {
    format = undefined;
  }
  if (format === SESSION_FORMAT) return;
  for (const k of Object.keys(localStorage)) if (k.startsWith(LS) || k.startsWith(WALLET_LS)) localStorage.removeItem(k);
}
const load = <T,>(k: string): T | null => {
  const s = localStorage.getItem(LS + k);
  return s ? (JSON.parse(s) as T) : null;
};

export function explorerTx(sig: string, rpcUrl: string) {
  return explorerUrl("tx", sig, BUILD_CLUSTER, rpcUrl);
}
export function explorerAddress(a: string, rpcUrl: string) {
  return explorerUrl("address", a, BUILD_CLUSTER, rpcUrl);
}

/** The wallet-standard chain of this build (only used as the `chain` field of signing requests). */
export const WALLET_CHAIN: `solana:${string}` = BUILD_CLUSTER === "devnet" ? "solana:devnet" : "solana:localnet";

/**
 * A signer for Alice's owner key that counts every signing request the SDK makes to it, for the
 * actions that are not one-click (ConfigureAccount + OpenAuditorChannel, Deposit). A real wallet
 * behind a `TransactionSigner` shows one approval per `signTransactions` call.
 */
function countingOwner(k: KeyPairSigner, log: { requests: number; transactions: number }): TransactionPartialSigner {
  return {
    address: k.address,
    async signTransactions(txs, config) {
      log.requests++;
      log.transactions += txs.length;
      return k.signTransactions(txs, config);
    },
  };
}

export class DemoSession {
  cfg: DemoConfig;
  service?: ServiceConfig;
  /** The demo key: pays for the pool, Bob's and Carol's actions, the attack lab and buffer rent. */
  payer?: KeyPairSigner;
  personas: Partial<Record<Persona["name"], Persona>> = {};
  mint?: Address;
  mintConfig?: Address;
  client?: PqcbClient;
  prover: WorkerProver;
  payerHex?: string;
  txs: TxRecord[] = [];
  progress: Partial<Record<ProgressKey, true>> = {};
  /** Recorded outcome of each completed action (UI only, D-028), shown again when a step is revisited. */
  outcomes: Record<string, unknown> = {};
  /** Bumped on every change; the React hook subscribes to it. */
  version = 0;
  listeners = new Set<() => void>();

  constructor() {
    dropOldSession();
    // Only the localnet build lets visitors point the demo at other local endpoints.
    this.cfg = (BUILD_CLUSTER === "localnet" ? load<DemoConfig>("config") : null) ?? DEFAULT_CONFIG;
    this.prover = getWorkerProver();
    // Progress is read synchronously so locked steps are known before the async restore.
    if (load("state")) {
      this.progress = load<DemoSession["progress"]>("progress") ?? {};
      this.outcomes = load<Record<string, unknown>>("outcomes") ?? {};
      // The page died while the abandon step's withdraw was uploading (the button reloads the page;
      // a manual reload or a closed tab does the same): the step's first action is complete.
      if (this.outcomes.abandon && !this.progress.abandon) {
        this.progress = { ...this.progress, abandon: true };
        save("progress", this.progress);
      }
    }
  }

  emit() {
    this.version++;
    for (const l of this.listeners) l();
  }
  done(k: ProgressKey): boolean {
    return !!this.progress[k];
  }
  mark(k: ProgressKey) {
    this.progress = { ...this.progress, [k]: true };
    save("progress", this.progress);
    this.emit();
  }
  outcome<T>(k: string): T | undefined {
    return this.outcomes[k] as T | undefined;
  }
  setOutcome(k: string, v: unknown) {
    this.outcomes = { ...this.outcomes, [k]: v };
    save("outcomes", this.outcomes);
    this.emit();
  }
  record(label: string, signature: Signature, cu?: number) {
    this.txs = [{ label, signature, cu, at: Date.now() }, ...this.txs].slice(0, 400);
    save("txs", this.txs);
    this.emit();
  }

  private clusterChecked = false;
  /** Refuse anything but this build's cluster: loopback for localnet, devnet's genesis hash for devnet. */
  async checkCluster() {
    if (this.clusterChecked) return;
    const c = await detectCluster(this.cfg.rpcUrl);
    if (c !== BUILD_CLUSTER) throw new Error(`This demo build runs on ${BUILD_CLUSTER}; the RPC is ${c}.`);
    this.clusterChecked = true;
  }

  rpc() {
    const h = new URL(this.cfg.rpcUrl).hostname;
    if (BUILD_CLUSTER === "localnet" && !["127.0.0.1", "localhost"].includes(h)) throw new Error("This demo build is localnet only.");
    // No WebSocket on devnet: a refused connection failed the whole proof upload (D-088).
    return { rpc: createRateLimitedRpc(this.cfg.rpcUrl), rpcSubscriptions: BUILD_CLUSTER === "localnet" ? createSolanaRpcSubscriptions(this.cfg.wsUrl) : undefined };
  }

  async fetchService(): Promise<ServiceConfig> {
    const r = await fetch(`${this.cfg.serviceUrl}/config`);
    if (!r.ok) throw new Error(`auditor service not reachable at ${this.cfg.serviceUrl}`);
    const svc = (await r.json()) as ServiceConfig;
    if ((svc.cluster ?? "localnet") !== BUILD_CLUSTER) throw new Error(`service runs on ${svc.cluster}, this build on ${BUILD_CLUSTER}`);
    this.service = svc;
    return this.service;
  }

  /**
   * The SDK needs a synchronous core for small helpers inside the client. We load the WASM core
   * on the main thread too (same module the worker uses); proofs still go to the worker.
   */
  private mainCore?: PqcbCore;
  async core(): Promise<PqcbCore> {
    if (this.mainCore) return this.mainCore;
    const url = "/wasm/pqcb_prover.js";
    const mod = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url)) as PqcbCore & { default: (o: { module_or_path: string }) => Promise<unknown> };
    await mod.default({ module_or_path: "/wasm/pqcb_prover_bg.wasm" });
    this.mainCore = mod;
    return mod;
  }

  private restoring?: Promise<boolean>;
  /**
   * Resume a saved session (once per page): keys, personas and client, then the recovery of rent an
   * interrupted action left behind (`resumeInterrupted`). Actions wait for it (`whenReady`).
   */
  restore(): Promise<boolean> {
    this.restoring ??= this.restoreSession();
    return this.restoring;
  }
  /** Resolves when the saved session is resumed and any stranded rent recovered (never rejects). */
  async whenReady(): Promise<void> {
    await this.restoring?.catch(() => undefined);
  }

  private async restoreSession(): Promise<boolean> {
    const st = load<{ payer: string; personas: Record<string, { ownerHex: string; token?: Address; account?: Address }>; mint?: Address; mintConfig?: Address }>("state");
    this.txs = load<TxRecord[]>("txs") ?? [];
    if (!st) return false;
    this.payerHex = st.payer;
    this.payer = await createKeyPairSignerFromPrivateKeyBytes(fromHex(st.payer));
    for (const [name, p] of Object.entries(st.personas)) {
      this.personas[name as Persona["name"]] = { name: name as Persona["name"], owner: await createKeyPairSignerFromPrivateKeyBytes(fromHex(p.ownerHex)), ownerHex: p.ownerHex, token: p.token, account: p.account };
    }
    this.mint = st.mint;
    this.mintConfig = st.mintConfig;
    await this.fetchService().catch(() => undefined);
    if (this.service) await this.checkCluster().then(() => this.makeClient()).catch(() => undefined);
    this.emit();
    if (this.client) await this.resumeInterrupted().catch((e) => console.error("pqcb demo: recovery of stranded rent failed", e));
    return true;
  }

  /** Shown once after a reload that recovered the rent of an interrupted action (UI only). */
  resumeNote: string | null = null;

  /**
   * An action that was running when the page reloaded or closed leaves its verify session and proof
   * buffers open: their rent is stranded, and only the key they name as refund address can close
   * them. On load, close every one whose refund address is Alice's wallet or the demo key (the
   * SDK's findRecoverable / recoverAbandoned, D-050), before anything else runs, so the interrupted
   * action can simply run again. Step 8's abandoned withdraw is left for step 8 to recover.
   */
  private async resumeInterrupted(): Promise<void> {
    const abandonPending = !!this.outcomes.abandon && !this.progress.recover;
    const r = await this.recoverStranded({ alice: !abandonPending });
    if (r.accounts === 0 && r.failed === 0) return;
    const parts = [] as string[];
    if (r.accounts > 0)
      parts.push(
        `The page was reloaded while an action was running. ${r.accounts} account${r.accounts === 1 ? "" : "s"} it had opened (verify session or proof buffer) ${r.accounts === 1 ? "was" : "were"} closed, and ${r.lamports.toLocaleString("en-US")} lamports of rent went back to ${r.to.join(" and ")}. Run the action again to continue.`,
      );
    if (r.failed > 0) parts.push(`${r.failed} account${r.failed === 1 ? "" : "s"} could not be closed now; Restart demo closes them before it returns the SOL.`);
    this.resumeNote = parts.join(" ");
    this.emit();
  }

  /**
   * Close the verify sessions and proof buffers whose refund address is Alice's wallet (`alice`) or
   * the demo key, and take their rent back (SDK `recoverAbandoned`; each key pays its own close
   * fees). Nothing else may be running: an open session of a running action would be closed too.
   */
  async recoverStranded(o: { alice?: boolean } = {}): Promise<{ accounts: number; lamports: bigint; failed: number; to: string[]; signatures: string[] }> {
    const out = { accounts: 0, lamports: 0n, failed: 0, to: [] as string[], signatures: [] as string[] };
    const c = this.client;
    if (!c || !this.payer) return out;
    const keys: { label: string; signer: KeyPairSigner }[] = [];
    if (o.alice !== false && this.personas.Alice) keys.push({ label: "Alice's wallet", signer: this.personas.Alice.owner });
    keys.push({ label: "the demo key", signer: this.payer });
    for (const k of keys) {
      const r = await c.recoverAbandoned({ wallet: keypairWalletStandard(k.signer, WALLET_CHAIN).wallet });
      for (const sig of r.signatures) this.record(`Recover ${r.lamports.toLocaleString("en-US")} lamports of stranded rent to ${k.label}`, sig);
      out.accounts += r.recovered.length;
      out.lamports += r.lamports;
      out.failed += r.failed.reduce((t, f) => t + f.accounts.length, 0);
      out.signatures.push(...r.signatures);
      if (r.recovered.length > 0) out.to.push(k.label);
      if (r.failed.length > 0) console.error(`pqcb demo: closing stranded accounts of ${k.label} failed`, r.failed);
    }
    return out;
  }

  persist() {
    if (!this.payer) return;
    save("state", {
      format: SESSION_FORMAT,
      payer: this.payerHex,
      personas: Object.fromEntries(Object.entries(this.personas).map(([k, p]) => [k, { ownerHex: p!.ownerHex, token: p!.token, account: p!.account }])),
      mint: this.mint,
      mintConfig: this.mintConfig,
    });
  }

  setConfig(c: DemoConfig) {
    this.cfg = c;
    save("config", c);
    this.emit();
  }

  async makeClient() {
    const { rpc, rpcSubscriptions } = this.rpc();
    const core = await this.core();
    const svc = this.service ?? (await this.fetchService());
    this.client = createPqcbClient({
      rpc,
      rpcSubscriptions,
      programId: svc.programId,
      core,
      payer: this.payer!,
      verifierProgram: svc.verifier,
      prover: this.prover,
      store: localStorageStore(WALLET_LS),
      auditorPublicKey: fromB64(svc.auditorPublicKey),
      txVersion: BUILD_TX_VERSION,
    });
    return this.client;
  }

  // ---------------------------------------------------------------- Alice's demo wallet

  /** Alice's wallet address (her account owner). */
  get walletAddress(): Address | undefined {
    return this.personas.Alice?.owner.address;
  }

  /** Signing requests sent to Alice's wallet in this page (counted, D-051). */
  walletLog = { requests: 0, transactions: 0 };
  private oneClickWallet?: OneClickWallet;
  /**
   * Alice's wallet as the SDK's one-click wallet: the SDK's `keypairWalletStandard` over her
   * demo-generated key (a wallet-standard account + `solana:signTransaction` feature that signs
   * without asking), wrapped to count requests in this page.
   */
  wallet(): OneClickWallet {
    if (this.oneClickWallet) return this.oneClickWallet;
    const inner = keypairWalletStandard(this.personas.Alice!.owner, WALLET_CHAIN).wallet;
    const log = this.walletLog;
    this.oneClickWallet = {
      address: inner.address,
      async signTransactions(t) {
        log.requests++;
        log.transactions += t.length;
        return inner.signTransactions(t);
      },
    };
    return this.oneClickWallet;
  }

  /** Alice's owner key as a counting signer, for ConfigureAccount and Deposit (not one-click). */
  countedOwner(): { signer: TransactionPartialSigner; log: { requests: number; transactions: number } } {
    const log = { requests: 0, transactions: 0 };
    return { signer: countingOwner(this.personas.Alice!.owner, log), log };
  }

  async lamports(a: Address): Promise<bigint> {
    const { value } = await this.client!.sender.rpc.getBalance(a, { commitment: "confirmed" }).send();
    return BigInt(value);
  }

  async tokenBalance(ata: Address): Promise<bigint> {
    const { value } = await this.client!.sender.rpc.getAccountInfo(ata, { encoding: "base64", commitment: "confirmed" }).send();
    return value ? tokenAmount(fromB64((value.data as unknown as [string, string])[0])) : 0n;
  }

  // ---------------------------------------------------------------- step 0

  private async faucet(to: Address, label: string): Promise<{ signature: Signature; lamports: string }> {
    const r = await fetch(`${this.cfg.serviceUrl}/faucet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: to }) });
    const j = (await r.json()) as { ok: boolean; signature?: Signature; lamports?: string; error?: string };
    if (!j.ok || !j.signature) throw new Error(`devnet faucet: ${j.error ?? r.status}`);
    this.record(`Faucet: ${Number(j.lamports) / 1e9} SOL to ${label} (devnet)`, j.signature);
    return { signature: j.signature, lamports: String(j.lamports) };
  }

  private async airdrop(to: Address, lamports: bigint, label: string): Promise<{ signature: Signature; lamports: string }> {
    const { rpc, rpcSubscriptions } = this.rpc();
    const drop = airdropFactory({ rpc, rpcSubscriptions } as never) as unknown as (c: { recipientAddress: Address; lamports: bigint; commitment: "confirmed" }) => Promise<Signature>;
    const sig = await drop({ recipientAddress: to, lamports, commitment: "confirmed" });
    this.record(`Airdrop ${Number(lamports) / 1e9} SOL to ${label} (localnet)`, sig);
    return { signature: sig, lamports: lamports.toString() };
  }

  /**
   * Step 0: the demo key and three personas (Alice's owner key is her demo wallet), then funding:
   * the faucet (devnet) or an airdrop (localnet) for the demo key, then for Alice's wallet. A retry
   * after a failed payout keeps the keys and funds only what is still missing.
   */
  async connect(): Promise<void> {
    await this.fetchService();
    await this.checkCluster();
    type Funded = { signature: string; lamports: string };
    let conn = this.outcomes.connect as { payer?: Funded; wallet?: Funded } | undefined;
    if (!this.payer || !conn?.payer) {
      const secret = crypto.getRandomValues(new Uint8Array(32));
      this.payerHex = toHex(secret);
      this.payer = await createKeyPairSignerFromPrivateKeyBytes(secret);
      this.personas = {};
      for (const name of ["Alice", "Bob", "Carol"] as const) {
        const hex = toHex(crypto.getRandomValues(new Uint8Array(32)));
        this.personas[name] = { name, owner: await createKeyPairSignerFromPrivateKeyBytes(fromHex(hex)), ownerHex: hex };
      }
      this.oneClickWallet = undefined;
      this.mint = this.mintConfig = undefined;
      // New keys mean new personas: every later step starts over.
      this.progress = {};
      this.outcomes = {};
      save("progress", this.progress);
      this.persist();
      const payer = BUILD_CLUSTER === "devnet" ? await this.faucet(this.payer.address, "the demo key") : await this.airdrop(this.payer.address, 50_000_000_000n, "the demo key");
      conn = { payer };
      this.setOutcome("connect", conn);
    }
    if (!conn.wallet) {
      const alice = this.walletAddress!;
      const wallet = BUILD_CLUSTER === "devnet" ? await this.faucet(alice, "Alice's demo wallet") : await this.airdrop(alice, 10_000_000_000n, "Alice's demo wallet");
      conn = { ...conn, wallet };
      this.setOutcome("connect", conn);
    }
    await this.makeClient();
    this.persist();
    this.mark("connect");
  }

  /** Step 0: test SPL mint, tokens for Alice (and some for Bob's optional deposit), and a fresh pqcb pool (MintConfig + vault). */
  async createPool(): Promise<void> {
    const c = this.client!;
    const { mint } = await createTestMint(c.sender, 6);
    this.mint = mint.address;
    const amounts = { Alice: 5_000_000n, Bob: 100_000n, Carol: 0n };
    for (const p of Object.values(this.personas)) p!.token = await fundTokens(c.sender, mint.address, p!.owner.address, amounts[p!.name]);
    const r = await c.initializeMint({ underlyingMint: mint.address, authority: this.payer!, auditorPublicKey: fromB64(this.service!.auditorPublicKey), rateLimitBps: 500 });
    this.mintConfig = r.mintConfig;
    this.record("InitializeMint (pool, 5%/hour rate limit)", r.signature, r.computeUnits);
    this.persist();
    this.setOutcome("pool", { signature: r.signature, computeUnits: r.computeUnits });
    this.mark("pool");
  }

  // ---------------------------------------------------------------- backup and restore (steps 2, 6; shown as 3, 7)

  backup(): Backup | null {
    return load<Backup>("backup");
  }

  /** Step 2 (shown as 3): keep Alice's 24 words for the demo (her balance opening lives on-chain, D-080). */
  async makeBackup(): Promise<void> {
    const a = await this.handle("Alice");
    if (!a) throw new Error("Configure Alice's account first.");
    save("backup", makeBackup(await this.core(), a.seed));
    this.mark("backup");
  }

  /** Step 6 (shown as 7): the 24 words back to the seed; a wrong word fails the BIP-39 checksum. */
  async seedFromWords(words: string): Promise<Uint8Array> {
    return seedFromWords(await this.core(), words);
  }

  /**
   * Step 6 (shown as 7): delete Alice's local wallet state (seed, opening, channel cache) and the
   * stored 24 words from this browser's storage. The words stay in this page's memory only, for the
   * paste button, and are gone on reload.
   */
  wipeAlice(): void {
    const a = this.personas.Alice?.account;
    if (a) localStorage.removeItem(`${WALLET_LS}account:${a}`);
    this.wordsInMemory = this.backup()?.words ?? this.wordsInMemory;
    localStorage.removeItem(LS + "backup");
  }

  /** The 24 words kept in memory by the wipe (never stored). */
  wordsInMemory: string | null = null;

  /** The words for the restore step's paste button: stored backup, else the in-memory copy. */
  pasteableWords(): string | null {
    return this.backup()?.words ?? this.wordsInMemory;
  }

  // ---------------------------------------------------------------- leftovers

  /**
   * Devnet: send what is left on the demo key and on Alice's wallet back to the faucet, so the next
   * visitor can be funded. Each ends at exactly 0 lamports (balance − fee transferred), so no later
   * transaction can use it as fee payer (D-028, note 9).
   */
  async returnLeftover(): Promise<bigint> {
    const to = this.service?.faucet?.address;
    if (BUILD_CLUSTER !== "devnet" || !to || !this.payer || !this.client) return 0n;
    let total = 0n;
    const out: { lamports: string; signature: string; from: string }[] = [];
    // Alice's wallet first: a legacy transaction it pays for itself, as a wallet would send it.
    const alice = this.personas.Alice?.owner;
    if (alice) {
      const bal = await this.lamports(alice.address);
      const { value: bh } = await this.client.sender.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const build = (l: bigint) => walletTransaction(alice.address, [transferSolIx(walletSignerOf(alice.address), to, l)], bh as never);
      const fee = bal > 0n ? await feeForMessage(this.client.sender.rpc, build(0n).messageBytes) : 0n;
      if (bal > fee) {
        const [signed] = await keypairWalletStandard(alice, WALLET_CHAIN).wallet.signTransactions([build(bal - fee).wire]);
        const sig = await sendWireAndConfirm(this.client.sender.rpc, signed!);
        this.record(`Return ${Number(bal - fee) / 1e9} SOL from Alice's demo wallet to the faucet (devnet)`, sig);
        out.push({ lamports: (bal - fee).toString(), signature: sig, from: "wallet" });
        total += bal - fee;
      }
    }
    const { value } = await this.client.sender.rpc.getBalance(this.payer.address, { commitment: "confirmed" }).send();
    const back = BigInt(value) - LAMPORTS_PER_SIGNATURE;
    if (back > 0n) {
      const data = new Uint8Array(12);
      new DataView(data.buffer).setUint32(0, 2, true); // System Program: Transfer
      new DataView(data.buffer).setBigUint64(4, back, true);
      const r = await this.client.sender.send([
        {
          programAddress: "11111111111111111111111111111111" as Address,
          accounts: [{ address: this.payer.address, role: AccountRole.WRITABLE_SIGNER, signer: this.payer } as never, { address: to, role: AccountRole.WRITABLE }],
          data,
        },
      ]);
      this.record(`Return ${Number(back) / 1e9} SOL from the demo key to the faucet (devnet)`, r.signature);
      out.push({ lamports: back.toString(), signature: r.signature, from: "payer" });
      total += back;
    }
    this.setOutcome("returned", { lamports: total.toString(), transfers: out });
    this.mark("returned");
    return total;
  }

  async handle(name: Persona["name"]): Promise<AccountHandle | null> {
    const p = this.personas[name];
    if (!p?.account) return null;
    return loadAccount(localStorageStore(WALLET_LS), p.account);
  }

  async saveHandle(h: AccountHandle): Promise<void> {
    await saveAccount(localStorageStore(WALLET_LS), h);
  }

  /**
   * Lamports an attack needs up front: rent for one verify session of the largest measured proof
   * (bench/results.json; D-035) plus base fees for every transaction of a replay (two uploads),
   * with two signatures each. The session rent is refunded when the session is consumed or closed.
   */
  async attackBudget(): Promise<bigint> {
    const proof = Math.max(...Object.values(INS).map((i) => i.proof_bytes ?? 0));
    const txs = Math.max(...Object.values(INS).map((i) => i.tx_count ?? 0));
    const rent = await this.client!.sender.rpc.getMinimumBalanceForRentExemption(BigInt(sessionSpace(proof))).send();
    return BigInt(rent) + LAMPORTS_PER_SIGNATURE * 2n * BigInt(2 * txs + 4);
  }

  /** Precondition for actions paid by the demo key: it can still pay fees and verify-session rent. */
  async checkFeePayer(): Promise<void> {
    if (this.done("returned")) throw new Error("The demo key's devnet SOL was returned to the faucet, so it can no longer pay fees. Restart the demo to run on-chain actions again.");
    if (!this.client || !this.payer) throw new Error("The session is not connected to the cluster yet.");
    const need = await this.attackBudget();
    const { value } = await this.client.sender.rpc.getBalance(this.payer.address, { commitment: "confirmed" }).send();
    if (BigInt(value) < need)
      throw new Error(`The demo key holds ${Number(value) / 1e9} SOL; this action needs about ${Number(need) / 1e9} SOL (verify-session rent, refunded afterwards, plus fees). Restart the demo for a funded session.`);
  }

  /** Forget the keys, personas, progress, outcomes and backup; the page reloads at step 0. */
  reset() {
    for (const k of Object.keys(localStorage)) if (k.startsWith(LS) || k.startsWith(WALLET_LS) || k === "pqcb-demo:alice-seed-encrypted") localStorage.removeItem(k);
    location.reload();
  }

  /**
   * Restart (D-028): close any verify session or proof buffer still holding rent for Alice's wallet
   * or the demo key, then on devnet return the leftover SOL to the faucet (best effort), then reset.
   */
  async restart(): Promise<void> {
    await this.whenReady();
    // Rent stranded by an interrupted action goes back to its refund key first: once the keys are
    // forgotten no one can close those accounts (best effort).
    if (this.payer && this.client) await this.recoverStranded().catch((e) => console.error("pqcb demo: recovery of stranded rent failed", e));
    if (BUILD_CLUSTER === "devnet" && this.payer && this.client && !this.done("returned")) await this.returnLeftover().catch(() => undefined);
    this.reset();
  }
}

let session: DemoSession | null = null;
export function getSession(): DemoSession {
  if (!session) session = new DemoSession();
  return session;
}
