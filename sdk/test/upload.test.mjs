// Sender.upload robustness (D-031), offline with a mocked RPC:
//  (a) chunk simulations that fail with pqcb InvalidAccount (stale RPC view) are retried and the
//      upload succeeds; every chunk simulation carries minContextSlot = the create tx's slot;
//  (b) a hard failure stops the remaining chunk writes, closes the buffer and throws an
//      UploadError carrying the buffer address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSigner, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { Sender, TAG, UploadError } from "../dist/index.js";

const CREATE_SLOT = 4242n;

/** Tag byte of the last instruction in a base64 wire transaction. */
function lastTag(wire) {
  const tx = getTransactionDecoder().decode(Buffer.from(wire, "base64"));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  return msg.instructions[msg.instructions.length - 1].data[0];
}

async function setup(simulateChunk) {
  const payer = await generateKeyPairSigner();
  const programId = (await generateKeyPairSigner()).address;
  const calls = { chunks: 0, chunkOk: 0, closes: 0, minSlots: [], sent: 0 };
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
        const tag = lastTag(wire);
        if (tag === TAG.InitProofBuffer) return ok();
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
  const sender = new Sender(rpc, {}, payer, programId, "legacy");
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
  const r = await quiet(() => sender.upload(1, new Uint8Array(8 * 500).fill(1), 500, 8));
  assert.equal(r.signatures.length, 1 + 8);
  assert.equal(calls.chunkOk, 8);
  assert.equal(calls.chunks, 8 + 3);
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
  const err = await quiet(() => sender.upload(1, new Uint8Array(2 * 500).fill(1), 500, 1).then(() => null, (e) => e));
  assert.ok(err instanceof UploadError);
  assert.equal(calls.chunks, 3);
  assert.equal(calls.closes, 1);
});
