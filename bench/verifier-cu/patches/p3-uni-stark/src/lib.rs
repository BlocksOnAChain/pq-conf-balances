#![doc = include_str!("../README.md")]
#![no_std]

extern crate alloc;

/// pqcb Stage 3c (D-076, devnet demo only): P2, the randomization polynomial is committed in
/// the trace's Merkle tree and bound in the first transcript step. Proofs differ from upstream.
pub const PQCB_R_WITH_TRACE: bool = true;

mod config;
mod error;
mod folder;
mod preprocessed;
mod proof;
mod prover;
mod security;
mod sub_builder;
mod symbolic;
mod transcript;
mod verifier;

pub use config::*;
pub use error::*;
pub use folder::*;
pub use p3_air::symbolic::*;
pub use preprocessed::*;
pub use proof::*;
pub use prover::*;
pub use security::*;
pub use sub_builder::*;
pub use symbolic::*;
pub use transcript::*;
pub use verifier::*;
