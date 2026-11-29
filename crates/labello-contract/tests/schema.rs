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
