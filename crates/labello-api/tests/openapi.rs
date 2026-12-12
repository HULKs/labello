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

use axum::{
    body::{Body, to_bytes},
    http::{Request, header},
};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use tower::ServiceExt;

fn integers_are_safe(schema: &Value) -> bool {
    match schema {
        Value::Object(map) => {
            let ty = &schema["type"];
            let integer = ty == "integer"
                || ty
                    .as_array()
                    .is_some_and(|types| types.contains(&json!("integer")));
            let bounded = schema["minimum"]
                .as_f64()
                .is_some_and(|n| n >= -9_007_199_254_740_991.)
                && schema["maximum"]
                    .as_f64()
                    .is_some_and(|n| n <= 9_007_199_254_740_991.);
            let narrow = matches!(
                schema["format"].as_str(),
                Some("uint8" | "int8" | "uint16" | "int16" | "uint32" | "int32")
            );
            (!integer || narrow || bounded) && map.values().all(integers_are_safe)
        }
        Value::Array(items) => items.iter().all(integers_are_safe),
        _ => true,
    }
}

#[test]
fn wire_integers_must_fit_javascript() {
    assert!(integers_are_safe(
        &serde_json::to_value(labello_api::handlers::openapi_document()).unwrap()
    ));
    let usize_schema = serde_json::to_value(schemars::schema_for!(usize)).unwrap();
    assert!(!integers_are_safe(&usize_schema));
    assert!(!integers_are_safe(
        &json!({"type":["null","integer"],"minimum":0,"maximum":9007199254740992_u64})
    ));
    assert!(integers_are_safe(
        &json!({"type":"integer","minimum":0,"maximum":9007199254740991_u64})
    ));
}

#[tokio::test]
async fn all_mounted_operations_have_a_contract_or_legacy_entry() {
    let dir = tempfile::tempdir().unwrap();
    for local_admin in [None, Some("admin".into())] {
        for cors_enabled in [false, true] {
            let state =
                labello_api::ApiState::new(dir.path()).with_local_admin_login(local_admin.clone());
            let state = if cors_enabled {
                state
                    .with_browser_origins(vec!["http://localhost:8081".to_owned()])
                    .unwrap()
            } else {
                state
            };
            assert_operation_coverage(labello_api::production_service(state)).await;
        }
    }
}

async fn assert_operation_coverage(app: axum::Router) {
    let mut expected: BTreeSet<String> = include_str!("../legacy-operations.txt")
        .lines()
        .map(str::to_owned)
        .collect();
    let spec = labello_api::handlers::openapi_document();
    for (path, item) in spec.paths.unwrap().paths {
        for (method, _) in item.as_item().unwrap().iter() {
            assert!(
                expected.insert(format!("{} {path}", method.to_uppercase())),
                "remove migrated operation from legacy list"
            );
        }
    }

    // Axum 0.8 exposes the mounted template map only through Debug. Fail closed
    // on representation changes; probe the real method routers for Allow.
    let router = format!("{app:?}");
    let (_, node) = router
        .split_once("node: Node { paths: {")
        .expect("Axum path router");
    let (entries, _) = node.split_once("} }").expect("Axum path map");
    let mut mounted = BTreeSet::new();
    for entry in entries.split(", ") {
        let (_, quoted) = entry.split_once(": ").unwrap();
        let template: String = serde_json::from_str(quoted).unwrap();
        let concrete = template
            .split('/')
            .map(|s| if s.starts_with('{') { "example" } else { s })
            .collect::<Vec<_>>()
            .join("/");
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PROPFIND")
                    .uri(concrete)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), 405, "{template}");
        for method in response.headers()[header::ALLOW]
            .to_str()
            .unwrap()
            .split(',')
        {
            mounted.insert(format!("{} {template}", method.trim()).replace("{*", "{"));
        }
    }
    assert_eq!(expected, mounted);
}

#[tokio::test]
async fn public_wire_responses_match_contract() {
    let dir = tempfile::tempdir().unwrap();
    let app = labello_api::production_service(labello_api::ApiState::new(dir.path()));
    let spec: Value = serde_json::from_str(include_str!("../openapi.json")).unwrap();
    for (method, path, status, code, message, fields) in [
        (
            "GET",
            "/absent-private-value",
            404,
            "notFound",
            "Resource not found",
            json!([]),
        ),
        (
            "PUT",
            "/auth/options",
            405,
            "methodNotAllowed",
            "Method not allowed",
            json!([]),
        ),
        (
            "GET",
            "/auth/github/callback?state=private-value",
            400,
            "validation",
            "Invalid request",
            json!([{"code":"invalidOAuthCallback","path":"query","params":{}}]),
        ),
        (
            "GET",
            "/datasets/example/exports/example/download",
            401,
            "unauthenticated",
            "Login required",
            json!([]),
        ),
        (
            "POST",
            "/logout",
            413,
            "payloadTooLarge",
            "Request body too large",
            json!([{"code":"tooLarge","path":"body","params":{}}]),
        ),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .body(if status == 413 {
                        Body::from(vec![0; 4097])
                    } else {
                        Body::empty()
                    })
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), status);
        let id = response.headers()["x-request-id"]
            .to_str()
            .unwrap()
            .to_owned();
        assert!(!id.is_empty());
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
        if status == 405 {
            assert!(
                response.headers()[header::ALLOW]
                    .to_str()
                    .unwrap()
                    .contains("GET")
            );
        }
        if status == 413 {
            assert_eq!(
                spec["paths"][path]["post"]["responses"]["413"]["content"]["application/json"]["schema"]
                    ["$ref"],
                "#/components/schemas/ErrorEnvelope"
            );
        }
        let body: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(
            body,
            json!({"code":code,"message":message,"fieldErrors":fields,"requestId":id})
        );
    }
    let response = app
        .oneshot(
            Request::builder()
                .uri("/build-information")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    let schema = &spec["components"]["schemas"]["BuildIdentity"];
    for name in ["releaseTag", "sourceCommit"] {
        assert!(
            schema["required"]
                .as_array()
                .unwrap()
                .contains(&json!(name))
        );
        assert!(
            schema["properties"][name]["type"]
                .as_array()
                .unwrap()
                .contains(&json!("null"))
        );
        assert!(body.get(name).is_some_and(|v| v.is_string() || v.is_null()));
    }
}

#[tokio::test]
async fn capability_manifest_matches_bundled_client_fixture() {
    let dir = tempfile::tempdir().unwrap();
    let app = labello_api::production_service(labello_api::ApiState::new(dir.path()));
    let response = app
        .oneshot(
            Request::builder()
                .uri("/capabilities")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    let value: Value = serde_json::from_slice(&body).unwrap();
    let expected: Value = serde_json::from_str(include_str!(
        "../../labello-contract/tests/fixtures/capabilities.json"
    ))
    .unwrap();
    assert_eq!(value, expected);
}

#[test]
fn oauth_callback_is_browser_navigation() {
    let document = serde_json::to_value(labello_api::handlers::openapi_document()).unwrap();
    let callback = &document["paths"]["/auth/github/callback"]["get"];
    assert_eq!(callback["x-browser-navigation"], true);
    let redirect = &callback["responses"]["303"];
    assert_eq!(redirect["headers"]["Location"]["required"], true);
    assert!(redirect.get("content").is_none());
    assert_eq!(callback["operationId"], "githubCallback");
}

#[test]
fn d17_prediction_routes_describe_server_generation_and_omit_browser_evidence_ingress() {
    let spec = serde_json::to_value(labello_api::handlers::openapi_document()).unwrap();
    let paths = spec["paths"].as_object().unwrap();
    let base = "/datasets/{dataset_id}/predictions";
    assert_eq!(paths[base]["get"]["operationId"], "listPredictions");
    assert_eq!(
        paths[&format!("{base}/dry-run")]["post"]["operationId"],
        "predictionDryRun"
    );
    let generate = &paths[&format!("{base}/generate")]["post"];
    assert!(generate["responses"]["409"].is_object());
    for path in [
        "/datasets/{dataset_id}/prelabel-browser-result",
        "/datasets/{dataset_id}/prelabels/{config_id}/model",
    ] {
        assert!(!paths.contains_key(path));
    }
    for schema in ["BrowserPrelabelGrant", "BrowserPrelabelResult"] {
        assert!(spec["components"]["schemas"].get(schema).is_none());
    }
}

#[test]
fn editor_and_administration_operations_document_success_payloads() {
    let spec: Value = serde_json::from_str(include_str!("../openapi.json")).unwrap();
    for (path, method) in [
        ("/datasets/{dataset_id}", "get"),
        ("/datasets/{dataset_id}/images/{image_id}/reasons", "get"),
        ("/datasets/{dataset_id}/users", "get"),
        ("/datasets/{dataset_id}/prelabel-model-check", "post"),
        ("/datasets/{dataset_id}/uploads", "post"),
        ("/keybindings", "get"),
        ("/keybindings", "put"),
    ] {
        let operation = &spec["paths"][path][method];
        assert!(
            operation["responses"]["200"]["content"]["application/json"]["schema"].is_object(),
            "{method} {path}"
        );
    }
    let multipart = &spec["paths"]["/datasets/{dataset_id}/uploads"]["post"]["requestBody"]["content"]
        ["multipart/form-data"]["schema"];
    assert_eq!(
        multipart["properties"]["files"]["items"]["format"],
        "binary"
    );
}

#[tokio::test]
async fn retired_operations_are_unreachable_on_the_production_router() {
    let dir = tempfile::tempdir().unwrap();
    let app = labello_api::production_service(labello_api::ApiState::new(dir.path()));
    for operation in include_str!("../retired-operations.txt").lines() {
        let (method, path) = operation.split_once(' ').unwrap();
        let uri = path
            .split('/')
            .map(|segment| {
                if segment.starts_with('{') {
                    "example"
                } else {
                    segment
                }
            })
            .collect::<Vec<_>>()
            .join("/");
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(uri)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            matches!(response.status().as_u16(), 404 | 405),
            "{operation} reached application policy or a handler"
        );
        if let Some(allow) = response.headers().get(header::ALLOW) {
            assert!(
                !allow
                    .to_str()
                    .unwrap()
                    .split(',')
                    .any(|allowed| allowed.trim() == method),
                "{operation} advertised in Allow"
            );
        }
    }
}
