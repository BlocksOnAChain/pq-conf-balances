// Phase 5 acceptance: drive every /demo step in a browser. On-chain steps must produce
// transactions; the three views must agree on the amount; every attack must be rejected with a
// landed, failed transaction. D-028 flow checks: every step (explainers included) is locked until
// the previous one is done, only the next action is enabled, a direct link to a locked step lands
// on the current step, completed steps show their recorded outcome on return, one-shot actions are
// not clickable once done (note 9), restart resets and locks, and every reference link returns 200.
//
// Localnet: pnpm build:site && pnpm --filter @pqcb/web test:demo
//   (against pnpm validator + pnpm auditor, serving apps/web/out locally)
// Deployed devnet site: PQCB_SITE_URL=https://<site> pnpm --filter @pqcb/web test:demo
//   (session keypair funded by the site's faucet; at the end the leftover SOL is returned to the
//   faucet and the run's cost is printed). Each run uses one faucet payout for this IP.
// PQCB_SHOTS=<dir> saves a screenshot of each state at 1440 and 375 px.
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
const ATTACKS = ["tamperedProof", "replay", "redirect", "drain", "tooFast"];
const LAST = 8;

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  page.on("console", (m) => m.type() === "error" && console.log("[browser]", m.text()));
  page.on("dialog", (d) => d.dismiss());
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await page.goto(`${base}/demo`, { waitUntil: "networkidle0" });
  const text = await page.evaluate(() => document.body.innerText);
  check("proposal badge", text.includes("Proposal · devnet demo · not audited"));
  check("fallback labels", text.includes("Verification: on-chain Plonky3 verifier (split across transactions)") && !text.includes("off-chain attestation") && text.includes("Authority: classical keypair (demo)") && text.includes("Demo key shares"));
  const devnet = text.includes("Solana devnet");
  console.log(`site ${base}: ${devnet ? "devnet" : "localnet"} build`);

  const SHOTS = process.env.PQCB_SHOTS;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const shot = async (name) => {
    if (!SHOTS) return;
    for (const w of [1440, 375]) {
      // Width only: changing isMobile would reload the page and lose the step's state.
      await page.setViewport({ width: w, height: w === 375 ? 812 : 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await new Promise((r) => setTimeout(r, 300));
      await page.screenshot({ path: path.join(SHOTS, `demo-${name}-${w}.png`), fullPage: true });
    }
    await page.setViewport({ width: 1280, height: 900 });
  };
  const disabled = (sel) => page.$eval(sel, (e) => e.disabled).catch(() => null);
  const exists = async (sel) => (await page.$(sel)) !== null;
  const heading = () => page.$eval("main h1", (e) => e.textContent);
  const lockedSteps = async () => {
    const out = [];
    for (let k = 0; k <= LAST; k++) if ((await disabled(`[data-testid=scene-${k}]`)) === true) out.push(k);
    return out;
  };
  const refs = new Set();
  const collectRefs = async () => (await page.$$eval("[data-testid=refs] a", (a) => a.map((x) => x.getAttribute("href")))).forEach((h) => refs.add(h));
  // A step change smooth-scrolls the step card to the top (D-030). Puppeteer clicks at an
  // element's coordinates, so a click during that scroll can land beside its target; wait until
  // the page has not scrolled for 10 animation frames.
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          let last = window.scrollY, still = 0, frames = 0;
          const tick = () => {
            still = window.scrollY === last ? still + 1 : 0;
            last = window.scrollY;
            if (still >= 10 || ++frames > 600) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
  const cont = async (expectHeading) => {
    await page.waitForSelector("[data-testid=continue]:not([disabled])", { timeout: 10_000 });
    await page.click("[data-testid=continue]");
    await page.waitForFunction((h) => document.querySelector("main h1")?.textContent === h, { timeout: 10_000 }, expectHeading);
    await settle();
    check(`${expectHeading}: focus moves to the step title`, await page.evaluate(() => document.activeElement?.id === "step-title"));
    await collectRefs();
  };
  // Click an action, wait for its inline status to come and go, fail on an error.
  const act = async (testid, timeout = 300_000) => {
    await page.waitForSelector(`[data-testid=${testid}]:not([disabled])`, { timeout: 60_000 });
    const t0 = Date.now();
    await page.click(`[data-testid=${testid}]`);
    await page.waitForSelector("[data-testid=busy]", { timeout: 10_000 }).catch(() => undefined);
    await page.waitForFunction(() => !document.querySelector("[data-testid=busy]"), { timeout, polling: 250 });
    const err = await page.$eval("[data-testid=error]", (e) => e.textContent).catch(() => null);
    check(`${await heading()}: ${testid}`, !err, err ?? `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (err) throw new Error(err);
  };

  // ---------------------------------------------------------------- fresh session: everything locked
  check("fresh: opens on step 0", (await heading()) === "Session", await heading());
  check("fresh: steps 1-8 locked, explainers included", JSON.stringify(await lockedSteps()) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8]), JSON.stringify(await lockedSteps()));
  // Stage 2b (D-047): a session saved by an older build (no format marker; Stage 2a keys and
  // channels) is discarded at load, so the demo starts at step 0 instead of resuming it.
  {
    const cl = devnet ? "devnet" : "localnet";
    const errs = [];
    const onErr = (e) => errs.push(e.message);
    page.on("pageerror", onErr);
    await page.evaluate((cl) => {
      localStorage.setItem(`pqcb-demo:${cl}:state`, JSON.stringify({ payer: "11".repeat(32), personas: { Alice: { ownerHex: "22".repeat(32), account: "11111111111111111111111111111111" } } }));
      localStorage.setItem(`pqcb-demo:${cl}:progress`, JSON.stringify({ connect: true, pool: true, configure: true }));
      localStorage.setItem(`${cl === "localnet" ? "pqcb-demo-wallet:" : "pqcb-demo-wallet:devnet:"}account:11111111111111111111111111111111`, "{}");
    }, cl);
    await page.reload({ waitUntil: "networkidle0" });
    await settle();
    const left = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("pqcb-demo")));
    const locked = await lockedSteps();
    page.off("pageerror", onErr);
    check("old saved session (before Stage 2b) is reset to step 0", errs.length === 0 && !left.some((k) => k.endsWith(":state") || k.endsWith(":progress") || k.includes("account:")) && JSON.stringify(locked) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8]), `left [${left}], locked ${JSON.stringify(locked)}, page errors ${errs.length}`);
  }
  check("fresh: only the first action is enabled", (await disabled("[data-testid=connect]")) === false && (await disabled("[data-testid=pool]")) === true);
  check("fresh: continue is disabled", (await disabled("[data-testid=continue]")) === true);
  check("fresh: no restart before anything ran", !(await exists("[data-testid=restart]")));
  await page.click("[data-testid=scene-4]").catch(() => undefined);
  check("clicking a locked step does nothing", (await heading()) === "Session", await heading());
  await collectRefs();
  await shot("0-fresh");
  await page.goto(`${base}/demo?scene=5`, { waitUntil: "networkidle0" });
  const notice = await page.$eval("[data-testid=notice]", (e) => e.textContent).catch(() => null);
  check("direct link to a locked step lands on the current step with a notice", (await heading()) === "Session" && !!notice, notice ?? "no notice");
  await shot("0-locked-link");

  // ---------------------------------------------------------------- 0 Session
  await act("connect", 120_000);
  // D-030: the faucet terms line was removed on purpose; the funded amount is read from the outcome.
  const fundedText = await page.$eval("[data-testid=outcome-connect]", (e) => e.textContent).catch(() => "");
  check("connect is not clickable once done", !(await exists("[data-testid=connect]")) && (await exists("[data-testid=outcome-connect]")));
  check("step 1 still locked before the pool", (await disabled("[data-testid=scene-1]")) === true);
  check("continue disabled until the step is done", (await disabled("[data-testid=continue]")) === true);
  await shot("0-mid");
  await act("pool");
  check("pool is not clickable once done", !(await exists("[data-testid=pool]")) && (await exists("[data-testid=outcome-pool]")));
  await shot("0-done");

  // ---------------------------------------------------------------- 1, 2 explainers
  await cont("Today's design");
  check("step 2 locked until step 1 is read", (await disabled("[data-testid=scene-2]")) === true);
  await shot("1-todays-design");
  await cont("Harvest now, decrypt later");
  check("step 2 labelled Simulation", (await page.evaluate(() => document.querySelector("main")?.innerText ?? "")).includes("Simulation"));
  check("step 3 locked until step 2 is read", (await disabled("[data-testid=scene-3]")) === true);
  check("step 2: continue needs the second state", (await disabled("[data-testid=continue]")) === true);
  const amt = () => page.$eval("[data-testid=t22-amount]", (e) => e.textContent);
  const pq = () => page.$eval("[data-testid=pq-amount]", (e) => e.textContent);
  check("step 2 today: both amounts hidden", (await amt()) === "hidden" && (await pq()) === "hidden", `${await amt()} / ${await pq()}`);
  await shot("2-today");
  await page.click("[data-testid=state-crqc]");
  check("step 2 CRQC: Token-2022 amount readable at once, proposal stays hidden", (await amt()) === "250,000" && (await pq()) === "hidden", `${await amt()} / ${await pq()}`);
  await shot("2-crqc");
  await page.click("[data-testid=state-today]");
  check("step 2 back to today hides it again", (await amt()) === "hidden");
  await cont("Account setup");

  // ---------------------------------------------------------------- 3 Account setup
  check("step 4 locked before set up", (await disabled("[data-testid=scene-4]")) === true);
  check("set up: only configure enabled", (await disabled("[data-testid=configure]")) === false && (await disabled("[data-testid=deposit]")) === true && (await disabled("[data-testid=apply-alice]")) === true);
  await act("configure");
  const words = await page.$$eval("[data-testid=words] li", (l) => l.length);
  check("24-word backup shown", words === 24, String(words));
  check("set up: only deposit enabled next", !(await exists("[data-testid=configure]")) && (await disabled("[data-testid=deposit]")) === false && (await disabled("[data-testid=apply-alice]")) === true);
  await shot("3-mid");
  await act("deposit");
  check("set up: only apply enabled next", !(await exists("[data-testid=deposit]")) && (await disabled("[data-testid=apply-alice]")) === false);
  await act("apply-alice");
  check("set up: apply not clickable once done", !(await exists("[data-testid=apply-alice]")) && (await exists("[data-testid=outcome-apply-alice]")));
  await shot("3-done");

  // ---------------------------------------------------------------- 4 Private transfer
  check("step 5 locked before the transfer", (await disabled("[data-testid=scene-5]")) === true);
  await cont("Private transfer");
  await act("transfer");
  check("transfer not clickable once done", !(await exists("[data-testid=transfer]")) && (await exists("[data-testid=outcome-transfer]")));
  const chunkLinks = await page.$$eval("a[href*='explorer']", (a) => a.length);
  check("explorer links for the transfer's transactions", chunkLinks > (devnet ? 15 : 50), String(chunkLinks));
  if (devnet) check("explorer links point at devnet", await page.$$eval("a[href*='explorer']", (a) => a.every((x) => x.href.includes("cluster=devnet"))));
  await shot("4-done");

  // ---------------------------------------------------------------- 5 Three views
  await cont("Three views");
  await act("views");
  const recipient = await page.$eval("[data-testid=view-recipient]", (e) => e.textContent);
  const auditor = await page.$eval("[data-testid=view-auditor]", (e) => e.textContent);
  check("recipient view = 250000", recipient === "250000", recipient);
  check("auditor view = 250000", auditor === "250000", auditor);
  check("auditor supply check ticks", ((await page.$eval("[data-testid=supply-check]", (e) => e.textContent).catch(() => "")) ?? "").includes("✓ Supply check"));
  await shot("5-done");

  // Revisit a completed step before the flow is complete: outcome as recorded, no action button.
  await page.click("[data-testid=scene-4]");
  check("revisit step 4: outcome shown as recorded", (await heading()) === "Private transfer" && (await exists("[data-testid=outcome-transfer]")) && !(await exists("[data-testid=transfer]")));
  // D-030: the review note was removed on purpose; the current step stays reachable from the stepper.
  check("revisit step 4: current step still reachable", (await disabled("[data-testid=scene-5]")) === false && (await page.$eval("[data-testid=scene-5]", (e) => e.dataset.state)) !== "locked");
  check("revisit: steps after the current one still locked", (await disabled("[data-testid=scene-7]")) === true);
  await shot("4-revisited");
  await page.click("[data-testid=scene-5]");

  // ---------------------------------------------------------------- 6 Apply
  await cont("Apply pending balance");
  await act("apply-bob");
  const bal = await page.$eval("[data-testid=bob-balance]", (e) => e.textContent);
  check("Bob balance after apply", bal.includes("250,000"), bal);
  check("apply not clickable once done", !(await exists("[data-testid=apply-bob]")));
  await shot("6-done");

  // ---------------------------------------------------------------- 7 Attack lab
  await cont("Attack lab");
  // D-031: attacks run in any order, one at a time, and each can be run again.
  const attackDisabled = () => Promise.all(ATTACKS.map((x) => disabled(`[data-testid=attack-${x}]`)));
  check("attack lab: all five attacks enabled once the step is open", (await attackDisabled()).every((d) => d === false), JSON.stringify(await attackDisabled()));
  // Run one attack; while it runs, every other attack button and the navigation must be disabled.
  const attack = async (a, label = a) => {
    await page.waitForSelector(`[data-testid=attack-${a}]:not([disabled])`, { timeout: 60_000 });
    const t0 = Date.now();
    await page.click(`[data-testid=attack-${a}]`);
    await page.waitForSelector("[data-testid=busy]", { timeout: 10_000 });
    // Read the busy marker and the lock state in one evaluate: an attack that fails at setup (the
    // queue-limit replay) can finish between separate reads, which made this check flaky (D-040).
    const lock = await page.evaluate((ids) => {
      const dis = (sel) => document.querySelector(sel)?.disabled ?? null;
      return { busy: !!document.querySelector("[data-testid=busy]"), others: ids.map((x) => dis(`[data-testid=attack-${x}]`)), nav: dis("[data-testid=continue]") === true && dis("[data-testid=scene-6]") === true };
    }, ATTACKS.filter((x) => x !== a));
    if (lock.busy) {
      check(`attack ${label}: other attacks disabled while it runs`, lock.others.every((d) => d === true), JSON.stringify(lock.others));
      check(`attack ${label}: navigation disabled while it runs`, lock.nav);
    } else {
      console.log(`NOTE attack ${label}: finished before the lock could be sampled (no lock check)`);
    }
    await page.waitForFunction(() => !document.querySelector("[data-testid=busy]"), { timeout: 300_000, polling: 250 });
    const err = await page.$eval("[data-testid=error]", (e) => e.textContent).catch(() => null);
    return { err, secs: ((Date.now() - t0) / 1000).toFixed(1) };
  };
  const attackRejected = async (a, label = a) => {
    const { err, secs } = await attack(a, label);
    check(`attack ${label}: no error`, !err, err ?? `${secs} s`);
    if (err) throw new Error(err);
    const r = await page.$eval(`[data-testid=attack-result-${a}]`, (e) => e.innerText);
    check(`attack ${label} rejected on-chain`, r.includes("✓ Rejected") && r.includes("Failed transaction"), r.replace(/\s+/g, " "));
    const link = await page.$$eval(`[data-testid=attack-result-${a}] a[href]`, (l) => l.map((x) => x.getAttribute("href")).find((h) => /\/tx\//.test(h ?? ""))).catch(() => null);
    if (link) console.log(`ATTACK TX ${label}: ${link}`);
  };
  const ORDER = ["drain", "replay", "tamperedProof", "tooFast", "redirect"];
  for (const [i, a] of ORDER.entries()) {
    await attackRejected(a);
    if (i < ORDER.length - 1) check(`after ${a}: continue still locked until all five ran`, (await disabled("[data-testid=continue]")) === true);
    if (i === 1) await shot("7-mid");
  }
  check("after all five: every attack can be run again", (await attackDisabled()).every((d) => d === false));
  // Repeats: a second replay (Alice's commitment and Bob's pending queue changed) and a second drain.
  await attackRejected("replay", "replay (2nd run)");
  await attackRejected("drain", "drain (2nd run)");
  if (!devnet) {
    // Reload: Alice's updated opening comes back from the wallet store; tamperedProof and tooFast
    // must still get their own errors (a stale C_old would give StaleCommitment instead).
    await page.reload({ waitUntil: "networkidle0" });
    await page.click("[data-testid=scene-7]");
    await page.waitForFunction(() => document.querySelector("main h1")?.textContent === "Attack lab", { timeout: 10_000 });
    await attackRejected("tooFast", "tooFast (after reload)");
    await attackRejected("tamperedProof", "tamperedProof (after reload)");
    // Bob's pending queue holds MAX_PENDING = 8 notes and replays stop one short (D-031): 7 in all.
    for (let k = 3; k <= 7; k++) await attackRejected("replay", `replay (run ${k})`);
    const full = await attack("replay", "replay (run 8, queue limit)");
    check("replay at Bob's queue limit: clear message, nothing sent", !!full.err && full.err.includes("no more replays can run"), full.err ?? "no error shown");
    await attackRejected("tamperedProof", "tamperedProof (Bob's queue at 7/8)");
    await attackRejected("redirect", "redirect (after queue full)");
  }
  await shot("7-done");

  // ---------------------------------------------------------------- 8 Cost summary: flow complete
  await cont("Cost summary");
  // D-030: projected columns sit in the technical disclosure, each with its Projection chip.
  await page.$eval("[data-testid=details-8]", (d) => (d.open = true));
  const bill = await page.evaluate(() => document.body.innerText);
  check("cost summary shows the projection label", bill.includes("Projection"));
  await page.waitForFunction(() => document.querySelector("[data-testid=progress]")?.textContent?.includes("Flow complete"), { timeout: 5000 }).catch(() => undefined);
  check("flow complete: every step open", (await lockedSteps()).length === 0, JSON.stringify(await lockedSteps()));
  await shot("8-complete");

  if (!devnet) {
    // Re-run an attack after completion (does not restart the demo).
    await page.click("[data-testid=scene-7]");
    await act("attack-tamperedProof");
    check("re-run after completion rejected again", (await page.$eval("[data-testid=attack-result-tamperedProof]", (e) => e.innerText)).includes("✓ Rejected"));
    await page.click("[data-testid=scene-8]");
  } else {
    await act("return-sol");
    const returnedText = await page.$eval("[data-testid=returned]", (e) => e.textContent);
    const returned = Number(/Returned ([\d,]+) lamports/.exec(returnedText)?.[1]?.replace(/,/g, "") ?? NaN);
    const funded = Number(/Funded with ([\d.]+) SOL/.exec(fundedText ?? "")?.[1] ?? NaN) * 1e9;
    check("leftover SOL returned to the faucet", returned > 0, `${returned} lamports`);
    console.log(`DEVNET RUN COST ${funded - returned} lamports (funded ${funded}, returned ${returned})`);
    check("return is not clickable once done", !(await exists("[data-testid=return-sol]")));
    await page.click("[data-testid=scene-7]");
    check("after returning SOL: attacks cannot be run", (await Promise.all(ATTACKS.map((x) => disabled(`[data-testid=attack-${x}]`)))).every((d) => d === true));
    await shot("7-after-return");
  }

  // Note 9: the user's path. After the whole flow, return to Apply: no Apply button, recorded outcome.
  await page.click("[data-testid=scene-6]");
  // Wait for the step to render instead of reading right after the click (same race as step 3 below).
  await page.waitForSelector("[data-testid=outcome-apply-bob]", { timeout: 10_000 }).catch(() => undefined);
  check("note 9: after completion Apply shows its outcome and cannot be clicked", (await exists("[data-testid=outcome-apply-bob]")) && !(await exists("[data-testid=apply-bob]")));
  await shot("6-revisited-complete");
  await page.click("[data-testid=scene-3]");
  // Wait for the step to render instead of reading right after the click (it raced once on devnet, D-040).
  const step3Outcomes = await page
    .waitForFunction(() => ["configure", "deposit", "apply-alice"].every((x) => document.querySelector(`[data-testid=outcome-${x}]`)), { timeout: 10_000, polling: 100 })
    .then(() => true)
    .catch(() => false);
  check("revisit step 3 after completion: all three outcomes shown", step3Outcomes);
  await page.click("[data-testid=scene-2]");
  check("revisit step 2: opens in the state last viewed", (await amt()) === "250,000");

  // Reference links: every one returns 200. Also: no element wider than the viewport at 375 px.
  for (const k of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
    await page.click(`[data-testid=scene-${k}]`);
    await collectRefs();
    await page.setViewport({ width: 375, height: 800 });
    await new Promise((r) => setTimeout(r, 150));
    const wide = await page.evaluate(() =>
      [...document.querySelectorAll("main *")].filter((e) => !e.closest(".overflow-x-auto, .overflow-auto, nav") && e.getBoundingClientRect().right > window.innerWidth + 1).length,
    );
    check(`step ${k}: nothing overflows at 375 px`, wide === 0, `${wide} elements`);
    await page.setViewport({ width: 1280, height: 900 });
  }
  for (const h of refs) {
    const url = new URL(h, base).href.replace(/#.*$/, "");
    const st = await fetch(url, { redirect: "follow" })
      .then((r) => r.status)
      .catch((e) => String(e));
    check(`reference link 200: ${h}`, st === 200, String(st));
  }

  await page.setViewport({ width: 375, height: 800 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check("no horizontal overflow at 375 px", !overflow);
  await page.setViewport({ width: 1280, height: 900 });

  // ---------------------------------------------------------------- restart: resets and locks
  await page.click("[data-testid=restart]");
  check("restart asks for confirmation", await exists("[data-testid=restart-dialog]"));
  await shot("restart-dialog");
  await page.click("[data-testid=restart-cancel]");
  check("cancel keeps progress", (await lockedSteps()).length === 0);
  await page.click("[data-testid=restart]");
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0", timeout: 60_000 }), page.click("[data-testid=restart-confirm]")]);
  await page.waitForSelector("main h1", { timeout: 15_000 });
  check("restart returns to step 0", (await heading()) === "Session", await heading());
  check("restart locks every other step", JSON.stringify(await lockedSteps()) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8]), JSON.stringify(await lockedSteps()));
  check("restart: step 0 action available again", (await disabled("[data-testid=connect]")) === false);
  await shot("after-restart");
} catch (e) {
  console.error(e);
  try {
    const pg = (await browser.pages()).at(-1);
    console.log("[page text at failure]", (await pg.evaluate(() => document.body.innerText)).slice(0, 600));
  } catch {}
  failed = true;
} finally {
  await browser.close();
  server?.close();
}
console.log(failed ? "DEMO TEST FAILED" : "DEMO TEST PASSED");
process.exit(failed ? 1 : 0);
