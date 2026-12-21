//! OpenChannel: log a hybrid-KEM ciphertext (ML-KEM-768 ct 1088 B + X25519 ephemeral 32 B)
//! from a sender to a recipient, once per counterparty. Payload comes from a CHANNEL buffer.
//! accounts: 0 owner of `from` (s) | 1 from account | 2 to account | 3 buffer (w)
//!           | 4 buffer refund address (w): receives the buffer rent (D-050)

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let it = &mut accounts.iter();
    let owner = next(it)?;
    let from = next(it)?;
    let to = next(it)?;
    let buf = next(it)?;
    let refund = next(it)?;
    signer(owner)?;
    owned(from, program_id)?;
    owned(to, program_id)?;
    let f = ConfidentialAccount::load(&from.try_borrow_data()?)?;
    let t = ConfidentialAccount::load(&to.try_borrow_data()?)?;
    if f.owner != *owner.key {
        return Err(PqcbError::Unauthorized.into());
    }
    if f.mint != t.mint {
        return Err(PqcbError::WrongMint.into());
    }
    let (buf_refund, payload) = read_buffer(buf, program_id, buffer_kind::CHANNEL)?;
    emit(event::CHANNEL_OPENED, &[from.key.as_ref(), to.key.as_ref(), &payload]);
    close_buffer(buf, refund, &buf_refund)
}
