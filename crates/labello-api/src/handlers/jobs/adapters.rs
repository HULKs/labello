//! A kind keeps its durable control and projects it on demand. Lookup accepts
//! opaque IDs so adapters can preserve existing durable URLs and identifiers.
use super::*;

#[derive(Clone, Copy)]
pub(super) enum Adapter {
    Conversion,
    Prelabel,
    Ingest,
    Export,
    Snapshot,
    Import,
}

pub(super) const REGISTERED: &[Adapter] = &[
    Adapter::Conversion,
    Adapter::Ingest,
    Adapter::Export,
    Adapter::Snapshot,
    Adapter::Import,
    Adapter::Prelabel,
];

impl Adapter {
    pub(super) async fn list(self, state: &ApiState, user: &UserId) -> ApiResult<Vec<JobResource>> {
        match self {
            Self::Conversion => Ok(state
                .conversion_jobs
                .list()
                .await?
                .into_iter()
                .map(|job| job.resource)
                .collect()),
            Self::Prelabel => {
                if state.prelabel_available() {
                    state
                        .prelabel_service()?
                        .prediction_jobs()
                        .await
                        .map_err(prelabels::failure)
                } else {
                    Ok(vec![])
                }
            }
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
            Self::Import => {
                let Some(service) = state
                    .import_service()
                    .filter(|_| state.is_bootstrap_admin(user))
                else {
                    return Ok(vec![]);
                };
                Ok(service
                    .owned_jobs(user)
                    .await?
                    .iter()
                    .map(labello_storage::ImportJob::resource)
                    .collect())
            }
            Self::Ingest => Ok(state
                .ingest_jobs
                .list()
                .await?
                .iter()
                .map(IngestControl::resource)
                .collect()),
        }
    }

    pub(super) async fn lookup(
        self,
        state: &ApiState,
        id: &str,
        user: &UserId,
    ) -> ApiResult<Option<JobResource>> {
        match self {
            Self::Conversion => {
                let Ok(id) = Uuid::parse_str(id) else {
                    return Ok(None);
                };
                match state.conversion_jobs.get(id).await {
                    Ok(job) => Ok(Some(job.resource)),
                    Err(labello_storage::StorageError::NotFound(_)) => Ok(None),
                    Err(e) => Err(e.into()),
                }
            }
            Self::Prelabel => Ok(self
                .list(state, user)
                .await?
                .into_iter()
                .find(|r| r.id == id)),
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
            Self::Import => {
                let Some(service) = state
                    .import_service()
                    .filter(|_| state.is_bootstrap_admin(user) && id.starts_with("imp_"))
                else {
                    return Ok(None);
                };
                match service.job(&id.into(), user).await {
                    Ok(job) => Ok(Some(job.resource())),
                    Err(labello_storage::StorageError::NotFound(_)) => Ok(None),
                    Err(labello_storage::StorageError::Import { code, .. })
                        if matches!(
                            code.as_str(),
                            "import_owner_mismatch" | "import_id_invalid"
                        ) =>
                    {
                        Ok(None)
                    }
                    Err(error) => Err(error.into()),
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

    pub(super) async fn cancel(
        self,
        state: &ApiState,
        id: &str,
        user: &UserId,
    ) -> ApiResult<JobResource> {
        match self {
            Self::Conversion => Ok(state.conversion_jobs.cancel(parse_id(id)?).await?),
            Self::Prelabel => {
                let resource = self
                    .lookup(state, id, user)
                    .await?
                    .ok_or_else(|| ApiError::NotFound("job".into()))?;
                let dataset = DatasetId::from(
                    resource
                        .dataset
                        .ok_or_else(|| ApiError::NotFound("dataset".into()))?,
                );
                state
                    .prelabel_service()?
                    .command(
                        &dataset,
                        state.repo(&dataset)?.as_ref().clone(),
                        labello_domain::PrelabelAdminCommand::Cancel { run_id: id.into() },
                    )
                    .await
                    .map_err(prelabels::failure)?;
                self.lookup(state, id, user)
                    .await?
                    .ok_or_else(|| ApiError::NotFound("job".into()))
            }
            Self::Snapshot => Ok(state.snapshot_jobs.cancel(parse_id(id)?).await?.resource),
            Self::Export => {
                let resource = self
                    .lookup(state, id, user)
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
            Self::Import => {
                let _guard = state.lock_import_commands().await;
                let service = state
                    .import_service()
                    .ok_or_else(|| ApiError::NotFound("job".into()))?;
                let id = id.into();
                let resource = service.job(&id, user).await?.resource();
                if !resource.cancelable && resource.outcome != Some(JobOutcome::Cancelled) {
                    return Err(ApiError::Conflict("import cannot be cancelled".into()));
                }
                Ok(service.cancel(&id, user).await?.resource())
            }
            Self::Ingest => Ok(state.ingest_jobs.cancel(parse_id(id)?).await?.resource()),
        }
    }
}
