/**
 * Parse pqcb events from transaction logs. The program emits `sol_log_data(["pqcb", [tag],
 * fields...])`, which appears as "Program data: <b64> <b64> ..." (see programs/pqcb/src/util.rs).
 */
import type { Address } from "@solana/kit";
import { EVENT } from "./constants.js";
import { bytesAddr, fromB64, Reader } from "./bytes.js";

export type PqcbEvent =
  | { type: "ViewingKeyRegistered"; account: Address; owner: Address; viewKey: Uint8Array }
  | { type: "ChannelOpened"; from: Address; to: Address; ct: Uint8Array }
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
  | { type: "Frozen"; account: Address; frozen: boolean };

const le64 = (b: Uint8Array) => new Reader(b).u64();
const le32 = (b: Uint8Array) => new Reader(b).u32();

export function parseEvents(logs: readonly string[] | null | undefined): PqcbEvent[] {
  const out: PqcbEvent[] = [];
  for (const line of logs ?? []) {
    if (!line.startsWith("Program data: ")) continue;
    const f = line.slice("Program data: ".length).trim().split(" ").map(fromB64);
    if (f.length < 2 || new TextDecoder().decode(f[0]) !== "pqcb") continue;
    const tag = f[1]![0];
    const g = f.slice(2);
    switch (tag) {
      case EVENT.ViewingKeyRegistered:
        out.push({ type: "ViewingKeyRegistered", account: bytesAddr(g[0]!), owner: bytesAddr(g[1]!), viewKey: g[2]! });
        break;
      case EVENT.ChannelOpened:
        out.push({ type: "ChannelOpened", from: bytesAddr(g[0]!), to: bytesAddr(g[1]!), ct: g[2]! });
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
    }
  }
  return out;
}
