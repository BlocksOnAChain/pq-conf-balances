//! UpdateMint: rotate the auditor epoch / key hash, change the rate limit.
//! data: auditor_epoch u32 | auditor_key_hash [32] | rate_limit_bps u16
//! accounts: 0 authority (s) | 1 mint_config (w)
//! SPEC asks for a timelocked authority; on localnet this is a plain keypair (DECISIONS D-012).

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let epoch = r.u32()?;
    let key_hash = r.b32()?;
    let bps = r.u16()?;
    let it = &mut accounts.iter();
    let authority = next(it)?;
    let mint_cfg = next(it)?;
    signer(authority)?;
    let mut m = load_mint(mint_cfg, program_id)?;
    if m.authority != *authority.key {
        return Err(PqcbError::Unauthorized.into());
    }
    if epoch < m.auditor_epoch || bps > 10_000 {
        return Err(PqcbError::InvalidInstruction.into());
    }
    m.auditor_epoch = epoch;
    m.auditor_key_hash = key_hash;
    m.rate_limit_bps = bps;
    save_mint(mint_cfg, &m)
}
