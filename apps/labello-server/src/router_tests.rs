use super::*;
use reqwest::{Client, Method, header};
use serde_json::json;

#[tokio::test]
async fn routing_failures_survive_server_configuration() {
    let client = Client::new();
    let origin = "http://localhost:8081";
    // All combinations of the server's optional services, auth modes and CORS.
    // build_state also configures the export service on Linux.
    for mask in 0..64 {
        let [
            allowed_origin,
            local_admin,
            oauth,
            import,
            prelabel,
            secure_cookie,
        ] = std::array::from_fn(|bit| mask & (1 << bit) != 0);
        let dir = tempfile::tempdir().unwrap();
        let config = ServerConfig {
            datasets_root: dir.path().display().to_string(),
            browser_origins: vec![
                if allowed_origin {
                    origin
                } else {
                    "http://localhost:8082"
                }
                .into(),
            ],
            session_cookie_secure: secure_cookie,
            development_auth: DevelopmentAuthConfig {
                local_admin_login: local_admin,
            },
            github_oauth: oauth.then(|| GithubOAuthFileConfig {
                client_id: String::new(),
                client_secret: String::new(),
                redirect_uri: "http://localhost/auth/github/callback".into(),
            }),
            import: import.then(|| ImportFileConfig {
                enabled: true,
                server_roots: vec![],
                retain_raw_source: false,
                failed_retention_hours: 24,
                successful_metadata_retention_days: 30,
                limits: Default::default(),
            }),
            prelabel: prelabel.then(|| prelabel::PrelabelFileConfig {
                models_root: dir.path().into(),
                timeout_seconds: 120,
                limits: Default::default(),
                workers: Default::default(),
                runtime: Default::default(),
            }),
            ..Default::default()
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let state = build_state(config, addr).await.unwrap();
        let (stop, stopped) = tokio::sync::oneshot::channel();
        let server = tokio::spawn(labello_api::serve(listener, state, async {
            stopped.await.unwrap()
        }));
        for (method, path, preflight, expected_status) in [
            (Method::GET, "/missing", None, 404),
            (
                Method::POST,
                "/datasets/sample/exports/missing/nested",
                None,
                404,
            ),
            (
                Method::OPTIONS,
                "/imports/missing/nested",
                Some("POST"),
                404,
            ),
            (Method::DELETE, "/imports", None, 405),
            (Method::OPTIONS, "/auth/options", Some("POST"), 405),
            (Method::OPTIONS, "/auth/options", Some("get"), 405),
            (Method::OPTIONS, "/health", None, 405),
        ] {
            let (code, message) = if expected_status == 404 {
                ("notFound", "Resource not found")
            } else {
                ("methodNotAllowed", "Method not allowed")
            };
            let mut request = client
                .request(method, format!("http://{addr}{path}"))
                .header(header::ORIGIN, origin)
                .header(header::COOKIE, "labello_session=expired");
            if let Some(method) = preflight {
                request = request.header(header::ACCESS_CONTROL_REQUEST_METHOD, method);
            }
            let response = request.send().await.unwrap();
            assert_eq!(
                response.status(),
                expected_status,
                "{path} configuration {mask}"
            );
            if expected_status == 405 {
                assert!(response.headers().contains_key(header::ALLOW));
            }
            let id = response.headers()["x-request-id"]
                .to_str()
                .unwrap()
                .to_owned();
            assert!(!id.is_empty());
            assert_eq!(
                response.json::<serde_json::Value>().await.unwrap(),
                json!({"code": code, "message":message, "fieldErrors":[], "requestId":id})
            );
        }
        stop.send(()).unwrap();
        server.await.unwrap().unwrap();
    }
}
