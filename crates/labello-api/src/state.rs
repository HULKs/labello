use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::{Arc, Mutex},
};

use labello_domain::{DatasetId, IdValidationError, UserId};
use labello_storage::DatasetRepository;
use labello_storage::ImportService;
use tokio::sync::Mutex as AsyncMutex;
use url::Url;

use crate::{GithubOAuthConfig, error::ApiResult, session::ServerStore};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EnrollmentPolicy {
    #[default]
    Auto,
    Invitation,
}

type InspectionMarks =
    BTreeMap<(String, String, String), labello_contract::inspection::InspectionPreview>;

#[derive(Clone)]
pub struct ApiState {
    pub(crate) changes: labello_storage::changes::ChangeFeed,
    pub(crate) shutdown: tokio::sync::watch::Sender<bool>,
    pub(crate) incarnation: uuid::Uuid,
    datasets_root: Arc<PathBuf>,
    bootstrap_admins: Arc<BTreeSet<UserId>>,
    local_admin_user_id: Option<Arc<UserId>>,
    browser_origins: Arc<Vec<String>>,
    session_cookie_secure: bool,
    pub(crate) server_store: ServerStore,
    pub(crate) preferences: labello_storage::UserPreferencesStore,
    pub(crate) snapshot_downloads: Arc<tokio::sync::Semaphore>,
    pub(crate) conversion_jobs: labello_storage::conversion_jobs::ConversionJobs,
    pub(crate) snapshot_jobs: labello_storage::snapshot_jobs::SnapshotJobs,
    pub(crate) ingest_jobs: labello_storage::ingest_jobs::IngestJobs,
    pub(crate) ingest_workers: Arc<AsyncMutex<crate::ingest_workers::Workers>>,
    repositories: Arc<Mutex<BTreeMap<DatasetId, Arc<DatasetRepository>>>>,
    import_service: Option<Arc<ImportService>>,
    pub(crate) inspection_warmup: Arc<AsyncMutex<BTreeMap<DatasetId, std::time::Instant>>>,
    pub(crate) inspection_marks: Arc<Mutex<InspectionMarks>>,
    pub(crate) previews: labello_storage::PreviewCache,
    export_service: Option<Arc<labello_storage::export::ExportService>>,
    prelabel_service: Option<Arc<labello_storage::prelabel::PrelabelService>>,
    import_root_owners: Arc<BTreeMap<String, BTreeSet<UserId>>>,
    datasets_root_mutation: Arc<AsyncMutex<()>>,
    import_commands: Arc<AsyncMutex<()>>,
    pub(crate) enrollment: EnrollmentPolicy,
    pub(crate) github_oauth: Option<GithubOAuthConfig>,
    pub(crate) github_oauth_endpoints: crate::oauth::GithubOAuthEndpoints,
    pub http: reqwest::Client,
}

impl ApiState {
    pub(crate) fn prelabel_available(&self) -> bool {
        self.prelabel_service.is_some()
    }

    pub fn with_prelabel_service(
        mut self,
        service: labello_storage::prelabel::PrelabelService,
    ) -> Self {
        self.prelabel_service = Some(Arc::new(service.with_change_feed(self.changes.clone())));
        self
    }

    pub(crate) fn prelabel_service(
        &self,
    ) -> crate::error::ApiResult<&labello_storage::prelabel::PrelabelService> {
        self.prelabel_service.as_deref().ok_or_else(|| {
            crate::error::ApiError::Unprocessable(
                "Prelabel execution is not configured on this server".into(),
            )
        })
    }

    pub async fn shutdown_prelabels(&self) {
        if let Some(service) = &self.prelabel_service {
            service.shutdown().await;
        }
    }

    /// Uses the same repository instances as HTTP requests so preparation and
    /// display share admission locks. The executable owns scheduling/shutdown.
    pub async fn maintain_workflow_prelabels(&self) -> ApiResult<()> {
        let io_error = |source| labello_storage::StorageError::Io {
            path: self.datasets_root.as_ref().clone(),
            source,
        };
        let mut entries = match tokio::fs::read_dir(self.datasets_root()).await {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(io_error(error).into()),
        };
        while let Some(entry) = entries.next_entry().await.map_err(io_error)? {
            if !entry.file_type().await.map_err(io_error)?.is_dir() {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let dataset = DatasetId::from(name);
            if dataset.validate_path_segment().is_err()
                || !tokio::fs::try_exists(entry.path().join("labello.dataset.toml"))
                    .await
                    .map_err(io_error)?
            {
                continue;
            }
            let repo = self.repo(&dataset)?;
            if self
                .synchronize_workflow_prelabels(&dataset, &repo, false)
                .await
                .is_err()
            {
                // One unavailable dataset must not stop preparation for others.
                tracing::warn!(event = "prelabels.maintenance.dataset_failed", dataset_id = %dataset);
            }
        }
        Ok(())
    }

    pub(crate) async fn synchronize_workflow_prelabels(
        &self,
        dataset: &DatasetId,
        repo: &labello_storage::DatasetRepository,
        force: bool,
    ) -> crate::error::ApiResult<()> {
        if let Some(service) = &self.prelabel_service {
            service
                .synchronize_workflows(dataset, repo.clone(), force)
                .await
                .map_err(crate::handlers::prelabels::failure)?;
        } else {
            repo.prepare_workflows_without_inference().await?;
        }
        Ok(())
    }

    pub(crate) async fn lock_prelabel_configuration(
        &self,
        dataset: &DatasetId,
    ) -> crate::error::ApiResult<Option<labello_storage::prelabel::AcceptanceGuard>> {
        match &self.prelabel_service {
            Some(service) => Ok(Some(
                service
                    .configuration_guard(dataset)
                    .await
                    .map_err(crate::handlers::prelabels::failure)?,
            )),
            None => Ok(None),
        }
    }
    pub async fn recover_conversions(&self) -> ApiResult<()> {
        for job in self.conversion_jobs.list().await? {
            if job.resource.phase != labello_contract::jobs::JobPhase::Finished {
                self.conversion_jobs
                    .recover(self.repo(&job.dataset)?, job.id)
                    .await?;
            }
        }
        Ok(())
    }
    pub async fn shutdown_conversions(&self) {
        self.conversion_jobs.shutdown().await;
    }
    pub async fn shutdown_snapshots(&self) {
        self.snapshot_jobs.shutdown().await;
    }
    pub async fn recover_snapshots(&self) -> ApiResult<()> {
        use labello_contract::jobs::*;
        for job in self.snapshot_jobs.list().await? {
            if job.resource.phase != JobPhase::Finished {
                let published = self.repo(&job.dataset)?.recover_snapshot(job.id).await?;
                self.snapshot_jobs
                    .finish(
                        job.id,
                        if published {
                            JobOutcome::Completed
                        } else {
                            JobOutcome::Interrupted
                        },
                    )
                    .await?;
            }
        }
        Ok(())
    }
    pub fn new(datasets_root: impl Into<PathBuf>) -> Self {
        let datasets_root = datasets_root.into();
        let changes = labello_storage::changes::ChangeFeed::default();
        Self {
            server_store: ServerStore::new(&datasets_root),
            preferences: labello_storage::UserPreferencesStore::new(&datasets_root)
                .with_change_feed(changes.clone()),
            inspection_warmup: Default::default(),
            inspection_marks: Default::default(),
            previews: labello_storage::PreviewCache::new(
                datasets_root.join(".labello-server/previews"),
                Default::default(),
            )
            .expect("default preview limits are valid"),
            snapshot_downloads: Arc::new(tokio::sync::Semaphore::new(2)),
            conversion_jobs: labello_storage::conversion_jobs::ConversionJobs::new(
                &datasets_root,
                changes.clone(),
            ),
            snapshot_jobs: labello_storage::snapshot_jobs::SnapshotJobs::new(
                &datasets_root,
                changes.clone(),
            ),
            ingest_jobs: labello_storage::ingest_jobs::IngestJobs::new(
                &datasets_root,
                changes.clone(),
            ),
            datasets_root: Arc::new(datasets_root),
            bootstrap_admins: Arc::new(BTreeSet::from([UserId::from("admin")])),
            local_admin_user_id: None,
            browser_origins: Arc::new(Vec::new()),
            session_cookie_secure: true,
            changes,
            shutdown: tokio::sync::watch::channel(false).0,
            incarnation: uuid::Uuid::new_v4(),
            ingest_workers: Default::default(),
            repositories: Arc::new(Mutex::new(BTreeMap::new())),
            import_service: None,
            export_service: None,
            prelabel_service: None,
            import_root_owners: Arc::new(BTreeMap::new()),
            datasets_root_mutation: Arc::new(AsyncMutex::new(())),
            import_commands: Arc::new(AsyncMutex::new(())),
            enrollment: Default::default(),
            github_oauth: None,
            github_oauth_endpoints: crate::oauth::GithubOAuthEndpoints::default(),
            http: reqwest::Client::new(),
        }
    }

    pub fn datasets_root(&self) -> &std::path::Path {
        &self.datasets_root
    }

    pub(crate) fn authentication_ready(&self) -> bool {
        self.server_store.probe().is_ok()
    }

    pub fn with_bootstrap_admins(mut self, admins: impl IntoIterator<Item = UserId>) -> Self {
        self.bootstrap_admins = Arc::new(admins.into_iter().collect());
        self
    }

    pub fn with_local_admin_login(mut self, user_id: Option<UserId>) -> Self {
        self.local_admin_user_id = user_id.map(Arc::new);
        self
    }

    pub fn local_admin_login_enabled(&self) -> bool {
        self.local_admin_user_id.is_some()
    }

    pub(crate) fn local_admin_user_id(&self) -> Option<&UserId> {
        self.local_admin_user_id.as_deref()
    }

    pub fn is_bootstrap_admin(&self, user_id: &UserId) -> bool {
        self.bootstrap_admins.contains(user_id)
    }

    pub fn with_browser_origins(mut self, origins: Vec<String>) -> ApiResult<Self> {
        self.browser_origins = Arc::new(validate_browser_origins(origins)?);
        Ok(self)
    }

    pub fn browser_origins(&self) -> &[String] {
        &self.browser_origins
    }

    pub fn with_session_cookie_secure(mut self, secure: bool) -> Self {
        self.session_cookie_secure = secure;
        self
    }

    pub fn session_cookie_secure(&self) -> bool {
        self.session_cookie_secure
    }

    pub(crate) fn create_session(
        &self,
        user_id: UserId,
    ) -> ApiResult<crate::session::SessionTokens> {
        self.server_store.create_session(user_id)
    }

    pub fn with_enrollment(mut self, policy: EnrollmentPolicy) -> Self {
        self.enrollment = policy;
        self
    }

    pub fn with_github_oauth(mut self, config: GithubOAuthConfig) -> ApiResult<Self> {
        config.flow_cookie_path()?;
        self.github_oauth = Some(config);
        Ok(self)
    }

    pub fn with_preview_cache(mut self, cache: labello_storage::PreviewCache) -> Self {
        self.previews = cache;
        self
    }

    pub fn with_import_service(mut self, service: ImportService) -> Self {
        self.import_service = Some(Arc::new(service.with_change_feed(self.changes.clone())));
        self
    }

    pub fn with_export_service(mut self, service: labello_storage::export::ExportService) -> Self {
        self.export_service = Some(Arc::new(service.with_change_feed(self.changes.clone())));
        self
    }

    pub(crate) fn export_service(&self) -> Option<&Arc<labello_storage::export::ExportService>> {
        self.export_service.as_ref()
    }

    pub async fn shutdown_exports(&self) {
        if let Some(service) = &self.export_service {
            service.shutdown().await;
        }
    }

    /// Configures the actor visibility policy for import roots advertised by the API.
    /// An empty owner set makes a root visible to every bootstrap administrator.
    pub fn with_import_root_owners(
        mut self,
        roots: impl IntoIterator<Item = (String, BTreeSet<UserId>)>,
    ) -> Self {
        self.import_root_owners = Arc::new(roots.into_iter().collect());
        self
    }

    pub(crate) fn import_service(&self) -> Option<&Arc<ImportService>> {
        self.import_service.as_ref()
    }

    pub(crate) fn visible_import_roots(&self, user_id: &UserId) -> BTreeSet<&str> {
        self.import_root_owners
            .iter()
            .filter(|(_, owners)| owners.is_empty() || owners.contains(user_id))
            .map(|(root_id, _)| root_id.as_str())
            .collect()
    }

    pub fn import_root_visible_to(&self, root_id: &str, user_id: &UserId) -> bool {
        self.import_root_owners
            .get(root_id)
            .is_some_and(|owners| owners.is_empty() || owners.contains(user_id))
    }

    pub(crate) async fn lock_datasets_root_mutation(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.datasets_root_mutation.lock().await
    }

    pub(crate) async fn lock_import_commands(&self) -> tokio::sync::OwnedMutexGuard<()> {
        self.import_commands.clone().lock_owned().await
    }

    pub(crate) async fn import_destination_reserved(
        &self,
        dataset_id: &DatasetId,
    ) -> Result<bool, labello_storage::StorageError> {
        let path = self
            .datasets_root
            .join(".labello-server/imports/reservations")
            .join(format!("{}.json", dataset_id.as_str()));
        tokio::fs::try_exists(&path)
            .await
            .map_err(|source| labello_storage::StorageError::Io { path, source })
    }

    #[cfg(test)]
    pub(crate) fn with_github_oauth_endpoints(
        mut self,
        endpoints: crate::oauth::GithubOAuthEndpoints,
    ) -> Self {
        self.github_oauth_endpoints = endpoints;
        self
    }

    pub fn repo(
        &self,
        dataset_id: &DatasetId,
    ) -> Result<Arc<DatasetRepository>, IdValidationError> {
        dataset_id.validate_path_segment()?;
        let mut repositories = self.repositories.lock().unwrap_or_else(|poisoned| {
            tracing::error!(
                event = "repository.lock_poisoned",
                "repository cache lock recovered after panic"
            );
            poisoned.into_inner()
        });
        Ok(repositories
            .entry(dataset_id.clone())
            .or_insert_with(|| {
                Arc::new(
                    DatasetRepository::new(self.datasets_root.join(dataset_id.as_str()))
                        .with_change_feed(self.changes.clone(), dataset_id.clone()),
                )
            })
            .clone())
    }
}

fn validate_browser_origins(origins: Vec<String>) -> ApiResult<Vec<String>> {
    if origins.is_empty() {
        return Err(crate::error::ApiError::BadRequest(
            "browserOrigins must contain at least one origin".to_string(),
        ));
    }
    origins
        .into_iter()
        .map(|origin| {
            let url = Url::parse(&origin).map_err(|error| {
                crate::error::ApiError::BadRequest(format!(
                    "invalid browser origin {origin:?}: {error}"
                ))
            })?;
            if !matches!(url.scheme(), "http" | "https")
                || url.host_str().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.path() != "/"
                || url.query().is_some()
                || url.fragment().is_some()
            {
                return Err(crate::error::ApiError::BadRequest(format!(
                    "invalid browser origin {origin:?}: expected an http(s) origin without credentials, path, query, or fragment"
                )));
            }
            Ok(url.origin().ascii_serialization())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caches_repository_instances_by_dataset() {
        let state = ApiState::new("/tmp/labello-datasets");
        let first = state.repo(&DatasetId::from("ds")).unwrap();
        let second = state.clone().repo(&DatasetId::from("ds")).unwrap();
        let other = state.repo(&DatasetId::from("other")).unwrap();

        assert!(Arc::ptr_eq(&first, &second));
        assert!(!Arc::ptr_eq(&first, &other));
    }

    #[test]
    fn rejects_unsafe_dataset_ids_before_building_paths() {
        let state = ApiState::new("/tmp/labello-datasets");
        assert!(state.repo(&DatasetId::from("../escape")).is_err());
    }
}
