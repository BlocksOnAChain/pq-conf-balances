// The TypeScript scheduler/planner port (src/stream.ts) and the WASM section table against the
// Rust originals: fixture from bench/verifier-cu/streaming/examples/plan_fixture.rs (one proof per
// circuit, plans for v1-sized and legacy-sized grids, with and without a capped last chunk).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadNodeCore } from "../dist/node.js";
import { COSTS, Grid, INIT_TAIL_BUDGET, LIMITS, NUM_QUERIES, parseSections, plan, planExhaustive, PERM_MAX, QPF, QPF_CHOICES, simulate, SHORT_LAST, tailSectionLen, triggers, VERIFIER_IX, verifierInitData } from "../dist/index.js";

const core = loadNodeCore();
const fx = JSON.parse(readFileSync(new URL("./fixtures/stream-plan.json", import.meta.url), "utf8"));
const fromHex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));

for (const c of fx.cases) {
  test(`kind ${c.kind}: WASM proofSections equals the verifier's section table`, () => {
    const s = parseSections(core.proofSections(fromHex(c.proofHex)));
    assert.deepEqual(s, { nb: c.nb, nr: c.nr, table: c.table });
  });
  test(`kind ${c.kind}: TS planner and scheduler equal the Rust ones`, () => {
    const s = { nb: c.nb, nr: c.nr, table: c.table };
    const len = c.proofHex.length / 2;
    for (const p of c.plans) {
      const got = plan(c.kind, s, new Grid(p.first, p.cs, len, SHORT_LAST), p.budget, p.budgetLast, p.capLast ?? null);
      if (p.none) {
        assert.equal(got, null, JSON.stringify(p));
        continue;
      }
      assert.ok(got, JSON.stringify(p));
      assert.equal(got.grid.short, p.short, "short chunk position");
      assert.deepEqual(got.order, p.order, "order");
      assert.equal(got.cranks, p.cranks, "cranks");
      const budgets = got.order.map((_, i) => (i === got.order.length - 1 ? p.budgetLast : p.budget));
      assert.deepEqual(simulate(c.kind, s, got.grid, got.order, budgets).steps, p.steps, "units per step");
    }
  });
}

// D-064: the exhaustive order search and the qpf-aware scheduler against independent Rust code
// (plan_fixture.rs `exhaustive` and `simulate_q`).
for (const c of fx.cases) {
  const s = { nb: c.nb, nr: c.nr, table: c.table };
  const len = c.proofHex.length / 2;
  test(`kind ${c.kind}: exhaustive order search equals the Rust search, never worse than the heuristic`, () => {
    assert.ok(c.exhaustive?.length, "fixture has exhaustive cases (regenerate with plan_fixture.rs)");
    for (const p of c.exhaustive) {
      const base = new Grid(p.first, p.cs, len, SHORT_LAST);
      assert.ok(base.nChunks() - base.k0() <= PERM_MAX, "a grid the search covers");
      const got = planExhaustive(c.kind, s, base, p.budget, p.budgetLast, p.capLast ?? null);
      const heur = plan(c.kind, s, base, p.budget, p.budgetLast, p.capLast ?? null);
      assert.equal(heur?.cranks ?? null, p.heuristicCranks ?? null, "heuristic cranks");
      if (p.none) {
        assert.equal(got, null, JSON.stringify(p));
        continue;
      }
      assert.ok(got, JSON.stringify(p));
      assert.equal(got.cranks, p.cranks, "cranks");
      assert.deepEqual(got.order, p.order, "order");
      assert.equal(got.grid.short, p.short, "short chunk position");
      if (heur) assert.ok(got.cranks <= heur.cranks, "never worse than the heuristic");
    }
  });
  test(`kind ${c.kind}: scheduler at other qpf values equals the Rust one`, () => {
    for (const q of c.qpf) {
      const grid = new Grid(q.first, q.cs, len, SHORT_LAST);
      const r = simulate(c.kind, s, grid, q.order, q.order.map(() => q.budget), q.qpf);
      assert.deepEqual(r.steps, q.steps, `qpf ${q.qpf} steps`);
      assert.equal(r.cranks === Infinity ? null : r.cranks, q.cranks, `qpf ${q.qpf} cranks`);
    }
  });
}

// D-071: plans on InitTail grids (the tail chunk rides in Init's transaction with
// INIT_TAIL_BUDGET; its step is steps[0]) against the Rust planner and search.
for (const c of fx.cases) {
  const s = { nb: c.nb, nr: c.nr, table: c.table };
  const len = c.proofHex.length / 2;
  test(`kind ${c.kind}: InitTail plans equal the Rust ones`, () => {
    assert.equal(fx.initTailBudget, INIT_TAIL_BUDGET, "same INIT_TAIL_BUDGET as testkit.rs");
    assert.ok(c.tail?.length, "fixture has InitTail cases (regenerate with plan_fixture.rs)");
    for (const p of c.tail) {
      assert.ok(p.tail >= tailSectionLen(s, len), "the tail chunk holds the tail section");
      const base = new Grid(p.first, p.cs, len, SHORT_LAST, p.tail);
      assert.ok(base.valid());
      const got = (p.exhaustive ? planExhaustive : plan)(c.kind, s, base, p.budget, p.budgetLast, p.capLast ?? null);
      if (p.none) {
        assert.equal(got, null, JSON.stringify(p));
        continue;
      }
      assert.ok(got, JSON.stringify(p));
      assert.equal(got.grid.tail, p.tail);
      assert.equal(got.grid.short, p.short, "short chunk position");
      assert.deepEqual(got.order, p.order, "order");
      assert.equal(got.cranks, p.cranks, "cranks");
      assert.ok(!got.order.includes(got.grid.tailIndex()), "the tail chunk is not in the order");
      const budgets = got.order.map((_, i) => (i === got.order.length - 1 ? p.budgetLast : p.budget));
      const sim = simulate(c.kind, s, got.grid, got.order, budgets);
      assert.deepEqual(sim.steps, p.steps, "units per step (steps[0] = the tail step)");
      // triggers() skips the tail step: one flag per planned chunk.
      const trig = triggers(c.kind, s, got, p.budget, p.budgetLast);
      assert.equal(trig.length, got.order.length);
      trig.forEach((t, i) => assert.equal(t, p.steps[i + 1].length > 0));
    }
  });
}

test("grid: with a tail chunk, chunks partition the proof and the tail is last", () => {
  for (const tail of [1, 333, 3_000]) {
    for (const short of [SHORT_LAST, 1, 4, 9]) {
      const g = new Grid(700, 1000, 9_350, short, tail);
      if (!g.valid()) continue;
      let at = 0;
      for (let i = 0; i < g.nChunks(); i++) {
        const [a, b] = g.bounds(i);
        assert.equal(a, at);
        assert.ok(b > a);
        assert.equal(g.chunkOf(a), i);
        assert.equal(g.chunkOf(b - 1), i);
        at = b;
      }
      assert.equal(at, 9_350);
      assert.deepEqual(g.bounds(g.tailIndex()), [9_350 - tail, 9_350]);
      assert.ok(g.shortIndex() < g.tailIndex());
    }
    // The short chunk can never be the tail chunk.
    const n = new Grid(700, 1000, 9_350, SHORT_LAST, tail).nChunks();
    assert.equal(new Grid(700, 1000, 9_350, n - 1, tail).valid(), false);
  }
  assert.equal(new Grid(700, 1000, 9_350, SHORT_LAST, 0).tailIndex(), -1);
  assert.equal(new Grid(50, 10, 100, SHORT_LAST, 50).valid(), false, "no body chunk");
  assert.equal(new Grid(0, 10, 100, SHORT_LAST, 100).valid(), false, "tail of the whole proof");
});

test("Init data: InitTail carries tail_len after short_idx; Init is unchanged", () => {
  const refund = "11111111111111111111111111111111";
  const sections = { nb: 1, nr: 1, table: [0, 10, 20, 30, 40, 50] };
  const common = { refund, kind: 2, proofHash: new Uint8Array(32).fill(7), sections, qpf: 6, pubs: new Uint8Array(8), chunk0: new Uint8Array(5).fill(1) };
  const plain = verifierInitData({ ...common, grid: new Grid(5, 20, 60, SHORT_LAST) });
  const withTail = verifierInitData({ ...common, grid: new Grid(5, 20, 60, SHORT_LAST, 10) });
  assert.equal(plain[0], VERIFIER_IX.Init);
  assert.equal(withTail[0], VERIFIER_IX.InitTail);
  assert.equal(VERIFIER_IX.InitTail, 4);
  // tag | refund [32] | kind | cs u32 | first u32 | short u16 = 44 bytes, then tail_len u32 (InitTail only).
  assert.deepEqual([...withTail.subarray(44, 48)], [10, 0, 0, 0]);
  assert.equal(withTail.length, plain.length + 4);
  assert.deepEqual([...withTail.subarray(1, 44)], [...plain.subarray(1, 44)]);
  assert.deepEqual([...withTail.subarray(48)], [...plain.subarray(44)]);
});

test("QPF_CHOICES starts with today's QPF and only holds values the verifier accepts", () => {
  assert.equal(QPF_CHOICES[0], QPF);
  // Every kind's query count (per-kind parameters, D-068) must fit MAX_NF fold units at every choice.
  for (const nq of NUM_QUERIES) {
    for (const q of QPF_CHOICES) assert.ok(Number.isInteger(q) && q >= 1 && Math.ceil(nq / q) <= LIMITS.MAX_NF, `qpf ${q} nq ${nq}`);
  }
});

test("grid: chunks partition the proof with the short chunk anywhere", () => {
  for (const short of [SHORT_LAST, 1, 5, 9]) {
    const g = new Grid(700, 1000, 9_350, short);
    if (!g.valid()) continue;
    let at = 0;
    for (let i = 0; i < g.nChunks(); i++) {
      const [a, b] = g.bounds(i);
      assert.equal(a, at);
      assert.equal(g.chunkOf(a), i);
      assert.equal(g.chunkOf(b - 1), i);
      at = b;
    }
    assert.equal(at, 9_350);
  }
});

// Regression (found in the localnet e2e): the apply proof's tail section sits in the last chunk,
// so a folded plan must not send that chunk last, and a schedule that stalls before Verified must
// not count as "0 cranks".
test("planner: a stalled schedule is never a plan; folded apply plan verifies", () => {
  const s = { nb: 3, nr: 3, table: [0, 5115, 5864, 13751, 21100, 28987, 40626, 54123, 56611, 62386, 64873, 68599, 69678, 72060, 72198] };
  const g = new Grid(360, 960, 72198, SHORT_LAST);
  // D-038: with the refit bounds every apply unit fits 1.25M (T split into T + Z), so the
  // stall is provoked with a budget below apply's largest static bound (C: 1,220,000 under
  // D-039, 855,000 after the 3b.1 refit, D-067), taken from COSTS so a refit keeps the intent.
  const k = COSTS[1];
  const largest = Math.max(k.t, k.z, k.c, ...k.r, ...k.m, ...k.p, k.h, k.fBase + QPF * k.fQ);
  const stalled = simulate(1, s, g, [...Array(75).keys()].map((i) => i + 1), Array(75).fill(largest - 5_000));
  assert.equal(stalled.cranks, Infinity);
  const p = plan(1, s, g, 1_380_000, 1_250_000, 799);
  assert.ok(p);
  assert.equal(p.cranks, 0);
  assert.notEqual(p.order.at(-1), p.grid.chunkOf(72197), "tail chunk is not the last one sent");
  const budgets = p.order.map((_, i) => (i === p.order.length - 1 ? 1_250_000 : 1_380_000));
  assert.equal(simulate(1, s, p.grid, p.order, budgets).cranks, 0);
});
