/**
 * Build-time cluster settings (Next static export inlines NEXT_PUBLIC_* at build time).
 *   NEXT_PUBLIC_PQCB_CLUSTER     "localnet" (default) or "devnet"; mainnet is refused (sdk/src/cluster.ts)
 *   NEXT_PUBLIC_PQCB_RPC         browser RPC URL (devnet: the browser-only Helius key, the only key
 *                                allowed in the client bundle)
 *   NEXT_PUBLIC_PQCB_SERVICE     auditor/attestor/faucet service base URL (devnet: "/api" on the same site)
 *   NEXT_PUBLIC_PQCB_TX_VERSION  "1" to send v1 (4,096-byte) transactions (devnet accepts them)
 */
import { wsUrlFor, type Cluster } from "@pqcb/sdk";

const envCluster = process.env.NEXT_PUBLIC_PQCB_CLUSTER;
if (envCluster && envCluster !== "localnet" && envCluster !== "devnet") throw new Error(`NEXT_PUBLIC_PQCB_CLUSTER must be localnet or devnet, got ${envCluster}`);
export const BUILD_CLUSTER: Cluster = envCluster === "devnet" ? "devnet" : "localnet";

const rpcUrl = process.env.NEXT_PUBLIC_PQCB_RPC || "http://127.0.0.1:8899";
if (BUILD_CLUSTER === "devnet" && !process.env.NEXT_PUBLIC_PQCB_RPC) throw new Error("devnet build needs NEXT_PUBLIC_PQCB_RPC");

export const BUILD_DEFAULTS = {
  rpcUrl,
  wsUrl: wsUrlFor(rpcUrl),
  serviceUrl: process.env.NEXT_PUBLIC_PQCB_SERVICE || (BUILD_CLUSTER === "devnet" ? "/api" : "http://127.0.0.1:8787"),
};
export const BUILD_TX_VERSION: "legacy" | 1 = process.env.NEXT_PUBLIC_PQCB_TX_VERSION === "1" ? 1 : "legacy";
export const CLUSTER_LABEL = BUILD_CLUSTER === "devnet" ? "Solana devnet" : "localnet";
/** Short status label: "Devnet" or "Localnet" (D-028). */
export const CLUSTER_SHORT = BUILD_CLUSTER === "devnet" ? "Devnet" : "Localnet";
