//! Account layouts: MintConfig, ConfidentialAccount, ProofBuffer. Little-endian, fixed offsets.

use solana_program::{program_error::ProgramError, pubkey::Pubkey};

use crate::error::PqcbError;

pub const MINT_DISC: [u8; 8] = *b"pqcbMINT";
pub const ACCT_DISC: [u8; 8] = *b"pqcbACCT";
pub const BUF_DISC: [u8; 8] = *b"pqcbPBUF";

/// Withdrawal rate-limit window, seconds.
pub const RATE_WINDOW_SECS: i64 = 3600;
/// Maximum pending notes before Apply (see DECISIONS D-008).
pub const MAX_PENDING: u64 = 8;
/// Largest proof / payload a buffer accepts (DECISIONS D-010).
pub const MAX_BUFFER_DATA: usize = 96 * 1024;

/// H(0, 0): the opening of a fresh or emptied account (balance 0, randomness 0).
/// Equals `pqcb_circuits::common::ZERO_COMMITMENT_BYTES` (checked by a test).
pub const ZERO_COMMITMENT: [u8; 32] = [
    197, 162, 206, 12, 255, 30, 174, 73, 253, 13, 136, 96, 57, 111, 197, 79, 193, 43, 85, 64, 204,
    183, 210, 102, 11, 40, 113, 104, 23, 153, 157, 43,
];

struct R<'a> {
    d: &'a [u8],
    o: usize,
}
impl<'a> R<'a> {
    fn new(d: &'a [u8]) -> Self {
        Self { d, o: 0 }
    }
    fn take(&mut self, n: usize) -> Result<&'a [u8], ProgramError> {
        let s = self.d.get(self.o..self.o + n).ok_or(PqcbError::InvalidAccount)?;
        self.o += n;
        Ok(s)
    }
    fn b32(&mut self) -> Result<[u8; 32], ProgramError> {
        Ok(self.take(32)?.try_into().unwrap())
    }
    fn pk(&mut self) -> Result<Pubkey, ProgramError> {
        Ok(Pubkey::new_from_array(self.b32()?))
    }
    fn u8(&mut self) -> Result<u8, ProgramError> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, ProgramError> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32, ProgramError> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64, ProgramError> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn i64(&mut self) -> Result<i64, ProgramError> {
        Ok(i64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
}

struct W<'a> {
    d: &'a mut [u8],
    o: usize,
}
impl<'a> W<'a> {
    fn put(&mut self, b: &[u8]) {
        self.d[self.o..self.o + b.len()].copy_from_slice(b);
        self.o += b.len();
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MintConfig {
    pub version: u8,
    pub underlying_mint: Pubkey,
    pub vault: Pubkey,
    pub deposits_total: u64,
    pub withdrawals_total: u64,
    pub rate_limit_bps: u16,
    pub window_start: i64,
    pub withdrawn_in_window: u64,
    pub auditor_epoch: u32,
    pub auditor_key_hash: [u8; 32],
    pub freeze_authority: Pubkey,
    pub vk_hash: [[u8; 32]; 3],
    pub requires_approval: u8,
    pub bump: u8,
    // Fields beyond SPEC's table (DECISIONS D-012).
    pub authority: Pubkey,
    pub attestor: Pubkey,
    pub vault_bump: u8,
    pub decimals: u8,
}

impl MintConfig {
    pub const LEN: usize = 8 + 1 + 32 + 32 + 8 + 8 + 2 + 8 + 8 + 4 + 32 + 32 + 96 + 1 + 1 + 32 + 32 + 1 + 1;

    pub fn load(data: &[u8]) -> Result<Self, ProgramError> {
        if data.len() < Self::LEN || data[..8] != MINT_DISC {
            return Err(PqcbError::InvalidAccount.into());
        }
        let mut r = R::new(&data[8..]);
        Ok(Self {
            version: r.u8()?,
            underlying_mint: r.pk()?,
            vault: r.pk()?,
            deposits_total: r.u64()?,
            withdrawals_total: r.u64()?,
            rate_limit_bps: r.u16()?,
            window_start: r.i64()?,
            withdrawn_in_window: r.u64()?,
            auditor_epoch: r.u32()?,
            auditor_key_hash: r.b32()?,
            freeze_authority: r.pk()?,
            vk_hash: [r.b32()?, r.b32()?, r.b32()?],
            requires_approval: r.u8()?,
            bump: r.u8()?,
            authority: r.pk()?,
            attestor: r.pk()?,
            vault_bump: r.u8()?,
            decimals: r.u8()?,
        })
    }

    pub fn store(&self, data: &mut [u8]) {
        let mut w = W { d: data, o: 0 };
        w.put(&MINT_DISC);
        w.put(&[self.version]);
        w.put(self.underlying_mint.as_ref());
        w.put(self.vault.as_ref());
        w.put(&self.deposits_total.to_le_bytes());
        w.put(&self.withdrawals_total.to_le_bytes());
        w.put(&self.rate_limit_bps.to_le_bytes());
        w.put(&self.window_start.to_le_bytes());
        w.put(&self.withdrawn_in_window.to_le_bytes());
        w.put(&self.auditor_epoch.to_le_bytes());
        w.put(&self.auditor_key_hash);
        w.put(self.freeze_authority.as_ref());
        for h in &self.vk_hash {
            w.put(h);
        }
        w.put(&[self.requires_approval, self.bump]);
        w.put(self.authority.as_ref());
        w.put(self.attestor.as_ref());
        w.put(&[self.vault_bump, self.decimals]);
    }
}

pub const FLAG_FROZEN: u8 = 1;
pub const FLAG_APPROVED: u8 = 2;
pub const FLAG_CREDITS_DISABLED: u8 = 4;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfidentialAccount {
    pub mint: Pubkey,
    pub owner: Pubkey,
    pub c: [u8; 32],
    pub k: [u8; 32],
    pub viewing_key_hash: [u8; 32],
    pub a: [u8; 32],
    pub auditor_epoch: u32,
    pub p: [u8; 32],
    pub pending_count: u64,
    pub applied_count: u64,
    pub pending_deposits: u64,
    pub flags: u8,
    pub bump: u8,
}

impl ConfidentialAccount {
    pub const LEN: usize = 8 + 32 + 32 + 32 + 32 + 32 + 32 + 4 + 32 + 8 + 8 + 8 + 1 + 1;

    pub fn load(data: &[u8]) -> Result<Self, ProgramError> {
        if data.len() < Self::LEN || data[..8] != ACCT_DISC {
            return Err(PqcbError::InvalidAccount.into());
        }
        let mut r = R::new(&data[8..]);
        Ok(Self {
            mint: r.pk()?,
            owner: r.pk()?,
            c: r.b32()?,
            k: r.b32()?,
            viewing_key_hash: r.b32()?,
            a: r.b32()?,
            auditor_epoch: r.u32()?,
            p: r.b32()?,
            pending_count: r.u64()?,
            applied_count: r.u64()?,
            pending_deposits: r.u64()?,
            flags: r.u8()?,
            bump: r.u8()?,
        })
    }

    pub fn store(&self, data: &mut [u8]) {
        let mut w = W { d: data, o: 0 };
        w.put(&ACCT_DISC);
        w.put(self.mint.as_ref());
        w.put(self.owner.as_ref());
        w.put(&self.c);
        w.put(&self.k);
        w.put(&self.viewing_key_hash);
        w.put(&self.a);
        w.put(&self.auditor_epoch.to_le_bytes());
        w.put(&self.p);
        w.put(&self.pending_count.to_le_bytes());
        w.put(&self.applied_count.to_le_bytes());
        w.put(&self.pending_deposits.to_le_bytes());
        w.put(&[self.flags, self.bump]);
    }

    pub fn frozen(&self) -> bool {
        self.flags & FLAG_FROZEN != 0
    }
    pub fn approved(&self) -> bool {
        self.flags & FLAG_APPROVED != 0
    }
    pub fn credits_disabled(&self) -> bool {
        self.flags & FLAG_CREDITS_DISABLED != 0
    }
}

/// Proof / payload buffer header. Data follows at `HDR`.
pub struct BufferHeader {
    pub payer: Pubkey,
    pub kind: u8,
    pub expected_len: u32,
    pub written_len: u32,
}

pub const BUF_HDR: usize = 8 + 32 + 1 + 4 + 4;

pub mod buffer_kind {
    pub const TRANSFER: u8 = 0;
    pub const APPLY: u8 = 1;
    pub const WITHDRAW: u8 = 2;
    pub const KEYS: u8 = 3;
    pub const CHANNEL: u8 = 4;
}

impl BufferHeader {
    pub fn load(data: &[u8]) -> Result<Self, ProgramError> {
        if data.len() < BUF_HDR || data[..8] != BUF_DISC {
            return Err(PqcbError::InvalidAccount.into());
        }
        let mut r = R::new(&data[8..]);
        Ok(Self { payer: r.pk()?, kind: r.u8()?, expected_len: r.u32()?, written_len: r.u32()? })
    }
    pub fn store(&self, data: &mut [u8]) {
        let mut w = W { d: data, o: 0 };
        w.put(&BUF_DISC);
        w.put(self.payer.as_ref());
        w.put(&[self.kind]);
        w.put(&self.expected_len.to_le_bytes());
        w.put(&self.written_len.to_le_bytes());
    }
}
