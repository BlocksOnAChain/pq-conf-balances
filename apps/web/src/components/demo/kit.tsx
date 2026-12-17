"use client";
/* Building blocks shared by the demo steps (D-028): the step lead, references, actions with an
   inline status, truncated addresses with copy and explorer links, and a collapsible technical
   details panel. */
import { useEffect, useState, type ReactNode } from "react";
import { LockIcon, Mono, short } from "@/components/ui";
import { DESIGN_DOC, DOCS, RESEARCH_PAPER } from "@/components/site";
import { explorerAddress, explorerTx, type DemoSession } from "@/lib/demo/session";
import { fmt } from "@/lib/results";

/** A running action: which one, and the SDK stage it reported last. */
export interface Busy {
  id: string;
  label: string;
  stage?: string;
  done?: number;
  total?: number;
  t0: number;
}
export type Progress = (stage: string, pct: number, info?: { signature?: string; done?: number; total?: number }) => void;
export type RunFn = (id: string, label: string, fn: (p: Progress) => Promise<void>) => Promise<void>;

/* ------------------------------------------------------------------ references */

export type Ref = { label: string; href: string; source: "design" | "paper" | "docs" | "standard" };

/** Links into this site's docs. Every href is checked by the demo test against the built site. */
export const REF = {
  designState: { label: "Design: On-chain state", href: `${DESIGN_DOC}/#on-chain-state`, source: "design" },
  designFlow: { label: "Design: How a transfer flows", href: `${DESIGN_DOC}/#how-a-transfer-flows`, source: "design" },
  designInstructions: { label: "Design: Instructions", href: `${DESIGN_DOC}/#instructions`, source: "design" },
  designCircuits: { label: "Design: Circuits", href: `${DESIGN_DOC}/#circuits`, source: "design" },
  designEncryption: { label: "Design: Encryption", href: `${DESIGN_DOC}/#encryption`, source: "design" },
  designSecurity: { label: "Design: Security properties", href: `${DESIGN_DOC}/#security-properties`, source: "design" },
  paperExposure: { label: "Research paper: 2.2 Quantum exposure", href: `${RESEARCH_PAPER}/#2-2-quantum-exposure-of-each-component`, source: "paper" },
  paperThreat: { label: "Research paper: 3 Threat model", href: `${RESEARCH_PAPER}/#3-threat-model-and-security-goals`, source: "paper" },
  docsThreat: { label: "Docs: Threat model", href: `${DOCS}/concepts/threat-model/`, source: "docs" },
  docsCrypto: { label: "Docs: Cryptography", href: `${DOCS}/concepts/cryptography/`, source: "docs" },
  docsDefence: { label: "Docs: Defence in depth", href: `${DOCS}/concepts/defence-in-depth/`, source: "docs" },
  docsCosts: { label: "Docs: Costs and limits", href: `${DOCS}/concepts/costs-and-limits/`, source: "docs" },
  docsCreateMint: { label: "Guide: Create a mint", href: `${DOCS}/guides/create-mint/`, source: "docs" },
  docsCreateAccount: { label: "Guide: Create an account", href: `${DOCS}/guides/create-account/`, source: "docs" },
  docsDeposit: { label: "Guide: Deposit", href: `${DOCS}/guides/deposit/`, source: "docs" },
  docsTransfer: { label: "Guide: Transfer", href: `${DOCS}/guides/transfer/`, source: "docs" },
  docsApply: { label: "Guide: Apply pending balance", href: `${DOCS}/guides/apply-pending-balance/`, source: "docs" },
  docsAuditor: { label: "Docs: Auditor keys", href: `${DOCS}/overview/auditor-keys/`, source: "docs" },
  docsErrors: { label: "Reference: Errors", href: `${DOCS}/reference/errors/`, source: "docs" },
  docsStatus: { label: "Security: Status", href: `${DOCS}/security/status/`, source: "docs" },
} satisfies Record<string, Ref>;

export function Refs({ items }: { items: Ref[] }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1.5 text-[13px]" data-testid="refs">
      <span className="text-xs font-medium uppercase tracking-[0.12em] text-subtle">References</span>
      {items.map((r) => (
        <a
          key={r.href}
          href={r.href}
          className="text-accent underline decoration-accent/30 underline-offset-[3px] hover:decoration-accent"
          {...(r.source === "standard" ? { target: "_blank", rel: "noreferrer" } : {})}
        >
          {r.label}
          {r.source === "standard" && <span aria-hidden> ↗</span>}
        </a>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ step lead */

/**
 * The key message of a step, shown first. `basis` says whether the step shows this project's
 * proposal or a deployed standard, so readers know what they are looking at.
 */
export function Lead({ children, points, basis, refs }: { children: ReactNode; points?: ReactNode[]; basis: ReactNode; refs: Ref[] }) {
  return (
    <div className="space-y-5">
      <div className="max-w-3xl text-[15px] leading-7 text-fg/90">{children}</div>
      {points && points.length > 0 && (
        <ul className="max-w-3xl space-y-2 text-sm leading-6 text-muted">
          {points.map((p, i) => (
            <li key={i} className="grid grid-cols-[0.875rem_1fr] gap-2">
              <span aria-hidden className="mt-[9px] h-1 w-1 rounded-full bg-accent" />
              <span>{p}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="max-w-3xl text-xs leading-5 text-subtle">
        <span className="font-medium text-muted">Basis.</span> {basis}
      </p>
      <Refs items={refs} />
    </div>
  );
}

/* ------------------------------------------------------------------ addresses */

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="rounded px-1 text-[11px] text-subtle hover:bg-white/[0.06] hover:text-fg"
      aria-label={`${label} ${value}`}
      onClick={() => {
        navigator.clipboard?.writeText(value).then(
          () => {
            setOk(true);
            setTimeout(() => setOk(false), 1200);
          },
          () => undefined,
        );
      }}
    >
      {ok ? "Copied" : label}
    </button>
  );
}

/** A truncated address or signature with copy and (where the cluster allows) an explorer link. */
export function Addr({ s, value, kind = "address", explorer = true }: { s: DemoSession; value: string | undefined | null; kind?: "address" | "tx"; explorer?: boolean }) {
  if (!value) return <span className="font-mono text-[12px] text-subtle">-</span>;
  const href = kind === "tx" ? explorerTx(value, s.cfg.rpcUrl) : explorerAddress(value, s.cfg.rpcUrl);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      <code className="font-mono text-[12px] text-fg/90" title={value}>
        {short(value, 6)}
      </code>
      <CopyButton value={value} />
      {explorer && (
        <a className="text-[11px] text-accent underline decoration-accent/30 underline-offset-2 hover:decoration-accent" href={href} target="_blank" rel="noreferrer">
          Explorer<span aria-hidden> ↗</span>
        </a>
      )}
    </span>
  );
}

/** Key-value rows for technical details. */
export function KV({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 text-sm sm:grid-cols-[11rem_minmax(0,1fr)]">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-xs text-subtle sm:pt-0.5">{k}</dt>
          <dd className="min-w-0 text-muted">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Collapsible technical details: addresses, hashes, sizes, compute units. */
export function Details({ children, title = "Technical details", testid }: { children: ReactNode; title?: string; testid?: string }) {
  return (
    <details className="group rounded-lg border border-white/[0.08] bg-ink/40" data-testid={testid}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-[13px] font-medium text-muted hover:text-fg">
        <span>{title}</span>
        <span aria-hidden className="text-subtle transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <div className="space-y-4 border-t border-white/[0.08] px-4 py-4">{children}</div>
    </details>
  );
}

/* ------------------------------------------------------------------ actions */

const STAGE_TEXT: Record<string, string> = {
  prepare: "Preparing",
  prove: "Proving in a Web Worker",
  attest: "Requesting attestation (off-chain, demo only)",
  upload: "Uploading proof",
  submit: "Submitting instruction",
  done: "Confirming",
};

/** Proof-carrying actions report these stages (SDK onProgress). */
export const PROOF_STAGES = ["prove", "attest", "upload", "submit"] as const;

/** Inline status for the running action: a stage line, not a page-level bar. */
export function RunStatus({ busy }: { busy: Busy }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), 500);
    return () => clearInterval(id);
  }, []);
  const secs = Math.max(0, (now - busy.t0) / 1000);
  return (
    <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted" data-testid="busy">
      <span className="spinner" aria-hidden />
      <span className="text-fg">{busy.stage ? STAGE_TEXT[busy.stage] ?? busy.label : busy.label}</span>
      {busy.stage === "upload" && busy.total ? (
        <span className="font-mono text-xs">
          {busy.done}/{busy.total} transactions
        </span>
      ) : null}
      <span className="font-mono text-xs text-subtle">{fmt(secs, 0)} s</span>
    </div>
  );
}

/** The stages of a proof-carrying action, with the current one marked. */
export function Stages({ busy, complete }: { busy?: Busy | null; complete?: boolean }) {
  const at = complete ? PROOF_STAGES.length : busy?.stage ? PROOF_STAGES.indexOf(busy.stage as (typeof PROOF_STAGES)[number]) : -1;
  const label: Record<string, string> = { prove: "Prove (Web Worker)", attest: "Attest (off-chain, demo only)", upload: "Upload proof", submit: "Submit" };
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" aria-label="Stages">
      {PROOF_STAGES.map((k, i) => {
        const st = at > i ? "done" : at === i ? "active" : "todo";
        return (
          <li key={k} className="flex items-center gap-2">
            <span className={st === "done" ? "text-ok" : st === "active" ? "text-fg" : "text-subtle"}>
              {st === "done" ? "✓ " : ""}
              {label[k]}
              {k === "upload" && st === "active" && busy?.total ? ` ${busy.done}/${busy.total}` : ""}
            </span>
            {i < PROOF_STAGES.length - 1 && (
              <span aria-hidden className="text-subtle">
                ›
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** "rerun": completed, and may be run again (attacks after the first pass). */
export type ActionState = "done" | "next" | "locked" | "running" | "rerun";

/**
 * One action inside a step. Only the next valid action has an enabled button; locked actions say
 * what must happen first; done actions show their recorded outcome instead of a button.
 */
export function Action({
  n,
  title,
  state,
  reason,
  description,
  control,
  outcome,
  error,
  busy,
  testid,
}: {
  n: number;
  title: ReactNode;
  state: ActionState;
  reason?: string | null;
  description?: ReactNode;
  control?: ReactNode;
  outcome?: ReactNode;
  error?: string | null;
  busy?: Busy | null;
  testid?: string;
}) {
  const marker =
    state === "done" || state === "rerun" ? (
      <span className="grid h-6 w-6 place-items-center rounded-full bg-ok/15 text-xs text-ok" aria-label="Done">
        ✓
      </span>
    ) : state === "locked" ? (
      <span className="grid h-6 w-6 place-items-center rounded-full border border-white/12 text-subtle" aria-label="Locked">
        <LockIcon className="h-3 w-3" />
      </span>
    ) : (
      <span className={`grid h-6 w-6 place-items-center rounded-full font-mono text-[11px] font-semibold ${state === "running" || state === "next" ? "bg-accent-strong text-white" : "border border-white/15 text-subtle"}`}>{n}</span>
    );
  return (
    <section
      data-testid={testid}
      data-state={state}
      className={`grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-4 border-l-2 py-5 pl-4 pr-1 sm:pl-5 ${state === "next" || state === "running" ? "border-accent" : state === "done" || state === "rerun" ? "border-ok/40" : "border-white/[0.08]"}`}
    >
      <div className="pt-px">{marker}</div>
      <div className="min-w-0 space-y-3">
        <div>
          <h3 className={`text-[15px] font-semibold leading-6 ${state === "locked" ? "text-muted" : "text-fg"}`}>{title}</h3>
          {description && <div className="mt-1 max-w-3xl text-sm leading-6 text-muted">{description}</div>}
        </div>
        {state === "locked" && reason && (
          <p className="flex items-center gap-1.5 text-xs text-subtle">
            <LockIcon className="h-3 w-3" /> {reason}
          </p>
        )}
        {state !== "done" && control}
        {state === "running" && busy && <RunStatus busy={busy} />}
        {error && (
          <div role="alert" className="rounded-md border border-bad/40 bg-bad/[0.08] px-3 py-2 text-sm text-bad" data-testid="error">
            {error}
          </div>
        )}
        {outcome}
      </div>
    </section>
  );
}

/** A compact row of measured values for an outcome. */
export function Metrics({ items }: { items: { label: string; value: ReactNode; sub?: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
      {items.map((m) => (
        <div key={m.label} className="min-w-0">
          <dt className="text-[11px] font-medium uppercase tracking-[0.1em] text-subtle">{m.label}</dt>
          <dd className="mt-1 font-mono text-[15px] text-fg">{m.value}</dd>
          {m.sub && <dd className="mt-0.5 text-[11px] leading-4 text-subtle">{m.sub}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** Proof-carrying write results, as recorded (JSON-safe). */
export interface WriteOutcome {
  signature: string;
  signatures?: string[];
  txCount: number;
  computeUnits: number;
  proofBytes?: number;
  proveMs?: number;
  txBytes?: number;
}

export const toOutcome = (r: { signature: string; signatures?: readonly string[]; txCount: number; computeUnits: number; proofBytes?: number; proveMs?: number; txBytes?: number }): WriteOutcome => ({
  signature: r.signature,
  signatures: r.signatures ? [...r.signatures] : undefined,
  txCount: r.txCount,
  computeUnits: r.computeUnits,
  proofBytes: r.proofBytes,
  proveMs: r.proveMs,
  txBytes: r.txBytes,
});

export function WriteMetrics({ r, s }: { r: WriteOutcome; s: DemoSession }) {
  return (
    <div className="space-y-3">
      <Metrics
        items={[
          ...(r.proofBytes ? [{ label: "Proof", value: `${fmt(r.proofBytes)} B` }] : []),
          { label: "Transactions", value: fmt(r.txCount), sub: r.txBytes ? `${fmt(r.txBytes)} bytes in total` : undefined },
          { label: "Compute units", value: fmt(r.computeUnits), sub: "final instruction, from transaction metadata" },
          ...(r.proveMs ? [{ label: "Prove time", value: `${fmt(r.proveMs)} ms`, sub: "this browser, Web Worker" }] : []),
        ]}
      />
      <p className="text-xs text-subtle">
        Final transaction <Addr s={s} value={r.signature} kind="tx" />
      </p>
    </div>
  );
}

export function Hex({ children }: { children: string }) {
  return <Mono className="block max-h-28 overflow-auto text-[11px] leading-5 text-muted">{children}</Mono>;
}
