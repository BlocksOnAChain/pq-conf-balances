import type { ReactNode } from "react";
import { Badge } from "@/components/Badge";
import { SiteFooter, SiteHeader } from "@/components/site";

/** Frame for the research index and pages: site header, badge, prose column, footer. */
export function ResearchFrame({ eyebrow, title, children, toc = [] }: { eyebrow: string; title: string; children: ReactNode; toc?: { id: string; text: string }[] }) {
  return (
    <>
      <SiteHeader current="research" />
      <main id="main" className="mx-auto grid max-w-6xl gap-12 px-5 pt-14 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_14rem]">
        <article className="prose min-w-0">
          <Badge />
          <p className="eyebrow mt-8">{eyebrow}</p>
          <h1>{title}</h1>
          {children}
        </article>
        {toc.length > 2 && (
          <nav aria-label="On this page" className="hidden lg:block">
            <div className="sticky top-24 text-sm">
              <p className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-subtle">On this page</p>
              <ul className="space-y-2 border-l border-white/[0.08] pl-4">
                {toc.map((h) => (
                  <li key={h.id}>
                    <a href={`#${h.id}`} className="text-muted hover:text-fg">
                      {h.text}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          </nav>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
