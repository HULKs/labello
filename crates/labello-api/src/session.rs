use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use labello_domain::{Timestamp, UserAccount, UserId, WorkflowVariant, now};
use serde::{Deserialize, Serialize};

use crate::error::{ApiError, ApiResult};

pub const SESSION_COOKIE: &str = "labello_session";
pub const OAUTH_FLOW_COOKIE: &str = "labello_oauth_flow";
const SESSION_LIFETIME_DAYS: i64 = 30;
const OAUTH_STATE_LIFETIME_MINUTES: i64 = 10;

#[derive(Clone)]
pub(crate) struct ServerStore {
    pub(crate) logout: tokio::sync::watch::Sender<()>,
    path: Arc<PathBuf>,
    data: Arc<Mutex<StoreData>>,
    load_error: Arc<Option<String>>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct StoreData {
    users: BTreeMap<UserId, UserAccount>,
    sessions: BTreeMap<String, SessionRecord>,
    oauth_flows: BTreeMap<String, OAuthFlowRecord>,
}

#[derive(Clone, Default)]
pub(crate) struct QueueDwell {
    task: String,
    pass: WorkflowVariant,
    confirmed: u8,
    // Only a receipt for this tab's last displayed assignment can open a boundary.
    displayed: Option<String>,
    pub(crate) focus: Option<labello_storage::assignment::DisplayFocus>,
    boundary: bool,
    offers: Vec<QueueOffer>,
    expires: Option<std::time::Instant>,
}

#[derive(Clone)]
struct QueueOffer {
    id: String,
    since: u8,
}

impl QueueDwell {
    fn renew(&mut self) {
        self.expires = Some(
            std::time::Instant::now()
                + labello_storage::assignment::DEFAULT_ASSIGNMENT_LEASE_DURATION,
        );
    }

    pub(crate) fn renew_display(&mut self, task: &str, assignment: &str) {
        if self.task == task && self.displayed.as_deref() == Some(assignment) {
            self.renew();
        }
    }

    pub(crate) fn release(&mut self, task: &str, assignment: Option<&str>) {
        if self.task == task && assignment.is_none_or(|id| self.displayed.as_deref() == Some(id)) {
            *self = Self::default();
        }
    }

    pub(crate) fn display(&mut self, task: &str, pass: WorkflowVariant, assignment: &str) {
        if self.task != task || self.pass != pass {
            self.confirmed = 0;
            self.offers.clear();
            self.task = task.into();
            self.pass = pass;
        }
        self.displayed = Some(assignment.into());
        self.renew();
        self.boundary = false;
    }

    pub(crate) fn confirm(&mut self, task: &str, assignment: &str) {
        if self.task == task && self.displayed.as_deref() == Some(assignment) {
            self.displayed = None;
            // Past one full maximum dwell, a late Stay cannot affect readiness.
            self.offers.retain_mut(|offer| {
                offer.since += 1;
                offer.since < labello_domain::WorkflowQueueConfig::MAX_SWITCH_DWELL
            });
            self.focus = None;
            self.renew();
            self.confirmed = self.confirmed.saturating_add(1);
            self.boundary = true;
        }
    }

    // A combined save and display still earns one opportunity to consider
    // switching. The asynchronous ranking must not detach the new display.
    pub(crate) fn advance(
        &mut self,
        task: &str,
        pass: WorkflowVariant,
        previous: &str,
        next: &str,
    ) {
        self.confirm(task, previous);
        let boundary = self.boundary && self.task == task && self.pass == pass;
        self.display(task, pass, next);
        self.boundary = boundary;
    }

    pub(crate) fn matches_pass(&self, pass: WorkflowVariant) -> bool {
        self.pass == pass
    }

    pub(crate) fn offered(&mut self) -> String {
        if let Some(offer) = self.offers.last().filter(|offer| offer.since == 0) {
            return offer.id.clone();
        }
        let id = uuid::Uuid::new_v4().simple().to_string();
        self.offers.push(QueueOffer {
            id: id.clone(),
            since: 0,
        });
        id
    }

    pub(crate) fn take_offer(&mut self, task: &str) -> bool {
        if self.task == task && self.offers.last().is_some_and(|offer| offer.since == 0) {
            self.offers.pop();
            return true;
        }
        false
    }

    pub(crate) fn stay(&mut self, task: &str, pass: WorkflowVariant, id: &str) -> bool {
        if self.task != task || self.pass != pass {
            return false;
        }
        let Some(index) = self.offers.iter().position(|offer| offer.id == id) else {
            return false;
        };
        // Apply the dismissal at the original boundary even if later confirmations
        // or a newer offer overtook it. Replaying a retired offer has no effect.
        self.confirmed = self.offers[index].since;
        self.boundary &= self.confirmed != 0;
        self.offers.drain(..=index);
        true
    }

    pub(crate) fn consider(&self, task: &str, pass: WorkflowVariant, dwell: u8) -> bool {
        self.task == task && self.pass == pass && self.boundary && self.confirmed >= dwell
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionRecord {
    #[serde(skip)]
    queues: BTreeMap<(String, bool, String), QueueDwell>,
    user_id: UserId,
    expires_at: Timestamp,
    #[serde(default)]
    csrf_token: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OAuthFlowRecord {
    cookie_hash: String,
    return_to: String,
    expires_at: Timestamp,
}

pub(crate) struct OAuthFlow {
    pub state: String,
    pub cookie_token: String,
}

pub(crate) struct SessionTokens {
    pub cookie: String,
    pub csrf: String,
}

pub(crate) struct SessionBinding(String);

impl SessionBinding {
    pub(crate) fn new(token: &str) -> Self {
        Self(token_hash(token))
    }
}

pub(crate) struct AuthenticatedSession {
    pub account: UserAccount,
    pub csrf_token: String,
}

impl ServerStore {
    pub(crate) fn new(datasets_root: &Path) -> Self {
        let path = datasets_root.join(".labello-server").join("auth.json");
        let loaded = if path.exists() {
            fs::read(&path)
                .map_err(|error| error.to_string())
                .and_then(|bytes| serde_json::from_slice(&bytes).map_err(|error| error.to_string()))
        } else {
            Ok(StoreData::default())
        };
        let (mut data, mut load_error) = match loaded {
            Ok(data) => (data, None),
            Err(error) => {
                tracing::error!(
                    event = "auth.store.load_failed",
                    error_kind = "invalid_or_unreadable",
                    "could not load authentication store"
                );
                (StoreData::default(), Some(error))
            }
        };
        let mut migrated = false;
        for session in data.sessions.values_mut() {
            if session.csrf_token.is_empty() {
                session.csrf_token = random_token();
                migrated = true;
            }
        }
        if migrated && let Err(error) = save_store(&path, &data) {
            tracing::error!(
                event = "auth.store.migration_failed",
                error_kind = "persistence",
                "could not migrate authentication store"
            );
            load_error = Some(error.to_string());
        }
        Self {
            logout: tokio::sync::watch::channel(()).0,
            path: Arc::new(path),
            data: Arc::new(Mutex::new(data)),
            load_error: Arc::new(load_error),
        }
    }

    pub(crate) fn probe(&self) -> ApiResult<()> {
        self.ensure_loaded()?;
        let cached_is_empty = {
            let data = self.lock();
            data.users.is_empty() && data.sessions.is_empty() && data.oauth_flows.is_empty()
        };
        match fs::read(self.path.as_ref()) {
            Ok(bytes) => serde_json::from_slice::<StoreData>(&bytes)
                .map(|_| ())
                .map_err(|_| auth_probe_error()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && cached_is_empty => Ok(()),
            Err(_) => Err(auth_probe_error()),
        }
    }

    pub(crate) fn upsert_user(&self, mut account: UserAccount) -> ApiResult<UserAccount> {
        self.ensure_loaded()?;
        let mut data = self.lock();
        if let Some(existing) = data.users.get(&account.user_id) {
            account.created_at = existing.created_at;
        }
        account.updated_at = now();
        data.users.insert(account.user_id.clone(), account.clone());
        self.save(&data)?;
        Ok(account)
    }

    pub(crate) fn users(&self) -> ApiResult<Vec<UserAccount>> {
        self.ensure_loaded()?;
        Ok(self.lock().users.values().cloned().collect())
    }

    pub(crate) fn user(&self, user_id: &UserId) -> ApiResult<Option<UserAccount>> {
        self.ensure_loaded()?;
        Ok(self.lock().users.get(user_id).cloned())
    }

    pub(crate) fn create_session(&self, user_id: UserId) -> ApiResult<SessionTokens> {
        self.ensure_loaded()?;
        let cookie = random_token();
        let csrf = random_token();
        let mut data = self.lock();
        prune(&mut data);
        data.sessions.insert(
            token_hash(&cookie),
            SessionRecord {
                queues: Default::default(),
                user_id,
                expires_at: now() + chrono::Duration::days(SESSION_LIFETIME_DAYS),
                csrf_token: csrf.clone(),
            },
        );
        self.save(&data)?;
        Ok(SessionTokens { cookie, csrf })
    }

    pub(crate) fn with_queue<T>(
        &self,
        token: &str,
        dataset: &str,
        review: bool,
        workspace: &str,
        action: impl FnOnce(&mut QueueDwell) -> T,
    ) -> ApiResult<T> {
        let mut store = self.lock();
        let record = store
            .sessions
            .get_mut(&token_hash(token))
            .ok_or(ApiError::SessionExpired)?;
        let now = std::time::Instant::now();
        record.queues.retain(|_, queue| {
            queue.expires.is_some_and(|end| end > now)
                && queue.focus.as_ref().is_none_or(|lease| lease.is_live())
        });
        let key = (dataset.into(), review, workspace.into());
        let mut queue = record.queues.remove(&key).unwrap_or_default();
        let result = action(&mut queue);
        if queue.expires.is_some() {
            const MAX_SESSION_FOCUSES: usize = 256;
            if record.queues.len() >= MAX_SESSION_FOCUSES
                && let Some(oldest) = record
                    .queues
                    .iter()
                    .min_by_key(|(_, q)| q.expires)
                    .map(|(k, _)| k.clone())
            {
                record.queues.remove(&oldest);
            }
            record.queues.insert(key, queue);
        }
        Ok(result)
    }

    pub(crate) fn active(&self, binding: &SessionBinding, user: &UserId) -> bool {
        let data = self.lock();
        data.sessions
            .get(&binding.0)
            .is_some_and(|s| &s.user_id == user && s.expires_at > now())
    }

    pub(crate) fn session(&self, token: &str) -> ApiResult<Option<AuthenticatedSession>> {
        self.ensure_loaded()?;
        let mut data = self.lock();
        let before = data.sessions.len() + data.oauth_flows.len();
        prune(&mut data);
        let session = data.sessions.get(&token_hash(token)).and_then(|session| {
            data.users
                .get(&session.user_id)
                .cloned()
                .map(|account| AuthenticatedSession {
                    account,
                    csrf_token: session.csrf_token.clone(),
                })
        });
        if before != data.sessions.len() + data.oauth_flows.len() {
            self.save(&data)?;
        }
        Ok(session)
    }

    pub(crate) fn delete_session(&self, token: &str) -> ApiResult<()> {
        self.ensure_loaded()?;
        let mut data = self.lock();
        data.sessions.remove(&token_hash(token));
        self.logout.send_replace(());
        self.save(&data)
    }

    pub(crate) fn create_oauth_flow(&self, return_to: String) -> ApiResult<OAuthFlow> {
        self.ensure_loaded()?;
        let state = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let cookie_token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let mut data = self.lock();
        prune(&mut data);
        data.oauth_flows.insert(
            token_hash(&state),
            OAuthFlowRecord {
                cookie_hash: token_hash(&cookie_token),
                return_to,
                expires_at: now() + chrono::Duration::minutes(OAUTH_STATE_LIFETIME_MINUTES),
            },
        );
        self.save(&data)?;
        Ok(OAuthFlow {
            state,
            cookie_token,
        })
    }

    pub(crate) fn consume_oauth_flow(
        &self,
        state: &str,
        cookie_token: &str,
    ) -> ApiResult<Option<String>> {
        self.ensure_loaded()?;
        let mut data = self.lock();
        prune(&mut data);
        let state_hash = token_hash(state);
        let matches_cookie = data
            .oauth_flows
            .get(&state_hash)
            .is_some_and(|flow| flow.cookie_hash == token_hash(cookie_token));
        let return_to = matches_cookie
            .then(|| data.oauth_flows.remove(&state_hash))
            .flatten()
            .map(|flow| flow.return_to);
        self.save(&data)?;
        Ok(return_to)
    }

    fn ensure_loaded(&self) -> ApiResult<()> {
        match self.load_error.as_ref() {
            Some(error) => Err(ApiError::Internal(format!(
                "cannot load server auth store {}: {error}",
                self.path.display()
            ))),
            None => Ok(()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, StoreData> {
        self.data.lock().unwrap_or_else(|poisoned| {
            tracing::error!(
                event = "auth.store.lock_poisoned",
                "authentication store lock recovered after panic"
            );
            poisoned.into_inner()
        })
    }

    fn save(&self, data: &StoreData) -> ApiResult<()> {
        save_store(&self.path, data)
    }
}

fn save_store(path: &Path, data: &StoreData) -> ApiResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| ApiError::Internal("auth store has no parent directory".to_string()))?;
    fs::create_dir_all(parent).map_err(store_error)?;
    restrict_directory(parent)?;
    let temporary = path.with_extension("json.tmp");
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary).map_err(store_error)?;
    restrict_file(&temporary)?;
    file.write_all(&serde_json::to_vec_pretty(data)?)
        .map_err(store_error)?;
    fs::rename(&temporary, path).map_err(store_error)
}

fn prune(data: &mut StoreData) {
    let timestamp = now();
    data.sessions
        .retain(|_, session| session.expires_at > timestamp && !session.csrf_token.is_empty());
    data.oauth_flows
        .retain(|_, flow| flow.expires_at > timestamp);
}

fn token_hash(token: &str) -> String {
    blake3::hash(token.as_bytes()).to_hex().to_string()
}

fn random_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

#[cfg(unix)]
fn restrict_directory(path: &Path) -> ApiResult<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(store_error)
}

#[cfg(not(unix))]
fn restrict_directory(_path: &Path) -> ApiResult<()> {
    Ok(())
}

#[cfg(unix)]
fn restrict_file(path: &Path) -> ApiResult<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(store_error)
}

#[cfg(not(unix))]
fn restrict_file(_path: &Path) -> ApiResult<()> {
    Ok(())
}

fn store_error(error: std::io::Error) -> ApiError {
    ApiError::Internal(format!("cannot persist server auth store: {error}"))
}

fn auth_probe_error() -> ApiError {
    ApiError::Internal("cannot verify server auth store".to_string())
}

pub(crate) fn session_cookie(token: &str, secure: bool) -> String {
    format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; {}; Max-Age={}{}",
        same_site(secure),
        SESSION_LIFETIME_DAYS * 24 * 60 * 60,
        secure_attribute(secure),
    )
}

pub(crate) fn expired_session_cookie(secure: bool) -> String {
    format!(
        "{SESSION_COOKIE}=; Path=/; HttpOnly; {}; Max-Age=0{}",
        same_site(secure),
        secure_attribute(secure),
    )
}

pub(crate) fn oauth_flow_cookie(token: &str, path: &str, secure: bool) -> String {
    format!(
        "{OAUTH_FLOW_COOKIE}={token}; Path={path}; HttpOnly; {}; Max-Age={}{}",
        same_site(secure),
        OAUTH_STATE_LIFETIME_MINUTES * 60,
        secure_attribute(secure),
    )
}

pub(crate) fn expired_oauth_flow_cookie(path: &str, secure: bool) -> String {
    format!(
        "{OAUTH_FLOW_COOKIE}=; Path={path}; HttpOnly; {}; Max-Age=0{}",
        same_site(secure),
        secure_attribute(secure),
    )
}

fn same_site(secure: bool) -> &'static str {
    if secure {
        "SameSite=None"
    } else {
        "SameSite=Lax"
    }
}

fn secure_attribute(secure: bool) -> &'static str {
    if secure { "; Secure" } else { "" }
}

#[cfg(test)]
mod queue_tests {
    use super::*;
    use WorkflowVariant::{Objects, Overview};

    #[test]
    fn staying_after_a_combined_display_keeps_the_next_visit() {
        let mut queue = QueueDwell::default();
        queue.display("pose", Objects, "a");
        queue.advance("pose", Objects, "a", "b");
        assert!(queue.consider("pose", Objects, 1));
        let id = queue.offered();
        assert!(queue.stay("pose", Objects, &id));
        queue.advance("pose", Objects, "b", "c");
        assert!(queue.consider("pose", Objects, 1));
        assert!(!queue.consider("pose", Objects, 2));
    }

    #[test]
    fn staying_after_the_next_display_counts_that_assignment_towards_a_fresh_dwell() {
        let mut queue = QueueDwell::default();
        queue.display("pose", Objects, "a");
        queue.confirm("pose", "a");
        assert!(queue.consider("pose", Objects, 1));
        queue.display("pose", Objects, "b");
        let id = queue.offered();
        assert!(queue.stay("pose", Objects, &id));
        queue.confirm("pose", "b");
        assert!(queue.consider("pose", Objects, 1));
        assert!(!queue.consider("pose", Objects, 2));
    }

    #[test]
    fn dwell_counts_distinct_confirmations_only_at_boundaries() {
        let mut queue = QueueDwell::default();
        queue.display("pose", Objects, "a");
        queue.confirm("pose", "a");
        queue.confirm("pose", "a");
        assert!(!queue.consider("pose", Objects, 2));
        queue.display("pose", Objects, "b");
        assert!(!queue.consider("pose", Objects, 1));
        queue.confirm("pose", "b");
        assert!(queue.consider("pose", Objects, 2));
        let id = queue.offered();
        assert!(queue.stay("pose", Objects, &id));
        queue.confirm("pose", "b");
        assert!(!queue.consider("pose", Objects, 1));
        queue.display("boxes", Objects, "c");
        queue.confirm("boxes", "c");
        assert!(!queue.consider("boxes", Objects, 2));
    }

    #[test]
    fn only_confirmations_in_the_displayed_pass_count_towards_the_configured_dwell() {
        let mut queue = QueueDwell::default();
        for n in 1..=32 {
            let id = format!("object-{n}");
            queue.display("pose", Objects, &id);
            queue.confirm("pose", &id);
            queue.confirm("pose", &id);
            assert!(!queue.consider("pose", Overview, 1));
            assert_eq!(queue.consider("pose", Objects, 32), n == 32);
        }
        queue.display("pose", Overview, "image");
        queue.confirm("pose", "image");
        assert!(!queue.consider("pose", Overview, 2));
        assert!(queue.consider("pose", Overview, 1));
    }

    #[test]
    fn one_suggestion_response_per_offer_even_when_stay_is_repeated() {
        let mut q = QueueDwell::default();
        q.display("a", Objects, "lease");
        q.offered();
        assert!(!q.take_offer("b"));
        assert!(q.take_offer("a"));
        assert!(!q.take_offer("a"));
        q.offered();
        q.release("a", None);
        assert!(!q.take_offer("a"));
    }

    #[test]
    fn delayed_and_retried_stay_preserve_later_confirmations_and_offers() {
        for lost_ack in [false, true] {
            let mut q = QueueDwell::default();
            q.display("pose", Objects, "a");
            q.advance("pose", Objects, "a", "b");
            let first = q.offered();
            assert_eq!(q.offered(), first);
            if lost_ack {
                assert!(q.stay("pose", Objects, &first));
            }
            q.advance("pose", Objects, "b", "c");
            let second = q.offered();
            assert_ne!(first, second);
            assert!(!q.stay("pose", Overview, &first));
            assert_eq!(q.stay("pose", Objects, &first), !lost_ack);
            assert!(q.consider("pose", Objects, 1));
            assert!(!q.consider("pose", Objects, 2));
            assert_eq!(q.offered(), second);
            assert!(q.stay("pose", Objects, &second));
            assert!(!q.consider("pose", Objects, 1));
        }
    }

    #[test]
    fn sibling_workspaces_count_and_release_their_own_boundaries() {
        let root = tempfile::tempdir().unwrap();
        let store = ServerStore::new(root.path());
        let session = store.create_session(UserId::from("worker")).unwrap();
        let queue = |tab, action: fn(&mut QueueDwell) -> bool| {
            store
                .with_queue(&session.cookie, "dataset", false, tab, action)
                .unwrap()
        };
        for tab in ["a", "b"] {
            assert!(!queue(tab, |q| {
                q.display("pose", Objects, "first");
                q.confirm("pose", "first");
                q.consider("pose", Objects, 2)
            }));
        }
        queue("a", |q| {
            q.display("pose", Objects, "second");
            false
        });
        assert!(queue("b", |q| q.consider("pose", Objects, 1)));
        for tab in ["a", "b"] {
            assert!(queue(tab, |q| {
                q.display("pose", Objects, "second");
                q.confirm("pose", "second");
                q.consider("pose", Objects, 2)
            }));
        }
        queue("a", |q| {
            q.release("pose", None);
            false
        });
        assert!(!queue("a", |q| q.consider("pose", Objects, 1)));
        assert!(queue("b", |q| q.consider("pose", Objects, 2)));
        queue("b", |q| {
            q.expires = Some(std::time::Instant::now());
            false
        });
        assert!(!queue("b", |q| q.consider("pose", Objects, 1)));
    }
}
