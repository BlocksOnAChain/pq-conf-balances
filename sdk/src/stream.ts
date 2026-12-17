/**
 * On-chain proof verification with the streaming verifier program (D-031, D-032).
 *
 * The proof is uploaded into a verify session (an account owned by the verifier program). Each
 * WriteStep transaction lands one chunk and runs as many verification units as fit its compute
 * budget; the program marks the session Verified only after every Plonky3 check passed. The
 * pqcb instruction then consumes the session (it checks the public values it builds from
 * on-chain state against the ones the session was verified for).
 *
 * The program's scheduler is deterministic (static per-unit CU bounds), so the client can plan
 * an upload order that finishes verification in the transaction that lands the last chunk, and
 * put the pqcb instruction in that same transaction. This module is a line-by-line port of the
 * scheduler in bench/verifier-cu/streaming/src/{state.rs,processor.rs} (`Grid`,
 * `required_units`, `ready`, `cost`, `schedule`) and the planner in testkit.rs (`simulate`,
 * `plan`); sdk/test/stream.test.mjs checks it against a fixture the Rust planner generated.
 *
 * Proposal · devnet demo · not audited.
 */
import { AccountRole, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { u32 } from "./bytes.js";

export const VERIFIER_IX = { Init: 0, WriteStep: 1, Close: 2, Consume: 3 } as const;
/** Verify-session layout (bench/verifier-cu/streaming/src/state.rs). */
export const SESSION = {
  MAGIC: "PQCBVS01",
  O_STATUS: 8,
  O_KIND: 9,
  O_REJECT_UNIT: 13,
  O_REJECT_CODE: 96,
  DATA_OFF: 13_024,
  OPEN: 1,
  VERIFIED: 2,
  REJECTED: 3,
} as const;
/** Verifier instruction errors (custom program error N), streaming/src/processor.rs SvError. */
export const VERIFIER_ERRORS = ["", "BadInstruction", "BadAccount", "Unauthorized", "NotOpen", "ChunkAlreadyWritten", "BadChunk", "NotVerified", "StatementMismatch", "AlreadyInitialized"] as const;

export const SHORT_LAST = 0xffff;
/** Queries per fold unit (the value the measurements used, testkit.rs QPF). */
export const QPF = 6;
/** FRI queries of DEFAULT_PARAMS: ceil((128 - 20) / 5) (circuits/src/params.rs). */
export const NUM_QUERIES = 22;
/** WriteStep budget for chunk transactions (testkit.rs BUDGET; the transaction limit is 1.4M). */
export const STEP_BUDGET = 1_380_000;
export const MAX_UNITS = 255;

const U_T = 0, U_C = 1, U_M0 = 2, U_F0 = 6, U_P0 = 14, U_H = 22, U_R0 = 23;

interface Costs { t: number; c: number; r: number[]; m: number[]; fBase: number; fQ: number; p: number[]; h: number }
/** processor.rs COSTS, indexed by kind (0 transfer, 1 apply, 2 withdraw). */
export const COSTS: Costs[] = [
  { t: 1_090_000, c: 860_000, r: [215_000, 660_000, 710_000, 710_000], m: [375_000, 495_000, 850_000, 850_000], fBase: 186_000, fQ: 40_000, p: [385_000, 325_000, 245_000, 385_000, 385_000, 385_000, 385_000, 385_000], h: 75_000 },
  { t: 1_340_000, c: 1_030_000, r: [220_000, 665_000, 715_000, 715_000], m: [405_000, 520_000, 875_000, 875_000], fBase: 204_000, fQ: 49_000, p: [410_000, 350_000, 275_000, 410_000, 410_000, 410_000, 410_000, 410_000], h: 76_000 },
  { t: 1_150_000, c: 750_000, r: [205_000, 525_000, 700_000, 700_000], m: [350_000, 430_000, 825_000, 825_000], fBase: 175_000, fQ: 36_000, p: [360_000, 300_000, 360_000, 360_000, 360_000, 360_000, 360_000, 360_000], h: 70_000 },
];

/** Chunk grid: optional chunk 0 carried by Init (`first` bytes), then chunks of `cs` bytes with one short chunk at index `short`. */
export class Grid {
  constructor(public first: number, public cs: number, public len: number, public short: number) {}
  k0() { return this.first > 0 ? 1 : 0; }
  bodyChunks() { return Math.ceil((this.len - this.first) / this.cs); }
  rem() { return this.len - this.first - (this.bodyChunks() - 1) * this.cs; }
  nChunks() { return this.k0() + this.bodyChunks(); }
  shortIndex() { return this.short === SHORT_LAST ? this.nChunks() - 1 : this.short; }
  valid() { return this.cs > 0 && this.first < this.len && (this.short === SHORT_LAST || (this.short >= this.k0() && this.short < this.nChunks())); }
  chunkOf(off: number) {
    if (off < this.first) return 0;
    const o = off - this.first;
    const sj = this.shortIndex() - this.k0();
    const ss = sj * this.cs;
    const k = o < ss ? Math.floor(o / this.cs) : o < ss + this.rem() ? sj : sj + 1 + Math.floor((o - ss - this.rem()) / this.cs);
    return this.k0() + k;
  }
  bounds(i: number): [number, number] {
    if (i < this.k0()) return [0, this.first];
    const j = i - this.k0();
    const sj = this.shortIndex() - this.k0();
    const a = this.first + (j <= sj ? j * this.cs : (j - 1) * this.cs + this.rem());
    const l = j === sj ? this.rem() : this.cs;
    return [a, Math.min(a + l, this.len)];
  }
}

export interface Sections { nb: number; nr: number; table: number[] }

export function parseSections(v: Uint32Array | number[]): Sections {
  const a = Array.from(v);
  return { nb: a[0]!, nr: a[1]!, table: a.slice(2) };
}

const nf = (qpf: number) => Math.ceil(NUM_QUERIES / qpf);
const head = (_s: Sections) => 0;
const rowsS = (_s: Sections, b: number) => 1 + 2 * b;
const iprfS = (_s: Sections, b: number) => 2 + 2 * b;
const sibS = (s: Sections, r: number) => 1 + 2 * s.nb + 2 * r;
const cprfS = (s: Sections, r: number) => 2 + 2 * s.nb + 2 * r;
const tailS = (s: Sections) => 1 + 2 * s.nb + 2 * s.nr;

/** Scheduler state for a valid proof (no unit is executed; each always succeeds). */
class SimState {
  chunks: Set<number> = new Set();
  done: Set<number> = new Set();
  verified = false;
  constructor(public kind: number, public s: Sections, public grid: Grid, public qpf: number) {}
  landed(i: number) {
    const a = this.s.table[i]!, b = this.s.table[i + 1]!;
    for (let c = this.grid.chunkOf(a); c <= this.grid.chunkOf(b - 1); c++) if (!this.chunks.has(c)) return false;
    return true;
  }
  allChunks() { for (let c = 0; c < this.grid.nChunks(); c++) if (!this.chunks.has(c)) return false; return true; }
  required(): number[] {
    const v = [U_T];
    for (let b = 0; b < this.s.nb; b++) v.push(U_R0 + b);
    for (let b = 0; b < this.s.nb; b++) v.push(U_M0 + b);
    v.push(U_C);
    for (let k = 0; k < nf(this.qpf); k++) v.push(U_F0 + k);
    for (let r = 0; r < this.s.nr; r++) v.push(U_P0 + r);
    v.push(U_H);
    return v;
  }
  ready(u: number): boolean {
    const s = this.s, nb = s.nb, d = this.done;
    if (u === U_T) return this.landed(head(s)) && this.landed(tailS(s));
    if (u === U_C) return d.has(U_T);
    if (u === U_H) return this.allChunks();
    if (u >= U_R0 && u < U_R0 + nb) return d.has(U_T) && this.landed(rowsS(s, u - U_R0));
    if (u >= U_M0 && u < U_M0 + nb) return d.has(U_R0 + (u - U_M0)) && this.landed(iprfS(s, u - U_M0));
    if (u >= U_F0 && u < U_F0 + nf(this.qpf)) {
      if (!d.has(U_T)) return false;
      for (let b = 0; b < nb; b++) if (!d.has(U_R0 + b)) return false;
      for (let r = 0; r < s.nr; r++) if (!this.landed(sibS(s, r))) return false;
      return true;
    }
    if (u >= U_P0 && u < U_P0 + s.nr) {
      for (let k = 0; k < nf(this.qpf); k++) if (!d.has(U_F0 + k)) return false;
      return this.landed(cprfS(s, u - U_P0));
    }
    return false;
  }
  cost(u: number): number {
    const k = COSTS[Math.min(this.kind, 2)]!;
    if (u === U_T) return k.t;
    if (u === U_C) return k.c;
    if (u === U_H) return k.h;
    if (u >= U_R0 && u < U_R0 + 4) return k.r[u - U_R0]!;
    if (u >= U_M0 && u < U_M0 + 4) return k.m[u - U_M0]!;
    if (u >= U_F0 && u < U_F0 + 8) {
      const f = u - U_F0;
      const nqk = Math.max(0, Math.min(NUM_QUERIES, (f + 1) * this.qpf) - f * this.qpf);
      return k.fBase + k.fQ * nqk;
    }
    if (u >= U_P0 && u < U_P0 + 8) return k.p[u - U_P0]!;
    return Infinity;
  }
  /** processor.rs `schedule` with a `run` that always succeeds. */
  schedule(budget: number, maxUnits = MAX_UNITS): number[] {
    const req = this.required();
    let spent = 0;
    const ran: number[] = [];
    outer: for (;;) {
      for (const u of req) {
        if (ran.length >= maxUnits) break outer;
        if (this.done.has(u) || !this.ready(u)) continue;
        const c = this.cost(u);
        if (spent + c > budget) continue;
        spent += c;
        ran.push(u);
        this.done.add(u);
        continue outer;
      }
      break;
    }
    if (req.every((u) => this.done.has(u))) this.verified = true;
    return ran;
  }
}

/** testkit.rs `simulate`: the units each step runs for `order` (chunk 0 rides in Init when grid.first > 0), and the cranks needed after. */
export function simulate(kind: number, s: Sections, grid: Grid, order: number[], budgets: number[], qpf = QPF): { steps: number[][]; cranks: number } {
  const st = new SimState(kind, s, grid, qpf);
  if (grid.first > 0) st.chunks.add(0);
  const steps: number[][] = [];
  order.forEach((i, k) => {
    st.chunks.add(i);
    steps.push(st.schedule(budgets[k] ?? budgets[budgets.length - 1]!));
  });
  // Cranks are step-only transactions, so they get the largest budget of the plan. A schedule
  // that stalls before Verified (a unit that fits no budget) reports Infinity.
  const crankBudget = Math.max(...budgets);
  let cranks = 0;
  while (!st.verified) {
    const ran = st.schedule(crankBudget);
    if (ran.length === 0) return { steps, cranks: Infinity };
    steps.push(ran);
    cranks++;
  }
  return { steps, cranks };
}

export interface Plan { grid: Grid; order: number[]; cranks: number }

/**
 * testkit.rs `plan`. Order: chunks holding head and tail, then opened rows, then FRI siblings,
 * then the rest; the last chunk is chosen so that no crank is needed. With `capLast`, the short
 * chunk is placed (every body position, highest first) and sent last, so the final transaction
 * has room for the pqcb instruction; `budgetLast` is that step's budget.
 */
export function plan(kind: number, s: Sections, base: Grid, budget: number, budgetLast: number, capLast: number | null, qpf = QPF): Plan | null {
  const grids: Grid[] = [];
  if (capLast === null) grids.push(base);
  else for (let sh = base.nChunks() - 1; sh >= base.k0(); sh--) grids.push(new Grid(base.first, base.cs, base.len, sh));
  let best: Plan | null = null;
  for (const grid of grids) {
    const start = grid.k0();
    const order: number[] = [];
    const push = (sec: number) => {
      const a = s.table[sec]!, b = s.table[sec + 1]!;
      for (let c = grid.chunkOf(a); c <= grid.chunkOf(b - 1); c++) if (c >= start && !order.includes(c)) order.push(c);
    };
    push(head(s));
    push(tailS(s));
    for (let b = 0; b < s.nb; b++) push(rowsS(s, b));
    for (let r = 0; r < s.nr; r++) push(sibS(s, r));
    for (let c = start; c < grid.nChunks(); c++) if (!order.includes(c)) order.push(c);
    let lasts: number[];
    if (capLast !== null) {
      const [a, b] = grid.bounds(grid.shortIndex());
      if (b - a > capLast) continue;
      lasts = [grid.shortIndex()];
    } else {
      lasts = [];
      for (let c = grid.nChunks() - 1; c >= start; c--) lasts.push(c);
    }
    for (const last of lasts) {
      const o = order.filter((c) => c !== last);
      o.push(last);
      const budgets = o.map((_, i) => (i === o.length - 1 ? budgetLast : budget));
      const { cranks } = simulate(kind, s, grid, o, budgets, qpf);
      if (cranks !== Infinity && (!best || cranks < best.cranks)) best = { grid, order: o, cranks };
      if (cranks === 0) return best;
    }
  }
  return best;
}

/** Steps of an order whose landing makes units run ("trigger" chunks); others can be sent in parallel. */
export function triggers(kind: number, s: Sections, p: Plan, budget: number, budgetLast: number, qpf = QPF): boolean[] {
  const budgets = p.order.map((_, i) => (i === p.order.length - 1 ? budgetLast : budget));
  const { steps } = simulate(kind, s, p.grid, p.order, budgets, qpf);
  return p.order.map((_, i) => steps[i]!.length > 0);
}

// ------------------------------------------------------------------ instructions

export function verifierInitData(a: { kind: number; grid: Grid; proofHash: Uint8Array; sections: Sections; qpf: number; pubs: Uint8Array; chunk0: Uint8Array }): Uint8Array {
  const { grid, sections } = a;
  const out: number[] = [VERIFIER_IX.Init, a.kind, ...u32(grid.cs), ...u32(grid.first), grid.short & 0xff, grid.short >> 8, ...u32(grid.len), ...a.proofHash, sections.nb, sections.nr, a.qpf];
  for (const t of sections.table) out.push(...u32(t));
  const n = a.pubs.length / 4;
  out.push(n & 0xff, n >> 8);
  const head = Uint8Array.from(out);
  const d = new Uint8Array(head.length + a.pubs.length + a.chunk0.length);
  d.set(head, 0);
  d.set(a.pubs, head.length);
  d.set(a.chunk0, head.length + a.pubs.length);
  return d;
}

export function verifierInitIx(verifier: Address, authority: TransactionSigner, session: Address, data: Uint8Array): Instruction {
  return {
    programAddress: verifier,
    accounts: [
      { address: authority.address, role: AccountRole.WRITABLE_SIGNER, signer: authority } as never,
      { address: session, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function writeStepIx(verifier: Address, authority: TransactionSigner, session: Address, offset: number, bytes: Uint8Array, budget: number, maxUnits = MAX_UNITS): Instruction {
  const d = new Uint8Array(10 + bytes.length);
  d[0] = VERIFIER_IX.WriteStep;
  d.set(u32(offset), 1);
  d[5] = maxUnits;
  d.set(u32(budget), 6);
  d.set(bytes, 10);
  return {
    programAddress: verifier,
    accounts: [
      { address: authority.address, role: AccountRole.WRITABLE_SIGNER, signer: authority } as never,
      { address: session, role: AccountRole.WRITABLE },
    ],
    data: d,
  };
}

export function closeSessionIx(verifier: Address, authority: TransactionSigner, session: Address): Instruction {
  return {
    programAddress: verifier,
    accounts: [
      { address: authority.address, role: AccountRole.WRITABLE_SIGNER, signer: authority } as never,
      { address: session, role: AccountRole.WRITABLE },
    ],
    data: Uint8Array.of(VERIFIER_IX.Close),
  };
}

export const sessionSpace = (proofLen: number) => SESSION.DATA_OFF + proofLen;
