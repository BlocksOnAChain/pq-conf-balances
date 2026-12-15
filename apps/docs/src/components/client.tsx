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
      mermaid.initialize({
        startOnLoad: false,
        theme: "base",
        securityLevel: "strict",
        themeVariables: {
          darkMode: true,
          background: "#11121c",
          fontFamily: "Geist, Inter, ui-sans-serif, system-ui, sans-serif",
          primaryColor: "#1a1d33",
          primaryBorderColor: "#8ea8ff",
          primaryTextColor: "#e8e8f0",
          secondaryColor: "#161827",
          tertiaryColor: "#161827",
          lineColor: "#9aa4b8",
          textColor: "#e8e8f0",
          actorBkg: "#1a1d33",
          actorBorder: "#8ea8ff",
          actorTextColor: "#e8e8f0",
          actorLineColor: "#4a5068",
          signalColor: "#c9cfdd",
          signalTextColor: "#e8e8f0",
          labelBoxBkgColor: "#161827",
          labelBoxBorderColor: "#4a5068",
          labelTextColor: "#e8e8f0",
          loopTextColor: "#e8e8f0",
          noteBkgColor: "#2a2440",
          noteBorderColor: "#f0b35a",
          noteTextColor: "#e8e8f0",
          edgeLabelBackground: "#11121c",
          clusterBkg: "#161827",
          clusterBorder: "#4a5068",
        },
      });
      void mermaid.run({ nodes: Array.from(nodes) });
    });
  }, []);
  return null;
}

/** Keeps the current page visible in a long sidebar. */
export function SideScroll() {
  useEffect(() => {
    const a = document.querySelector<HTMLElement>(".side-nav a.active");
    const side = document.getElementById("side");
    if (!a || !side || window.innerWidth < 900) return;
    const r = a.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 40) a.scrollIntoView({ block: "center" });
  }, []);
  return null;
}

/** Small screens: the sidebar collapses behind a "Menu" button that names the current page. */
export function SideToggle({ label }: { label: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    document.getElementById("side")?.toggleAttribute("data-open", open);
  }, [open]);
  return (
    <button type="button" className="side-toggle" aria-expanded={open} aria-controls="side" onClick={() => setOpen((o) => !o)}>
      <span className="side-toggle-label">Menu</span>
      <span className="side-toggle-current">{label}</span>
      <span aria-hidden className="side-toggle-icon">
        {open ? "×" : "+"}
      </span>
    </button>
  );
}

/** "On this page": marks the section the reader is in, and mirrors it in the sidebar. */
export function Toc({ headings }: { headings: { id: string; text: string }[] }) {
  const [active, setActive] = useState<string | null>(headings[0]?.id ?? null);
  useEffect(() => {
    const els = headings.map((h) => document.getElementById(h.id)).filter((e): e is HTMLElement => !!e);
    if (!els.length) return;
    const onScroll = () => {
      // The current section is the last heading above a line 30% down the viewport.
      const y = window.innerHeight * 0.3;
      let cur = els[0]!.id;
      for (const e of els) if (e.getBoundingClientRect().top <= y) cur = e.id;
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) cur = els[els.length - 1]!.id;
      setActive(cur);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [headings]);
  useEffect(() => {
    document.querySelectorAll(".side-sub a").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === `#${active}`));
  }, [active]);
  return (
    <aside className="toc" aria-label="On this page">
      <p>On this page</p>
      <ul>
        {headings.map((h) => (
          <li key={h.id}>
            <a href={`#${h.id}`} className={h.id === active ? "active" : undefined} aria-current={h.id === active ? "location" : undefined}>
              {h.text}
            </a>
          </li>
        ))}
      </ul>
    </aside>
  );
}
