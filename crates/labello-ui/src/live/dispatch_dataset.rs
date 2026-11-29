impl LabelloApp {
    fn dispatch_dataset_command(
        &self,
        api: Rc<dyn labello_client::LabelloApi>,
        command: UiCommand,
    ) -> Option<UiCommand> {
        match command {
            UiCommand::DatasetList { request } => self.spawn_message(request.clone(), async move {
                UiMessage::DatasetList {
                    request,
                    result: api.list_datasets().await.map_err(UiRequestError::from),
                }
            }),
            UiCommand::LoadSchemaSource { request, dataset_id } => {
                self.spawn_message(request.clone(), async move {
                    UiMessage::SchemaSourceLoaded {
                        request,
                        result: Box::new(api.get_admin_dataset(&dataset_id).await.map_err(UiRequestError::from)),
                    }
                });
            }
            UiCommand::CreateDataset {
                request,
                dataset_id,
                name,
                admin_user_id,
                schema_source_dataset_id,
                source_revision,
            } => self.spawn_message(request.clone(), async move {
                UiMessage::DatasetCreated {
                    request,
                    result: Box::new(
                        api.create_dataset(labello_client::CreateDatasetRequest {
                            dataset_id,
                            name,
                            admin_user_id,
                            schema_source_dataset_id,
                            source_revision,
                        })
                        .await
                        .map_err(UiRequestError::from),
                    ),
                }
            }),
            UiCommand::LoadDataset {
                request,
                dataset_id,
            } => self.spawn_message(request.clone(), async move {
                let result = async {
                    let metadata = api.get_dataset(&dataset_id).await?;
                    Ok::<_, labello_client::ClientError>(LoadedDataset {
                        metadata,
                    })
                }
                .await
                .map_err(UiRequestError::from);
                UiMessage::DatasetLoaded {
                    request,
                    result: Box::new(result),
                }
            }),
            UiCommand::LoadAdmin {
                request,
                dataset_id,
            } => self.spawn_message(request.clone(), async move {
                let result = async {
                    let metadata = api.get_admin_dataset(&dataset_id).await?;
                    let users = api.list_dataset_users(&dataset_id).await?;
                    Ok::<_, labello_client::ClientError>(LoadedAdmin { metadata, users })
                }
                .await
                .map_err(UiRequestError::from);
                UiMessage::AdminLoaded {
                    request,
                    result: Box::new(result),
                }
            }),
            UiCommand::SaveAdmin { request, metadata, expected_revision } => {
                let dataset_id = metadata.dataset_id.clone();
                let update = UpdateDatasetConfigRequest::from_metadata(&metadata, expected_revision);
                self.spawn_message(request.clone(), async move {
                    let result = async {
                        api.update_dataset_config(&dataset_id, update).await?;
                        api.get_admin_dataset(&dataset_id).await
                    }
                    .await
                    .map_err(UiRequestError::from);
                    UiMessage::AdminSaved { request, result: Box::new(result) }
                });
            }
            UiCommand::SaveDatasetRoles {
                request,
                dataset_id,
                user_id,
                roles,
            } => self.spawn_message(request.clone(), async move {
                let result = async {
                    let user = api
                        .set_dataset_roles(&dataset_id, SetDatasetRolesRequest { user_id, roles })
                        .await?;
                    let metadata = api.get_admin_dataset(&dataset_id).await?;
                    Ok::<_, labello_client::ClientError>((user, metadata))
                }
                .await
                .map_err(UiRequestError::from);
                UiMessage::DatasetRolesSaved { request, result: Box::new(result) }
            }),
            UiCommand::LoadImages {
                request,
                dataset_id,
                query,
            } => self.spawn_message(request.clone(), async move {
                UiMessage::ImagesLoaded {
                    request,
                    result: api
                        .list_images(&dataset_id, query)
                        .await
                        .map_err(UiRequestError::from),
                }
            }),
            UiCommand::LoadSnapshots {
                request,
                dataset_id,
            } => self.spawn_message(request.clone(), async move {
                UiMessage::SnapshotsLoaded {
                    request,
                    result: api
                        .list_snapshots(&dataset_id)
                        .await
                        .map_err(UiRequestError::from),
                }
            }),
            UiCommand::CreateSnapshot {
                request,
                dataset_id,
            } => self.spawn_message(request.clone(), async move {
                UiMessage::SnapshotCreated {
                    request,
                    result: api
                        .create_snapshot(&dataset_id)
                        .await
                        .map_err(UiRequestError::from),
                }
            }),
            UiCommand::DownloadSnapshot {
                request,
                dataset_id,
                snapshot_id,
                path,
            } => self.spawn_message(request.clone(), async move {
                UiMessage::SnapshotDownloaded {
                    request,
                    result: api
                        .get_snapshot_file(&dataset_id, &snapshot_id, &path)
                        .await
                        .map_err(UiRequestError::from),
                }
            }),
            UiCommand::Ingest {
                request,
                dataset_id,
            } => self.spawn_message(request.clone(), async move {
                UiMessage::IngestJobLoaded {
                    request,
                    result: api
                        .start_ingest_job(&dataset_id)
                        .await
                        .map_err(UiRequestError::from),
                }
            }),
            UiCommand::PollIngest {
                request,
                dataset_id,
                job_id,
            } => self.spawn_message(request.clone(), async move {
                UiMessage::IngestJobLoaded {
                    request,
                    result: api
                        .get_ingest_job(&dataset_id, &job_id)
                        .await
                        .map_err(UiRequestError::from),
                }
            }),
            command => return Some(command),
        }
        None
    }
}
