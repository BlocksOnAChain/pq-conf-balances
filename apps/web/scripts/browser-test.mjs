// Phase 3 acceptance: a real browser proves a transfer in the WASM Web Worker, and both the
// recipient and the auditor decrypt the right amount. Uses the system Chrome via puppeteer-core
// (no browser download). Writes the measured browser prove times into bench/results.json.
//
// Usage: pnpm --filter @pqcb/web build && pnpm --filter @pqcb/web test:browser
import puppeteer from "puppeteer-core";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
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
const port = 3917;
const server = await serve(port);
const profile = path.join(repo, ".localenv/tmp/chrome-profile");
mkdirSync(profile, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: profile, args: ["--no-first-run", "--no-default-browser-check"] });
let failed = false;
try {
  const page = await browser.newPage();
  page.on("console", (m) => console.log("[browser]", m.text()));
  await page.goto(`http://127.0.0.1:${port}/lab`, { waitUntil: "networkidle0" });
  const badge = await page.$eval("[data-testid=badge]", (e) => e.textContent);
  if (!badge.includes("Proposal · devnet demo · not audited")) throw new Error("badge missing");
  const amount = "123457";
  await page.goto(`http://127.0.0.1:${port}/lab?amount=${amount}`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.body.dataset.hydrated === "1");
  await page.waitForFunction((a) => document.querySelector("[data-testid=amount]").value === a, {}, amount);
  await page.click("[data-testid=run-all]");
  await page.waitForFunction(() => window.__pqcbLab?.done === true, { timeout: 300_000 });
  const lab = await page.evaluate(() => window.__pqcbLab);
  if (lab.error) throw new Error(lab.error);
  const r = lab.result;
  console.log(JSON.stringify(r, null, 2));
  const ua = await browser.version();
  const checks = {
    "proof verifies": r.verified,
    "recipient decrypts the amount": r.recipientAmount === amount,
    "auditor decrypts the amount": r.auditorAmount === amount,
    "auditor key matches A": r.auditorKeyMatchesA,
    "note opens cm": r.noteOpensCm,
  };
  for (const [k, v] of Object.entries(checks)) {
    console.log(`${v ? "PASS" : "FAIL"} ${k}`);
    if (!v) failed = true;
  }
  if (!failed) {
    const resultsPath = path.join(repo, "bench/results.json");
    const res = JSON.parse(readFileSync(resultsPath, "utf8"));
    res.instructions ??= {};
    for (const k of ["transfer", "apply", "withdraw"]) {
      res.instructions[k] ??= {};
      res.instructions[k].prove_ms_wasm = r.timings[k];
    }
    res.wasm_prover = {
      browser: ua,
      measured_at: new Date().toISOString(),
      source: "apps/web/scripts/browser-test.mjs (/lab page, Web Worker, single thread)",
      transfer_proof_bytes: r.proofBytes,
    };
    writeFileSync(resultsPath, JSON.stringify(res, null, 2) + "\n");
    console.log(`wrote prove_ms_wasm to ${resultsPath}`);
  }
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
