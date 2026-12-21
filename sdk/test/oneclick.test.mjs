// One-click pieces (D-048), offline:
//  (a) the budget formula, and a ledger replay showing it is never short (balance stays at or
//      above the rent-exempt floor through every planned, cleanup and margin transaction);
//  (b) the wallet-standard adapter: N transactions = ONE signTransaction request, each returned
//      transaction carries a valid wallet signature; a feature without legacy support is refused;
//  (c) the wallet transaction: legacy, fee payer = wallet, empty signature slot, exact transfer;
//  (d) the sweep: transfers balance − fee and leaves the session key at 0 (mocked RPC).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateKeyPairSigner,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getAddressEncoder,
  verifySignature,
} from "@solana/kit";
import { keypairWalletStandard, oneClickBudget, ONE_CLICK_MARGIN_SIGNATURES, sweep, transferSolIx, walletSignerOf, walletStandardSigner, walletTransaction } from "../dist/index.js";

const LPS = 5000n;
const FLOOR = 890_880n;
const BH = { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000n };

test("budget formula", () => {
  const b = oneClickBudget({ lamportsPerSignature: LPS, plannedSignatures: 17, cleanupSignatures: 2, peakRent: 500_000_000n, rentFloor: FLOOR });
  assert.equal(b.marginSignatures, ONE_CLICK_MARGIN_SIGNATURES);
  assert.equal(b.fees, LPS * BigInt(17 + 2 + 1 + ONE_CLICK_MARGIN_SIGNATURES));
  assert.equal(b.total, b.fees + 500_000_000n + FLOOR);
  assert.throws(() => oneClickBudget({ lamportsPerSignature: 0n, plannedSignatures: 1, cleanupSignatures: 0, peakRent: 0n, rentFloor: 0n }));
  assert.throws(() => oneClickBudget({ lamportsPerSignature: LPS, plannedSignatures: -1, cleanupSignatures: 0, peakRent: 0n, rentFloor: 0n }));
});

// Replays the session key's ledger for an operation and returns the lowest balance seen.
// tx: [signatures, rentDelta]; rent is paid when an account is created (D-050: it goes to the wallet when the account closes).
function replay(budget, txs) {
  let bal = budget.total;
  let low = bal;
  for (const [sigs, rent] of txs) {
    bal -= LPS * BigInt(sigs) + rent;
    low = bal < low ? bal : low;
  }
  return { low, end: bal };
}

test("budget is never short: folded, unfolded with 8 extra cranks, first transfer with a channel, failure + cleanup", () => {
  // D-050: every rent the session key pays goes to the wallet (the refund address) when the account
  // is consumed or closed, never back to the session key. So no transaction credits the session key
  // and the budget's rent is the sum of the accounts' rents.
  const cases = [];
  for (const rentSess of [300_000_000n, 900_000_000n]) {
    for (const chunks of [4, 14, 40]) {
      // Folded plan: Init (2 sigs, creates the session), chunks-1 steps, last step + pqcb ix (session consumed, rent to the wallet).
      const folded = [[2, rentSess], ...Array(chunks - 1).fill([1, 0n]), [1, 0n]];
      cases.push({ name: `folded ${chunks}`, planned: 1 + chunks + 1 - 1 + 1, rents: [rentSess], txs: folded });
      // Unfolded: Init, chunks, planned cranks (2), then 8 more cranks than planned (margin), then the ix.
      const unfolded = [[2, rentSess], ...Array(chunks).fill([1, 0n]), ...Array(2).fill([1, 0n]), ...Array(8).fill([1, 0n]), [1, 0n]];
      cases.push({ name: `unfolded ${chunks}+8`, planned: 2 + chunks + 2 + 1, rents: [rentSess], txs: unfolded });
      // First transfer: channel buffer (create 2 sigs + 1 write), OpenChannel (wallet pays, buffer rent to the wallet), then folded.
      const bufRent = 9_000_000n;
      cases.push({ name: `channel ${chunks}`, planned: 3 + 1 + chunks + 1, rents: [rentSess, bufRent], txs: [[2, bufRent], [1, 0n], [0, 0n], ...folded] });
      // Failure: Init + half the chunks, one landed failed tx, cleanup close (rent to the wallet).
      cases.push({ name: `failure ${chunks}`, planned: 1 + chunks + 1, rents: [rentSess], txs: [[2, rentSess], ...Array(Math.floor(chunks / 2)).fill([1, 0n]), [1, 0n], [1, 0n]] });
      // Failure during the channel upload: buffer created, one write failed, cleanup close (rent to the wallet).
      cases.push({ name: `channel failure ${chunks}`, planned: 3 + 1 + chunks + 1, rents: [rentSess, bufRent], txs: [[2, bufRent], [1, 0n], [1, 0n]] });
    }
  }
  for (const c of cases) {
    const rent = c.rents.reduce((a, b) => a + b, 0n);
    const budget = oneClickBudget({ lamportsPerSignature: LPS, plannedSignatures: c.planned, cleanupSignatures: c.rents.length, peakRent: rent, rentFloor: FLOOR });
    const { low, end } = replay(budget, [...c.txs, [1, 0n]]); // + the sweep
    assert.ok(low >= FLOOR, `${c.name}: balance fell to ${low}, below the rent-exempt floor`);
    assert.ok(end >= FLOOR, `${c.name}: ended at ${end}`);
  }
});

test("wallet-standard adapter: one request signs every transaction", async () => {
  const kp = await generateKeyPairSigner();
  const session = await generateKeyPairSigner();
  const { wallet, log } = keypairWalletStandard(kp);
  const w = walletSignerOf(kp.address);
  const t1 = walletTransaction(kp.address, [transferSolIx(w, session.address, 123n)], BH);
  const t2 = walletTransaction(kp.address, [transferSolIx(w, session.address, 456n)], BH);
  const out = await wallet.signTransactions([t1.wire, t2.wire]);
  assert.equal(log.requests, 1);
  assert.equal(log.transactions, 2);
  assert.equal(out.length, 2);
  for (const [i, wire] of out.entries()) {
    const tx = getTransactionDecoder().decode(wire);
    assert.deepEqual(new Uint8Array(tx.messageBytes), [t1, t2][i].messageBytes);
    assert.ok(await verifySignature(kp.keyPair.publicKey, tx.signatures[kp.address], tx.messageBytes));
  }
});

test("wallet-standard adapter refuses a wallet without legacy transactions", async () => {
  const kp = await generateKeyPairSigner();
  const { account, feature } = keypairWalletStandard(kp);
  assert.throws(() => walletStandardSigner({ account, feature: { ...feature, supportedTransactionVersions: [0] }, chain: "solana:devnet" }), /legacy/);
});

test("wallet transaction: legacy, fee payer = wallet, unsigned, exact transfer", async () => {
  const kp = await generateKeyPairSigner();
  const session = await generateKeyPairSigner();
  const t = walletTransaction(kp.address, [transferSolIx(walletSignerOf(kp.address), session.address, 987_654_321n)], BH);
  const tx = getTransactionDecoder().decode(t.wire);
  assert.deepEqual(Object.keys(tx.signatures), [kp.address]);
  assert.equal(tx.signatures[kp.address], null);
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  assert.equal(msg.version, "legacy");
  assert.equal(msg.staticAccounts[0], kp.address);
  assert.equal(msg.instructions.length, 1);
  const d = msg.instructions[0].data;
  assert.equal(new DataView(d.buffer, d.byteOffset).getUint32(0, true), 2);
  assert.equal(new DataView(d.buffer, d.byteOffset).getBigUint64(4, true), 987_654_321n);
  assert.equal(msg.staticAccounts[msg.instructions[0].accountIndices[1]], session.address);
});

test("sweep returns balance − fee and leaves the session key at 0", async () => {
  const session = await generateKeyPairSigner();
  const wallet = await generateKeyPairSigner();
  let balance = 1_234_567n;
  let sentAmount = null;
  const ok = (v) => ({ send: async () => v });
  const rpc = {
    getBalance: () => ok({ value: balance }),
    getLatestBlockhash: () => ok({ value: BH }),
    getFeeForMessage: () => ok({ value: LPS }),
    isBlockhashValid: () => ok({ value: true }),
    simulateTransaction: () => ok({ value: { err: null, logs: [] } }),
    sendTransaction: (b64) => ({
      send: async () => {
        const tx = getTransactionDecoder().decode(Buffer.from(b64, "base64"));
        const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
        const d = msg.instructions[0].data;
        sentAmount = new DataView(d.buffer, d.byteOffset).getBigUint64(4, true);
        assert.equal(msg.staticAccounts[msg.instructions[0].accountIndices[1]], wallet.address);
        balance = balance - LPS - sentAmount;
        return "sig";
      },
    }),
    getSignatureStatuses: () => ok({ value: [{ confirmationStatus: "confirmed", err: null, slot: 7n }] }),
  };
  const r = await sweep(rpc, session, wallet.address);
  assert.equal(sentAmount, 1_234_567n - LPS);
  assert.equal(r.refunded, 1_234_567n - LPS);
  assert.equal(balance, 0n);
  assert.equal(getAddressEncoder().encode(wallet.address).length, 32);
});
