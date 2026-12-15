import { loadPage } from "@/lib/content";
import { ALL_PAGES, NAV } from "@/lib/nav";
import { CodeTabs, MermaidRunner, Toc } from "./client";
import { Config, Cost, Costs, Errors } from "./measured";
import { Shell } from "./Shell";

export function Page({ slug }: { slug: string }) {
  const { segments, headings } = loadPage(slug);
  const idx = ALL_PAGES.findIndex((p) => p.slug === slug);
  const prev = idx > 0 ? ALL_PAGES[idx - 1] : undefined;
  const next = idx >= 0 && idx < ALL_PAGES.length - 1 ? ALL_PAGES[idx + 1] : undefined;
  const section = NAV.find((s) => s.pages.some((p) => p.slug === slug))?.section;
  return (
    <Shell slug={slug} headings={headings}>
      <div className="page">
        <article className="prose" data-slug={slug}>
          {section && <p className="eyebrow">{section}</p>}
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
            {prev ? (
              <a href={`/docs/${prev.slug}/`} className="pager-prev">
                <span className="pager-label">← Previous</span>
                <span className="pager-title">{prev.title}</span>
              </a>
            ) : (
              <span />
            )}
            {next ? (
              <a href={`/docs/${next.slug}/`} className="pager-next">
                <span className="pager-label">Next →</span>
                <span className="pager-title">{next.title}</span>
              </a>
            ) : (
              <span />
            )}
          </nav>
        </article>
        {headings.length > 2 && <Toc headings={headings} />}
        <MermaidRunner />
      </div>
    </Shell>
  );
}
