// Screenshots of the built site for visual review (not a test): landing, docs pages and the demo's
// first screen at 1440 px and 375 px. Usage: node scripts/shots.mjs [outDir] (after pnpm build:site).
import puppeteer from "puppeteer-core";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const out = path.resolve(process.argv[2] ?? path.join(repo, ".localenv/tmp/design-shots"));
mkdirSync(out, { recursive: true });
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = 3921;
const server = await serve(port);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-first-run"] });
const pages = (process.env.SHOT_PAGES ?? "/,/docs/,/docs/guides/transfer/,/docs/overview/what-is-pqcb/,/docs/security/status/,/docs/design/implementation-design/,/demo,/demo?scene=5").split(",");
try {
  const page = await browser.newPage();
  for (const w of [1440, 375]) {
    await page.setViewport({ width: w, height: w === 375 ? 812 : 900, isMobile: w === 375 });
    for (const p of pages) {
      await page.goto(`http://127.0.0.1:${port}${p}`, { waitUntil: "networkidle0" });
      await new Promise((r) => setTimeout(r, 400));
      const name = (p.replace(/[/?=]+/g, "_").replace(/^_|_$/g, "") || "landing") + `-${w}.png`;
      await page.screenshot({ path: path.join(out, name), fullPage: !process.env.SHOT_VIEWPORT });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      console.log(name, over > 1 ? `OVERFLOW ${over}px` : "ok");
    }
  }
} finally {
  await browser.close();
  server.close();
}
