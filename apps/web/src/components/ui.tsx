"use client";
import { useEffect, useState, type ReactNode } from "react";
import { CLUSTER_SHORT } from "@/lib/cluster";

export function Card({ children, className = "", title, aside }: { children: ReactNode; className?: string; title?: ReactNode; aside?: ReactNode }) {
  return (
    <section className={`rounded-xl border border-white/[0.08] bg-surface p-5 sm:p-6 ${className}`}>
      {(title || aside) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {title && <h3 className="text-[15px] font-semibold text-fg">{title}</h3>}
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

export type LabelKind = "onchain" | "measured" | "sample" | "simulation" | "projection" | "fallback";

/**
 * Status labels (D-028): where data comes from. "Devnet"/"Localnet" for this build's cluster,
 * "Measured" for bench/results.json, "Simulation" and "Projection" for what is not measured.
 */
export function Label({ kind, text }: { kind: LabelKind; text?: string }) {
  // D-029: neutral chips; the status colour is carried by the dot only, so a step shows one accent.
  const dot: Record<LabelKind, string> = {
    onchain: "bg-ok",
    measured: "bg-ok",
    sample: "bg-accent",
    simulation: "bg-warn",
    projection: "bg-warn",
    fallback: "bg-warn",
  };
  const def: Record<LabelKind, string> = { onchain: CLUSTER_SHORT, measured: "Measured", sample: "Recorded sample", simulation: "Simulation", projection: "Projection", fallback: "Fallback" };
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-white/[0.12] bg-white/[0.03] px-2 py-0.5 text-[11px] font-medium leading-4 text-fg/85">
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${dot[kind]}`} />
      {text ?? def[kind]}
    </span>
  );
}

export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <code className={`break-all font-mono text-[12px] text-fg/85 ${className}`}>{children}</code>;
}

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "done";

export function Button({
  children,
  onClick,
  disabled,
  variant = "primary",
  testid,
  title,
  arrow,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: ButtonVariant;
  testid?: string;
  title?: string;
  /** Trailing arrow, for the step's primary action. */
  arrow?: boolean;
}) {
  const v = {
    primary: "bg-accent-strong text-white shadow-[0_6px_24px_-10px_rgba(66,99,235,0.9)] hover:brightness-110",
    secondary: "border border-white/15 text-fg hover:border-white/30 hover:bg-white/[0.04]",
    ghost: "text-muted hover:bg-white/[0.05] hover:text-fg",
    danger: "border border-bad/50 text-bad hover:bg-bad/10",
    done: "border border-ok/30 text-ok hover:bg-ok/[0.06]",
  }[variant];
  return (
    <button
      data-testid={testid}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`inline-flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:border disabled:border-white/10 disabled:bg-white/[0.03] disabled:text-subtle disabled:shadow-none disabled:brightness-100 ${v}`}
    >
      {children}
      {arrow && <span aria-hidden>→</span>}
    </button>
  );
}

/** A hash that "scrambles" into place; static when prefers-reduced-motion is set. */
export function Scramble({ text, className = "" }: { text: string; className?: string }) {
  const [shown, setShown] = useState(text);
  useEffect(() => {
    if (typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(text);
      return;
    }
    const chars = "0123456789abcdef";
    let i = 0;
    const id = setInterval(() => {
      i += Math.max(1, Math.ceil(text.length / 20));
      setShown(text.slice(0, i) + Array.from({ length: Math.max(0, text.length - i) }, () => chars[Math.floor(Math.random() * 16)]).join(""));
      if (i >= text.length) clearInterval(id);
    }, 30);
    return () => clearInterval(id);
  }, [text]);
  return <Mono className={className}>{shown}</Mono>;
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-lg border border-white/[0.08] bg-ink/60 p-3.5">
      <div className="text-[11px] font-medium uppercase tracking-[0.1em] text-subtle">{label}</div>
      <div className="mt-1.5 font-mono text-lg text-fg">{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-muted">{sub}</div>}
    </div>
  );
}

/**
 * One action inside a scene: a numbered row with its state. Locked actions say what to do first;
 * the next action is the only primary button on screen.
 */
export function ActionRow({
  n,
  title,
  state,
  lockedReason,
  children,
  description,
}: {
  n: number;
  title: ReactNode;
  state: "done" | "next" | "locked" | "open";
  lockedReason?: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  const dot =
    state === "done" ? (
      <span className="grid h-7 w-7 place-items-center rounded-full bg-ok/15 text-sm text-ok" aria-label="done">
        ✓
      </span>
    ) : state === "next" ? (
      <span className="grid h-7 w-7 place-items-center rounded-full bg-accent-strong font-mono text-xs font-semibold text-white">{n}</span>
    ) : (
      <span className="grid h-7 w-7 place-items-center rounded-full border border-white/15 font-mono text-xs text-subtle">{n}</span>
    );
  return (
    <div className={`grid grid-cols-[1.75rem_1fr] gap-x-4 rounded-xl border p-5 sm:p-6 ${state === "next" ? "border-accent/40 bg-accent/[0.04]" : "border-white/[0.08] bg-surface"}`}>
      <div className="pt-0.5">{dot}</div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className={`text-[15px] font-semibold ${state === "locked" ? "text-muted" : "text-fg"}`}>{title}</h3>
          {state === "next" && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-semibold text-accent">Next step</span>}
        </div>
        {description && <div className="mt-1.5 text-sm leading-relaxed text-muted">{description}</div>}
        {state === "locked" && lockedReason && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-subtle">
            <LockIcon /> {lockedReason}
          </p>
        )}
        {children && <div className="mt-4">{children}</div>}
      </div>
    </div>
  );
}

export function LockIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

export const short = (s: string, n = 6) => (s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
