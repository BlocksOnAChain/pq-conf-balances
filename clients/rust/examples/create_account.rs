//! Docs: Guides → Create an account. Run: cargo run --release -p pqcb-client --example create_account
use pqcb_client::prove::{elems, elems_to_bytes, spend_key_commitment};
use pqcb_client::{buffer_kind, ix, pda};
use solana_program::pubkey::Pubkey;

fn main() {
    let program = Pubkey::new_unique();
    let (payer, owner, underlying_mint, key_buffer) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    // docs:start
    // Every key comes from a fresh 32-byte seed, never from an Ed25519 signature.
    let seed = pqcb_crypto::new_seed();
    let backup = pqcb_crypto::seed_to_words(&seed); // 24 words
    let sk = elems(pqcb_crypto::spend_key(&seed));
    let k = elems_to_bytes(&spend_key_commitment(&sk)); // K = H(sk), stored on-chain
    let view = pqcb_crypto::ViewKeys::derive(&seed).public(); // X-Wing encapsulation key (ML-KEM-768 ‖ X25519), 1,216 bytes

    let (mint_config, _, account) = pda::all(&program, &underlying_mint, &owner);
    // 1. upload `view` into a proof buffer of kind KEYS (create + init + chunk writes)
    let init_buf = ix::init_proof_buffer(&program, &payer, &key_buffer, buffer_kind::KEYS, view.len() as u32);
    let writes = ix::write_proof_chunks(&program, &payer, &key_buffer, &view);
    // 2. configure the account
    let configure = ix::configure_account(&program, &payer, &owner, &mint_config, &account, &key_buffer, &k);
    // docs:end
    assert_eq!(backup.split(' ').count(), 24);
    println!("viewing key {} B, {} chunk ix, configure {} B data; init {} B", view.len(), writes.len(), configure.data.len(), init_buf.data.len());
}
