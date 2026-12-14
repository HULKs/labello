#[tokio::test]
async fn imports_all_profiles_publish_atomically_and_remain_accessible_after_restart() {
    let temp = tempfile::tempdir().unwrap();
    let import_service = labello_storage::ImportService::new(
        temp.path(),
        labello_storage::ImportConfig {
            enabled: true,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(import_service.capabilities().available);
    let state = ApiState::new(temp.path())
        .with_bootstrap_admins([UserId::from("admin"), UserId::from("other")])
        .with_import_service(import_service);
    let mut app = router(state);

    let unauthenticated = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/import-capabilities")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauthenticated.status(), StatusCode::UNAUTHORIZED);
    let forbidden = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/import-capabilities")
                .header("x-test-user-id", "viewer")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
    let capabilities = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/import-capabilities")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(capabilities.status(), StatusCode::OK);
    let capabilities = response_json(capabilities).await;
    assert_eq!(capabilities["available"], true);
    assert_eq!(capabilities["profiles"].as_array().unwrap().len(), 4);

    for (actor, expected) in [("admin", StatusCode::OK), ("viewer", StatusCode::FORBIDDEN)] {
        let response = activity_response(&app, "/jobs/import/capabilities", Some(actor)).await;
        assert_eq!(response.status(), expected);
        assert_eq!(
            response.headers()[header::CACHE_CONTROL],
            "private, no-store"
        );
        if expected == StatusCode::OK {
            let sources = response_json(response).await;
            assert_eq!(sources["serverRoots"], capabilities["serverRoots"]);
            assert_eq!(
                sources["uploadChunkBytes"],
                capabilities["limits"]["uploadChunkBytes"].to_string()
            );
        }
    }

    let missing_key = import_json_request(
        &app,
        "POST",
        "/imports",
        "admin",
        None,
        json!({
            "destinationDatasetId": "missing-key",
            "destinationName": "Missing key",
            "profile": "coco_instances_gt_v1",
            "source": { "transport": "browser_folder" },
            "attestations": {
                "groundTruth": true, "exhaustive": true,
                "coverageScope": [], "provenance": "fixture"
            }
        }),
    )
    .await;
    assert_eq!(missing_key.0, StatusCode::BAD_REQUEST);
    let unsupported = import_json_request(
        &app,
        "POST",
        "/imports",
        "admin",
        Some("unsupported-profile"),
        json!({
            "destinationDatasetId": "unsupported",
            "destinationName": "Unsupported",
            "profile": "future_profile_v2",
            "source": { "transport": "browser_folder" },
            "attestations": {
                "groundTruth": true, "exhaustive": true,
                "coverageScope": [], "provenance": "fixture"
            }
        }),
    )
    .await;
    assert_eq!(unsupported.0, StatusCode::UNPROCESSABLE_ENTITY);
    let oversized = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/imports")
                .header("x-test-user-id", "admin")
                .header("idempotency-key", "oversized-control")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "destinationDatasetId": "oversized",
                        "destinationName": "x".repeat(2 * 1024 * 1024),
                        "profile": "coco_instances_gt_v1",
                        "source": { "transport": "browser_folder" },
                        "attestations": {
                            "groundTruth": true, "exhaustive": true,
                            "coverageScope": [], "provenance": "fixture"
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(oversized.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let cancellable = import_json_request(
        &app,
        "POST",
        "/imports",
        "admin",
        Some("cancel-create"),
        json!({
            "destinationDatasetId": "cancelled-import",
            "destinationName": "Cancelled import",
            "profile": "coco_instances_gt_v1",
            "source": { "transport": "browser_folder" },
            "attestations": {
                "groundTruth": true, "exhaustive": true,
                "coverageScope": [], "provenance": "fixture"
            }
        }),
    )
    .await;
    assert_eq!(cancellable.0, StatusCode::OK);
    let cancelled = import_json_request(
        &app,
        "POST",
        &format!(
            "/imports/{}/cancel",
            cancellable.1["importId"].as_str().unwrap()
        ),
        "admin",
        Some("cancel-command"),
        json!({ "reason": "integration test" }),
    )
    .await;
    assert_eq!(cancelled.0, StatusCode::OK);
    assert_eq!(cancelled.1["lifecycle"], "cancelled");

    let png = png_bytes(4, 4);
    let yolo_detect = BTreeMap::from([
        (
            "dataset.yaml".to_string(),
            b"path: .\ntrain: images/train\nval: images/val\nnames: [person]\n".to_vec(),
        ),
        ("images/train/a.png".to_string(), png.clone()),
        ("images/val/b.png".to_string(), png_bytes(5, 4)),
        (
            "labels/train/a.txt".to_string(),
            b"0 0.5 0.5 0.5 0.5\n".to_vec(),
        ),
        ("labels/val/b.txt".to_string(), Vec::new()),
    ]);
    let yolo_pose = BTreeMap::from([
        (
            "dataset.yaml".to_string(),
            b"path: .\ntrain: images/train\nnames: [person]\nkpt_shape: [2, 3]\nkpt_names:\n  0: [nose, tail]\n".to_vec(),
        ),
        ("images/train/a.png".to_string(), png.clone()),
        (
            "labels/train/a.txt".to_string(),
            b"0 0.5 0.5 0.5 0.5 0.05 0.1 2 0.2 0.3 1\n".to_vec(),
        ),
    ]);
    let coco_files = |keypoints: bool| {
        let category = if keypoints {
            json!({"id": 7, "name": "person", "keypoints": ["nose", "tail"], "skeleton": [[1, 2]]})
        } else {
            json!({"id": 7, "name": "person"})
        };
        let mut annotation = json!({
            "id": 99, "image_id": 42, "category_id": 7,
            "bbox": [1.0, 1.0, 2.0, 2.0], "area": 4.0,
            "iscrowd": 0, "segmentation": [[0.0, 0.0, 3.0, 0.0, 3.0, 3.0]]
        });
        if keypoints {
            annotation["keypoints"] = json!([1.0, 1.0, 2, 0, 0, 0]);
            annotation["num_keypoints"] = json!(1);
        }
        let descriptor = |category: Value, annotation: Value| {
            serde_json::to_vec(&json!({
                "images": [{"id": 42, "file_name": "a.png", "width": 4, "height": 4}],
                "categories": [category], "annotations": [annotation]
            }))
            .unwrap()
        };
        let mut files = BTreeMap::from([("images/a.png".to_string(), png.clone())]);
        if keypoints {
            let mut instances_annotation = annotation.clone();
            instances_annotation
                .as_object_mut()
                .unwrap()
                .remove("keypoints");
            instances_annotation
                .as_object_mut()
                .unwrap()
                .remove("num_keypoints");
            files.insert(
                "instances.json".to_string(),
                descriptor(json!({"id": 7, "name": "person"}), instances_annotation),
            );
            files.insert(
                "keypoints.json".to_string(),
                descriptor(category, annotation),
            );
        } else {
            files.insert(
                "annotations.json".to_string(),
                descriptor(category, annotation),
            );
        }
        files
    };
    let cases = vec![
        (
            "ultralytics_yolo_detect_v1",
            "yolo-api-detect",
            yolo_detect,
            "yolo_dataset",
            "dataset.yaml",
        ),
        (
            "ultralytics_yolo_pose_v1",
            "yolo-api-pose",
            yolo_pose,
            "yolo_dataset",
            "dataset.yaml",
        ),
        (
            "coco_instances_gt_v1",
            "coco-api-instances",
            coco_files(false),
            "coco_instances",
            "annotations.json",
        ),
        (
            "coco_keypoints_gt_v1",
            "coco-api-keypoints",
            coco_files(true),
            "coco_keypoints",
            "keypoints.json",
        ),
        (
            "coco_instances_gt_v1",
            "coco-api-sparse",
            BTreeMap::from([
                ("images/a.png".to_string(), png.clone()),
                (
                    "annotations.json".to_string(),
                    serde_json::to_vec(&json!({
                        "images": [{"id": 42, "file_name": "a.png", "width": 4, "height": 4}],
                        "categories": [
                            {"id": 3, "name": "person"},
                            {"id": 17, "name": "vehicle"}
                        ],
                        "annotations": [
                            {"id": 99, "image_id": 42, "category_id": 3, "bbox": [0.0, 0.0, 2.0, 2.0], "area": 4.0, "iscrowd": 0, "segmentation": [[0.0, 0.0, 2.0, 0.0, 2.0, 2.0]]},
                            {"id": 101, "image_id": 42, "category_id": 17, "bbox": [2.0, 2.0, 2.0, 2.0], "area": 4.0, "iscrowd": 0, "segmentation": [[2.0, 2.0, 4.0, 2.0, 4.0, 4.0]]}
                        ]
                    }))
                    .unwrap(),
                ),
            ]),
            "coco_instances",
            "annotations.json",
        ),
    ];
    let mut published = Vec::new();

    for (case_index, (profile, dataset_id, files, descriptor_kind, descriptor_path)) in
        cases.into_iter().enumerate()
    {
        let initial_id = if case_index == 1 {
            "before-detection"
        } else {
            dataset_id
        };
        let create_body = json!({
            "destinationDatasetId": initial_id,
            "destinationName": format!("Imported {dataset_id}"),
            "profile": profile,
            "source": { "transport": "browser_folder" },
            "attestations": {
                "groundTruth": true,
                "exhaustive": true,
                "coverageScope": [],
                "provenance": "API integration fixture"
            }
        });
        let created = import_json_request(
            &app,
            "POST",
            "/imports",
            "admin",
            Some(&format!("create-{case_index}")),
            create_body.clone(),
        )
        .await;
        assert_eq!(created.0, StatusCode::OK, "{}", created.1);
        let import_id = created.1["importId"].as_str().unwrap().to_string();
        assert_eq!(
            created.1["recovery"]["attestations"],
            create_body["attestations"]
        );
        assert_eq!(created.1["recovery"]["registeredFiles"], json!([]));
        app = restarted_import_router(temp.path()).await;

        let replay = import_json_request(
            &app,
            "POST",
            "/imports",
            "admin",
            Some(&format!("create-{case_index}")),
            create_body,
        )
        .await;
        assert_eq!(replay.0, StatusCode::OK);
        assert_eq!(replay.1["importId"], import_id);
        if case_index == 0 {
            let owner_jobs = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/imports")
                        .header("x-test-user-id", "admin")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(owner_jobs.status(), StatusCode::OK);
            assert!(
                response_json(owner_jobs)
                    .await
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|job| job["importId"] == import_id)
            );
            let other_jobs = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/imports")
                        .header("x-test-user-id", "other")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(other_jobs.status(), StatusCode::OK);
            assert!(
                response_json(other_jobs)
                    .await
                    .as_array()
                    .unwrap()
                    .is_empty()
            );
        }

        let hidden = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/datasets")
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hidden.status(), StatusCode::OK);
        assert!(
            response_json(hidden)
                .await
                .as_array()
                .unwrap()
                .iter()
                .all(|dataset| dataset["datasetId"] != initial_id)
        );
        let reserved_create = import_json_request(
            &app,
            "POST",
            "/datasets",
            "admin",
            None,
            json!({
                "datasetId": initial_id,
                "name": "Must not bypass import reservation",
                "adminUserId": "admin"
            }),
        )
        .await;
        assert_eq!(reserved_create.0, StatusCode::CONFLICT);

        let registrations = files
            .iter()
            .enumerate()
            .map(|(index, (path, bytes))| {
                json!({
                    "clientFileId": format!("client-{index}"),
                    "relativePath": path,
                    "byteSize": bytes.len(),
                    "blake3": blake3::hash(bytes).to_hex().to_string()
                })
            })
            .collect::<Vec<_>>();
        let registered = import_json_request(
            &app,
            "POST",
            &format!("/jobs/import/{import_id}/files/register"),
            "admin",
            Some(&format!("register-{case_index}")),
            json!({ "files": registrations }),
        )
        .await;
        assert_eq!(registered.0, StatusCode::OK, "{}", registered.1);
        let mut file_ids = BTreeMap::new();
        for file in registered.1["files"].as_array().unwrap() {
            let client_index = file["clientFileId"]
                .as_str()
                .unwrap()
                .trim_start_matches("client-")
                .parse::<usize>()
                .unwrap();
            let path = files.keys().nth(client_index).unwrap();
            file_ids.insert(path.clone(), file["fileId"].as_str().unwrap().to_string());
        }
        if case_index == 0 {
            let incomplete = import_json_request(
                &app,
                "POST",
                &format!("/imports/{import_id}/yolo-descriptor/inspect"),
                "admin",
                None,
                json!({ "descriptorFileId": file_ids["dataset.yaml"] }),
            )
            .await;
            assert_eq!(incomplete.0, StatusCode::UNPROCESSABLE_ENTITY);
            app = restarted_import_router(temp.path()).await;
        }
        for (file_index, (path, bytes)) in files.iter().enumerate() {
            let digest = blake3::hash(bytes).to_hex().to_string();
            let upload = || {
                app.clone().oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!(
                            "/jobs/import/{import_id}/files/{}/chunks",
                            file_ids[path]
                        ))
                        .header("x-test-user-id", "admin")
                        .header(
                            "idempotency-key",
                            format!("chunk-{case_index}-{file_index}"),
                        )
                        .header("upload-offset", "0")
                        .header("upload-length", bytes.len().to_string())
                        .header("digest", digest.as_str())
                        .header(header::CONTENT_TYPE, "application/octet-stream")
                        .body(Body::from(bytes.clone()))
                        .unwrap(),
                )
            };
            let response = upload().await.unwrap();
            assert_eq!(response.status(), StatusCode::OK, "upload {path}");
            if bytes.is_empty() {
                let progress = response_json(response).await;
                assert_eq!(progress["complete"], true);
                assert_eq!(progress["acceptedOffset"], "0");
                let replay = upload().await.unwrap();
                assert_eq!(replay.status(), StatusCode::OK);
                assert_eq!(response_json(replay).await, progress);
            }
        }
        app = restarted_import_router(temp.path()).await;
        if descriptor_kind == "yolo_dataset" {
            let inspection = import_json_request(
                &app,
                "POST",
                &format!("/imports/{import_id}/yolo-descriptor/inspect"),
                "admin",
                None,
                json!({ "descriptorFileId": file_ids[descriptor_path] }),
            )
            .await;
            assert_eq!(inspection.0, StatusCode::OK, "{}", inspection.1);
            assert_eq!(inspection.1["splits"][0]["name"], "train");
            assert_eq!(inspection.1["splits"][0]["usable"], true);
            if case_index == 0 {
                assert_eq!(inspection.1["splits"][1]["name"], "val");
                assert_eq!(inspection.1["splits"][1]["usable"], true);
                let wrong_owner = import_json_request(
                    &app,
                    "POST",
                    &format!("/imports/{import_id}/yolo-descriptor/inspect"),
                    "other",
                    None,
                    json!({ "descriptorFileId": file_ids[descriptor_path] }),
                )
                .await;
                assert_eq!(wrong_owner.0, StatusCode::NOT_FOUND);
                let forbidden = import_json_request(
                    &app,
                    "POST",
                    &format!("/imports/{import_id}/yolo-descriptor/inspect"),
                    "viewer",
                    None,
                    json!({ "descriptorFileId": file_ids[descriptor_path] }),
                )
                .await;
                assert_eq!(forbidden.0, StatusCode::FORBIDDEN);
            }
        }
        let uploading = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/imports/{import_id}"))
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(uploading.status(), StatusCode::OK);
        let uploading = response_json(uploading).await;
        assert_eq!(
            uploading["recovery"]["registeredFiles"]
                .as_array()
                .unwrap()
                .len(),
            files.len()
        );
        let uploading_text = uploading.to_string();
        assert!(!uploading_text.contains("relativePath"));
        assert!(!uploading_text.contains("blake3"));
        let image_root = files
            .keys()
            .find(|path| path.ends_with("a.png"))
            .and_then(|path| file_ids.get(path))
            .cloned();
        let descriptors = if case_index == 3 {
            json!([
                {
                    "descriptorFileId": file_ids["instances.json"],
                    "kind": "coco_instances",
                    "release": "v1", "split": "train",
                    "imageRootFileId": image_root.clone(),
                    "pairingGroup": "people"
                },
                {
                    "descriptorFileId": file_ids["keypoints.json"],
                    "kind": "coco_keypoints",
                    "release": "v1", "split": "train",
                    "imageRootFileId": image_root.clone(),
                    "pairingGroup": "people"
                }
            ])
        } else {
            json!([{
                "descriptorFileId": file_ids[descriptor_path],
                "kind": descriptor_kind,
                "release": "v1", "split": "train",
                "imageRootFileId": if descriptor_kind == "yolo_dataset" { None } else { image_root.clone() },
                "pairingGroup": null
            }])
        };
        let selected_splits = if case_index == 0 {
            json!(["train", "val"])
        } else {
            json!(["train"])
        };
        let detected = import_json_request(
            &app,
            "GET",
            &format!("/jobs/import/{import_id}/detection"),
            "admin",
            None,
            json!({}),
        )
        .await;
        assert_eq!(detected.0, StatusCode::OK, "{}", detected.1);
        assert!(
            detected.1["descriptors"]
                .as_array()
                .unwrap()
                .iter()
                .any(|descriptor| descriptor["profile"] == profile)
        );
        let status = import_json_request(
            &app,
            "POST",
            &format!("/jobs/import/{import_id}/files/resume"),
            "admin",
            None,
            json!({"files":registrations}),
        )
        .await;
        assert_eq!(status.0, StatusCode::OK);
        assert!(
            status
                .1
                .as_array()
                .unwrap()
                .iter()
                .all(|file| file["complete"] == true)
        );
        let sealed = import_json_request(
            &app,
            "POST",
            &format!("/imports/{import_id}/seal"),
            "admin",
            Some(&format!("seal-{case_index}")),
            json!({
                "source": {
                    "sourceNamespace": format!("fixture-{case_index}"),
                    "descriptors": descriptors,
                    "selectedSplits": selected_splits,
                    "selectedCategoryKeys": []
                },
                "attestations": {
                    "groundTruth": true,
                    "exhaustive": true,
                    "coverageScope": [],
                    "provenance": "API integration fixture"
                }
            }),
        )
        .await;
        assert_eq!(sealed.0, StatusCode::OK, "{}", sealed.1);
        app = restarted_import_router(temp.path()).await;
        let sealed_job = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/imports/{import_id}"))
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let sealed_job = response_json(sealed_job).await;
        assert_eq!(sealed_job["lifecycle"], "sealed");
        if case_index == 0 {
            let empty = import_json_request(
                &app,
                "GET",
                &format!("/jobs/import/{import_id}/draft"),
                "admin",
                None,
                json!({}),
            )
            .await;
            assert_eq!(empty.0, StatusCode::NOT_FOUND);
        }
        assert_eq!(
            sealed_job["recovery"]["source"]["descriptors"][0]["descriptorFileId"]
                .as_str()
                .unwrap(),
            if case_index == 3 {
                file_ids["instances.json"].as_str()
            } else {
                file_ids[descriptor_path].as_str()
            }
        );
        assert!(!sealed_job.to_string().contains(descriptor_path));
        let preview=import_json_request(&app,"POST",&format!("/jobs/import/{import_id}/dry-run"),"admin",None,json!({
            "source":sealed_job["recovery"]["source"], "attestations":sealed_job["recovery"]["attestations"],"authority":"final"
        })).await;
        assert_eq!(preview.0, StatusCode::OK, "{}", preview.1);
        if profile == "coco_keypoints_gt_v1" {
            let mut config = labello_storage::ImportConfig {
                enabled: true,
                ..Default::default()
            };
            config.limits.annotations_per_image = 1;
            let service = labello_storage::ImportService::new(temp.path(), config)
                .await
                .unwrap();
            app = router(
                ApiState::new(temp.path())
                    .with_bootstrap_admins([UserId::from("admin")])
                    .with_import_service(service),
            );
            let blocked = import_json_request(&app, "POST", &format!("/jobs/import/{import_id}/dry-run"), "admin", None, json!({
                "revision": preview.1["revision"], "source": sealed_job["recovery"]["source"], "attestations": sealed_job["recovery"]["attestations"], "authority": "final"
            })).await;
            assert_eq!(blocked.0, StatusCode::OK, "{}", blocked.1);
            assert_eq!(blocked.1["summary"]["annotations"], 2);
            assert!(blocked.1["acceptedHash"].is_null());
            assert!(
                blocked.1["diagnostics"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|d| d["id"] == "annotations_per_image_limit" && d["blocking"] == true)
            );
            let endpoint = format!(
                "/imports/{import_id}/diagnostics?limit=1&code=annotations_per_image_limit"
            );
            let (status, page) =
                import_json_request(&app, "GET", &endpoint, "admin", None, Value::Null).await;
            assert_eq!(status, StatusCode::OK);
            assert!(page["total"].as_u64().unwrap() >= 1);
            let occurrence = &page["diagnostics"][0];
            assert_eq!(occurrence["code"], "annotations_per_image_limit");
            assert_eq!(occurrence["impact"]["blocksCommit"], true);
            assert!(occurrence["diagnosticId"].is_string());
            app = restarted_import_router(temp.path()).await;
        }
        if case_index == 4 {
            let key = preview.1["mappings"]["categoryMappings"][0]["sourceCategoryKey"]
                .as_str()
                .unwrap();
            let changed=import_json_request(&app,"POST",&format!("/jobs/import/{import_id}/dry-run"),"admin",None,json!({
                "revision":preview.1["revision"],"source":sealed_job["recovery"]["source"],"attestations":sealed_job["recovery"]["attestations"],
                "authority":"final","classAuthority":{key:"needsReview"},"mappings":preview.1["mappings"]
            })).await;
            assert_eq!(changed.0, StatusCode::OK, "{}", changed.1);
            assert_eq!(changed.1["authority"], "final");
            assert_eq!(changed.1["classAuthority"][key], "needsReview");
            assert_ne!(changed.1["revision"], preview.1["revision"]);
        }
        let preflight = import_json_request(
            &app,
            "POST",
            &format!("/imports/{import_id}/preflight"),
            "admin",
            Some(&format!("preflight-{case_index}")),
            json!({ "restart": false }),
        )
        .await;
        assert_eq!(preflight.0, StatusCode::OK, "{}", preflight.1);
        app = restarted_import_router(temp.path()).await;
        let recovered_plan = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/imports/{import_id}/plan"))
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(recovered_plan.status(), StatusCode::OK);
        let recovered_plan = response_json(recovered_plan).await;
        let source_categories = recovered_plan["sourceCategories"].as_array().unwrap();
        assert_eq!(source_categories.len(), if case_index == 4 { 2 } else { 1 });
        if case_index == 4 {
            assert_eq!(
                source_categories
                    .iter()
                    .map(|category| category["sourceCategoryId"].as_str().unwrap())
                    .collect::<BTreeSet<_>>(),
                BTreeSet::from(["3", "17"])
            );
        }
        let source_category = &source_categories[0];
        if case_index != 4 {
            assert_eq!(
                source_category["sourceCategoryId"],
                if case_index < 2 { "0" } else { "7" }
            );
            assert_eq!(source_category["sourceName"], "person");
        }
        assert!(
            source_category["directGeometry"]
                .as_array()
                .unwrap()
                .contains(&json!("bounding_box"))
        );
        assert!(source_category["generatedCategoryMapping"].is_object());
        assert!(source_category["currentTaskMappings"].is_array());
        if matches!(case_index, 1 | 3) {
            assert_eq!(
                source_category["keypointSchema"]["keypoints"][0]["name"],
                "nose"
            );
            assert!(
                source_category["directGeometry"]
                    .as_array()
                    .unwrap()
                    .contains(&json!("skeleton"))
            );
        }
        let expected_geometry_tasks = if matches!(case_index, 1 | 3 | 4) {
            2
        } else {
            1
        };
        assert_eq!(
            preflight.1["preflightReport"]["coverage"]["complete"],
            expected_geometry_tasks
        );
        assert_eq!(
            preflight.1["preflightReport"]["coverage"]["verifiedEmpty"],
            usize::from(case_index == 0)
        );
        assert_eq!(preflight.1["preflightReport"]["coverage"]["incomplete"], 0);
        assert_eq!(
            preflight.1["preflightReport"]["coverageByGeometry"]["boundingBoxes"]["complete"],
            if case_index == 4 { 2 } else { 1 }
        );
        assert_eq!(
            preflight.1["preflightReport"]["coverageByGeometry"]["skeletons"]["complete"],
            if matches!(case_index, 1 | 3) { 1 } else { 0 }
        );
        let mut plan_hash = preflight.1["planHash"].as_str().unwrap().to_string();
        if case_index == 0 {
            let current_plan = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/imports/{import_id}/plan"))
                        .header("x-test-user-id", "admin")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(current_plan.status(), StatusCode::OK);
            assert_eq!(response_json(current_plan).await["planHash"], plan_hash);
            let update_body = json!({
                "categoryMappings": [{
                    "sourceCategoryKey": "0", "sourceCategoryId": "0",
                    "classId": "mapped-person", "className": "Mapped person",
                    "color": "#ff5fd2", "selected": true
                }],
                "geometryMappings": [{
                    "sourceCategoryKey": "0", "sourceGeometry": "bounding_box",
                    "targetGeometry": "skeleton", "policy": "box_relative_template_v1",
                    "parameters": [
                        {"name": "nose", "x": 0.5, "y": 0.25, "state": "visible"},
                        {"name": "tail", "x": 0.5, "y": 0.75, "state": "hidden"}
                    ]
                }],
                "taskMappings": [{
                    "sourceCategoryKey": "0",
                    "task": {
                        "taskId": "skeleton:mapped-person", "name": "Mapped skeletons",
                        "annotationType": "skeleton", "classIds": ["mapped-person"],
                        "instructions": {"title": "Mapped skeletons", "exampleText": "Map skeletons", "exampleImages": []},
                        "skeleton": {
                            "keypoints": [
                                {"name": "nose", "required": false},
                                {"name": "tail", "required": false}
                            ],
                            "edges": [{"from": "nose", "to": "tail"}],
                            "allowHidden": true, "allowAbsent": true
                        },
                        "review": {"workflow": "none", "allowReviewerCorrections": false},
                        "prelabelConfigIds": [], "manualBoxGuideMigration": null, "enabled": true
                    },
                    "workflowIntent": "authoritative_ground_truth"
                }],
                "skeletonMappings": [{
                    "sourceCategoryKey": "0", "targetTaskId": "skeleton:mapped-person",
                    "sourceKeypointNames": [], "namesConfirmed": true,
                    "skeleton": {
                        "keypoints": [
                            {"name": "nose", "required": false},
                            {"name": "tail", "required": false}
                        ],
                        "edges": [{"from": "nose", "to": "tail"}],
                        "allowHidden": true, "allowAbsent": true
                    }
                }],
                "compatibility": {},
                "acknowledgements": []
            });
            let mut invalid_parameters = update_body.clone();
            invalid_parameters["geometryMappings"][0]["parameters"][0]["x"] = json!(1.1);
            let invalid = import_json_request(
                &app,
                "PUT",
                &format!("/imports/{import_id}/plan"),
                "admin",
                Some("update-plan-invalid-geometry"),
                invalid_parameters,
            )
            .await;
            assert_eq!(invalid.0, StatusCode::UNPROCESSABLE_ENTITY, "{}", invalid.1);
            let updated = import_json_request(
                &app,
                "PUT",
                &format!("/imports/{import_id}/plan"),
                "admin",
                Some("update-plan"),
                update_body.clone(),
            )
            .await;
            assert_eq!(updated.0, StatusCode::OK, "{}", updated.1);
            assert_eq!(
                updated.1["sourceFingerprint"],
                sealed.1["sourceFingerprint"]
            );
            assert_eq!(updated.1["commitReady"], false);
            assert_ne!(updated.1["planHash"], plan_hash);
            let mut accepted_body = update_body;
            accepted_body["acknowledgements"] = json!([{
                "diagnosticCode": "template_skeleton_derived",
                "policy": "accept derived pending seed",
                "affectedCount": 1,
                "acknowledged": true
            }]);
            let accepted = import_json_request(
                &app,
                "PUT",
                &format!("/imports/{import_id}/plan"),
                "admin",
                Some("update-plan-accepted"),
                accepted_body.clone(),
            )
            .await;
            assert_eq!(accepted.0, StatusCode::OK, "{}", accepted.1);
            assert_eq!(accepted.1["commitReady"], true);
            assert_eq!(
                accepted.1["acceptedRequest"],
                serde_json::to_value(
                    serde_json::from_value::<labello_wire::UpdateImportPlanRequest>(
                        accepted_body.clone(),
                    )
                    .unwrap(),
                )
                .unwrap()
            );
            plan_hash = accepted.1["planHash"].as_str().unwrap().to_string();
            let retry = import_json_request(
                &app,
                "PUT",
                &format!("/imports/{import_id}/plan"),
                "admin",
                Some("update-plan-accepted"),
                accepted_body,
            )
            .await;
            assert_eq!(retry.0, StatusCode::OK);
            assert_eq!(retry.1["planHash"], plan_hash);
            let wrong_owner = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/imports/{import_id}/plan"))
                        .header("x-test-user-id", "other")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(wrong_owner.status(), StatusCode::NOT_FOUND);
        } else if case_index == 1 {
            let mut envelope_body = json!({
                "categoryMappings": [{
                    "sourceCategoryKey": "0", "sourceCategoryId": "0",
                    "classId": "person", "className": "Person", "color": "#ff5fd2",
                    "selected": true
                }],
                "geometryMappings": [{
                    "sourceCategoryKey": "0", "sourceGeometry": "skeleton",
                    "targetGeometry": "bounding_box", "policy": "keypoint_envelope_v1",
                    "parameters": [
                        {"name": "paddingRatio", "value": 0.05},
                        {"name": "minimumPixels", "value": 1.0},
                        {"name": "includeHidden", "value": true}
                    ]
                }],
                "taskMappings": [{
                    "sourceCategoryKey": "0",
                    "task": {
                        "taskId": "bounding_box:person", "name": "Person envelopes",
                        "annotationType": "bounding_box", "classIds": ["person"],
                        "instructions": {"title": "Person envelopes", "exampleText": "Review envelopes", "exampleImages": []},
                        "skeleton": null,
                        "review": {"workflow": "approval", "allowReviewerCorrections": false},
                        "prelabelConfigIds": [], "manualBoxGuideMigration": null, "enabled": true
                    },
                    "workflowIntent": "require_approval"
                }],
                "skeletonMappings": [], "compatibility": {}, "acknowledgements": []
            });
            let envelope = import_json_request(
                &app,
                "PUT",
                &format!("/imports/{import_id}/plan"),
                "admin",
                Some("pose-envelope-plan"),
                envelope_body.clone(),
            )
            .await;
            assert_eq!(envelope.0, StatusCode::OK, "{}", envelope.1);
            assert_eq!(envelope.1["commitReady"], false);
            assert_eq!(envelope.1["report"]["geometry"]["envelopeDerived"], 1);
            envelope_body["acknowledgements"] = json!([{
                "diagnosticCode": "keypoint_envelope_derived", "policy": "accept envelope",
                "affectedCount": 1, "acknowledged": true
            }, {
                "diagnosticCode": "keypoint_envelope_clipped", "policy": "accept clipped envelope",
                "affectedCount": 1, "acknowledged": true
            }]);
            let envelope = import_json_request(
                &app,
                "PUT",
                &format!("/imports/{import_id}/plan"),
                "admin",
                Some("pose-envelope-accepted"),
                envelope_body,
            )
            .await;
            assert_eq!(envelope.0, StatusCode::OK, "{}", envelope.1);
            assert_eq!(envelope.1["commitReady"], true, "{}", envelope.1);
            plan_hash = envelope.1["planHash"].as_str().unwrap().to_string();
        } else if case_index == 4 {
            let source_key = |source_id: &str| {
                recovered_plan["sourceCategories"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|category| category["sourceCategoryId"] == source_id)
                    .unwrap()["sourceCategoryKey"]
                    .as_str()
                    .unwrap()
                    .to_string()
            };
            let person_key = source_key("3");
            let vehicle_key = source_key("17");
            let skeleton = json!({
                "keypoints": [{"name": "center", "required": false}],
                "edges": [], "allowHidden": true, "allowAbsent": true
            });
            let manual = import_json_request(
                &app,
                "PUT",
                &format!("/imports/{import_id}/plan"),
                "admin",
                Some("sparse-manual-and-direct"),
                json!({
                    "categoryMappings": [
                        {"sourceCategoryKey": person_key, "sourceCategoryId": "3", "classId": "person", "className": "Person", "color": "#ff5fd2", "selected": true},
                        {"sourceCategoryKey": vehicle_key, "sourceCategoryId": "17", "classId": "vehicle", "className": "Vehicle", "color": "#ffe45c", "selected": true}
                    ],
                    "geometryMappings": [
                        {"sourceCategoryKey": person_key, "sourceGeometry": "bounding_box", "targetGeometry": "bounding_box", "policy": "direct", "parameters": []},
                        {"sourceCategoryKey": person_key, "sourceGeometry": "bounding_box", "targetGeometry": "skeleton", "policy": "manual_box_guide_v1", "parameters": []},
                        {"sourceCategoryKey": vehicle_key, "sourceGeometry": "bounding_box", "targetGeometry": "bounding_box", "policy": "direct", "parameters": []}
                    ],
                    "taskMappings": [
                        {
                            "sourceCategoryKey": person_key,
                            "task": {
                                "taskId": "bounding_box:person", "name": "Person guides", "annotationType": "bounding_box", "classIds": ["person"],
                                "instructions": {"title": "Person guides", "exampleText": "Use imported guides", "exampleImages": []},
                                "skeleton": null,
                                "review": {"workflow": "approval", "allowReviewerCorrections": false},
                                "prelabelConfigIds": [], "manualBoxGuideMigration": null, "enabled": true
                            },
                            "workflowIntent": "require_approval"
                        },
                        {
                            "sourceCategoryKey": person_key,
                            "task": {
                                "taskId": "skeleton:person", "name": "Person skeletons", "annotationType": "skeleton", "classIds": ["person"],
                                "instructions": {"title": "Person skeletons", "exampleText": "Migrate every guide", "exampleImages": []},
                                "skeleton": skeleton,
                                "review": {"workflow": "approval", "allowReviewerCorrections": false},
                                "prelabelConfigIds": [],
                                "manualBoxGuideMigration": {"guideTaskId": "bounding_box:person", "cardinality": "exactly_one", "allowExclusion": true, "sequence": "imported_spatial_order_v1"},
                                "enabled": true
                            },
                            "workflowIntent": "require_approval"
                        },
                        {
                            "sourceCategoryKey": vehicle_key,
                            "task": {
                                "taskId": "bounding_box:vehicle", "name": "Vehicle seeds", "annotationType": "bounding_box", "classIds": ["vehicle"],
                                "instructions": {"title": "Vehicle seeds", "exampleText": "Continue from imported seeds", "exampleImages": []},
                                "skeleton": null,
                                "review": {"workflow": "approval", "allowReviewerCorrections": false},
                                "prelabelConfigIds": [], "manualBoxGuideMigration": null, "enabled": true
                            },
                            "workflowIntent": "seed_future_annotation"
                        }
                    ],
                    "skeletonMappings": [{
                        "sourceCategoryKey": person_key, "targetTaskId": "skeleton:person",
                        "skeleton": skeleton, "sourceKeypointNames": [], "namesConfirmed": true
                    }],
                    "compatibility": {}, "acknowledgements": []
                }),
            )
            .await;
            assert_eq!(manual.0, StatusCode::OK, "{}", manual.1);
            assert_eq!(manual.1["commitReady"], true, "{}", manual.1);
            assert_eq!(
                manual.1["acceptedRequest"]["categoryMappings"]
                    .as_array()
                    .unwrap()
                    .len(),
                2
            );
            plan_hash = manual.1["planHash"].as_str().unwrap().to_string();
        }
        let diagnostics = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/imports/{import_id}/diagnostics?limit=1"))
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(diagnostics.status(), StatusCode::OK);
        let diagnostics = response_json(diagnostics).await;
        assert!(diagnostics["diagnostics"].is_array());
        assert!(diagnostics["total"].is_number());

        let endpoint = format!("/imports/{import_id}/diagnostics");
        let filtered = import_json_request(
            &app,
            "GET",
            &format!("{endpoint}?limit=1&code=missing"),
            "admin",
            None,
            json!({}),
        )
        .await;
        assert_eq!(filtered.0, StatusCode::OK);
        assert_eq!(filtered.1["total"], 0);
        assert_eq!(filtered.1["diagnostics"], json!([]));
        assert!(filtered.1["nextCursor"].is_null());
        for selector in ["cursor=invalid", "limit=0"] {
            assert_eq!(
                import_json_request(
                    &app,
                    "GET",
                    &format!("{endpoint}?{selector}"),
                    "admin",
                    None,
                    json!({})
                )
                .await
                .0,
                StatusCode::BAD_REQUEST
            );
        }
        assert_eq!(
            import_json_request(&app, "GET", &endpoint, "other", None, json!({}))
                .await
                .0,
            StatusCode::NOT_FOUND
        );
        let hidden_from_other_owner = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/imports/{import_id}"))
                    .header("x-test-user-id", "other")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hidden_from_other_owner.status(), StatusCode::NOT_FOUND);

        let draft = import_json_request(
            &app,
            "GET",
            &format!("/jobs/import/{import_id}/draft"),
            "admin",
            None,
            json!({}),
        )
        .await;
        assert_eq!(draft.0, StatusCode::OK);
        assert_eq!(draft.1["acceptedHash"], plan_hash);
        if case_index == 0 {
            let path = format!("/jobs/import/{import_id}/draft");
            let nonowner = import_json_request(&app, "GET", &path, "other", None, json!({})).await;
            assert_eq!(nonowner.0, StatusCode::NOT_FOUND);

            // Simulate a saved generation whose accepted hash is missing from its job.
            let directory = temp
                .path()
                .join(".labello-server/imports/jobs")
                .join(&import_id);
            let record = directory.join("job.json");
            let original = std::fs::read(&record).unwrap();
            let mut stale: serde_json::Value = serde_json::from_slice(&original).unwrap();
            stale["planHash"] = serde_json::Value::Null;
            std::fs::write(&record, serde_json::to_vec(&stale).unwrap()).unwrap();
            let conflict = import_json_request(&app, "GET", &path, "admin", None, json!({})).await;
            assert_eq!(conflict.0, StatusCode::CONFLICT);
            std::fs::write(&record, original).unwrap();

            let artifacts = directory.join("spool/preflight-artifacts.json");
            let saved = directory.join("spool/saved-for-recovery-test.json");
            std::fs::rename(&artifacts, &saved).unwrap();
            let broken = import_json_request(&app, "GET", &path, "admin", None, json!({})).await;
            assert_eq!(broken.0, StatusCode::INTERNAL_SERVER_ERROR);
            assert!(!broken.1.to_string().contains("preflight-artifacts"));
            std::fs::rename(saved, artifacts).unwrap();
        }
        // The fifth fixture also checks a legacy seed-only workflow. The four
        // profiles publish the exact result of a final editable-panel dry run.
        let draft = if case_index < 4 {
            let mut edit = json!({
                "revision":draft.1["revision"],"source":draft.1["source"], "attestations":draft.1["attestations"],
                "authority":draft.1["authority"],"classAuthority":draft.1["classAuthority"],
                "mappings":draft.1["mappings"]
            });
            if case_index == 1 {
                assert_eq!(draft.1["summary"]["clipped"], 1);
                assert!(
                    draft.1["diagnostics"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|d| d["id"] == "keypoint_envelope_clipped"
                            && d["requiresAcknowledgement"] == true
                            && d["acknowledged"] == true)
                );
                edit["datasetId"] = json!("yolo-api-detect");
                let collision = import_json_request(
                    &app,
                    "POST",
                    &format!("/jobs/import/{import_id}/dry-run"),
                    "admin",
                    None,
                    edit.clone(),
                )
                .await;
                assert_eq!(
                    collision.1["fieldErrors"][0]["path"], "datasetId",
                    "{}",
                    collision.1
                );
                edit["datasetId"] = json!(dataset_id);
                edit["name"] = json!("Renamed after detection");
            }
            let result = import_json_request(
                &app,
                "POST",
                &format!("/jobs/import/{import_id}/dry-run"),
                "admin",
                None,
                edit,
            )
            .await;
            assert_eq!(result.0, StatusCode::OK, "{}", result.1);
            assert_eq!(result.1["summary"], draft.1["summary"]);
            assert_ne!(result.1["revision"], draft.1["revision"]);
            plan_hash = result.1["acceptedHash"].as_str().unwrap().into();
            result
        } else {
            draft
        };
        let activity = format!("/jobs/{import_id}");
        let (status, pending) =
            import_json_request(&app, "GET", &activity, "admin", None, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert!(pending["dataset"].is_null());
        let endpoint = format!("/jobs/import/{import_id}/commit");
        let stale = import_json_request(
            &app,
            "POST",
            &endpoint,
            "admin",
            None,
            json!({"revision":preview.1["revision"],"acceptedHash":plan_hash}),
        )
        .await;
        assert_eq!(stale.0, StatusCode::CONFLICT);
        let committed = import_json_request(
            &app,
            "POST",
            &endpoint,
            "admin",
            None,
            json!({"revision":draft.1["revision"],"acceptedHash":plan_hash}),
        )
        .await;
        assert_eq!(committed.0, StatusCode::OK, "{}", committed.1);
        assert_eq!(committed.1["datasetId"], dataset_id);
        let (status, finished) =
            import_json_request(&app, "GET", &activity, "admin", None, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(finished["outcome"], "completed");
        assert_eq!(finished["dataset"], dataset_id);
        assert_eq!(
            import_json_request(&app, "GET", &activity, "other", None, Value::Null)
                .await
                .0,
            StatusCode::NOT_FOUND
        );
        published.push((
            import_id.clone(),
            plan_hash,
            case_index,
            dataset_id.to_string(),
        ));

        let dataset = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/datasets/{dataset_id}"))
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dataset.status(), StatusCode::OK);

        if case_index == 0 {
            let repo = labello_storage::DatasetRepository::new(temp.path().join(dataset_id));
            let index = repo.load_images_index().await.unwrap();
            let val_hash = blake3::hash(&files["images/val/b.png"]).to_hex();
            let val = &index.images_by_hash[val_hash.as_str()];
            let state = repo.load_image_state(&val.image_id).await.unwrap();
            assert_eq!(state.active_annotations().count(), 0);
            assert_eq!(
                state.import_coverage[&TaskId::from("skeleton:mapped-person")],
                ImportCoverage::VerifiedEmpty
            );
            check_imported_multipart_swap(temp.path(), dataset_id).await;
        }
        let collision = import_json_request(
            &app,
            "POST",
            "/imports",
            "admin",
            Some(&format!("collision-{case_index}")),
            json!({
                "destinationDatasetId": dataset_id,
                "destinationName": "Collision",
                "profile": profile,
                "source": { "transport": "browser_folder" },
                "attestations": {
                    "groundTruth": true, "exhaustive": true,
                    "coverageScope": [], "provenance": "fixture"
                }
            }),
        )
        .await;
        assert_eq!(collision.0, StatusCode::CONFLICT);
    }

    drop(app);
    let restarted_service = labello_storage::ImportService::new(
        temp.path(),
        labello_storage::ImportConfig {
            enabled: true,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    restarted_service.recover().await.unwrap();
    let restarted = router(
        ApiState::new(temp.path())
            .with_bootstrap_admins([UserId::from("admin")])
            .with_import_service(restarted_service),
    );
    for (import_id, plan_hash, case_index, dataset_id) in published {
        let path = format!("/jobs/{import_id}");
        let reopen = async || {
            let (status, result) =
                import_json_request(&restarted, "GET", &path, "admin", None, Value::Null).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(result["outcome"], "completed");
            let (status, page) = import_json_request(
                &restarted,
                "GET",
                "/jobs?kind=import",
                "admin",
                None,
                Value::Null,
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            assert!(page.as_array().unwrap().contains(&result));
            result["dataset"].clone()
        };
        assert_eq!(reopen().await, dataset_id);

        let job = restarted
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/imports/{import_id}"))
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(job.status(), StatusCode::OK);
        assert_eq!(response_json(job).await["lifecycle"], "succeeded");
        let replay = import_json_request(
            &restarted,
            "POST",
            &format!("/imports/{import_id}/commit"),
            "admin",
            Some(&format!("commit-{case_index}")),
            json!({ "planHash": plan_hash }),
        )
        .await;
        assert_eq!(replay.0, StatusCode::OK, "{}", replay.1);
        if case_index == 0 {
            let repo = labello_storage::DatasetRepository::new(temp.path().join(&dataset_id));
            let mut config = repo.load_dataset_config().await.unwrap();
            config
                .role_assignments
                .retain(|grant| grant.user_id.as_str() != "admin");
            repo.save_dataset(&config).await.unwrap();
            assert!(reopen().await.is_null());
        } else if case_index == 1 {
            // A readable directory at the retained ID is insufficient without matching publication evidence.
            let marker = temp
                .path()
                .join(&dataset_id)
                .join(".labello/import-complete.json");
            std::fs::rename(&marker, marker.with_extension("saved")).unwrap();
            assert!(reopen().await.is_null());
        }
    }
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn import_browse_pages_stay_within_granted_roots_and_owned_staging_after_restart() {
    let datasets = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let selected = source.path().join("batch-000");
    std::fs::create_dir(&selected).unwrap();
    for index in 0..201 {
        std::fs::create_dir_all(source.path().join(format!("batch-{index:03}"))).unwrap();
        std::fs::write(
            selected.join(format!("descriptor-{index:03}.yaml")),
            b"fixture",
        )
        .unwrap();
    }
    std::fs::write(selected.join("instances.json"), b"{}").unwrap();
    std::fs::write(selected.join("representative.png"), png_bytes(2, 2)).unwrap();
    std::os::unix::fs::symlink(datasets.path(), source.path().join("outside")).unwrap();
    let config = labello_storage::ImportConfig {
        enabled: true,
        import_roots: vec![labello_storage::ImportRoot {
            root_id: "permitted".into(),
            path: source.path().into(),
            allowed_owners: vec![UserId::from("admin")],
        }],
        ..Default::default()
    };
    let start = || async {
        let service = labello_storage::ImportService::new(datasets.path(), config.clone())
            .await
            .unwrap();
        service.recover().await.unwrap();
        router(
            ApiState::new(datasets.path())
                .with_bootstrap_admins([UserId::from("admin"), UserId::from("other-admin")])
                .with_import_service(service),
        )
    };
    let app = start().await;
    let root = "/import-roots/permitted/browse";
    let first = import_json_request(&app, "POST", root, "admin", None, json!({})).await;
    assert_eq!(first.0, StatusCode::OK);
    let entries = first.1["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 200);
    assert_eq!(entries[0]["relativePath"], "batch-000");
    assert!(
        entries
            .iter()
            .all(|row| row["kind"] == "directory" && row["fileId"].is_null())
    );
    let last = import_json_request(
        &app,
        "POST",
        root,
        "admin",
        None,
        json!({"offset":first.1["nextOffset"]}),
    )
    .await;
    assert_eq!(last.1["entries"].as_array().unwrap().len(), 1);
    assert_eq!(last.1["entries"][0]["relativePath"], "batch-200");
    assert!(last.1["nextOffset"].is_null());
    for (actor, path, status) in [
        ("other-admin", "", StatusCode::FORBIDDEN),
        ("viewer", "", StatusCode::FORBIDDEN),
        ("admin", "../escape", StatusCode::UNPROCESSABLE_ENTITY),
        ("admin", "/absolute", StatusCode::UNPROCESSABLE_ENTITY),
        ("admin", "outside", StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let response = import_json_request(
            &app,
            "POST",
            root,
            actor,
            None,
            json!({"relativePath":path}),
        )
        .await;
        assert_eq!(response.0, status);
        assert!(
            !response
                .1
                .to_string()
                .contains(source.path().to_str().unwrap())
        );
        assert!(response.1.get("entries").is_none());
    }

    let create = import_json_request(&app, "POST", "/jobs/import", "admin", Some("browse-start"),
        json!({"folderName":"Browse", "profile":"ultralytics_yolo_detect_v1",
            "source":{"transport":"server_directory","importRootId":"permitted","relativePath":"batch-000"}})).await;
    assert_eq!(create.0, StatusCode::OK);
    let route = format!(
        "/imports/{}/source/browse",
        create.1["id"].as_str().unwrap()
    );
    let mut body = json!({"relativePath":"batch-000","mode":"descriptors"});
    let page = import_json_request(&app, "POST", &route, "admin", None, body.clone()).await;
    assert_eq!(page.0, StatusCode::OK);
    assert_eq!(page.1["entries"].as_array().unwrap().len(), 200);
    assert_eq!(page.1["nextOffset"], 200);
    drop(app);
    let app = start().await;
    let restart = import_json_request(&app, "POST", &route, "admin", None, body.clone()).await;
    assert_eq!(restart, page);
    body["offset"] = page.1["nextOffset"].clone();
    let last = import_json_request(&app, "POST", &route, "admin", None, body).await;
    let entries = last.1["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["relativePath"], "batch-000/descriptor-200.yaml");
    assert!(entries[0]["fileId"].is_string());
    assert!(last.1["nextOffset"].is_null());
    for (filter, expected) in [
        (
            json!({"mode":"descriptors","profile":"coco_instances_gt_v1"}),
            "instances.json",
        ),
        (json!({"mode":"images"}), "representative.png"),
    ] {
        let directory =
            import_json_request(&app, "POST", &route, "admin", None, filter.clone()).await;
        assert_eq!(directory.1["entries"][0]["kind"], "directory");
        let mut filter = filter;
        filter["relativePath"] = directory.1["entries"][0]["relativePath"].clone();
        let files = import_json_request(&app, "POST", &route, "admin", None, filter).await;
        let entries = files.1["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["name"], expected);
        assert_eq!(entries[0]["kind"], "file");
        assert!(entries[0]["fileId"].is_string());
    }
    for (actor, directory, expected) in [
        ("admin", "../escape", StatusCode::UNPROCESSABLE_ENTITY),
        ("other-admin", "", StatusCode::NOT_FOUND),
        ("viewer", "", StatusCode::FORBIDDEN),
    ] {
        let denied = import_json_request(
            &app,
            "POST",
            &route,
            actor,
            None,
            json!({"mode":"images","relativePath":directory}),
        )
        .await;
        assert_eq!(denied.0, expected);
        assert!(denied.1.get("entries").is_none());
    }
}

#[tokio::test]
async fn server_directory_import_copies_selected_source_and_publishes() {
    let datasets = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(source.path().join("images/train")).unwrap();
    std::fs::create_dir_all(source.path().join("labels/train")).unwrap();
    std::fs::write(
        source.path().join("dataset.yaml"),
        b"path: .\ntrain: images/train\nnames: [person]\n",
    )
    .unwrap();
    std::fs::write(source.path().join("images/train/a.png"), png_bytes(4, 4)).unwrap();
    std::fs::write(
        source.path().join("labels/train/a.txt"),
        b"0 0.5 0.5 0.5 0.5\n",
    )
    .unwrap();
    let service = labello_storage::ImportService::new(
        datasets.path(),
        labello_storage::ImportConfig {
            enabled: true,
            import_roots: vec![labello_storage::ImportRoot {
                root_id: "releases".to_string(),
                path: source.path().to_path_buf(),
                allowed_owners: vec![UserId::from("admin")],
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let app = router(ApiState::new(datasets.path()).with_import_service(service));
    let browsed_root = import_json_request(
        &app,
        "POST",
        "/import-roots/releases/browse",
        "admin",
        None,
        json!({ "relativePath": "", "offset": 0 }),
    )
    .await;
    assert_eq!(browsed_root.0, StatusCode::OK, "{}", browsed_root.1);
    assert!(
        browsed_root.1["entries"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["kind"] == "directory")
    );
    assert!(
        !browsed_root
            .1
            .to_string()
            .contains(source.path().to_str().unwrap())
    );
    let created = import_json_request(
        &app,
        "POST",
        "/imports",
        "admin",
        Some("server-create"),
        json!({
            "destinationDatasetId": "server-import",
            "destinationName": "Server import",
            "profile": "ultralytics_yolo_detect_v1",
            "source": {
                "transport": "server_directory",
                "importRootId": "releases",
                "relativePath": ""
            },
            "attestations": {
                "groundTruth": true, "exhaustive": true,
                "coverageScope": [], "provenance": "curated release"
            }
        }),
    )
    .await;
    assert_eq!(created.0, StatusCode::OK, "{}", created.1);
    assert_eq!(created.1["lifecycle"], "uploading");
    let import_id = created.1["importId"].as_str().unwrap();
    let browsed_source = import_json_request(
        &app,
        "POST",
        &format!("/imports/{import_id}/source/browse"),
        "admin",
        None,
        json!({ "relativePath": "", "offset": 0, "mode": "descriptors" }),
    )
    .await;
    assert_eq!(browsed_source.0, StatusCode::OK, "{}", browsed_source.1);
    let descriptor_file_id = browsed_source.1["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["relativePath"] == "dataset.yaml")
        .and_then(|entry| entry["fileId"].as_str())
        .unwrap()
        .to_string();
    let inspection = import_json_request(
        &app,
        "POST",
        &format!("/imports/{import_id}/yolo-descriptor/inspect"),
        "admin",
        None,
        json!({ "descriptorFileId": descriptor_file_id }),
    )
    .await;
    assert_eq!(inspection.0, StatusCode::OK, "{}", inspection.1);
    assert_eq!(inspection.1["splits"][0]["name"], "train");
    assert_eq!(inspection.1["splits"][0]["usable"], true);
    let sealed = import_json_request(
        &app,
        "POST",
        &format!("/imports/{import_id}/seal"),
        "admin",
        Some("server-seal"),
        json!({
            "source": {
                "sourceNamespace": "server-release",
                "descriptors": [{
                    "descriptorFileId": descriptor_file_id,
                    "kind": "yolo_dataset",
                    "release": "v1",
                    "split": "train"
                }],
                "selectedSplits": ["train"],
                "selectedCategoryKeys": []
            },
            "attestations": {
                "groundTruth": true, "exhaustive": true,
                "coverageScope": [], "provenance": "curated release"
            }
        }),
    )
    .await;
    assert_eq!(sealed.0, StatusCode::OK, "{}", sealed.1);
    let preflight = import_json_request(
        &app,
        "POST",
        &format!("/imports/{import_id}/preflight"),
        "admin",
        Some("server-preflight"),
        json!({ "restart": false }),
    )
    .await;
    assert_eq!(preflight.0, StatusCode::OK, "{}", preflight.1);
    let draft_page = import_json_request(
        &app,
        "POST",
        &format!("/imports/{import_id}/source/browse"),
        "admin",
        None,
        json!({"mode":"descriptors"}),
    )
    .await;
    assert_eq!(draft_page, browsed_source);
    let committed = import_json_request(
        &app,
        "POST",
        &format!("/imports/{import_id}/commit"),
        "admin",
        Some("server-commit"),
        json!({ "planHash": preflight.1["planHash"] }),
    )
    .await;
    assert_eq!(committed.0, StatusCode::OK, "{}", committed.1);
    let closed = import_json_request(
        &app,
        "POST",
        &format!("/imports/{import_id}/source/browse"),
        "admin",
        None,
        json!({"mode":"descriptors"}),
    )
    .await;
    assert_eq!(closed.0, StatusCode::CONFLICT);
    let dataset = app
        .oneshot(
            Request::builder()
                .uri("/datasets/server-import")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dataset.status(), StatusCode::OK);
}

#[tokio::test]
async fn d03_reselect_folder_at_file_count_cap() {
    let temp = tempfile::tempdir().unwrap();
    let mut config = labello_storage::ImportConfig {
        enabled: true,
        ..Default::default()
    };
    config.limits.browser_source_files = 1;
    let service = labello_storage::ImportService::new(temp.path(), config)
        .await
        .unwrap();
    let app = router(
        ApiState::new(temp.path())
            .with_bootstrap_admins([UserId::from("admin")])
            .with_import_service(service),
    );
    let (status, job) = import_json_request(&app, "POST", "/imports", "admin", Some("create"), json!({
        "destinationDatasetId": "resume", "destinationName": "Resume",
        "profile": "coco_instances_gt_v1", "source": {"transport": "browser_folder"},
        "attestations": {"groundTruth": true, "exhaustive": true, "coverageScope": [], "provenance": "fixture"}
    })).await;
    assert_eq!(status, StatusCode::OK);
    let path = format!(
        "/imports/{}/files/register",
        job["importId"].as_str().unwrap()
    );
    let files = json!({"files": [{"clientFileId": "one", "relativePath": "annotations.json",
        "byteSize": 2, "blake3": blake3::hash(b"{}").to_hex().to_string()}]});
    let (status, first) = import_json_request(
        &app,
        "POST",
        &path,
        "admin",
        Some("register"),
        files.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, resumed) =
        import_json_request(&app, "POST", &path, "admin", Some("reselect"), files).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "reselect must recognize the existing file"
    );
    assert_eq!(resumed["files"], first["files"]);
}

#[tokio::test]
async fn import_registration_racing_cancellation_keeps_the_acknowledged_outcome() {
    let dir = tempfile::tempdir().unwrap();
    let app = restarted_import_router(dir.path()).await;
    let started = import_json_request(
        &app,
        "POST",
        "/jobs/import",
        "admin",
        Some("start"),
        json!({
            "folderName":"Training ground", "source":{"transport":"browser_folder"}
        }),
    )
    .await;
    assert_eq!(started.0, StatusCode::OK, "{}", started.1);
    let id = started.1["id"].as_str().unwrap();
    let detail = format!("/jobs/{id}");
    let hidden = import_json_request(&app, "GET", &detail, "other", None, json!({})).await;
    assert_eq!(hidden.0, StatusCode::NOT_FOUND);
    let draft = format!("/jobs/import/{id}/draft");
    let empty = import_json_request(&app, "GET", &draft, "admin", None, json!({})).await;
    assert_eq!(empty.0, StatusCode::NOT_FOUND);
    let denied = import_json_request(&app, "GET", &draft, "viewer", None, json!({})).await;
    assert_eq!(denied.0, StatusCode::FORBIDDEN);
    let cancel = format!("{detail}/cancel");
    let upload = format!("/jobs/import/{id}/files/register");
    let file = json!({"clientFileId":"f","relativePath":"private-name.txt","byteSize":1,"blake3":blake3::hash(b"x").to_hex().to_string()});
    let (cancelled, registered) = tokio::join!(
        import_json_request(&app, "POST", &cancel, "admin", None, json!({})),
        import_json_request(
            &app,
            "POST",
            &upload,
            "admin",
            Some("race"),
            json!({"files":[file]})
        )
    );
    assert_eq!(cancelled.0, StatusCode::OK, "{}", cancelled.1);
    assert!(matches!(
        registered.0,
        StatusCode::OK | StatusCode::CONFLICT
    ));
    let app = restarted_import_router(dir.path()).await;
    let terminal = import_json_request(&app, "GET", &detail, "admin", None, json!({})).await;
    assert_eq!(terminal.1["outcome"], "cancelled");
    assert!(!terminal.1.to_string().contains("private-name"));
    let closed = import_json_request(&app, "GET", &draft, "admin", None, json!({})).await;
    assert_eq!(closed.0, StatusCode::CONFLICT);
    let retry = import_json_request(&app, "POST", &cancel, "admin", None, json!({})).await;
    assert_eq!(retry.1, terminal.1);
}

#[tokio::test]
async fn import_resume_at_capacity_returns_current_offsets_and_rejects_changed_bytes() {
    let root = tempfile::tempdir().unwrap();
    let open = || async {
        let mut config = labello_storage::ImportConfig {
            enabled: true,
            ..Default::default()
        };
        config.limits.browser_source_files = 1;
        config.limits.browser_source_bytes = 2;
        let service = labello_storage::ImportService::new(root.path(), config)
            .await
            .unwrap();
        service.recover().await.unwrap();
        router(
            ApiState::new(root.path())
                .with_bootstrap_admins([UserId::from("admin")])
                .with_import_service(service),
        )
    };
    let app = open().await;
    let started = import_json_request(
        &app,
        "POST",
        "/jobs/import",
        "admin",
        Some("start"),
        json!({"folderName":"resume","source":{"transport":"browser_folder"}}),
    )
    .await;
    let id = started.1["id"].as_str().unwrap();
    let files = format!("/jobs/import/{id}/files");
    let mut identity = json!({"relativePath":"a.txt","byteSize":2,"blake3":blake3::hash(b"ab").to_hex().to_string(),"clientFileId":"first"});
    let registered = import_json_request(
        &app,
        "POST",
        &format!("{files}/register"),
        "admin",
        Some("register"),
        json!({"files":[identity]}),
    )
    .await;
    assert_eq!(registered.0, StatusCode::OK);
    let file = registered.1["files"][0]["fileId"].as_str().unwrap();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("{files}/{file}/chunks"))
                .header("x-test-user-id", "admin")
                .header("idempotency-key", "chunk")
                .header("upload-length", "1")
                .header("upload-offset", "0")
                .header("digest", blake3::hash(b"a").to_hex().as_str())
                .body(Body::from("a"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response_json(response).await["acceptedOffset"], "1");
    drop(app);
    let app = open().await;
    identity["clientFileId"] = json!("reselected");
    let status = import_json_request(
        &app,
        "POST",
        &format!("{files}/resume"),
        "admin",
        None,
        json!({"files":[identity]}),
    )
    .await;
    assert_eq!(status.0, StatusCode::OK);
    assert_eq!(status.1[0]["fileId"], file);
    assert_eq!(status.1[0]["acceptedBytes"], 1);
    let retried = import_json_request(
        &app,
        "POST",
        &format!("{files}/register"),
        "admin",
        Some("register-again"),
        json!({"files":[identity]}),
    )
    .await;
    assert_eq!(retried.1["files"], status.1);
    identity["blake3"] = json!(blake3::hash(b"ac").to_hex().to_string());
    let changed = import_json_request(
        &app,
        "POST",
        &format!("{files}/resume"),
        "admin",
        None,
        json!({"files":[identity]}),
    )
    .await;
    assert_eq!(changed.0, StatusCode::CONFLICT);
}

#[tokio::test]
async fn parser_diagnostics_expose_only_public_summaries() {
    for (profile, descriptor, kind, contents, code, summary) in [
        (
            "ultralytics_yolo_pose_v1",
            "dataset.yaml",
            "yolo_dataset",
            "path: .\ntrain: images/train\nnames: [person]\nkpt_shape: [1, 3]\nkpt_names:\n  0: [nose]\n",
            "yolo_keypoint_bounds",
            "A YOLO keypoint falls outside the image.",
        ),
        (
            "ultralytics_yolo_detect_v1",
            "dataset.yaml",
            "yolo_dataset",
            "names: [\nunclosed: [",
            "yolo_yaml_invalid",
            "The YOLO descriptor is invalid.",
        ),
        (
            "coco_instances_gt_v1",
            "instances.json",
            "coco_instances",
            "{",
            "coco_json_invalid",
            "The COCO descriptor is invalid.",
        ),
    ] {
        let datasets = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(source.path().join("images/train")).unwrap();
        std::fs::create_dir_all(source.path().join("labels/train")).unwrap();
        std::fs::write(source.path().join(descriptor), contents).unwrap();
        std::fs::write(source.path().join("images/train/a.png"), png_bytes(4, 4)).unwrap();
        std::fs::write(
            source.path().join("labels/train/a.txt"),
            b"0 0.5 0.5 0.5 0.5 1.5 0.3 2\n",
        )
        .unwrap();
        let service = labello_storage::ImportService::new(
            datasets.path(),
            labello_storage::ImportConfig {
                enabled: true,
                import_roots: vec![labello_storage::ImportRoot {
                    root_id: "fixture".into(),
                    path: source.path().into(),
                    allowed_owners: vec!["admin".into()],
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let app = router(ApiState::new(datasets.path()).with_import_service(service));
        let attestations =
            json!({"groundTruth":true,"exhaustive":true,"coverageScope":[],"provenance":"fixture"});
        let (status, job) = import_json_request(&app, "POST", "/imports", "admin", Some("create"), json!({
            "profile":profile, "destinationDatasetId":"synthetic", "destinationName":"Synthetic",
            "source":{"transport":"server_directory","importRootId":"fixture","relativePath":""},
            "attestations":attestations
        })).await;
        assert_eq!(status, StatusCode::OK, "{code} create");
        let id = job["importId"].as_str().unwrap();
        let (status, files) = import_json_request(
            &app,
            "POST",
            &format!("/imports/{id}/source/browse"),
            "admin",
            None,
            json!({"mode":"descriptors","profile":profile}),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{code} browse");
        let file = files["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["relativePath"] == descriptor)
            .unwrap();
        let mut selection = json!({"sourceNamespace":"synthetic","descriptors":[{"descriptorFileId":file["fileId"],
            "kind":kind,"release":"v1","split":"train"}],"selectedSplits":["train"],"selectedCategoryKeys":[]});
        if kind == "coco_instances" {
            let (status, images) = import_json_request(
                &app,
                "POST",
                &format!("/imports/{id}/source/browse"),
                "admin",
                None,
                json!({"mode":"images","relativePath":"images/train"}),
            )
            .await;
            assert_eq!(status, StatusCode::OK);
            selection["descriptors"][0]["imageRootFileId"] = images["entries"][0]["fileId"].clone();
        }
        let (status, _) = import_json_request(
            &app,
            "POST",
            &format!("/imports/{id}/seal"),
            "admin",
            Some("seal"),
            json!({"source":selection,"attestations":attestations}),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{code} seal");
        let (status, dry_run) = import_json_request(
            &app,
            "POST",
            &format!("/jobs/import/{id}/dry-run"),
            "admin",
            None,
            json!({"source":selection,"attestations":attestations,"authority":"final"}),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{code} dry run");
        let (status, page) = import_json_request(
            &app,
            "GET",
            &format!("/imports/{id}/diagnostics?code={code}"),
            "admin",
            None,
            Value::Null,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{code} diagnostics");
        let occurrence = &page["diagnostics"][0];
        assert_eq!(occurrence["code"], code);
        assert!(occurrence["source"].is_null());
        // Keep parser-controlled text out of assertion failure output.
        assert!(
            occurrence["safeSummary"] == summary,
            "{code} occurrence summary"
        );
        let (status, plan) = import_json_request(
            &app,
            "GET",
            &format!("/imports/{id}/plan"),
            "admin",
            None,
            Value::Null,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{code} plan");
        let report = plan["report"]["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["code"] == code)
            .unwrap();
        assert!(report["safeSummary"] == summary, "{code} plan summary");
        let row = dry_run["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .find(|d| d["id"] == code)
            .unwrap();
        assert!(row["consequence"] == summary, "{code} draft summary");
    }
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn server_directory_copy_failure_redacts_the_source_and_releases_the_destination() {
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::PermissionsExt;

    let datasets = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let selected = source.path().join("selected");
    let private_name = "synthetic-private-directory";
    let unreadable = selected.join(private_name);
    std::fs::create_dir_all(&unreadable).unwrap();
    std::fs::write(selected.join("dataset.yaml"), b"names: [person]\n").unwrap();
    std::fs::set_permissions(&unreadable, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read_dir(&unreadable).is_ok() {
        // A privileged test runner bypasses directory permissions. Build a
        // subtree that exceeds the walker's pathname limit, using short paths
        // relative to open directory handles at each step.
        let mut dir = std::fs::File::open(&unreadable).unwrap();
        for _ in 0..18 {
            let path = std::path::PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd()))
                .join("d".repeat(240));
            std::fs::create_dir(&path).unwrap();
            dir = std::fs::File::open(path).unwrap();
        }
    }
    let service = labello_storage::ImportService::new(
        datasets.path(),
        labello_storage::ImportConfig {
            enabled: true,
            import_roots: vec![labello_storage::ImportRoot {
                root_id: "granted".into(),
                path: source.path().into(),
                allowed_owners: vec!["admin".into()],
            }],
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let app = router(ApiState::new(datasets.path()).with_import_service(service));
    let body = json!({
        "destinationDatasetId":"synthetic","destinationName":"Synthetic","profile":"ultralytics_yolo_detect_v1",
        "source":{"transport":"server_directory","importRootId":"granted","relativePath":"selected"},
        "attestations":{"groundTruth":true,"exhaustive":true,"coverageScope":[],"provenance":"fixture"}
    });
    let (status, error) = import_json_request(
        &app,
        "POST",
        "/imports",
        "admin",
        Some("failed-copy"),
        body.clone(),
    )
    .await;
    std::fs::set_permissions(&unreadable, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let wire = error.to_string();
    assert!(
        !wire.contains(private_name),
        "source directory appeared in serialized error"
    );
    assert!(!wire.contains("/proc/self/fd/") && !wire.contains(source.path().to_str().unwrap()));
    assert!(
        error["error"]
            == "unprocessable entity: The server could not read the selected source directory."
    );
    assert!(!datasets.path().join("synthetic").exists());

    std::fs::rename(unreadable, source.path().join("quarantined")).unwrap();
    let (status, job) =
        import_json_request(&app, "POST", "/imports", "admin", Some("retry-copy"), body).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(job["lifecycle"], "uploading");
}
