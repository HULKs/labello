//! Purpose-specific views over the replay-derived statistics projection.
use super::*;
use crate::Timestamp;
pub use chrono::NaiveDate;
use std::cmp::Ordering;

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsRead<T> {
    pub server_day: NaiveDate,
    pub sampled_at: Timestamp,
    pub policy_version: u32,
    pub scoring_status: ScoringStatus,
    pub unit: String,
    pub scope: String,
    pub data: T,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ScoringStatus {
    #[default]
    Unavailable,
    Supported,
    UnsupportedScoringVersion,
}

impl DatasetStats {
    /// Copy the public summary without materializing personal histories or
    /// the time series used by the detailed statistics views.
    pub fn summary(&self) -> Self {
        Self {
            scoring_version: self.scoring_version,
            scoring_focus: if self.scoring_status() == ScoringStatus::Supported {
                self.scoring_focus.clone()
            } else {
                None
            },
            total_images: self.total_images,
            completed_tasks: self.completed_tasks,
            pending_tasks: self.pending_tasks,
            in_progress_tasks: self.in_progress_tasks,
            awaiting_review_tasks: self.awaiting_review_tasks,
            needs_correction_tasks: self.needs_correction_tasks,
            per_task: self.per_task.clone(),
            per_class: self.per_class.clone(),
            throughput: Vec::new(),
            provenance: self.provenance.clone(),
            migration: self.migration.clone(),
            import_coverage: self.import_coverage.clone(),
            assignment_balance: self.assignment_balance.clone(),
            contributors: None,
        }
    }

    pub fn scoring_status(&self) -> ScoringStatus {
        match self.scoring_version {
            Some(scoring::SCORING_VERSION) => ScoringStatus::Supported,
            Some(_) => ScoringStatus::UnsupportedScoringVersion,
            None => ScoringStatus::Unavailable,
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, JsonSchema, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RankingMetric {
    #[default]
    Score,
    Labeled,
    Reviewed,
    Acceptance,
    Streak,
}
impl RankingMetric {
    pub fn unit(self) -> &'static str {
        match self {
            Self::Score => "score hundredths",
            Self::Labeled | Self::Reviewed => "confirmed items",
            Self::Acceptance => "decisions received",
            Self::Streak => "UTC days",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContributorDayRead {
    pub score: Option<ScoreDay>,
    pub day: String,
    pub labeled: usize,
    pub reviewed: usize,
    pub accepted: usize,
    pub rejected: usize,
}

impl ContributorDayRead {
    fn new(day: ContributorDay, status: ScoringStatus) -> Self {
        Self {
            score: (status == ScoringStatus::Supported).then_some(day.score),
            day: day.day,
            labeled: day.labeled,
            reviewed: day.reviewed,
            accepted: day.accepted,
            rejected: day.rejected,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RankedContributor {
    pub user_id: UserId,
    pub display_name: String,
    pub github_user_id: Option<String>,
    pub rank: Option<usize>,
    pub numerator: i64,
    pub denominator: i64,
    pub totals: ContributorDayRead,
    pub displayed_score: Option<i64>,
    pub streak_days: usize,
}
impl RankedContributor {
    fn compare_value(&self, other: &Self) -> Ordering {
        (self.denominator > 0)
            .cmp(&(other.denominator > 0))
            .then_with(|| {
                (i128::from(self.numerator) * i128::from(other.denominator))
                    .cmp(&(i128::from(other.numerator) * i128::from(self.denominator)))
            })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RankedPage {
    pub total: usize,
    pub rows: Vec<RankedContributor>,
    pub podium: Vec<RankedContributor>,
    pub additional_tied: usize,
}

impl ContributorDay {
    pub fn accumulate(&mut self, day: &Self) {
        self.labeled += day.labeled;
        self.reviewed += day.reviewed;
        self.accepted += day.accepted;
        self.rejected += day.rejected;
        self.score.add(&day.score);
    }
}

#[derive(Clone, Copy, Default)]
pub enum RowOrder {
    #[default]
    HighestFirst,
    LowestFirst,
    NameAscending,
    NameDescending,
}
pub struct PageSelection {
    pub offset: usize,
    pub limit: usize,
    pub order: RowOrder,
}
pub fn ranked_page(
    stats: &DatasetStats,
    metric: RankingMetric,
    start: NaiveDate,
    today: NaiveDate,
    selection: PageSelection,
) -> Option<RankedPage> {
    let people = stats.contributors.as_ref()?;
    if metric == RankingMetric::Score && stats.scoring_status() != ScoringStatus::Supported {
        return None;
    }
    let mut rows = Vec::new();
    for (id, person) in people {
        let mut totals = ContributorDay::default();
        for day in person.history.iter().filter(|d| {
            d.day
                .parse::<NaiveDate>()
                .is_ok_and(|day| (start..=today).contains(&day))
        }) {
            totals.accumulate(day);
        }
        if totals == ContributorDay::default() {
            continue;
        }
        let streak_days = person.label_streak(today).days;
        let (numerator, denominator) = match metric {
            RankingMetric::Score => (totals.score.total(), 1),
            RankingMetric::Labeled => (totals.labeled as i64, 1),
            RankingMetric::Reviewed => (totals.reviewed as i64, 1),
            RankingMetric::Streak => (streak_days as i64, 1),
            RankingMetric::Acceptance => (
                totals.accepted as i64,
                (totals.accepted + totals.rejected) as i64,
            ),
        };
        rows.push(RankedContributor {
            user_id: id.clone(),
            display_name: person.display_name.clone(),
            github_user_id: person.github_user_id.clone(),
            rank: None,
            numerator,
            denominator,
            displayed_score: (stats.scoring_status() == ScoringStatus::Supported)
                .then(|| displayed_score(totals.score.total())),
            totals: ContributorDayRead::new(totals, stats.scoring_status()),
            streak_days,
        });
    }
    rows.sort_by(|a, b| {
        b.compare_value(a)
            .then_with(|| b.denominator.cmp(&a.denominator))
            .then_with(|| a.user_id.cmp(&b.user_id))
    });
    let mut rank = 1;
    for i in 0..rows.len() {
        if i > 0 && rows[i].compare_value(&rows[i - 1]) != Ordering::Equal {
            rank = i + 1
        }
        rows[i].rank = (rows[i].denominator > 0).then_some(rank);
    }
    let mut eligible = rows.iter().filter(|row| {
        row.rank.is_some() && (metric == RankingMetric::Acceptance || row.numerator > 0)
    });
    let podium: Vec<_> = eligible.by_ref().take(3).cloned().collect();
    let additional_tied = podium.last().map_or(0, |last| {
        eligible.take_while(|r| r.rank == last.rank).count()
    });
    match selection.order {
        RowOrder::HighestFirst => {}
        RowOrder::LowestFirst => rows.sort_by(|a, b| {
            b.rank
                .is_some()
                .cmp(&a.rank.is_some())
                .then_with(|| b.rank.cmp(&a.rank))
        }),
        RowOrder::NameAscending => rows.sort_by_key(|r| r.display_name.to_lowercase()),
        RowOrder::NameDescending => {
            rows.sort_by_key(|r| std::cmp::Reverse(r.display_name.to_lowercase()))
        }
    }
    Some(RankedPage {
        total: rows.len(),
        rows: rows
            .into_iter()
            .skip(selection.offset)
            .take(selection.limit)
            .collect(),
        podium,
        additional_tied,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChartSeries {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub earliest_activity_day: Option<NaiveDate>,
    pub total_activity: usize,
    pub opening: ContributorDayRead,
    pub opening_displayed_score: Option<i64>,
    pub days: Vec<ChartDay>,
}
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChartDay {
    pub activity_level: u8,
    pub daily: ContributorDayRead,
    pub cumulative: ContributorDayRead,
    pub displayed_score: Option<i64>,
}
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsChart {
    #[serde(default)]
    pub focus_windows: BTreeMap<crate::DatasetId, Vec<FocusWindow>>,
    pub series: Option<ChartSeries>,
    pub throughput: Vec<ThroughputPoint>,
    pub scoring_version: Option<u32>,
}
impl StatisticsChart {
    pub const UNIT: &'static str =
        "confirmed items, score hundredths, active human-revision annotations and recorded reviews";
}

pub fn chart_series(
    stats: &DatasetStats,
    user: Option<&UserId>,
    start: NaiveDate,
    end: NaiveDate,
) -> Option<ChartSeries> {
    let mut earliest_activity_day: Option<NaiveDate> = None;
    let mut opening = ContributorDay::default();
    let mut days = BTreeMap::new();
    for (_, person) in stats
        .contributors
        .as_ref()?
        .iter()
        .filter(|(id, _)| user.is_none_or(|u| u == *id))
    {
        for day in &person.history {
            let Ok(date) = day.day.parse::<NaiveDate>() else {
                continue;
            };
            earliest_activity_day =
                Some(earliest_activity_day.map_or(date, |first| first.min(date)));
            if date < start {
                opening.accumulate(day)
            } else if date <= end {
                days.entry(date)
                    .or_insert_with(|| ContributorDay {
                        day: day.day.clone(),
                        ..Default::default()
                    })
                    .accumulate(day);
            }
        }
    }
    let total_activity = days.values().map(|d| d.labeled + d.reviewed).sum();
    let maximum = days
        .values()
        .map(|d| d.labeled + d.reviewed)
        .max()
        .unwrap_or(0)
        .max(1);
    let mut cumulative = opening.clone();
    let days = days
        .into_values()
        .map(|daily| {
            cumulative.accumulate(&daily);
            cumulative.day.clone_from(&daily.day);
            ChartDay {
                activity_level: (4 * (daily.labeled as u128 + daily.reviewed as u128))
                    .div_ceil(maximum as u128) as u8,
                daily: ContributorDayRead::new(daily, stats.scoring_status()),
                displayed_score: (stats.scoring_status() == ScoringStatus::Supported)
                    .then(|| displayed_score(cumulative.score.total())),
                cumulative: ContributorDayRead::new(cumulative.clone(), stats.scoring_status()),
            }
        })
        .collect();
    Some(ChartSeries {
        earliest_activity_day,
        opening_displayed_score: (stats.scoring_status() == ScoringStatus::Supported)
            .then(|| displayed_score(opening.score.total())),
        opening: ContributorDayRead::new(opening, stats.scoring_status()),
        days,
        total_activity,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PairProgress {
    pub completed: usize,
    pub eligible: usize,
    pub percent: Option<f64>,
}
impl PairProgress {
    pub fn new(completed: usize, other: [usize; 4]) -> Self {
        let eligible = completed + other.iter().sum::<usize>();
        Self {
            completed,
            eligible,
            percent: (eligible > 0).then(|| 100.0 * completed as f64 / eligible as f64),
        }
    }
    pub fn dataset(s: &DatasetStats) -> Self {
        Self::new(
            s.completed_tasks,
            [
                s.pending_tasks,
                s.in_progress_tasks,
                s.awaiting_review_tasks,
                s.needs_correction_tasks,
            ],
        )
    }
    pub fn workflow(s: &TaskStats) -> Self {
        Self::new(
            s.completed,
            [
                s.pending,
                s.in_progress,
                s.awaiting_review,
                s.needs_correction,
            ],
        )
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentUserActivity {
    pub dataset_id: crate::DatasetId,
    pub user_id: UserId,
    pub window: crate::UtcActivityWindow,
    pub sampled_at: crate::Timestamp,
    #[serde(default)]
    pub confirmed_annotation_items: Option<usize>,
    #[serde(default)]
    pub confirmed_review_items: Option<usize>,
    #[serde(default)]
    pub annotation_goal: Option<usize>,
    #[serde(default)]
    pub review_goal: Option<usize>,
    #[serde(default)]
    pub streak_days: Option<usize>,
    #[serde(default)]
    pub credited_objects: Option<u64>,
    #[serde(default)]
    pub multiplier_percent: Option<i64>,
    #[serde(default)]
    pub next_tier_at: Option<u64>,
    #[serde(default)]
    pub focus: Option<FocusWindow>,
    #[serde(default)]
    pub scoring_status: ScoringStatus,
    #[serde(default)]
    pub policy_version: Option<u32>,
    #[serde(default)]
    pub unit: Option<String>,
    #[serde(default)]
    pub server_day: Option<NaiveDate>,
    pub counts: crate::DailyActivityCounts,
}

impl CurrentUserActivity {
    pub fn sample(
        dataset_id: crate::DatasetId,
        user_id: UserId,
        stats: &DatasetStats,
        sampled_at: Timestamp,
        counts: DailyActivityCounts,
    ) -> Self {
        let today = sampled_at.date_naive();
        let day = today.to_string();
        let person = stats.contributors.as_ref().and_then(|p| p.get(&user_id));
        let streak = stats
            .contributors
            .as_ref()
            .map(|_| person.map(|p| p.label_streak(today)).unwrap_or_default());
        let credited_objects = streak
            .filter(|_| stats.scoring_status() == ScoringStatus::Supported)
            .map(|_| {
                person
                    .and_then(|p| p.history.iter().find(|d| d.day == day))
                    .map_or(0, |d| d.score.labels)
            });
        Self {
            dataset_id,
            user_id,
            window: UtcActivityWindow::containing(sampled_at),
            sampled_at,
            counts,
            confirmed_annotation_items: streak.map(|s| s.labeled_today),
            confirmed_review_items: streak.map(|s| s.reviewed_today),
            annotation_goal: Some(DAILY_LABEL_GOAL),
            review_goal: Some(DAILY_REVIEW_GOAL),
            streak_days: streak.map(|s| s.days),
            credited_objects,
            multiplier_percent: credited_objects.map(daily_multiplier),
            next_tier_at: credited_objects
                .filter(|n| *n < 500)
                .map(|n| (n / 100 + 1) * 100),
            scoring_status: stats.scoring_status(),
            focus: stats
                .scoring_focus
                .as_ref()
                .filter(|f| {
                    stats.scoring_status() == ScoringStatus::Supported && f.contains(sampled_at)
                })
                .cloned(),
            policy_version: Some(1),
            unit: Some("confirmed items".into()),
            server_day: Some(today),
        }
    }
}

#[cfg(test)]
mod tests;
