// Copy the browser WASM build of the pqcb core into public/wasm (served as static files).
import { cpSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "../../../sdk/wasm/web");
const dst = path.resolve(here, "../public/wasm");
if (!existsSync(src)) {
  console.error(`missing ${src}: run \`pnpm build:wasm\` at the repo root first`);
  process.exit(1);
}
mkdirSync(dst, { recursive: true });
for (const f of ["pqcb_prover.js", "pqcb_prover_bg.wasm"]) cpSync(path.join(src, f), path.join(dst, f));
console.log(`copied pqcb WASM core to ${dst}`);
