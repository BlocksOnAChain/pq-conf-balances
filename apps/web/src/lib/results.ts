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

export type Kind = "transfer" | "apply" | "withdraw";
export const KINDS: Kind[] = ["transfer", "apply", "withdraw"];

/**
 * Current per-instruction numbers: the devnet run with v1 (4,096-byte) transactions. Proof bytes come
 * from the matching e2e_devnet_v1 step (apply = "apply (note)", the run instructions_devnet_v1 records).
 */
type DevnetStep = { step: string; proof_bytes: number; total_tx_bytes: number | null; tx_count: number; verify_max_cu_per_tx?: number; prove_ms_wasm_node?: number };
const E2E_DEVNET = (R as Record<string, unknown>).e2e_devnet_v1 as { generated_at: string; cluster: string; transfer_channel_open_tx_count?: number; steps: DevnetStep[] } | undefined;
const DEVNET_STEP: Record<Kind, string> = { transfer: "transfer", apply: "apply (note)", withdraw: "withdraw" };
export const DEVNET_META = { generatedAt: E2E_DEVNET?.generated_at, cluster: E2E_DEVNET?.cluster, channelTxs: E2E_DEVNET?.transfer_channel_open_tx_count };
export const DEVNET = Object.fromEntries(
  KINDS.map((k) => {
    const i = INS_DEVNET_V1?.[k];
    const e = E2E_DEVNET?.steps.find((x) => x.step === DEVNET_STEP[k]);
    return [k, { proof_bytes: e?.proof_bytes, tx_count: i?.tx_count, total_tx_bytes: i?.total_tx_bytes, verify_cu: i?.verify_cu }];
  }),
) as Record<Kind, { proof_bytes?: number; tx_count?: number; total_tx_bytes?: number; verify_cu?: number }>;

/** Local validator (Agave, 1,232-byte legacy transactions), the current program build. */
const S4A = (R as Record<string, any>).stage4?.["4.A"]; // eslint-disable-line @typescript-eslint/no-explicit-any
export const LOCALNET = (S4A?.instructions_localnet?.after ?? {}) as Partial<Record<Kind, { tx_count?: number; total_tx_bytes?: number; verify_cu?: number }>>;

/** Measured on LiteSVM: verifier upload transactions at 12,288 bytes (InitTail plan, largest of 20 proofs). */
const S3C = (R as Record<string, any>).stage3c?.["3c.3"]?.kinds as Record<Kind, { flows_12k: { txs_planned_init_tail: number[] } }> | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
export const TXS_12K_LITESVM = Object.fromEntries(KINDS.map((k) => [k, S3C?.[k]?.flows_12k.txs_planned_init_tail.at(-1)])) as Record<Kind, number | undefined>;

/**
 * Byte model (research "Why an operation takes several transactions"): an operation sends P + F + n·h
 * bytes in n transactions of at most S bytes. h = 230 B per upload transaction (3,866 B of proof per
 * 4,096-byte transaction); F = one-time bytes, F = total bytes − P − n·h of the devnet run. With a
 * native verifier only bytes bind, so n = ⌈(P + F) / (S − h)⌉. Projection, not a measurement.
 */
export const TX_OVERHEAD = 230;
const oneTimeBytes = (k: Kind) => {
  const d = DEVNET[k];
  return d.proof_bytes && d.total_tx_bytes && d.tx_count ? d.total_tx_bytes - d.proof_bytes - d.tx_count * TX_OVERHEAD : undefined;
};
export function projectNativeTxCount(k: Kind, txSize: number): number | undefined {
  const f = oneTimeBytes(k);
  const p = DEVNET[k].proof_bytes;
  return f === undefined || !p ? undefined : Math.ceil((p + f) / (txSize - TX_OVERHEAD));
}
/** Largest proof one transaction of txSize bytes could carry (S − h − F). Projection. */
export function projectOneTxBudget(k: Kind, txSize: number): number | undefined {
  const f = oneTimeBytes(k);
  return f === undefined ? undefined : txSize - TX_OVERHEAD - f;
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
