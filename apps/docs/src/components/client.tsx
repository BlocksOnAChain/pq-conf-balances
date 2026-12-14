"use client";
import { useEffect, useState } from "react";

export function CodeTabs({ tabs }: { tabs: { lang: string; label: string; file: string; code: string }[] }) {
  const [i, setI] = useState(0);
  const t = tabs[i]!;
  return (
    <div className="tabs">
      <div role="tablist" aria-label="Code language" className="tablist">
        {tabs.map((x, k) => (
          <button key={x.label} role="tab" aria-selected={k === i} className={k === i ? "active" : ""} onClick={() => setI(k)}>
            {x.label}
          </button>
        ))}
      </div>
      <pre className="code" role="tabpanel">
        <code data-lang={t.lang}>{t.code}</code>
      </pre>
      <p className="tabfile">
        Tested in CI: <code>{t.file}</code>
      </p>
    </div>
  );
}

/** Renders ```mermaid blocks on the client (mermaid is loaded only on pages that have one). */
export function MermaidRunner() {
  useEffect(() => {
    const nodes = document.querySelectorAll<HTMLElement>("pre.mermaid:not([data-processed])");
    if (!nodes.length) return;
    import("mermaid").then(({ default: mermaid }) => {
      mermaid.initialize({ startOnLoad: false, theme: "dark", securityLevel: "strict" });
      void mermaid.run({ nodes: Array.from(nodes) });
    });
  }, []);
  return null;
}
