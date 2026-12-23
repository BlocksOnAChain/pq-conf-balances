//! One file per instruction. Instruction data = 1-byte tag followed by the fields documented
//! in each file (little-endian).

pub mod apply_pending_balance;
pub mod approve_account;
pub mod close_account;
pub mod configure_account;
pub mod credits;
pub mod deposit;
pub mod freeze;
pub mod initialize_mint;
pub mod open_auditor_channel;
pub mod proof_buffer;
pub mod set_inbox_policy;
#[cfg(feature = "test-forge")]
pub mod test_forge;
pub mod transfer;
pub mod update_mint;
pub mod withdraw;

pub mod tag {
    pub const INITIALIZE_MINT: u8 = 0;
    pub const UPDATE_MINT: u8 = 1;
    pub const CONFIGURE_ACCOUNT: u8 = 2;
    // 3 was OpenChannel (removed, D-082): a channel opens only inside a Transfer, through its
    // proof. The tag stays unused so the other tags keep their numbers; it is rejected as
    // InvalidInstruction.
    pub const REMOVED_OPEN_CHANNEL: u8 = 3;
    pub const OPEN_AUDITOR_CHANNEL: u8 = 4;
    pub const APPROVE_ACCOUNT: u8 = 5;
    pub const CLOSE_ACCOUNT: u8 = 6;
    pub const DEPOSIT: u8 = 7;
    pub const APPLY_PENDING_BALANCE: u8 = 8;
    pub const TRANSFER: u8 = 9;
    pub const WITHDRAW: u8 = 10;
    pub const ENABLE_CONFIDENTIAL_CREDITS: u8 = 11;
    pub const DISABLE_CONFIDENTIAL_CREDITS: u8 = 12;
    pub const INIT_PROOF_BUFFER: u8 = 13;
    pub const WRITE_PROOF_CHUNK: u8 = 14;
    pub const CLOSE_PROOF_BUFFER: u8 = 15;
    pub const FREEZE: u8 = 16;
    pub const THAW: u8 = 17;
    /// D-081.
    pub const SET_INBOX_POLICY: u8 = 18;
    /// Test-only build (feature "test-forge").
    pub const TEST_FORGE_COMMITMENT: u8 = 200;
}
