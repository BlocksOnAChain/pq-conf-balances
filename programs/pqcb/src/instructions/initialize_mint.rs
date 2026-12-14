//! InitializeMint
//! data: rate_limit_bps u16 | auditor_epoch u32 | auditor_key_hash [32] | freeze_authority [32]
//!       | attestor [32] | vk_hash [3][32] | requires_approval u8
//! accounts: 0 payer (s,w) | 1 authority (s) | 2 mint_config PDA ["mint", underlying] (w)
//!           | 3 underlying mint | 4 vault token account (owner = PDA ["vault", mint_config])
//!           | 5 system program

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::MintConfig;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let rate_limit_bps = r.u16()?;
    let auditor_epoch = r.u32()?;
    let auditor_key_hash = r.b32()?;
    let freeze_authority = Pubkey::new_from_array(r.b32()?);
    let attestor = Pubkey::new_from_array(r.b32()?);
    let vk_hash = [r.b32()?, r.b32()?, r.b32()?];
    let requires_approval = r.u8()?;
    if rate_limit_bps > 10_000 {
        return Err(PqcbError::InvalidInstruction.into());
    }

    let it = &mut accounts.iter();
    let payer = next(it)?;
    let authority = next(it)?;
    let mint_cfg = next(it)?;
    let underlying = next(it)?;
    let vault = next(it)?;
    let system = next(it)?;
    signer(payer)?;
    signer(authority)?;

    let (pda, bump) = mint_pda(program_id, underlying.key);
    if pda != *mint_cfg.key {
        return Err(PqcbError::InvalidAccount.into());
    }
    let (vault_auth, vault_bump) = vault_authority(program_id, &pda);
    // Vault: an SPL token account for the underlying mint owned by the vault authority PDA.
    check_token_program_owner(vault)?;
    check_token_program_owner(underlying)?;
    let decimals = {
        let v = vault.try_borrow_data()?;
        if v.len() < 64 || v[..32] != underlying.key.to_bytes() || v[32..64] != vault_auth.to_bytes() {
            return Err(PqcbError::InvalidAccount.into());
        }
        let m = underlying.try_borrow_data()?;
        *m.get(44).ok_or(PqcbError::InvalidAccount)?
    };

    create_pda(payer, mint_cfg, system, program_id, MintConfig::LEN, &[b"mint", underlying.key.as_ref(), &[bump]])?;
    let cfg = MintConfig {
        version: 1,
        underlying_mint: *underlying.key,
        vault: *vault.key,
        deposits_total: 0,
        withdrawals_total: 0,
        rate_limit_bps,
        window_start: 0,
        withdrawn_in_window: 0,
        auditor_epoch,
        auditor_key_hash,
        freeze_authority,
        vk_hash,
        requires_approval,
        bump,
        authority: *authority.key,
        attestor,
        vault_bump,
        decimals,
    };
    save_mint(mint_cfg, &cfg)
}

fn check_token_program_owner(a: &AccountInfo) -> ProgramResult {
    if *a.owner != TOKEN_PROGRAM && *a.owner != TOKEN_2022_PROGRAM {
        return Err(PqcbError::InvalidAccount.into());
    }
    Ok(())
}
