"use client";
// ------------------------------------------------------------------ 0 Demo setup
import { useState, type ReactNode } from "react";
import { Button, Label, Mono } from "@/components/ui";
import { Action, Addr, KV, REF, Step } from "@/components/demo/kit";
import { BUILD_CLUSTER, BUILD_TX_VERSION } from "@/lib/cluster";
import { TX_SIZE, fmt } from "@/lib/results";
import { cluster, connecting, errFor, stateOf, type SceneProps } from "./common";

type Funded = { signature: string; lamports: string };

export function Setup({ s, run, busy, err }: SceneProps) {
  const [cfg, setCfg] = useState(s.cfg);
  const connected = s.done("connect");
  const pooled = s.done("pool");
  const conn = s.outcome<{ payer?: Funded; wallet?: Funded }>("connect");
  const pool = s.outcome<{ signature: string; computeUnits: number }>("pool");
  const devnet = BUILD_CLUSTER === "devnet";
  return (
    <Step
      basis={<>Demo infrastructure: a test mint, a pool as in the implementation design (Instructions), and a browser-generated wallet for Alice that signs automatically.</>}
      refs={[REF.designInstructions, REF.designState, REF.docsCreateMint, REF.docsOneClick]}
      points={[
        <>
          <b className="font-semibold text-fg">You are Alice.</b> The demo creates Alice&apos;s wallet in this browser, and it signs automatically. Each action shows its wallet approvals, counted from the
          SDK&apos;s signing requests.
        </>,
        <>A second demo key pays for the pool and for Bob&apos;s and Carol&apos;s actions. Spend authority is proved inside each STARK, so it holds no confidential balance.</>,
        <>The pool wraps an ordinary SPL token: underlying tokens sit in a vault owned by the program, and the pool account keeps the deposit and withdrawal counters D and W.</>,
      ]}
      lead={
        <>
          Creates what the later steps use on {cluster}: <b className="font-semibold text-fg">Alice&apos;s demo wallet</b>, a demo key for everyone else, and a new test token wrapped by a
          new pool.
        </>
      }
      actions={
        <>
          <Action
            n={1}
            testid="action-connect"
            state={stateOf("connect", connected, true, busy)}
            error={errFor(err, "connect")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Create Alice&apos;s wallet and the demo key <Label kind="onchain" />
              </span>
            }
            description={devnet ? "Both are funded from the demo faucet with devnet SOL (two payouts), which has no monetary value." : "Both are funded by airdrop."}
            control={
              <Button testid="connect" disabled={!!busy} onClick={() => run("connect", devnet ? "Funding from the faucet" : "Requesting airdrops", () => s.connect())}>
                {devnet ? "Create and fund from faucet" : "Create and airdrop"}
              </Button>
            }
            outcome={
              connected && (
                <div className="space-y-1 text-sm text-muted" data-testid="outcome-connect">
                  <p>
                    Alice&apos;s demo wallet <Addr s={s} value={s.walletAddress} /> funded with {conn?.wallet ? `${Number(conn.wallet.lamports) / 1e9} SOL` : "SOL"}.
                  </p>
                  <p>
                    Demo key <Addr s={s} value={s.payer?.address} /> funded with {conn?.payer ? `${Number(conn.payer.lamports) / 1e9} SOL` : "SOL"}.
                  </p>
                </div>
              )
            }
          />
          <Action
            n={2}
            testid="action-pool"
            state={stateOf("pool", pooled, connected && !!s.client, busy)}
            reason={connected ? connecting(s) : null}
            error={errFor(err, "pool")}
            busy={busy}
            title={
              <span className="flex flex-wrap items-center gap-2">
                Create a test mint and pool <Label kind="onchain" />
              </span>
            }
            description="A new SPL mint (6 decimals; 5,000,000 base units for Alice, 100,000 for Bob), then InitializeMint: the pool account (MintConfig) and its vault, rate-limited to 5% of the pool withdrawn per hour."
            control={
              <Button testid="pool" disabled={!!busy || !connected || !s.client} onClick={() => run("pool", "Creating mint and pool", () => s.createPool())}>
                Create mint and pool
              </Button>
            }
            outcome={
              pooled && (
                <div className="space-y-1 text-sm text-muted" data-testid="outcome-pool">
                  <p>
                    Pool <Addr s={s} value={s.mintConfig} /> wraps test mint <Addr s={s} value={s.mint} />.
                  </p>
                  {pool && (
                    <p className="text-xs text-subtle">
                      InitializeMint used {fmt(pool.computeUnits)} compute units. Transaction <Addr s={s} value={pool.signature} kind="tx" />
                    </p>
                  )}
                </div>
              )
            }
          />
        </>
      }
      testid="details-0"
      meta={(() => {
        const n = [s.service?.programId, s.service?.verifier, s.walletAddress, s.payer?.address, s.mint, s.mintConfig].filter(Boolean).length;
        return n ? `${n} accounts and keys` : null;
      })()}
      details={
        <>
          <KV
            rows={[
              ["Cluster", devnet ? "Solana devnet, checked by genesis hash; mainnet is refused" : "localnet (loopback RPC only)"],
              ["Transaction format", BUILD_TX_VERSION === 1 ? `v1, up to ${fmt(TX_SIZE.v1)} bytes (wallet-signed transactions are legacy)` : `legacy, up to ${fmt(TX_SIZE.legacy)} bytes`],
              ["Program", <Addr key="p" s={s} value={s.service?.programId} />],
              ["Verifier program", <Addr key="a" s={s} value={s.service?.verifier} />],
              ["Alice's demo wallet", <Addr key="w" s={s} value={s.walletAddress} />],
              ["Demo key", <Addr key="k" s={s} value={s.payer?.address} />],
              ["Test mint", <Addr key="m" s={s} value={s.mint} />],
              ["Pool (MintConfig)", <Addr key="c" s={s} value={s.mintConfig} />],
              ...(conn?.wallet ? [["Wallet funding", <Addr key="fw" s={s} value={conn.wallet.signature} kind="tx" />] as [ReactNode, ReactNode]] : []),
              ...(conn?.payer ? [["Demo key funding", <Addr key="fp" s={s} value={conn.payer.signature} kind="tx" />] as [ReactNode, ReactNode]] : []),
              ["Services", devnet ? "Auditor and faucet run as serverless functions on this site at /api" : `Auditor at ${s.cfg.serviceUrl}`],
            ]}
          />
          {!devnet && (
            <div className="space-y-3 border-t border-white/[0.08] pt-4">
              <div className="grid gap-3 sm:grid-cols-3">
                {(["rpcUrl", "wsUrl", "serviceUrl"] as const).map((k) => (
                  <label key={k} className="text-xs text-muted">
                    {k === "serviceUrl" ? "Auditor service" : k === "rpcUrl" ? "RPC (localnet)" : "WebSocket"}
                    <input className="mt-1 w-full rounded-md border border-white/10 bg-ink px-2 py-1.5 font-mono text-[12px] text-fg" value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })} />
                  </label>
                ))}
              </div>
              <p className="text-xs leading-5 text-subtle">
                <Mono>pnpm validator</Mono> and <Mono>pnpm auditor</Mono> (after one <Mono>pnpm pqcb demo e2e</Mono>). Non-local RPC URLs are refused.
              </p>
              <Button variant="secondary" disabled={!!busy || connected} onClick={() => s.setConfig(cfg)}>
                Save endpoints
              </Button>
            </div>
          )}
        </>
      }
    />
  );
}
