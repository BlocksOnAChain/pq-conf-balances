/**
 * On-chain proof verification with the streaming verifier program (D-034, D-035).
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
import { addrBytes, u32 } from "./bytes.js";
import { COSTS, INIT_TAIL_BUDGET, LIMITS, NUM_QUERIES, PROOF_PARAMS, QPF, SESSION, STEP_BUDGET, UNIT, VK } from "./verifier-params.js";

/** InitTail (D-071): Init with a tail chunk that lands in Init's transaction. */
export const VERIFIER_IX = { Init: 0, WriteStep: 1, Close: 2, Consume: 3, InitTail: 4 } as const;
// Session layout, unit ids, static CU bounds, the per-kind proof parameters and query counts, and
// the vk hashes come from the verifier's Rust source through a generated file (one source of
// truth, D-040; per kind since D-068).
export { COSTS, INIT_TAIL_BUDGET, LIMITS, NUM_QUERIES, PROOF_PARAMS, QPF, SESSION, STEP_BUDGET, UNIT, VK };
export type { Costs } from "./verifier-params.js";
/** Verifier instruction errors (custom program error N), streaming/src/processor.rs SvError. */
export const VERIFIER_ERRORS = ["", "BadInstruction", "BadAccount", "Unauthorized", "NotOpen", "ChunkAlreadyWritten", "BadChunk", "NotVerified", "StatementMismatch", "AlreadyInitialized"] as const;

export const SHORT_LAST = 0xffff;
export const MAX_UNITS = 255;

const { T: U_T, C: U_C, M0: U_M0, F0: U_F0, P0: U_P0, H: U_H, R0: U_R0, Z: U_Z } = UNIT;

/**
 * Chunk grid (streaming/src/state.rs `Grid`): optional chunk 0 carried by Init (`first` bytes),
 * then body chunks of `cs` bytes with one short chunk at index `short` (SHORT_LAST = the last body
 * chunk), then, when `tail` > 0 (InitTail, D-071), the tail chunk [len - tail, len) at the last index.
 */
export class Grid {
  constructor(public first: number, public cs: number, public len: number, public short: number, public tail = 0) {}
  k0() { return this.first > 0 ? 1 : 0; }
  bodyEnd() { return this.len - this.tail; }
  bodyChunks() { return Math.ceil((this.bodyEnd() - this.first) / this.cs); }
  rem() { return this.bodyEnd() - this.first - (this.bodyChunks() - 1) * this.cs; }
  nChunks() { return this.k0() + this.bodyChunks() + (this.tail > 0 ? 1 : 0); }
  /** Index of the tail chunk, or -1. */
  tailIndex() { return this.tail > 0 ? this.nChunks() - 1 : -1; }
  shortIndex() { return this.short === SHORT_LAST ? this.k0() + this.bodyChunks() - 1 : this.short; }
  valid() {
    return this.cs > 0 && this.tail < this.len && this.first < this.len - this.tail && (this.short === SHORT_LAST || (this.short >= this.k0() && this.short < this.k0() + this.bodyChunks()));
  }
  chunkOf(off: number) {
    if (off < this.first) return 0;
    if (off >= this.bodyEnd()) return this.nChunks() - 1;
    const o = off - this.first;
    const sj = this.shortIndex() - this.k0();
    const ss = sj * this.cs;
    const k = o < ss ? Math.floor(o / this.cs) : o < ss + this.rem() ? sj : sj + 1 + Math.floor((o - ss - this.rem()) / this.cs);
    return this.k0() + k;
  }
  bounds(i: number): [number, number] {
    if (i < this.k0()) return [0, this.first];
    if (i === this.tailIndex()) return [this.bodyEnd(), this.len];
    const j = i - this.k0();
    const sj = this.shortIndex() - this.k0();
    const a = this.first + (j <= sj ? j * this.cs : (j - 1) * this.cs + this.rem());
    const l = j === sj ? this.rem() : this.cs;
    return [a, Math.min(a + l, this.bodyEnd())];
  }
  /** The same grid with another short-chunk position. */
  withShort(short: number) { return new Grid(this.first, this.cs, this.len, short, this.tail); }
}

/** Bytes of the proof's tail section (the last section): the tail chunk of an InitTail grid (D-071). */
export const tailSectionLen = (s: Sections, len: number) => len - s.table[tailS(s)]!;

export interface Sections { nb: number; nr: number; table: number[] }

export function parseSections(v: Uint32Array | number[]): Sections {
  const a = Array.from(v);
  return { nb: a[0]!, nr: a[1]!, table: a.slice(2) };
}

/** FRI queries of a proof kind (0 transfer, 1 apply, 2 withdraw); processor.rs `nq_of` (other kinds map to withdraw). */
export const numQueries = (kind: number) => NUM_QUERIES[Math.min(kind, 2)]!;
const nf = (kind: number, qpf: number) => Math.ceil(numQueries(kind) / qpf);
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
    const v: number[] = [U_T, U_Z];
    for (let b = 0; b < this.s.nb; b++) v.push(U_R0 + b);
    for (let b = 0; b < this.s.nb; b++) v.push(U_M0 + b);
    v.push(U_C);
    for (let k = 0; k < nf(this.kind, this.qpf); k++) v.push(U_F0 + k);
    for (let r = 0; r < this.s.nr; r++) v.push(U_P0 + r);
    v.push(U_H);
    return v;
  }
  ready(u: number): boolean {
    const s = this.s, nb = s.nb, d = this.done;
    if (u === U_T) return this.landed(head(s)) && this.landed(tailS(s));
    if (u === U_Z) return d.has(U_T);
    if (u === U_C) return d.has(U_T) && d.has(U_Z);
    if (u === U_H) return this.allChunks();
    if (u >= U_R0 && u < U_R0 + nb) return d.has(U_T) && this.landed(rowsS(s, u - U_R0));
    if (u >= U_M0 && u < U_M0 + nb) return d.has(U_R0 + (u - U_M0)) && this.landed(iprfS(s, u - U_M0));
    if (u >= U_F0 && u < U_F0 + nf(this.kind, this.qpf)) {
      if (!d.has(U_T)) return false;
      for (let b = 0; b < nb; b++) if (!d.has(U_R0 + b)) return false;
      for (let r = 0; r < s.nr; r++) if (!this.landed(sibS(s, r))) return false;
      return true;
    }
    if (u >= U_P0 && u < U_P0 + s.nr) {
      for (let k = 0; k < nf(this.kind, this.qpf); k++) if (!d.has(U_F0 + k)) return false;
      return this.landed(cprfS(s, u - U_P0));
    }
    return false;
  }
  cost(u: number): number {
    const k = COSTS[Math.min(this.kind, 2)]!;
    if (u === U_T) return k.t;
    if (u === U_Z) return k.z;
    if (u === U_C) return k.c;
    if (u === U_H) return k.h;
    if (u >= U_R0 && u < U_R0 + LIMITS.MAX_NB) return k.r[u - U_R0]!;
    if (u >= U_M0 && u < U_M0 + LIMITS.MAX_NB) return k.m[u - U_M0]!;
    if (u >= U_F0 && u < U_F0 + LIMITS.MAX_NF) {
      const f = u - U_F0;
      const nqk = Math.max(0, Math.min(numQueries(this.kind), (f + 1) * this.qpf) - f * this.qpf);
      return k.fBase + k.fQ * nqk;
    }
    if (u >= U_P0 && u < U_P0 + LIMITS.MAX_NR) return k.p[u - U_P0]!;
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

/**
 * testkit.rs `simulate`: the units each step runs for `order` (chunk 0 rides in Init when
 * grid.first > 0), and the cranks needed after. With a tail chunk (D-071) the tail lands in Init's
 * transaction with INIT_TAIL_BUDGET; that step is `steps[0]` and `order` must not list the tail.
 */
export function simulate(kind: number, s: Sections, grid: Grid, order: number[], budgets: number[], qpf = QPF): { steps: number[][]; cranks: number } {
  const st = new SimState(kind, s, grid, qpf);
  if (grid.first > 0) st.chunks.add(0);
  const steps: number[][] = [];
  if (grid.tail > 0) {
    st.chunks.add(grid.tailIndex());
    steps.push(st.schedule(INIT_TAIL_BUDGET));
  }
  order.forEach((i, k) => {
    st.chunks.add(i);
    steps.push(st.schedule(budgets[k] ?? budgets[budgets.length - 1]!));
  });
  // Cranks are step-only transactions, so they get the largest budget of the plan. A schedule
  // that stalls before Verified (a unit that fits no budget) reports Infinity.
  const crankBudget = budgets.length ? Math.max(...budgets) : STEP_BUDGET;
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
  const kt = base.tail > 0 ? 1 : 0;
  if (capLast === null) grids.push(base);
  else for (let sh = base.nChunks() - 1 - kt; sh >= base.k0(); sh--) grids.push(base.withShort(sh));
  let best: Plan | null = null;
  for (const grid of grids) {
    const start = grid.k0();
    const tail = grid.tailIndex();
    const order: number[] = [];
    const push = (sec: number) => {
      const a = s.table[sec]!, b = s.table[sec + 1]!;
      for (let c = grid.chunkOf(a); c <= grid.chunkOf(b - 1); c++) if (c >= start && c !== tail && !order.includes(c)) order.push(c);
    };
    push(head(s));
    push(tailS(s));
    for (let b = 0; b < s.nb; b++) push(rowsS(s, b));
    for (let r = 0; r < s.nr; r++) push(sibS(s, r));
    for (let c = start; c < grid.nChunks(); c++) if (c !== tail && !order.includes(c)) order.push(c);
    let lasts: number[];
    if (capLast !== null) {
      const [a, b] = grid.bounds(grid.shortIndex());
      if (b - a > capLast) continue;
      lasts = [grid.shortIndex()];
    } else {
      lasts = [];
      for (let c = grid.nChunks() - 1; c >= start; c--) if (c !== tail) lasts.push(c);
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

/**
 * Queries-per-fold values the SDK planner may choose (D-064). The verifier accepts any qpf with
 * ceil(numQueries(kind) / qpf) <= MAX_NF for every kind (streaming/src/processor.rs Init). Only values whose fold
 * units were measured on LiteSVM within the static CU bounds (COSTS) are listed: qpf 4, 8 and 16
 * use at most 93 % of the bound, like today's 6 (3 proofs per kind, devnet verifier build;
 * bench/results.json `stage3a.qpf_units`).
 */
export const QPF_CHOICES: readonly number[] = [QPF, 4, 8, 16];

/** Body chunks up to which `planExhaustive` tries every landing order (exp/stage3-measure `SV_PERM_MAX`, D-064). */
export const PERM_MAX = 8;

/** Every permutation of `a` (Heap's algorithm), until `visit` returns true. */
function permutations(a: number[], visit: (p: number[]) => boolean): void {
  const v = a.slice();
  if (visit(v)) return;
  const c = new Array<number>(v.length).fill(0);
  let i = 0;
  while (i < v.length) {
    if (c[i]! < i) {
      const j = i % 2 === 0 ? 0 : c[i]!;
      [v[j], v[i]] = [v[i]!, v[j]!];
      if (visit(v)) return;
      c[i]!++;
      i = 0;
    } else {
      c[i] = 0;
      i++;
    }
  }
}

/**
 * `plan`, then, when that plan needs cranks (or there is none) and the grid has at most `permMax`
 * body chunks, every landing order of them (port of exp/stage3-measure
 * `stream-harness/src/lib.rs` `plan_exhaustive`, extended to the SDK's capped last chunk: with
 * `capLast` the short chunk is still sent last, at every body position). Returns the plan with the
 * fewest cranks; the heuristic plan wins ties, so this is never worse than `plan` (D-064).
 */
export function planExhaustive(kind: number, s: Sections, base: Grid, budget: number, budgetLast: number, capLast: number | null, qpf = QPF, permMax = PERM_MAX): Plan | null {
  const h = plan(kind, s, base, budget, budgetLast, capLast, qpf);
  if (h && h.cranks === 0) return h;
  const start = base.k0();
  const kt = base.tail > 0 ? 1 : 0;
  if (base.nChunks() - kt - start > permMax) return h;
  let best = h;
  const grids: Grid[] = [];
  if (capLast === null) grids.push(base);
  else for (let sh = base.nChunks() - 1 - kt; sh >= start; sh--) grids.push(base.withShort(sh));
  for (const grid of grids) {
    if (!grid.valid()) continue;
    let last: number | null = null;
    if (capLast !== null) {
      const [a, b] = grid.bounds(grid.shortIndex());
      if (b - a > capLast) continue;
      last = grid.shortIndex();
    }
    const body: number[] = [];
    for (let c = start; c < grid.nChunks() - kt; c++) if (c !== last) body.push(c);
    let done = false;
    permutations(body, (o) => {
      const order = last === null ? o.slice() : [...o, last];
      const budgets = order.map((_, i) => (i === order.length - 1 ? budgetLast : budget));
      const { cranks } = simulate(kind, s, grid, order, budgets, qpf);
      if (cranks !== Infinity && (!best || cranks < best.cranks)) best = { grid, order, cranks };
      done = !!best && best.cranks === 0;
      return done;
    });
    if (done) break;
  }
  return best;
}

/** Steps of an order whose landing makes units run ("trigger" chunks); others can be sent in parallel. */
export function triggers(kind: number, s: Sections, p: Plan, budget: number, budgetLast: number, qpf = QPF): boolean[] {
  const budgets = p.order.map((_, i) => (i === p.order.length - 1 ? budgetLast : budget));
  const { steps } = simulate(kind, s, p.grid, p.order, budgets, qpf);
  const off = p.grid.tail > 0 ? 1 : 0; // steps[0] is the tail step in Init's transaction (D-071)
  return p.order.map((_, i) => steps[i + off]!.length > 0);
}

// ------------------------------------------------------------------ instructions

/**
 * Init data (InitTail when the grid has a tail chunk: `tail_len u32` after short_idx, D-071).
 * `refund` (D-050): receives the session's rent on Close and Consume, and may Close it.
 */
export function verifierInitData(a: { refund: Address; kind: number; grid: Grid; proofHash: Uint8Array; sections: Sections; qpf: number; pubs: Uint8Array; chunk0: Uint8Array }): Uint8Array {
  const { grid, sections } = a;
  const tag = grid.tail > 0 ? VERIFIER_IX.InitTail : VERIFIER_IX.Init;
  const out: number[] = [tag, ...addrBytes(a.refund), a.kind, ...u32(grid.cs), ...u32(grid.first), grid.short & 0xff, grid.short >> 8, ...(grid.tail > 0 ? u32(grid.tail) : []), ...u32(grid.len), ...a.proofHash, sections.nb, sections.nr, a.qpf];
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

/**
 * Close a verify session. Signed by its authority or its refund address; the rent goes to
 * `refund`, which must be the session's recorded refund address (D-050). Default: the signer.
 */
export function closeSessionIx(verifier: Address, signer: TransactionSigner, session: Address, refund: Address = signer.address): Instruction {
  return {
    programAddress: verifier,
    accounts: [
      { address: signer.address, role: AccountRole.WRITABLE_SIGNER, signer } as never,
      { address: session, role: AccountRole.WRITABLE },
      { address: refund, role: AccountRole.WRITABLE },
    ],
    data: Uint8Array.of(VERIFIER_IX.Close),
  };
}

export const sessionSpace = (proofLen: number) => SESSION.DATA_OFF + proofLen;
