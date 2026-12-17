"use client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Badge } from "@/components/Badge";
import { SiteHeader } from "@/components/site";
import { Button, Label, LockIcon } from "@/components/ui";
import { LABEL_KEY, SCENES, explainError, sceneTitle } from "@/components/demo/scenes";
import { type Busy, type RunFn } from "@/components/demo/kit";
import { explorerTx, getSession, type DemoSession } from "@/lib/demo/session";
import { LAST_STEP, flowComplete, frontier, isExplainer, landingStep, lockReason, progressCount, stepDone } from "@/lib/demo/flow";
import { BUILD_CLUSTER, CLUSTER_LABEL } from "@/lib/cluster";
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

function StepMarker({ state, id }: { state: StepState; id: number }) {
  if (state === "done")
    return (
      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ok/15 text-[12px] text-ok" aria-hidden>
        ✓
      </span>
    );
  if (state === "locked")
    return (
      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-white/10 text-subtle" aria-hidden>
        <LockIcon className="h-3 w-3" />
      </span>
    );
  return (
    <span aria-hidden className={`grid h-6 w-6 shrink-0 place-items-center rounded-full font-mono text-[11px] ${state === "current" ? "bg-accent-strong font-semibold text-white" : "border border-white/20 text-muted"}`}>
      {id}
    </span>
  );
}

export default function Demo() {
  const s = useSession();
  const [scene, setScene] = useState<number | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [err, setErr] = useState<{ id: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [restarting, setRestarting] = useState(false);
  // Review mode: the visitor opened an already completed step while the flow is still in progress.
  const [reviewing, setReviewing] = useState(false);

  // Initial step: ?scene=N if it is open, else the current step (with a notice when N is locked).
  useEffect(() => {
    if (!s || scene !== null) return;
    const raw = new URLSearchParams(window.location.search).get("scene");
    const q = raw === null ? NaN : Number(raw);
    if (Number.isInteger(q) && q >= 0 && q <= LAST_STEP) {
      const why = lockReason(s, q);
      if (why) {
        const to = landingStep(s);
        setNotice(`Step ${q}, ${sceneTitle(q)}, is locked: ${why.charAt(0).toLowerCase()}${why.slice(1)}. You are on the current step, ${sceneTitle(to)}.`);
        setScene(to);
      } else {
        setScene(q);
        setReviewing(!flowComplete(s) && stepDone(s, q) && q !== landingStep(s));
      }
    } else setScene(landingStep(s));
  }, [s, scene]);

  // Reaching the last step completes the flow.
  useEffect(() => {
    if (s && scene === LAST_STEP && frontier(s) === LAST_STEP) s.mark(`read:${LAST_STEP}`);
  }, [s, scene, s?.version]);

  // Small screens: keep the current step visible in the scrollable stepper row.
  useEffect(() => {
    if (scene === null || window.innerWidth >= 1024) return;
    const el = document.querySelector<HTMLElement>(`[data-testid=scene-${scene}]`);
    const row = el?.closest("ol");
    if (el && row) row.scrollTo({ left: el.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft - row.clientWidth / 2 + el.clientWidth / 2 });
  }, [scene]);

  const go = (id: number) => {
    if (!s || busy || lockReason(s, id)) return;
    setScene(id);
    setReviewing(!flowComplete(s) && stepDone(s, id) && id !== frontier(s));
    setNotice(null);
    setErr(null);
    const u = new URL(window.location.href);
    u.searchParams.set("scene", String(id));
    window.history.replaceState(null, "", u);
    window.scrollTo({ top: 0 });
  };

  const run: RunFn = async (id, label, fn) => {
    setBusy({ id, label, t0: performance.now() });
    setErr(null);
    setNotice(null);
    try {
      await fn((stage, _pct, info) => setBusy((b) => (b && b.id === id ? { ...b, stage, done: info?.done ?? b.done, total: info?.total ?? b.total } : b)));
    } catch (e) {
      setErr({ id, message: explainError(e instanceof Error ? e.message : String(e)) });
      console.error(e);
    } finally {
      setBusy(null);
    }
  };

  const restart = async () => {
    if (!s) return;
    setRestarting(true);
    await s.restart();
  };

  const cur = scene ?? 0;
  const S = SCENES[cur]!;
  const front = s ? frontier(s) : 0;
  const complete = !!s && flowComplete(s);
  const state = (id: number): StepState => (!s ? "locked" : lockReason(s, id) ? "locked" : id === cur ? "current" : stepDone(s, id) ? "done" : "open");
  const prog = s ? progressCount(s) : { done: 0, total: LAST_STEP + 1 };
  const nextId = cur < LAST_STEP ? cur + 1 : null;
  // Explainers 1 and 2 are completed by continuing; step 2 needs its second state seen first.
  const explainerGate = cur === 2 && s && !s.done("crqc") ? "Switch to “A CRQC exists” to continue" : null;
  const curDone = !!s && (stepDone(s, cur) || (isExplainer(cur) && cur !== LAST_STEP && !explainerGate));
  const continueReason = !s ? null : !curDone ? (explainerGate ?? `Complete ${sceneTitle(cur)} to continue`) : null;
  const started = !!s && (s.done("connect") || s.txs.length > 0);

  const advance = () => {
    if (!s || nextId === null || continueReason) return;
    if (isExplainer(cur) && !stepDone(s, cur)) s.mark(`read:${cur}`);
    go(nextId);
  };

  return (
    <>
      <SiteHeader current="demo" />
      <div className="mx-auto max-w-6xl px-5 pb-20 pt-8">
        {/* Demo header: what this is, the required labels, progress and restart */}
        <div className="flex flex-col gap-5 border-b border-white/[0.08] pb-6 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Interactive demo</p>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
              A guided run of the proposal on {CLUSTER_LABEL}. Steps unlock in order; completed steps can be reopened to review them. Once the flow is complete, every step is open.
            </p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs">
              <Badge />
              <span className="rounded-full border border-warn/40 px-2.5 py-0.5 text-warn">Verification: off-chain attestation (demo only)</span>
              <span className="rounded-full border border-warn/40 px-2.5 py-0.5 text-warn">{AUTHORITY_LABEL}</span>
              <span className="rounded-full border border-warn/40 px-2.5 py-0.5 text-warn">Demo key shares</span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-4" data-testid="progress">
            <span className="font-mono text-xs text-muted">
              {complete ? "Flow complete" : `${prog.done} of ${prog.total} steps complete`}
            </span>
            {started && (
              <Button testid="restart" variant="secondary" disabled={!!busy || restarting} onClick={() => setConfirmRestart(true)}>
                Restart demo
              </Button>
            )}
          </div>
        </div>

        {confirmRestart && (
          <div role="alertdialog" aria-labelledby="restart-h" aria-describedby="restart-d" className="mt-4 rounded-lg border border-warn/40 bg-warn/[0.05] p-4" data-testid="restart-dialog">
            <h2 id="restart-h" className="text-sm font-semibold text-fg">
              Restart the demo?
            </h2>
            <p id="restart-d" className="mt-1 max-w-3xl text-sm leading-6 text-muted">
              This forgets the session keypair, the three demo accounts, all progress and recorded outcomes, and returns to step 0 with every other step locked.
              {BUILD_CLUSTER === "devnet" && s?.payer && !s.done("returned") ? " The session keypair's leftover devnet SOL is returned to the faucet first." : ""}
            </p>
            <div className="mt-3 flex gap-2">
              <Button testid="restart-confirm" variant="danger" disabled={restarting} onClick={restart}>
                {restarting ? "Restarting…" : "Restart"}
              </Button>
              <Button testid="restart-cancel" variant="ghost" disabled={restarting} onClick={() => setConfirmRestart(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        <div className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[15rem_minmax(0,1fr)]">
          {/* Stepper: vertical on large screens, a scrollable row on small ones */}
          <nav aria-label="Steps" className="min-w-0 lg:sticky lg:top-24 lg:self-start">
            <ol className="-mx-5 flex gap-1 overflow-x-auto px-5 pb-2 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:px-0 lg:pb-0">
              {SCENES.map((x) => {
                const st = state(x.id);
                const why = s ? lockReason(s, x.id) : null;
                const sub = st === "locked" ? why : x.id === front ? "Current step" : st === "done" || (s && stepDone(s, x.id)) ? "Completed" : isExplainer(x.id) ? "Explainer" : "";
                return (
                  <li key={x.id} className="shrink-0">
                    <button
                      onClick={() => go(x.id)}
                      data-testid={`scene-${x.id}`}
                      disabled={st === "locked" || !!busy}
                      aria-current={st === "current" ? "step" : undefined}
                      title={why ?? undefined}
                      className={`flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed ${
                        st === "current" ? "bg-white/[0.06] text-fg" : st === "locked" ? "text-subtle" : "text-muted hover:bg-white/[0.04] hover:text-fg"
                      }`}
                    >
                      <StepMarker state={st} id={x.id} />
                      <span className="min-w-0">
                        <span className="block whitespace-nowrap font-medium">{sceneTitle(x.id)}</span>
                        <span className="hidden text-[11px] leading-4 text-subtle lg:block">{sub}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>

          <main className="min-w-0">
            {scene === null || !s ? (
              <p className="text-sm text-muted">Loading the demo session…</p>
            ) : (
              <>
                <div className="mb-8">
                  <p className="font-mono text-xs text-subtle">
                    Step {cur} of {LAST_STEP}
                    {isExplainer(cur) ? " · explainer" : ""}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3">
                    <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{sceneTitle(cur)}</h1>
                    <Label kind={S.kind} />
                  </div>
                </div>
                {notice && (
                  <div role="status" className="mb-6 flex items-start justify-between gap-3 rounded-md border border-accent/40 bg-accent/[0.06] px-4 py-3 text-sm text-fg" data-testid="notice">
                    <span>{notice}</span>
                    <button className="text-xs text-muted hover:text-fg" onClick={() => setNotice(null)}>
                      Dismiss
                    </button>
                  </div>
                )}
                {reviewing && !complete && front !== null && (
                  <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-md border border-white/[0.1] bg-white/[0.02] px-4 py-2.5 text-sm text-muted" data-testid="review-note">
                    <span>Reviewing a completed step. Outcomes are shown as recorded.</span>
                    <button className="text-sm font-medium text-accent hover:underline" disabled={!!busy} onClick={() => go(front)}>
                      Go to the current step: {sceneTitle(front)} →
                    </button>
                  </div>
                )}

                <S.C s={s} run={run} busy={busy} err={err} requestRestart={() => setConfirmRestart(true)} />

                {/* Previous / continue. Continue is enabled only once this step is complete. */}
                <div className="mt-12 flex flex-col-reverse gap-3 border-t border-white/[0.08] pt-6 sm:flex-row sm:items-start sm:justify-between">
                  <button className="self-start rounded-md px-3 py-2 text-sm text-muted hover:text-fg disabled:opacity-40" disabled={cur === 0 || !!busy} onClick={() => go(cur - 1)}>
                    ← {cur > 0 ? sceneTitle(cur - 1) : "Previous"}
                  </button>
                  {nextId !== null && (
                    <div className="flex flex-col items-start gap-1.5 sm:items-end">
                      <button
                        data-testid="continue"
                        disabled={!!continueReason || !!busy}
                        onClick={advance}
                        className="inline-flex items-center gap-2 rounded-lg bg-accent-strong px-4 py-2 text-sm font-semibold text-white shadow-[0_6px_24px_-10px_rgba(66,99,235,0.9)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:border disabled:border-white/10 disabled:bg-transparent disabled:text-subtle disabled:shadow-none"
                      >
                        {continueReason && <LockIcon />}
                        Continue to {sceneTitle(nextId)} →
                      </button>
                      {continueReason && <span className="text-xs text-subtle">{continueReason}</span>}
                    </div>
                  )}
                </div>
              </>
            )}
          </main>
        </div>

        <p className="mt-10 text-xs leading-5 text-subtle">{LABEL_KEY}</p>

        {s && s.txs.length > 0 && (
          <details className="group mt-6 rounded-lg border border-white/[0.08] bg-surface">
            <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4 text-sm font-semibold">
              <span>
                Transactions in this session <span className="ml-1 font-mono text-xs font-normal text-subtle">{s.txs.length}</span>
              </span>
              <span aria-hidden className="text-muted transition-transform group-open:rotate-90">
                ›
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
          </details>
        )}
      </div>
    </>
  );
}
