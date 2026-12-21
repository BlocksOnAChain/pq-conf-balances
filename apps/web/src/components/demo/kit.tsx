"use client";
/* Building blocks shared by the demo steps (D-028, layout D-029, trimmed D-030): the step card
   (key message, actions as a numbered checklist, exhibit, one technical disclosure holding raw
   values, basis and sources, then navigation last), actions with an inline status, truncated
   addresses with copy and explorer links, and stat tiles for measured values. */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { LockIcon, Mono, short } from "@/components/ui";
import { DESIGN_DOC, DOCS, RESEARCH_PAPER } from "@/components/site";
import { explorerAddress, explorerTx, type DemoSession } from "@/lib/demo/session";
import { fmt } from "@/lib/results";

/** A running action: which one, and the SDK stage it reported last. */
export interface Busy {
  id: string;
  label: string;
  /** Overrides the label while a multi-part action runs (e.g. "Run all five"). */
  sub?: string;
  stage?: string;
  done?: number;
  total?: number;
  t0: number;
}
export type Progress = (stage: string, pct: number, info?: { signature?: string; done?: number; total?: number; label?: string }) => void;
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
  docsWithdraw: { label: "Guide: Withdraw", href: `${DOCS}/guides/withdraw/`, source: "docs" },
  docsOneClick: { label: "SDK: One-click operations", href: `${DOCS}/reference/sdk/#one-click-operations`, source: "docs" },
  docsDisclosure: { label: "SDK: Disclosure", href: `${DOCS}/reference/sdk/#disclosure`, source: "docs" },
  docsLimitations: { label: "Security: Known limitations", href: `${DOCS}/security/known-limitations/`, source: "docs" },
  docsIntegration: { label: "Integration guide", href: `${DOCS}/integrate/integration-guide/`, source: "docs" },
} satisfies Record<string, Ref>;

export function Refs({ items }: { items: Ref[] }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px]" data-testid="refs">
      <span className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-subtle">Sources</span>
      {items.map((r) => (
        <a
          key={r.href}
          href={r.href}
          className="text-muted underline decoration-white/20 underline-offset-[3px] hover:text-fg hover:decoration-accent"
          {...(r.source === "standard" ? { target: "_blank", rel: "noreferrer" } : {})}
        >
          {r.label}
          {r.source === "standard" && <span aria-hidden> ↗</span>}
        </a>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ step layout */

/** Pieces the page owns and every step shows: heading, notices, navigation and the state panel. */
export interface StepChrome {
  head: ReactNode;
  banners: ReactNode;
  nav: ReactNode;
  aside: ReactNode;
}
export const StepChromeContext = createContext<StepChrome>({ head: null, banners: null, nav: null, aside: null });

/** Small uppercase monospace label. */
export function Micro({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-subtle ${className}`}>{children}</div>;
}

/**
 * One step (D-030): a single card, top to bottom: heading, key message, points, the step's actions
 * as a numbered checklist, the exhibit, one "Technical details" disclosure (raw values, basis and
 * sources) and, last, Back and Continue. The session state panel sits beside it on large screens.
 */
export function Step({
  lead,
  points,
  basis,
  refs,
  actions,
  exhibit,
  details,
  meta,
  testid,
}: {
  lead: ReactNode;
  points?: ReactNode[];
  basis: ReactNode;
  refs: Ref[];
  actions?: ReactNode;
  exhibit?: ReactNode;
  /** Step-specific raw values for the technical disclosure. */
  details?: ReactNode;
  /** Count shown on the disclosure's summary, only when there is something to count. */
  meta?: ReactNode;
  /** data-testid of the technical disclosure. */
  testid?: string;
}) {
  const c = useContext(StepChromeContext);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <article id="step-card" className="min-w-0 scroll-mt-24 rounded-2xl border border-white/[0.08] bg-surface lg:col-start-1 lg:row-start-1">
        <div className="space-y-6 p-5 sm:p-8">
          {c.head}
          {c.banners}
          <div className="max-w-[44rem] text-base leading-7 text-fg/90">{lead}</div>
          {points && points.length > 0 && (
            <ul className="max-w-[44rem] space-y-2 text-[14.5px] leading-6 text-muted">
              {points.map((p, i) => (
                <li key={i} className="grid grid-cols-[0.875rem_1fr] gap-2">
                  <span aria-hidden className="mt-[10px] h-1 w-1 rounded-full bg-white/40" />
                  <span>{p}</span>
                </li>
              ))}
            </ul>
          )}
          {actions && <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-ink/40">{actions}</div>}
          {exhibit && <div className="min-w-0 space-y-6">{exhibit}</div>}
          <Details testid={testid} meta={meta}>
            {details}
            <div className={`space-y-2 ${details ? "border-t border-white/[0.06] pt-4" : ""}`}>
              <p className="text-[12.5px] leading-5 text-subtle">
                <span className="mr-1.5 font-mono text-[10.5px] uppercase tracking-[0.14em]">Basis</span>
                {basis}
              </p>
              <Refs items={refs} />
            </div>
          </Details>
          {c.nav}
        </div>
      </article>
      {c.aside && <aside className="order-last min-w-0 lg:order-none lg:sticky lg:top-24 lg:col-start-2 lg:row-start-1 lg:self-start">{c.aside}</aside>}
    </div>
  );
}

/** A titled exhibit panel inside the step card. */
export function Panel({ title, aside, children, className = "", testid }: { title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string; testid?: string }) {
  return (
    <section className={`overflow-hidden rounded-xl border border-white/[0.08] bg-ink/30 ${className}`} data-testid={testid}>
      {(title || aside) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-5 py-3.5">
          {title && <h2 className="text-sm font-semibold text-fg">{title}</h2>}
          {aside}
        </div>
      )}
      {children}
    </section>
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

/** The step's one technical disclosure: raw values, transaction lists, basis and sources. */
export function Details({ children, title = "Technical details", meta, testid }: { children: ReactNode; title?: string; meta?: ReactNode; testid?: string }) {
  return (
    <details className="group rounded-xl border border-white/[0.08] bg-ink/30" data-testid={testid}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3.5 hover:bg-white/[0.02] sm:px-5">
        <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-sm font-semibold text-fg">{title}</span>
          {meta && <span className="font-mono text-[11px] text-subtle">{meta}</span>}
        </span>
        <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/10 text-sm text-muted transition-transform group-open:rotate-45">
          +
        </span>
      </summary>
      <div className="space-y-4 border-t border-white/[0.06] px-4 py-5 sm:px-5">{children}</div>
    </details>
  );
}

/* ------------------------------------------------------------------ actions */

const STAGE_TEXT: Record<string, string> = {
  prepare: "Preparing",
  prove: "Proving in a Web Worker",
  upload: "Uploading and verifying on-chain",
  submit: "Submitting instruction",
  done: "Confirming",
};

/** Proof-carrying actions report these stages (SDK onProgress). */
export const PROOF_STAGES = ["prove", "upload", "submit"] as const;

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
      <span className="text-fg">{busy.sub ?? (busy.stage ? STAGE_TEXT[busy.stage] ?? busy.label : busy.label)}</span>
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
  const label: Record<string, string> = { prove: "Prove (Web Worker)", upload: "Upload + verify on-chain", submit: "Submit" };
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
      <span className="grid h-6 w-6 place-items-center rounded-full bg-ok/15 text-xs text-ok" role="img" aria-label="Done">
        ✓
      </span>
    ) : state === "locked" ? (
      <span className="grid h-6 w-6 place-items-center rounded-full border border-white/12 text-subtle" role="img" aria-label="Locked">
        <LockIcon className="h-3 w-3" />
      </span>
    ) : (
      <span className={`grid h-6 w-6 place-items-center rounded-full font-mono text-[11px] font-semibold ${state === "running" || state === "next" ? "bg-accent-strong text-white" : "border border-white/15 text-subtle"}`}>{n}</span>
    );
  return (
    <section data-testid={testid} data-state={state} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3.5 px-4 py-4 sm:px-5">
      <div className="pt-px">{marker}</div>
      <div className="min-w-0 space-y-3">
        <div>
          <h2 className={`text-[15px] font-semibold leading-6 ${state === "locked" ? "text-muted" : "text-fg"}`}>{title}</h2>
          {description && <div className={`mt-1 text-sm leading-6 ${state === "done" ? "text-subtle" : "text-muted"}`}>{description}</div>}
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

/** Stat tiles: a micro-label, a large numeral and an optional caption. */
export function Metrics({ items, cols = 4 }: { items: { label: string; value: ReactNode; sub?: ReactNode }[]; cols?: 2 | 3 | 4 }) {
  const grid = cols === 4 ? "sm:grid-cols-4" : cols === 3 ? "sm:grid-cols-3" : "";
  return (
    <dl className={`grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.06] ${grid}`}>
      {items.map((m) => (
        <div key={m.label} className="min-w-0 bg-ink/80 px-4 py-3.5">
          <dt className="font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-subtle">{m.label}</dt>
          <dd className="mt-1.5 font-mono text-xl leading-7 text-fg sm:text-2xl">{m.value}</dd>
          {m.sub && <dd className="mt-1 text-[11px] leading-4 text-subtle">{m.sub}</dd>}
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
          ...(r.proofBytes ? [{ label: "Proof", value: fmt(r.proofBytes), sub: "bytes" }] : []),
          { label: "Transactions", value: fmt(r.txCount), sub: r.txBytes ? `${fmt(r.txBytes)} bytes in total` : undefined },
          { label: "Compute units", value: fmt(r.computeUnits), sub: "final instruction, from transaction metadata" },
          ...(r.proveMs ? [{ label: "Prove time", value: fmt(r.proveMs), sub: "ms, this browser, Web Worker" }] : []),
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
