"use client";
import { useEffect, useState, type ReactNode } from "react";
import { CLUSTER_LABEL } from "@/lib/cluster";

export function Card({ children, className = "", title }: { children: ReactNode; className?: string; title?: ReactNode }) {
  return (
    <section className={`rounded-2xl border border-white/10 bg-white/[0.03] p-5 shadow-[0_0_40px_-20px_rgba(139,92,246,0.5)] ${className}`}>
      {title && <h3 className="mb-3 text-sm font-semibold tracking-wide text-violet-200">{title}</h3>}
      {children}
    </section>
  );
}

export function Label({ kind }: { kind: "real" | "simulation" | "projection" | "fallback" | "explained" }) {
  const styles: Record<string, string> = {
    real: "border-emerald-400/50 text-emerald-200",
    explained: "border-sky-400/50 text-sky-200",
    simulation: "border-amber-400/60 text-amber-200",
    projection: "border-amber-400/60 text-amber-200",
    fallback: "border-orange-400/60 text-orange-200",
  };
  const text: Record<string, string> = { real: `Real · ${CLUSTER_LABEL}`, explained: "Real data, explained", simulation: "Simulation", projection: "Projection", fallback: "Fallback" };
  return <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${styles[kind]}`}>{text[kind]}</span>;
}

export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <code className={`break-all font-mono text-[12px] text-teal-100/90 ${className}`}>{children}</code>;
}

export function Button({ children, onClick, disabled, variant = "primary", testid }: { children: ReactNode; onClick?: () => void; disabled?: boolean; variant?: "primary" | "ghost" | "danger"; testid?: string }) {
  const v = {
    primary: "bg-gradient-to-r from-violet-600 to-teal-600 text-white hover:brightness-110",
    ghost: "border border-white/20 text-white/90 hover:bg-white/5",
    danger: "border border-rose-400/50 text-rose-100 hover:bg-rose-500/10",
  }[variant];
  return (
    <button data-testid={testid} onClick={onClick} disabled={disabled} className={`rounded-lg px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${v}`}>
      {children}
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
    <div className="rounded-xl border border-white/10 bg-black/20 p-3">
      <div className="text-[11px] uppercase tracking-wider text-white/70">{label}</div>
      <div className="mt-1 font-mono text-lg text-white">{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-white/70">{sub}</div>}
    </div>
  );
}

export const short = (s: string, n = 6) => (s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
