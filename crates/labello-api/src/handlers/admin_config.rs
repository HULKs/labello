//! Revision-pinned configuration and portable annotation schema operations.
mod numeric;
use super::*;
use labello_contract::FieldError;
use labello_domain::{
    AnnotationType, BoundingBoxVisibility, ClassId, DatasetConfig, LabelClass,
    ManualBoxGuideMigration, PrelabelConfigId, ReviewConfig, ReviewWorkflow, SkeletonSpec, TaskId,
    TutorialContent, UserId,
};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::collections::BTreeMap;

#[derive(Deserialize, schemars::JsonSchema)]
pub(super) struct DatasetPath {
    pub(super) dataset_id: String,
}

pub(super) fn revision(metadata: &DatasetMetadata) -> ApiResult<String> {
    Ok(DatasetConfig::revision(metadata)?)
}

pub(super) fn field(path: &str, code: &str) -> FieldError {
    FieldError {
        path: path.into(),
        code: code.into(),
        params: Default::default(),
    }
}

pub(super) fn invalid(path: &str, code: &str) -> ApiError {
    ApiError::Validation(vec![field(path, code)])
}

#[derive(Serialize, Deserialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AdminTask {
    task_id: TaskId,
    name: String,
    annotation_type: AnnotationType,
    class_ids: Vec<ClassId>,
    instructions: TutorialContent,
    skeleton: Option<SkeletonSpec>,
    review_workflow: ReviewWorkflow,
    prelabel_config_ids: Vec<PrelabelConfigId>,
    manual_box_guide_migration: Option<ManualBoxGuideMigration>,
    enabled: bool,
}

impl From<TaskDefinition> for AdminTask {
    fn from(t: TaskDefinition) -> Self {
        Self {
            task_id: t.task_id,
            name: t.name,
            annotation_type: t.annotation_type,
            class_ids: t.class_ids,
            instructions: t.instructions,
            skeleton: t.skeleton,
            review_workflow: t.review.workflow,
            prelabel_config_ids: t.prelabel_config_ids,
            manual_box_guide_migration: t.manual_box_guide_migration,
            enabled: t.enabled,
        }
    }
}

impl AdminTask {
    fn into_task(self, previous: Option<&TaskDefinition>) -> TaskDefinition {
        let review = ReviewConfig {
            workflow: self.review_workflow,
            allow_reviewer_corrections: previous
                .is_some_and(|t| t.review.allow_reviewer_corrections),
            legacy: None,
        };
        TaskDefinition {
            task_id: self.task_id,
            name: self.name,
            annotation_type: self.annotation_type,
            class_ids: self.class_ids,
            instructions: self.instructions,
            skeleton: self.skeleton,
            review,
            prelabel_config_ids: self.prelabel_config_ids,
            manual_box_guide_migration: self.manual_box_guide_migration,
            enabled: self.enabled,
        }
    }
}

#[derive(Serialize, Deserialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Configuration {
    expected_revision: String,
    name: String,
    image_roots: Vec<String>,
    label_classes: Vec<LabelClass>,
    tasks: Vec<AdminTask>,
    members: BTreeMap<UserId, BTreeSet<DatasetRole>>,
    #[schemars(range(min = 1, max = 200))]
    preload_queue_size: usize,
    #[schemars(range(min = 0, max = 100))]
    history_depth: usize,
    max_pending_overviews: Option<String>,
    #[schemars(range(min = 1, max = 32))]
    switch_dwell: u8,
    bounding_box_visibility: BoundingBoxVisibility,
    prelabel_configs: Vec<PrelabelConfig>,
}

impl Configuration {
    fn from_metadata(m: &DatasetMetadata) -> ApiResult<Self> {
        Ok(Self {
            expected_revision: revision(m)?,
            name: m.name.clone(),
            image_roots: m.image_roots.clone(),
            label_classes: m.label_classes.clone(),
            tasks: m.tasks.iter().cloned().map(Into::into).collect(),
            members: m
                .role_assignments
                .iter()
                .map(|a| (a.user_id.clone(), a.roles.clone()))
                .collect(),
            preload_queue_size: m.preload_queue_size,
            history_depth: m.workflow_queue.history_depth,
            max_pending_overviews: m
                .workflow_queue
                .max_pending_overviews
                .map(|n| n.to_string()),
            switch_dwell: m.workflow_queue.switch_dwell,
            bounding_box_visibility: m.bounding_box_visibility,
            prelabel_configs: m.prelabel_configs.clone(),
        })
    }
}

#[derive(Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase")]
pub(super) struct Preview {
    source_revision: String,
    label_classes: Vec<LabelClass>,
    tasks: Vec<AdminTask>,
}

// The persisted domain uses schemars 0.8. Inline its nested schemas at the aide 0.9 boundary.
macro_rules! contract_schema {
    ($ty:ty) => {
        impl schemars::JsonSchema for $ty {
            fn schema_name() -> std::borrow::Cow<'static, str> {
                stringify!($ty).into()
            }
            fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
                let mut settings = domain_schema::r#gen::SchemaSettings::draft07();
                settings.inline_subschemas = true;
                let schema = settings.into_generator().subschema_for::<Self>();
                serde_json::from_value(serde_json::to_value(schema).expect("domain schema"))
                    .expect("JSON schema")
            }
        }
    };
}
contract_schema!(Configuration);
contract_schema!(Preview);

pub(super) async fn get(
    State(state): State<ApiState>,
    Path(path): Path<DatasetPath>,
    headers: HeaderMap,
) -> ApiResult<Json<Configuration>> {
    let actor = actor_from_headers(&state, &headers)?;
    let metadata = state
        .repo(&path.dataset_id.into())?
        .load_dataset_config()
        .await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    Ok(Json(Configuration::from_metadata(&metadata)?))
}

fn differences(
    path: &str,
    current: &serde_json::Value,
    submitted: &serde_json::Value,
    fields: &mut Vec<FieldError>,
) {
    if current == submitted {
        return;
    }
    if let (Some(left), Some(right)) = (current.as_object(), submitted.as_object()) {
        for key in left.keys().chain(right.keys()).collect::<BTreeSet<_>>() {
            let child = if path.is_empty() {
                key.clone()
            } else if key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                format!("{path}.{key}")
            } else {
                format!("{path}[{}]", serde_json::Value::String(key.clone()))
            };
            differences(&child, &current[key], &submitted[key], fields);
        }
    } else if let (Some(left), Some(right)) = (current.as_array(), submitted.as_array()) {
        for i in 0..left.len().max(right.len()) {
            differences(&format!("{path}[{i}]"), &current[i], &submitted[i], fields);
        }
    } else {
        let mut diff = field(path, "changed");
        diff.params.insert("current".into(), current.to_string());
        fields.push(diff);
    }
}

fn decode_form<T>(input: Result<Json<T>, axum::extract::rejection::JsonRejection>) -> ApiResult<T> {
    use std::error::Error;
    input.map(|Json(value)| value).map_err(|rejection| {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            return ApiError::PayloadTooLarge("configuration body too large".into());
        }
        let mut source = rejection.source();
        while let Some(error) = source {
            if let Some(error) =
                error.downcast_ref::<serde_path_to_error::Error<serde_json::Error>>()
            {
                let path = error.path().to_string();
                return invalid(
                    if path.is_empty() || path == "." {
                        "body"
                    } else {
                        &path
                    },
                    "invalidValue",
                );
            }
            source = error.source();
        }
        invalid("body", "invalidJson")
    })
}

type ConfigurationInput = aide::UseApi<
    Result<Json<Box<RawValue>>, axum::extract::rejection::JsonRejection>,
    Json<Configuration>,
>;

pub(super) async fn save(
    State(state): State<ApiState>,
    Path(path): Path<DatasetPath>,
    headers: HeaderMap,
    aide::UseApi(input, _): ConfigurationInput,
) -> ApiResult<Json<Configuration>> {
    let actor = actor_from_headers(&state, &headers)?;
    let id = DatasetId::from(path.dataset_id);
    let repo = state.repo(&id)?;
    ensure_dataset_role(
        &repo.load_dataset_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    let prelabels = state.lock_prelabel_configuration(&id).await?;
    let (writer, mut metadata) = repo.config_writer().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let raw = decode_form(input)?;
    let form = numeric::decode(&raw)?;
    let max_pending_overviews = form
        .max_pending_overviews
        .as_deref()
        .map(str::parse)
        .transpose()
        .map_err(|_| invalid("maxPendingOverviews", "invalidValue"))?;
    let current = Configuration::from_metadata(&metadata)?;
    if current.expected_revision != form.expected_revision {
        let mut fields = Vec::new();
        differences(
            "",
            &serde_json::to_value(current)?,
            &serde_json::to_value(form)?,
            &mut fields,
        );
        return Err(ApiError::ConfigConflict(fields));
    }
    let mut request = UpdateDatasetConfigRequest::from_metadata(&metadata, form.expected_revision);
    request.name = form.name;
    request.image_roots = form.image_roots;
    request.label_classes = form.label_classes;
    request.tasks = form
        .tasks
        .into_iter()
        .map(|task| {
            let previous = metadata.task(&task.task_id);
            task.into_task(previous)
        })
        .collect();
    request.role_assignments = form
        .members
        .into_iter()
        .map(|(user_id, roles)| {
            if let Some(old) = metadata
                .role_assignments
                .iter()
                .find(|a| a.user_id == user_id && a.roles == roles)
            {
                return old.clone();
            }
            DatasetRoleAssignment {
                dataset_id: id.clone(),
                user_id,
                roles,
                assigned_at: labello_domain::now(),
                assigned_by: Some(actor.user_id.clone()),
            }
        })
        .collect();
    request.preload_queue_size = form.preload_queue_size;
    request.workflow_queue = labello_domain::WorkflowQueueConfig {
        history_depth: form.history_depth,
        max_pending_overviews,
        switch_dwell: form.switch_dwell,
    };
    request.bounding_box_visibility = form.bounding_box_visibility;
    request.prelabel_configs = form.prelabel_configs;
    validate_config_update(&metadata, &request, &actor)?;
    apply_config(&repo, &mut metadata, request)?;
    let response = Configuration::from_metadata(&metadata)?;
    writer.commit(&metadata).await?;
    drop(prelabels);
    // Preparation is derived work and the maintenance sweep retries it.
    if state
        .synchronize_workflow_prelabels(&id, &repo, true)
        .await
        .is_err()
    {
        tracing::warn!(event = "prelabels.maintenance.dataset_failed", dataset_id = %id);
    }
    Ok(Json(response))
}

pub(super) async fn preview(
    State(state): State<ApiState>,
    Path(path): Path<DatasetPath>,
    headers: HeaderMap,
) -> ApiResult<Json<Preview>> {
    let actor = actor_from_headers(&state, &headers)?;
    let metadata = state
        .repo(&path.dataset_id.into())?
        .load_dataset_config()
        .await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let mut portable = DatasetMetadata::new(metadata.dataset_id.clone(), "", metadata.created_at);
    portable.copy_annotation_schema_from(&metadata);
    Ok(Json(Preview {
        source_revision: revision(&metadata)?,
        label_classes: portable.label_classes,
        tasks: portable.tasks.into_iter().map(Into::into).collect(),
    }))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct CopyRequest {
    dataset_id: String,
    name: String,
    admin_user_id: String,
    source_dataset_id: String,
    source_revision: String,
}

pub(super) async fn copy(
    State(state): State<ApiState>,
    headers: HeaderMap,
    body: Result<Json<CopyRequest>, axum::extract::rejection::JsonRejection>,
) -> ApiResult<Json<String>> {
    let input = decode_form(body)?;
    let metadata = create_dataset_inner(
        &state,
        &headers,
        CreateDatasetRequest {
            dataset_id: input.dataset_id.into(),
            name: input.name,
            admin_user_id: input.admin_user_id.into(),
            schema_source_dataset_id: Some(input.source_dataset_id.into()),
            source_revision: Some(input.source_revision),
        },
    )
    .await?;
    Ok(Json(metadata.dataset_id.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configuration_consumer_fixture_round_trips() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../labello-contract/fixtures/admin-configuration.json"
        ))
        .unwrap();
        let config: Configuration =
            serde_json::from_value(fixture["configuration"].clone()).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&serde_json::to_vec(&config).unwrap())
                .unwrap(),
            fixture["configuration"]
        );
        for key in ["conflict", "validation", "sourceChanged"] {
            let envelope: labello_contract::ErrorEnvelope =
                serde_json::from_value(fixture[key].clone()).unwrap();
            assert_eq!(serde_json::to_value(envelope).unwrap(), fixture[key]);
        }
    }
}
