"use client";
/* Showcase pieces (D-051): the "With a real wallet: N approval(s)" label, the one-click card
   (budget, transactions, refund, from the SDK's OneClickReport) and collapsed deep dives. Every
   number shown here comes from a live SDK result recorded by the step. */
import type { ReactNode } from "react";
import { Addr, KV, Metrics } from "@/components/demo/kit";
import type { Approvals, DemoSession, OneClickOutcome } from "@/lib/demo/session";
import { fmt } from "@/lib/results";

const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
const sol = (lamports: string | number | bigint) => `${fmt(Number(lamports))} lamports`;

/**
 * How many approvals a real wallet would show for this action. `requests` is the number of signing
 * requests the SDK made to Alice's wallet: from the one-click report (`walletRequests`) or counted
 * on her owner signer for actions that are not one-click.
 */
export function ApprovalsLabel({ a, testid, note }: { a: Approvals; testid: string; note?: ReactNode }) {
  return (
    <div className="space-y-1" data-testid={testid}>
      <span className="inline-flex flex-wrap items-center gap-x-2 rounded-md border border-accent/30 bg-accent/[0.06] px-2.5 py-1 text-[13px] text-fg">
        <span>
          With a real wallet: <b className="font-semibold">{plural(a.requests, "approval")}</b>
        </span>
        <span className="text-xs text-muted">({plural(a.transactions, "transaction")} signed)</span>
      </span>
      {note && <p className="text-xs leading-5 text-subtle">{note}</p>}
    </div>
  );
}

/** Note for ConfigureAccount and Deposit, which the SDK does not run as one-click (D-048 "Not covered"). */
export function notOneClickNote(a: Approvals, ownerTxs: number): ReactNode {
  return (
    <>
      Not one-click in the SDK yet (D-048). It sends {plural(ownerTxs, "transaction")} that the owner signs
      {a.requests > ownerTxs
        ? "; on v1 transactions the SDK asks the owner to sign each one twice, once to simulate it and once with a compute limit sized from that simulation (sdk/src/tx.ts Sender.send)"
        : ""}
      . The demo wallet signs these without asking.
    </>
  );
}

/** What one one-click operation did, from the SDK's OneClickReport. */
export function OneClickCard({ r, s, testid }: { r: OneClickOutcome; s: DemoSession; testid: string }) {
  const b = r.budget;
  return (
    <div className="space-y-3 rounded-lg border border-white/[0.08] bg-ink/40 p-4" data-testid={testid}>
      <Metrics
        items={[
          { label: "Wallet approvals", value: fmt(r.walletRequests), sub: `${plural(r.walletTransactions, "transaction")} in ${r.walletRequests === 1 ? "that request" : "those requests"}` },
          { label: "Session-key txs", value: fmt(r.sessionTransactions), sub: "signed and paid by a one-operation key" },
          { label: "Budget", value: fmt(Number(r.funded)), sub: "lamports sent to the session key" },
          { label: "Session key after", value: fmt(Number(r.finalSessionLamports)), sub: "lamports (everything returned)" },
        ]}
      />
      <KV
        rows={[
          ["Budget formula", `${fmt(Number(b.lamportsPerSignature))} × (${fmt(Number(b.plannedSignatures))} planned + ${fmt(Number(b.cleanupSignatures))} cleanup + 1 sweep + ${fmt(Number(b.marginSignatures))} margin) + ${sol(String(b.peakRent))} rent + ${sol(String(b.rentFloor))} rent-exempt floor = ${sol(String(b.total))}`],
          ["Rent returned", `${sol(r.rentReturned)}: the verify session and channel buffer record Alice's wallet as refund address (D-050)`],
          ["Swept back", `${sol(r.refunded)} by the session key's last transaction`],
          ["Fees spent", `${sol(r.spent)} by the session key, plus ${sol(r.walletFees)} for the wallet's own transactions`],
          ["Session key", <Addr key="k" s={s} value={r.sessionKey} />],
          ["Funding", <Addr key="f" s={s} value={r.fundingSignature} kind="tx" />],
          ...(r.openChannelSignature ? [["OpenChannel", <Addr key="o" s={s} value={r.openChannelSignature} kind="tx" />] as [ReactNode, ReactNode]] : []),
          ["Sweep", <Addr key="w" s={s} value={r.sweepSignature} kind="tx" />],
        ]}
      />
    </div>
  );
}

/** A collapsed deep dive (closed by default, D-051). */
export function DeepDive({ title, testid, children }: { title: ReactNode; testid: string; children: ReactNode }) {
  return (
    <details className="group rounded-xl border border-white/[0.08] bg-ink/20" data-testid={testid}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-white/[0.02] sm:px-5">
        <span className="flex items-baseline gap-2">
          <span className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-subtle">Deep dive</span>
          <span className="font-semibold text-fg">{title}</span>
        </span>
        <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/10 text-sm text-muted transition-transform group-open:rotate-45">
          +
        </span>
      </summary>
      <div className="space-y-3 border-t border-white/[0.06] px-4 py-4 text-sm leading-6 text-muted sm:px-5">{children}</div>
    </details>
  );
}
