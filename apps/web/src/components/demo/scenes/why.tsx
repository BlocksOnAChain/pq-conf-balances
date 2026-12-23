"use client";
// ------------------------------------------------------------------ 1 Why post-quantum (Today's design + Harvest now, decrypt later; D-051)
import { useState, type ReactNode } from "react";
import { Label, Mono } from "@/components/ui";
import { Addr, Hex, KV, REF, Step } from "@/components/demo/kit";
import { DeepDive } from "@/components/demo/wallet-ui";
import { T22, fmt } from "@/lib/results";
import { DEMO_AMOUNT, type SceneProps } from "./common";

const T22_FIELDS: { key: string; what: string; rests: string }[] = [
  { key: "elgamalPubkey", what: "Twisted ElGamal public key of the account.", rests: "Discrete log: a CRQC recovers the secret key from this public key." },
  { key: "pendingBalanceLo", what: "Incoming amounts, low 16 bits, as an ElGamal ciphertext.", rests: "Discrete log." },
  { key: "pendingBalanceHi", what: "Incoming amounts, remaining high bits, as an ElGamal ciphertext.", rests: "Discrete log." },
  { key: "availableBalance", what: "Spendable balance as an ElGamal ciphertext; range proofs show it never goes negative.", rests: "Discrete log, for both the ciphertext and the range proofs." },
  { key: "decryptableAvailableBalance", what: "The balance for the owner under AES-128-GCM-SIV.", rests: "Symmetric, but its key is derived from an Ed25519 signature (discrete log)." },
];

const t22State = () => T22.parsed?.info.extensions.find((e) => e.extension === "confidentialTransferAccount")?.state ?? {};

export function WhyPq({ s }: SceneProps) {
  const [crqc, setCrqc] = useState(s.done("crqc"));
  const st = t22State();
  const where = T22.cluster ?? "localnet";
  const sent = s.outcome<{ cm?: string; amount?: string }>("transfer");
  const cm = sent?.cm;
  const amount = Number(sent?.amount ?? DEMO_AMOUNT);
  const pub = String(st.elgamalPubkey ?? "");
  const pick = (v: boolean) => {
    setCrqc(v);
    if (v && !s.done("crqc")) s.mark("crqc");
  };
  const seg = (on: boolean) => `rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${on ? "bg-white text-ink" : "text-muted hover:text-fg"}`;
  return (
    <Step
      basis={
        <>
          Deployed standard: the Token-2022 Confidential Transfer extension, read by <Mono>bench/token2022-baseline.mjs</Mono>. The toggle is a simulation: no quantum attack is run; the
          amount is the {fmt(amount)} base units Alice sends Bob in step 4{sent ? " (your transfer)" : ""}. Threat model: the research paper&apos;s harvesting adversary (goal G1).
        </>
      }
      refs={[REF.paperExposure, REF.paperThreat, REF.designEncryption, REF.docsThreat]}
      lead={
        <>
          Today&apos;s confidential balances store twisted ElGamal ciphertexts. They stay hidden only while discrete logarithms are hard, and Shor&apos;s algorithm solves those on a{" "}
          <b className="font-semibold text-fg">cryptographically relevant quantum computer (CRQC)</b>. Anything published on-chain can be copied today and kept, so what matters is what that copy
          reveals once a CRQC exists.
        </>
      }
      exhibit={
        <>
          <div className="rounded-xl border border-white/[0.08] bg-ink/30 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div role="radiogroup" aria-label="Point in time" className="inline-flex rounded-full border border-white/10 bg-ink p-1">
                <button role="radio" aria-checked={!crqc} data-testid="state-today" className={seg(!crqc)} onClick={() => pick(false)}>
                  Today
                </button>
                <button role="radio" aria-checked={crqc} data-testid="state-crqc" className={seg(crqc)} onClick={() => pick(true)}>
                  A CRQC exists
                </button>
              </div>
              <Label kind="simulation" />
            </div>
            <div className="mt-5 grid gap-4 md:grid-cols-2">
              <div className={`min-w-0 rounded-xl border p-5 ${crqc ? "border-bad/50 bg-bad/[0.06]" : "border-white/[0.08] bg-ink/50"}`} data-testid="panel-t22">
                <div className="text-xs font-medium text-subtle">Token-2022 Confidential Transfer</div>
                <div className="mt-0.5 text-[11px] text-subtle">Twisted ElGamal public key (a real account, see the deep dive)</div>
                <Mono className="mt-2 block truncate text-[11px] text-muted">{pub || "-"}</Mono>
                <div className={`mt-4 font-mono text-2xl ${crqc ? "text-bad" : "text-fg"}`} data-testid="t22-amount">
                  {crqc ? fmt(amount) : "hidden"}
                </div>
                <p className="mt-1 text-xs leading-5 text-muted">
                  {crqc ? "Decrypted: Shor's algorithm recovers the ElGamal secret key from this public key, so every ciphertext sent to the account opens." : "Hidden while discrete logarithms are hard."}
                </p>
              </div>
              <div className="min-w-0 rounded-xl border border-ok/30 bg-ink/50 p-5" data-testid="panel-pq">
                <div className="text-xs font-medium text-subtle">This proposal</div>
                <div className="mt-0.5 text-[11px] text-subtle">Poseidon2 note commitment cm = H(v ‖ r_o)</div>
                <Mono className="mt-2 block truncate text-[11px] text-muted">{cm ?? "32-byte hash"}</Mono>
                <div className="mt-4 font-mono text-2xl text-fg" data-testid="pq-amount">
                  hidden
                </div>
                <p className="mt-1 text-xs leading-5 text-muted">
                  {crqc
                    ? "Still hidden: a hash commitment with 256-bit randomness has no discrete log to solve, and the payload key comes from X-Wing (ML-KEM-768 and X25519 together), so both would have to break."
                    : "Hidden: a hash commitment, and a payload under keys from X-Wing (ML-KEM-768 + X25519)."}
                </p>
              </div>
            </div>
          </div>
          <DeepDive title="What one Token-2022 confidential account stores" testid="deep-t22">
            <table className="w-full text-left text-sm">
              <thead className="hidden text-[11px] uppercase tracking-[0.1em] text-subtle sm:table-header-group">
                <tr className="border-b border-white/[0.08]">
                  <th className="px-3 py-2 font-medium">Field</th>
                  <th className="px-3 py-2 font-medium">Holds</th>
                  <th className="px-3 py-2 font-medium">Rests on</th>
                </tr>
              </thead>
              <tbody>
                {T22_FIELDS.map((f) => (
                  <tr key={f.key} className="grid border-b border-white/[0.06] py-2 last:border-0 sm:table-row sm:p-0">
                    <td className="font-mono text-[12.5px] text-fg sm:px-3 sm:py-2.5">{f.key}</td>
                    <td className="mt-1 text-muted sm:mt-0 sm:px-3 sm:py-2.5">{f.what}</td>
                    <td className="mt-1 text-fg/85 sm:mt-0 sm:px-3 sm:py-2.5">{f.rests}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DeepDive>
        </>
      }
      testid="details-1"
      meta={`2 accounts · ${T22_FIELDS.length} fields`}
      details={
        <>
          <KV
            rows={[
              ["Account", <Addr key="a" s={s} value={T22.account} explorer={false} />],
              ["Mint", <Addr key="m" s={s} value={T22.mint} explorer={false} />],
              ["How it was read", <span key="h">getAccountInfo with jsonParsed encoding, right after spl-token configure-confidential-transfer-account (bench/token2022-baseline.mjs)</span>],
              ...T22_FIELDS.map((f) => [<span key={f.key} className="font-mono">{f.key}</span>, <Hex key={`${f.key}-v`}>{String(st[f.key] ?? "-")}</Hex>] as [ReactNode, ReactNode]),
            ]}
          />
          <p className="text-xs text-subtle">
            Freshly configured on {where}: the balance ciphertexts are all-zero bytes; the ElGamal public key is the account&apos;s real key. No public explorer for {where}.
          </p>
        </>
      }
    />
  );
}
