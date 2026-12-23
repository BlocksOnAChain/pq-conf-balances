import Link from "next/link";
import { Badge } from "@/components/Badge";
import { FlowSteps } from "@/components/landing";
import { SiteFooter, SiteHeader, DOCS, DESIGN_DOC, RESEARCH_PAPER, NAME } from "@/components/site";
import { BASELINE, INS, META, TX_SIZE, fmt, projectTxCount } from "@/lib/results";
import { BUILD_CLUSTER } from "@/lib/cluster";

const kb = (b?: number) => (b ? `${fmt(b / 1000, 1)} KB` : "-");

function Section({ id, eyebrow, title, intro, children, className = "", wide = false }: { id: string; eyebrow: string; title: string; intro?: React.ReactNode; children: React.ReactNode; className?: string; wide?: boolean }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className={`pt-28 sm:pt-36 ${wide ? "" : "mx-auto max-w-6xl px-5"} ${className}`}>
      <div className={wide ? "mx-auto max-w-6xl px-5" : ""}>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">{eyebrow}</p>
        <h2 id={`${id}-h`} className="mt-3 max-w-3xl text-3xl font-semibold tracking-tight sm:text-4xl">
          {title}
        </h2>
        {intro && <div className="mt-4 max-w-2xl text-base leading-relaxed text-muted">{intro}</div>}
      </div>
      <div className="mt-12">{children}</div>
    </section>
  );
}

const BREAKS = [
  { name: "Twisted ElGamal", protects: "Hides every balance and transfer amount.", qday: "Shor's algorithm recovers the secret key from the public key; every stored ciphertext opens, back to the first transfer." },
  { name: "Pedersen commitments", protects: "Binds each amount so it cannot be changed after the fact.", qday: "Binding breaks: a commitment can be opened to a different amount, so balances can be falsified without any signing key." },
  { name: "Bulletproofs / sigma proofs", protects: "Prove amounts are in range and balances never go negative.", qday: "Soundness rests on discrete logs; forged proofs can mint tokens from nothing." },
  { name: "Ed25519", protects: "Owner signatures and, today, the seed for the encryption keys.", qday: "The signing key falls; keys derived from a signature fall with it." },
];

const STEPS = [
  { k: "configure", t: "Configure", proved: "Nothing yet: keys are derived from a fresh 32-byte seed, not a signature.", chain: "K = H(sk), the hash of the ML-KEM + X25519 viewing key, the auditor commitment A." },
  { k: "deposit", t: "Deposit", proved: "No proof: the amount is public because the underlying tokens move into the vault.", chain: "The amount, a note commitment, the deposit counter D." },
  { k: "transfer", t: "Transfer", proved: "Knowledge of sk; old balance − amount = new balance, both in 64-bit range; the note and auditor ciphertext carry the same amount.", chain: "Old and new balance commitments, the note commitment, the auditor ciphertext, a sealed payload." },
  { k: "apply", t: "Apply", proved: "Pending notes open to amounts that add up to the new balance.", chain: "Old and new commitments; the applied notes leave their pending slots." },
  { k: "withdraw", t: "Withdraw", proved: "Knowledge of sk; balance − amount stays in range.", chain: "The amount (tokens leave the vault) and the withdrawal counter W ≤ D." },
];

const LAYERS = [
  { t: "Pool cap and rate limit", s: "Withdrawals never exceed deposits (W ≤ D), and an hourly limit slows any drain, even with a forged proof." },
  { t: "Supply check on request", s: "The auditor rebuilds every balance from public deposits, withdrawals and decrypted transfers and compares the total with the vault. A mismatch is flagged in the result; nothing is frozen automatically." },
  { t: "Manual freeze", s: "The mint's freeze authority can freeze an account, which then cannot deposit, transfer, apply or withdraw. In the demo the authority is a classical keypair." },
];

const PHASES = [
  { t: "Containment", s: "Cap value held in today's Confidential Transfers, rotate auditor keys, move authorities to post-quantum accounts.", gate: "Build-or-partner decision" },
  { t: "Design", s: "Fix circuits, Poseidon2 parameters and the auditor cipher; outside cryptographic review.", gate: "Milestone 1: measured proof bytes and verification CU on devnet" },
  { t: "Build", s: "On-chain verifier, SDK, wallet integration, auditor supply-check service, second verifier.", gate: "Verifier fits Solana's compute budget" },
  { t: "Audit", s: "Two independent audits plus formal verification of the circuits.", gate: "Audits closed" },
  { t: "Launch", s: "Mainnet mint with post-quantum or no program authority.", gate: "" },
];

const FAQ = [
  { q: "Why not lattices?", a: "Published lattice confidential-transaction schemes are still larger than a Solana transaction per transfer and have no Solana verifier (see the research paper). This design uses ML-KEM only for encryption, hedged with X25519, so soundness never rests on lattices." },
  { q: "Why not Groth16?", a: "Groth16 needs pairings, and pairings fall to Shor's algorithm; its usual curve, BN254, is also now treated as below target security. A STARK's soundness rests on hash functions." },
  { q: "Why a wrapper, not a Token-2022 change?", a: "The design keeps today's account model and swaps only the cryptography. A separate program holds the underlying tokens in a vault, so it works with an existing mint without changing the Token-2022 program itself, and keeps the same five-step flow." },
  { q: "Is this official?", a: "No. It is a proposal with a devnet demo. It is not audited, not endorsed by the Solana Foundation, and not official Solana documentation." },
  { q: "Is Plonky3 used unmodified?", a: "No. The demo uses a modified Plonky3 with two demo-only changes to the proof format: one salt per Merkle leaf, and the zero-knowledge randomisation polynomial committed in the trace tree. They make proofs smaller and verification cheaper, but no cryptographer has reviewed them and upstream Plonky3 does not accept this format. A mainnet design would use the unmodified format." },
];

const SNIPPET = `const pq = createPqcbClient({ rpc, rpcSubscriptions, programId, core, payer, verifierProgram });

await pq.initializeMint({ underlyingMint, auditorPublicKey, rateLimitBps: 500 });
const acct = await pq.configureAccount({ owner, mint });   // creates seed + keys
await pq.deposit({ account: acct.account.address, owner, amount: 1_000_000n, source });

const r = await pq.transfer({ from, owner, to: bob, amount: 250_000n,
  onProgress: (stage, pct) => ui.update(stage, pct) });
// r = { signature, signatures, proofBytes, txCount, computeUnits, proveMs }

await pq.applyPending({ account: bob });
await pq.withdraw({ account: from, owner, amount: 100_000n, destination });
const bal = await pq.getBalance({ account: from });         // decrypted locally

// auditor side
const view = await auditor.decryptTransfers({ mint });
const check = await auditor.reconcileSupply({ mint });     // { vault, rebuiltTotal, ok }`;

const ArrowLink = ({ href, children, sub }: { href: string; children: React.ReactNode; sub?: string }) => (
  <a href={href} className="group flex items-baseline justify-between gap-4 border-b border-white/[0.08] py-4 transition-colors hover:border-accent/50">
    <span>
      <span className="font-medium text-fg group-hover:text-accent">{children}</span>
      {sub && <span className="mt-0.5 block text-sm text-muted">{sub}</span>}
    </span>
    <span aria-hidden className="text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-accent">
      →
    </span>
  </a>
);

export default function Home() {
  const t = INS.transfer;
  const bTransfer = BASELINE?.transfer;
  const notMeasured = <span className="font-sans text-xs text-warn">not measured: the spl-token CLI&apos;s confidential commands failed on localnet and devnet (demo step 9)</span>;
  return (
    <>
      <SiteHeader current="home" />
      <main id="main">
        {/* 1 Hero */}
        <section className="relative overflow-hidden border-b border-white/[0.06]">
          <div aria-hidden className="bg-grid pointer-events-none absolute inset-0" />
          <div aria-hidden className="pointer-events-none absolute -top-48 left-[-10%] h-[520px] w-[760px] rounded-full bg-accent-strong/20 blur-3xl" />
          <div className="relative mx-auto max-w-6xl px-5 pb-24 pt-20 sm:pb-32 sm:pt-28">
            <Badge />
            <p className="mt-8 text-sm font-medium text-accent">{NAME}</p>
            <h1 className="mt-3 max-w-4xl text-4xl font-semibold leading-[1.08] tracking-tight sm:text-6xl">Confidential balances that outlive quantum computers.</h1>
            <p className="mt-6 max-w-2xl text-lg leading-relaxed text-muted">
              A post-quantum design for private token balances on Solana: hash-based proofs, ML-KEM encryption, the same five-step flow.
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <Link href="/demo" className="rounded-lg bg-accent-strong px-5 py-3 text-sm font-semibold text-white shadow-[0_8px_30px_-10px_rgba(66,99,235,0.8)] transition hover:brightness-110">
                Try the devnet demo
              </Link>
              <a href={`${DOCS}/`} className="rounded-lg border border-white/15 px-5 py-3 text-sm font-semibold text-fg transition hover:border-white/30 hover:bg-white/[0.04]">
                Read the docs
              </a>
              <a href={DESIGN_DOC} className="px-3 py-3 text-sm font-semibold text-accent hover:underline">
                Read the design →
              </a>
            </div>
            <p className="mt-8 max-w-2xl text-sm text-subtle">
              {BUILD_CLUSTER === "devnet"
                ? "The demo sends transactions to Solana devnet from keys it generates in your browser: a demo wallet for Alice and a demo key for everyone else, both funded by the demo faucet with devnet SOL, which has no monetary value."
                : "This build of the demo runs on a local validator (localnet)."}
            </p>
          </div>
        </section>

        {/* 2 Problem: a full-width statement over a timeline */}
        <Section id="problem" eyebrow="The problem" title="Harvest now, decrypt later">
          <p className="max-w-3xl text-2xl font-medium leading-snug tracking-tight text-fg sm:text-3xl">
            What is published on-chain cannot be unpublished. <span className="text-muted">Ciphertexts written today can be stored and opened later.</span>
          </p>
          <div className="relative mt-14">
            <div aria-hidden className="absolute left-0 right-0 top-[7px] hidden h-px bg-gradient-to-r from-white/20 via-white/20 to-bad/60 sm:block">
              <span className="timeline-pulse" />
            </div>
            <ol aria-label="Timeline" className="grid gap-10 sm:grid-cols-3 sm:gap-8">
              {[
                { when: "Today", what: "Ciphertexts are written to the chain", code: "ElGamal(250 000) → 0x9f3c…a1e0", bad: false },
                { when: "Every day after", what: "Anyone can copy the full ledger", code: "archive ← every account, every transfer", bad: false },
                { when: "Once a CRQC exists", what: "A cryptographically relevant quantum computer (CRQC) opens them", code: "0x9f3c…a1e0 → 250 000", bad: true },
              ].map((x) => (
                <li key={x.when} className="relative">
                  <span aria-hidden className={`hidden h-[15px] w-[15px] rounded-full border-2 sm:block ${x.bad ? "border-bad bg-bad/30" : "border-white/40 bg-ink"}`} />
                  <p className="font-mono text-xs uppercase tracking-wider text-subtle sm:mt-5">{x.when}</p>
                  <p className="mt-2 text-lg font-medium">{x.what}</p>
                  <p className={`mt-2 font-mono text-[13px] ${x.bad ? "text-bad" : "text-accent"}`}>{x.code}</p>
                </li>
              ))}
            </ol>
          </div>
          <p className="mt-10 text-xs text-subtle">Illustration. The demo&apos;s harvest-now, decrypt-later step is a labelled simulation.</p>
        </Section>

        {/* 3 What breaks: a table of rows, not cards */}
        <Section id="breaks" eyebrow="What breaks today" title="Four primitives, one assumption" intro="Token-2022 Confidential Transfers rest on the discrete-logarithm problem. Shor's algorithm solves it.">
          <div className="border-t border-white/[0.08]">
            <div className="hidden grid-cols-[14rem_1fr_1fr] gap-8 py-3 text-xs font-semibold uppercase tracking-[0.14em] text-subtle md:grid">
              <span>Primitive</span>
              <span>Protects</span>
              <span>With a CRQC</span>
            </div>
            {BREAKS.map((b) => (
              <div key={b.name} className="grid gap-2 border-t border-white/[0.08] py-6 md:grid-cols-[14rem_1fr_1fr] md:gap-8">
                <h3 className="font-semibold text-fg">{b.name}</h3>
                <p className="text-sm leading-relaxed text-muted">
                  <span className="mr-1 font-semibold text-fg md:hidden">Protects:</span>
                  {b.protects}
                </p>
                <p className="text-sm leading-relaxed text-fg/90">
                  <span className="mr-1 font-semibold text-bad md:hidden">With a CRQC:</span>
                  {b.qday}
                </p>
              </div>
            ))}
          </div>
        </Section>

        {/* 4 How it works: interactive stepper */}
        <Section id="how" eyebrow="How it works" title="Same five steps, different cryptography" intro="Select a step to see what its proof shows and what is written on-chain.">
          <FlowSteps steps={STEPS} />
        </Section>

        {/* 5 Live numbers: a full-width band */}
        <Section id="numbers" eyebrow="Live numbers" title="Measured by this repository, not estimated" wide>
          <div className="border-y border-white/[0.08] bg-surface">
            <div className="mx-auto grid max-w-6xl grid-cols-2 px-5 md:grid-cols-4">
              {[
                { l: "Transfer proof", v: kb(t.proof_bytes), s: "Plonky3 STARK, ZK" },
                { l: "Transactions per transfer", v: fmt(t.tx_count), s: `${fmt(TX_SIZE.legacy)}-byte legacy txs; ${fmt(projectTxCount(t.proof_bytes ?? 0, TX_SIZE.simd0784))} at ${fmt(TX_SIZE.simd0784)} bytes (projection)` },
                { l: "Compute units", v: fmt(t.verify_cu), s: "largest single transaction of the on-chain Plonky3 verifier" },
                { l: "Prove in the browser", v: t.prove_ms_wasm ? `${fmt(t.prove_ms_wasm)} ms` : "-", s: "WASM, Web Worker, single thread" },
              ].map((x, i) => (
                <div key={x.l} className={`py-10 pr-4 md:px-8 ${i % 2 === 1 ? "pl-4 md:pl-8" : ""} ${i === 0 ? "md:pl-0" : "md:border-l md:border-white/[0.08]"} ${i >= 2 ? "border-t border-white/[0.08] md:border-t-0" : ""}`}>
                  <div className="text-xs font-medium uppercase tracking-[0.12em] text-subtle">{x.l}</div>
                  <div className="mt-3 font-mono text-3xl font-medium text-fg sm:text-4xl">{x.v}</div>
                  <div className="mt-2 text-xs leading-relaxed text-muted">{x.s}</div>
                </div>
              ))}
            </div>
          </div>
          <p className="mx-auto mt-4 max-w-6xl px-5 text-xs text-subtle">
            From <span className="font-mono">bench/results.json</span> · generated {META.generatedAt} · commit <span className="font-mono">{META.commit}</span> · cluster {META.cluster}. Verification:
            on-chain Plonky3 verifier, split across transactions.
          </p>
          <p className="mx-auto mt-2 max-w-6xl px-5 text-xs text-subtle" data-testid="modified-plonky3">
            These numbers come from a modified Plonky3: two demo-only changes to the proof format (one salt per Merkle leaf, and the zero-knowledge
            randomisation polynomial committed in the trace tree). No cryptographer has reviewed them; a mainnet design would use the unmodified format.
          </p>
        </Section>

        {/* 6 Defence in depth: split, numbered list */}
        <Section id="defence" eyebrow="Defence in depth" title="Three layers that don't trust the proofs">
          <div className="grid gap-12 lg:grid-cols-[1fr_1.6fr]">
            <div className="text-muted">
              <p className="leading-relaxed">Each layer limits the damage if a proof or verifier is wrong.</p>
              <p className="mt-4 text-sm leading-relaxed">
                The demo&apos;s attack lab sends five attack transactions; the program rejects each one. Not built yet: a second, independently written verifier and post-quantum (Falcon-512) authority keys.
              </p>
              <Link href="/demo" className="mt-6 inline-block text-sm font-semibold text-accent hover:underline">
                Open the attack lab in the demo →
              </Link>
            </div>
            <ol className="border-t border-white/[0.08]">
              {LAYERS.map((l, i) => (
                <li key={l.t} className="grid grid-cols-[3rem_1fr] gap-4 border-b border-white/[0.08] py-6">
                  <span className="font-mono text-sm text-accent">0{i + 1}</span>
                  <div>
                    <h3 className="font-semibold">{l.t}</h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-muted">{l.s}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </Section>

        {/* 7 Side by side */}
        <Section id="compare" eyebrow="Side by side" title="Against Token-2022 Confidential Transfers">
          <div className="overflow-x-auto rounded-2xl border border-white/[0.08]">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="text-xs uppercase tracking-[0.12em] text-subtle">
                  <th scope="col" className="w-[22%] p-5 font-semibold">
                    <span className="sr-only">Property</span>
                  </th>
                  <th scope="col" className="p-5 font-semibold">
                    Token-2022 CT
                  </th>
                  <th scope="col" className="bg-accent/[0.06] p-5 font-semibold text-accent">
                    {NAME}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">Privacy once a CRQC exists</th>
                  <td className="p-5 text-muted"><span className="font-medium text-bad">No.</span> ElGamal ciphertexts open</td>
                  <td className="bg-accent/[0.06] p-5"><span className="font-medium text-ok">Yes.</span> Hash commitments; ML-KEM + X25519</td>
                </tr>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">Soundness once a CRQC exists</th>
                  <td className="p-5 text-muted"><span className="font-medium text-bad">No.</span> Pedersen binding and range proofs rest on discrete logs</td>
                  <td className="bg-accent/[0.06] p-5"><span className="font-medium text-ok">Yes.</span> STARK over hashes, plus the W ≤ D cap</td>
                </tr>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">Transactions per transfer</th>
                  <td className="p-5 font-mono">{bTransfer?.tx_count ? fmt(bTransfer.tx_count) : notMeasured}</td>
                  <td className="bg-accent/[0.06] p-5 font-mono">
                    {fmt(t.tx_count)} <span className="font-sans text-xs text-muted">({kb(t.total_tx_bytes)} on the wire)</span>
                  </td>
                </tr>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">Compute units</th>
                  <td className="p-5 font-mono">{bTransfer?.cu ? fmt(bTransfer.cu) : notMeasured}</td>
                  <td className="bg-accent/[0.06] p-5 font-mono">
                    {fmt(t.verify_cu)} <span className="font-sans text-xs text-muted">(largest transaction of the on-chain STARK verifier)</span>
                  </td>
                </tr>
                <tr className="border-t border-white/[0.08]">
                  <th scope="row" className="p-5 font-medium">User flow</th>
                  <td className="p-5 text-muted">configure · deposit · apply · transfer · withdraw</td>
                  <td className="bg-accent/[0.06] p-5">The same five steps</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-5 max-w-3xl text-sm leading-relaxed text-muted">
            <span className="font-semibold text-fg">Trade-off.</span> Today&apos;s design uses fewer bytes per transfer. {NAME} use larger proofs, and in return keep privacy and soundness once a CRQC exists.
          </p>
        </Section>

        {/* 8 For engineers: split code and links */}
        <Section id="engineers" eyebrow="For engineers" title="A TypeScript SDK on @solana/kit">
          <div className="grid gap-10 lg:grid-cols-[1.7fr_1fr]">
            <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
              <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3 text-xs text-subtle">
                <span className="font-mono">@pqcb/sdk</span>
                <span>TypeScript</span>
              </div>
              <pre className="overflow-x-auto p-5 font-mono text-[12.5px] leading-relaxed text-fg/90">
                <code>{SNIPPET}</code>
              </pre>
            </div>
            <div>
              <ArrowLink href={`${DOCS}/`} sub="Guides, reference, costs">
                Docs
              </ArrowLink>
              <ArrowLink href={`${DOCS}/reference/sdk/`} sub="Generated with TypeDoc">
                SDK reference
              </ArrowLink>
              <ArrowLink href={DESIGN_DOC} sub="Accounts, circuits, encryption, security">
                Implementation design
              </ArrowLink>
              <ArrowLink href={RESEARCH_PAPER} sub="Why other designs were rejected">
                Research paper
              </ArrowLink>
              <p className="mt-6 text-sm leading-relaxed text-muted">
                Repository: run <code className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-fg">pnpm pqcb demo e2e</code> from the README quick start. Proving happens on
                the client only.
              </p>
            </div>
          </div>
        </Section>

        {/* 9 Roadmap: a timeline */}
        <Section id="roadmap" eyebrow="Roadmap" title="Five phases, four gates">
          <div className="relative">
          <div aria-hidden className="absolute left-0 right-0 top-[5px] hidden h-px bg-white/10 md:block" />
          <ol className="relative grid gap-10 border-l border-white/10 pl-6 md:grid-cols-5 md:gap-6 md:border-l-0 md:pl-0">
            {PHASES.map((p, i) => (
              <li key={p.t} className="relative">
                <span aria-hidden className="absolute -left-[29.5px] top-1 h-[11px] w-[11px] rounded-full border-2 border-accent bg-ink md:static md:block" />
                <p className="font-mono text-xs text-subtle md:mt-5">Phase {i + 1}</p>
                <h3 className="mt-1 text-lg font-semibold">{p.t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{p.s}</p>
                {p.gate && (
                  <p className="mt-4 text-xs leading-relaxed text-fg/90">
                    <span className="mr-1.5 rounded border border-accent/40 px-1.5 py-0.5 font-semibold uppercase tracking-wider text-accent">Gate</span>
                    {p.gate}
                  </p>
                )}
              </li>
            ))}
          </ol>
          </div>
          <p className="mt-10 text-xs text-subtle">Planning outline from the research paper, section 8. Dates there are estimates.</p>
        </Section>

        {/* 10 FAQ: accordion */}
        <Section id="faq" eyebrow="FAQ" title="Questions engineers ask first">
          <div className="border-t border-white/[0.08]">
            {FAQ.map((f) => (
              <details key={f.q} className="group border-b border-white/[0.08]">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-lg font-medium hover:text-accent">
                  {f.q}
                  <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/15 text-muted transition-transform group-open:rotate-45">
                    +
                  </span>
                </summary>
                <p className="max-w-3xl pb-6 leading-relaxed text-muted">{f.a}</p>
              </details>
            ))}
          </div>
        </Section>
      </main>
      <SiteFooter />
    </>
  );
}
