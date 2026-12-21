use super::*;
use crate::assignment::{ClaimedItem, CommandResult, ItemClaim, Workspace, WorkspaceLease};
use labello_contract::annotation_work::*;
use labello_domain::{WorkflowSelection, WorkflowVariant};

async fn navigate(
    f: &Fixture,
    lease: &WorkspaceLease<'_>,
    from: &ClaimedItem,
    op: &str,
    intent: AnnotationIntent,
) -> ClaimedItem {
    let CommandResult::Navigated(_, image, assignment, generation) = f
        .repository
        .annotation_command(
            None,
            &f.annotator,
            context(&from.assignment),
            lease,
            &from.revision,
            op,
            &intent,
        )
        .await
        .unwrap()
    else {
        panic!("expected history")
    };
    assert_eq!(lease.generation, generation);
    f.repository
        .display_workspace_item(
            &f.annotator,
            AssignmentContext {
                assignment_id: &assignment,
                image_id: &image,
                task_id: &f.task_id,
                kind: AssignmentKind::Annotation,
            },
            lease,
        )
        .await
        .unwrap()
}

async fn add_empty_image(f: &Fixture) {
    let repo = &f.repository;
    let mut index = repo.load_images_index().await.unwrap();
    let mut image = index.images_by_hash["hash"].clone();
    image.image_id = "img_2".into();
    image.blake3 = "second".into();
    image.file_name = "two.png".into();
    image.canonical_path = "images/two.png".into();
    image.known_paths = vec![image.canonical_path.clone()];
    index
        .images_by_hash
        .insert(image.blake3.clone(), image.clone());
    index.image_count += 1;
    repo.save_images_index(&index).await.unwrap();
    let mut payload = repo
        .load_events(&f.image_id)
        .await
        .unwrap()
        .remove(0)
        .payload;
    let EventPayload::ImportInitialized {
        annotations,
        migration_target_sets,
        ..
    } = &mut payload
    else {
        panic!("expected import")
    };
    annotations.clear();
    let set = &mut migration_target_sets[0];
    set.targets.clear();
    set.target_set_hash = migration_target_set_hash(
        &MigrationHashContext {
            dataset_id: &set.dataset_id,
            image_id: &image.image_id,
            guide_task_id: &f.guide_task_id,
            target_task_id: &f.task_id,
        },
        &[],
    )
    .unwrap();
    repo.append_payload(
        &image.image_id,
        &Actor {
            user_id: "importer".into(),
            role: DatasetRole::DataAdmin,
        },
        payload,
    )
    .await
    .unwrap();
}

async fn submit_first_and_display_second(f: &Fixture, tab: &Workspace) -> ClaimedItem {
    let repo = &f.repository;
    let user = &f.annotator;
    let selection = WorkflowSelection {
        task_id: f.task_id.clone(),
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Objects,
    };
    let guide = repo
        .claim_workflow_item(user, &selection, &[])
        .await
        .unwrap()
        .unwrap();
    let state = repo
        .display_workflow_item(user, context(&guide))
        .await
        .unwrap();
    repo.save_migration_skeleton(
        user,
        context(&guide),
        None,
        &expectation(&state, &f.task_id, &f.targets[0]),
        skeleton(0.4),
        "resolve",
    )
    .await
    .unwrap();
    let overview = WorkflowSelection {
        variant: WorkflowVariant::Overview,
        ..selection
    };
    let ItemClaim::Claimed(first) = repo
        .acquire_workspace_item(user, &overview, tab, false, &[])
        .await
        .unwrap()
    else {
        panic!("expected Overview")
    };
    let lease = WorkspaceLease {
        workspace: tab,
        generation: first.generation,
    };
    let first = repo
        .display_workspace_item(user, context(&first.assignment), &lease)
        .await
        .unwrap();
    add_empty_image(f).await;
    let CommandResult::Confirmed(_, ItemClaim::Claimed(second)) = repo
        .annotation_command(
            None,
            user,
            context(&first.assignment),
            &lease,
            &first.revision,
            "submit",
            &AnnotationIntent::Confirm { changes: vec![] },
        )
        .await
        .unwrap()
    else {
        panic!("expected next Overview")
    };
    repo.display_workspace_item(user, context(&second.assignment), &lease)
        .await
        .unwrap()
}

#[tokio::test]
async fn imported_overview_history_saves_edits_across_navigation_and_replay() {
    let f = fixture(ReviewWorkflow::Approval, 1).await;
    let repo = &f.repository;
    let user = &f.annotator;
    let tab = Workspace("overview-tab".into());
    let second = submit_first_and_display_second(&f, &tab).await;
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: second.generation,
    };
    let mut item = navigate(&f, &lease, &second, "back", AnnotationIntent::Previous).await;
    assert_eq!(item.assignment.image_id, f.image_id);
    let template = item
        .editor
        .as_ref()
        .unwrap()
        .template
        .as_ref()
        .unwrap()
        .revision
        .clone();
    let id = &f.targets[0].reserved_skeleton_annotation_id;
    let changes = |x| {
        vec![EditorChange::Edit {
            annotation_id: id.to_string(),
            expected_version: 1,
            geometry: EditorGeometry::Pose {
                template_revision: template.clone(),
                slots: vec![EditorSlot::Positioned { x, y: 0.5 }],
            },
        }]
    };
    let stale = item.revision.clone();
    for (op, x) in [("first", 0.5), ("second", 0.6)] {
        let draft = AnnotationDraft::Overview {
            changes: changes(x),
        };
        let expected = serde_json::to_value(&draft).unwrap();
        let intent = AnnotationIntent::SaveDraft { draft };
        for _ in 0..2 {
            assert!(matches!(
                repo.annotation_command(
                    None,
                    user,
                    context(&item.assignment),
                    &lease,
                    &item.revision,
                    op,
                    &intent
                )
                .await
                .unwrap(),
                CommandResult::Committed(_)
            ));
        }
        item = repo
            .display_workspace_item(user, context(&item.assignment), &lease)
            .await
            .unwrap();
        let editor = item.editor.as_ref().unwrap();
        assert!(
            editor
                .capabilities
                .iter()
                .any(|a| matches!(a, AnnotationAction::SaveDraft))
        );
        assert_eq!(serde_json::to_value(&editor.draft).unwrap(), expected);
    }
    let events = repo.load_events(&f.image_id).await.unwrap();
    let saves = events.iter().filter(|entry| {
        matches!(&entry.payload, EventPayload::Workflow { event }
            if matches!(event.as_ref(), labello_domain::WorkflowEvent::EditsSaved { .. }))
    });
    assert_eq!(saves.count(), 2);
    let before = repo.load_image_state(&f.image_id).await.unwrap();
    for (w, revision) in [(&tab, &stale), (&Workspace("other".into()), &item.revision)] {
        assert!(
            repo.annotation_command(
                None,
                user,
                context(&item.assignment),
                &WorkspaceLease {
                    workspace: w,
                    generation: lease.generation
                },
                revision,
                "refused",
                &AnnotationIntent::SaveDraft {
                    draft: AnnotationDraft::Overview { changes: vec![] }
                }
            )
            .await
            .is_err()
        );
    }
    // A removal that cannot be submitted must not replace a valid server
    // draft, even when carried by Skip. The lease must remain usable.
    let remove = || {
        vec![EditorChange::Remove {
            annotation_id: id.to_string(),
            expected_version: 1,
        }]
    };
    for intent in [
        AnnotationIntent::SaveDraft {
            draft: AnnotationDraft::Overview { changes: remove() },
        },
        AnnotationIntent::Skip {
            draft: Some(AnnotationDraft::Overview { changes: remove() }),
        },
        AnnotationIntent::Confirm { changes: remove() },
    ] {
        assert!(
            repo.annotation_command(
                None,
                user,
                context(&item.assignment),
                &lease,
                &item.revision,
                "delete",
                &intent
            )
            .await
            .is_err()
        );
    }
    assert_eq!(repo.rebuild_image_state(&f.image_id).await.unwrap(), before);
    let next = navigate(&f, &lease, &item, "forward", AnnotationIntent::Forward).await;
    assert_eq!(
        next.assignment.assignment_id,
        second.assignment.assignment_id
    );
    assert!(next.editor.as_ref().unwrap().draft.is_none());
    let returned = navigate(&f, &lease, &next, "return", AnnotationIntent::Previous).await;
    assert_eq!(
        serde_json::to_value(&returned.editor.as_ref().unwrap().draft).unwrap(),
        serde_json::to_value(&item.editor.unwrap().draft).unwrap()
    );
    let mut edits = changes(0.6);
    edits.push(EditorChange::Add {
        annotation_id: "discovery".into(),
        class_id: "person".into(),
        geometry: EditorGeometry::Pose {
            template_revision: template.clone(),
            slots: vec![EditorSlot::Positioned { x: 0.2, y: 0.3 }],
        },
    });
    repo.annotation_command(
        None,
        user,
        context(&returned.assignment),
        &lease,
        &returned.revision,
        "resubmit",
        &AnnotationIntent::Confirm { changes: edits },
    )
    .await
    .unwrap();
    let after = repo.rebuild_image_state(&f.image_id).await.unwrap();
    let events = repo.load_events(&f.image_id).await.unwrap();
    for end in 1..=events.len() {
        rebuild_state(f.image_id.clone(), &events[..end]).unwrap();
    }
    assert!(after.migration_companion_box(&"discovery".into()).is_some());
    assert_eq!(after.current_annotation(id).unwrap().version, 2);
    assert_eq!(after.task_states[&f.task_id].status, TaskStatus::Submitted);
    assert_eq!(
        after.migration_confirmations[&f.task_id].state_hash,
        after.current_migration_state_hash(&f.task_id).unwrap()
    );
    assert!(
        after
            .pending_workflow_edits(&f.task_id, &returned.item, &AssignmentKind::Annotation)
            .is_none()
    );
}

#[tokio::test]
async fn immediate_overview_submission_preserves_the_new_confirmation() {
    for (review, expected) in [
        (ReviewWorkflow::Approval, TaskStatus::Submitted),
        (ReviewWorkflow::None, TaskStatus::Completed),
    ] {
        let f = fixture(review, 1).await;
        let repo = &f.repository;
        let tab = Workspace("direct-submit".into());
        let mut next = submit_first_and_display_second(&f, &tab).await;
        let lease = WorkspaceLease {
            workspace: &tab,
            generation: next.generation,
        };
        let linked = &f.targets[0].reserved_skeleton_annotation_id;
        let template = next
            .editor
            .as_ref()
            .unwrap()
            .template
            .as_ref()
            .unwrap()
            .revision
            .clone();
        let geometry = |x| EditorGeometry::Pose {
            template_revision: template.clone(),
            slots: vec![EditorSlot::Positioned { x, y: 0.5 }],
        };
        // Go back and submit before the debounce timer fires each time.
        for (op, changes) in [
            (
                "edit-guide",
                vec![
                    EditorChange::Edit {
                        annotation_id: linked.to_string(),
                        expected_version: 1,
                        geometry: geometry(0.6),
                    },
                    EditorChange::Add {
                        annotation_id: "extra".into(),
                        class_id: "person".into(),
                        geometry: geometry(0.2),
                    },
                ],
            ),
            (
                "edit-extra",
                vec![EditorChange::Edit {
                    annotation_id: "extra".into(),
                    expected_version: 1,
                    geometry: geometry(0.3),
                }],
            ),
            (
                "remove-extra",
                vec![EditorChange::Remove {
                    annotation_id: "extra".into(),
                    expected_version: 2,
                }],
            ),
        ] {
            let item = navigate(
                &f,
                &lease,
                &next,
                &format!("back-{op}"),
                AnnotationIntent::Previous,
            )
            .await;
            assert_eq!(
                item.editor.as_ref().unwrap().guide_pose_ids,
                [linked.to_string()]
            );
            let result = repo
                .annotation_command(
                    None,
                    &f.annotator,
                    context(&item.assignment),
                    &lease,
                    &item.revision,
                    op,
                    &AnnotationIntent::Confirm { changes },
                )
                .await
                .unwrap();
            let after = repo.rebuild_image_state(&f.image_id).await.unwrap();
            assert_eq!(after.task_states[&f.task_id].status, expected, "{op}");
            assert_eq!(
                after.migration_confirmations[&f.task_id].state_hash,
                after.current_migration_state_hash(&f.task_id).unwrap()
            );
            assert_eq!(after.current_annotation(linked).unwrap().version, 2);
            assert_eq!(
                after.current_annotation(&"extra".into()).unwrap().deleted,
                op == "remove-extra"
            );
            next = match result {
                CommandResult::Confirmed(_, ItemClaim::Claimed(second)) => repo
                    .display_workspace_item(&f.annotator, context(&second.assignment), &lease)
                    .await
                    .unwrap(),
                CommandResult::Advanced(_, _, next) => *next,
                _ => panic!("expected forward"),
            };
        }
        let events = repo.load_events(&f.image_id).await.unwrap();
        for end in 1..=events.len() {
            rebuild_state(f.image_id.clone(), &events[..end]).unwrap();
        }
    }
}
