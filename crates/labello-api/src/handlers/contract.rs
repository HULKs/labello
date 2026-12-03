use aide::transform::TransformOperation;
use axum::{
    Json,
    body::Body,
    extract::{MatchedPath, NestedPath, Request},
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use labello_contract::{ErrorCode, ErrorEnvelope, FieldError};
use serde_json::{Value, json};
use std::{collections::HashSet, sync::LazyLock};

pub(super) const LOGOUT_BODY_LIMIT: usize = 4096;

pub(super) fn exact_json<T: serde::Serialize>(value: T) -> crate::error::ApiResult<Json<T>> {
    if !super::statistics::safe(&serde_json::to_value(&value)?) {
        return Err(crate::error::ApiError::Internal(
            "response exceeds exact wire range".into(),
        ));
    }
    Ok(Json(value))
}

fn header_schema() -> Value {
    json!({"required":true,"schema":{"type":"string"}})
}

fn cookie_scheme(name: &str) -> aide::openapi::SecurityScheme {
    aide::openapi::SecurityScheme::ApiKey {
        location: aide::openapi::ApiKeyLocation::Cookie,
        name: name.to_owned(),
        description: None,
        extensions: Default::default(),
    }
}

pub(super) fn shared_contract(
    api: aide::transform::TransformOpenApi<'_>,
) -> aide::transform::TransformOpenApi<'_> {
    api.security_scheme("session", cookie_scheme(crate::session::SESSION_COOKIE))
        .security_scheme(
            "oauthFlow",
            cookie_scheme(crate::session::OAUTH_FLOW_COOKIE),
        )
        .default_response_with::<Json<ErrorEnvelope>, _>(|mut response| {
            response.inner().headers.insert(
                "x-request-id".into(),
                serde_json::from_value(header_schema()).unwrap(),
            );
            response.description("Safe public error with the request ID from the response header")
        })
}

pub(super) fn callback(mut op: TransformOperation<'_>) -> TransformOperation<'_> {
    op.inner_mut().responses = Some(
        serde_json::from_value(json!({
            "303":{"description":"Browser navigation to the approved return destination",
            "headers":{"Location":header_schema(),"Set-Cookie":header_schema()}}
        }))
        .unwrap(),
    );
    op.inner_mut()
        .extensions
        .insert("x-browser-navigation".into(), true.into());
    op.id("githubCallback")
        .security_requirement("oauthFlow")
        .response::<400, Json<ErrorEnvelope>>()
        .response::<401, Json<ErrorEnvelope>>()
}

pub(super) fn work_command(op: TransformOperation<'_>) -> TransformOperation<'_> {
    csrf_header(op)
        .security_requirement("session")
        .response::<409, Json<ErrorEnvelope>>()
}

pub(super) fn import_idempotency(op: TransformOperation<'_>) -> TransformOperation<'_> {
    let mut op = work_command(op);
    op.inner_mut().parameters.push(serde_json::from_value(json!({"name":"idempotency-key","in":"header","required":true,"schema":{"type":"string","minLength":1,"maxLength":200}})).expect("import idempotency header"));
    op
}

pub(super) fn import_chunk(op: TransformOperation<'_>) -> TransformOperation<'_> {
    let mut op = import_idempotency(op).id("uploadImportChunk");
    op.inner_mut().request_body=Some(serde_json::from_value(json!({"required":true,"content":{"application/octet-stream":{"schema":{"type":"string","format":"binary"}}}})).expect("chunk body"));
    for name in ["upload-offset", "upload-length", "digest"] {
        op.inner_mut().parameters.push(
            serde_json::from_value(
                json!({"name":name,"in":"header","required":true,"schema":{"type":"string"}}),
            )
            .expect("chunk header"),
        );
    }
    op.response::<413, Json<ErrorEnvelope>>()
}

pub(super) fn upload_images(op: TransformOperation<'_>) -> TransformOperation<'_> {
    let mut op = csrf_header(op).security_requirement("session");
    op.inner_mut().request_body = Some(
        serde_json::from_value(json!({
            "required": true,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["files"],
                        "properties": {
                            "files": {"type": "array", "items": {"type": "string", "format": "binary"}}
                        }
                    }
                }
            }
        }))
        .expect("upload files body"),
    );
    op
}

pub(super) fn csrf_header(mut op: TransformOperation<'_>) -> TransformOperation<'_> {
    op.inner_mut().parameters.push(
        serde_json::from_value(json!({
            "name":"x-csrf-token","in":"header","description":"Required with a session cookie",
            "schema":{"type":"string"}
        }))
        .unwrap(),
    );
    op
}

pub(super) fn logout(op: TransformOperation<'_>) -> TransformOperation<'_> {
    let mut op = csrf_header(op);
    op.inner_mut().request_body = None;
    op.inner_mut().responses = Some(
        serde_json::from_value(json!({
            "204":{"description":"Session cleared","headers":{"Set-Cookie":header_schema()}}
        }))
        .unwrap(),
    );
    op.id("logout")
        .description("Ends the cookie session. A body is unnecessary and limited to 4096 bytes.")
        .response::<401, Json<ErrorEnvelope>>()
        .response::<413, Json<ErrorEnvelope>>()
}

fn no_store() -> Value {
    json!({"required":true,"schema":{"type":"string","const":"no-store"}})
}

pub(super) fn session(op: TransformOperation<'_>) -> TransformOperation<'_> {
    op.id("currentSession")
        .description(
            "The signed-in account and its CSRF token. No cookie answers `unauthenticated`; \
             a cookie for an ended session answers `sessionExpired`.",
        )
        .security_requirement("session")
        .response_with::<200, Json<labello_contract::session::SessionInfo>, _>(|mut response| {
            response.inner().headers.insert(
                "Cache-Control".into(),
                serde_json::from_value(no_store()).unwrap(),
            );
            response.description("Current session")
        })
        .response::<401, Json<ErrorEnvelope>>()
}

pub(super) fn local_admin_login(op: TransformOperation<'_>) -> TransformOperation<'_> {
    op.id("localAdminLogin")
        .description(
            "Development sign-in as the configured local administrator. Requires an allowed \
             Origin; answers 404 when the server does not offer it.",
        )
        .response_with::<200, Json<labello_contract::session::SessionInfo>, _>(|mut response| {
            let headers = &mut response.inner().headers;
            headers.insert(
                "Cache-Control".into(),
                serde_json::from_value(no_store()).unwrap(),
            );
            headers.insert(
                "Set-Cookie".into(),
                serde_json::from_value(header_schema()).unwrap(),
            );
            response.description("New session")
        })
        .response::<401, Json<ErrorEnvelope>>()
        .response::<404, Json<ErrorEnvelope>>()
}

pub(super) fn tutorial_image(mut op: TransformOperation<'_>) -> TransformOperation<'_> {
    let binary = json!({"schema":{"type":"string","format":"binary"}});
    op.inner_mut().responses = Some(serde_json::from_value(json!({
        "200":{"description":"Configured tutorial image","content":{"image/png":binary,"image/jpeg":binary,"image/webp":binary},
        "headers":{"Cache-Control":{"required":true,"schema":{"type":"string","const":"private, no-store"}},"X-Content-Type-Options":{"required":true,"schema":{"type":"string","const":"nosniff"}}}}
    })).unwrap());
    op.id("tutorialImage")
        .security_requirement("session")
        .response::<401, Json<ErrorEnvelope>>()
        .response::<400, Json<ErrorEnvelope>>()
        .response::<404, Json<ErrorEnvelope>>()
}

pub(super) fn snapshot_download<'a>(
    mut op: TransformOperation<'a>,
    id: &str,
    media: &str,
) -> TransformOperation<'a> {
    let mut headers = json!({"Cache-Control":header_schema(),"Content-Disposition":header_schema(),"Content-Type":header_schema()});
    if id != "snapshotArchive" {
        headers["Content-Length"] = header_schema();
    }
    op.inner_mut().responses=Some(serde_json::from_value(json!({"200":{"description":"Private snapshot attachment","headers":headers,"content":{(media):{"schema":{"type":"string","format":"binary"}}}}})).expect("snapshot download contract"));
    op.id(id)
        .security_requirement("session")
        .response::<401, Json<ErrorEnvelope>>()
        .response::<404, Json<ErrorEnvelope>>()
}

fn archive(mut op: TransformOperation<'_>, head: bool) -> TransformOperation<'_> {
    let mut headers = json!({});
    for name in [
        "ETag",
        "Content-Length",
        "Content-Disposition",
        "Cache-Control",
        "X-Content-Type-Options",
        "Content-Type",
    ] {
        headers[name] = header_schema();
    }
    let mut ok = json!({"description":"Verified export archive","headers":headers});
    if !head {
        ok["content"] = json!({"application/zip":{"schema":{"type":"string","format":"binary"}}});
    }
    op.inner_mut().parameters.push(
        serde_json::from_value(json!({
            "name":"If-None-Match","in":"header","schema":{"type":"string"}
        }))
        .unwrap(),
    );
    op.inner_mut().responses = Some(
        serde_json::from_value(json!({
            "200":ok,"304":{"description":"Archive matches the supplied validator",
            "headers":{"ETag":header_schema(),"Cache-Control":header_schema()}}
        }))
        .unwrap(),
    );
    op.security_requirement("session")
        .response::<400, Json<ErrorEnvelope>>()
        .response::<401, Json<ErrorEnvelope>>()
        .response::<404, Json<ErrorEnvelope>>()
        .response::<409, Json<ErrorEnvelope>>()
        .response_with::<413, Json<ErrorEnvelope>, _>(|r| {
            r.description(
                "Stored export archive exceeds the configured size limit (archiveTooLarge)",
            )
        })
}
pub(super) fn download(op: TransformOperation<'_>) -> TransformOperation<'_> {
    archive(op, false).id("downloadExport")
}
pub(super) fn download_head(op: TransformOperation<'_>) -> TransformOperation<'_> {
    archive(op, true).id("headExport")
}

static LEGACY: LazyLock<HashSet<(&str, &str)>> = LazyLock::new(|| {
    include_str!("../../legacy-operations.txt")
        .lines()
        .map(|line| line.split_once(' ').unwrap())
        .collect()
});

pub(super) fn is_legacy(method: &str, path: &str) -> bool {
    LEGACY.contains(&(method, path))
}

pub(super) fn template(request: &Request) -> Option<&str> {
    let path = request
        .extensions()
        .get::<MatchedPath>()
        .map(|p| p.as_str());
    let prefix = request
        .extensions()
        .get::<NestedPath>()
        .map_or("", NestedPath::as_str);
    path.and_then(|p| p.strip_prefix(prefix))
}

pub(super) fn registered_methods(path: &str) -> Option<&'static HashSet<String>> {
    static OPERATIONS: LazyLock<std::collections::HashMap<String, HashSet<String>>> =
        LazyLock::new(|| {
            let mut methods_by_path: std::collections::HashMap<_, HashSet<_>> =
                super::openapi_document()
                    .paths
                    .expect("documented routes")
                    .paths
                    .into_iter()
                    .map(|(path, item)| {
                        let methods = item
                            .as_item()
                            .expect("inline route")
                            .iter()
                            .map(|(method, _)| method.to_ascii_uppercase())
                            .collect();
                        (path, methods)
                    })
                    .collect();
            for &(method, path) in LEGACY.iter() {
                methods_by_path
                    .entry(path.to_owned())
                    .or_default()
                    .insert(method.to_owned());
            }
            methods_by_path
        });
    if path.contains("{*") {
        OPERATIONS.get(&path.replace("{*", "{"))
    } else {
        OPERATIONS.get(path)
    }
}

pub(super) fn render_error(mut response: Response, method: Method, request_id: String) -> Response {
    let status = response.status();
    if !(status.is_client_error() || status.is_server_error()) {
        return response;
    }
    let code = response
        .extensions()
        .get::<ErrorCode>()
        .copied()
        .unwrap_or(match status {
            StatusCode::UNAUTHORIZED => ErrorCode::Unauthenticated,
            StatusCode::FORBIDDEN => ErrorCode::Forbidden,
            StatusCode::NOT_FOUND => ErrorCode::NotFound,
            StatusCode::METHOD_NOT_ALLOWED => ErrorCode::MethodNotAllowed,
            StatusCode::CONFLICT => ErrorCode::Conflict,
            StatusCode::PAYLOAD_TOO_LARGE => ErrorCode::PayloadTooLarge,
            StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE => ErrorCode::Busy,
            s if s.is_client_error() => ErrorCode::Validation,
            _ => ErrorCode::InternalError,
        });
    let message = match code {
        ErrorCode::Unauthenticated => "Login required",
        ErrorCode::SessionExpired => "Session expired",
        ErrorCode::CsrfFailure => "Request verification failed",
        ErrorCode::Forbidden => "Access denied",
        ErrorCode::Validation => "Invalid request",
        ErrorCode::StaleInspectionSequence => "Image changed. Refresh and reconfirm the return.",
        ErrorCode::StaleInspectionCursor => "Inspection changed. Restart from the first page.",
        ErrorCode::Conflict => "Request conflicts with current state",
        ErrorCode::NotFound => "Resource not found",
        ErrorCode::MethodNotAllowed => "Method not allowed",
        ErrorCode::PayloadTooLarge => "Request body too large",
        ErrorCode::ArchiveTooLarge => "Stored export archive exceeds the configured size limit",
        ErrorCode::Busy => "Try again later",
        ErrorCode::UnsupportedFocusRule => "This server does not support a stored focus rule",
        ErrorCode::InternalError => "Internal server error",
    };
    let mut field_errors = response
        .extensions_mut()
        .remove::<Vec<FieldError>>()
        .unwrap_or_default();
    if code == ErrorCode::PayloadTooLarge {
        field_errors.push(FieldError {
            path: "body".into(),
            code: "tooLarge".into(),
            params: Default::default(),
        });
    } else if code == ErrorCode::Validation && field_errors.is_empty() {
        field_errors.push(FieldError {
            path: "request".into(),
            code: "invalid".into(),
            params: Default::default(),
        });
    }
    let json = Json(ErrorEnvelope {
        code,
        message: message.into(),
        field_errors,
        request_id,
    })
    .into_response();
    response.headers_mut().remove(header::CONTENT_LENGTH);
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        json.headers()[header::CONTENT_TYPE].clone(),
    );
    *response.body_mut() = if method == Method::HEAD {
        Body::empty()
    } else {
        json.into_body()
    };
    response
}

pub(super) fn events(mut op: TransformOperation<'_>) -> TransformOperation<'_> {
    op.inner_mut().responses = Some(serde_json::from_value(json!({
        "200": {"description":"Server-sent events. Each data field contains SessionEvent JSON. Reconnect starts with resync.", "content":{"text/event-stream":{"schema":{"type":"string"},"x-event-data":{"$ref":"#/components/schemas/SessionEvent"}}}}
    })).expect("valid event stream contract"));
    op.id("sessionEvents")
        .security_requirement("session")
        .response::<401, Json<ErrorEnvelope>>()
}
