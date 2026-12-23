// Privacy scan of every shipped artifact: fails (exit 1) with file + match when one carries a local
// absolute path, the local username, a repo-local directory name, or something shaped like a
// private key or token. Run by `pnpm build:site` and `pnpm --filter @pqcb/docs test:site`.
//
// Scanned (when present): apps/web/out (the merged site), apps/docs/out, sdk/dist, every .wasm under
// sdk/wasm and apps/web/public/wasm, bench/results.json, and the program builds target/deploy*/*.so.
// Text files are scanned as UTF-8; binaries (.wasm, .so, images, fonts) by their printable runs of
// 6+ characters, like `strings -n 6`.
//
//   node scripts/privacy-scan.mjs [extra paths...]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rel = (p) => path.relative(repo, p) || p;

const roots = ["apps/web/out", "apps/docs/out", "sdk/dist", "sdk/wasm", "apps/web/public/wasm", "bench/results.json"].map((p) => path.join(repo, p));
const targetDir = path.join(repo, "target");
// Program builds: only the .so files (the *-keypair.json next to them are local deploy keys, never shipped).
if (existsSync(targetDir))
  for (const d of readdirSync(targetDir))
    if (d.startsWith("deploy") && statSync(path.join(targetDir, d)).isDirectory())
      for (const f of readdirSync(path.join(targetDir, d))) if (f.endsWith(".so")) roots.push(path.join(targetDir, d, f));
for (const extra of process.argv.slice(2)) roots.push(path.resolve(extra));

// The local username is a finding, except generic CI/build-machine names that also occur as words.
const GENERIC_USERS = new Set(["root", "runner", "vercel", "user", "node", "ubuntu", "admin", "build", "ci", "app", "home"]);
let user = "";
try {
  user = userInfo().username;
} catch {}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const RULES = [
  // Absolute home paths. /Users/runner/work/platform-tools/ is the public Anza platform-tools build
  // path inside the prebuilt Rust std of every SBF program (not local), so it is allowed.
  { name: "macOS home path", re: /\/Users\/(?!runner\/work\/platform-tools\/)(?!Shared\/)[A-Za-z0-9._-]+\//g },
  { name: "Linux home path", re: /\/home\/(?!runner\/work\/platform-tools\/)[a-z_][A-Za-z0-9._-]*\//g },
  { name: "Windows home path", re: /[A-Za-z]:\\{1,2}Users\\{1,2}[^\\"'\s]+/g },
  { name: "repo-local directory", re: /local_folder|\.localenv\/(?:cargo|rustup|home|worktrees|cache|devnet|tmp)\b/g },
  ...(user && user.length >= 4 && !GENERIC_USERS.has(user.toLowerCase()) ? [{ name: "local username", re: new RegExp(`\\b${esc(user)}\\b`, "gi") }] : []),
  // Secrets: a 64-byte JSON keypair array (solana-keygen format), GitHub tokens, API-key shapes, bearer tokens.
  { name: "64-byte keypair array", secret: true, re: /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/g },
  { name: "GitHub token", secret: true, re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g },
  { name: "sk- API key", secret: true, re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/g },
  { name: "Bearer token", secret: true, re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
  // A base58 string of Ed25519 secret-key length (64 bytes: 86-88 characters) under a key-like name.
  // (Transaction signatures have the same length, so a bare 88-character string is not flagged.)
  { name: "base58 secret key", secret: true, re: /["']?\w*(?:secret|private|keypair|seed)\w*["']?\s*[:=]\s*["'`][1-9A-HJ-NP-Za-km-z]{86,88}["'`]/gi },
];

const TEXT = new Set([".html", ".htm", ".js", ".mjs", ".cjs", ".json", ".txt", ".css", ".map", ".md", ".ts", ".tsx", ".xml", ".svg", ".rsc", ".webmanifest", ".csv", ""]);

function* files(p) {
  if (!existsSync(p)) return;
  const st = statSync(p);
  if (st.isFile()) {
    yield p;
    return;
  }
  for (const e of readdirSync(p, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const q = path.join(p, e.name);
    if (e.isDirectory()) yield* files(q);
    else if (e.isFile()) yield q;
  }
}

/** Printable ASCII runs of at least 6 bytes (what `strings -n 6` prints), joined by newlines. */
function strings(buf) {
  const out = [];
  let start = -1;
  for (let i = 0; i <= buf.length; i++) {
    const c = i < buf.length ? buf[i] : 0;
    const printable = (c >= 0x20 && c < 0x7f) || c === 0x09;
    if (printable) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      if (i - start >= 6) out.push(buf.toString("latin1", start, i));
      start = -1;
    }
  }
  return out.join("\n");
}

const findings = [];
let scanned = 0;
const seen = new Set();
for (const root of roots) {
  for (const f of files(root)) {
    if (seen.has(f)) continue;
    seen.add(f);
    scanned++;
    const ext = path.extname(f).toLowerCase();
    const buf = readFileSync(f);
    const text = TEXT.has(ext) ? buf.toString("utf8") : strings(buf);
    for (const r of RULES) {
      r.re.lastIndex = 0;
      let m;
      while ((m = r.re.exec(text))) {
        const at = m.index;
        const ctx = text.slice(Math.max(0, at - 40), Math.min(text.length, at + m[0].length + 40)).replace(/\s+/g, " ");
        // Never print a secret-shaped match: rule and offset only.
        findings.push(r.secret ? { file: rel(f), rule: r.name, match: `(${m[0].length} chars at offset ${at}, not printed)`, ctx: "" } : { file: rel(f), rule: r.name, match: m[0].length > 120 ? `${m[0].slice(0, 117)}...` : m[0], ctx });
      }
    }
  }
}

const present = roots.filter((r) => existsSync(r)).map(rel);
console.log(`privacy scan: ${scanned} files in ${present.length} locations (${present.join(", ")})`);
if (findings.length) {
  const byFile = new Map();
  for (const x of findings) byFile.set(x.file, [...(byFile.get(x.file) ?? []), x]);
  for (const [file, xs] of byFile) {
    console.log(`FAIL ${file}: ${xs.length} match(es)`);
    for (const x of xs.slice(0, 5)) console.log(`  [${x.rule}] ${x.match.replaceAll(user || "\u0000", "<user>")}${x.ctx ? `  … ${x.ctx.replaceAll(user || "\u0000", "<user>")} …` : ""}`);
    if (xs.length > 5) console.log(`  … ${xs.length - 5} more`);
  }
  console.log(`PRIVACY SCAN FAILED: ${findings.length} match(es) in ${byFile.size} file(s)`);
  process.exit(1);
}
console.log("PRIVACY SCAN PASSED: no local paths, username, repo-local directories, keys or tokens");
