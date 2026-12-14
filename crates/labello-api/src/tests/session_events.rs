use super::*;
use futures::StreamExt;
use labello_storage::changes::Change;

async fn open(state: &ApiState, cookie: &str) -> axum::body::BodyDataStream {
    let response = production_router(state.clone())
        .oneshot(
            Request::builder()
                .uri("/events")
                .header(header::COOKIE, cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "text/event-stream"
    );
    response.into_body().into_data_stream()
}

async fn next(stream: &mut axum::body::BodyDataStream) -> (String, Value) {
    let bytes = tokio::time::timeout(std::time::Duration::from_secs(3), stream.next())
        .await
        .expect("stream stalled")
        .unwrap()
        .unwrap();
    let frame = std::str::from_utf8(&bytes).unwrap();
    let field = |key: &str| {
        frame
            .lines()
            .find_map(|line| line.strip_prefix(key))
            .unwrap()
            .trim()
    };
    (
        field("id:").to_owned(),
        serde_json::from_str(field("data:")).unwrap(),
    )
}

#[tokio::test]
async fn session_events_follow_commits_lag_revocation_logout_and_restart() {
    let root = tempfile::tempdir().unwrap();
    let admin = UserId::from("admin");
    let state = ApiState::new(root.path()).with_bootstrap_admins([admin.clone()]);
    let app = router(state.clone());
    create_dataset(&app).await;
    let credentials = state.create_session(admin.clone()).unwrap();
    let cookie = format!("labello_session={}", credentials.cookie);
    let mut stream = open(&state, &cookie).await;
    let (id, resync) = next(&mut stream).await;
    assert_eq!(resync, json!({"type":"resync"}));

    let dataset = DatasetId::from("ds");
    let foreign = DatasetId::from("foreign");
    state
        .repo(&foreign)
        .unwrap()
        .initialize(DatasetMetadata::new(foreign, "Foreign", now()))
        .await
        .unwrap();
    let repo = state.repo(&dataset).unwrap();
    let mut config = repo.load_dataset_config().await.unwrap();
    config.name = "committed name".into();
    state
        .changes
        .publish(Change::Imports(UserId::from("other")));
    repo.save_dataset(&config).await.unwrap();
    repo.create_snapshot().await.unwrap();
    assert_eq!(
        next(&mut stream).await.1,
        json!({"type":"datasetChanged","datasetId":"ds"})
    );
    assert_eq!(
        next(&mut stream).await.1,
        json!({"type":"datasetJobsChanged","datasetId":"ds"})
    );

    for owner in ["other", "admin"] {
        state.changes.publish(Change::ImportProgress(
            owner.into(),
            format!("imp_{owner}"),
            labello_contract::jobs::JobPhase::Queued,
            1,
            37,
        ));
    }
    assert_eq!(
        next(&mut stream).await.1,
        json!({"type":"importProgress","jobId":"imp_admin","phase":"queued","acceptedFiles":1,"acceptedBytes":"37"})
    );
    let job_id = uuid::Uuid::new_v4();
    for count in [0, 32] {
        state.changes.publish(Change::JobProgress(
            dataset.clone(),
            job_id,
            labello_contract::jobs::JobPhase::Scanning,
            labello_contract::jobs::JobProgress {
                processed: count,
                total: Some(40),
            },
        ));
    }
    for count in [0, 32] {
        assert_eq!(
            next(&mut stream).await.1,
            json!({"type":"jobProgress","phase":"scanning","datasetId":"ds","jobId":job_id,"progress":{"processed":count,"total":40}})
        );
    }
    for _ in 0..1024 {
        state.changes.publish(Change::Dataset(dataset.clone()));
    }
    repo.save_images_index(&repo.load_images_index().await.unwrap())
        .await
        .unwrap();
    assert_eq!(next(&mut stream).await.1, resync);
    drop(stream);
    let restarted = ApiState::new(root.path()).with_bootstrap_admins([admin.clone()]);
    let mut stream = open(&restarted, &cookie).await;
    let (new_id, event) = next(&mut stream).await;
    assert_ne!(new_id, id);
    assert_eq!(event, resync);
    let read = production_router(restarted.clone())
        .oneshot(
            Request::builder()
                .uri("/datasets/ds")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(read.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&to_bytes(read.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(body["name"], "committed name");

    restarted
        .changes
        .publish(Change::DatasetJobs(dataset.clone()));
    let repo = restarted.repo(&dataset).unwrap();
    let (writer, mut config) = repo.config_writer().await.unwrap();
    config.role_assignments.clear();
    writer.commit(&config).await.unwrap();
    restarted.changes.publish(Change::Imports(admin));
    assert_eq!(next(&mut stream).await.1, resync);
    assert_eq!(next(&mut stream).await.1, json!({"type":"importsChanged"}));
    let logout = production_router(restarted)
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/logout")
                .header(header::COOKIE, &cookie)
                .header(crate::csrf::HEADER, credentials.csrf)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(logout.status(), StatusCode::NO_CONTENT);
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(1), stream.next())
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn session_events_require_login() {
    let root = tempfile::tempdir().unwrap();
    let response = production_router(ApiState::new(root.path()))
        .oneshot(
            Request::builder()
                .uri("/events")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn preference_commit_reaches_sibling_session_only() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let owner = UserId::from("person");
    for user in [owner.clone(), UserId::from("other")] {
        state
            .server_store
            .upsert_user(UserAccount {
                display_name: user.to_string(),
                user_id: user,
                github_user_id: None,
                github_login: None,
                created_at: now(),
                updated_at: now(),
            })
            .unwrap();
    }
    let writer = state.create_session(owner.clone()).unwrap();
    let sibling = state.create_session(owner.clone()).unwrap();
    let other = state.create_session(UserId::from("other")).unwrap();
    let mut own = open(&state, &format!("labello_session={}", sibling.cookie)).await;
    let mut foreign = open(&state, &format!("labello_session={}", other.cookie)).await;
    next(&mut own).await;
    next(&mut foreign).await;
    let response = production_router(state.clone())
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/keybindings")
                .header(header::COOKIE, format!("labello_session={}", writer.cookie))
                .header(crate::csrf::HEADER, writer.csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&labello_domain::KeybindingSet::defaults_for(owner))
                        .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(next(&mut own).await.1, json!({"type":"preferencesChanged"}));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(100), foreign.next())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn dataset_progress_ready_notification_and_revoked_read() {
    let root = tempfile::tempdir().unwrap();
    let state = ApiState::new(root.path()).with_bootstrap_admins(["admin".into()]);
    create_dataset(&router(state.clone())).await;
    let cookie = format!(
        "labello_session={}",
        state.create_session("admin".into()).unwrap().cookie
    );
    let mut stream = open(&state, &cookie).await;
    assert_eq!(next(&mut stream).await.1, json!({"type":"resync"}));
    let get = || {
        production_router(state.clone()).oneshot(
            Request::builder()
                .uri("/datasets/ds/progress")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
    };
    let read = get().await.unwrap();
    assert_eq!(read.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&to_bytes(read.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(body, json!({"status":"building","previous":null}));
    assert_eq!(
        next(&mut stream).await.1,
        json!({"type":"datasetChanged","datasetId":"ds"})
    );
    let body: Value = serde_json::from_slice(
        &to_bytes(get().await.unwrap().into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(body["status"], "ready");
    let repo = state.repo(&"ds".into()).unwrap();
    let mut config = repo.load_dataset_config().await.unwrap();
    config.role_assignments.clear();
    repo.save_dataset(&config).await.unwrap();
    let denied = get().await.unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    let body: Value =
        serde_json::from_slice(&to_bytes(denied.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(body["code"], "forbidden");
}

#[tokio::test]
async fn admin_revoke_rechecks_queued_events_for_a_separate_reviewer_session() {
    let root = tempfile::tempdir().unwrap();
    let state = ApiState::new(root.path()).with_bootstrap_admins(["admin".into()]);
    create_dataset(&router(state.clone())).await;
    let dataset = DatasetId::from("ds");
    let repo = state.repo(&dataset).unwrap();
    let reviewer = UserId::from("reviewer");
    let mut metadata = repo.load_dataset_config().await.unwrap();
    metadata.role_assignments.push(DatasetRoleAssignment {
        dataset_id: dataset.clone(),
        user_id: reviewer.clone(),
        roles: [DatasetRole::Reviewer].into(),
        assigned_at: now(),
        assigned_by: Some("admin".into()),
    });
    repo.save_dataset(&metadata).await.unwrap();
    let admin = state.create_session("admin".into()).unwrap();
    state
        .server_store
        .upsert_user(UserAccount {
            display_name: reviewer.to_string(),
            user_id: reviewer.clone(),
            github_user_id: None,
            github_login: None,
            created_at: now(),
            updated_at: now(),
        })
        .unwrap();
    let reader = state.create_session(reviewer.clone()).unwrap();
    let cookie = format!("labello_session={}", reader.cookie);
    let mut stream = open(&state, &cookie).await;
    assert_eq!(next(&mut stream).await.1, json!({"type":"resync"}));

    state.changes.publish(Change::Dataset(dataset.clone()));
    assert_eq!(
        next(&mut stream).await.1,
        json!({"type":"datasetChanged","datasetId":"ds"})
    );
    let app = production_router(state.clone());
    let read = async |path: &str, session: &str| {
        app.clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .header(header::COOKIE, session)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
    };
    assert_eq!(read("/datasets/ds", &cookie).await.status(), StatusCode::OK);
    let admin_cookie = format!("labello_session={}", admin.cookie);
    let path = "/datasets/ds/configuration";
    let mut config = response_json(read(path, &admin_cookie).await).await;
    assert!(
        config["members"]
            .as_object_mut()
            .unwrap()
            .remove("reviewer")
            .is_some()
    );
    state.changes.publish(Change::Dataset(dataset.clone()));
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(path)
                .header(header::COOKIE, admin_cookie)
                .header(crate::csrf::HEADER, admin.csrf)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(config.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    state.changes.publish(Change::Dataset(dataset));
    // The account notification fences the protected messages on both sides of the commit.
    state.changes.publish(Change::Preferences(reviewer));
    assert_eq!(next(&mut stream).await.1, json!({"type":"resync"}));
    assert_eq!(
        next(&mut stream).await.1,
        json!({"type":"preferencesChanged"})
    );
    let denied = read("/datasets/ds", &cookie).await;
    assert!(denied.status().is_client_error());
    assert_eq!(response_json(denied).await["code"], "forbidden");
}
