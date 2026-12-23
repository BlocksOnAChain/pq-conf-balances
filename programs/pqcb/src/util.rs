//! Account checks, PDA helpers, buffer access, token CPI, events.

use solana_program::{
    account_info::AccountInfo,
    instruction::{AccountMeta, Instruction},
    log::sol_log_data,
    program::{invoke, invoke_signed},
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    sysvar::Sysvar,
};

use crate::error::PqcbError;
use crate::state::*;

pub const TOKEN_PROGRAM: Pubkey = solana_program::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022_PROGRAM: Pubkey = solana_program::pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

pub mod event {
    pub const VIEWING_KEY_REGISTERED: u8 = 1;
    pub const CHANNEL_OPENED: u8 = 2;
    pub const AUDITOR_CHANNEL_OPENED: u8 = 3;
    pub const DEPOSITED: u8 = 4;
    pub const TRANSFERRED: u8 = 5;
    pub const APPLIED: u8 = 6;
    pub const WITHDRAWN: u8 = 7;
    pub const FROZEN: u8 = 8;
    /// account [32] | policy u8 | allow_count u8 | allowlist (allow_count × 32) (D-081).
    pub const INBOX_POLICY_SET: u8 = 9;
}

pub fn emit(tag: u8, fields: &[&[u8]]) {
    let mut v: Vec<&[u8]> = Vec::with_capacity(fields.len() + 2);
    let t = [tag];
    v.push(b"pqcb");
    v.push(&t);
    v.extend_from_slice(fields);
    sol_log_data(&v);
}

pub fn next<'a, 'b>(it: &mut core::slice::Iter<'a, AccountInfo<'b>>) -> Result<&'a AccountInfo<'b>, ProgramError> {
    it.next().ok_or(ProgramError::NotEnoughAccountKeys)
}

pub fn signer(a: &AccountInfo) -> Result<(), ProgramError> {
    if !a.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    Ok(())
}

pub fn owned(a: &AccountInfo, program_id: &Pubkey) -> Result<(), ProgramError> {
    if a.owner != program_id {
        return Err(PqcbError::InvalidAccount.into());
    }
    Ok(())
}

pub fn mint_pda(program_id: &Pubkey, underlying: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"mint", underlying.as_ref()], program_id)
}
pub fn vault_authority(program_id: &Pubkey, mint_config: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"vault", mint_config.as_ref()], program_id)
}
pub fn account_pda(program_id: &Pubkey, mint_config: &Pubkey, owner: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"acct", mint_config.as_ref(), owner.as_ref()], program_id)
}

pub fn load_mint(a: &AccountInfo, program_id: &Pubkey) -> Result<MintConfig, ProgramError> {
    owned(a, program_id)?;
    MintConfig::load(&a.try_borrow_data()?)
}
pub fn save_mint(a: &AccountInfo, m: &MintConfig) -> Result<(), ProgramError> {
    m.store(&mut a.try_borrow_mut_data()?);
    Ok(())
}
pub fn load_acct(a: &AccountInfo, program_id: &Pubkey, mint_config: &Pubkey) -> Result<ConfidentialAccount, ProgramError> {
    owned(a, program_id)?;
    let acc = ConfidentialAccount::load(&a.try_borrow_data()?)?;
    if acc.mint != *mint_config {
        return Err(PqcbError::WrongMint.into());
    }
    Ok(acc)
}
pub fn save_acct(a: &AccountInfo, c: &ConfidentialAccount) -> Result<(), ProgramError> {
    c.store(&mut a.try_borrow_mut_data()?);
    Ok(())
}

/// Create a PDA account owned by this program.
pub fn create_pda<'a>(
    payer: &AccountInfo<'a>,
    new: &AccountInfo<'a>,
    system: &AccountInfo<'a>,
    program_id: &Pubkey,
    space: usize,
    seeds: &[&[u8]],
) -> Result<(), ProgramError> {
    let lamports = Rent::get()?.minimum_balance(space);
    let ix = solana_system_interface::instruction::create_account(payer.key, new.key, lamports, space as u64, program_id);
    invoke_signed(&ix, &[payer.clone(), new.clone(), system.clone()], &[seeds])
}

/// Read a complete buffer of the expected kind. Returns (refund, data): the rent goes to `refund`
/// when the consuming instruction closes the buffer (D-050).
pub fn read_buffer(buf: &AccountInfo, program_id: &Pubkey, kind: u8) -> Result<(Pubkey, Vec<u8>), ProgramError> {
    owned(buf, program_id)?;
    let data = buf.try_borrow_data()?;
    let h = BufferHeader::load(&data)?;
    if h.kind != kind {
        return Err(PqcbError::InvalidAccount.into());
    }
    if h.written_len < h.expected_len {
        return Err(PqcbError::BufferIncomplete.into());
    }
    Ok((h.refund, data[BUF_HDR..BUF_HDR + h.expected_len as usize].to_vec()))
}

/// Like `read_buffer` but hashes the payload in place (no heap copy: proofs are ~70 KB and
/// the SBF heap is 32 KiB). Returns (refund, keccak(payload)).
pub fn buffer_digest(buf: &AccountInfo, program_id: &Pubkey, kind: u8) -> Result<(Pubkey, [u8; 32]), ProgramError> {
    owned(buf, program_id)?;
    let data = buf.try_borrow_data()?;
    let h = BufferHeader::load(&data)?;
    if h.kind != kind {
        return Err(PqcbError::InvalidAccount.into());
    }
    if h.written_len < h.expected_len {
        return Err(PqcbError::BufferIncomplete.into());
    }
    let end = BUF_HDR.checked_add(h.expected_len as usize).ok_or(PqcbError::Overflow)?;
    if end > data.len() {
        return Err(PqcbError::InvalidAccount.into());
    }
    Ok((h.refund, solana_program::keccak::hash(&data[BUF_HDR..end]).to_bytes()))
}

/// Close a buffer: move all lamports to `dest`, which must be the buffer's recorded refund
/// address (D-050), and wipe the discriminator.
pub fn close_buffer(buf: &AccountInfo, dest: &AccountInfo, refund: &Pubkey) -> Result<(), ProgramError> {
    if dest.key != refund {
        return Err(PqcbError::Unauthorized.into());
    }
    let l = buf.lamports();
    **buf.try_borrow_mut_lamports()? = 0;
    **dest.try_borrow_mut_lamports()? = dest.lamports().checked_add(l).ok_or(PqcbError::Overflow)?;
    let mut d = buf.try_borrow_mut_data()?;
    d[..8].copy_from_slice(&[0u8; 8]);
    Ok(())
}

pub fn check_token_program(a: &AccountInfo) -> Result<(), ProgramError> {
    if *a.key != TOKEN_PROGRAM && *a.key != TOKEN_2022_PROGRAM {
        return Err(ProgramError::IncorrectProgramId);
    }
    Ok(())
}

/// SPL Token / Token-2022 TransferChecked (tag 12).
#[allow(clippy::too_many_arguments)]
pub fn transfer_checked<'a>(
    token_program: &AccountInfo<'a>,
    source: &AccountInfo<'a>,
    mint: &AccountInfo<'a>,
    dest: &AccountInfo<'a>,
    authority: &AccountInfo<'a>,
    amount: u64,
    decimals: u8,
    signer_seeds: Option<&[&[u8]]>,
) -> Result<(), ProgramError> {
    let mut data = Vec::with_capacity(10);
    data.push(12u8);
    data.extend_from_slice(&amount.to_le_bytes());
    data.push(decimals);
    let ix = Instruction {
        program_id: *token_program.key,
        accounts: vec![
            AccountMeta::new(*source.key, false),
            AccountMeta::new_readonly(*mint.key, false),
            AccountMeta::new(*dest.key, false),
            AccountMeta::new_readonly(*authority.key, true),
        ],
        data,
    };
    let infos = [source.clone(), mint.clone(), dest.clone(), authority.clone(), token_program.clone()];
    match signer_seeds {
        Some(s) => invoke_signed(&ix, &infos, &[s]),
        None => invoke(&ix, &infos),
    }
}

pub struct Rd<'a> {
    d: &'a [u8],
    o: usize,
}
impl<'a> Rd<'a> {
    pub fn new(d: &'a [u8]) -> Self {
        Self { d, o: 0 }
    }
    pub fn take(&mut self, n: usize) -> Result<&'a [u8], ProgramError> {
        let s = self.d.get(self.o..self.o + n).ok_or(PqcbError::InvalidInstruction)?;
        self.o += n;
        Ok(s)
    }
    pub fn b32(&mut self) -> Result<[u8; 32], ProgramError> {
        Ok(self.take(32)?.try_into().unwrap())
    }
    pub fn u8(&mut self) -> Result<u8, ProgramError> {
        Ok(self.take(1)?[0])
    }
    pub fn u16(&mut self) -> Result<u16, ProgramError> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    pub fn u32(&mut self) -> Result<u32, ProgramError> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    pub fn u64(&mut self) -> Result<u64, ProgramError> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    pub fn rest(&mut self) -> &'a [u8] {
        let s = &self.d[self.o..];
        self.o = self.d.len();
        s
    }
}
