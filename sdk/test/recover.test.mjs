// Recovery of abandoned one-click accounts (D-050), offline with a mocked RPC:
//  (a) findRecoverable asks getProgramAccounts for verify sessions (magic PQCBVS02, refund at
//      SESSION.O_REFUND) and proof buffers (disc pqcbPBF2, refund at offset 49) of the wallet;
//  (b) recoverAbandoned closes them all in ONE wallet request, packed into legacy transactions of at
//      most 1,232 bytes, each close naming the wallet as signer and as refund account;
//  (c) `exclude` skips accounts; nothing to recover asks the wallet nothing; a failing close
//      transaction is reported and the others still land.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSigner, getBase58Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { BUF_REFUND_OFFSET, createPqcbClient, keypairWalletStandard, LEGACY_TX_BYTES, SESSION, TAG } from "../dist/index.js";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

async function setup({ sessions = 0, buffers = 0, failTx = -1 } = {}) {
  const payer = await generateKeyPairSigner();
  const programId = (await generateKeyPairSigner()).address;
  const verifier = (await generateKeyPairSigner()).address;
  const owner = await generateKeyPairSigner();
  const accounts = { [verifier]: [], [programId]: [] };
  for (let i = 0; i < sessions; i++) {
    const d = new Uint8Array(SESSION.O_STATUS + 1);
    d.set(new TextEncoder().encode(SESSION.MAGIC), 0);
    d[SESSION.O_STATUS] = 1 + (i % 3);
    accounts[verifier].push({ pubkey: (await generateKeyPairSigner()).address, account: { lamports: 100_000_000n + BigInt(i), data: [b64(d), "base64"] } });
  }
  for (let i = 0; i < buffers; i++) {
    const d = new Uint8Array(41);
    d.set(new TextEncoder().encode("pqcbPBF2"), 0);
    d[40] = 4;
    accounts[programId].push({ pubkey: (await generateKeyPairSigner()).address, account: { lamports: 9_000_000n, data: [b64(d), "base64"] } });
  }
  const calls = { gpa: [], simulated: 0 };
  const rpc = {
    getProgramAccounts: (program, cfg) => ({
      send: async () => {
        calls.gpa.push({ program, cfg });
        return accounts[program] ?? [];
      },
    }),
    getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000n } }) }),
    simulateTransaction: () => ({
      send: async () => {
        const n = calls.simulated++;
        return { context: { slot: 10n }, value: n === failTx ? { err: { InstructionError: [0, { Custom: 0x5602 }] }, logs: [] } : { err: null, logs: [] } };
      },
    }),
    sendTransaction: () => ({ send: async () => "sig" }),
    getSignatureStatuses: () => ({ send: async () => ({ value: [{ confirmationStatus: "confirmed", err: null, slot: 11n }] }) }),
    isBlockhashValid: () => ({ send: async () => ({ value: true }) }),
    getTransaction: () => ({ send: async () => ({ slot: 11n, meta: { fee: 5000n, err: null, logMessages: [] } }) }),
  };
  const client = createPqcbClient({ rpc, rpcSubscriptions: {}, payer, programId, core: {}, verifierProgram: verifier });
  const kw = keypairWalletStandard(owner);
  const wires = [];
  const wallet = { address: kw.wallet.address, signTransactions: async (ws) => (wires.push(...ws), kw.wallet.signTransactions(ws)) };
  return { client, wallet, owner, programId, verifier, accounts, calls, wires, log: kw.log };
}

function decode(wire) {
  const tx = getTransactionDecoder().decode(wire);
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  return { tx, msg };
}

test("findRecoverable filters by layout magic and the refund offset, and sums the lamports", async () => {
  const s = await setup({ sessions: 3, buffers: 2 });
  const r = await s.client.findRecoverable(s.wallet.address);
  assert.equal(r.accounts.length, 5);
  assert.equal(r.lamports, 3n * 100_000_000n + 3n + 2n * 9_000_000n);
  assert.deepEqual(r.accounts.filter((x) => x.kind === "verify-session").map((x) => x.state), [1, 2, 3]);
  assert.ok(r.accounts.filter((x) => x.kind === "proof-buffer").every((x) => x.state === 4 && x.program === s.programId));
  const sv = s.calls.gpa.find((c) => c.program === s.verifier).cfg;
  assert.deepEqual(sv.filters[0].memcmp, { offset: 0n, bytes: b64(new TextEncoder().encode("PQCBVS02")), encoding: "base64" });
  assert.deepEqual(sv.filters[1].memcmp, { offset: BigInt(SESSION.O_REFUND), bytes: s.wallet.address, encoding: "base58" });
  assert.equal(SESSION.O_REFUND, 8800);
  const pb = s.calls.gpa.find((c) => c.program === s.programId).cfg;
  assert.deepEqual(pb.filters[0].memcmp, { offset: 0n, bytes: b64(new TextEncoder().encode("pqcbPBF2")), encoding: "base64" });
  assert.deepEqual(pb.filters[1].memcmp, { offset: BigInt(BUF_REFUND_OFFSET), bytes: s.wallet.address, encoding: "base58" });
  assert.equal(BUF_REFUND_OFFSET, 49);
});

test("recoverAbandoned: one wallet request, legacy transactions within 1,232 bytes, wallet signs and receives", async () => {
  const s = await setup({ sessions: 30, buffers: 20 });
  const r = await s.client.recoverAbandoned({ wallet: s.wallet });
  assert.equal(r.walletRequests, 1);
  assert.equal(s.log.requests, 1, "exactly one signing request");
  assert.ok(s.wires.length > 1, "50 closes need several transactions");
  assert.equal(r.recovered.length, 50);
  assert.equal(r.failed.length, 0);
  assert.equal(r.lamports, r.recovered.reduce((t, x) => t + x.lamports, 0n));
  assert.equal(r.walletFees, 5000n * BigInt(s.wires.length));
  const walletBytes = getBase58Encoder().encode(s.wallet.address);
  let closes = 0;
  for (const w of s.wires) {
    assert.ok(w.length <= LEGACY_TX_BYTES, `transaction of ${w.length} bytes`);
    const { msg } = decode(w);
    assert.equal(msg.version, "legacy");
    assert.equal(msg.staticAccounts[0], s.wallet.address, "fee payer = the wallet");
    for (const ix of msg.instructions) {
      const prog = msg.staticAccounts[ix.programAddressIndex];
      const [signer, acct, refund] = ix.accountIndices.map((i) => msg.staticAccounts[i]);
      assert.equal(signer, s.wallet.address);
      assert.equal(refund, s.wallet.address, "lamports go to the wallet");
      if (prog === s.verifier) {
        assert.deepEqual([...ix.data], [2], "verifier Close");
        assert.ok(s.accounts[s.verifier].some((x) => x.pubkey === acct));
      } else {
        assert.equal(prog, s.programId);
        assert.deepEqual([...ix.data], [TAG.CloseProofBuffer]);
        assert.ok(s.accounts[s.programId].some((x) => x.pubkey === acct));
      }
      closes++;
    }
  }
  assert.equal(closes, 50);
  assert.equal(walletBytes.length, 32);
});

test("recoverAbandoned: exclude, nothing to recover, and a failing transaction", async () => {
  const s = await setup({ sessions: 2, buffers: 1 });
  const keep = s.accounts[s.verifier][0].pubkey;
  const r = await s.client.recoverAbandoned({ wallet: s.wallet, exclude: [keep] });
  assert.equal(r.recovered.length, 2);
  assert.ok(!r.recovered.some((x) => x.address === keep));

  const empty = await setup();
  const e = await empty.client.recoverAbandoned({ wallet: empty.wallet });
  assert.equal(e.walletRequests, 0);
  assert.equal(empty.log.requests, 0, "the wallet is not asked when there is nothing to recover");
  assert.equal(e.lamports, 0n);

  const f = await setup({ sessions: 60, failTx: 0 });
  const rf = await f.client.recoverAbandoned({ wallet: f.wallet });
  assert.ok(f.wires.length >= 2);
  assert.equal(rf.failed.length, 1);
  assert.equal(rf.recovered.length + rf.failed[0].accounts.length, 60);
  assert.equal(rf.walletRequests, 1);
});
