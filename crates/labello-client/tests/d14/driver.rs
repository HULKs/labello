use std::any::Any;
use std::fs;

use labello_client::{AuthApi, HttpLabelloApi, OAuthLoginRequest};
use labello_domain::UserAccount;

struct Probe {
    base: String,
    violations: Vec<String>,
}

impl Probe {
    fn record(&mut self, name: &str, value: &dyn Any) {
        let trace = std::env::var("D14_TRACE").unwrap();
        let requests = fs::read_to_string(&trace).unwrap();
        fs::write(trace, "").unwrap();
        let account = value
            .downcast_ref::<UserAccount>()
            .is_some_and(|a| a.user_id.as_str() == "d14");
        eprintln!("{name}: decoded fixture account={account}, requests={requests:?}");
        if name == "github_login_url" {
            assert_eq!(
                value.downcast_ref::<String>().unwrap(),
                &format!("{}/auth/github/login", self.base)
            );
            assert!(requests.is_empty());
        }
        for request in requests.lines() {
            if account && request.split_once(' ').unwrap().1 == "/auth/github/callback" {
                self.violations.push(format!("{name}: {request}"));
            }
        }
    }
}

// Match the callback by its input so a rename still exercises its real implementation.
// The callback arm declares a marker in the same block so duplicate cases fail to compile.
macro_rules! invoke {
    ($p:ident, $api:ident, $name:ident, (& $lt:lifetime self, $arg:ident : OAuthCallbackRequest $(,)?)) => {
        struct CallbackCase;
        let _ = CallbackCase;
        let request = labello_client::OAuthCallbackRequest {
            code: "fixture".into(),
            state: "fixture".into(),
        };
        $p.record(stringify!($name), &$api.$name(request).await.unwrap());
    };
    ($p:ident, $api:ident, github_login_url, $args:tt) => {
        let request = OAuthLoginRequest { return_to: None };
        $p.record(
            "github_login_url",
            &$api.github_login_url(request).await.unwrap(),
        );
    };
    ($p:ident, $api:ident, csrf_token, $args:tt) => {
        $p.record("csrf_token", &$api.csrf_token());
    };
    ($p:ident, $api:ident, $name:ident, $args:tt) => {
        known_no_arg!($name);
        $p.record(stringify!($name), &$api.$name().await.unwrap());
    };
}

macro_rules! known_no_arg {
    (auth_options) => {};
    (local_admin_login) => {};
    (me) => {};
    (logout) => {};
}

// Consume every trait item, including methods with default implementations.
// Rust parses the signatures and bodies. An unhandled item has no matching rule.
macro_rules! methods {
    ($p:ident, $api:ident,) => {};
    ($p:ident, $api:ident, fn $name:ident $(<$lt:lifetime>)? ($($args:tt)*) -> $out:ty ; $($rest:tt)*) => {
        invoke!($p, $api, $name, ($($args)*));
        methods!($p, $api, $($rest)*);
    };
    ($p:ident, $api:ident, fn $name:ident $(<$lt:lifetime>)? ($($args:tt)*) -> $out:ty $body:block $($rest:tt)*) => {
        invoke!($p, $api, $name, ($($args)*));
        methods!($p, $api, $($rest)*);
    };
}

macro_rules! auth_trait {
    (pub trait AuthApi { $($items:tt)* } $($rest:tt)*) => {
        #[tokio::test]
        async fn oauth_callback_belongs_to_navigation() {
            let base = std::env::var("D14_BASE").unwrap();
            let client = HttpLabelloApi::new(&base).unwrap();
            let api: &dyn AuthApi = &client;
            let mut probe = Probe { base, violations: Vec::new() };
            methods!(probe, api, $($items)*);
            assert!(probe.violations.is_empty(), "D14: decoded callback account: {:?}", probe.violations);
        }
    };
    ($other:item $($rest:tt)*) => { auth_trait!($($rest)*); };
}
