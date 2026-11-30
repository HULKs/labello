use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use serde::Serialize;

use crate::ApiState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeploymentReadiness {
    ok: bool,
    service: &'static str,
    release_tag: &'static str,
    source_commit: &'static str,
    schema_version: u32,
    persistence: &'static str,
    authentication: &'static str,
}

pub(super) async fn readiness(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let persistence = persistence_ready(&state, &headers).await;
    let authentication = state.authentication_ready();
    let ok = persistence && authentication;
    let status = if ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (
        status,
        [(header::CACHE_CONTROL, "no-store")],
        Json(DeploymentReadiness {
            ok,
            service: "labello",
            release_tag: release_tag(),
            source_commit: source_commit(),
            schema_version: labello_domain::SCHEMA_VERSION,
            persistence: check_name(persistence),
            authentication: check_name(authentication),
        }),
    )
}

async fn persistence_ready(state: &ApiState, headers: &HeaderMap) -> bool {
    let root = state.datasets_root();
    let Ok(metadata) = tokio::fs::metadata(root).await else {
        return false;
    };
    if !metadata.is_dir() {
        return false;
    }
    let Ok(mut entries) = tokio::fs::read_dir(root).await else {
        return false;
    };
    let mut ids = std::collections::BTreeSet::new();
    loop {
        let entry = match entries.next_entry().await {
            Ok(Some(entry)) => entry,
            Ok(None) => break,
            Err(_) => return false,
        };
        if entry.file_name() == ".labello-server" {
            continue;
        }
        let Ok(kind) = entry.file_type().await else {
            return false;
        };
        if !kind.is_dir() {
            continue;
        }
        match tokio::fs::try_exists(entry.path().join(labello_storage::paths::DATASET_FILE)).await {
            Ok(false) => continue,
            Err(_) => return false,
            Ok(true) => {}
        }
        let Ok(name) = entry.file_name().into_string() else {
            return false;
        };
        let id = labello_domain::DatasetId::from(name);
        let Ok(repo) = state.repo(&id) else {
            return false;
        };
        if repo.check_deployment_inventory(&id).await.is_err() {
            return false;
        }
        ids.insert(id);
    }
    headers
        .get("x-labello-dataset-inventory")
        .is_none_or(|expected| {
            let bytes = serde_json::to_vec(&ids).expect("dataset IDs serialize as strings");
            expected.as_bytes() == blake3::hash(&bytes).to_hex().as_bytes()
        })
}

const fn check_name(ready: bool) -> &'static str {
    if ready { "ok" } else { "failed" }
}

const fn release_tag() -> &'static str {
    match option_env!("LABELLO_RELEASE_TAG") {
        Some(value) => value,
        None => "development",
    }
}

const fn source_commit() -> &'static str {
    match option_env!("LABELLO_SOURCE_COMMIT") {
        Some(value) => value,
        None => "development",
    }
}

/// Compiled identity remains available when deployment admission fails.
pub(super) async fn build_information() -> (
    [(header::HeaderName, &'static str); 1],
    Json<labello_contract::BuildIdentity>,
) {
    let identity = labello_client::BuildIdentity::from_metadata(
        option_env!("LABELLO_RELEASE_TAG"),
        option_env!("LABELLO_SOURCE_COMMIT"),
    );
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(labello_contract::BuildIdentity {
            release_tag: identity.release_tag,
            source_commit: identity.source_commit,
        }),
    )
}
