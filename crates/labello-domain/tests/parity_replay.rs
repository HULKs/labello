use labello_domain::{EventLogEntry, ImageId, rebuild_state};
use serde_json::Value;

#[test]
fn mixed_version_events_round_trip_and_replay_at_each_boundary() {
    let expected_states = [
        include_str!("fixtures/state-1.json"),
        include_str!("fixtures/state-2.json"),
    ];
    let mut history = Vec::new();
    let lines = include_str!("fixtures/mixed-events.jsonl").lines();
    assert_eq!(lines.clone().count(), expected_states.len());
    for (line, expected_state) in lines.zip(expected_states) {
        let event: EventLogEntry = serde_json::from_str(line).unwrap();
        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            serde_json::from_str::<Value>(line).unwrap()
        );
        history.push(event);
        let state = rebuild_state(ImageId::from("img_1"), &history).unwrap();
        // The fixtures preserve the historical serializer's field order and float spelling.
        assert_eq!(
            blake3::hash(serde_json::to_string_pretty(&state).unwrap().as_bytes()),
            blake3::hash(expected_state.trim_end().as_bytes()),
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&serde_json::to_vec(&state).unwrap()).unwrap(),
            serde_json::from_str::<Value>(expected_state).unwrap()
        );
    }
}
