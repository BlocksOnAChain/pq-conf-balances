//! Deposit: move underlying tokens into the vault; the amount is public and is added to the
//! account's public `pending_deposits`, folded into C by the next Apply. D += amount.
//! data: amount u64
//! accounts: 0 owner (s) | 1 mint_config (w) | 2 account (w) | 3 source token account (w)
//!           | 4 underlying mint | 5 vault (w) | 6 token program

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let amount = Rd::new(data).u64()?;
    let it = &mut accounts.iter();
    let owner = next(it)?;
    let mint_cfg = next(it)?;
    let acct = next(it)?;
    let source = next(it)?;
    let underlying = next(it)?;
    let vault = next(it)?;
    let token_program = next(it)?;
    signer(owner)?;
    check_token_program(token_program)?;
    let mut m = load_mint(mint_cfg, program_id)?;
    let mut a = load_acct(acct, program_id, mint_cfg.key)?;
    if a.owner != *owner.key {
        return Err(PqcbError::Unauthorized.into());
    }
    if *vault.key != m.vault || *underlying.key != m.underlying_mint {
        return Err(PqcbError::WrongMint.into());
    }
    if a.frozen() {
        return Err(PqcbError::AccountFrozen.into());
    }
    if !a.approved() {
        return Err(PqcbError::NotApproved.into());
    }
    a.pending_deposits = a.pending_deposits.checked_add(amount).ok_or(PqcbError::Overflow)?;
    m.deposits_total = m.deposits_total.checked_add(amount).ok_or(PqcbError::Overflow)?;
    transfer_checked(token_program, source, underlying, vault, owner, amount, m.decimals, None)?;
    save_acct(acct, &a)?;
    save_mint(mint_cfg, &m)?;
    emit(crate::util::event::DEPOSITED, &[acct.key.as_ref(), &amount.to_le_bytes(), &a.pending_deposits.to_le_bytes()]);
    Ok(())
}
