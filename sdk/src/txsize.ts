/**
 * Transaction size limits (D-040). The SDK sizes every chunk from real serialized transactions,
 * so the only size input is the largest transaction the cluster accepts. It is detected from
 * on-chain feature gates, never assumed.
 *
 * - legacy and v0 transactions: 1,232 bytes (fixed by the protocol).
 * - v1 transactions (SIMD-0385): 4,096 bytes. Feature gate `txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL`,
 *   active on devnet since slot 492,480,000 (read-only getAccountInfo, 2026-12-18).
 * - 8,192-byte v1 transactions (SIMD-0742) are a Draft with no feature gate in Agave yet. When a
 *   gate id exists, add it to TX_SIZE_GATES with `bytes: 8192`; clients then switch the day it
 *   activates, with no other change (the verifier's chunk grid is a session parameter).
 *
 * Proposal · devnet demo · not audited.
 */
import type { Address } from "@solana/kit";
import { fromB64 } from "./bytes.js";
import type { SolanaRpc, TxVersion } from "./tx.js";

export const LEGACY_TX_BYTES = 1232;
export const V1_TX_BYTES = 4096;

/** Owner of feature-gate accounts. */
export const FEATURE_PROGRAM = "Feature111111111111111111111111111111111111" as Address;

export interface TxSizeGate {
  /** Feature-gate account. */
  feature: Address;
  /** Largest v1 transaction once the gate is active. */
  bytes: number;
  simd: string;
}

/** v1 size gates, smallest first. SIMD-0742 (8,192 B) has no gate yet; see the header. */
export const TX_SIZE_GATES: readonly TxSizeGate[] = [{ feature: "txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL" as Address, bytes: V1_TX_BYTES, simd: "SIMD-0385" }];

/** Base size of a transaction format, before any gate. */
export function baseTxBytes(version: TxVersion): number {
  return version === 1 ? V1_TX_BYTES : LEGACY_TX_BYTES;
}

/**
 * Feature account data is bincode `Feature { activated_at: Option<u64> }`
 * (solana-feature-gate-interface 4.0.0 `state.rs`): byte 0 = 1 when activated.
 */
export function isFeatureActive(owner: string | undefined, data: Uint8Array | null): boolean {
  return owner === FEATURE_PROGRAM && !!data && data.length >= 9 && data[0] === 1;
}

export interface TxSizeDetection {
  bytes: number;
  /** Gates read on-chain and whether each is active. Empty for legacy, or when the RPC failed. */
  gates: { simd: string; feature: Address; active: boolean }[];
  /** Set when the RPC could not be read; `bytes` is then the format's base size. */
  error?: string;
}

/**
 * Largest transaction the cluster behind `rpc` accepts for `version`: the base size of the format,
 * raised to the size of every active gate in `gates`. Legacy needs no RPC call.
 */
export async function detectMaxTxBytes(rpc: SolanaRpc, version: TxVersion, gates: readonly TxSizeGate[] = TX_SIZE_GATES): Promise<TxSizeDetection> {
  const base = baseTxBytes(version);
  if (version !== 1 || gates.length === 0) return { bytes: base, gates: [] };
  try {
    const { value } = await rpc.getMultipleAccounts(gates.map((g) => g.feature), { encoding: "base64", commitment: "confirmed" }).send();
    let bytes = base;
    const seen = gates.map((g, i) => {
      const a = value[i];
      const data = a ? fromB64((a.data as unknown as [string, string])[0]) : null;
      const active = isFeatureActive(a?.owner as string | undefined, data);
      if (active) bytes = Math.max(bytes, g.bytes);
      return { simd: g.simd, feature: g.feature, active };
    });
    return { bytes, gates: seen };
  } catch (e) {
    return { bytes: base, gates: [], error: e instanceof Error ? e.message : String(e) };
  }
}
