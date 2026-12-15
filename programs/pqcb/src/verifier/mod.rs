//! Proof verification.
//!
//! FALLBACK IN USE (SPEC section 10, option 2): **"Verification: off-chain attestation (demo
//! only)"**. An SBF port of the Plonky3 verifier was NOT attempted, so its compute-unit cost
//! for our ~60-73 KB proofs is unmeasured: we do not know whether it fits the 1.4M CU budget
//! (see docs/DECISIONS.md D-013; the CU probe is a TODO in PROGRESS.md). Instead an off-chain
//! verifier service runs the full Plonky3 verifier and signs
//!
//!   msg = keccak("pqcb/attest/v1" || program_id || kind || keccak(proof) || public_values)
//!
//! with an Ed25519 key that the mint names as `attestor`. The transaction carries an Ed25519
//! precompile instruction with that signature; this module checks, via the instructions
//! sysvar, that such an instruction exists for exactly our message and attestor key.
//! The public values are recomputed here from on-chain state, so the attestation binds the
//! proof to the current commitment, recipient, mint and program.
//!
//! This is a trusted third party and Ed25519 is not post-quantum: demo only.

use solana_program::{
    account_info::AccountInfo, ed25519_program, keccak, program_error::ProgramError, pubkey::Pubkey,
};

use crate::error::PqcbError;

/// BabyBear modulus.
pub const P: u32 = 0x7800_0001;

pub fn attestation_message(program_id: &Pubkey, kind: u8, proof: &[u8], pubs: &[u8]) -> [u8; 32] {
    attestation_message_from_hash(program_id, kind, &keccak::hash(proof).to_bytes(), pubs)
}

/// Same message given keccak(proof) (the program hashes the proof buffer in place).
pub fn attestation_message_from_hash(program_id: &Pubkey, kind: u8, proof_hash: &[u8; 32], pubs: &[u8]) -> [u8; 32] {
    keccak::hashv(&[b"pqcb/attest/v1", program_id.as_ref(), &[kind], proof_hash, pubs]).to_bytes()
}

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

/// Check the transaction contains an Ed25519 precompile instruction signed by `attestor`
/// over exactly `msg`.
pub fn check_attestation(ix_sysvar: &AccountInfo, attestor: &Pubkey, msg: &[u8; 32]) -> Result<(), ProgramError> {
    if *ix_sysvar.key != solana_instructions_sysvar::ID {
        return Err(PqcbError::InvalidAccount.into());
    }
    let current = solana_instructions_sysvar::load_current_index_checked(ix_sysvar)?;
    for i in 0..current {
        let ix = solana_instructions_sysvar::load_instruction_at_checked(i as usize, ix_sysvar)?;
        if ix.program_id != ed25519_program::ID {
            continue;
        }
        let d = &ix.data;
        if d.len() < 2 {
            continue;
        }
        let n = d[0] as usize;
        for s in 0..n {
            let o = 2 + 14 * s;
            let Some(off) = d.get(o..o + 14) else { break };
            let u = |k: usize| u16::from_le_bytes([off[2 * k], off[2 * k + 1]]);
            let (_sig_off, sig_ix, pk_off, pk_ix, msg_off, msg_len, msg_ix) = (u(0), u(1), u(2), u(3), u(4), u(5), u(6));
            if sig_ix != u16::MAX || pk_ix != u16::MAX || msg_ix != u16::MAX || msg_len != 32 {
                continue;
            }
            let pk = d.get(pk_off as usize..pk_off as usize + 32);
            let m = d.get(msg_off as usize..msg_off as usize + 32);
            if pk == Some(attestor.as_ref()) && m == Some(&msg[..]) {
                return Ok(());
            }
        }
    }
    Err(PqcbError::ProofInvalid.into())
}
