use super::*;

impl ImportService {
    pub async fn edit_destination(
        &self,
        id: &ImportId,
        owner: &UserId,
        dataset_id: DatasetId,
        name: String,
    ) -> StorageResult<()> {
        validate_destination_id(&dataset_id)?;
        if name.trim().is_empty() || name.len() > 512 {
            return Err(import_error(
                "destination_name_invalid",
                "destination name is invalid",
            ));
        }
        let _guard = self.mutation_lock.lock().await;
        let mut job = self.load_owned_job(id, owner).await?;
        if !matches!(
            job.phase,
            ImportJobPhase::Uploading
                | ImportJobPhase::Registering
                | ImportJobPhase::Sealed
                | ImportJobPhase::AwaitingDecision
        ) {
            return Err(import_error(
                "job_phase_invalid",
                "destination cannot be edited in this phase",
            ));
        }
        let original = job.clone();
        let old_id = original.destination_dataset_id.clone();
        if old_id == dataset_id && job.destination_name == name {
            return Ok(());
        }
        if dataset_id != old_id {
            if tokio::fs::try_exists(self.datasets_root.join(dataset_id.as_str()))
                .await
                .with_path(&*self.datasets_root)?
            {
                return Err(import_error(
                    "destination_exists",
                    "destination dataset already exists",
                ));
            }
            self.create_reservation(&dataset_id, owner).await?;
        }
        job.destination_dataset_id = dataset_id.clone();
        job.destination_name = name;
        job.plan_hash = None;
        job.preflight_generation = None;
        if job.phase == ImportJobPhase::AwaitingDecision {
            job.phase = ImportJobPhase::Sealed;
        }
        // Recovery removes reservations unreferenced by the durable job after either crash boundary.
        if let Err(error) = self.save_job(&job).await {
            // Directory sync can fail after the replacement became visible.
            if self.load_job(id).await? != original {
                self.persist_job(&original).await?;
            }
            if old_id != dataset_id {
                self.release_reservation(&dataset_id).await?;
            }
            return Err(error);
        }
        if old_id != dataset_id
            && let Err(error) = self.release_reservation(&old_id).await
        {
            if !tokio::fs::try_exists(self.reservation_path(&old_id))
                .await
                .with_path(self.reservation_path(&old_id))?
            {
                self.create_reservation(&old_id, owner).await?;
            }
            self.persist_job(&original).await?;
            self.release_reservation(&dataset_id).await?;
            return Err(error);
        }
        Ok(())
    }

    pub async fn create_job(
        &self,
        owner: UserId,
        request: CreateImportRequest,
    ) -> StorageResult<ImportJob> {
        self.require_available()?;
        validate_destination_id(&request.destination_dataset_id)?;
        if request.destination_name.trim().is_empty() || request.destination_name.len() > 512 {
            return Err(import_error(
                "destination_name_invalid",
                "destination name is invalid",
            ));
        }
        if !self.config.allowed_profiles.contains(&request.profile) {
            return Err(import_error(
                "profile_disabled",
                "source profile is not enabled",
            ));
        }
        let _guard = self.mutation_lock.lock().await;
        if tokio::fs::try_exists(
            self.datasets_root
                .join(request.destination_dataset_id.as_str()),
        )
        .await
        .with_path(&*self.datasets_root)?
        {
            return Err(import_error(
                "destination_exists",
                "destination dataset already exists",
            ));
        }
        let jobs = self.list_jobs_internal().await?;
        let active_for_owner = jobs
            .iter()
            .filter(|job| job.owner_user_id == owner && !job.phase.terminal())
            .count();
        if active_for_owner >= self.config.limits.active_reservations_per_owner {
            return Err(import_error(
                "reservation_limit",
                "owner has too many active reservations",
            ));
        }
        if request.transport == ImportTransport::Browser
            && jobs
                .iter()
                .filter(|job| {
                    job.transport == ImportTransport::Browser
                        && matches!(
                            job.phase,
                            ImportJobPhase::Registering | ImportJobPhase::Uploading
                        )
                })
                .count()
                >= self.config.limits.concurrent_browser_upload_jobs
        {
            return Err(import_error(
                "upload_concurrency_limit",
                "too many browser upload jobs are active",
            ));
        }
        self.create_reservation(&request.destination_dataset_id, &owner)
            .await?;
        let destination_dataset_id = request.destination_dataset_id.clone();
        let import_id = ImportId::from(format!("imp_{}", uuid::Uuid::new_v4().simple()));
        let timestamp = now();
        let job = ImportJob {
            schema_version: SCHEMA_VERSION,
            import_id: import_id.clone(),
            owner_user_id: owner,
            destination_dataset_id: request.destination_dataset_id,
            destination_name: request.destination_name,
            profile: request.profile,
            transport: request.transport,
            phase: ImportJobPhase::Registering,
            source_fingerprint: None,
            plan_hash: None,
            preflight_generation: None,
            pending_profile: None,
            accepted_files: 0,
            accepted_bytes: 0,
            created_at: timestamp,
            updated_at: timestamp,
            failure_code: None,
        };
        let job_dir = self.job_dir(&import_id);
        let create_result = async {
            tokio::fs::create_dir_all(job_dir.join(source::SOURCE_DIR))
                .await
                .with_path(&job_dir)?;
            tokio::fs::create_dir_all(job_dir.join("spool"))
                .await
                .with_path(&job_dir)?;
            tokio::fs::create_dir_all(job_dir.join("diagnostics"))
                .await
                .with_path(&job_dir)?;
            set_private_permissions(&job_dir)?;
            source::save_source_index(&job_dir, &SourceIndex::default()).await?;
            self.persist_job(&job).await?;
            Ok(job.clone())
        }
        .await;
        if create_result.is_err() {
            let _ = crate::fsjson::remove_directory_with_notice(
                job_dir,
                self.control_store.owner_notice(&job.owner_user_id),
            )
            .await;
            self.release_reservation(&destination_dataset_id).await?;
        }
        create_result
    }

    pub async fn job(&self, import_id: &ImportId, owner: &UserId) -> StorageResult<ImportJob> {
        let job = self.load_job(import_id).await?;
        require_owner(&job, owner)?;
        Ok(job)
    }

    /// Recheck the published identity before linking a retained job to a live dataset.
    pub async fn has_published_destination(
        &self,
        import_id: &ImportId,
        owner: &UserId,
        dataset: &DatasetId,
    ) -> StorageResult<bool> {
        let job = match self.job(import_id, owner).await {
            Ok(job) => job,
            Err(StorageError::NotFound(_)) => return Ok(false),
            Err(error) => return Err(error),
        };
        if job.phase != ImportJobPhase::Succeeded || job.destination_dataset_id != *dataset {
            return Ok(false);
        }
        match builder::published_matches(&self.datasets_root.join(dataset.as_str()), &job).await {
            Err(StorageError::NotFound(_)) => Ok(false),
            result => result,
        }
    }

    pub async fn registered_files(
        &self,
        import_id: &ImportId,
        owner: &UserId,
    ) -> StorageResult<Vec<RegisteredFile>> {
        self.load_owned_job(import_id, owner).await?;
        Ok(source::load_source_index(&self.job_dir(import_id))
            .await?
            .files
            .into_values()
            .collect())
    }

    pub async fn owned_jobs(&self, owner: &UserId) -> StorageResult<Vec<ImportJob>> {
        Ok(self
            .list_jobs_internal()
            .await?
            .into_iter()
            .filter(|job| &job.owner_user_id == owner)
            .collect())
    }

    pub async fn find_matching_job(
        &self,
        owner: &UserId,
        request: &CreateImportRequest,
    ) -> StorageResult<Option<ImportJob>> {
        Ok(self.list_jobs_internal().await?.into_iter().find(|job| {
            &job.owner_user_id == owner
                && job.destination_dataset_id == request.destination_dataset_id
                && job.destination_name == request.destination_name
                && job.profile == request.profile
                && job.transport == request.transport
                && !matches!(
                    job.phase,
                    ImportJobPhase::Failed | ImportJobPhase::Cancelled | ImportJobPhase::Expired
                )
        }))
    }
}

impl ImportJob {
    pub fn resource(&self) -> labello_contract::jobs::JobResource {
        use ImportJobPhase::*;
        use labello_contract::jobs::*;
        let (phase, outcome) = match self.phase {
            Registering | Uploading | AwaitingDecision | Sealed => (JobPhase::Queued, None),
            Preflighting => (JobPhase::Scanning, None),
            Building | Verifying | Committing => (JobPhase::Publishing, None),
            Succeeded => (JobPhase::Finished, Some(JobOutcome::Completed)),
            Cancelled => (JobPhase::Finished, Some(JobOutcome::Cancelled)),
            Expired => (JobPhase::Finished, Some(JobOutcome::Interrupted)),
            Failed => (JobPhase::Finished, Some(JobOutcome::Failed)),
        };
        let processed = u32::try_from(self.accepted_files).unwrap_or(u32::MAX);
        JobResource {
            created_at_ms: Some(self.created_at.timestamp_millis()),
            id: self.import_id.to_string(),
            kind: JobKind::Import,
            dataset: (self.phase == Succeeded).then(|| self.destination_dataset_id.to_string()),
            creator: self.owner_user_id.to_string(),
            phase,
            outcome,
            progress: JobProgress {
                processed,
                total: None,
            },
            cancelable: outcome.is_none() && phase != JobPhase::Publishing,
            diagnostics_link: format!("jobs/{}/diagnostics", self.import_id),
            recoverable_action: match self.phase {
                Registering | Uploading if self.transport == ImportTransport::Browser => {
                    Some(RecoveryAction::ReselectFolder)
                }
                Sealed | AwaitingDecision => Some(RecoveryAction::EditImport),
                _ => None,
            },
            payload: JobPayload::Import(ImportProgress {
                accepted_files: processed,
                accepted_bytes: labello_contract::DecimalU64(self.accepted_bytes),
                detail_url: format!("/imports/{}", self.import_id),
            }),
        }
    }
}
