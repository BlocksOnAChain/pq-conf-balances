"use client";
import { useState } from "react";

export interface FlowStep {
  k: string;
  t: string;
  proved: string;
  chain: string;
}

/**
 * Section 4 (SPEC): the five-step flow. Hovering, focusing or clicking a step shows what is
 * proved and what goes on-chain. Without JavaScript the first step is shown.
 */
export function FlowSteps({ steps }: { steps: FlowStep[] }) {
  const [i, setI] = useState(0);
  const s = steps[i]!;
  return (
    <div>
      <div role="tablist" aria-label="The five steps" className="relative grid grid-cols-5 gap-1 sm:gap-2">
        <div aria-hidden className="absolute left-[10%] right-[10%] top-5 h-px bg-white/10" />
        {steps.map((x, k) => {
          const on = k === i;
          return (
            <button
              key={x.k}
              role="tab"
              id={`flow-tab-${x.k}`}
              aria-selected={on}
              aria-controls="flow-panel"
              onMouseEnter={() => setI(k)}
              onFocus={() => setI(k)}
              onClick={() => setI(k)}
              className="group relative flex flex-col items-center gap-2 rounded-lg px-1 pb-2 text-center outline-none"
            >
              <span
                className={`relative grid h-10 w-10 place-items-center rounded-full border font-mono text-sm transition-colors ${
                  on ? "border-accent bg-accent-strong text-white" : "border-white/15 bg-ink text-muted group-hover:border-accent/60 group-hover:text-fg"
                }`}
              >
                {k + 1}
              </span>
              <span className={`text-xs font-medium sm:text-sm ${on ? "text-fg" : "text-muted"}`}>{x.t}</span>
            </button>
          );
        })}
      </div>
      <div id="flow-panel" role="tabpanel" aria-labelledby={`flow-tab-${s.k}`} className="mt-6 grid gap-px overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.08] md:grid-cols-2">
        <div className="bg-surface p-6">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">Proved</p>
          <p className="mt-3 leading-relaxed text-fg/90">{s.proved}</p>
        </div>
        <div className="bg-surface p-6">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">On-chain</p>
          <p className="mt-3 leading-relaxed text-fg/90">{s.chain}</p>
        </div>
      </div>
    </div>
  );
}
