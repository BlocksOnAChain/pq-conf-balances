// Merge the docs static export into the web app's output so one static site serves
// / (landing), /demo, /lab and /docs (D-019). Run after both apps are built.
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = path.join(repo, "apps/web/out");
const docs = path.join(repo, "apps/docs/out");
for (const d of [web, docs]) if (!existsSync(d)) throw new Error(`missing ${d}; build apps first`);
rmSync(path.join(web, "docs"), { recursive: true, force: true });
// Next writes basePath assets under out/ (not out/docs), so copy the whole export into /docs.
cpSync(docs, path.join(web, "docs"), { recursive: true });
console.log(`merged ${docs} → ${path.join(web, "docs")}`);
