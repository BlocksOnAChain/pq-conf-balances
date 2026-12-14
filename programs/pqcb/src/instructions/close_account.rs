//! CloseAccount (Token-2022: EmptyAccount + close). Allowed only when the balance commitment is
//! the public opening H(0, 0) (reached by withdrawing everything with r' = 0) and nothing is
//! pending. Reveals only that the balance is zero.
//! accounts: 0 owner (s) | 1 account (w) | 2 destination for rent (w)

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let it = &mut accounts.iter();
    let owner = next(it)?;
    let acct = next(it)?;
    let dest = next(it)?;
    signer(owner)?;
    owned(acct, program_id)?;
    let a = ConfidentialAccount::load(&acct.try_borrow_data()?)?;
    if a.owner != *owner.key {
        return Err(PqcbError::Unauthorized.into());
    }
    if a.c != ZERO_COMMITMENT || a.pending_count != 0 || a.pending_deposits != 0 {
        return Err(PqcbError::NotEmpty.into());
    }
    let l = acct.lamports();
    **acct.try_borrow_mut_lamports()? = 0;
    **dest.try_borrow_mut_lamports()? = dest.lamports().checked_add(l).ok_or(PqcbError::Overflow)?;
    acct.try_borrow_mut_data()?[..8].copy_from_slice(&[0u8; 8]);
    Ok(())
}
