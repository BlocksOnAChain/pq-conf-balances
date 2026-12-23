import { ResearchFrame } from "@/components/research";
import { RESEARCH, loadResearch } from "@/lib/research";

export const dynamicParams = false;

export function generateStaticParams() {
  return RESEARCH.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return { title: `${loadResearch(slug).title} · Research` };
}

export default async function ResearchPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { title, html, headings } = loadResearch(slug);
  const i = RESEARCH.findIndex((p) => p.slug === slug);
  const prev = RESEARCH[i - 1];
  const next = RESEARCH[i + 1];
  return (
    <ResearchFrame eyebrow="Research" title={title} toc={headings}>
      <div dangerouslySetInnerHTML={{ __html: html }} />
      <p className="text-sm text-subtle">Sources and Solana status checked in December 2026.</p>
      <nav aria-label="Research pages" className="mt-12 flex flex-wrap justify-between gap-4 border-t border-white/[0.08] pt-6 text-sm">
        <a href={prev ? `/research/${prev.slug}` : "/research"}>← {prev ? prev.title : "All research"}</a>
        {next && <a href={`/research/${next.slug}`}>{next.title} →</a>}
      </nav>
    </ResearchFrame>
  );
}
