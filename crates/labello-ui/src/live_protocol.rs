use std::collections::BTreeSet;

use eframe::egui;
use labello_client::{
    AssignmentAvailability, AuthOptions, CancelImportResult, CommitImportResult,
    CreateImportRequest, DatasetSummary, DatasetUser, ImageExplorerQuery, ImportCapabilities,
    ImportJob, ImportPlan, IngestJob, SessionInfo, SnapshotFile, UpdateImportPlanRequest,
};
use labello_domain::{
    AnnotationId, Assignment, AssignmentId, AssignmentKind, DatasetId, DatasetMetadata,
    DatasetRole, DatasetSnapshot, DatasetStats, ImageExplorerPage, ImageId, ImageState,
    KeybindingSet, ReviewRecord, TaskId, UserId,
};

use crate::queue::QueuedImage;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ReviewPhase {
    Object,
    FullImage,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum MigrationAction {
    SaveSkeleton(labello_client::SaveMigrationSkeletonRequest),
    AddSkeleton(labello_client::AddMigrationSkeletonRequest),
    EditSkeleton(labello_client::EditMigrationSkeletonRequest),
    DeleteSkeleton(labello_client::DeleteMigrationSkeletonRequest),
    ReconcileCompanion(labello_client::ReconcileMigrationCompanionRequest),
    Exclude(labello_client::ExcludeMigrationTargetRequest),
    Reopen(labello_client::ReopenMigrationTargetRequest),
    Revisit(labello_client::RevisitMigrationTargetRequest),
    Keep(labello_client::KeepMigrationTargetRequest),
    Confirm(labello_client::ConfirmMigrationRequest),
    Review(labello_client::ReviewMigrationRequest),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RequestIdentity {
    pub auth_epoch: u64,
    pub workspace_epoch: u64,
    pub request_id: u64,
    pub dataset_id: Option<DatasetId>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ImportRequestIdentity {
    pub auth_epoch: u64,
    pub import_epoch: u64,
    pub request_id: u64,
    pub import_id: Option<labello_domain::ImportId>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ImportActivity {
    CheckCapabilities,
    Create,
    LoadStatus,
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    SelectFolder,
    RegisterFiles,
    BrowseRoot,
    BrowseSource,
    InspectDescriptor,
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    UploadChunk,
    Seal,
    Preflight,
    UpdatePlan,
    LoadDiagnostics,
    Commit,
    Cancel,
    RefreshDatasets,
}

impl ImportActivity {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::CheckCapabilities => "Checking import capability",
            Self::Create => "Registering import source",
            Self::LoadStatus => "Refreshing import status",
            Self::SelectFolder => "Scanning and hashing folder",
            Self::RegisterFiles => "Registering selected files",
            Self::BrowseRoot | Self::BrowseSource => "Loading server source",
            Self::InspectDescriptor => "Inspecting source descriptor",
            Self::UploadChunk => "Uploading source files",
            Self::Seal => "Sealing source files",
            Self::Preflight => "Running preflight checks",
            Self::UpdatePlan => "Validating mappings",
            Self::LoadDiagnostics => "Loading diagnostic details",
            Self::Commit => "Building and publishing dataset",
            Self::Cancel => "Cancelling import",
            Self::RefreshDatasets => "Refreshing dataset catalog",
        }
    }

    pub(crate) fn operation(self) -> &'static str {
        match self {
            Self::CheckCapabilities => "GET /import-capabilities",
            Self::Create => "POST /imports",
            Self::LoadStatus => "GET /imports/{import_id}",
            Self::SelectFolder => "Local browser folder scan",
            Self::RegisterFiles => "POST /imports/{import_id}/files/register",
            Self::BrowseRoot => "POST /import-roots/{root_id}/browse",
            Self::BrowseSource => "POST /imports/{import_id}/source/browse",
            Self::InspectDescriptor => "POST /imports/{import_id}/yolo-descriptor/inspect",
            Self::UploadChunk => "POST /imports/{import_id}/files/{file_id}/chunks",
            Self::Seal => "POST /imports/{import_id}/seal",
            Self::Preflight => "POST /imports/{import_id}/preflight",
            Self::UpdatePlan => "PUT /imports/{import_id}/plan",
            Self::LoadDiagnostics => "GET /imports/{import_id}/diagnostics",
            Self::Commit => "POST /imports/{import_id}/commit",
            Self::Cancel => "POST /imports/{import_id}/cancel",
            Self::RefreshDatasets => "GET /datasets",
        }
    }

    pub(crate) fn priority(self) -> u8 {
        match self {
            Self::LoadStatus | Self::LoadDiagnostics => 1,
            Self::CheckCapabilities | Self::BrowseRoot | Self::BrowseSource => 2,
            Self::InspectDescriptor | Self::RefreshDatasets => 3,
            Self::SelectFolder | Self::RegisterFiles | Self::UploadChunk => 4,
            Self::Create
            | Self::Seal
            | Self::Preflight
            | Self::UpdatePlan
            | Self::Commit
            | Self::Cancel => 5,
        }
    }

    pub(crate) fn blocks_controls(self) -> bool {
        matches!(
            self,
            Self::Create
                | Self::SelectFolder
                | Self::RegisterFiles
                | Self::UploadChunk
                | Self::Seal
                | Self::Preflight
                | Self::UpdatePlan
                | Self::LoadDiagnostics
                | Self::Commit
                | Self::Cancel
        )
    }
}

#[derive(Clone, Debug)]
pub(crate) struct UiRequestError {
    pub message: String,
    pub unauthorized: bool,
}

impl From<labello_client::ClientError> for UiRequestError {
    fn from(error: labello_client::ClientError) -> Self {
        Self {
            unauthorized: matches!(error, labello_client::ClientError::Api { status: 401, .. }),
            message: error.to_string(),
        }
    }
}

impl From<String> for UiRequestError {
    fn from(message: String) -> Self {
        Self {
            message,
            unauthorized: false,
        }
    }
}

impl std::fmt::Display for UiRequestError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.message.fmt(formatter)
    }
}

#[derive(Debug)]
pub(crate) enum UiMessage {
    WorkflowHistoryLoaded {
        request: RequestIdentity,
        selection: labello_domain::WorkflowSelection,
        result: Result<Vec<labello_domain::WorkflowHistoryEntry>, UiRequestError>,
    },
    PrelabelFinished {
        request: RequestIdentity,
        result: Box<Result<crate::prelabel_flow::PrelabelReply, String>>,
    },
    Inspected {
        request: RequestIdentity,
        result: Result<crate::dataset_inspector::InspectorReply, UiRequestError>,
    },
    BuildRefreshRequested,
    BuildReloadPrepared {
        generation: u64,
        result: Result<(), String>,
    },
    BuildInformationLoaded {
        request: RequestIdentity,
        result: Result<labello_client::BuildIdentity, UiRequestError>,
    },
    BuildInformationCopied {
        request: RequestIdentity,
        succeeded: bool,
    },
    ExportFinished {
        request: RequestIdentity,
        result: Box<Result<crate::export_flow::ExportReply, String>>,
    },
    ImportCapabilitiesLoaded {
        request: ImportRequestIdentity,
        result: Result<ImportCapabilities, UiRequestError>,
    },
    ImportJobLoaded {
        request: ImportRequestIdentity,
        result: Box<Result<ImportJob, UiRequestError>>,
    },
    #[cfg(target_arch = "wasm32")]
    ImportBrowserFilesSelected {
        request: ImportRequestIdentity,
        result: Result<Vec<crate::import_flow::BrowserImportFile>, String>,
    },
    ImportFilesRegistered {
        request: ImportRequestIdentity,
        result: Result<labello_client::RegisterImportFilesResult, UiRequestError>,
    },
    ImportSourceBrowsed {
        request: ImportRequestIdentity,
        result: Result<labello_client::ImportBrowsePage, UiRequestError>,
    },
    YoloDescriptorInspected {
        request: ImportRequestIdentity,
        descriptor_file_id: String,
        result: Result<labello_client::YoloDescriptorInspection, UiRequestError>,
    },
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    ImportChunkUploaded {
        request: ImportRequestIdentity,
        file_id: String,
        result: Result<crate::import_flow::RawImportChunkResponse, String>,
    },
    ImportSealed {
        request: ImportRequestIdentity,
        result: Result<labello_client::SealImportResult, UiRequestError>,
    },
    ImportPlanUpdated {
        request: ImportRequestIdentity,
        result: Box<Result<ImportPlan, UiRequestError>>,
    },
    ImportDiagnosticsLoaded {
        request: ImportRequestIdentity,
        result: Result<labello_client::ImportDiagnosticsPage, UiRequestError>,
    },
    ImportCommitted {
        request: ImportRequestIdentity,
        result: Result<CommitImportResult, UiRequestError>,
    },
    ImportCancelled {
        request: ImportRequestIdentity,
        result: Result<CancelImportResult, UiRequestError>,
    },
    MigrationFinished {
        request: RequestIdentity,
        result: Box<Result<labello_client::ManualMigrationCommandResult, UiRequestError>>,
    },
    SessionInitialized {
        request: RequestIdentity,
        options: Result<AuthOptions, UiRequestError>,
        session: Result<SessionInfo, UiRequestError>,
    },
    SessionLoaded {
        request: RequestIdentity,
        result: Result<SessionInfo, UiRequestError>,
    },
    LogoutFinished {
        request: RequestIdentity,
        result: Result<(), UiRequestError>,
    },
    GithubLoginUrl {
        request: RequestIdentity,
        result: Result<String, UiRequestError>,
    },
    DatasetList {
        request: RequestIdentity,
        result: Result<Vec<DatasetSummary>, UiRequestError>,
    },
    SchemaSourceLoaded {
        request: RequestIdentity,
        result: Box<Result<DatasetMetadata, UiRequestError>>,
    },
    DatasetCreated {
        request: RequestIdentity,
        result: Box<Result<DatasetMetadata, UiRequestError>>,
    },
    DatasetLoaded {
        request: RequestIdentity,
        result: Box<Result<LoadedDataset, UiRequestError>>,
    },
    AdminLoaded {
        request: RequestIdentity,
        result: Box<Result<LoadedAdmin, UiRequestError>>,
    },
    AdminSaved {
        request: RequestIdentity,
        result: Box<Result<DatasetMetadata, UiRequestError>>,
    },
    DatasetRolesSaved {
        request: RequestIdentity,
        result: Box<Result<(DatasetUser, DatasetMetadata), UiRequestError>>,
    },
    ImagesLoaded {
        request: RequestIdentity,
        result: Result<ImageExplorerPage, UiRequestError>,
    },
    SnapshotsLoaded {
        request: RequestIdentity,
        result: Result<Vec<DatasetSnapshot>, UiRequestError>,
    },
    SnapshotCreated {
        request: RequestIdentity,
        result: Result<DatasetSnapshot, UiRequestError>,
    },
    SnapshotDownloaded {
        request: RequestIdentity,
        result: Result<SnapshotFile, UiRequestError>,
    },
    ImageLoaded {
        request: RequestIdentity,
        operation_id: u64,
        assignment: Option<Assignment>,
        result: Box<Result<Option<LoadedImage>, UiRequestError>>,
    },
    PreviousAssignmentLoaded {
        request: RequestIdentity,
        operation_id: u64,
        assignment: Option<Assignment>,
        result: Box<Result<LoadedImage, UiRequestError>>,
    },
    PrefetchLoaded {
        imbalance_limited: bool,
        request: RequestIdentity,
        operation_id: u64,
        assignment: Option<Assignment>,
        result: Box<Result<Option<LoadedImage>, UiRequestError>>,
    },
    PreparedReviewRevalidated {
        request: RequestIdentity,
        operation_id: u64,
        cached: Box<LoadedImage>,
        result: Box<Result<Option<labello_client::AssignmentRevalidation>, UiRequestError>>,
    },
    ReservationReleased {
        request: RequestIdentity,
        result: Result<(), UiRequestError>,
    },
    SaveFinished {
        request: RequestIdentity,
        operation_id: u64,
        assignment_id: AssignmentId,
        edit_generation: u64,
        completed: bool,
        result: Box<Result<ImageState, UiRequestError>>,
    },
    ReleaseFinished {
        request: RequestIdentity,
        operation_id: u64,
        assignment_id: AssignmentId,
        result: Result<(), UiRequestError>,
    },
    ReviewFinished {
        request: RequestIdentity,
        operation_id: u64,
        assignment_id: AssignmentId,
        phase: ReviewPhase,
        decision: labello_domain::ReviewDecision,
        result: Box<Result<ImageState, UiRequestError>>,
    },
    CorrectionFinished {
        request: RequestIdentity,
        operation_id: u64,
        assignment_id: AssignmentId,
        result: Result<(), UiRequestError>,
    },
    PersistenceFinished(Box<crate::persistence::PersistenceCompletion>),
    IngestJobLoaded {
        request: RequestIdentity,
        result: Result<IngestJob, UiRequestError>,
    },
    PresenceLoaded {
        request: RequestIdentity,
        result: Result<labello_client::ServerPresence, UiRequestError>,
    },
    PresenceVisibilityRegained,
    OverviewLoaded {
        request: RequestIdentity,
        result: Result<Vec<labello_client::DatasetStatistics>, UiRequestError>,
    },
    PreferencesLoaded {
        request: RequestIdentity,
        result: Result<(KeybindingSet, Vec<labello_client::LegacyKeybindings>), UiRequestError>,
    },
    WorkspaceStatisticsLoaded {
        request: RequestIdentity,
        activity: Box<labello_client::CurrentUserActivity>,
        result: Result<Option<DatasetStats>, UiRequestError>,
    },
    StatsLoaded {
        request: RequestIdentity,
        result: Result<DatasetStats, UiRequestError>,
    },
    AssignmentAvailabilityLoaded {
        request: RequestIdentity,
        result: Result<AssignmentAvailability, UiRequestError>,
        checked_assignments: Vec<AssignmentId>,
    },
    KeybindingsSaved {
        request: RequestIdentity,
        result: Result<KeybindingSet, UiRequestError>,
    },
    #[allow(
        dead_code,
        reason = "constructed only by asynchronous spawn paths on supported runtime targets"
    )]
    RequestFailed {
        request: RequestIdentity,
        error: String,
    },
    #[allow(
        dead_code,
        reason = "constructed by the browser-folder uploader only on wasm targets"
    )]
    FolderUploadProgress {
        request: RequestIdentity,
        progress: FolderUploadProgress,
    },
    #[allow(
        dead_code,
        reason = "constructed by the browser-folder uploader only on wasm targets"
    )]
    FolderUploadFinished {
        request: RequestIdentity,
        result: Result<String, String>,
    },
}

pub(crate) enum UiCommand {
    WorkflowHistory {
        request: RequestIdentity,
        dataset_id: DatasetId,
        selection: labello_domain::WorkflowSelection,
    },
    ReopenWorkItem {
        request: RequestIdentity,
        operation_id: u64,
        dataset_id: DatasetId,
        item: labello_client::AssignmentActionRequest,
    },
    LeaveWorkflow {
        request: RequestIdentity,
        dataset_id: DatasetId,
        selection: labello_domain::WorkflowSelection,
    },
    Prelabel {
        request: RequestIdentity,
        dataset_id: DatasetId,
        action: crate::prelabel_flow::PrelabelAction,
    },
    Inspect {
        request: RequestIdentity,
        action: crate::dataset_inspector::InspectorAction,
    },
    BuildInformation {
        request: RequestIdentity,
    },
    Export {
        request: RequestIdentity,
        dataset_id: DatasetId,
        action: crate::export_flow::ExportAction,
    },
    ImportCapabilities {
        request: ImportRequestIdentity,
    },
    CreateImport {
        request: ImportRequestIdentity,
        body: CreateImportRequest,
        idempotency_key: String,
    },
    GetImport {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
    },
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    RegisterImportFiles {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
        body: labello_client::RegisterImportFilesRequest,
        idempotency_key: String,
    },
    BrowseImportRoot {
        request: ImportRequestIdentity,
        root_id: String,
        body: labello_client::BrowseServerImportRootRequest,
    },
    BrowseImportSource {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
        body: labello_client::BrowseImportSourceRequest,
    },
    InspectYoloDescriptor {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
        descriptor_file_id: String,
        body: labello_client::InspectYoloDescriptorRequest,
    },
    SealImport {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
        body: labello_client::SealImportRequest,
        idempotency_key: String,
    },
    PreflightImport {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
        body: labello_client::StartImportPreflightRequest,
        idempotency_key: String,
    },
    UpdateImportPlan {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
        body: UpdateImportPlanRequest,
        idempotency_key: String,
    },
    ImportDiagnostics {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
        query: labello_client::ImportDiagnosticsQuery,
    },
    CommitImport {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
        body: labello_client::CommitImportRequest,
        idempotency_key: String,
    },
    CancelImport {
        request: ImportRequestIdentity,
        import_id: labello_domain::ImportId,
        idempotency_key: String,
    },
    Migration {
        request: RequestIdentity,
        dataset_id: DatasetId,
        image_id: ImageId,
        action: MigrationAction,
        idempotency_key: String,
    },
    InitializeSession {
        request: RequestIdentity,
    },
    Session {
        request: RequestIdentity,
    },
    LocalAdminLogin {
        request: RequestIdentity,
    },
    Logout {
        request: RequestIdentity,
    },
    GithubLogin {
        request: RequestIdentity,
        return_to: Option<String>,
    },
    DatasetList {
        request: RequestIdentity,
    },
    LoadSchemaSource {
        request: RequestIdentity,
        dataset_id: DatasetId,
    },
    CreateDataset {
        request: RequestIdentity,
        dataset_id: DatasetId,
        name: String,
        admin_user_id: UserId,
        schema_source_dataset_id: Option<DatasetId>,
        source_revision: Option<String>,
    },
    LoadDataset {
        request: RequestIdentity,
        dataset_id: DatasetId,
    },
    LoadAdmin {
        request: RequestIdentity,
        dataset_id: DatasetId,
    },
    SaveAdmin {
        request: RequestIdentity,
        expected_revision: String,
        metadata: DatasetMetadata,
    },
    SaveDatasetRoles {
        request: RequestIdentity,
        dataset_id: DatasetId,
        user_id: UserId,
        roles: Vec<DatasetRole>,
    },
    LoadImages {
        request: RequestIdentity,
        dataset_id: DatasetId,
        query: ImageExplorerQuery,
    },
    LoadSnapshots {
        request: RequestIdentity,
        dataset_id: DatasetId,
    },
    CreateSnapshot {
        request: RequestIdentity,
        dataset_id: DatasetId,
    },
    DownloadSnapshot {
        request: RequestIdentity,
        dataset_id: DatasetId,
        snapshot_id: String,
        path: String,
    },
    Ingest {
        request: RequestIdentity,
        dataset_id: DatasetId,
    },
    PollIngest {
        request: RequestIdentity,
        dataset_id: DatasetId,
        job_id: String,
    },
    Presence {
        request: RequestIdentity,
    },
    Overview {
        request: RequestIdentity,
    },
    Preferences {
        request: RequestIdentity,
        user_id: UserId,
    },
    Stats {
        request: RequestIdentity,
        dataset_id: DatasetId,
    },
    AssignmentAvailability {
        request: RequestIdentity,
        dataset_id: DatasetId,
        kind: AssignmentKind,
        checked_assignments: Vec<AssignmentId>,
    },
    SaveKeybindings {
        request: RequestIdentity,
        keybindings: KeybindingSet,
    },
    ClaimAssignment {
        request: RequestIdentity,
        operation_id: u64,
        dataset_id: DatasetId,
        task_id: TaskId,
        variant: labello_domain::WorkflowVariant,
        excluded_items: Vec<labello_domain::WorkflowItemRef>,
        kind: AssignmentKind,
        reclaim_assignment_id: Option<AssignmentId>,
    },
    PrefetchAssignment {
        request: RequestIdentity,
        operation_id: u64,
        dataset_id: DatasetId,
        task_id: TaskId,
        variant: labello_domain::WorkflowVariant,
        excluded_items: Vec<labello_domain::WorkflowItemRef>,
        kind: AssignmentKind,
    },
    RevalidatePreparedReview {
        request: RequestIdentity,
        operation_id: u64,
        dataset_id: DatasetId,
        cached: Box<LoadedImage>,
    },
    ReleaseReservation {
        request: RequestIdentity,
        dataset_id: DatasetId,
        assignment: Assignment,
    },
    ReloadAssignment {
        request: RequestIdentity,
        operation_id: u64,
        dataset_id: DatasetId,
        assignment: Assignment,
    },
    ReopenAssignment {
        request: RequestIdentity,
        operation_id: u64,
        dataset_id: DatasetId,
        assignment: Assignment,
    },
    SaveAnnotations {
        request: RequestIdentity,
        operation_id: u64,
        edit_generation: u64,
        dataset_id: DatasetId,
        assignment: Assignment,
        annotations: Vec<labello_domain::AnnotationVersion>,
        prelabel_evidence:
            std::collections::BTreeMap<AnnotationId, Box<labello_domain::PrelabelEvidence>>,
        persisted: BTreeSet<AnnotationId>,
        modified: BTreeSet<AnnotationId>,
        submit: bool,
        draft: Option<labello_client::SaveWorkflowDraftRequest>,
    },
    ReleaseAssignment {
        request: RequestIdentity,
        operation_id: u64,
        dataset_id: DatasetId,
        assignment: Assignment,
    },
    Review {
        request: RequestIdentity,
        operation_id: u64,
        dataset_id: DatasetId,
        assignment: Assignment,
        review: ReviewRecord,
        revision: Option<labello_domain::ReviewRevisionCommit>,
        missing_objects: Option<Box<labello_domain::MissingObjectRejection>>,
        phase: ReviewPhase,
    },
    Correction {
        request: RequestIdentity,
        operation_id: u64,
        dataset_id: DatasetId,
        assignment: Assignment,
        correction: labello_domain::ReviewCorrectionSubmission,
    },
}

impl UiCommand {
    pub(crate) fn invalidates_assignment_availability(&self) -> bool {
        matches!(
            self,
            Self::SaveAdmin { .. }
                | Self::SaveDatasetRoles { .. }
                | Self::Ingest { .. }
                | Self::Migration { .. }
                | Self::SaveAnnotations { submit: true, .. }
                | Self::Review { .. }
                | Self::Correction { .. }
        )
    }

    pub(crate) fn request(&self) -> &RequestIdentity {
        match self {
            Self::ImportCapabilities { .. }
            | Self::CreateImport { .. }
            | Self::GetImport { .. }
            | Self::RegisterImportFiles { .. }
            | Self::BrowseImportRoot { .. }
            | Self::BrowseImportSource { .. }
            | Self::InspectYoloDescriptor { .. }
            | Self::SealImport { .. }
            | Self::PreflightImport { .. }
            | Self::UpdateImportPlan { .. }
            | Self::ImportDiagnostics { .. }
            | Self::CommitImport { .. }
            | Self::CancelImport { .. } => panic!("import commands use import_request"),
            Self::Inspect { request, .. }
            | Self::BuildInformation { request }
            | Self::Export { request, .. }
            | Self::Prelabel { request, .. }
            | Self::InitializeSession { request }
            | Self::Session { request }
            | Self::LocalAdminLogin { request }
            | Self::Logout { request }
            | Self::GithubLogin { request, .. }
            | Self::LoadSchemaSource { request, .. }
            | Self::DatasetList { request }
            | Self::CreateDataset { request, .. }
            | Self::LoadDataset { request, .. }
            | Self::LoadAdmin { request, .. }
            | Self::SaveAdmin { request, .. }
            | Self::SaveDatasetRoles { request, .. }
            | Self::LoadImages { request, .. }
            | Self::LoadSnapshots { request, .. }
            | Self::CreateSnapshot { request, .. }
            | Self::DownloadSnapshot { request, .. }
            | Self::Ingest { request, .. }
            | Self::PollIngest { request, .. }
            | Self::Presence { request }
            | Self::Overview { request, .. }
            | Self::Preferences { request, .. }
            | Self::Stats { request, .. }
            | Self::AssignmentAvailability { request, .. }
            | Self::SaveKeybindings { request, .. }
            | Self::WorkflowHistory { request, .. }
            | Self::ReopenWorkItem { request, .. }
            | Self::LeaveWorkflow { request, .. }
            | Self::ClaimAssignment { request, .. }
            | Self::PrefetchAssignment { request, .. }
            | Self::RevalidatePreparedReview { request, .. }
            | Self::ReleaseReservation { request, .. }
            | Self::ReloadAssignment { request, .. }
            | Self::ReopenAssignment { request, .. }
            | Self::SaveAnnotations { request, .. }
            | Self::ReleaseAssignment { request, .. }
            | Self::Review { request, .. }
            | Self::Correction { request, .. }
            | Self::Migration { request, .. } => request,
        }
    }

    pub(crate) fn import_request(&self) -> Option<&ImportRequestIdentity> {
        match self {
            Self::ImportCapabilities { request }
            | Self::CreateImport { request, .. }
            | Self::GetImport { request, .. }
            | Self::RegisterImportFiles { request, .. }
            | Self::BrowseImportRoot { request, .. }
            | Self::BrowseImportSource { request, .. }
            | Self::InspectYoloDescriptor { request, .. }
            | Self::SealImport { request, .. }
            | Self::PreflightImport { request, .. }
            | Self::UpdateImportPlan { request, .. }
            | Self::ImportDiagnostics { request, .. }
            | Self::CommitImport { request, .. }
            | Self::CancelImport { request, .. } => Some(request),
            _ => None,
        }
    }

    pub(crate) fn import_activity(&self) -> Option<ImportActivity> {
        Some(match self {
            Self::ImportCapabilities { .. } => ImportActivity::CheckCapabilities,
            Self::CreateImport { .. } => ImportActivity::Create,
            Self::GetImport { .. } => ImportActivity::LoadStatus,
            Self::RegisterImportFiles { .. } => ImportActivity::RegisterFiles,
            Self::BrowseImportRoot { .. } => ImportActivity::BrowseRoot,
            Self::BrowseImportSource { .. } => ImportActivity::BrowseSource,
            Self::InspectYoloDescriptor { .. } => ImportActivity::InspectDescriptor,
            Self::SealImport { .. } => ImportActivity::Seal,
            Self::PreflightImport { .. } => ImportActivity::Preflight,
            Self::UpdateImportPlan { .. } => ImportActivity::UpdatePlan,
            Self::ImportDiagnostics { .. } => ImportActivity::LoadDiagnostics,
            Self::CommitImport { .. } => ImportActivity::Commit,
            Self::CancelImport { .. } => ImportActivity::Cancel,
            _ => return None,
        })
    }
}

impl UiMessage {
    pub(crate) fn requires_session_check(&self) -> bool {
        match self {
            Self::Inspected { result, .. } => result
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImportCapabilitiesLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImportJobLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            #[cfg(target_arch = "wasm32")]
            Self::ImportBrowserFilesSelected { .. } => false,
            Self::ImportFilesRegistered { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImportSourceBrowsed { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::YoloDescriptorInspected { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImportChunkUploaded { result, .. } => result.is_err(),
            Self::ImportSealed { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImportPlanUpdated { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImportDiagnosticsLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImportCommitted { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImportCancelled { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::MigrationFinished { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::DatasetList { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::SchemaSourceLoaded { result, .. } | Self::DatasetCreated { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::DatasetLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::AdminLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::AdminSaved { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::DatasetRolesSaved { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImagesLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::SnapshotsLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::SnapshotCreated { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::SnapshotDownloaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ImageLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::PreviousAssignmentLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::PrefetchLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::PreparedReviewRevalidated { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ReservationReleased { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::SaveFinished { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ReleaseFinished { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::ReviewFinished { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::CorrectionFinished { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::IngestJobLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::PresenceLoaded { result, .. } => result
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::OverviewLoaded { result, .. } => result
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::PreferencesLoaded { result, .. } => result
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::WorkspaceStatisticsLoaded { result, .. } => {
                result.as_ref().err().is_some_and(|e| e.unauthorized)
            }
            Self::StatsLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::WorkflowHistoryLoaded { result, .. } => result
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::AssignmentAvailabilityLoaded { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::KeybindingsSaved { result, .. } => result
                .as_ref()
                .as_ref()
                .err()
                .is_some_and(|error| error.unauthorized),
            Self::FolderUploadFinished { result, .. } => result.is_err(),
            _ => false,
        }
    }

    pub(crate) fn request(&self) -> Option<&RequestIdentity> {
        match self {
            Self::ImportCapabilitiesLoaded { .. }
            | Self::ImportJobLoaded { .. }
            | Self::ImportFilesRegistered { .. }
            | Self::ImportSourceBrowsed { .. }
            | Self::YoloDescriptorInspected { .. }
            | Self::ImportChunkUploaded { .. }
            | Self::ImportSealed { .. }
            | Self::ImportPlanUpdated { .. }
            | Self::ImportDiagnosticsLoaded { .. }
            | Self::ImportCommitted { .. }
            | Self::ImportCancelled { .. } => None,
            #[cfg(target_arch = "wasm32")]
            Self::ImportBrowserFilesSelected { .. } => None,
            Self::Inspected { request, .. }
            | Self::BuildInformationLoaded { request, .. }
            | Self::BuildInformationCopied { request, .. }
            | Self::ExportFinished { request, .. }
            | Self::PrelabelFinished { request, .. }
            | Self::SessionInitialized { request, .. }
            | Self::SessionLoaded { request, .. }
            | Self::LogoutFinished { request, .. }
            | Self::GithubLoginUrl { request, .. }
            | Self::DatasetList { request, .. }
            | Self::SchemaSourceLoaded { request, .. }
            | Self::DatasetCreated { request, .. }
            | Self::DatasetLoaded { request, .. }
            | Self::AdminLoaded { request, .. }
            | Self::AdminSaved { request, .. }
            | Self::DatasetRolesSaved { request, .. }
            | Self::ImagesLoaded { request, .. }
            | Self::SnapshotsLoaded { request, .. }
            | Self::SnapshotCreated { request, .. }
            | Self::SnapshotDownloaded { request, .. }
            | Self::ImageLoaded { request, .. }
            | Self::PreviousAssignmentLoaded { request, .. }
            | Self::PrefetchLoaded { request, .. }
            | Self::PreparedReviewRevalidated { request, .. }
            | Self::ReservationReleased { request, .. }
            | Self::SaveFinished { request, .. }
            | Self::ReleaseFinished { request, .. }
            | Self::ReviewFinished { request, .. }
            | Self::CorrectionFinished { request, .. }
            | Self::IngestJobLoaded { request, .. }
            | Self::PresenceLoaded { request, .. }
            | Self::OverviewLoaded { request, .. }
            | Self::PreferencesLoaded { request, .. }
            | Self::WorkspaceStatisticsLoaded { request, .. }
            | Self::StatsLoaded { request, .. }
            | Self::WorkflowHistoryLoaded { request, .. }
            | Self::AssignmentAvailabilityLoaded { request, .. }
            | Self::KeybindingsSaved { request, .. }
            | Self::MigrationFinished { request, .. }
            | Self::RequestFailed { request, .. } => Some(request),
            Self::BuildRefreshRequested
            | Self::BuildReloadPrepared { .. }
            | Self::PresenceVisibilityRegained
            | Self::PersistenceFinished(_)
            | Self::FolderUploadProgress { .. }
            | Self::FolderUploadFinished { .. } => None,
        }
    }

    pub(crate) fn import_request(&self) -> Option<&ImportRequestIdentity> {
        match self {
            Self::ImportCapabilitiesLoaded { request, .. }
            | Self::ImportJobLoaded { request, .. }
            | Self::ImportFilesRegistered { request, .. }
            | Self::ImportSourceBrowsed { request, .. }
            | Self::YoloDescriptorInspected { request, .. }
            | Self::ImportChunkUploaded { request, .. }
            | Self::ImportSealed { request, .. }
            | Self::ImportPlanUpdated { request, .. }
            | Self::ImportDiagnosticsLoaded { request, .. }
            | Self::ImportCommitted { request, .. }
            | Self::ImportCancelled { request, .. } => Some(request),
            #[cfg(target_arch = "wasm32")]
            Self::ImportBrowserFilesSelected { request, .. } => Some(request),
            _ => None,
        }
    }
}

#[derive(Debug)]
pub(crate) struct LoadedDataset {
    pub metadata: DatasetMetadata,
}

#[derive(Debug)]
pub(crate) struct LoadedAdmin {
    pub metadata: DatasetMetadata,
    pub users: Vec<DatasetUser>,
}

#[derive(Clone, Debug)]
pub(crate) struct LoadedImage {
    pub prepared_until: Option<web_time::Instant>,
    pub reasons: Vec<labello_client::WorkflowReasonEntry>,
    pub review_submitters: Vec<labello_client::ReviewSubmitter>,
    pub assignment: Assignment,
    pub queued: QueuedImage,
    pub annotations: Vec<labello_domain::AnnotationVersion>,
    pub state: ImageState,
    pub color_image: Option<std::sync::Arc<egui::ColorImage>>,
}

impl LoadedImage {
    pub(crate) fn prepared_lease_is_valid(&self) -> bool {
        self.prepared_until
            .is_none_or(|deadline| web_time::Instant::now() < deadline)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct FolderUploadProgress {
    pub uploaded_files: u32,
    pub total_files: u32,
    pub current_batch: u32,
    pub message: String,
}

impl FolderUploadProgress {
    pub(crate) fn fraction(&self) -> f32 {
        if self.total_files == 0 {
            0.0
        } else {
            (self.uploaded_files as f32 / self.total_files as f32).clamp(0.0, 1.0)
        }
    }

    pub(crate) fn label(&self) -> String {
        if self.total_files == 0 {
            self.message.clone()
        } else {
            format!(
                "{} of {} files - {}",
                self.uploaded_files, self.total_files, self.message
            )
        }
    }
}
