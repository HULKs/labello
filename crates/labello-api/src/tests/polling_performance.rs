//! Synthetic production-router benchmark; opt-in, never pointed at existing data.
use super::*;
use std::time::Instant;

async fn exchange(
    app: &axum::Router,
    cookie: &str,
    csrf: &str,
    method: &str,
    uri: &str,
    body: Value,
) -> (StatusCode, Value, u128) {
    let started = Instant::now();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header(header::COOKIE, cookie)
                .header(crate::csrf::HEADER, csrf)
                .header("idempotency-key", uuid::Uuid::new_v4().to_string())
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 16 * 1024 * 1024)
        .await
        .unwrap();
    let decoded = serde_json::from_slice(&bytes);
    let result = if status.is_success() {
        decoded.expect("expected JSON from successful benchmark request")
    } else {
        decoded.unwrap_or(Value::Null)
    };
    (status, result, started.elapsed().as_micros())
}

async fn request(
    app: &axum::Router,
    cookie: &str,
    csrf: &str,
    method: &str,
    uri: &str,
    body: Value,
) -> (Value, u128) {
    let (status, value, elapsed) = exchange(app, cookie, csrf, method, uri, body).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "benchmark request failed: {}",
        value["code"]
    );
    (value, elapsed)
}

// Complete all fallible setup before constructing the fixed-size start barrier.
async fn open_workspaces(
    app: &axum::Router,
    sessions: Vec<(String, String)>,
) -> Result<Vec<(String, String, Value)>, (usize, StatusCode)> {
    let mut opened = Vec::new();
    for (cookie, csrf) in sessions {
        let (status, tab, _) =
            exchange(app, &cookie, &csrf, "POST", "/workspaces", Value::Null).await;
        if status != StatusCode::OK {
            return Err((opened.len() + 1, status));
        }
        assert!(tab["workspaceToken"].is_string(), "missing workspace token");
        opened.push((cookie, csrf, tab));
    }
    Ok(opened)
}

#[tokio::test]
async fn failed_workspace_open_reports_status_before_claims_start() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let user = UserId::from("setup-test");
    state
        .server_store
        .upsert_user(UserAccount {
            user_id: user.clone(),
            display_name: "Setup".into(),
            github_user_id: None,
            github_login: None,
            created_at: now(),
            updated_at: now(),
        })
        .unwrap();
    let session = state.create_session(user).unwrap();
    let cookie = format!("labello_session={}", session.cookie);
    let sessions = vec![(cookie.clone(), session.csrf), (cookie, String::new())];
    let app = production_router(state);
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        open_workspaces(&app, sessions),
    )
    .await
    .expect("workspace setup hung");
    assert_eq!(result.err(), Some((2, StatusCode::UNAUTHORIZED)));
}

fn page_identity(page: &Value) -> Option<(&str, Vec<&str>)> {
    let items = page["items"].as_array()?;
    if items.is_empty() {
        return None;
    }
    let ids = items
        .iter()
        .map(|item| item["imageId"].as_str())
        .collect::<Option<Vec<_>>>()?;
    Some((page["total"].as_str()?, ids))
}

async fn verified_rebuild_read(
    before: &Value,
    read: impl Future<Output = (Value, u128)>,
) -> Result<u128, &'static str> {
    let expected = page_identity(before).ok_or("invalid prepublication first page")?;
    let (rebuilt, elapsed) = read.await;
    if page_identity(&rebuilt) != Some(expected) {
        return Err("rebuilt catalog mismatch");
    }
    Ok(elapsed)
}

#[tokio::test]
async fn rebuild_rejects_lost_rows_changed_order_and_count() {
    let page = json!({"total":"2","items":[{"imageId":"a"},{"imageId":"b"}]});
    for broken in [
        json!({"total":"2","items":[]}),
        json!({"total":"2","items":[{"imageId":"a"}]}),
        json!({"total":"2","items":[{"imageId":"b"},{"imageId":"a"}]}),
        json!({"total":"1","items":page["items"]}),
    ] {
        assert_eq!(
            verified_rebuild_read(&page, async { (broken, 1) }).await,
            Err("rebuilt catalog mismatch")
        );
    }
}

fn counters() -> (u64, u64, u64) {
    let stat = std::fs::read_to_string("/proc/self/stat").unwrap();
    let fields: Vec<_> = stat
        .rsplit_once(')')
        .unwrap()
        .1
        .split_whitespace()
        .collect();
    let ticks = fields[11].parse::<u64>().unwrap() + fields[12].parse::<u64>().unwrap();
    let io = std::fs::read_to_string("/proc/self/io").unwrap();
    let reads = io
        .lines()
        .find_map(|l| l.strip_prefix("rchar: "))
        .unwrap()
        .parse()
        .unwrap();
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let peak = status
        .lines()
        .find_map(|l| l.strip_prefix("VmHWM:"))
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .parse()
        .unwrap();
    (ticks, reads, peak)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 16)]
#[ignore = "opt-in Linux performance measurement; creates disposable synthetic data"]
async fn nine_client_polling_performance() {
    let client_count =
        std::env::var("LABELLO_BENCH_CLIENTS").map_or(9, |n| n.parse::<usize>().unwrap());
    assert!((1..=9).contains(&client_count));
    let diagnostics = std::env::var_os("LABELLO_BENCH_QUEUE_TIMING").is_some();
    if diagnostics {
        tracing_subscriber::fmt()
            .json()
            .without_time()
            .with_target(false)
            .with_env_filter("off,labello_storage::role_queue_timing=debug")
            .init();
    }
    let capacity_mode = std::env::var("LABELLO_BENCH_CAPACITY").ok();
    assert!(matches!(
        capacity_mode.as_deref(),
        None | Some("1" | "cold")
    ));
    let capacity = capacity_mode.is_some();
    let cold_contention = capacity_mode.as_deref() == Some("cold");
    let image_count = std::env::var("LABELLO_BENCH_IMAGES")
        .unwrap_or_else(|_| if capacity { "100000" } else { "6928" }.into())
        .parse::<usize>()
        .unwrap();
    let rounds = std::env::var("LABELLO_BENCH_ROUNDS")
        .unwrap_or_else(|_| if capacity { "1" } else { "5" }.into())
        .parse::<usize>()
        .unwrap();
    assert!(rounds > 0 && image_count >= client_count * (rounds + 1));
    assert!(!capacity || image_count >= 200);
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let repo = state.repo(&DatasetId::from("ds")).unwrap();
    let timestamp = now();
    let task = TaskId::from("boxes");
    let mut metadata = DatasetMetadata::new(
        DatasetId::from("ds"),
        "Synthetic polling benchmark",
        timestamp,
    );
    metadata.tasks.push(TaskDefinition {
        task_id: task.clone(),
        name: "Boxes".into(),
        annotation_type: AnnotationType::BoundingBox,
        class_ids: vec![ClassId::from("person")],
        instructions: TutorialContent {
            title: "Boxes".into(),
            example_text: String::new(),
            example_images: Vec::new(),
        },
        skeleton: None,
        review: ReviewConfig {
            workflow: ReviewWorkflow::None,
            ..ReviewConfig::default()
        },
        prelabel_config_ids: Vec::new(),
        manual_box_guide_migration: None,
        enabled: true,
    });
    if capacity {
        for i in 1..10 {
            let mut workflow = metadata.tasks[0].clone();
            workflow.task_id = format!("boxes_{i}").into();
            workflow.name = format!("Boxes {i}");
            metadata.tasks.push(workflow);
        }
    }
    metadata.label_classes.push(LabelClass {
        class_id: ClassId::from("person"),
        name: "Person".into(),
        color: "#ff9a2e".into(),
        description: None,
    });
    let mut sessions = Vec::new();
    for i in 0..client_count {
        let user = UserId::from(format!("user_{i}"));
        metadata.role_assignments.push(DatasetRoleAssignment {
            dataset_id: metadata.dataset_id.clone(),
            user_id: user.clone(),
            roles: BTreeSet::from([DatasetRole::Annotator]),
            assigned_at: timestamp,
            assigned_by: None,
        });
        state
            .server_store
            .upsert_user(UserAccount {
                user_id: user.clone(),
                display_name: user.to_string(),
                github_user_id: None,
                github_login: None,
                created_at: timestamp,
                updated_at: timestamp,
            })
            .unwrap();
        let session = state.create_session(user).unwrap();
        sessions.push((format!("labello_session={}", session.cookie), session.csrf));
    }
    repo.initialize(metadata).await.unwrap();
    let mut index = ImagesIndex::default();
    let mut fixture_bytes = 0;
    for i in 0..image_count {
        let image = ImageId::from(format!("img_{i:05}"));
        if !capacity {
            let mut events = Vec::new();
            for version in 1..=8 {
                for label in 0..8 {
                    let mut annotation = AnnotationVersion::native(
                        AnnotationId::from(format!("label_{label}")),
                        task.clone(),
                        ClassId::from("person"),
                        AnnotationType::BoundingBox,
                        AnnotationGeometry::BoundingBox(BoundingBox {
                            x: 0.1,
                            y: 0.1,
                            width: 0.2,
                            height: 0.2,
                        }),
                        UserId::from("user_0"),
                        timestamp,
                    );
                    annotation.version = version;
                    events.push(labello_domain::EventLogEntry::new(
                        events.len() as u64 + 1,
                        image.clone(),
                        UserId::from("user_0"),
                        DatasetRole::Annotator,
                        timestamp,
                        EventPayload::AnnotationVersionCreated {
                            annotation,
                            previous_version: (version > 1).then_some(version - 1),
                            reason: None,
                        },
                    ));
                }
            }
            let image_state = labello_domain::rebuild_state(image.clone(), &events).unwrap();
            let directory = repo.root().join("annotations").join(image.as_str());
            std::fs::create_dir_all(&directory).unwrap();
            let event_bytes = events
                .iter()
                .map(|e| serde_json::to_string(e).unwrap() + "\n")
                .collect::<String>();
            let state_bytes = serde_json::to_vec_pretty(&image_state).unwrap();
            fixture_bytes += event_bytes.len() + state_bytes.len();
            std::fs::write(directory.join("events.jsonl"), event_bytes).unwrap();
            std::fs::write(directory.join("state.json"), state_bytes).unwrap();
        }
        index.images_by_hash.insert(
            format!("hash_{i}"),
            ImageRecord {
                image_id: image,
                blake3: format!("hash_{i}"),
                canonical_path: format!("images/{i}.png"),
                known_paths: Vec::new(),
                duplicate_paths: Vec::new(),
                file_name: format!("{i}.png"),
                byte_size: 0,
                width: 2,
                height: 2,
                media_type: "image/png".into(),
                source_memberships: None,
            },
        );
    }
    repo.save_images_index(&index).await.unwrap();
    drop(index);
    drop(repo);
    drop(state);
    let api = ApiState::new(temp.path());
    let measurement_repo = api.repo(&"ds".into()).unwrap();
    let app = production_router(api);
    let (cookie, csrf) = sessions[0].clone();
    let inspect = "/datasets/ds/inspect?status=pending&workflow=boxes&limit=100";
    let mut stale_uri = String::new();
    if capacity && !cold_contention {
        let read = async |uri: &str| request(&app, &cookie, &csrf, "GET", uri, Value::Null).await;
        let (mut page, cold) = read(inspect).await;
        assert_eq!(page["total"], image_count.to_string());
        assert_eq!(page["workflowNames"].as_object().unwrap().len(), 10);
        let (_, warm) = read(inspect).await;
        let mut deep = Vec::new();
        let mut seen = page["items"].as_array().unwrap().len();
        while let Some(cursor) = page["nextCursor"].as_str() {
            stale_uri = format!("{inspect}&cursor={cursor}");
            let (next, elapsed) = read(&stale_uri).await;
            if seen >= image_count / 2 {
                deep.push(elapsed);
            }
            seen += next["items"].as_array().unwrap().len();
            page = next;
        }
        assert_eq!(seen, image_count);
        deep.sort_unstable();
        println!(
            "{}",
            json!({"cold_first_page_us":cold,"warm_first_page_us":warm,"deep_samples":deep.len(),"deep_p95_us":deep[(deep.len()*95).div_ceil(100)-1]})
        );
    } else if !capacity {
        request(
            &app,
            &cookie,
            &csrf,
            "GET",
            "/statistics/summary?datasetId=ds",
            Value::Null,
        )
        .await;
        request(&app, &cookie, &csrf, "GET", "/presence", Value::Null).await;
    }
    let opened = open_workspaces(&app, sessions)
        .await
        .expect("opening benchmark workspaces");
    let before = counters();
    let clock_ticks = std::process::Command::new("getconf")
        .arg("CLK_TCK")
        .output()
        .unwrap();
    let clock_ticks = String::from_utf8(clock_ticks.stdout)
        .unwrap()
        .trim()
        .parse::<f64>()
        .unwrap();
    let started = Instant::now();
    let mut clients = tokio::task::JoinSet::new();
    let start_claims = std::sync::Arc::new(tokio::sync::Barrier::new(opened.len() + 1));
    for (cookie, csrf, tab) in opened {
        let start_claims = start_claims.clone();
        let app = app.clone();
        clients.spawn(async move {
            let mut times = BTreeMap::<&str, Vec<u128>>::new();
            let post = async |uri: &str, body: Value| request(&app, &cookie, &csrf, "POST", uri, body).await;
            let variant = if capacity { "overview" } else { "objects" };
            let selection = json!({"selection": {
                "datasetId":"ds", "taskId":"boxes", "kind":"annotation",
                "variant":variant, "workspaceToken":tab["workspaceToken"]
            }});
            start_claims.wait().await;
            for round in 0..rounds {
                let (claim, elapsed) = post("/work/acquire", selection.clone()).await;
                times.entry("claim").or_default().push(elapsed);
                assert_eq!(claim["outcome"], "claimed");
                let item = &claim["item"];
                let target = json!({
                    "workspaceToken": tab["workspaceToken"], "generation": item["generation"],
                    "kind": "annotation", "item": {
                        "datasetId": "ds", "taskId": item["taskId"], "imageId": item["imageId"],
                        "assignmentId": item["assignmentId"]
                    }
                });
                let (display, elapsed) = post("/work/display", target.clone()).await;
                times.entry("display").or_default().push(elapsed);
                let command = json!({
                    "target": target, "expectedRevision": display["revision"],
                    "operationId": format!("bench-{round}"), "intent": {"kind":"confirm","changes":[]}
                });
                let (result, elapsed) = post("/work/command", command).await;
                assert_eq!(result["outcome"], "confirmed");
                times.entry("submit").or_default().push(elapsed);
                let (_, elapsed) = post("/work/queue-choices", selection.clone()).await;
                times.entry("queue_choices").or_default().push(elapsed);
                if diagnostics {
                    let (_, elapsed) = post("/work/queue-choices", selection.clone()).await;
                    times.entry("repeat_queue_choices").or_default().push(elapsed);
                }
                for (name, uri) in [("stats", "/statistics/summary?datasetId=ds"), ("presence", "/presence")] {
                    let (_, elapsed) = request(&app, &cookie, &csrf, "GET", uri, Value::Null).await;
                    times.entry(name).or_default().push(elapsed);
                }
            }
            times
        });
    }
    start_claims.wait().await;
    if cold_contention {
        let read = async || request(&app, &cookie, &csrf, "GET", inspect, Value::Null).await;
        let (page, cold) = read().await;
        assert_eq!(page["workflowNames"].as_object().unwrap().len(), 10);
        assert_eq!(page["items"].as_array().unwrap().len(), 100);
        let (_, warm) = read().await;
        println!(
            "{}",
            json!({"contended_cold_first_page_us":cold,"contended_warm_first_page_us":warm})
        );
    } else if capacity {
        // Keep a deep cursor active while the nine clients contend for work.
        let mut concurrent = Vec::new();
        loop {
            let (status, body, elapsed) =
                exchange(&app, &cookie, &csrf, "GET", &stale_uri, Value::Null).await;
            if status == StatusCode::CONFLICT {
                assert_eq!(body["code"], "staleInspectionCursor");
                println!("{}", json!({"concurrent_stale_rejection_us":elapsed}));
                break;
            }
            assert_eq!(status, StatusCode::OK);
            concurrent.push(elapsed);
            if started.elapsed() > std::time::Duration::from_secs(900) {
                panic!("no inspection invalidation within 15 minutes");
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        concurrent.sort_unstable();
        let p95 = concurrent.get((concurrent.len() * 95).div_ceil(100).saturating_sub(1));
        println!(
            "{}",
            json!({"concurrent_deep_samples":concurrent.len(),"concurrent_deep_p95_us":p95})
        );
    }
    let mut times = BTreeMap::<&str, Vec<u128>>::new();
    while let Some(client) = clients.join_next().await {
        for (name, samples) in client.unwrap() {
            times.entry(name).or_default().extend(samples);
        }
    }
    if capacity {
        let (page, restart) = request(&app, &cookie, &csrf, "GET", inspect, Value::Null).await;
        let index = measurement_repo.load_images_index().await.unwrap();
        measurement_repo.save_images_index(&index).await.unwrap();
        let rebuild = verified_rebuild_read(
            &page,
            request(&app, &cookie, &csrf, "GET", inspect, Value::Null),
        )
        .await
        .unwrap();
        println!(
            "{}",
            json!({"forced_rebuild_first_page_us":rebuild,"cursor_restart_us":restart})
        );
    }
    let after = counters();
    let timings = times.into_iter().map(|(name, mut values)| {
        values.sort();
        (name, json!({"count":values.len(), "mean_us":values.iter().sum::<u128>() / values.len() as u128, "p95_us":values[(values.len()*95).div_ceil(100)-1]}))
    }).collect::<BTreeMap<_,_>>();
    println!(
        "{}",
        json!({"images":image_count,"clients":client_count,"rounds":rounds,"fixture_bytes":fixture_bytes,"wall_seconds":started.elapsed().as_secs_f64(),"cpu_seconds":(after.0-before.0) as f64 / clock_ticks,"logical_read_bytes":after.1-before.1,"peak_rss_kib":after.2,"endpoints":timings})
    );
}
