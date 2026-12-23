/** On-chain constants. Mirrors programs/pqcb/src/{instructions/mod.rs,state.rs,error.rs,util.rs}. */
import { address, type Address } from "@solana/kit";

/**
 * Label shown by the CLI and the auditor service's /health response.
 * @hidden
 */
export const PQCB_BADGE = "Proposal · devnet demo · not audited";
/** D-035: proofs are verified by the streaming Plonky3 verifier program, split across transactions. */
export const VERIFICATION_LABEL = "Verification: on-chain Plonky3 verifier (split across transactions)";
/**
 * SPEC §10 fallback label; on devnet too the authorities are plain keypairs (D-021).
 * @hidden
 */
export const AUTHORITY_LABEL = "Authority: classical keypair (demo)";

export const SYSTEM_PROGRAM: Address = address("11111111111111111111111111111111");
export const TOKEN_PROGRAM: Address = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM: Address = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

export const TAG = {
  InitializeMint: 0,
  UpdateMint: 1,
  ConfigureAccount: 2,
  // 3: OpenChannel, removed (D-082): a transfer opens the channel; the program rejects tag 3.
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
  /** D-081. */
  SetInboxPolicy: 18,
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
  /** D-081. */
  InboxPolicySet: 9,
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
  "PendingMismatch",
  "InboxClosed",
  "SenderNotAllowed",
] as const;
export type PqcbErrorName = (typeof ERRORS)[number];

export const FLAG = { frozen: 1, approved: 2, creditsDisabled: 4 } as const;
/** Proof-buffer header: disc 8 | payer 32 | kind 1 | expected 4 | written 4 | refund 32 (D-050). */
export const BUF_HDR = 81;
/** Buffer header v2 discriminator (D-050; v1 was "pqcbPBUF"). */
export const BUF_DISC = "pqcbPBF2";
/** Offset of a buffer's refund address (getProgramAccounts memcmp, D-050). */
export const BUF_REFUND_OFFSET = 49;
export const MAX_PENDING = 8;
/** Reserved zero bytes in a ConfidentialAccount (D-042). */
export const ACCT_RESERVED = 15;
/** ConfidentialAccount layout v3 discriminator (Stage 4: decryptable_state D-080, inbox policy D-081). */
export const ACCT_DISC = "pqcbACC3";
/** ConfidentialAccount bytes (layout v3). */
export const ACCT_LEN = 700;
/** Encrypted balance opening: nonce 12 ‖ AES-256-GCM(b u64 ‖ r 8×u32) ‖ tag 16 (D-080). */
export const DECRYPTABLE_STATE_LEN = 68;
/** Inbox policies (D-081). */
export const INBOX_POLICY = { open: 0, allowList: 1, closed: 2 } as const;
export type InboxPolicy = keyof typeof INBOX_POLICY;
/** Allowlist entries per account (D-081). */
export const ALLOWLIST_LEN = 4;
export const VIEW_PK_LEN = 1216;
// Chunk sizes are no longer constants: Sender.room measures the most that fits the cluster's
// transaction size from a real serialization (D-040; was 1,000 legacy / 3,800 v1, D-012, D-021).
