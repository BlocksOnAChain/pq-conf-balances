//! Docs: Guides → Deposit. Run: cargo run --release -p pqcb-client --example deposit
use pqcb_client::{ix, pda};
use solana_program::pubkey::Pubkey;

fn main() {
    let program = Pubkey::new_unique();
    let (owner, underlying_mint, source, vault) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    // docs:start
    let (mint_config, _, account) = pda::all(&program, &underlying_mint, &owner);
    // Public amount: the underlying tokens move from `source` into the vault.
    let deposit = ix::deposit(&program, &owner, &mint_config, &account, &source, &underlying_mint, &vault, 1_000_000);
    // docs:end
    println!("Deposit: {} data bytes", deposit.data.len());
}
