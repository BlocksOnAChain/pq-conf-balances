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
  /** Stateless pair secret chain_0 = HKDF(seed, "pqcb/pair/v2" ‖ mint ‖ from ‖ to ‖ toViewingKeyHash) (D-045). */
  pairSecret(seed: Uint8Array, mint: Uint8Array, from: Uint8Array, to: Uint8Array, toVkHash: Uint8Array): Uint8Array;
  /** Channel payload (1,169 bytes, logged as ChannelOpened by a transfer): version ‖ X-Wing ct ‖ AES-256-GCM(chain_0), bound to (mint, from, to). */
  sealChannel(recipientPk: Uint8Array, chain0: Uint8Array, mint: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array;
  /** chain_0 from a channel payload addressed to `seed`'s viewing key; throws otherwise. */
  openChannel(seed: Uint8Array, payload: Uint8Array, mint: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array;
  chainAt(chain0: Uint8Array, n: number): Uint8Array;
  sealNote(chain0: Uint8Array, n: number, v: bigint, rO: Uint32Array, cm: Uint8Array): Uint8Array;
  sealedIndex(sealed: Uint8Array): number;
  openNote(chain0: Uint8Array, sealed: Uint8Array, cm: Uint8Array): Uint32Array;
  /** Per-note key k_n = HKDF(chain_n, "pqcb/msg/v2" ‖ cm): the single-transfer disclosure key (D-046). */
  noteKey(chain0: Uint8Array, n: number, cm: Uint8Array): Uint8Array;
  openNoteWithKey(kn: Uint8Array, sealed: Uint8Array, cm: Uint8Array): Uint32Array;
  sealAuditorChannel(auditorPk: Uint8Array, ka: Uint32Array, aad: Uint8Array): Uint8Array;
  openAuditorChannel(auditorSeed: Uint8Array, payload: Uint8Array, aad: Uint8Array): Uint32Array;
  auditorDecrypt(ka: Uint32Array, cOld: Uint8Array, ct: Uint32Array): Uint32Array;
  splitShares(secret: Uint8Array): Uint8Array;
  combineShares(a: Uint8Array, b: Uint8Array): Uint8Array;
  commitBalance(b: bigint, r: Uint32Array): Uint8Array;
  commitNote(v: bigint, r: Uint32Array): Uint8Array;
  zeroCommitment(): Uint8Array;
  keccak(data: Uint8Array): Uint8Array;
  /** ctx public value, label "pqcb/ctx/v2" (D-079); `aux` = ctxAux(...) of the instruction's other non-proof bytes. */
  ctxDigest(program: Uint8Array, underlyingMint: Uint8Array, kind: number, bound: Uint8Array, epoch: number, aux: Uint8Array): Uint8Array;
  /** keccak256("pqcb/ctx-aux/v2" ‖ len‖decryptableState ‖ len‖payload ‖ len‖channel) (D-079). */
  ctxAux(decryptableState: Uint8Array, payload: Uint8Array, channel: Uint8Array): Uint8Array;
  /** 68-byte decryptable_state for the opening (b, r) of `c`, under HKDF(seed, "pqcb/balance/v1" ‖ account) (D-080). */
  sealBalance(seed: Uint8Array, account: Uint8Array, c: Uint8Array, b: bigint, r: Uint32Array): Uint8Array;
  /** [b_lo, b_hi, r × 8] from a decryptable_state; throws unless it decrypts under `seed` and opens `c` (D-080). */
  openBalance(seed: Uint8Array, account: Uint8Array, c: Uint8Array, state: Uint8Array): Uint32Array;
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
  /** vk label of a proof kind (D-068): parameters, queries, salt, random codewords, challenge degree, AIR revision. */
  vkLabel(kind: "transfer" | "apply" | "withdraw"): string;
  /** keccak256("pqcb/vk/v2/{kind}/{vkLabel(kind)}"): the value a mint stores in MintConfig.vk_hash. */
  vkHash(kind: "transfer" | "apply" | "withdraw"): Uint8Array;
}

/** Decode [v_lo, v_hi, r × 8] returned by openNote / openNoteWithKey / auditorDecrypt. */
export function decodeAmountAndRand(x: Uint32Array): { v: bigint; r: Uint32Array } {
  return { v: BigInt(x[0]!) | (BigInt(x[1]!) << 32n), r: x.slice(2, 10) };
}
