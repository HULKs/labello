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
    let events: Vec<EventLogEntry> = include_str!("fixtures/mixed-events.jsonl")
        .lines()
        .chain(include_str!("fixtures/pose-v4.jsonl").lines())
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let mut state = ImageState::new("img_1".into());
    for (i, e) in events.iter().enumerate() {
        state.apply_event(e).unwrap();
        assert_eq!(state, rebuild_state("img_1".into(), &events[..=i]).unwrap());
        if e.schema_version == 4 {
            assert!(serde_json::to_vec(e).is_err());
        }
    }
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
    assert!(serde_json::to_vec(&state).is_err());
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
    context.task_fingerprint = "no matching history".into();
    assert!(PoseDraft::from_legacy(&task, &context, &geometry).is_none());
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
    let annotation = AnnotationVersion::native(
        "pose".into(),
        "pose-task".into(),
        "person".into(),
        AnnotationType::Skeleton,
        AnnotationGeometry::Skeleton(draft.geometry(&layout).unwrap()),
        "alice".into(),
        now(),
    );
    let mut event = EventLogEntry::new(
        1,
        "img_1".into(),
        "alice".into(),
        DatasetRole::Annotator,
        now(),
        EventPayload::AnnotationVersionCreated {
            annotation,
            previous_version: None,
            reason: None,
        },
    );
    event.schema_version = 4;
    let mut state = ImageState::new("img_1".into());
    assert!(state.apply_event(&event).is_err());
    for candidate in [revision(&["right", "left"]), layout.clone()] {
        event.pose = Some(PoseFacts::Annotations {
            revisions: BTreeMap::from([("pose".into(), candidate.clone())]),
        });
        assert_eq!(state.apply_event(&event).is_ok(), candidate == layout);
    }
    assert_eq!(
        state.pose_history.unwrap().annotations[&AnnotationId::from("pose")][&1],
        layout
    );
}
