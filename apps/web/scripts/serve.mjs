// Minimal static server for the exported site (apps/web/out). Serves .wasm as application/wasm.
// Usage: node scripts/serve.mjs [port]   (binds 127.0.0.1 only)
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../out");
const port = Number(process.argv[2] ?? process.env.PORT ?? 3000);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".gif": "image/gif",
};

async function resolveFile(urlPath) {
  const clean = path.normalize(decodeURIComponent(urlPath.split("?")[0])).replace(/^(\.\.[/\\])+/, "");
  const base = path.join(root, clean);
  if (!base.startsWith(root)) return null;
  for (const cand of [base, `${base}.html`, path.join(base, "index.html")]) {
    try {
      if ((await stat(cand)).isFile()) return cand;
    } catch {}
  }
  return null;
}

export function serve(p = port) {
  const server = createServer(async (req, res) => {
    const f = await resolveFile(req.url ?? "/");
    if (!f) {
      const nf = await resolveFile("/404");
      res.writeHead(404, { "content-type": types[".html"] });
      res.end(nf ? await readFile(nf) : "not found");
      return;
    }
    res.writeHead(200, { "content-type": types[path.extname(f)] ?? "application/octet-stream" });
    res.end(await readFile(f));
  });
  return new Promise((resolve) => server.listen(p, "127.0.0.1", () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await serve();
  console.log(`serving ${root} on http://127.0.0.1:${port}`);
}
