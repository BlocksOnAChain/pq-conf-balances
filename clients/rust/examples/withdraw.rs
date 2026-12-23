//! Docs: Guides → Withdraw. Run: cargo run --release -p pqcb-client --example withdraw
use pqcb_client::prove::{self, rand_elems, Opening};
use pqcb_client::{buffer_kind, ix, pda};
use solana_program::pubkey::Pubkey;

fn main() {
    let program = Pubkey::new_unique();
    let (payer, owner, underlying_mint, vault, destination) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let (sv_program, sess) = (Pubkey::new_unique(), Pubkey::new_unique()); // verifier program, Verified session
    let sk = rand_elems();
    let opening = Opening { b: 750_000, r: rand_elems() };
    let seed = [7u8; 32]; // the owner's wallet seed
    // docs:start
    let (mint_config, vault_authority, account) = pda::all(&program, &underlying_mint, &owner);
    // The proof is bound to `destination`: it cannot be redirected to another token account.
    let (prepared, next) = prove::prepare_withdraw(&program, &underlying_mint, &seed, &account, &destination, sk, opening, 40_000);
    let withdraw = ix::withdraw(
        &program,
        &ix::Withdraw { mint_config, account, session: sess, authority: payer, verifier: sv_program, vault, vault_authority, destination, underlying_mint },
        prepared.data,
    );
    // docs:end
    prove::verify(buffer_kind::WITHDRAW, &prepared.proof, &prepared.pubs).expect("proof verifies");
    assert_eq!(next.b, 710_000);
    println!("withdraw proof {} B, ix data {} B", prepared.proof.len(), withdraw.data.len());
}
