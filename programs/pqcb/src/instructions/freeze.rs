//! Freeze / Thaw. In production the freeze authority is a Falcon-512 Squads smart account; on
//! localnet it is a plain keypair, labelled "Authority: classical keypair (localnet)".
//! accounts: 0 freeze authority (s) | 1 mint_config | 2 account (w)

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::FLAG_FROZEN;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], freeze: bool) -> ProgramResult {
    let it = &mut accounts.iter();
    let auth = next(it)?;
    let mint_cfg = next(it)?;
    let acct = next(it)?;
    signer(auth)?;
    let m = load_mint(mint_cfg, program_id)?;
    if m.freeze_authority != *auth.key {
        return Err(PqcbError::Unauthorized.into());
    }
    let mut a = load_acct(acct, program_id, mint_cfg.key)?;
    if freeze {
        a.flags |= FLAG_FROZEN;
    } else {
        a.flags &= !FLAG_FROZEN;
    }
    save_acct(acct, &a)?;
    emit(event::FROZEN, &[acct.key.as_ref(), &[freeze as u8]]);
    Ok(())
}
