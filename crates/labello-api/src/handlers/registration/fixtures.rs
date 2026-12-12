//! Isolated test services for request injection and external dependencies.
use super::*;

pub(crate) fn authenticated_app(state: ApiState) -> Router {
    production_service(state.clone()).layer(axum::middleware::from_fn(move |req, next| {
        crate::tests::inject_session(state.clone(), req, next)
    }))
}

pub(crate) fn nested(prefix: &str, app: Router) -> Router {
    Router::new().nest(prefix, app)
}

pub(crate) async fn serve_github(listener: tokio::net::TcpListener) {
    use serde_json::json;
    let mock_github = axum::Router::new()
        .route(
            "/token",
            axum::routing::post(|| async { axum::Json(json!({ "access_token": "github-token" })) }),
        )
        .route(
            "/user",
            axum::routing::get(|| async {
                axum::Json(json!({ "id": 42, "login": "octocat", "name": "Octo Cat" }))
            }),
        );
    axum::serve(listener, mock_github).await.unwrap();
}

pub(crate) fn diagnostic_app() -> Router {
    use crate::error::ApiError;
    use axum::{response::IntoResponse, routing::get};
    axum::Router::new()
        .route(
            "/legacy-quota",
            get(|| async {
                ApiError::ResourceLimit(Box::new(ApiError::Internal("private-sentinel".into())))
            }),
        )
        .route(
            "/quota",
            get(|| async {
                ApiError::ResourceLimit(Box::new(ApiError::Conflict("capacity unavailable".into())))
            }),
        )
        .route(
            "/owner",
            get(|| async {
                ApiError::HiddenDenial(Box::new(ApiError::NotFound("import job".into())))
            }),
        )
        .route(
            "/dependency",
            get(|| async {
                // URL-bearing builder errors exercise redaction without network access.
                let error = reqwest::Client::new()
                    .get("http://[private-sentinel")
                    .build()
                    .unwrap_err();
                ApiError::Http(error)
            }),
        )
        .route(
            "/known-review-conflict",
            get(|| async {
                ApiError::Storage(labello_storage::StorageError::AssignmentConflict(
                    "previous review submission changed".into(),
                ))
            }),
        )
        .route(
            "/unknown-review-conflict",
            get(|| async {
                ApiError::Storage(labello_storage::StorageError::AssignmentConflict(
                    "private-conflict-sentinel".into(),
                ))
            }),
        )
        .route(
            "/unavailable",
            get(|| async { StatusCode::SERVICE_UNAVAILABLE.into_response() }),
        )
        .route(
            "/rate",
            get(|| async { StatusCode::TOO_MANY_REQUESTS.into_response() }),
        )
        .layer(axum::middleware::from_fn(
            async |mut req: axum::extract::Request, next: axum::middleware::Next| {
                let id = crate::logging::normalize_request_id(&mut req);
                let span = crate::logging::request_span(&req);
                async move {
                    let started = std::time::Instant::now();
                    let mut response = next.run(req).await;
                    response.headers_mut().insert("x-request-id", id);
                    crate::logging::record_response(&response, started, false);
                    response
                }
                .instrument(span)
                .await
            },
        ))
}

pub(crate) fn multipart_app() -> Router {
    use axum::extract::Multipart;
    use ingest::multipart_error;
    async fn read(mut multipart: Multipart) -> ApiResult<()> {
        while let Some(field) = multipart.next_field().await.map_err(multipart_error)? {
            field.bytes().await.map_err(multipart_error)?;
        }
        Ok(())
    }
    Router::new()
        .route("/", post(read))
        .layer(DefaultBodyLimit::max(16))
}

#[tokio::test]
async fn guard_blocks_an_inner_layer_that_answers_every_request() {
    use tower::ServiceExt;
    let inner = Router::new()
        .route("/health", get(health))
        .route("/unlisted", get(health))
        .fallback(|| async { StatusCode::NOT_FOUND })
        .layer(axum::middleware::from_fn(
            async |_: axum::extract::Request, _: axum::middleware::Next| {
                (StatusCode::CREATED, "inner response")
            },
        ));
    let app = guard_operations(inner, None);
    for (method, path, status, code) in [
        ("GET", "/missing", 404, "notFound"),
        ("GET", "/unlisted", 404, "notFound"),
        ("DELETE", "/health", 405, "methodNotAllowed"),
        ("GET", "/health", 201, ""),
    ] {
        let request = axum::http::Request::builder()
            .method(method)
            .uri(path)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), status);
        let id = response.headers()["x-request-id"]
            .to_str()
            .unwrap()
            .to_owned();
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        if code.is_empty() {
            assert_eq!(body, "inner response");
        } else {
            let envelope: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(envelope["code"], code);
            assert_eq!(envelope["requestId"], id);
        }
    }
}
