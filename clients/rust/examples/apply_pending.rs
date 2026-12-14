//! Docs: Guides → Apply pending balance. Run: cargo run --release -p pqcb-client --example apply_pending
use pqcb_client::prove::{self, rand_elems, zero_opening, Note};
use pqcb_client::{buffer_kind, ix, pda};
use solana_program::pubkey::Pubkey;

fn main() {
    let program = Pubkey::new_unique();
    let (payer, owner, underlying_mint, buffer) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let sk = rand_elems();
    // One incoming note of 250,000 (opened from its sealed payload) plus a 1,000,000 deposit.
    let note = Note { v: 250_000, r: rand_elems() };
    let cm = prove::commit_note(note.v, &note.r);
    // docs:start
    let (mint_config, _, account) = pda::all(&program, &underlying_mint, &owner);
    let opening = zero_opening(); // the wallet's current (b, r) for C
    let (prepared, next) = prove::prepare_apply(&program, &underlying_mint, &account, sk, opening, &[(cm, Some(note))], 1_000_000);
    prove::verify(buffer_kind::APPLY, &prepared.proof, &prepared.pubs).expect("proof verifies");
    // Upload `prepared.proof` into a buffer of kind APPLY, then send, in one transaction:
    //   [ed25519 attestation over attestation_message(...), apply_pending_balance]
    let apply = ix::apply_pending_balance(&program, &mint_config, &account, &buffer, &payer, prepared.data);
    // docs:end
    assert_eq!(next.b, 1_250_000);
    println!("apply proof {} B, data {} B, new balance {}", prepared.proof.len(), apply.data.len(), next.b);
}
