//! Dataset administrator read. No actor, image or workflow identifiers.
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum QueueDiagnostics {
    Building {
        previous: Option<QueueDiagnosticsSample>,
    },
    Ready {
        sample: QueueDiagnosticsSample,
    },
    Unavailable {
        previous: Option<QueueDiagnosticsSample>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct QueueDiagnosticsSample {
    pub sampled_at: String,
    pub configured_reviewers: u32,
    pub approval_workflows: u32,
    pub enabled_workflows: u32,
    pub indexed_images: u32,
    pub complete_images: u32,
    pub review_only_images: u32,
    pub one_workflow_remaining: u32,
    pub repair_images: u32,
    pub outside_full_coverage: u32,
    pub unknown_images: u32,
    /// Full-coverage images whose only remaining workflow has been submitted.
    pub last_review_images: u32,
    /// Full-coverage images awaiting approval in any enabled workflow.
    pub awaiting_review_images: u32,
    pub review_capacity_blocked_images: u32,
    pub awaiting_overview_images: u32,
    pub no_independent_reviewer_images: u32,
    pub unassessed_review_images: u32,
    /// Currently complete images timed from first display to last completion.
    pub timed_completions: u32,
    pub mean_completion_seconds: Option<u32>,
    pub completed_today_utc: u32,
    /// From the earliest assignment, including reservations, to whole completion.
    pub median_assignment_to_completion_seconds: Option<u32>,
    pub oldest_eligible_seconds: Option<u32>,
    /// Ages of still-open work with recorded start times.
    pub oldest_review_seconds: Option<u32>,
    pub oldest_overview_seconds: Option<u32>,
    /// Consecutive first displays for one account and role, up to five minutes apart.
    pub observed_displays: u32,
    pub observed_switches: u32,
    pub observed_active_millis: u32,
    /// Timed completions inside the same display window as observed_active_millis.
    pub observed_completions: u32,
    pub mean_after_switch_seconds: Option<u32>,
    /// Repository lifetime only. No account or per-suggestion history is retained.
    pub suggestions_followed: u32,
    pub suggestions_declined: u32,
    pub displaced_reservations: u32,
}
