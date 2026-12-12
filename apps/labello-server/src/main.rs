use std::{net::SocketAddr, path::PathBuf};

use anyhow::{Context, bail};
use labello_api::{ApiState, GithubOAuthConfig};
use labello_domain::UserId;
use labello_storage::ImportService;
use serde::{Deserialize, Serialize};

mod import_config;
mod logging;
mod prelabel;
mod preview_config;
#[cfg(test)]
mod router_tests;

use import_config::{ImportFileConfig, import_root_owners, storage_import_config};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ServerConfig {
    bind: String,
    datasets_root: String,
    bootstrap_admins: Vec<String>,
    browser_origins: Vec<String>,
    session_cookie_secure: bool,
    development_auth: DevelopmentAuthConfig,
    #[serde(default)]
    enrollment: labello_api::EnrollmentPolicy,
    github_oauth: Option<GithubOAuthFileConfig>,
    #[serde(default)]
    import: Option<ImportFileConfig>,
    #[serde(default)]
    previews: preview_config::PreviewFileConfig,
    #[serde(default)]
    export: Option<labello_storage::export::ExportLimits>,
    #[serde(default)]
    prelabel: Option<prelabel::PrelabelFileConfig>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DevelopmentAuthConfig {
    local_admin_login: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GithubOAuthFileConfig {
    client_id: String,
    client_secret: String,
    redirect_uri: String,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            bind: "127.0.0.1:8080".to_string(),
            datasets_root: "datasets".to_string(),
            bootstrap_admins: vec!["admin".to_string()],
            browser_origins: vec![
                "http://127.0.0.1:8081".to_string(),
                "http://localhost:8081".to_string(),
            ],
            session_cookie_secure: false,
            development_auth: DevelopmentAuthConfig {
                local_admin_login: true,
            },
            enrollment: Default::default(),
            github_oauth: None,
            import: None,
            previews: Default::default(),
            export: None,
            prelabel: None,
        }
    }
}

fn main() -> anyhow::Result<()> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--prelabel-worker")) {
        std::process::exit(if prelabel::worker().is_ok() { 0 } else { 2 });
    }
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(serve())
}

async fn serve() -> anyhow::Result<()> {
    logging::init()?;

    let mut config = load_or_create_config()?;
    if let Some(root) = std::env::var_os("LABELLO_DATASETS_ROOT") {
        config.datasets_root = root.to_string_lossy().to_string();
    }
    if let Ok(bind) = std::env::var("LABELLO_BIND") {
        config.bind = bind;
    }
    if let (Ok(client_id), Ok(client_secret), Ok(redirect_uri)) = (
        std::env::var("GITHUB_CLIENT_ID"),
        std::env::var("GITHUB_CLIENT_SECRET"),
        std::env::var("GITHUB_REDIRECT_URI"),
    ) {
        config.github_oauth = Some(GithubOAuthFileConfig {
            client_id,
            client_secret,
            redirect_uri,
        });
    }

    let bind: SocketAddr = config.bind.parse().context("invalid server bind address")?;
    let local_admin_login_enabled = config.development_auth.local_admin_login;
    let github_oauth_enabled = config.github_oauth.is_some();
    let session_cookie_secure = config.session_cookie_secure;
    let browser_origin_count = config.browser_origins.len();
    let bootstrap_admin_count = config.bootstrap_admins.len();
    let state = build_state(config, bind).await?;
    state
        .recover_conversions()
        .await
        .context("cannot recover conversion jobs")?;
    state
        .recover_snapshots()
        .await
        .context("cannot recover snapshot jobs")?;
    state
        .recover_ingests()
        .await
        .context("cannot recover ingest jobs")?;

    let listener = tokio::net::TcpListener::bind(bind).await?;
    tracing::info!(
        event = "server.started",
        version = env!("CARGO_PKG_VERSION"),
        %bind,
        local_admin_login_enabled,
        github_oauth_enabled,
        session_cookie_secure,
        browser_origin_count,
        bootstrap_admin_count,
        "labello server listening"
    );
    let shutdown_state = state.clone();
    let preparation_state = state.clone();
    let preparation = tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(5));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            if preparation_state
                .maintain_workflow_prelabels()
                .await
                .is_err()
            {
                tracing::warn!(event = "prelabels.maintenance.failed");
            }
        }
    });
    labello_api::serve(listener, state, async move {
        shutdown_signal().await;
        preparation.abort();
        let _ = preparation.await;
        shutdown_state.shutdown_exports().await;
        shutdown_state.shutdown_conversions().await;
        shutdown_state.shutdown_snapshots().await;
        shutdown_state.shutdown_ingests().await;
        shutdown_state.shutdown_prelabels().await;
    })
    .await?;
    tracing::info!(event = "server.stopped", "labello server stopped");
    Ok(())
}

async fn shutdown_signal() {
    match tokio::signal::ctrl_c().await {
        Ok(()) => tracing::info!(event = "server.shutdown.started", "shutdown requested"),
        Err(error) => tracing::error!(
            event = "server.shutdown.signal_failed",
            error = %error,
            "could not install shutdown signal handler"
        ),
    }
}

fn load_or_create_config() -> anyhow::Result<ServerConfig> {
    let path = std::env::var_os("LABELLO_CONFIG")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("labello.server.toml"));
    if path.exists() {
        let text = std::fs::read_to_string(&path)
            .with_context(|| format!("cannot read server config {}", path.display()))?;
        toml::from_str(&text).with_context(|| format!("invalid server config {}", path.display()))
    } else {
        let config = ServerConfig::default();
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&path, toml::to_string_pretty(&config)?)?;
        Ok(config)
    }
}

async fn build_state(config: ServerConfig, bind: SocketAddr) -> anyhow::Result<ApiState> {
    let datasets_root = PathBuf::from(&config.datasets_root);
    let bootstrap_admins: Vec<_> = config
        .bootstrap_admins
        .into_iter()
        .map(UserId::from)
        .collect();
    let local_admin_user_id = if config.development_auth.local_admin_login {
        if !bind.ip().is_loopback() {
            bail!("developmentAuth.localAdminLogin requires a loopback bind address");
        }
        let user_id = bootstrap_admins.first().cloned().ok_or_else(|| {
            anyhow::anyhow!(
                "developmentAuth.localAdminLogin requires at least one valid bootstrap admin"
            )
        })?;
        user_id.validate_path_segment().map_err(|error| {
            anyhow::anyhow!(
                "developmentAuth.localAdminLogin requires a valid first bootstrap admin: {error}"
            )
        })?;
        Some(user_id)
    } else {
        None
    };
    let mut state = ApiState::new(&datasets_root)
        .with_browser_origins(config.browser_origins)
        .context("invalid browserOrigins")?
        .with_enrollment(config.enrollment)
        .with_session_cookie_secure(config.session_cookie_secure)
        .with_bootstrap_admins(bootstrap_admins)
        .with_local_admin_login(local_admin_user_id)
        .with_import_root_owners(import_root_owners(config.import.as_ref())?);
    if let Some(github) = config.github_oauth {
        state = state
            .with_github_oauth(GithubOAuthConfig {
                client_id: github.client_id,
                client_secret: github.client_secret,
                redirect_uri: github.redirect_uri,
            })
            .context("invalid githubOauth.redirectUri")?;
    }
    let import_service = ImportService::new(
        &datasets_root,
        storage_import_config(config.import.as_ref())?,
    )
    .await
    .context("cannot initialize dataset import service")?;
    let recovery = import_service
        .recover()
        .await
        .context("cannot recover dataset import jobs")?;
    tracing::info!(
        event = "import.recovery.completed",
        recovered_successes = recovery.recovered_successes,
        resumed_jobs = recovery.resumed_to_awaiting_decision,
        failed_commits = recovery.failed_incomplete_commits,
        released_reservations = recovery.released_reservations,
        "dataset import recovery completed"
    );
    state = state
        .with_import_service(import_service)
        .with_preview_cache(preview_config::preview_cache(
            &datasets_root,
            config.previews,
        )?);
    #[cfg(target_os = "linux")]
    {
        let service = labello_storage::export::ExportService::new(
            &datasets_root,
            config.export.unwrap_or_default(),
        )
        .await
        .context("cannot initialize dataset export service")?;
        state = state.with_export_service(service);
    }
    if let Some(config) = config.prelabel {
        state = state.with_prelabel_service(prelabel::service(&datasets_root, config).await?);
    }
    Ok(state)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use labello_storage::ImportLimits;

    use crate::import_config::{ImportLimitsFileConfig, ImportRootFileConfig};

    use super::*;

    const CONFIG: &str = r#"
bind = "127.0.0.1:8080"
datasetsRoot = "datasets"
bootstrapAdmins = ["admin"]
browserOrigins = ["https://app.example.com"]
sessionCookieSecure = true

[developmentAuth]
localAdminLogin = false
"#;

    #[test]
    fn first_login_enrollment_defaults_to_auto() {
        use labello_api::EnrollmentPolicy::{Auto, Invitation};
        for (setting, expected) in [
            ("", Auto),
            ("enrollment = \"auto\"", Auto),
            ("enrollment = \"invitation\"", Invitation),
        ] {
            let config: ServerConfig = toml::from_str(&format!("{setting}\n{CONFIG}")).unwrap();
            assert_eq!(config.enrollment, expected);
        }
    }

    #[test]
    fn parses_required_server_schema() {
        let config: ServerConfig = toml::from_str(CONFIG).unwrap();
        assert_eq!(config.browser_origins, ["https://app.example.com"]);
        assert!(!config.development_auth.local_admin_login);
    }

    #[test]
    fn example_config_matches_defaults_and_documents_oauth() {
        const EXAMPLE: &str = include_str!("../../../labello.server.example.toml");

        let config: ServerConfig = toml::from_str(EXAMPLE).unwrap();
        assert_eq!(config, ServerConfig::default());

        let with_oauth = EXAMPLE
            .replace("# [githubOauth]", "[githubOauth]")
            .replace("# clientId", "clientId")
            .replace("# clientSecret", "clientSecret")
            .replace("# redirectUri", "redirectUri");
        let config: ServerConfig = toml::from_str(&with_oauth).unwrap();
        let github = config.github_oauth.unwrap();
        assert_eq!(github.client_id, "your-github-client-id");
        assert_eq!(github.client_secret, "your-github-client-secret");
        assert_eq!(
            github.redirect_uri,
            "https://api.example.com/auth/github/callback"
        );
    }

    #[test]
    fn export_limits_default_and_reject_invalid_configuration() {
        let omitted: ServerConfig = toml::from_str(CONFIG).unwrap();
        assert!(omitted.export.is_none());
        let partial: ServerConfig =
            toml::from_str(&format!("{CONFIG}\n[export]\nmaxImages = 12\n")).unwrap();
        let limits = partial.export.unwrap();
        assert_eq!(limits.max_images, Some(12));
        assert_eq!(limits.max_concurrent_jobs, 1);
        limits.validate().unwrap();
        assert!(
            toml::from_str::<ServerConfig>(&format!("{CONFIG}\n[export]\nunknownLimit = 1\n"))
                .is_err()
        );
        let invalid: ServerConfig =
            toml::from_str(&format!("{CONFIG}\n[export]\nmaxConcurrentJobs = 0\n")).unwrap();
        assert!(invalid.export.unwrap().validate().is_err());
    }

    #[test]
    fn rejects_old_and_missing_config_fields() {
        let old = CONFIG
            .replace("browserOrigins", "allowedOrigins")
            .replace("developmentAuth", "devAuth");
        let error = toml::from_str::<ServerConfig>(&old)
            .err()
            .unwrap()
            .to_string();
        assert!(error.contains("unknown field"), "{error}");

        let missing = CONFIG.replace("sessionCookieSecure = true\n", "");
        let error = toml::from_str::<ServerConfig>(&missing)
            .err()
            .unwrap()
            .to_string();
        assert!(
            error.contains("missing field `sessionCookieSecure`"),
            "{error}"
        );
    }

    #[test]
    fn import_configuration_is_optional_strict_and_converts_to_storage() {
        let configured = format!(
            "{CONFIG}\n[import]\nenabled = true\nserverRoots = []\nretainRawSource = true\nfailedRetentionHours = 12\nsuccessfulMetadataRetentionDays = 7\n"
        );
        let config: ServerConfig = toml::from_str(&configured).unwrap();
        let storage = storage_import_config(config.import.as_ref()).unwrap();
        assert!(storage.enabled);
        assert!(storage.retain_raw_source);
        assert_eq!(storage.limits, ImportLimits::default());
        assert_eq!(
            storage.allowed_profiles,
            labello_storage::ImportProfile::ALL
        );
        assert_eq!(storage.failed_retention, Duration::from_secs(12 * 60 * 60));
        assert_eq!(
            storage.successful_metadata_retention,
            Duration::from_secs(7 * 24 * 60 * 60)
        );

        let invalid = configured.replace("retainRawSource", "keepRawSource");
        let error = toml::from_str::<ServerConfig>(&invalid)
            .unwrap_err()
            .to_string();
        assert!(error.contains("unknown field"), "{error}");

        let missing = configured.replace("failedRetentionHours = 12\n", "");
        let error = toml::from_str::<ServerConfig>(&missing)
            .unwrap_err()
            .to_string();
        assert!(error.contains("failedRetentionHours"), "{error}");
    }

    #[test]
    fn import_limits_default_individually_and_convert_exactly() {
        let configured = format!(
            "{CONFIG}\n[import]\nenabled = true\nserverRoots = []\nretainRawSource = false\nfailedRetentionHours = 24\nsuccessfulMetadataRetentionDays = 30\n\n[import.limits]\nconcurrentBuildJobs = 3\n"
        );
        let config: ServerConfig = toml::from_str(&configured).unwrap();
        let expected = ImportLimits {
            concurrent_build_jobs: 3,
            ..ImportLimits::default()
        };
        assert_eq!(
            storage_import_config(config.import.as_ref())
                .unwrap()
                .limits,
            expected
        );

        let configured = configured.replace(
            "concurrentBuildJobs = 3\n",
            r#"concurrentBuildJobs = 3
imageValidationWorkers = 6
decodedImageMemoryBytes = 90000
concurrentBrowserUploadJobs = 4
activeReservationsPerOwner = 5
browserSourceFiles = 600
browserSourceBytes = 6000
serverSourceFiles = 700
totalSourceBytes = 10000
selectedImages = 500
singleSourceFileBytes = 1000
descriptorBytes = 500
uploadChunkBytes = 250
sourcePathBytes = 200
sourcePathDepth = 20
sourceComponentBytes = 100
selectedCategories = 30
selectedTasks = 40
coverageEntries = 1000
annotationsTotal = 2000
annotationsPerImage = 20
generatedFileBytesPerImage = 500
keypointsPerSkeleton = 10
yoloLineBytes = 100
yoloColumns = 20
structuredDataNesting = 8
decodedImagePixels = 10000
decodedImageBytes = 40000
stagedBytes = 20000
diagnosticExamplesPerCode = 7
"#,
        );
        let config: ServerConfig = toml::from_str(&configured).unwrap();
        assert_eq!(
            storage_import_config(config.import.as_ref())
                .unwrap()
                .limits,
            ImportLimits {
                concurrent_build_jobs: 3,
                image_validation_workers: 6,
                decoded_image_memory_bytes: 90000,
                concurrent_browser_upload_jobs: 4,
                active_reservations_per_owner: 5,
                browser_source_files: 600,
                browser_source_bytes: 6000,
                server_source_files: 700,
                total_source_bytes: 10000,
                selected_images: 500,
                single_source_file_bytes: 1000,
                descriptor_bytes: 500,
                upload_chunk_bytes: 250,
                source_path_bytes: 200,
                source_path_depth: 20,
                source_component_bytes: 100,
                selected_categories: 30,
                selected_tasks: 40,
                coverage_entries: 1000,
                annotations_total: 2000,
                annotations_per_image: 20,
                generated_file_bytes_per_image: 500,
                keypoints_per_skeleton: 10,
                yolo_line_bytes: 100,
                yolo_columns: 20,
                structured_data_nesting: 8,
                decoded_image_pixels: 10000,
                decoded_image_bytes: 40000,
                staged_bytes: 20000,
                diagnostic_examples_per_code: 7,
            }
        );
    }

    #[test]
    fn rejects_unknown_or_unsafe_import_limits() {
        let configured = format!(
            "{CONFIG}\n[import]\nenabled = true\nserverRoots = []\nretainRawSource = false\nfailedRetentionHours = 24\nsuccessfulMetadataRetentionDays = 30\n\n[import.limits]\n"
        );

        let unknown = format!("{configured}browserFiles = 10\n");
        let error = toml::from_str::<ServerConfig>(&unknown)
            .unwrap_err()
            .to_string();
        assert!(error.contains("unknown field"), "{error}");

        for (field, value, expected) in [
            ("concurrentBuildJobs", 0, "must be greater than zero"),
            ("imageValidationWorkers", 0, "must be greater than zero"),
            ("decodedImageMemoryBytes", 0, "must be greater than zero"),
            (
                "imageValidationWorkers",
                u64::try_from(labello_storage::MAX_IMAGE_VALIDATION_WORKERS).unwrap() + 1,
                "exceeds the supported maximum",
            ),
            (
                "decodedImageMemoryBytes",
                ImportLimits::default().decoded_image_bytes - 1,
                "singleSourceFileBytes plus twice decodedImageBytes cannot exceed import.limits.decodedImageMemoryBytes",
            ),
            (
                "descriptorBytes",
                ImportLimits::default().single_source_file_bytes + 1,
                "descriptorBytes cannot exceed import.limits.singleSourceFileBytes",
            ),
            (
                "stagedBytes",
                ImportLimits::default().total_source_bytes - 1,
                "totalSourceBytes cannot exceed import.limits.stagedBytes",
            ),
            (
                "selectedCategories",
                u64::from(u32::MAX) + 1,
                "exceeds the import capability range",
            ),
        ] {
            let invalid = format!("{configured}{field} = {value}\n");
            let config: ServerConfig = toml::from_str(&invalid).unwrap();
            let error = storage_import_config(config.import.as_ref())
                .unwrap_err()
                .to_string();
            assert!(error.contains(expected), "{field}: {error}");
        }
    }

    #[tokio::test]
    async fn configured_import_root_owners_reach_api_capability_policy() {
        let base = std::env::temp_dir().join(format!(
            "labello-server-config-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let datasets = base.join("datasets");
        let source = base.join("source");
        std::fs::create_dir_all(&source).unwrap();
        let mut config = ServerConfig {
            datasets_root: datasets.to_string_lossy().to_string(),
            bootstrap_admins: vec!["admin".to_string(), "other".to_string()],
            ..ServerConfig::default()
        };
        config.import = Some(ImportFileConfig {
            enabled: false,
            server_roots: vec![ImportRootFileConfig {
                id: "curated".to_string(),
                path: source.to_string_lossy().to_string(),
                allowed_owners: vec!["admin".to_string()],
            }],
            retain_raw_source: false,
            failed_retention_hours: 24,
            successful_metadata_retention_days: 30,
            limits: ImportLimitsFileConfig::default(),
        });

        let state = build_state(config, "127.0.0.1:8080".parse().unwrap())
            .await
            .unwrap();
        assert!(state.import_root_visible_to("curated", &UserId::from("admin")));
        assert!(!state.import_root_visible_to("curated", &UserId::from("other")));
        assert!(!state.import_root_visible_to("unconfigured", &UserId::from("admin")));
        drop(state);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn import_root_owner_ids_are_validated() {
        let config = ImportFileConfig {
            enabled: true,
            server_roots: vec![ImportRootFileConfig {
                id: "curated".to_string(),
                path: "/tmp/source".to_string(),
                allowed_owners: vec!["../escape".to_string()],
            }],
            retain_raw_source: false,
            failed_retention_hours: 24,
            successful_metadata_retention_days: 30,
            limits: ImportLimitsFileConfig::default(),
        };
        assert!(import_root_owners(Some(&config)).is_err());
    }

    #[test]
    fn rejects_removed_development_auth_fields() {
        let old = CONFIG.replace(
            "localAdminLogin = false",
            "enabled = true\ntoken = \"dev-local-token\"\nlocalAdminLogin = false",
        );
        let error = toml::from_str::<ServerConfig>(&old)
            .err()
            .unwrap()
            .to_string();
        assert!(error.contains("unknown field"), "{error}");
    }

    #[tokio::test]
    async fn startup_rejects_invalid_oauth_callback_path() {
        let datasets = std::env::temp_dir().join(format!(
            "labello-invalid-oauth-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let config = ServerConfig {
            datasets_root: datasets.to_string_lossy().to_string(),
            github_oauth: Some(GithubOAuthFileConfig {
                client_id: String::new(),
                client_secret: String::new(),
                redirect_uri: "https://example.com/api;invalid/auth/github/callback".to_string(),
            }),
            ..Default::default()
        };
        let result = build_state(config, "127.0.0.1:8080".parse().unwrap()).await;
        let error = result
            .err()
            .expect("startup must reject unsafe callback path");
        assert_eq!(error.to_string(), "invalid githubOauth.redirectUri");
        assert!(!format!("{error:#}").contains("api;invalid"));
        assert!(!datasets.exists());
    }

    #[tokio::test]
    async fn startup_rejects_invalid_origins() {
        let mut config: ServerConfig = toml::from_str(CONFIG).unwrap();
        config.browser_origins = vec!["https://app.example.com/path".to_string()];
        assert!(
            build_state(config, "127.0.0.1:8080".parse().unwrap())
                .await
                .err()
                .unwrap()
                .to_string()
                .contains("browserOrigins")
        );
    }

    #[tokio::test]
    async fn local_admin_login_requires_safe_development_configuration() {
        let config = ServerConfig {
            bind: "0.0.0.0:8080".to_string(),
            ..Default::default()
        };
        assert!(
            build_state(config, "0.0.0.0:8080".parse().unwrap())
                .await
                .err()
                .unwrap()
                .to_string()
                .contains("loopback")
        );

        let mut config = ServerConfig::default();
        config.bootstrap_admins.clear();
        assert!(
            build_state(config, "127.0.0.1:8080".parse().unwrap())
                .await
                .err()
                .unwrap()
                .to_string()
                .contains("bootstrap admin")
        );

        let mut config = ServerConfig::default();
        config.bootstrap_admins[0] = "../admin".to_string();
        assert!(
            build_state(config, "127.0.0.1:8080".parse().unwrap())
                .await
                .err()
                .unwrap()
                .to_string()
                .contains("valid first bootstrap admin")
        );
    }
}
