"use client";
/**
 * Main-thread handle to the prover Web Worker (public/prover-worker.js). Implements the SDK's
 * `Prover` interface plus a generic `call` for any core function.
 */
import type { Prover, ProofOut } from "@pqcb/sdk";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; onStart?: () => void; t0: number };

export interface WorkerProver extends Prover {
  call<T = unknown>(method: string, ...args: unknown[]): Promise<T>;
  lastMs: number;
  terminate(): void;
}

let shared: WorkerProver | null = null;

export function getWorkerProver(): WorkerProver {
  if (shared) return shared;
  const worker = new Worker("/prover-worker.js", { type: "module" });
  const pending = new Map<number, Pending>();
  let next = 1;
  const self: WorkerProver = {
    lastMs: 0,
    call<T>(method: string, ...args: unknown[]) {
      const id = next++;
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject, t0: performance.now() });
        worker.postMessage({ id, method, args });
      });
    },
    async transfer(a) {
      return self.call<ProofOut>("proveTransfer", a.sk, a.b, a.r, a.v, a.rNew, a.rO, a.ka, a.ctx);
    },
    async apply(a) {
      return self.call<ProofOut>("proveApply", a.sk, a.b, a.r, a.rNew, a.cms, a.vs, a.rs, a.known, a.deposit, a.ctx);
    },
    async withdraw(a) {
      return self.call<ProofOut>("proveWithdraw", a.sk, a.b, a.r, a.v, a.rNew, a.ctx);
    },
    terminate() {
      worker.terminate();
      shared = null;
    },
  };
  worker.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: string; ms?: number; stage?: string }>) => {
    const { id, result, error, ms, stage } = e.data;
    const p = pending.get(id);
    if (!p || stage) return;
    pending.delete(id);
    if (ms !== undefined) self.lastMs = ms;
    if (error) p.reject(new Error(error));
    else p.resolve(result);
  };
  shared = self;
  return self;
}
