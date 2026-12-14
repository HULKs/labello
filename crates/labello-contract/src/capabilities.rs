//! Public build capabilities. Dataset configuration and authorization are checked separately.
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityManifest {
    pub kinds: Vec<KindCapability>,
    pub conversions: Vec<ConversionCapability>,
}

/// Preserve unfamiliar identifiers and revisions for read-only client listings.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KindKey {
    pub id: String,
    pub revision: u16,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KindCapability {
    pub key: KindKey,
    pub display_name: String,
    pub config_schema: Value,
    pub draft_schema: Value,
    pub final_schema: Value,
    pub workflow_variants: Vec<String>,
    pub completion_unit: String,
    pub score_weight: Option<String>,
    pub adapters: KindAdapters,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KindAdapters {
    pub import: AdapterSlot,
    pub export: AdapterSlot,
    pub inference: AdapterSlot,
    pub batch_inference: AdapterSlot,
    pub review: ReviewSlot,
    pub statistics: AdapterSlot,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ReviewSlot {
    Available { target: String },
    Unsupported { reason: UnsupportedReason },
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum AdapterSlot {
    Available { adapters: Vec<String> },
    Unsupported { reason: UnsupportedReason },
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum UnsupportedReason {
    AdapterUnavailable,
    UnknownKind,
    UnsupportedRevision,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversionCapability {
    pub source: KindKey,
    pub destination: KindKey,
    pub policy_revision: u16,
    pub cardinality: String,
    pub frozen_selection: String,
    pub in_place_selection: String,
    pub sequence: String,
    pub dispositions: Vec<String>,
    pub completion: String,
    pub companion: String,
}

impl KindKey {
    /// Resolve against the editors bundled by this client. An error keeps the
    /// manifest entry listable while withholding all editable capabilities.
    pub fn require_editor(&self, editors: &[KindKey]) -> Result<(), UnsupportedReason> {
        if editors
            .iter()
            .any(|key| key.id == self.id && key.revision == self.revision)
        {
            Ok(())
        } else if editors.iter().any(|key| key.id == self.id) {
            Err(UnsupportedReason::UnsupportedRevision)
        } else {
            Err(UnsupportedReason::UnknownKind)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_support_carries_the_target_or_the_absence_reason() {
        let mut manifest: Value =
            serde_json::from_str(include_str!("../tests/fixtures/capabilities.json")).unwrap();
        let entry = &mut manifest["kinds"][0];
        let supported: KindCapability = serde_json::from_value(entry.clone()).unwrap();
        assert!(
            matches!(supported.adapters.review, ReviewSlot::Available { target } if target == "object_and_overview")
        );
        entry["adapters"]["review"] = serde_json::json!({
            "status": "unsupported", "reason": "adapterUnavailable"
        });
        let unsupported: KindCapability = serde_json::from_value(entry.clone()).unwrap();
        assert!(matches!(
            unsupported.adapters.review,
            ReviewSlot::Unsupported {
                reason: UnsupportedReason::AdapterUnavailable
            }
        ));
    }

    #[test]
    fn unfamiliar_entries_remain_listable_without_an_editor() {
        let manifest: CapabilityManifest =
            serde_json::from_str(include_str!("../tests/fixtures/capabilities.json")).unwrap();
        let box_editor = [KindKey {
            id: "bounding_box".into(),
            revision: 1,
        }];
        for entry in manifest.kinds {
            assert!(!entry.display_name.is_empty());
            if entry.key.id == "skeleton" {
                assert!(matches!(
                    entry.key.require_editor(&box_editor),
                    Err(UnsupportedReason::UnknownKind)
                ));
                let newer = [KindKey {
                    id: entry.key.id.clone(),
                    revision: 2,
                }];
                assert!(matches!(
                    entry.key.require_editor(&newer),
                    Err(UnsupportedReason::UnsupportedRevision)
                ));
            } else {
                entry.key.require_editor(&box_editor).unwrap();
            }
        }
    }
}
