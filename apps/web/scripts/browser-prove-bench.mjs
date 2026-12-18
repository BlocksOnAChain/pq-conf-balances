// Browser (WASM, Web Worker) prove times for transfer, apply, withdraw on the
// /lab page, the same flow as browser-test.mjs, repeated RUNS times in fresh pages. Also samples
// the resident memory (RSS, from `ps`) of the whole Chrome process tree every 50 ms and reports
// the peak, as a proxy for peak prover memory. Writes nothing into bench/results.json; prints JSON.
//
// Usage: pnpm --filter @pqcb/web build && node apps/web/scripts/browser-prove-bench.mjs <label> [runs]
import puppeteer from "puppeteer-core";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { serve } from "./serve.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const label = process.argv[2] ?? "run";
const runs = Number(process.argv[3] ?? 3);
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const port = Number(process.env.PQCB_BENCH_PORT ?? 3961);
const server = await serve(port);
const profile = path.join(repo, ".localenv/tmp/bench-chrome-profile");
mkdirSync(profile, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: profile, args: ["--no-first-run", "--no-default-browser-check"] });
const root = browser.process().pid;
const ua = await browser.version();

/** Sum of RSS (KiB) over the Chrome process tree rooted at `root`. */
function treeRssKiB() {
  const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8" });
  const rows = out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map();
  for (const [pid, ppid] of rows) (kids.get(ppid) ?? kids.set(ppid, []).get(ppid)).push(pid);
  const rss = new Map(rows.map(([pid, , r]) => [pid, r]));
  let sum = 0;
  const st = [root];
  while (st.length) {
    const p = st.pop();
    sum += rss.get(p) ?? 0;
    st.push(...(kids.get(p) ?? []));
  }
  return sum;
}

const results = [];
try {
  for (let i = 0; i < runs; i++) {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/lab?amount=123457`, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => document.body.dataset.hydrated === "1");
    const idle = treeRssKiB();
    let peak = idle;
    const timer = setInterval(() => { try { peak = Math.max(peak, treeRssKiB()); } catch {} }, 50);
    await page.click("[data-testid=run-all]");
    await page.waitForFunction(() => window.__pqcbLab?.done === true, { timeout: 600_000 });
    clearInterval(timer);
    const lab = await page.evaluate(() => window.__pqcbLab);
    if (lab.error) throw new Error(lab.error);
    const r = lab.result;
    const row = { run: i, timings_ms: r.timings, verified: r.verified, transfer_proof_bytes: r.proofBytes, rss_idle_kib: idle, rss_peak_kib: peak, rss_delta_kib: peak - idle };
    console.log(JSON.stringify(row));
    results.push(row);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
const out = { label, browser: ua, measured_at: new Date().toISOString(), source: "apps/web/scripts/browser-prove-bench.mjs (/lab, Web Worker, headless Chrome)", runs: results };
const dir = path.join(repo, "bench/stage1");
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, `browser-prove-${label}.json`), JSON.stringify(out, null, 2) + "\n");
console.log(`wrote bench/stage1/browser-prove-${label}.json`);
