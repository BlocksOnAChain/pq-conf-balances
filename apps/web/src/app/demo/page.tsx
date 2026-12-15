"use client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Badge } from "@/components/Badge";
import { SiteHeader } from "@/components/site";
import { Label, LockIcon } from "@/components/ui";
import { SCENES } from "@/components/demo/scenes";
import { explorerTx, getSession, type DemoSession } from "@/lib/demo/session";
import { isExplainer, lockReason, nextUnfinished, progressCount, sceneDone, SCENE_TITLES } from "@/lib/demo/flow";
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
    () => (s ? s.version : -1),
    () => -1,
  );
  return s;
}

type StepState = "done" | "current" | "open" | "locked";

function StepDot({ state, id, explainer }: { state: StepState; id: number; explainer: boolean }) {
  if (state === "done")
    return (
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ok/15 text-[13px] text-ok" aria-hidden>
        ✓
      </span>
    );
  if (state === "locked")
    return (
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/10 text-subtle" aria-hidden>
        <LockIcon />
      </span>
    );
  return (
    <span
      aria-hidden
      className={`grid h-7 w-7 shrink-0 place-items-center rounded-full font-mono text-xs ${
        state === "current" ? "bg-accent-strong font-semibold text-white" : explainer ? "border border-dashed border-white/25 text-muted" : "border border-white/20 text-muted"
      }`}
    >
      {id}
    </span>
  );
}

export default function Demo() {
  const s = useSession();
  const [scene, setScene] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Initial scene: ?scene=N if it is open, else the next unfinished step (with a notice).
  useEffect(() => {
    if (!s || scene !== null) return;
    const raw = new URLSearchParams(window.location.search).get("scene");
    const q = raw === null ? NaN : Number(raw);
    if (Number.isInteger(q) && q >= 0 && q <= 8) {
      const why = lockReason(s, q);
      if (why) {
        const to = nextUnfinished(s);
        setNotice(`${SCENE_TITLES[q]} is locked: ${why}. You are on the next unfinished step, ${SCENE_TITLES[to]}.`);
        setScene(to);
      } else setScene(q);
    } else setScene(nextUnfinished(s));
  }, [s, scene]);

  // Small screens: keep the current scene visible in the scrollable stepper row.
  useEffect(() => {
    if (scene === null || window.innerWidth >= 1024) return;
    const el = document.querySelector<HTMLElement>(`[data-testid=scene-${scene}]`);
    const row = el?.closest("ol");
    if (el && row) row.scrollTo({ left: el.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft - row.clientWidth / 2 + el.clientWidth / 2 });
  }, [scene]);

  const go = (id: number) => {
    if (!s || busy || lockReason(s, id)) return;
    setScene(id);
    setNotice(null);
    setErr(null);
    const u = new URL(window.location.href);
    u.searchParams.set("scene", String(id));
    window.history.replaceState(null, "", u);
    window.scrollTo({ top: 0 });
  };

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
    }
  };

  const cur = scene ?? 0;
  const S = SCENES[cur]!;
  const state = (id: number): StepState => (s && lockReason(s, id) ? "locked" : id === cur ? "current" : s && sceneDone(s, id) ? "done" : "open");
  const prog = s ? progressCount(s) : { done: 0, total: 6 };
  const nextId = cur < 8 ? cur + 1 : null;
  const nextLock = s && nextId !== null ? lockReason(s, nextId) : null;
  const curDone = !!s && (isExplainer(cur) || sceneDone(s, cur));

  return (
    <>
      <SiteHeader current="demo" />
      <div className="mx-auto max-w-6xl px-5 pb-20 pt-8">
        {/* Demo header: what this is, the required labels, overall progress */}
        <div className="flex flex-col gap-5 border-b border-white/[0.08] pb-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Interactive demo</p>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">Real transactions, step by step. Each real step unlocks the next; the explainer scenes can be opened at any time.</p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs">
              <Badge />
              <span className="rounded-full border border-warn/40 px-2.5 py-0.5 text-warn">Verification: off-chain attestation (demo only)</span>
              <span className="rounded-full border border-warn/40 px-2.5 py-0.5 text-warn">{AUTHORITY_LABEL}</span>
              <span className="rounded-full border border-warn/40 px-2.5 py-0.5 text-warn">Demo key shares</span>
            </div>
          </div>
          <div className="w-full max-w-xs" data-testid="progress">
            <div className="flex justify-between text-xs text-muted">
              <span>Progress</span>
              <span className="font-mono">
                {prog.done} of {prog.total} real steps
              </span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label="Demo progress" aria-valuenow={prog.done} aria-valuemin={0} aria-valuemax={prog.total}>
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${(100 * prog.done) / prog.total}%` }} />
            </div>
          </div>
        </div>

        <div className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[15rem_minmax(0,1fr)]">
          {/* Stepper: vertical on large screens, a scrollable row on small ones */}
          <nav aria-label="Scenes" className="min-w-0 lg:sticky lg:top-24 lg:self-start">
            <ol className="-mx-5 flex gap-1 overflow-x-auto px-5 pb-2 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:px-0 lg:pb-0">
              {SCENES.map((x) => {
                const st = state(x.id);
                const why = s ? lockReason(s, x.id) : null;
                const explainer = isExplainer(x.id);
                return (
                  <li key={x.id} className="shrink-0">
                    <button
                      onClick={() => go(x.id)}
                      data-testid={`scene-${x.id}`}
                      disabled={st === "locked" || !!busy}
                      aria-current={st === "current" ? "step" : undefined}
                      title={why ?? undefined}
                      className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed ${
                        st === "current" ? "bg-white/[0.06] text-fg" : st === "locked" ? "text-subtle" : "text-muted hover:bg-white/[0.04] hover:text-fg"
                      }`}
                    >
                      <StepDot state={st} id={x.id} explainer={explainer} />
                      <span className="min-w-0">
                        <span className="block whitespace-nowrap font-medium">{x.title}</span>
                        <span className="hidden text-[11px] leading-4 text-subtle lg:block">
                          {st === "locked" ? why : explainer ? "Explainer · open any time" : st === "done" ? "Done" : "Real transactions"}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>

          <main className="min-w-0">
            {scene === null || !s ? (
              <p className="flex items-center gap-2 text-sm text-muted">
                <span className="spinner" /> Loading…
              </p>
            ) : (
              <>
                <div className="mb-6">
                  <p className="font-mono text-xs text-subtle">
                    Scene {S.id} of 8{isExplainer(S.id) ? " · explainer" : ""}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3">
                    <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{S.title}</h1>
                    <Label kind={S.kind} />
                  </div>
                  <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{S.blurb}</p>
                </div>
                {notice && (
                  <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-lg border border-accent/40 bg-accent/[0.06] px-4 py-3 text-sm text-fg" data-testid="notice">
                    <span>{notice}</span>
                    <button className="text-xs text-muted hover:text-fg" onClick={() => setNotice(null)}>
                      Dismiss
                    </button>
                  </div>
                )}
                {busy && (
                  <div role="status" className="mb-4 flex items-center gap-3 rounded-lg border border-accent/40 bg-accent/[0.06] px-4 py-3 text-sm" data-testid="busy">
                    <span className="spinner" />
                    {busy}…
                  </div>
                )}
                {err && (
                  <div role="alert" className="mb-4 rounded-lg border border-bad/50 bg-bad/10 px-4 py-3 text-sm text-bad" data-testid="error">
                    {err}
                  </div>
                )}
                <S.C s={s} run={run} busy={busy} />

                {/* Previous / next. "Continue" is the primary action only once this scene is done. */}
                <div className="mt-10 flex flex-col-reverse gap-3 border-t border-white/[0.08] pt-6 sm:flex-row sm:items-center sm:justify-between">
                  <button className="self-start rounded-lg px-3 py-2 text-sm text-muted hover:text-fg disabled:opacity-40" disabled={cur === 0 || !!busy} onClick={() => go(cur - 1)}>
                    ← {cur > 0 ? SCENE_TITLES[cur - 1] : "Previous"}
                  </button>
                  {nextId !== null && (
                    <div className="flex flex-col items-start gap-1.5 sm:items-end">
                      <button
                        data-testid="continue"
                        disabled={!!nextLock || !!busy}
                        onClick={() => go(nextId)}
                        className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:border disabled:border-white/10 disabled:bg-transparent disabled:text-subtle disabled:shadow-none ${
                          curDone ? "bg-accent-strong text-white shadow-[0_6px_24px_-10px_rgba(66,99,235,0.9)] hover:brightness-110" : "border border-white/15 text-fg hover:bg-white/[0.04]"
                        }`}
                      >
                        {nextLock && <LockIcon />}
                        {curDone && !isExplainer(cur) ? "Step complete. Continue to" : "Next:"} {SCENE_TITLES[nextId]} →
                      </button>
                      {nextLock && <span className="text-xs text-subtle">{nextLock}</span>}
                    </div>
                  )}
                </div>
              </>
            )}
          </main>
        </div>

        {s && s.txs.length > 0 && (
          <details className="group mt-14 rounded-xl border border-white/[0.08] bg-surface">
            <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4 text-sm font-semibold">
              <span>
                Transactions from this session <span className="ml-1 font-mono text-xs font-normal text-subtle">{s.txs.length}</span>
              </span>
              <span aria-hidden className="text-muted transition-transform group-open:rotate-180">
                ⌄
              </span>
            </summary>
            <ul className="max-h-72 divide-y divide-white/[0.06] overflow-auto border-t border-white/[0.08] text-xs">
              {s.txs.map((t) => (
                <li key={t.signature + t.at} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-2">
                  <span className="text-fg/90">{t.label}</span>
                  <span className="flex items-center gap-3">
                    {t.cu !== undefined && <span className="font-mono text-subtle">{t.cu.toLocaleString()} CU</span>}
                    <a className="font-mono text-accent underline decoration-accent/40 underline-offset-2" href={explorerTx(t.signature, s.cfg.rpcUrl)} target="_blank" rel="noreferrer">
                      {t.signature.slice(0, 16)}… ↗
                    </a>
                  </span>
                </li>
              ))}
            </ul>
            <div className="border-t border-white/[0.08] px-5 py-3">
              <button className="text-xs text-muted underline hover:text-fg" onClick={() => s.reset()}>
                Reset demo (forget burner and personas)
              </button>
            </div>
          </details>
        )}
      </div>
    </>
  );
}
