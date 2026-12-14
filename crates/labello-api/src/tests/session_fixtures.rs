/// Records the shell's session and catalog responses from the real router
/// into `labello-contract/fixtures/session-responses.json`, which the web
/// client's tests decode with the generated types. Values minted per run are
/// normalized. Set `LABELLO_UPDATE_FIXTURES=1` to rewrite the file after an
/// intended wire change; otherwise any drift fails here.
#[tokio::test]
async fn session_and_catalog_responses_match_the_shared_fixture() {
    let temp = tempfile::tempdir().unwrap();
    let origin = "https://app.example.com";
    let app = production_router(
        ApiState::new(temp.path())
            .with_browser_origins(vec![origin.to_string()])
            .unwrap()
            .with_session_cookie_secure(false)
            .with_bootstrap_admins([UserId::from("local_admin")])
            .with_local_admin_login(Some(UserId::from("local_admin"))),
    );
    let send = |request: Request<Body>| {
        let app = app.clone();
        async move { app.oneshot(request).await.unwrap() }
    };
    let me = |cookie: Option<&str>| {
        let mut builder = Request::builder().uri("/me");
        if let Some(cookie) = cookie {
            builder = builder.header(header::COOKIE, cookie);
        }
        builder.body(Body::empty()).unwrap()
    };

    let anonymous = send(me(None)).await;
    assert_eq!(anonymous.status(), StatusCode::UNAUTHORIZED);
    let mut unauthenticated = response_json(anonymous).await;

    let login = send(
        Request::builder()
            .method("POST")
            .uri("/auth/local-admin")
            .header(header::ORIGIN, origin)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(login.status(), StatusCode::OK);
    let cookie = login.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let mut local_admin = response_json(login).await;
    let csrf = local_admin["csrfToken"].as_str().unwrap().to_string();

    let signed_in = send(me(Some(&cookie))).await;
    assert_eq!(signed_in.status(), StatusCode::OK);
    let mut signed_in = response_json(signed_in).await;
    assert_eq!(signed_in["csrfToken"], csrf);

    let created = send(
        Request::builder()
            .method("POST")
            .uri("/datasets")
            .header(header::COOKIE, &cookie)
            .header(crate::csrf::HEADER, &csrf)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"datasetId":"ds","name":"Dataset","adminUserId":"local_admin"})
                    .to_string(),
            ))
            .unwrap(),
    )
    .await;
    assert_eq!(created.status(), StatusCode::OK);
    let datasets = send(
        Request::builder()
            .uri("/datasets")
            .header(header::COOKIE, &cookie)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(datasets.status(), StatusCode::OK);
    let datasets = response_json(datasets).await;

    let logout = send(
        Request::builder()
            .method("POST")
            .uri("/logout")
            .header(header::COOKIE, &cookie)
            .header(crate::csrf::HEADER, &csrf)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(logout.status(), StatusCode::NO_CONTENT);
    let ended = send(me(Some(&cookie))).await;
    assert_eq!(ended.status(), StatusCode::UNAUTHORIZED);
    let mut expired = response_json(ended).await;

    // Replace only values minted per run. No real token reaches the fixture.
    for session in [&mut local_admin, &mut signed_in] {
        assert_eq!(session["csrfToken"].as_str().unwrap().len(), 64);
        session["csrfToken"] = json!("csrf-placeholder");
        for field in ["createdAt", "updatedAt"] {
            assert!(session["account"][field].is_string());
            session["account"][field] = json!("2026-01-01T00:00:00Z");
        }
    }
    for envelope in [&mut unauthenticated, &mut expired] {
        assert!(!envelope["requestId"].as_str().unwrap().is_empty());
        envelope["requestId"] = json!("request-1");
    }
    let samples = json!({
        "signedIn": signed_in,
        "unauthenticated": unauthenticated,
        "sessionExpired": expired,
        "localAdmin": local_admin,
        "datasets": datasets,
    });
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../labello-contract/fixtures/session-responses.json");
    let rendered = format!("{}\n", serde_json::to_string_pretty(&samples).unwrap());
    if std::env::var_os("LABELLO_UPDATE_FIXTURES").is_some() {
        std::fs::write(&path, &rendered).unwrap();
    }
    let recorded: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_default())
            .unwrap_or_else(|_| panic!("{} is missing or unreadable", path.display()));
    assert_eq!(
        samples, recorded,
        "session fixture drifted; rerun with LABELLO_UPDATE_FIXTURES=1 after an intended change"
    );
}
