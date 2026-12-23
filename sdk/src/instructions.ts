/**
 * Instruction builders for the pqcb program. Data = 1-byte tag + little-endian fields; account
 * order matches the doc comment at the top of each programs/pqcb/src/instructions/*.rs file.
 */
import { AccountRole, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { ALLOWLIST_LEN, BUF_HDR, DECRYPTABLE_STATE_LEN, INBOX_POLICY, SYSTEM_PROGRAM, TAG, TOKEN_PROGRAM, type InboxPolicy } from "./constants.js";
import { addrBytes, concat, u16, u32, u64, u8 } from "./bytes.js";

type Meta = Instruction["accounts"] extends readonly (infer M)[] | undefined ? M : never;

const ro = (address: Address): Meta => ({ address, role: AccountRole.READONLY });
const w = (address: Address): Meta => ({ address, role: AccountRole.WRITABLE });
const s = (signer: TransactionSigner): Meta => ({ address: signer.address, role: AccountRole.READONLY_SIGNER, signer }) as Meta;
const ws = (signer: TransactionSigner): Meta => ({ address: signer.address, role: AccountRole.WRITABLE_SIGNER, signer }) as Meta;

function checkState(d: Uint8Array): Uint8Array {
  if (d.length !== DECRYPTABLE_STATE_LEN) throw new Error(`pqcb: decryptable state must be ${DECRYPTABLE_STATE_LEN} bytes`);
  return d;
}

function ix(programId: Address, data: Uint8Array, accounts: Meta[]): Instruction {
  return { programAddress: programId, accounts, data };
}

// ------------------------------------------------------------------ system / token helpers

/** SystemProgram::CreateAccount (instruction index 0). */
export function createAccountIx(payer: TransactionSigner, newAccount: TransactionSigner, lamports: bigint, space: number, owner: Address): Instruction {
  return ix(SYSTEM_PROGRAM, concat(u32(0), u64(lamports), u64(BigInt(space)), addrBytes(owner)), [ws(payer), ws(newAccount)]);
}

/** Ed25519 precompile instruction with one signature; all offsets refer to this instruction. */
// ------------------------------------------------------------------ pqcb instructions

export interface InitializeMintArgs {
  payer: TransactionSigner;
  authority: TransactionSigner;
  mintConfig: Address;
  underlyingMint: Address;
  vault: Address;
  rateLimitBps: number;
  auditorEpoch: number;
  auditorKeyHash: Uint8Array;
  freezeAuthority: Address;
  /** The streaming verifier program whose Verified sessions this mint accepts (D-035). */
  verifier: Address;
  vkHash: Uint8Array; // 96 bytes
  requiresApproval: boolean;
}

export function initializeMintIx(programId: Address, a: InitializeMintArgs): Instruction {
  const data = concat(
    u8(TAG.InitializeMint),
    u16(a.rateLimitBps),
    u32(a.auditorEpoch),
    a.auditorKeyHash,
    addrBytes(a.freezeAuthority),
    addrBytes(a.verifier),
    a.vkHash,
    u8(a.requiresApproval ? 1 : 0),
  );
  return ix(programId, data, [ws(a.payer), s(a.authority), w(a.mintConfig), ro(a.underlyingMint), ro(a.vault), ro(SYSTEM_PROGRAM)]);
}

export function updateMintIx(programId: Address, authority: TransactionSigner, mintConfig: Address, auditorEpoch: number, auditorKeyHash: Uint8Array, rateLimitBps: number): Instruction {
  return ix(programId, concat(u8(TAG.UpdateMint), u32(auditorEpoch), auditorKeyHash, u16(rateLimitBps)), [s(authority), w(mintConfig)]);
}

export function configureAccountIx(programId: Address, payer: TransactionSigner, owner: TransactionSigner, mintConfig: Address, account: Address, keyBuffer: Address, k: Uint8Array): Instruction {
  return ix(programId, concat(u8(TAG.ConfigureAccount), k), [ws(payer), s(owner), ro(mintConfig), w(account), w(keyBuffer), ro(SYSTEM_PROGRAM)]);
}

/** `refund`: the channel buffer's recorded refund address, which receives its rent (D-050). */
export function openChannelIx(programId: Address, owner: TransactionSigner, from: Address, to: Address, buffer: Address, refund: Address): Instruction {
  return ix(programId, u8(TAG.OpenChannel), [s(owner), ro(from), ro(to), w(buffer), w(refund)]);
}

/** `refund`: the channel buffer's recorded refund address, which receives its rent (D-050). */
export function openAuditorChannelIx(programId: Address, owner: TransactionSigner, mintConfig: Address, account: Address, buffer: Address, refund: Address, a: Uint8Array, epoch: number): Instruction {
  return ix(programId, concat(u8(TAG.OpenAuditorChannel), a, u32(epoch)), [s(owner), ro(mintConfig), w(account), w(buffer), w(refund)]);
}

export function approveAccountIx(programId: Address, authority: TransactionSigner, mintConfig: Address, account: Address): Instruction {
  return ix(programId, u8(TAG.ApproveAccount), [s(authority), ro(mintConfig), w(account)]);
}

export function closeAccountIx(programId: Address, owner: TransactionSigner, account: Address, destination: Address): Instruction {
  return ix(programId, u8(TAG.CloseAccount), [s(owner), w(account), w(destination)]);
}

export function depositIx(programId: Address, owner: TransactionSigner, mintConfig: Address, account: Address, source: Address, underlyingMint: Address, vault: Address, amount: bigint, tokenProgram: Address = TOKEN_PROGRAM): Instruction {
  return ix(programId, concat(u8(TAG.Deposit), u64(amount)), [s(owner), w(mintConfig), w(account), w(source), ro(underlyingMint), w(vault), ro(tokenProgram)]);
}

/** The verify session the proof-bearing instructions consume (D-035). */
export interface SessionArgs {
  /** Verify session account (owned by the verifier program), Verified for this statement. */
  session: Address;
  /** The session's authority (signs). */
  authority: TransactionSigner;
  /** The streaming verifier program (== MintConfig.verifier). */
  verifier: Address;
  /** The session's recorded refund address, which receives its rent on Consume (D-050). Default: the authority. */
  refund?: Address;
}

const refundOf = (v: SessionArgs) => v.refund ?? v.authority.address;

/**
 * Apply the oldest `n` stored pending notes and `deposit` of the pending deposits (D-042).
 * `decryptableState`: the account's new encrypted opening (D-080), bound through ctx (D-079).
 */
export function applyPendingBalanceIx(programId: Address, mintConfig: Address, account: Address, v: SessionArgs, cOld: Uint8Array, cNew: Uint8Array, n: number, deposit: bigint, decryptableState: Uint8Array): Instruction {
  return ix(programId, concat(u8(TAG.ApplyPendingBalance), cOld, cNew, u8(n), u64(deposit), checkState(decryptableState)), [ro(mintConfig), w(account), w(v.session), ws(v.authority), ro(v.verifier), w(refundOf(v))]);
}

export interface TransferIxArgs extends SessionArgs {
  mintConfig: Address;
  sender: Address;
  recipient: Address;
  /** The recipient the proof was made for (normally == recipient). */
  claimedRecipient?: Address;
  cOld: Uint8Array;
  cNew: Uint8Array;
  cm: Uint8Array;
  ctAud: Uint8Array; // 48 bytes
  /** The sender's new encrypted opening (D-080), bound through ctx (D-079). */
  decryptableState: Uint8Array;
  /** The recipient's sealed note, bound through ctx (D-079). */
  payload: Uint8Array;
  /**
   * D-082: a CHANNEL buffer holding the sealed chain_0 for a first transfer to this recipient,
   * and the refund address it records. The transfer logs ChannelOpened and closes the buffer;
   * the proof binds the buffer's bytes through ctx, so no owner signature is needed.
   */
  channelBuffer?: Address;
  channelRefund?: Address;
}

export function transferIx(programId: Address, a: TransferIxArgs): Instruction {
  const data = concat(u8(TAG.Transfer), a.cOld, a.cNew, a.cm, a.ctAud, addrBytes(a.claimedRecipient ?? a.recipient), checkState(a.decryptableState), u16(a.payload.length), a.payload);
  const accounts = [ro(a.mintConfig), w(a.sender), w(a.recipient), w(a.session), ws(a.authority), ro(a.verifier), w(refundOf(a))];
  if ((a.channelBuffer === undefined) !== (a.channelRefund === undefined)) throw new Error("pqcb: channelBuffer and channelRefund go together");
  if (a.channelBuffer && a.channelRefund) accounts.push(w(a.channelBuffer), w(a.channelRefund));
  return ix(programId, data, accounts);
}

export interface WithdrawIxArgs extends SessionArgs {
  mintConfig: Address;
  account: Address;
  vault: Address;
  vaultAuthority: Address;
  destination: Address;
  underlyingMint: Address;
  tokenProgram?: Address;
  cOld: Uint8Array;
  cNew: Uint8Array;
  amount: bigint;
  /** The account's new encrypted opening (D-080), bound through ctx (D-079). */
  decryptableState: Uint8Array;
}

export function withdrawIx(programId: Address, a: WithdrawIxArgs): Instruction {
  return ix(programId, concat(u8(TAG.Withdraw), a.cOld, a.cNew, u64(a.amount), checkState(a.decryptableState)), [
    w(a.mintConfig),
    w(a.account),
    w(a.session),
    ws(a.authority),
    ro(a.verifier),
    w(a.vault),
    ro(a.vaultAuthority),
    w(a.destination),
    ro(a.underlyingMint),
    ro(a.tokenProgram ?? TOKEN_PROGRAM),
    w(refundOf(a)),
  ]);
}

/**
 * SetInboxPolicy (D-081): `allow` = owner wallets admitted under "allowList" (at most
 * ALLOWLIST_LEN; empty for "open" and "closed"). Authorised by the owner's Ed25519 signature.
 */
export function setInboxPolicyIx(programId: Address, owner: TransactionSigner, account: Address, policy: InboxPolicy, allow: readonly Address[] = []): Instruction {
  if (allow.length > ALLOWLIST_LEN || (policy !== "allowList" && allow.length > 0)) throw new Error(`pqcb: an allowlist holds at most ${ALLOWLIST_LEN} entries, and only with the "allowList" policy`);
  return ix(programId, concat(u8(TAG.SetInboxPolicy), u8(INBOX_POLICY[policy]), u8(allow.length), ...allow.map(addrBytes)), [s(owner), w(account)]);
}

export function setCreditsIx(programId: Address, owner: TransactionSigner, account: Address, enable: boolean): Instruction {
  return ix(programId, u8(enable ? TAG.EnableConfidentialCredits : TAG.DisableConfidentialCredits), [s(owner), w(account)]);
}

export function freezeIx(programId: Address, freezeAuthority: TransactionSigner, mintConfig: Address, account: Address, freeze: boolean): Instruction {
  return ix(programId, u8(freeze ? TAG.Freeze : TAG.Thaw), [s(freezeAuthority), ro(mintConfig), w(account)]);
}

/** `refund`: where the buffer's rent goes when it is closed; may also close it (D-050). Default: the payer. */
export function initProofBufferIx(programId: Address, payer: TransactionSigner, buffer: Address, kind: number, len: number, refund: Address = payer.address): Instruction {
  return ix(programId, concat(u8(TAG.InitProofBuffer), u8(kind), u32(len), addrBytes(refund)), [s(payer), w(buffer)]);
}

export function writeProofChunkIx(programId: Address, payer: TransactionSigner, buffer: Address, offset: number, bytes: Uint8Array): Instruction {
  return ix(programId, concat(u8(TAG.WriteProofChunk), u32(offset), bytes), [s(payer), w(buffer)]);
}

/** Signed by the buffer's payer or its refund address; the rent goes to `refund`, which must be the recorded one (D-050). */
export function closeProofBufferIx(programId: Address, signer: TransactionSigner, buffer: Address, refund: Address = signer.address): Instruction {
  return ix(programId, u8(TAG.CloseProofBuffer), [ws(signer), w(buffer), w(refund)]);
}

export const bufferSpace = (len: number) => BUF_HDR + len;
