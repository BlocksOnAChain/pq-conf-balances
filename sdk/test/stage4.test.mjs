// Stage 4 (D-079, D-080, D-081): ctx v2 vectors shared with the program, the encrypted balance
// opening (seal, open, tamper detection), the v3 account layout and the SetInboxPolicy encoding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadNodeCore } from "../dist/node.js";
import { decodeAmountAndRand, decodeConfidentialAccount, setInboxPolicyIx, toHex, ACCT_LEN, ERRORS, TAG, parseEvents } from "../dist/index.js";
import { address } from "@solana/kit";

const core = loadNodeCore();
const f = (x, n = 32) => new Uint8Array(n).fill(x);

test("ctx v2 and ctx aux match the program's pinned vectors (programs/pqcb/src/verifier/mod.rs)", () => {
  const aux = core.ctxAux(f(5, 68), f(6, 61), new Uint8Array());
  assert.equal(toHex(aux), "10b4fcd439dbc655a415a9f580bebb69cf24981e4d0591275e5ccfde5bb2dc35");
  assert.equal(toHex(core.ctxDigest(f(1), f(2), 0, f(3), 7, aux)), "2353110e0089ea72ca52b427ee256b0bd5cbc60ed692986b219c425f8667e85d");
  assert.equal(toHex(core.ctxAux(new Uint8Array(), new Uint8Array(), new Uint8Array())), "de409978204c6cd549d524f16f74b4360001b7499cd75ffb529835ea0d7f2a6d");
  // A swapped payload gives another ctx, so a proof made for the first cannot be consumed with the second.
  const aux2 = core.ctxAux(f(5, 68), f(7, 61), new Uint8Array());
  assert.notEqual(toHex(core.ctxDigest(f(1), f(2), 0, f(3), 7, aux2)), toHex(core.ctxDigest(f(1), f(2), 0, f(3), 7, aux)));
  assert.throws(() => core.ctxDigest(f(1), f(2), 0, f(3), 7, f(0, 31)));
});

test("decryptable state: seed-only open, wrong opening refused, tamper / foreign seed / other C detected", () => {
  const seed = core.newSeed();
  const acct = f(9);
  const r = core.randomElems();
  const c = core.commitBalance(1234n, r);
  const st = core.sealBalance(seed, acct, c, 1234n, r);
  assert.equal(st.length, 68);
  const got = decodeAmountAndRand(core.openBalance(seed, acct, c, st));
  assert.equal(got.v, 1234n);
  assert.deepEqual(Array.from(got.r), Array.from(r));
  assert.throws(() => core.sealBalance(seed, acct, c, 1235n, r), /does not commit/);
  for (const i of [0, 12, 40, 67]) {
    const t = st.slice();
    t[i] ^= 1;
    assert.throws(() => core.openBalance(seed, acct, c, t), /tampered or foreign/);
  }
  assert.throws(() => core.openBalance(core.newSeed(), acct, c, st));
  assert.throws(() => core.openBalance(seed, f(8), c, st));
  assert.throws(() => core.openBalance(seed, acct, core.commitBalance(1234n, core.randomElems()), st));
  // Never written (all zeros): opens only H(0, 0).
  assert.deepEqual(Array.from(core.openBalance(seed, acct, core.zeroCommitment(), new Uint8Array(68))), new Array(10).fill(0));
  assert.throws(() => core.openBalance(seed, acct, c, new Uint8Array(68)));
});

test("ConfidentialAccount v3 layout decodes decryptable_state and the inbox policy", () => {
  const d = new Uint8Array(ACCT_LEN);
  d.set(new TextEncoder().encode("pqcbACC3"));
  const off = ACCT_LEN - 68 - 2 - 128;
  d.fill(0xaa, off, off + 68);
  d[off + 68] = 1; // AllowList
  d[off + 69] = 2;
  d.fill(3, off + 70, off + 102);
  d.fill(4, off + 102, off + 134);
  const a = decodeConfidentialAccount(d);
  assert.equal(a.inboxPolicy, "allowList");
  assert.equal(a.allowlist.length, 2);
  assert.deepEqual(Array.from(a.decryptableState), new Array(68).fill(0xaa));
  d[off + 68] = 3;
  assert.throws(() => decodeConfidentialAccount(d), /inbox policy/);
  d.set(new TextEncoder().encode("pqcbACC2"));
  assert.throws(() => decodeConfidentialAccount(d), /not a pqcbACC3/);
  assert.equal(ERRORS[19], "InboxClosed");
  assert.equal(ERRORS[20], "SenderNotAllowed");
});

test("SetInboxPolicy encoding and limits", () => {
  const program = address("11111111111111111111111111111112");
  const owner = { address: address("SysvarRent111111111111111111111111111111111") };
  const acct = address("SysvarC1ock11111111111111111111111111111111");
  const ix = setInboxPolicyIx(program, owner, acct, "allowList", [acct]);
  assert.equal(ix.data[0], TAG.SetInboxPolicy);
  assert.deepEqual(Array.from(ix.data.slice(1, 3)), [1, 1]);
  assert.equal(ix.data.length, 3 + 32);
  assert.equal(setInboxPolicyIx(program, owner, acct, "closed").data[1], 2);
  assert.throws(() => setInboxPolicyIx(program, owner, acct, "open", [acct]));
  assert.throws(() => setInboxPolicyIx(program, owner, acct, "allowList", [acct, acct, acct, acct, acct]));
});

test("InboxPolicySet event with an empty allowlist parses", () => {
  const pid = "11111111111111111111111111111112";
  const b64 = (u) => Buffer.from(u).toString("base64");
  const logs = [`Program ${pid} invoke [1]`, `Program data: ${b64(new TextEncoder().encode("pqcb"))} ${b64([9])} ${b64(f(1))} ${b64([2, 0])} `, `Program ${pid} success`];
  const [e] = parseEvents(logs, pid);
  assert.equal(e.type, "InboxPolicySet");
  assert.equal(e.policy, 2);
  assert.deepEqual(e.allowlist, []);
});
