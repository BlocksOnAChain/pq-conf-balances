/** Tables bound to bench/results.json. No number in the docs is typed by hand (SPEC). */
import results from "../../../../bench/results.json";
import { programErrors } from "@/lib/content";

type Ins = { proof_bytes?: number; tx_count?: number; total_tx_bytes?: number; verify_cu?: number; prove_ms_native?: number; prove_ms_wasm?: number };
const R = results as unknown as {
  generated_at: string;
  commit: string;
  cluster: string;
  config: Record<string, string | number | boolean>;
  instructions: Record<"transfer" | "apply" | "withdraw", Ins>;
  onchain: { cu: Record<string, number>; tx_count_legacy_1232: Record<string, number>; chunk_bytes: number; source: string };
  e2e_localnet?: { generated_at: string; steps: { step: string; tx_count: number; total_tx_bytes: number | null; compute_units: number }[] };
  /** Devnet runs (pqcb demo e2e against Solana devnet), legacy and v1 (4,096-byte) transactions. */
  instructions_devnet?: Partial<Record<"transfer" | "apply" | "withdraw", Ins>>;
  instructions_devnet_v1?: Partial<Record<"transfer" | "apply" | "withdraw", Ins>>;
  e2e_devnet_v1?: { generated_at: string; program_id: string };
};

const fmt = (n: number | null | undefined, d = 0) => (n === undefined || n === null ? "-" : n.toLocaleString("en-US", { maximumFractionDigits: d }));
/** simd0784: 12,288-byte v1/v2 transactions (SIMD-0784: PR closed unmerged 2026-12-22, continued as Discussion #787), not active on Solana (D-065). */
const TX = { legacy: 1232, v1: 4096, simd0784: 12288 };
/** Projection only: create+init, chunk writes, final instruction. */
const project = (bytes: number, size: number) => 2 + Math.ceil(bytes / (size - 232));

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const month = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `, ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

/** One provenance line under every measured table; the note on CU changes how the numbers read. */
function Source() {
  return (
    <p className="source" data-testid="measured">
      Measured on a local Solana validator and Solana devnet{month(R.generated_at)}. Compute units of a proof-bearing instruction are those of its largest verifier transaction.
    </p>
  );
}

const PROOF_STEPS: Record<string, "transfer" | "apply" | "withdraw"> = { transfer: "transfer", apply: "apply", withdraw: "withdraw" };
const SIMPLE: Record<string, { cu: string; e2e?: string; note: string }> = {
  "create-mint": { cu: "InitializeMint", note: "one transaction (plus creating the vault token account)" },
  "create-account": { cu: "ConfigureAccount", e2e: "configure", note: "viewing-key upload + ConfigureAccount + auditor channel upload + OpenAuditorChannel" },
  deposit: { cu: "Deposit", e2e: "deposit", note: "one transaction" },
};

export function Cost({ step }: { step: string }) {
  const k = PROOF_STEPS[step];
  if (k) {
    const i = R.instructions[k];
    return (
      <div className="table-wrap">
        <table>
          <tbody>
            <tr><th>Proof size</th><td>{fmt(i.proof_bytes)} bytes</td></tr>
            <tr><th>Transactions (1,232-byte legacy)</th><td>{fmt(i.tx_count)} (verify session create + Init, one WriteStep per chunk; the instruction rides in the last one when it fits)</td></tr>
            <tr><th>Bytes on the wire</th><td>{fmt(i.total_tx_bytes)}</td></tr>
            <tr><th>Compute units (largest verifier transaction)</th><td>{fmt(i.verify_cu)}</td></tr>
            <tr><th>Chunk write</th><td>{fmt(R.onchain.cu.WriteProofChunk)} CU each, {fmt(R.onchain.chunk_bytes)} bytes of proof per transaction</td></tr>
            <tr><th>Prove time</th><td>{fmt(i.prove_ms_native)} ms native · {fmt(i.prove_ms_wasm)} ms in the browser (WASM, one thread)</td></tr>
            {R.instructions_devnet_v1?.[k] && (
              <tr><th>On Solana devnet (measured)</th><td>{fmt(R.instructions_devnet?.[k]?.tx_count)} legacy transactions · {fmt(R.instructions_devnet_v1[k]?.tx_count)} v1 ({fmt(TX.v1)}-byte) transactions, {fmt(R.instructions_devnet_v1[k]?.total_tx_bytes)} bytes, {fmt(R.instructions_devnet_v1[k]?.verify_cu)} CU</td></tr>
            )}
            <tr><th>Transactions at {fmt(TX.v1)} / {fmt(TX.simd0784)} bytes (SIMD-0784, not active)</th><td>{i.proof_bytes ? `${project(i.proof_bytes, TX.v1)} / ${project(i.proof_bytes, TX.simd0784)}` : "-"} <span className="label">Projection</span></td></tr>
          </tbody>
        </table>
        <Source />
      </div>
    );
  }
  const s = SIMPLE[step];
  if (s) {
    const e = s.e2e ? R.e2e_localnet?.steps.find((x) => x.step === s.e2e) : undefined;
    return (
      <div className="table-wrap">
        <table>
          <tbody>
            <tr><th>Compute units</th><td>{fmt(R.onchain.cu[s.cu])} (LiteSVM)</td></tr>
            {e && <tr><th>Transactions (localnet)</th><td>{fmt(e.tx_count)} ({s.note})</td></tr>}
            {e?.total_tx_bytes ? <tr><th>Bytes on the wire</th><td>{fmt(e.total_tx_bytes)}</td></tr> : null}
            {!e && <tr><th>Transactions</th><td>{s.note}</td></tr>}
          </tbody>
        </table>
        <Source />
      </div>
    );
  }
  return (
    <p className="source" data-testid="measured">
      Not measured. Close is one small transaction; if the balance is not already H(0, 0) it is preceded by a withdraw (see{" "}
      <a href="/docs/guides/withdraw/">Withdraw</a> for its cost).
    </p>
  );
}

export function Costs() {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Instruction</th>
            <th>Proof bytes</th>
            <th>Txs (legacy)</th>
            <th>Bytes</th>
            <th>CU</th>
            <th>Prove native</th>
            <th>Prove browser</th>
            <th>Txs devnet (v1, {fmt(TX.v1)} B)</th>
            <th>Txs at {fmt(TX.simd0784)} B (SIMD-0784, not active) <span className="label">Projection</span></th>
          </tr>
        </thead>
        <tbody>
          {(["transfer", "apply", "withdraw"] as const).map((k) => {
            const i = R.instructions[k];
            return (
              <tr key={k}>
                <td>{k}</td>
                <td>{fmt(i.proof_bytes)}</td>
                <td>{fmt(i.tx_count)}</td>
                <td>{fmt(i.total_tx_bytes)}</td>
                <td>{fmt(i.verify_cu)}</td>
                <td>{fmt(i.prove_ms_native)} ms</td>
                <td>{fmt(i.prove_ms_wasm)} ms</td>
                <td>{fmt(R.instructions_devnet_v1?.[k]?.tx_count)}</td>
                <td>{i.proof_bytes ? project(i.proof_bytes, TX.simd0784) : "-"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <table>
        <thead>
          <tr>
            <th>Instruction (no proof)</th>
            <th>CU (LiteSVM)</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(R.onchain.cu)
            .filter(([k]) => !["Transfer", "Transfer#2", "ApplyPendingBalance", "Withdraw"].includes(k))
            .map(([k, v]) => (
              <tr key={k}>
                <td>{k}</td>
                <td>{fmt(v)}</td>
              </tr>
            ))}
        </tbody>
      </table>
      <Source />
    </div>
  );
}

export function Config() {
  return (
    <div className="table-wrap">
      <table>
        <tbody>
          {Object.entries(R.config).map(([k, v]) => (
            <tr key={k}>
              <th>{k}</th>
              {/* Values are shown as stored, minus repository file references (the repository is private). */}
              <td>{String(v).replace(/ in [\w.-]+(?:\/[\w.-]+)+/g, "")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="source" data-testid="measured">The proof-system configuration the measurements were taken with.</p>
    </div>
  );
}

export function Errors() {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>Name</th>
          </tr>
        </thead>
        <tbody>
          {programErrors().map((e) => (
            <tr key={e.code}>
              <td>{e.code}</td>
              <td>
                <code>{e.name}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="source">
        Read from the program&apos;s error definitions at build time. Errors are returned as <code>ProgramError::Custom(code)</code>; the SDK maps them to{" "}
        <code>PqcbTxError.errorName</code>.
      </p>
    </div>
  );
}
