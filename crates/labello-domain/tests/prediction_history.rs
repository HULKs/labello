use labello_domain::*;

#[test]
fn replays_historical_prediction_trust_and_original_geometry() {
    for (history, trust) in [
        (
            include_str!("fixtures/browser-reported.jsonl"),
            PredictionTrust::BrowserReported,
        ),
        (
            include_str!("fixtures/server-generated.jsonl"),
            PredictionTrust::ServerGenerated,
        ),
    ] {
        let events: Vec<EventLogEntry> = history
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let mut state = ImageState::new(events[0].image_id.clone());
        for event in events {
            state.apply_event(&event).unwrap();
        }
        let accepted = state.current_annotation(&"accepted".into()).unwrap();
        let AnnotationOrigin::Prelabel { prelabel } = &accepted.origin else {
            panic!("accepted prediction missing")
        };
        assert_eq!(prelabel.provenance.trust, trust);
        assert_eq!(prelabel.predicted_geometry, accepted.geometry);
        assert_eq!(
            prelabel.provenance.execution.is_server(),
            trust == PredictionTrust::ServerGenerated
        );
    }
}
