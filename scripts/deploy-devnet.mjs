#!/usr/bin/env node
// Deploy (first deploy only) an SBF program to Solana DEVNET with the upgradeable loader (loader v3),
// built from @solana/kit instead of the `solana program deploy` CLI.
//
// Why: devnet only accepts SBPF v3 deployments (D-021), and the Agave 3.1.14 CLI in this kit cannot
// parse an SBPF v3 ELF ("Failed to parse ELF file: invalid file header"). The loader itself is
// what checks the ELF on-chain, so a client that just writes the bytes works.
//
// Usage: PQCB_RPC=<devnet rpc url> node scripts/deploy-devnet.mjs <program.so> <program-keypair.json> <payer-and-authority.json>
//
// Instruction layouts: solana-loader-v3-interface `instruction.rs` (InitializeBuffer = 0,
// Write = 1 {offset: u32, bytes: Vec<u8>}, DeployWithMaxDataLen = 2 {max_data_len: u64}); account
// sizes: program 36, buffer 37 + len, programdata 45 + len.
// Proposal · devnet demo · not audited. Refuses anything that is not devnet (genesis hash check).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(repo, "sdk/package.json"));
const kit = await import(require.resolve("@solana/kit"));
const {
  AccountRole, address, appendTransactionMessageInstructions, createKeyPairSignerFromBytes, createSolanaRpc, createTransactionMessage,
  getAddressEncoder, getBase64EncodedWireTransaction, getProgramDerivedAddress, getSignatureFromTransaction, pipe,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners, generateKeyPairSigner,
} = kit;

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSTEM = address("11111111111111111111111111111111");
const RENT = address("SysvarRent111111111111111111111111111111111");
const CLOCK = address("SysvarC1ock11111111111111111111111111111111");
const CHUNK = 1000;

const [soPath, programKeyPath, payerPath] = process.argv.slice(2);
if (!soPath || !programKeyPath || !payerPath || !process.env.PQCB_RPC) {
  console.error("usage: PQCB_RPC=<devnet rpc> node scripts/deploy-devnet.mjs <program.so> <program-keypair.json> <payer.json>");
  process.exit(2);
}
const rpc = createSolanaRpc(process.env.PQCB_RPC);
if ((await rpc.getGenesisHash().send()) !== DEVNET_GENESIS) throw new Error("refusing: RPC is not devnet");

const elf = new Uint8Array(readFileSync(soPath));
const kp = (f) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(f, "utf8"))));
const program = await kp(programKeyPath);
const payer = await kp(payerPath);
const buffer = await generateKeyPairSigner();
const [programData] = await getProgramDerivedAddress({ programAddress: LOADER, seeds: [getAddressEncoder().encode(program.address)] });

const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; };
const cat = (...a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const createAccount = (from, to, lamports, space, owner) => ({
  programAddress: SYSTEM,
  accounts: [{ address: from.address, role: AccountRole.WRITABLE_SIGNER, signer: from }, { address: to.address, role: AccountRole.WRITABLE_SIGNER, signer: to }],
  data: cat(u32(0), u64(lamports), u64(space), getAddressEncoder().encode(owner)),
});

const existing = await rpc.getAccountInfo(program.address, { encoding: "base64" }).send();
if (existing.value) throw new Error(`program ${program.address} already exists; this script only does first deploys`);

const rentOf = async (n) => BigInt(await rpc.getMinimumBalanceForRentExemption(BigInt(n)).send());
const bufferLen = 37 + elf.length;
const [bufferRent, programRent, programDataRent] = await Promise.all([rentOf(bufferLen), rentOf(36), rentOf(45 + elf.length)]);
const before = (await rpc.getBalance(payer.address).send()).value;
const writes = Math.ceil(elf.length / CHUNK);
console.log(`program      ${program.address}`);
console.log(`programdata  ${programData}`);
console.log(`elf          ${elf.length} bytes, ${writes} write txs`);
console.log(`rent         buffer ${bufferRent} (refunded at deploy) + program ${programRent} + programdata ${programDataRent} lamports`);
console.log(`payer        ${payer.address} balance ${before} lamports`);
// Peak need: the buffer rent is held until DeployWithMaxDataLen, which drains the buffer to the payer
// before it pays the programdata rent (solana-bpf-loader-program 4.4.1 src/lib.rs:282-288), so the payer
// needs max(buffer, programdata) + program rent + fees, not their sum (D-037).
const peak = (bufferRent > programDataRent ? bufferRent : programDataRent) + programRent + BigInt((writes + 10) * 5000);
if (before < peak) throw new Error(`payer cannot cover deploy cost (needs ${peak} lamports at peak)`);

async function send(ixs) {
  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const msg = pipe(createTransactionMessage({ version: "legacy" }), (m) => setTransactionMessageFeePayerSigner(payer, m), (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m), (m) => appendTransactionMessageInstructions(ixs, m));
  const tx = await signTransactionMessageWithSigners(msg);
  const wire = getBase64EncodedWireTransaction(tx);
  const sig = getSignatureFromTransaction(tx);
  for (let attempt = 0; attempt < 90; attempt++) {
    if (attempt % 10 === 0) await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
    await new Promise((r) => setTimeout(r, 1000));
    const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st?.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err, (_k, v) => (typeof v === "bigint" ? String(v) : v))}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
  }
  throw new Error(`tx ${sig} not confirmed`);
}

// 1. Buffer account + InitializeBuffer (authority = payer)
const s1 = await send([
  createAccount(payer, buffer, bufferRent, bufferLen, LOADER),
  { programAddress: LOADER, accounts: [{ address: buffer.address, role: AccountRole.WRITABLE }, { address: payer.address, role: AccountRole.READONLY }], data: u32(0) },
]);
console.log(`buffer       ${buffer.address} (${s1})`);

// 2. Write chunks, 6 at a time
const offsets = Array.from({ length: writes }, (_, i) => i * CHUNK);
let next = 0, done = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < offsets.length) {
    const o = offsets[next++];
    const bytes = elf.subarray(o, Math.min(o + CHUNK, elf.length));
    await send([{ programAddress: LOADER, accounts: [{ address: buffer.address, role: AccountRole.WRITABLE }, { address: payer.address, role: AccountRole.READONLY_SIGNER, signer: payer }], data: cat(u32(1), u32(o), u64(bytes.length), bytes) }]);
    if (++done % 20 === 0 || done === writes) console.log(`  wrote ${done}/${writes}`);
  }
}));

// 3. Program account + DeployWithMaxDataLen (the loader verifies the ELF here)
const s3 = await send([
  createAccount(payer, program, programRent, 36, LOADER),
  {
    programAddress: LOADER,
    accounts: [
      { address: payer.address, role: AccountRole.WRITABLE_SIGNER, signer: payer },
      { address: programData, role: AccountRole.WRITABLE },
      { address: program.address, role: AccountRole.WRITABLE },
      { address: buffer.address, role: AccountRole.WRITABLE },
      { address: RENT, role: AccountRole.READONLY },
      { address: CLOCK, role: AccountRole.READONLY },
      { address: SYSTEM, role: AccountRole.READONLY },
      { address: payer.address, role: AccountRole.READONLY_SIGNER, signer: payer },
    ],
    data: cat(u32(2), u64(elf.length)),
  },
]);
const after = (await rpc.getBalance(payer.address).send()).value;
console.log(`deployed     ${program.address} (${s3})`);
console.log(`cost         ${before - after} lamports (payer now ${after})`);
