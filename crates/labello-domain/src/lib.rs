//! Shared Labello domain model, validation, schemas, and replay logic.
//!
//! This crate has no server, filesystem, or UI dependencies.

pub mod annotation;
pub mod assignment;
pub mod box_visibility;
pub mod class_palette;
mod cutover;
pub use cutover::*;
pub mod dataset;
pub mod error;
pub mod event;
pub mod export;
pub mod geometry;
mod historical_offline;
pub mod ids;
pub mod import;
mod inspection;
pub mod keybindings;
pub mod kinds;
pub mod migration;
pub mod pose;
pub mod prelabel;
pub mod review;
pub use inspection::ReturnToReviewRequest;
pub mod schema;
pub mod state;
pub mod stats;
pub mod task;
pub mod user;
pub mod workflow;

pub use annotation::*;
pub use assignment::*;
pub use box_visibility::*;
pub use dataset::*;
pub use error::*;
pub use event::*;
pub use export::*;
pub use geometry::*;
pub(crate) use historical_offline::*;
pub use ids::*;
pub use import::*;
pub use keybindings::*;
pub use migration::*;
pub use pose::*;
pub use prelabel::*;
pub use review::*;
pub use schema::*;
pub use state::*;
pub use stats::*;
pub use task::*;
pub use user::*;
pub use workflow::*;

pub const LEGACY_SCHEMA_VERSION: u32 = 2;
pub const SCHEMA_VERSION: u32 = 3;

pub type Timestamp = chrono::DateTime<chrono::Utc>;

pub fn now() -> Timestamp {
    chrono::Utc::now()
}

#[cfg(test)]
mod v2_contract_tests;
#[cfg(test)]
mod v3_import_tests;
