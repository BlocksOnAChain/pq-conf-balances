// Event attribution (D-046): only "Program data:" lines written by the pqcb program count.
// Fixture: real LiteSVM logs from programs/pqcb/tests/flow.rs `event_spoof_from_another_program`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEvents, txEvents } from "../dist/index.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/event-spoof.json", import.meta.url), "utf8"));
const P = fx.program;

test("a pqcb-formatted ChannelOpened written by another program is ignored", () => {
  const ev = parseEvents(fx.logs.spoofAlone, P);
  assert.deepEqual(ev.map((e) => e.type), [], `forged events accepted: ${JSON.stringify(ev.map((e) => [e.type, e.from, e.to]))}`);
});

test("next to a real pqcb instruction, only the pqcb program's event counts", () => {
  const ev = parseEvents(fx.logs.depositAndSpoof, P);
  assert.deepEqual(ev.map((e) => e.type), ["Deposited"]);
  assert.equal(ev[0].account, fx.alice);
  assert.equal(ev[0].amount, 2000n);
});

test("real pqcb events are still parsed", () => {
  const ev = parseEvents(fx.logs.realDeposit, P);
  assert.deepEqual(ev.map((e) => e.type), ["Deposited"]);
  assert.equal(ev[0].amount, 1000n);
  // Attributed to another program id, the same real logs yield nothing.
  assert.deepEqual(parseEvents(fx.logs.realDeposit, fx.spoofProgram), []);
});

test("CPI depth, truncated logs and failed transactions", () => {
  const data = fx.logs.realDeposit.find((l) => l.startsWith("Program data: "));
  const S = fx.spoofProgram;
  // pqcb invoked by another program (depth 2): its line counts; the caller's line after return does not.
  const cpi = [`Program ${S} invoke [1]`, `Program ${P} invoke [2]`, data, `Program ${P} success`, data, `Program ${S} success`];
  assert.equal(parseEvents(cpi, P).length, 1);
  // Another program invoked by pqcb: its line does not count; pqcb's line after the return does.
  const inner = [`Program ${P} invoke [1]`, `Program ${S} invoke [2]`, data, `Program ${S} success`, data, `Program ${P} success`];
  assert.equal(parseEvents(inner, P).length, 1);
  // After "Log truncated" attribution is unknown: nothing more is accepted.
  assert.equal(parseEvents([`Program ${P} invoke [1]`, "Log truncated", data], P).length, 0);
  // A line outside any invocation is ignored.
  assert.equal(parseEvents([data], P).length, 0);
  // Failed transactions carry no events.
  const ok = { meta: { err: null, logMessages: fx.logs.realDeposit } };
  assert.equal(txEvents(ok, P).length, 1);
  assert.equal(txEvents({ meta: { err: { InstructionError: [0, { Custom: 1 }] }, logMessages: fx.logs.realDeposit } }, P).length, 0);
  assert.equal(txEvents(null, P).length, 0);
});
