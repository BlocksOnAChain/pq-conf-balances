//! Docs: Guides → Apply pending balance. Run: cargo run --release -p pqcb-client --example apply_pending
use pqcb_client::prove::{self, rand_elems, zero_opening, Note};
use pqcb_client::{buffer_kind, ix, pda, session, verifier};
use solana_program::pubkey::Pubkey;

fn main() {
    let program = Pubkey::new_unique();
    let (payer, owner, underlying_mint, sv_program, sess) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let sk = rand_elems();
    let seed = [7u8; 32]; // the owner's wallet seed
    // One incoming note of 250,000 (opened from its sealed payload) plus a 1,000,000 deposit.
    let note = Note { v: 250_000, r: rand_elems() };
    let cm = prove::commit_note(note.v, &note.r);
    // docs:start
    let (mint_config, _, account) = pda::all(&program, &underlying_mint, &owner);
    let opening = zero_opening(); // the wallet's current (b, r) for C
    let (prepared, next) = prove::prepare_apply(&program, &underlying_mint, &seed, &account, sk, opening, &[(cm, Some(note))], 1_000_000);
    prove::verify(buffer_kind::APPLY, &prepared.proof, &prepared.pubs).expect("proof verifies");
    // Create a verify session (owner = the verifier program, session::DATA_OFF + proof bytes),
    // Init it, then send the WriteSteps (1.4M CU, 256 KiB heap each) until it is Verified.
    let init = verifier::init(&sv_program, &payer, &sess, buffer_kind::APPLY, &prepared.proof, &prepared.pubs, 900).expect("decodes");
    let steps = verifier::write_steps(&sv_program, &payer, &sess, &prepared.proof, 900, 1_380_000);
    // Then the instruction that consumes the Verified session.
    let apply = ix::apply_pending_balance(&program, &mint_config, &account, &sess, &payer, &sv_program, prepared.data);
    // docs:end
    assert_eq!(next.b, 1_250_000);
    println!("apply proof {} B ({} B session), init {} B, {} write steps, data {} B, new balance {}", prepared.proof.len(), session::DATA_OFF + prepared.proof.len(), init.data.len(), steps.len(), apply.data.len(), next.b);
}
