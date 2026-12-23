//! SetInboxPolicy (D-081): who may send notes to this account.
//! data: policy u8 (0 Open | 1 AllowList | 2 Closed) | count u8 | count × owner wallet [32]
//! accounts: 0 owner (s) | 1 account (w)
//!
//! Authorised by the owner's Ed25519 signature, like ConfigureAccount and the credit switches.
//! This is a classical-authorisation limitation: a quantum attacker on the owner key could change
//! the policy (a liveness effect only: it cannot move value or read amounts). A proof-authorised
//! variant (folded into the next spend's ctx) is listed as proposed, not built.
//! The list is used only with AllowList; Open and Closed require count = 0. Trailing bytes after
//! the list and duplicate entries are rejected (InvalidInstruction).

use solana_program::{account_info::AccountInfo, entrypoint::ProgramResult, pubkey::Pubkey};

use crate::error::PqcbError;
use crate::state::*;
use crate::util::*;

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut r = Rd::new(data);
    let policy = r.u8()?;
    let count = r.u8()? as usize;
    if policy > inbox::CLOSED || count > ALLOWLIST_LEN || (policy != inbox::ALLOW_LIST && count != 0) {
        return Err(PqcbError::InvalidInstruction.into());
    }
    let mut list = [Pubkey::default(); ALLOWLIST_LEN];
    for i in 0..count {
        let k = Pubkey::new_from_array(r.b32()?);
        if list[..i].contains(&k) {
            return Err(PqcbError::InvalidInstruction.into());
        }
        list[i] = k;
    }
    if !r.rest().is_empty() {
        return Err(PqcbError::InvalidInstruction.into());
    }
    let it = &mut accounts.iter();
    let owner = next(it)?;
    let acct = next(it)?;
    signer(owner)?;
    owned(acct, program_id)?;
    let mut a = ConfidentialAccount::load(&acct.try_borrow_data()?)?;
    if a.owner != *owner.key {
        return Err(PqcbError::Unauthorized.into());
    }
    a.inbox_policy = policy;
    a.allow_count = count as u8;
    a.allowlist = list;
    save_acct(acct, &a)?;
    let flat: Vec<u8> = list[..count].iter().flat_map(|k| k.to_bytes()).collect();
    emit(event::INBOX_POLICY_SET, &[acct.key.as_ref(), &[policy, count as u8], &flat]);
    Ok(())
}
