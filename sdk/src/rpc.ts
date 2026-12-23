/**
 * HTTP RPC client that lives within rate limits (D-088): a 429 answer is waited out and retried,
 * and requests to the public devnet endpoint and to Helius are paced below their published limits.
 *
 * Retrying is safe for every method the SDK calls: reads and simulations change nothing, and
 * `sendTransaction` resends the same signed bytes, which can land only once.
 *
 * Proposal · devnet demo · not audited.
 */
import { createDefaultRpcTransport, createSolanaRpcFromTransport, isSolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR } from "@solana/kit";
import type { SolanaRpc } from "./tx.js";

type Transport = <T>(request: { payload: unknown; signal?: AbortSignal }) => Promise<T>;

/** Requests allowed per window: over all methods, for any one method, and for named methods. */
export interface Pace {
  windowMs: number;
  total: number;
  perMethod?: number;
  methods?: Record<string, number>;
}

/**
 * api.devnet.solana.com allows 100 requests per 10 s per IP and 40 for a single method
 * (https://solana.com/docs/references/clusters). Kept below both: other tabs share the IP.
 */
export const PUBLIC_DEVNET_PACE: Pace = { windowMs: 10_000, total: 80, perMethod: 32 };
/**
 * Helius's free plan: 10 requests per second, 1 of them `sendTransaction`
 * (https://www.helius.dev/docs/billing/rate-limits). Paid plans allow more.
 */
export const HELIUS_FREE_PACE: Pace = { windowMs: 1_000, total: 9, methods: { sendTransaction: 1 } };
const PUBLIC_DEVNET_URL = "https://api.devnet.solana.com";
const HELIUS_DEVNET_HOST = "devnet.helius-rpc.com";

/** Tries per request before a 429 is passed on to the caller. */
export const RATE_LIMIT_TRIES = 7;
const MAX_WAIT_MS = 12_000;

export interface RateLimitOpts {
  pace?: Pace;
  overflow?: Overflow;
  tries?: number;
  /** Test hooks. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Milliseconds asked for by a 429's Retry-After header in seconds; null if absent or not a number. */
function retryAfterMs(e: unknown): number | null {
  const h = (e as { context?: { headers?: Headers } }).context?.headers;
  const v = typeof h?.get === "function" ? h.get("retry-after") : null;
  return v !== null && /^\d+$/.test(v) ? Number(v) * 1000 : null;
}

export function isRateLimited(e: unknown): boolean {
  return isSolanaError(e, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) && e.context.statusCode === 429;
}

/** What one endpoint may still take now. */
class Limiter {
  private sent: { at: number; method: string }[] = [];
  // After a 429 every request to the endpoint waits, not only the refused one.
  private pausedUntil = 0;
  constructor(private pace?: Pace) {}

  /** Milliseconds until a request for `method` fits (0 or less: now). */
  wait(method: string, t: number): number {
    let wait = this.pausedUntil - t;
    const p = this.pace;
    if (!p) return wait;
    this.sent = this.sent.filter((s) => t - s.at < p.windowMs);
    const fit = (sent: { at: number }[], max: number) => {
      if (sent.length >= max) wait = Math.max(wait, sent[sent.length - max]!.at + p.windowMs - t);
    };
    fit(this.sent, p.total);
    const max = p.methods?.[method] ?? p.perMethod;
    if (max !== undefined) fit(this.sent.filter((s) => s.method === method), max);
    return wait;
  }
  take(method: string, t: number) {
    if (this.pace) this.sent.push({ at: t, method });
  }
  pause(until: number) {
    this.pausedUntil = Math.max(this.pausedUntil, until);
  }
}

/** A second endpoint that also takes `sendTransaction` when the first has no room. */
export interface Overflow {
  transport: Transport;
  pace?: Pace;
}

/**
 * Wrap a transport: pace requests (when `pace` is set) and retry 429 answers with backoff.
 * `overflow` takes transactions only: reads stay on one node, so they see a consistent state.
 */
export function rateLimitedTransport(inner: Transport, opts: RateLimitOpts = {}): Transport {
  const { pace, overflow, tries = RATE_LIMIT_TRIES, sleep = abortableSleep, now = Date.now, random = Math.random } = opts;
  const first = { send: inner, limit: new Limiter(pace) };
  const both = overflow ? [first, { send: overflow.transport, limit: new Limiter(overflow.pace) }] : [first];

  return async <T>(request: { payload: unknown; signal?: AbortSignal }): Promise<T> => {
    const method = String((request.payload as { method?: unknown } | null)?.method ?? "");
    const usable = method === "sendTransaction" ? both : [first];
    for (let t = 1; ; t++) {
      let to = first;
      for (;;) {
        const waits = usable.map((e) => e.limit.wait(method, now()));
        const least = Math.min(...waits);
        to = usable[waits.indexOf(least)]!;
        if (least <= 0) break;
        await sleep(least, request.signal);
      }
      to.limit.take(method, now());
      try {
        return await to.send<T>(request);
      } catch (e) {
        if (!isRateLimited(e) || t >= tries) throw e;
        const backoff = 500 * 2 ** (t - 1) * (1 + random() / 2);
        to.limit.pause(now() + Math.min(MAX_WAIT_MS, Math.max(backoff, retryAfterMs(e) ?? 0)));
      }
    }
  };
}

// One transport per URL, so every client in the page shares the same pace.
const transports = new Map<string, Transport>();

/** `createSolanaRpc` with 429 retries, and pacing on the endpoints whose limits are known. */
export function createRateLimitedRpc(url: string): SolanaRpc {
  let t = transports.get(url);
  if (!t) {
    const http = (u: string) => createDefaultRpcTransport({ url: u }) as Transport;
    const host = new URL(url).hostname;
    const opts: RateLimitOpts =
      host === new URL(PUBLIC_DEVNET_URL).hostname
        ? { pace: PUBLIC_DEVNET_PACE }
        : host === HELIUS_DEVNET_HOST
          ? { pace: HELIUS_FREE_PACE, overflow: { transport: http(PUBLIC_DEVNET_URL), pace: PUBLIC_DEVNET_PACE } }
          : {};
    t = rateLimitedTransport(http(url), opts);
    transports.set(url, t);
  }
  return createSolanaRpcFromTransport(t as never) as unknown as SolanaRpc;
}
