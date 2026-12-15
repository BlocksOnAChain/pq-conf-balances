import { NAV } from "@/lib/nav";

export default function DocsHome() {
  return (
    <article className="prose">
      <h1>PQ Confidential Balances</h1>
      <p>
        Private token balances on Solana whose privacy and soundness rest on hash functions and ML-KEM, not discrete logs. Same five steps as Token-2022 Confidential Transfers:
        configure, deposit, apply, transfer, withdraw. This is a proposal with a devnet demo (and a localnet setup); it is not audited.
      </p>
      <p>
        Start with <a href="/docs/overview/what-is-pqcb/">What are PQ Confidential Balances?</a>, or jump to the <a href="/docs/guides/transfer/">Transfer guide</a>.
      </p>
      <div className="cards">
        {NAV.map((s) => (
          <section key={s.section} className="card">
            <h2>{s.section}</h2>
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
  );
}
