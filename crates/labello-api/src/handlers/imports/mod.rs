use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

use axum::{
    Json,
    body::Bytes,
    extract::{Path as AxumPath, Query, State},
    http::HeaderMap,
};
use labello_client as client;
use labello_domain::{ImportId, UserId};
use labello_storage as storage;
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use crate::{
    ApiState,
    auth::actor_from_headers,
    error::{ApiError, ApiResult},
};

const IDEMPOTENCY_HEADER: &str = "idempotency-key";
pub(super) const MAX_JSON_BODY: usize = 1024 * 1024;
pub(super) const MAX_REGISTRATION_BODY: usize = 8 * 1024 * 1024;

include!("routes.rs");
include!("policy.rs");
include!("adapters.rs");
include!("control.rs");
include!("draft.rs");
include!("tests.rs");
