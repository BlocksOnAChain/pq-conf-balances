//! Proof verification: ON-CHAIN (D-035). "Verification: on-chain STARK verifier (streaming)".
//!
//! The client uploads the proof into a verify session owned by the streaming verifier program
//! (bench/verifier-cu/streaming, D-034/D-035). That program runs the unmodified Plonky3 0.8.0
//! verifier logic in steps across transactions, against the public values the client declared
//! at Init, and marks the session Verified only if every check passes.
//!
//! This program then, inside transfer / apply / withdraw:
//!   1. recomputes the public values from on-chain state (as before);
//!   2. requires the session to be owned by the mint's `verifier` program, Verified, of the
//!      right circuit kind, with exactly these public values, and owned by the signing
//!      authority (`check_session`);
//!   3. CPIs the verifier's Consume, which re-checks kind and public values and closes the
//!      session (single use; the rent goes to the session's refund address, D-050).
//!
//! There is no attestor, no Ed25519 signature and no trusted off-chain service.

use solana_program::{
    account_info::AccountInfo,
    instruction::{AccountMeta, Instruction},
    keccak,
    program::invoke,
    program_error::ProgramError,
    pubkey::Pubkey,
};

use crate::error::PqcbError;

/// BabyBear modulus.
pub const P: u32 = 0x7800_0001;

/// Binding digest of (program, mint, kind, bound account, epoch) as 8 canonical field elements
/// packed into 32 bytes (each 4-byte LE word reduced mod p).
pub fn ctx_digest(program_id: &Pubkey, underlying_mint: &Pubkey, kind: u8, bound: &Pubkey, epoch: u32) -> [u8; 32] {
    let h = keccak::hashv(&[
        b"pqcb/ctx/v1",
        program_id.as_ref(),
        underlying_mint.as_ref(),
        &[kind],
        bound.as_ref(),
        &epoch.to_le_bytes(),
    ])
    .to_bytes();
    let mut out = [0u8; 32];
    for i in 0..8 {
        let w = u32::from_le_bytes(h[4 * i..4 * i + 4].try_into().unwrap()) % P;
        out[4 * i..4 * i + 4].copy_from_slice(&w.to_le_bytes());
    }
    out
}

/// True if all 8 words are canonical field elements.
pub fn canonical(b: &[u8]) -> bool {
    b.chunks(4).all(|w| u32::from_le_bytes(w.try_into().unwrap()) < P)
}

/// u64 -> 4 x 16-bit limbs, each as a 4-byte LE field element.
pub fn limbs_bytes(x: u64) -> [u8; 16] {
    let mut out = [0u8; 16];
    for i in 0..4 {
        out[4 * i..4 * i + 4].copy_from_slice(&(((x >> (16 * i)) & 0xffff) as u32).to_le_bytes());
    }
    out
}

/// Verify-session layout of the streaming verifier (bench/verifier-cu/streaming/src/state.rs).
pub mod session {
    pub const MAGIC: [u8; 8] = *b"PQCBVS02";
    pub const O_STATUS: usize = 8;
    pub const O_KIND: usize = 9;
    pub const O_NPUBS: usize = 14;
    pub const O_AUTHORITY: usize = 16;
    pub const O_PUBS: usize = 208;
    /// D-050: the address the session's rent goes to on Close and Consume.
    pub const O_REFUND: usize = 8800;
    pub const DATA_OFF: usize = 13024;
    pub const ST_VERIFIED: u8 = 2;
    /// Verifier instruction tag: Consume (kind u8 | n_pubs u16 | pubs); accounts authority (s),
    /// session (w), refund (w).
    pub const IX_CONSUME: u8 = 3;
}

/// Require `sess` to be a Verified session of the mint's verifier program for exactly
/// (`kind`, `pubs`), owned by the signer `authority`; then consume it (CPI, single use). The
/// session's rent goes to `refund`, which must be its recorded refund address (D-050).
/// `pubs` are the public values as canonical u32 LE words, built by the caller from on-chain
/// state. Any mismatch is ProofInvalid: no state changes without a verified proof of exactly
/// this statement.
pub fn consume_session<'a>(
    sess: &AccountInfo<'a>,
    authority: &AccountInfo<'a>,
    refund: &AccountInfo<'a>,
    verifier_prog: &AccountInfo<'a>,
    verifier: &Pubkey,
    kind: u8,
    pubs: &[u8],
) -> Result<(), ProgramError> {
    use session::*;
    if verifier_prog.key != verifier || !verifier_prog.executable || sess.owner != verifier {
        return Err(PqcbError::InvalidAccount.into());
    }
    if !authority.is_signer {
        return Err(PqcbError::Unauthorized.into());
    }
    {
        let d = sess.try_borrow_data()?;
        let n = pubs.len() / 4;
        let ok = d.len() >= DATA_OFF
            && d[..8] == MAGIC
            && d[O_STATUS] == ST_VERIFIED
            && d[O_KIND] == kind
            && u16::from_le_bytes([d[O_NPUBS], d[O_NPUBS + 1]]) as usize == n
            && d[O_PUBS..O_PUBS + pubs.len()] == *pubs
            && d[O_AUTHORITY..O_AUTHORITY + 32] == authority.key.to_bytes();
        if !ok {
            return Err(PqcbError::ProofInvalid.into());
        }
        if d[O_REFUND..O_REFUND + 32] != refund.key.to_bytes() {
            return Err(PqcbError::InvalidAccount.into());
        }
    }
    let mut data = Vec::with_capacity(4 + pubs.len());
    data.push(IX_CONSUME);
    data.push(kind);
    data.extend_from_slice(&((pubs.len() / 4) as u16).to_le_bytes());
    data.extend_from_slice(pubs);
    let ix = Instruction {
        program_id: *verifier,
        accounts: vec![AccountMeta::new_readonly(*authority.key, true), AccountMeta::new(*sess.key, false), AccountMeta::new(*refund.key, false)],
        data,
    };
    invoke(&ix, &[authority.clone(), sess.clone(), refund.clone(), verifier_prog.clone()])
}
