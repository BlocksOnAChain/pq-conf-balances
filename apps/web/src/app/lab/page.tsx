"use client";
/**
 * Prover lab: proves a real transfer in a Web Worker (WASM), then shows the recipient and the
 * auditor each decrypting the amount. No chain involved; this checks the client crypto end to end.
 */
import { useEffect, useState } from "react";
import { decodeAmountAndRand, words } from "@pqcb/sdk";
import { getWorkerProver } from "@/lib/prover";
import { Badge } from "@/components/Badge";
import { SiteHeader } from "@/components/site";

interface LabResult {
  amount: string;
  proofBytes: number;
  proveMs: number;
  verified: boolean;
  recipientAmount: string;
  auditorAmount: string;
  auditorKeyMatchesA: boolean;
  noteOpensCm: boolean;
  timings?: Record<string, number>;
}

declare global {
  interface Window {
    __pqcbLab?: { result?: LabResult; error?: string; done: boolean };
  }
}

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

async function runLab(amount: bigint, measureAll: boolean): Promise<LabResult> {
  const p = getWorkerProver();
  const c = p.call.bind(p) as <T>(m: string, ...a: unknown[]) => Promise<T>;
  const [alice, bob, auditor] = [await c<Uint8Array>("newSeed"), await c<Uint8Array>("newSeed"), await c<Uint8Array>("newSeed")];
  const mint = new Uint8Array(32).fill(7);
  const program = new Uint8Array(32).fill(9);
  const bobAccount = new Uint8Array(32).fill(2);
  const aliceAccount = new Uint8Array(32).fill(1);
  const epoch = 1;

  // Channels: sender → recipient (seed-derived pair secret, delivered under X-Wing), account → auditor (k_a).
  const bobPk = await c<Uint8Array>("viewPublicKey", bob);
  const auditorPk = await c<Uint8Array>("viewPublicKey", auditor);
  const chain0 = await c<Uint8Array>("pairSecret", alice, mint, aliceAccount, bobAccount, await c<Uint8Array>("keccak", bobPk));
  const channel = await c<Uint8Array>("sealChannel", bobPk, chain0, mint, aliceAccount, bobAccount);
  const ka = await c<Uint32Array>("auditorKey", alice, mint, epoch);
  const aad = new Uint8Array([...aliceAccount, epoch, 0, 0, 0]);
  const audPayload = await c<Uint8Array>("sealAuditorChannel", auditorPk, ka, aad);

  // Alice holds 1,000,000 and sends `amount` to Bob.
  const b = 1_000_000n;
  const r = await c<Uint32Array>("randomElems");
  const rNew = await c<Uint32Array>("randomElems");
  const rO = await c<Uint32Array>("randomElems");
  const sk = await c<Uint32Array>("spendKey", alice);
  // Stage 4 (D-078, D-079): seal Bob's note and Alice's new decryptable_state first; ctx binds both.
  const cmPre = await c<Uint8Array>("commitNote", amount, rO);
  const sealedPre = await c<Uint8Array>("sealNote", chain0, 0, amount, rO, cmPre);
  const cNew = await c<Uint8Array>("commitBalance", b - amount, rNew);
  const state = await c<Uint8Array>("sealBalance", alice, aliceAccount, cNew, b - amount, rNew);
  const none = new Uint8Array();
  const ctx = await c<Uint8Array>("ctxDigest", program, mint, 0, bobAccount, epoch, await c<Uint8Array>("ctxAux", state, sealedPre, none));
  const t0 = performance.now();
  const out = await p.transfer({ sk, b, r, v: amount, rNew, rO, ka, ctx });
  const proveMs = performance.now() - t0;
  const verified = await c<boolean>("verify", "transfer", out.proof, out.pubs);
  const pubs = out.pubs;
  const cm = pubs.slice(96, 128);
  const sealed = eq(cm, cmPre) ? sealedPre : await c<Uint8Array>("sealNote", chain0, 0, amount, rO, cm);

  // Recipient: open the channel payload with Bob's own keys, open the note.
  const bobChain0 = await c<Uint8Array>("openChannel", bob, channel, mint, aliceAccount, bobAccount);
  const note = decodeAmountAndRand(await c<Uint32Array>("openNote", bobChain0, sealed, cm));
  const noteOpensCm = eq(await c<Uint8Array>("commitNote", note.v, note.r), cm);

  // Auditor: open the auditor channel, check A = H(k_a), decrypt the in-circuit ciphertext.
  const kaAud = await c<Uint32Array>("openAuditorChannel", auditor, audPayload, aad);
  const auditorKeyMatchesA = eq(await c<Uint8Array>("auditorKeyCommitment", kaAud), pubs.slice(128, 160));
  const aud = decodeAmountAndRand(await c<Uint32Array>("auditorDecrypt", kaAud, pubs.slice(0, 32), Uint32Array.from(words(pubs.slice(160, 208)))));

  const result: LabResult = {
    amount: amount.toString(),
    proofBytes: out.proof.length,
    proveMs: Math.round(proveMs),
    verified,
    recipientAmount: note.v.toString(),
    auditorAmount: aud.v.toString(),
    auditorKeyMatchesA,
    noteOpensCm,
  };

  if (measureAll) {
    const timings: Record<string, number> = { transfer: proveMs };
    const actx = await c<Uint8Array>("ctxDigest", program, mint, 1, aliceAccount, 0, await c<Uint8Array>("ctxAux", new Uint8Array(68), none, none));
    let t = performance.now();
    await p.apply({ sk, b: 0n, r: new Uint32Array(8), rNew, cms: new Uint8Array(), vs: new BigUint64Array(), rs: new Uint32Array(), known: new Uint8Array(), deposit: b, ctx: actx });
    timings.apply = performance.now() - t;
    const wctx = await c<Uint8Array>("ctxDigest", program, mint, 2, bobAccount, 0, await c<Uint8Array>("ctxAux", new Uint8Array(68), none, none));
    t = performance.now();
    await p.withdraw({ sk, b, r, v: 40_000n, rNew, ctx: wctx });
    timings.withdraw = performance.now() - t;
    result.timings = Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v)]));
  }
  return result;
}

export default function Lab() {
  const [amount, setAmount] = useState("250000");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<LabResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("amount");
    if (q && /^\d+$/.test(q)) setAmount(q);
    document.body.dataset.hydrated = "1";
  }, []);

  async function go(measureAll: boolean) {
    setBusy(true);
    setErr(null);
    setRes(null);
    window.__pqcbLab = { done: false };
    try {
      const r = await runLab(BigInt(amount), measureAll);
      setRes(r);
      window.__pqcbLab = { result: r, done: true };
    } catch (e) {
      setErr(String(e));
      window.__pqcbLab = { error: String(e), done: true };
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <SiteHeader current="demo" />
    <main className="mx-auto max-w-3xl space-y-6 px-5 py-10">
      <Badge />
      <h1 className="text-3xl font-semibold tracking-tight">Prover lab</h1>
      <p className="text-sm leading-relaxed text-muted">
        Proves a confidential transfer in your browser (Plonky3 compiled to WASM, running in a Web Worker). Then the recipient opens the note with its X-Wing (ML-KEM-768 + X25519) channel key, and
        the auditor decrypts the amount from the ciphertext the proof binds. Nothing is sent to a server.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm">
          Amount{" "}
          <input data-testid="amount" className="ml-2 w-32 rounded-md border border-white/10 bg-ink px-3 py-2 font-mono" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
        </label>
        <button data-testid="run" disabled={busy} onClick={() => go(false)} className="rounded-lg bg-accent-strong px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? "Proving…" : "Prove a transfer"}
        </button>
        <button data-testid="run-all" disabled={busy} onClick={() => go(true)} className="rounded-lg border border-white/15 px-4 py-2 text-sm font-semibold disabled:opacity-50">
          Measure all three circuits
        </button>
      </div>
      {err && <p className="text-sm text-bad">{err}</p>}
      {res && (
        <dl data-testid="result" className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-xl border border-white/[0.08] bg-surface p-5 text-sm">
          <dt>Proof size</dt>
          <dd>{res.proofBytes.toLocaleString()} bytes</dd>
          <dt>Prove time (this browser)</dt>
          <dd>{res.proveMs.toLocaleString()} ms</dd>
          <dt>Proof verifies</dt>
          <dd>{res.verified ? "yes" : "no"}</dd>
          <dt>Recipient decrypts</dt>
          <dd data-testid="recipient">{res.recipientAmount}</dd>
          <dt>Auditor decrypts</dt>
          <dd data-testid="auditor">{res.auditorAmount}</dd>
          <dt>Auditor key matches A = H(k_a)</dt>
          <dd>{res.auditorKeyMatchesA ? "yes" : "no"}</dd>
          <dt>Note opens cm</dt>
          <dd>{res.noteOpensCm ? "yes" : "no"}</dd>
          {res.timings &&
            Object.entries(res.timings).map(([k, v]) => (
              <div key={k} className="contents">
                <dt>{k} prove (browser)</dt>
                <dd>{v.toLocaleString()} ms</dd>
              </div>
            ))}
        </dl>
      )}
    </main>
    </>
  );
}
