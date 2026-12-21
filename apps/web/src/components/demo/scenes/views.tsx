"use client";
// ------------------------------------------------------------------ 4 Three views
import type { ReactNode } from "react";
import { toHex, type PqcbEvent } from "@pqcb/sdk";
import { Button, Label } from "@/components/ui";
import { Action, Addr, Hex, KV, REF, Step } from "@/components/demo/kit";
import { fmt } from "@/lib/results";
import { connecting, errFor, stateOf, type SceneProps } from "./common";

type Transferred = Extract<PqcbEvent, { type: "Transferred" }>;
interface ViewsOutcome {
  signature?: string;
  fields: [string, string][];
  recipient: string;
  auditor: { amount: string | null; ok: boolean; vault: string; rebuilt: string };
}

export function ThreeViews({ s, run, busy, err }: SceneProps) {
  const loaded = s.done("views");
  const v = s.outcome<ViewsOutcome>("views");
  const load = () =>
    run("views", "Reading events and the auditor service", async () => {
      const bob = s.personas.Bob!.account!;
      const batches = await s.client!.eventsFor(bob);
      let last: Transferred | null = null;
      let sig: string | undefined;
      for (const b of batches)
        for (const e of b.events)
          if (e.type === "Transferred" && e.recipient === bob) {
            last = e;
            sig = b.signature;
          }
      if (!last) throw new Error("No transfer to Bob found in the program's events.");
      const pending = await s.client!.pendingNotes(bob);
      const mine = pending.notes.find((n) => toHex(n.cm) === toHex(last!.cm));
      const recipient = mine?.opening ? mine.opening.v.toString() : pending.notes.length === 0 ? "already applied" : "cannot open";
      const q = `mint=${s.mintConfig}&program=${s.service!.programId}`;
      const tr = (await (await fetch(`${s.cfg.serviceUrl}/transfers?${q}`)).json()) as { transfers: { amount: string | null }[] };
      const rec = (await (await fetch(`${s.cfg.serviceUrl}/reconcile?${q}`)).json()) as { ok: boolean; vault: string; rebuiltTotal: string };
      const lastT = tr.transfers[tr.transfers.length - 1];
      s.setOutcome("views", {
        signature: sig,
        fields: [
          ["C_old", toHex(last.cOld)],
          ["C_new", toHex(last.cNew)],
          ["cm", toHex(last.cm)],
          ["auditor ciphertext", toHex(last.ctAud)],
          ["recipient payload", toHex(last.payload)],
        ],
        recipient,
        auditor: { amount: lastT?.amount ?? null, ok: rec.ok, vault: rec.vault, rebuilt: rec.rebuiltTotal },
      } satisfies ViewsOutcome);
      s.mark("views");
    });
  const bytes = (hex: string) => `${fmt(hex.length / 2)} B`;
  return (
    <Step
        basis={
          <>
            This project&apos;s proposal (implementation design, Encryption and Security properties). The auditor key is split into 2-of-3 demo key shares held by one service process.
          </>
        }
        refs={[REF.designEncryption, REF.designSecurity, REF.docsAuditor]}
        points={[
          <>The public chain sees commitments and ciphertexts, never the amount.</>,
          <>Bob opens his payload with the key ratcheted from his ML-KEM-768 + X25519 channel and checks it against cm.</>,
          <>The auditor opens Alice&apos;s auditor channel and decrypts the ciphertext the proof binds, then checks that rebuilt balances match the vault.</>,
        ]}
        lead={
          <>
        One transfer, three observers. Reads the program&apos;s events and the auditor service; sends no transaction.
          </>
        }

        actions={
          <>
      <Action
        n={1}
        testid="action-views"
        state={stateOf("views", loaded, !!s.client && !!s.personas.Bob?.account, busy)}
        reason={connecting(s)}
        error={errFor(err, "views")}
        busy={busy}
        title="Load the three views of the transfer"
        control={
          <Button testid="views" disabled={!s.personas.Bob?.account || !s.client || !!busy} onClick={load}>
            Load views
          </Button>
        }
      />
          </>
        }

        exhibit={
          <>
      {loaded && v && (
        <div className="grid gap-4 md:grid-cols-3" data-testid="outcome-views">
          <div className="rounded-xl border border-white/[0.08] bg-ink/30 p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Public chain</h2>
              <Label kind="onchain" />
            </div>
            <ul className="mt-3 space-y-1.5 text-xs">
              {v.fields.map(([k, hex]) => (
                <li key={k} className="flex items-baseline justify-between gap-3">
                  <span className="text-muted">{k}</span>
                  <span className="font-mono text-subtle">{bytes(hex)}</span>
                </li>
              ))}
            </ul>
            <div className="mt-4 font-mono text-3xl text-fg/60">hidden</div>
            {v.signature && (
              <p className="mt-2 text-xs text-subtle">
                Transfer <Addr s={s} value={v.signature} kind="tx" />
              </p>
            )}
          </div>
          <div className="rounded-xl border border-white/[0.08] bg-ink/30 p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Recipient (Bob)</h2>
              <Label kind="onchain" />
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">Opened locally from the logged payload; checked against cm.</p>
            <div className="mt-4 font-mono text-3xl text-fg" data-testid="view-recipient">
              {v.recipient}
            </div>
          </div>
          <div className="rounded-xl border border-white/[0.08] bg-ink/30 p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Auditor</h2>
              <Label kind="onchain" />
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">Key: 2-of-3 demo key shares. Channel key k_a checked against A.</p>
            <div className="mt-4 font-mono text-3xl text-fg" data-testid="view-auditor">
              {v.auditor.amount ?? "-"}
            </div>
            <div className={`mt-3 rounded-md px-2.5 py-1.5 text-xs ${v.auditor.ok ? "bg-ok/10 text-ok" : "bg-bad/10 text-bad"}`} data-testid="supply-check">
              {v.auditor.ok ? "✓ Supply check" : "✗ Supply check"}: vault {fmt(Number(v.auditor.vault))} = rebuilt {fmt(Number(v.auditor.rebuilt))}
            </div>
          </div>
        </div>
      )}
          </>
        }

        testid="details-4"
        meta={v ? `${v.fields.length} on-chain fields` : null}
        details={v ? <KV rows={v.fields.map(([k, hex]) => [k, <Hex key={k}>{hex}</Hex>] as [ReactNode, ReactNode])} /> : undefined}
      />
  );
}
