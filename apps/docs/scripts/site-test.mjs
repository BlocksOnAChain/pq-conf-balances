// Phase 7 acceptance for the docs site (after `pnpm build:site`): every page in the nav renders
// without the old proposal banner (D-043) and with the footer links; guide pages follow the template and have
// TS/Rust/CLI tabs and a cost table; Mermaid diagrams render; TypeDoc output exists and has no disclaimer; no
// horizontal overflow at 375 px; no console errors; every internal link resolves.
import puppeteer from "puppeteer-core";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const { serve } = await import(path.join(repo, "apps/web/scripts/serve.mjs"));
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = 3920;
const server = await serve(port);
const profile = path.join(repo, ".localenv/tmp/chrome-docs-profile");
mkdirSync(profile, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: profile, args: ["--no-first-run"] });
let failed = 0;
const check = (name, ok, extra = "") => {
  if (!ok) {
    failed++;
    console.log(`FAIL ${name}${extra ? ` (${extra})` : ""}`);
  }
  return ok;
};

const navSrc = readFileSync(path.join(repo, "apps/docs/src/lib/nav.ts"), "utf8");
const slugs = [...navSrc.matchAll(/slug: "([^"]+)"/g)].map((m) => m[1]);
const GUIDE_SECTIONS = ["Accounts", "Code", "On-chain vs private", "Cost", "Errors", "Next step"];
const base = `http://127.0.0.1:${port}`;
const links = new Set();
try {
  const sdkApi = path.join(repo, "apps/web/out/docs/sdk-api");
  check("typedoc output", existsSync(path.join(sdkApi, "index.html")));
  // D-043: the generated SDK reference carries no disclaimer either (file scan of the build output).
  const apiBanned = ["Proposal · devnet demo · not audited", "not audited", "research proposal", "not endorsed"];
  const apiFiles = existsSync(sdkApi) ? readdirSync(sdkApi, { recursive: true }).filter((f) => String(f).endsWith(".html")) : [];
  check("sdk-api html files found", apiFiles.length > 0, String(apiFiles.length));
  for (const f of apiFiles) {
    const html = readFileSync(path.join(sdkApi, String(f)), "utf8");
    const hits = apiBanned.filter((b) => html.includes(b));
    check(`sdk-api/${f} no banner`, hits.length === 0, hits.join(" / "));
  }
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  for (const slug of ["", ...slugs]) {
    const url = `${base}/docs/${slug ? `${slug}/` : ""}`;
    errors.length = 0;
    const res = await page.goto(url, { waitUntil: "networkidle0" });
    const name = slug || "(docs home)";
    if (!check(`${name} loads`, res?.status() === 200, String(res?.status()))) continue;
    const text = await page.evaluate(() => document.body.innerText);
    // D-043: the docs site carries no proposal/demo/not-audited banner or badge (only the apps/web
    // demo site keeps its badge, checked by landing-test.mjs and demo-test.mjs).
    const html = await page.content();
    const banned = ["Proposal · devnet demo · not audited", "not audited", "research proposal", "not endorsed", 'data-testid="banner"'];
    const hits = banned.filter((b) => text.includes(b) || html.includes(b));
    check(`${name} no banner`, hits.length === 0, hits.join(" / "));
    const foot = await page.$$eval("footer a", (a) => a.map((x) => x.getAttribute("href")));
    check(`${name} footer links`, foot.includes("/docs/design/implementation-design/") && foot.includes("/docs/design/research-paper/"));
    if (slug.startsWith("guides/")) {
      const h2 = await page.$$eval("article h2", (h) => h.map((x) => x.textContent.trim()));
      for (const s of GUIDE_SECTIONS) check(`${name} section "${s}"`, h2.includes(s), h2.join(" | "));
      const tabs = await page.$$eval("[role=tab]", (t) => t.map((x) => x.textContent));
      const want = ["TypeScript", "Rust", "CLI"];
      check(`${name} code tabs`, want.every((w) => tabs.includes(w)), tabs.join(","));
      check(`${name} cost table with its one-line measurement note`, (await page.$$("[data-testid=measured]")).length > 0);
    }
    if (slug === "overview/how-it-works") {
      await page.waitForSelector("pre.mermaid svg", { timeout: 15000 }).catch(() => undefined);
      const svgs = await page.$$eval("pre.mermaid svg", (s) => s.filter((x) => !x.querySelector(".error-icon") && !x.textContent.includes("Syntax error")).length);
      check("how-it-works: two mermaid diagrams rendered without errors", svgs === 2, String(svgs));
    }
    for (const l of await page.$$eval("a[href^='/docs/'], a[href^='/research']", (a) => a.map((x) => x.getAttribute("href")))) links.add(l.split("#")[0]);
    check(`${name} no console errors`, errors.length === 0, errors.join(" / "));
  }
  // Research pages (web app, linked from the docs header and pages): each loads with the proposal
  // badge, no console errors, and its internal links are added to the link check below.
  const researchSrc = readFileSync(path.join(repo, "apps/web/src/lib/research.ts"), "utf8");
  const research = [...researchSrc.matchAll(/slug: "([a-z0-9-]+)"/g)].map((m) => `/research/${m[1]}`);
  check("research pages listed", research.length >= 10, String(research.length));
  for (const r of ["/research", ...research]) {
    errors.length = 0;
    const res = await page.goto(`${base}${r}`, { waitUntil: "networkidle0" });
    if (!check(`${r} loads`, res?.status() === 200, String(res?.status()))) continue;
    const text = await page.evaluate(() => document.body.innerText);
    check(`${r} proposal badge`, text.includes("Proposal · devnet demo · not audited"));
    check(`${r} no console errors`, errors.length === 0, errors.join(" / "));
    for (const l of await page.$$eval("a[href^='/docs/'], a[href^='/research']", (a) => a.map((x) => x.getAttribute("href")))) links.add(l.split("#")[0]);
  }
  for (const l of links) {
    const r = await fetch(`${base}${l}`);
    check(`link ${l}`, r.status === 200, String(r.status));
  }
  await page.setViewport({ width: 375, height: 800, isMobile: true });
  for (const slug of ["/docs/guides/transfer/", "/docs/reference/program-instructions/", "/docs/concepts/costs-and-limits/", "/research/transaction-count"]) {
    await page.goto(`${base}${slug}`, { waitUntil: "networkidle0" });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`375 px ${slug}`, over <= 1, `${over}px`);
  }
  console.log(`${slugs.length + 1} pages, ${links.size} internal links, ${apiFiles.length} sdk-api files checked`);
} catch (e) {
  console.error(e);
  failed++;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `DOCS SITE TEST FAILED (${failed})` : "DOCS SITE TEST PASSED");
process.exit(failed ? 1 : 0);
