use std::{convert::Infallible, time::Duration};

use axum::{
    extract::State,
    http::HeaderMap,
    response::{IntoResponse, Response, Sse, sse::Event},
};
use futures::stream;
use labello_contract::SessionEvent;
use labello_domain::{DatasetRole, UserId};
use labello_storage::changes::Change;
use tokio::sync::{broadcast, watch};

use crate::{
    ApiState,
    auth::{current_account, has_dataset_role, session_token},
    error::{ApiError, ApiResult},
};

pub(super) async fn events(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let changes = state.changes.subscribe();
    let logout = state.server_store.logout.subscribe();
    let user = current_account(&state, &headers)?.user_id;
    let token = session_token(&headers).ok_or(ApiError::SessionExpired)?;
    let interval = Duration::from_secs(15);
    let mut clock = tokio::time::interval_at(tokio::time::Instant::now() + interval, interval);
    clock.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let session = Subscription {
        shutdown: state.shutdown.subscribe(),
        changes,
        logout,
        state,
        user,
        binding: crate::session::SessionBinding::new(&token),
        sequence: 0,
        clock,
    };
    let stream = stream::unfold(session, |mut session| async move {
        loop {
            let message = if session.sequence == 0 {
                SessionEvent::Resync
            } else {
                tokio::select! {
                    biased;
                    _ = session.shutdown.changed() => return None,
                    result = session.logout.changed() => {
                        if result.is_err() || !session.active() { return None; }
                        continue;
                    }
                    _ = session.clock.tick() => SessionEvent::Heartbeat,
                    change = session.changes.recv() => match change {
                        Ok(change) => {
                            let event = session.authorize(change).await.ok()?;
                            let Some(event) = event else {
                                if !session.active() {return None;}
                                continue;
                            };
                            event
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            session.changes = session.state.changes.subscribe();
                            SessionEvent::Resync
                        }
                        Err(broadcast::error::RecvError::Closed) => return None,
                    }
                }
            };
            if !session.active() {
                return None;
            }
            session.sequence += 1;
            let event = Event::default()
                .id(format!(
                    "{}:{}",
                    session.state.incarnation, session.sequence
                ))
                .json_data(message)
                .expect("serializable event");
            return Some((Ok::<_, Infallible>(event), session));
        }
    });
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Sse::new(stream),
    )
        .into_response())
}

struct Subscription {
    state: ApiState,
    user: UserId,
    binding: crate::session::SessionBinding,
    changes: labello_storage::changes::ChangeReader,
    logout: watch::Receiver<()>,
    shutdown: watch::Receiver<bool>,
    clock: tokio::time::Interval,
    sequence: u64,
}

impl Subscription {
    fn active(&self) -> bool {
        !*self.shutdown.borrow() && self.state.server_store.active(&self.binding, &self.user)
    }

    async fn authorize(&self, change: Change) -> ApiResult<Option<SessionEvent>> {
        let dataset = match &change {
            Change::MembershipRevoked(_, removed) if removed.contains(&self.user) => {
                return Ok(Some(SessionEvent::Resync));
            }
            Change::MembershipRevoked(id, _)
            | Change::Dataset(id)
            | Change::DatasetJobs(id)
            | Change::JobProgress(id, ..) => id,
            Change::Preferences(owner) => {
                return Ok((owner == &self.user).then_some(SessionEvent::PreferencesChanged));
            }
            Change::ImportProgress(owner, job_id, phase, files, bytes) => {
                return Ok(
                    (owner == &self.user && self.state.is_bootstrap_admin(owner)).then(|| {
                        SessionEvent::ImportProgress {
                            job_id: job_id.clone(),
                            phase: *phase,
                            accepted_files: *files,
                            accepted_bytes: labello_contract::DecimalU64(*bytes),
                        }
                    }),
                );
            }
            Change::Imports(owner) => {
                return Ok(
                    (owner == &self.user && self.state.is_bootstrap_admin(owner))
                        .then_some(SessionEvent::ImportsChanged),
                );
            }
        };
        let repo = self.state.repo(dataset)?;
        let config = repo.load_committed_config().await?;
        if config.dataset_id != *dataset {
            return Ok(None);
        }
        let dataset_id = dataset.to_string();
        Ok(match change {
            Change::Dataset(_) | Change::MembershipRevoked(_, _)
                if crate::auth::dataset_member(&config, &self.user) =>
            {
                Some(SessionEvent::DatasetChanged { dataset_id })
            }
            Change::JobProgress(_, id, phase, progress)
                if has_dataset_role(&config, &self.user, &DatasetRole::DataAdmin) =>
            {
                Some(SessionEvent::JobProgress {
                    dataset_id,
                    job_id: id.to_string(),
                    phase,
                    progress,
                })
            }
            Change::DatasetJobs(_)
                if has_dataset_role(&config, &self.user, &DatasetRole::DataAdmin) =>
            {
                Some(SessionEvent::DatasetJobsChanged { dataset_id })
            }
            _ => None,
        })
    }
}
