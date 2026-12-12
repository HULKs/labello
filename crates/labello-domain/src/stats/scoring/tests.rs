use super::*;
use crate::{
    AnnotationType, BoundingBox, ClassId, DatasetRole, EventPayload, ReviewId, TaskState,
    rebuild_state,
};

fn time() -> Timestamp {
    "2026-01-02T12:00:00Z".parse().unwrap()
}

fn annotation(id: &str) -> AnnotationVersion {
    AnnotationVersion::native(
        AnnotationId::from(id),
        TaskId::from("boxes"),
        ClassId::from("person"),
        AnnotationType::BoundingBox,
        AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.2,
        }),
        UserId::from("author"),
        time(),
    )
}

fn push(events: &mut Vec<EventLogEntry>, timestamp: Timestamp, payload: EventPayload) {
    events.push(EventLogEntry::new(
        events.len() as u64 + 1,
        ImageId::from("image"),
        UserId::from("author"),
        DatasetRole::Annotator,
        timestamp,
        payload,
    ));
}

fn save(events: &mut Vec<EventLogEntry>, annotation: AnnotationVersion, timestamp: Timestamp) {
    let previous_version = (annotation.version > 1).then(|| annotation.version - 1);
    push(
        events,
        timestamp,
        EventPayload::AnnotationVersionCreated {
            annotation,
            previous_version,
            reason: None,
        },
    );
}

fn submit(events: &mut Vec<EventLogEntry>, timestamp: Timestamp) {
    let mut task_state = TaskState::new(TaskId::from("boxes"), timestamp);
    task_state.status = TaskStatus::Submitted;
    task_state.completed_by = Some(UserId::from("author"));
    task_state.completed_at = Some(timestamp);
    push(
        events,
        timestamp,
        EventPayload::TaskStateChanged { task_state },
    );
}

fn confirm(events: &mut Vec<EventLogEntry>, pass: WorkflowVariant, timestamp: Timestamp) {
    use crate::{
        Assignment, AssignmentId, AssignmentKind, AssignmentStatus, WorkflowAnnotation,
        WorkflowAssignmentContext, WorkflowConfirmation, WorkflowObject, WorkflowPreparation,
    };
    let task: TaskId = "boxes".into();
    let id = AssignmentId::generate();
    let mut workflow = |event| {
        push(
            events,
            timestamp,
            EventPayload::Workflow {
                event: Box::new(event),
            },
        )
    };
    let item = match pass {
        WorkflowVariant::Objects => {
            let object = WorkflowObject::Annotation {
                annotation_id: "object".into(),
            };
            workflow(WorkflowEvent::Prepared {
                task_id: task.clone(),
                preparation: WorkflowPreparation {
                    objects: vec![object.clone()],
                    ..Default::default()
                },
            });
            WorkflowItem::Object { object }
        }
        WorkflowVariant::Overview => WorkflowItem::Overview,
    };
    workflow(WorkflowEvent::AssignmentOpened {
        assignment: Assignment {
            assignment_id: id.clone(),
            image_id: "image".into(),
            task_id: task.clone(),
            assigned_to: "author".into(),
            kind: AssignmentKind::Annotation,
            status: AssignmentStatus::Active,
            expires_at: Some(timestamp + chrono::Duration::minutes(30)),
            created_at: timestamp,
            updated_at: timestamp,
        },
        context: WorkflowAssignmentContext {
            item,
            task_fingerprint: "fixture".into(),
            overview_fingerprint: None,
            review_target: None,
            review_exception: false,
            source_assignment_id: None,
        },
    });
    workflow(WorkflowEvent::ItemSeen {
        task_id: task.clone(),
        assignment_id: id.clone(),
    });
    workflow(WorkflowEvent::ItemConfirmed {
        confirmation: WorkflowConfirmation {
            assignment_id: id,
            task_id: task,
            annotation: (pass == WorkflowVariant::Objects).then(|| WorkflowAnnotation {
                annotation_id: "object".into(),
                version: 1,
            }),
            review: None,
            reviewed_targets: vec![],
        },
    });
}

fn review(
    events: &mut Vec<EventLogEntry>,
    id: &str,
    version: u32,
    decision: ReviewDecision,
    timestamp: Timestamp,
) {
    push(
        events,
        timestamp,
        EventPayload::ReviewRecorded {
            review: ReviewRecord {
                review_id: ReviewId::from(id),
                target: ReviewTarget::AnnotationVersion {
                    annotation_id: AnnotationId::from("label"),
                    version,
                },
                reviewer_user_id: UserId::from("reviewer"),
                decision,
                timestamp,
                comment: None,
            },
        },
    );
}

fn scores(events: &[EventLogEntry], focus: &[FocusWindow]) -> BTreeMap<UserId, ContributorStats> {
    let state = rebuild_state(ImageId::from("image"), events).unwrap();
    let mut projection = ScoringProjection::default();
    projection.record_image(&state, events);
    let mut contributors = BTreeMap::new();
    projection.finish(&mut contributors, focus);
    contributors
}

#[test]
fn geometry_weights_and_daily_tiers_have_exact_boundaries() {
    assert_eq!(base_value(&annotation("a").geometry), Some(2000));
    for (count, expected) in [(1, 1000), (2, 1500), (3, 2000), (5, 3000)] {
        let geometry = AnnotationGeometry::Skeleton(crate::SkeletonGeometry {
            keypoints: (0..count)
                .map(|i| crate::KeypointAnnotation {
                    name: format!("p{i}"),
                    point: None,
                    state: crate::KeypointState::Hidden,
                })
                .collect(),
        });
        assert_eq!(base_value(&geometry), Some(expected));
    }
    for (count, expected) in [
        (0, 100),
        (99, 100),
        (100, 110),
        (199, 110),
        (200, 120),
        (499, 140),
        (500, 150),
        (900, 150),
    ] {
        assert_eq!(daily_multiplier(count), expected);
    }
    assert_eq!(displayed_score(10_000), 100);
    assert_eq!(displayed_score(100_000), 316);
    assert_eq!(displayed_score(-10_000), -100);
}

#[test]
fn historical_daily_rewards_are_marginal_deterministic_and_reset() {
    let mut events = Vec::new();
    for index in 0..502 {
        save(
            &mut events,
            annotation(&format!("label-{index:04}")),
            time(),
        );
    }
    submit(&mut events, time());
    submit(&mut events, time());
    let tomorrow = time() + chrono::Duration::days(1);
    save(&mut events, annotation("tomorrow"), tomorrow);
    submit(&mut events, tomorrow);
    let result = scores(&events, &[]);
    let days = &result[&UserId::from("author")].history;
    assert_eq!(days[0].score.labels, 502);
    assert_eq!(
        days[0].score.labeling,
        100 * (2200 + 2420 + 2640 + 2860 + 3080) + 2 * 3300
    );
    assert_eq!(days[1].score.labels, 1);
    assert_eq!(days[1].score.labeling, 2200);
}

#[test]
fn prelabel_provenance_survives_edits_and_focus_expires_at_exact_boundary() {
    let mut events = Vec::new();
    let mut label = annotation("label");
    label.revision_source = RevisionSource::PrelabelSuggestion {
        config_id: crate::PrelabelConfigId::from("model"),
        model_id: "model".into(),
        confidence: 0.9,
    };
    save(&mut events, label.clone(), time());
    label.version = 2;
    label.revision_source = RevisionSource::Human {
        action: HumanRevisionKind::Edited,
    };
    save(&mut events, label, time());
    submit(&mut events, time());
    let focus = FocusWindow {
        rule_version: 1,
        boost_percent: 25,
        starts_at: time(),
        ends_at: time() + chrono::Duration::minutes(20),
        task_id: Some(TaskId::from("boxes")),
        pass: None,
    };
    let end = focus.ends_at;
    save(&mut events, annotation("later"), end);
    submit(&mut events, end);
    let result = scores(&events, &[focus]);
    let day = &result[&UserId::from("author")].history[0].score;
    assert_eq!(day.labels, 2);
    assert_eq!(day.labeling, 2500 + 2200);
}

#[test]
fn legacy_award_bytes_survive_later_edits_and_a_new_selection_rule() {
    let mut events = Vec::new();
    let mut label = annotation("original");
    save(&mut events, label.clone(), time());
    submit(&mut events, time());
    let legacy: FocusWindow = serde_json::from_value(serde_json::json!({
        "startsAt": time(), "endsAt": time() + chrono::Duration::minutes(20), "taskId": "boxes"
    }))
    .unwrap();
    let award = |events: &[_], windows: &[_]| {
        let result = scores(events, windows);
        let day = &result[&UserId::from("author")].history[0].score;
        assert_eq!(day.labeling, 2700);
        serde_json::to_vec(day).unwrap()
    };
    let original = award(&events, std::slice::from_ref(&legacy));
    let tomorrow = time() + chrono::Duration::days(1);
    label.version += 1;
    save(&mut events, label, tomorrow);
    submit(&mut events, tomorrow);
    let new = FocusWindow {
        rule_version: FOCUS_PASS_RULE,
        boost_percent: FOCUS_BOOST_PERCENT,
        starts_at: tomorrow,
        ends_at: tomorrow + chrono::Duration::minutes(20),
        task_id: Some("other".into()),
        pass: Some(WorkflowVariant::Objects),
    };
    assert_eq!(award(&events, &[legacy, new]), original);
}

fn window(pass: Option<WorkflowVariant>) -> FocusWindow {
    FocusWindow {
        starts_at: time(),
        ends_at: time() + chrono::Duration::minutes(20),
        rule_version: if pass.is_some() {
            FOCUS_PASS_RULE
        } else {
            FOCUS_YIELD_RULE
        },
        boost_percent: FOCUS_BOOST_PERCENT,
        task_id: Some("boxes".into()),
        pass,
    }
}

#[test]
fn focus_follows_the_pass_that_first_credited_each_label() {
    use WorkflowVariant::{Objects, Overview};
    let mut events = Vec::new();
    save(&mut events, annotation("object"), time());
    confirm(&mut events, Objects, time());
    let score = |events: &[_], pass| {
        let people = scores(events, &[window(pass)]);
        let day = &people[&UserId::from("author")].history[0].score;
        (day.labels, day.labeling)
    };
    assert_eq!(score(&events, Some(Objects)), (1, 2700));
    assert_eq!(score(&events, Some(Overview)), (1, 2200));
    assert_eq!(score(&events, None), (1, 2700));
    save(&mut events, annotation("new"), time());
    confirm(&mut events, Overview, time());
    submit(&mut events, time());
    assert_eq!(score(&events, Some(Objects)), (2, 2700 + 2200));
    assert_eq!(score(&events, Some(Overview)), (2, 2200 + 2700));
    assert_eq!(score(&events, None), (2, 2700 + 2700));
}

#[test]
fn focused_overview_pays_once_without_recrediting_objects_or_adding_labels() {
    use WorkflowVariant::{Objects, Overview};
    let mut events = Vec::new();
    save(&mut events, annotation("object"), time());
    confirm(&mut events, Objects, time());
    confirm(&mut events, Overview, time());
    let overview = [window(Some(Overview))];
    let user = UserId::from("author");
    let score = |events: &[_], focus: &[_]| scores(events, focus)[&user].history[0].score.clone();
    assert_eq!(score(&events, &overview).labeling, 2200);
    submit(&mut events, time());
    let first = score(&events, &overview);
    assert_eq!((first.labels, first.labeling), (1, 2200 + 250));
    assert_eq!(score(&events, &[window(None)]).labeling, 2700);
    assert_eq!(score(&events, &[window(Some(Objects))]).labeling, 2700);
    let later = time() + chrono::Duration::minutes(1);
    confirm(&mut events, Overview, later);
    submit(&mut events, later);
    assert_eq!(score(&events, &overview), first);
    let mut late = window(Some(Overview));
    late.starts_at = later;
    assert_eq!(score(&events, &[late]).labeling, 2200);
    save(&mut events, annotation("deferred"), later);
    confirm(&mut events, Overview, later);
    submit(&mut events, later);
    let revisited = score(&events, &overview);
    assert_eq!(
        (revisited.labels, revisited.labeling),
        (2, 2200 + 250 + 2200)
    );
    assert_eq!(score(&events, &[window(None)]).labeling, 2700 + 2700);
}

#[test]
fn an_empty_overview_needs_a_matching_receipt_and_submission_in_either_commit_order() {
    let focus = [window(Some(WorkflowVariant::Overview))];
    let mut legacy = Vec::new();
    submit(&mut legacy, time());
    assert!(scores(&legacy, &focus).is_empty());
    let mut events = Vec::new();
    confirm(&mut events, WorkflowVariant::Overview, time());
    submit(&mut events, time());
    assert!(scores(&events, &[window(None)]).is_empty());
    assert!(scores(&events, &[window(Some(WorkflowVariant::Objects))]).is_empty());
    let expected = scores(&events, &focus);
    let day = &expected[&UserId::from("author")].history[0].score;
    assert_eq!((day.labels, day.labeling), (0, 250));
    let mut image = ScoringProjection::default();
    image.record_image(&rebuild_state("image".into(), &events).unwrap(), &events);
    let mut aggregate = ScoringProjection::default();
    aggregate.extend(&image);
    let mut combined = BTreeMap::new();
    aggregate.finish(&mut combined, &focus);
    assert_eq!(combined, expected);
    // Migration emits the task transition before its receipt.
    let transition = events.pop().unwrap();
    let receipt = events.pop().unwrap();
    push(&mut events, time(), transition.payload);
    push(&mut events, time(), receipt.payload);
    assert_eq!(scores(&events, &focus), expected);
}

#[test]
fn rejected_then_corrected_keeps_penalty_and_rewards_corrector_once() {
    let mut events = Vec::new();
    let mut label = annotation("label");
    save(&mut events, label.clone(), time());
    submit(&mut events, time());
    review(&mut events, "reject", 1, ReviewDecision::Rejected, time());
    review(
        &mut events,
        "reject-again",
        1,
        ReviewDecision::Rejected,
        time(),
    );
    label.version = 2;
    label.revision_source = RevisionSource::Human {
        action: HumanRevisionKind::Edited,
    };
    label.author_user_id = UserId::from("corrector");
    if let AnnotationGeometry::BoundingBox(bbox) = &mut label.geometry {
        bbox.width = 0.3;
    }
    save(&mut events, label, time());
    submit(&mut events, time());
    review(&mut events, "approve", 2, ReviewDecision::Approved, time());
    review(
        &mut events,
        "approve-again",
        2,
        ReviewDecision::Approved,
        time(),
    );
    let result = scores(&events, &[]);
    let author = &result[&UserId::from("author")].history[0].score;
    assert_eq!(
        (author.labels, author.labeling, author.deductions),
        (1, 2200, 1000)
    );
    assert_eq!(
        result[&UserId::from("corrector")].history[0]
            .score
            .corrections,
        400
    );
    assert_eq!(
        result[&UserId::from("corrector")].history[0].score.labels,
        0
    );
    assert_eq!(
        result[&UserId::from("reviewer")].history[0].score.reviewing,
        600
    );
}

#[test]
fn historical_reviewer_correction_keeps_immediate_reward() {
    let mut events = Vec::new();
    let mut label = annotation("label");
    save(&mut events, label.clone(), time());
    submit(&mut events, time());
    let reviewer = UserId::from("reviewer");
    let correction_id = crate::CorrectionId::from("correction");
    let assignment_id = crate::AssignmentId::from("review");
    label.version = 2;
    label.author_user_id = reviewer.clone();
    label.revision_source = RevisionSource::ReviewerCorrection {
        correction_id: correction_id.clone(),
    };
    if let AnnotationGeometry::BoundingBox(bbox) = &mut label.geometry {
        bbox.width = 0.3;
    }
    let mut task_state = TaskState::new(label.task_id.clone(), time());
    task_state.status = TaskStatus::Completed;
    task_state.outcome = Some(TaskOutcome::ReviewerCorrected);
    task_state.completed_by = Some(reviewer.clone());
    task_state.completed_at = Some(time());
    push(
        &mut events,
        time(),
        EventPayload::ReviewerCorrectionRecorded {
            correction: crate::ReviewerCorrectionRecord {
                correction_id,
                assignment_id: assignment_id.clone(),
                annotation_id: label.annotation_id.clone(),
                previous_version: 1,
                corrected_version: 2,
                task_id: label.task_id.clone(),
                reviewer_user_id: reviewer.clone(),
                timestamp: time(),
                reason: None,
            },
            review: ReviewRecord {
                review_id: ReviewId::from("rejected"),
                target: ReviewTarget::AnnotationVersion {
                    annotation_id: label.annotation_id.clone(),
                    version: 1,
                },
                reviewer_user_id: reviewer.clone(),
                decision: ReviewDecision::Rejected,
                timestamp: time(),
                comment: None,
            },
            assignments: vec![crate::Assignment {
                assignment_id,
                image_id: ImageId::from("image"),
                task_id: label.task_id.clone(),
                assigned_to: reviewer.clone(),
                kind: crate::AssignmentKind::Review,
                status: crate::AssignmentStatus::Completed,
                expires_at: None,
                created_at: time(),
                updated_at: time(),
            }],
            annotation: Box::new(label),
            task_state,
        },
    );
    let event = events.last_mut().unwrap();
    event.actor_user_id = reviewer.clone();
    event.actor_role = DatasetRole::Reviewer;
    let result = scores(&events, &[]);
    let author = &result[&UserId::from("author")].history[0].score;
    assert_eq!(
        (author.labels, author.labeling, author.deductions),
        (1, 2200, 1000)
    );
    let reviewer = &result[&reviewer].history[0].score;
    assert_eq!((reviewer.reviewing, reviewer.corrections), (600, 400));
}

#[test]
fn withdrawn_rejection_and_task_rejection_do_not_penalize_valid_labels() {
    let mut events = Vec::new();
    save(&mut events, annotation("label"), time());
    submit(&mut events, time());
    review(&mut events, "wrong", 1, ReviewDecision::Rejected, time());
    let mut state = rebuild_state(ImageId::from("image"), &events).unwrap();
    state.superseded_review_ids.insert(ReviewId::from("wrong"));
    let mut projection = ScoringProjection::default();
    projection.record_image(&state, &events);
    let mut result = BTreeMap::new();
    projection.finish(&mut result, &[]);
    assert_eq!(
        result[&UserId::from("author")].history[0].score.deductions,
        0
    );
    if let EventPayload::ReviewRecorded { review } = &mut events.last_mut().unwrap().payload {
        review.target = ReviewTarget::Task {
            task_id: TaskId::from("boxes"),
        };
    }
    let result = scores(&events, &[]);
    assert_eq!(
        result[&UserId::from("author")].history[0].score.deductions,
        0
    );
}

#[test]
fn unsent_deleted_and_imported_geometry_do_not_earn_labels() {
    let mut events = Vec::new();
    save(&mut events, annotation("draft"), time());
    assert!(scores(&events, &[]).is_empty());
    push(
        &mut events,
        time(),
        EventPayload::AnnotationDeleted {
            annotation_id: AnnotationId::from("draft"),
            version: 1,
            reason: None,
        },
    );
    let mut imported = annotation("import");
    imported.revision_source = RevisionSource::Import {
        import_id: crate::ImportId::from("import"),
    };
    save(&mut events, imported, time());
    submit(&mut events, time());
    assert!(scores(&events, &[]).is_empty());
}

#[test]
fn combining_image_projections_preserves_global_daily_tiers_and_focus() {
    let mut direct = ScoringProjection::default();
    let mut combined = ScoringProjection::default();
    for image in (0..110).rev() {
        let mut events = Vec::new();
        let label = annotation("label");
        save(&mut events, label, time());
        submit(&mut events, time());
        if image % 3 == 0 {
            review(&mut events, "review", 1, ReviewDecision::Rejected, time());
        }
        let image_id = ImageId::from(format!("image_{image}"));
        for event in &mut events {
            event.image_id = image_id.clone();
        }
        let state = rebuild_state(image_id, &events).unwrap();
        direct.record_image(&state, &events);
        let mut contribution = ScoringProjection::default();
        contribution.record_image(&state, &events);
        combined.extend(&contribution);
    }
    let focus = [FocusWindow {
        rule_version: 1,
        boost_percent: 25,
        starts_at: time(),
        ends_at: time() + std::time::Duration::from_secs(1200),
        task_id: Some(TaskId::from("boxes")),
        pass: None,
    }];
    let mut expected = BTreeMap::new();
    let mut actual = BTreeMap::new();
    direct.finish(&mut expected, &focus);
    combined.finish(&mut actual, &focus);
    assert_eq!(actual, expected);
}
