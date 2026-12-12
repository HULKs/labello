#[derive(Clone, Debug, PartialEq)]
pub struct AppendEventRequest {
    pub payload: EventPayload,
}

impl Serialize for AppendEventRequest {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Wire<'a> {
            schema_version: u32,
            payload: &'a EventPayload,
        }

        Wire {
            schema_version: labello_domain::SCHEMA_VERSION,
            payload: &self.payload,
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for AppendEventRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = serde_json::Value::deserialize(deserializer)?;
        let (schema_version, mut object) =
            mutation_request_parts(value).map_err(D::Error::custom)?;
        let payload = object
            .remove("payload")
            .ok_or_else(|| D::Error::custom("event payload is missing"))?;
        Ok(Self {
            payload: deserialize_versioned_payload(payload, schema_version)
                .map_err(D::Error::custom)?,
        })
    }
}

fn mutation_request_parts(
    value: serde_json::Value,
) -> Result<(Option<u32>, serde_json::Map<String, serde_json::Value>), String> {
    let mut object = value
        .as_object()
        .cloned()
        .ok_or_else(|| "mutation request must be an object".to_string())?;
    let schema_version = object
        .remove("schemaVersion")
        .map(|value| {
            value
                .as_u64()
                .and_then(|value| u32::try_from(value).ok())
                .ok_or_else(|| "schemaVersion must be an unsigned 32-bit integer".to_string())
        })
        .transpose()?;
    if let Some(schema_version) = schema_version {
        labello_domain::validate_supported_schema_version(schema_version)
            .map_err(|error| error.to_string())?;
    }
    Ok((schema_version, object))
}

fn deserialize_versioned_payload(
    payload: serde_json::Value,
    schema_version: Option<u32>,
) -> Result<EventPayload, String> {
    let schema_version = schema_version.unwrap_or_else(|| {
        if payload
            .get("annotation")
            .and_then(|annotation| annotation.get("source"))
            .is_some()
        {
            labello_domain::LEGACY_SCHEMA_VERSION
        } else {
            labello_domain::SCHEMA_VERSION
        }
    });
    let event_type = payload
        .get("kind")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| "event payload kind is missing".to_string())?;
    let event: EventLogEntry = serde_json::from_value(serde_json::json!({
        "schemaVersion": schema_version,
        "eventSequence": 0,
        "eventId": "dto_event",
        "imageId": "dto_image",
        "type": event_type,
        "actorUserId": "dto_user",
        "actorRole": "annotator",
        "timestamp": "1970-01-01T00:00:00Z",
        "payload": payload,
    }))
    .map_err(|error| error.to_string())?;
    event.validate_shape().map_err(|error| error.to_string())?;
    Ok(event.payload)
}


/// Saved explanation with current, public author presentation. Never persisted.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowReasonEntry {
    #[serde(flatten)]
    #[schemars(schema_with = "crate::wire_schema::<labello_domain::WorkflowReason>")]
    pub reason: labello_domain::WorkflowReason,
    #[serde(default)]
    pub author: Option<WorkflowReasonAuthor>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowReasonAuthor {
    pub github_login: Option<String>,
    pub github_user_id: Option<String>,
}

/// Public presentation for a submission author, scoped to one image and workflow.
#[derive(schemars::JsonSchema, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSubmitter {
    #[schemars(with = "String")]
    pub image_id: ImageId,
    #[schemars(with = "String")]
    pub task_id: TaskId,
    #[schemars(with = "String")]
    pub user_id: UserId,
    pub github_login: Option<String>,
    pub github_user_id: Option<String>,
}
