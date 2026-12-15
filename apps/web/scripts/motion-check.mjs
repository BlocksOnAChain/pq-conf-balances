// prefers-reduced-motion check for the landing page and demo (static export).
import puppeteer from "puppeteer-core";
import { serve } from "./serve.mjs";
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const server = await serve(3922);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
let failed = false;
try {
  const page = await browser.newPage();
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  for (const p of ["/", "/demo"]) {
    await page.goto(`http://127.0.0.1:3922${p}`, { waitUntil: "networkidle0" });
    const r = await page.evaluate(() => {
      const moving = [...document.querySelectorAll("*")].filter((e) => {
        const s = getComputedStyle(e);
        const anim = s.animationName !== "none" && s.display !== "none";
        const trans = s.transitionDuration.split(",").some((d) => parseFloat(d) > 0);
        return anim || trans;
      });
      return { moving: moving.length, sample: moving.slice(0, 3).map((e) => e.className.toString().slice(0, 60)) };
    });
    console.log(`${r.moving === 0 ? "PASS" : "FAIL"} ${p}: elements with animation/transition under reduced motion = ${r.moving}`, r.sample.join(" | "));
    if (r.moving) failed = true;
  }
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
