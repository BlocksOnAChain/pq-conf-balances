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

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process_instruction);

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
        #[cfg(feature = "test-forge")]
        tag::TEST_FORGE_COMMITMENT => test_forge::process(program_id, accounts, rest),
        _ => Err(error::PqcbError::InvalidInstruction.into()),
    }
}
