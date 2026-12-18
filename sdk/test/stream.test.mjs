// The TypeScript scheduler/planner port (src/stream.ts) and the WASM section table against the
// Rust originals: fixture from bench/verifier-cu/streaming/examples/plan_fixture.rs (one proof per
// circuit, plans for v1-sized and legacy-sized grids, with and without a capped last chunk).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadNodeCore } from "../dist/node.js";
import { Grid, parseSections, plan, simulate, SHORT_LAST } from "../dist/index.js";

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
  // stall is provoked with a budget below apply's largest bound (C, 1,220,000; D-039).
  const stalled = simulate(1, s, g, [...Array(75).keys()].map((i) => i + 1), Array(75).fill(1_200_000));
  assert.equal(stalled.cranks, Infinity);
  const p = plan(1, s, g, 1_380_000, 1_250_000, 799);
  assert.ok(p);
  assert.equal(p.cranks, 0);
  assert.notEqual(p.order.at(-1), p.grid.chunkOf(72197), "tail chunk is not the last one sent");
  const budgets = p.order.map((_, i) => (i === p.order.length - 1 ? 1_250_000 : 1_380_000));
  assert.equal(simulate(1, s, p.grid, p.order, budgets).cranks, 0);
});
