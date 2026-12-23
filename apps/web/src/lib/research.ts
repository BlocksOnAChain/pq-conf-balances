/**
 * Research pages: markdown in apps/web/content/research/<slug>.md, rendered at build time.
 * Relative links (./page.md) become /research/<slug> routes; GitHub alerts become callouts;
 * tables are wrapped so they scroll on narrow screens.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { Marked, type Tokens } from "marked";

const DIR = path.join(process.cwd(), "content/research");

export const RESEARCH: { slug: string; title: string; description: string }[] = [
  { slug: "why-starks", title: "Why hash-based proofs (STARKs)", description: "Why balances are hash commitments and every change is proved by a zero-knowledge STARK, and what that costs in proof size." },
  { slug: "proof-security", title: "How secure the proofs are", description: "The two security figures (128 bits conjectured, 75 proven), what each means, and what proven 128 would cost." },
  { slug: "plonky3-changes", title: "What changed in Plonky3, and why", description: "The seven local changes to Plonky3: five verifier patches that change no proof, and two proof-format changes." },
  { slug: "transaction-count", title: "Why an operation takes several transactions", description: "Why proof bytes, not compute, set the transaction count, and what larger transactions or a native verifier would change." },
  { slug: "no-snark-wrap", title: "Why the STARK is not wrapped in a SNARK", description: "Why a pairing SNARK wrap, which would give one transaction, fails the post-quantum, setup and client-proving requirements." },
  { slug: "verifying-on-solana", title: "Ways to verify proofs on Solana", description: "The on-chain verifier program today, a native verifier syscall, and why post-quantum signatures cannot replace the proof." },
  { slug: "aggregation", title: "Combining many proofs into one (aggregation)", description: "How combining many users' proofs into one would lower cost per transfer and reach proven 128 bits, and what blocks it." },
  { slug: "migration", title: "Moving from Token-2022 confidential transfers", description: "How holders could move from Token-2022 confidential transfers, what each path reveals, and what migration cannot fix." },
  { slug: "native-verifier", title: "The end state: a native verifier on Solana", description: "What the design already provides, what a native STARK verifier would replace, and the remaining gap in proof size." },
  { slug: "other-designs", title: "Other designs considered", description: "Two one-transaction designs and a live privacy system, compared on measurements, and the ideas adopted from them." },
  { slug: "what-does-not-work", title: "Ideas that do not work, and why", description: "Twelve ideas that fail on measurements or specifications, each with the reason." },
  { slug: "proposed-improvements", title: "Proposed improvements, not yet tested", description: "Improvements that need a protocol change, a circuit change or an upstream release, with what would test each." },
];

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

function renderer(): Marked {
  const m = new Marked({ gfm: true });
  m.use({
    renderer: {
      heading(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, t: Tokens.Heading) {
        return `<h${t.depth} id="${slugify(t.text)}">${this.parser.parseInline(t.tokens)}</h${t.depth}>\n`;
      },
      blockquote(this: { parser: { parse: (t: Tokens.Generic[]) => string } }, t: Tokens.Blockquote) {
        let body = this.parser.parse(t.tokens);
        const a = body.match(/^<p>\[!(NOTE|WARNING|TIP)\]\s*/);
        if (!a) return `<div class="callout callout-quote">${body}</div>\n`;
        const kind = a[1]!.toLowerCase();
        body = "<p>" + body.slice(a[0].length);
        const title = { note: "Verdict", warning: "Warning", tip: "How to verify" }[kind];
        // The sources open with a bold "Verdict." or "How to verify" line; the title replaces it.
        body = body.replace(/^<p><strong>Verdict\.<\/strong>\s*/, "<p>").replace(/^<p><strong>How to verify<\/strong>\s*<\/p>\s*/, "");
        return `<div class="callout callout-${kind}" role="note"><p class="callout-title">${title}</p>${body}</div>\n`;
      },
      link(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, t: Tokens.Link) {
        const text = this.parser.parseInline(t.tokens);
        const rel = t.href.match(/^\.\/([a-z0-9-]+)\.md(#[\w-]+)?$/);
        if (rel) return `<a href="/research/${rel[1]}${rel[2] ?? ""}">${text}</a>`;
        const ext = /^https?:/.test(t.href);
        return `<a href="${t.href}"${ext ? ' target="_blank" rel="noreferrer"' : ""}>${text}</a>`;
      },
    },
  });
  return m;
}

export function loadResearch(slug: string): { title: string; html: string; headings: { id: string; text: string }[] } {
  const src = readFileSync(path.join(DIR, `${slug}.md`), "utf8");
  const title = src.match(/^# (.+)$/m)?.[1]?.trim() ?? slug;
  const body = src.replace(/^# .+\n/m, "");
  const headings = [...body.matchAll(/^## (.+)$/gm)].map((h) => ({ id: slugify(h[1]!), text: h[1]!.replace(/[*`]/g, "") }));
  const html = (renderer().parse(body) as string).replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, "</table></div>");
  return { title, html, headings };
}
