import Link from "next/link";
import { Badge } from "@/components/Badge";

/** Docs are exported with basePath /docs and merged into this site's static output (D-019). */
export const DOCS = "/docs";
export const DESIGN_DOC = `${DOCS}/design/implementation-design`;
export const RESEARCH_PAPER = `${DOCS}/design/research-paper`;

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-20 border-b border-white/10 bg-[#0a0a12]/85 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
        <Link href="/" className="flex items-center gap-2 font-semibold">
          <span aria-hidden className="inline-block h-5 w-5 rounded-md bg-gradient-to-br from-violet-500 to-teal-400" />
          <span>PQCB</span>
        </Link>
        <nav aria-label="Main" className="flex items-center gap-4 text-sm text-white/85">
          <Link href="/demo">Demo</Link>
          <a href={`${DOCS}/`}>Docs</a>
          <a href={DESIGN_DOC} className="hidden sm:inline">
            Design
          </a>
          <Badge className="hidden md:inline-block" />
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-24 border-t border-white/10">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-sm text-white/80 sm:flex-row sm:items-center sm:justify-between">
        <Badge />
        <p>A research proposal. Not official Solana documentation, not affiliated with or endorsed by the Solana Foundation.</p>
        <div className="flex gap-4">
          <a className="underline" href={DESIGN_DOC}>
            Design doc
          </a>
          <a className="underline" href={RESEARCH_PAPER}>
            Research paper
          </a>
        </div>
      </div>
    </footer>
  );
}
