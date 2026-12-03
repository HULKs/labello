use schemars::JsonSchema;

#[derive(Deserialize, JsonSchema)]
pub(super) struct ImportPath {
    #[schemars(with = "String")]
    id: ImportId,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ImportEdit {
    revision: Option<String>,
    dataset_id: Option<String>,
    name: Option<String>,
    profile: Option<client::ImportProfile>,
    source: client::ImportSourceConfiguration,
    attestations: client::ImportAttestations,
    authority: Authority,
    #[serde(default)]
    class_authority: BTreeMap<String, Authority>,
    mappings: Option<client::UpdateImportPlanRequest>,
    compatibility: Option<client::ImportCompatibilityPolicies>,
}

#[derive(Clone, Copy, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
enum Authority {
    Final,
    NeedsReview,
}

impl Authority {
    fn from_intent(intent: storage::ImportIntent) -> Self {
        match intent {
            storage::ImportIntent::AuthoritativeGroundTruth => Self::Final,
            _ => Self::NeedsReview,
        }
    }
    fn intent(self) -> storage::ImportIntent {
        match self {
            Self::Final => storage::ImportIntent::AuthoritativeGroundTruth,
            Self::NeedsReview => storage::ImportIntent::RequireApproval,
        }
    }
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct ImportDraft {
    version: u32,
    dataset_id: String,
    name: String,
    revision: String,
    accepted_hash: Option<String>,
    profile: client::ImportProfile,
    source: Option<client::ImportSourceConfiguration>,
    attestations: client::ImportAttestations,
    authority: Authority,
    class_authority: BTreeMap<String, Authority>,
    transformations: BTreeMap<String, Vec<Transformation>>,

    mappings: client::UpdateImportPlanRequest,
    summary: DryRunSummary,
    diagnostics: Vec<DraftDiagnostic>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct DryRunSummary {
    images: u32,
    objects: u32,
    annotations: u32,
    tasks: u32,
    clipped: u32,
    skipped: u32,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct DraftDiagnostic {
    id: String,
    count: u32,
    consequence: String,
    blocking: bool,
    requires_acknowledgement: bool,
    acknowledged: bool,
    option: Option<CompatibilityOption>,
}

#[derive(Serialize, JsonSchema)]
#[serde(tag = "field", content = "choices", rename_all = "camelCase")]
enum CompatibilityOption {
    YoloMissingLabels(Vec<client::YoloMissingLabelPolicy>),
    YoloDuplicateRows(Vec<client::YoloDuplicateRowPolicy>),
    GeometryBounds(Vec<client::GeometryBoundsPolicy>),
    CocoCrowds(Vec<client::CocoCrowdPolicy>),
    MissingKeypointNames(Vec<client::MissingKeypointNamesPolicy>),
    CocoStructure(Vec<client::CocoStructurePolicy>),
    CrossSplitDuplicates(Vec<client::CrossSplitDuplicatePolicy>),
    YoloZeroKeypoints(Vec<client::YoloZeroKeypointPolicy>),
}

fn compatibility_option(code: &str) -> Option<CompatibilityOption> {
    Some(match code {
        "yolo_label_missing" | "yolo_missing_is_background" | "yolo_label_missing_incomplete" => {
            use client::YoloMissingLabelPolicy::*;
            CompatibilityOption::YoloMissingLabels(vec![Block, Incomplete, MissingIsBackground])
        }
        "yolo_duplicate_row" | "yolo_duplicate_row_deduplicated" => {
            use client::YoloDuplicateRowPolicy::*;
            CompatibilityOption::YoloDuplicateRows(vec![Block, Deduplicate])
        }
        "geometry_out_of_bounds" | "geometry_clipped" => {
            use client::GeometryBoundsPolicy::*;
            CompatibilityOption::GeometryBounds(vec![Reject, Clip])
        }
        "coco_crowd" | "coco_crowd_incomplete" | "coco_crowd_excluded" => {
            use client::CocoCrowdPolicy::*;
            CompatibilityOption::CocoCrowds(vec![Block, Incomplete, ExcludeImageTask])
        }
        "yolo_keypoint_names_missing" | "yolo_keypoint_names_generated" => {
            use client::MissingKeypointNamesPolicy::*;
            CompatibilityOption::MissingKeypointNames(vec![Block, GenerateIndexed])
        }
        "coco_iscrowd_missing"
        | "coco_segmentation_missing"
        | "coco_area_missing"
        | "coco_area_synthesized"
        | "coco_iscrowd_synthesized"
        | "coco_segmentation_omitted" => {
            use client::CocoStructurePolicy::*;
            CompatibilityOption::CocoStructure(vec![Canonical, BboxCompatibility])
        }
        "yolo_split_overlap"
        | "yolo_split_overlap_membership"
        | "cross_split_duplicate_image"
        | "cross_split_duplicate_membership" => {
            use client::CrossSplitDuplicatePolicy::*;
            CompatibilityOption::CrossSplitDuplicates(vec![Block, MergeMemberships])
        }
        "yolo_zero_keypoints" | "yolo_absent_pose_preserved" => {
            use client::YoloZeroKeypointPolicy::*;
            CompatibilityOption::YoloZeroKeypoints(vec![Incomplete, PreserveAbsent])
        }
        _ => return None,
    })
}

fn project_draft(
    job: &storage::ImportJob,
    plan: &storage::ImportPlan,
    control: &JobControl,
) -> ApiResult<ImportDraft> {
    let totals = &plan.totals;
    Ok(ImportDraft {
        version: 1,
        dataset_id: job.destination_dataset_id.to_string(),
        name: job.destination_name.clone(),
        revision: job
            .preflight_generation
            .clone()
            .ok_or_else(|| ApiError::Conflict("draft unavailable".into()))?,
        accepted_hash: plan.committable().then(|| plan.plan_hash.clone()),
        profile: client_profile(job.profile),
        source: control.seal_request.as_ref().map(|r| r.source.clone()),
        attestations: client::ImportAttestations {
            ground_truth: plan.request.ground_truth_attested,
            exhaustive: plan.request.exhaustive_attested,
            coverage_scope: plan.request.coverage_scope.clone(),
            provenance: plan.request.attestation_provenance.clone(),
        },
        authority: Authority::from_intent(plan.request.intent),
        class_authority: plan
            .request
            .task_mappings
            .iter()
            .filter(|m| m.intent != plan.request.intent)
            .map(|m| {
                (
                    m.source_category_key.clone(),
                    Authority::from_intent(m.intent),
                )
            })
            .collect(),
        transformations: plan
            .source_categories
            .iter()
            .map(|(key, source)| (key.clone(), transformations(source)))
            .collect(),
        mappings: control
            .accepted_plan_request
            .clone()
            .unwrap_or_else(|| current_plan_request(plan, &generated_plan_request(plan))),
        summary: DryRunSummary {
            images: u32::try_from(totals.images)
                .map_err(|_| ApiError::Conflict("count exceeds contract limit".into()))?,
            objects: u32::try_from(totals.source_objects)
                .map_err(|_| ApiError::Conflict("count exceeds contract limit".into()))?,
            annotations: u32::try_from(totals.output_annotations)
                .map_err(|_| ApiError::Conflict("count exceeds contract limit".into()))?,
            tasks: u32::try_from(totals.output_tasks)
                .map_err(|_| ApiError::Conflict("count exceeds contract limit".into()))?,
            clipped: u32::try_from(totals.clipped_geometry)
                .map_err(|_| ApiError::Conflict("count exceeds contract limit".into()))?,
            skipped: u32::try_from(totals.skipped_objects)
                .map_err(|_| ApiError::Conflict("count exceeds contract limit".into()))?,
        },
        diagnostics: plan
            .diagnostics
            .iter()
            .map(|d| {
                Ok(DraftDiagnostic {
                    id: d.code.clone(),
                    count: u32::try_from(d.count).map_err(|_| {
                        ApiError::Conflict("diagnostic count exceeds contract limit".into())
                    })?,
                    consequence: match d.code.as_str() {
                        // Historical parser messages for these IDs include source text or paths.
                        "yolo_yaml_invalid" => "The YOLO descriptor is invalid.".into(),
                        "coco_json_invalid" => "The COCO descriptor is invalid.".into(),
                        "yolo_keypoint_bounds" => "A YOLO keypoint falls outside the image.".into(),
                        _ => d.summary.clone(),
                    },
                    blocking: d.blocks_commit,
                    requires_acknowledgement: d.requires_acknowledgement,
                    acknowledged: d.requires_acknowledgement
                        && plan.request.acknowledged_warning_codes.contains(&d.code),
                    option: compatibility_option(&d.code),
                })
            })
            .collect::<ApiResult<_>>()?,
    })
}

fn draft_field(path: &str, code: &str) -> ApiError {
    ApiError::Validation(vec![labello_contract::FieldError {
        path: path.into(),
        code: code.into(),
        params: Default::default(),
    }])
}

pub(super) async fn draft(
    State(state): State<ApiState>,
    AxumPath(path): AxumPath<ImportPath>,
    headers: HeaderMap,
) -> ApiResult<Json<ImportDraft>> {
    let actor = import_actor(&state, &headers)?;
    ensure_import_admin(&state, &actor.user_id)?;
    let _guard = state.lock_import_commands().await;
    let job = require_owned_job(&state, &path.id, &actor.user_id).await?;
    if matches!(
        job.phase,
        storage::ImportJobPhase::Registering
            | storage::ImportJobPhase::Uploading
            | storage::ImportJobPhase::Sealed
    ) && job.plan_hash.is_none() && job.preflight_generation.is_none() {
        return Err(ApiError::NotFound("import draft".into()));
    }
    // Once the job expects a draft, a missing artifact is a recovery failure.
    let recover = async {
        let plan = require_service(&state)?
            .plan(&path.id, &actor.user_id)
            .await
            .map_err(map_storage)?;
        let control = reconcile_job_control(
            &state,
            job.clone(),
            load_job_control(&state, &path.id).await?,
        )
        .await?;
        Ok(Json(project_draft(&job, &plan, &control)?))
    };
    recover.await.map_err(|error| match error {
        ApiError::NotFound(_) | ApiError::Storage(storage::StorageError::NotFound(_)) => {
            ApiError::Internal("missing import draft data".into())
        }
        other => other,
    })
}

pub(super) async fn dry_run(
    State(state): State<ApiState>,
    AxumPath(path): AxumPath<ImportPath>,
    headers: HeaderMap,
    Json(edit): Json<ImportEdit>,
) -> ApiResult<Json<ImportDraft>> {
    let owner = import_actor(&state, &headers)?.user_id;
    ensure_import_admin(&state, &owner)?;
    let guard = state.lock_import_commands().await;
    tokio::spawn(async move {
        let _guard = guard;
        let job = require_owned_job(&state, &path.id, &owner).await?;
        if job.preflight_generation != edit.revision {
            return Err(ApiError::Conflict("import draft changed".into()));
        }
        let service = require_service(&state)?;
        let mut control = load_job_control(&state, &path.id).await?;
        let mut selected_job = job.clone();
        if let Some(profile) = edit.profile {
            selected_job.profile = storage_profile(profile)?;
        }
        if job.profile != selected_job.profile && edit.mappings.is_some() {
            return Err(draft_field("mappings", "refreshForProfile"));
        }
        let selection = client::SealImportRequest {
            source: edit.source,
            attestations: edit.attestations,
        };
        if matches!(edit.authority, Authority::Final) && !selection.attestations.exhaustive {
            return Err(draft_field("attestations.exhaustive", "required"));
        }
        let mut request = source_request(&selected_job, &control, &selection)
            .map_err(|_| draft_field("source", "invalidSelection"))?;
        request.intent = edit.authority.intent();
        let mut mappings = edit.mappings;
        if let Some(mapping) = &mut mappings {
            let current = service.plan(&path.id, &owner).await.map_err(map_storage)?;
            if mapping
                .acknowledgements
                .iter()
                .any(|ack| ack.affected_count > JS_SAFE_INTEGER)
            {
                return Err(draft_field("mappings.acknowledgements", "countLimit"));
            }
            for (index, row) in mapping.category_mappings.iter().enumerate() {
                let field = if row.class_name.trim().is_empty() {
                    Some("className")
                } else if row.class_id.validate_path_segment().is_err() {
                    Some("classId")
                } else {
                    None
                };
                if let Some(field) = field {
                    return Err(draft_field(
                        &format!("mappings.categoryMappings[{index}].{field}"),
                        "invalidValue",
                    ));
                }
            }
            validate_plan_update_against_current(&current, mapping)?;
            if let Some(policies) = edit.compatibility.as_ref() {
                mapping.compatibility = policies.clone();
            }
            if edit
                .class_authority
                .keys()
                .any(|key| !current.source_categories.contains_key(key))
            {
                return Err(draft_field("classAuthority", "unknownClass"));
            }
            for task in &mut mapping.task_mappings {
                let intent = edit
                    .class_authority
                    .get(&task.source_category_key)
                    .copied()
                    .unwrap_or(edit.authority)
                    .intent();
                task.workflow_intent = client_intent(intent);
                if task.task.manual_box_guide_migration.is_none() {
                    task.task.review.workflow = if intent == storage::ImportIntent::RequireApproval
                    {
                        labello_domain::ReviewWorkflow::Approval
                    } else {
                        labello_domain::ReviewWorkflow::None
                    };
                }
            }
            request = convert_plan_update(request, mapping.clone())
                .map_err(|_| draft_field("mappings", "invalidMapping"))?;
        } else if !edit.class_authority.is_empty() {
            return Err(draft_field("classAuthority", "mappingsRequired"));
        }
        request.intent = edit.authority.intent();
        if let Some(policies) = edit.compatibility {
            request.policies = storage_compatibility(&policies);
        }
        if edit.dataset_id.is_some() || edit.name.is_some() {
            let _mutation = state.lock_datasets_root_mutation().await;
            service
                .edit_destination(
                    &path.id,
                    &owner,
                    edit.dataset_id
                        .map(Into::into)
                        .unwrap_or(job.destination_dataset_id),
                    edit.name.unwrap_or(job.destination_name),
                )
                .await
                .map_err(|error| match &error {
                    storage::StorageError::Import { code, .. }
                        if matches!(
                            code.as_str(),
                            "destination_exists"
                                | "destination_reserved"
                                | "destination_id_invalid"
                                | "destination_id_reserved"
                        ) =>
                    {
                        draft_field("datasetId", code)
                    }
                    storage::StorageError::Import { code, .. }
                        if code == "destination_name_invalid" =>
                    {
                        draft_field("name", code)
                    }
                    _ => map_storage(error),
                })?;
        }
        let job = service
            .select_profile(&path.id, &owner, selected_job.profile)
            .await
            .map_err(map_storage)?;
        if matches!(
            job.phase,
            storage::ImportJobPhase::Uploading | storage::ImportJobPhase::Registering
        ) {
            service.seal(&path.id, &owner).await.map_err(map_storage)?;
        }
        let revision = uuid::Uuid::new_v4();
        control.pending_draft = Some(PendingDraft {
            revision: revision.simple().to_string(),
            selection: selection.clone(),
            mappings: mappings.clone(),
        });
        save_job_control(&state, &control).await?;
        let plan = service
            .evaluate_draft(&path.id, &owner, request, revision)
            .await
            .map_err(map_storage)?;
        control.plan = Some(plan.clone());
        control.seal_request = Some(selection);
        control.accepted_plan_request = mappings;
        control.pending_draft = None;
        control.pending_plan_request = None;
        save_job_control(&state, &control).await?;
        let job = require_owned_job(&state, &path.id, &owner).await?;
        Ok(Json(project_draft(&job, &plan, &control)?))
    })
    .await
    .map_err(|_| ApiError::Internal("import command interrupted".into()))?
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PublishImport {
    revision: String,
    accepted_hash: String,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct PublishedImport {
    dataset_id: String,
    job_id: String,
    revision: String,
    accepted_hash: String,
    recovered: bool,
}

pub(super) async fn publish(
    State(state): State<ApiState>,
    AxumPath(path): AxumPath<ImportPath>,
    headers: HeaderMap,
    Json(input): Json<PublishImport>,
) -> ApiResult<Json<PublishedImport>> {
    let owner = import_actor(&state, &headers)?.user_id;
    ensure_import_admin(&state, &owner)?;
    let guard = state.lock_import_commands().await;
    tokio::spawn(async move {
        let _guard = guard;
        let job = require_owned_job(&state, &path.id, &owner).await?;
        if job.preflight_generation.as_deref() != Some(&input.revision)
            || job.plan_hash.as_deref() != Some(&input.accepted_hash)
        {
            return Err(ApiError::Conflict("import draft changed".into()));
        }
        let control =
            reconcile_job_control(&state, job, load_job_control(&state, &path.id).await?).await?;
        ensure_plan_update_settled(&control)?;
        let _mutation = state.lock_datasets_root_mutation().await;
        let result = require_service(&state)?
            .commit(&path.id, &owner, &input.accepted_hash)
            .await
            .map_err(map_storage)?;
        Ok(Json(PublishedImport {
            job_id: path.id.to_string(),
            dataset_id: result.dataset_id.to_string(),
            revision: input.revision,
            accepted_hash: input.accepted_hash,
            recovered: result.recovered,
        }))
    })
    .await
    .map_err(|_| ApiError::Internal("import command interrupted".into()))?
}

const FILE_BATCH_LIMIT: usize = 256;
const JS_SAFE_INTEGER: u64 = (1 << 53) - 1;

pub(super) async fn register_batch(
    state: State<ApiState>,
    AxumPath(path): AxumPath<ImportPath>,
    headers: HeaderMap,
    request: Json<client::RegisterImportFilesRequest>,
) -> ApiResult<Json<client::RegisterImportFilesResult>> {
    ensure_import_admin(&state, &import_actor(&state, &headers)?.user_id)?;
    if request
        .files
        .iter()
        .try_fold(0u64, |total, f| total.checked_add(f.byte_size))
        .is_none_or(|bytes| bytes > JS_SAFE_INTEGER)
    {
        return Err(draft_field("files", "byteLimit"));
    }
    if request.files.len() > FILE_BATCH_LIMIT {
        return Err(ApiError::PayloadTooLarge(
            "registration batch exceeds 256 files".into(),
        ));
    }
    register_files(state, AxumPath(path.id), headers, request).await
}

pub(super) async fn resume_files(
    State(state): State<ApiState>,
    AxumPath(path): AxumPath<ImportPath>,
    headers: HeaderMap,
    Json(input): Json<client::RegisterImportFilesRequest>,
) -> ApiResult<Json<Vec<Option<client::RegisteredImportFile>>>> {
    let owner = import_actor(&state, &headers)?.user_id;
    ensure_import_admin(&state, &owner)?;
    if input.files.len() > FILE_BATCH_LIMIT {
        return Err(ApiError::PayloadTooLarge(
            "status batch exceeds 256 files".into(),
        ));
    }
    let files = require_service(&state)?
        .registered_files(&path.id, &owner)
        .await
        .map_err(map_storage)?;
    let index: BTreeMap<_, _> = files
        .iter()
        .map(|file| (file.relative_path.as_str(), file))
        .collect();
    let mut statuses = Vec::with_capacity(input.files.len());
    for input in input.files {
        if input.byte_size > JS_SAFE_INTEGER {
            return Err(draft_field("files", "byteLimit"));
        }
        let digest = parse_digest(input.blake3.as_deref().unwrap_or(""))?;
        statuses.push(match index.get(input.relative_path.as_str()) {
            Some(file)
                if file.byte_size == input.byte_size
                    && file.blake3.eq_ignore_ascii_case(digest) =>
            {
                Some(client::RegisteredImportFile {
                    client_file_id: input.client_file_id,
                    file_id: file.file_id.clone(),
                    byte_size: file.byte_size,
                    accepted_bytes: file.accepted_bytes,
                    complete: file.complete,
                })
            }
            Some(_) => return Err(ApiError::Conflict("file identity changed".into())),
            None => None,
        });
    }
    Ok(Json(statuses))
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct ImportDetection {
    suggested_name: String,
    suggested_dataset_id: String,
    descriptors: Vec<DescriptorSuggestion>,
}
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct DescriptorSuggestion {
    file_id: String,
    profile: client::ImportProfile,
    splits: Vec<String>,
}
pub(super) async fn detection(
    State(state): State<ApiState>,
    AxumPath(path): AxumPath<ImportPath>,
    headers: HeaderMap,
) -> ApiResult<Json<ImportDetection>> {
    let owner = import_actor(&state, &headers)?.user_id;
    ensure_import_admin(&state, &owner)?;
    let service = require_service(&state)?;
    let job = require_owned_job(&state, &path.id, &owner).await?;
    let descriptors = service
        .detect_descriptors(&path.id, &owner)
        .await
        .map_err(map_storage)?
        .into_iter()
        .map(|d| DescriptorSuggestion {
            file_id: d.file_id,
            profile: client_profile(d.profile),
            splits: d.splits,
        })
        .collect();
    Ok(Json(ImportDetection {
        suggested_name: job.destination_name,
        suggested_dataset_id: job.destination_dataset_id.to_string(),
        descriptors,
    }))
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StartImport {
    folder_name: String,
    source: client::ImportSourceSelection,
    dataset_id: Option<String>,
    name: Option<String>,
    profile: Option<client::ImportProfile>,
}

pub(super) async fn start_job(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(input): Json<StartImport>,
) -> ApiResult<Json<labello_contract::jobs::JobResource>> {
    let owner = import_actor(&state, &headers)?.user_id;
    ensure_import_admin(&state, &owner)?;
    if input.folder_name.trim().is_empty()
        || input.folder_name.len() > 512
        || input.folder_name.contains(['/', '\\'])
    {
        return Err(draft_field("folderName", "invalidFolderName"));
    }
    let profile = input
        .profile
        .or_else(|| {
            convert_capabilities(&state, &owner)
                .profiles
                .into_iter()
                .find(|p| p.enabled)
                .map(|p| p.profile)
        })
        .ok_or_else(|| ApiError::Conflict("no import profiles enabled".into()))?;
    let dataset_id = input.dataset_id.unwrap_or_else(|| {
        let slug = input
            .folder_name
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("-")
            .to_ascii_lowercase();
        if slug.is_empty() {
            "dataset".into()
        } else {
            slug.chars().take(80).collect()
        }
    });
    let request = client::CreateImportRequest {
        destination_dataset_id: dataset_id.into(),
        destination_name: input.name.unwrap_or(input.folder_name),
        profile,
        source: input.source,
        attestations: client::ImportAttestations {
            ground_truth: false,
            exhaustive: false,
            coverage_scope: vec![],
            provenance: String::new(),
        },
    };
    let Json(created) = create_import(State(state.clone()), headers, Json(request)).await?;
    Ok(Json(
        require_owned_job(&state, &created.import_id, &owner)
            .await?
            .resource(),
    ))
}

#[derive(Serialize, JsonSchema)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "policy"
)]
enum Transformation {
    Direct {
        geometry: client::ImportGeometryKind,
    },
    Omit {
        geometry: client::ImportGeometryKind,
    },
    KeypointEnvelope {
        padding_ratio: f64,
        minimum_pixels: u32,
        include_hidden: bool,
    },
    ManualBoxGuide,
    BoxRelativeTemplate {
        points: Vec<client::ImportMappingParameter>,
    },
}

fn transformations(source: &storage::ImportSourceCategory) -> Vec<Transformation> {
    use client::ImportGeometryKind::{BoundingBox, Skeleton};
    let mut choices = Vec::new();
    if source.direct_bounding_boxes {
        choices.extend([
            Transformation::Direct {
                geometry: BoundingBox,
            },
            Transformation::Omit {
                geometry: BoundingBox,
            },
            Transformation::BoxRelativeTemplate { points: vec![] },
        ]);
        if !source.direct_skeletons {
            choices.push(Transformation::ManualBoxGuide)
        }
    }
    if source.direct_skeletons {
        choices.extend([
            Transformation::Direct { geometry: Skeleton },
            Transformation::Omit { geometry: Skeleton },
            Transformation::KeypointEnvelope {
                padding_ratio: 0.0,
                minimum_pixels: 1,
                include_hidden: false,
            },
        ]);
    }
    choices
}

#[derive(Deserialize, JsonSchema)]
pub(super) struct ChunkPath {
    id: String,
    file_id: String,
}
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct ChunkProgress {
    file_id: String,
    accepted_offset: labello_contract::DecimalU64,
    complete: bool,
}

pub(super) async fn chunk(
    state: State<ApiState>,
    AxumPath(path): AxumPath<ChunkPath>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Json<ChunkProgress>> {
    let Json(file) = upload_chunk(
        state,
        AxumPath((path.id.into(), path.file_id)),
        headers,
        body,
    )
    .await?;
    Ok(Json(ChunkProgress {
        file_id: file.file_id,
        accepted_offset: labello_contract::DecimalU64(file.accepted_offset),
        complete: file.complete,
    }))
}
