use std::collections::{BTreeMap, BTreeSet};

use labello_domain::*;
use serde_json::json;

fn revision(names: &[&str]) -> TemplateRevision {
    TemplateRevision {
        template_id: "body".into(),
        layout: SkeletonSpec {
            keypoints: names
                .iter()
                .map(|name| KeypointSpec {
                    name: (*name).into(),
                    required: false,
                })
                .collect(),
            edges: vec![],
            allow_hidden: true,
            allow_absent: true,
        },
    }
}

fn mixed_events() -> Vec<EventLogEntry> {
    include_str!("fixtures/mixed-events.jsonl")
        .lines()
        .chain(include_str!("fixtures/pose-v4.jsonl").lines())
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[test]
fn structural_changes_account_for_all_slots_and_presentation_is_free() {
    let old = revision(&["ear", "nose", "tail"]);
    let new = revision(&["nose", "ear", "paw"]);
    let mapping = SlotMapping {
        from: old.pin().unwrap(),
        to: new.pin().unwrap(),
        previous: BTreeMap::from([
            ("ear".into(), SlotDestination::Keep("ear".into())),
            ("nose".into(), SlotDestination::Keep("nose".into())),
            ("tail".into(), SlotDestination::Drop),
        ]),
        added: BTreeSet::from(["paw".into()]),
    };
    let mut history = TemplateHistory {
        revisions: vec![old.clone(), new.clone()],
        mappings: vec![mapping.clone()],
        presentation: BTreeMap::new(),
    };
    let previous = history.clone();
    history.presentation.insert(
        "ear".into(),
        SlotPresentation {
            label: "Left ear".into(),
            color: None,
            description: None,
        },
    );
    history.validate_update(&previous).unwrap();
    let json = serde_json::to_string(&history).unwrap();
    assert_eq!(
        serde_json::from_str::<TemplateHistory>(&json).unwrap(),
        history
    );
    history.revisions.remove(0);
    history.mappings.clear();
    assert!(history.validate_update(&previous).is_err());
    let mut invented = mapping.clone();
    invented.added.insert("wing".into());
    assert!(invented.validate(&old, &new).is_err());
    let mut ambiguous = mapping;
    ambiguous
        .previous
        .insert("tail".into(), SlotDestination::Keep("ear".into()));
    assert!(ambiguous.validate(&old, &new).is_err());
}

#[test]
fn mixed_log_reclaims_four_state_overview_on_a_clean_worker() {
    let layout = revision(&["left", "right", "nose", "tail"]);
    let point = NormalizedPoint { x: 0.2, y: 0.4 };
    let draft = PoseDraft {
        pin: layout.pin().unwrap(),
        slots: vec![
            PoseSlot::Positioned(point),
            PoseSlot::Occluded(point),
            PoseSlot::Absent,
            PoseSlot::Unanswered,
        ],
    };
    let events = mixed_events();
    // Pretty-serialized state digests captured before draft name-order normalization.
    let prefix_digests = [
        "2c979b586a6402f9c5ad25e00389d4e462c4ca3aa00ba93ad0e8fb9c3bcc4fdf",
        "0a1a9812bc3fdf86fd876a4f2a1945dcf36f252d1c3935e4b518062947a01c6b",
        "97d1cbd5bf84b5bd94ae3acc15b2653e4b04a4a9107eb4bc4120e72f537d4f90",
        "6002f0674609ec896a96f62eb978e79282ccbcb576604936be18bc6ad07c6d00",
        "a91fdd605a303b9fad190c14667b8909097476cd5f74d8995294a9802aa17102",
        "4b657dfe8fbbaec0a290f80dabf9ba4b760a74554fdc93ed9be667d5a68b0bad",
        "123c721f5337b189bc02b88e605ec48d6d1210f05e8509af98390f80142ca0fd",
    ];
    assert_eq!(events.len(), prefix_digests.len());
    let mut state = ImageState::new("img_1".into());
    for (i, e) in events.iter().enumerate() {
        state.apply_event(e).unwrap();
        assert_eq!(state, rebuild_state("img_1".into(), &events[..=i]).unwrap());
        // The golden digests include the generation of the original derived cache.
        let mut historical_cache = state.clone();
        historical_cache.review_projection_version = 3;
        assert_eq!(
            blake3::hash(&serde_json::to_vec_pretty(&historical_cache).unwrap())
                .to_hex()
                .as_str(),
            prefix_digests[i]
        );
        if e.schema_version == 4 {
            assert_eq!(
                &serde_json::from_slice::<EventLogEntry>(&serde_json::to_vec(e).unwrap()).unwrap(),
                e
            );
        }
    }
    let (reclaim, prefix) = events.split_last().unwrap();
    let before = rebuild_state("img_1".into(), prefix).unwrap();
    let mut unpinned = reclaim.clone();
    unpinned.pose = None;
    let mut checkpoint = before.clone();
    assert!(checkpoint.apply_event(&unpinned).is_err());
    assert_eq!(checkpoint, before);
    let context = &state.workflow_assignments[&AssignmentId::from("b")];
    let pending = state
        .pending_workflow_edits(&"pose".into(), &context.item, &AssignmentKind::Annotation)
        .unwrap();
    let history = state.pose_history.as_ref().unwrap();
    assert_eq!(history.assignments[&AssignmentId::from("b")], layout);
    assert_eq!(
        state.resumed_pose_drafts(&"b".into()).unwrap(),
        Some(std::slice::from_ref(&draft))
    );
    assert_eq!(history.drafts[&pending.sequence], [draft]);
    assert_eq!(
        serde_json::from_slice::<ImageState>(&serde_json::to_vec(&state).unwrap()).unwrap(),
        state
    );
}

#[test]
fn replacement_claim_preserves_four_state_draft_after_template_reorder() {
    let events = mixed_events();
    let (claim, prefix) = events.split_last().unwrap();
    let mut state = rebuild_state("img_1".into(), prefix).unwrap();
    let mut claim = claim.clone();
    let Some(PoseFacts::Assignment { revision: old }) = claim.pose.take() else {
        panic!()
    };
    let mut new = old.clone();
    new.layout.keypoints.swap(0, 1);
    let task: TaskDefinition = serde_json::from_value(json!({
        "taskId":"pose","name":"Pose","annotationType":"skeleton","classIds":["person"],
        "instructions":{"title":"","exampleText":"","exampleImages":[]}, "skeleton":new.layout,
        "review":{"workflow":"none","allowReviewerCorrections":false},"prelabelConfigIds":[],"enabled":true
    })).unwrap();
    let mut metadata = DatasetMetadata::new("ds".into(), "Test", now());
    metadata.schema_version = POSE_SCHEMA_VERSION;
    metadata.tasks.push(task);
    let mapping = SlotMapping {
        from: old.pin().unwrap(),
        to: new.pin().unwrap(),
        previous: old
            .layout
            .keypoints
            .iter()
            .map(|p| (p.name.clone(), SlotDestination::Keep(p.name.clone())))
            .collect(),
        added: BTreeSet::new(),
    };
    let history = TemplateHistory {
        revisions: vec![old.clone(), new],
        mappings: vec![mapping],
        presentation: BTreeMap::new(),
    };
    history.validate().unwrap();
    metadata.pose_templates.insert("pose".into(), history);
    claim.prepare_v4(&state, &metadata).unwrap();
    state.apply_event(&claim).unwrap();
    let draft = &state.resumed_pose_drafts(&"b".into()).unwrap().unwrap()[0];
    assert_eq!(draft.pin, old.pin().unwrap());
    assert!(matches!(
        draft.slots[..],
        [
            PoseSlot::Positioned(_),
            PoseSlot::Occluded(_),
            PoseSlot::Absent,
            PoseSlot::Unanswered
        ]
    ));
}

#[test]
fn matching_layout_digest_cannot_substitute_another_templates_identity() {
    let events = mixed_events();
    let (claim, prefix) = events.split_last().unwrap();
    let mut state = rebuild_state("img_1".into(), prefix).unwrap();
    let mut claim = claim.clone();
    let Some(PoseFacts::Assignment { revision }) = &mut claim.pose else {
        panic!()
    };
    let original = revision.pin().unwrap();
    revision.template_id = "unrelated".into();
    assert_eq!(original.revision, revision.pin().unwrap().revision);
    assert!(state.apply_event(&claim).is_err());
    assert_eq!(state.current_sequence, prefix.len() as u64);
}

#[test]
fn duplicate_and_unknown_draft_names_fail_writing_and_replay() {
    let events = mixed_events();
    let state = rebuild_state("img_1".into(), &events[..4]).unwrap();
    for name in ["left", "unknown"] {
        let mut saved = events[4].clone();
        let EventPayload::Workflow { event } = &mut saved.payload else {
            panic!()
        };
        let WorkflowEvent::EditsSaved { edits, .. } = event.as_mut() else {
            panic!()
        };
        let ReviewCorrectionChange::Add {
            geometry: AnnotationGeometry::Skeleton(pose),
            ..
        } = &mut edits.changes[0]
        else {
            panic!()
        };
        pose.keypoints[1].name = name.into();
        assert!(state.clone().apply_event(&saved).is_err());
        saved.pose = None;
        assert!(saved.bind_pose_command_drafts(&state).is_err());
    }
}

#[test]
fn legacy_baseline_needs_assignment_evidence_and_preserves_ambiguity() {
    let task: TaskDefinition = serde_json::from_value(json!({
        "taskId":"pose","name":"Pose","annotationType":"skeleton","classIds":["person"],
        "instructions":{"title":"","exampleText":"","exampleImages":[]}, "skeleton":revision(&["ear","nose"]).layout,
        "review":{"workflow":"none","allowReviewerCorrections":false},"prelabelConfigIds":[],"enabled":true
    })).unwrap();
    let mut context: WorkflowAssignmentContext = serde_json::from_value(json!({"item":{"kind":"overview"},"taskFingerprint":workflow_task_fingerprint(&task),"reviewException":false})).unwrap();
    let geometry = SkeletonGeometry {
        keypoints: vec![KeypointAnnotation {
            name: "ear".into(),
            state: KeypointState::Absent,
            point: None,
        }],
    };
    let draft = PoseDraft::from_legacy(&task, &context, &geometry).unwrap();
    assert_eq!(draft.slots, [PoseSlot::Unanswered, PoseSlot::Unanswered]);
    assert_eq!(
        TemplateRevision::legacy(&task, &context)
            .unwrap()
            .pin()
            .unwrap(),
        draft.pin
    );
    let mut invalid_geometry = geometry.clone();
    invalid_geometry
        .keypoints
        .push(geometry.keypoints[0].clone());
    assert!(PoseDraft::from_legacy(&task, &context, &invalid_geometry).is_none());
    invalid_geometry.keypoints[1].name = "unknown".into();
    assert!(PoseDraft::from_legacy(&task, &context, &invalid_geometry).is_none());
    context.task_fingerprint = "no matching history".into();
    assert!(PoseDraft::from_legacy(&task, &context, &geometry).is_none());
}

fn pose_opening() -> EventLogEntry {
    serde_json::from_str(
        include_str!("fixtures/pose-v4.jsonl")
            .lines()
            .next()
            .unwrap(),
    )
    .unwrap()
}

#[test]
fn final_version_needs_its_exact_pose_layout() {
    let layout = revision(&["left", "right"]);
    let draft = PoseDraft {
        pin: layout.pin().unwrap(),
        slots: vec![
            PoseSlot::Absent,
            PoseSlot::Positioned(NormalizedPoint { x: 0.4, y: 0.8 }),
        ],
    };
    let mut opening = pose_opening();
    let annotation = AnnotationVersion::native(
        "pose".into(),
        "pose".into(),
        "person".into(),
        AnnotationType::Skeleton,
        AnnotationGeometry::Skeleton(draft.geometry(&layout).unwrap()),
        "alice".into(),
        opening.timestamp,
    );
    let mut event = EventLogEntry::new(
        2,
        "img_1".into(),
        "alice".into(),
        DatasetRole::Annotator,
        opening.timestamp,
        EventPayload::AnnotationVersionCreated {
            annotation,
            previous_version: None,
            reason: None,
        },
    );
    event.schema_version = 4;
    let mut state = ImageState::new("img_1".into());
    opening.event_sequence = 1;
    opening.pose = Some(PoseFacts::Assignment {
        revision: layout.clone(),
    });
    state.apply_event(&opening).unwrap();
    assert!(state.apply_event(&event).is_err());
    let mut unrelated = layout.clone();
    unrelated.template_id = "unrelated".into();
    for candidate in [revision(&["right", "left"]), unrelated, layout.clone()] {
        event.pose = Some(PoseFacts::Annotations {
            assignment_id: Some("a".into()),
            revisions: BTreeMap::from([("pose".into(), candidate.clone())]),
        });
        if candidate == layout {
            let mut malformed = event.clone();
            let EventPayload::AnnotationVersionCreated { annotation, .. } = &mut malformed.payload
            else {
                unreachable!()
            };
            let AnnotationGeometry::Skeleton(geometry) = &mut annotation.geometry else {
                unreachable!()
            };
            geometry.keypoints.reverse();
            assert!(state.apply_event(&malformed).is_err());
        }
        assert_eq!(state.apply_event(&event).is_ok(), candidate == layout);
    }
    // Two workflows can have identical layouts. A worker cannot use their lease
    // to move an existing ID between them.
    let mut other = ImageState::new(opening.image_id.clone());
    other.apply_event(&opening).unwrap();
    let mut prior = event.clone();
    prior.actor_role = DatasetRole::DataAdmin;
    let Some(PoseFacts::Annotations { assignment_id, .. }) = &mut prior.pose else {
        panic!()
    };
    *assignment_id = None;
    let EventPayload::AnnotationVersionCreated { annotation, .. } = &mut prior.payload else {
        panic!()
    };
    annotation.task_id = "other-workflow".into();
    other.apply_event(&prior).unwrap();
    let mut attempted = event.clone();
    attempted.event_sequence = 3;
    let EventPayload::AnnotationVersionCreated {
        annotation,
        previous_version,
        ..
    } = &mut attempted.payload
    else {
        panic!()
    };
    annotation.version = 2;
    *previous_version = Some(1);
    assert!(other.apply_event(&attempted).is_err());
    assert_eq!(other.current_sequence, 2);
    assert_eq!(
        state.pose_history.unwrap().annotations[&AnnotationId::from("pose")][&1],
        layout
    );
}

#[test]
fn replacement_lease_owns_pose_annotations_at_the_expiry_boundary() {
    let mut opening = pose_opening();
    opening.event_sequence = 1;
    let old = revision(&["nose"]);
    opening.pose = Some(PoseFacts::Assignment {
        revision: old.clone(),
    });
    let mut state = ImageState::new(opening.image_id.clone());
    state.apply_event(&opening).unwrap();

    let EventPayload::Workflow { event } = &mut opening.payload else {
        unreachable!()
    };
    let WorkflowEvent::AssignmentOpened { assignment, .. } = event.as_mut() else {
        unreachable!()
    };
    let expiry = assignment.expires_at.unwrap();
    assignment.assignment_id = "b".into();
    assignment.created_at = expiry;
    assignment.updated_at = expiry;
    assignment.expires_at = Some(expiry + chrono::Duration::minutes(30));
    let mut new = old.clone();
    new.layout.keypoints[0].required = true;
    opening.pose = Some(PoseFacts::Assignment {
        revision: new.clone(),
    });
    opening.event_id = "replacement".into();
    opening.event_sequence = 2;
    opening.timestamp = expiry;
    state.apply_event(&opening).unwrap();

    let draft = PoseDraft {
        pin: new.pin().unwrap(),
        slots: vec![PoseSlot::Positioned(NormalizedPoint { x: 0.4, y: 0.8 })],
    };
    let annotation = AnnotationVersion::native(
        "pose".into(),
        "pose".into(),
        "person".into(),
        AnnotationType::Skeleton,
        AnnotationGeometry::Skeleton(draft.geometry(&new).unwrap()),
        "alice".into(),
        expiry,
    );
    let mut event = EventLogEntry::new(
        3,
        opening.image_id,
        "alice".into(),
        DatasetRole::Annotator,
        expiry,
        EventPayload::AnnotationVersionCreated {
            annotation,
            previous_version: None,
            reason: None,
        },
    );
    event.schema_version = POSE_SCHEMA_VERSION;
    for (assignment, revision, accepted) in
        [("a", &old, false), ("b", &old, false), ("b", &new, true)]
    {
        event.pose = Some(PoseFacts::Annotations {
            assignment_id: Some(assignment.into()),
            revisions: BTreeMap::from([("pose".into(), revision.clone())]),
        });
        assert_eq!(state.apply_event(&event).is_ok(), accepted);
    }
}

#[test]
fn dropped_slot_cannot_return_under_its_historical_pin() {
    let original = revision(&["left", "right", "nose", "tail"]);
    let trimmed = revision(&["left", "right", "nose"]);
    let retained: BTreeMap<_, _> = trimmed
        .layout
        .keypoints
        .iter()
        .map(|slot| (slot.name.clone(), SlotDestination::Keep(slot.name.clone())))
        .collect();
    let mut previous = retained.clone();
    previous.insert("tail".into(), SlotDestination::Drop);
    let drop_tail = SlotMapping {
        from: original.pin().unwrap(),
        to: trimmed.pin().unwrap(),
        previous,
        added: BTreeSet::new(),
    };
    let history = TemplateHistory {
        revisions: vec![original.clone(), trimmed.clone()],
        mappings: vec![drop_tail],
        presentation: BTreeMap::new(),
    };
    history.validate().unwrap();
    let mut events = mixed_events();
    let mut reclaim = events.pop().unwrap();
    let mut state = rebuild_state("img_1".into(), &events).unwrap();
    for slot in ["tail", "new-tail"] {
        let next = revision(&["left", "right", "nose", slot]);
        let mut candidate = history.clone();
        candidate.revisions.push(next.clone());
        candidate.mappings.push(SlotMapping {
            from: trimmed.pin().unwrap(),
            to: next.pin().unwrap(),
            previous: retained.clone(),
            added: BTreeSet::from([slot.into()]),
        });
        if slot == "tail" {
            assert!(candidate.validate_update(&history).is_err());
        } else {
            candidate.validate_update(&history).unwrap();
            reclaim.pose = Some(PoseFacts::Assignment { revision: next });
            assert!(state.apply_event(&reclaim).is_err());
        }
    }
}
