"use client";
/* Session state panel beside each step (D-029). Read only: it shows outcomes the steps already
   recorded (UI state in localStorage, D-028), from four viewpoints. It fetches nothing and sends
   nothing. */
import { useState, type ReactNode } from "react";
import { ATTACKS } from "@pqcb/sdk";
import { Micro } from "@/components/demo/kit";
import { type DemoSession } from "@/lib/demo/session";
import { CLUSTER_SHORT } from "@/lib/cluster";
import { fmt } from "@/lib/results";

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
  const [view, setView] = useState<View>(step === 6 ? "bob" : "public");
  const t = s.outcome<Transfer>("transfer");
  const v = s.outcome<Views>("views");
  const b = s.outcome<ApplyBob>("applyBob");
  const deposited = s.done("deposit");
  const rejected = ATTACKS.filter((a) => s.outcome<{ rejected: boolean }>(`attack:${a}`)?.rejected).length;
  const bytes = (hex: string) => fmt(hex.length / 2);

  let body: ReactNode;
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
          t.cm && <Row k="Note commitment cm" v={`${bytes(t.cm)} B`} sub="Field sizes appear after Three views" />
        )}
      </>
    ) : deposited ? (
      <Row k="Alice's deposit" v="1,000,000" sub="Deposits are public; transfers are not" />
    ) : (
      <Empty>No transfer yet. The public view fills in from Account setup onward.</Empty>
    );
  } else if (view === "alice") {
    body = deposited ? (
      <>
        <Row k="Deposited" v="1,000,000" sub="Base units of the test token, public" />
        {t ? <Row k="Sent to Bob" v={fmt(Number(t.amount))} sub="Her own input; on-chain only a commitment" /> : <Empty>Available after Private transfer.</Empty>}
      </>
    ) : (
      <Empty>Available after Account setup.</Empty>
    );
  } else if (view === "bob") {
    body =
      v || b ? (
        <>
          {v && <Row k="Received" v={v.recipient} sub="Opened locally from the logged payload, checked against cm" />}
          {b ? <Row k="Balance" v={fmt(Number(b.after))} sub={`${fmt(Number(b.before))} before apply, +${fmt(Number(b.credited))} credited`} /> : <Empty>Balance available after Apply pending balance.</Empty>}
        </>
      ) : (
        <Empty>Available after Three views.</Empty>
      );
  } else {
    body = v ? (
      <>
        <Row k="Transfer amount" v={v.auditor.amount ?? "-"} sub="Decrypted with 2-of-3 demo key shares" />
        <div className={`my-3 rounded-md px-2.5 py-1.5 text-xs ${v.auditor.ok ? "bg-ok/10 text-ok" : "bg-bad/10 text-bad"}`}>
          {v.auditor.ok ? "✓" : "✗"} Supply check: vault {fmt(Number(v.auditor.vault))} = rebuilt {fmt(Number(v.auditor.rebuilt))}
        </div>
      </>
    ) : (
      <Empty>Available after Three views.</Empty>
    );
  }

  return (
    <section className="rounded-2xl border border-white/[0.08] bg-surface" aria-labelledby="state-h">
      <div className="border-b border-white/[0.06] px-5 py-4">
        <h2 id="state-h" className="text-sm font-semibold text-fg">
          Session state
        </h2>
        <p className="mt-0.5 text-[12px] text-subtle">Recorded after each step · {CLUSTER_SHORT}</p>
      </div>
      <div className="px-5 pt-4">
        <Micro>Seen by</Micro>
        <div role="radiogroup" aria-label="Viewpoint" className="mt-2 flex flex-wrap gap-1.5">
          {VIEWS.map((x) => (
            <button
              key={x.k}
              role="radio"
              aria-checked={view === x.k}
              onClick={() => setView(x.k)}
              className={`rounded-full border px-3 py-1 text-xs transition-colors ${view === x.k ? "border-white/80 bg-white text-ink" : "border-white/[0.12] text-muted hover:border-white/25 hover:text-fg"}`}
            >
              {x.label}
            </button>
          ))}
        </div>
        <div className="mt-2 divide-y divide-white/[0.06]">{body}</div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-px border-t border-white/[0.06] bg-white/[0.06]">
        {[
          { k: "Proof", v: t?.proofBytes ? fmt(t.proofBytes) : null, u: "bytes, transfer" },
          { k: "Transactions", v: t ? fmt(t.txCount) : null, u: "for the transfer" },
          { k: "Compute units", v: t ? fmt(t.computeUnits) : null, u: "final instruction" },
          { k: "Attacks rejected", v: `${rejected} / ${ATTACKS.length}`, u: "in this session" },
        ].map((m) => (
          <div key={m.k} className="bg-surface px-5 py-3.5">
            <dt className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-subtle">{m.k}</dt>
            <dd className={`mt-1 font-mono text-lg ${m.v ? "text-fg" : "text-subtle"}`}>{m.v ?? "pending"}</dd>
            <dd className="text-[11px] text-subtle">{m.u}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
