import { NAV } from "@/lib/nav";
import { Shell, NAME } from "@/components/Shell";

const START = [
  { href: "/docs/overview/what-is-pqcb/", t: "What are Post-Quantum Confidential Balances?", s: "The proposal in one page, next to Token-2022 Confidential Transfers." },
  { href: "/docs/overview/how-it-works/", t: "How does it work?", s: "The five-step flow, with diagrams." },
  { href: "/docs/guides/transfer/", t: "Transfer guide", s: "TypeScript, Rust and CLI, with measured costs." },
];

export default function DocsHome() {
  return (
    <Shell slug="">
      <article className="prose home">
        <p className="eyebrow">Documentation</p>
        <h1>{NAME}</h1>
        <p className="lead">
          Private token balances on Solana whose privacy and soundness rest on hash functions and ML-KEM, not discrete logs. Same five steps as Token-2022 Confidential Transfers:
          configure, deposit, apply, transfer, withdraw. This is a proposal with a devnet demo (and a localnet setup); it is <strong>not audited</strong>.
        </p>
        <h2 id="start-here">Start here</h2>
        <div className="start">
          {START.map((x) => (
            <a key={x.href} href={x.href} className="start-card">
              <span className="start-title">{x.t}</span>
              <span className="start-sub">{x.s}</span>
              <span aria-hidden className="start-arrow">
                →
              </span>
            </a>
          ))}
        </div>
        <h2 id="all-pages">All pages</h2>
        <div className="index">
          {NAV.map((s) => (
            <section key={s.section} className="index-group">
              <h3>{s.section}</h3>
              <ul>
                {s.pages.map((p) => (
                  <li key={p.slug}>
                    <a href={`/docs/${p.slug}/`}>{p.title}</a>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </article>
    </Shell>
  );
}
