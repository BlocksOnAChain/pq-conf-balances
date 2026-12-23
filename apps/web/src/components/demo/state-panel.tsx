"use client";
/* Session state panel beside each step (D-029, D-030). Read only: it shows outcomes the steps
   already recorded (UI state in localStorage, D-028), from up to four viewpoints, and only what
   exists now. It fetches nothing and sends nothing. */
import { useState, type ReactNode } from "react";
import { ATTACKS } from "@pqcb/sdk";
import { Micro } from "@/components/demo/kit";
import { type DemoSession } from "@/lib/demo/session";
import { CLUSTER_SHORT } from "@/lib/cluster";
import { fmt, fmtAmount } from "@/lib/results";

type View = "public" | "alice" | "bob" | "auditor";
const VIEWS: { k: View; label: string }[] = [
  { k: "public", label: "Public chain" },
  { k: "alice", label: "Alice" },
  { k: "bob", label: "Bob" },
  { k: "auditor", label: "Auditor" },
];

interface Transfer {
  amount: string;
  cm?: string;
  proofBytes?: number;
  txCount: number;
  computeUnits: number;
}
interface Views {
  fields: [string, string][];
  recipient: string;
  auditor: { amount: string | null; ok: boolean; vault: string; rebuilt: string };
}
interface ApplyBob {
  before: string;
  after: string;
  credited: string;
}

function Row({ k, v, sub }: { k: string; v: ReactNode; sub?: ReactNode }) {
  return (
    <div className="py-3">
      <Micro>{k}</Micro>
      <div className="mt-1 font-mono text-[22px] leading-8 text-fg">{v}</div>
      {sub && <div className="mt-0.5 text-[11.5px] leading-4 text-subtle">{sub}</div>}
    </div>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="rounded-lg border border-dashed border-white/[0.1] px-3 py-4 text-center text-[13px] leading-5 text-subtle">{children}</p>;

export function StatePanel({ s, step }: { s: DemoSession; step: number }) {
  const [picked, setPicked] = useState<View>(step === 5 ? "bob" : "public");
  const t = s.outcome<Transfer>("transfer");
  const v = s.outcome<Views>("views");
  const b = s.outcome<ApplyBob>("applyBob2") ?? s.outcome<ApplyBob>("applyBob");
  // Alice's wallet approvals so far (each recorded by its step from the SDK's counts, D-051).
  const approvals = ["configure", "deposit", "applyAlice", "transfer", "sendAgain", "abandon", "recover", "withdraw"]
    .map((k) => s.outcome<{ approvals?: { requests: number } }>(k)?.approvals?.requests ?? 0)
    .concat(s.outcome<{ late?: { approvals?: { requests: number } } }>("applyBob")?.late?.approvals?.requests ?? 0)
    .reduce((t, n) => t + n, 0);
  const deposited = s.done("deposit");
  const ran = ATTACKS.filter((a) => s.done(`attack:${a}`)).length;
  const rejected = ATTACKS.filter((a) => s.outcome<{ rejected: boolean }>(`attack:${a}`)?.rejected).length;
  const bytes = (hex: string) => fmt(hex.length / 2);

  // D-030: only what exists now. A viewpoint, row or tile appears once it has a value.
  const has: Record<View, boolean> = { public: deposited || !!t, alice: deposited, bob: !!(v || b), auditor: !!v };
  const views = VIEWS.filter((x) => has[x.k]);
  const view = has[picked] ? picked : views[0]?.k;
  const tiles = [
    { k: "Proof", v: t?.proofBytes ? fmt(t.proofBytes) : null, u: "bytes, transfer" },
    { k: "Transactions", v: t ? fmt(t.txCount) : null, u: "for the transfer" },
    { k: "Compute units", v: t ? fmt(t.computeUnits) : null, u: "final instruction" },
    { k: "Attacks rejected", v: ran ? `${rejected} / ${ATTACKS.length}` : null, u: "in this session" },
    { k: "Wallet approvals", v: approvals ? fmt(approvals) : null, u: "Alice" },
  ].filter((m) => m.v !== null);

  let body: ReactNode = null;
  if (view === "public") {
    body = t ? (
      <>
        <Row k="Transfer amount" v={<span className="text-fg/55">hidden</span>} sub="Only commitments and ciphertexts are published" />
        {v ? (
          <ul className="space-y-1 py-3 text-[12px]">
            {v.fields.map(([k, hex]) => (
              <li key={k} className="flex justify-between gap-3">
                <span className="text-muted">{k}</span>
                <span className="font-mono text-subtle">{bytes(hex)} B</span>
              </li>
            ))}
          </ul>
        ) : (
          t.cm && <Row k="Note commitment cm" v={`${bytes(t.cm)} B`} />
        )}
      </>
    ) : (
      <Row k="Alice's deposit" v="1,000,000" sub="Deposits are public; transfers are not" />
    );
  } else if (view === "alice") {
    body = (
      <>
        <Row k="Deposited" v="1,000,000" sub="Base units of the test token, public" />
        {t && <Row k="Sent to Bob" v={fmt(Number(t.amount))} sub="On-chain only a commitment" />}
      </>
    );
  } else if (view === "bob") {
    body = (
      <>
        {v && <Row k="Received" v={fmtAmount(v.recipient)} sub="Opened locally, checked against cm" />}
        {b && <Row k="Balance" v={fmt(Number(b.after))} sub={`${fmt(Number(b.before))} before apply, +${fmt(Number(b.credited))} credited`} />}
      </>
    );
  } else if (view === "auditor" && v) {
    body = (
      <>
        <Row k="Transfer amount" v={fmtAmount(v.auditor.amount)} sub="Decrypted with 2-of-3 demo key shares" />
        <div className={`my-3 rounded-md px-2.5 py-1.5 text-xs ${v.auditor.ok ? "bg-ok/10 text-ok" : "bg-bad/10 text-bad"}`}>
          {v.auditor.ok ? "✓" : "✗"} Supply check: vault {fmt(Number(v.auditor.vault))} = rebuilt {fmt(Number(v.auditor.rebuilt))}
        </div>
      </>
    );
  }

  return (
    <section className="rounded-2xl border border-white/[0.08] bg-surface" aria-labelledby="state-h">
      <div className="flex items-baseline justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
        <h2 id="state-h" className="text-sm font-semibold text-fg">
          Session state
        </h2>
        <span className="font-mono text-[11px] text-subtle">{CLUSTER_SHORT}</span>
      </div>
      {views.length === 0 && tiles.length === 0 ? (
        <div className="p-5">
          <Empty>No state yet.</Empty>
        </div>
      ) : (
        <>
          {views.length > 0 && (
            <div className="px-5 pt-4">
              <Micro>Seen by</Micro>
              <div role="radiogroup" aria-label="Viewpoint" className="mt-2 flex flex-wrap gap-1.5">
                {views.map((x) => (
                  <button
                    key={x.k}
                    role="radio"
                    aria-checked={view === x.k}
                    onClick={() => setPicked(x.k)}
                    className={`rounded-full border px-3 py-1 text-xs transition-colors ${view === x.k ? "border-white/80 bg-white text-ink" : "border-white/[0.12] text-muted hover:border-white/25 hover:text-fg"}`}
                  >
                    {x.label}
                  </button>
                ))}
              </div>
              <div className="mt-2 divide-y divide-white/[0.06]">{body}</div>
            </div>
          )}
          {tiles.length > 0 && (
            <dl className={`grid grid-cols-2 gap-px bg-white/[0.06] ${views.length > 0 ? "mt-3 border-t border-white/[0.06]" : ""} rounded-b-2xl overflow-hidden`}>
              {tiles.map((m) => (
                <div key={m.k} className="bg-surface px-5 py-3.5 odd:last:col-span-2">
                  <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-subtle">{m.k}</dt>
                  <dd className="mt-1 font-mono text-lg text-fg">{m.v}</dd>
                  <dd className="text-[11px] text-subtle">{m.u}</dd>
                </div>
              ))}
            </dl>
          )}
          {views.length > 0 && tiles.length === 0 && <div className="h-3" />}
        </>
      )}
    </section>
  );
}
