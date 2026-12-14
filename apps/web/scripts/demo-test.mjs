// Phase 5 acceptance: drive every /demo scene in a real browser against the running localnet
// (pnpm validator) and auditor service (pnpm auditor). Real scenes must produce transactions;
// the three views must agree on the amount; every attack must be rejected with a landed,
// failed transaction.
//
// Usage: pnpm --filter @pqcb/web build && pnpm --filter @pqcb/web test:demo
import puppeteer from "puppeteer-core";
import { existsSync, mkdirSync, rmSync } from "node:fs";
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
const port = 3918;
const server = await serve(port);
const profile = path.join(repo, ".localenv/tmp/chrome-demo-profile");
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: profile, args: ["--no-first-run", "--no-default-browser-check"] });
let failed = false;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`);
  if (!ok) failed = true;
};
try {
  const page = await browser.newPage();
  page.on("console", (m) => m.type() === "error" && console.log("[browser]", m.text()));
  await page.goto(`http://127.0.0.1:${port}/demo`, { waitUntil: "networkidle0" });
  const text = await page.evaluate(() => document.body.innerText);
  check("proposal badge", text.includes("Proposal · devnet demo · not audited"));
  check("fallback labels", text.includes("Verification: off-chain attestation (demo only)") && text.includes("Authority: classical keypair (localnet)") && text.includes("Demo key shares"));

  const step = async (scene, testid, timeout = 300_000) => {
    await page.click(`[data-testid=scene-${scene}]`);
    await page.waitForSelector(`[data-testid=${testid}]:not([disabled])`, { timeout: 60_000 });
    const t0 = Date.now();
    await page.click(`[data-testid=${testid}]`);
    await page.waitForSelector("[data-testid=busy]", { timeout: 10_000 }).catch(() => undefined);
    await page.waitForFunction(() => !document.querySelector("[data-testid=busy]"), { timeout, polling: 250 });
    const err = await page.$eval("[data-testid=error]", (e) => e.textContent).catch(() => null);
    check(`scene ${scene}: ${testid}`, !err, err ?? `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (err) throw new Error(err);
  };

  await step(0, "connect");
  await step(0, "pool");
  await step(3, "configure");
  const words = await page.$$eval("[data-testid=words] li", (l) => l.length);
  check("24-word backup shown", words === 24, String(words));
  await step(3, "deposit");
  await step(3, "apply-alice");
  await step(4, "transfer");
  const chunkLinks = await page.$$eval("a[href*='explorer']", (a) => a.length);
  check("explorer links for chunk txs", chunkLinks > 50, String(chunkLinks));
  await step(5, "views");
  const recipient = await page.$eval("[data-testid=view-recipient]", (e) => e.textContent);
  const auditor = await page.$eval("[data-testid=view-auditor]", (e) => e.textContent);
  check("recipient view = 250000", recipient === "250000", recipient);
  check("auditor view = 250000", auditor === "250000", auditor);
  const supply = await page.evaluate(() => document.body.innerText.includes("✓ supply check"));
  check("auditor supply check ticks", supply);
  await step(6, "apply-bob");
  const bal = await page.$eval("[data-testid=bob-balance]", (e) => e.textContent);
  check("Bob balance after apply", bal.includes("250,000"), bal);
  for (const a of ["tamperedProof", "replay", "redirect", "drain", "tooFast"]) {
    await step(7, `attack-${a}`);
    const r = await page.$eval(`[data-testid=attack-result-${a}]`, (e) => e.innerText);
    check(`attack ${a} rejected on-chain`, r.includes("✓ rejected") && r.includes("failed transaction"), r.replace(/\s+/g, " "));
  }
  await page.click("[data-testid=scene-8]");
  const bill = await page.evaluate(() => document.body.innerText);
  check("bill shows projection label", bill.includes("Projection"));
  await page.click("[data-testid=scene-2]");
  const qday = await page.evaluate(() => document.body.innerText);
  check("Q-day scene labelled Simulation", qday.includes("Simulation"));
  await page.setViewport({ width: 375, height: 800 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("no horizontal overflow at 375 px", !overflow);
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? "DEMO TEST FAILED" : "DEMO TEST PASSED");
process.exit(failed ? 1 : 0);
