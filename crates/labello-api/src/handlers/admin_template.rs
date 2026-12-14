//! Append a structural pose revision or update presentation at a checked config revision.
use super::*;
use labello_domain::{
    SkeletonSpec, SlotDestination, SlotMapping, SlotPresentation, TaskId, TemplateHistory,
    TemplatePin, TemplateRevision,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize, schemars::JsonSchema)]
pub(super) struct TemplatePath {
    dataset_id: String,
    task_id: String,
}

#[derive(Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase")]
pub(super) struct PoseTemplateRead {
    expected_revision: String,
    current_pin: TemplatePin,
    history: TemplateHistory,
}
contract_schema!(PoseTemplateRead);

#[derive(Deserialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PoseTemplateUpdate {
    expected_revision: String,
    expected_pin: TemplatePin,
    change: TemplateChange,
}
contract_schema!(PoseTemplateUpdate);

#[derive(Deserialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum TemplateChange {
    Revision {
        layout: SkeletonSpec,
        previous: BTreeMap<String, SlotDestination>,
        added: BTreeSet<String>,
        presentation: BTreeMap<String, SlotPresentation>,
    },
    Presentation {
        presentation: BTreeMap<String, SlotPresentation>,
    },
}

fn pin(history: &TemplateHistory) -> ApiResult<TemplatePin> {
    history
        .revisions
        .last()
        .ok_or_else(|| ApiError::Internal("missing pose revision".into()))?
        .pin()
        .map_err(|_| ApiError::Internal("invalid pose revision".into()))
}

fn resource(metadata: &DatasetMetadata, task: &TaskId) -> ApiResult<PoseTemplateRead> {
    let history = metadata
        .pose_templates
        .get(task)
        .ok_or_else(|| ApiError::NotFound("pinned pose template".into()))?;
    Ok(PoseTemplateRead {
        expected_revision: admin_config::revision(metadata)?,
        current_pin: pin(history)?,
        history: history.clone(),
    })
}

pub(super) async fn get(
    State(state): State<ApiState>,
    Path(path): Path<TemplatePath>,
    headers: HeaderMap,
) -> ApiResult<Json<PoseTemplateRead>> {
    let actor = actor_from_headers(&state, &headers)?;
    let task = TaskId::from(path.task_id);
    task.validate_path_segment()?;
    let repo = state.repo(&path.dataset_id.into())?;
    let (_guard, metadata) = repo.config_reader().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    Ok(Json(resource(&metadata, &task)?))
}

pub(super) async fn save(
    State(state): State<ApiState>,
    Path(path): Path<TemplatePath>,
    headers: HeaderMap,
    Json(input): Json<PoseTemplateUpdate>,
) -> ApiResult<Json<PoseTemplateRead>> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset = DatasetId::from(path.dataset_id);
    let task_id = TaskId::from(path.task_id);
    task_id.validate_path_segment()?;
    let repo = state.repo(&dataset)?;
    ensure_dataset_role(
        &repo.load_dataset_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    // Once admitted, the update retains the writer through publication and
    // invalidation even when the browser loses its response.
    tokio::spawn(async move {
        let prelabels = state.lock_prelabel_configuration(&dataset).await?;
        let (writer, mut metadata) = repo.config_writer().await?;
        ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
        if admin_config::revision(&metadata)? != input.expected_revision {
            return Err(ApiError::ConfigConflict(vec![admin_config::field(
                "expectedRevision",
                "staleRevision",
            )]));
        }
        let history = metadata
            .pose_templates
            .get_mut(&task_id)
            .ok_or_else(|| ApiError::NotFound("pinned pose template".into()))?;
        let current_pin = pin(history)?;
        if current_pin != input.expected_pin {
            return Err(ApiError::ConfigConflict(vec![admin_config::field(
                "expectedPin",
                "staleRevision",
            )]));
        }
        let structural = matches!(input.change, TemplateChange::Revision { .. });
        match input.change {
            TemplateChange::Presentation { presentation } => history.presentation = presentation,
            TemplateChange::Revision {
                layout,
                previous,
                added,
                presentation,
            } => {
                let revision = TemplateRevision {
                    template_id: current_pin.template_id.clone(),
                    layout,
                };
                let to = revision
                    .pin()
                    .map_err(|_| admin_config::invalid("change.layout", "invalidLayout"))?;
                let task = metadata
                    .tasks
                    .iter_mut()
                    .find(|t| t.task_id == task_id)
                    .ok_or_else(|| ApiError::NotFound("pose workflow".into()))?;
                task.skeleton = Some(revision.layout.clone());
                for config in metadata
                    .prelabel_configs
                    .iter()
                    .filter(|c| task.prelabel_config_ids.contains(&c.config_id))
                {
                    config
                        .validate_task_compatibility(task)
                        .map_err(|_| admin_config::invalid("change.layout", "incompatibleModel"))?;
                }
                history.mappings.push(SlotMapping {
                    from: current_pin,
                    to,
                    previous,
                    added,
                });
                history.revisions.push(revision);
                history.presentation = presentation;
            }
        }
        history
            .validate()
            .map_err(|_| admin_config::invalid("change", "invalidTemplateMapping"))?;
        if structural {
            validate_annotation_schema(
                &metadata.label_classes,
                &metadata.label_classes,
                repo.colours_migrated().await?,
                &metadata.tasks,
                &metadata.prelabel_configs,
            )?;
        }
        metadata.updated_at = labello_domain::now();
        let response = resource(&metadata, &task_id)?;
        writer.commit(&metadata).await?;
        drop(prelabels);
        if structural
            && state
                .synchronize_workflow_prelabels(&dataset, &repo, true)
                .await
                .is_err()
        {
            tracing::warn!(event = "prelabels.maintenance.dataset_failed", dataset_id = %dataset);
        }
        Ok(Json(response))
    })
    .await
    .map_err(|_| ApiError::Internal("pose template update interrupted".into()))?
}
