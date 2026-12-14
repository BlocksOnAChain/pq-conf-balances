//! Enable / DisableConfidentialCredits.
//! accounts: 0 owner (s) | 1 account (w)

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], enable: bool) -> ProgramResult {
    let it = &mut accounts.iter();
    let owner = next(it)?;
    let acct = next(it)?;
    signer(owner)?;
    owned(acct, program_id)?;
    let mut a = ConfidentialAccount::load(&acct.try_borrow_data()?)?;
    if a.owner != *owner.key {
        return Err(PqcbError::Unauthorized.into());
    }
    if enable {
        a.flags &= !FLAG_CREDITS_DISABLED;
    } else {
        a.flags |= FLAG_CREDITS_DISABLED;
    }
    save_acct(acct, &a)
}
