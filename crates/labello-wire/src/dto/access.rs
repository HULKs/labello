#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthOptions {
    pub github_oauth: bool,
    pub local_admin_login: bool,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub account: UserAccount,
    pub can_create_datasets: bool,
    #[serde(default)]
    pub prelabel_available: bool,
    pub csrf_token: String,
}

impl std::fmt::Debug for SessionInfo {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SessionInfo")
            .field("account", &self.account)
            .field("can_create_datasets", &self.can_create_datasets)
            .field("prelabel_available", &self.prelabel_available)
            .field("csrf_token", &"<redacted>")
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateDatasetRequest {
    #[schemars(with = "String")]
    pub dataset_id: DatasetId,
    pub name: String,
    #[schemars(with = "String")]
    pub admin_user_id: UserId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Option<String>")]
    pub schema_source_dataset_id: Option<DatasetId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_revision: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetSummary {
    pub dataset_id: DatasetId,
    pub name: String,
    pub roles: Vec<DatasetRole>,
    pub total_images: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDatasetConfigRequest {
    pub expected_revision: String,
    pub name: String,
    pub image_roots: Vec<String>,
    pub label_classes: Vec<LabelClass>,
    pub tasks: Vec<TaskDefinition>,
    pub role_assignments: Vec<DatasetRoleAssignment>,
    pub imbalance: Option<ImbalanceConfig>,
    #[serde(default = "labello_domain::default_preload_queue_size")]
    pub preload_queue_size: usize,
    #[serde(default)]
    pub workflow_queue: labello_domain::WorkflowQueueConfig,
    #[serde(default)]
    pub bounding_box_visibility: labello_domain::BoundingBoxVisibility,
    pub prelabel_configs: Vec<PrelabelConfig>,
}

impl UpdateDatasetConfigRequest {
    pub fn from_metadata(
        metadata: &labello_domain::DatasetMetadata,
        expected_revision: String,
    ) -> Self {
        Self {
            expected_revision,
            name: metadata.name.clone(),
            image_roots: metadata.image_roots.clone(),
            label_classes: metadata.label_classes.clone(),
            tasks: metadata.tasks.clone(),
            role_assignments: metadata.role_assignments.clone(),
            imbalance: metadata.imbalance.clone(),
            preload_queue_size: metadata.preload_queue_size,
            workflow_queue: metadata.workflow_queue.clone(),
            bounding_box_visibility: metadata.bounding_box_visibility,
            prelabel_configs: metadata.prelabel_configs.clone(),
        }
    }

    pub fn class_ids(&self) -> Vec<ClassId> {
        self.label_classes
            .iter()
            .map(|class| class.class_id.clone())
            .collect()
    }
}


#[derive(Clone, Debug, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PrelabelModelCheckRequest {
    pub location: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthLoginRequest {
    pub return_to: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthCallbackRequest {
    pub code: String,
    pub state: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DatasetUser {
    #[schemars(schema_with = "crate::wire_schema::<UserAccount>")]
    pub account: UserAccount,
    #[schemars(schema_with = "crate::wire_schema::<Vec<DatasetRole>>")]
    pub roles: Vec<DatasetRole>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetDatasetRolesRequest {
    pub user_id: UserId,
    pub roles: Vec<DatasetRole>,
}
