use std::collections::BTreeSet;

use eframe::egui;
use labello_client::{
    DatasetSummary, DatasetUser, ImportCapabilities, ImportFailure, ImportJob, ImportLifecycle,
    ImportPlan, ImportPreflightReport, ImportProfile, ImportProfileCapability, ImportProgress,
    ImportProgressPhase, ImportSourceCounts, ImportTransport, ImportTransportCapability,
};
use labello_domain::{
    AnnotationGeometry, AnnotationId, AnnotationOrigin, AnnotationType, AnnotationVersion,
    Assignment, AssignmentId, AssignmentKind, AssignmentStatus, BoundingBox, ClassId, ClassStats,
    CorrectionId, DatasetMetadata, DatasetRole, DatasetRoleAssignment, DatasetStats,
    HumanRevisionKind, ImageState, KeypointSpec, ManualBoxGuideMigration, MigrationCardinality,
    MigrationDisposition, MigrationDispositionStatus, MigrationHashContext, MigrationPass,
    MigrationPassId, MigrationSequence, MigrationTarget, MigrationTargetSetInitialization,
    ObjectGroupId, RevisionSource, SkeletonSpec, TaskId, TaskStats, ThroughputPoint, UserAccount,
    UserId, migration_target_set_hash,
};

use crate::{
    app::{AppView, CorrectionDraft, LabelloApp, PendingTransition, SetupSection},
    theme,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InspectorPreset {
    DatasetGallery,
    DatasetInspection,
    Annotation,
    AnnotationObjects,
    AnnotationOverview,
    ReviewObjects,
    ReviewOverview,
    OverlappingBoxes,
    OverlappingBoxesUnfiltered,
    PrelabelBoxes,
    Presence,
    PresenceFallback,
    Setup,
    About,
    BuildMismatch,
    BuildUnavailable,
    BuildUpdateFailed,
    Review,
    ReviewCorrection,
    ReviewInitialLoad,
    ReviewNextImage,
    MigrationNextImage,
    WorkflowChange,
    NavigationFailure,
    WorkflowReasons,
    WorkflowAvailability,
    WorkflowBoost,
    WorkflowClasses,
    Admin,
    PrelabelsDisabled,
    PrelabelsDisabledAnnotation,
    ExportSelection,
    ExportLoading,
    ExportReady,
    ExportBlocked,
    ExportRunning,
    ExportFailure,
    ExportSuccess,
    ExportRequestFailure,
    Statistics,
    StatisticsGlobal,
    GlobalShortcuts,
    StreakLit,
    DialogSettings,
    DialogTransition,
    DialogAdminDiscard,
    SetupFailure,
    AdminFailure,
    StatisticsFailure,
    AssignmentFailure,
    ImageFailure,
    ImportSource,
    ImportPreflight,
    ImportReady,
    ImportRunning,
    ImportFailure,
    ImportSuccess,
    ImportMultipleDescriptors,
    ImportYoloSplits,
    ImportServerFolderPicker,
    ImportServerDescriptorPicker,
    ImportPartialCategories,
    ImportRecoveryBlocked,
    MigrationObject,
    MigrationSingleOptional,
    MigrationExclusion,
    MigrationPass,
    MigrationFullImage,
    MigrationReview,
    MigrationReviewObject,
    MigrationReviewExcluded,
    MigrationCompanionAnnotation,
    MigrationDiscovery,
    MigrationDiscoveryReview,
    MigrationAnnotatedEdit,
    MigrationGuideDeleted,
    OverlayAnnotation,
    OverlayReview,
    OverlayCorrection,
    OverlayMigration,
}

impl InspectorPreset {
    pub const ALL: [Self; 80] = [
        Self::DatasetGallery,
        Self::DatasetInspection,
        Self::Annotation,
        Self::AnnotationObjects,
        Self::AnnotationOverview,
        Self::ReviewObjects,
        Self::ReviewOverview,
        Self::OverlappingBoxes,
        Self::OverlappingBoxesUnfiltered,
        Self::PrelabelBoxes,
        Self::Presence,
        Self::PresenceFallback,
        Self::Setup,
        Self::About,
        Self::BuildMismatch,
        Self::BuildUnavailable,
        Self::BuildUpdateFailed,
        Self::Review,
        Self::ReviewCorrection,
        Self::ReviewInitialLoad,
        Self::ReviewNextImage,
        Self::MigrationNextImage,
        Self::WorkflowChange,
        Self::NavigationFailure,
        Self::WorkflowReasons,
        Self::WorkflowAvailability,
        Self::WorkflowBoost,
        Self::WorkflowClasses,
        Self::Admin,
        Self::PrelabelsDisabled,
        Self::PrelabelsDisabledAnnotation,
        Self::ExportSelection,
        Self::ExportLoading,
        Self::ExportReady,
        Self::ExportBlocked,
        Self::ExportRunning,
        Self::ExportFailure,
        Self::ExportSuccess,
        Self::ExportRequestFailure,
        Self::Statistics,
        Self::StatisticsGlobal,
        Self::GlobalShortcuts,
        Self::StreakLit,
        Self::DialogSettings,
        Self::DialogTransition,
        Self::DialogAdminDiscard,
        Self::SetupFailure,
        Self::AdminFailure,
        Self::StatisticsFailure,
        Self::AssignmentFailure,
        Self::ImageFailure,
        Self::ImportSource,
        Self::ImportPreflight,
        Self::ImportReady,
        Self::ImportRunning,
        Self::ImportFailure,
        Self::ImportSuccess,
        Self::ImportMultipleDescriptors,
        Self::ImportYoloSplits,
        Self::ImportServerFolderPicker,
        Self::ImportServerDescriptorPicker,
        Self::ImportPartialCategories,
        Self::ImportRecoveryBlocked,
        Self::MigrationObject,
        Self::MigrationSingleOptional,
        Self::MigrationExclusion,
        Self::MigrationPass,
        Self::MigrationFullImage,
        Self::MigrationReview,
        Self::MigrationReviewObject,
        Self::MigrationReviewExcluded,
        Self::MigrationCompanionAnnotation,
        Self::MigrationDiscovery,
        Self::MigrationDiscoveryReview,
        Self::MigrationAnnotatedEdit,
        Self::MigrationGuideDeleted,
        Self::OverlayAnnotation,
        Self::OverlayReview,
        Self::OverlayCorrection,
        Self::OverlayMigration,
    ];

    pub const fn name(self) -> &'static str {
        match self {
            Self::DatasetGallery => "dataset-gallery",
            Self::DatasetInspection => "dataset-inspection",
            Self::Annotation => "annotation",
            Self::AnnotationObjects => "annotation-objects",
            Self::AnnotationOverview => "annotation-overview",
            Self::ReviewObjects => "review-objects",
            Self::ReviewOverview => "review-overview",
            Self::OverlappingBoxes => "overlapping-boxes",
            Self::OverlappingBoxesUnfiltered => "overlapping-boxes-unfiltered",
            Self::PrelabelBoxes => "prelabel-boxes",
            Self::Presence => "presence",
            Self::PresenceFallback => "presence-fallback",
            Self::Setup => "setup",
            Self::About => "about",
            Self::BuildMismatch => "build-mismatch",
            Self::BuildUnavailable => "build-unavailable",
            Self::BuildUpdateFailed => "build-update-failed",
            Self::Review => "review",
            Self::ReviewCorrection => "review-correction",
            Self::ReviewInitialLoad => "review-initial-load",
            Self::ReviewNextImage => "review-next-image",
            Self::MigrationNextImage => "migration-next-image",
            Self::WorkflowAvailability => "workflow-availability",
            Self::WorkflowBoost => "workflow-boost",
            Self::WorkflowClasses => "workflow-classes",
            Self::WorkflowChange => "workflow-change",
            Self::NavigationFailure => "navigation-failure",
            Self::WorkflowReasons => "workflow-reasons",
            Self::Admin => "admin",
            Self::PrelabelsDisabled => "prelabels-disabled",
            Self::PrelabelsDisabledAnnotation => "prelabels-disabled-annotation",
            Self::ExportSelection => "export-selection",
            Self::ExportLoading => "export-loading",
            Self::ExportReady => "export-ready",
            Self::ExportBlocked => "export-blocked",
            Self::ExportRunning => "export-running",
            Self::ExportFailure => "export-failure",
            Self::ExportSuccess => "export-success",
            Self::ExportRequestFailure => "export-request-failure",

            Self::Statistics => "statistics",
            Self::StatisticsGlobal => "statistics-global",
            Self::GlobalShortcuts => "global-shortcuts",
            Self::StreakLit => "streak-lit",
            Self::DialogSettings => "dialog-settings",
            Self::DialogTransition => "dialog-transition",
            Self::DialogAdminDiscard => "dialog-admin-discard",
            Self::SetupFailure => "setup-failure",
            Self::AdminFailure => "admin-failure",
            Self::StatisticsFailure => "statistics-failure",
            Self::AssignmentFailure => "assignment-failure",
            Self::ImageFailure => "image-failure",
            Self::ImportSource => "import-source",
            Self::ImportPreflight => "import-preflight",
            Self::ImportReady => "import-ready",
            Self::ImportRunning => "import-running",
            Self::ImportFailure => "import-failure",
            Self::ImportSuccess => "import-success",
            Self::ImportMultipleDescriptors => "import-multiple-descriptors",
            Self::ImportYoloSplits => "import-yolo-splits",
            Self::ImportServerFolderPicker => "import-server-folder-picker",
            Self::ImportServerDescriptorPicker => "import-server-descriptor-picker",
            Self::ImportPartialCategories => "import-partial-categories",
            Self::ImportRecoveryBlocked => "import-recovery-blocked",
            Self::MigrationObject => "migration-object",
            Self::MigrationSingleOptional => "migration-single-optional",
            Self::MigrationExclusion => "migration-exclusion",
            Self::MigrationPass => "migration-pass",
            Self::MigrationFullImage => "migration-full-image",
            Self::MigrationReview => "migration-review",
            Self::MigrationReviewObject => "migration-review-object",
            Self::MigrationReviewExcluded => "migration-review-excluded",
            Self::MigrationCompanionAnnotation => "migration-companion-annotation",
            Self::MigrationDiscovery => "migration-discovery",
            Self::MigrationDiscoveryReview => "migration-discovery-review",
            Self::MigrationAnnotatedEdit => "migration-annotated-edit",
            Self::MigrationGuideDeleted => "migration-guide-deleted",
            Self::OverlayAnnotation => "overlay-annotation",
            Self::OverlayReview => "overlay-review",
            Self::OverlayCorrection => "overlay-correction",
            Self::OverlayMigration => "overlay-migration",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|preset| preset.name() == name)
    }
}

pub fn build(preset: InspectorPreset, ctx: &egui::Context) -> LabelloApp {
    let mut app = match preset {
        InspectorPreset::AnnotationObjects
        | InspectorPreset::AnnotationOverview
        | InspectorPreset::ReviewObjects
        | InspectorPreset::ReviewOverview => queue_work_preset(ctx, preset),
        InspectorPreset::ReviewInitialLoad
        | InspectorPreset::ReviewNextImage
        | InspectorPreset::MigrationNextImage => {
            let mut app = build(
                if preset == InspectorPreset::MigrationNextImage {
                    InspectorPreset::MigrationFullImage
                } else {
                    InspectorPreset::Review
                },
                ctx,
            );
            app.sync_review_selection();
            app.sync_manual_migration();
            app.sync_review_editor();
            if preset != InspectorPreset::ReviewInitialLoad {
                app.work.inspector_panel_collapsed = false;
                app.sync_workspace_bars();
            }
            if preset == InspectorPreset::ReviewInitialLoad {
                app.clear_current_image();
            } else {
                app.retire_current_image();
            }
            app.loading.image = true;
            app
        }
        InspectorPreset::OverlayAnnotation
        | InspectorPreset::OverlayReview
        | InspectorPreset::OverlayCorrection
        | InspectorPreset::OverlayMigration => overlay_preset(ctx, preset),
        InspectorPreset::DatasetGallery | InspectorPreset::DatasetInspection => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            app.prepare_inspection_preset(preset == InspectorPreset::DatasetInspection);
            app
        }
        InspectorPreset::Annotation => work_preset(AssignmentKind::Annotation, ctx),
        InspectorPreset::WorkflowClasses => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            let class_template = app.work.classes[0].clone();
            let task_template = app.work.tasks[0].clone();
            app.work.classes.clear();
            app.work.tasks.clear();
            for name in [
                "Ball",
                "GoalPost",
                "LSpot",
                "PenaltySpot",
                "Robot",
                "TSpot",
                "XSpot",
            ] {
                let mut class = class_template.clone();
                class.class_id = name.to_lowercase().into();
                class.name = name.into();
                let mut boxes = task_template.clone();
                boxes.task_id = format!("boxes:{}", class.class_id).into();
                boxes.name = name.into();
                boxes.class_ids = vec![class.class_id.clone()];
                if !matches!(name, "Ball" | "Robot") {
                    let mut migration = migration_target_workflow(
                        format!("skeleton:{}", class.class_id).into(),
                        boxes.task_id.clone(),
                    );
                    migration.class_ids = boxes.class_ids.clone();
                    migration.name = name.into();
                    app.work.tasks.push(migration);
                }
                app.work.classes.push(class);
                app.work.tasks.push(boxes);
            }
            app.work.selected_task_id = Some("boxes:ball".into());
            app.work.assignment = None;
            app
        }
        InspectorPreset::WorkflowBoost => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            let mut class = app.work.classes[0].clone();
            class.class_id = "goal-post".into();
            class.name = "Goal post".into();
            let mut task = app.work.tasks[0].clone();
            task.task_id = "goal-post-boxes".into();
            task.name = "Goal post boxes".into();
            task.class_ids = vec![class.class_id.clone()];
            app.datasets.stats.scoring_focus = Some(labello_domain::FocusWindow {
                rule_version: 1,
                boost_percent: 25,
                starts_at: labello_domain::now(),
                ends_at: labello_domain::now() + chrono::Duration::minutes(20),
                task_id: Some(task.task_id.clone()),
            });
            app.work.classes.push(class);
            app.work.tasks.push(task);
            app
        }
        InspectorPreset::OverlappingBoxes | InspectorPreset::OverlappingBoxesUnfiltered => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            let mut duplicate = app.work.annotations[0].clone();
            duplicate.annotation_id = "zz_duplicate".into();
            if let AnnotationGeometry::BoundingBox(bounds) = &mut duplicate.geometry {
                bounds.x += 0.005;
            }
            app.work.annotations.push(duplicate);
            let state = app.work.current_state.as_mut().unwrap();
            state.bounding_box_visibility = Some(labello_domain::BoundingBoxVisibility {
                iou_threshold: if preset == InspectorPreset::OverlappingBoxes {
                    0.9
                } else {
                    1.0
                },
            });
            for annotation in &app.work.annotations {
                state
                    .annotations
                    .insert(annotation.annotation_id.clone(), vec![annotation.clone()]);
                app.work
                    .persisted_annotations
                    .insert(annotation.annotation_id.clone());
            }
            app
        }
        InspectorPreset::PrelabelBoxes => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            let annotation = app.work.annotations.remove(0);
            app.work.persisted_annotations.clear();
            app.work.selected_annotation = None;
            app.work.current.as_mut().unwrap().prelabels = [0.2, 0.7]
                .into_iter()
                .enumerate()
                .map(|(index, x)| labello_domain::PrelabelSuggestion {
                    evidence: None,
                    suggestion_id: format!("synthetic-box-{index}"),
                    config_id: "synthetic-box-model".into(),
                    task_id: annotation.task_id.clone(),
                    class_id: annotation.class_id.clone(),
                    confidence: 0.9 - index as f32 * 0.1,
                    geometry: AnnotationGeometry::BoundingBox(BoundingBox {
                        x,
                        y: 0.3,
                        width: 0.15,
                        height: 0.25,
                    }),
                })
                .collect();
            app.sync_prelabel_review();
            app
        }
        InspectorPreset::WorkflowAvailability => {
            use labello_domain::WorkflowUnavailableReason as R;
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            app.clear_current_image();
            let template = app.work.tasks[0].clone();
            app.work.tasks.clear();
            for (index, (name, reason)) in [
                ("Balance limit", R::BalanceLimit),
                ("Review disabled", R::ReviewDisabled),
                ("Empty dataset", R::EmptyDataset),
                ("Annotation finished", R::AnnotationFinished),
                ("Awaiting submissions", R::NothingAwaitingReview),
                ("Assigned to others", R::ClaimedByOthers),
                ("Review revision", R::ReviewRevision),
                ("Excluded imports", R::ImportExcluded),
                ("Review complete", R::ReviewFinalized),
                ("Mixed restrictions", R::Unavailable),
            ]
            .into_iter()
            .enumerate()
            {
                let mut task = template.clone();
                task.task_id = TaskId::from(format!("reason_{index}"));
                task.name = name.into();
                app.work
                    .availability
                    .tasks
                    .insert(task.task_id.clone(), false);
                app.work
                    .availability
                    .reasons
                    .insert(task.task_id.clone(), reason);
                app.work.tasks.push(task);
            }
            app.work.selected_task_id = Some(app.work.tasks[0].task_id.clone());
            app.work.availability.dataset_id = Some(app.config.dataset_id.clone());
            app.work.availability.kind = Some(AssignmentKind::Annotation);
            app.work.availability.resolved = true;
            app
        }
        InspectorPreset::Presence | InspectorPreset::PresenceFallback => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            let avatar = (preset == InspectorPreset::Presence).then(|| {
                ctx.load_texture(
                    "presence-fixture",
                    egui::ColorImage::new(
                        [2, 2],
                        vec![
                            theme::ACCENT,
                            theme::TEXT_MUTED,
                            theme::TEXT_MUTED,
                            theme::ACCENT,
                        ],
                    ),
                    Default::default(),
                )
            });
            ctx.data_mut(|data| data.insert_temp(egui::Id::new(("github-avatar", 42_u64)), avatar));
            app.runtime.presence.value = Some(labello_client::ServerPresence {
                users: vec![
                    labello_client::PresentUser {
                        user_id: app.config.user_id.clone(),
                        github_login: Some("demo-annotator".into()),
                        github_user_id: Some("42".into()),
                        datasets: vec![labello_client::PresenceDataset {
                            dataset_id: "demo".into(),
                            name: "Robot match footage".into(),
                        }],
                    },
                    labello_client::PresentUser {
                        user_id: "local_reviewer".into(),
                        github_login: None,
                        github_user_id: None,
                        datasets: vec![labello_client::PresenceDataset {
                            dataset_id: "other".into(),
                            name: "Another dataset".into(),
                        }],
                    },
                ],
            });
            app
        }
        InspectorPreset::Setup => setup_preset(),
        InspectorPreset::About | InspectorPreset::BuildUnavailable => {
            let mut app = setup_preset();
            app.setup.section = SetupSection::About;
            app.builds.web =
                labello_client::BuildIdentity::from_metadata(Some("v1.2.3"), Some(&"a".repeat(40)));
            app.builds.server = (preset == InspectorPreset::About).then(|| app.builds.web.clone());
            app.builds.checked = true;
            app
        }
        InspectorPreset::BuildUpdateFailed => {
            let mut app = setup_preset();
            app.setup.section = SetupSection::About;
            app.builds.web =
                labello_client::BuildIdentity::from_metadata(Some("v1.2.3"), Some(&"a".repeat(40)));
            app.builds.server = Some(labello_client::BuildIdentity::from_metadata(
                Some("v1.2.4"),
                Some(&"b".repeat(40)),
            ));
            app.builds.checked = true;
            app.set_build_reload_adapter(crate::BuildReloadAdapter {
                prepare: std::rc::Rc::new(|_, _| Box::pin(async { Err("The builds still differ after an update attempt. Retry when deployment is complete.".into()) })),
                navigate: std::rc::Rc::new(|| Ok(())),
            });
            app.builds.reload.target = app.builds.server.clone();
            app.builds.reload.phase = crate::build_information::ReloadPhase::Failed(
                "The builds still differ after an update attempt. Retry when deployment is complete.".into());
            app
        }
        InspectorPreset::BuildMismatch => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            app.builds.web =
                labello_client::BuildIdentity::from_metadata(Some("v1.2.3"), Some(&"a".repeat(40)));
            app.builds.server = Some(labello_client::BuildIdentity::from_metadata(
                Some("v1.2.4"),
                Some(&"b".repeat(40)),
            ));
            app.builds.checked = true;
            app
        }
        InspectorPreset::Review => work_preset(AssignmentKind::Review, ctx),
        InspectorPreset::NavigationFailure => {
            let mut app = queue_work_preset(ctx, InspectorPreset::ReviewOverview);
            app.work.workflow.navigation_error = Some("Could not return to the previous item. Another worker has changed or reviewed this history item.".into());
            app
        }
        InspectorPreset::WorkflowChange => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            app.runtime.notice = Some(format!(
                "Workflow changed from Vehicle boxes (Vehicle) to {}.",
                app.workflow_identity_label(app.selected_task().unwrap())
            ));
            app.work.workflow.change_notice = app.runtime.notice.clone();
            app
        }
        InspectorPreset::WorkflowReasons => {
            let mut app = work_preset(AssignmentKind::Review, ctx);
            let assignment = app.work.assignment.as_ref().unwrap();
            let reason = labello_domain::WorkflowReason {
                image_id: assignment.image_id.clone(),
                event_id: labello_domain::EventId::from("synthetic-reason"),
                event_sequence: 1,
                actor_user_id: UserId::from("synthetic-reviewer"),
                timestamp: labello_domain::now(),
                action: labello_domain::WorkflowReasonAction::ReviewerCorrection,
                review_decision: None,
                task_id: Some(assignment.task_id.clone()),
                annotation_id: Some(app.work.annotations[0].annotation_id.clone()),
                object_group_id: None,
                text: Some(
                    "The box cuts off the left foot. Extend it to include the full person, without including the person beside them.".into(),
                ),
                category: None,
                current_round: true,
                current_exclusion: false,
                superseded: false,
            };
            let mut historical = reason.clone();
            historical.current_round = false;
            historical.event_sequence = 1;
            historical.review_decision = Some(labello_domain::ReviewDecision::Approved);
            historical.action = labello_domain::WorkflowReasonAction::ReviewComment;
            historical.text =
                Some("Earlier synthetic explanation, retained as historical context.".into());
            let mut rejection = reason;
            rejection.event_sequence = 2;
            rejection.action = labello_domain::WorkflowReasonAction::ReviewComment;
            rejection.review_decision = Some(labello_domain::ReviewDecision::Rejected);
            app.install_reason_notice(
                vec![historical, rejection]
                    .into_iter()
                    .map(|reason| labello_client::WorkflowReasonEntry {
                        reason,
                        author: Some(labello_client::WorkflowReasonAuthor {
                            github_login: Some("example-reviewer".into()),
                            github_user_id: None,
                        }),
                    })
                    .collect(),
            );
            app
        }
        InspectorPreset::ReviewCorrection => {
            let mut app = work_preset(AssignmentKind::Review, ctx);
            app.work.tasks[0].review.allow_reviewer_corrections = true;
            let annotation = app.work.annotations[0].clone();
            app.work.correction_draft = Some(CorrectionDraft {
                correction_id: CorrectionId::from("cor_inspector"),
                annotation_id: annotation.annotation_id,
                expected_version: annotation.version,
                original_geometry: annotation.geometry,
                edited_geometry: AnnotationGeometry::BoundingBox(BoundingBox {
                    x: 0.24,
                    y: 0.18,
                    width: 0.34,
                    height: 0.58,
                }),
                reason: "Tightened the box around the visible person.".to_string(),
                geometry_history: Vec::new(),
                selected_keypoint: None,
            });
            app
        }
        InspectorPreset::Admin => admin_preset(),
        InspectorPreset::PrelabelsDisabled => {
            let mut app = admin_preset();
            app.auth.prelabel_available = false;
            app.admin.section = crate::app::AdminSection::Automation;
            app
        }
        InspectorPreset::PrelabelsDisabledAnnotation => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            app.auth.prelabel_available = false;
            app.work.inspector_panel_collapsed = false;
            app
        }
        InspectorPreset::ExportSelection => export_preset(preset),
        InspectorPreset::ExportLoading => export_preset(preset),
        InspectorPreset::ExportReady => export_preset(preset),
        InspectorPreset::ExportBlocked => export_preset(preset),
        InspectorPreset::ExportRunning => export_preset(preset),
        InspectorPreset::ExportFailure => export_preset(preset),
        InspectorPreset::ExportSuccess => export_preset(preset),
        InspectorPreset::ExportRequestFailure => export_preset(preset),

        InspectorPreset::Statistics => statistics_preset(),
        InspectorPreset::StatisticsGlobal => {
            let mut app = statistics_preset();
            let rows = ["Training", "Validation"]
                .into_iter()
                .map(|name| labello_client::DatasetStatistics {
                    dataset_id: labello_domain::DatasetId::from(name.to_lowercase()),
                    name: name.into(),
                    tasks: app.work.tasks.clone(),
                    classes: app.work.classes.clone(),
                    imbalance: None,
                    stats: app.datasets.stats.clone(),
                })
                .collect::<Vec<_>>();
            app.datasets.overview.scope = crate::statistics::StatisticsScope::All;
            app.datasets.overview.total =
                labello_domain::aggregate_statistics(rows.iter().map(|row| &row.stats));
            app.datasets.overview.rows = rows;
            app.datasets.overview.completed = Some(web_time::Instant::now());
            app
        }
        InspectorPreset::GlobalShortcuts => {
            let mut app = setup_preset();
            app.open_shortcut_settings();
            let mut bindings = app.work.keybindings.clone();
            bindings.pan_drag_modifier = labello_domain::PanDragModifier::Alt;
            app.auth
                .preferences
                .legacy
                .push(labello_client::LegacyKeybindings {
                    dataset_id: labello_domain::DatasetId::from("training"),
                    name: "Training".into(),
                    bindings,
                });
            app
        }
        InspectorPreset::StreakLit => {
            let mut app = statistics_preset();
            let people = app.datasets.stats.contributors.as_mut().unwrap();
            let person = people.get_mut(&UserId::from("contributor_4")).unwrap();
            for day in person.history.iter_mut().rev().take(3) {
                day.labeled = 20;
            }
            let person = person.clone();
            people.insert(app.config.user_id.clone(), person);
            app
        }
        InspectorPreset::DialogSettings => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            app.open_shortcut_settings();
            app
        }
        InspectorPreset::DialogTransition => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            app.work.pending_transition = Some(PendingTransition::View(AppView::Review));
            app
        }
        InspectorPreset::DialogAdminDiscard => {
            let mut app = admin_preset();
            app.datasets.admin_config.as_mut().unwrap().name = "Staged dataset name".to_string();
            app.admin.confirm_discard = true;
            app
        }
        InspectorPreset::SetupFailure => {
            let mut app = setup_preset();
            app.datasets.summaries.clear();
            app.datasets.summaries_error = Some("Dataset catalog is unavailable".to_string());
            app
        }
        InspectorPreset::AdminFailure => {
            let mut app = admin_preset();
            app.datasets.admin_config = None;
            app.datasets.admin_baseline = None;
            app.admin.load_error = Some("Admin configuration is unavailable".to_string());
            app
        }
        InspectorPreset::StatisticsFailure => {
            let mut app = setup_preset();
            app.open_statistics();
            app.datasets.stats_error = Some("Statistics service is unavailable".to_string());
            app
        }
        InspectorPreset::AssignmentFailure => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            app.work.assignment = None;
            app.loading.saving = true;
            clear_image(&mut app);
            app.runtime.error = Some("Could not claim an assignment".to_string());
            app
        }
        InspectorPreset::ImageFailure => {
            let mut app = work_preset(AssignmentKind::Annotation, ctx);
            clear_image(&mut app);
            app.runtime.error = Some("The assignment preview could not be decoded".to_string());
            app
        }
        InspectorPreset::ImportSource => import_preset(crate::import_flow::ImportScreen::Source),
        InspectorPreset::ImportPreflight => {
            import_preset(crate::import_flow::ImportScreen::Preflight)
        }
        InspectorPreset::ImportReady => import_preset(crate::import_flow::ImportScreen::Ready),
        InspectorPreset::ImportRunning => import_preset(crate::import_flow::ImportScreen::Running),
        InspectorPreset::ImportFailure => import_preset(crate::import_flow::ImportScreen::Failure),
        InspectorPreset::ImportSuccess => import_preset(crate::import_flow::ImportScreen::Success),
        InspectorPreset::ImportMultipleDescriptors => import_multiple_descriptors_preset(),
        InspectorPreset::ImportYoloSplits => import_yolo_splits_preset(),
        InspectorPreset::ImportServerFolderPicker => import_server_folder_picker_preset(),
        InspectorPreset::ImportServerDescriptorPicker => import_server_descriptor_picker_preset(),
        InspectorPreset::ImportPartialCategories => import_partial_categories_preset(),
        InspectorPreset::ImportRecoveryBlocked => import_recovery_blocked_preset(),
        InspectorPreset::MigrationObject => migration_preset(ctx, MigrationPreset::Object),
        InspectorPreset::MigrationSingleOptional => {
            migration_preset(ctx, MigrationPreset::SingleOptional)
        }
        InspectorPreset::MigrationExclusion => migration_preset(ctx, MigrationPreset::Exclusion),
        InspectorPreset::MigrationPass => migration_preset(ctx, MigrationPreset::Pass),
        InspectorPreset::MigrationFullImage => migration_preset(ctx, MigrationPreset::FullImage),
        InspectorPreset::MigrationReview => migration_preset(ctx, MigrationPreset::Review),
        InspectorPreset::MigrationReviewObject | InspectorPreset::MigrationReviewExcluded => {
            let mut app = build(InspectorPreset::MigrationReview, ctx);
            let task = app.selected_task().unwrap().clone();
            let assignment = app.work.assignment.clone().unwrap();
            let state = app.work.current_state.as_mut().unwrap();
            let index = usize::from(preset == InspectorPreset::MigrationReviewExcluded);
            let target = state.review_object_targets(&task).unwrap()[index].clone();
            state.review_assignment_contexts.clear();
            state.workflow_assignments.insert(
                assignment.assignment_id.clone(),
                labello_domain::WorkflowAssignmentContext {
                    item: labello_domain::WorkflowItem::from_review_target(&target),
                    task_fingerprint: labello_domain::workflow_task_fingerprint(&task),
                    overview_fingerprint: None,
                    review_target: Some(target),
                    review_exception: false,
                    source_assignment_id: None,
                },
            );
            app.install_workflow_item();
            app.work.inspector_panel_collapsed = true;
            app.work.workflow_panel_collapsed = true;
            return app;
        }
        InspectorPreset::MigrationCompanionAnnotation => migration_companion_annotation_preset(ctx),
        InspectorPreset::MigrationDiscovery => migration_discovery_preset(ctx, false),
        InspectorPreset::MigrationDiscoveryReview => migration_discovery_preset(ctx, true),
        InspectorPreset::MigrationAnnotatedEdit => migration_preset(ctx, MigrationPreset::Pass),
        InspectorPreset::MigrationGuideDeleted => migration_deleted_guide_preset(ctx),
    };
    if app.view == AppView::Review {
        let task = app.selected_task().cloned();
        let assignment = app.work.assignment.clone();
        if let (Some(task), Some(assignment), Some(state)) =
            (task, assignment, app.work.current_state.as_mut())
        {
            for annotation in &app.work.annotations {
                state
                    .annotations
                    .entry(annotation.annotation_id.clone())
                    .or_insert_with(|| vec![annotation.clone()]);
            }
            if task.manual_box_guide_migration.is_some() {
                let target_set_hash = state.migration_target_sets[&task.task_id]
                    .target_set_hash
                    .clone();
                let state_hash = state.current_migration_state_hash(&task.task_id).unwrap();
                state.migration_confirmations.insert(
                    task.task_id.clone(),
                    labello_domain::MigrationConfirmation {
                        task_id: task.task_id.clone(),
                        confirmation_hash: labello_domain::migration_confirmation_hash(
                            &target_set_hash,
                            &state_hash,
                        )
                        .unwrap(),
                        target_set_hash,
                        state_hash,
                        actor_user_id: app.config.user_id.clone(),
                        timestamp: timestamp(),
                    },
                );
            }
            let submitter = labello_domain::UserId::from("synthetic-submitter");
            if let Some(confirmation) = state.migration_confirmations.get_mut(&task.task_id) {
                confirmation.actor_user_id = submitter.clone();
            }
            app.work.review_submitters = vec![labello_client::ReviewSubmitter {
                image_id: assignment.image_id.clone(),
                task_id: task.task_id.clone(),
                user_id: submitter.clone(),
                github_login: Some("example-submitter".into()),
                github_user_id: Some("42".into()),
            }];
            let avatar = ctx.load_texture(
                "review-submitter-fixture",
                egui::ColorImage::new(
                    [2, 2],
                    vec![
                        theme::ACCENT,
                        theme::TEXT_MUTED,
                        theme::TEXT_MUTED,
                        theme::ACCENT,
                    ],
                ),
                Default::default(),
            );
            ctx.data_mut(|data| {
                data.insert_temp(egui::Id::new(("github-avatar", 42_u64)), Some(avatar))
            });
            let round = labello_domain::ReviewRound {
                event_id: "inspector-submission".into(),
                event_sequence: state.current_sequence,
                submitted_by: submitter,
            };
            state
                .review_rounds
                .insert(task.task_id.clone(), round.clone());
            state.review_assignment_contexts.insert(
                assignment.assignment_id.clone(),
                labello_domain::ReviewAssignmentContext {
                    assignment_id: assignment.assignment_id.clone(),
                    source_assignment_id: None,
                    decision_revision: false,
                    round,
                    target_fingerprint: state.review_target_fingerprint(&task),
                    targets: state.review_targets(&task).unwrap(),
                    task,
                    superseded_review_ids: Vec::new(),
                },
            );
            if let Some(draft) = &app.work.correction_draft {
                app.work.review_corrections.editor =
                    state.current_annotation(&draft.annotation_id).cloned();
            }
        }
    }
    app
}

fn import_multiple_descriptors_preset() -> LabelloApp {
    let mut app = import_preset(crate::import_flow::ImportScreen::Configure);
    app.import.profile = ImportProfile::CocoKeypointsGtV1;
    app.import.registered_paths = vec![
        crate::import_flow::RegisteredImportPath {
            client_file_id: "browser-instances".to_string(),
            file_id: "file-instances".to_string(),
            relative_path: "release/annotations/instances_train.json".to_string(),
        },
        crate::import_flow::RegisteredImportPath {
            client_file_id: "browser-keypoints".to_string(),
            file_id: "file-keypoints".to_string(),
            relative_path: "release/annotations/person_keypoints_train.json".to_string(),
        },
        crate::import_flow::RegisteredImportPath {
            client_file_id: "browser-image".to_string(),
            file_id: "file-image-root".to_string(),
            relative_path: "release/train/frame-001.jpg".to_string(),
        },
    ];
    app.import.descriptors = vec![
        crate::import_flow::ImportDescriptorDraft {
            descriptor_file_id: "file-instances".to_string(),
            kind: labello_client::ImportDescriptorKind::CocoInstances,
            image_root_file_id: "file-image-root".to_string(),
            pairing_group: "people-train".to_string(),
            ..Default::default()
        },
        crate::import_flow::ImportDescriptorDraft {
            descriptor_file_id: "file-keypoints".to_string(),
            kind: labello_client::ImportDescriptorKind::CocoKeypoints,
            image_root_file_id: "file-image-root".to_string(),
            pairing_group: "people-train".to_string(),
            ..Default::default()
        },
    ];
    app
}

fn import_yolo_splits_preset() -> LabelloApp {
    let mut app = import_preset(crate::import_flow::ImportScreen::Configure);
    app.import.profile = ImportProfile::UltralyticsYoloDetectV1;
    app.import.registered_paths = vec![crate::import_flow::RegisteredImportPath {
        client_file_id: "browser-yaml".to_string(),
        file_id: "file-yaml".to_string(),
        relative_path: "release/dataset.yaml".to_string(),
    }];
    app.import.descriptors = vec![crate::import_flow::ImportDescriptorDraft {
        descriptor_file_id: "file-yaml".to_string(),
        kind: labello_client::ImportDescriptorKind::YoloDataset,
        release: "v1".to_string(),
        ..Default::default()
    }];
    app.import.yolo_inspected_descriptor_file_id = Some("file-yaml".to_string());
    app.import.yolo_splits = ["train", "val", "test"]
        .into_iter()
        .map(|name| crate::import_flow::ImportYoloSplitDraft {
            name: name.to_string(),
            usable: true,
            selected: true,
            issue: None,
        })
        .collect();
    app
}

fn import_server_folder_picker_preset() -> LabelloApp {
    let mut app = import_preset(crate::import_flow::ImportScreen::Source);
    app.import.transport = ImportTransport::ServerDirectory;
    app.import.server_root_id = "staging".to_string();
    app.import.source_picker = crate::import_flow::ImportSourcePickerState {
        target: Some(crate::import_flow::ImportSourcePickerTarget::DatasetFolder),
        page: Some(labello_client::ImportBrowsePage {
            relative_path: String::new(),
            entries: ["release-2025", "release-2026"]
                .into_iter()
                .map(|name| labello_client::ImportBrowseEntry {
                    name: name.to_string(),
                    relative_path: name.to_string(),
                    kind: labello_client::ImportBrowseEntryKind::Directory,
                    file_id: None,
                })
                .collect(),
            next_offset: None,
        }),
        ..Default::default()
    };
    app
}

fn import_server_descriptor_picker_preset() -> LabelloApp {
    let mut app = import_yolo_splits_preset();
    app.import.transport = ImportTransport::ServerDirectory;
    app.import.server_root_id = "staging".to_string();
    app.import.server_relative_path = "release-2026".to_string();
    app.import.source_picker = crate::import_flow::ImportSourcePickerState {
        target: Some(crate::import_flow::ImportSourcePickerTarget::Descriptor(0)),
        page: Some(labello_client::ImportBrowsePage {
            relative_path: "release-2026".to_string(),
            entries: vec![labello_client::ImportBrowseEntry {
                name: "dataset.yaml".to_string(),
                relative_path: "release-2026/dataset.yaml".to_string(),
                kind: labello_client::ImportBrowseEntryKind::File,
                file_id: Some("file-yaml".to_string()),
            }],
            next_offset: None,
        }),
        ..Default::default()
    };
    app
}

fn import_recovery_blocked_preset() -> LabelloApp {
    let mut app = import_preset(crate::import_flow::ImportScreen::Preflight);
    app.import.recovery_contract_gap = true;
    app.import.recovery_import_id = "imp_inspector".to_string();
    app.import.categories.clear();
    app.import.plan = None;
    app
}

fn import_partial_categories_preset() -> LabelloApp {
    let mut app = import_preset(crate::import_flow::ImportScreen::Preflight);
    app.import
        .job
        .as_mut()
        .unwrap()
        .preflight_report
        .as_mut()
        .unwrap()
        .source
        .categories = 3;
    app.import.pending_plan_request = Some(labello_client::UpdateImportPlanRequest {
        category_mappings: Vec::new(),
        geometry_mappings: Vec::new(),
        task_mappings: Vec::new(),
        skeleton_mappings: Vec::new(),
        compatibility: Default::default(),
        acknowledgements: Vec::new(),
    });
    app
}

fn migration_deleted_guide_preset(ctx: &egui::Context) -> LabelloApp {
    let mut app = migration_preset(ctx, MigrationPreset::Object);
    let state = app.work.current_state.as_mut().unwrap();
    state
        .annotations
        .get_mut(&AnnotationId::from("guide-left"))
        .unwrap()
        .last_mut()
        .unwrap()
        .deleted = true;
    app.work.annotations = state.active_annotations().cloned().collect();
    app
}

fn import_preset(screen: crate::import_flow::ImportScreen) -> LabelloApp {
    let mut app = setup_preset();
    app.setup.section = SetupSection::Import;
    app.import.capabilities = Some(import_capabilities());
    app.import.open = true;
    app.import.screen = screen;
    app.import.destination_id = "wildlife-2026".to_string();
    app.import.destination_name = "Wildlife 2026".to_string();
    app.import.ground_truth = true;
    app.import.exhaustive = true;
    app.import.coverage_scope = "person".to_string();
    app.import.provenance = "Curated benchmark release".to_string();
    if screen != crate::import_flow::ImportScreen::Source {
        app.import.profile = ImportProfile::CocoInstancesGtV1;
        app.import.descriptors = vec![crate::import_flow::ImportDescriptorDraft::default()];
    }
    app.import.descriptors[0].descriptor_file_id = "file-annotations".to_string();
    app.import.descriptors[0].image_root_file_id = "file-image-root".to_string();
    if screen != crate::import_flow::ImportScreen::Source {
        app.import.job = Some(import_job(screen));
    }
    if screen == crate::import_flow::ImportScreen::Running {
        app.import.busy = true;
        app.import.poll_after =
            Some(web_time::Instant::now() + web_time::Duration::from_secs(3600));
        app.import
            .active_operations
            .insert(u64::MAX, crate::app::ImportActivity::Commit);
    }
    if matches!(
        screen,
        crate::import_flow::ImportScreen::Preflight
            | crate::import_flow::ImportScreen::Ready
            | crate::import_flow::ImportScreen::Running
            | crate::import_flow::ImportScreen::Failure
            | crate::import_flow::ImportScreen::Success
    ) {
        app.import.categories = vec![crate::import_flow::ImportCategoryDraft {
            selected: true,
            source_category_key: "wildlife:v1:17".to_string(),
            source_category_id: "17".to_string(),
            source_name: "Person".to_string(),
            class_id: "person".to_string(),
            class_name: "Person".to_string(),
            class_color: "#5eead4".to_string(),
            bounding_box_task_id: "bounding_box:person".to_string(),
            bounding_box_task_name: "Person bounding boxes".to_string(),
            skeleton_task_id: "skeleton:person".to_string(),
            skeleton_task_name: "Person skeletons".to_string(),
            source_skeleton: None,
            direct_geometry: vec![labello_client::ImportGeometryKind::BoundingBox],
            geometry_mappings: Vec::new(),
            task_mappings: Vec::new(),
            skeleton_mappings: Vec::new(),
            workflow_intent: labello_client::ImportWorkflowIntent::AuthoritativeGroundTruth,
            target_keypoint_names: String::new(),
        }];
    }
    if matches!(
        screen,
        crate::import_flow::ImportScreen::Ready | crate::import_flow::ImportScreen::Success
    ) {
        app.import.normalize_mapping_draft();
        let accepted_request = app.import_plan_request();
        app.import.accepted_plan_request = Some(accepted_request.clone());
        app.import.plan = Some(ImportPlan {
            import_id: labello_domain::ImportId::from("imp_inspector"),
            source_fingerprint: "source-inspector".to_string(),
            plan_hash: "plan-inspector".to_string(),
            commit_ready: true,
            blocking_diagnostic_codes: Vec::new(),
            required_acknowledgement_codes: Vec::new(),
            report: import_report(),
            source_categories: Vec::new(),
            accepted_request: Some(accepted_request),
        });
    }
    app
}

fn import_capabilities() -> ImportCapabilities {
    ImportCapabilities {
        available: true,
        profiles: vec![
            ImportProfileCapability {
                profile: ImportProfile::CocoInstancesGtV1,
                enabled: true,
                display_name: "COCO instances".to_string(),
                profile_version: 1,
            },
            ImportProfileCapability {
                profile: ImportProfile::CocoKeypointsGtV1,
                enabled: true,
                display_name: "COCO keypoints".to_string(),
                profile_version: 1,
            },
        ],
        transports: vec![
            ImportTransportCapability {
                transport: ImportTransport::BrowserFolder,
                enabled: true,
                resumable: true,
            },
            ImportTransportCapability {
                transport: ImportTransport::ServerDirectory,
                enabled: true,
                resumable: true,
            },
        ],
        server_roots: vec![labello_client::ServerImportRoot {
            root_id: "staging".to_string(),
            display_name: "Staging datasets".to_string(),
        }],
        schema_version: labello_domain::SCHEMA_VERSION,
        parser_version: "import-parser-v1".to_string(),
        tool_version: "inspector".to_string(),
        manual_box_guide_migration: true,
        ..Default::default()
    }
}

fn import_job(screen: crate::import_flow::ImportScreen) -> ImportJob {
    let lifecycle = match screen {
        crate::import_flow::ImportScreen::Preflight | crate::import_flow::ImportScreen::Ready => {
            ImportLifecycle::AwaitingDecision
        }
        crate::import_flow::ImportScreen::Running => ImportLifecycle::Building,
        crate::import_flow::ImportScreen::Failure => ImportLifecycle::Failed,
        crate::import_flow::ImportScreen::Success => ImportLifecycle::Succeeded,
        _ => ImportLifecycle::Uploading,
    };
    ImportJob {
        import_id: labello_domain::ImportId::from("imp_inspector"),
        owner_user_id: UserId::from("demo_user"),
        destination_dataset_id: labello_domain::DatasetId::from("wildlife-2026"),
        destination_name: "Wildlife 2026".to_string(),
        profile: ImportProfile::CocoInstancesGtV1,
        transport: ImportTransport::BrowserFolder,
        lifecycle,
        progress: ImportProgress {
            phase: if lifecycle == ImportLifecycle::Building {
                ImportProgressPhase::Build
            } else {
                ImportProgressPhase::Preflight
            },
            registered_files: 126,
            uploaded_files: 126,
            total_files: 126,
            accepted_bytes: 48_000_000,
            total_bytes: 48_000_000,
            processed_images: 64,
            total_images: 120,
            processed_objects: 418,
            total_objects: 900,
        },
        failure: (screen == crate::import_flow::ImportScreen::Failure).then(|| ImportFailure {
            code: "source_descriptor_invalid".to_string(),
            phase: ImportProgressPhase::Preflight,
            safe_summary: "The selected descriptor did not match the chosen profile.".to_string(),
            retryable: true,
        }),
        source_fingerprint: Some("source-inspector".to_string()),
        plan_hash: (screen != crate::import_flow::ImportScreen::Preflight)
            .then(|| "plan-inspector".to_string()),
        preflight_report: Some(import_report()),
        can_cancel: !matches!(screen, crate::import_flow::ImportScreen::Success),
        created_at: timestamp(),
        updated_at: timestamp(),
        expires_at: None,
        recovery: None,
    }
}

fn import_report() -> ImportPreflightReport {
    ImportPreflightReport {
        source_fingerprint: "source-inspector".to_string(),
        source: ImportSourceCounts {
            files: 126,
            bytes: 48_000_000,
            descriptors: 1,
            splits: 2,
            images: 120,
            categories: 1,
            objects: 900,
            keypoints: 0,
        },
        geometry: labello_client::ImportGeometryCounts {
            direct: 894,
            clipped: 6,
            skipped: 0,
            ..Default::default()
        },
        output: labello_client::ImportOutputEstimate {
            classes: 1,
            tasks: 1,
            annotations: 900,
            events: 120,
            ..Default::default()
        },
        diagnostics: vec![labello_client::ImportDiagnosticSummary {
            code: "geometry_clipped".to_string(),
            severity: labello_client::ImportDiagnosticSeverity::WarningRequiresAck,
            source_profile: ImportProfile::CocoInstancesGtV1,
            count: 6,
            safe_summary: "Some boxes extend beyond image bounds and will be clipped.".to_string(),
            impact: labello_client::ImportDiagnosticImpact {
                requires_acknowledgement: true,
                ..Default::default()
            },
            examples: Vec::new(),
        }],
        required_acknowledgements: 1,
        ..Default::default()
    }
}

#[derive(Clone, Copy)]
enum MigrationPreset {
    Object,
    SingleOptional,
    Exclusion,
    Pass,
    FullImage,
    Review,
}

fn migration_preset(ctx: &egui::Context, preset: MigrationPreset) -> LabelloApp {
    let mut app = work_preset(
        if matches!(preset, MigrationPreset::Review) {
            AssignmentKind::Review
        } else {
            AssignmentKind::Annotation
        },
        ctx,
    );
    let guide_task_id = TaskId::from("bounding_box:person");
    let target_task_id = TaskId::from("skeleton:person");
    app.work.tasks.push(migration_target_workflow(
        target_task_id.clone(),
        guide_task_id.clone(),
    ));
    if matches!(preset, MigrationPreset::SingleOptional) {
        app.work.tasks.last_mut().unwrap().skeleton = Some(SkeletonSpec {
            keypoints: vec![KeypointSpec {
                name: "center".to_string(),
                required: false,
            }],
            edges: Vec::new(),
            allow_hidden: true,
            allow_absent: true,
        });
    }
    app.work.tasks.extend([
        inspector_workflow(
            "bounding_box:person_cleanup",
            "Imported person bounding-box cleanup",
            AnnotationType::BoundingBox,
        ),
        inspector_workflow(
            "skeleton:person_refinement",
            "Detailed person pose refinement",
            AnnotationType::Skeleton,
        ),
        inspector_workflow(
            "bounding_box:person_occluded",
            "Occluded person bounding boxes",
            AnnotationType::BoundingBox,
        ),
    ]);
    app.work.selected_task_id = Some(target_task_id.clone());
    app.work.tool = crate::app::Tool::Keypoints;
    app.work.assignment.as_mut().unwrap().task_id = target_task_id.clone();
    let image_id = app.work.current.as_ref().unwrap().image.image_id.clone();
    let mut targets = vec![
        MigrationTarget {
            object_group_id: ObjectGroupId::from("group-left"),
            guide_annotation_id: AnnotationId::from("guide-left"),
            reserved_skeleton_annotation_id: AnnotationId::from("skeleton-left"),
            sequence_index: 0,
        },
        MigrationTarget {
            object_group_id: ObjectGroupId::from("group-right"),
            guide_annotation_id: AnnotationId::from("guide-right"),
            reserved_skeleton_annotation_id: AnnotationId::from("skeleton-right"),
            sequence_index: 1,
        },
    ];
    if matches!(preset, MigrationPreset::SingleOptional) {
        targets.truncate(1);
    }
    let target_hash = migration_target_set_hash(
        &MigrationHashContext {
            dataset_id: &app.config.dataset_id,
            image_id: &image_id,
            guide_task_id: &guide_task_id,
            target_task_id: &target_task_id,
        },
        &targets,
    )
    .unwrap();
    let mut state = ImageState::new(image_id.clone());
    for (index, target) in targets.iter().enumerate() {
        let guide = guide_annotation(target, index);
        state
            .annotations
            .insert(guide.annotation_id.clone(), vec![guide]);
    }
    state.migration_target_sets.insert(
        target_task_id.clone(),
        MigrationTargetSetInitialization {
            dataset_id: app.config.dataset_id.clone(),
            guide_task_id,
            target_task_id: target_task_id.clone(),
            target_set_hash: target_hash.clone(),
            targets: targets.clone(),
        },
    );
    let resolved = matches!(
        preset,
        MigrationPreset::Pass | MigrationPreset::FullImage | MigrationPreset::Review
    );
    state.migration_dispositions.insert(
        target_task_id.clone(),
        targets
            .iter()
            .enumerate()
            .map(|(index, target)| {
                let status = if resolved && index == 0 {
                    let skeleton = skeleton_annotation(target, &target_task_id);
                    state
                        .annotations
                        .insert(skeleton.annotation_id.clone(), vec![skeleton]);
                    MigrationDispositionStatus::Annotated {
                        skeleton_annotation_id: target.reserved_skeleton_annotation_id.clone(),
                        skeleton_version: 1,
                    }
                } else if resolved {
                    MigrationDispositionStatus::Excluded {
                        exclusion: labello_domain::MigrationExclusion {
                            reason: labello_domain::MigrationExclusionReason::ObjectNotPresent,
                            event_id: labello_domain::EventId::from("evt-exclusion"),
                            actor_user_id: app.config.user_id.clone(),
                            timestamp: timestamp(),
                            note: Some("The source box covers a reflection.".to_string()),
                        },
                    }
                } else {
                    MigrationDispositionStatus::Pending
                };
                (
                    target.object_group_id.clone(),
                    MigrationDisposition {
                        disposition_version: 1,
                        status,
                    },
                )
            })
            .collect(),
    );
    if matches!(preset, MigrationPreset::Pass) {
        let state_hash = state.current_migration_state_hash(&target_task_id).unwrap();
        let pass_id = MigrationPassId::from("pass-inspector");
        state.migration_passes.insert(
            pass_id.clone(),
            MigrationPass {
                pass_id: pass_id.clone(),
                assignment_id: app.work.assignment.as_ref().unwrap().assignment_id.clone(),
                task_id: target_task_id.clone(),
                expected_target_set_hash: target_hash,
                starting_state_hash: state_hash,
                actor_user_id: app.config.user_id.clone(),
                started_at: timestamp(),
                items: Vec::new(),
            },
        );
        app.work.migration.active_pass_id = Some(pass_id);
    }
    app.work.current_state = Some(state.clone());
    app.work.annotations = state.active_annotations().cloned().collect();
    app.work.migration.cursor = state
        .migration_cursor(&target_task_id, app.work.migration.active_pass_id.as_ref())
        .ok();
    if matches!(preset, MigrationPreset::Exclusion) {
        app.work.migration.exclusion_reason =
            labello_domain::MigrationExclusionReason::InsufficientVisibleFeatures;
        app.work.migration.exclusion_note = "Only a small occluded region is visible.".to_string();
    }
    if matches!(preset, MigrationPreset::Review) {
        app.work.migration.review_index = 1;
    }
    app
}

fn migration_companion_annotation_preset(ctx: &egui::Context) -> LabelloApp {
    let mut app = work_preset(AssignmentKind::Annotation, ctx);
    let annotation = &mut app.work.annotations[0];
    annotation.geometry = AnnotationGeometry::BoundingBox(BoundingBox {
        x: 0.7,
        y: 0.7,
        width: 0.15,
        height: 0.15,
    });
    annotation.revision_source = labello_domain::RevisionSource::MigrationSkeleton {
        annotation_id: "discovered-skeleton".into(),
        version: 1,
    };
    let state = app.work.current_state.as_mut().unwrap();
    state.migration_companions.insert(
        "discovered-skeleton".into(),
        labello_domain::MigrationCompanion {
            migration_task_id: "skeleton:person".into(),
            guide_task_id: annotation.task_id.clone(),
            class_id: annotation.class_id.clone(),
            skeleton_annotation_id: "discovered-skeleton".into(),
            skeleton_version: 1,
            box_annotation_id: annotation.annotation_id.clone(),
            box_version: annotation.version,
        },
    );
    state
        .annotations
        .insert(annotation.annotation_id.clone(), vec![annotation.clone()]);
    let mut source = annotation.clone();
    source.annotation_id = "discovered-skeleton".into();
    source.task_id = "skeleton:person".into();
    source.annotation_type = AnnotationType::Skeleton;
    source.revision_source = labello_domain::RevisionSource::Human {
        action: labello_domain::HumanRevisionKind::Authored,
    };
    source.geometry = AnnotationGeometry::Skeleton(labello_domain::SkeletonGeometry {
        keypoints: vec![labello_domain::KeypointAnnotation {
            name: "center".into(),
            state: labello_domain::KeypointState::Visible,
            point: Some(labello_domain::NormalizedPoint { x: 0.775, y: 0.775 }),
        }],
    });
    state
        .annotations
        .insert(source.annotation_id.clone(), vec![source]);
    app.work.selected_annotation = Some(annotation.annotation_id.clone());
    app
}

fn migration_discovery_preset(ctx: &egui::Context, review: bool) -> LabelloApp {
    let mut app = migration_preset(ctx, MigrationPreset::FullImage);
    let task_id = app.work.selected_task_id.clone().unwrap();
    let state = app.work.current_state.as_mut().unwrap();
    let target = state.migration_target_sets[&task_id].targets[0].clone();
    let mut skeleton = skeleton_annotation(&target, &task_id);
    skeleton.annotation_id = AnnotationId::from("discovered-object-1");
    skeleton.object_group_id = None;
    let set = state.migration_target_sets.get_mut(&task_id).unwrap();
    set.targets.clear();
    set.target_set_hash = migration_target_set_hash(
        &MigrationHashContext {
            dataset_id: &app.config.dataset_id,
            image_id: &state.image_id,
            guide_task_id: &set.guide_task_id,
            target_task_id: &task_id,
        },
        &[],
    )
    .unwrap();
    state
        .migration_dispositions
        .get_mut(&task_id)
        .unwrap()
        .clear();
    state.annotations.clear();
    state
        .annotations
        .insert(skeleton.annotation_id.clone(), vec![skeleton.clone()]);
    let mut unpositioned = skeleton.clone();
    unpositioned.annotation_id = AnnotationId::from("discovered-object-2");
    if let AnnotationGeometry::Skeleton(geometry) = &mut unpositioned.geometry {
        for keypoint in &mut geometry.keypoints {
            keypoint.state = labello_domain::KeypointState::Absent;
            keypoint.point = None;
        }
    }
    state
        .annotations
        .insert(unpositioned.annotation_id.clone(), vec![unpositioned]);
    app.work.annotations = state.active_annotations().cloned().collect();
    app.work.migration.cursor = Some(labello_domain::MigrationCursor::FullImage);
    if review {
        app.view = AppView::Review;
        app.work.assignment.as_mut().unwrap().kind = AssignmentKind::Review;
    }
    app
}

fn migration_target_workflow(
    task_id: TaskId,
    guide_task_id: TaskId,
) -> labello_domain::TaskDefinition {
    labello_domain::TaskDefinition {
        task_id,
        name: "Person skeleton migration".to_string(),
        annotation_type: AnnotationType::Skeleton,
        class_ids: vec![ClassId::from("person")],
        instructions: labello_domain::TutorialContent {
            title: "Place a skeleton for each imported box".to_string(),
            example_text: "Use the canonical box as a guide.".to_string(),
            example_images: Vec::new(),
        },
        skeleton: Some(SkeletonSpec {
            keypoints: ["head", "left_hand", "right_hand", "left_foot", "right_foot"]
                .into_iter()
                .map(|name| KeypointSpec {
                    name: name.to_string(),
                    required: name == "head",
                })
                .collect(),
            edges: Vec::new(),
            allow_hidden: true,
            allow_absent: true,
        }),
        review: Default::default(),
        prelabel_config_ids: Vec::new(),
        manual_box_guide_migration: Some(ManualBoxGuideMigration {
            guide_task_id,
            cardinality: MigrationCardinality::ExactlyOne,
            allow_exclusion: true,
            sequence: MigrationSequence::ImportedSpatialOrderV1,
        }),
        enabled: true,
    }
}

fn inspector_workflow(
    task_id: &str,
    name: &str,
    annotation_type: AnnotationType,
) -> labello_domain::TaskDefinition {
    let skeleton = (annotation_type == AnnotationType::Skeleton).then(|| SkeletonSpec {
        keypoints: ["head", "left_shoulder", "right_shoulder"]
            .into_iter()
            .map(|name| KeypointSpec {
                name: name.to_string(),
                required: name == "head",
            })
            .collect(),
        edges: Vec::new(),
        allow_hidden: true,
        allow_absent: true,
    });
    labello_domain::TaskDefinition {
        task_id: TaskId::from(task_id),
        name: name.to_string(),
        annotation_type,
        class_ids: vec![ClassId::from("person")],
        instructions: labello_domain::TutorialContent {
            title: name.to_string(),
            example_text: "Inspector-only workflow used to exercise workflow navigation."
                .to_string(),
            example_images: Vec::new(),
        },
        skeleton,
        review: Default::default(),
        prelabel_config_ids: Vec::new(),
        manual_box_guide_migration: None,
        enabled: true,
    }
}

fn guide_annotation(target: &MigrationTarget, index: usize) -> AnnotationVersion {
    AnnotationVersion {
        annotation_id: target.guide_annotation_id.clone(),
        version: 1,
        object_group_id: Some(target.object_group_id.clone()),
        origin: AnnotationOrigin::native(),
        task_id: TaskId::from("bounding_box:person"),
        class_id: ClassId::from("person"),
        annotation_type: AnnotationType::BoundingBox,
        revision_source: RevisionSource::Human {
            action: HumanRevisionKind::Authored,
        },
        geometry: AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.12 + index as f32 * 0.48,
            y: 0.18,
            width: 0.26,
            height: 0.62,
        }),
        author_user_id: UserId::from("import"),
        created_at: timestamp(),
        updated_at: timestamp(),
        deleted: false,
    }
}

fn skeleton_annotation(target: &MigrationTarget, task_id: &TaskId) -> AnnotationVersion {
    AnnotationVersion {
        annotation_id: target.reserved_skeleton_annotation_id.clone(),
        version: 1,
        object_group_id: Some(target.object_group_id.clone()),
        origin: AnnotationOrigin::native(),
        task_id: task_id.clone(),
        class_id: ClassId::from("person"),
        annotation_type: AnnotationType::Skeleton,
        revision_source: RevisionSource::Human {
            action: HumanRevisionKind::Authored,
        },
        geometry: AnnotationGeometry::Skeleton(labello_domain::SkeletonGeometry {
            keypoints: vec![labello_domain::KeypointAnnotation {
                name: "head".to_string(),
                state: labello_domain::KeypointState::Visible,
                point: Some(labello_domain::NormalizedPoint { x: 0.25, y: 0.25 }),
            }],
        }),
        author_user_id: UserId::from("demo_user"),
        created_at: timestamp(),
        updated_at: timestamp(),
        deleted: false,
    }
}

fn work_preset(kind: AssignmentKind, ctx: &egui::Context) -> LabelloApp {
    let view = match kind {
        AssignmentKind::Annotation => AppView::Annotate,
        AssignmentKind::Review => AppView::Review,
        AssignmentKind::LegacyAdjudication => unreachable!("historical assignment kind"),
    };
    let mut app = LabelloApp {
        view,
        ..Default::default()
    };
    seed_dataset(&mut app);
    let image_id = app.work.current.as_ref().unwrap().image.image_id.clone();
    app.work.current_state = Some(ImageState::new(image_id.clone()));
    app.work.current_texture = Some(ctx.load_texture(
        "inspector-preview",
        preview_image(),
        egui::TextureOptions::LINEAR,
    ));
    app.work.assignment = Some(Assignment {
        assignment_id: AssignmentId::from("asg_inspector"),
        image_id,
        task_id: TaskId::from("bounding_box:person"),
        assigned_to: app.config.user_id.clone(),
        kind,
        status: AssignmentStatus::Active,
        expires_at: None,
        created_at: timestamp(),
        updated_at: timestamp(),
    });
    let annotation = sample_annotation();
    app.work
        .persisted_annotations
        .insert(annotation.annotation_id.clone());
    app.work.selected_annotation = Some(annotation.annotation_id.clone());
    app.work.annotations = vec![annotation];
    app
}

fn setup_preset() -> LabelloApp {
    let mut app = LabelloApp::default();
    seed_dataset(&mut app);
    app.view = AppView::Setup;
    app
}

fn admin_preset() -> LabelloApp {
    let mut app = setup_preset();
    app.view = AppView::Admin;
    app
}

fn statistics_preset() -> LabelloApp {
    let mut app = setup_preset();
    app.open_statistics();
    app.datasets.stats = DatasetStats {
        scoring_version: Some(1),
        scoring_focus: None,
        total_images: 24,
        completed_tasks: 18,
        pending_tasks: 0,
        in_progress_tasks: 0,
        awaiting_review_tasks: 4,
        needs_correction_tasks: 2,
        per_task: [(
            TaskId::from("bounding_box:person"),
            TaskStats {
                completed: 18,
                pending: 0,
                in_progress: 0,
                awaiting_review: 4,
                needs_correction: 2,
                provenance: Default::default(),
                migration: Default::default(),
            },
        )]
        .into(),
        per_class: [(
            ClassId::from("person"),
            ClassStats {
                annotations: 31,
                completed_tasks: 18,
                provenance: Default::default(),
            },
        )]
        .into(),
        throughput: vec![
            ThroughputPoint {
                day: "2026-07-22".to_string(),
                annotations: 9,
                reviews: 5,
            },
            ThroughputPoint {
                day: "2026-07-23".to_string(),
                annotations: 13,
                reviews: 8,
            },
            ThroughputPoint {
                day: "2026-07-24".to_string(),
                annotations: 11,
                reviews: 10,
            },
        ],
        provenance: Default::default(),
        migration: Default::default(),
        import_coverage: Default::default(),
        assignment_balance: None,
        contributors: Some(
            (0..5)
                .map(|index| {
                    let user_id = UserId::from(format!("contributor_{index}"));
                    let history = (0..40)
                        .map(|day| {
                            let activity = [1, 0, 1, 3, 0, 0, 2][(39 - day) as usize % 7];
                            labello_domain::ContributorDay {
                                score: labello_domain::ScoreDay {
                                    labels: ((index + 1) * 6 * activity) as u64,
                                    labeling: ((index + 1) * 6 * activity * 2200) as i64,
                                    reviewing: ((5 - index) * 2 * activity * 600) as i64,
                                    deductions: (usize::from(index > 0) * activity * 1000) as i64,
                                    corrections: 0,
                                },
                                day: (labello_domain::now().date_naive()
                                    - chrono::Days::new(39 - day))
                                .to_string(),
                                labeled: (index + 1) * 3 * activity,
                                reviewed: (5 - index) * 2 * activity,
                                accepted: (index + 1) * 2 * activity,
                                rejected: usize::from(index > 0) * activity,
                            }
                        })
                        .collect();
                    (
                        user_id,
                        labello_domain::ContributorStats {
                            display_name: [
                                "Alexandra Long Contributor Name",
                                "Sam",
                                "Robin",
                                "Charlie",
                                "Taylor",
                            ][index]
                                .into(),
                            history,
                            ..Default::default()
                        },
                    )
                })
                .collect(),
        ),
    };
    app.datasets.last_stats_completion =
        Some(web_time::Instant::now() + web_time::Duration::from_secs(100 * 365 * 24 * 60 * 60));
    app
}

fn seed_dataset(app: &mut LabelloApp) {
    let roles = vec![
        DatasetRole::Annotator,
        DatasetRole::Reviewer,
        DatasetRole::DataAdmin,
    ];
    let account = sample_account(app.config.user_id.clone());
    let mut metadata =
        DatasetMetadata::new(app.config.dataset_id.clone(), "Demo Dataset", timestamp());
    metadata.label_classes = app.work.classes.clone();
    metadata.tasks = app.work.tasks.clone();
    let image = app.work.current.as_ref().unwrap().image.clone();
    metadata.images.insert(image.image_id.clone(), image);
    metadata.role_assignments = vec![DatasetRoleAssignment {
        dataset_id: app.config.dataset_id.clone(),
        user_id: account.user_id.clone(),
        roles: roles.iter().cloned().collect::<BTreeSet<_>>(),
        assigned_at: timestamp(),
        assigned_by: Some(account.user_id.clone()),
    }];
    app.auth.account = Some(account.clone());
    app.auth.can_create_datasets = true;
    app.auth.checked = true;
    app.datasets.summaries = vec![DatasetSummary {
        dataset_id: app.config.dataset_id.clone(),
        name: metadata.name.clone(),
        roles: roles.clone(),
        total_images: metadata.images.len(),
    }];
    app.datasets.metadata = Some(metadata.clone());
    app.datasets.admin_config = Some(metadata.clone());
    app.datasets.admin_baseline = Some(metadata);
    app.datasets.users = vec![DatasetUser {
        account,
        roles: roles.clone(),
    }];
    app.datasets.users_baseline = app.datasets.users.clone();
}

fn sample_account(user_id: UserId) -> UserAccount {
    UserAccount {
        user_id,
        display_name: "Demo Annotator".to_string(),
        github_user_id: None,
        github_login: Some("demo-annotator".to_string()),
        created_at: timestamp(),
        updated_at: timestamp(),
    }
}

fn sample_annotation() -> AnnotationVersion {
    AnnotationVersion {
        annotation_id: AnnotationId::from("ann_inspector"),
        version: 1,
        object_group_id: None,
        origin: AnnotationOrigin::native(),
        task_id: TaskId::from("bounding_box:person"),
        class_id: ClassId::from("person"),
        annotation_type: AnnotationType::BoundingBox,
        revision_source: RevisionSource::Human {
            action: HumanRevisionKind::Authored,
        },
        geometry: AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.28,
            y: 0.2,
            width: 0.3,
            height: 0.54,
        }),
        author_user_id: UserId::from("demo_user"),
        created_at: timestamp(),
        updated_at: timestamp(),
        deleted: false,
    }
}

fn overlay_preset(ctx: &egui::Context, preset: InspectorPreset) -> LabelloApp {
    use labello_domain::{
        KeypointAnnotation, KeypointState, NormalizedPoint, SkeletonEdge, SkeletonGeometry,
    };
    let migration = preset == InspectorPreset::OverlayMigration;
    let review = matches!(
        preset,
        InspectorPreset::OverlayReview | InspectorPreset::OverlayCorrection
    );
    let mut app = if migration {
        migration_preset(ctx, MigrationPreset::Object)
    } else {
        work_preset(
            if review {
                AssignmentKind::Review
            } else {
                AssignmentKind::Annotation
            },
            ctx,
        )
    };
    let names = [
        "light_visible",
        "light_occluded",
        "dark_visible",
        "dark_occluded",
        "texture_visible",
        "texture_occluded",
        "not_present",
    ];
    let skeleton = SkeletonGeometry {
        keypoints: names
            .iter()
            .enumerate()
            .map(|(index, name)| KeypointAnnotation {
                name: (*name).into(),
                state: if index == 6 {
                    KeypointState::Absent
                } else if index % 2 == 0 {
                    KeypointState::Visible
                } else {
                    KeypointState::Hidden
                },
                point: (index < 6).then_some(NormalizedPoint {
                    x: 0.17 + (index / 2) as f32 / 3.0,
                    y: if index % 2 == 0 { 0.35 } else { 0.65 },
                }),
            })
            .collect(),
    };
    let spec = SkeletonSpec {
        keypoints: names
            .iter()
            .map(|name| KeypointSpec {
                name: (*name).into(),
                required: false,
            })
            .collect(),
        edges: [(0, 1), (2, 3), (4, 5)]
            .into_iter()
            .map(|(from, to)| SkeletonEdge {
                from: names[from].into(),
                to: names[to].into(),
            })
            .collect(),
        allow_hidden: true,
        allow_absent: true,
    };
    if migration {
        let task_id = app.work.selected_task_id.clone().unwrap();
        app.work
            .tasks
            .iter_mut()
            .find(|task| task.task_id == task_id)
            .unwrap()
            .skeleton = Some(spec);
        app.work.migration.draft_group = Some(ObjectGroupId::from("group-left"));
        app.work.migration.draft = Some(skeleton);
        app.work.migration.keypoint_index = 6;
    } else {
        let task_id = TaskId::from("skeleton:synthetic-overlay");
        let mut task = inspector_workflow(
            task_id.as_str(),
            "Synthetic overlay contrast",
            AnnotationType::Skeleton,
        );
        task.skeleton = Some(spec);
        task.review.allow_reviewer_corrections = true;
        app.work.tasks = vec![task];
        app.work.selected_task_id = Some(task_id.clone());
        app.work.assignment.as_mut().unwrap().task_id = task_id.clone();
        app.work.tool = crate::app::Tool::Keypoints;
        let annotation = &mut app.work.annotations[0];
        annotation.task_id = task_id.clone();
        annotation.annotation_type = AnnotationType::Skeleton;
        annotation.geometry = AnnotationGeometry::Skeleton(skeleton.clone());
        if preset == InspectorPreset::OverlayCorrection {
            app.work.correction_draft = Some(CorrectionDraft {
                correction_id: CorrectionId::from("synthetic-correction"),
                annotation_id: annotation.annotation_id.clone(),
                expected_version: annotation.version,
                original_geometry: annotation.geometry.clone(),
                edited_geometry: annotation.geometry.clone(),
                reason: String::new(),
                geometry_history: Vec::new(),
                selected_keypoint: Some(1),
            });
        } else if !review {
            app.work.active_skeleton = Some(annotation.annotation_id.clone());
            app.work.skeleton_keypoint_index = 6;
            let mut suggestion = skeleton;
            for keypoint in &mut suggestion.keypoints {
                if let Some(point) = &mut keypoint.point {
                    point.x += 0.08;
                }
            }
            app.work.current.as_mut().unwrap().prelabels =
                vec![labello_domain::PrelabelSuggestion {
                    evidence: None,
                    suggestion_id: "synthetic-overlay-suggestion".into(),
                    config_id: "synthetic-overlay-config".into(),
                    task_id,
                    class_id: ClassId::from("person"),
                    confidence: 0.9,
                    geometry: AnnotationGeometry::Skeleton(suggestion),
                }];
        }
    }
    let size = [600, 400];
    let mut image = egui::ColorImage::filled(size, egui::Color32::WHITE);
    for y in 0..size[1] {
        for x in 0..size[0] {
            image.pixels[y * size[0] + x] = if x < 200 {
                egui::Color32::WHITE
            } else if x < 400 {
                egui::Color32::BLACK
            } else if (x / 20 + y / 20) % 2 == 0 {
                egui::Color32::from_rgb(220, 220, 100)
            } else {
                egui::Color32::from_rgb(35, 35, 100)
            };
        }
    }
    app.work.current_texture = Some(ctx.load_texture(
        "synthetic-overlay-contrast",
        image,
        egui::TextureOptions::NEAREST,
    ));
    app
}

fn preview_image() -> egui::ColorImage {
    let size = [16, 10];
    let mut image = egui::ColorImage::filled(size, egui::Color32::from_rgb(38, 54, 74));
    for y in 0..size[1] {
        for x in 0..size[0] {
            image.pixels[y * size[0] + x] = if y > 6 {
                egui::Color32::from_rgb(56, 74, 66)
            } else if (x + y) % 5 == 0 {
                egui::Color32::from_rgb(72, 94, 118)
            } else {
                egui::Color32::from_rgb(40, 58, 80)
            };
        }
    }
    image
}

fn clear_image(app: &mut LabelloApp) {
    app.work.current = None;
    app.work.current_state = None;
    app.work.current_texture = None;
}

fn timestamp() -> labello_domain::Timestamp {
    "2026-07-24T12:00:00Z".parse().unwrap()
}

fn export_preset(preset: InspectorPreset) -> LabelloApp {
    use labello_client::{
        ExportBlocker, ExportCapabilities, ExportFailure, ExportJob, ExportPhase, ExportSummary,
    };
    use labello_domain::{
        ExportClassSelection, ExportOptions, ExportPolicyError, ExportProfile, ExportSplit,
    };
    let mut app = admin_preset();
    app.admin.section = crate::app::AdminSection::Export;
    let state = &mut app.admin.export;
    state.loaded = preset != InspectorPreset::ExportLoading;
    state.capabilities = Some(ExportCapabilities {
        available: true,
        limits: Default::default(),
    });
    if preset == InspectorPreset::ExportLoading {
        state.pending = Some((1, crate::export_flow::ExportAction::Load));
        return app;
    }
    if preset == InspectorPreset::ExportSelection {
        return app;
    }
    let metadata = app.datasets.admin_baseline.as_ref().unwrap();
    let task = metadata
        .tasks
        .iter()
        .find(|task| task.annotation_type == AnnotationType::BoundingBox)
        .unwrap();
    let class = metadata
        .label_classes
        .iter()
        .find(|class| task.allows_class(&class.class_id))
        .unwrap();
    let options = ExportOptions {
        class_order: None,
        profile: ExportProfile::UltralyticsYoloDetectV1,
        classes: BTreeSet::from([ExportClassSelection {
            task_id: task.task_id.clone(),
            class_id: class.class_id.clone(),
        }]),
        fallback_split: ExportSplit::Train,
        splits: labello_domain::ExportSplit::all(),
        split_choices: Default::default(),
    };
    let mut summary = ExportSummary {
        classes: options.class_mapping(metadata).unwrap(),
        included_images: 24,
        empty_images: 2,
        objects: 31,
        source_bytes: 16 * 1024 * 1024,
        omitted_images: 3,
        omission_counts: [(labello_domain::ExportOmissionReason::Unfinished, 3)].into(),
        ..Default::default()
    };
    let phase = match preset {
        InspectorPreset::ExportBlocked => {
            summary.blocking_images = 1;
            summary.blockers = vec![ExportBlocker {
                image_id: labello_domain::ImageId::from("synthetic-image-split-conflict"),
                reason: ExportFailure::Policy(ExportPolicyError::SplitConflict),
            }];
            ExportPhase::Blocked
        }
        InspectorPreset::ExportRunning => ExportPhase::Building,
        InspectorPreset::ExportFailure => ExportPhase::Failed,
        InspectorPreset::ExportSuccess => ExportPhase::Succeeded,
        _ => ExportPhase::Ready,
    };
    let at = timestamp();
    state.options = options.clone();
    state.selected = Some("synthetic-export-job".into());
    state.jobs = vec![ExportJob {
        job_id: "synthetic-export-job".into(),
        dataset_id: metadata.dataset_id.clone(),
        options,
        phase,
        summary: Some(summary),
        failure: (phase == ExportPhase::Failed).then_some(ExportFailure::Interrupted),
        created_at: at,
        updated_at: at,
        expires_at: at + chrono::Duration::hours(24),
        archive_bytes: (phase == ExportPhase::Succeeded).then_some(17 * 1024 * 1024),
        archive_blake3: None,
    }];
    if preset == InspectorPreset::ExportRequestFailure {
        state.error = Some("Export status is temporarily unavailable".into());
        state.retry = Some(crate::export_flow::ExportAction::Load);
    }
    app
}

fn queue_work_preset(ctx: &egui::Context, preset: InspectorPreset) -> LabelloApp {
    use labello_domain::{WorkflowItem, WorkflowObject, WorkflowVariant};
    let review = matches!(
        preset,
        InspectorPreset::ReviewObjects | InspectorPreset::ReviewOverview
    );
    let variant = if matches!(
        preset,
        InspectorPreset::AnnotationOverview | InspectorPreset::ReviewOverview
    ) {
        WorkflowVariant::Overview
    } else {
        WorkflowVariant::Objects
    };
    let mut app = build(
        if review {
            InspectorPreset::Review
        } else {
            InspectorPreset::Annotation
        },
        ctx,
    );
    let assignment = app.work.assignment.clone().expect("work preset assignment");
    let annotation = app
        .work
        .annotations
        .iter()
        .find(|a| a.task_id == assignment.task_id)
        .cloned()
        .expect("preset object");
    let task = app.selected_task().unwrap().clone();
    let state = app.work.current_state.as_mut().unwrap();
    state
        .annotations
        .insert(annotation.annotation_id.clone(), vec![annotation.clone()]);
    let item = if variant == WorkflowVariant::Overview {
        WorkflowItem::Overview
    } else {
        WorkflowItem::Object {
            object: WorkflowObject::Annotation {
                annotation_id: annotation.annotation_id.clone(),
            },
        }
    };
    let target = review.then(|| {
        if variant == WorkflowVariant::Objects {
            labello_domain::ReviewTarget::AnnotationVersion {
                annotation_id: annotation.annotation_id.clone(),
                version: annotation.version,
            }
        } else {
            state
                .review_targets(&task)
                .unwrap()
                .into_iter()
                .find(|target| WorkflowItem::from_review_target(target) == WorkflowItem::Overview)
                .unwrap()
        }
    });
    state.workflow_assignments.insert(
        assignment.assignment_id.clone(),
        labello_domain::WorkflowAssignmentContext {
            item,
            task_fingerprint: labello_domain::workflow_task_fingerprint(&task),
            overview_fingerprint: None,
            review_target: target,
            review_exception: false,
            source_assignment_id: None,
        },
    );
    app.install_workflow_item();
    app.work.workflow_panel_collapsed = false;
    app.work.availability.dataset_id = Some(app.config.dataset_id.clone());
    app.work.availability.kind = Some(assignment.kind.clone());
    app.work.availability.resolved = true;
    app.work.availability.workflows = [WorkflowVariant::Objects, WorkflowVariant::Overview]
        .into_iter()
        .map(|variant| labello_domain::WorkflowAvailability {
            selection: labello_domain::WorkflowSelection {
                task_id: task.task_id.clone(),
                kind: assignment.kind.clone(),
                variant,
            },
            available: true,
            reason: None,
            split: true,
        })
        .collect();
    app
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preset_names_are_unique_and_round_trip() {
        let names = InspectorPreset::ALL
            .into_iter()
            .map(InspectorPreset::name)
            .collect::<BTreeSet<_>>();
        assert_eq!(names.len(), InspectorPreset::ALL.len());
        for preset in InspectorPreset::ALL {
            assert_eq!(InspectorPreset::from_name(preset.name()), Some(preset));
        }
    }

    #[test]
    fn every_preset_builds() {
        let ctx = egui::Context::default();
        for preset in InspectorPreset::ALL {
            let _ = build(preset, &ctx);
        }
    }

    #[test]
    fn specialized_presets_keep_their_required_state() {
        let ctx = egui::Context::default();
        let correction = build(InspectorPreset::ReviewCorrection, &ctx);
        assert!(correction.work.tasks[0].review.allow_reviewer_corrections);
        assert!(correction.work.correction_draft.is_some());

        let migration = build(InspectorPreset::MigrationObject, &ctx);
        assert_eq!(migration.workflow_choices().len(), 5);
        assert_eq!(
            migration
                .workflow_choices()
                .iter()
                .filter(|workflow| workflow.annotation_type == AnnotationType::BoundingBox)
                .count(),
            3
        );
        assert_eq!(
            migration
                .workflow_choices()
                .iter()
                .filter(|workflow| workflow.annotation_type == AnnotationType::Skeleton)
                .count(),
            2
        );

        let single_optional = build(InspectorPreset::MigrationSingleOptional, &ctx);
        let selected = single_optional.selected_task().unwrap();
        let skeleton = selected.skeleton.as_ref().unwrap();
        assert_eq!(skeleton.keypoints.len(), 1);
        assert_eq!(skeleton.keypoints[0].name, "center");
        assert!(!skeleton.keypoints[0].required);
        assert!(skeleton.allow_hidden);
        assert!(skeleton.allow_absent);
        assert_eq!(
            single_optional
                .work
                .current_state
                .as_ref()
                .unwrap()
                .migration_target_sets[&selected.task_id]
                .targets
                .len(),
            1
        );
        assert_eq!(
            migration.selected_workflow().unwrap().label(),
            "Person skeleton migration"
        );

        let statistics = build(InspectorPreset::Statistics, &ctx);
        assert!(
            statistics
                .datasets
                .last_stats_completion
                .unwrap()
                .checked_duration_since(web_time::Instant::now())
                > Some(web_time::Duration::from_secs(90 * 365 * 24 * 60 * 60))
        );
    }
}
