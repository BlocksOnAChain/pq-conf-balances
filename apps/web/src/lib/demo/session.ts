"use client";
/**
 * Demo session: an ephemeral session keypair that pays fees and rent, three personas (Alice, Bob,
 * Carol), a fresh test mint and pool, and an SDK client that proves in the Web Worker; each proof is
 * verified on-chain by the streaming verifier program (D-035). Runs on localnet or devnet (chosen at build time,
 * lib/cluster.ts); mainnet is refused. Keys are generated for the demo and kept in localStorage.
 * On devnet the session keypair is funded by the service faucet.
 */
import {
  AccountRole,
  airdropFactory,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  type Address,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";
import {
  AccountHandle,
  createPqcbClient,
  createTestMint,
  detectCluster,
  explorerUrl,
  fromB64,
  fromHex,
  fundTokens,
  loadAccount,
  localStorageStore,
  sessionSpace,
  toHex,
  type PqcbClient,
  type PqcbCore,
} from "@pqcb/sdk";
import { getWorkerProver, type WorkerProver } from "@/lib/prover";
import { BUILD_CLUSTER, BUILD_DEFAULTS, BUILD_TX_VERSION } from "@/lib/cluster";
import { INS } from "@/lib/results";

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
  owner: KeyPairSigner;
  ownerHex: string;
  token?: Address;
  account?: Address;
}

/**
 * Demo progress (UI only, D-026, D-028): which actions this browser has completed, so the demo can
 * lock later steps until earlier ones are done. `read:N` marks an explainer step as read; `crqc`
 * records that step 2 was switched to its second state; `returned` records that the session
 * keypair's leftover SOL went back to the faucet. Nothing on-chain depends on it.
 */
export type ProgressKey =
  | "connect"
  | "pool"
  | "configure"
  | "deposit"
  | "applyAlice"
  | "transfer"
  | "views"
  | "applyBob"
  | "crqc"
  | "returned"
  | "seedEncrypted"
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

/** Separate storage per cluster, so localnet session keypairs never mix with devnet ones. */
const LS = `pqcb-demo:${BUILD_CLUSTER}:`;
const WALLET_LS = BUILD_CLUSTER === "localnet" ? "pqcb-demo-wallet:" : `pqcb-demo-wallet:${BUILD_CLUSTER}:`;
const save = (k: string, v: unknown) => localStorage.setItem(LS + k, JSON.stringify(v));
/**
 * Saved-session format. 2 = Stage 2b: X-Wing keys, seed-derived channels, format-2 payloads
 * (D-044..D-047). A session saved by an older build holds keys and channels the current SDK cannot
 * use (and a pool configured with the old auditor key), so it is discarded and the demo starts at
 * step 0.
 */
const SESSION_FORMAT = 2;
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

export class DemoSession {
  cfg: DemoConfig;
  service?: ServiceConfig;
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
    // Progress is read synchronously so locked scenes are known before the async restore.
    if (load("state")) {
      this.progress = load<DemoSession["progress"]>("progress") ?? deriveProgress(load<TxRecord[]>("txs") ?? []);
      this.outcomes = load<Record<string, unknown>>("outcomes") ?? {};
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
    return { rpc: createSolanaRpc(this.cfg.rpcUrl), rpcSubscriptions: createSolanaRpcSubscriptions(this.cfg.wsUrl) };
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

  async restore(): Promise<boolean> {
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
    return true;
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

  /** Step 0: session keypair, funded by airdrop (localnet) or by the service faucet (devnet). */
  async connect(): Promise<void> {
    await this.fetchService();
    await this.checkCluster();
    const secret = crypto.getRandomValues(new Uint8Array(32));
    this.payerHex = toHex(secret);
    this.payer = await createKeyPairSignerFromPrivateKeyBytes(secret);
    if (BUILD_CLUSTER === "devnet") {
      const r = await fetch(`${this.cfg.serviceUrl}/faucet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: this.payer.address }) });
      const j = (await r.json()) as { ok: boolean; signature?: Signature; lamports?: string; error?: string };
      if (!j.ok || !j.signature) throw new Error(`devnet faucet: ${j.error ?? r.status}`);
      this.record(`Faucet: ${Number(j.lamports) / 1e9} SOL to the session keypair (devnet)`, j.signature);
      this.setOutcome("connect", { signature: j.signature, lamports: j.lamports });
    } else {
      const { rpc, rpcSubscriptions } = this.rpc();
      const drop = airdropFactory({ rpc, rpcSubscriptions } as never) as unknown as (c: { recipientAddress: Address; lamports: bigint; commitment: "confirmed" }) => Promise<Signature>;
      const sig = await drop({ recipientAddress: this.payer.address, lamports: 50_000_000_000n, commitment: "confirmed" });
      this.record("Airdrop 50 SOL to the session keypair (localnet)", sig);
      this.setOutcome("connect", { signature: sig, lamports: "50000000000" });
    }
    for (const name of ["Alice", "Bob", "Carol"] as const) {
      const hex = toHex(crypto.getRandomValues(new Uint8Array(32)));
      this.personas[name] = { name, owner: await createKeyPairSignerFromPrivateKeyBytes(fromHex(hex)), ownerHex: hex };
    }
    await this.makeClient();
    this.persist();
    // A new session keypair means new personas: every later step starts over.
    const funded = this.outcomes.connect;
    this.progress = {};
    this.outcomes = { connect: funded };
    save("outcomes", this.outcomes);
    this.mark("connect");
  }

  /** Step 0: test SPL mint, tokens for Alice, and a fresh pqcb pool (MintConfig + vault). */
  async createPool(): Promise<void> {
    const c = this.client!;
    const { mint } = await createTestMint(c.sender, 6);
    this.mint = mint.address;
    for (const p of Object.values(this.personas)) p!.token = await fundTokens(c.sender, mint.address, p!.owner.address, p!.name === "Alice" ? 5_000_000n : 0n);
    const r = await c.initializeMint({ underlyingMint: mint.address, authority: this.payer!, auditorPublicKey: fromB64(this.service!.auditorPublicKey), rateLimitBps: 500 });
    this.mintConfig = r.mintConfig;
    this.record("InitializeMint (pool, 5%/hour rate limit)", r.signature, r.computeUnits);
    this.persist();
    this.setOutcome("pool", { signature: r.signature, computeUnits: r.computeUnits });
    this.mark("pool");
  }

  /**
   * Devnet: send what is left on the session keypair back to the faucet, so the next visitor can be
   * funded. Leaves the keypair at exactly 0 lamports (balance − 5,000 transferred, 5,000 fee), so
   * no later transaction can use it as fee payer (D-028, note 9).
   */
  async returnLeftover(): Promise<bigint> {
    const to = this.service?.faucet?.address;
    if (BUILD_CLUSTER !== "devnet" || !to || !this.payer || !this.client) return 0n;
    const { value } = await this.client.sender.rpc.getBalance(this.payer.address, { commitment: "confirmed" }).send();
    const back = BigInt(value) - LAMPORTS_PER_SIGNATURE;
    if (back <= 0n) {
      this.mark("returned");
      return 0n;
    }
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true); // System Program: Transfer
    new DataView(data.buffer).setBigUint64(4, back, true);
    const r = await this.client.sender.send([
      {
        programAddress: "11111111111111111111111111111111" as Address,
        accounts: [
          { address: this.payer.address, role: AccountRole.WRITABLE_SIGNER, signer: this.payer } as never,
          { address: to, role: AccountRole.WRITABLE },
        ],
        data,
      },
    ]);
    this.record(`Return ${Number(back) / 1e9} SOL to the faucet (devnet)`, r.signature);
    this.setOutcome("returned", { lamports: back.toString(), signature: r.signature });
    this.mark("returned");
    return back;
  }

  async handle(name: Persona["name"]): Promise<AccountHandle | null> {
    const p = this.personas[name];
    if (!p?.account) return null;
    return loadAccount(localStorageStore(WALLET_LS), p.account);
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

  /** Precondition for re-runnable actions: the session keypair can still pay fees and rent. */
  async checkFeePayer(): Promise<void> {
    if (this.done("returned")) throw new Error("The session keypair's devnet SOL was returned to the faucet, so it can no longer pay fees. Restart the demo to run on-chain actions again.");
    if (!this.client || !this.payer) throw new Error("The session is not connected to the cluster yet.");
    const need = await this.attackBudget();
    const { value } = await this.client.sender.rpc.getBalance(this.payer.address, { commitment: "confirmed" }).send();
    if (BigInt(value) < need)
      throw new Error(`The session keypair holds ${Number(value) / 1e9} SOL; this action needs about ${Number(need) / 1e9} SOL (verify-session rent, refunded afterwards, plus fees). Restart the demo for a funded session.`);
  }

  /** Forget the session keypair, personas, progress and outcomes; the page reloads at step 0. */
  reset() {
    for (const k of Object.keys(localStorage)) if (k.startsWith(LS) || k.startsWith(WALLET_LS)) localStorage.removeItem(k);
    location.reload();
  }

  /** Restart (D-028): on devnet, return leftover SOL to the faucet first (best effort), then reset. */
  async restart(): Promise<void> {
    if (BUILD_CLUSTER === "devnet" && this.payer && this.client && !this.done("returned")) await this.returnLeftover().catch(() => undefined);
    this.reset();
  }
}

/** Sessions saved before progress tracking existed: infer progress from the recorded transactions. */
function deriveProgress(txs: TxRecord[]): DemoSession["progress"] {
  const p: DemoSession["progress"] = {};
  const has = (re: RegExp) => txs.some((t) => re.test(t.label));
  if (has(/^(Faucet|Airdrop)/)) p.connect = true;
  if (has(/^InitializeMint/)) p.pool = true;
  if (has(/^Carol: ConfigureAccount/)) p.configure = true;
  if (has(/^Alice: Deposit/)) p.deposit = true;
  if (has(/^Alice: ApplyPendingBalance/)) p.applyAlice = true;
  if (has(/^Alice → Bob transfer/)) p.transfer = true;
  if (has(/^Bob: ApplyPendingBalance/)) p.applyBob = p.views = true;
  for (const t of txs) {
    const m = /^Attack (\w+):/.exec(t.label);
    if (m) p[`attack:${m[1]}`] = true;
  }
  return p;
}

let session: DemoSession | null = null;
export function getSession(): DemoSession {
  if (!session) session = new DemoSession();
  return session;
}
