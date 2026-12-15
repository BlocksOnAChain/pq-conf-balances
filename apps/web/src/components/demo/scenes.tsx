"use client";
/* The eight scenes of /demo (plus Connect). Real scenes send transactions to the build's cluster
   (Solana devnet or localnet) and link to an explorer; simulated parts are labelled on screen.
   Dependent actions are locked until the action before them is done (D-026). */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Signature } from "@solana/kit";
import { ATTACKS, ATTACK_EXPECTED, toHex, encryptSeed, type AttackName, type AttackResult, type PqcbEvent } from "@pqcb/sdk";
import { ActionRow, Button, Card, Label, Mono, Scramble, Stat, short } from "@/components/ui";
import { explorerAddress, explorerTx, type DemoSession } from "@/lib/demo/session";
import { BASELINE, BASELINE_DEVNET, E2E, INS, INS_DEVNET_V1, META, T22, TX_SIZE, dash, fmt, projectTxCount } from "@/lib/results";
import { BUILD_CLUSTER, BUILD_TX_VERSION, CLUSTER_LABEL } from "@/lib/cluster";

export interface SceneProps {
  s: DemoSession;
  run: (label: string, fn: () => Promise<void>) => Promise<void>;
  busy: string | null;
}

function TxLink({ s, sig, label }: { s: DemoSession; sig: string; label?: string }) {
  return (
    <a className="break-all font-mono text-[12px] text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent" href={explorerTx(sig, s.cfg.rpcUrl)} target="_blank" rel="noreferrer">
      {label ?? short(sig, 8)} ↗
    </a>
  );
}

function Result({ r, s }: { r: { signature: string; txCount: number; computeUnits: number; proofBytes?: number; proveMs?: number; txBytes?: number }; s: DemoSession }) {
  return (
    <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
      {r.proofBytes ? <Stat label="Proof" value={`${fmt(r.proofBytes)} B`} /> : null}
      <Stat label="Transactions" value={fmt(r.txCount)} sub={r.txBytes ? `${fmt(r.txBytes)} bytes on the wire` : undefined} />
      <Stat label="Compute units" value={fmt(r.computeUnits)} sub="final instruction, from tx metadata" />
      {r.proveMs ? <Stat label="Prove time" value={`${fmt(r.proveMs)} ms`} sub="this browser, Web Worker" /> : null}
      <div className="col-span-2 text-sm text-muted sm:col-span-4">
        Final transaction: <TxLink s={s} sig={r.signature} label={r.signature} />
      </div>
    </div>
  );
}

const rowState = (done: boolean, unlocked: boolean): "done" | "next" | "locked" => (done ? "done" : unlocked ? "next" : "locked");

// ------------------------------------------------------------------ 0 Connect

export function Connect({ s, run, busy }: SceneProps) {
  const [cfg, setCfg] = useState(s.cfg);
  const connected = s.done("connect");
  const pooled = s.done("pool");
  return (
    <div className="space-y-4">
      {BUILD_CLUSTER === "devnet" ? (
        <Card title="Cluster and services">
          <p className="text-sm leading-relaxed text-muted">
            This build runs on <b className="text-fg">Solana devnet</b> (checked by genesis hash; mainnet is refused). The auditor, attestor and faucet run as serverless functions on this site at{" "}
            <Mono>/api</Mono>. Transactions use the {BUILD_TX_VERSION === 1 ? `v1 ${fmt(TX_SIZE.v1)}-byte` : `legacy ${fmt(TX_SIZE.legacy)}-byte`} format.
          </p>
          {s.service?.faucet && (
            <p className="mt-2 text-xs leading-relaxed text-subtle" data-testid="faucet-terms">
              Faucet: {Number(s.service.faucet.lamports) / 1e9} devnet SOL per burner; at most {s.service.faucet.perIpPerDay} burners per IP address per 24 hours and{" "}
              {s.service.faucet.globalPerHour} per hour for all visitors. Devnet SOL has no value.
            </p>
          )}
        </Card>
      ) : (
        <Card title="Cluster and services">
          <div className="grid gap-3 sm:grid-cols-3">
            {(["rpcUrl", "wsUrl", "serviceUrl"] as const).map((k) => (
              <label key={k} className="text-xs text-muted">
                {k === "serviceUrl" ? "Auditor + attestor service" : k === "rpcUrl" ? "RPC (localnet)" : "WebSocket"}
                <input className="mt-1 w-full rounded-md border border-white/10 bg-ink px-2 py-1.5 font-mono text-[12px] text-fg" value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })} />
              </label>
            ))}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-subtle">
            Start them with <Mono>pnpm validator</Mono> and <Mono>pnpm auditor</Mono> (after <Mono>pnpm pqcb demo e2e</Mono> once, which writes the service keys). This build refuses
            non-local RPC URLs.
          </p>
          <div className="mt-3">
            <Button variant="secondary" onClick={() => s.setConfig(cfg)}>
              Save
            </Button>
          </div>
        </Card>
      )}
      <ActionRow
        n={1}
        state={connected ? "done" : "next"}
        title={
          <span className="flex flex-wrap items-center gap-2">
            Create a funded burner wallet <Label kind="fallback" />
          </span>
        }
        description={
          <>
            {BUILD_CLUSTER === "devnet"
              ? "Every proof is uploaded in many transactions, each needing a wallet signature, so the demo uses a "
              : "Wallet Standard wallets would need v1 (4,096-byte) transaction support, which this localnet does not have, so the demo uses a "}
            <b className="text-fg">funded burner keypair</b> kept in this browser{BUILD_CLUSTER === "devnet" ? ", funded by the demo faucet" : ""}. It pays fees and buffer rent; Alice, Bob
            and Carol are separate local keypairs.
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-3">
          <Button testid="connect" variant={connected ? "secondary" : "primary"} disabled={!!busy} onClick={() => run(BUILD_CLUSTER === "devnet" ? "Create burner and fund it from the faucet" : "Create burner and airdrop", () => s.connect())}>
            {BUILD_CLUSTER === "devnet" ? (s.payer ? "New burner + faucet" : "Create burner + faucet") : s.payer ? "New burner + airdrop" : "Create burner + airdrop"}
          </Button>
          {connected && <span className="text-xs text-subtle">A new burner starts the demo over.</span>}
        </div>
      </ActionRow>
      <ActionRow
        n={2}
        state={rowState(pooled, connected)}
        lockedReason="Create the burner wallet first"
        title="Create a test mint and pool"
        description="A fresh SPL test mint, test tokens for Alice, and a pool (MintConfig and vault) with a 5% per hour rate limit."
      >
        <Button testid="pool" variant={pooled ? "done" : "primary"} disabled={!!busy || !s.payer || !connected} onClick={() => run("Create test mint and pool", () => s.createPool())}>
          {pooled ? "✓ Pool created" : "Create test mint + pool"}
        </Button>
      </ActionRow>
      {s.payer && (
        <Card title="This session">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-subtle">Payer</dt>
            <dd className="min-w-0">
              <a className="break-all font-mono text-[12px] text-accent underline decoration-accent/40 underline-offset-2" href={explorerAddress(s.payer.address, s.cfg.rpcUrl)} target="_blank" rel="noreferrer">
                {s.payer.address} ↗
              </a>
            </dd>
            <dt className="text-subtle">Program</dt>
            <dd className="min-w-0">
              <Mono>{s.service?.programId ?? "-"}</Mono>
            </dd>
            <dt className="text-subtle">Test mint</dt>
            <dd className="min-w-0">
              <Mono>{s.mint ?? "-"}</Mono>
            </dd>
            <dt className="text-subtle">Pool (MintConfig)</dt>
            <dd className="min-w-0">
              <Mono>{s.mintConfig ?? "-"}</Mono>
            </dd>
          </dl>
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 1 Today's design

const T22_FIELDS: { key: string; what: string; dl: boolean }[] = [
  { key: "elgamalPubkey", what: "Twisted ElGamal public key (Ristretto255 point). Anyone with a quantum computer can compute the secret key from it.", dl: true },
  { key: "pendingBalanceLo", what: "ElGamal ciphertext of the low 16 bits of incoming amounts. Hidden only while discrete logs are hard.", dl: true },
  { key: "pendingBalanceHi", what: "ElGamal ciphertext of the high bits of incoming amounts.", dl: true },
  { key: "availableBalance", what: "ElGamal ciphertext of the spendable balance; range proofs (Bulletproofs over Pedersen commitments) show it never goes negative.", dl: true },
  { key: "decryptableAvailableBalance", what: "AES-GCM ciphertext of the balance for the owner. AES-128/256 is not broken by Shor, but its key is derived from an Ed25519 signature.", dl: true },
];

export function TodaysDesign() {
  const st = T22.parsed?.info.extensions.find((e) => e.extension === "confidentialTransferAccount")?.state ?? {};
  return (
    <div className="space-y-4">
      <Card title={`A Token-2022 confidential account on ${T22.cluster ?? "localnet"}`} aside={<Label kind="explained" />}>
        <p className="mb-4 text-xs leading-relaxed text-subtle">
          Read with <Mono>getAccountInfo(…, jsonParsed)</Mono> after <Mono>spl-token configure-confidential-transfer-account</Mono> (bench/token2022-baseline.mjs). Account{" "}
          <Mono>{T22.account}</Mono>.
        </p>
        <div className="divide-y divide-white/[0.08] rounded-lg border border-white/[0.08]">
          {T22_FIELDS.map((f) => (
            <div key={f.key} className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[13px] font-medium text-fg">{f.key}</span>
                {f.dl && <span className="rounded-full border border-bad/40 px-2 py-0.5 text-[11px] text-bad">rests on discrete logs</span>}
              </div>
              <Mono className="mt-2 block text-muted">{String(st[f.key] ?? "-")}</Mono>
              <p className="mt-2 text-sm leading-relaxed text-muted">{f.what}</p>
            </div>
          ))}
        </div>
      </Card>
      <p className="text-sm leading-relaxed text-muted">
        Ciphertexts written today stay on the ledger. A future quantum computer that solves discrete logs can read every amount sent this way; they cannot be re-encrypted after the fact.
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ 2 Q-day replay (simulation)

export function QDay({ s }: SceneProps) {
  const [year, setYear] = useState(0);
  const [cm, setCm] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      const bob = s.personas.Bob?.account;
      if (!bob || !s.client) return;
      const ev = (await s.client.eventsFor(bob)).flatMap((x) => x.events).find((e) => e.type === "Transferred");
      if (ev && ev.type === "Transferred") setCm(toHex(ev.cm));
    })().catch(() => undefined);
  }, [s]);
  const qday = year >= 100;
  const amount = 250_000;
  return (
    <div className="space-y-4">
      <Card title="Harvest now, decrypt later" aside={<Label kind="simulation" />}>
        <p className="text-sm leading-relaxed text-muted">
          This is a visualisation, not a real attack. The &ldquo;today&rdquo; ciphertext opens because the demo knows its secret amount; a real quantum attacker would get the same result by
          solving the discrete log.
        </p>
        <label className="mt-6 block text-sm">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted">Move time forward</span>
            <span className={`font-mono ${qday ? "text-bad" : "text-fg"}`}>{qday ? "Q-day: a large quantum computer exists" : `today + ${Math.round(year / 10)} years`}</span>
          </span>
          <input aria-label="time slider" type="range" min={0} max={100} value={year} onChange={(e) => setYear(Number(e.target.value))} className="mt-3 w-full accent-[#8ea8ff]" />
        </label>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <div className={`rounded-xl border p-5 transition-colors ${qday ? "border-bad/50 bg-bad/[0.07]" : "border-white/[0.08] bg-ink/50"}`}>
            <div className="text-xs font-medium uppercase tracking-[0.1em] text-subtle">Today&apos;s design (ElGamal)</div>
            <Mono className="mt-2 block text-muted">{String(T22.parsed?.info.extensions.find((e) => e.extension === "confidentialTransferAccount")?.state?.elgamalPubkey ?? "")}</Mono>
            <div className={`mt-4 font-mono text-2xl ${qday ? "text-bad" : "text-fg"}`}>{qday ? `${fmt(amount)} tokens` : "••••••"}</div>
            <div className="mt-1 text-xs text-muted">{qday ? "discrete log solved → amount readable" : "hidden while discrete logs are hard"}</div>
          </div>
          <div className="rounded-xl border border-ok/30 bg-ink/50 p-5">
            <div className="text-xs font-medium uppercase tracking-[0.1em] text-subtle">Post-Quantum Confidential Balances (Poseidon2 commitment{cm ? ", from your transfer" : ""})</div>
            <Mono className="mt-2 block text-muted">{cm ?? "run scene 4 to see your own note commitment"}</Mono>
            <div className="mt-4 font-mono text-2xl text-fg">••••••</div>
            <div className="mt-1 text-xs text-muted">hash commitment with 256-bit randomness; no discrete log to solve</div>
          </div>
        </div>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ 3 Set up

export function SetUp({ s, run, busy }: SceneProps) {
  const [words24, setWords] = useState<string | null>(null);
  const [pass, setPass] = useState("");
  const [saved, setSaved] = useState(false);
  const [last, setLast] = useState<{ signature: string; txCount: number; computeUnits: number; proofBytes?: number; proveMs?: number; txBytes?: number } | null>(null);
  const ready = !!s.client && !!s.mintConfig;
  const configured = s.done("configure");
  const deposited = s.done("deposit");
  const applied = s.done("applyAlice");
  const configure = () =>
    run("Configure Alice, Bob and Carol", async () => {
      for (const name of ["Alice", "Bob", "Carol"] as const) {
        const p = s.personas[name]!;
        if (p.account) continue;
        const r = await s.client!.configureAccount({ owner: p.owner, mint: s.mint! });
        p.account = r.account.address;
        r.signatures.forEach((sig, i) => i === r.signatures.length - 1 && s.record(`${name}: ConfigureAccount + auditor channel (${r.txCount} txs)`, sig as Signature, r.computeUnits));
        s.persist();
      }
      const a = await s.handle("Alice");
      setWords(s.client!.core.seedToWords(a!.seed));
      s.mark("configure");
    });
  return (
    <div className="space-y-4">
      <ActionRow
        n={1}
        state={configured ? "done" : "next"}
        title={
          <span className="flex flex-wrap items-center gap-2">
            Configure accounts <Label kind="real" />
          </span>
        }
        description={
          <>
            Each account gets a fresh 32-byte seed. The spend key, the ML-KEM-768 + X25519 viewing keys and the auditor key all derive from it with HKDF, <b className="text-fg">none from an Ed25519
            signature</b>. On-chain: K = H(sk), the viewing-key hash, the auditor commitment A = H(k_a).
          </>
        }
      >
        <Button testid="configure" variant={configured ? "secondary" : "primary"} disabled={!ready || !!busy} onClick={configure}>
          {configured ? "Show seed backup" : "Configure accounts"}
        </Button>
        {words24 && (
          <div className="mt-5 rounded-lg border border-white/[0.08] bg-ink/50 p-4">
            <div className="text-xs text-subtle">Alice&apos;s seed backup (24 words; {CLUSTER_LABEL} throwaway)</div>
            <ol className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 font-mono text-[12px] text-fg sm:grid-cols-4 lg:grid-cols-6" data-testid="words">
              {words24.split(" ").map((w, i) => (
                <li key={i}>
                  <span className="inline-block w-6 text-right text-subtle">{i + 1}.</span> {w}
                </li>
              ))}
            </ol>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
              <input
                type="password"
                placeholder="passphrase"
                className="rounded-md border border-white/10 bg-ink px-3 py-2 text-fg placeholder:text-subtle"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                aria-label="passphrase"
              />
              <Button
                variant="secondary"
                disabled={!pass}
                onClick={async () => {
                  const a = await s.handle("Alice");
                  localStorage.setItem("pqcb-demo:alice-seed-encrypted", await encryptSeed(a!.seed, pass));
                  setSaved(true);
                }}
              >
                Encrypt seed in this browser
              </Button>
              <span className="text-xs text-subtle">Optional</span>
              {saved && <span className="text-xs text-ok">saved (PBKDF2-SHA256 600k + AES-256-GCM)</span>}
            </div>
          </div>
        )}
      </ActionRow>
      <ActionRow
        n={2}
        state={rowState(deposited, configured)}
        lockedReason="Configure the accounts first"
        title={
          <span className="flex flex-wrap items-center gap-2">
            Deposit <Label kind="real" />
          </span>
        }
        description="The deposit amount is public (it moves real tokens into the vault)."
      >
        <Button
          testid="deposit"
          variant={deposited ? "secondary" : "primary"}
          disabled={!s.personas.Alice?.account || !configured || !!busy}
          onClick={() =>
            run("Deposit 1,000,000", async () => {
              const a = s.personas.Alice!;
              const r = await s.client!.deposit({ account: a.account!, owner: a.owner, amount: 1_000_000n, source: a.token });
              s.record("Alice: Deposit 1,000,000", r.signature, r.computeUnits);
              setLast(r);
              s.mark("deposit");
            })
          }
        >
          {deposited ? "Deposit 1,000,000 again" : "Deposit 1,000,000"}
        </Button>
      </ActionRow>
      <ActionRow
        n={3}
        state={rowState(applied, deposited)}
        lockedReason="Deposit first"
        title={
          <span className="flex flex-wrap items-center gap-2">
            Apply pending balance <Label kind="real" />
          </span>
        }
        description="Apply folds the deposit into Alice's hidden balance with a proof built in this browser."
      >
        <Button
          testid="apply-alice"
          variant={applied ? "secondary" : "primary"}
          disabled={!s.personas.Alice?.account || !deposited || !!busy}
          onClick={() =>
            run("Apply (proving in Web Worker)", async () => {
              const r = await s.client!.applyPending({ account: s.personas.Alice!.account! });
              s.record(`Alice: ApplyPendingBalance (${r.txCount} txs)`, r.signature, r.computeUnits);
              setLast(r);
              s.mark("applyAlice");
            })
          }
        >
          {applied ? "Apply again" : "Apply pending balance"}
        </Button>
      </ActionRow>
      {last && (
        <Card title="Last transaction">
          <Result r={last} s={s} />
        </Card>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 4 Private transfer

const STAGES: [string, string][] = [
  ["prove", "Prove in Web Worker"],
  ["attest", "Attest (off-chain, demo only)"],
  ["upload", "Upload proof in chunks"],
  ["submit", "Transfer instruction"],
];

export function Transfer({ s, run, busy }: SceneProps) {
  const [amount, setAmount] = useState("250000");
  const [stage, setStage] = useState<string>("");
  const [chunks, setChunks] = useState<{ done: number; total: number; sigs: string[] }>({ done: 0, total: 0, sigs: [] });
  const [res, setRes] = useState<{ signature: string; txCount: number; computeUnits: number; proofBytes: number; proveMs: number; txBytes: number } | null>(null);
  const [t0, setT0] = useState(0);
  const [now, setNow] = useState(0);
  const sent = s.done("transfer");
  useEffect(() => {
    if (stage !== "prove") return;
    const id = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(id);
  }, [stage]);
  const go = () =>
    run("Private transfer", async () => {
      setRes(null);
      setChunks({ done: 0, total: 0, sigs: [] });
      const a = s.personas.Alice!;
      const r = await s.client!.transfer({
        from: a.account!,
        owner: a.owner,
        to: s.personas.Bob!.account!,
        amount: BigInt(amount),
        onProgress: (st, _pct, info) => {
          setStage(st);
          if (st === "prove") setT0(performance.now());
          if (st === "upload" && info?.signature) setChunks((c) => ({ done: info.done ?? c.done, total: info.total ?? c.total, sigs: [info.signature!, ...c.sigs] }));
        },
      });
      s.record(`Alice → Bob transfer (${r.txCount} txs)`, r.signature, r.computeUnits);
      setRes(r);
      setStage("done");
      s.mark("transfer");
    });
  const pct = chunks.total ? Math.round((100 * chunks.done) / chunks.total) : 0;
  const at = stage === "done" ? STAGES.length : STAGES.findIndex(([k]) => k === stage);
  return (
    <div className="space-y-4">
      <ActionRow
        n={1}
        state={sent ? "done" : "next"}
        title={
          <span className="flex flex-wrap items-center gap-2">
            Alice → Bob, amount hidden <Label kind="real" />
          </span>
        }
        description="The proof is built in a Web Worker in this browser, uploaded in chunks, then checked by the program."
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-subtle">
            Amount
            <input
              aria-label="amount"
              className="mt-1 block w-36 rounded-md border border-white/10 bg-ink px-3 py-2 font-mono text-sm text-fg"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))}
            />
          </label>
          <Button testid="transfer" variant={sent ? "secondary" : "primary"} disabled={!s.personas.Bob?.account || !!busy} onClick={go}>
            {sent ? "Send another transfer" : "Prove and send"}
          </Button>
        </div>
      </ActionRow>
      <Card title="Progress">
        <ol className="grid gap-2 text-sm sm:grid-cols-4">
          {STAGES.map(([k, t], i) => {
            const state = at < 0 ? "idle" : i < at ? "done" : i === at ? "active" : "idle";
            return (
              <li
                key={k}
                className={`flex items-start gap-2.5 rounded-lg border p-3 ${state === "active" ? "border-accent/50 bg-accent/[0.06]" : state === "done" ? "border-ok/25" : "border-white/[0.08]"}`}
              >
                <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center">
                  {state === "done" ? <span className="text-ok">✓</span> : state === "active" ? <span className="spinner" /> : <span className="h-2 w-2 rounded-full bg-white/20" />}
                </span>
                <span className="min-w-0">
                  <span className={state === "idle" ? "text-muted" : "text-fg"}>{t}</span>
                  {k === "prove" && stage === "prove" && <span className="block font-mono text-xs text-accent">{fmt((now - t0) / 1000, 1)} s</span>}
                  {k === "upload" && chunks.total > 0 && (
                    <span className="block font-mono text-xs text-muted">
                      {chunks.done}/{chunks.total}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
        {chunks.total > 0 && (
          <div className="mt-4">
            <div className="h-1.5 overflow-hidden rounded-full bg-white/10" role="progressbar" aria-label="Proof upload" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
            </div>
            <div className="mt-3 max-h-28 space-y-0.5 overflow-auto text-xs">
              {chunks.sigs.map((sig) => (
                <div key={sig}>
                  <TxLink s={s} sig={sig} />
                </div>
              ))}
            </div>
          </div>
        )}
        {res && <Result r={res} s={s} />}
        <p className="mt-4 text-xs leading-relaxed text-subtle">
          {BUILD_CLUSTER === "devnet" && BUILD_TX_VERSION === 1 && INS_DEVNET_V1 ? (
            <>
              v1 {fmt(TX_SIZE.v1)}-byte transactions on Solana devnet, so a transfer proof (benchmark: {fmt(INS.transfer.proof_bytes)} bytes) took{" "}
              {fmt(INS_DEVNET_V1.transfer?.tx_count)} transactions in the devnet run (bench/results.json). Scene 8 compares transaction sizes.
            </>
          ) : (
            <>
              Legacy {fmt(TX_SIZE.legacy)}-byte transactions on this localnet, so a transfer proof (benchmark: {fmt(INS.transfer.proof_bytes)} bytes) takes about{" "}
              {fmt(INS.transfer.tx_count)} transactions (bench/results.json). Scene 8 projects larger transaction sizes.
            </>
          )}
        </p>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ 5 Three views

type Transferred = Extract<PqcbEvent, { type: "Transferred" }>;

export function ThreeViews({ s, run, busy }: SceneProps) {
  const [ev, setEv] = useState<Transferred | null>(null);
  const [recipient, setRecipient] = useState<string | null>(null);
  const [auditor, setAuditor] = useState<{ amount: string | null; ok: boolean; vault: string; rebuilt: string } | null>(null);
  const loaded = s.done("views");
  const load = () =>
    run("Load the three views", async () => {
      const bob = s.personas.Bob!.account!;
      const evs = (await s.client!.eventsFor(bob)).flatMap((x) => x.events).filter((e): e is Transferred => e.type === "Transferred" && e.recipient === bob);
      const last = evs[evs.length - 1] ?? null;
      setEv(last);
      const pending = await s.client!.pendingNotes(bob);
      const mine = pending.notes.find((n) => last && toHex(n.cm) === toHex(last.cm));
      setRecipient(mine?.opening ? mine.opening.v.toString() : pending.notes.length === 0 ? "already applied (see scene 6)" : "cannot open");
      const q = `mint=${s.mintConfig}&program=${s.service!.programId}`;
      const tr = (await (await fetch(`${s.cfg.serviceUrl}/transfers?${q}`)).json()) as { transfers: { cm?: string; amount: string | null; signature: string }[] };
      const rec = (await (await fetch(`${s.cfg.serviceUrl}/reconcile?${q}`)).json()) as { ok: boolean; vault: string; rebuiltTotal: string };
      const lastT = tr.transfers[tr.transfers.length - 1];
      setAuditor({ amount: lastT?.amount ?? null, ok: rec.ok, vault: rec.vault, rebuilt: rec.rebuiltTotal });
      s.mark("views");
    });
  return (
    <div className="space-y-4">
      <ActionRow n={1} state={loaded && ev ? "done" : "next"} title="Load the three views of the last transfer" description="The same transfer as seen by the public chain, by the recipient and by the auditor.">
        <Button testid="views" variant={loaded && ev ? "secondary" : "primary"} disabled={!s.personas.Bob?.account || !!busy} onClick={load}>
          {loaded && ev ? "Reload views" : "Load views of the last transfer"}
        </Button>
      </ActionRow>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Public chain" aside={<Label kind="real" />}>
          {ev ? (
            <dl className="space-y-3 text-xs">
              {(
                [
                  ["C_old", ev.cOld],
                  ["C_new", ev.cNew],
                  ["note cm", ev.cm],
                  ["auditor ct", ev.ctAud],
                  ["payload", ev.payload],
                ] as const
              ).map(([k, v]) => (
                <div key={k}>
                  <dt className="mb-0.5 text-subtle">{k}</dt>
                  <dd className="max-h-24 overflow-hidden">
                    <Scramble text={toHex(v)} className="text-muted" />
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-muted">Hashes and ciphertexts only.</p>
          )}
        </Card>
        <Card title="Recipient (Bob)" aside={<Label kind="real" />}>
          <p className="text-xs leading-relaxed text-muted">Decapsulates the channel with his ML-KEM-768 + X25519 key, ratchets to the note key, opens the AES-256-GCM payload and checks it against cm.</p>
          <div className="mt-4 font-mono text-3xl text-fg" data-testid="view-recipient">
            {recipient ?? "-"}
          </div>
        </Card>
        <Card title="Auditor" aside={<Label kind="real" />}>
          <p className="text-xs leading-relaxed text-muted">Opens Alice&apos;s auditor channel (k_a, checked against A) and decrypts the ciphertext the proof binds. Key: 2-of-3 demo key shares.</p>
          <div className="mt-4 font-mono text-3xl text-fg" data-testid="view-auditor">
            {auditor?.amount ?? "-"}
          </div>
          {auditor && (
            <div className={`mt-3 rounded-md px-2.5 py-1.5 text-sm ${auditor.ok ? "bg-ok/10 text-ok" : "bg-bad/10 text-bad"}`}>
              {auditor.ok ? "✓" : "✗"} supply check: vault {fmt(Number(auditor.vault))} = rebuilt {fmt(Number(auditor.rebuilt))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 6 Apply

export function Apply({ s, run, busy }: SceneProps) {
  const [bal, setBal] = useState<{ before: string; after: string; credited: string } | null>(null);
  const [res, setRes] = useState<{ signature: string; txCount: number; computeUnits: number; proofBytes: number; proveMs: number; txBytes: number } | null>(null);
  const applied = s.done("applyBob");
  return (
    <ActionRow
      n={1}
      state={applied ? "done" : "next"}
      title={
        <span className="flex flex-wrap items-center gap-2">
          Bob folds his pending notes <Label kind="real" />
        </span>
      }
      description="Bob proves that his pending notes open to amounts that add up to his new balance."
    >
      <Button
        testid="apply-bob"
        variant={applied ? "secondary" : "primary"}
        disabled={!s.personas.Bob?.account || !!busy}
        onClick={() =>
          run("Bob applies (proving)", async () => {
            const bob = s.personas.Bob!.account!;
            const before = await s.client!.getBalance({ account: bob });
            const r = await s.client!.applyPending({ account: bob });
            const after = await s.client!.getBalance({ account: bob });
            s.record(`Bob: ApplyPendingBalance (${r.txCount} txs)`, r.signature, r.computeUnits);
            setBal({ before: before.balance.toString(), after: after.balance.toString(), credited: r.credited.toString() });
            setRes(r);
            s.mark("applyBob");
          })
        }
      >
        {applied ? "Apply again" : "Apply pending balance"}
      </Button>
      {bal && (
        <div className="mt-5 flex flex-wrap items-center gap-4 font-mono text-2xl" data-testid="bob-balance">
          {fmt(Number(bal.before))} <span className="text-subtle">→</span> <span className="text-ok">{fmt(Number(bal.after))}</span>
          <span className="text-sm text-muted">(+{fmt(Number(bal.credited))})</span>
        </div>
      )}
      {res && <Result r={res} s={s} />}
    </ActionRow>
  );
}

// ------------------------------------------------------------------ 7 Attack lab

const ATTACK_TEXT: Record<AttackName, { title: string; what: string }> = {
  tamperedProof: { title: "Tampered proof", what: "Flip one byte of a valid proof; reuse the attestation of the honest proof." },
  replay: { title: "Replay", what: "Send a 1-unit transfer, then send the identical instruction again." },
  redirect: { title: "Redirect", what: "A proof made for Bob, submitted with Carol's account." },
  drain: { title: "Drain beyond deposits", what: "Withdraw more than deposits minus withdrawals." },
  tooFast: { title: "Withdraw too fast", what: "A valid proof for more than this hour's 5% share of the pool." },
};

export function AttackLab({ s, run, busy }: SceneProps) {
  const [results, setResults] = useState<Partial<Record<AttackName, AttackResult>>>({});
  const ready = !!s.personas.Carol?.account && !!s.personas.Alice?.account;
  const next = ATTACKS.find((a) => !s.done(`attack:${a}`));
  return (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed text-muted">
        Each button sends a real attack. The rejected transaction lands on-chain as a failed transaction, with the program&apos;s error. Run them in any order.
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {ATTACKS.map((a, i) => {
          const r = results[a];
          const ran = s.done(`attack:${a}`);
          const isNext = a === next;
          return (
            <section key={a} className={`flex flex-col rounded-xl border p-5 ${isNext ? "border-accent/40 bg-accent/[0.04]" : "border-white/[0.08] bg-surface"}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2.5 text-[15px] font-semibold">
                  <span className="font-mono text-xs text-subtle">0{i + 1}</span>
                  {ATTACK_TEXT[a].title}
                </h3>
                <span className="flex items-center gap-2">
                  {isNext && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-semibold text-accent">Next</span>}
                  <Label kind="real" />
                </span>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-muted">{ATTACK_TEXT[a].what}</p>
              <p className="mt-2 text-xs text-subtle">
                Must fail with <Mono className="text-fg">{ATTACK_EXPECTED[a]}</Mono>
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button
                  testid={`attack-${a}`}
                  variant={isNext ? "danger" : ran ? "secondary" : "danger"}
                  disabled={!ready || !!busy}
                  onClick={() =>
                    run(`Attack: ${ATTACK_TEXT[a].title}`, async () => {
                      const alice = await s.handle("Alice");
                      if (a !== "tamperedProof" && a !== "drain") await s.client!.ensureChannel(alice!, s.personas.Alice!.owner, s.personas.Bob!.account!);
                      const res = await (await import("@pqcb/sdk")).runAttack(
                        { client: s.client!, alice: alice!, bob: s.personas.Bob!.account!, carol: s.personas.Carol!.account!, destination: s.personas.Alice!.token! },
                        a,
                      );
                      if (res.rejectedSignature) s.record(`Attack ${a}: rejected with ${res.got}`, res.rejectedSignature);
                      setResults((x) => ({ ...x, [a]: res }));
                      s.mark(`attack:${a}`);
                    })
                  }
                >
                  {ran ? "Launch again" : "Launch attack"}
                </Button>
                {ran && !r && <span className="text-xs text-ok">✓ sent earlier in this session</span>}
              </div>
              {r && (
                <div className={`mt-4 rounded-md px-3 py-2 text-sm ${r.rejected ? "bg-ok/10 text-ok" : "bg-bad/10 text-bad"}`} data-testid={`attack-result-${a}`}>
                  {r.rejected ? "✓ rejected" : "✗ not rejected"}: {r.got}
                  {r.rejectedSignature && (
                    <div className="mt-1">
                      <TxLink s={s} sig={r.rejectedSignature} label="failed transaction" />
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 8 The bill

export function Bill({ s, run, busy }: SceneProps) {
  const rows = useMemo(() => {
    const k = ["transfer", "apply", "withdraw"] as const;
    return k.map((name) => ({ name, i: INS[name], b: BASELINE?.[name] }));
  }, []);
  const [returned, setReturned] = useState<string | null>(null);
  const th = "px-3 py-2.5 font-medium";
  return (
    <div className="space-y-4">
      {BUILD_CLUSTER === "devnet" && s.payer && (
        <Card title="Finished? Return the devnet SOL">
          <p className="text-sm leading-relaxed text-muted">
            Sends what is left on your burner back to the demo faucet, so the next visitor can be funded. You can still read every scene afterwards.
            {!s.done("attack:tooFast") && " Real steps you have not run yet will need a new burner."}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button testid="return-sol" variant="secondary" disabled={!!busy} onClick={() => run("Return leftover SOL to the faucet", async () => setReturned(String(await s.returnLeftover())))}>
              Return leftover SOL
            </Button>
            {returned !== null && (
              <span className="text-xs text-ok" data-testid="returned">
                returned {fmt(Number(returned))} lamports
              </span>
            )}
          </div>
        </Card>
      )}
      <Card title="Per instruction, measured" aside={<Label kind="real" />}>
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="text-xs text-subtle">
              <tr className="border-b border-white/[0.08]">
                <th className={th}>Instruction</th>
                <th className={th}>Proof bytes</th>
                <th className={th}>Txs (1,232 B legacy)</th>
                <th className={th}>Bytes on the wire</th>
                <th className={th}>CU (final ix)</th>
                <th className={th}>Prove native</th>
                <th className={th}>Prove browser</th>
                <th className={th}>Txs v1 4 KB, devnet (measured)</th>
                <th className={th}>
                  <span className="flex flex-col items-start gap-1">
                    Txs at 4 KB <Label kind="projection" />
                  </span>
                </th>
                <th className={th}>
                  <span className="flex flex-col items-start gap-1">
                    Txs at 8 KB <Label kind="projection" />
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="whitespace-nowrap font-mono text-[13px]">
              {rows.map(({ name, i }) => (
                <tr key={name} className="border-b border-white/[0.06] last:border-0">
                  <td className="px-3 py-2.5 font-sans font-medium">{name}</td>
                  <td className="px-3">{fmt(i.proof_bytes)}</td>
                  <td className="px-3">{fmt(i.tx_count)}</td>
                  <td className="px-3">{fmt(i.total_tx_bytes)}</td>
                  <td className="px-3">{fmt(i.verify_cu)}</td>
                  <td className="px-3">{fmt(i.prove_ms_native)} ms</td>
                  <td className="px-3">{fmt(i.prove_ms_wasm)} ms</td>
                  <td className="px-3">{fmt(INS_DEVNET_V1?.[name]?.tx_count)}</td>
                  <td className="px-3 text-muted">{i.proof_bytes ? fmt(projectTxCount(i.proof_bytes, 4096)) : "-"}</td>
                  <td className="px-3 text-muted">{i.proof_bytes ? fmt(projectTxCount(i.proof_bytes, 8192)) : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-4 text-xs leading-relaxed text-subtle">
          Source: bench/results.json (generated {META.generatedAt}, commit {META.commit}; e2e {E2E?.generated_at ?? "-"}). CU covers the attestation check, not an on-chain Plonky3 verifier
          (Verification: off-chain attestation, demo only). The first columns are the localnet run (legacy transactions); the devnet column is the v1 run on Solana devnet (
          {fmt(TX_SIZE.v1)}-byte transactions, bench/results.json instructions_devnet_v1). Projections divide the measured proof bytes by the payload of a 4,096-byte (v1) or 8,192-byte
          (SIMD-0742 draft) transaction.
        </p>
      </Card>
      <Card title={`Token-2022 Confidential Transfers, measured on ${BASELINE?.cluster ?? "localnet"}`} aside={<Label kind="real" />}>
        {BASELINE ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-subtle">
                <tr className="border-b border-white/[0.08]">
                  <th className={th}>Step</th>
                  <th className={th}>Txs</th>
                  <th className={th}>Bytes</th>
                  <th className={th}>CU (all txs)</th>
                </tr>
              </thead>
              <tbody className="font-mono text-[13px]">
                {["configure", "deposit", "apply", "transfer", "withdraw"].map((k) => {
                  const b = BASELINE?.[k];
                  return (
                    <tr key={k} className="border-b border-white/[0.06] last:border-0">
                      <td className="px-3 py-2.5 font-sans font-medium">{k}</td>
                      {b?.error ? (
                        <td colSpan={3} className="px-3 py-2.5 font-sans text-xs text-warn">
                          not measured: {dash(b.error.slice(0, 120))}…
                        </td>
                      ) : (
                        <>
                          <td className="px-3">{fmt(b?.tx_count)}</td>
                          <td className="px-3">{fmt(b?.total_tx_bytes)}</td>
                          <td className="px-3">{fmt(b?.cu)}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm">Not measured yet (run node bench/token2022-baseline.mjs).</p>
        )}
        <p className="mt-3 text-xs leading-relaxed text-subtle">{dash(BASELINE?.source)}</p>
        {BASELINE_DEVNET && (
          <p className="mt-2 text-xs leading-relaxed text-subtle" data-testid="t22-devnet">
            Re-run on Solana devnet ({BASELINE_DEVNET.measured_at?.slice(0, 10)}):{" "}
            {BASELINE_DEVNET.configure?.error
              ? `not measured; configure failed: ${dash((BASELINE_DEVNET.configure.program_logs ?? []).join("; ") || BASELINE_DEVNET.configure.error.slice(0, 120))}`
              : `configure ${fmt(BASELINE_DEVNET.configure?.tx_count)} txs`}
            . {dash(BASELINE_DEVNET.source)}
          </p>
        )}
        <p className="mt-4 border-t border-white/[0.08] pt-4 text-sm leading-relaxed text-muted">
          <span className="font-semibold text-fg">Summary.</span> Today&apos;s design uses far fewer bytes. Post-Quantum Confidential Balances use larger proofs, and in return keep privacy and
          soundness after Q-day.
        </p>
      </Card>
    </div>
  );
}

export const SCENES: { id: number; title: string; kind: "real" | "simulation" | "explained"; blurb: string; C: (p: SceneProps) => ReactNode }[] = [
  { id: 0, title: "Connect", kind: "real", blurb: "Create a funded burner wallet, a test mint and a pool.", C: Connect },
  { id: 1, title: "Today's design", kind: "explained", blurb: "What a Token-2022 confidential account stores, and which parts rest on discrete logs.", C: TodaysDesign },
  { id: 2, title: "Q-day replay", kind: "simulation", blurb: "Move time to the day a large quantum computer exists.", C: QDay },
  { id: 3, title: "Set up", kind: "real", blurb: "Configure three accounts, back up a seed, deposit and apply.", C: SetUp },
  { id: 4, title: "Private transfer", kind: "real", blurb: "Prove a transfer in this browser and send it in chunks.", C: Transfer },
  { id: 5, title: "Three views", kind: "real", blurb: "The same transfer as seen by the chain, the recipient and the auditor.", C: ThreeViews },
  { id: 6, title: "Apply", kind: "real", blurb: "The recipient folds pending notes into his balance.", C: Apply },
  { id: 7, title: "Attack lab", kind: "real", blurb: "Five real attacks that the program must reject.", C: AttackLab },
  { id: 8, title: "The bill", kind: "real", blurb: "Bytes, transactions, compute units and prove time, next to Token-2022.", C: Bill },
];
