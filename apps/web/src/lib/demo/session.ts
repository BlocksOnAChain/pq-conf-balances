"use client";
/**
 * Demo session: a funded burner payer, three personas (Alice, Bob, Carol), a fresh test mint and
 * pool, and an SDK client that proves in the Web Worker and asks the local attestor service to
 * attest proofs. Everything is localnet; keys are throwaway and kept in localStorage.
 */
import {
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
  createRemoteAttestor,
  createTestMint,
  fromB64,
  fromHex,
  fundTokens,
  loadAccount,
  localStorageStore,
  toHex,
  type PqcbClient,
  type PqcbCore,
} from "@pqcb/sdk";
import { getWorkerProver, type WorkerProver } from "@/lib/prover";

export interface DemoConfig {
  rpcUrl: string;
  wsUrl: string;
  serviceUrl: string;
}

export const DEFAULT_CONFIG: DemoConfig = {
  rpcUrl: "http://127.0.0.1:8899",
  wsUrl: "ws://127.0.0.1:8900",
  serviceUrl: "http://127.0.0.1:8787",
};

export interface ServiceConfig {
  programId: Address;
  attestor: Address;
  auditorPublicKey: string; // b64
  verification: string;
  keyShares: string;
}

export interface Persona {
  name: "Alice" | "Bob" | "Carol";
  owner: KeyPairSigner;
  ownerHex: string;
  token?: Address;
  account?: Address;
}

export interface TxRecord {
  label: string;
  signature: Signature;
  cu?: number;
  at: number;
}

const LS = "pqcb-demo:";
const save = (k: string, v: unknown) => localStorage.setItem(LS + k, JSON.stringify(v));
const load = <T,>(k: string): T | null => {
  const s = localStorage.getItem(LS + k);
  return s ? (JSON.parse(s) as T) : null;
};

export function explorerTx(sig: string, rpcUrl: string) {
  return `https://explorer.solana.com/tx/${sig}?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
}
export function explorerAddress(a: string, rpcUrl: string) {
  return `https://explorer.solana.com/address/${a}?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`;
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
  listeners = new Set<() => void>();

  constructor() {
    this.cfg = load<DemoConfig>("config") ?? DEFAULT_CONFIG;
    this.prover = getWorkerProver();
  }

  emit() {
    for (const l of this.listeners) l();
  }
  record(label: string, signature: Signature, cu?: number) {
    this.txs = [{ label, signature, cu, at: Date.now() }, ...this.txs].slice(0, 400);
    save("txs", this.txs);
    this.emit();
  }

  rpc() {
    const h = new URL(this.cfg.rpcUrl).hostname;
    if (!["127.0.0.1", "localhost"].includes(h)) throw new Error("This demo build is localnet only.");
    return { rpc: createSolanaRpc(this.cfg.rpcUrl), rpcSubscriptions: createSolanaRpcSubscriptions(this.cfg.wsUrl) };
  }

  async fetchService(): Promise<ServiceConfig> {
    const r = await fetch(`${this.cfg.serviceUrl}/config`);
    if (!r.ok) throw new Error(`auditor/attestor service not reachable at ${this.cfg.serviceUrl}`);
    this.service = (await r.json()) as ServiceConfig;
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
    if (this.service) await this.makeClient();
    this.emit();
    return true;
  }

  persist() {
    if (!this.payer) return;
    save("state", {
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
      attestor: createRemoteAttestor(`${this.cfg.serviceUrl}/attest`, svc.attestor),
      prover: this.prover,
      store: localStorageStore("pqcb-demo-wallet:"),
      auditorPublicKey: fromB64(svc.auditorPublicKey),
    });
    return this.client;
  }

  /** Scene 0: burner payer + airdrop. */
  async connect(): Promise<void> {
    await this.fetchService();
    const secret = crypto.getRandomValues(new Uint8Array(32));
    this.payerHex = toHex(secret);
    this.payer = await createKeyPairSignerFromPrivateKeyBytes(secret);
    const { rpc, rpcSubscriptions } = this.rpc();
    const drop = airdropFactory({ rpc, rpcSubscriptions } as never) as unknown as (c: { recipientAddress: Address; lamports: bigint; commitment: "confirmed" }) => Promise<Signature>;
    const sig = await drop({ recipientAddress: this.payer.address, lamports: 50_000_000_000n, commitment: "confirmed" });
    this.record("Airdrop 50 SOL to burner payer (localnet)", sig);
    for (const name of ["Alice", "Bob", "Carol"] as const) {
      const hex = toHex(crypto.getRandomValues(new Uint8Array(32)));
      this.personas[name] = { name, owner: await createKeyPairSignerFromPrivateKeyBytes(fromHex(hex)), ownerHex: hex };
    }
    await this.makeClient();
    this.persist();
    this.emit();
  }

  /** Scene 0: test SPL mint, tokens for Alice, and a fresh pqcb pool (MintConfig + vault). */
  async createPool(): Promise<void> {
    const c = this.client!;
    const { mint } = await createTestMint(c.sender, 6);
    this.mint = mint.address;
    for (const p of Object.values(this.personas)) p!.token = await fundTokens(c.sender, mint.address, p!.owner.address, p!.name === "Alice" ? 5_000_000n : 0n);
    const r = await c.initializeMint({ underlyingMint: mint.address, authority: this.payer!, auditorPublicKey: fromB64(this.service!.auditorPublicKey), rateLimitBps: 500 });
    this.mintConfig = r.mintConfig;
    this.record("InitializeMint (pool, 5%/hour rate limit)", r.signature, r.computeUnits);
    this.persist();
    this.emit();
  }

  async handle(name: Persona["name"]): Promise<AccountHandle | null> {
    const p = this.personas[name];
    if (!p?.account) return null;
    return loadAccount(localStorageStore("pqcb-demo-wallet:"), p.account);
  }

  reset() {
    for (const k of Object.keys(localStorage)) if (k.startsWith(LS) || k.startsWith("pqcb-demo-wallet:")) localStorage.removeItem(k);
    location.reload();
  }
}

let session: DemoSession | null = null;
export function getSession(): DemoSession {
  if (!session) session = new DemoSession();
  return session;
}
