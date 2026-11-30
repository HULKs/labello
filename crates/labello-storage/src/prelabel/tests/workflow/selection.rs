use super::*;
use labello_contract::{jobs::JobResource, predictions::*};

fn boxes() -> PredictionSelection {
    PredictionSelection {
        workflow_ids: ["boxes".to_owned()].into(),
    }
}

async fn estimate(f: &Fixture) -> PredictionDryRun {
    f.service
        .prediction_dry_run(&f.dataset, &f.repo, &boxes())
        .await
        .unwrap()
}

async fn generate(f: &Fixture, revision: String) -> Result<JobResource> {
    f.service
        .generate_predictions(
            &f.dataset,
            f.repo.clone(),
            "admin".into(),
            GeneratePredictions {
                selection: boxes(),
                revision,
            },
        )
        .await
}

#[tokio::test]
async fn removed_source_fences_revision_and_blocks_fresh_admission() {
    let f = queue_fixture(Runner::default()).await;
    let before = estimate(&f).await;
    assert!(before.workflows[0].blockers.is_empty());
    std::fs::remove_file(f.repo.root().join("images/fresh.png")).unwrap();
    let after = estimate(&f).await;
    assert_eq!(
        after.workflows[0].blockers,
        [PredictionBlocker::ImagesUnavailable { count: 1 }]
    );
    assert_eq!(
        generate(&f, before.revision).await.unwrap_err(),
        PrelabelFailure::Stale
    );
    assert_eq!(
        generate(&f, after.revision).await.unwrap_err(),
        PrelabelFailure::NotReady
    );
    assert!(f.service.prediction_jobs().await.unwrap().is_empty());
}

#[tokio::test]
async fn detection_output_cannot_start_pose_job() {
    let f = queue_fixture(Runner::default()).await;
    let mut metadata = f.repo.load_dataset_config().await.unwrap();
    metadata.tasks[0].annotation_type = AnnotationType::Skeleton;
    metadata.tasks[0].skeleton = Some(SkeletonSpec {
        keypoints: vec![KeypointSpec {
            name: "nose".into(),
            required: true,
        }],
        edges: vec![],
        allow_hidden: false,
        allow_absent: false,
    });
    metadata.prelabel_configs[0]
        .yolo
        .as_mut()
        .unwrap()
        .keypoints = vec!["nose".into()];
    f.repo.save_dataset(&metadata).await.unwrap();
    let plan = estimate(&f).await;
    assert_eq!(
        plan.workflows[0].blockers,
        [PredictionBlocker::ModelIncompatible]
    );
    assert_eq!(
        generate(&f, plan.revision).await.unwrap_err(),
        PrelabelFailure::NotReady
    );
    assert!(f.service.prediction_jobs().await.unwrap().is_empty());
}

#[tokio::test]
async fn retained_result_limit_counts_existing_keys_once() {
    let mut f = queue_fixture(Runner::default()).await;
    f.service = PrelabelService::new(
        f.temp.path(),
        &f.temp.path().join("models"),
        PrelabelLimits {
            max_retained_results: 1,
            ..Default::default()
        },
        Arc::new(f.runner.clone()),
    )
    .await
    .unwrap();
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    f.finish().await;
    let plan = estimate(&f).await;
    assert_eq!(plan.workflows[0].reusable, 1);
    assert_eq!(
        plan.workflows[0].blockers,
        [PredictionBlocker::ResultLimit {
            projected: 3,
            limit: 1
        }]
    );
    assert_eq!(
        generate(&f, plan.revision).await.unwrap_err(),
        PrelabelFailure::NotReady
    );
    assert_eq!(f.service.prediction_jobs().await.unwrap().len(), 1);
}

#[tokio::test]
async fn missing_derived_result_fences_revision_and_regenerates_one_item() {
    let f = queue_fixture(Runner::default()).await;
    generate(&f, estimate(&f).await.revision).await.unwrap();
    f.finish().await;
    let before = estimate(&f).await;
    assert_eq!(before.workflows[0].reusable, 3);
    let key = f
        .service
        .lock(&f.dataset)
        .await
        .unwrap()
        .results
        .keys()
        .next()
        .unwrap()
        .clone();
    std::fs::remove_file(
        f.service
            .directory(&f.dataset)
            .unwrap()
            .join(format!("result-{key}.json")),
    )
    .unwrap();
    let after = estimate(&f).await;
    assert_eq!(after.workflows[0].reusable, 2);
    assert_eq!(
        generate(&f, before.revision).await.unwrap_err(),
        PrelabelFailure::Stale
    );
    assert_eq!(f.service.prediction_jobs().await.unwrap().len(), 1);
    generate(&f, after.revision).await.unwrap();
    f.finish().await;
    assert_eq!(estimate(&f).await.workflows[0].reusable, 3);
    assert_eq!(f.runner.calls.load(Ordering::SeqCst), 4);
}

#[tokio::test]
async fn failed_control_publication_leaves_no_job_or_inference() {
    let f = queue_fixture(Runner::default()).await;
    let before = estimate(&f).await;
    let path = f
        .service
        .directory(&f.dataset)
        .unwrap()
        .join("control.json");
    let saved = path.with_extension("saved");
    std::fs::rename(&path, &saved).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert_eq!(
        generate(&f, before.revision).await.unwrap_err(),
        PrelabelFailure::Storage
    );
    std::fs::remove_dir(&path).unwrap();
    std::fs::rename(&saved, &path).unwrap();
    assert!(f.service.prediction_jobs().await.unwrap().is_empty());
    assert_eq!(f.runner.calls.load(Ordering::SeqCst), 0);
}
