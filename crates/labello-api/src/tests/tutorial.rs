#[cfg(target_os = "linux")]
#[tokio::test]
async fn tutorial_media_is_scoped_bounded_and_missing_individually() {
    use std::{fs, os::unix::fs::symlink};
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let repo = state.repo(&DatasetId::from("ds")).unwrap();
    let media = repo.root().join("tutorial");
    fs::create_dir(&media).unwrap();
    let png = png_bytes(3, 2);
    fs::write(media.join("ok.png"), &png).unwrap();
    fs::write(media.join("bad.png"), b"<html>").unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("outside.png"), &png).unwrap();
    symlink(outside.path(), media.join("link")).unwrap();
    symlink(outside.path().join("outside.png"), media.join("linked.png")).unwrap();
    fs::write(media.join("large.png"), &png).unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(media.join("large.png"))
        .unwrap()
        .set_len(8 * 1024 * 1024 + 1)
        .unwrap();
    let (writer, mut config) = repo.config_writer().await.unwrap();
    config.tasks[0].instructions.example_images = [
        "missing.png",
        "tutorial/ok.png",
        "tutorial/bad.png",
        "tutorial/link/outside.png",
        "tutorial/linked.png",
        "tutorial/large.png",
        "../outside.png",
    ]
    .map(String::from)
    .to_vec();
    writer.commit(&config).await.unwrap();
    let url = |i| format!("/datasets/ds/tasks/bounding_box:pixel/tutorial-images/{i}");
    assert_eq!(
        activity_response(&app, &url(1), None).await.status(),
        StatusCode::UNAUTHORIZED
    );
    let denied = activity_response(&app, &url(1), Some("outsider")).await;
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    let error: Value =
        serde_json::from_slice(&to_bytes(denied.into_body(), 8192).await.unwrap()).unwrap();
    assert_eq!(error["code"], "forbidden");
    for i in [0, 2, 3, 4, 5, 6, 7] {
        assert_eq!(
            activity_response(&app, &url(i), Some("admin"))
                .await
                .status(),
            StatusCode::NOT_FOUND,
            "index {i}"
        );
    }
    let response = activity_response(&app, &url(1), Some("admin")).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    assert_eq!(
        response.headers()[header::X_CONTENT_TYPE_OPTIONS],
        "nosniff"
    );
    assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
    assert_eq!(
        to_bytes(response.into_body(), 8192).await.unwrap().as_ref(),
        png
    );
}
