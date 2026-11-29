pub mod auth;
mod csrf;
pub mod error;
pub mod handlers;
mod logging;
pub mod oauth;
mod session;
pub mod state;

#[cfg(test)]
mod tests;

pub use handlers::router;
pub use oauth::GithubOAuthConfig;
pub use state::ApiState;

/// Serve the registered application, including its routing fallbacks and request policy.
pub async fn serve(
    listener: tokio::net::TcpListener,
    state: ApiState,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    axum::serve(listener, router(state))
        .with_graceful_shutdown(shutdown)
        .await
}
