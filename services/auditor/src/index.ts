#!/usr/bin/env node
/**
 * pqcb auditor + attestor service (localnet). Proposal · devnet demo · not audited.
 *
 *   GET  /health
 *   GET  /config                 program id, mint config, auditor public key, attestor address
 *   GET  /reconcile?mint=<cfg>   supply check: { vault, rebuiltTotal, ok, flagged, accounts }
 *   GET  /transfers?mint=<cfg>   auditor-decrypted transfer amounts
 *   POST /attest                 { kind, proof, pubs } (base64) → Ed25519 attestation
 *                                ("Verification: off-chain attestation (demo only)", D-013)
 *
 * Keys come from .pqcb/localnet.json (written by `pqcb demo e2e`): the auditor seed is rebuilt
 * from 2 of its 3 demo key shares; the attestor key verifies proofs with the full Plonky3
 * verifier before signing. Binds 127.0.0.1 only.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createSolanaRpc, type Address } from "@solana/kit";
import { createAuditor, createLocalAttestor, fromB64, fromHex, toB64, PQCB_BADGE, VERIFICATION_LABEL, type ProofKind } from "@pqcb/sdk";
import { loadNodeCore } from "@pqcb/sdk/node";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const STATE = process.env.PQCB_STATE ?? path.join(REPO, ".pqcb/localnet.json");
const RPC = process.env.PQCB_RPC ?? "http://127.0.0.1:8899";
const PORT = Number(process.env.PORT ?? 8787);

if (!["127.0.0.1", "localhost"].includes(new URL(RPC).hostname)) throw new Error("localnet only");
if (!existsSync(STATE)) {
  console.error(`missing ${STATE}: run \`pnpm pqcb demo e2e\` first`);
  process.exit(1);
}
const st = JSON.parse(readFileSync(STATE, "utf8")) as { programId: Address; attestor: string; auditorShares: string[]; mintConfig?: Address };
const core = loadNodeCore();
const rpc = createSolanaRpc(RPC);
const seed = core.combineShares(fromHex(st.auditorShares[0]!), fromHex(st.auditorShares[1]!));

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? toB64(x) : x));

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
  const attestor = await createLocalAttestor(core, st.programId, fromHex(st.attestor));
  const auditorFor = (programId: Address) => createAuditor({ rpc, programId, core, seed });
  const auditor = auditorFor(st.programId);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") return void res.writeHead(204).end();
    const url = new URL(req.url ?? "/", "http://x");
    const send = (code: number, v: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(json(v));
    };
    try {
      if (url.pathname === "/health") return send(200, { ok: true, badge: PQCB_BADGE });
      if (url.pathname === "/config")
        return send(200, {
          badge: PQCB_BADGE,
          verification: VERIFICATION_LABEL,
          programId: st.programId,
          mintConfig: st.mintConfig ?? null,
          auditorPublicKey: toB64(auditor.publicKey),
          attestor: attestor.address,
          keyShares: "2-of-3 demo key shares (one process holds all three)",
        });
      if (url.pathname === "/reconcile" || url.pathname === "/transfers") {
        const mint = (url.searchParams.get("mint") ?? st.mintConfig) as Address | null;
        if (!mint) return send(400, { error: "mint (MintConfig address) required" });
        const program = (url.searchParams.get("program") as Address | null) ?? st.programId;
        const a = program === st.programId ? auditor : auditorFor(program);
        return send(200, url.pathname === "/reconcile" ? await a.reconcileSupply({ mint }) : await a.decryptTransfers({ mint }));
      }
      if (url.pathname === "/attest" && req.method === "POST") {
        const b = JSON.parse(await body(req)) as { kind: ProofKind; proof: string; pubs: string };
        if (!["transfer", "apply", "withdraw"].includes(b.kind)) return send(400, { ok: false, error: "bad kind" });
        const r = await attestor.handle(b.kind, fromB64(b.proof), fromB64(b.pubs));
        return send(r.ok ? 200 : 422, r);
      }
      send(404, { error: "not found" });
    } catch (e) {
      send(500, { error: String(e) });
    }
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  return server;
}

const cmd = process.argv[2];
if (cmd === "reconcile") {
  const mint = (process.argv[3] ?? st.mintConfig) as Address;
  const r = await createAuditor({ rpc, programId: st.programId, core, seed }).reconcileSupply({ mint });
  console.log(json({ vault: r.vault, rebuiltTotal: r.rebuiltTotal, ok: r.ok, flagged: r.flagged }));
  process.exit(r.ok ? 0 : 1);
} else {
  await startService();
  console.log(`pqcb auditor/attestor on http://127.0.0.1:${PORT} — ${PQCB_BADGE}`);
}
