//! Docs: Guides → Create a mint. Run: cargo run --release -p pqcb-client --example create_mint
use pqcb_client::{ix, pda};
use solana_program::pubkey::Pubkey;

fn main() {
    let program = Pubkey::new_unique();
    let (payer, authority, underlying_mint, vault) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let verifier = Pubkey::new_unique(); // the streaming verifier program (target/deploy-verifier)
    // docs:start
    let (mint_config, _bump) = pda::mint_pda(&program, &underlying_mint);
    // The auditor publishes H(public key) for the epoch; the 2-of-3 shares stay off-chain.
    let auditor_key_hash = [0u8; 32];
    let init = ix::initialize_mint(
        &program,
        &ix::InitializeMint {
            payer,
            authority,
            mint_config,
            underlying_mint,
            vault, // associated token account of the vault authority PDA
            rate_limit_bps: 500, // at most 5% of the pool per hour
            auditor_epoch: 1,
            auditor_key_hash,
            freeze_authority: authority,
            verifier,
            vk_hash: [0u8; 96],
            requires_approval: false,
        },
    );
    // docs:end
    assert_eq!(init.accounts.len(), 6);
    println!("InitializeMint: {} data bytes, {} accounts", init.data.len(), init.accounts.len());
}
