use super::*;

#[tokio::test]
async fn queue_diagnostics_require_current_dataset_admin_and_only_return_aggregates() {
    let root = tempfile::tempdir().unwrap();
    let state = ApiState::new(root.path()).with_bootstrap_admins(["admin".into(), "other".into()]);
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let mut config = repo.load_dataset_config().await.unwrap();
    config.name = "Private title".into();
    config.role_assignments.push(DatasetRoleAssignment {
        dataset_id: config.dataset_id.clone(),
        user_id: "private-reviewer".into(),
        roles: [DatasetRole::Reviewer, DatasetRole::Annotator].into(),
        assigned_at: now(),
        assigned_by: None,
    });
    repo.save_dataset(&config).await.unwrap();
    let get = async |user: Option<&str>| {
        let mut request = Request::builder().uri("/datasets/ds/queue-diagnostics");
        if let Some(user) = user {
            request = request.header("x-test-user-id", user);
        }
        let response = app
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            response.headers()[header::CACHE_CONTROL],
            "private, no-store"
        );
        (response.status(), response_json(response).await)
    };
    assert_eq!(get(None).await.0, StatusCode::UNAUTHORIZED);
    for denied in ["other", "private-reviewer"] {
        let (status, body) = get(Some(denied)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], "forbidden");
        assert!(body.get("sample").is_none());
    }
    let (status, body) = get(Some("admin")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({"status":"building","previous":null}));
    repo.record_suggestion_response(true);
    repo.record_suggestion_response(false);
    let sample = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let (status, body) = get(Some("admin")).await;
            assert_eq!(status, StatusCode::OK);
            if body["status"] == "ready" {
                break body["sample"].clone();
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        sample["configuredReviewers"],
        config
            .role_assignments
            .iter()
            .filter(|a| a.has_role(&DatasetRole::Reviewer))
            .count()
    );
    assert_eq!(sample["approvalWorkflows"], 1);
    assert_eq!(sample["suggestionsFollowed"], 1);
    assert_eq!(sample["suggestionsDeclined"], 1);
    assert_eq!(sample["displacedReservations"], 0);
    assert_eq!(sample["indexedImages"], 0);
    assert!(sample["meanCompletionSeconds"].is_null());
    for (key, value) in sample.as_object().unwrap() {
        if key == "sampledAt" {
            assert!(
                value
                    .as_str()
                    .unwrap()
                    .parse::<labello_domain::Timestamp>()
                    .is_ok()
            );
        } else {
            assert!(value.is_u64() || value.is_null(), "unexpected field {key}");
        }
    }
    config
        .role_assignments
        .retain(|a| a.user_id.as_str() != "admin");
    repo.save_dataset(&config).await.unwrap();
    let (status, body) = get(Some("admin")).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["code"], "forbidden");
    assert!(body.get("previous").is_none());
}
