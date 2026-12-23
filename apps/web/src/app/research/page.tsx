import { ResearchFrame } from "@/components/research";
import { loadResearch } from "@/lib/research";

export const metadata = { title: "Research · Post-Quantum Confidential Balances" };

export default function ResearchIndex() {
  const { html } = loadResearch("index");
  return (
    <ResearchFrame eyebrow="Proposal background" title="Research">
      <div dangerouslySetInnerHTML={{ __html: html }} />
      <p className="text-sm text-subtle">Sources and Solana status checked in December 2026.</p>
    </ResearchFrame>
  );
}
