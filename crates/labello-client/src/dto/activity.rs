#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentUserActivity {
    pub dataset_id: DatasetId,
    pub user_id: UserId,
    pub window: labello_domain::UtcActivityWindow,
    pub sampled_at: labello_domain::Timestamp,
    pub counts: labello_domain::DailyActivityCounts,
}

/// Presence in the viewer’s datasets. Contains no assignment, image, or session identifiers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServerPresence {
    pub users: Vec<PresentUser>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresentUser {
    #[schemars(with = "String")]
    pub user_id: UserId,
    /// Presentation metadata only; identity and ownership use `user_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_login: Option<String>,
    /// Public avatar metadata; never used for identity or ownership.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_user_id: Option<String>,
    pub datasets: Vec<PresenceDataset>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceDataset {
    #[schemars(with = "String")]
    pub dataset_id: DatasetId,
    pub name: String,
}

impl PresentUser {
    pub fn presence_name(&self) -> String {
        match self.github_login.as_deref().filter(|login| !login.is_empty()) {
            Some(login) => format!("@{login}"),
            None => self.user_id.to_string(),
        }
    }
}

#[cfg(test)]
mod presence_tests {
    use super::*;

    #[test]
    fn presence_names_preserve_identity_and_accept_older_responses() {
        let mut user: PresentUser = serde_json::from_str(
            r#"{"userId":"github_42","datasets":[]}"#,
        ).unwrap();
        assert_eq!(user.presence_name(), "github_42");
        assert_eq!(user.github_user_id, None);
        user.github_user_id = Some("42".into());
        user.github_login = Some("octocat".into());
        assert_eq!(user.presence_name(), "@octocat");
        assert_eq!(user.user_id.as_str(), "github_42");
        let json = serde_json::to_value(&user).unwrap();
        assert_eq!(json["githubLogin"], "octocat");
        assert_eq!(json["githubUserId"], "42");
        assert_eq!(serde_json::from_value::<PresentUser>(json).unwrap(), user);
        user.github_login = Some(String::new());
        assert_eq!(user.presence_name(), "github_42");
    }
}
