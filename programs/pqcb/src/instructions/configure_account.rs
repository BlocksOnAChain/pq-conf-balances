//! ConfigureAccount: create the confidential account, store K = H(sk) and the viewing-key hash,
//! log the ML-KEM-768 and X25519 public keys (read from a KEYS buffer: 1184 + 32 bytes).
//! data: K [32]
//! accounts: 0 payer (s,w) | 1 owner (s) | 2 mint_config | 3 account PDA ["acct", mint, owner] (w)
//!           | 4 key buffer (w) | 5 system program
//! The key buffer's rent goes to its refund address (D-050), which must be the payer here.

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, keccak, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;
use crate::verifier::canonical;

pub const MLKEM_PK_LEN: usize = 1184;
pub const X25519_PK_LEN: usize = 32;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let k = r.b32()?;
    if !canonical(&k) {
        return Err(PqcbError::InvalidCommitment.into());
    }
    let it = &mut accounts.iter();
    let payer = next(it)?;
    let owner = next(it)?;
    let mint_cfg = next(it)?;
    let acct = next(it)?;
    let buf = next(it)?;
    let system = next(it)?;
    signer(payer)?;
    signer(owner)?;
    let m = load_mint(mint_cfg, program_id)?;
    let (pda, bump) = account_pda(program_id, mint_cfg.key, owner.key);
    if pda != *acct.key {
        return Err(PqcbError::InvalidAccount.into());
    }
    let (buf_refund, keys) = read_buffer(buf, program_id, buffer_kind::KEYS)?;
    if keys.len() != MLKEM_PK_LEN + X25519_PK_LEN {
        return Err(PqcbError::InvalidInstruction.into());
    }
    let vk_hash = keccak::hash(&keys).to_bytes();
    create_pda(payer, acct, system, program_id, ConfidentialAccount::LEN, &[b"acct", mint_cfg.key.as_ref(), owner.key.as_ref(), &[bump]])?;
    let a = ConfidentialAccount {
        mint: *mint_cfg.key,
        owner: *owner.key,
        c: ZERO_COMMITMENT,
        k,
        viewing_key_hash: vk_hash,
        a: [0u8; 32],
        auditor_epoch: u32::MAX, // no auditor channel yet
        pending_count: 0,
        applied_count: 0,
        pending_deposits: 0,
        flags: if m.requires_approval != 0 { 0 } else { FLAG_APPROVED },
        bump,
        lane: 0,
        pending: [[0u8; 32]; PENDING_SLOTS],
        decryptable_state: [0u8; DECRYPTABLE_STATE_LEN],
        inbox_policy: inbox::OPEN,
        allow_count: 0,
        allowlist: [Pubkey::default(); ALLOWLIST_LEN],
    };
    save_acct(acct, &a)?;
    emit(event::VIEWING_KEY_REGISTERED, &[acct.key.as_ref(), owner.key.as_ref(), &keys]);
    close_buffer(buf, payer, &buf_refund)
}
