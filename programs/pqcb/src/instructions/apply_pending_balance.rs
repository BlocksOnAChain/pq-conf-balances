//! ApplyPendingBalance: fold all pending notes (up to 8) and pending deposits into C.
//! data: c_old [32] | c_new [32] | n u8 | cm_1..cm_n [n * 32]
//! accounts: 0 mint_config | 1 account (w) | 2 proof buffer (w) | 3 payer (w) | 4 instructions sysvar
//!
//! The program recomputes the Keccak pending chain over cm_1..cm_n and requires it to equal the
//! stored P (DECISIONS D-008). Unused slots are zero in the public inputs.

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, keccak, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;
use crate::verifier::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let c_old = r.b32()?;
    let c_new = r.b32()?;
    let n = r.u8()? as usize;
    if n as u64 > MAX_PENDING {
        return Err(PqcbError::InvalidInstruction.into());
    }
    let mut cms = Vec::with_capacity(n);
    for _ in 0..n {
        cms.push(r.b32()?);
    }
    let it = &mut accounts.iter();
    let mint_cfg = next(it)?;
    let acct = next(it)?;
    let buf = next(it)?;
    let payer = next(it)?;
    let ix_sysvar = next(it)?;
    let m = load_mint(mint_cfg, program_id)?;
    let mut a = load_acct(acct, program_id, mint_cfg.key)?;
    if a.frozen() {
        return Err(PqcbError::AccountFrozen.into());
    }
    if c_old != a.c {
        return Err(PqcbError::StaleCommitment.into());
    }
    if n as u64 != a.pending_count {
        return Err(PqcbError::InvalidInstruction.into());
    }
    let mut p = [0u8; 32];
    for cm in &cms {
        p = keccak::hashv(&[&p, cm]).to_bytes();
    }
    if p != a.p {
        return Err(PqcbError::InvalidCommitment.into());
    }
    if !canonical(&c_new) || cms.iter().any(|c| !canonical(c)) {
        return Err(PqcbError::InvalidCommitment.into());
    }
    let (buf_payer, proof_hash) = buffer_digest(buf, program_id, buffer_kind::APPLY)?;
    let ctx = ctx_digest(program_id, &m.underlying_mint, buffer_kind::APPLY, acct.key, 0);
    // Public values: C_old, C_new, K, cm_1..cm_8, deposit limbs, ctx.
    let mut pubs = Vec::with_capacity(100 * 4);
    pubs.extend_from_slice(&a.c);
    pubs.extend_from_slice(&c_new);
    pubs.extend_from_slice(&a.k);
    for i in 0..MAX_PENDING as usize {
        pubs.extend_from_slice(cms.get(i).unwrap_or(&[0u8; 32]));
    }
    pubs.extend_from_slice(&limbs_bytes(a.pending_deposits));
    pubs.extend_from_slice(&ctx);
    let msg = attestation_message_from_hash(program_id, buffer_kind::APPLY, &proof_hash, &pubs);
    check_attestation(ix_sysvar, &m.attestor, &msg)?;

    let deposit = a.pending_deposits;
    a.c = c_new;
    a.p = [0u8; 32];
    a.applied_count += a.pending_count;
    a.pending_count = 0;
    a.pending_deposits = 0;
    save_acct(acct, &a)?;
    emit(event::APPLIED, &[acct.key.as_ref(), &c_old, &c_new, &[n as u8], &deposit.to_le_bytes()]);
    close_buffer(buf, payer, &buf_payer)
}
