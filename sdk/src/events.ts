/**
 * Parse pqcb events from transaction logs. The program emits `sol_log_data(["pqcb", [tag],
 * fields...])`, which appears as "Program data: <b64> <b64> ..." (see programs/pqcb/src/util.rs).
 *
 * Any program can call `sol_log_data`, so a line that merely starts with "pqcb" proves nothing.
 * `parseEvents` keeps a line only if the pqcb program (`programId`) is the program running when it
 * was written, tracked from the runtime's own "Program <id> invoke [n]" / "Program <id> success|failed"
 * lines, which programs cannot write (their output is always prefixed "Program log:", "Program
 * data:" or "Program return:"). After "Log truncated" attribution is unknown and parsing stops.
 * Use `txEvents` for a fetched transaction: a failed transaction has no events (D-046).
 */
import type { Address } from "@solana/kit";
import { EVENT } from "./constants.js";
import { bytesAddr, fromB64, Reader } from "./bytes.js";

export type PqcbEvent =
  | { type: "ViewingKeyRegistered"; account: Address; owner: Address; viewKey: Uint8Array }
  | { type: "ChannelOpened"; from: Address; to: Address; payload: Uint8Array }
  | { type: "AuditorChannelOpened"; account: Address; epoch: number; a: Uint8Array; payload: Uint8Array }
  | { type: "Deposited"; account: Address; amount: bigint; pendingDeposits: bigint }
  | {
      type: "Transferred";
      sender: Address;
      recipient: Address;
      cOld: Uint8Array;
      cNew: Uint8Array;
      cm: Uint8Array;
      pendingIndex: bigint;
      ctAud: Uint8Array;
      payload: Uint8Array;
    }
  | { type: "Applied"; account: Address; cOld: Uint8Array; cNew: Uint8Array; n: number; deposit: bigint }
  | { type: "Withdrawn"; account: Address; amount: bigint; destination: Address; cOld: Uint8Array; cNew: Uint8Array }
  | { type: "Frozen"; account: Address; frozen: boolean }
  | { type: "InboxPolicySet"; account: Address; policy: number; allowlist: Address[] };

const le64 = (b: Uint8Array) => new Reader(b).u64();
const le32 = (b: Uint8Array) => new Reader(b).u32();

const INVOKE = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) invoke \[(\d+)\]$/;
const EXIT = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) (?:success$|failed: )/;

/** pqcb events written by `programId` in a successful transaction's logs, in order. */
export function parseEvents(logs: readonly string[] | null | undefined, programId: Address | string): PqcbEvent[] {
  const out: PqcbEvent[] = [];
  const stack: string[] = [];
  for (const line of logs ?? []) {
    if (line === "Log truncated") break;
    const inv = INVOKE.exec(line);
    if (inv) {
      if (Number(inv[2]) !== stack.length + 1) break; // inconsistent logs: stop rather than guess
      stack.push(inv[1]!);
      continue;
    }
    const ex = EXIT.exec(line);
    if (ex) {
      if (stack[stack.length - 1] !== ex[1]) break;
      stack.pop();
      continue;
    }
    if (!line.startsWith("Program data: ") || stack[stack.length - 1] !== programId) continue;
    const f = line.slice("Program data: ".length).trim().split(" ").map(fromB64);
    if (f.length < 2 || new TextDecoder().decode(f[0]) !== "pqcb") continue;
    const tag = f[1]![0];
    const g = f.slice(2);
    switch (tag) {
      case EVENT.ViewingKeyRegistered:
        out.push({ type: "ViewingKeyRegistered", account: bytesAddr(g[0]!), owner: bytesAddr(g[1]!), viewKey: g[2]! });
        break;
      case EVENT.ChannelOpened:
        out.push({ type: "ChannelOpened", from: bytesAddr(g[0]!), to: bytesAddr(g[1]!), payload: g[2]! });
        break;
      case EVENT.AuditorChannelOpened:
        out.push({ type: "AuditorChannelOpened", account: bytesAddr(g[0]!), epoch: le32(g[1]!), a: g[2]!, payload: g[3]! });
        break;
      case EVENT.Deposited:
        out.push({ type: "Deposited", account: bytesAddr(g[0]!), amount: le64(g[1]!), pendingDeposits: le64(g[2]!) });
        break;
      case EVENT.Transferred:
        out.push({
          type: "Transferred",
          sender: bytesAddr(g[0]!),
          recipient: bytesAddr(g[1]!),
          cOld: g[2]!,
          cNew: g[3]!,
          cm: g[4]!,
          pendingIndex: le64(g[5]!),
          ctAud: g[6]!,
          payload: g[7] ?? new Uint8Array(),
        });
        break;
      case EVENT.Applied:
        out.push({ type: "Applied", account: bytesAddr(g[0]!), cOld: g[1]!, cNew: g[2]!, n: g[3]![0]!, deposit: le64(g[4]!) });
        break;
      case EVENT.Withdrawn:
        out.push({ type: "Withdrawn", account: bytesAddr(g[0]!), amount: le64(g[1]!), destination: bytesAddr(g[2]!), cOld: g[3]!, cNew: g[4]! });
        break;
      case EVENT.Frozen:
        out.push({ type: "Frozen", account: bytesAddr(g[0]!), frozen: g[1]![0] === 1 });
        break;
      case EVENT.InboxPolicySet: {
        const list = g[2] ?? new Uint8Array(); // an empty list is an empty (trimmed) field
        out.push({ type: "InboxPolicySet", account: bytesAddr(g[0]!), policy: g[1]![0]!, allowlist: Array.from({ length: list.length / 32 }, (_, i) => bytesAddr(list.subarray(32 * i, 32 * i + 32))) });
        break;
      }
    }
  }
  return out;
}

/** Events of a fetched transaction (`getTransaction` result): none if it failed or is missing. */
export function txEvents(t: { meta?: { err?: unknown; logMessages?: readonly string[] | null } | null } | null | undefined, programId: Address | string): PqcbEvent[] {
  if (!t?.meta || t.meta.err != null) return [];
  return parseEvents(t.meta.logMessages, programId);
}
