/**
 * Build-time content loader. Pages are markdown in content/<slug>.md with a few directives on
 * their own line:
 *   {{tabs:<region>}}  code tabs; TS / Rust / CLI sources are the tested example files
 *   {{cost:<step>}}    measured cost of one instruction, from bench/results.json
 *   {{costs}}          the full measured cost table
 *   {{config}}         proof-system configuration from results.json
 *   {{errors}}         error table parsed from programs/pqcb/src/error.rs
 * Numbers never appear in content files themselves; they come from results.json (SPEC).
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { Marked, Renderer, type Tokens } from "marked";

export const REPO = path.resolve(process.cwd(), "../..");
const DOCS = path.join(REPO, "apps/docs");

export type Segment =
  | { kind: "html"; html: string }
  | { kind: "tabs"; region: string; tabs: { lang: string; label: string; file: string; code: string }[] }
  | { kind: "cost"; step: string }
  | { kind: "costs" }
  | { kind: "config" }
  | { kind: "errors" };

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

function md(): Marked {
  const m = new Marked({ gfm: true });
  m.use({
    renderer: {
      heading(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, t: Tokens.Heading) {
        const text = this.parser.parseInline(t.tokens);
        return `<h${t.depth} id="${slugify(t.text)}">${text}</h${t.depth}>\n`;
      },
      code(t: Tokens.Code) {
        const esc = t.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        if (t.lang === "mermaid") return `<pre class="mermaid">${esc}</pre>\n`;
        return `<pre class="code"><code data-lang="${t.lang ?? ""}">${esc}</code></pre>\n`;
      },
      // Callouts: "> [!NOTE]", "> [!WARNING]", "> [!TIP]" (GitHub alert syntax); a plain
      // blockquote renders as a neutral callout.
      blockquote(this: { parser: { parse: (t: Tokens.Generic[]) => string } }, t: Tokens.Blockquote) {
        let body = this.parser.parse(t.tokens);
        const m = body.match(/^<p>\[!(NOTE|WARNING|TIP)\]\s*/);
        if (!m) return `<div class="callout callout-quote">${body}</div>\n`;
        const kind = m[1]!.toLowerCase();
        body = "<p>" + body.slice(m[0].length);
        const title = { note: "Note", warning: "Warning", tip: "Tip" }[kind];
        return `<div class="callout callout-${kind}" role="note"><p class="callout-title">${title}</p>${body}</div>\n`;
      },
      // A list whose every item starts with a bold term renders as a term list.
      list(this: Renderer, t: Tokens.List) {
        const html = Renderer.prototype.list.call(this, t);
        const terms = !t.ordered && t.items.length > 1 && t.items.every((it) => /^\*\*[^*]+\*\*/.test(it.text.trim()));
        return terms ? html.replace(/^<ul>/, '<ul class="terms">') : html;
      },
      link(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, t: Tokens.Link) {
        const text = this.parser.parseInline(t.tokens);
        // Internal links are written as /docs/... in content; leave external ones as-is.
        const ext = /^https?:/.test(t.href);
        return `<a href="${t.href}"${ext ? ' target="_blank" rel="noreferrer"' : ""}>${text}</a>`;
      },
    },
  });
  return m;
}

/** Lines between `docs:<region>:start` and `docs:<region>:end` (or docs:start/docs:end), dedented. */
export function region(src: string, name: string | null): string {
  const start = name ? `docs:${name}:start` : "docs:start";
  const end = name ? `docs:${name}:end` : "docs:end";
  const lines = src.split("\n");
  const i = lines.findIndex((l) => l.includes(start));
  const j = lines.findIndex((l, k) => k > i && l.includes(end));
  if (i < 0 || j < 0) throw new Error(`region ${start} not found`);
  const body = lines.slice(i + 1, j);
  const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length));
  return body.map((l) => l.slice(indent)).join("\n");
}

const RUST: Record<string, string> = {
  "create-mint": "create_mint.rs",
  "create-account": "create_account.rs",
  deposit: "deposit.rs",
  apply: "apply_pending.rs",
  transfer: "transfer.rs",
  withdraw: "withdraw.rs",
  "close-account": "close_account.rs",
};

function tabs(name: string): Segment {
  const ts = readFileSync(path.join(DOCS, "examples/ts/guides.ts"), "utf8");
  const cli = readFileSync(path.join(DOCS, "examples/cli/guides.sh"), "utf8");
  const out: { lang: string; label: string; file: string; code: string }[] = [
    { lang: "ts", label: "TypeScript", file: "apps/docs/examples/ts/guides.ts", code: region(ts, name) },
  ];
  if (RUST[name]) {
    const f = `clients/rust/examples/${RUST[name]}`;
    out.push({ lang: "rust", label: "Rust", file: f, code: region(readFileSync(path.join(REPO, f), "utf8"), null) });
  }
  out.push({ lang: "sh", label: "CLI", file: "apps/docs/examples/cli/guides.sh", code: region(cli, name) });
  return { kind: "tabs", region: name, tabs: out };
}

/**
 * Byline and changelog lines are repository metadata, not page content: a date/author byline
 * ("Dec 14, 2026 · @name · updated …"), "Written/Updated YYYY-MM-DD …" lines, an italic status line
 * right under the title, and "Since then: …" asides. Removed wherever they appear on their own line.
 */
export function stripMeta(src: string): string {
  return src
    .split("\n")
    .filter((l) => {
      const t = l.trim().replace(/^[*_]+|[*_]+$/g, "");
      if (/^(?:[A-Z][a-z]{2,8}\.? \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2})\b.*(?:·|@)/.test(t)) return false;
      if (/^(?:written|updated|last updated|status updated|revised)\b[^.]*\d{4}/i.test(t)) return false;
      if (/^since then:/i.test(t)) return false;
      return true;
    })
    .join("\n");
}

/**
 * Presentation-only normalisation of every rendered page (D-026, D-028): no em or en dashes in
 * visible text, no byline or changelog line (stripMeta),
 * and no "Q-day" (the research paper's defined term, CRQC, instead).
 */
export function normalize(src: string): string {
  return stripMeta(src)
    .replace(/ — /g, " - ")
    .replace(/—/g, "-")
    .replace(/–/g, "-")
    // D-028: "Q-day" is replaced by the research paper's own defined term, a CRQC.
    .replace(/attacks that only start at Q-day/g, "attacks that only start once a CRQC exists")
    .replace(/\bQ-day\b/g, "the arrival of a CRQC");
}

export function contentPath(slug: string): string {
  if (slug.startsWith("design/")) return path.join(REPO, "docs", `${slug}.md`);
  return path.join(DOCS, "content", `${slug}.md`);
}

export function loadPage(slug: string): { title: string; segments: Segment[]; headings: { id: string; text: string }[] } {
  const file = contentPath(slug);
  if (!existsSync(file)) throw new Error(`missing content ${file}`);
  let src = normalize(readFileSync(file, "utf8"));
  const titleMatch = src.match(/^# (.+)$/m);
  const title = titleMatch ? titleMatch[1]!.trim() : slug;
  if (slug.startsWith("design/")) {
    // Rewrite sibling links (research-paper.md) to docs routes.
    src = src.replace(/\]\((?:\.\/)?(implementation-design|research-paper)\.md\)/g, "](/docs/design/$1/)");
  }
  const segments: Segment[] = [];
  const marked = md();
  let buf: string[] = [];
  const flush = () => {
    if (buf.length) segments.push({ kind: "html", html: marked.parse(buf.join("\n")) as string });
    buf = [];
  };
  for (const line of src.split("\n")) {
    const d = line.trim().match(/^\{\{(\w+)(?::([\w-]+))?\}\}$/);
    if (!d) {
      buf.push(line);
      continue;
    }
    flush();
    const [, k, arg] = d;
    if (k === "tabs") segments.push(tabs(arg!));
    else if (k === "cost") segments.push({ kind: "cost", step: arg! });
    else if (k === "costs") segments.push({ kind: "costs" });
    else if (k === "config") segments.push({ kind: "config" });
    else if (k === "errors") segments.push({ kind: "errors" });
    else throw new Error(`unknown directive ${line}`);
  }
  flush();
  const headings = [...src.matchAll(/^## (.+)$/gm)].map((m) => ({ id: slugify(m[1]!), text: m[1]!.replace(/[*`]/g, "") }));
  return { title, segments, headings };
}

export function programErrors(): { code: number; name: string }[] {
  const src = readFileSync(path.join(REPO, "programs/pqcb/src/error.rs"), "utf8");
  return [...src.matchAll(/^\s+(\w+) = (\d+),$/gm)].map((m) => ({ name: m[1]!, code: Number(m[2]) }));
}
