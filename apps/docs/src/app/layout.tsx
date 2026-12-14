import "./globals.css";
import type { ReactNode } from "react";
import { NAV } from "@/lib/nav";

export const metadata = {
  title: { default: "PQCB docs — proposal", template: "%s · PQCB docs (proposal)" },
  description: "Docs for PQ Confidential Balances, a proposal. Devnet demo, not audited. Not official Solana documentation.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#content" className="skip">
          Skip to content
        </a>
        <div className="banner" role="note" data-testid="banner">
          <strong>Proposal · devnet demo · not audited.</strong> These pages document a research proposal. They are not official Solana documentation and are not endorsed by the
          Solana Foundation.
        </div>
        <header className="top">
          <a href="/docs/" className="brand">
            <span aria-hidden className="logo" /> PQCB docs
          </a>
          <nav aria-label="Site">
            <a href="/">Home</a>
            <a href="/demo">Demo</a>
          </nav>
        </header>
        <div className="shell">
          <nav className="side" aria-label="Docs">
            {NAV.map((s) => (
              <div key={s.section}>
                <p className="side-h">{s.section}</p>
                <ul>
                  {s.pages.map((p) => (
                    <li key={p.slug}>
                      <a href={`/docs/${p.slug}/`}>{p.title}</a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <main id="content">{children}</main>
        </div>
        <footer className="foot">
          <span>Proposal · devnet demo · not audited</span>
          <a href="/docs/design/implementation-design/">Design doc</a>
          <a href="/docs/design/research-paper/">Research paper</a>
        </footer>
      </body>
    </html>
  );
}
