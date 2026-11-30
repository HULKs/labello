use super::*;
use labello_contract::jobs::JobResource;
use labello_storage::DatasetRepository;
use std::{io, sync::Arc};

#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct CreateSnapshot {
    dataset_id: String,
    idempotency_key: String,
}

pub(super) async fn authorized(
    state: &ApiState,
    headers: &HeaderMap,
    dataset: &DatasetId,
) -> ApiResult<(Arc<DatasetRepository>, Actor)> {
    let actor = actor_from_headers(state, headers)?;
    let repo = state.repo(dataset)?;
    let config = repo.load_committed_config().await?;
    if config.dataset_id != *dataset {
        return Err(ApiError::NotFound("dataset".into()));
    }
    ensure_dataset_role(&config, &actor, DatasetRole::DataAdmin)?;
    Ok((repo, actor))
}
pub(super) async fn submit(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(input): Json<CreateSnapshot>,
) -> ApiResult<Json<JobResource>> {
    let dataset = DatasetId::from(input.dataset_id);
    let (repo, actor) = authorized(&state, &headers, &dataset).await?;
    let key = uuid::Uuid::parse_str(&input.idempotency_key)
        .map_err(|_| ApiError::BadRequest("invalid idempotency key".into()))?;
    Ok(Json(
        state
            .snapshot_jobs
            .admit(dataset, actor.user_id, key, repo)
            .await?,
    ))
}
#[derive(serde::Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct SnapshotRow {
    snapshot_id: String,
    created_at: String,
    files: u32,
    total_bytes: String,
}
#[derive(serde::Serialize, schemars::JsonSchema)]
pub(super) struct SnapshotCatalog {
    label: String,
    included: Vec<String>,
    omitted: Vec<String>,
    snapshots: Vec<SnapshotRow>,
}
pub(super) async fn catalog(
    State(state): State<ApiState>,
    Path(path): Path<admin_config::DatasetPath>,
    headers: HeaderMap,
) -> ApiResult<Json<SnapshotCatalog>> {
    let (repo, _) = authorized(&state, &headers, &path.dataset_id.into()).await?;
    let snapshots = repo
        .snapshot_catalog(|m| SnapshotRow {
            snapshot_id: m.snapshot_id,
            created_at: m.created_at.to_rfc3339(),
            files: m.files.len().try_into().unwrap_or(u32::MAX),
            total_bytes: m.total_bytes.to_string(),
        })
        .await?;
    Ok(Json(SnapshotCatalog {
        label: "Annotation and audit copy".into(),
        included: [
            "Dataset configuration",
            "Image index",
            "Schema",
            "Event logs and replayed state",
            "Import provenance",
            "Scoring focus",
        ]
        .map(String::from)
        .to_vec(),
        omitted: [
            "Original images",
            "Authentication state",
            "User keybindings",
            "Private job controls",
        ]
        .map(String::from)
        .to_vec(),
        snapshots,
    }))
}
#[derive(serde::Deserialize, schemars::JsonSchema)]
pub(super) struct SnapshotPath {
    dataset_id: String,
    snapshot_id: String,
}
#[derive(serde::Deserialize, schemars::JsonSchema)]
pub(super) struct SnapshotMemberPath {
    dataset_id: String,
    snapshot_id: String,
    /// Manifest-relative path, including any nested directories.
    file_path: String,
}
pub(super) async fn member(
    state: State<ApiState>,
    Path(path): Path<SnapshotMemberPath>,
    headers: HeaderMap,
) -> ApiResult<axum::response::Response> {
    super::download_snapshot_file(
        state,
        Path((path.dataset_id.into(), path.snapshot_id, path.file_path)),
        headers,
    )
    .await
    .map(IntoResponse::into_response)
}
pub(super) async fn manifest(
    state: State<ApiState>,
    Path(path): Path<SnapshotPath>,
    headers: HeaderMap,
) -> ApiResult<axum::response::Response> {
    super::download_snapshot_file(
        state,
        Path((
            path.dataset_id.into(),
            path.snapshot_id,
            labello_storage::paths::SNAPSHOT_MANIFEST_FILE.into(),
        )),
        headers,
    )
    .await
    .map(IntoResponse::into_response)
}
type Chunk = Result<axum::body::Bytes, io::Error>;
struct ChunkWriter(tokio::sync::mpsc::Sender<Chunk>);
impl io::Write for ChunkWriter {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        let n = b.len().min(64 * 1024);
        self.0
            .blocking_send(Ok(axum::body::Bytes::copy_from_slice(&b[..n])))
            .map_err(|_| io::ErrorKind::BrokenPipe)?;
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
pub(super) async fn archive(
    State(state): State<ApiState>,
    Path(path): Path<SnapshotPath>,
    headers: HeaderMap,
    method: axum::http::Method,
) -> ApiResult<axum::response::Response> {
    let (repo, _) = authorized(&state, &headers, &path.dataset_id.into()).await?;
    let manifest = repo.snapshot_manifest(&path.snapshot_id).await?;
    let body = if method == axum::http::Method::HEAD {
        Body::empty()
    } else {
        let permit = state
            .snapshot_downloads
            .clone()
            .try_acquire_owned()
            .map_err(|_| {
                ApiError::ResourceLimit(Box::new(ApiError::Conflict(
                    "snapshot downloads busy".into(),
                )))
            })?;
        let (tx, rx) = tokio::sync::mpsc::channel(2);
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            if repo
                .write_snapshot_archive(&path.snapshot_id, &manifest, ChunkWriter(tx.clone()))
                .is_err()
            {
                let _ = tx.blocking_send(Err(io::Error::other("snapshot download interrupted")));
            }
        });
        Body::from_stream(futures::stream::unfold(rx, |mut rx| async {
            rx.recv().await.map(|item| (item, rx))
        }))
    };
    Ok((
        [
            (header::CONTENT_TYPE, "application/x-tar"),
            (header::CACHE_CONTROL, "private, no-store"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"labello-snapshot.tar\"",
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        body,
    )
        .into_response())
}
