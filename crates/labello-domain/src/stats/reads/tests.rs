use super::*;

fn fixture() -> DatasetStats {
    let mut people = BTreeMap::new();
    for (id, count) in [
        ("ada", 40),
        ("bea", 30),
        ("cy", 20),
        ("dev", 20),
        ("eve", 0),
    ] {
        let history = vec![
            ContributorDay {
                day: "2026-06-01".into(),
                labeled: 20,
                score: ScoreDay {
                    labeling: 10000,
                    ..Default::default()
                },
                ..Default::default()
            },
            ContributorDay {
                day: "2026-06-02".into(),
                labeled: count,
                reviewed: count / 2,
                accepted: count,
                rejected: count,
                score: ScoreDay {
                    deductions: 1200,
                    labeling: count as i64 * 100,
                    ..Default::default()
                },
            },
        ];
        people.insert(
            UserId::from(id),
            ContributorStats {
                display_name: id.into(),
                history,
                ..Default::default()
            },
        );
    }
    DatasetStats {
        contributors: Some(people),
        scoring_focus: Some(FocusWindow {
            starts_at: "2026-06-02T08:00:00Z".parse().unwrap(),
            ends_at: "2026-06-02T08:20:00Z".parse().unwrap(),
            rule_version: 2,
            boost_percent: 25,
            task_id: Some("boxes".into()),
            pass: None,
        }),
        scoring_version: Some(1),
        ..Default::default()
    }
}
#[test]
fn ranks_before_slicing_and_carries_prior_balance() {
    let stats = fixture();
    let date = "2026-06-02".parse().unwrap();
    let page = |metric, offset| {
        ranked_page(
            &stats,
            metric,
            date,
            date,
            PageSelection {
                offset,
                limit: 1,
                order: RowOrder::HighestFirst,
            },
        )
        .unwrap()
    };
    for metric in [
        RankingMetric::Score,
        RankingMetric::Reviewed,
        RankingMetric::Labeled,
    ] {
        let last = page(metric, 3);
        assert_eq!(last.rows[0].rank, Some(3));
        assert_eq!(last.podium.len(), 3);
        assert_eq!(last.additional_tied, 1);
    }
    let acceptance = page(RankingMetric::Acceptance, 1);
    assert_eq!(
        (
            acceptance.rows[0].numerator,
            acceptance.rows[0].denominator,
            acceptance.rows[0].rank
        ),
        (30, 60, Some(1))
    );
    assert_eq!(page(RankingMetric::Acceptance, 4).rows[0].rank, None);
    assert_eq!(page(RankingMetric::Streak, 0).rows[0].numerator, 2);
    let penalty = page(RankingMetric::Score, 4);
    assert_eq!(penalty.rows[0].displayed_score, Some(-34));
    let chart = chart_series(&stats, Some(&UserId::from("eve")), date, date).unwrap();
    assert_eq!(chart.opening.score.as_ref().unwrap().total(), 10000);
    assert_eq!(
        chart.days[0].cumulative.score.as_ref().unwrap().total(),
        8800
    );
    assert_eq!(chart.days[0].daily.score.as_ref().unwrap().total(), -1200);
    assert_eq!(PairProgress::dataset(&stats).percent, None);
    let ranked = StatisticsRead {
        server_day: date,
        sampled_at: "2026-06-02T08:00:00Z".parse().unwrap(),
        policy_version: 1,
        scoring_status: stats.scoring_status(),
        scope: "example".into(),
        unit: RankingMetric::Score.unit().into(),
        data: page(RankingMetric::Score, 3),
    };
    let header = CurrentUserActivity::sample(
        "example".into(),
        "ada".into(),
        &stats,
        ranked.sampled_at,
        Default::default(),
    );
    assert_eq!(
        (header.confirmed_annotation_items, header.streak_days),
        (Some(40), Some(2))
    );
    let next = CurrentUserActivity::sample(
        "example".into(),
        "ada".into(),
        &stats,
        "2026-06-03T00:00:01Z".parse().unwrap(),
        Default::default(),
    );
    assert_eq!(
        (next.confirmed_annotation_items, next.streak_days),
        (Some(0), Some(2))
    );
    wire_fixture("statistics-header", &header);
    wire_fixture("statistics-ranking", &ranked);
    wire_fixture(
        "statistics-chart",
        &StatisticsRead {
            server_day: date,
            sampled_at: ranked.sampled_at,
            policy_version: 1,
            scoring_status: stats.scoring_status(),
            scope: "example".into(),
            unit: StatisticsChart::UNIT.into(),
            data: StatisticsChart {
                focus_windows: [("example".into(), vec![stats.scoring_focus.clone().unwrap()])]
                    .into(),
                series: Some(chart),
                throughput: vec![],
                scoring_version: stats.scoring_version,
            },
        },
    );
}

fn wire_fixture(name: &str, value: &impl Serialize) {
    let json = serde_json::to_string_pretty(value).unwrap() + "\n";
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../labello-contract/fixtures/{name}.json"));
    if std::env::var_os("REGENERATE_STATISTICS_FIXTURE").is_some() {
        std::fs::write(&path, &json).unwrap();
    }
    assert_eq!(std::fs::read_to_string(path).unwrap(), json);
}

#[test]
#[ignore = "synthetic projection and serialization benchmark"]
fn benchmark_statistics_reads() {
    let date: NaiveDate = "2026-06-02".parse().unwrap();
    let history: Vec<_> = (0..365)
        .rev()
        .map(|i| ContributorDay {
            day: (date - chrono::Days::new(i)).to_string(),
            labeled: 20,
            reviewed: 15,
            accepted: 12,
            rejected: 3,
            ..Default::default()
        })
        .collect();
    let stats = DatasetStats {
        contributors: Some(
            (0..500)
                .map(|i| {
                    (
                        UserId::from(format!("person-{i}")),
                        ContributorStats {
                            history: history.clone(),
                            ..Default::default()
                        },
                    )
                })
                .collect(),
        ),
        scoring_version: Some(1),
        ..Default::default()
    };
    fn measure<T: Serialize>(name: &str, f: impl FnOnce() -> T) {
        let start = std::time::Instant::now();
        let bytes = serde_json::to_vec(&f()).unwrap().len();
        println!("{name}: {bytes} bytes, {:?}", start.elapsed());
    }
    measure("legacy full history", || &stats);
    measure("personal header", || {
        CurrentUserActivity::sample(
            "example".into(),
            "person-1".into(),
            &stats,
            date.and_hms_opt(8, 0, 0).unwrap().and_utc(),
            Default::default(),
        )
    });
    measure("ranked first 25", || {
        ranked_page(
            &stats,
            RankingMetric::Reviewed,
            date - chrono::Days::new(6),
            date,
            PageSelection {
                offset: 0,
                limit: 25,
                order: RowOrder::HighestFirst,
            },
        )
    });
    measure("one contributor 30 days", || {
        chart_series(
            &stats,
            Some(&UserId::from("person-1")),
            date - chrono::Days::new(29),
            date,
        )
    });
}

#[test]
fn first_recorded_day_uses_selected_contributor_history_outside_the_visible_period() {
    let mut stats = fixture();
    let user = UserId::from("ada");
    let history = &mut stats
        .contributors
        .as_mut()
        .unwrap()
        .get_mut(&user)
        .unwrap()
        .history;
    history[0].day = "invalid".into();
    history[1].day = "2026-03-01".into();
    let early = "2020-01-01".parse().unwrap();
    let late = "2030-01-01".parse().unwrap();
    let first = |user: Option<&UserId>, date| {
        chart_series(&stats, user, date, date)
            .unwrap()
            .earliest_activity_day
    };
    assert_eq!(first(None, early), Some("2026-03-01".parse().unwrap()));
    assert_eq!(first(Some(&user), late), first(None, early));
    assert_eq!(
        first(Some(&UserId::from("bea")), late),
        Some("2026-06-01".parse().unwrap())
    );
    assert_eq!(first(Some(&UserId::from("missing")), late), None);
}

#[test]
fn quiet_chart_carries_displayed_opening_score() {
    let mut stats = fixture();
    let user = UserId::from("ada");
    let history = &mut stats
        .contributors
        .as_mut()
        .unwrap()
        .get_mut(&user)
        .unwrap()
        .history;
    history.truncate(1);
    history[0].score.labeling = 18000;
    let day = "2026-06-02".parse().unwrap();
    let chart = chart_series(&stats, Some(&user), day, day).unwrap();
    assert!(chart.days.is_empty());
    assert_eq!(chart.opening_displayed_score, Some(134));
}

#[test]
fn unknown_scoring_version_preserves_only_independent_metrics() {
    let mut stats = fixture();
    stats.scoring_version = Some(2);
    let now: Timestamp = "2026-06-02T08:00:00Z".parse().unwrap();
    stats.scoring_focus = Some(FocusWindow {
        rule_version: 1,
        boost_percent: 25,
        starts_at: now,
        ends_at: now + chrono::Duration::minutes(20),
        task_id: None,
        pass: None,
    });
    let date = now.date_naive();
    let page = |metric| {
        ranked_page(
            &stats,
            metric,
            date,
            date,
            PageSelection {
                offset: 0,
                limit: 5,
                order: RowOrder::HighestFirst,
            },
        )
    };
    assert!(page(RankingMetric::Score).is_none());
    let page = page(RankingMetric::Labeled).unwrap();
    assert_eq!(page.rows[0].numerator, 40);
    assert!(page.rows.iter().all(|r| r.displayed_score.is_none()));
    let chart = chart_series(&stats, None, date, date).unwrap();
    assert!(chart.opening_displayed_score.is_none());
    assert!(chart.days[0].displayed_score.is_none());
    assert!(
        chart.opening.score.is_none()
            && chart.days[0].daily.score.is_none()
            && chart.days[0].cumulative.score.is_none()
    );
    assert!(page.rows[0].totals.score.is_none());
    let header =
        CurrentUserActivity::sample("ds".into(), "ada".into(), &stats, now, Default::default());
    assert_eq!(
        header.scoring_status,
        ScoringStatus::UnsupportedScoringVersion
    );
    assert_eq!(header.confirmed_annotation_items, Some(40));
    assert_eq!(
        (
            header.credited_objects,
            header.multiplier_percent,
            header.next_tier_at,
            header.focus
        ),
        (None, None, None, None)
    );
}
