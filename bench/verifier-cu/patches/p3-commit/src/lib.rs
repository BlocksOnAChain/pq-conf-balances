#![doc = include_str!("../README.md")]
#![no_std]

extern crate alloc;

/// pqcb Stage 3c (D-076, devnet demo only): this copy adds
/// `UnivariateStarkPcs::commit_with_randomization` (P2, `R` committed with the trace).
pub const PQCB_R_WITH_TRACE: bool = true;

mod adapters;
mod domain;
mod encoder;
mod mmcs;
mod pcs;
mod periodic;

#[cfg(any(test, feature = "test-utils"))]
pub mod testing;

pub use adapters::*;
pub use domain::*;
pub use encoder::*;
pub use mmcs::*;
pub use pcs::*;
pub use periodic::*;
