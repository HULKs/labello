use labello_domain::{
    ClassId, DatasetId, DatasetRole, DatasetRoleAssignment, EventLogEntry, EventPayload, ImageId,
    ImageRecord, ImbalanceConfig, LabelClass, PrelabelConfig, TaskDefinition, TaskId, TaskStatus,
    UserAccount, UserId,
};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de::Error as _};

include!("dto/access.rs");
include!("dto/activity.rs");
include!("dto/workflow.rs");

include!("dto/media.rs");

#[cfg(test)]
mod tests {
    use labello_domain::{AnnotationOrigin, EventPayload, RevisionSource};

    use super::*;

    #[test]
    fn auth_options_use_camel_case_json() {
        let options = AuthOptions {
            github_oauth: true,
            local_admin_login: false,
        };

        assert_eq!(
            serde_json::to_value(options).unwrap(),
            serde_json::json!({
                "githubOauth": true,
                "localAdminLogin": false
            })
        );
    }

    #[test]
    fn session_prelabel_capability_defaults_to_disabled_for_older_servers() {
        let session = SessionInfo {
            account: UserAccount {
                user_id: "admin".into(),
                display_name: "Admin".into(),
                github_user_id: None,
                github_login: None,
                created_at: labello_domain::now(),
                updated_at: labello_domain::now(),
            },
            can_create_datasets: true,
            prelabel_available: true,
            csrf_token: "test-csrf".into(),
        };
        let mut wire = serde_json::to_value(&session).unwrap();
        assert_eq!(wire["prelabelAvailable"], true);
        wire.as_object_mut().unwrap().remove("prelabelAvailable");
        let legacy: SessionInfo = serde_json::from_value(wire).unwrap();
        assert!(!legacy.prelabel_available);
        assert!(!format!("{session:?}").contains("test-csrf"));
    }

    #[test]
    fn mutation_dtos_upcast_legacy_v2_annotations() {
        let request: AppendEventRequest = serde_json::from_value(serde_json::json!({
            "schemaVersion": 2,
            "payload": {
                "kind": "annotation_version_created",
                "annotation": {
                    "annotationId": "ann_1",
                    "version": 1,
                    "taskId": "bounding_box:person",
                    "classId": "person",
                    "type": "bounding_box",
                    "source": { "source": "human" },
                    "geometry": {
                        "type": "bounding_box",
                        "geometry": { "x": 0.1, "y": 0.1, "width": 0.2, "height": 0.2 }
                    },
                    "authorUserId": "annotator",
                    "createdAt": "2026-01-02T03:04:05Z",
                    "updatedAt": "2026-01-02T03:04:05Z",
                    "deleted": false
                },
                "previous_version": null,
                "reason": null
            }
        }))
        .unwrap();

        let EventPayload::AnnotationVersionCreated { annotation, .. } = request.payload else {
            panic!("unexpected payload")
        };
        assert!(matches!(
            annotation.origin,
            AnnotationOrigin::Native { legacy_v2: true }
        ));
        assert!(matches!(
            annotation.revision_source,
            RevisionSource::Human { .. }
        ));
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetStatistics {
    pub dataset_id: DatasetId,
    pub name: String,
    pub tasks: Vec<TaskDefinition>,
    pub classes: Vec<LabelClass>,
    pub imbalance: Option<ImbalanceConfig>,
    pub stats: labello_domain::DatasetStats,
}
