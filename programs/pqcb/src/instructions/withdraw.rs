//! Withdraw: replace C and release tokens from the vault.
//! data: c_old [32] | c_new [32] | amount u64
//! accounts: 0 mint_config (w) | 1 account (w) | 2 proof buffer (w) | 3 payer (w)
//!           | 4 instructions sysvar | 5 vault (w) | 6 vault authority PDA | 7 destination token (w)
//!           | 8 underlying mint | 9 token program
//!
//! Order of checks: stale commitment, then the unconditional limits (cap W + v <= D, rate limit)
//! BEFORE the proof is examined, so the limits hold even against a forged proof.

use solana_program::{
    account_info::AccountInfo, clock::Clock, entrypoint::ProgramResult, pubkey::Pubkey, sysvar::Sysvar,
};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;
use crate::verifier::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let c_old = r.b32()?;
    let c_new = r.b32()?;
    let amount = r.u64()?;
    let it = &mut accounts.iter();
    let mint_cfg = next(it)?;
    let acct = next(it)?;
    let buf = next(it)?;
    let payer = next(it)?;
    let ix_sysvar = next(it)?;
    let vault = next(it)?;
    let vault_auth = next(it)?;
    let dest = next(it)?;
    let underlying = next(it)?;
    let token_program = next(it)?;
    check_token_program(token_program)?;
    let mut m = load_mint(mint_cfg, program_id)?;
    let mut a = load_acct(acct, program_id, mint_cfg.key)?;
    if *vault.key != m.vault || *underlying.key != m.underlying_mint {
        return Err(PqcbError::WrongMint.into());
    }
    let (va, _) = vault_authority(program_id, mint_cfg.key);
    if va != *vault_auth.key {
        return Err(PqcbError::InvalidAccount.into());
    }
    if a.frozen() {
        return Err(PqcbError::AccountFrozen.into());
    }
    if c_old != a.c {
        return Err(PqcbError::StaleCommitment.into());
    }
    // Layer 1: pool cap, unconditional.
    let new_w = m.withdrawals_total.checked_add(amount).ok_or(PqcbError::CapExceeded)?;
    if new_w > m.deposits_total {
        return Err(PqcbError::CapExceeded.into());
    }
    // Layer 1b: rate limit, a share of the pool per window.
    let now = Clock::get()?.unix_timestamp;
    if now >= m.window_start + RATE_WINDOW_SECS {
        m.window_start = now;
        m.withdrawn_in_window = 0;
    }
    let pool = (m.deposits_total - m.withdrawals_total) as u128;
    let limit = (pool * m.rate_limit_bps as u128 / 10_000) as u64;
    let in_window = m.withdrawn_in_window.checked_add(amount).ok_or(PqcbError::RateLimited)?;
    if in_window > limit {
        return Err(PqcbError::RateLimited.into());
    }
    if !canonical(&c_new) {
        return Err(PqcbError::InvalidCommitment.into());
    }
    let (buf_payer, proof_hash) = buffer_digest(buf, program_id, buffer_kind::WITHDRAW)?;
    let ctx = ctx_digest(program_id, &m.underlying_mint, buffer_kind::WITHDRAW, dest.key, 0);
    // Public values: C_old, C_new, K, v limbs, ctx.
    let mut pubs = Vec::with_capacity(36 * 4);
    pubs.extend_from_slice(&a.c);
    pubs.extend_from_slice(&c_new);
    pubs.extend_from_slice(&a.k);
    pubs.extend_from_slice(&limbs_bytes(amount));
    pubs.extend_from_slice(&ctx);
    let msg = attestation_message_from_hash(program_id, buffer_kind::WITHDRAW, &proof_hash, &pubs);
    check_attestation(ix_sysvar, &m.attestor, &msg)?;

    a.c = c_new;
    m.withdrawals_total = new_w;
    m.withdrawn_in_window = in_window;
    save_acct(acct, &a)?;
    save_mint(mint_cfg, &m)?;
    let seeds: &[&[u8]] = &[b"vault", mint_cfg.key.as_ref(), &[m.vault_bump]];
    transfer_checked(token_program, vault, underlying, dest, vault_auth, amount, m.decimals, Some(seeds))?;
    emit(event::WITHDRAWN, &[acct.key.as_ref(), &amount.to_le_bytes(), dest.key.as_ref(), &c_old, &c_new]);
    close_buffer(buf, payer, &buf_payer)
}
