//! TEST-ONLY (feature "test-forge"; never in the default build). Overwrites an account's
//! balance commitment C without a proof, simulating a soundness bug that mints hidden value.
//! Used to show that the auditor's supply reconciliation flags the forged balance.
//! data: c_new [32]
//! accounts: 0 owner (s) | 1 account (w)

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let c_new = r.b32()?;
    let it = &mut accounts.iter();
    let owner = next(it)?;
    let acct = next(it)?;
    signer(owner)?;
    owned(acct, program_id)?;
    let mut a = ConfidentialAccount::load(&acct.try_borrow_data()?)?;
    if a.owner != *owner.key {
        return Err(PqcbError::Unauthorized.into());
    }
    a.c = c_new;
    save_acct(acct, &a)
}
