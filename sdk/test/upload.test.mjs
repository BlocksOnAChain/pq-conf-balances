// Sender.upload robustness (D-031), offline with a mocked RPC:
//  (a) chunk simulations that fail with pqcb InvalidAccount (stale RPC view) are retried and the
//      upload succeeds; every chunk simulation carries minContextSlot = the create tx's slot;
//  (b) a hard failure stops the remaining chunk writes, closes the buffer and throws an
//      UploadError carrying the buffer address;
//  (c) D-062: the first transaction carries create + init + the first chunk; a small upload
//      (the 1,169-byte channel payload) is one v1 transaction, and legacy falls back to more.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSigner, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { Sender, TAG, UploadError } from "../dist/index.js";

const CREATE_SLOT = 4242n;

/** Tag bytes of the instructions in a base64 wire transaction. */
function tags(wire) {
  const tx = getTransactionDecoder().decode(Buffer.from(wire, "base64"));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  // legacy: instructions[].data; v1: instructionPayloads[].instructionData (@solana/kit 8.6).
  return msg.instructions ? msg.instructions.map((ix) => ix.data?.[0]) : msg.instructionPayloads.map((p) => p.instructionData[0]);
}

async function setup(simulateChunk, version = "legacy") {
  const payer = await generateKeyPairSigner();
  const programId = (await generateKeyPairSigner()).address;
  const calls = { chunks: 0, chunkOk: 0, closes: 0, minSlots: [], sent: 0, first: [] };
  const ok = (units = 1000n) => ({ context: { slot: CREATE_SLOT + 1n }, value: { err: null, logs: [], unitsConsumed: units } });
  const fail = (code) => ({
    context: { slot: CREATE_SLOT - 3n },
    value: { err: { InstructionError: [0, { Custom: code }] }, logs: [`Program ${programId} invoke [1]`, `Program ${programId} failed: custom program error: 0x${code.toString(16)}`], unitsConsumed: 0n },
  });
  const rpc = {
    getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000n } }) }),
    getMinimumBalanceForRentExemption: () => ({ send: async () => 1_000_000n }),
    getSignatureStatuses: () => ({ send: async () => ({ value: [{ slot: CREATE_SLOT }] }) }),
    simulateTransaction: (wire, cfg) => ({
      send: async () => {
        await new Promise((r) => setTimeout(r, 2));
        const t = tags(wire);
        if (t.includes(TAG.InitProofBuffer)) {
          calls.first.push({ tags: t, bytes: Buffer.from(wire, "base64").length });
          return ok();
        }
        const tag = t.at(-1);
        if (tag === TAG.CloseProofBuffer) {
          calls.closes++;
          return ok();
        }
        assert.equal(tag, TAG.WriteProofChunk);
        calls.minSlots.push(cfg.minContextSlot);
        const r = simulateChunk(calls.chunks++, calls);
        if (r === null) {
          calls.chunkOk++;
          return ok();
        }
        return fail(r);
      },
    }),
  };
  const sender = new Sender(rpc, {}, payer, programId, version);
  sender.sendAndConfirm = async () => {
    calls.sent++;
  };
  return { sender, calls };
}

const quiet = async (fn) => {
  const w = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = w;
  }
};

test("stale-view chunk simulations (Custom 13) are retried and the upload succeeds", async () => {
  // 8 chunks; the first 3 chunk simulations see a backend that has not caught up.
  const { sender, calls } = await setup((n) => (n < 3 ? 13 : null));
  const len = 8 * 500;
  const head = await sender.uploadHead(1, len);
  const writes = Math.ceil((len - head) / 500);
  assert.ok(head > 0 && writes >= 4, `legacy first tx carries ${head} bytes`);
  const r = await quiet(() => sender.upload(1, new Uint8Array(len).fill(1), 500, 8));
  assert.equal(r.signatures.length, 1 + writes);
  assert.equal(r.signatures.length, Sender.uploadTxCount(len, head, 500));
  assert.equal(calls.chunkOk, writes);
  assert.equal(calls.chunks, writes + 3);
  assert.equal(calls.closes, 0);
  assert.ok(calls.minSlots.every((s) => s === CREATE_SLOT), "every chunk simulation carries minContextSlot");
});

test("a hard failure stops remaining chunks, closes the buffer, and the error carries the buffer", async () => {
  // 40 chunks, concurrency 4: the 3rd chunk simulation fails hard (Unauthorized, code 14).
  const { sender, calls } = await setup((n) => (n === 2 ? 14 : null));
  const err = await quiet(() => sender.upload(1, new Uint8Array(40 * 100).fill(1), 100, 4).then(() => null, (e) => e));
  assert.ok(err instanceof UploadError, `expected UploadError, got ${err}`);
  assert.match(err.buffer, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.equal(err.closed, true);
  assert.equal(calls.closes, 1);
  assert.ok(calls.chunks < 40, `remaining chunks stopped (simulated ${calls.chunks} of 40)`);
  assert.equal(err.cause?.errorName, "Unauthorized");
});

test("a stale view that never catches up gives up after CHUNK_TRIES and still closes", async () => {
  const { sender, calls } = await setup(() => 13);
  const err = await quiet(() => sender.upload(1, new Uint8Array(2 * 1000).fill(1), 500, 1).then(() => null, (e) => e));
  assert.ok(err instanceof UploadError);
  assert.equal(calls.chunks, 3);
  assert.equal(calls.closes, 1);
});

test("D-062: a 1,169-byte channel payload is one v1 transaction (create + init + write)", async () => {
  const { sender, calls } = await setup(() => null, 1);
  const payload = new Uint8Array(1_169).fill(7);
  assert.equal(await sender.uploadHead(2, payload.length), payload.length);
  const r = await sender.upload(2, payload, 3_000, 8);
  assert.equal(r.signatures.length, 1);
  assert.equal(calls.chunks, 0, "no separate chunk write");
  assert.deepEqual(calls.first[0].tags.slice(-2), [TAG.InitProofBuffer, TAG.WriteProofChunk]);
  assert.ok(calls.first[0].bytes <= 4_096, `${calls.first[0].bytes} bytes`);
  assert.equal(r.lastSlot, CREATE_SLOT);
});

test("D-062: the same payload on legacy (1,232 bytes) falls back to a first transaction plus writes, each within the limit", async () => {
  const { sender, calls } = await setup(() => null);
  const payload = new Uint8Array(1_169).fill(7);
  const head = await sender.uploadHead(2, payload.length);
  assert.ok(head > 0 && head < payload.length, `head ${head}`);
  const chunk = 900;
  const r = await sender.upload(2, payload, chunk, 8);
  assert.equal(r.signatures.length, Sender.uploadTxCount(payload.length, head, chunk));
  assert.ok(r.signatures.length >= 2);
  assert.ok(calls.first[0].bytes <= 1_232, `first tx ${calls.first[0].bytes} bytes`);
  assert.equal(calls.chunks, r.signatures.length - 1);
});

test("D-062: every byte is written exactly once across the first transaction and the chunk writes", async () => {
  const seen = [];
  const { sender } = await setup(() => null, 1);
  const orig = sender.send.bind(sender);
  sender.send = async (ixs, o) => {
    for (const ix of ixs) if (ix.data[0] === TAG.WriteProofChunk) seen.push([new DataView(ix.data.buffer, ix.data.byteOffset).getUint32(1, true), ix.data.length - 5]);
    return orig(ixs, o);
  };
  const len = 10_000;
  const head = await sender.uploadHead(1, len);
  await sender.upload(1, new Uint8Array(len), 3_000, 2);
  seen.sort((a, b) => a[0] - b[0]);
  assert.equal(seen[0][0], 0);
  assert.equal(seen[0][1], head);
  let at = 0;
  for (const [o, n] of seen) {
    assert.equal(o, at);
    at += n;
  }
  assert.equal(at, len);
});
