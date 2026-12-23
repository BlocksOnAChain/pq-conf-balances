/**
 * The only source of metrics for the UI: bench/results.json (and the Token-2022 sample written
 * by bench/token2022-baseline.mjs). Never hard-code a number in a component.
 */
import results from "../../../../bench/results.json";
import t22sample from "../../../../bench/token2022-sample.json";

export type Results = typeof results;
export const R = results as Results & Record<string, unknown>;
export const T22 = t22sample as unknown as {
  note: string;
  cluster?: string;
  mint: string;
  account: string;
  parsed: { info: { extensions: { extension: string; state?: Record<string, unknown> }[]; owner: string; mint: string } } | null;
  steps: Record<string, { signature: string; bytes: number; cu: number }[]>;
};

type Ins = { cluster?: string; proof_bytes?: number; proof_bytes_min?: number; prove_ms_native?: number; prove_ms_wasm?: number; verify_ms_native?: number; tx_count?: number; total_tx_bytes?: number; verify_cu?: number; trace_rows?: number; trace_width?: number };
export const INS = R.instructions as unknown as Record<"transfer" | "apply" | "withdraw", Ins>;

export type Baseline = Record<string, { tx_count?: number; total_tx_bytes?: number; cu?: number; error?: string; program_logs?: string[] }> & { measured_at?: string; source?: string; cluster?: string };
export const BASELINE = (R as Record<string, unknown>).baseline_token2022_ct as Baseline | undefined;
/** The same baseline re-run on Solana devnet (bench/token2022-baseline.mjs with PQCB_RPC=devnet). */
export const BASELINE_DEVNET = (R as Record<string, unknown>).baseline_token2022_ct_devnet as
  | (Record<string, { tx_count?: number; error?: string; program_logs?: string[] }> & { measured_at?: string; source?: string })
  | undefined;

/** Per-instruction numbers from the devnet run with v1 (4,096-byte) transactions, if recorded. */
export const INS_DEVNET_V1 = (R as Record<string, unknown>).instructions_devnet_v1 as Partial<Record<"transfer" | "apply" | "withdraw", Ins>> | undefined;
export const INS_DEVNET = (R as Record<string, unknown>).instructions_devnet as Partial<Record<"transfer" | "apply" | "withdraw", Ins>> | undefined;

export const E2E = (R as Record<string, unknown>).e2e_localnet as
  | { generated_at: string; steps: { step: string; tx_count: number; total_tx_bytes: number | null; compute_units: number; proof_bytes: number; prove_ms_wasm_node: number }[]; transfer_channel_open_tx_count?: number }
  | undefined;

export const ONCHAIN = (R as Record<string, unknown>).onchain as { cu: Record<string, number>; tx_count_legacy_1232: Record<string, number>; chunk_bytes: number } | undefined;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** One short provenance line for a measured block, e.g. "Measured on Solana devnet, December 2026." */
export function measuredOn(cluster: string | undefined, iso: string | undefined): string {
  const d = iso ? new Date(iso) : undefined;
  const when = d && !Number.isNaN(d.getTime()) ? `, ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : "";
  const where = cluster === "localnet" ? "a local Solana validator" : cluster === "devnet" ? "Solana devnet" : "Solana devnet and a local validator";
  return `Measured on ${where}${when}.`;
}

export const META = { generatedAt: R.generated_at as string, commit: R.commit as string, cluster: R.cluster as string, config: R.config as Record<string, unknown> };

/**
 * Protocol transaction sizes (parameters, not measurements): legacy, v1, and 12,288 bytes
 * (SIMD-0784: its PR was closed unmerged on 2026-12-22 and continued as Discussion #787; not active
 * on Solana). D-060 / D-065: projections at 12,288 bytes instead of SPEC §10's 8,192 (SIMD-0742).
 */
export const TX_SIZE = { legacy: 1232, v1: 4096, simd0784: 12288 } as const;

/** Projection only (SPEC §10, at 12,288 bytes per D-060): proof bytes / per-tx payload, same formula as the docs site (apps/docs/src/components/measured.tsx). */
export function projectTxCount(proofBytes: number, txSize: number, overhead = 232): number {
  const per = txSize - overhead;
  return 1 + Math.ceil(proofBytes / per) + 1; // create+init, chunks, final instruction
}

/** Display text from results.json without em/en dashes (D-026); the stored data is unchanged. */
export const dash = (t: string | undefined | null) => (t ?? "").replace(/ — /g, " - ").replace(/[—–]/g, "-");

export const fmt = (n: number | undefined | null, d = 0) => (n === undefined || n === null || Number.isNaN(n) ? "-" : n.toLocaleString("en-US", { maximumFractionDigits: d }));

/** One-click on devnet (Stage 2c / 2c.1, D-048, D-050): the measured abort and abandoned runs. */
export const ONECLICK_DEVNET = (R as Record<string, unknown>).oneclick_devnet_v1 as
  | { abort?: Record<string, string>; abandoned?: Record<string, unknown>; generated_at?: string }
  | undefined;

/** A small count in words ("six"), for prose built from a live length; digits above ten. */
/** A decimal amount string with thousands separators; any other text (e.g. "already applied") as is. */
export const fmtAmount = (v: string | null | undefined) => (v == null ? "-" : /^\d+$/.test(v) ? BigInt(v).toLocaleString("en-US") : v);
export const numWord = (n: number) => ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][n] ?? fmt(n);
export const NumWord = (n: number) => numWord(n).charAt(0).toUpperCase() + numWord(n).slice(1);
