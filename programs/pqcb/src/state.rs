//! Account layouts: MintConfig, ConfidentialAccount, ProofBuffer. Little-endian, fixed offsets.

use solana_program::{program_error::ProgramError, pubkey::Pubkey};

use crate::error::PqcbError;

pub const MINT_DISC: [u8; 8] = *b"pqcbMINT";
/// Layout v3 (Stage 4, D-079/D-080): v2 plus the encrypted balance opening and the inbox policy.
/// v2 (`pqcbACC2`, D-042) stored pending note commitments in slots; v1 was `pqcbACCT`.
pub const ACCT_DISC: [u8; 8] = *b"pqcbACC3";
/// Buffer header v2 (D-050): refund address added. v1 was `pqcbPBUF`.
pub const BUF_DISC: [u8; 8] = *b"pqcbPBF2";

/// Withdrawal rate-limit window, seconds.
pub const RATE_WINDOW_SECS: i64 = 3600;
/// Maximum pending notes before Apply (see DECISIONS D-008, D-042). Also the number of slots.
pub const MAX_PENDING: u64 = 8;
pub const PENDING_SLOTS: usize = MAX_PENDING as usize;
/// Reserved zero bytes in ConfidentialAccount for future per-lane fields (D-042).
pub const ACCT_RESERVED: usize = 15;
/// Largest proof / payload a buffer accepts (DECISIONS D-010).
pub const MAX_BUFFER_DATA: usize = 96 * 1024;
/// Encrypted balance opening (D-079): nonce [12] ‖ AES-256-GCM(b u64 ‖ r 8×u32, tag 16). The
/// program stores it opaquely; only the owner's seed-derived key opens it.
pub const DECRYPTABLE_STATE_LEN: usize = 12 + 8 + 32 + 16;
/// Allowlist entries of the inbox policy (D-080).
pub const ALLOWLIST_LEN: usize = 4;

/// Inbox policy (D-080): who may send notes to an account.
pub mod inbox {
    pub const OPEN: u8 = 0;
    pub const ALLOW_LIST: u8 = 1;
    pub const CLOSED: u8 = 2;
}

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
    pub verifier: Pubkey,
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
            verifier: r.pk()?,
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
        w.put(self.verifier.as_ref());
        w.put(&[self.vault_bump, self.decimals]);
    }
}

pub const FLAG_FROZEN: u8 = 1;
pub const FLAG_APPROVED: u8 = 2;
pub const FLAG_CREDITS_DISABLED: u8 = 4;

/// One confidential account per (mint, owner); lanes (roadmap 2d) would be more accounts with the
/// same layout (D-042). Pending notes are stored as commitments in arrival order:
/// `pending[i]` for `i < pending_count` has pending index `applied_count + i`; the rest are zero.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfidentialAccount {
    pub mint: Pubkey,
    pub owner: Pubkey,
    pub c: [u8; 32],
    pub k: [u8; 32],
    pub viewing_key_hash: [u8; 32],
    pub a: [u8; 32],
    pub auditor_epoch: u32,
    pub pending_count: u64,
    pub applied_count: u64,
    pub pending_deposits: u64,
    pub flags: u8,
    pub bump: u8,
    /// Always 0 until lanes exist (D-042).
    pub lane: u8,
    pub pending: [[u8; 32]; PENDING_SLOTS],
    /// Encrypted opening of `c` (D-079), written by every instruction that replaces `c`. All
    /// zeros until the first such instruction (then `c` is ZERO_COMMITMENT, opening (0, 0)).
    pub decryptable_state: [u8; DECRYPTABLE_STATE_LEN],
    /// `inbox::OPEN | ALLOW_LIST | CLOSED` (D-080).
    pub inbox_policy: u8,
    /// Number of used entries of `allowlist` (0..=ALLOWLIST_LEN); the rest are zero.
    pub allow_count: u8,
    /// Owner wallets whose accounts may send when the policy is ALLOW_LIST.
    pub allowlist: [Pubkey; ALLOWLIST_LEN],
}

impl ConfidentialAccount {
    pub const LEN: usize = 8 + 32 + 32 + 32 + 32 + 32 + 32 + 4 + 8 + 8 + 8 + 1 + 1 + 1 + ACCT_RESERVED + 32 * PENDING_SLOTS + DECRYPTABLE_STATE_LEN + 1 + 1 + 32 * ALLOWLIST_LEN;

    pub fn load(data: &[u8]) -> Result<Self, ProgramError> {
        if data.len() < Self::LEN || data[..8] != ACCT_DISC {
            return Err(PqcbError::InvalidAccount.into());
        }
        let mut r = R::new(&data[8..]);
        let mut a = Self {
            mint: r.pk()?,
            owner: r.pk()?,
            c: r.b32()?,
            k: r.b32()?,
            viewing_key_hash: r.b32()?,
            a: r.b32()?,
            auditor_epoch: r.u32()?,
            pending_count: r.u64()?,
            applied_count: r.u64()?,
            pending_deposits: r.u64()?,
            flags: r.u8()?,
            bump: r.u8()?,
            lane: r.u8()?,
            pending: [[0u8; 32]; PENDING_SLOTS],
            decryptable_state: [0u8; DECRYPTABLE_STATE_LEN],
            inbox_policy: inbox::OPEN,
            allow_count: 0,
            allowlist: [Pubkey::default(); ALLOWLIST_LEN],
        };
        r.take(ACCT_RESERVED)?;
        for slot in a.pending.iter_mut() {
            *slot = r.b32()?;
        }
        a.decryptable_state = r.take(DECRYPTABLE_STATE_LEN)?.try_into().unwrap();
        a.inbox_policy = r.u8()?;
        a.allow_count = r.u8()?;
        for e in a.allowlist.iter_mut() {
            *e = r.pk()?;
        }
        if a.pending_count > MAX_PENDING || a.inbox_policy > inbox::CLOSED || a.allow_count as usize > ALLOWLIST_LEN {
            return Err(PqcbError::InvalidAccount.into());
        }
        Ok(a)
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
        w.put(&self.pending_count.to_le_bytes());
        w.put(&self.applied_count.to_le_bytes());
        w.put(&self.pending_deposits.to_le_bytes());
        w.put(&[self.flags, self.bump, self.lane]);
        w.put(&[0u8; ACCT_RESERVED]);
        for slot in &self.pending {
            w.put(slot);
        }
        w.put(&self.decryptable_state);
        w.put(&[self.inbox_policy, self.allow_count]);
        for e in &self.allowlist {
            w.put(e.as_ref());
        }
    }

    /// Inbox policy check for a transfer from an account owned by `sender_owner` (D-080).
    pub fn admits(&self, sender_owner: &Pubkey) -> Result<(), ProgramError> {
        match self.inbox_policy {
            inbox::OPEN => Ok(()),
            inbox::ALLOW_LIST if self.allowlist[..self.allow_count as usize].contains(sender_owner) => Ok(()),
            inbox::ALLOW_LIST => Err(PqcbError::SenderNotAllowed.into()),
            _ => Err(PqcbError::InboxClosed.into()),
        }
    }

    /// Append an incoming note commitment (Transfer). Caller checks the cap first.
    pub fn push_pending(&mut self, cm: [u8; 32]) -> Result<(), ProgramError> {
        let i = self.pending_count as usize;
        if i >= PENDING_SLOTS {
            return Err(PqcbError::PendingFull.into());
        }
        self.pending[i] = cm;
        self.pending_count += 1;
        Ok(())
    }

    /// Remove the first `n` pending notes (Apply): later notes move to the front, the tail is zeroed.
    pub fn consume_pending(&mut self, n: usize) -> Result<(), ProgramError> {
        let count = self.pending_count as usize;
        if n > count {
            return Err(PqcbError::PendingMismatch.into());
        }
        self.pending.copy_within(n..count, 0);
        for slot in self.pending[count - n..].iter_mut() {
            *slot = [0u8; 32];
        }
        self.pending_count -= n as u64;
        self.applied_count = self.applied_count.checked_add(n as u64).ok_or(PqcbError::Overflow)?;
        Ok(())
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

/// Proof / payload buffer header. Data follows at `BUF_HDR`.
/// disc [8] | payer [32] | kind u8 | expected_len u32 | written_len u32 | refund [32] (offset 49).
pub struct BufferHeader {
    /// The only key that may write; may also close.
    pub payer: Pubkey,
    pub kind: u8,
    pub expected_len: u32,
    pub written_len: u32,
    /// D-050: receives the rent whenever the buffer is closed; may also close it (only).
    pub refund: Pubkey,
}

pub const BUF_HDR: usize = 8 + 32 + 1 + 4 + 4 + 32;
/// Offset of `refund` (getProgramAccounts memcmp, D-050).
pub const BUF_REFUND_OFFSET: usize = 8 + 32 + 1 + 4 + 4;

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
        Ok(Self { payer: r.pk()?, kind: r.u8()?, expected_len: r.u32()?, written_len: r.u32()?, refund: r.pk()? })
    }
    pub fn store(&self, data: &mut [u8]) {
        let mut w = W { d: data, o: 0 };
        w.put(&BUF_DISC);
        w.put(self.payer.as_ref());
        w.put(&[self.kind]);
        w.put(&self.expected_len.to_le_bytes());
        w.put(&self.written_len.to_le_bytes());
        w.put(self.refund.as_ref());
    }
}
