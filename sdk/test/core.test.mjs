// WASM core in Node: keys, channel, note sealing, transfer proof, auditor decryption.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadNodeCore } from "../dist/node.js";
import { decodeAmountAndRand, words, parseEvents, ERRORS } from "../dist/index.js";

const core = loadNodeCore();

test("seed backup is 24 words and round-trips", () => {
  const seed = core.newSeed();
  const w = core.seedToWords(seed);
  assert.equal(w.split(" ").length, 24);
  assert.deepEqual(core.wordsToSeed(w), seed);
});

test("shares: any two of three rebuild the auditor seed", () => {
  const s = core.newSeed();
  const sh = core.splitShares(s);
  const part = (i) => sh.slice(33 * i, 33 * i + 33);
  assert.deepEqual(core.combineShares(part(0), part(2)), s);
  assert.deepEqual(core.combineShares(part(2), part(1)), s);
});

test("X-Wing channel + pair secret + ratchet + note (format v2)", () => {
  const bob = core.newSeed();
  const pk = core.viewPublicKey(bob);
  assert.equal(pk.length, 1216);
  const [mint, from, to] = [1, 2, 3].map((x) => new Uint8Array(32).fill(x));
  const chain0 = core.pairSecret(core.newSeed(), mint, from, to, core.keccak(pk));
  const payload = core.sealChannel(pk, chain0, mint, from, to);
  assert.equal(payload.length, 1169);
  assert.deepEqual(core.openChannel(bob, payload, mint, from, to), chain0);
  assert.throws(() => core.openChannel(core.newSeed(), payload, mint, from, to)); // AES-GCM rejects
  const r = core.randomElems();
  const cm = core.commitNote(250000n, r);
  const sealed = core.sealNote(chain0, 5, 250000n, r, cm);
  assert.equal(sealed.length, 61);
  assert.equal(core.sealedIndex(sealed), 5);
  const o = decodeAmountAndRand(core.openNote(chain0, sealed, cm));
  assert.equal(o.v, 250000n);
  assert.deepEqual(o.r, r);
  const kn = core.noteKey(chain0, 5, cm);
  assert.equal(decodeAmountAndRand(core.openNoteWithKey(kn, sealed, cm)).v, 250000n);
  assert.throws(() => core.openNoteWithKey(core.noteKey(chain0, 4, cm), sealed, cm));
});

test("transfer proof in WASM: verifies; recipient and auditor decrypt the amount", () => {
  const alice = core.newSeed();
  const mint = new Uint8Array(32).fill(1);
  const sk = core.spendKey(alice);
  const ka = core.auditorKey(alice, mint, 1);
  const r = core.randomElems();
  const rNew = core.randomElems();
  const rO = core.randomElems();
  const ctx = core.ctxDigest(new Uint8Array(32), mint, 0, new Uint8Array(32).fill(2), 1, core.ctxAux(new Uint8Array(68), new Uint8Array(61), new Uint8Array()));
  const t0 = performance.now();
  const out = core.proveTransfer(sk, 1_000_000n, r, 250_000n, rNew, rO, ka, ctx);
  const ms = performance.now() - t0;
  console.log(`wasm(node) transfer prove: ${ms.toFixed(0)} ms, ${out.proof.length} bytes`);
  assert.ok(core.verify("transfer", out.proof, out.pubs));
  const bad = out.proof.slice();
  bad[bad.length >> 1] ^= 1;
  assert.equal(core.verify("transfer", bad, out.pubs), false);
  const p = out.pubs;
  const d = decodeAmountAndRand(core.auditorDecrypt(ka, p.slice(0, 32), Uint32Array.from(words(p.slice(160, 208)))));
  assert.equal(d.v, 250_000n);
  assert.deepEqual(core.commitNote(d.v, d.r), p.slice(96, 128));
  assert.throws(() => core.proveTransfer(sk, 10n, r, 11n, rNew, rO, ka, ctx));
});

test("event parsing and error table", () => {
  const b64 = (u8) => Buffer.from(u8).toString("base64");
  const acct = new Uint8Array(32).fill(3);
  const amt = new Uint8Array(8);
  new DataView(amt.buffer).setBigUint64(0, 42n, true);
  const P = "11111111111111111111111111111111";
  const ev = parseEvents([`Program ${P} invoke [1]`, `Program data: ${b64(Buffer.from("pqcb"))} ${b64([4])} ${b64(acct)} ${b64(amt)} ${b64(amt)}`, `Program ${P} success`], P);
  assert.equal(ev[0].type, "Deposited");
  assert.equal(ev[0].amount, 42n);
  assert.equal(ERRORS[0], "StaleCommitment");
  assert.equal(ERRORS[6], "RateLimited");
});

test("vk hashes: WASM core matches the verifier's generated constants, one per kind (D-068)", async () => {
  const { VK, PROOF_PARAMS } = await import("../dist/index.js");
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  const kinds = ["transfer", "apply", "withdraw"];
  const seen = new Set();
  kinds.forEach((k, i) => {
    assert.equal(VK[i].kind, k);
    assert.equal(core.vkLabel(k), VK[i].label, k);
    assert.equal(hex(core.vkHash(k)), VK[i].hash, k);
    // The label names the salt size, AIR revision, Plonky3 layout revision (P1 + P2, D-075/D-076) and this
    // kind's FRI parameters.
    assert.match(VK[i].label, /-s5-/);
    assert.match(VK[i].label, /-air2-lay2$/);
    assert.ok(VK[i].label.includes(`-b${1 << PROOF_PARAMS[i].logBlowup}-`), VK[i].label);
    assert.ok(VK[i].label.includes(`-f${PROOF_PARAMS[i].logFinalPolyLen}-`), VK[i].label);
    assert.ok(VK[i].label.includes(`-q${PROOF_PARAMS[i].numQueries}-`), VK[i].label);
    // keccak256("pqcb/vk/v2/{kind}/{label}") computed here with the core's keccak.
    assert.equal(hex(core.keccak(new TextEncoder().encode(`pqcb/vk/v2/${k}/${VK[i].label}`))), VK[i].hash, k);
    seen.add(VK[i].hash);
  });
  assert.equal(seen.size, 3);
  assert.throws(() => core.vkHash("nope"));
});
