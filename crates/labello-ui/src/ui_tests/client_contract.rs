// These negative API contracts concern callable client code, including commands
// the current UI never emits. The navigation and history journeys are controls.
#[test]
#[ignore = "D14: OAuth callback is a browser navigation"]
fn d14_client_has_no_account_returning_oauth_callback() {
    let implementation = include_str!("../../../labello-client/src/http/auth.rs");
    let legacy_method = implementation
        .split("fn github_callback")
        .nth(1)
        .and_then(|method| method.split('{').next());
    assert!(!legacy_method.is_some_and(|signature| signature.contains("UserAccount")));
}

#[test]
#[ignore = "D14: retire the missing-object write command and dispatch"]
fn d14_client_has_no_retired_missing_object_write() {
    let commands = include_str!("../live_protocol.rs");
    let dispatch = include_str!("../live_workflow.rs");
    let command_present = commands.contains("Option<Box<labello_domain::MissingObjectRejection>>");
    let dispatch_present = dispatch.contains("api.reject_missing_objects(");
    assert!(
        !command_present && !dispatch_present,
        "retired payload present={command_present}, dispatcher present={dispatch_present}"
    );
}
