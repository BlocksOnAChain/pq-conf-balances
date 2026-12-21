//! TEST-ONLY, never deployed. Logs `sol_log_data(fields)` for instruction data made of fields,
//! each `u16 LE length ‖ bytes`. Anyone can deploy a program like this, so a log line that starts
//! with "pqcb" proves nothing unless the pqcb program wrote it (sdk/src/events.ts, D-046).

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, log::sol_log_data, program_error::ProgramError, pubkey::Pubkey};

solana_program::entrypoint!(process_instruction);

pub fn process_instruction(_program_id: &Pubkey, _accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut fields: Vec<&[u8]> = Vec::new();
    let mut i = 0;
    while i < data.len() {
        let n = u16::from_le_bytes(data.get(i..i + 2).ok_or(ProgramError::InvalidInstructionData)?.try_into().unwrap()) as usize;
        fields.push(data.get(i + 2..i + 2 + n).ok_or(ProgramError::InvalidInstructionData)?);
        i += 2 + n;
    }
    sol_log_data(&fields);
    Ok(())
}
