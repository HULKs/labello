//! Shared client contract for Labello frontends.
//!
//! UI crates should depend on these traits instead of hard-coding HTTP,
//! browser storage, or direct filesystem access.

pub mod demo;
pub mod dto;
pub mod error;
pub mod export;
pub mod http;
pub mod import;
pub mod preview;
pub mod traits;

pub use demo::DemoLabelloApi;
pub use dto::*;
pub use error::*;
pub use export::*;
pub use http::HttpLabelloApi;
pub use import::*;
pub use traits::*;

mod build_information;
pub use build_information::{BuildIdentity, BuildInformationApi};

pub fn wire_schema<T: domain_schema::JsonSchema>(
    _: &mut schemars::SchemaGenerator,
) -> schemars::Schema {
    let mut settings = domain_schema::r#gen::SchemaSettings::draft07();
    settings.inline_subschemas = true;
    let schema = settings.into_generator().subschema_for::<T>();
    let mut value = serde_json::to_value(schema).expect("domain schema");
    bound_wire_integers(&mut value);
    serde_json::from_value(value).expect("wire schema")
}

/// Bound integer fields in bundled-client schemas to the exact JavaScript number range.
pub fn bound_wire_integers(schema: &mut serde_json::Value) {
    match schema {
        serde_json::Value::Object(fields) => {
            if fields.get("type").is_some_and(|t| {
                t == "integer"
                    || t.as_array()
                        .is_some_and(|a| a.iter().any(|t| t == "integer"))
            }) && !matches!(
                fields.get("format").and_then(|f| f.as_str()),
                Some("uint8" | "int8" | "uint16" | "int16" | "uint32" | "int32")
            ) {
                fields
                    .entry("minimum")
                    .or_insert((-9_007_199_254_740_991_i64).into());
                fields
                    .entry("maximum")
                    .or_insert(9_007_199_254_740_991_i64.into());
            }
            fields.values_mut().for_each(bound_wire_integers);
        }
        serde_json::Value::Array(items) => items.iter_mut().for_each(bound_wire_integers),
        _ => {}
    }
}
