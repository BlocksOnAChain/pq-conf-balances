/** Tables bound to bench/results.json. No number in the docs is typed by hand (SPEC). */
import results from "../../../../bench/results.json";
import { programErrors } from "@/lib/content";

type Kind = "transfer" | "apply" | "withdraw";
const KINDS: Kind[] = ["transfer", "apply", "withdraw"];
type Ins = { proof_bytes?: number; tx_count?: number; total_tx_bytes?: number; verify_cu?: number; prove_ms_native?: number; prove_ms_wasm?: number };
type Step = { step: string; tx_count: number; total_tx_bytes: number | null; compute_units: number; proof_bytes: number; chunk_bytes?: number };
const R = results as unknown as {
  config: Record<string, string | number | boolean>;
  /** Prove times (benchmark machine; browser = headless Chrome, one Web Worker). */
  instructions: Record<Kind, Ins>;
  /** Current devnet run, v1 (4,096-byte) transactions. */
  instructions_devnet_v1?: Partial<Record<Kind, Ins>>;
  e2e_devnet_v1?: { generated_at: string; transfer_channel_open_tx_count?: number; steps: Step[] };
  stage3c?: { "3c.3"?: { kinds: Record<Kind, { flows_12k: { txs_planned_init_tail: number[] } }> } };
  /** Current program build on LiteSVM and on a local validator (1,232-byte legacy transactions). */
  stage4?: {
    "4.A"?: {
      onchain_litesvm: { after: Record<string, number> };
      cu_litesvm_stage4_test: Record<string, number>;
      instructions_localnet: { after: Record<Kind, Ins> };
      confidential_account: { len_bytes: number; rent_exempt_lamports_computed: number };
    };
  };
};

const fmt = (n: number | null | undefined, d = 0) => (n === undefined || n === null ? "-" : n.toLocaleString("en-US", { maximumFractionDigits: d }));
/** simd0784: 12,288-byte v1/v2 transactions (SIMD-0784: PR closed unmerged 2026-12-22, continued as Discussion #787), not active on Solana (D-065). */
const TX = { legacy: 1232, v1: 4096, simd0784: 12288 };

const S4 = R.stage4?.["4.A"];
const DEVNET_STEP: Record<Kind, string> = { transfer: "transfer", apply: "apply (note)", withdraw: "withdraw" };
const step = (name: string) => R.e2e_devnet_v1?.steps.find((x) => x.step === name);
/** Devnet per-instruction numbers; proof bytes and chunk size from the matching e2e step. */
const dev = (k: Kind) => ({ ...R.instructions_devnet_v1?.[k], proof_bytes: step(DEVNET_STEP[k])?.proof_bytes, chunk_bytes: step(DEVNET_STEP[k])?.chunk_bytes });
/** Measured on LiteSVM: verifier upload transactions at 12,288 bytes (largest of 20 proofs). */
const at12k = (k: Kind) => R.stage3c?.["3c.3"]?.kinds[k].flows_12k.txs_planned_init_tail.at(-1);

/**
 * Byte model (research "Why an operation takes several transactions"). Projection, not a measurement:
 * n = ⌈(P + F) / (S − h)⌉, h = 230 B per upload transaction, F = total bytes − P − n·h of the devnet run.
 * With a native verifier only bytes bind, so this is its transaction count.
 */
const H = 230;
const oneTime = (k: Kind) => {
  const d = dev(k);
  return d.proof_bytes && d.total_tx_bytes && d.tx_count ? d.total_tx_bytes - d.proof_bytes - d.tx_count * H : undefined;
};
const native = (k: Kind, size: number) => {
  const f = oneTime(k);
  const p = dev(k).proof_bytes;
  return f === undefined || !p ? undefined : Math.ceil((p + f) / (size - H));
};
const budget = (k: Kind, size: number) => {
  const f = oneTime(k);
  return f === undefined ? undefined : size - H - f;
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const month = (iso: string | undefined) => {
  const d = iso ? new Date(iso) : new Date(NaN);
  return Number.isNaN(d.getTime()) ? "" : `, ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

/** One provenance line under every measured table. */
function Source() {
  return (
    <p className="source" data-testid="measured">
      Measured on Solana devnet{month(R.e2e_devnet_v1?.generated_at)}; 12,288-byte counts and compute units without a proof on LiteSVM. Compute units of a proof-bearing instruction are
      those of its largest verifier transaction.
    </p>
  );
}

const Proj = () => <span className="label">Projection</span>;

const SIMPLE: Record<string, { cu: string; e2e?: string; note: string }> = {
  "create-mint": { cu: "InitializeMint", note: "one transaction (plus creating the vault token account)" },
  "create-account": { cu: "ConfigureAccount", e2e: "configure", note: "viewing-key upload, ConfigureAccount, auditor channel upload and OpenAuditorChannel" },
  deposit: { cu: "Deposit", e2e: "deposit", note: "one transaction" },
};

export function Cost({ step: name }: { step: string }) {
  // Page-level tables reached through the {{cost:<name>}} directive.
  if (name === "tx-sizes") return <TxSizes />;
  if (name === "account-rent") return <AccountRent />;
  if ((KINDS as string[]).includes(name)) {
    const k = name as Kind;
    const d = dev(k);
    const i = R.instructions[k];
    return (
      <div className="table-wrap">
        <table>
          <tbody>
            <tr><th>Proof size</th><td>{fmt(d.proof_bytes)} bytes</td></tr>
            <tr><th>Transactions ({fmt(TX.v1)}-byte v1, devnet)</th><td>{fmt(d.tx_count)} (verify session create + Init, one WriteStep per chunk; the instruction rides in the last one when it fits){k === "transfer" && R.e2e_devnet_v1?.transfer_channel_open_tx_count ? `; a first transfer to a new recipient adds ${fmt(R.e2e_devnet_v1.transfer_channel_open_tx_count)}` : ""}</td></tr>
            <tr><th>Bytes on the wire</th><td>{fmt(d.total_tx_bytes)}</td></tr>
            <tr><th>Compute units (largest verifier transaction)</th><td>{fmt(d.verify_cu)}</td></tr>
            <tr><th>Chunk write</th><td>{fmt(S4?.onchain_litesvm.after.WriteProofChunk)} CU each, up to {fmt(d.chunk_bytes)} bytes of proof per transaction</td></tr>
            <tr><th>Transactions at {fmt(TX.simd0784)} bytes (LiteSVM, SIMD-0784, not active)</th><td>{fmt(at12k(k))} (verifier upload)</td></tr>
            <tr><th>Transactions ({fmt(TX.legacy)}-byte legacy, local validator)</th><td>{fmt(S4?.instructions_localnet.after[k]?.tx_count)}</td></tr>
            <tr><th>Prove time</th><td>{fmt(i.prove_ms_native)} ms native · {fmt(i.prove_ms_wasm)} ms in the browser (WASM, one thread)</td></tr>
          </tbody>
        </table>
        <Source />
      </div>
    );
  }
  const s = SIMPLE[name];
  if (s) {
    const e = s.e2e ? step(s.e2e) : undefined;
    return (
      <div className="table-wrap">
        <table>
          <tbody>
            <tr><th>Compute units</th><td>{fmt(S4?.onchain_litesvm.after[s.cu])} (LiteSVM)</td></tr>
            {e && <tr><th>Transactions (devnet)</th><td>{fmt(e.tx_count)} ({s.note})</td></tr>}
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
  const noProof = { ...S4?.onchain_litesvm.after, SetInboxPolicy: S4?.cu_litesvm_stage4_test.SetInboxPolicy };
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Instruction</th>
            <th>Proof bytes</th>
            <th>Txs ({fmt(TX.v1)} B, devnet)</th>
            <th>Bytes</th>
            <th>CU</th>
            <th>Txs ({fmt(TX.legacy)} B legacy, local validator)</th>
            <th>Prove native</th>
            <th>Prove browser</th>
          </tr>
        </thead>
        <tbody>
          {KINDS.map((k) => {
            const d = dev(k);
            const i = R.instructions[k];
            return (
              <tr key={k}>
                <td>{k}</td>
                <td>{fmt(d.proof_bytes)}</td>
                <td>{fmt(d.tx_count)}</td>
                <td>{fmt(d.total_tx_bytes)}</td>
                <td>{fmt(d.verify_cu)}</td>
                <td>{fmt(S4?.instructions_localnet.after[k]?.tx_count)}</td>
                <td>{fmt(i.prove_ms_native)} ms</td>
                <td>{fmt(i.prove_ms_wasm)} ms</td>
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
          {Object.entries(noProof)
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

/** Transactions per operation at 4,096 and 12,288 bytes, with today's verifier and with a native verifier. */
export function TxSizes() {
  const row = (label: string, f: (k: Kind) => number | undefined, proj = false, extra?: string) => (
    <tr>
      <td>
        {label} {proj && <Proj />}
      </td>
      {KINDS.map((k) => (
        <td key={k}>
          {fmt(f(k))}
          {k === "transfer" && extra ? ` ${extra}` : ""}
        </td>
      ))}
    </tr>
  );
  const ch = R.e2e_devnet_v1?.transfer_channel_open_tx_count;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Scenario</th>
            <th>Transfer</th>
            <th>Apply</th>
            <th>Withdraw</th>
          </tr>
        </thead>
        <tbody>
          {row(`${fmt(TX.v1)} B, today's verifier (devnet)`, (k) => dev(k).tx_count, false, ch ? `(+${fmt(ch)} to a new recipient)` : undefined)}
          {row(`${fmt(TX.simd0784)} B, today's verifier (LiteSVM, verifier upload)`, at12k)}
          {row(`${fmt(TX.v1)} B, native verifier`, (k) => native(k, TX.v1), true)}
          {row(`${fmt(TX.simd0784)} B, native verifier`, (k) => native(k, TX.simd0784), true)}
          {row(`Largest proof that fits one ${fmt(TX.simd0784)} B transaction (bytes)`, (k) => budget(k, TX.simd0784), true)}
          {row("Measured proof (bytes, devnet)", (k) => dev(k).proof_bytes)}
        </tbody>
      </table>
      <p className="source" data-testid="measured">
        Projections use n = ⌈(P + F) ÷ (S − {fmt(H)})⌉: P proof bytes, F one-time bytes of the operation (from the devnet run), S transaction size, {fmt(H)} bytes of overhead per upload
        transaction. A native verifier (a hypothetical syscall; none exists) removes the compute limit, so only bytes count.
      </p>
    </div>
  );
}

/** Size and rent of one confidential account. */
export function AccountRent() {
  const a = S4?.confidential_account;
  return (
    <p data-testid="measured">
      A confidential account is {fmt(a?.len_bytes)} bytes; its rent-exempt minimum is {fmt(a?.rent_exempt_lamports_computed)} lamports (computed with Solana&apos;s default rent, not read
      from a cluster).
    </p>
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
