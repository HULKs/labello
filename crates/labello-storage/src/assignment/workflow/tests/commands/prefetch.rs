use super::*;

struct Queue {
    _temp: tempfile::TempDir,
    repo: DatasetRepository,
    selection: WorkflowSelection,
    tab: Workspace,
    worker: UserId,
    author: UserId,
    shown: ClaimedItem,
    reserved: Vec<ClaimedItem>,
}

impl Queue {
    async fn full(kind: AssignmentKind, approval: bool) -> Self {
        let (_temp, repo, task, users) =
            crate::assignment::tests::annotation_repo(8, &["worker", "author"]).await;
        let mut metadata = repo.load_dataset().await.unwrap();
        metadata.preload_queue_size = 5;
        metadata.role_assignments[0]
            .roles
            .insert(DatasetRole::Reviewer);
        let mut peer = metadata.tasks[0].clone();
        peer.task_id = "peer".into();
        peer.review.workflow = ReviewWorkflow::None;
        metadata.tasks.push(peer);
        if !approval {
            metadata.tasks[0].review.workflow = ReviewWorkflow::None;
        }
        repo.save_dataset(&metadata).await.unwrap();
        let selection = WorkflowSelection {
            task_id: task,
            kind,
            variant: WorkflowVariant::Overview,
        };
        let worker = users[0].clone();
        let author = users[1].clone();
        if selection.kind == AssignmentKind::Review {
            for _ in 0..6 {
                submit_annotation_item(
                    &repo,
                    &author,
                    &WorkflowSelection {
                        kind: AssignmentKind::Annotation,
                        ..selection.clone()
                    },
                )
                .await;
            }
        }
        let tab = Workspace("working-tab".into());
        let shown = acquire(&repo, &worker, &selection, &tab, &[]).await;
        let mut excluded = vec![shown.assignment.assignment_id.clone()];
        let mut reserved = Vec::new();
        for _ in 0..5 {
            let ItemClaim::Claimed(item) = repo
                .acquire_workspace_item(&worker, &selection, &tab, true, &excluded)
                .await
                .unwrap()
            else {
                panic!("missing reservation")
            };
            excluded.push(item.assignment.assignment_id.clone());
            reserved.push(*item);
        }
        assert!(matches!(
            repo.acquire_workspace_item(&worker, &selection, &tab, true, &excluded)
                .await
                .unwrap(),
            ItemClaim::ReservationLimit
        ));
        Self {
            _temp,
            repo,
            selection,
            tab,
            worker,
            author,
            shown,
            reserved,
        }
    }

    async fn finish_peer(&self, image: &ImageId) {
        let excluded = self
            .repo
            .load_dataset()
            .await
            .unwrap()
            .images
            .keys()
            .filter(|id| *id != image)
            .map(|id| WorkflowItemRef {
                image_id: id.clone(),
                item: WorkflowItem::Overview,
            })
            .collect::<Vec<_>>();
        let assignment = self
            .repo
            .claim_workflow_item(
                &self.author,
                &WorkflowSelection {
                    task_id: "peer".into(),
                    kind: AssignmentKind::Annotation,
                    variant: WorkflowVariant::Overview,
                },
                &excluded,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&assignment.image_id, image);
        self.repo
            .display_workflow_item(&self.author, context(&assignment))
            .await
            .unwrap();
        self.repo
            .apply_annotation_batch(&self.author, context(&assignment), vec![], true)
            .await
            .unwrap();
    }

    async fn confirm(&self) -> CommandResult {
        let head = &self.reserved[0];
        let intent = if self.selection.kind == AssignmentKind::Review {
            AnnotationIntent::ApproveUnchanged
        } else {
            AnnotationIntent::Confirm { changes: vec![] }
        };
        Box::pin(self.repo.annotation_command_with_next(
            None,
            &self.worker,
            context(&self.shown.assignment),
            &WorkspaceLease {
                workspace: &self.tab,
                generation: self.shown.generation,
            },
            &self.shown.revision,
            "confirm",
            &intent,
            Some(&NextReservation {
                image_id: head.assignment.image_id.to_string(),
                assignment_id: head.assignment.assignment_id.to_string(),
                generation: labello_contract::DecimalU64(head.generation),
            }),
        ))
        .await
        .unwrap()
    }
}

#[tokio::test]
async fn last_overview_jumps_five_reservations_without_losing_them_or_advancing_twice() {
    for kind in [AssignmentKind::Annotation, AssignmentKind::Review] {
        let review = kind == AssignmentKind::Review;
        let q = Queue::full(kind, review).await;
        let last: ImageId = "img_7".into();
        q.finish_peer(&last).await;
        if review {
            submit_annotation_item(
                &q.repo,
                &q.author,
                &WorkflowSelection {
                    kind: AssignmentKind::Annotation,
                    ..q.selection.clone()
                },
            )
            .await;
        }
        let CommandResult::Advanced(receipt, None, next) = q.confirm().await else {
            panic!("expected combined display")
        };
        assert_eq!(next.assignment.image_id, last);
        assert!(next.writable && next.display_focus.as_ref().unwrap().is_live());
        assert!(next.editor.as_ref().unwrap().history.previous);
        let events = q.repo.load_events(&last).await.unwrap();
        match q.confirm().await {
            CommandResult::Confirmed(id, ItemClaim::RetryLater) if !review => {
                assert_eq!(id, receipt)
            }
            CommandResult::Reviewed(id, None) if review => assert_eq!(id, receipt),
            _ => panic!("a retry must only replay the receipt"),
        }
        assert_eq!(q.repo.queue_activity().displaced, 1, "retry counted twice");
        let restarted = DatasetRepository::new(q.repo.root());
        let ItemClaim::Claimed(resume) = restarted
            .acquire_workspace_item(&q.worker, &q.selection, &q.tab, false, &[])
            .await
            .unwrap()
        else {
            panic!("missing displayed item after lost response")
        };
        assert_eq!(
            resume.assignment.assignment_id,
            next.assignment.assignment_id
        );
        assert_eq!(restarted.load_events(&last).await.unwrap(), events);
        let mut held = vec![next.assignment.assignment_id.clone()];
        for item in &q.reserved {
            let state = restarted
                .load_image_state(&item.assignment.image_id)
                .await
                .unwrap();
            assert!(
                !state
                    .workflow_seen
                    .contains_key(&item.assignment.assignment_id)
            );
            assert!(state.assignments.contains(&item.assignment));
            held.push(item.assignment.assignment_id.clone());
        }
        assert!(matches!(
            restarted
                .acquire_workspace_item(&q.worker, &q.selection, &q.tab, true, &held)
                .await
                .unwrap(),
            ItemClaim::ReservationLimit
        ));
    }
}

#[tokio::test]
async fn a_terminal_reservation_uses_its_original_lease_and_keeps_equal_priority_order() {
    for index in [0, 4] {
        let q = Queue::full(AssignmentKind::Annotation, false).await;
        let expected = &q.reserved[index];
        q.finish_peer(&expected.assignment.image_id).await;
        if index == 0 {
            q.finish_peer(&"img_7".into()).await;
        }
        let CommandResult::Advanced(_, _, next) = q.confirm().await else {
            panic!("expected combined display")
        };
        assert_eq!(
            next.assignment.assignment_id,
            expected.assignment.assignment_id
        );
        assert_eq!(next.generation, expected.generation);
        assert_eq!(q.repo.queue_activity().displaced, u32::from(index != 0));
    }
}

#[tokio::test]
async fn downstream_review_and_a_sibling_tab_lease_never_displace_the_head() {
    for approval in [true, false] {
        let q = Queue::full(AssignmentKind::Annotation, approval).await;
        let last = &q.reserved[4];
        q.finish_peer(&last.assignment.image_id).await;
        if !approval {
            q.repo
                .change_workspace_lease(
                    &q.worker,
                    context(&last.assignment),
                    &WorkspaceLease {
                        workspace: &Workspace("sibling".into()),
                        generation: last.generation,
                    },
                    true,
                )
                .await
                .unwrap();
        }
        let CommandResult::Advanced(_, _, next) = q.confirm().await else {
            panic!("expected original reservation")
        };
        assert_eq!(
            next.assignment.assignment_id,
            q.reserved[0].assignment.assignment_id
        );
        assert!(
            !q.repo
                .load_image_state(&last.assignment.image_id)
                .await
                .unwrap()
                .workflow_seen
                .contains_key(&last.assignment.assignment_id)
        );
    }
}

#[tokio::test]
async fn a_terminal_overview_cannot_bypass_review_independence_or_pending_objects() {
    for review in [false, true] {
        let kind = if review {
            AssignmentKind::Review
        } else {
            AssignmentKind::Annotation
        };
        let q = Queue::full(kind, review).await;
        let last = "img_7".into();
        q.finish_peer(&last).await;
        if review {
            submit_annotation_item(
                &q.repo,
                &q.worker,
                &WorkflowSelection {
                    kind: AssignmentKind::Annotation,
                    ..q.selection.clone()
                },
            )
            .await;
        } else {
            seed(
                &q.repo,
                &q.selection.task_id,
                &q.author,
                last.as_str(),
                "pending",
            )
            .await;
        }
        let before = q.repo.load_events(&last).await.unwrap();
        let CommandResult::Advanced(_, _, next) = q.confirm().await else {
            panic!("expected original reservation")
        };
        assert_eq!(
            next.assignment.assignment_id,
            q.reserved[0].assignment.assignment_id
        );
        assert_eq!(q.repo.load_events(&last).await.unwrap(), before);
    }
}

#[tokio::test]
async fn an_expired_terminal_reservation_needs_a_new_lease() {
    let q = Queue::full(AssignmentKind::Annotation, false).await;
    let mut expired = q.reserved[3].assignment.clone();
    q.finish_peer(&expired.image_id).await;
    expired.expires_at = Some(labello_domain::now());
    q.repo
        .append_payload(
            &expired.image_id,
            &Actor {
                user_id: q.worker.clone(),
                role: DatasetRole::Annotator,
            },
            EventPayload::AssignmentUpdated {
                assignment: expired.clone(),
            },
        )
        .await
        .unwrap();
    let CommandResult::Advanced(_, _, next) = q.confirm().await else {
        panic!("expected a new lease")
    };
    assert_eq!(next.assignment.image_id, expired.image_id);
    assert_ne!(next.assignment.assignment_id, expired.assignment_id);
    let state = q.repo.load_image_state(&expired.image_id).await.unwrap();
    assert!(!state.workflow_seen.contains_key(&expired.assignment_id));
    assert!(
        state
            .workflow_seen
            .contains_key(&next.assignment.assignment_id)
    );
}

#[tokio::test]
async fn forward_history_wins_over_a_new_last_overview_and_the_prefetch_hint() {
    for kind in [AssignmentKind::Annotation, AssignmentKind::Review] {
        let review = kind == AssignmentKind::Review;
        let mut q = Queue::full(kind, review).await;
        let forward = &q.reserved[4];
        let lease = WorkspaceLease {
            workspace: &q.tab,
            generation: forward.generation,
        };
        let displayed = q
            .repo
            .display_workspace_item(&q.worker, context(&forward.assignment), &lease)
            .await
            .unwrap();
        let CommandResult::Navigated(_, _, id, _) = q
            .repo
            .annotation_command(
                None,
                &q.worker,
                context(&forward.assignment),
                &lease,
                &displayed.revision,
                "previous",
                &AnnotationIntent::Previous,
            )
            .await
            .unwrap()
        else {
            panic!("expected history")
        };
        assert_eq!(id, q.shown.assignment.assignment_id);
        q.shown = q
            .repo
            .display_workspace_item(&q.worker, context(&q.shown.assignment), &lease)
            .await
            .unwrap();
        assert!(q.shown.editor.as_ref().unwrap().history.forward);
        let last = &q.reserved[3].assignment.image_id;
        q.finish_peer(last).await;
        let before = q.repo.load_events(last).await.unwrap();
        match q.confirm().await {
            CommandResult::Confirmed(_, ItemClaim::Claimed(next)) if !review => assert_eq!(
                next.assignment.assignment_id,
                forward.assignment.assignment_id
            ),
            CommandResult::Advanced(_, None, next) if review => {
                assert_eq!(
                    next.assignment.assignment_id,
                    forward.assignment.assignment_id
                );
                assert!(!next.editor.unwrap().history.forward);
            }
            _ => panic!("a reservation replaced forward history"),
        }
        assert_eq!(q.repo.load_events(last).await.unwrap(), before);
    }
}

#[tokio::test]
async fn two_previous_reviews_advance_through_both_retained_visits_once() {
    let mut q = Queue::full(AssignmentKind::Review, true).await;
    let mut visits = vec![q.shown.assignment.image_id.clone()];
    for _ in 0..2 {
        let CommandResult::Advanced(_, _, next) = q.confirm().await else {
            panic!("expected reserved review")
        };
        q.reserved.remove(0);
        visits.push(next.assignment.image_id.clone());
        q.shown = *next;
    }
    for expected in [1, 0] {
        let CommandResult::Navigated(_, image, assignment, generation) = q
            .repo
            .annotation_command(
                None,
                &q.worker,
                context(&q.shown.assignment),
                &WorkspaceLease {
                    workspace: &q.tab,
                    generation: q.shown.generation,
                },
                &q.shown.revision,
                "back",
                &AnnotationIntent::Previous,
            )
            .await
            .unwrap()
        else {
            panic!("expected previous review")
        };
        assert_eq!(image, visits[expected]);
        q.shown = q
            .repo
            .display_workspace_item(
                &q.worker,
                AssignmentContext {
                    assignment_id: &assignment,
                    task_id: &q.selection.task_id,
                    image_id: &image,
                    kind: AssignmentKind::Review,
                },
                &WorkspaceLease {
                    workspace: &q.tab,
                    generation,
                },
            )
            .await
            .unwrap();
        assert!(q.shown.editor.as_ref().unwrap().history.forward);
    }
    for expected in [1, 2] {
        let CommandResult::Advanced(id, _, next) = q.confirm().await else {
            panic!("expected the next retained review")
        };
        assert_eq!(next.assignment.image_id, visits[expected]);
        assert_eq!(next.editor.as_ref().unwrap().history.forward, expected == 1);
        let before = q.repo.load_events(&visits[expected]).await.unwrap();
        assert!(matches!(
            q.confirm().await,
            CommandResult::Reviewed(retry, _) if retry == id
        ));
        // The retry omits the next editor. Recovery acquires the exact
        // displayed visit, even if its earlier review is already complete.
        let ItemClaim::Claimed(resumed) = q
            .repo
            .acquire_workspace_item(&q.worker, &q.selection, &q.tab, false, &[])
            .await
            .unwrap()
        else {
            panic!("expected the displayed review")
        };
        assert_eq!(
            resumed.assignment.assignment_id,
            next.assignment.assignment_id
        );
        assert_eq!(resumed.generation, next.generation);
        assert_eq!(resumed.revision, next.revision);
        assert!(resumed.writable);
        assert_eq!(q.repo.load_events(&visits[expected]).await.unwrap(), before);
        q.shown = *resumed;
    }
}

#[tokio::test]
async fn a_reservation_with_partial_edits_keeps_its_place() {
    let mut q = Queue::full(AssignmentKind::Annotation, false).await;
    let first = &q.reserved[0];
    q.repo
        .change_workspace_lease(
            &q.worker,
            context(&first.assignment),
            &WorkspaceLease {
                workspace: &q.tab,
                generation: first.generation,
            },
            false,
        )
        .await
        .unwrap();
    let assignment = q
        .repo
        .claim_workflow_item(&q.author, &q.selection, &[])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(assignment.image_id, first.assignment.image_id);
    q.repo
        .display_workflow_item(&q.author, context(&assignment))
        .await
        .unwrap();
    let edits = labello_domain::WorkflowEdits {
        changes: vec![labello_domain::ReviewCorrectionChange::Add {
            annotation_id: "partial".into(),
            class_id: "person".into(),
            geometry: AnnotationGeometry::BoundingBox(BoundingBox {
                x: 0.1,
                y: 0.2,
                width: 0.3,
                height: 0.4,
            }),
        }],
        reason: None,
    };
    q.repo
        .save_workflow_edits(&q.author, context(&assignment), edits, 0)
        .await
        .unwrap();
    q.repo
        .leave_workflow(&q.author, &q.selection)
        .await
        .unwrap();
    let mut held = vec![q.shown.assignment.assignment_id.clone()];
    held.extend(
        q.reserved[1..]
            .iter()
            .map(|item| item.assignment.assignment_id.clone()),
    );
    let ItemClaim::Claimed(replacement) = q
        .repo
        .acquire_workspace_item(&q.worker, &q.selection, &q.tab, true, &held)
        .await
        .unwrap()
    else {
        panic!("missing replacement")
    };
    assert_eq!(replacement.assignment.image_id, assignment.image_id);
    q.reserved[0] = *replacement;
    q.finish_peer(&"img_7".into()).await;
    let CommandResult::Advanced(_, _, next) = q.confirm().await else {
        panic!("expected the draft")
    };
    assert_eq!(next.assignment.image_id, assignment.image_id);
    assert!(
        matches!(next.editor.unwrap().draft, Some(AnnotationDraft::Overview {changes}) if changes.len() == 1)
    );
}

#[tokio::test]
async fn fresh_overview_cannot_spend_the_oldest_first_lease_at_handoff() {
    use std::sync::atomic::Ordering;
    let q = Queue::full(AssignmentKind::Annotation, false).await;
    q.finish_peer(&"img_7".into()).await;
    let oldest: ImageId = "img_6".into();
    q.repo
        .append_payload(
            &oldest,
            &Actor {
                user_id: q.author.clone(),
                role: DatasetRole::Annotator,
            },
            EventPayload::TaskStateChanged {
                task_state: labello_domain::TaskState::new(
                    q.selection.task_id.clone(),
                    labello_domain::now() - std::time::Duration::from_secs(86_400),
                ),
            },
        )
        .await
        .unwrap();
    q.repo.scheduled_claims.store(31, Ordering::Relaxed);
    let CommandResult::Advanced(_, None, displayed) = q.confirm().await else {
        panic!("missing combined display")
    };
    assert_eq!(
        displayed.assignment.assignment_id,
        q.reserved[0].assignment.assignment_id
    );
    assert!(q.repo.aging_turn());
    let exclude = q
        .reserved
        .iter()
        .map(|item| item.assignment.assignment_id.clone())
        .collect::<Vec<_>>();
    let ItemClaim::Claimed(next) = q
        .repo
        .acquire_workspace_item(&q.worker, &q.selection, &q.tab, true, &exclude)
        .await
        .unwrap()
    else {
        panic!("missing replacement reservation")
    };
    assert_eq!(next.assignment.image_id, oldest);
    assert_eq!(q.repo.scheduled_claims.load(Ordering::Relaxed), 32);
}
