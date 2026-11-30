//! A kind keeps its durable control and projects it on demand. Lookup accepts
//! opaque IDs so adapters can preserve existing durable URLs and identifiers.
use super::*;

#[derive(Clone, Copy)]
pub(super) enum Adapter {
    Ingest,
    Export,
    Snapshot,
}

pub(super) const REGISTERED: &[Adapter] = &[Adapter::Ingest, Adapter::Export, Adapter::Snapshot];

impl Adapter {
    pub(super) async fn list(self, state: &ApiState) -> ApiResult<Vec<JobResource>> {
        match self {
            Self::Snapshot => Ok(state
                .snapshot_jobs
                .list()
                .await?
                .into_iter()
                .map(|j| j.resource)
                .collect()),
            Self::Export => match state.export_service() {
                Some(service) => service.activity().await.map_err(exports::map_failure),
                None => Ok(vec![]),
            },
            Self::Ingest => Ok(state
                .ingest_jobs
                .list()
                .await?
                .iter()
                .map(IngestControl::resource)
                .collect()),
        }
    }

    pub(super) async fn lookup(self, state: &ApiState, id: &str) -> ApiResult<Option<JobResource>> {
        match self {
            Self::Export => match state.export_service() {
                Some(service) => service.resource(id).await.map_err(exports::map_failure),
                None => Ok(None),
            },
            Self::Snapshot => {
                let Ok(id) = Uuid::parse_str(id) else {
                    return Ok(None);
                };
                match state.snapshot_jobs.get(id).await {
                    Ok(job) => Ok(Some(job.resource)),
                    Err(labello_storage::StorageError::NotFound(_)) => Ok(None),
                    Err(e) => Err(e.into()),
                }
            }
            Self::Ingest => {
                let Ok(id) = Uuid::parse_str(id) else {
                    return Ok(None);
                };
                match state.ingest_jobs.get(id).await {
                    Ok(job) => Ok(Some(job.resource())),
                    Err(labello_storage::StorageError::NotFound(_)) => Ok(None),
                    Err(error) => Err(error.into()),
                }
            }
        }
    }

    pub(super) async fn cancel(self, state: &ApiState, id: &str) -> ApiResult<JobResource> {
        match self {
            Self::Snapshot => Ok(state.snapshot_jobs.cancel(parse_id(id)?).await?.resource),
            Self::Export => {
                let resource = self
                    .lookup(state, id)
                    .await?
                    .ok_or_else(|| ApiError::NotFound("job".into()))?;
                let dataset = DatasetId::from(
                    resource
                        .dataset
                        .ok_or_else(|| ApiError::NotFound("job".into()))?,
                );
                Ok(state
                    .export_service()
                    .ok_or_else(|| ApiError::NotFound("job".into()))?
                    .cancel(&dataset, id)
                    .await
                    .map_err(exports::map_failure)?
                    .resource())
            }
            Self::Ingest => Ok(state.ingest_jobs.cancel(parse_id(id)?).await?.resource()),
        }
    }
}
