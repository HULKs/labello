//! Authorized views of the replay-derived statistics cache.
use super::*;
use chrono::NaiveDate;
use labello_domain::{DatasetStats, TaskId, UserId, reads::*};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Scope {
    dataset_id: Option<String>,
}

async fn authorized_datasets(
    state: &ApiState,
    actor: &Actor,
    dataset: Option<&str>,
) -> ApiResult<Vec<DatasetMetadata>> {
    Ok(match dataset {
        Some(id) => {
            let m = state
                .repo(&DatasetId::from(id))?
                .load_dataset_config()
                .await?;
            if m.dataset_id.as_str() != id {
                return Err(ApiError::Internal("inconsistent dataset identity".into()));
            }
            ensure_any_dataset_role(&m, actor)?;
            vec![m]
        }
        None => global::accessible_datasets(state, actor).await?,
    })
}

async fn sources(
    state: &ApiState,
    actor: &Actor,
    dataset: Option<&str>,
) -> ApiResult<Vec<(DatasetMetadata, DatasetStats)>> {
    let metadata = authorized_datasets(state, actor, dataset).await?;
    let users = state.server_store.users()?;
    let mut result = Vec::new();
    for m in metadata {
        let mut stats = state.repo(&m.dataset_id)?.dataset_stats().await?;
        if let Some(people) = &mut stats.contributors {
            for account in &users {
                if let Some(p) = people.get_mut(&account.user_id) {
                    p.display_name.clone_from(&account.display_name);
                    p.github_user_id.clone_from(&account.github_user_id);
                }
            }
        }
        result.push((m, stats));
    }
    Ok(result)
}

#[derive(Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    dataset_id: DatasetId,
    name: String,
    stats: DatasetStats,
    progress: PairProgress,
    workflow_names: BTreeMap<TaskId, String>,
    class_names: BTreeMap<labello_domain::ClassId, String>,
    imbalance: Option<labello_domain::ImbalanceConfig>,
    workflows: BTreeMap<TaskId, PairProgress>,
}

#[derive(Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase")]
pub(super) struct SummaryRead {
    datasets: Vec<Summary>,
    total: DatasetStats,
    progress: PairProgress,
}

fn combined(rows: &[(DatasetMetadata, DatasetStats)], dataset: Option<&str>) -> DatasetStats {
    if dataset.is_some() {
        rows[0].1.clone()
    } else {
        labello_domain::aggregate_statistics(rows.iter().map(|(_, s)| s))
    }
}

fn read<T>(
    dataset: Option<&str>,
    scoring_status: ScoringStatus,
    unit: &str,
    sampled_at: labello_domain::Timestamp,
    data: T,
) -> StatisticsRead<T> {
    StatisticsRead {
        scope: dataset.unwrap_or("across accessible datasets").to_owned(),
        unit: unit.to_owned(),
        policy_version: 1,
        scoring_status,
        server_day: sampled_at.date_naive(),
        sampled_at,
        data,
    }
}

pub(super) async fn summary(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Query(q): Query<Scope>,
) -> ApiResult<axum::response::Response> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset = q.dataset_id.as_deref();
    let mut rows = Vec::new();
    for metadata in authorized_datasets(&state, &actor, dataset).await? {
        let stats = state
            .repo(&metadata.dataset_id)?
            .statistics_snapshot()
            .await?;
        rows.push((metadata, stats.summary()));
    }
    let total = combined(&rows, dataset);
    let datasets = rows
        .into_iter()
        .map(|(m, s)| Summary {
            dataset_id: m.dataset_id,
            name: m.name,
            workflow_names: m.tasks.into_iter().map(|t| (t.task_id, t.name)).collect(),
            class_names: m
                .label_classes
                .into_iter()
                .map(|c| (c.class_id, c.name))
                .collect(),
            imbalance: m.imbalance,
            progress: PairProgress::dataset(&s),
            workflows: s
                .per_task
                .iter()
                .map(|(id, t)| (id.clone(), PairProgress::workflow(t)))
                .collect(),
            stats: s,
        })
        .collect();
    response(read(
        dataset,
        total.scoring_status(),
        "eligible image/workflow pairs",
        labello_domain::now(),
        SummaryRead {
            datasets,
            progress: PairProgress::dataset(&total),
            total,
        },
    ))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RankQuery {
    dataset_id: Option<String>,
    #[serde(default)]
    #[schemars(schema_with = "metric_schema")]
    metric: Option<RankingMetric>,
    start: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    sort_by_name: Option<bool>,
    ascending: Option<bool>,
    period: Option<Period>,
}

fn metric_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    let mut settings = domain_schema::r#gen::SchemaSettings::draft07();
    settings.inline_subschemas = true;
    let schema = settings
        .into_generator()
        .subschema_for::<Option<RankingMetric>>();
    serde_json::from_value(serde_json::to_value(schema).unwrap()).unwrap()
}

#[derive(Deserialize, schemars::JsonSchema, Default)]
#[serde(rename_all = "camelCase")]
enum Period {
    Today,
    Week,
    Month,
    Quarter,
    Year,
    #[default]
    Overall,
}
impl Period {
    fn start(&self, today: NaiveDate) -> NaiveDate {
        use chrono::{Days, Months};
        match self {
            Self::Today => today,
            Self::Week => today - Days::new(6),
            Self::Month => today - Months::new(1) + Days::new(1),
            Self::Quarter => today - Months::new(3) + Days::new(1),
            Self::Year => today - Months::new(12) + Days::new(1),
            Self::Overall => NaiveDate::MIN,
        }
    }
}
fn date(s: &str) -> ApiResult<NaiveDate> {
    s.parse()
        .map_err(|_| ApiError::BadRequest("invalid UTC date".into()))
}
pub(super) async fn rankings(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Query(q): Query<RankQuery>,
) -> ApiResult<axum::response::Response> {
    let actor = actor_from_headers(&state, &headers)?;
    let limit = q.limit.unwrap_or(50);
    if !(1..=200).contains(&limit) {
        return Err(ApiError::BadRequest("limit must be 1 through 200".into()));
    }
    let start = q.start.as_deref().map(date).transpose()?;
    if start.is_some() && q.period.is_some() {
        return Err(ApiError::BadRequest("select start or period".into()));
    }
    let dataset = q.dataset_id.as_deref();
    let rows = sources(&state, &actor, dataset).await?;
    let sampled = labello_domain::now();
    let metric = q.metric.unwrap_or_default();
    let stats = combined(&rows, dataset);
    let page = ranked_page(
        &stats,
        metric,
        start.unwrap_or_else(|| q.period.unwrap_or_default().start(sampled.date_naive())),
        sampled.date_naive(),
        PageSelection {
            offset: q.offset.unwrap_or(0) as usize,
            limit: limit as usize,
            order: match (
                q.sort_by_name.unwrap_or(false),
                q.ascending.unwrap_or(false),
            ) {
                (false, false) => RowOrder::HighestFirst,
                (false, true) => RowOrder::LowestFirst,
                (true, false) => RowOrder::NameDescending,
                (true, true) => RowOrder::NameAscending,
            },
        },
    );
    response(read(
        dataset,
        stats.scoring_status(),
        metric.unit(),
        sampled,
        page,
    ))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ChartQuery {
    dataset_id: Option<String>,
    user_id: Option<String>,
    start: String,
    end: String,
}
pub(super) async fn chart(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Query(q): Query<ChartQuery>,
) -> ApiResult<axum::response::Response> {
    let actor = actor_from_headers(&state, &headers)?;
    let (start, end) = (date(&q.start)?, date(&q.end)?);
    if !(0..=365).contains(&(end - start).num_days()) {
        return Err(ApiError::BadRequest(
            "expected 1 through 366 UTC days".into(),
        ));
    }
    let dataset = q.dataset_id.as_deref();
    let rows = sources(&state, &actor, dataset).await?;
    let stats = combined(&rows, dataset);
    let sampled_at = labello_domain::now();
    let mut focus_windows = BTreeMap::new();
    for (metadata, dataset_stats) in &rows {
        if dataset_stats.scoring_status() == ScoringStatus::Supported {
            let windows = state
                .repo(&metadata.dataset_id)?
                .scoring_focus_range(sampled_at, start, end)
                .await?;
            focus_windows.insert(metadata.dataset_id.clone(), windows);
        }
    }
    let series = chart_series(&stats, q.user_id.map(UserId::from).as_ref(), start, end);
    let scoring_status = stats.scoring_status();
    let throughput = stats
        .throughput
        .into_iter()
        .filter(|p| {
            p.day
                .parse::<NaiveDate>()
                .is_ok_and(|day| (start..=end).contains(&day))
        })
        .collect();
    response(read(
        dataset,
        scoring_status,
        StatisticsChart::UNIT,
        sampled_at,
        StatisticsChart {
            focus_windows,
            series,
            throughput,
            scoring_version: stats.scoring_version,
        },
    ))
}

// Apply the bundled client's exact integer range to the schema and the actual response.
const JS_MAX: i64 = 9_007_199_254_740_991;
pub(super) fn safe(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Object(m) => m.values().all(safe),
        serde_json::Value::Array(a) => a.iter().all(safe),
        serde_json::Value::Number(n) if n.is_i64() || n.is_u64() => n
            .as_i64()
            .is_some_and(|i| i.unsigned_abs() <= JS_MAX as u64),
        _ => true,
    }
}
pub(super) fn response<T: Serialize>(value: T) -> ApiResult<axum::response::Response> {
    let json = serde_json::to_value(value)?;
    if !safe(&json) {
        return Err(ApiError::Internal(
            "statistics exceed exact wire range".into(),
        ));
    }
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(json)).into_response())
}
pub(super) fn operation<'a, T: domain_schema::JsonSchema>(
    mut op: aide::transform::TransformOperation<'a>,
    id: &str,
) -> aide::transform::TransformOperation<'a> {
    let mut settings = domain_schema::r#gen::SchemaSettings::draft07();
    settings.inline_subschemas = true;
    let mut schema = serde_json::to_value(settings.into_generator().subschema_for::<T>()).unwrap();
    fn bound(v: &mut serde_json::Value) {
        if let Some(m) = v.as_object_mut() {
            if m.get("type").is_some_and(|t| {
                t == "integer"
                    || t.as_array()
                        .is_some_and(|a| a.iter().any(|t| t == "integer"))
            }) {
                m.entry("minimum").or_insert((-JS_MAX).into());
                m.entry("maximum").or_insert(JS_MAX.into());
            }
            for v in m.values_mut() {
                bound(v)
            }
        } else if let Some(a) = v.as_array_mut() {
            for v in a {
                bound(v)
            }
        }
    }
    bound(&mut schema);
    op.inner_mut().responses=Some(serde_json::from_value(serde_json::json!({"200":{"description":"Server-sampled statistics","content":{"application/json":{"schema":schema}}}})).unwrap());
    op.id(id).security_requirement("session")
}
