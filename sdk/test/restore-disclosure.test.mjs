// Stage 2b offline (mocked RPC serving a crafted pqcb history built with the real WASM core):
//  - restore from the seed: outgoing chain_0 re-derived, next index from the logs, and a later
//    transfer to the same recipient sends no OpenChannel;
//  - the recipient reopens the channel from the logged payload and opens every note;
//  - single-transfer disclosure (D-046): verifies; the key opens no other note; negatives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSigner } from "@solana/kit";
import { loadNodeCore } from "../dist/node.js";
import { addrBytes, concat, confidentialAccountAddress, createPqcbClient, decodeAmountAndRand, EVENT, eq, memoryStore, mintConfigAddress, toHex, verifyDisclosure } from "../dist/index.js";

const core = loadNodeCore();
const b64 = (u8) => Buffer.from(u8).toString("base64");
const le64 = (x) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(x), true);
  return b;
};
const line = (fields) => `Program data: ${fields.map(b64).join(" ")}`;

function accountData({ mint, owner, c, k, vkh, epoch = 1, pending = [], applied = 0n, state = new Uint8Array(68) }) {
  const te = new TextEncoder();
  const u32 = new Uint8Array(4);
  new DataView(u32.buffer).setUint32(0, epoch, true);
  const slots = new Uint8Array(8 * 32);
  pending.forEach((cm, i) => slots.set(cm, 32 * i));
  // Layout v3 (Stage 4): decryptable_state (D-080), inbox policy Open with an empty allowlist (D-081).
  return concat(te.encode("pqcbACC3"), addrBytes(mint), addrBytes(owner), c, k, vkh, new Uint8Array(32), u32, le64(pending.length), le64(applied), le64(0), Uint8Array.of(0, 255, 0), new Uint8Array(15), slots, state, Uint8Array.of(0, 0), new Uint8Array(128));
}

async function world() {
  const program = (await generateKeyPairSigner()).address;
  const spoof = (await generateKeyPairSigner()).address;
  const underlying = (await generateKeyPairSigner()).address;
  const mint = await mintConfigAddress(program, underlying);
  const person = async () => {
    const owner = (await generateKeyPairSigner()).address;
    const seed = core.newSeed();
    const r = core.randomElems();
    return { owner, seed, acct: await confidentialAccountAddress(program, mint, owner), vk: core.viewPublicKey(seed), b: 5000n, r };
  };
  const alice = await person();
  const bob = await person();
  const txs = new Map(); // signature -> { slot, err, logs, keys }
  let slot = 100;
  const add = (sig, keys, lines, by = program, err = null) => txs.set(sig, { slot: BigInt(slot++), err, keys, logs: [`Program ${by} invoke [1]`, ...lines, `Program ${by} success`] });
  for (const [i, p] of [alice, bob].entries()) add(`cfg${i}`, [p.acct], [line([Buffer.from("pqcb"), [EVENT.ViewingKeyRegistered], addrBytes(p.acct), addrBytes(p.owner), p.vk])]);
  const chain0 = core.pairSecret(alice.seed, addrBytes(mint), addrBytes(alice.acct), addrBytes(bob.acct), core.keccak(bob.vk));
  const payload = core.sealChannel(bob.vk, chain0, addrBytes(mint), addrBytes(alice.acct), addrBytes(bob.acct));
  add("open", [alice.acct, bob.acct], [line([Buffer.from("pqcb"), [EVENT.ChannelOpened], addrBytes(alice.acct), addrBytes(bob.acct), payload])]);
  const notes = [];
  for (let n = 0; n < 3; n++) {
    const v = BigInt(100 + n);
    const rO = core.randomElems();
    const cm = core.commitNote(v, rO);
    const sealed = core.sealNote(chain0, n, v, rO, cm);
    const sig = `xfer${n}`;
    add(sig, [alice.acct, bob.acct], [line([Buffer.from("pqcb"), [EVENT.Transferred], addrBytes(alice.acct), addrBytes(bob.acct), new Uint8Array(32), new Uint8Array(32), cm, le64(n), new Uint8Array(48), sealed])]);
    notes.push({ n, v, rO, cm, sealed, sig });
  }
  const accounts = new Map([
    [alice.acct, accountData({ mint, owner: alice.owner, c: core.commitBalance(alice.b, alice.r), k: core.spendKeyCommitment(core.spendKey(alice.seed)), vkh: core.keccak(alice.vk), state: core.sealBalance(alice.seed, addrBytes(alice.acct), core.commitBalance(alice.b, alice.r), alice.b, alice.r) })],
    [bob.acct, accountData({ mint, owner: bob.owner, c: core.commitBalance(0n, new Uint32Array(8)), k: core.spendKeyCommitment(core.spendKey(bob.seed)), vkh: core.keccak(bob.vk), pending: notes.map((x) => x.cm) })],
  ]);
  const sent = [];
  const rpc = {
    getSignaturesForAddress: (a) => ({ send: async () => [...txs.entries()].filter(([, t]) => t.keys.includes(a)).map(([signature, t]) => ({ signature, slot: t.slot, err: t.err })).reverse() }),
    getTransaction: (sig) => ({ send: async () => (txs.has(sig) ? { slot: txs.get(sig).slot, meta: { err: txs.get(sig).err, logMessages: txs.get(sig).logs } } : null) }),
    getAccountInfo: (a) => ({ send: async () => ({ value: accounts.has(a) ? { data: [b64(accounts.get(a)), "base64"] } : null }) }),
    // Anything that would send a transaction is recorded (and fails the no-new-channel check).
    getLatestBlockhash: () => ({ send: async () => (sent.push("blockhash"), { value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n } }) }),
    simulateTransaction: () => ({ send: async () => (sent.push("simulate"), assert.fail("no transaction expected")) }),
    sendTransaction: () => ({ send: async () => (sent.push("send"), assert.fail("no transaction expected")) }),
  };
  const payer = await generateKeyPairSigner();
  const client = () => createPqcbClient({ rpc, rpcSubscriptions: {}, programId: program, core, payer, verifierProgram: spoof, store: memoryStore(), maxTxBytes: 1232, chunkBytes: 900 });
  return { program, spoof, mint, underlying, alice, bob, chain0, payload, notes, txs, accounts, rpc, sent, client, add };
}

test("restore from the seed alone re-derives the channel; the next transfer opens no new channel", async () => {
  const w = await world();
  const c = w.client();
  const r = await c.restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.alice.seed, opening: { b: w.alice.b, r: w.alice.r } });
  assert.equal(r.channels, 1);
  assert.equal(r.account.state.out[w.bob.acct].chain0, toHex(w.chain0));
  assert.equal(r.account.state.out[w.bob.acct].next, 3);
  // The wallet has out[bob]; and even with that cache wiped, ensureChannel finds the on-chain channel.
  delete r.account.state.out[w.bob.acct];
  const ch = await c.ensureChannel(r.account, payer(), w.bob.acct);
  assert.deepEqual(ch.signatures, []);
  assert.equal(r.account.state.out[w.bob.acct].next, 3);
  assert.deepEqual(w.sent, []);
  // Wrong seed or wrong opening are refused.
  await assert.rejects(c.restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.bob.seed }), /seed does not match/);
  await assert.rejects(c.restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.alice.seed, opening: { b: w.alice.b + 1n, r: w.alice.r } }), /opening does not match/);
});

test("seed-only restore reads the balance opening from the on-chain decryptable_state (D-080)", async () => {
  const w = await world();
  const r = await w.client().restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.alice.seed });
  assert.equal(r.openingSource, "chain");
  assert.equal(r.account.balance, w.alice.b);
  assert.deepEqual(Array.from(r.account.r), Array.from(w.alice.r));
  const bal = await w.client().getBalance({ account: r.account });
  assert.ok(bal.inSync && bal.decryptableStateOk);
  // A tampered decryptable_state is detected by the wallet and refused.
  const d = w.accounts.get(w.alice.acct);
  const off = d.length - 68 - 2 - 128;
  d[off + 30] ^= 1;
  await assert.rejects(w.client().restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.alice.seed }), /tampered or foreign/);
  // A state sealed for another opening (stale), or never written for a non-zero C, is refused too.
  d.set(core.sealBalance(w.alice.seed, addrBytes(w.alice.acct), core.commitBalance(7n, w.alice.r), 7n, w.alice.r), off);
  await assert.rejects(w.client().restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.alice.seed }));
  d.fill(0, off, off + 68);
  await assert.rejects(w.client().restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.alice.seed }), /no decryptable state/);
});

function payer() {
  return { address: "11111111111111111111111111111111" };
}

test("after the recipient re-keys, the old channel is not reused", async () => {
  const w = await world();
  // Bob closes and re-creates his account with a new seed: a newer ViewingKeyRegistered.
  const seed2 = core.newSeed();
  w.add("cfg-bob-2", [w.bob.acct], [line([Buffer.from("pqcb"), [EVENT.ViewingKeyRegistered], addrBytes(w.bob.acct), addrBytes(w.bob.owner), core.viewPublicKey(seed2)])]);
  const r = await w.client().restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.alice.seed });
  assert.equal(r.channels, 0);
});

test("the recipient reopens the channel from the log and opens every pending note", async () => {
  const w = await world();
  const c = w.client();
  const r = await c.restoreAccount({ owner: w.bob.owner, mint: w.underlying, seed: w.bob.seed, opening: { b: 0n, r: new Uint32Array(8) } });
  const p = await c.pendingNotes(r.account);
  assert.deepEqual(p.notes.map((x) => x.opening?.v), [100n, 101n, 102n]);
  assert.equal(r.account.state.in[w.alice.acct], toHex(w.chain0));
});

test("disclosure: verifies for sender and recipient, and the key opens no other note", async () => {
  const w = await world();
  const c = w.client();
  const a = (await c.restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.alice.seed })).account;
  const d = await c.exportDisclosure({ account: a, signature: "xfer1" });
  assert.equal(d.amount, "101");
  assert.equal(d.n, 1);
  assert.equal(Object.keys(d).some((k) => /chain|seed/i.test(k)), false);
  const v = await verifyDisclosure({ rpc: w.rpc, core, programId: w.program, disclosure: JSON.parse(JSON.stringify(d)) });
  assert.equal(v.amount, 101n);
  assert.equal(v.sender, w.alice.acct);
  assert.equal(v.mintConfig, w.mint);
  // The recipient exports the same key.
  const b = (await c.restoreAccount({ owner: w.bob.owner, mint: w.underlying, seed: w.bob.seed })).account;
  assert.equal((await c.exportDisclosure({ account: b, signature: "xfer1" })).kn, d.kn);
  // k_1 opens neither note 0 nor note 2.
  for (const other of [w.notes[0], w.notes[2]]) assert.throws(() => core.openNoteWithKey(Buffer.from(d.kn, "hex"), other.sealed, other.cm));
  assert.deepEqual(decodeAmountAndRand(core.openNoteWithKey(Buffer.from(d.kn, "hex"), w.notes[1].sealed, w.notes[1].cm)).r, w.notes[1].rO);
});

test("disclosure negatives: tampered key, wrong cm, wrong amount, wrong program, failed tx, spoofed event, wrong version byte", async () => {
  const w = await world();
  const c = w.client();
  const a = (await c.restoreAccount({ owner: w.alice.owner, mint: w.underlying, seed: w.alice.seed })).account;
  const d = await c.exportDisclosure({ account: a, signature: "xfer1" });
  const check = (dd) => verifyDisclosure({ rpc: w.rpc, core, programId: w.program, disclosure: dd });
  const flipHex = (h, i) => h.slice(0, 2 * i) + (parseInt(h.slice(2 * i, 2 * i + 2), 16) ^ 1).toString(16).padStart(2, "0") + h.slice(2 * i + 2);
  await assert.rejects(check({ ...d, kn: flipHex(d.kn, 0) }), /does not open/);
  const k0 = toHex(core.noteKey(w.chain0, 0, w.notes[0].cm));
  await assert.rejects(check({ ...d, kn: k0 }), /does not open/); // another note's key
  await assert.rejects(check({ ...d, cm: toHex(w.notes[2].cm) }), /no matching Transferred/);
  await assert.rejects(check({ ...d, amount: "999" }), /differs/);
  await assert.rejects(check({ ...d, n: 2 }), /index differs/);
  await assert.rejects(check({ ...d, pqcbDisclosure: 2 }), /version 1/);
  await assert.rejects(verifyDisclosure({ rpc: w.rpc, core, programId: w.spoof, disclosure: d }), /is for program/);
  await assert.rejects(check({ ...d, mintConfig: w.underlying }), /disclosed mint/);
  // The same Transferred line written by another program is not evidence.
  const t = w.txs.get("xfer1");
  w.txs.set("spoofed", { ...t, logs: t.logs.map((l) => l.replace(w.program, w.spoof)) });
  await assert.rejects(check({ ...d, signature: "spoofed" }), /no matching Transferred/);
  // A failed transaction is not evidence.
  w.txs.set("failed", { ...t, err: { InstructionError: [0, { Custom: 1 }] } });
  await assert.rejects(check({ ...d, signature: "failed" }), /transaction failed/);
  // A sealed note with another format version byte is refused.
  const v1 = w.notes[1].sealed.slice();
  v1[0] = 1;
  w.txs.set("v1", { ...t, logs: t.logs.map((l) => l.replace(b64(w.notes[1].sealed), b64(v1))) });
  await assert.rejects(check({ ...d, signature: "v1" }), /Version/);
  // Both accounts closed: the mint cannot be checked.
  w.accounts.clear();
  await assert.rejects(check(d), /cannot check the mint/);
});

test("channel payload: wrong recipient, wrong pair, tampered, and wrong version are refused", async () => {
  const w = await world();
  const m = addrBytes(w.mint), f = addrBytes(w.alice.acct), t = addrBytes(w.bob.acct);
  assert.equal(w.payload.length, 1169);
  assert.equal(w.payload[0], 2);
  assert.ok(eq(core.openChannel(w.bob.seed, w.payload, m, f, t), w.chain0));
  assert.throws(() => core.openChannel(w.alice.seed, w.payload, m, f, t), /Decrypt/);
  assert.throws(() => core.openChannel(w.bob.seed, w.payload, m, t, f), /Decrypt/);
  const bad = w.payload.slice();
  bad[600] ^= 1;
  assert.throws(() => core.openChannel(w.bob.seed, bad, m, f, t), /Decrypt/);
  const ver = w.payload.slice();
  ver[0] = 1;
  assert.throws(() => core.openChannel(w.bob.seed, ver, m, f, t), /Version/);
});
