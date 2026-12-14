//! ApproveAccount (only meaningful when the mint requires approval).
//! accounts: 0 authority (s) | 1 mint_config | 2 account (w)

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::FLAG_APPROVED;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let it = &mut accounts.iter();
    let authority = next(it)?;
    let mint_cfg = next(it)?;
    let acct = next(it)?;
    signer(authority)?;
    let m = load_mint(mint_cfg, program_id)?;
    if m.authority != *authority.key {
        return Err(PqcbError::Unauthorized.into());
    }
    let mut a = load_acct(acct, program_id, mint_cfg.key)?;
    a.flags |= FLAG_APPROVED;
    save_acct(acct, &a)
}
