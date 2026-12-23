// Site text audit of the BUILT site (apps/web/out, docs merged under /docs): fails (exit 1) when a
// rendered page shows internal material to readers: bylines or @handles, "updated YYYY-MM-DD" /
// "Written YYYY" lines, raw timestamps, decision IDs (D-0xx), repository paths, commit hashes of this
// repository, stage/phase language, or unfilled placeholders. Visible text only: <script> and
// <style> blocks are dropped, tags are stripped, entities decoded. Links to the private repository
// are checked in href attributes too.
//
// Run by the docs `test:site` and by `test:landing` (after `pnpm build:site`).
//   node scripts/site-text-audit.mjs            fail on any hit outside the allowlist
//   node scripts/site-text-audit.mjs --report   print every hit (allowlisted ones marked), exit 0
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(repo, "apps/web/out");
const report = process.argv.includes("--report");
if (!existsSync(out)) {
  console.error("site-text-audit: apps/web/out missing; run pnpm build:site first");
  process.exit(1);
}

const DIRS = "bench|docs|\\.localenv|programs|sdk|circuits|crypto|clients|apps|scripts|services|cli|target|exp";
const RULES = [
  { name: "byline date", re: /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4}\b/g },
  { name: "@handle", re: /(?<![\w.@/-])@[A-Za-z][\w-]{1,38}\b(?![/\w-])/g },
  { name: "updated/written date line", re: /\b(?:last updated|updated|written|revised|last checked)\s*(?:on\s*)?:?\s*\d{4}(?:-\d{2}(?:-\d{2})?)?\b/gi },
  { name: "raw timestamp", re: /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/g },
  { name: "decision ID", re: /\bD-0\d\d\b/g },
  { name: "repository path", re: new RegExp(`(?<![\\w./@-])(?:${DIRS})\\/(?:[\\w.-]+|(?=[\\s\`'")\\],;]|$))`, "g") },
  { name: "results.json key", re: /\b(?:stage\d[a-c]?|[a-z0-9]+(?:_[a-z0-9]+)*_(?:devnet|localnet|offchain)(?:_\w+)?|onchain_verifier_cu)\b/g },
  { name: "stage/phase language", re: /\b(?:stage|phase)\s?\d[a-c]?\b/gi },
  { name: "placeholder", re: /\bTBD(?:-DEVNET)?\b/g },
  { name: "private repository link", re: /github\.com\/BlocksOnAChain\b/gi, attr: true },
];

// Explicit exceptions, each with its reason. page: path prefix under out/; match: exact matched text.
const ALLOW = [
  // TypeDoc output: its text is the SDK's doc comments, which still cite decision IDs and a few repo paths.
  // Narrow on purpose (no other rule or page is exempt); remove once those comments are cleaned.
  { page: "docs/sdk-api/", rule: "decision ID", why: "SDK doc comments (TypeDoc), pending cleanup in sdk/src" },
  { page: "docs/sdk-api/", rule: "stage/phase language", why: "SDK doc comments (TypeDoc), pending cleanup in sdk/src" },
  { page: "docs/sdk-api/", rule: "results.json key", why: "SDK doc comments (TypeDoc), pending cleanup in sdk/src" },
  { page: "docs/sdk-api/", rule: "repository path", why: "SDK doc comments (TypeDoc), pending cleanup in sdk/src" },
];
const allowed = (page, rule, match) =>
  ALLOW.some((a) => page.startsWith(a.page) && (a.rule === "*" || a.rule === rule) && (a.match === undefined || a.match === match));

// Commit hashes of this repository (any abbreviation of 7+ hex characters that resolves to a commit).
function repoCommits(tokens) {
  const uniq = [...new Set(tokens)];
  if (!uniq.length) return new Set();
  try {
    const res = execFileSync("git", ["-C", repo, "cat-file", "--batch-check=%(objecttype)"], { input: uniq.map((t) => `${t}\n`).join(""), encoding: "utf8" });
    const types = res.trim().split("\n");
    return new Set(uniq.filter((_, i) => types[i] === "commit"));
  } catch {
    const r = JSON.parse(readFileSync(path.join(repo, "bench/results.json"), "utf8"));
    return new Set(uniq.filter((t) => String(r.commit ?? "").startsWith(t) || t.startsWith(String(r.commit ?? "-"))));
  }
}

function* pages(dir) {
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) yield* pages(p);
    else if (e.endsWith(".html")) yield p;
  }
}

const decode = (s) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");

const hits = [];
let scanned = 0;
const hexByPage = [];
for (const f of pages(out)) {
  const page = path.relative(out, f);
  const html = readFileSync(f, "utf8");
  const body = html.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<head\b[\s\S]*?<\/head>/i, (h) => (h.match(/<title>[\s\S]*?<\/title>/i) ?? [""])[0]);
  const text = decode(body.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
  const attrs = [...body.matchAll(/\shref="([^"]*)"/g)].map((m) => m[1]).join(" ");
  scanned++;
  for (const r of RULES) {
    const src = r.attr ? `${text} ${attrs}` : text;
    for (const m of src.matchAll(r.re)) {
      const ctx = src.slice(Math.max(0, m.index - 50), m.index + m[0].length + 50).trim();
      hits.push({ page, rule: r.name, match: m[0], ctx, ok: allowed(page, r.name, m[0]) });
    }
  }
  for (const m of text.matchAll(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g)) hexByPage.push({ page, tok: m[0], ctx: text.slice(Math.max(0, m.index - 50), m.index + m[0].length + 50).trim() });
}
const commits = repoCommits(hexByPage.map((h) => h.tok));
for (const h of hexByPage) if (commits.has(h.tok)) hits.push({ page: h.page, rule: "repository commit hash", match: h.tok, ctx: h.ctx, ok: allowed(h.page, "repository commit hash", h.tok) });

const bad = hits.filter((h) => !h.ok);
for (const h of report ? hits : bad) console.log(`${h.ok ? "ALLOWED" : "HIT"} ${h.page} [${h.rule}] "${h.match}" … ${h.ctx}`);
const byRule = Object.entries(bad.reduce((a, h) => ((a[h.rule] = (a[h.rule] ?? 0) + 1), a), {}));
console.log(`site-text-audit: ${scanned} pages, ${bad.length} hits${byRule.length ? ` (${byRule.map(([k, v]) => `${k} ${v}`).join(", ")})` : ""}, ${hits.length - bad.length} allowlisted`);
if (!report && bad.length) {
  console.log("SITE TEXT AUDIT FAILED");
  process.exit(1);
}
console.log(report ? "SITE TEXT AUDIT REPORT" : "SITE TEXT AUDIT PASSED");
