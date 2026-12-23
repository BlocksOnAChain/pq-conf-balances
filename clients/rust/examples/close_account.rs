//! Docs: Guides → Close an account. Run: cargo run --release -p pqcb-client --example close_account
use pqcb_client::prove::{self, commit_balance, elems_to_bytes, rand_elems, Opening};
use pqcb_client::{ix, pda};
use pqcb_program::state::ZERO_COMMITMENT;
use solana_program::pubkey::Pubkey;

fn main() {
    let program = Pubkey::new_unique();
    let (owner, underlying_mint, destination) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let sk = rand_elems();
    let opening = Opening { b: 710_000, r: rand_elems() };
    let seed = [7u8; 32]; // the owner's wallet seed
    // docs:start
    let (_, _, account) = pda::all(&program, &underlying_mint, &owner);
    // 1. Withdraw everything with r' = 0, so C becomes the public commitment H(0, 0).
    let (withdraw_all, after) = prove::prepare_withdraw_all(&program, &underlying_mint, &seed, &account, &destination, sk, opening);
    // 2. With nothing pending, close the account; rent goes back to `owner`.
    let close = ix::close_account(&program, &owner, &account, &owner);
    // docs:end
    assert_eq!(elems_to_bytes(&commit_balance(after.b, &after.r)), ZERO_COMMITMENT);
    println!("withdraw-all proof {} B; CloseAccount {} accounts", withdraw_all.proof.len(), close.accounts.len());
}
