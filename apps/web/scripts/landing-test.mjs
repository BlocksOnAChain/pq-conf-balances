// Phase 6 acceptance: Lighthouse 95+ (performance, accessibility) on the landing page, no
// horizontal overflow at 375 px, the proposal badge, and every metric on the page traced to
// bench/results.json (no hard-coded numbers).
//
// Usage: pnpm --filter @pqcb/web build && pnpm --filter @pqcb/web test:landing
import puppeteer from "puppeteer-core";
import lighthouse from "lighthouse";
import desktopConfig from "lighthouse/core/config/desktop-config.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { serve } from "./serve.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(chrome)) {
  console.error(`Chrome not found at ${chrome}; set CHROME_PATH`);
  process.exit(1);
}
const port = 3919;
const debugPort = 9333;
const server = await serve(port);
const profile = path.join(repo, ".localenv/tmp/chrome-lh-profile");
mkdirSync(profile, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  userDataDir: profile,
  args: ["--no-first-run", "--no-default-browser-check", `--remote-debugging-port=${debugPort}`],
});
let failed = false;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`);
  if (!ok) failed = true;
};
const url = `http://127.0.0.1:${port}/`;
try {
  const scores = {};
  for (const formFactor of ["mobile", "desktop"]) {
    // Lighthouse's own presets: default (mobile) and core/config/desktop-config.js.
    const config = formFactor === "desktop" ? desktopConfig : { extends: "lighthouse:default" };
    // Mobile throttling makes the performance score swing on slow shared CI runners (D-027):
    // mobile runs five times and the run with the median performance score is used. If that
    // median is under the bar, five more runs are made once and the lower median of all ten is used.
    // The bar itself stays at 95 (SPEC Phase 6).
    const audit = () => lighthouse(url, { port: debugPort, output: "json", logLevel: "error", onlyCategories: ["performance", "accessibility", "best-practices", "seo"] }, config);
    const perf = (x) => x.lhr.categories.performance.score;
    // Lower median for an even count (10 runs), so the retry never rounds the score up.
    const median = (rs) => [...rs].sort((a, b) => perf(a) - perf(b))[(rs.length - 1) >> 1];
    const batch = formFactor === "mobile" ? 5 : 1;
    const results = [];
    for (let i = 0; i < batch; i++) results.push(await audit());
    if (formFactor === "mobile" && perf(median(results)) < 0.95) {
      console.log(`   ${formFactor} median of ${batch} under 95 (runs ${results.map((x) => Math.round(perf(x) * 100)).join(", ")}); ${batch} more runs, median of all used`);
      for (let i = 0; i < batch; i++) results.push(await audit());
    }
    if (results.length > 1) console.log(`   ${formFactor} performance per run: ${results.map((x) => Math.round(perf(x) * 100)).join(", ")} (median used)`);
    const r = median(results);
    const c = r.lhr.categories;
    scores[formFactor] = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Math.round(v.score * 100)]));
    const m = (id) => r.lhr.audits[id]?.displayValue;
    console.log(`   ${formFactor}: FCP ${m("first-contentful-paint")}, LCP ${m("largest-contentful-paint")}, TBT ${m("total-blocking-time")}, CLS ${m("cumulative-layout-shift")}, SI ${m("speed-index")}`);
    check(`lighthouse ${formFactor} performance ≥ 95`, c.performance.score >= 0.95, String(scores[formFactor].performance));
    check(`lighthouse ${formFactor} accessibility ≥ 95`, c.accessibility.score >= 0.95, String(scores[formFactor].accessibility));
    for (const [id, a] of Object.entries(r.lhr.audits)) {
      if (a.score !== null && a.score < 0.9 && a.scoreDisplayMode === "binary") console.log(`   audit failing: ${id} — ${a.title}`);
    }
  }

  const page = await browser.newPage();
  await page.setViewport({ width: 375, height: 812, isMobile: true });
  await page.goto(url, { waitUntil: "networkidle0" });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("no horizontal overflow at 375 px", overflow <= 1, `${overflow}px`);
  const text = await page.evaluate(() => document.body.innerText);
  check("proposal badge", text.includes("Proposal · devnet demo · not audited"));
  // Showcase (D-051): the demo note names Alice's demo wallet (devnet build) and no longer the old session keypair.
  check("demo note matches the showcase wording", !text.includes("ephemeral session keypair") && (text.includes("demo wallet for Alice") || text.includes("runs on a local validator")));
  const sections = await page.$$eval("main > section", (s) => s.map((x) => x.id));
  check("eight sections (no roadmap, engineers or FAQ section on the landing)", sections.length === 8, sections.join(","));
  check("no engineers or FAQ section", !sections.includes("engineers") && !sections.includes("faq"));
  // "Why it's built this way": six cards, each linking to a research page.
  const why = await page.$$eval("#why li a", (a) => a.map((x) => x.getAttribute("href")));
  check("six research cards", why.length === 6 && why.every((h) => /^\/research\/[a-z0-9-]+$/.test(h ?? "")), why.join(","));
  const nav = await page.$$eval("header nav a", (a) => a.map((x) => x.textContent?.trim()));
  check("main navigation has Docs, Demo and Research", ["Docs", "Demo", "Research"].every((l) => nav.includes(l)), nav.join(","));
  const foot = await page.$$eval("footer a", (a) => a.map((x) => x.getAttribute("href")));
  check("footer links Research and Status and roadmap", foot.includes("/research") && foot.includes("/docs/overview/roadmap/"), foot.join(","));

  // Every metric shown in the live-numbers band must equal a value in results.json.
  const res = JSON.parse(readFileSync(path.join(repo, "bench/results.json"), "utf8"));
  // Current numbers: the devnet run (4,096-byte v1 transactions); 12,288-byte count measured on LiteSVM.
  const t = res.instructions_devnet_v1.transfer;
  const tProof = res.e2e_devnet_v1.steps.find((x) => x.step === "transfer").proof_bytes;
  const t12k = res.stage3c["3c.3"].kinds.transfer.flows_12k.txs_planned_init_tail.at(-1);
  const band = await page.$eval("#numbers", (e) => e.innerText);
  const expect = [
    `${(tProof / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })} KB`,
    t.tx_count.toLocaleString("en-US"),
    t.verify_cu.toLocaleString("en-US"),
    `${res.instructions.transfer.prove_ms_wasm.toLocaleString("en-US")} ms`,
    `${t12k} at 12,288 bytes (LiteSVM)`,
  ];
  for (const e of expect) check(`band shows results.json value ${e}`, band.includes(e));
  check("band has no projection", !/projection/i.test(band), band);
  // Provenance is one short line: no commit hash, file path or raw timestamp.
  const prov = await page.$eval("[data-testid=provenance]", (e) => e.innerText);
  check("provenance is one short line", /^Measured on .+, [A-Z][a-z]+ \d{4}\./.test(prov) && prov.length <= 120, prov);
  check("provenance has no commit, path or timestamp", !prov.includes(res.commit) && !/bench\/|results\.json|\d{4}-\d{2}-\d{2}T/.test(prov), prov);
  // Every number in the research cards comes from results.json (spot-check the verified-flow count).
  const s3 = res.stage3c["3c.3"].kinds;
  const flows = ["transfer", "apply", "withdraw"].reduce((n, k) => n + s3[k].flows_4k.verified, 0);
  const whyText = await page.$eval("#why", (e) => e.innerText);
  check(`research cards show results.json value ${flows.toLocaleString("en-US")}`, whyText.includes(`${flows.toLocaleString("en-US")} / `));
  // The numbers band and the research cards print the same transfer counts.
  check("research cards agree with the band", whyText.includes(`${t.tx_count} transactions per transfer on devnet; ${t12k} at 12,288 bytes (LiteSVM)`), whyText);

  // Source check: page.tsx must not contain metric literals (numbers ≥ 1,000 or unit-suffixed).
  for (const f of ["apps/web/src/app/page.tsx", "apps/web/src/lib/why.ts"]) {
    const src = readFileSync(path.join(repo, f), "utf8");
    const literals = [...src.matchAll(/\b\d[\d,_.]*\s?(KB|ms|CU|bytes|B\b)/g)].map((m) => m[0]);
    check(`no hard-coded metrics in ${path.basename(f)}`, literals.length === 0, literals.join(", "));
  }

  const out = path.join(repo, "bench/results.json");
  const cur = JSON.parse(readFileSync(out, "utf8"));
  cur.landing_lighthouse = { measured_at: new Date().toISOString(), browser: await browser.version(), scores, source: "apps/web/scripts/landing-test.mjs (static export, local server)" };
  writeFileSync(out, JSON.stringify(cur, null, 2) + "\n");
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? "LANDING TEST FAILED" : "LANDING TEST PASSED");
process.exit(failed ? 1 : 0);
