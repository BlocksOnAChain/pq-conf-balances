//! Transfer: replace the sender's C, store cm in the recipient's next pending slot (D-042), log payloads.
//! data: c_old [32] | c_new [32] | cm [32] | ct_aud [48] | recipient [32]
//!       | decryptable_state [68] (sender's new encrypted opening, D-079) | payload_len u16 | payload
//! accounts: 0 mint_config | 1 sender account (w) | 2 recipient account (w) | 3 verify session (w, owner = mint verifier)
//!           | 4 session authority (s,w)
//!           | 5 verifier program | 6 session refund address (w): receives the session rent (D-050)
//!           | optional (D-081): 7 CHANNEL buffer (w) | 8 its refund address (w)
//!
//! With the optional buffer, the transfer opens the sender → recipient channel itself: the buffer's
//! payload is bound through ctx as `channel`, logged as ChannelOpened before Transferred, and the
//! buffer is closed to its refund address. The proof authorises it; no owner signature is needed.
//!
//! `c_old` and `recipient` are the values the proof was made for; they are checked against the
//! accounts first so a replay reports StaleCommitment and a redirect reports WrongRecipient.
//! Every other non-proof byte (decryptable_state, payload) is bound through ctx (D-078): the proof
//! is valid only for exactly these bytes, so they cannot be swapped after proving.
//! The recipient's inbox policy is checked before the proof is examined (D-080).

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, program_error::ProgramError, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;
use crate::verifier::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let c_old = r.b32()?;
    let c_new = r.b32()?;
    let cm = r.b32()?;
    let ct: [u8; 48] = r.take(48)?.try_into().unwrap();
    let claimed_recipient = Pubkey::new_from_array(r.b32()?);
    let dstate: [u8; DECRYPTABLE_STATE_LEN] = r.take(DECRYPTABLE_STATE_LEN)?.try_into().unwrap();
    let plen = r.u16()? as usize;
    let payload = r.take(plen)?;

    let it = &mut accounts.iter();
    let mint_cfg = next(it)?;
    let sender = next(it)?;
    let recipient = next(it)?;
    let sess = next(it)?;
    let authority = next(it)?;
    let verifier_prog = next(it)?;
    let refund = next(it)?;
    let chan = match (it.next(), it.next()) {
        (Some(buf), Some(buf_dest)) => Some((buf, buf_dest)),
        (None, None) => None,
        _ => return Err(ProgramError::NotEnoughAccountKeys),
    };
    let m = load_mint(mint_cfg, program_id)?;
    let mut s = load_acct(sender, program_id, mint_cfg.key)?;
    let mut t = load_acct(recipient, program_id, mint_cfg.key)?;
    if sender.key == recipient.key {
        return Err(PqcbError::InvalidAccount.into());
    }
    if s.frozen() || t.frozen() {
        return Err(PqcbError::AccountFrozen.into());
    }
    if !s.approved() || !t.approved() {
        return Err(PqcbError::NotApproved.into());
    }
    if t.credits_disabled() {
        return Err(PqcbError::ConfidentialCreditsDisabled.into());
    }
    if s.auditor_epoch != m.auditor_epoch {
        return Err(PqcbError::EpochMismatch.into());
    }
    if c_old != s.c {
        return Err(PqcbError::StaleCommitment.into());
    }
    if claimed_recipient != *recipient.key {
        return Err(PqcbError::WrongRecipient.into());
    }
    t.admits(&s.owner)?;
    if t.pending_count >= MAX_PENDING {
        return Err(PqcbError::PendingFull.into());
    }
    if !canonical(&c_new) || !canonical(&cm) || !canonical(&ct) {
        return Err(PqcbError::InvalidCommitment.into());
    }

    // Public values in circuit order: C_old, C_new, K, cm, A, ct_aud, ctx.
    let channel = match chan {
        Some((buf, _)) => Some(read_buffer(buf, program_id, buffer_kind::CHANNEL)?),
        None => None,
    };
    let aux = ctx_aux(&dstate, payload, channel.as_ref().map_or(&[][..], |(_, c)| c.as_slice()));
    let ctx = ctx_digest(program_id, &m.underlying_mint, buffer_kind::TRANSFER, recipient.key, m.auditor_epoch, &aux);
    let mut pubs = Vec::with_capacity(60 * 4);
    pubs.extend_from_slice(&s.c);
    pubs.extend_from_slice(&c_new);
    pubs.extend_from_slice(&s.k);
    pubs.extend_from_slice(&cm);
    pubs.extend_from_slice(&s.a);
    pubs.extend_from_slice(&ct);
    pubs.extend_from_slice(&ctx);
    consume_session(sess, authority, refund, verifier_prog, &m.verifier, buffer_kind::TRANSFER, &pubs)?;

    let pending_index = t.applied_count + t.pending_count;
    s.c = c_new;
    s.decryptable_state = dstate;
    t.push_pending(cm)?;
    save_acct(sender, &s)?;
    save_acct(recipient, &t)?;
    if let (Some((buf, buf_dest)), Some((buf_refund, ch))) = (chan, channel.as_ref()) {
        emit(event::CHANNEL_OPENED, &[sender.key.as_ref(), recipient.key.as_ref(), ch]);
        close_buffer(buf, buf_dest, buf_refund)?;
    }
    emit(
        event::TRANSFERRED,
        &[sender.key.as_ref(), recipient.key.as_ref(), &c_old, &c_new, &cm, &pending_index.to_le_bytes(), &ct, payload],
    );
    Ok(())
}
