"use client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Badge } from "@/components/Badge";
import { Label } from "@/components/ui";
import { SCENES } from "@/components/demo/scenes";
import { explorerTx, getSession, type DemoSession } from "@/lib/demo/session";
import { AUTHORITY_LABEL } from "@pqcb/sdk";

function useSession(): DemoSession | null {
  const [s, setS] = useState<DemoSession | null>(null);
  useEffect(() => {
    const x = getSession();
    x.restore().catch(() => undefined);
    setS(x);
  }, []);
  const sub = useCallback(
    (cb: () => void) => {
      if (!s) return () => undefined;
      s.listeners.add(cb);
      return () => s.listeners.delete(cb);
    },
    [s],
  );
  useSyncExternalStore(
    sub,
    () => (s ? s.txs.length + (s.mintConfig ? 1000 : 0) + Object.values(s.personas).filter((p) => p?.account).length * 10000 + (s.payer ? 1e6 : 0) : 0),
    () => 0,
  );
  return s;
}

export default function Demo() {
  const s = useSession();
  const [scene, setScene] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [, force] = useState(0);
  useEffect(() => {
    const q = Number(new URLSearchParams(window.location.search).get("scene"));
    if (q >= 0 && q <= 8) setScene(q);
  }, []);
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      console.error(e);
    } finally {
      setBusy(null);
      force((x) => x + 1);
    }
  };
  const S = SCENES[scene]!;
  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/" className="font-semibold">
            PQ Confidential Balances
          </Link>
          <Badge />
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="rounded-full border border-orange-400/60 px-2 py-0.5 text-orange-200">Verification: off-chain attestation (demo only)</span>
          <span className="rounded-full border border-orange-400/60 px-2 py-0.5 text-orange-200">{AUTHORITY_LABEL}</span>
          <span className="rounded-full border border-orange-400/60 px-2 py-0.5 text-orange-200">Demo key shares</span>
        </div>
      </header>
      <nav aria-label="Scenes" className="mb-6 flex gap-1 overflow-x-auto pb-1">
        {SCENES.map((x) => (
          <button
            key={x.id}
            onClick={() => setScene(x.id)}
            data-testid={`scene-${x.id}`}
            className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm ${scene === x.id ? "bg-violet-600 text-white" : "text-white/80 hover:bg-white/10"}`}
            aria-current={scene === x.id ? "step" : undefined}
          >
            {x.id} · {x.title}
          </button>
        ))}
      </nav>
      <main>
        <div className="mb-4 flex items-center gap-3">
          <h1 className="text-2xl font-semibold">
            {S.id} · {S.title}
          </h1>
          <Label kind={S.kind} />
        </div>
        {busy && (
          <div role="status" className="mb-4 rounded-lg border border-violet-400/50 bg-violet-500/10 px-3 py-2 text-sm" data-testid="busy">
            {busy}…
          </div>
        )}
        {err && (
          <div role="alert" className="mb-4 rounded-lg border border-rose-400/50 bg-rose-500/10 px-3 py-2 text-sm text-rose-100" data-testid="error">
            {err}
          </div>
        )}
        {s ? <S.C s={s} run={run} busy={busy} /> : <p>Loading…</p>}
        <div className="mt-8 flex justify-between">
          <button className="text-sm text-white/80 disabled:opacity-30" disabled={scene === 0} onClick={() => setScene(scene - 1)}>
            ← Previous
          </button>
          <button className="text-sm text-white/80 disabled:opacity-30" disabled={scene === 8} onClick={() => setScene(scene + 1)}>
            Next →
          </button>
        </div>
      </main>
      {s && s.txs.length > 0 && (
        <aside className="mt-10">
          <h2 className="mb-2 text-sm font-semibold text-white/80">Transactions from this session</h2>
          <ul className="max-h-64 space-y-1 overflow-auto text-xs">
            {s.txs.map((t) => (
              <li key={t.signature + t.at} className="flex flex-wrap gap-2">
                <span className="text-white/80">{t.label}</span>
                {t.cu !== undefined && <span className="font-mono text-white/60">{t.cu.toLocaleString()} CU</span>}
                <a className="font-mono text-teal-300 underline" href={explorerTx(t.signature, s.cfg.rpcUrl)} target="_blank" rel="noreferrer">
                  {t.signature.slice(0, 16)}… ↗
                </a>
              </li>
            ))}
          </ul>
          <button className="mt-3 text-xs text-white/60 underline" onClick={() => s.reset()}>
            Reset demo (forget burner and personas)
          </button>
        </aside>
      )}
    </div>
  );
}
