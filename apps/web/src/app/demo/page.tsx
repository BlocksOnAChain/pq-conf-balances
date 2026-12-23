"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge } from "@/components/Badge";
import { SiteHeader } from "@/components/site";
import { Button, Label, LockIcon } from "@/components/ui";
import { SCENES, explainError, sceneTitle } from "@/components/demo/scenes";
import { Micro, REF, StepChromeContext, type Busy, type RunFn } from "@/components/demo/kit";
import { StatePanel } from "@/components/demo/state-panel";
import { getSession, type DemoSession } from "@/lib/demo/session";
import { LAST_STEP, flowComplete, frontier, isExplainer, landingStep, lockReason, progressCount, stepDone } from "@/lib/demo/flow";
import { BUILD_CLUSTER, CLUSTER_LABEL } from "@/lib/cluster";
import { ATTACKS, AUTHORITY_LABEL, VERIFICATION_LABEL } from "@pqcb/sdk";
import { NumWord, numWord } from "@/lib/results";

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

function StepIcon({ state }: { state: StepState }) {
  if (state === "done") return <span aria-hidden className="text-ok">✓</span>;
  if (state === "locked") return <LockIcon className="h-3 w-3" />;
  return null;
}

export default function Demo() {
  const s = useSession();
  const [scene, setScene] = useState<number | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [err, setErr] = useState<{ id: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [restarting, setRestarting] = useState(false);
  // Set by go(): after the step changes, scroll its card under the sticky header and focus its title.
  const moved = useRef(false);

  // Initial step: ?scene=N if it is open, else the current step (with a notice when N is locked).
  useEffect(() => {
    if (!s || scene !== null) return;
    const raw = new URLSearchParams(window.location.search).get("scene");
    const q = raw === null ? NaN : Number(raw);
    if (Number.isInteger(q) && q >= 0 && q <= LAST_STEP) {
      const why = lockReason(s, q);
      if (why) {
        const to = landingStep(s);
        setNotice(`Step ${q + 1}, ${sceneTitle(q)}, is locked: ${why.charAt(0).toLowerCase()}${why.slice(1)}. You are on the current step, ${sceneTitle(to)}.`);
        setScene(to);
      } else {
        setScene(q);
      }
    } else setScene(landingStep(s));
  }, [s, scene]);

  // Reaching the last step completes the flow.
  useEffect(() => {
    if (s && scene === LAST_STEP && frontier(s) === LAST_STEP) s.mark(`read:${LAST_STEP}`);
  }, [s, scene, s?.version]);

  const go = (id: number) => {
    if (!s || busy || lockReason(s, id)) return;
    moved.current = true;
    setScene(id);
    setNotice(null);
    setErr(null);
    const u = new URL(window.location.href);
    u.searchParams.set("scene", String(id));
    window.history.replaceState(null, "", u);
  };

  // Keep the reader on the step: its card goes to the top of the viewport (scroll-mt clears the
  // sticky header) and keyboard focus moves to its title. No smooth scroll under reduced motion.
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById("step-card")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    document.getElementById("step-title")?.focus({ preventScroll: true });
  }, [scene]);

  const run: RunFn = async (id, label, fn) => {
    setBusy({ id, label, t0: performance.now() });
    setErr(null);
    setNotice(null);
    try {
      // A resumed session first closes what an interrupted action left open (DemoSession.restore).
      await s?.whenReady();
      await fn((stage, _pct, info) => setBusy((b) => (b && b.id === id ? { ...b, stage, done: info?.done ?? b.done, total: info?.total ?? b.total, sub: info?.label ?? b.sub } : b)));
    } catch (e) {
      setErr({ id, message: explainError(e) });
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
  const complete = !!s && flowComplete(s);
  const state = (id: number): StepState => (!s ? "locked" : lockReason(s, id) ? "locked" : id === cur ? "current" : stepDone(s, id) ? "done" : "open");
  const prog = s ? progressCount(s) : { done: 0, total: LAST_STEP + 1 };
  const nextId = cur < LAST_STEP ? cur + 1 : null;
  // Explainer 1 is completed by continuing, once its second state was seen.
  const explainerGate = cur === 1 && s && !s.done("crqc") ? "Switch to “A CRQC exists” to continue" : null;
  const curDone = !!s && (stepDone(s, cur) || (isExplainer(cur) && cur !== LAST_STEP && !explainerGate));
  const continueReason = !s ? null : !curDone ? (explainerGate ?? `Complete ${sceneTitle(cur)} to continue`) : null;
  const started = !!s && (s.done("connect") || s.txs.length > 0);

  const advance = () => {
    if (!s || nextId === null || continueReason) return;
    if (isExplainer(cur) && !stepDone(s, cur)) s.mark(`read:${cur}`);
    go(nextId);
  };

  const head = (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Micro>
          Step {cur + 1} of {LAST_STEP + 1}
        </Micro>
        <Label kind={S.kind} />
      </div>
      <h1 id="step-title" tabIndex={-1} className="mt-3 text-[1.75rem] font-semibold leading-tight tracking-tight outline-none sm:text-[2rem]">
        {sceneTitle(cur)}
      </h1>
    </div>
  );

  const banners = (
    <>
      {s?.resumeNote && (
        <div role="status" className="flex items-start justify-between gap-3 rounded-lg border border-accent/30 bg-accent/[0.05] px-4 py-3 text-sm text-fg" data-testid="resume-note">
          <span>{s.resumeNote}</span>
          <button
            className="shrink-0 text-xs text-muted hover:text-fg"
            onClick={() => {
              s.resumeNote = null;
              s.emit();
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className="flex items-start justify-between gap-3 rounded-lg border border-accent/30 bg-accent/[0.05] px-4 py-3 text-sm text-fg" data-testid="notice">
          <span>{notice}</span>
          <button className="shrink-0 text-xs text-muted hover:text-fg" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );

  // Back is quiet; Continue is the pill primary only once this step is complete.
  const nav = (
    <div className="flex flex-col-reverse gap-3 border-t border-white/[0.06] pt-6 sm:flex-row sm:items-center sm:justify-between">
      <button
        className="inline-flex items-center gap-1.5 self-start rounded-full border border-white/10 px-4 py-2 text-sm text-muted transition hover:border-white/25 hover:text-fg disabled:opacity-40 sm:self-auto"
        disabled={cur === 0 || !!busy}
        onClick={() => go(cur - 1)}
      >
        ← Back
      </button>
      {nextId !== null && (
        <div className="flex flex-col items-start gap-1.5 sm:items-end">
          <button
            data-testid="continue"
            disabled={!!continueReason || !!busy}
            title={continueReason ?? undefined}
            onClick={advance}
            className="inline-flex items-center gap-2 rounded-full bg-accent-strong px-5 py-2.5 text-sm font-semibold text-white shadow-[0_8px_30px_-10px_rgba(66,99,235,0.8)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:border disabled:border-white/10 disabled:bg-transparent disabled:text-subtle disabled:shadow-none"
          >
            {continueReason && <LockIcon />}
            Continue to {sceneTitle(nextId)} <span aria-hidden>→</span>
          </button>
          {explainerGate && <span className="text-xs text-subtle">{explainerGate}</span>}
        </div>
      )}
    </div>
  );

  return (
    <>
      <SiteHeader current="demo" />
      <div className="mx-auto max-w-6xl px-5 pb-24 pt-8 sm:pt-12">
        {/* Hero: what the demo does and what it runs on. The required badge is in the nav (and here below lg, where the nav hides it). */}
        <section className="border-b border-white/[0.08] pb-8">
          <Badge className="mb-5 lg:hidden" />
          <Micro className="text-accent">Interactive demo · {CLUSTER_LABEL}</Micro>
          <h2 className="mt-3 max-w-4xl text-[2rem] font-semibold leading-[1.1] tracking-tight sm:text-[2.75rem]">
            Send a hidden-amount transfer, then try to <span className="text-accent">break</span> it.
          </h2>
          <p className="mt-4 max-w-3xl text-base leading-7 text-muted sm:text-[17px]">
            {NumWord(LAST_STEP + 1)} steps, run in order: you are Alice, with a wallet the demo makes for you. Prove confidential payments in this browser with one approval each, see what each party can read, watch a payment land mid-upload, restore from a backup, send {numWord(ATTACKS.length)} attack transactions the program must reject, and recover the rent of an abandoned withdraw.
          </p>
          <p className="mt-4 font-mono text-[12px] text-subtle">
            {CLUSTER_LABEL} · demo wallet and keys stay in this browser · proofs generated in a Web Worker
          </p>
          <div className="mt-6 flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-surface/60 px-4 py-3 sm:flex-row sm:items-center sm:gap-4" data-testid="assumptions">
            <Micro className="shrink-0">Demo assumptions</Micro>
            <div className="flex flex-wrap gap-2 text-xs text-fg/85">
              {[VERIFICATION_LABEL, AUTHORITY_LABEL, "Demo key shares"].map((t) => (
                <span key={t} className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] px-2.5 py-0.5">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-warn" />
                  {t}
                </span>
              ))}
            </div>
            <a href={REF.docsStatus.href} className="text-xs text-muted underline decoration-white/20 underline-offset-[3px] hover:text-fg sm:ml-auto">
              What these replace
            </a>
          </div>
        </section>

        {/* Stepper: ten numbered segments with a progress counter and restart */}
        <div className="mt-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-baseline gap-3" data-testid="progress">
              <span className="text-sm font-semibold text-fg">{complete ? "Flow complete" : "Progress"}</span>
              <span className="font-mono text-xs text-subtle">
                {prog.done} / {prog.total}
                {complete ? "" : " steps complete"}
              </span>
            </div>
            {started && (
              <button
                data-testid="restart"
                disabled={!!busy || restarting}
                onClick={() => setConfirmRestart(true)}
                className="rounded-full border border-white/10 px-3.5 py-1.5 text-xs font-medium text-muted transition hover:border-white/25 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
              >
                Restart demo
              </button>
            )}
          </div>
          <nav aria-label="Steps">
            <ol className="grid grid-cols-10 gap-1 sm:gap-1.5">
              {SCENES.map((x) => {
                const st = state(x.id);
                const why = s ? lockReason(s, x.id) : null;
                const doneStep = !!s && stepDone(s, x.id);
                const bar = st === "current" ? "bg-accent" : doneStep ? "bg-accent/45" : st === "locked" ? "bg-white/[0.08]" : "bg-white/25";
                return (
                  <li key={x.id} className="min-w-0">
                    <button
                      onClick={() => go(x.id)}
                      data-testid={`scene-${x.id}`}
                      disabled={st === "locked" || !!busy}
                      aria-current={st === "current" ? "step" : undefined}
                      aria-label={`Step ${x.id + 1}: ${sceneTitle(x.id)}${why ? ` (locked: ${why})` : doneStep ? " (completed)" : ""}`}
                      data-state={st}
                      title={why ?? sceneTitle(x.id)}
                      className="group block w-full min-w-0 text-left disabled:cursor-not-allowed"
                    >
                      <span aria-hidden className={`block h-[3px] rounded-full transition-colors ${bar}`} />
                      <span
                        className={`mt-2 flex items-center gap-1.5 text-[12px] leading-4 ${st === "current" ? "text-fg" : st === "locked" ? "text-subtle/70" : "text-muted group-hover:text-fg"}`}
                      >
                        <span className="font-mono text-[11px]">{String(x.id + 1).padStart(2, "0")}</span>
                        <span className="hidden min-w-0 truncate lg:inline">{sceneTitle(x.id)}</span>
                        <span className="sr-only lg:hidden">{sceneTitle(x.id)}</span>
                        <span className="sr-only">{st === "locked" ? " (locked)" : doneStep ? " (completed)" : ""}</span>
                        {doneStep && st !== "current" && (
                          <span className="hidden shrink-0 sm:inline">
                            <StepIcon state="done" />
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        </div>

        {confirmRestart && (
          <div role="alertdialog" aria-labelledby="restart-h" aria-describedby="restart-d" className="mt-6 rounded-xl border border-warn/30 bg-warn/[0.04] p-5" data-testid="restart-dialog">
            <h2 id="restart-h" className="text-sm font-semibold text-fg">
              Restart the demo?
            </h2>
            <p id="restart-d" className="mt-1 max-w-3xl text-sm leading-6 text-muted">
              This forgets Alice&apos;s demo wallet, the demo key, the three demo accounts, the backup, all progress and recorded outcomes, and returns to step 1 with every other step locked.
              {s?.payer ? " Rent still held by an interrupted action is recovered first." : ""}
              {BUILD_CLUSTER === "devnet" && s?.payer && !s.done("returned") ? " Their leftover devnet SOL is returned to the faucet first." : ""}
            </p>
            <div className="mt-4 flex gap-2">
              <Button testid="restart-confirm" variant="danger" disabled={restarting} onClick={restart}>
                {restarting ? "Restarting…" : "Restart"}
              </Button>
              <Button testid="restart-cancel" variant="ghost" disabled={restarting} onClick={() => setConfirmRestart(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        <main className="mt-8 min-w-0">
          {scene === null || !s ? (
            <p className="text-sm text-muted">Loading the demo session…</p>
          ) : (
            <StepChromeContext.Provider value={{ head, banners, nav, aside: <StatePanel s={s} step={cur} /> }}>
              <S.C s={s} run={run} busy={busy} err={err} requestRestart={() => setConfirmRestart(true)} />
            </StepChromeContext.Provider>
          )}
        </main>

      </div>
    </>
  );
}
