"use client";
// ------------------------------------------------------------------ 9 Cost summary (plus the run's wallet approvals, D-051)
import type { ReactNode } from "react";
import { Button, Label } from "@/components/ui";
import { Addr, Metrics, Micro, REF, RunStatus, Step } from "@/components/demo/kit";
import type { Approvals, DemoSession } from "@/lib/demo/session";
import { BASELINE, BASELINE_DEVNET, DEVNET, INS, LOCALNET, META, TXS_12K_LITESVM, TX_OVERHEAD, TX_SIZE, fmt, projectNativeTxCount } from "@/lib/results";

/** Month of the measurements, e.g. "December 2026" (from the results file's timestamp). */
const MEASURED_MONTH = new Date(META.generatedAt).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
import { BUILD_CLUSTER } from "@/lib/cluster";
import type { SceneProps } from "./common";

/** Alice's actions and where each recorded its approvals (outcome key, path to the Approvals). */
const APPROVAL_ROWS: { label: string; get: (s: DemoSession) => Approvals | undefined }[] = [
  { label: "Configure Alice's account", get: (s) => s.outcome<{ approvals?: Approvals }>("configure")?.approvals },
  { label: "Deposit", get: (s) => s.outcome<{ approvals?: Approvals }>("deposit")?.approvals },
  { label: "Apply (one-click)", get: (s) => s.outcome<{ approvals?: Approvals }>("applyAlice")?.approvals },
  { label: "Transfer to Bob, opens the channel (one-click)", get: (s) => s.outcome<{ approvals?: Approvals }>("transfer")?.approvals },
  { label: "Transfer mid-upload (one-click)", get: (s) => s.outcome<{ late?: { approvals?: Approvals } }>("applyBob")?.late?.approvals },
  { label: "Transfer after the restore (one-click)", get: (s) => s.outcome<{ approvals?: Approvals }>("sendAgain")?.approvals },
  { label: "Abandoned withdraw (one-click)", get: (s) => s.outcome<{ approvals?: Approvals }>("abandon")?.approvals },
  { label: "Recover the stranded rent", get: (s) => s.outcome<{ approvals?: Approvals }>("recover")?.approvals },
  { label: "Withdraw (one-click)", get: (s) => s.outcome<{ approvals?: Approvals }>("withdraw")?.approvals },
];

function ApprovalsTable({ s }: { s: DemoSession }) {
  const rows = APPROVAL_ROWS.map((r) => ({ ...r, a: r.get(s) })).filter((r) => r.a);
  if (!rows.length) return null;
  const total = rows.reduce((t, r) => t + r.a!.requests, 0);
  const th = "px-3 py-2.5 font-medium";
  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-ink/30" data-testid="approvals-table">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-5 py-3.5">
        <h2 className="text-sm font-semibold">Alice&apos;s wallet approvals in this run</h2>
        <span className="font-mono text-xs text-subtle" data-testid="approvals-total">
          {fmt(total)} in total, counted from the SDK
        </span>
      </div>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-subtle">
          <tr className="border-b border-white/[0.08]">
            <th className={th}>Action</th>
            <th className={th}>Wallet approvals</th>
            <th className={th}>Transactions signed</th>
          </tr>
        </thead>
        <tbody className="text-[13px]">
          {rows.map((r) => (
            <tr key={r.label} className="border-b border-white/[0.06] last:border-0">
              <td className="px-3 py-2.5">{r.label}</td>
              <td className="px-3 font-mono">{fmt(r.a!.requests)}</td>
              <td className="px-3 font-mono">{fmt(r.a!.transactions)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CostSummary({ s, run, busy, err, requestRestart }: SceneProps) {
  const k = ["transfer", "apply", "withdraw"] as const;
  const returned = s.done("returned");
  const back = s.outcome<{ lamports: string; transfers?: { signature: string }[] }>("returned");
  const th = "px-3 py-2.5 font-medium";
  return (
    <Step
        basis={
          <>
            Measured on Solana devnet, {MEASURED_MONTH}. Compute units are the largest single transaction of the on-chain verifier. Counts at {fmt(TX_SIZE.simd0784)} bytes are
            measured on LiteSVM. Columns marked Projection are not measured.
          </>
        }
        refs={[REF.docsCosts, REF.designInstructions]}
        lead={
          <>
        What it costs. Each STARK proof is tens of kilobytes, so every proof-carrying instruction takes many transactions. Token-2022 Confidential Transfers use far fewer bytes;
        this design pays in proof size for privacy and soundness that hold once a CRQC exists.
          </>
        }

        exhibit={
          <>
      <ApprovalsTable s={s} />
      <div className="space-y-3" data-testid="stat-strip">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Micro>One private transfer</Micro>
          <Label kind="measured" />
        </div>
        <Metrics
          items={[
            { label: "Proof", value: fmt(DEVNET.transfer.proof_bytes), sub: "bytes" },
            { label: "Txs, v1", value: fmt(DEVNET.transfer.tx_count), sub: `${fmt(TX_SIZE.v1)}-byte transactions, devnet` },
            { label: "Txs, 12 KB", value: fmt(TXS_12K_LITESVM.transfer), sub: `${fmt(TX_SIZE.simd0784)}-byte transactions, LiteSVM` },
            { label: "Compute units", value: fmt(DEVNET.transfer.verify_cu), sub: "largest verifier transaction, devnet" },
          ]}
        />
      </div>
      <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-ink/30">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-5 py-3.5">
          <h2 className="text-sm font-semibold">Per instruction</h2>
          <Label kind="measured" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs text-subtle">
              <tr className="border-b border-white/[0.08]">
                <th className={th}>Instruction</th>
                <th className={th}>Proof bytes</th>
                <th className={th}>Txs, v1 (devnet)</th>
                <th className={th}>Txs, 12 KB (LiteSVM)</th>
                <th className={th}>CU, largest tx (devnet)</th>
                <th className={th}>Prove, browser</th>
              </tr>
            </thead>
            <tbody className="whitespace-nowrap font-mono text-[13px]">
              {k.map((name) => {
                const d = DEVNET[name];
                return (
                  <tr key={name} className="border-b border-white/[0.06] last:border-0">
                    <td className="px-3 py-2.5 font-sans font-medium">{name}</td>
                    <td className="px-3">{fmt(d.proof_bytes)}</td>
                    <td className="px-3">{fmt(d.tx_count)}</td>
                    <td className="px-3">{fmt(TXS_12K_LITESVM[name])}</td>
                    <td className="px-3">{fmt(d.verify_cu)}</td>
                    <td className="px-3">{fmt(INS[name].prove_ms_wasm)} ms</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-ink/30">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-5 py-3.5">
          <h2 className="text-sm font-semibold">Token-2022 Confidential Transfers, measured on {BASELINE?.cluster ?? "localnet"}</h2>
          <Label kind="measured" />
        </div>
        {BASELINE ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-subtle">
                <tr className="border-b border-white/[0.08]">
                  <th className={th}>Step</th>
                  <th className={th}>Txs</th>
                  <th className={th}>Bytes</th>
                  <th className={th}>CU (all txs)</th>
                </tr>
              </thead>
              <tbody className="font-mono text-[13px]">
                {["configure", "deposit", "apply", "transfer", "withdraw"].map((key) => {
                  const b = BASELINE?.[key];
                  return (
                    <tr key={key} className="border-b border-white/[0.06] last:border-0">
                      <td className="px-3 py-2.5 font-sans font-medium">{key}</td>
                      {b?.error ? (
                        <td colSpan={3} className="px-3 py-2.5 font-sans text-xs text-warn">
                          not measured: the spl-token CLI command failed
                        </td>
                      ) : (
                        <>
                          <td className="px-3">{fmt(b?.tx_count)}</td>
                          <td className="px-3">{fmt(b?.total_tx_bytes)}</td>
                          <td className="px-3">{fmt(b?.cu)}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-4 text-sm">Not measured.</p>
        )}
      </div>
      <section className="rounded-2xl border border-accent/25 bg-accent/[0.03] p-5 sm:p-6" aria-labelledby="finish-h">
        <h2 id="finish-h" className="text-base font-semibold">
          End of the demo
        </h2>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-muted">
          {BUILD_CLUSTER === "devnet" ? "Return the leftover devnet SOL of Alice's demo wallet and the demo key to the faucet when you are done. On-chain actions stop after that." : "Every step stays open, and the attacks can be run again."}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {BUILD_CLUSTER === "devnet" &&
            (returned ? (
              <span className="text-sm text-ok" data-testid="returned">
                Returned {fmt(Number(back?.lamports ?? 0))} lamports to the faucet.{" "}
                {back?.transfers?.map((t) => <Addr key={t.signature} s={s} value={t.signature} kind="tx" />)}
              </span>
            ) : (
              <Button testid="return-sol" variant="secondary" disabled={!!busy || !s.client} onClick={() => run("return", "Returning leftover SOL", async () => void (await s.returnLeftover()))}>
                Return leftover SOL
              </Button>
            ))}
          <Button testid="restart-final" variant="ghost" disabled={!!busy} onClick={requestRestart}>
            Restart demo
          </Button>
        </div>
        {busy?.id === "return" && (
          <div className="mt-3">
            <RunStatus busy={busy} />
          </div>
        )}
        {err?.id === "return" && (
          <p role="alert" className="mt-3 text-sm text-bad" data-testid="error">
            {err.message}
          </p>
        )}
      </section>
          </>
        }
        testid="details-9"
        meta={`3 instructions · 2 projected columns${s.txs.length ? ` · ${s.txs.length} recorded transactions` : ""}`}
        details={
          <>
        <Micro>Wire bytes, native prove time, local validator and projections</Micro>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-sm">
            <thead className="text-xs text-subtle">
              <tr className="border-b border-white/[0.08]">
                <th className={th}>Instruction</th>
                <th className={th}>Bytes on the wire (devnet)</th>
                <th className={th}>Prove, native</th>
                <th className={th}>Txs, legacy (local validator)</th>
                <th className={th}>
                  <span className="flex flex-col items-start gap-1">
                    Native verifier, 4 KB <Label kind="projection" />
                  </span>
                </th>
                <th className={th}>
                  <span className="flex flex-col items-start gap-1">
                    Native verifier, 12 KB <Label kind="projection" />
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="whitespace-nowrap font-mono text-[13px]">
              {k.map((name) => {
                return (
                  <tr key={name} className="border-b border-white/[0.06] last:border-0">
                    <td className="px-3 py-2.5 font-sans font-medium">{name}</td>
                    <td className="px-3">{fmt(DEVNET[name].total_tx_bytes)}</td>
                    <td className="px-3">{fmt(INS[name].prove_ms_native)} ms</td>
                    <td className="px-3">{fmt(LOCALNET[name]?.tx_count)}</td>
                    <td className="px-3 text-muted">{fmt(projectNativeTxCount(name, TX_SIZE.v1))}</td>
                    <td className="px-3 text-muted">{fmt(projectNativeTxCount(name, TX_SIZE.simd0784))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs leading-5 text-subtle">
          Devnet: {fmt(TX_SIZE.v1)}-byte (v1) transactions. Local validator: {fmt(TX_SIZE.legacy)}-byte legacy transactions. 12 KB: {fmt(TX_SIZE.simd0784)}-byte transactions
          (SIMD-0784, not active on Solana), verifier upload measured on LiteSVM. Projections assume a native verifier, so only bytes limit the count: ⌈(proof + one-time bytes) ÷
          (transaction size − {TX_OVERHEAD})⌉, with the one-time bytes taken from the devnet run.
        </p>
        <p className="text-xs leading-5 text-subtle" data-testid="modified-plonky3">
          Proofs use modified Plonky3.
        </p>
        {BASELINE_DEVNET && (
          <p className="text-xs leading-5 text-subtle" data-testid="t22-devnet">
            On Solana devnet:{" "}
            {BASELINE_DEVNET.configure?.error ? "not measured (the configure step failed)" : `configure ${fmt(BASELINE_DEVNET.configure?.tx_count)} txs`}.
          </p>
        )}
        {s.txs.length > 0 && (
          <div className="space-y-2 border-t border-white/[0.06] pt-4" data-testid="session-log">
            <Micro>Recorded transactions · {s.txs.length}</Micro>
            <ul className="max-h-72 divide-y divide-white/[0.06] overflow-auto text-xs">
              {s.txs.map((t) => (
                <li key={t.signature + t.at} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                  <span className="text-fg/90">{t.label}</span>
                  <span className="flex items-center gap-3">
                    {t.cu !== undefined && <span className="font-mono text-subtle">{t.cu.toLocaleString()} CU</span>}
                    <Addr s={s} value={t.signature} kind="tx" />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
          </>
        }
      />
  );
}
