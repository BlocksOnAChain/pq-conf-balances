//! pqcb: PQ Confidential Balances program. Proposal · devnet demo · not audited.
//!
//! Wraps an SPL / Token-2022 mint. Balances are Poseidon2 hash commitments; every change is
//! proved by a Plonky3 STARK built on the client. See SPEC.md section 4.

pub mod error;
pub mod instructions;
pub mod state;
pub mod util;
pub mod verifier;

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use instructions::*;

// Same as `solana_program::entrypoint!(process_instruction)` (solana-program-entrypoint 3.1.1,
// lib.rs:125-139), except that a non-SUCCESS result is passed to `log_error` before it is
// returned (D-032). Successful instructions run the same code and use the same compute
// units; checked by replaying the LiteSVM flow test against both builds (PQCB_AB_SO, tests/flow.rs).
#[cfg(not(feature = "no-entrypoint"))]
mod entrypoint {
    use solana_program::{entrypoint::SUCCESS, program_error::ProgramError};

    /// # Safety
    #[no_mangle]
    pub unsafe extern "C" fn entrypoint(input: *mut u8) -> u64 {
        let (program_id, accounts, instruction_data) = unsafe { solana_program::entrypoint::deserialize(input) };
        let raw = match super::process_instruction(program_id, &accounts, instruction_data) {
            Ok(()) => SUCCESS,
            Err(error) => error.into(),
        };
        if raw != SUCCESS {
            log_error(raw);
        }
        raw
    }

    /// Failure path only: one line such as `Program log: Error: CapExceeded (5)`, so explorers
    /// show the name next to `custom program error: 0x5`. Every `Custom` code this program
    /// returns is a `PqcbError` (error.rs, `From<PqcbError> for ProgramError`); other errors are
    /// not logged. Cold and out of line so the success path is not reshaped around it.
    #[cold]
    #[inline(never)]
    fn log_error(raw: u64) {
        if let ProgramError::Custom(code) = ProgramError::from(raw) {
            solana_program::msg!("Error: {} ({})", crate::error::PqcbError::name(code), code);
        }
    }

    solana_program::custom_heap_default!();
    solana_program::custom_panic_default!();
}

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (&t, rest) = data.split_first().ok_or(error::PqcbError::InvalidInstruction)?;
    match t {
        tag::INITIALIZE_MINT => initialize_mint::process(program_id, accounts, rest),
        tag::UPDATE_MINT => update_mint::process(program_id, accounts, rest),
        tag::CONFIGURE_ACCOUNT => configure_account::process(program_id, accounts, rest),
        tag::OPEN_CHANNEL => open_channel::process(program_id, accounts, rest),
        tag::OPEN_AUDITOR_CHANNEL => open_auditor_channel::process(program_id, accounts, rest),
        tag::APPROVE_ACCOUNT => approve_account::process(program_id, accounts, rest),
        tag::CLOSE_ACCOUNT => close_account::process(program_id, accounts, rest),
        tag::DEPOSIT => deposit::process(program_id, accounts, rest),
        tag::APPLY_PENDING_BALANCE => apply_pending_balance::process(program_id, accounts, rest),
        tag::TRANSFER => transfer::process(program_id, accounts, rest),
        tag::WITHDRAW => withdraw::process(program_id, accounts, rest),
        tag::ENABLE_CONFIDENTIAL_CREDITS => credits::process(program_id, accounts, true),
        tag::DISABLE_CONFIDENTIAL_CREDITS => credits::process(program_id, accounts, false),
        tag::INIT_PROOF_BUFFER => proof_buffer::init(program_id, accounts, rest),
        tag::WRITE_PROOF_CHUNK => proof_buffer::write(program_id, accounts, rest),
        tag::CLOSE_PROOF_BUFFER => proof_buffer::close(program_id, accounts, rest),
        tag::FREEZE => freeze::process(program_id, accounts, true),
        tag::THAW => freeze::process(program_id, accounts, false),
        tag::SET_INBOX_POLICY => set_inbox_policy::process(program_id, accounts, rest),
        #[cfg(feature = "test-forge")]
        tag::TEST_FORGE_COMMITMENT => test_forge::process(program_id, accounts, rest),
        _ => Err(error::PqcbError::InvalidInstruction.into()),
    }
}
