/**
 * Cluster guard. pqcb runs on exactly two clusters: a local validator (localnet) and Solana
 * devnet. Mainnet (and anything else) is refused everywhere: CLI, service and web app.
 *
 * - localnet: the RPC host is a loopback address (127.0.0.1, localhost, ::1).
 * - devnet: the RPC answers getGenesisHash with devnet's genesis hash.
 *
 * Proposal · devnet demo · not audited.
 */
import type { Address } from "@solana/kit";
import { createRateLimitedRpc } from "./rpc.js";

export type Cluster = "localnet" | "devnet";

/** Genesis hash of Solana devnet (`solana genesis-hash -u devnet`). */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
/** Genesis hash of mainnet-beta. Listed only so the refusal message can name it. */
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

/** The pqcb program deployed on devnet (Stage 4: account layout v3, ctx v2, no OpenChannel; D-079..D-082). */
export const DEVNET_PROGRAM_ID = "DZRv2dVheYaZRjbReTAouwVeJ54XqaDUqqpE6NbgV6qd" as Address;
/**
 * The streaming Plonky3 verifier deployed on devnet (SBPF v3) for Stage 3c: per-kind parameters
 * (blowup 256, 14 queries, 128 bits conjectured), hand-written proof decoders, InitTail, and the
 * demo-only Plonky3 format changes (one salt per Merkle leaf, R in the trace tree; D-075..D-077).
 * Each MintConfig names its verifier.
 */
export const DEVNET_VERIFIER_ID = "2UwaFCm4uoBGmrQNUGj2tPDKpZvkmCqEDGk6Fc14fnw9" as Address;

const LOOPBACK = ["127.0.0.1", "localhost", "::1", "[::1]"];

export function isLoopbackUrl(url: string): boolean {
  return LOOPBACK.includes(new URL(url).hostname);
}

/** Websocket URL for an HTTP RPC URL (http→ws, https→wss; localnet uses port + 1). */
export function wsUrlFor(rpcUrl: string): string {
  const u = new URL(rpcUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  if (isLoopbackUrl(rpcUrl) && u.port) u.port = String(Number(u.port) + 1);
  return u.toString();
}

/** Remove query strings (API keys) from a URL before showing or logging it. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname === "/" ? "" : u.pathname}${u.search ? "?…" : ""}`;
  } catch {
    return "(invalid url)";
  }
}

/**
 * Decide which cluster an RPC URL points at, or throw. Loopback hosts are localnet; any other
 * host must report devnet's genesis hash. Mainnet and unknown clusters are refused.
 */
export async function detectCluster(rpcUrl: string): Promise<Cluster> {
  if (isLoopbackUrl(rpcUrl)) return "localnet";
  const genesis = await createRateLimitedRpc(rpcUrl).getGenesisHash().send();
  if (genesis === DEVNET_GENESIS_HASH) return "devnet";
  if (genesis === MAINNET_GENESIS_HASH) throw new Error(`pqcb: refusing mainnet RPC ${redactUrl(rpcUrl)} (devnet and localnet only)`);
  throw new Error(`pqcb: refusing RPC ${redactUrl(rpcUrl)} with unknown genesis hash ${genesis} (devnet and localnet only)`);
}

/** Like detectCluster, but also requires a specific cluster. */
export async function assertCluster(rpcUrl: string, expected: Cluster): Promise<Cluster> {
  const c = await detectCluster(rpcUrl);
  if (c !== expected) throw new Error(`pqcb: RPC ${redactUrl(rpcUrl)} is ${c}, expected ${expected}`);
  return c;
}

/** Solana Explorer link for a transaction or address on the given cluster. */
export function explorerUrl(kind: "tx" | "address", id: string, cluster: Cluster, rpcUrl?: string): string {
  const q = cluster === "devnet" ? "?cluster=devnet" : `?cluster=custom&customUrl=${encodeURIComponent(rpcUrl ?? "http://127.0.0.1:8899")}`;
  return `https://explorer.solana.com/${kind}/${id}${q}`;
}
