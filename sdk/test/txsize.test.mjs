// Transaction size (D-040), offline with a mocked RPC:
//  (a) detectMaxTxBytes reads feature gates and never assumes: legacy is 1,232 with no RPC call,
//      v1 is 4,096 unless an active gate raises it, and an RPC failure falls back to the base;
//  (b) Sender.room sizes a chunk from a real serialization so the transaction is exactly the
//      limit (legacy 1,232, v1 4,096, and 8,192 for a future SIMD-0742 gate) and never more;
//  (c) setMaxTxBytes refuses sizes the format cannot have.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSigner } from "@solana/kit";
import { detectMaxTxBytes, FEATURE_PROGRAM, LEGACY_TX_BYTES, Sender, TX_SIZE_GATES, V1_TX_BYTES, writeProofChunkIx, writeStepIx } from "../dist/index.js";

const featureAccount = (active) => ({ owner: FEATURE_PROGRAM, data: [Buffer.from(active ? [1, 0, 0xa6, 0x5a, 0x1d, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0, 0, 0, 0]).toString("base64"), "base64"] });
const rpcWith = (accounts, calls = { n: 0 }) => ({
  getMultipleAccounts: (keys) => ({
    send: async () => {
      calls.n++;
      return { value: keys.map((k) => accounts[k] ?? null) };
    },
  }),
  getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n } }) }),
});
const GATE_8K = "SiMDGate8K11111111111111111111111111111111";

test("legacy: 1,232 bytes, no RPC call", async () => {
  const calls = { n: 0 };
  const d = await detectMaxTxBytes(rpcWith({}, calls), "legacy");
  assert.equal(d.bytes, LEGACY_TX_BYTES);
  assert.equal(calls.n, 0);
});

test("v1: 4,096 bytes when the SIMD-0385 gate is active (devnet today)", async () => {
  const d = await detectMaxTxBytes(rpcWith({ [TX_SIZE_GATES[0].feature]: featureAccount(true) }), 1);
  assert.equal(d.bytes, V1_TX_BYTES);
  assert.deepEqual(d.gates.map((g) => [g.simd, g.active]), [["SIMD-0385", true]]);
});

test("v1: a larger gate counts only once it is active", async () => {
  const gates = [...TX_SIZE_GATES, { feature: GATE_8K, bytes: 8192, simd: "SIMD-0742" }];
  const base = { [TX_SIZE_GATES[0].feature]: featureAccount(true) };
  assert.equal((await detectMaxTxBytes(rpcWith(base), 1, gates)).bytes, 4096, "gate account missing");
  assert.equal((await detectMaxTxBytes(rpcWith({ ...base, [GATE_8K]: featureAccount(false) }), 1, gates)).bytes, 4096, "gate pending");
  assert.equal((await detectMaxTxBytes(rpcWith({ ...base, [GATE_8K]: { ...featureAccount(true), owner: "11111111111111111111111111111111" } }), 1, gates)).bytes, 4096, "not a feature account");
  assert.equal((await detectMaxTxBytes(rpcWith({ ...base, [GATE_8K]: featureAccount(true) }), 1, gates)).bytes, 8192, "gate active");
});

test("v1: RPC failure falls back to 4,096 and reports the error", async () => {
  const rpc = { getMultipleAccounts: () => ({ send: async () => { throw new Error("boom"); } }) };
  const d = await detectMaxTxBytes(rpc, 1);
  assert.equal(d.bytes, 4096);
  assert.match(d.error, /boom/);
});

async function sender(version, max) {
  const payer = await generateKeyPairSigner();
  const program = (await generateKeyPairSigner()).address;
  const s = new Sender(rpcWith({}), {}, payer, program, version);
  if (max) s.setMaxTxBytes(max);
  return { s, payer, program };
}

for (const [version, max] of [["legacy", undefined], [1, undefined], [1, 8192]]) {
  test(`room: chunk transactions fill exactly ${max ?? (version === 1 ? 4096 : 1232)} bytes (${version})`, async () => {
    const { s, payer, program } = await sender(version, max);
    const limit = s.maxTxBytes;
    const buf = (await generateKeyPairSigner()).address;
    // Buffer upload chunk (WriteProofChunk).
    const n = await s.room([writeProofChunkIx(program, payer, buf, 0, new Uint8Array(0))]);
    assert.equal(await s.measure([writeProofChunkIx(program, payer, buf, 90_000, new Uint8Array(n).fill(7))]), limit);
    assert.ok((await s.measure([writeProofChunkIx(program, payer, buf, 0, new Uint8Array(n + 1))])) > limit);
    // Verify-session chunk (WriteStep, heavy: CU limit + heap frame).
    const m = await s.room([writeStepIx(program, payer, buf, 0, new Uint8Array(0), 1_380_000)], { heavy: true });
    assert.equal(await s.measure([writeStepIx(program, payer, buf, 60_000, new Uint8Array(m), 1_380_000)], { heavy: true }), limit);
    console.log(`${version} limit ${limit}: upload chunk ${n} B, verify chunk ${m} B`);
  });
}

test("setMaxTxBytes refuses impossible sizes", async () => {
  const { s: legacy } = await sender("legacy");
  assert.throws(() => legacy.setMaxTxBytes(4096));
  legacy.setMaxTxBytes(1232);
  const { s: v1 } = await sender(1);
  assert.throws(() => v1.setMaxTxBytes(1232));
  assert.throws(() => v1.setMaxTxBytes(4096.5));
  v1.setMaxTxBytes(8192);
  assert.equal(v1.maxTxBytes, 8192);
});
