//! pqcb circuits: transfer, apply and withdraw AIRs over BabyBear (Plonky3).
//!
//! Proposal · devnet demo · not audited.

pub mod apply;
pub mod common;
pub mod config;
pub mod machine;
pub mod params;
pub mod poseidon2;
pub mod sections;
pub mod transfer;
pub mod withdraw;

use p3_uni_stark::{prove, verify, Proof};

pub use poseidon2::F;

use crate::params::{MerkleHash, ProofParams};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Kind {
    Transfer,
    Apply,
    Withdraw,
}

impl Kind {
    pub fn name(&self) -> &'static str {
        match self {
            Kind::Transfer => "transfer",
            Kind::Apply => "apply",
            Kind::Withdraw => "withdraw",
        }
    }
    pub fn all() -> [Kind; 3] {
        [Kind::Transfer, Kind::Apply, Kind::Withdraw]
    }
}

/// An AIR of one of the three kinds.
pub enum AnyAir {
    Transfer(transfer::TransferAir),
    Apply(apply::ApplyAir),
    Withdraw(withdraw::WithdrawAir),
}

impl AnyAir {
    pub fn new(kind: Kind) -> Self {
        match kind {
            Kind::Transfer => AnyAir::Transfer(Default::default()),
            Kind::Apply => AnyAir::Apply(Default::default()),
            Kind::Withdraw => AnyAir::Withdraw(Default::default()),
        }
    }
    pub fn machine(&self) -> &machine::Machine {
        match self {
            AnyAir::Transfer(a) => &a.m,
            AnyAir::Apply(a) => &a.m,
            AnyAir::Withdraw(a) => &a.m,
        }
    }
}

macro_rules! prove_with {
    ($cfg:expr, $air:expr, $trace:expr, $pubs:expr) => {{
        let cfg = $cfg;
        let proof = prove(&cfg, $air, $trace, $pubs).expect("proving failed");
        postcard::to_allocvec(&proof).expect("serialize proof")
    }};
}

macro_rules! verify_with {
    ($cfg:expr, $ty:ty, $air:expr, $proof:expr, $pubs:expr) => {{
        let cfg = $cfg;
        let proof: Proof<$ty> = postcard::from_bytes($proof).map_err(|e| format!("decode: {e}"))?;
        verify(&cfg, $air, &proof, $pubs).map_err(|e| format!("{e:?}"))
    }};
}

/// Prove `trace` for `kind` under `params`. `seed` = ZK randomness (use `config::os_seed()`).
pub fn prove_kind(kind: Kind, params: &ProofParams, trace: p3_matrix::dense::RowMajorMatrix<F>, pubs: &[F], seed: [u8; 32]) -> Vec<u8> {
    let air = AnyAir::new(kind);
    let dom = config::domain(kind);
    macro_rules! go {
        ($m:ident) => {
            match &air {
                AnyAir::Transfer(a) => prove_with!(config::$m::make(params, &dom, seed), a, trace, pubs),
                AnyAir::Apply(a) => prove_with!(config::$m::make(params, &dom, seed), a, trace, pubs),
                AnyAir::Withdraw(a) => prove_with!(config::$m::make(params, &dom, seed), a, trace, pubs),
            }
        };
    }
    match params.hash {
        MerkleHash::Keccak256 => go!(keccak),
        MerkleHash::Sha256 => go!(sha256),
    }
}

/// Verify serialized proof bytes for `kind` against public values.
pub fn verify_kind(kind: Kind, params: &ProofParams, proof: &[u8], pubs: &[F]) -> Result<(), String> {
    let air = AnyAir::new(kind);
    let dom = config::domain(kind);
    macro_rules! go {
        ($m:ident) => {
            match &air {
                AnyAir::Transfer(a) => verify_with!(config::$m::make(params, &dom, [0u8; 32]), config::$m::Config, a, proof, pubs),
                AnyAir::Apply(a) => verify_with!(config::$m::make(params, &dom, [0u8; 32]), config::$m::Config, a, proof, pubs),
                AnyAir::Withdraw(a) => verify_with!(config::$m::make(params, &dom, [0u8; 32]), config::$m::Config, a, proof, pubs),
            }
        };
    }
    match params.hash {
        MerkleHash::Keccak256 => go!(keccak),
        MerkleHash::Sha256 => go!(sha256),
    }
}

/// Prove and verify, catching panics from an unsatisfiable trace (debug builds check every
/// constraint before proving). Returns true only if a proof was produced AND it verifies.
pub fn prove_and_verify(kind: Kind, params: &ProofParams, trace: p3_matrix::dense::RowMajorMatrix<F>, pubs_prove: &[F], pubs_verify: &[F]) -> bool {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        prove_kind(kind, params, trace, pubs_prove, [7u8; 32])
    }));
    match res {
        Ok(proof) => verify_kind(kind, params, &proof, pubs_verify).is_ok(),
        Err(_) => false,
    }
}
