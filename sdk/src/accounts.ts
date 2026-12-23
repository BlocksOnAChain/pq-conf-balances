/** Account layouts and PDAs. Mirrors programs/pqcb/src/state.rs and util.rs. */
import { getProgramDerivedAddress, type Address } from "@solana/kit";
import { ACCT_DISC, ACCT_RESERVED, ALLOWLIST_LEN, ATA_PROGRAM, DECRYPTABLE_STATE_LEN, FLAG, INBOX_POLICY, MAX_PENDING, TOKEN_PROGRAM, type InboxPolicy } from "./constants.js";
import { addrBytes, Reader } from "./bytes.js";

const te = new TextEncoder();

export interface MintConfig {
  version: number;
  underlyingMint: Address;
  vault: Address;
  depositsTotal: bigint;
  withdrawalsTotal: bigint;
  rateLimitBps: number;
  windowStart: bigint;
  withdrawnInWindow: bigint;
  auditorEpoch: number;
  auditorKeyHash: Uint8Array;
  freezeAuthority: Address;
  vkHash: Uint8Array[];
  requiresApproval: boolean;
  bump: number;
  authority: Address;
  /** Streaming verifier program whose Verified sessions the mint accepts (D-035). */
  verifier: Address;
  vaultBump: number;
  decimals: number;
}

export interface ConfidentialAccount {
  mint: Address;
  owner: Address;
  c: Uint8Array;
  k: Uint8Array;
  viewingKeyHash: Uint8Array;
  a: Uint8Array;
  auditorEpoch: number;
  pendingCount: bigint;
  appliedCount: bigint;
  pendingDeposits: bigint;
  flags: number;
  frozen: boolean;
  approved: boolean;
  creditsDisabled: boolean;
  bump: number;
  /** Always 0 until lanes exist (D-042). */
  lane: number;
  /** Stored pending note commitments in arrival order; entry i has pending index appliedCount + i (D-042). */
  pending: Uint8Array[];
  /** Encrypted opening (b, r) of `c`, written with every change of `c`; all zeros before the first (D-080). */
  decryptableState: Uint8Array;
  /** Who may send notes to this account (D-081). */
  inboxPolicy: InboxPolicy;
  /** Owner wallets admitted under the AllowList policy (D-081). */
  allowlist: Address[];
}

function disc(d: Uint8Array, s: string) {
  const want = te.encode(s);
  if (d.length < 8 || !want.every((x, i) => d[i] === x)) throw new Error(`pqcb: not a ${s} account`);
}

export function decodeMintConfig(data: Uint8Array): MintConfig {
  disc(data, "pqcbMINT");
  const r = new Reader(data.subarray(8));
  return {
    version: r.u8(),
    underlyingMint: r.addr(),
    vault: r.addr(),
    depositsTotal: r.u64(),
    withdrawalsTotal: r.u64(),
    rateLimitBps: r.u16(),
    windowStart: r.i64(),
    withdrawnInWindow: r.u64(),
    auditorEpoch: r.u32(),
    auditorKeyHash: r.b32(),
    freezeAuthority: r.addr(),
    vkHash: [r.b32(), r.b32(), r.b32()],
    requiresApproval: r.u8() !== 0,
    bump: r.u8(),
    authority: r.addr(),
    verifier: r.addr(),
    vaultBump: r.u8(),
    decimals: r.u8(),
  };
}

export function decodeConfidentialAccount(data: Uint8Array): ConfidentialAccount {
  disc(data, ACCT_DISC); // layout v3 (Stage 4); v2 ("pqcbACC2") and v1 ("pqcbACCT") accounts belong to older program ids
  const r = new Reader(data.subarray(8));
  const a = {
    mint: r.addr(),
    owner: r.addr(),
    c: r.b32(),
    k: r.b32(),
    viewingKeyHash: r.b32(),
    a: r.b32(),
    auditorEpoch: r.u32(),
    pendingCount: r.u64(),
    appliedCount: r.u64(),
    pendingDeposits: r.u64(),
    flags: r.u8(),
    bump: r.u8(),
    lane: r.u8(),
  };
  r.take(ACCT_RESERVED);
  const slots = Array.from({ length: MAX_PENDING }, () => r.b32());
  if (a.pendingCount > BigInt(MAX_PENDING)) throw new Error("pqcb: invalid pending count");
  const decryptableState = r.take(DECRYPTABLE_STATE_LEN).slice();
  const policy = r.u8();
  const allowCount = r.u8();
  const list = Array.from({ length: ALLOWLIST_LEN }, () => r.addr());
  const inboxPolicy = (Object.keys(INBOX_POLICY) as InboxPolicy[]).find((k) => INBOX_POLICY[k] === policy);
  if (!inboxPolicy || allowCount > ALLOWLIST_LEN) throw new Error("pqcb: invalid inbox policy");
  return { ...a, pending: slots.slice(0, Number(a.pendingCount)), decryptableState, inboxPolicy, allowlist: list.slice(0, allowCount), frozen: (a.flags & FLAG.frozen) !== 0, approved: (a.flags & FLAG.approved) !== 0, creditsDisabled: (a.flags & FLAG.creditsDisabled) !== 0 };
}

export async function mintConfigAddress(programId: Address, underlyingMint: Address): Promise<Address> {
  const [a] = await getProgramDerivedAddress({ programAddress: programId, seeds: [te.encode("mint"), addrBytes(underlyingMint)] });
  return a;
}

export async function vaultAuthorityAddress(programId: Address, mintConfig: Address): Promise<Address> {
  const [a] = await getProgramDerivedAddress({ programAddress: programId, seeds: [te.encode("vault"), addrBytes(mintConfig)] });
  return a;
}

export async function confidentialAccountAddress(programId: Address, mintConfig: Address, owner: Address): Promise<Address> {
  const [a] = await getProgramDerivedAddress({ programAddress: programId, seeds: [te.encode("acct"), addrBytes(mintConfig), addrBytes(owner)] });
  return a;
}

/** Associated token account (classic SPL Token). */
export async function associatedTokenAddress(owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM): Promise<Address> {
  const [a] = await getProgramDerivedAddress({ programAddress: ATA_PROGRAM, seeds: [addrBytes(owner), addrBytes(tokenProgram), addrBytes(mint)] });
  return a;
}

/** SPL token account amount (offset 64). */
export function tokenAmount(data: Uint8Array): bigint {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
}
