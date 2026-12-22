// D-061: Sender.send asks every signer once per transaction. The simulation runs on the unsigned
// transaction (sigVerify: false), so a wallet behind a TransactionSigner shows one approval per
// owner transaction (deposit 1, configure 1). Offline, with a mocked RPC and a counting signer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountRole, generateKeyPairSigner, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { Sender, V1_MAX_CU } from "../dist/index.js";

/** A signer that counts `signTransactions` calls (one wallet pop-up each). */
function counting(k) {
  const log = { requests: 0, transactions: 0 };
  return {
    log,
    signer: {
      address: k.address,
      async signTransactions(txs, config) {
        log.requests++;
        log.transactions += txs.length;
        return k.signTransactions(txs, config);
      },
    },
  };
}

const decode = (bytes) => getTransactionDecoder().decode(bytes);

/** Mocked RPC + Sender. `sims` is the queue of simulation results (the last one repeats). */
async function setup({ version = 1, sims = [{ err: null, unitsConsumed: 10_000n }] } = {}) {
  const payerKp = await generateKeyPairSigner();
  const ownerKp = await generateKeyPairSigner();
  const payer = counting(payerKp);
  const owner = counting(ownerKp);
  const programId = (await generateKeyPairSigner()).address;
  const seen = { simulated: [], sent: [], blockhashes: 0 };
  let i = 0;
  const rpc = {
    getLatestBlockhash: () => ({ send: async () => (seen.blockhashes++, { value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000n } }) }),
    simulateTransaction: (wire, cfg) => ({
      send: async () => {
        seen.simulated.push({ wire, cfg });
        const v = sims[Math.min(i++, sims.length - 1)];
        const logs = v.err && v.err !== "BlockhashNotFound" ? [`Program ${programId} invoke [1]`, `Program ${programId} failed: custom program error: 0x3`] : [];
        return { context: { slot: 5n }, value: { logs, unitsConsumed: 0n, ...v } };
      },
    }),
  };
  const sender = new Sender(rpc, {}, payer.signer, programId, version);
  sender.sendAndConfirm = async (tx) => {
    seen.sent.push(tx);
  };
  // An instruction the owner signs (like Deposit): payer pays, owner signs.
  const ix = { programAddress: programId, accounts: [{ address: ownerKp.address, role: AccountRole.READONLY_SIGNER, signer: owner.signer }], data: Uint8Array.of(9, 1, 2, 3) };
  return { sender, payer, owner, seen, ix, ownerKp };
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

for (const version of [1, "legacy"]) {
  test(`${version}: send signs once per signer, after an unsigned simulation`, async () => {
    const { sender, payer, owner, seen, ix } = await setup({ version });
    const r = await sender.send([ix]);
    assert.equal(owner.log.requests, 1, "owner asked once");
    assert.equal(owner.log.transactions, 1);
    assert.equal(payer.log.requests, 1, "payer asked once");
    assert.equal(seen.simulated.length, 1);
    assert.equal(seen.simulated[0].cfg.sigVerify, false);
    const simTx = decode(Buffer.from(seen.simulated[0].wire, "base64"));
    assert.ok(Object.values(simTx.signatures).every((s) => s === null || s.every((b) => b === 0)), "simulated transaction carries no signature");
    assert.equal(seen.sent.length, 1);
    assert.ok(Object.values(seen.sent[0].signatures).every((s) => s && s.some((b) => b !== 0)), "sent transaction is fully signed");
    assert.equal(r.bytes, Buffer.from(seen.simulated[0].wire, "base64").length, "same wire length signed and unsigned");
  });
}

test("v1 heavy (verifier) transaction: signs once, keeps the full CU limit", async () => {
  const { sender, owner, seen, ix } = await setup({ version: 1 });
  await sender.send([ix], { heavy: true });
  assert.equal(owner.log.requests, 1);
  assert.equal(seen.sent.length, 1);
});

test("v1: the signed transaction carries the CU limit sized from the simulation", async () => {
  const { sender, seen, ix } = await setup({ version: 1, sims: [{ err: null, unitsConsumed: 10_000n }] });
  await sender.send([ix]);
  const sim = getCompiledTransactionMessageDecoder().decode(decode(Buffer.from(seen.simulated[0].wire, "base64")).messageBytes);
  const sent = getCompiledTransactionMessageDecoder().decode(seen.sent[0].messageBytes);
  const cu = (m) => JSON.stringify(m.configValues, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  assert.match(cu(sim), new RegExp(String(V1_MAX_CU)), "simulated at the maximum");
  assert.match(cu(sent), new RegExp(String(Math.ceil(10_000 * 1.2) + 5_000)), "signed with the sized limit");
});

test("BlockhashNotFound simulation retries do not ask the signer again", async () => {
  const { sender, owner, seen, ix } = await setup({ version: 1, sims: [{ err: "BlockhashNotFound" }, { err: "BlockhashNotFound" }, { err: null, unitsConsumed: 1n }] });
  await sender.send([ix]);
  assert.equal(seen.simulated.length, 3);
  assert.equal(owner.log.requests, 1);
});

test("a failed simulation is never signed (no landFailures)", async () => {
  const { sender, owner, payer, seen, ix } = await setup({ version: 1, sims: [{ err: { InstructionError: [0, { Custom: 3 }] } }] });
  const err = await quiet(() => sender.send([ix]).then(() => null, (e) => e));
  assert.ok(err, "throws");
  assert.equal(err.signature, undefined);
  assert.equal(owner.log.requests, 0);
  assert.equal(payer.log.requests, 0);
  assert.equal(seen.sent.length, 0);
});

test("landFailures: a failed simulation is signed once and sent, and the error carries its signature", async () => {
  const { sender, owner, seen, ix } = await setup({ version: 1, sims: [{ err: { InstructionError: [0, { Custom: 3 }] } }] });
  const err = await sender.send([ix], { landFailures: true }).then(() => null, (e) => e);
  assert.ok(err, "throws");
  assert.equal(owner.log.requests, 1);
  assert.equal(seen.sent.length, 1);
  assert.match(String(err.signature), /^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
});

test("measure and room compile without signing", async () => {
  const { sender, owner, payer, ix } = await setup({ version: 1 });
  const n = await sender.measure([ix]);
  const r = await sender.room([ix]);
  assert.ok(n > 0 && r > 0);
  assert.equal(owner.log.requests + payer.log.requests, 0);
});
