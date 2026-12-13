use super::*;

async fn legacy_overview_draft() -> (
    tempfile::TempDir,
    DatasetRepository,
    WorkflowSelection,
    Assignment,
) {
    let (tmp, repo, task_id, users) =
        crate::assignment::tests::annotation_repo(1, &["author", "reviewer"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.role_assignments[1]
        .roles
        .insert(DatasetRole::Reviewer);
    repo.save_dataset(&metadata).await.unwrap();
    let mut selection = WorkflowSelection {
        task_id,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    submit_annotation_item(&repo, &users[0], &selection).await;
    selection.kind = AssignmentKind::Review;
    let reviewer = &users[1];
    let legacy = repo
        .claim_workflow_item(reviewer, &selection, &[])
        .await
        .unwrap()
        .unwrap();
    repo.display_workflow_item(reviewer, context(&legacy))
        .await
        .unwrap();
    let edits = labello_domain::WorkflowEdits {
        changes: vec![labello_domain::ReviewCorrectionChange::Add {
            annotation_id: "missing".into(),
            class_id: "person".into(),
            geometry: AnnotationGeometry::BoundingBox(BoundingBox {
                x: 0.1,
                y: 0.1,
                width: 0.5,
                height: 0.5,
            }),
        }],
        reason: None,
    };
    repo.save_workflow_edits(reviewer, context(&legacy), edits, 0)
        .await
        .unwrap();
    (tmp, repo, selection, legacy)
}

#[tokio::test]
async fn legacy_draft_transfers_only_to_its_fenced_workspace_successor() {
    for upgrade in [false, true] {
        let (_tmp, repo, selection, old) = legacy_overview_draft().await;
        if upgrade {
            repo.upgrade_v4().await.unwrap();
            repo.activate_v4().await.unwrap();
        }
        let repo = DatasetRepository::new(repo.root());
        let user = &old.assigned_to;
        let w = Workspace("adopt".into());
        let ItemClaim::Claimed(held) = repo
            .acquire_workspace_item(user, &selection, &w, false, &[])
            .await
            .unwrap()
        else {
            panic!("expected held draft")
        };
        assert_eq!(held.assignment.assignment_id, old.assignment_id);
        assert!(!held.writable);
        let lease = WorkspaceLease {
            workspace: &w,
            generation: held.generation,
        };
        let (id, generation) = repo
            .change_workspace_lease(user, context(&old), &lease, true)
            .await
            .unwrap();
        assert_ne!(id, old.assignment_id);
        assert!(
            repo.change_workspace_lease(user, context(&old), &lease, true)
                .await
                .is_err()
        );
        let events = repo.load_events(&old.image_id).await.unwrap();
        let (opening, prefix) = events.split_last().unwrap();
        let cancelled = labello_domain::rebuild_state(old.image_id.clone(), prefix).unwrap();
        let mut unrelated = opening.clone();
        unrelated.event_id = labello_domain::EventId::generate();
        assert!(cancelled.clone().apply_event(&unrelated).is_err());
        let mut different = opening.clone();
        let EventPayload::Workflow { event } = &mut different.payload else {
            panic!()
        };
        let WorkflowEvent::AssignmentOpened {
            context: altered, ..
        } = event.as_mut()
        else {
            panic!()
        };
        altered.overview_fingerprint = None;
        assert!(cancelled.clone().apply_event(&different).is_err());
        let state = repo.rebuild_image_state(&old.image_id).await.unwrap();
        assert!(!state.workflow_held_review_allowed(&old.assignment_id, user, true));
        assert!(state.workflow_held_review_allowed(&id, user, true));
        let current = acquire(&repo, user, &selection, &w, &[]).await;
        assert_eq!(current.assignment.assignment_id, id);
        assert_eq!(current.generation, generation);
        let review = current.editor.unwrap().review.unwrap();
        assert!(!review.self_review_exception);
        assert_eq!(review.changes.len(), 1);
        let result = repo
            .annotation_command(
                None,
                user,
                context(&current.assignment),
                &WorkspaceLease {
                    workspace: &w,
                    generation,
                },
                &current.revision,
                "submit",
                &AnnotationIntent::SubmitCorrection {
                    changes: review.changes,
                    comment: None,
                },
            )
            .await
            .unwrap();
        assert!(matches!(
            result,
            CommandResult::Reviewed(..) | CommandResult::Advanced(..)
        ));
        let cold = DatasetRepository::new(repo.root());
        let state = cold.rebuild_image_state(&old.image_id).await.unwrap();
        assert_eq!(
            state.task_states[&selection.task_id].status,
            labello_domain::TaskStatus::Submitted
        );
        let metadata = cold.load_dataset().await.unwrap();
        assert_eq!(
            state
                .workflow_pending_reviews(&metadata.tasks[0])
                .unwrap()
                .len(),
            1
        );
        assert!(!state.workflow_held_review_allowed(&id, user, true));
    }
}

#[tokio::test]
async fn legacy_draft_preserves_sealed_upgrade_report_and_read_only_cache() {
    let (_tmp, repo, _, old) = legacy_overview_draft().await;
    let image = &old.image_id;
    // Reconstruct the historical serializer independently at every log boundary.
    let mut hash = blake3::Hasher::new();
    let log = std::fs::read(repo.events_path(image)).unwrap();
    hash.update(blake3::hash(&log).as_bytes());
    let mut state = ImageState::new(image.clone());
    for event in repo.load_events(image).await.unwrap() {
        state.apply_event(&event).unwrap();
        let mut historical = serde_json::to_value(&state).unwrap();
        historical["reviewProjectionVersion"] = 3.into();
        historical
            .as_object_mut()
            .unwrap()
            .remove("overviewDraftContributors");
        let historical: ImageState = serde_json::from_value(historical).unwrap();
        hash.update(blake3::hash(&serde_json::to_vec(&historical).unwrap()).as_bytes());
    }
    hash.update(blake3::hash(image.as_str().as_bytes()).as_bytes());
    let sealed = repo.upgrade_v4().await.unwrap();
    assert_eq!(sealed.replay_digest, hash.finalize().to_hex().as_str());
    let path = repo.state_path(image);
    let mut cache: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    cache["reviewProjectionVersion"] = 4.into();
    assert!(
        cache
            .as_object_mut()
            .unwrap()
            .remove("overviewDraftContributors")
            .is_some()
    );
    let previous = serde_json::to_vec(&cache).unwrap();
    std::fs::write(&path, &previous).unwrap();
    let cold = DatasetRepository::new(repo.root());
    assert_eq!(cold.v4_report().await.unwrap(), sealed);
    assert_eq!(std::fs::read(&path).unwrap(), previous);
    cache["workflowContributors"] = serde_json::json!([]);
    std::fs::write(&path, serde_json::to_vec(&cache).unwrap()).unwrap();
    assert!(cold.v4_report().await.is_err());
    std::fs::write(&path, &previous).unwrap();
    assert_eq!(cold.upgrade_v4().await.unwrap(), sealed);
    cold.activate_v4().await.unwrap();
    assert_eq!(std::fs::read(repo.events_path(image)).unwrap(), log);
    let updated: ImageState = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(updated, cold.rebuild_image_state(image).await.unwrap());
}

#[tokio::test]
async fn legacy_draft_sealed_with_attribution_rehearses_and_activates() {
    let (_tmp, baseline, _, old) = legacy_overview_draft().await;
    let image = &old.image_id;
    // This assignment fixture has no original image bytes. Rehearsal covers
    // detached history without trying to export a synthetic source path.
    let mut index = baseline.load_images_index().await.unwrap();
    index.detached_by_hash = std::mem::take(&mut index.images_by_hash);
    index.image_count = 0;
    baseline.save_images_index(&index).await.unwrap();
    // The short-lived writer kept draft attribution even though it marked the
    // digest as generation 3. Reproduce its serializer independently.
    let mut hash = blake3::Hasher::new();
    let log = std::fs::read(baseline.events_path(image)).unwrap();
    hash.update(blake3::hash(&log).as_bytes());
    let mut state = ImageState::new(image.clone());
    for event in baseline.load_events(image).await.unwrap() {
        state.apply_event(&event).unwrap();
        let mut historical = state.clone();
        historical.review_projection_version = 3;
        historical.correction_batch = None;
        hash.update(blake3::hash(&serde_json::to_vec(&historical).unwrap()).as_bytes());
    }
    hash.update(blake3::hash(image.as_str().as_bytes()).as_bytes());
    let digest = hash.finalize().to_hex().to_string();
    let canonical = baseline.v4_report().await.unwrap();
    assert_ne!(canonical.replay_digest, digest);
    for resume in [false, true] {
        let root = tempfile::tempdir().unwrap();
        for entry in walkdir::WalkDir::new(baseline.root()) {
            let entry = entry.unwrap();
            let dest = root
                .path()
                .join(entry.path().strip_prefix(baseline.root()).unwrap());
            if entry.file_type().is_dir() {
                std::fs::create_dir_all(dest).unwrap();
            } else {
                std::fs::copy(entry.path(), dest).unwrap();
            }
        }
        let candidate = DatasetRepository::new(root.path());
        assert_eq!(candidate.upgrade_v4().await.unwrap(), canonical);
        let path = root
            .path()
            .join(".labello/migrations/schema-v3-to-v4/journal.json");
        let mut journal: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        journal["report"]["replay_digest"] = digest.clone().into();
        let seal = serde_json::to_vec(&journal).unwrap();
        std::fs::write(&path, &seal).unwrap();
        let cold = DatasetRepository::new(root.path());
        assert_eq!(cold.v4_report().await.unwrap().replay_digest, digest);
        baseline.verify_v4_copy(&cold, &[]).await.unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), seal);
        // Even a byte-only change to the authoritative log invalidates the seal.
        std::fs::write(cold.events_path(image), [b" ".as_slice(), &log].concat()).unwrap();
        assert!(cold.activate_v4().await.is_err());
        assert!(cold.upgrade_v4().await.is_err());
        assert!(baseline.verify_v4_copy(&cold, &[]).await.is_err());
        assert_eq!(std::fs::read(&path).unwrap(), seal);
        std::fs::write(cold.events_path(image), &log).unwrap();
        if resume {
            assert_eq!(cold.upgrade_v4().await.unwrap().replay_digest, digest);
        }
        cold.activate_v4().await.unwrap();
        assert_eq!(cold.v4_report().await.unwrap().replay_digest, digest);
        assert_eq!(baseline.v4_report().await.unwrap(), canonical);
    }
}
