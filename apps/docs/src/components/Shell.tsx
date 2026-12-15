import type { ReactNode } from "react";
import { NAV } from "@/lib/nav";
import { SideScroll, SideToggle } from "./client";

export const NAME = "Post-Quantum Confidential Balances";

function Mark() {
  return (
    <svg aria-hidden viewBox="0 0 32 32" className="mark">
      <rect width="32" height="32" rx="7" fill="#161827" />
      <rect x="7" y="7" width="18" height="18" rx="4" fill="none" stroke="#8ea8ff" strokeWidth="2.5" />
      <circle cx="16" cy="16" r="3.2" fill="#8ea8ff" />
    </svg>
  );
}

/**
 * Header, sidebar and footer for every docs page. The header matches the landing page's (brand,
 * Docs / Demo / Design, current section); the sidebar marks the current page and its section.
 */
export function Shell({ slug, headings = [], children }: { slug: string; headings?: { id: string; text: string }[]; children: ReactNode }) {
  const current = slug.startsWith("design/") ? "design" : "docs";
  const section = NAV.find((s) => s.pages.some((p) => p.slug === slug));
  const page = section?.pages.find((p) => p.slug === slug);
  const sideNav = (
    <nav className="side-nav" aria-label="Docs">
      <a href="/docs/" className={`side-home${slug === "" ? " active" : ""}`} aria-current={slug === "" ? "page" : undefined}>
        Introduction
      </a>
      {NAV.map((s) => (
        <div key={s.section} className={`side-group${s === section ? " current" : ""}`}>
          <p className="side-h">{s.section}</p>
          <ul>
            {s.pages.map((p) => (
              <li key={p.slug}>
                <a href={`/docs/${p.slug}/`} className={p.slug === slug ? "active" : undefined} aria-current={p.slug === slug ? "page" : undefined}>
                  {p.title}
                </a>
                {p.slug === slug && headings.length > 2 && (
                  <ul className="side-sub">
                    {headings.map((h) => (
                      <li key={h.id}>
                        <a href={`#${h.id}`}>{h.text}</a>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
  return (
    <>
      <a href="#content" className="skip">
        Skip to content
      </a>
      <header className="top">
        <div className="top-inner">
          <a href="/" className="brand">
            <Mark />
            <span>{NAME}</span>
          </a>
          <div className="top-right">
            <nav aria-label="Main" className="top-nav">
              <a href="/docs/" className={current === "docs" ? "active" : undefined} aria-current={current === "docs" ? "page" : undefined}>
                Docs
              </a>
              <a href="/demo">Demo</a>
              <a href="/docs/design/implementation-design/" className={current === "design" ? "active" : undefined} aria-current={current === "design" ? "page" : undefined}>
                Design
              </a>
            </nav>
            <span className="badge badge-top">
              <span aria-hidden className="badge-dot" />
              Proposal · devnet demo · not audited
            </span>
          </div>
        </div>
      </header>
      <div className="banner" role="note" data-testid="banner">
        <div className="banner-inner">
          <strong>Proposal · devnet demo · not audited.</strong> These pages document a research proposal. They are not official Solana documentation and are not endorsed by the Solana
          Foundation.
        </div>
      </div>
      <div className="shell">
        <aside className="side" id="side">
          <SideToggle label={page ? `${section!.section} / ${page.title}` : "Introduction"} />
          {sideNav}
          <SideScroll />
        </aside>
        <main id="content">{children}</main>
      </div>
      <footer className="foot">
        <div className="foot-inner">
          <span className="foot-brand">
            <Mark />
            {NAME}
          </span>
          <span className="badge">
            <span aria-hidden className="badge-dot" />
            Proposal · devnet demo · not audited
          </span>
          <nav aria-label="Footer" className="foot-links">
            <a href="/docs/design/implementation-design/">Design doc</a>
            <a href="/docs/design/research-paper/">Research paper</a>
            <a href="/demo">Demo</a>
            <a href="/">Home</a>
          </nav>
        </div>
      </footer>
    </>
  );
}
