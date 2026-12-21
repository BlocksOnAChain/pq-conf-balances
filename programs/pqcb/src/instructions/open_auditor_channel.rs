//! OpenAuditorChannel: once per auditor epoch, log the hybrid-KEM ciphertext that delivers k_a to
//! the auditor and store the auditor key commitment A = H(k_a).
//! data: A [32] | epoch u32
//! accounts: 0 owner (s) | 1 mint_config | 2 account (w) | 3 buffer (w)
//!           | 4 buffer refund address (w): receives the buffer rent (D-050)

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;
use crate::verifier::canonical;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let a_commit = r.b32()?;
    let epoch = r.u32()?;
    if !canonical(&a_commit) {
        return Err(PqcbError::InvalidCommitment.into());
    }
    let it = &mut accounts.iter();
    let owner = next(it)?;
    let mint_cfg = next(it)?;
    let acct = next(it)?;
    let buf = next(it)?;
    let refund = next(it)?;
    signer(owner)?;
    let m = load_mint(mint_cfg, program_id)?;
    let mut a = load_acct(acct, program_id, mint_cfg.key)?;
    if a.owner != *owner.key {
        return Err(PqcbError::Unauthorized.into());
    }
    if epoch != m.auditor_epoch {
        return Err(PqcbError::EpochMismatch.into());
    }
    let (buf_refund, payload) = read_buffer(buf, program_id, buffer_kind::CHANNEL)?;
    a.a = a_commit;
    a.auditor_epoch = epoch;
    save_acct(acct, &a)?;
    emit(event::AUDITOR_CHANNEL_OPENED, &[acct.key.as_ref(), &epoch.to_le_bytes(), &a_commit, &payload]);
    close_buffer(buf, refund, &buf_refund)
}
