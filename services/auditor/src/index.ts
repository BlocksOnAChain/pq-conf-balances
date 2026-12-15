#!/usr/bin/env node
/**
 * pqcb auditor + attestor service, local Node server. Proposal · devnet demo · not audited.
 * Endpoints: see ./service.ts (/health, /config, /reconcile, /transfers, /attest, /faucet).
 *
 * Localnet (default): keys come from .pqcb/localnet.json (written by `pqcb demo e2e`); binds
 * 127.0.0.1 only. Devnet: set PQCB_RPC to a devnet RPC; keys come from .pqcb/devnet.json, or from
 * the same environment variables the Vercel function uses (configFromEnv). Mainnet is refused.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { Address } from "@solana/kit";
import { detectCluster, PQCB_BADGE, redactUrl } from "@pqcb/sdk";
import { loadNodeCore } from "@pqcb/sdk/node";
import { configFromEnv, createService, toJson, type ServiceConfig } from "./service.js";

export { createService, configFromEnv, toJson } from "./service.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RPC = process.env.PQCB_RPC ?? "http://127.0.0.1:8899";
const PORT = Number(process.env.PORT ?? 8787);

async function localConfig(): Promise<ServiceConfig> {
  if (process.env.PQCB_CLUSTER && process.env.PQCB_ATTESTOR_KEY) return configFromEnv(process.env);
  const cluster = await detectCluster(RPC);
  const statePath = process.env.PQCB_STATE ?? path.join(REPO, `.pqcb/${cluster}.json`);
  if (!existsSync(statePath)) {
    console.error(`missing ${statePath}: run \`pnpm pqcb demo e2e\` first`);
    process.exit(1);
  }
  const st = JSON.parse(readFileSync(statePath, "utf8")) as { programId: Address; attestor: string; auditorShares: string[]; mintConfig?: Address };
  return { cluster, rpcUrl: RPC, programId: st.programId, attestorHex: st.attestor, auditorShares: st.auditorShares, mintConfig: st.mintConfig };
}

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > 512 * 1024) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function startService(port = PORT) {
  const cfg = await localConfig();
  const svc = createService(cfg, loadNodeCore());
  await svc.init();
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") return void res.writeHead(204).end();
    const url = new URL(req.url ?? "/", "http://x");
    try {
      const r = await svc.handle({ method: req.method ?? "GET", path: url.pathname, query: url.searchParams, body: req.method === "POST" ? await body(req) : null, ip: req.socket.remoteAddress ?? null });
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(toJson(r.body));
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(toJson({ error: String(e) }));
    }
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  return { server, cfg };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cmd = process.argv[2];
  if (cmd === "reconcile") {
    const cfg = await localConfig();
    const svc = createService(cfg, loadNodeCore());
    const mint = (process.argv[3] ?? cfg.mintConfig) as Address;
    const r = await svc.auditor.reconcileSupply({ mint });
    console.log(toJson({ vault: r.vault, rebuiltTotal: r.rebuiltTotal, ok: r.ok, flagged: r.flagged }));
    process.exit(r.ok ? 0 : 1);
  } else {
    const { cfg } = await startService();
    console.log(`pqcb auditor/attestor on http://127.0.0.1:${PORT} — ${cfg.cluster} (${redactUrl(cfg.rpcUrl)}) — ${PQCB_BADGE}`);
  }
}
