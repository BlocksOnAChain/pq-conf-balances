"use client";
/* The eight scenes of /demo (plus Connect). Real scenes send transactions to the build's cluster
   (Solana devnet or localnet) and link to an explorer; simulated parts are labelled on screen. */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Signature } from "@solana/kit";
import { ATTACKS, ATTACK_EXPECTED, toHex, encryptSeed, type AttackName, type AttackResult, type PqcbEvent } from "@pqcb/sdk";
import { Button, Card, Label, Mono, Scramble, Stat, short } from "@/components/ui";
import { explorerAddress, explorerTx, type DemoSession } from "@/lib/demo/session";
import { BASELINE, BASELINE_DEVNET, E2E, INS, INS_DEVNET_V1, META, T22, TX_SIZE, fmt, projectTxCount } from "@/lib/results";
import { BUILD_CLUSTER, BUILD_TX_VERSION, CLUSTER_LABEL } from "@/lib/cluster";

export interface SceneProps {
  s: DemoSession;
  run: (label: string, fn: () => Promise<void>) => Promise<void>;
  busy: string | null;
}

function TxLink({ s, sig, label }: { s: DemoSession; sig: string; label?: string }) {
  return (
    <a className="font-mono text-[12px] text-teal-300 underline decoration-dotted hover:text-teal-200" href={explorerTx(sig, s.cfg.rpcUrl)} target="_blank" rel="noreferrer">
      {label ?? short(sig, 8)} ↗
    </a>
  );
}

function Result({ r, s }: { r: { signature: string; txCount: number; computeUnits: number; proofBytes?: number; proveMs?: number; txBytes?: number }; s: DemoSession }) {
  return (
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
      {r.proofBytes ? <Stat label="Proof" value={`${fmt(r.proofBytes)} B`} /> : null}
      <Stat label="Transactions" value={fmt(r.txCount)} sub={r.txBytes ? `${fmt(r.txBytes)} bytes on the wire` : undefined} />
      <Stat label="Compute units" value={fmt(r.computeUnits)} sub="final instruction, from tx metadata" />
      {r.proveMs ? <Stat label="Prove time" value={`${fmt(r.proveMs)} ms`} sub="this browser, Web Worker" /> : null}
      <div className="col-span-2 sm:col-span-4 text-sm">
        Final transaction: <TxLink s={s} sig={r.signature} label={r.signature} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 0 Connect

export function Connect({ s, run, busy }: SceneProps) {
  const [cfg, setCfg] = useState(s.cfg);
  return (
    <div className="space-y-4">
      {BUILD_CLUSTER === "devnet" ? (
        <Card title="Cluster and services">
          <p className="text-sm text-white/80">
            This build runs on <b>Solana devnet</b> (checked by genesis hash; mainnet is refused). The auditor, attestor and faucet run as serverless functions on this site at{" "}
            <Mono>/api</Mono>. Transactions use the {BUILD_TX_VERSION === 1 ? `v1 ${fmt(TX_SIZE.v1)}-byte` : `legacy ${fmt(TX_SIZE.legacy)}-byte`} format.
          </p>
          {s.service?.faucet && (
            <p className="mt-2 text-xs text-white/70" data-testid="faucet-terms">
              Faucet: {Number(s.service.faucet.lamports) / 1e9} devnet SOL per burner; at most {s.service.faucet.perIpPerDay} burners per IP address per 24 hours and{" "}
              {s.service.faucet.globalPerHour} per hour for all visitors. Devnet SOL has no value.
            </p>
          )}
        </Card>
      ) : (
      <Card title="Cluster and services">
        <div className="grid gap-3 sm:grid-cols-3">
          {(["rpcUrl", "wsUrl", "serviceUrl"] as const).map((k) => (
            <label key={k} className="text-xs text-white/80">
              {k === "serviceUrl" ? "Auditor + attestor service" : k === "rpcUrl" ? "RPC (localnet)" : "WebSocket"}
              <input className="mt-1 w-full rounded bg-black/40 px-2 py-1 font-mono text-[12px]" value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })} />
            </label>
          ))}
        </div>
        <p className="mt-3 text-xs text-white/70">
          Start them with <Mono>pnpm validator</Mono> and <Mono>pnpm auditor</Mono> (after <Mono>pnpm pqcb demo e2e</Mono> once, which writes the service keys). This build refuses
          non-local RPC URLs.
        </p>
        <div className="mt-3">
          <Button variant="ghost" onClick={() => s.setConfig(cfg)}>
            Save
          </Button>
        </div>
      </Card>
      )}
      <Card title={<span className="flex items-center gap-2">Wallet <Label kind="fallback" /></span>}>
        <p className="text-sm text-white/80">
          {BUILD_CLUSTER === "devnet"
            ? "Every proof is uploaded in many transactions, each needing a wallet signature, so the demo uses a "
            : "Wallet Standard wallets would need v1 (4,096-byte) transaction support, which this localnet does not have, so the demo uses a "}
          <b>funded burner keypair</b> kept in this browser{BUILD_CLUSTER === "devnet" ? ", funded by the demo faucet" : ""}. It pays fees and buffer rent; Alice, Bob and Carol are
          separate local keypairs.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button testid="connect" disabled={!!busy} onClick={() => run(BUILD_CLUSTER === "devnet" ? "Create burner and fund it from the faucet" : "Create burner and airdrop", () => s.connect())}>
            {BUILD_CLUSTER === "devnet" ? (s.payer ? "New burner + faucet" : "Create burner + faucet") : s.payer ? "New burner + airdrop" : "Create burner + airdrop"}
          </Button>
          <Button testid="pool" variant="ghost" disabled={!!busy || !s.payer} onClick={() => run("Create test mint and pool", () => s.createPool())}>
            Create test mint + pool
          </Button>
        </div>
        {s.payer && (
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-white/70">Payer</dt>
            <dd>
              <a className="font-mono text-[12px] text-teal-300 underline" href={explorerAddress(s.payer.address, s.cfg.rpcUrl)} target="_blank" rel="noreferrer">
                {s.payer.address} ↗
              </a>
            </dd>
            <dt className="text-white/70">Program</dt>
            <dd>
              <Mono>{s.service?.programId ?? "—"}</Mono>
            </dd>
            <dt className="text-white/70">Test mint</dt>
            <dd>
              <Mono>{s.mint ?? "—"}</Mono>
            </dd>
            <dt className="text-white/70">Pool (MintConfig)</dt>
            <dd>
              <Mono>{s.mintConfig ?? "—"}</Mono>
            </dd>
          </dl>
        )}
      </Card>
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
      <Card title={<span className="flex items-center gap-2">A Token-2022 confidential account on {T22.cluster ?? "localnet"} <Label kind="explained" /></span>}>
        <p className="mb-3 text-xs text-white/70">
          Read with <Mono>getAccountInfo(…, jsonParsed)</Mono> after <Mono>spl-token configure-confidential-transfer-account</Mono> (bench/token2022-baseline.mjs). Account{" "}
          <Mono>{T22.account}</Mono>.
        </p>
        <div className="space-y-3">
          {T22_FIELDS.map((f) => (
            <div key={f.key} className="rounded-lg border border-white/10 p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">{f.key}</span>
                <span className="text-[11px] text-rose-200">{f.dl ? "rests on discrete logs" : ""}</span>
              </div>
              <Mono className="mt-1 block">{String(st[f.key] ?? "—")}</Mono>
              <p className="mt-1 text-xs text-white/75">{f.what}</p>
            </div>
          ))}
        </div>
      </Card>
      <p className="text-xs text-white/70">
        Ciphertexts written today stay on the ledger forever. A future quantum computer that solves discrete logs reads every amount ever sent this way; nothing can be re-encrypted after the
        fact.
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
      <Card title={<span className="flex items-center gap-2">Harvest now, decrypt later <Label kind="simulation" /></span>}>
        <p className="text-sm text-white/80">
          This is a visualisation, not a real attack. The &ldquo;today&rdquo; ciphertext opens because the demo knows its secret amount; a real quantum attacker would get the same result by
          solving the discrete log.
        </p>
        <label className="mt-4 block text-sm">
          Time → <span className="font-mono">{qday ? "Q-day: a large quantum computer exists" : `today + ${Math.round(year / 10)} years`}</span>
          <input aria-label="time slider" type="range" min={0} max={100} value={year} onChange={(e) => setYear(Number(e.target.value))} className="mt-2 w-full accent-violet-500" />
        </label>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className={`rounded-xl border p-4 ${qday ? "border-rose-400/60 bg-rose-500/10" : "border-white/10"}`}>
            <div className="text-xs uppercase tracking-wider text-white/70">Today&apos;s design (ElGamal)</div>
            <Mono className="mt-2 block">{String(T22.parsed?.info.extensions.find((e) => e.extension === "confidentialTransferAccount")?.state?.elgamalPubkey ?? "")}</Mono>
            <div className="mt-3 text-2xl font-mono">{qday ? `${fmt(amount)} tokens` : "••••••"}</div>
            <div className="text-xs text-white/70">{qday ? "discrete log solved → amount readable" : "hidden while discrete logs are hard"}</div>
          </div>
          <div className="rounded-xl border border-emerald-400/40 p-4">
            <div className="text-xs uppercase tracking-wider text-white/70">PQCB (Poseidon2 commitment{cm ? ", from your transfer" : ""})</div>
            <Mono className="mt-2 block">{cm ?? "run scene 4 to see your own note commitment"}</Mono>
            <div className="mt-3 text-2xl font-mono">••••••</div>
            <div className="text-xs text-white/70">hash commitment with 256-bit randomness; no discrete log to solve</div>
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
    });
  return (
    <div className="space-y-4">
      <Card title={<span className="flex items-center gap-2">1 · Configure accounts <Label kind="real" /></span>}>
        <p className="text-sm text-white/80">
          Each account gets a fresh 32-byte seed. Spend key, ML-KEM-768 + X25519 viewing keys and the auditor key all derive from it with HKDF — none from an Ed25519 signature. On-chain:
          K = H(sk), the viewing-key hash, the auditor commitment A = H(k_a).
        </p>
        <div className="mt-3">
          <Button testid="configure" disabled={!ready || !!busy} onClick={configure}>
            Configure accounts
          </Button>
        </div>
        {words24 && (
          <div className="mt-4 rounded-lg border border-white/10 p-3">
            <div className="text-xs text-white/70">Alice&apos;s seed backup (24 words; {CLUSTER_LABEL} throwaway)</div>
            <ol className="mt-2 grid grid-cols-3 gap-1 font-mono text-[12px] sm:grid-cols-6" data-testid="words">
              {words24.split(" ").map((w, i) => (
                <li key={i}>
                  <span className="text-white/50">{i + 1}.</span> {w}
                </li>
              ))}
            </ol>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <input type="password" placeholder="passphrase" className="rounded bg-black/40 px-2 py-1" value={pass} onChange={(e) => setPass(e.target.value)} aria-label="passphrase" />
              <Button
                variant="ghost"
                disabled={!pass}
                onClick={async () => {
                  const a = await s.handle("Alice");
                  localStorage.setItem("pqcb-demo:alice-seed-encrypted", await encryptSeed(a!.seed, pass));
                  setSaved(true);
                }}
              >
                Encrypt seed in this browser
              </Button>
              {saved && <span className="text-xs text-emerald-300">saved (PBKDF2-SHA256 600k + AES-256-GCM)</span>}
            </div>
          </div>
        )}
      </Card>
      <Card title={<span className="flex items-center gap-2">2 · Deposit and apply <Label kind="real" /></span>}>
        <p className="text-sm text-white/80">The deposit amount is public (it moves real tokens into the vault). Apply folds it into Alice&apos;s hidden balance with a proof built here.</p>
        <div className="mt-3 flex gap-3">
          <Button
            testid="deposit"
            disabled={!s.personas.Alice?.account || !!busy}
            onClick={() =>
              run("Deposit 1,000,000", async () => {
                const a = s.personas.Alice!;
                const r = await s.client!.deposit({ account: a.account!, owner: a.owner, amount: 1_000_000n, source: a.token });
                s.record("Alice: Deposit 1,000,000", r.signature, r.computeUnits);
                setLast(r);
              })
            }
          >
            Deposit 1,000,000
          </Button>
          <Button
            testid="apply-alice"
            variant="ghost"
            disabled={!s.personas.Alice?.account || !!busy}
            onClick={() =>
              run("Apply (proving in Web Worker)", async () => {
                const r = await s.client!.applyPending({ account: s.personas.Alice!.account! });
                s.record(`Alice: ApplyPendingBalance (${r.txCount} txs)`, r.signature, r.computeUnits);
                setLast(r);
              })
            }
          >
            Apply pending balance
          </Button>
        </div>
        {last && <Result r={last} s={s} />}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ 4 Private transfer

export function Transfer({ s, run, busy }: SceneProps) {
  const [amount, setAmount] = useState("250000");
  const [stage, setStage] = useState<string>("");
  const [chunks, setChunks] = useState<{ done: number; total: number; sigs: string[] }>({ done: 0, total: 0, sigs: [] });
  const [res, setRes] = useState<{ signature: string; txCount: number; computeUnits: number; proofBytes: number; proveMs: number; txBytes: number } | null>(null);
  const [t0, setT0] = useState(0);
  const [now, setNow] = useState(0);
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
    });
  const pct = chunks.total ? Math.round((100 * chunks.done) / chunks.total) : 0;
  return (
    <Card title={<span className="flex items-center gap-2">Alice → Bob, amount hidden <Label kind="real" /></span>}>
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm">
          Amount <input aria-label="amount" className="ml-2 w-32 rounded bg-black/40 px-2 py-1 font-mono" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
        </label>
        <Button testid="transfer" disabled={!s.personas.Bob?.account || !!busy} onClick={go}>
          Prove and send
        </Button>
      </div>
      <ol className="mt-4 grid gap-2 sm:grid-cols-4 text-sm">
        {[
          ["prove", "Prove in Web Worker"],
          ["attest", "Attest (off-chain, demo only)"],
          ["upload", "Upload proof in chunks"],
          ["submit", "Transfer instruction"],
        ].map(([k, t]) => (
          <li key={k} className={`rounded-lg border p-2 ${stage === k ? "border-violet-400 bg-violet-500/10" : "border-white/10"}`}>
            {t}
            {k === "prove" && stage === "prove" && <div className="font-mono text-xs">{fmt((now - t0) / 1000, 1)} s</div>}
            {k === "upload" && chunks.total > 0 && <div className="font-mono text-xs">{chunks.done}/{chunks.total}</div>}
          </li>
        ))}
      </ol>
      {chunks.total > 0 && (
        <div className="mt-3">
          <div className="h-2 overflow-hidden rounded bg-white/10" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-gradient-to-r from-violet-500 to-teal-400" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-2 max-h-28 overflow-auto text-xs">
            {chunks.sigs.map((sig) => (
              <div key={sig}>
                <TxLink s={s} sig={sig} />
              </div>
            ))}
          </div>
        </div>
      )}
      {res && <Result r={res} s={s} />}
      <p className="mt-3 text-xs text-white/70">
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
  );
}

// ------------------------------------------------------------------ 5 Three views

type Transferred = Extract<PqcbEvent, { type: "Transferred" }>;

export function ThreeViews({ s, run, busy }: SceneProps) {
  const [ev, setEv] = useState<Transferred | null>(null);
  const [recipient, setRecipient] = useState<string | null>(null);
  const [auditor, setAuditor] = useState<{ amount: string | null; ok: boolean; vault: string; rebuilt: string } | null>(null);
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
    });
  return (
    <div className="space-y-4">
      <Button testid="views" disabled={!s.personas.Bob?.account || !!busy} onClick={load}>
        Load views of the last transfer
      </Button>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={<span className="flex items-center gap-2">Public chain <Label kind="real" /></span>}>
          {ev ? (
            <dl className="space-y-2 text-xs">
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
                  <dt className="text-white/70">{k}</dt>
                  <dd>
                    <Scramble text={toHex(v)} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-white/70">Hashes and ciphertexts only.</p>
          )}
        </Card>
        <Card title={<span className="flex items-center gap-2">Recipient (Bob) <Label kind="real" /></span>}>
          <p className="text-xs text-white/70">Decapsulates the channel with his ML-KEM-768 + X25519 key, ratchets to the note key, opens the AES-256-GCM payload and checks it against cm.</p>
          <div className="mt-3 font-mono text-2xl" data-testid="view-recipient">
            {recipient ?? "—"}
          </div>
        </Card>
        <Card title={<span className="flex items-center gap-2">Auditor <Label kind="real" /></span>}>
          <p className="text-xs text-white/70">Opens Alice&apos;s auditor channel (k_a, checked against A) and decrypts the ciphertext the proof binds. Key: 2-of-3 demo key shares.</p>
          <div className="mt-3 font-mono text-2xl" data-testid="view-auditor">
            {auditor?.amount ?? "—"}
          </div>
          {auditor && (
            <div className={`mt-2 text-sm ${auditor.ok ? "text-emerald-300" : "text-rose-300"}`}>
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
  return (
    <Card title={<span className="flex items-center gap-2">Bob folds his pending notes <Label kind="real" /></span>}>
      <Button
        testid="apply-bob"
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
          })
        }
      >
        Apply pending balance
      </Button>
      {bal && (
        <div className="mt-4 flex items-center gap-4 font-mono text-xl" data-testid="bob-balance">
          {fmt(Number(bal.before))} <span className="text-white/50">→</span> <span className="text-emerald-300">{fmt(Number(bal.after))}</span>
          <span className="text-sm text-white/70">(+{fmt(Number(bal.credited))})</span>
        </div>
      )}
      {res && <Result r={res} s={s} />}
    </Card>
  );
}

// ------------------------------------------------------------------ 7 Attack lab

const ATTACK_TEXT: Record<AttackName, { title: string; what: string }> = {
  tamperedProof: { title: "Tampered proof", what: "Flip one byte of a valid proof; reuse the attestation of the honest proof." },
  replay: { title: "Replay", what: "Send a 1-unit transfer, then send the identical instruction again." },
  redirect: { title: "Redirect", what: "A proof made for Bob, submitted with Carol's account." },
  drain: { title: "Drain beyond deposits", what: "Withdraw more than deposits − withdrawals." },
  tooFast: { title: "Withdraw too fast", what: "A valid proof for more than this hour's 5% share of the pool." },
};

export function AttackLab({ s, run, busy }: SceneProps) {
  const [results, setResults] = useState<Partial<Record<AttackName, AttackResult>>>({});
  const ready = !!s.personas.Carol?.account && !!s.personas.Alice?.account;
  return (
    <div className="space-y-3">
      <p className="text-sm text-white/80">Each button sends a real attack. The rejected transaction lands on-chain as a failed transaction, with the program&apos;s error.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {ATTACKS.map((a) => {
          const r = results[a];
          return (
            <Card key={a} title={<span className="flex items-center gap-2">{ATTACK_TEXT[a].title} <Label kind="real" /></span>}>
              <p className="text-xs text-white/75">{ATTACK_TEXT[a].what}</p>
              <p className="mt-1 text-xs">
                Must fail with <Mono>{ATTACK_EXPECTED[a]}</Mono>
              </p>
              <div className="mt-3">
                <Button
                  testid={`attack-${a}`}
                  variant="danger"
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
                    })
                  }
                >
                  Launch
                </Button>
              </div>
              {r && (
                <div className={`mt-3 text-sm ${r.rejected ? "text-emerald-300" : "text-rose-300"}`} data-testid={`attack-result-${a}`}>
                  {r.rejected ? "✓ rejected" : "✗ not rejected"}: {r.got}
                  {r.rejectedSignature && (
                    <div>
                      <TxLink s={s} sig={r.rejectedSignature} label="failed transaction" />
                    </div>
                  )}
                </div>
              )}
            </Card>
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
  return (
    <div className="space-y-4">
      {BUILD_CLUSTER === "devnet" && s.payer && (
        <Card title="Done? Give the devnet SOL back">
          <p className="text-sm text-white/80">Sends what is left on your burner back to the demo faucet, so the next visitor can be funded. You can still read every scene afterwards.</p>
          <div className="mt-3 flex items-center gap-3">
            <Button testid="return-sol" variant="ghost" disabled={!!busy} onClick={() => run("Return leftover SOL to the faucet", async () => setReturned(String(await s.returnLeftover())))}>
              Return leftover SOL
            </Button>
            {returned !== null && <span className="text-xs text-white/75" data-testid="returned">returned {fmt(Number(returned))} lamports</span>}
          </div>
        </Card>
      )}
      <Card title={<span className="flex items-center gap-2">Per instruction, measured <Label kind="real" /></span>}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="text-xs text-white/70">
              <tr>
                <th className="py-2">Instruction</th>
                <th>Proof bytes</th>
                <th>Txs (1,232 B legacy)</th>
                <th>Bytes on the wire</th>
                <th>CU (final ix)</th>
                <th>Prove native</th>
                <th>Prove browser</th>
                <th>Txs v1 4 KB, devnet (measured)</th>
                <th>
                  Txs at 4 KB <Label kind="projection" />
                </th>
                <th>
                  Txs at 8 KB <Label kind="projection" />
                </th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {rows.map(({ name, i }) => (
                <tr key={name} className="border-t border-white/10">
                  <td className="py-2 font-sans">{name}</td>
                  <td>{fmt(i.proof_bytes)}</td>
                  <td>{fmt(i.tx_count)}</td>
                  <td>{fmt(i.total_tx_bytes)}</td>
                  <td>{fmt(i.verify_cu)}</td>
                  <td>{fmt(i.prove_ms_native)} ms</td>
                  <td>{fmt(i.prove_ms_wasm)} ms</td>
                  <td>{fmt(INS_DEVNET_V1?.[name]?.tx_count)}</td>
                  <td>{i.proof_bytes ? fmt(projectTxCount(i.proof_bytes, 4096)) : "—"}</td>
                  <td>{i.proof_bytes ? fmt(projectTxCount(i.proof_bytes, 8192)) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-white/70">
          Source: bench/results.json (generated {META.generatedAt}, commit {META.commit}; e2e {E2E?.generated_at ?? "—"}). CU covers the attestation check, not an on-chain Plonky3 verifier
          (Verification: off-chain attestation, demo only). The first columns are the localnet run (legacy transactions); the devnet column is the v1 run on Solana devnet
          ({fmt(TX_SIZE.v1)}-byte transactions, bench/results.json instructions_devnet_v1). Projections divide the measured proof bytes by the payload of a 4,096-byte (v1) or 8,192-byte (SIMD-0742 draft) transaction.
        </p>
      </Card>
      <Card title={<span className="flex items-center gap-2">Token-2022 Confidential Transfers, measured on {BASELINE?.cluster ?? "localnet"} <Label kind="real" /></span>}>
        {BASELINE ? (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-white/70">
              <tr>
                <th className="py-2">Step</th>
                <th>Txs</th>
                <th>Bytes</th>
                <th>CU (all txs)</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {["configure", "deposit", "apply", "transfer", "withdraw"].map((k) => {
                const b = BASELINE?.[k];
                return (
                  <tr key={k} className="border-t border-white/10">
                    <td className="py-2 font-sans">{k}</td>
                    {b?.error ? (
                      <td colSpan={3} className="font-sans text-xs text-amber-200">
                        not measured: {b.error.slice(0, 120)}…
                      </td>
                    ) : (
                      <>
                        <td>{fmt(b?.tx_count)}</td>
                        <td>{fmt(b?.total_tx_bytes)}</td>
                        <td>{fmt(b?.cu)}</td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="text-sm">Not measured yet (run node bench/token2022-baseline.mjs).</p>
        )}
        <p className="mt-2 text-xs text-white/70">{BASELINE?.source}</p>
        {BASELINE_DEVNET && (
          <p className="mt-2 text-xs text-white/70" data-testid="t22-devnet">
            Re-run on Solana devnet ({BASELINE_DEVNET.measured_at?.slice(0, 10)}):{" "}
            {BASELINE_DEVNET.configure?.error
              ? `not measured — configure failed: ${(BASELINE_DEVNET.configure.program_logs ?? []).join("; ") || BASELINE_DEVNET.configure.error.slice(0, 120)}`
              : `configure ${fmt(BASELINE_DEVNET.configure?.tx_count)} txs`}
            . {BASELINE_DEVNET.source}
          </p>
        )}
        <p className="mt-1 text-xs text-white/70">Honest summary: today&apos;s design uses far fewer bytes. PQCB pays in proof size for privacy and soundness that survive Q-day.</p>
      </Card>
    </div>
  );
}

export const SCENES: { id: number; title: string; kind: "real" | "simulation" | "explained"; C: (p: SceneProps) => ReactNode }[] = [
  { id: 0, title: "Connect", kind: "real", C: Connect },
  { id: 1, title: "Today's design", kind: "explained", C: TodaysDesign },
  { id: 2, title: "Q-day replay", kind: "simulation", C: QDay },
  { id: 3, title: "Set up", kind: "real", C: SetUp },
  { id: 4, title: "Private transfer", kind: "real", C: Transfer },
  { id: 5, title: "Three views", kind: "real", C: ThreeViews },
  { id: 6, title: "Apply", kind: "real", C: Apply },
  { id: 7, title: "Attack lab", kind: "real", C: AttackLab },
  { id: 8, title: "The bill", kind: "real", C: Bill },
];

