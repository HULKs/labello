use super::*;
use labello_domain::*;
use labello_storage::prelabel::{InferenceFuture, PrelabelLimits, PrelabelRunner, PrelabelService};

struct Runner(PrelabelExecutionKind, usize);
impl PrelabelRunner for Runner {
    fn inspect(&self, _model: Vec<u8>) -> labello_storage::prelabel::ModelInspectionFuture {
        Box::pin(async {
            Ok(PrelabelModelInspection {
                model_digest: "a".repeat(64),
                inputs: vec![],
                input_size: Some(320),
                outputs: vec![PrelabelModelOutput {
                    tensor: PrelabelTensor {
                        name: "output0".into(),
                        data_type: "float32".into(),
                        shape: vec![],
                    },
                    profile: Some(YoloOutputProfile {
                        class_count: 1,
                        class_names: vec![],
                        keypoint_count: 0,
                    }),
                    problem: None,
                }],
                problem: None,
            })
        })
    }

    fn infer(
        &self,
        _owner: labello_storage::prelabel::InferenceOwner,
        _: Vec<u8>,
        _: Vec<u8>,
        config: PrelabelConfig,
        task: TaskDefinition,
    ) -> InferenceFuture {
        let execution = self.0.clone();
        let count = self.1;
        Box::pin(async move {
            Ok(PrelabelInferenceResult {
                execution,
                suggestions: (0..count)
                    .map(|index| PrelabelSuggestion {
                        suggestion_id: format!("candidate_{index}"),
                        config_id: config.config_id.clone(),
                        task_id: task.task_id.clone(),
                        class_id: "pixel".into(),
                        confidence: 0.9,
                        geometry: AnnotationGeometry::BoundingBox(BoundingBox {
                            x: 0.1 + 0.45 * index as f32,
                            y: 0.1,
                            width: 0.4,
                            height: 0.4,
                        }),
                        evidence: None,
                    })
                    .collect(),
            })
        })
    }
}

#[tokio::test]
async fn model_check_accepts_an_unsaved_filename_and_enforces_admin_csrf_and_path_limits() {
    let fixture = Fixture::new().await;
    let route = "/datasets/ds/prelabel-model-check";
    let request = json!({"location": "model.onnx"});
    assert_eq!(
        fixture
            .request("POST", route, "admin", request.clone())
            .await
            .status(),
        StatusCode::OK
    );
    for actor in ["other_annotator", "outsider"] {
        assert_eq!(
            fixture
                .request("POST", route, actor, request.clone())
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    for location in [
        "../model.onnx",
        "/tmp/model.onnx",
        "https://example.com/model.onnx",
    ] {
        assert_eq!(
            fixture
                .request("POST", route, "admin", json!({"location": location}))
                .await
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
    let missing = fixture
        .request("POST", route, "admin", json!({"location":"missing.onnx"}))
        .await;
    assert_eq!(missing.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body = response_json(missing).await;
    assert!(
        !body
            .to_string()
            .contains(fixture._temp.path().to_str().unwrap())
    );
    assert_eq!(
        fixture
            .request("POST", route, "admin", json!({"location":"x".repeat(5000)}))
            .await
            .status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    assert_eq!(
        fixture
            .request(
                "POST",
                "/datasets/missing/prelabel-model-check",
                "admin",
                request.clone()
            )
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    let denied = fixture
        .app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(route)
                .header("x-test-user-id", "admin")
                .header(crate::csrf::HEADER, "invalid")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(request.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn explicit_model_mapping_rejects_unknown_dataset_classes_and_round_trips() {
    let fixture = Fixture::new().await;
    let mut metadata = fixture.repo.load_dataset_config().await.unwrap();
    let spec = metadata.prelabel_configs[0].yolo.as_mut().unwrap();
    spec.use_explicit_mapping(80);
    spec.output_name = Some("output0".into());
    spec.class_mappings[0].model_class_id = 32;
    let save = async |m: &DatasetMetadata| {
        let baseline = fixture.repo.load_dataset_config().await.unwrap();
        let revision = DatasetConfig::revision(&baseline).unwrap();
        let body = labello_wire::UpdateDatasetConfigRequest::from_metadata(m, revision);
        fixture
            .request(
                "PUT",
                "/datasets/ds/admin",
                "admin",
                serde_json::to_value(body).unwrap(),
            )
            .await
    };
    assert_eq!(save(&metadata).await.status(), StatusCode::OK);
    assert_eq!(
        fixture
            .repo
            .load_dataset_config()
            .await
            .unwrap()
            .prelabel_configs,
        metadata.prelabel_configs
    );
    metadata.prelabel_configs[0]
        .yolo
        .as_mut()
        .unwrap()
        .class_mappings[0]
        .class_id = "unknown".into();
    assert_eq!(save(&metadata).await.status(), StatusCode::BAD_REQUEST);
}

struct Fixture {
    _temp: tempfile::TempDir,
    app: axum::Router,
    repo: labello_storage::DatasetRepository,
    service: PrelabelService,
    state: ApiState,
    image: ImageId,
}

#[tokio::test]
async fn workflow_model_selection_rejects_new_multiple_models_but_preserves_legacy_lists() {
    let fixture = Fixture::new().await;
    let mut metadata = fixture.repo.load_dataset_config().await.unwrap();
    let mut second = metadata.prelabel_configs[0].clone();
    second.config_id = "second".into();
    metadata.prelabel_configs.push(second);
    fixture.repo.save_dataset(&metadata).await.unwrap();
    let submit = async |metadata: labello_domain::DatasetMetadata| {
        let baseline = fixture.repo.load_dataset_config().await.unwrap();
        let revision = labello_domain::DatasetConfig::revision(&baseline).unwrap();
        let form = labello_wire::UpdateDatasetConfigRequest::from_metadata(&metadata, revision);
        fixture
            .request(
                "PUT",
                "/datasets/ds/admin",
                "admin",
                serde_json::to_value(form).unwrap(),
            )
            .await
            .status()
    };
    metadata.tasks[0].prelabel_config_ids.push("second".into());
    assert_eq!(submit(metadata.clone()).await, StatusCode::BAD_REQUEST);
    // Old datasets can retain their ordered list until an admin chooses a replacement.
    fixture.repo.save_dataset(&metadata).await.unwrap();
    assert_eq!(submit(metadata.clone()).await, StatusCode::OK);
    metadata.tasks[0].prelabel_config_ids.reverse();
    assert_eq!(submit(metadata.clone()).await, StatusCode::BAD_REQUEST);
    metadata.tasks[0].prelabel_config_ids.truncate(1);
    assert_eq!(submit(metadata).await, StatusCode::OK);
}

#[tokio::test]
async fn server_gpu_provenance_survives_acceptance_replay_snapshots() {
    for execution in [
        PrelabelExecutionKind::ServerCuda,
        PrelabelExecutionKind::ServerWebGpu,
    ] {
        let fixture = Fixture::with_execution(execution.clone()).await;
        let (hint, saved) = fixture.accept("accepted", true).await;
        assert_eq!(
            hint.evidence.as_ref().unwrap().provenance.execution,
            execution
        );
        assert_eq!(
            hint.evidence.as_ref().unwrap().provenance.trust,
            PredictionTrust::ServerGenerated
        );
        let annotation = saved.current_annotation(&"accepted".into()).unwrap();
        assert!(matches!(
            &annotation.origin,
            AnnotationOrigin::Prelabel { .. }
        ));
        let mut replayed = ImageState::new(fixture.image());
        for event in fixture.repo.load_events(&fixture.image()).await.unwrap() {
            replayed.apply_event(&event).unwrap();
            assert_eq!(
                serde_json::from_slice::<ImageState>(&serde_json::to_vec(&replayed).unwrap())
                    .unwrap(),
                replayed
            );
        }
        assert_eq!(saved, replayed);
        let snapshot = fixture.repo.create_snapshot().await.unwrap();
        let bytes = fixture
            .repo
            .snapshot_file(
                &snapshot.snapshot_id,
                &format!("annotations/{}/state.json", fixture.image()),
            )
            .await
            .unwrap();
        assert_eq!(serde_json::from_slice::<ImageState>(&bytes).unwrap(), saved);
    }
}
impl Fixture {
    async fn new() -> Self {
        Self::with_execution(PrelabelExecutionKind::ServerCpu).await
    }
    async fn with_execution(execution: PrelabelExecutionKind) -> Self {
        Self::with_configuration(execution, ReviewWorkflow::Approval).await
    }
    async fn with_configuration(execution: PrelabelExecutionKind, review: ReviewWorkflow) -> Self {
        Self::dataset(execution, review, false).await
    }

    async fn dataset(execution: PrelabelExecutionKind, review: ReviewWorkflow, v4: bool) -> Self {
        let temp = tempfile::tempdir().unwrap();
        std::fs::create_dir(temp.path().join("models")).unwrap();
        std::fs::write(temp.path().join("models/model.onnx"), b"test runner model").unwrap();
        let service = PrelabelService::new(
            temp.path(),
            &temp.path().join("models"),
            PrelabelLimits::default(),
            std::sync::Arc::new(Runner(execution, if v4 { 2 } else { 1 })),
        )
        .await
        .unwrap();
        let state = ApiState::new(temp.path()).with_prelabel_service(service.clone());
        let app = router(state.clone());
        create_dataset(&app).await;
        configure_pixel_task(&app).await;
        upload_test_image(&app, "prelabel.png", &png_bytes(100, 100)).await;
        let repo = state.repo(&"ds".into()).unwrap().as_ref().clone();
        let mut metadata = repo.load_dataset_config().await.unwrap();
        metadata.tasks[0].review.workflow = review;
        metadata.tasks[0].prelabel_config_ids = vec!["model".into()];
        metadata.prelabel_configs = vec![PrelabelConfig {
            config_id: "model".into(),
            name: "Model".into(),
            model: ModelSpec {
                model_id: "yolo".into(),
                display_name: "YOLO".into(),
                version: Some("1".into()),
                location: "model.onnx".into(),
            },
            execution: PrelabelExecution::ServerSide { command: vec![] },
            output_processing: OutputProcessing {
                confidence_threshold: 0.25,
                suppress_overlaps_iou: None,
            },
            available_to_annotators: true,
            yolo: Some(YoloModelSpec {
                input_size: 320,
                class_ids: vec![Some("pixel".into())],
                keypoints: vec![],
                ..Default::default()
            }),
        }];
        repo.save_dataset(&metadata).await.unwrap();
        if v4 {
            repo.upgrade_v4().await.unwrap();
            repo.activate_v4().await.unwrap();
        }
        let image = repo
            .load_images_index()
            .await
            .unwrap()
            .images_by_hash
            .into_values()
            .next()
            .unwrap()
            .image_id;
        let prepared = service
            .command(
                &"ds".into(),
                repo.clone(),
                PrelabelAdminCommand::Preflight {
                    mappings: BTreeMap::new(),
                },
            )
            .await
            .unwrap();
        service
            .command(
                &"ds".into(),
                repo.clone(),
                PrelabelAdminCommand::Start {
                    run_id: prepared.runs[0].run_id.clone(),
                },
            )
            .await
            .unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let jobs = service.admin_state(&"ds".into()).await.unwrap();
                if jobs
                    .runs
                    .iter()
                    .all(|run| run.phase == PrelabelRunPhase::Completed)
                {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        Self {
            _temp: temp,
            app,
            repo,
            service,
            state,
            image,
        }
    }
    fn image(&self) -> ImageId {
        self.image.clone()
    }
    async fn request(
        &self,
        method: &str,
        path: &str,
        user: &str,
        body: Value,
    ) -> axum::response::Response {
        self.app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header("x-test-user-id", user)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
    }
    async fn reset(&self) {
        let response = self
            .request(
                "POST",
                "/datasets/ds/prelabel-management",
                "admin",
                serde_json::to_value(PrelabelAdminCommand::Reset {
                    scope: Default::default(),
                })
                .unwrap(),
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    async fn accept(
        &self,
        id: &str,
        reset_after_display: bool,
    ) -> (PrelabelSuggestion, ImageState) {
        self.service
            .synchronize_workflows(&"ds".into(), self.repo.clone(), true)
            .await
            .unwrap();
        let session = self.state.create_session("admin".into()).unwrap();
        let (target, mut visit) = display_test_work(
            &self.app,
            &session,
            "ds",
            "bounding_box:pixel",
            "annotation",
            "objects",
        )
        .await;
        let prepared = self.repo.load_image_state(&self.image()).await.unwrap();
        let suggestion = &visit["editor"]["suggestions"][0]["suggestionId"];
        let hint = prepared.workflow_preparations[&TaskId::from("bounding_box:pixel")]
            .prelabels
            .iter()
            .find(|h| h.suggestion_id.as_str() == suggestion.as_str().unwrap())
            .unwrap()
            .clone();
        if reset_after_display {
            self.reset().await;
            let (status, refreshed) =
                workspace_post(&self.app, &session, "/work/display", target.clone()).await;
            assert_eq!(status, StatusCode::OK);
            visit = refreshed;
        }
        let cmd = json!({"target":target,"expectedRevision":visit["revision"],"operationId":id,"intent":{"kind":"confirmSuggestion","annotationId":id}});
        let (status, receipt) =
            workspace_post(&self.app, &session, "/work/command", cmd.clone()).await;
        assert_eq!(status, StatusCode::OK, "{receipt}");
        assert_eq!(
            workspace_post(&self.app, &session, "/work/command", cmd)
                .await
                .1["receipt"],
            receipt["receipt"]
        );
        (
            hint,
            self.repo.rebuild_image_state(&self.image()).await.unwrap(),
        )
    }
}
#[tokio::test]
async fn annotators_cannot_select_models_generate_hints_or_download_models() {
    let f = Fixture::new().await;
    for (method, route) in [
        ("POST", "/datasets/ds/prelabel-suggestions"),
        ("GET", "/datasets/ds/prelabel-retained"),
        ("GET", "/datasets/ds/prelabel-generation"),
        ("POST", "/datasets/ds/prelabel-browser-result"),
        ("GET", "/datasets/ds/prelabels/model/model"),
    ] {
        for actor in ["admin", "other_annotator"] {
            assert_eq!(
                f.request(method, route, actor, json!({})).await.status(),
                StatusCode::NOT_FOUND,
                "{method} {route}"
            );
        }
    }
    for actor in ["other_annotator", "outsider"] {
        assert_eq!(
            f.request(
                "POST",
                "/datasets/ds/prelabel-management",
                actor,
                serde_json::to_value(PrelabelAdminCommand::Reset {
                    scope: Default::default()
                })
                .unwrap()
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
    }
}

#[tokio::test]
async fn accepted_prelabel_survives_later_edits_snapshots_statistics_and_ground_truth_export() {
    let f =
        Fixture::with_configuration(PrelabelExecutionKind::ServerCpu, ReviewWorkflow::None).await;
    let (hint, state) = f.accept("accepted", false).await;
    let original = state.current_annotation(&"accepted".into()).unwrap();
    let session = f.state.create_session("admin".into()).unwrap();
    let (target, visit) = display_test_work(
        &f.app,
        &session,
        "ds",
        "bounding_box:pixel",
        "annotation",
        "overview",
    )
    .await;
    let cmd = json!({"target":target,"expectedRevision":visit["revision"],"operationId":"edit","intent":{"kind":"confirm","changes":[{"kind":"edit","annotationId":"accepted","expectedVersion":1,"geometry":{"kind":"box","x":0.2,"y":0.2,"width":0.4,"height":0.4}}]}});
    let (status, receipt) = workspace_post(&f.app, &session, "/work/command", cmd).await;
    assert_eq!(status, StatusCode::OK, "{receipt}");
    let saved = f.repo.rebuild_image_state(&f.image()).await.unwrap();
    let current = saved.current_annotation(&"accepted".into()).unwrap();
    assert_eq!(current.origin, original.origin);
    assert_eq!(current.version, 2);
    assert_eq!(
        current.revision_source,
        RevisionSource::Human {
            action: HumanRevisionKind::Edited
        }
    );
    assert_eq!(
        saved.task_states[&hint.task_id].status,
        TaskStatus::Completed
    );

    let snapshot = f.repo.create_snapshot().await.unwrap();
    assert!(
        snapshot
            .files
            .iter()
            .all(|file| !file.path.contains("prelabels/"))
    );
    let bytes = f
        .repo
        .snapshot_file(
            &snapshot.snapshot_id,
            &format!("annotations/{}/state.json", f.image()),
        )
        .await
        .unwrap();
    assert_eq!(serde_json::from_slice::<ImageState>(&bytes).unwrap(), saved);
    let stats = f.repo.dataset_stats().await.unwrap();
    assert_eq!(stats.provenance.accepted_prelabel_annotations, 1);
    assert_eq!(stats.completed_tasks, 1);
    let mut event = f
        .repo
        .load_events(&f.image())
        .await
        .unwrap()
        .into_iter()
        .find(|event| matches!(event.payload, EventPayload::AnnotationVersionCreated { .. }))
        .unwrap();
    event.schema_version = LEGACY_SCHEMA_VERSION;
    assert!(serde_json::to_value(event).is_err());

    let export = labello_storage::export::ExportService::new(f._temp.path(), Default::default())
        .await
        .unwrap();
    let options = ExportOptions {
        class_order: None,
        profile: ExportProfile::UltralyticsYoloDetectV1,
        classes: BTreeSet::from([ExportClassSelection {
            task_id: hint.task_id,
            class_id: hint.class_id,
        }]),
        fallback_split: ExportSplit::Train,
        splits: ExportSplit::all(),
        split_choices: BTreeMap::new(),
    };
    let job = export
        .preflight(&"ds".into(), f.repo.clone(), options)
        .await
        .unwrap();
    let settle = || async {
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            loop {
                let job = export.job(&"ds".into(), &job.job_id).await.unwrap();
                if !job.phase.is_active() {
                    return job;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap()
    };
    let ready = settle().await;
    assert_eq!(ready.phase, labello_storage::export::ExportPhase::Ready);
    assert_eq!(ready.summary.as_ref().unwrap().objects, 1);
    export.start(&"ds".into(), &job.job_id).await.unwrap();
    assert_eq!(
        settle().await.phase,
        labello_storage::export::ExportPhase::Succeeded
    );
    let (file, _, _permit) = export.download(&"ds".into(), &job.job_id).await.unwrap();
    assert!(file.metadata().unwrap().len() > 0);
}

#[tokio::test]
async fn sessions_report_prelabel_availability_without_requiring_generation() {
    for available in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let mut state = ApiState::new(temp.path())
            .with_session_cookie_secure(false)
            .with_browser_origins(vec!["https://app.example.com".into()])
            .unwrap()
            .with_local_admin_login(Some("admin".into()));
        if available {
            let models = temp.path().join("models");
            std::fs::create_dir(&models).unwrap();
            state = state.with_prelabel_service(
                PrelabelService::new(
                    temp.path(),
                    &models,
                    PrelabelLimits::default(),
                    std::sync::Arc::new(Runner(PrelabelExecutionKind::ServerCpu, 1)),
                )
                .await
                .unwrap(),
            );
        }
        let app = router(state);
        let login = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/auth/local-admin")
                    .header(header::ORIGIN, "https://app.example.com")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(login.status(), StatusCode::OK);
        let cookie = login.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        assert_eq!(response_json(login).await["prelabelAvailable"], available);
        let me = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/me")
                    .header(header::COOKIE, cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(me.status(), StatusCode::OK);
        assert_eq!(me.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(response_json(me).await["prelabelAvailable"], available);
        let unauthenticated = app
            .oneshot(Request::builder().uri("/me").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(unauthenticated.status(), StatusCode::UNAUTHORIZED);
    }
}

#[tokio::test]
async fn prediction_selection_is_revision_pinned_and_admitted_once() {
    let f = Fixture::new().await;
    let state = ApiState::new(f._temp.path()).with_prelabel_service(f.service.clone());
    let app = production_router(state.clone());
    let session = state.create_session("admin".into()).unwrap();
    let submit = async |uri: &str, body: Value, csrf: &str| {
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header(
                        header::COOKIE,
                        format!("labello_session={}", session.cookie),
                    )
                    .header(crate::csrf::HEADER, csrf)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
    };
    let selection = json!({"workflowIds":["bounding_box:pixel"]});
    let base = "/datasets/ds/predictions";
    let dry_run = format!("{base}/dry-run");
    assert_eq!(
        submit(&dry_run, selection.clone(), "invalid")
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let estimate = response_json(submit(&dry_run, selection.clone(), &session.csrf).await).await;
    assert_eq!(estimate["workflows"][0]["reusable"], 1);
    let record = f
        .repo
        .load_dataset()
        .await
        .unwrap()
        .images
        .into_values()
        .next()
        .unwrap();
    let file = std::fs::File::open(f.repo.root().join(record.canonical_path)).unwrap();
    let original_time = file.metadata().unwrap().modified().unwrap();
    file.set_modified(original_time + std::time::Duration::from_secs(2))
        .unwrap();
    let changed = response_json(submit(&dry_run, selection.clone(), &session.csrf).await).await;
    assert_ne!(changed["revision"], estimate["revision"]);
    file.set_modified(original_time).unwrap();
    let input = json!({"selection":selection,"revision":estimate["revision"]});
    let route = format!("{base}/generate");
    assert_eq!(
        f.request("POST", &route, "other_annotator", input.clone())
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let mut changes = state.changes.subscribe();
    let job = response_json(submit(&route, input.clone(), &session.csrf).await).await;
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            if let labello_storage::changes::Change::JobProgress(
                dataset,
                id,
                labello_contract::jobs::JobPhase::Finished,
                progress,
            ) = changes.recv().await.unwrap()
            {
                assert_eq!(dataset.as_str(), "ds");
                assert_eq!(id.to_string(), job["id"]);
                assert_eq!(progress.processed, 1);
                break;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(job["kind"], "prelabel");
    let before = response_json(f.request("GET", "/jobs", "admin", json!({})).await).await;
    let stale = f.request("POST", &route, "admin", input).await;
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    assert_eq!(
        response_json(stale).await["fieldErrors"][0]["code"],
        "staleRevision"
    );
    let after = response_json(f.request("GET", "/jobs", "admin", json!({})).await).await;
    assert_eq!(
        before.as_array().unwrap().len(),
        after.as_array().unwrap().len()
    );
    f.reset().await;
    let rows = response_json(f.request("GET", base, "admin", json!({})).await).await;
    assert_eq!(rows[0]["preparation"]["status"], "paused");
    assert_eq!(rows[0]["runId"], job["id"]);
    assert!(rows[0]["updatedAt"].is_string());
    let mut paused = response_json(submit(&dry_run, selection.clone(), &session.csrf).await).await;
    let recorded: Value = serde_json::from_str(include_str!(
        "../../../labello-contract/fixtures/prediction-selection.json"
    ))
    .unwrap();
    // These fields are minted by the run and checked above.
    paused["revision"] = recorded["dryRun"]["revision"].clone();
    assert_eq!(paused["workflows"][0]["runId"], job["id"]);
    paused["workflows"][0]["runId"] = recorded["dryRun"]["workflows"][0]["runId"].clone();
    assert_eq!(json!({"selection":selection, "dryRun":paused}), recorded);
}

#[tokio::test]
async fn v4_prediction_acceptance_replay_every_prefix() {
    let f = Fixture::dataset(
        PrelabelExecutionKind::ServerCpu,
        ReviewWorkflow::Approval,
        true,
    )
    .await;
    let image = f.image();
    f.accept("accepted_0", false).await;
    let native = AnnotationVersion::native(
        "manual".into(),
        "bounding_box:pixel".into(),
        "pixel".into(),
        AnnotationType::BoundingBox,
        AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.2,
        }),
        "admin".into(),
        now(),
    );
    append_test_event(
        &f.app,
        &image,
        json!({"kind":"annotation_version_created","annotation":native}),
    )
    .await;
    let events = f.repo.load_events(&image).await.unwrap();
    assert!(
        events
            .iter()
            .all(|event| event.schema_version == POSE_SCHEMA_VERSION)
    );
    assert_eq!(
        f.repo.load_image_state(&image).await.unwrap(),
        replay_every_prefix(&image, &events)
    );
}

#[tokio::test]
async fn prediction_scope_changes_are_authorized_revision_pinned_and_preserve_accepted_work() {
    let f = Fixture::new().await;
    let service = ApiState::new(f._temp.path()).with_prelabel_service(f.service.clone());
    let app = production_router(service.clone());
    let admin = service.create_session("admin".into()).unwrap();
    let other = service.create_session("other_annotator".into()).unwrap();
    let call = async |method: &str, path: &str, body: Value, authorized: bool, valid_csrf: bool| {
        let session = if authorized { &admin } else { &other };
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header(
                header::COOKIE,
                format!("labello_session={}", session.cookie),
            )
            .header(
                crate::csrf::HEADER,
                if valid_csrf {
                    session.csrf.as_str()
                } else {
                    "wrong"
                },
            )
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        app.clone().oneshot(request).await.unwrap()
    };
    let list = "/datasets/ds/predictions";
    let preview = "/datasets/ds/predictions/scope/preview";
    let apply = "/datasets/ds/predictions/scope";
    let reset = json!({"action":"reset","scope":{"kind":"intersection","workflowId":"bounding_box:pixel","configId":"model"}});
    let resume = json!({"action":"resume","scope":{"kind":"model","configId":"model"}});
    let read = async |input: &Value| {
        let response = call("POST", preview, input.clone(), true, true).await;
        assert_eq!(response.status(), StatusCode::OK);
        response_json(response).await
    };
    let change = async |mut input: Value, revision: &Value| {
        input["revision"] = revision.clone();
        call("POST", apply, input, true, true).await
    };
    for path in [preview, apply] {
        let mut input = reset.clone();
        if path == apply {
            input["revision"] = json!("unexamined");
        }
        assert_eq!(
            call("POST", path, input.clone(), false, true)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            call("POST", path, input, true, false).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let unknown = json!({"action":"reset","scope":{"kind":"workflow","workflowId":"missing"}});
    assert_eq!(
        call("POST", preview, unknown, true, true).await.status(),
        StatusCode::BAD_REQUEST
    );
    let mut invalid = reset.clone();
    invalid["scope"] = json!({"kind":"dataset","workflowId":"typo"});
    assert!(
        !call("POST", preview, invalid, true, true)
            .await
            .status()
            .is_success()
    );
    let initial = read(&reset).await;
    assert_eq!(initial["retainedResults"], 1);
    assert_eq!(initial["affectedRuns"], 0);
    assert_eq!(initial["scopes"][0]["paused"], false);
    assert_eq!(
        change(resume.clone(), &read(&resume).await["revision"])
            .await
            .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        change(reset.clone(), &read(&resume).await["revision"])
            .await
            .status(),
        StatusCode::CONFLICT
    );

    f.accept("accepted", false).await;
    let before = f.repo.rebuild_image_state(&f.image()).await.unwrap();
    let events = f.repo.load_events(&f.image()).await.unwrap();
    let mut config = f.repo.load_dataset_config().await.unwrap();
    let mut second = config.prelabel_configs[0].clone();
    second.config_id = "alternate".into();
    config.prelabel_configs.push(second);
    config.tasks[0].prelabel_config_ids.push("alternate".into());
    f.repo.save_dataset(&config).await.unwrap();
    assert_eq!(
        change(reset.clone(), &initial["revision"]).await.status(),
        StatusCode::CONFLICT
    );
    let current = read(&reset).await;
    assert_eq!(
        change(reset.clone(), &current["revision"]).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        change(reset.clone(), &current["revision"]).await.status(),
        StatusCode::CONFLICT
    );
    let listed = response_json(call("GET", list, Value::Null, true, true).await).await;
    assert_eq!(listed[0]["preparation"]["status"], "paused");
    assert_eq!(
        listed[0]["preparation"]["scope"],
        json!({"workflowId":"bounding_box:pixel","configId":"model"})
    );
    let all = read(&json!({"action":"reset","scope":{"kind":"dataset"}})).await;
    let pairs = all["scopes"].as_array().unwrap();
    assert_eq!(pairs.len(), 2);
    let paused = pairs.iter().find(|s| s["configId"] == "model").unwrap();
    assert_eq!(paused["paused"], true);
    assert!(paused["runId"].is_string() && paused["updatedAt"].is_string());
    assert_eq!(listed[0]["runId"], paused["runId"]);
    assert_eq!(listed[0]["updatedAt"], paused["updatedAt"]);
    assert_eq!(
        pairs.iter().find(|s| s["configId"] == "alternate").unwrap()["paused"],
        false
    );
    assert_eq!(read(&reset).await["retainedResults"], 0);
    let plan = read(&resume).await;
    assert_eq!(
        change(resume.clone(), &plan["revision"]).await.status(),
        StatusCode::NO_CONTENT
    );
    let listed = response_json(call("GET", list, Value::Null, true, true).await).await;
    assert_ne!(listed[0]["preparation"]["status"], "paused");
    assert_eq!(read(&resume).await["scopes"][0]["paused"], false);
    assert!(
        f.repo
            .load_events(&f.image())
            .await
            .unwrap()
            .starts_with(&events)
    );
    assert_eq!(
        f.repo
            .rebuild_image_state(&f.image())
            .await
            .unwrap()
            .annotations,
        before.annotations
    );
}

#[tokio::test]
async fn prediction_scope_preview_counts_jobs_and_resumes_a_legacy_pause() {
    let f = Fixture::new().await;
    let legacy = "/datasets/ds/prelabel-management";
    let predictions = "/datasets/ds/predictions";
    let preview = "/datasets/ds/predictions/scope/preview";
    let apply = "/datasets/ds/predictions/scope";
    let task = "bounding_box:pixel";
    let reset = json!({"action":"reset","scope":{"kind":"workflow","workflowId":task}});
    let before = response_json(f.request("POST", preview, "admin", reset.clone()).await).await;
    assert_eq!(before["affectedRuns"], 0);
    let response = f
        .request(
            "POST",
            legacy,
            "admin",
            json!({"action":"preflight","mappings":{}}),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    let mut stale = reset.clone();
    stale["revision"] = before["revision"].clone();
    assert_eq!(
        f.request("POST", apply, "admin", stale).await.status(),
        StatusCode::CONFLICT
    );
    let current = response_json(f.request("POST", preview, "admin", reset.clone()).await).await;
    assert_eq!(current["affectedRuns"], 1);
    let mut command = reset;
    command["revision"] = current["revision"].clone();
    assert_eq!(
        f.request("POST", apply, "admin", command).await.status(),
        StatusCode::NO_CONTENT
    );
    let admin = response_json(f.request("GET", legacy, "admin", Value::Null).await).await;
    assert!(
        admin["runs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["phase"] == "cancelled")
    );
    for action in ["resume", "reset"] {
        let response = f
            .request(
                "POST",
                legacy,
                "admin",
                json!({"action":action,"scope":{"taskId":task,"configId":"model"}}),
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK);
    }
    let paused = response_json(f.request("GET", predictions, "admin", Value::Null).await).await;
    assert_eq!(paused[0]["preparation"]["status"], "paused");
    let mut resume = json!({"action":"resume","scope":{"kind":"dataset"}});
    let plan = response_json(f.request("POST", preview, "admin", resume.clone()).await).await;
    assert_eq!(plan["retainedResults"], 0);
    assert_eq!(plan["affectedRuns"], 0);
    resume["revision"] = plan["revision"].clone();
    assert_eq!(
        f.request("POST", apply, "admin", resume).await.status(),
        StatusCode::NO_CONTENT
    );
    let admin = response_json(f.request("GET", legacy, "admin", Value::Null).await).await;
    assert_eq!(admin["pausedScopes"], json!([]));
}
