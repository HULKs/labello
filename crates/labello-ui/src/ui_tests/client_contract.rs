use super::*;

#[test]
#[ignore = "D14: retire the missing-object write command and dispatch"]
fn d14_client_has_no_retired_missing_object_write() {
    let api = Rc::new(SpyApi::new());
    let mut harness = loaded_review_harness(api.clone());
    let app = harness.state_mut();
    app.request_review(labello_domain::ReviewDecision::Approved);
    let mut command = app.runtime.commands.pop_back().expect("queued review");
    let UiCommand::Review {
        review,
        missing_objects,
        ..
    } = &mut command
    else {
        panic!("expected review command");
    };
    review.decision = labello_domain::ReviewDecision::Rejected;
    *missing_objects = Some(Box::new(labello_domain::MissingObjectRejection {
        review: review.clone(),
        round: labello_domain::ReviewRound {
            event_id: "submission".into(),
            event_sequence: 1,
            submitted_by: "annotator".into(),
        },
        locations: vec![labello_domain::MissingObjectLocation {
            marker_id: 1,
            class_id: "person".into(),
            position: NormalizedPoint { x: 0.5, y: 0.5 },
        }],
    }));
    let ordinary_reviews = api.counts().record_review;
    app.start_workflow_command(api.clone(), command);
    assert_eq!(api.counts().record_review, ordinary_reviews);
    assert_eq!(
        api.counts().reject_missing_objects,
        0,
        "retired write dispatched"
    );
}
