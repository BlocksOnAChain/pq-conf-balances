/** On-chain constants. Mirrors programs/pqcb/src/{instructions/mod.rs,state.rs,error.rs,util.rs}. */
import { address, type Address } from "@solana/kit";

export const PQCB_BADGE = "Proposal · devnet demo · not audited";
export const VERIFICATION_LABEL = "Verification: off-chain attestation (demo only)";
/** SPEC §10 fallback label; on devnet too the authorities are plain keypairs (D-021). */
export const AUTHORITY_LABEL = "Authority: classical keypair (demo)";

export const SYSTEM_PROGRAM: Address = address("11111111111111111111111111111111");
export const TOKEN_PROGRAM: Address = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM: Address = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const INSTRUCTIONS_SYSVAR: Address = address("Sysvar1nstructions1111111111111111111111111");
export const ED25519_PROGRAM: Address = address("Ed25519SigVerify111111111111111111111111111");

export const TAG = {
  InitializeMint: 0,
  UpdateMint: 1,
  ConfigureAccount: 2,
  OpenChannel: 3,
  OpenAuditorChannel: 4,
  ApproveAccount: 5,
  CloseAccount: 6,
  Deposit: 7,
  ApplyPendingBalance: 8,
  Transfer: 9,
  Withdraw: 10,
  EnableConfidentialCredits: 11,
  DisableConfidentialCredits: 12,
  InitProofBuffer: 13,
  WriteProofChunk: 14,
  CloseProofBuffer: 15,
  Freeze: 16,
  Thaw: 17,
} as const;

export const BUFFER_KIND = { transfer: 0, apply: 1, withdraw: 2, keys: 3, channel: 4 } as const;
export type ProofKind = "transfer" | "apply" | "withdraw";

export const EVENT = {
  ViewingKeyRegistered: 1,
  ChannelOpened: 2,
  AuditorChannelOpened: 3,
  Deposited: 4,
  Transferred: 5,
  Applied: 6,
  Withdrawn: 7,
  Frozen: 8,
} as const;

/** PqcbError codes (custom program error N). */
export const ERRORS = [
  "StaleCommitment",
  "ProofInvalid",
  "BufferIncomplete",
  "WrongMint",
  "WrongRecipient",
  "CapExceeded",
  "RateLimited",
  "AccountFrozen",
  "NotApproved",
  "ConfidentialCreditsDisabled",
  "EpochMismatch",
  "PendingFull",
  "InvalidInstruction",
  "InvalidAccount",
  "Unauthorized",
  "NotEmpty",
  "InvalidCommitment",
  "Overflow",
] as const;
export type PqcbErrorName = (typeof ERRORS)[number];

export const FLAG = { frozen: 1, approved: 2, creditsDisabled: 4 } as const;
export const BUF_HDR = 49;
export const MAX_PENDING = 8;
export const VIEW_PK_LEN = 1216;
/** Bytes of buffer data per WriteProofChunk in a 1,232-byte legacy transaction (D-012). */
export const LEGACY_CHUNK_BYTES = 1000;
/**
 * Bytes of buffer data per WriteProofChunk in a 4,096-byte v1 transaction (D-021): the largest
 * chunk whose serialized v1 transaction still fits 4,096 bytes (checked by sdk/test).
 */
export const V1_CHUNK_BYTES = 3_800;
