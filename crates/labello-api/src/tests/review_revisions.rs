// Synthetic event streams written by pre-retirement server sources at 5f5521ae.
// Use actual historical envelopes to exercise today's replay and read paths.
struct HistoricalReview {
    _temp: tempfile::TempDir,
    app: axum::Router,
    repository: labello_storage::DatasetRepository,
    image_id: ImageId,
    task_id: String,
}

enum HistoricalCase {
    Reviewed,
    RevisionOpen,
    Missing,
}
async fn historical_review(case: HistoricalCase) -> HistoricalReview {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let repository = state.repo(&"ds".into()).unwrap().as_ref().clone();
    let app = router(state);
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let png = png_bytes(5, 5);
    upload_test_image(&app, "historical.png", &png).await;
    let image_id = ImageId::from_blake3_hex(blake3::hash(&png).to_hex().as_ref());
    let reviewed = include_str!("fixtures/historical-revision-open.jsonl");
    let log = match case {
        HistoricalCase::Missing => include_str!("fixtures/historical-missing.jsonl"),
        HistoricalCase::RevisionOpen => reviewed,
        // The last event reopens an exclusive revision lease.
        HistoricalCase::Reviewed => reviewed.trim_end().rsplit_once('\n').unwrap().0,
    };
    let path = repository.events_path(&image_id);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, log).unwrap();
    repository.rebuild_image_state(&image_id).await.unwrap();
    HistoricalReview {
        _temp: temp,
        app,
        repository,
        image_id,
        task_id: "bounding_box:pixel".into(),
    }
}

fn api_review_revision_replacement(task_id: &str, decision: &str) -> Value {
    let timestamp = now().to_rfc3339();
    json!({"reviews": [
        {"reviewId": "revision_object", "target": {"targetType": "annotation_version", "annotation_id": "ann_1", "version": 1},
         "reviewerUserId": "reviewer_2", "decision": decision, "timestamp": timestamp, "comment": null},
        {"reviewId": "revision_final", "target": {"targetType": "task", "task_id": task_id},
         "reviewerUserId": "reviewer_2", "decision": decision, "timestamp": timestamp, "comment": null}
    ]})
}
