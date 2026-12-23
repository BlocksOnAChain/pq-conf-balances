import Link from "next/link";
import { Badge } from "@/components/Badge";

/** Docs are exported with basePath /docs and merged into this site's static output (D-019). */
export const DOCS = "/docs";
export const DESIGN_DOC = `${DOCS}/design/implementation-design`;
export const RESEARCH_PAPER = `${DOCS}/design/research-paper`;

export const NAME = "Post-Quantum Confidential Balances";

/** Brand mark: the same shape as the favicon. */
export function Mark({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 32 32" className={className}>
      <rect width="32" height="32" rx="7" fill="#161827" />
      <rect x="7" y="7" width="18" height="18" rx="4" fill="none" stroke="#8ea8ff" strokeWidth="2.5" />
      <circle cx="16" cy="16" r="3.2" fill="#8ea8ff" />
    </svg>
  );
}

type Current = "home" | "docs" | "demo" | "research" | "design";

/** One header for landing, demo, research and (in markup/CSS) the docs site, so they read as one site. */
export function SiteHeader({ current = "home" }: { current?: Current }) {
  const links: { k: Current; href: string; label: string; next?: boolean }[] = [
    { k: "docs", href: `${DOCS}/`, label: "Docs" },
    { k: "demo", href: "/demo", label: "Demo", next: true },
    { k: "research", href: "/research", label: "Research" },
    { k: "design", href: DESIGN_DOC, label: "Design" },
  ];
  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-ink/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3">
        <Link href="/" className="flex items-center gap-2.5 text-[15px] font-semibold tracking-tight text-fg" aria-current={current === "home" ? "page" : undefined}>
          <Mark />
          <span>{NAME}</span>
        </Link>
        <div className="flex items-center gap-5">
          <nav aria-label="Main" className="flex items-center gap-1 text-sm">
            {links.map((l) => {
              const active = current === l.k;
              const cls = `rounded-md px-3 py-1.5 transition-colors ${active ? "bg-white/[0.07] text-fg" : "text-muted hover:bg-white/[0.04] hover:text-fg"}`;
              return l.next ? (
                <Link key={l.k} href={l.href} className={cls} aria-current={active ? "page" : undefined}>
                  {l.label}
                </Link>
              ) : (
                <a key={l.k} href={l.href} className={cls} aria-current={active ? "page" : undefined}>
                  {l.label}
                </a>
              );
            })}
          </nav>
          <span className="hidden lg:block">
            <Badge />
          </span>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-32 border-t border-white/[0.08]">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-10 text-sm text-muted sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-2 font-medium text-fg">
            <Mark className="h-5 w-5" />
            {NAME}
          </span>
          <Badge />
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2">
          <a className="hover:text-fg" href={`${DOCS}/`}>
            Docs
          </a>
          <Link className="hover:text-fg" href="/demo">
            Demo
          </Link>
          <a className="hover:text-fg" href="/research">
            Research
          </a>
          <a className="hover:text-fg" href={DESIGN_DOC}>
            Design doc
          </a>
          <a className="hover:text-fg" href={RESEARCH_PAPER}>
            Research paper
          </a>
          <a className="hover:text-fg" href={`${DOCS}/overview/roadmap/`}>
            Status and roadmap
          </a>
        </nav>
      </div>
    </footer>
  );
}
