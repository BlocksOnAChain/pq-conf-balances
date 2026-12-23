use solana_program::program_error::ProgramError;

/// Program errors (custom codes). SPEC section 4 names plus a few housekeeping ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum PqcbError {
    StaleCommitment = 0,
    ProofInvalid = 1,
    BufferIncomplete = 2,
    WrongMint = 3,
    WrongRecipient = 4,
    CapExceeded = 5,
    RateLimited = 6,
    AccountFrozen = 7,
    NotApproved = 8,
    ConfidentialCreditsDisabled = 9,
    EpochMismatch = 10,
    PendingFull = 11,
    InvalidInstruction = 12,
    InvalidAccount = 13,
    Unauthorized = 14,
    NotEmpty = 15,
    InvalidCommitment = 16,
    Overflow = 17,
    /// Apply asked for more pending notes or deposits than the account holds (D-042).
    PendingMismatch = 18,
    /// The recipient's inbox policy is Closed (D-080).
    InboxClosed = 19,
    /// The recipient's inbox policy is AllowList and the sender's owner is not on it (D-080).
    SenderNotAllowed = 20,
}

impl PqcbError {
    pub fn name(code: u32) -> &'static str {
        const NAMES: [&str; 21] = [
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
        ];
        NAMES.get(code as usize).copied().unwrap_or("Unknown")
    }
}

impl From<PqcbError> for ProgramError {
    fn from(e: PqcbError) -> Self {
        ProgramError::Custom(e as u32)
    }
}
