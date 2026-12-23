// D-088: 429 answers are waited out, the public endpoint is paced, and transactions can be
// confirmed by polling instead of a WebSocket. Offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSigner, SolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR } from "@solana/kit";
import { rateLimitedTransport, HELIUS_FREE_PACE, PUBLIC_DEVNET_PACE, RATE_LIMIT_TRIES, Sender } from "../dist/index.js";

const http = (statusCode, headers = {}) => new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { statusCode, message: "", headers: new Headers(headers) });
const clock = () => {
  let t = 0;
  return { now: () => t, sleep: async (ms) => void (t += ms), random: () => 0 };
};
const req = (method) => ({ payload: { method } });

test("a 429 is retried until the request goes through", async () => {
  let n = 0;
  const c = clock();
  const t = rateLimitedTransport(async () => { if (n++ < 3) throw http(429); return "ok"; }, c);
  assert.equal(await t(req("sendTransaction")), "ok");
  assert.equal(n, 4);
  assert.equal(c.now(), 500 + 1000 + 2000);
});

test("Retry-After sets the wait", async () => {
  let n = 0;
  const c = clock();
  const t = rateLimitedTransport(async () => { if (n++ < 1) throw http(429, { "retry-after": "9" }); return "ok"; }, c);
  await t(req("getBalance"));
  assert.equal(c.now(), 9_000);
});

test("other errors are not retried, and a lasting 429 is reported", async () => {
  let n = 0;
  await assert.rejects(rateLimitedTransport(async () => { n++; throw http(500); }, clock())(req("x")));
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(rateLimitedTransport(async () => { n++; throw http(429); }, clock())(req("x")), (e) => e.context.statusCode === 429);
  assert.equal(n, RATE_LIMIT_TRIES);
});

test("no window holds more requests than the pace allows", async () => {
  const c = clock();
  const at = [];
  const t = rateLimitedTransport(async (r) => void at.push({ at: c.now(), m: r.payload.method }), { ...c, pace: PUBLIC_DEVNET_PACE });
  for (let i = 0; i < 300; i++) await t(req(["a", "b", "c", "d"][i % 4]));
  for (let i = 0; i < 100; i++) await t(req("a"));
  for (const s of at) {
    const w = at.filter((x) => x.at >= s.at && x.at < s.at + PUBLIC_DEVNET_PACE.windowMs);
    assert.ok(w.length <= PUBLIC_DEVNET_PACE.total);
    assert.ok(w.filter((x) => x.m === s.m).length <= PUBLIC_DEVNET_PACE.perMethod);
  }
});

test("transactions overflow to the second endpoint, within both paces; reads do not", async () => {
  const c = clock();
  const at = { a: [], b: [] };
  const to = (k) => async (r) => void at[k].push({ at: c.now(), m: r.payload.method });
  const t = rateLimitedTransport(to("a"), { ...c, pace: HELIUS_FREE_PACE, overflow: { transport: to("b"), pace: PUBLIC_DEVNET_PACE } });
  for (let i = 0; i < 80; i++) { await t(req("simulateTransaction")); await t(req("sendTransaction")); }
  const most = (l, ms) => Math.max(...l.map((s) => l.filter((x) => x.at >= s.at && x.at < s.at + ms).length));
  assert.ok(at.b.length > 0 && at.b.every((x) => x.m === "sendTransaction"));
  assert.ok(most(at.a, 1000) <= 9);
  assert.equal(most(at.a.filter((x) => x.m === "sendTransaction"), 1000), 1);
  assert.ok(most(at.b, 10_000) <= 32);
  assert.equal(at.a.length + at.b.length, 160);
});

test("a transaction refused by one endpoint goes to the other at once", async () => {
  const c = clock();
  const t = rateLimitedTransport(async () => { throw http(429); }, { ...c, overflow: { transport: async () => "ok" } });
  assert.equal(await t(req("sendTransaction")), "ok");
  assert.equal(c.now(), 0);
});

async function poller(status, height = 1n) {
  const payer = await generateKeyPairSigner();
  const calls = { sent: 0, status: [] };
  const r = (f) => (...a) => ({ send: async () => f(...a) });
  const rpc = {
    getLatestBlockhash: r(() => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000n } })),
    simulateTransaction: r(() => ({ context: { slot: 1n }, value: { err: null, logs: [], unitsConsumed: 1n } })),
    sendTransaction: r(() => void calls.sent++),
    getBlockHeight: r(() => height),
    getSignatureStatuses: r((s) => { calls.status.push(s.length); return { value: s.map(() => status(calls.status.length)) }; }),
  };
  const programAddress = (await generateKeyPairSigner()).address;
  const sender = new Sender(rpc, undefined, payer, programAddress);
  return { calls, send: (n) => sender.send([{ programAddress, accounts: [], data: new Uint8Array([n]) }]) };
}

test("without subscriptions, concurrent sends share one status call", async () => {
  const p = await poller((n) => (n < 2 ? null : { err: null, confirmationStatus: "confirmed" }));
  await Promise.all([1, 2, 3, 4].map(p.send));
  assert.equal(p.calls.sent, 4);
  assert.deepEqual(p.calls.status, [4, 4]);
});

test("polling reports an on-chain failure and an expired transaction", async () => {
  await assert.rejects((await poller(() => ({ err: { InstructionError: [0, { Custom: 3 }] }, confirmationStatus: "processed" }))).send(1), /Custom/);
  await assert.rejects((await poller(() => null, 2000n)).send(1), /expired/);
});
