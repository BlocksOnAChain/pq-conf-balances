/**
 * Landing "Why it's built this way" cards. Every figure is read from bench/results.json here;
 * the card text links to the research page with the full evidence.
 */
import { R, TX_SIZE, fmt } from "@/lib/results";

type Kind = "transfer" | "apply" | "withdraw";
const KINDS: Kind[] = ["transfer", "apply", "withdraw"];
type Flows = { flows: number; verified: number; max_cu_per_tx: number; txs_planned_init_tail: number[] };
type KindData = { flows_4k: Flows; flows_12k: Flows; proof_bytes_20: { min: number; max: number }; verifier_cu_per_proof: { total_cu_flow_4k_planned_max_grid: { mean: number } } };

const any = R as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const S3 = any.stage3c?.["3c.3"] as { kinds: Record<Kind, KindData>; browser_clean: { machine: string; kinds: Record<Kind, { prove_ms_median: number }> } } | undefined;
const SEC = any.security?.circuits as Record<Kind, { conjectured_bits: number; proven_bits: number }> | undefined;
const P128 = any.proven128_tier_offchain?.proof_bytes as Record<Kind, number> | undefined;
const ONECLICK = any.oneclick_devnet_v1?.operations as { op: string; tx_count: number }[] | undefined;

const kb = (b: number) => `${fmt(b / 1000, 0)} KB`;
const mcu = (cu: number, d = 2) => `${fmt(cu / 1e6, d)}M CU`;
const range = (xs: number[], f: (n: number) => string) => {
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  return lo === hi ? f(lo) : `${f(lo).replace(/ .*/, "")}–${f(hi)}`;
};

function cards() {
  if (!S3 || !SEC || !P128 || !ONECLICK) return [];
  const k = S3.kinds;
  const flows = KINDS.reduce((n, x) => n + k[x].flows_4k.flows, 0);
  const verified = KINDS.reduce((n, x) => n + k[x].flows_4k.verified, 0);
  const maxCu = Math.max(...KINDS.map((x) => k[x].flows_4k.max_cu_per_tx));
  const proofs = KINDS.flatMap((x) => [k[x].proof_bytes_20.min, k[x].proof_bytes_20.max]);
  const transferTx = ONECLICK.find((o) => o.op === "transfer (existing recipient)")?.tx_count;
  const transfer12k = k.transfer.flows_12k.txs_planned_init_tail[1];
  const proveS = S3.browser_clean.kinds.transfer.prove_ms_median / 1000;
  const machine = S3.browser_clean.machine.split(",")[0];
  return [
    {
      title: "Post-quantum on every layer",
      line: "Balances are hash commitments, validity is a hash-based STARK, spend authority is proved in-circuit, and amounts travel over ML-KEM-768 + X25519.",
      number: "No elliptic-curve assumption in soundness or spend authority",
      href: "/research/why-starks",
      link: "Why hash-based proofs (STARKs)",
    },
    {
      title: "Verified on Solana, no trusted party",
      line: "An on-chain verifier program checks every proof across the upload transactions, within the per-transaction compute cap.",
      number: `${fmt(verified)} / ${fmt(flows)} test flows verified, ≤ ${mcu(maxCu)} per transaction`,
      href: "/research/verifying-on-solana",
      link: "Ways to verify proofs on Solana",
    },
    {
      title: "Stated security, both figures",
      line: "Plonky3's own security calculator, checked on every build.",
      number: `${SEC.transfer.conjectured_bits} bits conjectured, ${SEC.transfer.proven_bits} proven; proven ${SEC.transfer.conjectured_bits} measured at ${range(KINDS.map((x) => P128[x]), kb)} per proof`,
      href: "/research/proof-security",
      link: "How secure the proofs are",
    },
    {
      title: "Proved on your device",
      line: "The prover runs in the browser: no server sees a witness, and there is no setup ceremony.",
      number: `${fmt(proveS, 1)} s per transfer proof (${machine}, one Web Worker)`,
      href: "/research/no-snark-wrap",
      link: "Why the STARK is not wrapped in a SNARK",
    },
    {
      title: "Bytes set the transaction count",
      line: `${range(proofs, kb)} proofs over ${fmt(TX_SIZE.v1)}-byte transactions, with one wallet approval per operation.`,
      number: `${fmt(transferTx)} transactions per transfer on devnet; ${fmt(transfer12k)} at ${fmt(TX_SIZE.simd0784)} bytes (LiteSVM)`,
      href: "/research/transaction-count",
      link: "Why an operation takes several transactions",
    },
    {
      title: "A clear path to the end state",
      line: "Larger transactions, a native verifier syscall, then smaller proofs or aggregation.",
      number: `${mcu(k.transfer.verifier_cu_per_proof.total_cu_flow_4k_planned_max_grid.mean, 1)} per transfer proof today; one native call with a syscall`,
      href: "/research/native-verifier",
      link: "The end state: a native verifier on Solana",
    },
  ];
}

export const WHY = cards();
