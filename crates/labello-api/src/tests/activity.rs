async fn activity_response(
    app: &axum::Router,
    path: &str,
    user: Option<&str>,
) -> axum::response::Response {
    let mut request = Request::builder().uri(path);
    if let Some(user) = user {
        request = request.header("x-test-user-id", user);
    }
    app.clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap()
}

async fn activity_counts(app: &axum::Router, user: &str) -> labello_wire::CurrentUserActivity {
    // An unsupported user selector cannot override the authenticated session.
    let response =
        activity_response(app, "/datasets/ds/stats/me?userId=someone_else", Some(user)).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let bytes = to_bytes(response.into_body(), 2048).await.unwrap();
    let value: labello_wire::CurrentUserActivity = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(value.user_id, UserId::from(user));
    assert_eq!(value.dataset_id, DatasetId::from("ds"));
    assert_eq!(
        value.window,
        labello_domain::UtcActivityWindow::containing(value.sampled_at)
    );
    value
}

#[tokio::test]
async fn current_user_activity_is_authenticated_isolated_and_counts_committed_final_work() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    assert_eq!(
        activity_response(&app, "/datasets/ds/stats/me", None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    submit_pixel_task(&state, &app, "activity.png").await;
    let submitted = activity_counts(&app, "admin").await;
    assert_eq!(submitted.counts.annotation_tasks_submitted, 1);
    assert_eq!(submitted.counts.final_task_reviews, 0);
    let review = activity_counts(&app, "reviewer_2").await;
    assert_eq!(
        review.counts,
        labello_domain::DailyActivityCounts::default()
    );
    let outsider = activity_response(&app, "/datasets/ds/stats/me", Some("outsider")).await;
    assert!(!outsider.status().is_success());
    let reviewer = state.create_session("reviewer_2".into()).unwrap();
    for variant in ["objects", "overview"] {
        let (target, visit) = display_test_work(
            &app,
            &reviewer,
            "ds",
            "bounding_box:pixel",
            "review",
            variant,
        )
        .await;
        let (status,receipt)=workspace_post(&app,&reviewer,"/work/command",json!({"target":target,"expectedRevision":visit["revision"],"intent":{"kind":"approveUnchanged"},"operationId":variant})).await;
        assert_eq!(status, StatusCode::OK, "{receipt}");
        if variant == "objects" {
            let personal = activity_counts(&app, "reviewer_2").await;
            assert_eq!(personal.counts.final_task_reviews, 0);
            assert_eq!(personal.confirmed_review_items, Some(1));
        }
    }
    assert_eq!(
        activity_counts(&app, "reviewer_2")
            .await
            .counts
            .final_task_reviews,
        1
    );
    assert_eq!(
        activity_counts(&app, "admin").await.counts,
        submitted.counts
    );
    let other = state.repo(&DatasetId::from("other")).unwrap();
    other
        .initialize(DatasetMetadata::new(
            DatasetId::from("other"),
            "Other",
            now(),
        ))
        .await
        .unwrap();
    assert!(
        !activity_response(&app, "/datasets/other/stats/me", Some("reviewer_2"))
            .await
            .status()
            .is_success()
    );
}

#[tokio::test]
async fn statistics_scope_rechecks_membership_and_preserves_replayed_metrics() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    submit_pixel_task(&state, &app, "rank.png").await;
    let user = "reviewer_2";
    async fn read(app: &axum::Router, path: &str, user: &str) -> serde_json::Value {
        let response = activity_response(app, path, Some(user)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
    }
    let repo = state.repo(&DatasetId::from("ds")).unwrap();
    let mut expected = repo.dataset_stats().await.unwrap();
    let people = expected.contributors.take().unwrap();
    let day = &expected.throughput[0].day;
    let chart = |bound: &str| format!("/statistics/chart?datasetId=ds&start={bound}&end={bound}");
    let canonical = read(&app, &chart(day), user).await;
    assert!(
        !canonical["data"]["throughput"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let quiet = "/statistics/chart?start=2000-01-01&end=2000-01-01";
    let first_day = people
        .values()
        .flat_map(|person| &person.history)
        .map(|d| d.day.as_str())
        .min()
        .unwrap();
    for scope in ["", "&datasetId=ds"] {
        let uri = format!("{quiet}{scope}");
        let all = read(&app, &uri, user).await;
        assert_eq!(all["data"]["series"]["earliestActivityDay"], first_day);
        assert!(all["data"]["series"]["days"].as_array().unwrap().is_empty());
        for (id, person) in &people {
            let one = read(&app, &format!("{uri}&userId={id}"), user).await;
            let first = person.history.iter().map(|d| d.day.as_str()).min();
            assert_eq!(one["data"]["series"]["earliestActivityDay"].as_str(), first);
        }
        let missing = read(&app, &format!("{uri}&userId=missing"), user).await;
        assert!(
            missing["data"]["series"]
                .get("earliestActivityDay")
                .is_none()
        );
    }
    let padded = read(&app, &chart(&format!("%2B00{day}")), user).await;
    assert_eq!(canonical["data"], padded["data"]);
    expected.throughput.clear();
    let summary = read(&app, "/statistics/summary?datasetId=ds", user).await;
    let row = &summary["data"]["datasets"][0];
    let focus: labello_domain::FocusWindow =
        serde_json::from_value(row["stats"]["scoringFocus"].clone()).unwrap();
    let sampled = serde_json::from_value(summary["sampledAt"].clone()).unwrap();
    assert!(focus.contains(sampled));
    assert_eq!(
        row["stats"]["scoringFocus"]["boostPercent"],
        labello_domain::stats::scoring::FOCUS_BOOST_PERCENT
    );
    if let Some(winner) = focus.task_id.as_ref() {
        assert!(row["workflowNames"][winner.as_str()].is_string());
    }
    assert_eq!(
        summary["data"]["datasets"][0]["stats"],
        serde_json::to_value(expected).unwrap()
    );
    let rank = read(&app, "/statistics/rankings?metric=labeled", user).await;
    assert_eq!(rank["scope"], "across accessible datasets");
    let rows = rank["data"]["rows"].as_array().unwrap();
    assert!(!rows.is_empty());
    for row in rows {
        let history = &people[&UserId::from(row["userId"].as_str().unwrap())].history;
        let mut totals = labello_domain::ContributorDay::default();
        for day in history {
            totals.accumulate(day)
        }
        assert_eq!(row["totals"], serde_json::to_value(totals).unwrap());
    }
    let mut metadata = repo.load_dataset().await.unwrap();
    let mut visible_grant = metadata
        .role_assignments
        .iter()
        .find(|grant| grant.user_id.as_str() == user)
        .unwrap()
        .clone();
    metadata
        .role_assignments
        .retain(|r| r.user_id.as_str() != user);
    repo.save_dataset(&metadata).await.unwrap();
    let summary = read(&app, "/statistics/summary", user).await;
    assert!(summary["data"]["datasets"].as_array().unwrap().is_empty());
    let after_revocation = read(&app, quiet, user).await;
    assert!(
        after_revocation["data"]["series"]
            .get("earliestActivityDay")
            .is_none()
    );
    let quiet_id = DatasetId::from("quiet");
    let mut quiet_metadata = DatasetMetadata::new(quiet_id.clone(), "Quiet dataset", now());
    visible_grant.dataset_id = quiet_id.clone();
    quiet_metadata.role_assignments.push(visible_grant);
    state
        .repo(&quiet_id)
        .unwrap()
        .initialize(quiet_metadata)
        .await
        .unwrap();
    let remaining = read(&app, "/statistics/summary", user).await;
    assert_eq!(remaining["data"]["datasets"][0]["datasetId"], "quiet");
    for area in ["", "&datasetId=quiet"] {
        let series = read(&app, &format!("{quiet}{area}"), user).await;
        assert!(
            series["data"]["series"]
                .get("earliestActivityDay")
                .is_none()
        );
    }
    let rank = read(&app, "/statistics/rankings?metric=labeled", user).await;
    assert_eq!(rank["data"]["total"], 0);
    for path in [
        "/statistics/summary?datasetId=ds",
        "/statistics/rankings?datasetId=ds",
        "/statistics/chart?datasetId=ds&start=2026-01-01&end=2026-01-02",
    ] {
        assert!(
            !activity_response(&app, path, Some(user))
                .await
                .status()
                .is_success()
        );
    }
}

#[tokio::test]
async fn chart_reports_unsupported_stored_focus_rule() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let scoring = temp.path().join("ds/.labello/scoring");
    tokio::fs::create_dir_all(&scoring).await.unwrap();
    let record = json!({
        "startsAt": "2026-01-01T00:00:00Z", "endsAt": "2026-01-01T00:20:00Z",
        "ruleVersion": u32::MAX, "taskId": "private-task", "boostPercent": 25
    });
    tokio::fs::write(scoring.join("windows.jsonl"), format!("{record}\n")).await.unwrap();
    let response = activity_response(
        &app,
        "/statistics/chart?datasetId=ds&start=2026-01-01&end=2026-01-01",
        Some("admin"),
    ).await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    let envelope: labello_contract::ErrorEnvelope =
        serde_json::from_slice(&to_bytes(response.into_body(), 2048).await.unwrap()).unwrap();
    assert_eq!(envelope.code, labello_contract::ErrorCode::UnsupportedFocusRule);
    assert_eq!(envelope.message, "This server does not support a stored focus rule");
    assert!(envelope.field_errors.is_empty());
    assert!(!envelope.request_id.is_empty());
}
