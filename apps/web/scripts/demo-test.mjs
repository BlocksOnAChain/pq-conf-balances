// Phase 5 acceptance: drive every /demo scene in a real browser. Real scenes must produce
// transactions; the three views must agree on the amount; every attack must be rejected with a
// landed, failed transaction.
//
// Localnet: pnpm --filter @pqcb/web build && pnpm --filter @pqcb/web test:demo
//   (against pnpm validator + pnpm auditor, serving apps/web/out locally)
// Deployed devnet site: PQCB_SITE_URL=https://<site> pnpm --filter @pqcb/web test:demo
//   (burner funded by the site's faucet; at the end the leftover SOL is returned to the faucet and
//   the run's cost is printed). Each run uses one faucet payout for this IP.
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
const SITE = process.env.PQCB_SITE_URL?.replace(/\/$/, "");
const server = SITE ? null : await serve(port);
const base = SITE ?? `http://127.0.0.1:${port}`;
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
  await page.goto(`${base}/demo`, { waitUntil: "networkidle0" });
  const text = await page.evaluate(() => document.body.innerText);
  check("proposal badge", text.includes("Proposal · devnet demo · not audited"));
  check("fallback labels", text.includes("Verification: off-chain attestation (demo only)") && text.includes("Authority: classical keypair (demo)") && text.includes("Demo key shares"));

  // Optional screenshots of each state for visual review: PQCB_SHOTS=<dir>.
  const SHOTS = process.env.PQCB_SHOTS;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const shot = async (name) => {
    if (!SHOTS) return;
    for (const w of [1440, 375]) {
      // Width only: changing isMobile would reload the page and lose the scene's state.
      await page.setViewport({ width: w, height: w === 375 ? 812 : 900 });
      await new Promise((r) => setTimeout(r, 250));
      await page.screenshot({ path: path.join(SHOTS, `demo-${name}-${w}.png`), fullPage: true });
    }
    await page.setViewport({ width: 1280, height: 900 });
  };
  const disabled = (sel) => page.$eval(sel, (e) => e.disabled).catch(() => null);
  const heading = () => page.$eval("main h1", (e) => e.textContent);

  // Locking (D-026): dependent scenes are disabled until the previous one is done, and a direct
  // link to a locked scene lands on the next unfinished step with a notice.
  for (const k of [3, 4, 5, 6, 7]) check(`scene ${k} locked before Connect`, (await disabled(`[data-testid=scene-${k}]`)) === true);
  for (const k of [1, 2, 8]) check(`explainer scene ${k} open before Connect`, (await disabled(`[data-testid=scene-${k}]`)) === false);
  check("pool locked before burner", (await disabled("[data-testid=pool]")) === true);
  await page.click("[data-testid=scene-4]").catch(() => undefined);
  check("clicking a locked scene does nothing", (await heading()) === "Connect", await heading());
  check("configure cannot be reached early", (await page.$("[data-testid=configure]")) === null);
  await shot("0-start");
  await page.goto(`${base}/demo?scene=5`, { waitUntil: "networkidle0" });
  const notice = await page.$eval("[data-testid=notice]", (e) => e.textContent).catch(() => null);
  check("direct link to a locked scene lands on the next unfinished step", (await heading()) === "Connect" && !!notice, notice ?? "no notice");
  await shot("0-locked-link");
  await page.click("[data-testid=scene-1]");
  check("explainer scene 1 opens", (await heading()) === "Today's design");
  await shot("1-todays-design");
  await page.click("[data-testid=scene-2]");
  await shot("2-qday");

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

  const devnet = text.includes("Solana devnet");
  console.log(`site ${base} — ${devnet ? "devnet" : "localnet"} build`);
  await step(0, "connect", 120_000);
  const faucetTerms = devnet ? await page.$eval("[data-testid=faucet-terms]", (e) => e.textContent).catch(() => null) : null;
  if (devnet) check("faucet terms shown", !!faucetTerms, faucetTerms ?? "");
  check("scene 3 still locked before the pool", (await disabled("[data-testid=scene-3]")) === true);
  await step(0, "pool");
  await shot("0-done");
  await page.click("[data-testid=scene-3]");
  check("deposit locked before configure", (await disabled("[data-testid=deposit]")) === true);
  check("apply locked before configure", (await disabled("[data-testid=apply-alice]")) === true);
  check("scene 4 locked before set up", (await disabled("[data-testid=scene-4]")) === true);
  await shot("3-start");
  await step(3, "configure");
  const words = await page.$$eval("[data-testid=words] li", (l) => l.length);
  check("24-word backup shown", words === 24, String(words));
  await step(3, "deposit");
  await step(3, "apply-alice");
  await shot("3-done");
  check("scene 5 locked before the transfer", (await disabled("[data-testid=scene-5]")) === true);
  await step(4, "transfer");
  await shot("4-done");
  const chunkLinks = await page.$$eval("a[href*='explorer']", (a) => a.length);
  check("explorer links for chunk txs", chunkLinks > (devnet ? 15 : 50), String(chunkLinks));
  if (devnet) check("explorer links point at devnet", await page.$$eval("a[href*='explorer']", (a) => a.every((x) => x.href.includes("cluster=devnet"))));
  await step(5, "views");
  const recipient = await page.$eval("[data-testid=view-recipient]", (e) => e.textContent);
  const auditor = await page.$eval("[data-testid=view-auditor]", (e) => e.textContent);
  check("recipient view = 250000", recipient === "250000", recipient);
  check("auditor view = 250000", auditor === "250000", auditor);
  const supply = await page.evaluate(() => document.body.innerText.includes("✓ supply check"));
  check("auditor supply check ticks", supply);
  await shot("5-done");
  await step(6, "apply-bob");
  await shot("6-done");
  const bal = await page.$eval("[data-testid=bob-balance]", (e) => e.textContent);
  check("Bob balance after apply", bal.includes("250,000"), bal);
  for (const a of ["tamperedProof", "replay", "redirect", "drain", "tooFast"]) {
    await step(7, `attack-${a}`);
    const r = await page.$eval(`[data-testid=attack-result-${a}]`, (e) => e.innerText);
    check(`attack ${a} rejected on-chain`, r.includes("✓ rejected") && r.includes("failed transaction"), r.replace(/\s+/g, " "));
  }
  await shot("7-done");
  await page.click("[data-testid=scene-8]");
  const bill = await page.evaluate(() => document.body.innerText);
  check("bill shows projection label", bill.includes("Projection"));
  if (devnet) {
    await step(8, "return-sol");
    const returned = Number((await page.$eval("[data-testid=returned]", (e) => e.textContent)).replace(/\D/g, ""));
    const funded = Number(/([\d.]+) devnet SOL per burner/.exec(faucetTerms ?? "")?.[1] ?? NaN) * 1e9;
    check("leftover SOL returned to the faucet", returned > 0, `${returned} lamports`);
    console.log(`DEVNET RUN COST ${funded - returned} lamports (funded ${funded}, returned ${returned})`);
  }
  await shot("8-bill");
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
  server?.close();
}
console.log(failed ? "DEMO TEST FAILED" : "DEMO TEST PASSED");
process.exit(failed ? 1 : 0);
