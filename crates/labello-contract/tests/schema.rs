use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;

#[derive(JsonSchema, Serialize)]
struct Revision {
    revision: u64,
}

#[derive(JsonSchema, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Outcome {
    WorkItem {
        #[serde(flatten)]
        revision: Revision,
    },
}

#[test]
fn tagged_flattened_integer_matches_serde_but_exceeds_js_precision() {
    let outcome = Outcome::WorkItem {
        revision: Revision { revision: u64::MAX },
    };
    assert_eq!(
        serde_json::to_value(outcome).unwrap(),
        json!({"kind": "workItem", "revision": u64::MAX})
    );
    let schema = serde_json::to_value(schemars::schema_for!(Outcome)).unwrap();
    let properties = &schema["oneOf"][0]["properties"];
    assert_eq!(properties["kind"]["const"], "workItem");
    assert_eq!(properties["revision"]["format"], "uint64");
}

#[test]
fn build_identity_requires_both_keys_even_when_unknown() {
    use labello_contract::BuildIdentity;
    let unknown = json!({"releaseTag":null,"sourceCommit":null});
    let identity = serde_json::from_value::<BuildIdentity>(unknown.clone()).unwrap();
    assert_eq!(serde_json::to_value(identity).unwrap(), unknown);
    for missing in [json!({"releaseTag":null}), json!({"sourceCommit":null})] {
        assert!(serde_json::from_value::<BuildIdentity>(missing).is_err());
    }
}

#[test]
fn full_width_counters_round_trip_without_javascript_number_conversion() {
    use labello_contract::DecimalU64;
    let encoded = serde_json::to_value(DecimalU64(u64::MAX)).unwrap();
    assert_eq!(encoded, json!("18446744073709551615"));
    assert_eq!(
        serde_json::from_value::<DecimalU64>(encoded).unwrap().0,
        u64::MAX
    );
    assert!(serde_json::from_value::<DecimalU64>(json!(u64::MAX)).is_err());
    assert!(serde_json::from_value::<DecimalU64>(json!("18446744073709551616")).is_err());
    assert_eq!(
        schemars::schema_for!(DecimalU64).get("type").unwrap(),
        "string"
    );
}
