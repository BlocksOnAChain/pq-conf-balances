//! Docs: Guides → Transfer. Run: cargo run --release -p pqcb-client --example transfer
use pqcb_client::prove::{self, rand_elems, Opening};
use pqcb_client::{buffer_kind, ix, pda, verifier};
use solana_program::pubkey::Pubkey;

fn main() {
    let program = Pubkey::new_unique();
    let (payer, alice, bob, underlying_mint, sv_program, sess) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let (sk, k_a) = (rand_elems(), rand_elems());
    let alice_opening = Opening { b: 1_000_000, r: rand_elems() };
    let seed = [7u8; 32]; // Alice's wallet seed
    let chain0 = [9u8; 32]; // channel root to Bob (pqcb-crypto pair_secret), next index 0
    // docs:start
    let (mint_config, _, from) = pda::all(&program, &underlying_mint, &alice);
    let (_, _, to) = pda::all(&program, &underlying_mint, &bob);
    let epoch = 1; // the mint's current auditor epoch
    // Seals Bob's note and Alice's new decryptable_state first; the proof binds both (ctx).
    let (prepared, next, note) = prove::prepare_transfer(&program, &underlying_mint, &seed, &from, &to, epoch, sk, k_a, alice_opening, 250_000, &chain0, 0);

    // Upload the proof into a verify session; the verifier program checks it on-chain as the
    // chunks land (one transaction each on 1,232-byte transactions).
    let init = verifier::init(&sv_program, &payer, &sess, buffer_kind::TRANSFER, &prepared.proof, &prepared.pubs, 900).expect("decodes");
    let chunks = verifier::write_steps(&sv_program, &payer, &sess, &prepared.proof, 900, 1_380_000);
    // The transfer consumes the Verified session.
    let transfer = ix::transfer(&program, &mint_config, &from, &to, &sess, &payer, &sv_program, prepared.data);
    // docs:end
    prove::verify(buffer_kind::TRANSFER, &prepared.proof, &prepared.pubs).expect("proof verifies");
    assert_eq!(next.b, 750_000);
    assert_eq!(note.v, 250_000);
    println!("transfer proof {} B in {} chunks (+ init {} B), ix data {} B", prepared.proof.len(), chunks.len(), init.data.len(), transfer.data.len());
}
