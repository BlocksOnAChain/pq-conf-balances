/**
 * The Rust/WASM core (prover/src/lib.rs compiled with wasm-bindgen). The SDK only depends on
 * this interface; Node loads `wasm/node`, browsers load `wasm/web` inside a Web Worker.
 */
export interface ProofOut {
  readonly proof: Uint8Array;
  readonly pubs: Uint8Array;
  free?(): void;
}

export interface PqcbCore {
  newSeed(): Uint8Array;
  seedToWords(seed: Uint8Array): string;
  wordsToSeed(words: string): Uint8Array;
  spendKey(seed: Uint8Array): Uint32Array;
  spendKeyCommitment(sk: Uint32Array): Uint8Array;
  auditorKey(seed: Uint8Array, mint: Uint8Array, epoch: number): Uint32Array;
  auditorKeyCommitment(ka: Uint32Array): Uint8Array;
  viewPublicKey(seed: Uint8Array): Uint8Array;
  randomElems(): Uint32Array;
  encapsulate(recipientPk: Uint8Array): Uint8Array;
  decapsulate(seed: Uint8Array, ct: Uint8Array): Uint8Array;
  chainAt(chain0: Uint8Array, n: number): Uint8Array;
  sealNote(chain0: Uint8Array, n: number, v: bigint, rO: Uint32Array, cm: Uint8Array): Uint8Array;
  sealedIndex(sealed: Uint8Array): number;
  openNote(chain0: Uint8Array, sealed: Uint8Array, cm: Uint8Array): Uint32Array;
  sealAuditorChannel(auditorPk: Uint8Array, ka: Uint32Array, aad: Uint8Array): Uint8Array;
  openAuditorChannel(auditorSeed: Uint8Array, payload: Uint8Array, aad: Uint8Array): Uint32Array;
  auditorDecrypt(ka: Uint32Array, cOld: Uint8Array, ct: Uint32Array): Uint32Array;
  splitShares(secret: Uint8Array): Uint8Array;
  combineShares(a: Uint8Array, b: Uint8Array): Uint8Array;
  commitBalance(b: bigint, r: Uint32Array): Uint8Array;
  commitNote(v: bigint, r: Uint32Array): Uint8Array;
  zeroCommitment(): Uint8Array;
  keccak(data: Uint8Array): Uint8Array;
  ctxDigest(program: Uint8Array, underlyingMint: Uint8Array, kind: number, bound: Uint8Array, epoch: number): Uint8Array;
  /** `[nb, nr, section offsets...]` of a proof, for the on-chain streaming verifier (D-035). */
  proofSections(proof: Uint8Array): Uint32Array;
  proveTransfer(sk: Uint32Array, b: bigint, r: Uint32Array, v: bigint, rNew: Uint32Array, rO: Uint32Array, ka: Uint32Array, ctx: Uint8Array): ProofOut;
  proveApply(
    sk: Uint32Array,
    b: bigint,
    r: Uint32Array,
    rNew: Uint32Array,
    cms: Uint8Array,
    vs: BigUint64Array,
    rs: Uint32Array,
    known: Uint8Array,
    deposit: bigint,
    ctx: Uint8Array,
  ): ProofOut;
  proveWithdraw(sk: Uint32Array, b: bigint, r: Uint32Array, v: bigint, rNew: Uint32Array, ctx: Uint8Array): ProofOut;
  verify(kind: string, proof: Uint8Array, pubs: Uint8Array): boolean;
  proofConfig(): string;
}

/** Decode [v_lo, v_hi, r × 8] returned by openNote / auditorDecrypt. */
export function decodeAmountAndRand(x: Uint32Array): { v: bigint; r: Uint32Array } {
  return { v: BigInt(x[0]!) | (BigInt(x[1]!) << 32n), r: x.slice(2, 10) };
}
