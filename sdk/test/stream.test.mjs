// The TypeScript scheduler/planner port (src/stream.ts) and the WASM section table against the
// Rust originals: fixture from bench/verifier-cu/streaming/examples/plan_fixture.rs (one proof per
// circuit, plans for v1-sized and legacy-sized grids, with and without a capped last chunk).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadNodeCore } from "../dist/node.js";
import { COSTS, Grid, LIMITS, NUM_QUERIES, parseSections, plan, planExhaustive, PERM_MAX, QPF, QPF_CHOICES, simulate, SHORT_LAST } from "../dist/index.js";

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
