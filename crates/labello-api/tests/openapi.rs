use std::process::Command;

#[test]
fn checked_in_openapi_matches_generator() {
    let output = Command::new(env!("CARGO_BIN_EXE_generate-openapi"))
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        std::str::from_utf8(&output.stdout).unwrap(),
        include_str!("../openapi.json"),
        "regenerate crates/labello-api/openapi.json"
    );
}

#[test]
fn wire_schemas_exclude_unbounded_64_bit_integer_formats() {
    fn inspect(value: &serde_json::Value) {
        match value {
            serde_json::Value::Object(object) => {
                if let Some(format) = object.get("format").and_then(|v| v.as_str()) {
                    assert!(
                        !matches!(format, "uint64" | "int64"),
                        "use a JS-safe representation for {format}"
                    );
                }
                object.values().for_each(inspect);
            }
            serde_json::Value::Array(items) => items.iter().for_each(inspect),
            _ => {}
        }
    }
    inspect(&serde_json::to_value(labello_api::handlers::openapi_document()).unwrap());
}
