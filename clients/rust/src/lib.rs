//! Rust client for the pqcb program. Proposal · devnet demo · not audited.
//!
//! - [`ix`]: instruction builders. Data layouts and account orders match
//!   `programs/pqcb/src/instructions/*.rs` and the TypeScript SDK (`sdk/src/instructions.ts`).
//! - [`prove`]: native proving of transfer / apply / withdraw with the same circuits the WASM
//!   prover uses. Proving happens on the client only.
//! - [`pda`]: program-derived addresses.
//!
//! - [`verifier`]: the streaming Plonky3 verifier program's instructions (D-035). A proof is
//!   uploaded into a verify session, verified on-chain across transactions, and the
//!   proof-bearing pqcb instruction consumes the Verified session.

// Instruction builders mirror the program's account lists, which are long by nature.
#![allow(clippy::too_many_arguments)]

pub use pqcb_program::instructions::tag;
pub use pqcb_program::state::{buffer_kind, inbox, ConfidentialAccount, MintConfig, ALLOWLIST_LEN, BUF_HDR, DECRYPTABLE_STATE_LEN};
pub use pqcb_program::verifier::{ctx_aux, ctx_digest, session};
use solana_program::instruction::{AccountMeta, Instruction};
use solana_program::pubkey::Pubkey;

pub const SYSTEM_PROGRAM: Pubkey = solana_program::pubkey!("11111111111111111111111111111111");
pub const TOKEN_PROGRAM: Pubkey = solana_program::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
/// Bytes of proof per chunk transaction on 1,232-byte legacy transactions (D-012).
pub const LEGACY_CHUNK_BYTES: usize = 1000;

pub mod pda {
    use super::Pubkey;
    pub use pqcb_program::util::{account_pda, mint_pda, vault_authority};

    /// MintConfig, vault authority and a user's ConfidentialAccount in one call.
    pub fn all(program: &Pubkey, underlying: &Pubkey, owner: &Pubkey) -> (Pubkey, Pubkey, Pubkey) {
        let (mint_config, _) = mint_pda(program, underlying);
        let (vault_auth, _) = vault_authority(program, &mint_config);
        let (account, _) = account_pda(program, &mint_config, owner);
        (mint_config, vault_auth, account)
    }
}

pub mod ix {
    use super::*;

    fn new(program: &Pubkey, data: Vec<u8>, accounts: Vec<AccountMeta>) -> Instruction {
        Instruction { program_id: *program, accounts, data }
    }

    pub struct InitializeMint {
        pub payer: Pubkey,
        pub authority: Pubkey,
        pub mint_config: Pubkey,
        pub underlying_mint: Pubkey,
        pub vault: Pubkey,
        pub rate_limit_bps: u16,
        pub auditor_epoch: u32,
        pub auditor_key_hash: [u8; 32],
        pub freeze_authority: Pubkey,
        /// The streaming verifier program whose Verified sessions the mint accepts (D-035).
        pub verifier: Pubkey,
        pub vk_hash: [u8; 96],
        pub requires_approval: bool,
    }

    pub fn initialize_mint(program: &Pubkey, a: &InitializeMint) -> Instruction {
        let mut d = vec![tag::INITIALIZE_MINT];
        d.extend_from_slice(&a.rate_limit_bps.to_le_bytes());
        d.extend_from_slice(&a.auditor_epoch.to_le_bytes());
        d.extend_from_slice(&a.auditor_key_hash);
        d.extend_from_slice(a.freeze_authority.as_ref());
        d.extend_from_slice(a.verifier.as_ref());
        d.extend_from_slice(&a.vk_hash);
        d.push(a.requires_approval as u8);
        new(
            program,
            d,
            vec![
                AccountMeta::new(a.payer, true),
                AccountMeta::new_readonly(a.authority, true),
                AccountMeta::new(a.mint_config, false),
                AccountMeta::new_readonly(a.underlying_mint, false),
                AccountMeta::new_readonly(a.vault, false),
                AccountMeta::new_readonly(SYSTEM_PROGRAM, false),
            ],
        )
    }

    /// `k` = H(sk) as 32 bytes; `key_buffer` holds the 1,216-byte viewing public key.
    pub fn configure_account(program: &Pubkey, payer: &Pubkey, owner: &Pubkey, mint_config: &Pubkey, account: &Pubkey, key_buffer: &Pubkey, k: &[u8; 32]) -> Instruction {
        let mut d = vec![tag::CONFIGURE_ACCOUNT];
        d.extend_from_slice(k);
        new(
            program,
            d,
            vec![
                AccountMeta::new(*payer, true),
                AccountMeta::new_readonly(*owner, true),
                AccountMeta::new_readonly(*mint_config, false),
                AccountMeta::new(*account, false),
                AccountMeta::new(*key_buffer, false),
                AccountMeta::new_readonly(SYSTEM_PROGRAM, false),
            ],
        )
    }

    /// `payer`: the buffer's refund address (D-050); [`init_proof_buffer`] records the payer.
    pub fn open_auditor_channel(program: &Pubkey, owner: &Pubkey, mint_config: &Pubkey, account: &Pubkey, buffer: &Pubkey, payer: &Pubkey, a: &[u8; 32], epoch: u32) -> Instruction {
        let mut d = vec![tag::OPEN_AUDITOR_CHANNEL];
        d.extend_from_slice(a);
        d.extend_from_slice(&epoch.to_le_bytes());
        new(
            program,
            d,
            vec![
                AccountMeta::new_readonly(*owner, true),
                AccountMeta::new_readonly(*mint_config, false),
                AccountMeta::new(*account, false),
                AccountMeta::new(*buffer, false),
                AccountMeta::new(*payer, false),
            ],
        )
    }

    /// `payer`: the buffer's refund address (D-050); [`init_proof_buffer`] records the payer.
    pub fn open_channel(program: &Pubkey, owner: &Pubkey, from: &Pubkey, to: &Pubkey, buffer: &Pubkey, payer: &Pubkey) -> Instruction {
        new(
            program,
            vec![tag::OPEN_CHANNEL],
            vec![
                AccountMeta::new_readonly(*owner, true),
                AccountMeta::new_readonly(*from, false),
                AccountMeta::new_readonly(*to, false),
                AccountMeta::new(*buffer, false),
                AccountMeta::new(*payer, false),
            ],
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn deposit(program: &Pubkey, owner: &Pubkey, mint_config: &Pubkey, account: &Pubkey, source: &Pubkey, underlying_mint: &Pubkey, vault: &Pubkey, amount: u64) -> Instruction {
        let mut d = vec![tag::DEPOSIT];
        d.extend_from_slice(&amount.to_le_bytes());
        new(
            program,
            d,
            vec![
                AccountMeta::new_readonly(*owner, true),
                AccountMeta::new(*mint_config, false),
                AccountMeta::new(*account, false),
                AccountMeta::new(*source, false),
                AccountMeta::new_readonly(*underlying_mint, false),
                AccountMeta::new(*vault, false),
                AccountMeta::new_readonly(TOKEN_PROGRAM, false),
            ],
        )
    }

    /// `data` comes from [`crate::prove::Prepared::data`].
    /// `session`: a verify session Verified for this statement, owned by `verifier` (==
    /// MintConfig.verifier); `authority` is the session's authority and signs. The session's rent
    /// goes to its refund address, which [`crate::verifier::init`] sets to the authority (D-050).
    pub fn apply_pending_balance(program: &Pubkey, mint_config: &Pubkey, account: &Pubkey, session: &Pubkey, authority: &Pubkey, verifier: &Pubkey, data: Vec<u8>) -> Instruction {
        new(
            program,
            data,
            vec![
                AccountMeta::new_readonly(*mint_config, false),
                AccountMeta::new(*account, false),
                AccountMeta::new(*session, false),
                AccountMeta::new(*authority, true),
                AccountMeta::new_readonly(*verifier, false),
                AccountMeta::new(*authority, false),
            ],
        )
    }

    pub fn transfer(program: &Pubkey, mint_config: &Pubkey, sender: &Pubkey, recipient: &Pubkey, session: &Pubkey, authority: &Pubkey, verifier: &Pubkey, data: Vec<u8>) -> Instruction {
        new(
            program,
            data,
            vec![
                AccountMeta::new_readonly(*mint_config, false),
                AccountMeta::new(*sender, false),
                AccountMeta::new(*recipient, false),
                AccountMeta::new(*session, false),
                AccountMeta::new(*authority, true),
                AccountMeta::new_readonly(*verifier, false),
                AccountMeta::new(*authority, false),
            ],
        )
    }

    pub struct Withdraw {
        pub mint_config: Pubkey,
        pub account: Pubkey,
        pub session: Pubkey,
        pub authority: Pubkey,
        pub verifier: Pubkey,
        pub vault: Pubkey,
        pub vault_authority: Pubkey,
        pub destination: Pubkey,
        pub underlying_mint: Pubkey,
    }

    pub fn withdraw(program: &Pubkey, a: &Withdraw, data: Vec<u8>) -> Instruction {
        new(
            program,
            data,
            vec![
                AccountMeta::new(a.mint_config, false),
                AccountMeta::new(a.account, false),
                AccountMeta::new(a.session, false),
                AccountMeta::new(a.authority, true),
                AccountMeta::new_readonly(a.verifier, false),
                AccountMeta::new(a.vault, false),
                AccountMeta::new_readonly(a.vault_authority, false),
                AccountMeta::new(a.destination, false),
                AccountMeta::new_readonly(a.underlying_mint, false),
                AccountMeta::new_readonly(TOKEN_PROGRAM, false),
                AccountMeta::new(a.authority, false),
            ],
        )
    }

    /// SetInboxPolicy (D-080): `policy` = `inbox::OPEN | ALLOW_LIST | CLOSED`; `allow` = owner
    /// wallets admitted under ALLOW_LIST (at most `ALLOWLIST_LEN`, empty otherwise). Owner signs.
    pub fn set_inbox_policy(program: &Pubkey, owner: &Pubkey, account: &Pubkey, policy: u8, allow: &[Pubkey]) -> Instruction {
        let mut d = vec![tag::SET_INBOX_POLICY, policy, allow.len() as u8];
        for k in allow {
            d.extend_from_slice(k.as_ref());
        }
        new(program, d, vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(*account, false)])
    }

    pub fn close_account(program: &Pubkey, owner: &Pubkey, account: &Pubkey, destination: &Pubkey) -> Instruction {
        new(program, vec![tag::CLOSE_ACCOUNT], vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(*account, false), AccountMeta::new(*destination, false)])
    }

    pub fn freeze(program: &Pubkey, freeze_authority: &Pubkey, mint_config: &Pubkey, account: &Pubkey, freeze: bool) -> Instruction {
        new(
            program,
            vec![if freeze { tag::FREEZE } else { tag::THAW }],
            vec![AccountMeta::new_readonly(*freeze_authority, true), AccountMeta::new_readonly(*mint_config, false), AccountMeta::new(*account, false)],
        )
    }

    /// The buffer account must be created first (System CreateAccount, owner = program,
    /// space = BUF_HDR + len). The payer is recorded as the buffer's refund address (D-050).
    pub fn init_proof_buffer(program: &Pubkey, payer: &Pubkey, buffer: &Pubkey, kind: u8, len: u32) -> Instruction {
        let mut d = vec![tag::INIT_PROOF_BUFFER, kind];
        d.extend_from_slice(&len.to_le_bytes());
        d.extend_from_slice(payer.as_ref());
        new(program, d, vec![AccountMeta::new_readonly(*payer, true), AccountMeta::new(*buffer, false)])
    }

    pub fn write_proof_chunk(program: &Pubkey, payer: &Pubkey, buffer: &Pubkey, offset: u32, bytes: &[u8]) -> Instruction {
        let mut d = vec![tag::WRITE_PROOF_CHUNK];
        d.extend_from_slice(&offset.to_le_bytes());
        d.extend_from_slice(bytes);
        new(program, d, vec![AccountMeta::new_readonly(*payer, true), AccountMeta::new(*buffer, false)])
    }

    /// One chunk-write instruction per [`LEGACY_CHUNK_BYTES`] of `bytes`.
    pub fn write_proof_chunks(program: &Pubkey, payer: &Pubkey, buffer: &Pubkey, bytes: &[u8]) -> Vec<Instruction> {
        bytes.chunks(LEGACY_CHUNK_BYTES).enumerate().map(|(i, c)| write_proof_chunk(program, payer, buffer, (i * LEGACY_CHUNK_BYTES) as u32, c)).collect()
    }
}

pub mod verifier {
    //! Instructions of the streaming Plonky3 verifier program (bench/verifier-cu/streaming,
    //! D-034/D-035). Session account = `session::DATA_OFF + proof.len()` bytes, owned by the
    //! verifier program (System CreateAccount first).
    use super::*;

    /// Init: binds the session to (kind, proof hash, public values) and the chunk grid. Uniform
    /// grid (`first_len = 0`, short chunk last); queries per fold unit 6. The authority is recorded
    /// as the session's refund address (D-050).
    pub fn init(verifier: &Pubkey, authority: &Pubkey, session: &Pubkey, kind: u8, proof: &[u8], pubs: &[u8], chunk_size: u32) -> Option<Instruction> {
        let (nb, nr, table) = pqcb_circuits::sections::compute_offsets(proof)?;
        let mut d = vec![0u8];
        d.extend_from_slice(authority.as_ref());
        d.push(kind);
        d.extend_from_slice(&chunk_size.to_le_bytes());
        d.extend_from_slice(&0u32.to_le_bytes());
        d.extend_from_slice(&0xFFFFu16.to_le_bytes());
        d.extend_from_slice(&(proof.len() as u32).to_le_bytes());
        d.extend_from_slice(&solana_program::keccak::hash(proof).to_bytes());
        d.extend_from_slice(&[nb as u8, nr as u8, 6]);
        for t in table {
            d.extend_from_slice(&t.to_le_bytes());
        }
        d.extend_from_slice(&((pubs.len() / 4) as u16).to_le_bytes());
        d.extend_from_slice(pubs);
        Some(Instruction { program_id: *verifier, accounts: vec![AccountMeta::new(*authority, true), AccountMeta::new(*session, false)], data: d })
    }

    /// WriteStep: land the chunk at `offset` (empty = crank) and run verification units that
    /// fit `budget` CU. Send with a 1.4M CU limit and a 256 KiB heap frame.
    pub fn write_step(verifier: &Pubkey, authority: &Pubkey, session: &Pubkey, offset: u32, bytes: &[u8], budget: u32) -> Instruction {
        let mut d = vec![1u8];
        d.extend_from_slice(&offset.to_le_bytes());
        d.push(255);
        d.extend_from_slice(&budget.to_le_bytes());
        d.extend_from_slice(bytes);
        Instruction { program_id: *verifier, accounts: vec![AccountMeta::new(*authority, true), AccountMeta::new(*session, false)], data: d }
    }

    /// One WriteStep per `chunk_size` bytes, in proof order (the TypeScript SDK plans a better order).
    pub fn write_steps(verifier: &Pubkey, authority: &Pubkey, session: &Pubkey, proof: &[u8], chunk_size: usize, budget: u32) -> Vec<Instruction> {
        proof.chunks(chunk_size).enumerate().map(|(i, c)| write_step(verifier, authority, session, (i * chunk_size) as u32, c, budget)).collect()
    }
}

pub mod prove {
    //! Native proving. Each `prepare_*` returns the proof, its public inputs as bytes, and the
    //! instruction data for the proof-bearing instruction.
    use super::*;
    use p3_field::{PrimeCharacteristicRing, PrimeField64};
    pub use pqcb_circuits::apply::Note;
    use pqcb_circuits::apply::ApplyWitness;
    pub use pqcb_circuits::common::{commit_balance, commit_note, elems_to_bytes, spend_key_commitment, auditor_key_commitment, auditor_decrypt, Digest, Rand};
    use pqcb_circuits::common::bytes_to_digest;
    use pqcb_circuits::params::params_for;
    use pqcb_circuits::transfer::TransferWitness;
    use pqcb_circuits::withdraw::WithdrawWitness;
    use pqcb_circuits::{apply, prove_kind, transfer, verify_kind, withdraw, Kind, F};

    pub struct Prepared {
        pub proof: Vec<u8>,
        pub pubs: Vec<u8>,
        pub data: Vec<u8>,
    }

    /// The client's private opening of its balance commitment C = H(b, r).
    #[derive(Clone, Copy)]
    pub struct Opening {
        pub b: u64,
        pub r: Rand,
    }

    pub fn rand_elems() -> Rand {
        pqcb_crypto::random_elems().map(F::from_u32)
    }
    pub fn elems(x: [u32; 8]) -> Rand {
        x.map(F::from_u32)
    }
    pub fn zero_opening() -> Opening {
        Opening { b: 0, r: [F::ZERO; 8] }
    }

    fn pubs_bytes(p: &[F]) -> Vec<u8> {
        p.iter().flat_map(|x| (x.as_canonical_u64() as u32).to_le_bytes()).collect()
    }
    fn ctx(program: &Pubkey, underlying: &Pubkey, kind: u8, bound: &Pubkey, epoch: u32, aux: &[u8; 32]) -> Digest {
        bytes_to_digest(&ctx_digest(program, underlying, kind, bound, epoch, aux)).expect("canonical ctx")
    }
    fn u32s(r: &Rand) -> [u32; 8] {
        r.map(|x| x.as_canonical_u64() as u32)
    }

    /// The account's new `decryptable_state` (D-079): the opening (b, r) of C_new sealed under the
    /// seed-derived key of `account`.
    pub fn decryptable_state(seed: &[u8; 32], account: &Pubkey, next: &Opening) -> [u8; 68] {
        let c = elems_to_bytes(&commit_balance(next.b, &next.r));
        pqcb_crypto::seal_balance(&pqcb_crypto::balance_key(seed, &account.to_bytes()), &account.to_bytes(), &c, next.b, &u32s(&next.r))
    }

    /// Read the opening of an account's commitment `c` from its on-chain `decryptable_state`
    /// (seed-only restore, D-079). Fails if the state does not decrypt or does not open `c`.
    pub fn open_decryptable_state(seed: &[u8; 32], account: &Pubkey, c: &[u8; 32], state: &[u8]) -> Result<Opening, String> {
        if state.iter().all(|&x| x == 0) {
            return if *c == pqcb_circuits::common::ZERO_COMMITMENT_BYTES { Ok(zero_opening()) } else { Err("no decryptable state".into()) };
        }
        let (b, r) = pqcb_crypto::open_balance(&pqcb_crypto::balance_key(seed, &account.to_bytes()), &account.to_bytes(), c, state).map_err(|e| format!("{e:?}"))?;
        let o = Opening { b, r: elems(r) };
        if elems_to_bytes(&commit_balance(o.b, &o.r)) != *c {
            return Err("decryptable state does not open C".into());
        }
        Ok(o)
    }

    /// Transfer `v` from the sender (`seed`, its `account`, spend key `sk`, opening `from`, auditor
    /// key `k_a`) to `recipient`. The recipient's note is sealed under the channel root `chain0`
    /// at index `n` BEFORE proving, and the proof binds it and the sender's new decryptable_state
    /// through ctx (D-078).
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_transfer(program: &Pubkey, underlying: &Pubkey, seed: &[u8; 32], account: &Pubkey, recipient: &Pubkey, auditor_epoch: u32, sk: Rand, k_a: Rand, from: Opening, v: u64, chain0: &[u8; 32], n: u32) -> (Prepared, Opening, Note) {
        let w = TransferWitness { sk, b: from.b, r: from.r, v, r_new: rand_elems(), r_o: rand_elems(), k_a };
        let next = Opening { b: w.new_balance(), r: w.r_new };
        let cm = elems_to_bytes(&commit_note(v, &w.r_o));
        let payload = pqcb_crypto::seal_note(&pqcb_crypto::chain_at(chain0, n), n, v, &u32s(&w.r_o), &cm);
        let dstate = decryptable_state(seed, account, &next);
        let c = ctx(program, underlying, buffer_kind::TRANSFER, recipient, auditor_epoch, &ctx_aux(&dstate, &payload, &[]));
        let (t, p) = transfer::honest_trace(&transfer::machine(), &w, c);
        let proof = prove_kind(Kind::Transfer, &params_for(Kind::Transfer), t, &p, pqcb_circuits::config::os_seed());
        let pubv = w.public(c);
        let mut d = vec![tag::TRANSFER];
        d.extend_from_slice(&elems_to_bytes(&pubv.c_old));
        d.extend_from_slice(&elems_to_bytes(&pubv.c_new));
        d.extend_from_slice(&elems_to_bytes(&pubv.cm));
        for x in pubv.ct_aud {
            d.extend_from_slice(&(x.as_canonical_u64() as u32).to_le_bytes());
        }
        d.extend_from_slice(recipient.as_ref());
        d.extend_from_slice(&dstate);
        d.extend_from_slice(&(payload.len() as u16).to_le_bytes());
        d.extend_from_slice(&payload);
        (Prepared { proof, pubs: pubs_bytes(&p), data: d }, next, Note { v, r: w.r_o })
    }

    /// Fold pending notes (and the pending deposit total) into the balance of `account`.
    pub fn prepare_apply(program: &Pubkey, underlying: &Pubkey, seed: &[u8; 32], account: &Pubkey, sk: Rand, from: Opening, notes: &[(Digest, Option<Note>)], pending_deposits: u64) -> (Prepared, Opening) {
        let w = ApplyWitness { sk, b: from.b, r: from.r, r_new: rand_elems(), notes: notes.to_vec(), deposit: pending_deposits };
        let next = Opening { b: w.new_balance(), r: w.r_new };
        let dstate = decryptable_state(seed, account, &next);
        let c = ctx(program, underlying, buffer_kind::APPLY, account, 0, &ctx_aux(&dstate, &[], &[]));
        let (t, p) = apply::honest_trace(&apply::machine(), &w, c);
        let proof = prove_kind(Kind::Apply, &params_for(Kind::Apply), t, &p, pqcb_circuits::config::os_seed());
        let mut d = vec![tag::APPLY_PENDING_BALANCE];
        d.extend_from_slice(&elems_to_bytes(&commit_balance(from.b, &from.r)));
        d.extend_from_slice(&elems_to_bytes(&w.public(c).c_new));
        d.push(notes.len() as u8);
        d.extend_from_slice(&pending_deposits.to_le_bytes());
        d.extend_from_slice(&dstate);
        (Prepared { proof, pubs: pubs_bytes(&p), data: d }, next)
    }

    /// Withdraw `v` from `account` to the token account `destination`.
    pub fn prepare_withdraw(program: &Pubkey, underlying: &Pubkey, seed: &[u8; 32], account: &Pubkey, destination: &Pubkey, sk: Rand, from: Opening, v: u64) -> (Prepared, Opening) {
        withdraw_with(program, underlying, seed, account, destination, sk, from, v, rand_elems())
    }

    /// Withdraw the whole balance with r' = 0, leaving C = H(0, 0) so the account can be closed.
    pub fn prepare_withdraw_all(program: &Pubkey, underlying: &Pubkey, seed: &[u8; 32], account: &Pubkey, destination: &Pubkey, sk: Rand, from: Opening) -> (Prepared, Opening) {
        withdraw_with(program, underlying, seed, account, destination, sk, from, from.b, [F::ZERO; 8])
    }

    fn withdraw_with(program: &Pubkey, underlying: &Pubkey, seed: &[u8; 32], account: &Pubkey, destination: &Pubkey, sk: Rand, from: Opening, v: u64, r_new: Rand) -> (Prepared, Opening) {
        let w = WithdrawWitness { sk, b: from.b, r: from.r, v, r_new };
        let next = Opening { b: from.b - v, r: r_new };
        let dstate = decryptable_state(seed, account, &next);
        let c = ctx(program, underlying, buffer_kind::WITHDRAW, destination, 0, &ctx_aux(&dstate, &[], &[]));
        let (t, p) = withdraw::honest_trace(&withdraw::machine(), &w, c);
        let proof = prove_kind(Kind::Withdraw, &params_for(Kind::Withdraw), t, &p, pqcb_circuits::config::os_seed());
        let pubv = w.public(c);
        let mut d = vec![tag::WITHDRAW];
        d.extend_from_slice(&elems_to_bytes(&pubv.c_old));
        d.extend_from_slice(&elems_to_bytes(&pubv.c_new));
        d.extend_from_slice(&v.to_le_bytes());
        d.extend_from_slice(&dstate);
        (Prepared { proof, pubs: pubs_bytes(&p), data: d }, next)
    }

    /// Verify a proof locally (a client-side pre-check; the program accepts only on-chain verification).
    pub fn verify(kind_tag: u8, proof: &[u8], pubs: &[u8]) -> Result<(), String> {
        let kind = match kind_tag {
            buffer_kind::TRANSFER => Kind::Transfer,
            buffer_kind::APPLY => Kind::Apply,
            buffer_kind::WITHDRAW => Kind::Withdraw,
            _ => return Err("unknown kind".into()),
        };
        let elems: Vec<F> = pubs.chunks(4).map(|w| F::from_u32(u32::from_le_bytes(w.try_into().unwrap()))).collect();
        verify_kind(kind, &params_for(kind), proof, &elems)
    }
}
