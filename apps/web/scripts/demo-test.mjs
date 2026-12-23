// Phase 5 acceptance, showcase (D-051): drive every /demo step in a browser. On-chain steps must
// produce transactions; each of Alice's actions must show "Wallet approvals: N" with
// the SDK's count (one-click: exactly 1); the three views must agree on the amount; a payment must
// land during Bob's Apply and stay pending; the restore must re-derive the channel; a disclosure
// must verify and its forgeries be refused; every attack must be rejected with a landed, failed
// transaction; an abandoned withdraw's rent must be recovered after a real page reload; a real
// withdraw must move tokens. D-028 flow checks: every step is locked until the previous one is
// done, only the next action is enabled, a direct link to a locked step lands on the current step,
// completed steps show their recorded outcome on return, one-shot actions are not clickable once
// done, restart resets and locks, and every reference link returns 200. Interrupted actions: a
// reload during the step 3 transfer closes what it left open on load and the transfer then runs;
// a restart after a failed upload closes the stranded accounts before forgetting the keys
// (localnet, or PQCB_DEMO_RESTART_RECOVERY=1 on devnet: it needs a second funded session).
//
// Localnet: pnpm build:site && pnpm --filter @pqcb/web test:demo
//   (against pnpm validator + pnpm auditor, serving apps/web/out locally)
// Devnet site: PQCB_SITE_URL=https://<site> pnpm --filter @pqcb/web test:demo
//   (Alice's demo wallet and the demo key are funded by the site's faucet: two payouts per run; at
//   the end the leftover SOL is returned to the faucet and the run's cost is printed).
// PQCB_SERVICE_URL=<url>    the service, when the site is served apart from it (local devnet round)
// PQCB_SHOTS=<dir>          screenshot of each state at 1440 and 375 px
// PQCB_DEMO_TIMED=1         the visitor's required path only (no extra checks, re-runs or revisits);
//                           prints the measured wall time of the full run (instant clicks)
// PQCB_DEMO_STOP_AFTER=<k>  stop after step k (iteration)
// PQCB_DEMO_REVISIT_LOOPS=n after the flow, revisit steps 5 and 2 n times (the flaky-check loop)
// PQCB_DEMO_RAW_CLICKS=1    with REVISIT_LOOPS: click the stepper without waiting for scrolling to
//                           stop (reproduces the old flaky "revisit step 3" check; evidence only)
import puppeteer from "puppeteer-core";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { serve } from "./serve.mjs";
import { BUF_DISC, BUF_REFUND_OFFSET, SESSION } from "@pqcb/sdk";
import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const chrome = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync(chrome)) {
  console.error(`Chrome not found at ${chrome}; set CHROME_PATH`);
  process.exit(1);
}
const port = Number(process.env.PQCB_DEMO_PORT ?? 3918);
const SITE = process.env.PQCB_SITE_URL?.replace(/\/$/, "");
const server = SITE ? null : await serve(port);
const base = SITE ?? `http://127.0.0.1:${port}`;
const profile = path.join(repo, ".localenv/tmp/chrome-demo-profile");
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: profile, args: ["--no-first-run", "--no-default-browser-check"], protocolTimeout: 1_800_000 }); // "Run all six" waits longer than the 180 s default
const TIMED = !!process.env.PQCB_DEMO_TIMED;
const STOP_AFTER = process.env.PQCB_DEMO_STOP_AFTER === undefined ? Infinity : Number(process.env.PQCB_DEMO_STOP_AFTER);
const LOOPS = Number(process.env.PQCB_DEMO_REVISIT_LOOPS ?? 0);
const RAW = !!process.env.PQCB_DEMO_RAW_CLICKS;
let failed = false;
let passes = 0;
let fails = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`);
  if (ok) passes++;
  else {
    fails++;
    failed = true;
  }
};
const ATTACKS = ["tamperedProof", "replay", "redirect", "drain", "tooFast", "payloadSwap"];
const LAST = 9;
const TITLES = ["Demo setup", "Why post-quantum", "Account setup", "Private transfer", "Three views", "Apply, with a payment mid-upload", "Restore and disclose", "Attack lab", "Withdraw and recover", "Cost summary"];
const ALL_BUT_0 = JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8, 9]);
class Stop extends Error {}
let devnet = false;
// Read-only RPC for on-chain checks (devnet: PQCB_RPC or the public endpoint).
const RPC = SITE ? (process.env.PQCB_RPC ?? "https://api.devnet.solana.com") : "http://127.0.0.1:8899";
const rpcCall = async (method, params) => {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
};
// The service's config: PQCB_SERVICE_URL/config when the site is served apart from its service (a local
// devnet round), else the site's /api/config (Vercel), else the localnet service.
const SERVICE = process.env.PQCB_SERVICE_URL?.replace(/\/$/, "");
const serviceConfig = async () => (await fetch(SERVICE ? `${SERVICE}/config` : SITE ? `${SITE}/api/config` : "http://127.0.0.1:8787/config")).json();
const lamportsOf = async (a) => (await rpcCall("getBalance", [a, { commitment: "confirmed" }])).value;
/** Verify sessions and proof buffers whose refund address is `wallet` (what the SDK's findRecoverable lists). */
const strandedFor = async (wallet) => {
  const cfg = await serviceConfig();
  const q = (program, magic, offset) =>
    rpcCall("getProgramAccounts", [
      program,
      { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 }, filters: [{ memcmp: { offset: 0, bytes: Buffer.from(magic).toString("base64"), encoding: "base64" } }, { memcmp: { offset, bytes: wallet, encoding: "base58" } }] },
    ]);
  const all = [...(await q(cfg.verifier, SESSION.MAGIC, SESSION.O_REFUND)), ...(await q(cfg.programId, BUF_DISC, BUF_REFUND_OFFSET))];
  return all.map((x) => ({ address: x.pubkey, lamports: Number(x.account.lamports) }));
};
let page;
let tRun0 = null;
let tRunEnd = null;

try {
  page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  page.on("console", (m) => m.type() === "error" && console.log("[browser]", m.text()));
  page.on("dialog", (d) => d.dismiss());
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await page.goto(`${base}/demo`, { waitUntil: "networkidle0" });
  const text = await page.evaluate(() => document.body.innerText);
  check("proposal badge", text.includes("Proposal · devnet demo · not audited"));
  check("fallback labels", text.includes("Verification: on-chain Plonky3 verifier (split across transactions)") && !text.includes("off-chain attestation") && text.includes("Authority: classical keypair (demo)") && text.includes("Demo key shares"));
  check("no wallet picker, no Fallback label for Alice's wallet (D-051)", !/connect a wallet|choose a wallet|select a wallet/i.test(text) && !/Fallback: a demo key/i.test(text));
  devnet = text.includes("Solana devnet");
  console.log(`site ${base}: ${devnet ? "devnet" : "localnet"} build${TIMED ? ", timed run" : ""}`);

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
  const textOf = (sel) => page.$eval(sel, (e) => e.innerText).catch(() => null);
  const heading = () => page.$eval("main h1", (e) => e.textContent).catch(() => null);
  const lockedSteps = async () => {
    const out = [];
    for (let k = 0; k <= LAST; k++) if ((await disabled(`[data-testid=scene-${k}]`)) === true) out.push(k);
    return out;
  };
  const refs = new Set();
  const collectRefs = async () => (await page.$$eval("[data-testid=refs] a", (a) => a.map((x) => x.getAttribute("href")))).forEach((h) => refs.add(h));
  // A step change smooth-scrolls the step card to the top (D-030). Puppeteer computes an element's
  // centre once and clicks at those coordinates, so a click during that scroll can land beside its
  // target (the old flaky "revisit step 3" check, D-051): wait until the page has not scrolled for
  // 10 animation frames, before and after every navigation click.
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
  /** Open step k from the stepper and wait until its heading shows (D-051: the one navigation helper). */
  const goStep = async (k, { raw = false } = {}) => {
    if (!raw) await settle();
    await page.click(`[data-testid=scene-${k}]`);
    const ok = await page
      .waitForFunction((t) => document.querySelector("main h1")?.textContent === t, { timeout: 10_000 }, TITLES[k])
      .then(() => true)
      .catch(() => false);
    if (!ok) throw new Error(`stepper click on step ${k}: heading is "${await heading()}", expected "${TITLES[k]}"`);
    if (!raw) await settle();
  };
  const cont = async (k) => {
    await settle();
    await page.waitForSelector("[data-testid=continue]:not([disabled])", { timeout: 15_000 });
    await page.click("[data-testid=continue]");
    await page.waitForFunction((h) => document.querySelector("main h1")?.textContent === h, { timeout: 10_000 }, TITLES[k]);
    await settle();
    if (!TIMED) check(`${TITLES[k]}: focus moves to the step title`, await page.evaluate(() => document.activeElement?.id === "step-title"));
    await collectRefs();
  };
  // Click an action, wait for its inline status to come and go, fail on an error.
  const act = async (testid, timeout = 600_000) => {
    await page.waitForSelector(`[data-testid=${testid}]:not([disabled])`, { timeout: 90_000 });
    const t0 = Date.now();
    await page.click(`[data-testid=${testid}]`);
    await page.waitForSelector("[data-testid=busy]", { timeout: 10_000 }).catch(() => undefined);
    await page.waitForFunction(() => !document.querySelector("[data-testid=busy]"), { timeout, polling: 250 });
    const err = await page.$eval("[data-testid=error]", (e) => e.textContent).catch(() => null);
    check(`${await heading()}: ${testid}`, !err, err ?? `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (err) throw new Error(err);
  };
  /** "Wallet approvals: N (T transaction(s) signed)". */
  const approvals = async (testid, name, want) => {
    const t = (await textOf(`[data-testid=${testid}]`)) ?? "";
    const m = /Wallet approvals:\s*([\d,]+)\s*\(([\d,]+) transactions? signed\)/.exec(t);
    const n = m ? Number(m[1].replace(/,/g, "")) : NaN;
    const tx = m ? Number(m[2].replace(/,/g, "")) : NaN;
    const ok = !!m && (want.requests === undefined || n === want.requests) && (want.minRequests === undefined || n >= want.minRequests) && (want.transactions === undefined || tx === want.transactions);
    check(`${name}: label "Wallet approvals: N"`, ok, m ? `${n} approval(s), ${tx} transaction(s)` : t.slice(0, 120));
    return { n, tx };
  };
  /** The one-click card: the session key ends at 0 lamports, and the budget was funded. */
  const oneClickCard = async (testid, name) => {
    const t = (await page.$eval(`[data-testid=${testid}]`, (e) => e.textContent).catch(() => "")) ?? "";
    const after = /Session key after\s*([\d,]+)/.exec(t)?.[1];
    const budget = /Budget\s*([\d,]+)/.exec(t)?.[1];
    check(`${name}: one-click card (budget, session key swept to 0)`, after === "0" && Number(budget?.replace(/,/g, "")) > 0, `budget ${budget}, session key after ${after}`);
  };
  /** Alice's demo-wallet address, from the session this browser saved. */
  const aliceWallet = async () => {
    const st = await page.evaluate((cl) => JSON.parse(localStorage.getItem(`pqcb-demo:${cl}:state`) ?? "null"), devnet ? "devnet" : "localnet");
    return (await createKeyPairSignerFromPrivateKeyBytes(Uint8Array.from(Buffer.from(st.personas.Alice.ownerHex, "hex")))).address;
  };
  /** Wait until the running action has landed at least `n` upload transactions. */
  const uploadsAtLeast = (n) =>
    page.waitForFunction(
      (n) => {
        const m = /(\d+)\/(\d+) transactions/.exec(document.querySelector("[data-testid=busy]")?.textContent ?? "");
        return !!m && Number(m[1]) >= n;
      },
      { timeout: 600_000, polling: 100 },
      n,
    );
  const stopAfter = (k) => {
    if (k >= STOP_AFTER) throw new Stop(`stopped after step ${k}`);
  };

  // ---------------------------------------------------------------- fresh session: everything locked
  check("fresh: opens on step 0", (await heading()) === TITLES[0], await heading());
  check("fresh: header reads \"Step 1 of 10\" (displayed steps start at 1; CSS uppercases it)", ((await textOf("main")) ?? "").toLowerCase().includes("step 1 of 10"), ((await textOf("main")) ?? "").slice(0, 80));
  check("fresh: steps 1-9 locked, explainers included", JSON.stringify(await lockedSteps()) === ALL_BUT_0, JSON.stringify(await lockedSteps()));
  if (!TIMED) {
    // A session saved by an older build (format 2, Stage 2b; other step order, no wallet) is
    // discarded at load, so the demo starts at step 0 instead of resuming it (D-051).
    const cl = devnet ? "devnet" : "localnet";
    const errs = [];
    const onErr = (e) => errs.push(e.message);
    page.on("pageerror", onErr);
    await page.evaluate((cl) => {
      localStorage.setItem(`pqcb-demo:${cl}:state`, JSON.stringify({ format: 2, payer: "11".repeat(32), personas: { Alice: { ownerHex: "22".repeat(32), account: "11111111111111111111111111111111" } } }));
      localStorage.setItem(`pqcb-demo:${cl}:progress`, JSON.stringify({ connect: true, pool: true, configure: true }));
      localStorage.setItem(`${cl === "localnet" ? "pqcb-demo-wallet:" : "pqcb-demo-wallet:devnet:"}account:11111111111111111111111111111111`, "{}");
    }, cl);
    await page.reload({ waitUntil: "networkidle0" });
    await settle();
    const left = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("pqcb-demo")));
    const locked = await lockedSteps();
    page.off("pageerror", onErr);
    check("old saved session (format 2) is reset to step 0", errs.length === 0 && !left.some((k) => k.endsWith(":state") || k.endsWith(":progress") || k.includes("account:")) && JSON.stringify(locked) === ALL_BUT_0, `left [${left}], locked ${JSON.stringify(locked)}, page errors ${errs.length}`);
    check("fresh: only the first action is enabled", (await disabled("[data-testid=connect]")) === false && (await disabled("[data-testid=pool]")) === true);
    check("fresh: continue is disabled", (await disabled("[data-testid=continue]")) === true);
    check("fresh: no restart before anything ran", !(await exists("[data-testid=restart]")));
    await settle();
    await page.click("[data-testid=scene-4]").catch(() => undefined);
    check("clicking a locked step does nothing", (await heading()) === TITLES[0], await heading());
    await collectRefs();
    await shot("0-fresh");
    await page.goto(`${base}/demo?scene=5`, { waitUntil: "networkidle0" });
    const notice = await textOf("[data-testid=notice]");
    check("direct link to a locked step lands on the current step with a notice", (await heading()) === TITLES[0] && !!notice, notice ?? "no notice");
  }

  // ---------------------------------------------------------------- 0 Demo setup
  tRun0 = Date.now();
  await act("connect", 240_000);
  const fundedText = (await textOf("[data-testid=outcome-connect]")) ?? "";
  check("connect: Alice's demo wallet and the demo key funded", /Alice's demo wallet/.test(fundedText) && /Demo key/.test(fundedText), fundedText.replace(/\s+/g, " ").slice(0, 160));
  check("connect is not clickable once done", !(await exists("[data-testid=connect]")));
  if (!TIMED) {
    check("step 1 still locked before the pool", (await disabled("[data-testid=scene-1]")) === true);
    check("continue disabled until the step is done", (await disabled("[data-testid=continue]")) === true);
  }
  await act("pool");
  check("pool is not clickable once done", !(await exists("[data-testid=pool]")) && (await exists("[data-testid=outcome-pool]")));
  await shot("0-done");
  stopAfter(0);

  // ---------------------------------------------------------------- 1 Why post-quantum
  await cont(1);
  const main = () => page.evaluate(() => document.querySelector("main")?.innerText ?? "");
  check("step 1 labelled Simulation", (await main()).includes("Simulation"));
  check("step 1: continue needs the second state", (await disabled("[data-testid=continue]")) === true);
  check("step 1: Token-2022 deep dive collapsed by default", (await page.$eval("[data-testid=deep-t22]", (d) => d.open).catch(() => null)) === false);
  const amt = () => page.$eval("[data-testid=t22-amount]", (e) => e.textContent);
  const pq = () => page.$eval("[data-testid=pq-amount]", (e) => e.textContent);
  check("step 1 today: both amounts hidden", (await amt()) === "hidden" && (await pq()) === "hidden", `${await amt()} / ${await pq()}`);
  await page.click("[data-testid=state-crqc]");
  check("step 1 CRQC: Token-2022 amount readable, proposal stays hidden", (await amt()) === "250,000" && (await pq()) === "hidden", `${await amt()} / ${await pq()}`);
  await shot("1-crqc");
  if (!TIMED) {
    await page.click("[data-testid=state-today]");
    check("step 1 back to today hides it again", (await amt()) === "hidden");
  }
  stopAfter(1);
  await cont(2);

  // ---------------------------------------------------------------- 2 Account setup
  if (!TIMED) {
    check("step 3 locked before set up", (await disabled("[data-testid=scene-3]")) === true);
    check("set up: only configure enabled", (await disabled("[data-testid=configure]")) === false && !(await exists("[data-testid=backup]")) && (await disabled("[data-testid=deposit]")) === true);
    check("X-Wing deep dive collapsed by default", (await page.$eval("[data-testid=deep-xwing]", (d) => d.open).catch(() => null)) === false);
  }
  await act("configure");
  // ConfigureAccount and OpenAuditorChannel in one owner transaction (D-063), signed once after
  // the simulation (D-061): 1 request, 1 transaction, and the label's note says the same.
  const conf = await approvals("approvals-configure", "configure (not one-click)", { requests: 1, transactions: 1 });
  check("configure: one transaction per signing request", conf.n === conf.tx);
  check("configure: note says 1 owner transaction", /The owner signs 1 transaction directly/.test((await textOf("[data-testid=approvals-configure]")) ?? ""));
  const words = await page.$$eval("[data-testid=words] li", (l) => l.length);
  check("24-word backup shown", words === 24, String(words));
  // Every seed in this browser's wallet store, to check the page never shows one in hex.
  const seedHexes = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes("account:")).map((k) => { try { return JSON.parse(localStorage.getItem(k)).seed; } catch { return null; } }).filter(Boolean));
  const seeds = await seedHexes();
  const noSeed = async (where) => {
    const t = await page.evaluate(() => document.body.innerText + document.body.innerHTML);
    check(`${where}: no seed in hex on the page`, seeds.length >= 3 && seeds.every((h) => !t.includes(h)), `${seeds.length} seeds checked`);
  };
  await noSeed("after configure");
  check("set up: backup next, deposit still locked", (await disabled("[data-testid=deposit]")) === true);
  await act("backup", 60_000);
  check("set up: deposit enabled after the backup", (await disabled("[data-testid=deposit]")) === false && (await disabled("[data-testid=apply-alice]")) === true);
  await act("deposit");
  await approvals("approvals-deposit", "deposit (not one-click)", { requests: 1, transactions: 1 });
  check("set up: only apply enabled next", !(await exists("[data-testid=deposit]")) && (await disabled("[data-testid=apply-alice]")) === false);
  await act("apply-alice");
  await approvals("approvals-apply-alice", "apply (one-click)", { requests: 1, transactions: 1 });
  await oneClickCard("oneclick-apply-alice", "apply");
  check("set up: apply not clickable once done", !(await exists("[data-testid=apply-alice]")) && (await exists("[data-testid=outcome-apply-alice]")));
  await shot("2-done");
  stopAfter(2);

  // ---------------------------------------------------------------- 3 Private transfer
  if (!TIMED) check("step 4 locked before the transfer", (await disabled("[data-testid=scene-4]")) === true);
  await cont(3);
  if (!TIMED) {
    // F4/F5: the amount is checked as typed (nothing stripped) and a disabled button says why.
    const amountCase = async (v) => {
      await page.$eval("[data-testid=transfer-amount]", (e) => (e.focus(), e.select()));
      await page.keyboard.press("Backspace");
      if (v) await page.type("[data-testid=transfer-amount]", v);
      return { value: await page.$eval("[data-testid=transfer-amount]", (e) => e.value), disabled: await disabled("[data-testid=transfer]"), problem: await textOf("[data-testid=transfer-amount-problem]") };
    };
    for (const [v, why] of [
      ["1.5", /digits only/],
      ["-5", /digits only/],
      ["1e5", /digits only/],
      [" 12 34", /digits only/],
      ["0", /at least 1/],
      ["", /Enter an amount/],
      ["800001", /limit of 800,000/],
      ["99999999999999999999999", /limit of 800,000/],
    ]) {
      const r = await amountCase(v);
      check(`transfer amount "${v}": kept as typed, refused with a visible reason`, r.value === v && r.disabled === true && why.test(r.problem ?? ""), JSON.stringify(r));
    }
    const okAmount = await amountCase("250000");
    check("transfer amount 250000: accepted, no reason shown", okAmount.disabled === false && okAmount.problem === null, JSON.stringify(okAmount));

    // F1: reload while the one-click transfer uploads. On load the page closes what the interrupted
    // transfer left open (refund address: Alice's wallet), so the transfer can simply run again.
    const wallet = await aliceWallet();
    const walletBefore = await lamportsOf(wallet);
    await page.click("[data-testid=transfer]");
    await uploadsAtLeast(3);
    const stranded = await strandedFor(wallet);
    const strandedLamports = stranded.reduce((t, x) => t + x.lamports, 0);
    check("reload mid-transfer: the interrupted transfer holds rent under Alice's wallet", stranded.length > 0 && strandedLamports > 0, `${stranded.length} account(s), ${strandedLamports} lamports`);
    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForSelector("[data-testid=resume-note]", { timeout: 180_000 });
    const note = ((await textOf("[data-testid=resume-note]")) ?? "").replace(/\s+/g, " ");
    const noted = Number(/([\d,]+) lamports of rent/.exec(note)?.[1]?.replace(/,/g, "") ?? NaN);
    const gone = (await rpcCall("getMultipleAccounts", [stranded.map((x) => x.address), { encoding: "base64", commitment: "confirmed" }])).value;
    const left = await strandedFor(wallet);
    check("reload mid-transfer: every stranded account closed on load", gone.every((v) => v === null) && left.length === 0, `${left.length} left; ${gone.filter((v) => v !== null).length} of the ${stranded.length} snapshot accounts still open`);
    check("reload mid-transfer: the note reports the rent returned to Alice's wallet", noted >= strandedLamports && /Alice's wallet/.test(note), note.slice(0, 240));
    const walletAfter = await lamportsOf(wallet);
    console.log(`RELOAD RECOVERY stranded ${strandedLamports} noted ${noted} wallet ${walletBefore} -> ${walletAfter} (net ${walletBefore - walletAfter})`);
    check("reload mid-transfer: back on the transfer step, transfer not marked done", (await heading()) === TITLES[3] && !(await exists("[data-testid=outcome-transfer]")), await heading());
  }
  await act("transfer");
  await approvals("approvals-transfer", "transfer to a new recipient (one-click: funding only, channel opened by the transfer, D-082)", { requests: 1, transactions: 1 });
  await oneClickCard("oneclick-transfer", "transfer");
  check("transfer not clickable once done", !(await exists("[data-testid=transfer]")) && (await exists("[data-testid=outcome-transfer]")));
  const chunkLinks = await page.$$eval("a[href*='explorer']", (a) => a.length);
  check("explorer links for the transfer's transactions", chunkLinks > (devnet ? 15 : 50), String(chunkLinks));
  if (devnet) check("explorer links point at devnet", await page.$$eval("a[href*='explorer']", (a) => a.every((x) => x.href.includes("cluster=devnet"))));
  await shot("3-done");
  stopAfter(3);

  // ---------------------------------------------------------------- 4 Three views
  await cont(4);
  await act("views");
  const recipient = await textOf("[data-testid=view-recipient]");
  const auditor = await textOf("[data-testid=view-auditor]");
  check("recipient view = 250,000 (same number format as elsewhere)", recipient === "250,000", recipient);
  check("auditor view = 250,000 (same number format as elsewhere)", auditor === "250,000", auditor);
  check("auditor supply check ticks", ((await textOf("[data-testid=supply-check]")) ?? "").includes("✓ Supply check"));
  await shot("4-done");
  if (!TIMED) {
    // Revisit a completed step before the flow is complete: outcome as recorded, no action button.
    await goStep(3);
    check("revisit step 3: outcome shown as recorded", (await exists("[data-testid=outcome-transfer]")) && !(await exists("[data-testid=transfer]")));
    check("revisit step 3: current step still reachable", (await disabled("[data-testid=scene-4]")) === false);
    check("revisit: steps after the current one still locked", (await disabled("[data-testid=scene-6]")) === true);
    await goStep(4);
  }
  stopAfter(4);

  // ---------------------------------------------------------------- 5 Apply, with a payment mid-upload
  await cont(5);
  await page.waitForFunction(() => /\d+ \/ 8/.test(document.querySelector("[data-testid=slot-count]")?.textContent ?? ""), { timeout: 30_000 }).catch(() => undefined);
  check("race: Bob's slots show 1 / 8 before the Apply", (await textOf("[data-testid=slot-count]")) === "1 / 8", await textOf("[data-testid=slot-count]"));
  check("race: the optional mid-upload deposit is off by default", (await page.$eval("[data-testid=race-deposit]", (e) => e.checked).catch(() => null)) === false);
  check("race: the hold is disclosed on screen", (await main()).includes("waits until Alice's transfer has landed"));
  await act("apply-bob", 900_000);
  const facts = ((await textOf("[data-testid=race-facts]")) ?? "").replace(/\s+/g, " ");
  check("race: 1 pending → 2 mid-upload → 1 after the Apply", /1 pending at the start → 2 when Alice's payment landed mid-upload → 1 after the Apply/.test(facts), facts);
  check("race: the Apply credited only note 1 (250,000)", /applied 1 note and credited 250,000/.test(facts), facts);
  await approvals("approvals-late", "the mid-upload transfer (one-click)", { requests: 1, transactions: 1 });
  check("race: Bob's balance 0 → 250,000", ((await textOf("[data-testid=bob-balance]")) ?? "").replace(/\s+/g, " ").includes("0 → 250,000"), await textOf("[data-testid=bob-balance]"));
  await act("apply-bob2");
  const c2 = ((await textOf("[data-testid=race-credited2]")) ?? "").replace(/\s+/g, " ");
  check("race: Apply again credits the late 40,000, nothing left pending", /Applied 1 note and credited 40,000\. Pending notes left: 0/.test(c2), c2);
  check("race: Bob's balance 250,000 → 290,000", ((await textOf("[data-testid=bob-balance2]")) ?? "").replace(/\s+/g, " ").includes("250,000 → 290,000"), await textOf("[data-testid=bob-balance2]"));
  await shot("5-done");
  stopAfter(5);

  // ---------------------------------------------------------------- 6 Restore and disclose
  await cont(6);
  await act("wipe", 30_000);
  await page.waitForFunction(() => document.querySelector("[data-testid=alice-local]")?.textContent?.includes("cannot open"), { timeout: 10_000 }).catch(() => undefined);
  check("wipe: Alice cannot be opened in this browser", ((await textOf("[data-testid=alice-local]")) ?? "").includes("cannot open (no local state)"), await textOf("[data-testid=alice-local]"));
  // The wipe also clears the stored 24 words (4.R N3): no backup key is left in this browser's storage.
  const storedWords = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.endsWith(":backup") || localStorage.getItem(k)?.includes('"words"')).length);
  check("wipe: the stored 24 words are cleared from this browser's storage", storedWords === 0, String(storedWords));
  if (!TIMED) {
    // The backup is the 24 words only (seed-only restore, D-080). A wrong backup must be refused
    // and leave Alice unopened: an unknown word, then another account's valid words (K mismatch).
    // After the wipe the words exist only in the page's memory, behind the paste button.
    await page.click("[data-testid=paste-words]");
    const saved = (await page.$eval("[data-testid=restore-words]", (e) => e.value)) ?? "";
    check("restore: the backup holds exactly 24 words", saved.trim().split(/\s+/).length === 24, String(saved.trim().split(/\s+/).length));
    const setWords = (v) => page.$eval("[data-testid=restore-words]", (e, v) => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      set.call(e, v);
      e.dispatchEvent(new Event("input", { bubbles: true }));
    }, v);
    const refused = async (words, name, re) => {
      await setWords(words);
      await page.click("[data-testid=restore]");
      await page.waitForFunction((re) => !document.querySelector("[data-testid=busy]") && new RegExp(re).test(document.querySelector("[data-testid=error]")?.textContent ?? ""), { timeout: 120_000 }, re.source).catch(() => undefined);
      const e = (await textOf("[data-testid=error]")) ?? "";
      check(`restore with ${name} is refused`, re.test(e) && !((await textOf("main")) ?? "").includes("Opening decrypted from the on-chain state"), e.slice(0, 160));
    };
    const w = saved.trim().split(/\s+/);
    // 1. A word outside the BIP-39 list: refused before any RPC (word-list / checksum check).
    await refused([...w.slice(0, 23), "notaword"].join(" "), "an unknown word", /Not a valid backup/);
    // 2. A valid 24-word backup of another account (Bob's seed): passes the checksum, refused against Alice's K on-chain.
    const other = await page.evaluate(async (hexes, mine) => {
      const m = await import("/wasm/pqcb_prover.js");
      await m.default({ module_or_path: "/wasm/pqcb_prover_bg.wasm" });
      for (const h of hexes) {
        const ws = m.seedToWords(Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16))));
        if (ws !== mine) return ws;
      }
      return "";
    }, seeds, saved.trim());
    check("restore: another account's 24 words available for the negative check", other.split(" ").length === 24);
    await refused(other, "another account's valid 24 words", /does not match the account's spend key commitment K/);
    check("restore refused: Alice still cannot be opened", ((await textOf("[data-testid=alice-local]")) ?? "").includes("cannot open"), await textOf("[data-testid=alice-local]"));
    await setWords("");
  }
  await page.click("[data-testid=paste-words]");
  check("restore: the words from step 3 are pasted", ((await page.$eval("[data-testid=restore-words]", (e) => e.value)) ?? "").trim().split(/\s+/).length === 24);
  await act("restore", 180_000);
  const restoreText = ((await textOf("[data-testid=outcome-restore]")) ?? "").replace(/\s+/g, " ");
  check("restore: K, viewing key and opening checked; 1 channel re-derived", restoreText.includes("spend-key commitment K") && restoreText.includes("viewing-key hash") && restoreText.includes("balance commitment C") && /re-derived from the seed and the logs: 1\b/.test(restoreText), restoreText.slice(0, 200));
  check("restore: Alice opens again", ((await textOf("[data-testid=alice-local]")) ?? "").includes("open again"), await textOf("[data-testid=alice-local]"));
  await act("send-again");
  await approvals("approvals-send-again", "transfer after the restore (one-click, no channel)", { requests: 1, transactions: 1 });
  check("send again: no new channel", ((await textOf("[data-testid=again-channel]")) ?? "").includes("Channel transactions: 0"), await textOf("[data-testid=again-channel]"));
  await act("disclose", 180_000);
  check("disclosure verified as a stranger: amount 250,000", ((await textOf("[data-testid=disclosure-verified]")) ?? "").includes("amount 250,000"), await textOf("[data-testid=disclosure-verified]"));
  check("disclosure deep dive collapsed by default", (await page.$eval("[data-testid=deep-disclosure]", (d) => d.open).catch(() => null)) === false);
  const neg = (await page.$eval("[data-testid=disclosure-negatives]", (e) => e.textContent).catch(() => "")) ?? "";
  check("disclosure: the same key on transfer 2 is refused", neg.includes("Refused: The same key on Alice's second payment") && neg.includes("does not open the note"), neg.slice(0, 200));
  check("disclosure: an edited amount is refused", neg.includes("Refused: An edited amount") && neg.includes("differs"), neg.slice(0, 200));
  await noSeed("after the disclosure");
  await shot("6-done");
  stopAfter(6);

  // ---------------------------------------------------------------- 7 Attack lab
  await cont(7);
  const attackDisabled = () => Promise.all(ATTACKS.map((x) => disabled(`[data-testid=attack-${x}]`)));
  check("attack lab: all six attacks and Run all six enabled once the step is open", (await attackDisabled()).every((d) => d === false) && (await disabled("[data-testid=attack-all]")) === false, JSON.stringify(await attackDisabled()));
  {
    const t0 = Date.now();
    await page.click("[data-testid=attack-all]");
    await page.waitForSelector("[data-testid=busy]", { timeout: 10_000 });
    const lock = await page.evaluate((ids) => {
      const dis = (sel) => document.querySelector(sel)?.disabled ?? null;
      return { others: ids.map((x) => dis(`[data-testid=attack-${x}]`)), nav: dis("[data-testid=continue]") === true && dis("[data-testid=scene-6]") === true };
    }, ATTACKS);
    check("Run all six: every attack button and the navigation disabled while it runs", lock.others.every((d) => d === true) && lock.nav, JSON.stringify(lock));
    await page.waitForFunction(() => !document.querySelector("[data-testid=busy]"), { timeout: 1_500_000, polling: 250 });
    const err = await textOf("[data-testid=error]");
    check("Run all six: no error", !err, err ?? `${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (err) throw new Error(err);
  }
  for (const a of ATTACKS) {
    const r = ((await textOf(`[data-testid=attack-result-${a}]`)) ?? "").replace(/\s+/g, " ");
    check(`attack ${a} rejected on-chain`, r.includes("✓ Rejected") && r.includes("Failed transaction"), r);
    const link = await page.$$eval(`[data-testid=attack-result-${a}] a[href]`, (l) => l.map((x) => x.getAttribute("href")).find((h) => /\/tx\//.test(h ?? ""))).catch(() => null);
    if (link) console.log(`ATTACK TX ${a}: ${link}`);
  }
  check("attack count 6 / 6", ((await textOf("[data-testid=attack-count]")) ?? "").replace(/\s+/g, "").startsWith("6/6"), await textOf("[data-testid=attack-count]"));
  // Run one attack again; while it runs, every other attack button and the navigation must be disabled.
  const attack = async (a, label = a) => {
    await page.waitForSelector(`[data-testid=attack-${a}]:not([disabled])`, { timeout: 60_000 });
    const t0 = Date.now();
    await page.click(`[data-testid=attack-${a}]`);
    await page.waitForSelector("[data-testid=busy]", { timeout: 10_000 });
    // One evaluate: an attack that fails at setup can finish between separate reads (D-040).
    const lock = await page.evaluate((ids) => {
      const dis = (sel) => document.querySelector(sel)?.disabled ?? null;
      return { busy: !!document.querySelector("[data-testid=busy]"), others: ids.map((x) => dis(`[data-testid=attack-${x}]`)), nav: dis("[data-testid=continue]") === true && dis("[data-testid=scene-6]") === true };
    }, ATTACKS.filter((x) => x !== a));
    if (lock.busy) {
      check(`attack ${label}: other attacks disabled while it runs`, lock.others.every((d) => d === true), JSON.stringify(lock.others));
      check(`attack ${label}: navigation disabled while it runs`, lock.nav);
    } else console.log(`NOTE attack ${label}: finished before the lock could be sampled (no lock check)`);
    await page.waitForFunction(() => !document.querySelector("[data-testid=busy]"), { timeout: 600_000, polling: 250 });
    const err = await textOf("[data-testid=error]");
    return { err, secs: ((Date.now() - t0) / 1000).toFixed(1) };
  };
  const attackRejected = async (a, label = a) => {
    const { err, secs } = await attack(a, label);
    check(`attack ${label}: no error`, !err, err ?? `${secs} s`);
    if (err) throw new Error(err);
    const r = await page.$eval(`[data-testid=attack-result-${a}]`, (e) => e.innerText);
    check(`attack ${label} rejected on-chain`, r.includes("✓ Rejected") && r.includes("Failed transaction"), r.replace(/\s+/g, " "));
  };
  if (!TIMED) {
    check("after all six: every attack can be run again", (await attackDisabled()).every((d) => d === false));
    await attackRejected("replay", "replay (2nd run)");
    await attackRejected("drain", "drain (2nd run)");
    if (!devnet) {
      // Reload: Alice's opening comes back from the wallet store; tamperedProof and tooFast must
      // still get their own errors (a stale C_old would give StaleCommitment instead).
      await page.reload({ waitUntil: "networkidle0" });
      await page.waitForFunction((t) => document.querySelector("main h1")?.textContent === t, { timeout: 10_000 }, TITLES[7]);
      await attackRejected("tooFast", "tooFast (after reload)");
      await attackRejected("tamperedProof", "tamperedProof (after reload)");
      // Bob held 1 pending note (step 6) and each replay adds one; replays stop one short of
      // MAX_PENDING = 8 (D-031): runs 3..6 land, run 7 is refused with a clear message.
      for (let k = 3; k <= 6; k++) await attackRejected("replay", `replay (run ${k})`);
      const full = await attack("replay", "replay (run 7, queue limit)");
      check("replay at Bob's queue limit: clear message, nothing sent", !!full.err && full.err.includes("no more replays can run"), full.err ?? "no error shown");
      await attackRejected("tamperedProof", "tamperedProof (Bob's queue at 7/8)");
      await attackRejected("redirect", "redirect (after queue full)");
    }
  }
  await shot("7-done");
  stopAfter(7);

  // ---------------------------------------------------------------- 8 Withdraw and recover
  await cont(8);
  check("withdraw: cancel deep dive collapsed, measured abort from results.json", (await page.$eval("[data-testid=deep-cancel]", (d) => d.open).catch(() => null)) === false && (await exists("[data-testid=abort-measured]")));
  await page.waitForSelector("[data-testid=abandon]:not([disabled])", { timeout: 60_000 });
  await page.click("[data-testid=abandon]");
  await page.waitForSelector("[data-testid=close-tab]", { timeout: 600_000 });
  check("abandon: paused mid-upload", ((await textOf("[data-testid=paused]")) ?? "").includes("Paused after"), await textOf("[data-testid=paused]"));
  await shot("8-paused");
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0", timeout: 60_000 }), page.click("[data-testid=close-tab]")]);
  await page.waitForFunction((t) => document.querySelector("main h1")?.textContent === t, { timeout: 15_000 }, TITLES[8]);
  check("after the reload: back on the withdraw step, abandon recorded", await exists("[data-testid=outcome-abandon]"));
  await approvals("approvals-abandon", "the abandoned withdraw (one-click)", { requests: 1, transactions: 1 });
  await page.waitForSelector("[data-testid=recoverable]", { timeout: 60_000 });
  const rec = ((await textOf("[data-testid=recoverable]")) ?? "").replace(/\s+/g, " ");
  const foundLamports = Number(/([\d,]+) lamports stranded/.exec(rec)?.[1]?.replace(/,/g, "") ?? NaN);
  check("findRecoverable after the reload: stranded rent found", foundLamports > 0, rec);
  await act("recover", 180_000);
  const recovered = Number(((await textOf("[data-testid=recovered-lamports]")) ?? "").replace(/[^\d]/g, ""));
  const netLoss = Number(((await textOf("[data-testid=net-loss]")) ?? "").split(" lamports")[0].replace(/[^\d]/g, ""));
  check("recover: the stranded rent came back to Alice's wallet", recovered >= foundLamports && recovered > 0, `found ${foundLamports}, recovered ${recovered}`);
  check("recover: only a small remainder is lost (session key leftover + fees)", netLoss > 0 && netLoss < recovered / 10, `net loss ${netLoss}`);
  check("recover: nothing left to recover", ((await textOf("[data-testid=recover-left]")) ?? "").startsWith("0 "), await textOf("[data-testid=recover-left]"));
  await approvals("approvals-recover", "recover (one wallet request)", { requests: 1 });
  await act("withdraw");
  await approvals("approvals-withdraw", "withdraw (one-click)", { requests: 1, transactions: 1 });
  await oneClickCard("oneclick-withdraw", "withdraw");
  const tok = ((await textOf("[data-testid=token-balance]")) ?? "").replace(/\s+/g, " ");
  const [tb, ta] = (/([\d,]+) → ([\d,]+)/.exec(tok) ?? []).slice(1).map((x) => Number(x?.replace(/,/g, "")));
  check("withdraw: Alice's token account +10,000", ta - tb === 10_000, tok);
  console.log(`RECOVERY found ${foundLamports} recovered ${recovered} net_loss ${netLoss}`);
  await shot("8-done");
  stopAfter(8);

  // ---------------------------------------------------------------- 9 Cost summary: flow complete
  await cont(9);
  const table = (await textOf("[data-testid=approvals-table]")) ?? "";
  const rows = await page.$$eval("[data-testid=approvals-table] tbody tr", (r) => r.length);
  check("cost summary: Alice's approvals per action (9 actions)", rows === 9, `${rows} rows`);
  console.log(`APPROVALS ${(await textOf("[data-testid=approvals-total]")) ?? ""} | ${table.replace(/\s+/g, " ").slice(0, 400)}`);
  await page.$eval("[data-testid=details-9]", (d) => (d.open = true));
  check("cost summary shows the projection label", (await page.evaluate(() => document.body.innerText)).includes("Projection"));
  await page.waitForFunction(() => document.querySelector("[data-testid=progress]")?.textContent?.includes("Flow complete"), { timeout: 5000 }).catch(() => undefined);
  check("flow complete: every step open", (await lockedSteps()).length === 0, JSON.stringify(await lockedSteps()));
  await shot("9-complete");
  if (devnet) {
    await act("return-sol", 180_000);
    const returnedText = (await textOf("[data-testid=returned]")) ?? "";
    const returned = Number(/Returned ([\d,]+) lamports/.exec(returnedText)?.[1]?.replace(/,/g, "") ?? NaN);
    const funded = [...fundedText.matchAll(/funded with ([\d.]+) SOL/g)].reduce((t, m) => t + Number(m[1]) * 1e9, 0);
    check("leftover SOL of the wallet and the demo key returned to the faucet", returned > 0, `${returned} lamports`);
    console.log(`DEVNET RUN COST ${funded - returned} lamports (funded ${funded}, returned ${returned})`);
    check("return is not clickable once done", !(await exists("[data-testid=return-sol]")));
  }
  tRunEnd = Date.now();
  console.log(`FULL RUN ${((tRunEnd - tRun0) / 60000).toFixed(2)} min (connect click to the end of step 9${devnet ? ", incl. returning SOL" : ""}; instant clicks, no reading time)`);

  if (!TIMED) {
    if (!devnet) {
      // Re-run an attack after completion (does not restart the demo).
      await goStep(7);
      await act("attack-tamperedProof");
      check("re-run after completion rejected again", ((await textOf("[data-testid=attack-result-tamperedProof]")) ?? "").includes("✓ Rejected"));
    } else {
      await goStep(7);
      check("after returning SOL: attacks cannot be run", (await attackDisabled()).every((d) => d === true) && (await disabled("[data-testid=attack-all]")) === true);
    }
    // Note 9: after the whole flow, return to the race: recorded outcome, no Apply button.
    await goStep(5);
    check("note 9: after completion the race shows its outcomes and cannot be clicked", (await exists("[data-testid=outcome-apply-bob]")) && (await exists("[data-testid=outcome-apply-bob2]")) && !(await exists("[data-testid=apply-bob]")));
    await goStep(2);
    const step2 = await page.evaluate(() => ["configure", "backup", "deposit", "apply-alice"].every((x) => document.querySelector(`[data-testid=outcome-${x}]`)));
    check("revisit step 2 after completion: all four outcomes shown", step2);
    // The loop for the old flaky revisit check (D-051): with settle() every click lands.
    for (let i = 1; i <= LOOPS; i++) {
      let ok = true;
      try {
        await goStep(5, { raw: RAW });
        await goStep(2, { raw: RAW });
        ok = await page.evaluate(() => ["configure", "backup", "deposit", "apply-alice"].every((x) => document.querySelector(`[data-testid=outcome-${x}]`)));
      } catch (e) {
        ok = false;
        console.log(`loop ${i}: ${e.message}`);
      }
      check(`revisit loop ${i}/${LOOPS}${RAW ? " (raw clicks)" : ""}: step 2 outcomes shown`, ok);
    }
    await goStep(1);
    check("revisit step 1: opens in the state last viewed", (await amt()) === "250,000" || (await amt()) === "hidden");

    // Reference links: every one returns 200. Also: no element wider than the viewport at 375 px.
    for (let k = 0; k <= LAST; k++) {
      await goStep(k);
      await collectRefs();
      await page.setViewport({ width: 375, height: 800 });
      await new Promise((r) => setTimeout(r, 150));
      const wide = await page.evaluate(() => [...document.querySelectorAll("main *")].filter((e) => !e.closest(".overflow-x-auto, .overflow-auto, nav") && e.getBoundingClientRect().right > window.innerWidth + 1).length);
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
    check("no horizontal overflow at 375 px", !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
    await page.setViewport({ width: 1280, height: 900 });

    // ---------------------------------------------------------------- restart: resets and locks
    await settle();
    await page.click("[data-testid=restart]");
    check("restart asks for confirmation", await exists("[data-testid=restart-dialog]"));
    await page.click("[data-testid=restart-cancel]");
    check("cancel keeps progress", (await lockedSteps()).length === 0);
    await page.click("[data-testid=restart]");
    await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0", timeout: 60_000 }), page.click("[data-testid=restart-confirm]")]);
    await page.waitForSelector("main h1", { timeout: 15_000 });
    check("restart returns to step 0", (await heading()) === TITLES[0], await heading());
    check("restart locks every other step", JSON.stringify(await lockedSteps()) === ALL_BUT_0, JSON.stringify(await lockedSteps()));
    check("restart: step 0 action available again", (await disabled("[data-testid=connect]")) === false);

    if (!devnet || process.env.PQCB_DEMO_RESTART_RECOVERY) {
      // F2: an upload fails part-way (RPC unreachable, so the SDK cannot close what it opened),
      // then Restart: the stranded verify session / buffer must be closed and its rent returned to
      // Alice's wallet before the keys are forgotten.
      const rpcOrigin = new URL(RPC).origin;
      let blockRpc = false;
      await page.setRequestInterception(true);
      page.on("request", (r) => {
        if (blockRpc && r.url().startsWith(rpcOrigin)) r.abort("internetdisconnected").catch(() => undefined);
        else r.continue().catch(() => undefined);
      });
      await act("connect", 240_000);
      await act("pool");
      await cont(1);
      await page.click("[data-testid=state-crqc]");
      await cont(2);
      await act("configure");
      await act("backup", 60_000);
      await act("deposit");
      const wallet = await aliceWallet();
      await page.waitForSelector("[data-testid=apply-alice]:not([disabled])", { timeout: 90_000 });
      await page.click("[data-testid=apply-alice]");
      await uploadsAtLeast(3);
      blockRpc = true;
      await page.waitForFunction(() => !document.querySelector("[data-testid=busy]"), { timeout: 600_000, polling: 250 });
      blockRpc = false;
      const shown = ((await textOf("[data-testid=error]")) ?? "").trim();
      check("failed upload: the error shown is readable (no raw JSON)", shown.length > 0 && !/^[{[]/.test(shown) && !/InstructionError/.test(shown), shown.slice(0, 200));
      const stranded = await strandedFor(wallet);
      const strandedLamports = stranded.reduce((t, x) => t + x.lamports, 0);
      check("failed upload: rent stranded under Alice's wallet", stranded.length > 0, `${stranded.length} account(s), ${strandedLamports} lamports`);
      const before = await lamportsOf(wallet);
      await settle();
      await page.click("[data-testid=restart]");
      await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0", timeout: 180_000 }), page.click("[data-testid=restart-confirm]")]);
      const gone = (await rpcCall("getMultipleAccounts", [stranded.map((x) => x.address), { encoding: "base64", commitment: "confirmed" }])).value;
      const after = await lamportsOf(wallet);
      check("restart after a stranded session: every stranded account closed", gone.every((v) => v === null) && (await strandedFor(wallet)).length === 0, `${gone.filter((v) => v !== null).length} still open`);
      // Localnet keeps the wallet's SOL (no faucet return), so the rent shows up in its balance; devnet returns it to the faucet.
      if (!devnet) check("restart after a stranded session: the rent came back to Alice's wallet", after - before >= strandedLamports - 50_000, `wallet ${before} -> ${after}, stranded ${strandedLamports}`);
      console.log(`RESTART RECOVERY stranded ${strandedLamports} wallet ${before} -> ${after}`);
      check("restart after a stranded session: back at step 0", (await heading()) === TITLES[0], await heading());
    }
  }
} catch (e) {
  if (e instanceof Stop) console.log(`STOP ${e.message}`);
  else {
    console.error(e);
    try {
      console.log("[page text at failure]", (await page.evaluate(() => document.body.innerText)).slice(0, 800));
    } catch {}
    failed = true;
    fails++;
    // Devnet: give the faucet its SOL back (the restart returns both leftovers before resetting).
    if (devnet && page) {
      try {
        await page.reload({ waitUntil: "networkidle0" });
        await new Promise((r) => setTimeout(r, 8000));
        await page.click("[data-testid=restart]");
        await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0", timeout: 120_000 }), page.click("[data-testid=restart-confirm]")]);
        console.log("NOTE after the failure: restarted the demo, which returns leftover SOL to the faucet");
      } catch (e2) {
        console.log(`NOTE could not return leftover SOL after the failure: ${e2.message}`);
      }
    }
  }
} finally {
  await browser.close();
  server?.close();
}
console.log(`COUNTS pass=${passes} fail=${fails}`);
console.log(failed ? "DEMO TEST FAILED" : "DEMO TEST PASSED");
process.exit(failed ? 1 : 0);
