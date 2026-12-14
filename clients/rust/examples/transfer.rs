//! Docs: Guides → Transfer. Run: cargo run --release -p pqcb-client --example transfer
use pqcb_client::prove::{self, rand_elems, Opening};
use pqcb_client::{attestation_message, buffer_kind, ix, pda};
use solana_program::pubkey::Pubkey;

fn main() {
    let program = Pubkey::new_unique();
    let (payer, alice, bob, underlying_mint, buffer) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let (sk, k_a) = (rand_elems(), rand_elems());
    let alice_opening = Opening { b: 1_000_000, r: rand_elems() };
    let sealed_note = vec![0u8; 60]; // pqcb-crypto seal_note(...) for Bob's channel
    // docs:start
    let (mint_config, _, from) = pda::all(&program, &underlying_mint, &alice);
    let (_, _, to) = pda::all(&program, &underlying_mint, &bob);
    let epoch = 1; // the mint's current auditor epoch
    let (prepared, next, note) = prove::prepare_transfer(&program, &underlying_mint, &to, epoch, sk, k_a, alice_opening, 250_000, &sealed_note);

    // Upload the proof in chunks (one transaction each on 1,232-byte transactions).
    let chunks = ix::write_proof_chunks(&program, &payer, &buffer, &prepared.proof);
    // The attestor verifies the proof and signs this message (localnet fallback, D-013).
    let msg = attestation_message(&program, buffer_kind::TRANSFER, &prepared.proof, &prepared.pubs);
    let transfer = ix::transfer(&program, &mint_config, &from, &to, &buffer, &payer, prepared.data);
    // docs:end
    prove::verify(buffer_kind::TRANSFER, &prepared.proof, &prepared.pubs).expect("proof verifies");
    assert_eq!(next.b, 750_000);
    assert_eq!(note.v, 250_000);
    println!("transfer proof {} B in {} chunks, ix data {} B, attest msg {:02x?}…", prepared.proof.len(), chunks.len(), transfer.data.len(), &msg[..4]);
}
