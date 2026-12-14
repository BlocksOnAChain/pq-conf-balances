/** Minimal classic SPL Token helpers for the demo (test mint, ATAs, mint-to). */
import { AccountRole, generateKeyPairSigner, type Address, type Instruction, type KeyPairSigner, type TransactionSigner } from "@solana/kit";
import { associatedTokenAddress } from "./accounts.js";
import { ATA_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "./constants.js";
import { addrBytes, concat, u64, u8 } from "./bytes.js";
import { createAccountIx } from "./instructions.js";
import type { Sender } from "./tx.js";

const MINT_LEN = 82;

export function createAtaIx(payer: TransactionSigner, owner: Address, mint: Address, ata: Address): Instruction {
  return {
    programAddress: ATA_PROGRAM,
    accounts: [
      { address: payer.address, role: AccountRole.WRITABLE_SIGNER, signer: payer } as never,
      { address: ata, role: AccountRole.WRITABLE },
      { address: owner, role: AccountRole.READONLY },
      { address: mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
      { address: TOKEN_PROGRAM, role: AccountRole.READONLY },
    ],
    data: u8(1), // CreateIdempotent
  };
}

/** InitializeMint2 (token instruction 20). */
export function initializeMint2Ix(mint: Address, decimals: number, mintAuthority: Address): Instruction {
  return { programAddress: TOKEN_PROGRAM, accounts: [{ address: mint, role: AccountRole.WRITABLE }], data: concat(u8(20), u8(decimals), addrBytes(mintAuthority), u8(0)) };
}

/** MintTo (token instruction 7). */
export function mintToIx(mint: Address, destination: Address, authority: TransactionSigner, amount: bigint): Instruction {
  return {
    programAddress: TOKEN_PROGRAM,
    accounts: [
      { address: mint, role: AccountRole.WRITABLE },
      { address: destination, role: AccountRole.WRITABLE },
      { address: authority.address, role: AccountRole.READONLY_SIGNER, signer: authority } as never,
    ],
    data: concat(u8(7), u64(amount)),
  };
}

/** Create a fresh test mint; the payer is the mint authority. */
export async function createTestMint(sender: Sender, decimals = 6): Promise<{ mint: KeyPairSigner }> {
  const mint = await generateKeyPairSigner();
  const lamports = await sender.rpc.getMinimumBalanceForRentExemption(BigInt(MINT_LEN)).send();
  await sender.send([createAccountIx(sender.payer, mint, lamports, MINT_LEN, TOKEN_PROGRAM), initializeMint2Ix(mint.address, decimals, sender.payer.address)]);
  return { mint };
}

/** Create `owner`'s ATA (idempotent) and mint `amount` into it. Payer = mint authority. */
export async function fundTokens(sender: Sender, mint: Address, owner: Address, amount: bigint): Promise<Address> {
  const ata = await associatedTokenAddress(owner, mint);
  const ixs = [createAtaIx(sender.payer, owner, mint, ata)];
  if (amount > 0n) ixs.push(mintToIx(mint, ata, sender.payer, amount));
  await sender.send(ixs);
  return ata;
}
