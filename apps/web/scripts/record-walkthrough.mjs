// Records docs/walkthrough.gif from a real run of the site against localnet: landing page, the
// demo's scenes (real transactions), the attack lab, the bill, and a docs page. Needs
// `pnpm build:site`, `pnpm validator`, `pnpm auditor`, and ffmpeg on PATH.
//
// Usage: pnpm --filter @pqcb/web record:walkthrough
import puppeteer from "puppeteer-core";
import { mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { serve } from "./serve.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const frames = path.join(repo, ".localenv/tmp/walkthrough");
rmSync(frames, { recursive: true, force: true });
mkdirSync(frames, { recursive: true });
const profile = path.join(repo, ".localenv/tmp/chrome-gif-profile");
rmSync(profile, { recursive: true, force: true });
const port = 3921;
const server = await serve(port);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: profile, args: ["--no-first-run"], protocolTimeout: 1_800_000, defaultViewport: { width: 1280, height: 800 } });
let n = 0;
const page = await browser.newPage();
const shot = async (hold = 1) => {
  for (let i = 0; i < hold; i++) await page.screenshot({ path: path.join(frames, `f${String(n++).padStart(4, "0")}.png`) });
};
const base = `http://127.0.0.1:${port}`;
// Wait until the page has stopped scrolling (a step change smooth-scrolls; D-051).
const settle = () =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        let last = window.scrollY,
          still = 0,
          frames = 0;
        const tick = () => {
          still = window.scrollY === last ? still + 1 : 0;
          last = window.scrollY;
          if (still >= 10 || ++frames > 600) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
const go = async (scene) => {
  await settle();
  await page.click(`[data-testid=scene-${scene}]`);
  await settle();
};
const act = async (testid, hold = 2) => {
  await page.waitForSelector(`[data-testid=${testid}]:not([disabled])`, { timeout: 90_000 });
  await page.click(`[data-testid=${testid}]`);
  await page.waitForSelector("[data-testid=busy]", { timeout: 10_000 }).catch(() => undefined);
  await shot(1);
  await page.waitForFunction(() => !document.querySelector("[data-testid=busy]"), { timeout: 900_000, polling: 250 });
  const err = await page.$("[data-testid=error]");
  if (err) throw new Error(await page.$eval("[data-testid=error]", (e) => e.textContent));
  await shot(hold);
};
const step = async (scene, testid, hold = 2) => {
  await go(scene);
  await act(testid, hold);
};
try {
  await page.goto(`${base}/`, { waitUntil: "networkidle0" });
  await shot(3);
  await page.evaluate(() => document.querySelector("#numbers")?.scrollIntoView());
  await shot(3);
  await page.goto(`${base}/demo`, { waitUntil: "networkidle0" });
  await shot(1);
  await step(0, "connect", 1);
  await step(0, "pool", 2);
  await go(1);
  await shot(1);
  await page.click("[data-testid=state-crqc]");
  await shot(2);
  await step(2, "configure", 2);
  await page.type("[data-testid=passphrase]", "walkthrough passphrase");
  await act("backup", 1);
  await act("deposit", 1);
  await act("apply-alice", 1);
  // Transfer: capture progress while proving and uploading.
  await go(3);
  await page.click("[data-testid=transfer]");
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 2500));
    await shot(1);
  }
  await page.waitForFunction(() => !document.querySelector("[data-testid=busy]"), { timeout: 300_000, polling: 250 });
  await shot(2);
  await step(4, "views", 3);
  await step(5, "apply-bob", 2);
  await act("apply-bob2", 1);
  await step(6, "wipe", 1);
  await page.type("[data-testid=restore-passphrase]", "walkthrough passphrase");
  await act("restore", 2);
  await act("send-again", 1);
  await act("disclose", 2);
  await step(7, "attack-all", 3);
  // Withdraw and recover needs a real page reload mid-run (abandon); the GIF shows the step only.
  await go(8);
  await shot(3);
  await page.goto(`${base}/docs/guides/transfer/`, { waitUntil: "networkidle0" });
  await shot(3);
} finally {
  await browser.close();
  server.close();
}
const out = path.join(repo, "docs/walkthrough.gif");
const r = spawnSync(
  "ffmpeg",
  ["-y", "-loglevel", "error", "-framerate", "1", "-i", path.join(frames, "f%04d.png"), "-vf", "scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer", "-loop", "0", out],
  { stdio: "inherit" },
);
if (r.status !== 0) process.exit(1);
console.log(`wrote ${out} (${n} frames, 1 frame/s)`);
