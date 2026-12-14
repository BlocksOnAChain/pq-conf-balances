import { loadPage } from "@/lib/content";
import { ALL_PAGES } from "@/lib/nav";
import { CodeTabs, MermaidRunner } from "./client";
import { Config, Cost, Costs, Errors } from "./measured";

export function Page({ slug }: { slug: string }) {
  const { segments, headings } = loadPage(slug);
  const idx = ALL_PAGES.findIndex((p) => p.slug === slug);
  const prev = idx > 0 ? ALL_PAGES[idx - 1] : undefined;
  const next = idx >= 0 && idx < ALL_PAGES.length - 1 ? ALL_PAGES[idx + 1] : undefined;
  return (
    <div className="page">
      <article className="prose" data-slug={slug}>
        {segments.map((s, i) => {
          switch (s.kind) {
            case "html":
              return <div key={i} dangerouslySetInnerHTML={{ __html: s.html }} />;
            case "tabs":
              return <CodeTabs key={i} tabs={s.tabs} />;
            case "cost":
              return <Cost key={i} step={s.step} />;
            case "costs":
              return <Costs key={i} />;
            case "config":
              return <Config key={i} />;
            case "errors":
              return <Errors key={i} />;
          }
        })}
        <nav className="pager" aria-label="Previous and next page">
          {prev ? <a href={`/docs/${prev.slug}/`}>← {prev.title}</a> : <span />}
          {next ? <a href={`/docs/${next.slug}/`}>{next.title} →</a> : <span />}
        </nav>
      </article>
      {headings.length > 2 && (
        <aside className="toc" aria-label="On this page">
          <p>On this page</p>
          <ul>
            {headings.map((h) => (
              <li key={h.id}>
                <a href={`#${h.id}`}>{h.text}</a>
              </li>
            ))}
          </ul>
        </aside>
      )}
      <MermaidRunner />
    </div>
  );
}
