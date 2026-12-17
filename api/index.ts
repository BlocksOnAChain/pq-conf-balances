/**
 * Vercel function: the pqcb auditor (supply check) + devnet faucet service at /api/* (vercel.json
 * rewrites every /api/... path here). Logic: services/auditor/src/service.ts.
 * Proposal · devnet demo · not audited. Devnet only; the service checks the RPC's genesis hash.
 *
 * Environment (Vercel project settings; secrets are "sensitive" variables, never in git):
 *   PQCB_CLUSTER=devnet, PQCB_RPC (server-side Helius URL), PQCB_PROGRAM_ID,
 *   PQCB_VERIFIER_ID, PQCB_AUDITOR_SHARES, PQCB_FAUCET_KEYPAIR, PQCB_FAUCET_LAMPORTS,
 *   PQCB_FAUCET_IP_SALT, PQCB_FAUCET_PER_IP_PER_DAY, PQCB_FAUCET_GLOBAL_PER_HOUR
 */
import { configFromEnv, createService, toJson } from "@pqcb/auditor/service";
import { loadNodeCore } from "@pqcb/sdk/node";

let svc: ReturnType<typeof createService> | null = null;

function reply(status: number, body: unknown): Response {
  return new Response(toJson(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

export default {
  async fetch(request: Request): Promise<Response> {
    try {
      svc ??= createService(configFromEnv(process.env), loadNodeCore());
      const url = new URL(request.url);
      // vercel.json rewrites /api/<route> to this function with ?_pqcb_route=<route>.
      const route = url.searchParams.get("_pqcb_route");
      url.searchParams.delete("_pqcb_route");
      const path = route !== null ? `/${route}` : url.pathname.replace(/^\/api(?=\/|$)/, "") || "/";
      const ip = request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
      const body = request.method === "POST" ? await request.text() : null;
      const r = await svc.handle({ method: request.method, path, query: url.searchParams, body, ip });
      return reply(r.status, r.body);
    } catch (e) {
      // Never echo configuration values; error strings from the service do not contain secrets.
      return reply(500, { error: String(e instanceof Error ? e.message : e).replace(/api-key=[^&\s"]+/g, "api-key=REDACTED") });
    }
  },
};
