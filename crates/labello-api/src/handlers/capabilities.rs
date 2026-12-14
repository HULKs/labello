use axum::Json;
use labello_contract::capabilities::*;
use labello_domain::kinds::{CONVERSIONS, KINDS, Kind};
use labello_storage::{ImportProfile, OutputPolicy};
use serde::Serialize;
use std::sync::LazyLock;

fn key(kind: &Kind) -> KindKey {
    KindKey {
        id: kind.id.into(),
        revision: kind.revision,
    }
}

fn wire_name(value: impl Serialize) -> String {
    serde_json::to_value(value)
        .unwrap()
        .as_str()
        .expect("enum wire name")
        .into()
}

fn adapters(ids: impl IntoIterator<Item = String>) -> AdapterSlot {
    let adapters: Vec<_> = ids.into_iter().collect();
    if adapters.is_empty() {
        AdapterSlot::Unsupported {
            reason: UnsupportedReason::AdapterUnavailable,
        }
    } else {
        AdapterSlot::Available { adapters }
    }
}

fn describe(kind: &Kind) -> KindCapability {
    let imports = ImportProfile::ALL
        .into_iter()
        .filter(|profile| OutputPolicy::defaults_for(*profile).supports_kind(&kind.annotation_type))
        .map(|profile| profile.id().to_owned());
    KindCapability {
        key: key(kind),
        display_name: kind.display_name.into(),
        config_schema: serde_json::to_value((kind.config_schema)()).unwrap(),
        draft_schema: serde_json::to_value((kind.draft_schema)()).unwrap(),
        final_schema: serde_json::to_value((kind.final_schema)()).unwrap(),
        workflow_variants: kind.workflows.iter().map(wire_name).collect(),
        completion_unit: wire_name(kind.completion_unit),
        score_weight: kind.score_weight.map(wire_name),
        adapters: KindAdapters {
            review: match kind.review_target {
                Some(target) => ReviewSlot::Available {
                    target: wire_name(target),
                },
                None => ReviewSlot::Unsupported {
                    reason: UnsupportedReason::AdapterUnavailable,
                },
            },
            import: adapters(imports),
            export: adapters(kind.export_profile.map(wire_name)),
            inference: adapters(kind.model_adapter.map(wire_name)),
            batch_inference: adapters(
                kind.model_adapter
                    .filter(|_| kind.batch_inference)
                    .map(wire_name),
            ),
            statistics: adapters(kind.score_weight.map(|_| "workflow_scoring_v1".into())),
        },
    }
}

static MANIFEST: LazyLock<CapabilityManifest> = LazyLock::new(|| CapabilityManifest {
    kinds: KINDS.into_iter().map(describe).collect(),
    conversions: CONVERSIONS
        .iter()
        .map(|conversion| ConversionCapability {
            source: key(conversion.source),
            destination: key(conversion.destination),
            policy_revision: conversion.policy_revision,
            frozen_selection: wire_name(conversion.frozen_selection),
            in_place_selection: wire_name(conversion.in_place_selection),
            sequence: wire_name(conversion.sequence),
            cardinality: wire_name(conversion.cardinality),
            dispositions: conversion
                .dispositions
                .iter()
                .map(|value| (*value).into())
                .collect(),
            completion: conversion.completion.into(),
            companion: conversion.companion.into(),
        })
        .collect(),
});

pub(super) async fn manifest() -> Json<&'static CapabilityManifest> {
    Json(&MANIFEST)
}
