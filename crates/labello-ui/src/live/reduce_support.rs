impl LabelloApp {
    fn accept_workspace_statistics(
        &mut self,
        request: RequestIdentity,
        activity: Option<labello_client::CurrentUserActivity>,
        result: Result<Option<labello_domain::DatasetStats>, UiRequestError>,
    ) {
        if self.datasets.active_stats_request.as_ref()
            != Some(&(request.request_id, self.config.dataset_id.clone()))
            || request.dataset_id.as_ref() != Some(&self.config.dataset_id)
        {
            return;
        }
        self.datasets.active_stats_request = None;
        self.loading.stats = false;
        match result {
            Ok(stats) => {
                if let Some(stats) = stats {
                    self.datasets.stats = stats;
                    self.datasets.last_stats_completion = Some(Instant::now());
                    self.datasets.stats_error = None;
                }
                self.datasets.personal_activity = activity.filter(|a| {
                    a.dataset_id == self.config.dataset_id && a.user_id == self.config.user_id
                });
                if let Some(activity) = &self.datasets.personal_activity {
                    self.datasets
                        .stats
                        .scoring_focus
                        .clone_from(&activity.focus);
                }
            }
            Err(error) => self.datasets.stats_error = Some(error.to_string()),
        }
        if std::mem::take(&mut self.datasets.refresh_stats_after_load) {
            self.request_stats();
        }
    }
    fn reduce_support_message(
        &mut self,
        ctx: &egui::Context,
        message: UiMessage,
    ) -> Option<UiMessage> {
        match message {
            UiMessage::OverviewLoaded { request, result } => { self.accept_overview(request.request_id, result); }
            UiMessage::PreferencesLoaded { request, result } => { self.accept_preferences(request.request_id, result); }
            UiMessage::Inspected { request, result } => self.accept_inspection(ctx, request, result),
            UiMessage::PresenceLoaded { request, result } => self.accept_presence(request, result),
            UiMessage::PresenceVisibilityRegained => self.request_presence(),
            UiMessage::WorkspaceStatisticsLoaded { request, activity, result } => {
                self.accept_workspace_statistics(request,Some(*activity),result);
            }
            UiMessage::StatsLoaded {request,result} => {
                self.accept_workspace_statistics(request,None,result.map(Some));
            }
                UiMessage::AssignmentAvailabilityLoaded { result, checked_assignments, .. } => {
                    self.work.availability.loading = false;
                    self.work.availability.last_attempt = Some(Instant::now());
                    if std::mem::take(&mut self.work.availability.refresh_after_load) {
                        let migration_active = self.manual_migration_active() && !self.work.retired_image;
                        if !migration_active {
                            self.work.availability.tasks.clear();
                            self.work.availability.reasons.clear();
                        }
                        self.work.availability.resolved = false;
                        self.work.availability.checked_at = None;
                        self.work.availability.error = None;
                        if !self.work.migration.busy && !migration_active {
                            self.work.availability.last_attempt = None;
                            self.request_assignment_availability();
                        }
                        return None;
                    }
                    match result {
                        Ok(availability)
                            if self.assignment_kind().as_ref() == Some(&availability.kind) =>
                        {
                            if let Some(queue) = availability.queue {
                                self.resize_preload_queue(queue.size);
                                let released = self.work.queue.retain_prepared(|loaded| {
                                    loaded.prepared_lease_is_valid()
                                        && (!checked_assignments.contains(&loaded.assignment.assignment_id)
                                            || queue.eligible_assignments.as_ref().is_none_or(|eligible| eligible.contains(&loaded.assignment.assignment_id)))
                                });
                                for assignment in released { self.release_reservation(self.config.dataset_id.clone(), assignment); }
                                self.request_prefetch();
                            }
                            let checked_at = labello_domain::now();
                            self.work.availability.workflows = availability.workflows;
                            for related in availability.related {
                                self.cache_assignment_availability(
                                    self.config.dataset_id.clone(),
                                    related.kind,
                                    related.tasks,
                                    related.reasons,
                                    checked_at,
                                );
                            }
                            self.work.availability.dataset_id =
                                Some(self.config.dataset_id.clone());
                            self.work.availability.kind = Some(availability.kind.clone());
                            self.work.availability.tasks = availability.tasks;
                            for entry in &self.work.availability.workflows {
                                if entry.selection.kind == availability.kind
                                    && entry.selection.variant == self.work.workflow.variant {
                                    self.work.availability.tasks.insert(entry.selection.task_id.clone(), entry.available);
                                }
                            }
                            self.work.availability.reasons = availability.reasons;
                            self.work.availability.resolved = true;
                            self.work.availability.checked_at = Some(checked_at);
                            self.work.availability.error = None;
                            if self.work.availability.load_after_resolution {
                                self.request_next_image();
                            }
                        }
                        Ok(_) => {
                            self.work.availability.tasks.clear();
                            self.work.availability.reasons.clear();
                            self.work.availability.resolved = false;
                            self.work.availability.checked_at = None;
                            self.work.availability.error =
                                Some("Availability response did not match this workspace.".into());
                        }
                        Err(error) => {
                            self.work.availability.tasks.clear();
                            self.work.availability.reasons.clear();
                            self.work.availability.resolved = false;
                            self.work.availability.checked_at = None;
                            self.work.availability.error = Some(error.to_string());
                        }
                    }
                }
                UiMessage::KeybindingsSaved { result, .. } => {
                    self.loading.keybindings = false;
                    match result {
                        Ok(keybindings) => {
                            self.work.keybindings = keybindings;
                            self.auth.preferences.legacy.clear();
                            self.auth.preferences.loaded = true;
                            self.work.show_settings = false;
                            self.work.shortcut_settings = Default::default();
                            self.runtime.notice = Some("Keyboard shortcuts saved".to_string());
                            self.runtime.error = None;
                        }
                        Err(error) => {
                            self.work.shortcut_settings.error = Some(error.to_string());
                            self.runtime.error = Some(error.to_string());
                        }
                    }
                }
                UiMessage::RequestFailed { error, .. } => {
                    self.invalidate_async_ownership();
                    self.runtime.error = Some(error.to_string());
                }
                UiMessage::FolderUploadProgress { request, progress } => {
                    if !self.request_is_current(&request, true) {
                        return None;
                    }
                    self.loading.uploading = true;
                    self.loading.upload_progress = Some(progress);
                    self.runtime.error = None;
                    ctx.request_repaint();
                }
                UiMessage::FolderUploadFinished { request, result } => {
                    if !self.request_is_current(&request, true) {
                        return None;
                    }
                    self.loading.uploading = false;
                    self.loading.upload_progress = None;
                    match result {
                        Ok(message) => {
                            self.runtime.notice = Some(message);
                            self.runtime.error = None;
                            self.admin.upload_error = None;
                            self.request_admin_dataset();
                            self.request_dataset_list();
                        }
                        Err(error) => {
                            self.admin.upload_error = Some(error.to_string());
                            self.runtime.error = Some(error.to_string());
                        }
                    }
                }
                UiMessage::PersistenceFinished(completion) => {
                    self.handle_persistence_completion(*completion);
                }
            message => return Some(message),
        }
        None
    }
}
