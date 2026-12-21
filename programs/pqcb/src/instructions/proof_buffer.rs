//! Chunked uploads.
//!
//! The client creates the buffer account itself (SystemProgram.createAccount, owner = this
//! program, space = 49 + len) because a CPI may allocate at most 10 KiB (DECISIONS D-012).
//!
//! InitProofBuffer   data: kind u8 | expected_len u32 | refund [32]
//!                   accounts: 0 payer (s) | 1 buffer (w)
//! WriteProofChunk   data: offset u32 | bytes   accounts: 0 payer (s) | 1 buffer (w)
//! CloseProofBuffer  data: -                    accounts: 0 payer or refund (s) | 1 buffer (w) | 2 refund (w)
//!
//! Refund (D-050): the funding wallet, fixed at Init. It may close the buffer and nothing else
//! (writes need the payer). Every close, here or in the instruction that consumes the buffer,
//! sends the rent to the refund address, so a lost one-click session key never strands it.

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;

pub fn init(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let kind = r.u8()?;
    let expected_len = r.u32()?;
    let refund = Pubkey::new_from_array(r.b32()?);
    let it = &mut accounts.iter();
    let payer = next(it)?;
    let buf = next(it)?;
    signer(payer)?;
    owned(buf, program_id)?;
    let mut d = buf.try_borrow_mut_data()?;
    if d[..8] != [0u8; 8] {
        return Err(PqcbError::InvalidAccount.into());
    }
    // A buffer that refunds to itself could never be closed.
    if expected_len as usize > MAX_BUFFER_DATA || d.len() < BUF_HDR + expected_len as usize || kind > buffer_kind::CHANNEL || refund == *buf.key {
        return Err(PqcbError::InvalidInstruction.into());
    }
    BufferHeader { payer: *payer.key, kind, expected_len, written_len: 0, refund }.store(&mut d);
    Ok(())
}

pub fn write(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let offset = r.u32()? as usize;
    let bytes = r.rest();
    let it = &mut accounts.iter();
    let payer = next(it)?;
    let buf = next(it)?;
    signer(payer)?;
    owned(buf, program_id)?;
    let mut d = buf.try_borrow_mut_data()?;
    let mut h = BufferHeader::load(&d)?;
    if h.payer != *payer.key {
        return Err(PqcbError::Unauthorized.into());
    }
    let end = offset.checked_add(bytes.len()).ok_or(PqcbError::InvalidInstruction)?;
    if end > h.expected_len as usize {
        return Err(PqcbError::InvalidInstruction.into());
    }
    d[BUF_HDR + offset..BUF_HDR + end].copy_from_slice(bytes);
    // Chunks are written in any order (in parallel); completion is tracked as total bytes
    // written. Overlapping writes could reach the total with gaps; the gap would only make the
    // proof hash differ, so verification fails safely.
    h.written_len = h.written_len.saturating_add(bytes.len() as u32);
    h.store(&mut d);
    Ok(())
}

pub fn close(program_id: &Pubkey, accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let it = &mut accounts.iter();
    let who = next(it)?;
    let buf = next(it)?;
    let dest = next(it)?;
    signer(who)?;
    owned(buf, program_id)?;
    let h = BufferHeader::load(&buf.try_borrow_data()?)?;
    if *who.key != h.payer && *who.key != h.refund {
        return Err(PqcbError::Unauthorized.into());
    }
    close_buffer(buf, dest, &h.refund)
}
