// A WriteProofChunk carrying V1_CHUNK_BYTES must fit one v1 transaction (4,096 bytes), and one
// carrying LEGACY_CHUNK_BYTES must fit a legacy transaction (1,232 bytes). Offline: no RPC.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendTransactionMessageInstructions, createTransactionMessage, generateKeyPairSigner, getBase64EncodedWireTransaction, pipe,
  setTransactionMessageComputeUnitLimit, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit, signTransactionMessageWithSigners,
} from "@solana/kit";
import { LEGACY_CHUNK_BYTES, V1_CHUNK_BYTES, V1_LOADED_ACCOUNTS_DATA_LIMIT, V1_MAX_CU, writeProofChunkIx } from "../dist/index.js";

async function size(version, chunk) {
  const payer = await generateKeyPairSigner();
  const buffer = await generateKeyPairSigner();
  const program = (await generateKeyPairSigner()).address;
  const ix = writeProofChunkIx(program, payer, buffer.address, 90_000, new Uint8Array(chunk).fill(7));
  let m = pipe(
    createTransactionMessage({ version }),
    (x) => setTransactionMessageFeePayerSigner(payer, x),
    (x) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1n }, x),
    (x) => appendTransactionMessageInstructions([ix], x),
  );
  if (version === 1) m = setTransactionMessageLoadedAccountsDataSizeLimit(V1_LOADED_ACCOUNTS_DATA_LIMIT, setTransactionMessageComputeUnitLimit(V1_MAX_CU, m));
  const tx = await signTransactionMessageWithSigners(m);
  return Buffer.from(getBase64EncodedWireTransaction(tx), "base64").length;
}

test("v1 chunk fits 4,096 bytes", async () => {
  const n = await size(1, V1_CHUNK_BYTES);
  assert.ok(n <= 4096, `v1 chunk tx is ${n} bytes`);
  console.log(`v1 WriteProofChunk(${V1_CHUNK_BYTES} B) = ${n} bytes`);
});
test("legacy chunk fits 1,232 bytes", async () => {
  const n = await size("legacy", LEGACY_CHUNK_BYTES);
  assert.ok(n <= 1232, `legacy chunk tx is ${n} bytes`);
  console.log(`legacy WriteProofChunk(${LEGACY_CHUNK_BYTES} B) = ${n} bytes`);
});
