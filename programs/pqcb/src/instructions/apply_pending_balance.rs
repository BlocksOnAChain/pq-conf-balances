//! ApplyPendingBalance: fold the first `n` pending notes and `deposit` of the pending deposits into C.
//! data: c_old [32] | c_new [32] | n u8 | deposit u64 | decryptable_state [68] (D-080, bound through ctx, D-079)
//! accounts: 0 mint_config | 1 account (w) | 2 verify session (w, owner = mint verifier) | 3 session authority (s,w) | 4 verifier program
//!           | 5 session refund address (w): receives the session rent (D-050)
//!
//! The proof's public note commitments are the account's stored `pending[0..n]` (zeros after), so
//! the proof covers exactly the oldest `n` pending notes in arrival order. Notes and deposits that
//! arrive after the proof was made stay pending for the next Apply (DECISIONS D-042).

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;
use crate::verifier::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let c_old = r.b32()?;
    let c_new = r.b32()?;
    let n = r.u8()? as usize;
    let deposit = r.u64()?;
    let dstate: [u8; DECRYPTABLE_STATE_LEN] = r.take(DECRYPTABLE_STATE_LEN)?.try_into().unwrap();
    let it = &mut accounts.iter();
    let mint_cfg = next(it)?;
    let acct = next(it)?;
    let sess = next(it)?;
    let authority = next(it)?;
    let verifier_prog = next(it)?;
    let refund = next(it)?;
    let m = load_mint(mint_cfg, program_id)?;
    let mut a = load_acct(acct, program_id, mint_cfg.key)?;
    if a.frozen() {
        return Err(PqcbError::AccountFrozen.into());
    }
    if c_old != a.c {
        return Err(PqcbError::StaleCommitment.into());
    }
    if n as u64 > a.pending_count || deposit > a.pending_deposits {
        return Err(PqcbError::PendingMismatch.into());
    }
    if !canonical(&c_new) {
        return Err(PqcbError::InvalidCommitment.into());
    }
    let ctx = ctx_digest(program_id, &m.underlying_mint, buffer_kind::APPLY, acct.key, 0, &ctx_aux(&dstate, &[], &[]));
    // Public values: C_old, C_new, K, cm_1..cm_8 (stored pending[0..n], then zeros), deposit limbs, ctx.
    let mut pubs = Vec::with_capacity(100 * 4);
    pubs.extend_from_slice(&a.c);
    pubs.extend_from_slice(&c_new);
    pubs.extend_from_slice(&a.k);
    for (i, slot) in a.pending.iter().enumerate() {
        pubs.extend_from_slice(if i < n { slot } else { &[0u8; 32] });
    }
    pubs.extend_from_slice(&limbs_bytes(deposit));
    pubs.extend_from_slice(&ctx);
    consume_session(sess, authority, refund, verifier_prog, &m.verifier, buffer_kind::APPLY, &pubs)?;

    a.c = c_new;
    a.decryptable_state = dstate;
    a.consume_pending(n)?;
    a.pending_deposits -= deposit;
    save_acct(acct, &a)?;
    emit(event::APPLIED, &[acct.key.as_ref(), &c_old, &c_new, &[n as u8], &deposit.to_le_bytes()]);
    Ok(())
}
