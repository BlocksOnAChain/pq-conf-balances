/**
 * pqcb auditor + attestor + faucet service, independent of the HTTP host. Used by the local Node
 * server (services/auditor/src/index.ts) and by the Vercel function (api/index.ts).
 * Proposal · devnet demo · not audited.
 *
 *   GET  /health
 *   GET  /config                 cluster, program id, auditor public key, attestor address, faucet terms
 *   GET  /reconcile?mint=<cfg>   supply check: { vault, rebuiltTotal, ok, flagged, accounts }
 *   GET  /transfers?mint=<cfg>   auditor-decrypted transfer amounts
 *   POST /attest                 { kind, proof, pubs } (base64) → Ed25519 attestation
 *                                ("Verification: off-chain attestation (demo only)", D-013)
 *   POST /faucet                 { address } → a fixed amount of devnet SOL for a demo burner (devnet only)
 *
 * Faucet rate limits are kept on-chain, so they hold across stateless function instances: every
 * faucet transfer carries a memo "pqcb-faucet:v1:<h>", where h is a salted SHA-256 of the
 * requester's IP (the IP itself is never written anywhere). Before paying, the service reads the
 * faucet's recent signatures (getSignaturesForAddress returns each transaction's memo) and counts
 * payouts in the last hour (global limit) and the last 24 hours with the same h (per-IP limit).
 */
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import {
  createAuditor,
  createLocalAttestor,
  detectCluster,
  fromB64,
  fromHex,
  toB64,
  PQCB_BADGE,
  VERIFICATION_LABEL,
  type Cluster,
  type PqcbCore,
  type ProofKind,
} from "@pqcb/sdk";

export interface FaucetConfig {
  /** 64-byte Solana keypair (secret ‖ public), as in a keypair JSON file. */
  keypair: Uint8Array;
  /** Lamports per payout. */
  lamports: bigint;
  perIpPerDay: number;
  globalPerHour: number;
  /** Secret salt for the IP hash written in the memo. */
  ipSalt: string;
  /** Refuse payouts that would leave the faucet below this balance. */
  reserveLamports: bigint;
}

export interface ServiceConfig {
  /** Expected cluster; the RPC is checked against it (genesis hash) before anything else. */
  cluster: Cluster;
  rpcUrl: string;
  programId: Address;
  /** 32-byte Ed25519 secret of the attestor, hex. */
  attestorHex: string;
  /** The three 2-of-3 auditor key shares, hex (demo: one process holds all three). */
  auditorShares: string[];
  mintConfig?: Address;
  faucet?: FaucetConfig;
}

export interface ServiceRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: string | null;
  /** Client IP as reported by the host (Vercel: x-real-ip). Used only for the faucet hash. */
  ip: string | null;
}
export interface ServiceResponse {
  status: number;
  body: unknown;
}

const MEMO_PROGRAM = address("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
const MEMO_PREFIX = "pqcb-faucet:v1:";
const HOUR = 3600;
const DAY = 24 * HOUR;

export const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? toB64(x) : x));

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

function u32le(n: number) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}
function transferIx(from: KeyPairSigner, to: Address, lamports: bigint) {
  const data = new Uint8Array(12);
  data.set(u32le(2), 0);
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  return { programAddress: SYSTEM_PROGRAM, accounts: [{ address: from.address, role: AccountRole.WRITABLE_SIGNER, signer: from }, { address: to, role: AccountRole.WRITABLE }], data };
}

export function createService(cfg: ServiceConfig, core: PqcbCore) {
  const rpc = createSolanaRpc(cfg.rpcUrl);
  const seed = core.combineShares(fromHex(cfg.auditorShares[0]!), fromHex(cfg.auditorShares[1]!));
  let ready: Promise<{ attestor: Awaited<ReturnType<typeof createLocalAttestor>>; faucet: KeyPairSigner | null }> | null = null;
  const auditor = createAuditor({ rpc, programId: cfg.programId, core, seed });
  const inFlight = new Set<string>();

  function init() {
    ready ??= (async () => {
      const c = await detectCluster(cfg.rpcUrl); // refuses mainnet and unknown clusters
      if (c !== cfg.cluster) throw new Error(`service configured for ${cfg.cluster} but the RPC is ${c}`);
      const attestor = await createLocalAttestor(core, cfg.programId, fromHex(cfg.attestorHex));
      const faucet = cfg.faucet && cfg.cluster === "devnet" ? await createKeyPairSignerFromBytes(cfg.faucet.keypair) : null;
      return { attestor, faucet };
    })().catch((e) => {
      ready = null;
      throw e;
    });
    return ready;
  }

  async function faucetPay(faucet: KeyPairSigner, f: FaucetConfig, to: string, ip: string | null): Promise<ServiceResponse> {
    let recipient: Address;
    try {
      recipient = address(to);
      if (getAddressEncoder().encode(recipient).length !== 32) throw new Error();
    } catch {
      return { status: 400, body: { ok: false, error: "address must be a base58 Solana address" } };
    }
    if (recipient === faucet.address) return { status: 400, body: { ok: false, error: "bad address" } };
    if (!ip) return { status: 400, body: { ok: false, error: "client IP unavailable" } };
    const ipHash = (await sha256Hex(`${f.ipSalt}|${ip}`)).slice(0, 24);
    if (inFlight.has(ipHash)) return { status: 429, body: { ok: false, error: "a payout is already in progress; try again in a minute" } };
    inFlight.add(ipHash);
    try {
      const now = Math.floor(Date.now() / 1000);
      const sigs = await rpc.getSignaturesForAddress(faucet.address, { limit: 1000, commitment: "confirmed" }).send();
      const payouts = sigs.filter((s) => !s.err && (s.memo ?? "").includes(MEMO_PREFIX));
      const age = (s: (typeof payouts)[number]) => now - Number(s.blockTime ?? now);
      const lastHour = payouts.filter((s) => age(s) < HOUR);
      const mine = payouts.filter((s) => age(s) < DAY && (s.memo ?? "").includes(MEMO_PREFIX + ipHash));
      if (mine.length >= f.perIpPerDay) {
        const oldest = Math.max(...mine.map(age));
        return { status: 429, body: { ok: false, error: `faucet limit: ${f.perIpPerDay} payouts per IP per 24 h`, retryAfterSeconds: Math.max(60, DAY - oldest) } };
      }
      if (lastHour.length >= f.globalPerHour) {
        const oldest = Math.max(...lastHour.map(age));
        return { status: 429, body: { ok: false, error: `faucet limit: ${f.globalPerHour} payouts per hour for everyone`, retryAfterSeconds: Math.max(60, HOUR - oldest) } };
      }
      const [{ value: have }, { value: bal }] = await Promise.all([rpc.getBalance(recipient, { commitment: "confirmed" }).send(), rpc.getBalance(faucet.address, { commitment: "confirmed" }).send()]);
      if (BigInt(have) >= f.lamports) return { status: 409, body: { ok: false, error: "this address already holds at least the payout amount" } };
      if (BigInt(bal) - f.lamports < f.reserveLamports) return { status: 503, body: { ok: false, error: "the devnet faucet is empty; try again later" } };

      const memo = { programAddress: MEMO_PROGRAM, accounts: [], data: new TextEncoder().encode(MEMO_PREFIX + ipHash) };
      const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const msg = pipe(
        createTransactionMessage({ version: "legacy" }),
        (m) => setTransactionMessageFeePayerSigner(faucet, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
        (m) => appendTransactionMessageInstructions([transferIx(faucet, recipient, f.lamports), memo] as never, m),
      );
      const tx = await signTransactionMessageWithSigners(msg as never);
      const signature = getSignatureFromTransaction(tx as never);
      const wire = getBase64EncodedWireTransaction(tx as never);
      for (let i = 0; i < 45; i++) {
        if (i % 8 === 0) await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
        await new Promise((r) => setTimeout(r, 1000));
        const st = (await rpc.getSignatureStatuses([signature]).send()).value[0];
        if (st?.err) return { status: 502, body: { ok: false, error: "faucet transfer failed", signature } };
        if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return { status: 200, body: { ok: true, signature, lamports: f.lamports } };
      }
      return { status: 504, body: { ok: false, error: "faucet transfer not confirmed in time", signature } };
    } finally {
      inFlight.delete(ipHash);
    }
  }

  async function handle(req: ServiceRequest): Promise<ServiceResponse> {
    const { attestor, faucet } = await init();
    const p = req.path.replace(/\/+$/, "") || "/";
    if (p === "/health") return { status: 200, body: { ok: true, badge: PQCB_BADGE, cluster: cfg.cluster } };
    if (p === "/config")
      return {
        status: 200,
        body: {
          badge: PQCB_BADGE,
          cluster: cfg.cluster,
          verification: VERIFICATION_LABEL,
          programId: cfg.programId,
          mintConfig: cfg.mintConfig ?? null,
          auditorPublicKey: toB64(auditor.publicKey),
          attestor: attestor.address,
          keyShares: "2-of-3 demo key shares (one process holds all three)",
          faucet:
            faucet && cfg.faucet
              ? { address: faucet.address, lamports: cfg.faucet.lamports.toString(), perIpPerDay: cfg.faucet.perIpPerDay, globalPerHour: cfg.faucet.globalPerHour }
              : null,
        },
      };
    if (p === "/reconcile" || p === "/transfers") {
      const mint = (req.query.get("mint") ?? cfg.mintConfig) as Address | null;
      if (!mint) return { status: 400, body: { error: "mint (MintConfig address) required" } };
      try {
        address(mint);
      } catch {
        return { status: 400, body: { error: "mint must be a base58 address" } };
      }
      const program = req.query.get("program");
      if (program && program !== cfg.programId) return { status: 400, body: { error: `this service audits program ${cfg.programId} only` } };
      return { status: 200, body: p === "/reconcile" ? await auditor.reconcileSupply({ mint }) : await auditor.decryptTransfers({ mint }) };
    }
    if (p === "/attest" && req.method === "POST") {
      if (!req.body || req.body.length > 512 * 1024) return { status: 413, body: { ok: false, error: "body missing or too large" } };
      const b = JSON.parse(req.body) as { kind: ProofKind; proof: string; pubs: string };
      if (!["transfer", "apply", "withdraw"].includes(b.kind)) return { status: 400, body: { ok: false, error: "bad kind" } };
      const r = await attestor.handle(b.kind, fromB64(b.proof), fromB64(b.pubs));
      return { status: r.ok ? 200 : 422, body: r };
    }
    if (p === "/faucet" && req.method === "POST") {
      if (!faucet || !cfg.faucet) return { status: 404, body: { ok: false, error: "no faucet on this cluster (localnet: use airdrop)" } };
      const b = JSON.parse(req.body ?? "{}") as { address?: string };
      return faucetPay(faucet, cfg.faucet, String(b.address ?? ""), req.ip);
    }
    return { status: 404, body: { error: "not found" } };
  }

  return { handle, auditor, init, rpc };
}

/** Service config from environment variables (Vercel), with the values documented in README. */
export function configFromEnv(env: Record<string, string | undefined>): ServiceConfig {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`missing environment variable ${k}`);
    return v;
  };
  const cluster = need("PQCB_CLUSTER") as Cluster;
  if (cluster !== "devnet" && cluster !== "localnet") throw new Error("PQCB_CLUSTER must be devnet or localnet");
  const faucetKey = env.PQCB_FAUCET_KEYPAIR;
  return {
    cluster,
    rpcUrl: need("PQCB_RPC"),
    programId: address(need("PQCB_PROGRAM_ID")),
    attestorHex: need("PQCB_ATTESTOR_KEY"),
    auditorShares: need("PQCB_AUDITOR_SHARES").split(","),
    faucet: faucetKey
      ? {
          keypair: Uint8Array.from(JSON.parse(faucetKey) as number[]),
          lamports: BigInt(need("PQCB_FAUCET_LAMPORTS")),
          perIpPerDay: Number(env.PQCB_FAUCET_PER_IP_PER_DAY ?? 2),
          globalPerHour: Number(env.PQCB_FAUCET_GLOBAL_PER_HOUR ?? 6),
          ipSalt: need("PQCB_FAUCET_IP_SALT"),
          reserveLamports: BigInt(env.PQCB_FAUCET_RESERVE_LAMPORTS ?? "10000000"),
        }
      : undefined,
  };
}
