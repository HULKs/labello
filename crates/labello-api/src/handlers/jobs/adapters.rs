//! A kind keeps its durable control and projects it on demand. Lookup accepts
//! opaque IDs so adapters can preserve existing durable URLs and identifiers.
use super::*;

#[derive(Clone, Copy)]
pub(super) enum Adapter {
    Ingest,
}

pub(super) const REGISTERED: &[Adapter] = &[Adapter::Ingest];

impl Adapter {
    pub(super) async fn list(self, state: &ApiState) -> ApiResult<Vec<JobResource>> {
        match self {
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
            Self::Ingest => Ok(state.ingest_jobs.cancel(parse_id(id)?).await?.resource()),
        }
    }
}
