/**
 * Cluster guard. pqcb runs on exactly two clusters: a local validator (localnet) and Solana
 * devnet. Mainnet (and anything else) is refused everywhere: CLI, service and web app.
 *
 * - localnet: the RPC host is a loopback address (127.0.0.1, localhost, ::1).
 * - devnet: the RPC answers getGenesisHash with devnet's genesis hash.
 *
 * Proposal · devnet demo · not audited.
 */
import { createSolanaRpc, type Address } from "@solana/kit";

export type Cluster = "localnet" | "devnet";

/** Genesis hash of Solana devnet (`solana genesis-hash -u devnet`). */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
/** Genesis hash of mainnet-beta. Listed only so the refusal message can name it. */
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

/**
 * The pqcb program deployed on devnet for Stage 3b. Same program source as Stage 2c.1 (byte-identical
 * build, sha256 691fbb54…807d), deployed under a new ID next to it so the Stage 2c.1 pair stays
 * untouched for rollback; accounts of one program cannot be used by the other.
 */
export const DEVNET_PROGRAM_ID = "AnrheJu29SN6zs6KotftgPnLtup1JZCB1xQA7utMjHwb" as Address;
/**
 * The Stage 2c.1 pqcb program: proof buffers and verify sessions record a refund address (D-050).
 * Pairs with DEVNET_VERIFIER_ID_STAGE2C1. Left deployed for rollback.
 */
export const DEVNET_PROGRAM_ID_STAGE2C1 = "7tgfVUjbm9BLAXLUwrm9V9hF74PeDLJMwzwu5G6Un17h" as Address;
/** The Stage 2a pqcb program (account layout v2, D-042; buffers without refund). Left deployed for rollback. */
export const DEVNET_PROGRAM_ID_STAGE2A = "ASzhSQu8Uj2y4jNh8Y1CWWxP4SCeE7U6mYN42QgyAtjv" as Address;
/** The Stage 0/1 pqcb program (layout v1, pending hash chain, D-037). Left deployed for rollback. */
export const DEVNET_PROGRAM_ID_STAGE1 = "Ekhb5oe7gJgX7oR4a9FKp15jj7G8uzEvPM8BAom1hhtu" as Address;
/**
 * The streaming Plonky3 verifier deployed on devnet (SBPF v3) for Stage 3b: per-kind parameters
 * (blowup 256, 14 queries, 128 bits conjectured), hand-written proof decoders and the InitTail
 * instruction (D-067..D-073). It rejects Stage 2c.1 proofs. Each MintConfig names its verifier.
 */
export const DEVNET_VERIFIER_ID = "6n9qrRy7XyEbqaMVMBDBquNssaabNuPfEyf2dTGNDL7H" as Address;
/**
 * The Stage 2c.1 verifier: verify sessions record a refund address that may close them (D-050).
 * Pairs with DEVNET_PROGRAM_ID_STAGE2C1. Left deployed for rollback.
 */
export const DEVNET_VERIFIER_ID_STAGE2C1 = "4qSy3tj2S9hNxYEUCva1RUbYyzGnFRVCdP68sG1FJgak" as Address;
/** The Stage 1 verifier (sessions without refund, magic PQCBVS01). Left deployed for rollback with DEVNET_PROGRAM_ID_STAGE2A. */
export const DEVNET_VERIFIER_ID_STAGE1 = "3EMLeTcqdQNs66XhKLuyFBU5bEUHZwFjfncpop5CS1Fp" as Address;
/** The Stage 0 verifier (degree-4 parameters, D-037). Left deployed for rollback; it rejects Stage 1 proofs. */
export const DEVNET_VERIFIER_ID_STAGE0 = "H5wkw5B6dpnNzi3QcGYePTQLoytSibFxyvuCSwtoD8nd" as Address;
/** The earlier devnet deployment with off-chain attestation (D-021). Left in place, not used by this code. */
export const DEVNET_ATTESTATION_PROGRAM_ID = "FxX2sBqu9eLBDYsRm2233GMvNn8ctGxbTfM4xB4r6nSd" as Address;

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
  const genesis = await createSolanaRpc(rpcUrl).getGenesisHash().send();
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
