/* tslint:disable */
/* eslint-disable */

/**
 * A proof plus its public inputs (u32 LE words; layout per circuit, see circuits/src/*.rs).
 */
export class ProofOut {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly proof: Uint8Array;
    readonly pubs: Uint8Array;
}

/**
 * Decrypt a transfer's auditor ciphertext (12 u32) with k_a and the sender's C_old.
 * Returns [v_lo, v_hi, r_o × 8] or throws.
 */
export function auditorDecrypt(ka: Uint32Array | number[], c_old: Uint8Array | number[], ct: Uint32Array | number[]): Uint32Array;

export function auditorKey(seed: Uint8Array | number[], mint: Uint8Array | number[], epoch: number): Uint32Array;

/**
 * A = H(k_a), 32 bytes.
 */
export function auditorKeyCommitment(ka: Uint32Array | number[]): Uint8Array;

export function chainAt(chain0: Uint8Array | number[], n: number): Uint8Array;

export function combineShares(a: Uint8Array | number[], b: Uint8Array | number[]): Uint8Array;

export function commitBalance(b: bigint, r: Uint32Array | number[]): Uint8Array;

export function commitNote(v: bigint, r: Uint32Array | number[]): Uint8Array;

/**
 * Same as the program's `verifier::ctx_digest`.
 */
export function ctxDigest(program: Uint8Array | number[], underlying_mint: Uint8Array | number[], kind: number, bound: Uint8Array | number[], epoch: number): Uint8Array;

/**
 * chain_0 for a channel addressed to the holder of `seed`.
 */
export function decapsulate(seed: Uint8Array | number[], ct: Uint8Array | number[]): Uint8Array;

/**
 * Returns hybrid ciphertext (1,120 bytes) ‖ chain_0 (32 bytes).
 */
export function encapsulate(recipient_pk: Uint8Array | number[]): Uint8Array;

export function keccak(data: Uint8Array | number[]): Uint8Array;

export function newSeed(): Uint8Array;

export function openAuditorChannel(auditor_seed: Uint8Array | number[], payload: Uint8Array | number[], aad: Uint8Array | number[]): Uint32Array;

/**
 * Returns [v_lo, v_hi, r_o × 8] as u32s (v = v_lo + 2^32 v_hi).
 */
export function openNote(chain0: Uint8Array | number[], sealed: Uint8Array | number[], cm: Uint8Array | number[]): Uint32Array;

/**
 * Proof configuration label (e.g. "keccak256-b32-g20-a8-c0-f3").
 */
export function proofConfig(): string;

/**
 * Section table of a proof for the on-chain streaming verifier (D-035): `[nb, nr, offsets...]`
 * (see `pqcb_circuits::sections`). Client-side only; proving and the proof format are unchanged.
 */
export function proofSections(proof: Uint8Array | number[]): Uint32Array;

/**
 * Apply up to 8 notes plus a public deposit. `cms` = n × 32 bytes; `vs` = n amounts;
 * `rs` = n × 8 elements; `known[i]` = 0 to skip note i (opening unknown / bad).
 */
export function proveApply(sk: Uint32Array | number[], b: bigint, r: Uint32Array | number[], r_new: Uint32Array | number[], cms: Uint8Array | number[], vs: BigUint64Array | bigint[], rs: Uint32Array | number[], known: Uint8Array | number[], deposit: bigint, ctx: Uint8Array | number[]): ProofOut;

/**
 * Transfer v from a balance (b, r) to a note (v, r_o); new balance randomness r_new.
 */
export function proveTransfer(sk: Uint32Array | number[], b: bigint, r: Uint32Array | number[], v: bigint, r_new: Uint32Array | number[], r_o: Uint32Array | number[], ka: Uint32Array | number[], ctx: Uint8Array | number[]): ProofOut;

export function proveWithdraw(sk: Uint32Array | number[], b: bigint, r: Uint32Array | number[], v: bigint, r_new: Uint32Array | number[], ctx: Uint8Array | number[]): ProofOut;

export function randomElems(): Uint32Array;

export function sealAuditorChannel(auditor_pk: Uint8Array | number[], ka: Uint32Array | number[], aad: Uint8Array | number[]): Uint8Array;

export function sealNote(chain0: Uint8Array | number[], n: number, v: bigint, r_o: Uint32Array | number[], cm: Uint8Array | number[]): Uint8Array;

export function sealedIndex(sealed: Uint8Array | number[]): number;

export function seedToWords(seed: Uint8Array | number[]): string;

export function spendKey(seed: Uint8Array | number[]): Uint32Array;

/**
 * K = H(sk), 32 bytes.
 */
export function spendKeyCommitment(sk: Uint32Array | number[]): Uint8Array;

export function splitShares(secret: Uint8Array | number[]): Uint8Array;

/**
 * Full Plonky3 verification (used by the attestor service).
 */
export function verify(kind: string, proof: Uint8Array | number[], pubs: Uint8Array | number[]): boolean;

/**
 * Viewing public key (ML-KEM-768 ek ‖ X25519 pk), 1,216 bytes.
 */
export function viewPublicKey(seed: Uint8Array | number[]): Uint8Array;

export function wordsToSeed(words: string): Uint8Array;

export function zeroCommitment(): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_proofout_free: (a: number, b: number) => void;
    readonly auditorDecrypt: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly auditorKey: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly auditorKeyCommitment: (a: number, b: number) => [number, number, number, number];
    readonly chainAt: (a: number, b: number, c: number) => [number, number, number, number];
    readonly combineShares: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly commitBalance: (a: bigint, b: number, c: number) => [number, number, number, number];
    readonly commitNote: (a: bigint, b: number, c: number) => [number, number, number, number];
    readonly ctxDigest: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly decapsulate: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly encapsulate: (a: number, b: number) => [number, number, number, number];
    readonly keccak: (a: number, b: number) => [number, number];
    readonly newSeed: () => [number, number];
    readonly openAuditorChannel: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly openNote: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly proofConfig: () => [number, number];
    readonly proofSections: (a: number, b: number) => [number, number, number, number];
    readonly proofout_proof: (a: number) => [number, number];
    readonly proofout_pubs: (a: number) => [number, number];
    readonly proveApply: (a: number, b: number, c: bigint, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: bigint, q: number, r: number) => [number, number, number];
    readonly proveTransfer: (a: number, b: number, c: bigint, d: number, e: number, f: bigint, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => [number, number, number];
    readonly proveWithdraw: (a: number, b: number, c: bigint, d: number, e: number, f: bigint, g: number, h: number, i: number, j: number) => [number, number, number];
    readonly randomElems: () => [number, number];
    readonly sealAuditorChannel: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly sealNote: (a: number, b: number, c: number, d: bigint, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly sealedIndex: (a: number, b: number) => [number, number, number];
    readonly seedToWords: (a: number, b: number) => [number, number, number, number];
    readonly spendKey: (a: number, b: number) => [number, number, number, number];
    readonly spendKeyCommitment: (a: number, b: number) => [number, number, number, number];
    readonly splitShares: (a: number, b: number) => [number, number, number, number];
    readonly verify: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly viewPublicKey: (a: number, b: number) => [number, number];
    readonly wordsToSeed: (a: number, b: number) => [number, number, number, number];
    readonly zeroCommitment: () => [number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
