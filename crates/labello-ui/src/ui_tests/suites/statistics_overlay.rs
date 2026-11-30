#[test]
fn d18_header_counts_confirmed_items_on_server_day() {
    let api = Rc::new(SpyApi::new());
    api.state.borrow_mut().personal_activity = Some(serde_json::from_value(serde_json::json!({
        "datasetId": "demo", "userId": "admin", "sampledAt": "2026-06-01T23:59:59Z",
        "window": {"start": "2026-06-01T00:00:00Z", "end": "2026-06-02T00:00:00Z"},
        "counts": {"annotationTasksSubmitted": 1, "finalTaskReviews": 0},
        "confirmedAnnotationItems": 2, "annotationGoal": 20
    })).unwrap());
    let mut harness = loaded_work_harness(api.clone());
    let browser_clock: labello_domain::Timestamp = "2026-06-02T00:00:01Z".parse().unwrap();
    harness.ctx.data_mut(|d| d.insert_temp(egui::Id::new("browser-clock"), browser_clock));
    step_until(&mut harness, 20, |app| !app.loading.stats);
    let user = harness.state().config.user_id.clone();
    harness.state_mut().datasets.stats.contributors = Some(BTreeMap::from([(user,
        labello_domain::ContributorStats {
            history: vec![labello_domain::ContributorDay {
                day: "2026-06-01".into(), labeled: 5, ..Default::default()
            }], ..Default::default()
        },
    )]));
    harness.step();
    let badge = harness.get_by_label_contains("Your streak:");
    let label = badge.accesskit_node().label().unwrap();
    let response = serde_json::to_value(api.state.borrow().personal_activity.as_ref().unwrap()).unwrap();
    assert!(
        label.contains(" · 2/20 annotation items today")
            && api.counts().current_user_activity > 0
            && response["confirmedAnnotationItems"] == 2
            && response["annotationGoal"] == 20,
        "{label} Personal reads: {}, typed confirmed items: {}, goal: {}",
        api.counts().current_user_activity, response["confirmedAnnotationItems"], response["annotationGoal"],
    );
}

#[test]
fn daily_flame_threshold_motion_and_header_fit() {
    let mut harness = loaded_work_harness(Rc::new(SpyApi::new()));
    step_until(&mut harness, 20, |app| !app.loading.stats);
    harness.state_mut().runtime.api = None;
    let today = labello_domain::now().date_naive();
    let user = harness.state().config.user_id.clone();
    harness.state_mut().datasets.stats.contributors = Some(BTreeMap::from([(
        user.clone(), labello_domain::ContributorStats {
            display_name: "Daily labeller".into(),
            history: vec![
                labello_domain::ContributorDay { day: (today - chrono::Days::new(1)).to_string(), labeled: 20, ..Default::default() },
                labello_domain::ContributorDay { day: today.to_string(), labeled: 19, ..Default::default() },
            ],
            ..Default::default()
        },
    )]));
    crate::set_reduced_motion(&harness.ctx, false);
    harness.step();
    let identity = egui::Id::new(("daily-flame", &harness.state().config.dataset_id, &user,
        harness.state().auth_epoch, harness.state().workspace_epoch, today));
    assert!(harness.get_by_label_contains("Your streak: 1 day streak · 19/20 annotation items today · 0/30 review items today · Flame unlit").rect().height() >= 44.0);
    harness.state_mut().datasets.stats.contributors.as_mut().unwrap().get_mut(&user).unwrap().history[1].labeled = 20;
    harness.step();
    assert!(harness.query_by_label("Your streak: 2 day streak · 20/20 annotation items today · 0/30 review items today · Flame lit.").is_some());
    assert!(harness.ctx.data(|data| data.get_temp::<(Option<bool>, Option<f64>)>(identity).unwrap().1.is_some()));
    for _ in 0..60 { harness.step(); }
    assert!(harness.ctx.data(|data| data.get_temp::<(Option<bool>, Option<f64>)>(identity).unwrap().1.is_none()));
    crate::set_reduced_motion(&harness.ctx, true);
    harness.state_mut().datasets.stats.contributors.as_mut().unwrap().get_mut(&user).unwrap().history[1].labeled = 19;
    harness.step();
    harness.state_mut().datasets.stats.contributors.as_mut().unwrap().get_mut(&user).unwrap().history[1].labeled = 20;
    harness.step();
    assert!(harness.ctx.data(|data| data.get_temp::<(Option<bool>, Option<f64>)>(identity).unwrap().1.is_none()));
    for (width, height) in [(320.,320.), (390.,844.), (600.,800.), (1288.,820.), (1440.,1000.)] {
        harness.set_size(egui::vec2(width, height));
        harness.step();
        let flame = harness.get_by_label_contains("Your streak: 2 day streak").rect();
        assert!(flame.top() >= 0.0 && flame.bottom() <= 56.0 && flame.left() >= 0.0 && flame.right() <= width, "flame outside header at {width}: {flame:?}");
        assert_visible_controls_clamped(&harness, width, height);
    }
    crate::set_reduced_motion(&harness.ctx, false);
    let day = &mut harness.state_mut().datasets.stats.contributors.as_mut().unwrap().get_mut(&user).unwrap().history[1];
    day.labeled = 0;
    day.reviewed = 29;
    harness.step();
    assert!(harness.query_by_label_contains("0/20 annotation items today · 29/30 review items today · Flame unlit").is_some());
    harness.state_mut().datasets.stats.contributors.as_mut().unwrap().get_mut(&user).unwrap().history[1].reviewed = 30;
    harness.step();
    assert!(harness.query_by_label_contains("Your streak: 2 day streak · 0/20 annotation items today · 30/30 review items today · Flame lit").is_some());
    assert!(harness.ctx.data(|data| data.get_temp::<(Option<bool>, Option<f64>)>(identity).unwrap().1.is_some()));
    harness.state_mut().datasets.stats_error = Some("Unavailable".into());
    harness.step();
    assert!(harness.query_by_label_contains("Last refresh failed; progress may be stale").is_some());
    harness.state_mut().datasets.stats.contributors = None;
    harness.step();
    assert!(harness.query_by_label_contains("Daily streak unavailable").is_some());
    harness.get_by_label_contains("Daily streak unavailable").focus();
    harness.step();
    harness.key_press(egui::Key::Enter);
    harness.step();
    assert!(harness.query_by_label("Close statistics").is_some());
    harness.key_press(egui::Key::Escape);
    harness.step();
    harness.step();
    assert!(harness.get_by_label_contains("Daily streak unavailable").is_focused());
}

#[cfg(feature = "inspector-presets")]
#[test]
fn leaderboard_streak_sort_and_inline_name_layout() {
    let mut harness = Harness::builder().with_size(egui::vec2(1440.0, 1000.0)).build_eframe(|ctx| {
        crate::inspector_presets::build(crate::inspector_presets::InspectorPreset::StreakLit, &ctx.egui_ctx)
    });
    harness.get_by_label("Sort by Streak").scroll_to_me();
    harness.run_steps(4);
    harness.get_by_label("Sort by Streak").click();
    harness.run_steps(3);
    assert_eq!(harness.get_by_label("Sort by Streak").value().as_deref(), Some("Descending"));
    let flames: Vec<_> = harness.query_all_by_label_contains("Taylor: 4 day streak").collect();
    let names: Vec<_> = harness.query_all_by_label("Taylor").filter(|node| node.rect().height() == 44.0).collect();
    assert_eq!(flames.len(), 2);
    for (name, flame) in names.iter().zip(&flames) {
        assert!(name.rect().right() <= flame.rect().left());
        assert!((name.rect().center().y - flame.rect().center().y).abs() <= 1.0);
    }
    let first = flames[0].rect().top();
    assert!(first < harness.get_by_label_contains("Charlie: 0 day streak").rect().top());
    harness.get_by_label("Sort by Streak").click();
    harness.run_steps(3);
    assert_eq!(harness.get_by_label("Sort by Streak").value().as_deref(), Some("Ascending"));
    assert!(harness.get_by_label_contains("Charlie: 0 day streak").rect().top()
        < harness.query_all_by_label_contains("Taylor: 4 day streak").next().unwrap().rect().top());
    for width in [320.0, 390.0, 600.0] {
        harness.set_size(egui::vec2(width, 844.0));
        harness.run_steps(4);
        harness.get_by_label("Sort rankings").scroll_to_me();
        harness.run_steps(4);
        let order = harness.get_by_label("Sort rankings").rect();
        assert!(order.height() >= 44.0 && order.right() <= width);
        harness.get_by_label("Sort rankings").focus();
        harness.key_press(egui::Key::Space);
        harness.run_steps(3);
        harness.get_by_role_and_label(egui::accesskit::Role::Button, "Streak").focus();
        harness.key_press(egui::Key::Space);
        harness.run_steps(3);
        assert_eq!(harness.get_by_label("Sort rankings").value().as_deref(), Some("Streak"));
        if harness.query_by_role_and_label(egui::accesskit::Role::Button, "Streak").is_some() {
            harness.key_press(egui::Key::Escape);
            harness.run_steps(3);
        }
        assert!(harness.state().navigation.statistics.open);
        harness.get_by_label("Reverse ranking order").click();
        harness.run_steps(3);
        assert_eq!(harness.get_by_label("Reverse ranking order").value().as_deref(), Some("Descending"));
        harness.get_by_label("Reverse ranking order").click();
        harness.run_steps(3);
        assert_eq!(harness.get_by_label("Reverse ranking order").value().as_deref(), Some("Ascending"));
        let name = harness.get_by_label("#3  Charlie").rect();
        let flame = harness.get_by_label_contains("Charlie: 0 day streak").rect();
        assert!(name.right() <= flame.left());
        assert!(flame.right() <= width, "streak clipped at {width}: {flame:?}");
        assert!((name.center().y - flame.center().y).abs() <= 1.0);
    }
}

#[test]
fn daily_flame_refreshes_without_statistics_and_retains_a_followup() {
    let mut harness = live_harness(Rc::new(SpyApi::new()));
    step_until(&mut harness, 20, |app| !app.datasets.summaries.is_empty());
    step_until(&mut harness, 20, |app| !app.loading.stats);
    let app = harness.state_mut();
    assert!(app.datasets.metadata.is_none());
    assert!(!app.statistics_visible());
    app.request_stats();
    let request = app.runtime.commands.iter().rev().find_map(|command| match command {
        UiCommand::Stats { request, .. } => Some(request.clone()), _ => None,
    }).unwrap();
    app.request_stats();
    assert!(app.datasets.refresh_stats_after_load);
    app.runtime.tx.send(UiMessage::StatsLoaded { request, result: Ok(stats(20)) }).unwrap();
    app.process_messages(&egui::Context::default());
    assert!(!app.datasets.refresh_stats_after_load);
    assert!(app.loading.stats);
    assert_eq!(app.datasets.stats.total_images, 20);
    assert_eq!(app.runtime.commands.iter().filter(|command| matches!(command, UiCommand::Stats { .. })).count(), 2);
}

#[test]
fn daily_flame_refreshes_after_successful_object_review_without_waiting_for_poll() {
    for succeeds in [false, true] {
        let mut harness = loaded_review_harness(Rc::new(SpyApi::new()));
        step_until(&mut harness, 20, |app| !app.loading.stats);
        let app = harness.state_mut();
        assert!(!app.statistics_visible());
        app.datasets.last_stats_attempt = Some(Instant::now());
        let assignment_id = app.work.assignment.as_ref().unwrap().assignment_id.clone();
        let result = Box::new(if succeeds {
            Ok(app.work.current_state.clone().unwrap())
        } else {
            Err("Synthetic review failure".to_string().into())
        });
        app.work.active_operation_id = Some(77);
        app.runtime.active_requests.insert(77);
        let request = test_request(app, 77, Some("demo"));
        app.runtime.tx.send(UiMessage::ReviewFinished {
            request,
            operation_id: 77,
            assignment_id,
            phase: crate::app::ReviewPhase::Object,
            decision: labello_domain::ReviewDecision::Approved,
            result,
        }).unwrap();
        app.process_messages(&egui::Context::default());
        assert_eq!(app.runtime.commands.iter().any(|command| matches!(command, UiCommand::Stats { .. })), succeeds);
    }
}

#[cfg(feature = "inspector-presets")]
#[test]
fn daily_flame_refreshes_on_migration_completion_but_not_navigation() {
    use crate::inspector_presets::{self, InspectorPreset};
    for completed in [false, true] {
        let mut app = inspector_presets::build(InspectorPreset::MigrationFullImage, &egui::Context::default());
        app.runtime.api = Some(Rc::new(SpyApi::new()));
        app.datasets.last_stats_attempt = Some(Instant::now());
        let mut assignment = app.work.assignment.clone().unwrap();
        if completed {
            assignment.status = labello_domain::AssignmentStatus::Completed;
        }
        let result = labello_client::ManualMigrationCommandResult {
            image_state: app.work.current_state.clone().unwrap(),
            progress: labello_client::ManualMigrationProgress { expected: 0, annotated: 0, excluded: 0, pending: 0 },
            cursor: Some(labello_domain::MigrationCursor::FullImage),
            active_pass: None,
            confirmation: None,
            assignment: Some(assignment),
            annotation_id: None,
        };
        let request = test_request(&app, 77, Some("demo"));
        app.runtime.active_requests.insert(77);
        app.runtime.tx.send(UiMessage::MigrationFinished { request, result: Box::new(Ok(result)) }).unwrap();
        app.process_messages(&egui::Context::default());
        assert_eq!(app.runtime.commands.iter().any(|command| matches!(command, UiCommand::Stats { .. })), completed);
    }
}

#[test]
fn statistics_overlay_preserves_annotation_and_review_work_and_restores_focus() {
    for review in [false, true] {
        for compact in [false, true] {
            let api = Rc::new(SpyApi::new());
            let mut harness = if review {
                loaded_review_harness(api.clone())
            } else {
                loaded_work_harness(api.clone())
            };
            if compact {
                harness.set_size(egui::vec2(390.0, 844.0));
                harness.step();
            }
            for _ in 0..10 {
                harness.step();
            }
            let assignment = harness.state().work.assignment.clone();
            let annotations = harness.state().work.annotations.clone();
            let selected = harness.state().work.selected_annotation.clone();
            let view = harness.state().view;
            let epoch = harness.state().workspace_epoch;
            let counts = api.counts();
            let transform = harness.state().work.canvas.stored_transform();
            click_application_menu_item(&mut harness, "Statistics");
            step_until(&mut harness, 10, |app| !app.loading.stats);
            assert!(harness.state().navigation.statistics.open);
            let dialog =
                harness.get_by_role_and_label(egui::accesskit::Role::Window, "Dataset statistics");
            assert!(dialog.accesskit_node().is_modal());
            for _ in 0..6 {
                harness.key_press(egui::Key::Tab);
                harness.step();
                assert!(
                    harness.get_by_label("Close statistics").is_focused()
                        || harness.get_by_role_and_label(egui::accesskit::Role::ComboBox, "Statistics for").is_focused()
                );
            }
            assert!(
                harness
                    .query_by_label("Switch active assignment?")
                    .is_none()
            );
            for key in [egui::Key::Delete, egui::Key::N, egui::Key::Y] {
                harness.key_press(key);
                harness.step();
            }
            assert_eq!(harness.state().work.annotations, annotations);
            harness.key_press(egui::Key::Escape);
            harness.step();
            harness.step();
            assert!(!harness.state().navigation.statistics.open);
            assert_eq!(harness.state().view, view);
            assert_eq!(harness.state().workspace_epoch, epoch);
            assert_eq!(harness.state().work.assignment, assignment);
            assert_eq!(harness.state().work.selected_annotation, selected);
            assert_eq!(harness.state().work.canvas.stored_transform(), transform);
            assert_eq!(api.counts().release_assignment, counts.release_assignment);
            assert_eq!(api.counts().assign_next_image, counts.assign_next_image);
            assert_eq!(api.counts().annotation_batch, counts.annotation_batch);
            assert_eq!(api.counts().record_review, counts.record_review);
            assert!(
                harness
                    .get_by_role_and_label(
                        egui::accesskit::Role::Button,
                        if compact {
                            "Statistics"
                        } else {
                            "Open statistics"
                        },
                    )
                    .is_focused(),
                "review={review}, compact={compact}, invoker={:?}",
                harness.state().navigation.statistics.invoker
            );
        }
    }
}

#[test]
fn contribution_score_sort_history_and_focus_marker_are_accessible() {
    use crate::inspector_presets::{self, InspectorPreset};
    let mut harness = Harness::builder().with_size(egui::vec2(1440.0, 1000.0)).build_eframe(|ctx| {
        inspector_presets::build(InspectorPreset::Statistics, &ctx.egui_ctx)
    });
    harness.run_steps(4);
    harness.get_by_label("Sort by Score").scroll_to_me();
    harness.run_steps(4);
    assert!(harness.get_by_label("Sort by Score").accesskit_node().value().unwrap().contains("Descending"));
    harness.get_by_label("History graph").scroll_to_me();
    harness.run_steps(4);
    harness.get_by_label("History graph").click();
    harness.run_steps(4);
    assert!(harness.query_by_label("Score history graph").is_some());
    harness.get_by_label("Close statistics").focus();
    harness.key_press(egui::Key::Escape);
    harness.run_steps(3);
    assert!(!harness.state().navigation.statistics.open);

    let mut harness = Harness::builder().with_size(egui::vec2(1440.0, 1000.0)).build_eframe(|ctx| {
        let mut app = inspector_presets::build(InspectorPreset::Annotation, &ctx.egui_ctx);
        app.datasets.stats.scoring_focus = Some(labello_domain::FocusWindow {
            rule_version: 1,
            boost_percent: 25,
            starts_at: labello_domain::now(), ends_at: labello_domain::now() + chrono::Duration::minutes(20),
            task_id: app.work.selected_task_id.clone(),
        });
        app
    });
    harness.run_steps(4);
    let workflow = "Person: Bounding box annotation · Person bounding boxes · Annotate";
    assert!(harness.get_by_role_and_label(egui::accesskit::Role::Button, workflow)
        .accesskit_node().description().unwrap().contains(crate::glossary::BOOSTED_WORKFLOW));
    assert!(harness.query_by_label("Focus · +25% · 20 min left").is_none());
    harness.state_mut().datasets.stats.scoring_focus.as_mut().unwrap().ends_at = labello_domain::now();
    harness.run_steps(3);
    assert!(!harness.get_by_role_and_label(egui::accesskit::Role::Button, workflow)
        .accesskit_node().description().unwrap_or_default().contains(crate::glossary::BOOSTED_WORKFLOW));
    let mut focused = harness.state().work.tasks[0].clone();
    focused.task_id = "focus-other".into();
    focused.name = "Other focused boxes".into();
    harness.state_mut().datasets.stats.scoring_focus = Some(labello_domain::FocusWindow {
        rule_version: 1,
        boost_percent: 25,
        starts_at: labello_domain::now(), ends_at: labello_domain::now() + chrono::Duration::minutes(20),
        task_id: Some(focused.task_id.clone()),
    });
    harness.state_mut().work.tasks.push(focused);
    harness.run_steps(3);
    assert!(!harness.get_by_role_and_label(egui::accesskit::Role::Button, workflow)
        .accesskit_node().description().unwrap_or_default().contains(crate::glossary::BOOSTED_WORKFLOW));
    let option = harness.get_by_role_and_label(egui::accesskit::Role::Button, "Person: Bounding box annotation · Other focused boxes · Annotate");
    assert!(option.accesskit_node().description().unwrap().contains(crate::glossary::BOOSTED_WORKFLOW));
    assert!(harness.query_by_label("Focus · +25% · 20 min left").is_none());
}

#[cfg(feature = "inspector-presets")]
#[test]
fn workflow_boost_shimmer_settles_and_respects_reduced_motion() {
    use crate::inspector_presets::{self, InspectorPreset};
    fn paint(harness: &Harness<'_, LabelloApp>, bounds: egui::Rect) -> Vec<egui::Shape> {
        harness.output().shapes.iter().filter_map(|clipped| {
            let shape = &clipped.shape;
            let boost = match shape {
                egui::Shape::Rect(rect) => rect.stroke.color == crate::theme::WARNING,
                egui::Shape::Mesh(mesh) => mesh.vertices.first().is_some_and(|vertex| vertex.color == crate::theme::WARNING),
                egui::Shape::LineSegment { points, .. } => points[0].distance(points[1]) == 2.0,
                _ => false,
            };
            (boost && bounds.contains_rect(shape.visual_bounding_rect())).then(|| shape.clone())
        }).collect()
    }
    let mut harness = Harness::builder().with_size(egui::vec2(1440.0, 1000.0)).build_eframe(|ctx| {
        inspector_presets::build(InspectorPreset::WorkflowBoost, &ctx.egui_ctx)
    });
    harness.run_steps(4);
    let label = "Goal post: Bounding box annotation · Goal post boxes · Annotate";
    let tile = harness.get_by_role_and_label(egui::accesskit::Role::Button, label).rect();
    let still = paint(&harness, tile);
    assert_eq!(still.len(), 1, "the persistent boost has a rim without a corner star");
    assert!(matches!(still[0], egui::Shape::Rect(_)));
    crate::set_reduced_motion(&harness.ctx, false);
    harness.get_by_role_and_label(egui::accesskit::Role::Button, label).hover();
    harness.run_steps(5);
    assert_ne!(paint(&harness, tile), still, "hover should produce a visible shimmer");
    harness.run_steps(100);
    assert_eq!(paint(&harness, tile), still, "motion must settle to the persistent highlight");
    harness.get_by_label("Open settings").hover();
    harness.run_steps(3);
    crate::set_reduced_motion(&harness.ctx, true);
    harness.get_by_role_and_label(egui::accesskit::Role::Button, label).focus();
    harness.run_steps(5);
    let tile = harness.get_by_role_and_label(egui::accesskit::Role::Button, label).rect();
    let focused = paint(&harness, tile);
    assert_eq!(focused.len(), 1);
    assert!(!focused.iter().any(|shape| matches!(shape, egui::Shape::LineSegment { .. })),
        "reduced motion must not paint a moving shimmer");
    harness.run_steps(20);
    assert_eq!(paint(&harness, tile), focused, "reduced motion keeps the boosted cue static");
    harness.state_mut().datasets.stats_error = Some("Unavailable".into());
    harness.run_steps(3);
    assert!(paint(&harness, tile).is_empty());
    assert!(!harness.get_by_role_and_label(egui::accesskit::Role::Button, label)
        .accesskit_node().description().unwrap_or_default().contains(crate::glossary::BOOSTED_WORKFLOW));
}

#[cfg(feature = "inspector-presets")]
#[test]
fn contributor_periods_and_history_preserve_statistics_workspace() {
    use crate::inspector_presets::{self, InspectorPreset};
    let mut avatar_texture = None;
    let mut harness = Harness::builder()
        .with_size(egui::vec2(1440.0, 1000.0))
        .build_eframe(|ctx| {
            let mut app = inspector_presets::build(InspectorPreset::Statistics, &ctx.egui_ctx);
            app.datasets
                .stats
                .contributors
                .as_mut()
                .unwrap()
                .get_mut(&UserId::from("contributor_4"))
                .unwrap()
                .github_user_id = Some("583231".into());
            let texture = ctx.egui_ctx.load_texture(
                "test-avatar",
                egui::ColorImage::filled([16, 16], egui::Color32::BLUE),
                Default::default(),
            );
            avatar_texture = Some(texture.id());
            ctx.egui_ctx.data_mut(|data| {
                data.insert_temp(egui::Id::new(("github-avatar", 583231_u64)), Some(texture))
            });
            app
        });
    harness.run_steps(3);
    let epoch = harness.state().workspace_epoch;
    let today = labello_domain::now().date_naive();
    assert!(
        harness
            .query_by_label(&format!(
                "{today}: 75 activities · 45 labeled · 30 reviewed"
            ))
            .is_some()
    );
    assert!(
        harness
            .query_by_label(&format!(
                "{}: 0 activities · 0 labeled · 0 reviewed",
                today - chrono::Days::new(1)
            ))
            .is_some()
    );
    assert!(
        harness.get_by_label("Daily activity").rect().bottom()
            < harness.get_by_label("Per workflow").rect().top()
    );
    assert!(
        harness.get_by_label("Throughput").rect().top()
            > harness.get_by_label("Rankings").rect().bottom()
    );
    assert_eq!(
        harness.get_by_label("3000 activities").rect().center().y,
        harness.get_by_label("Activity for").rect().center().y
    );
    assert!(harness.query_by_label("Sort by Rank").is_none());
    for (column, direction, first, last) in [
        (
            "Reviewed",
            "Descending",
            "Alexandra Long Contributor Name",
            "Taylor",
        ),
        (
            "Reviewed",
            "Ascending",
            "Taylor",
            "Alexandra Long Contributor Name",
        ),
        (
            "Person",
            "Ascending",
            "Alexandra Long Contributor Name",
            "Taylor",
        ),
        (
            "Acceptance",
            "Descending",
            "Alexandra Long Contributor Name",
            "Taylor",
        ),
        (
            "Labeled",
            "Descending",
            "Taylor",
            "Alexandra Long Contributor Name",
        ),
    ] {
        let label = format!("Sort by {column}");
        harness.get_by_label(&label).scroll_to_me();
        harness.run_steps(3);
        harness.get_by_label(&label).click();
        harness.run_steps(3);
        assert_eq!(
            harness.get_by_label(&label).value().as_deref(),
            Some(direction)
        );
        let row_top = |name| {
            harness
                .query_all_by_label(name)
                .find(|node| node.rect().height() == 44.0)
                .unwrap()
                .rect()
                .top()
        };
        assert!(row_top(first) < row_top(last));
        assert!(
            harness
                .output()
                .shapes
                .iter()
                .any(|shape| { Some(shape.shape.texture_id()) == avatar_texture }),
            "rankings must display the cached profile picture"
        );
    }
    harness.get_by_label("Other highlights").scroll_to_me();
    harness.run_steps(3);
    harness.get_by_label("Other highlights").click();
    harness.run_steps(3);
    assert!(harness.query_by_label("Labeled: rank 1, Taylor, 600").is_some());
    harness.get_by_label("Period").scroll_to_me();
    harness.run_steps(3);
    harness.get_by_label("Period").click();
    harness.run_steps(3);
    harness.get_by_label("Last week").click();
    harness.run_steps(3);
    assert!(
        harness
            .query_by_label("Labeled: rank 1, Taylor, 105")
            .is_some()
    );
    harness.get_by_label("Activity for").scroll_to_me();
    harness.run_steps(3);
    harness.get_by_label("Activity for").click();
    harness.run_steps(3);
    harness
        .get_by_role_and_label(egui::accesskit::Role::Button, "Taylor")
        .scroll_to_me();
    harness.run_steps(3);
    harness
        .get_by_role_and_label(egui::accesskit::Role::Button, "Taylor")
        .click();
    harness.run_steps(3);
    assert_eq!(
        harness.get_by_label("Activity for").value().as_deref(),
        Some("Taylor")
    );
    harness.get_by_label("History graph").scroll_to_me();
    harness.run_steps(3);
    harness.get_by_label("History graph").click();
    harness.run_steps(3);
    harness
        .get_by_role_and_label(egui::accesskit::Role::ComboBox, "Compare people")
        .scroll_to_me();
    harness.run_steps(3);
    assert!(harness.query_by_label("1 · Taylor").is_some());
    assert!(harness.query_by_label("2 · Charlie").is_some());
    assert!(
        harness
            .query_by_label(&format!("{today}: 17 activities · 15 labeled · 2 reviewed"))
            .is_some()
    );
    harness
        .get_by_role_and_label(egui::accesskit::Role::ComboBox, "Compare people")
        .click();
    harness.run_steps(3);
    assert!(harness.query_by_label("Clear").is_none());
    assert!(
        harness.get_by_label("Select all").rect().top()
            >= harness
                .get_by_role_and_label(egui::accesskit::Role::TextInput, "Search people")
                .rect()
                .bottom()
    );
    let first_person = harness.get_by_label("Alexandra Long Contributor Name");
    assert!(first_person.rect().width() <= 240.0);
    assert_eq!(first_person.rect().height(), 44.0);
    assert_eq!(
        first_person.rect().left(),
        harness.get_by_label("Sam").rect().left()
    );
    let taylor_id = harness.get_by_label("Taylor").accesskit_node().id();
    harness
        .get_by_role_and_label(egui::accesskit::Role::TextInput, "Search people")
        .focus();
    harness.run_steps(2);
    for letter in ["t", "A", "y", "L"] {
        harness
            .get_by_role_and_label(egui::accesskit::Role::TextInput, "Search people")
            .type_text(letter);
        for _ in 0..3 {
            harness.step();
            assert!(
                harness.output().shapes.iter().all(|shape| {
                    !matches!(&shape.shape, egui::Shape::Text(text)
                    if text.galley.text().contains("use of widget ID"))
                }),
                "search must not paint widget ID warnings"
            );
        }
    }
    assert!(harness.query_by_label("Taylor").is_some());
    assert_eq!(
        harness.get_by_label("Taylor").accesskit_node().id(),
        taylor_id,
        "filtering must preserve each person's widget identity"
    );
    assert!(harness.query_by_label("Sam").is_none());
    harness.key_press_modifiers(egui::Modifiers::COMMAND, egui::Key::A);
    harness.key_press(egui::Key::Backspace);
    harness.run_steps(3);
    assert_eq!(
        harness
            .get_by_role_and_label(egui::accesskit::Role::TextInput, "Search people")
            .value()
            .as_deref(),
        Some("")
    );
    for name in ["Taylor", "Sam", "Taylor"] {
        harness.get_by_label(name).scroll_to_me();
        harness.run_steps(3);
        harness.get_by_label(name).click();
        harness.run_steps(3);
        assert!(
            harness
                .query_by_role_and_label(egui::accesskit::Role::TextInput, "Search people")
                .is_some(),
            "multi-select must stay open"
        );
    }
    harness.key_press(egui::Key::Escape);
    harness.run_steps(3);
    assert!(harness.state().navigation.statistics.open);
    for label in ["1 · Charlie", "2 · Robin", "3 · Sam", "4 · Taylor"] {
        assert!(harness.query_by_label(label).is_some(), "{label}");
    }
    harness
        .get_by_role_and_label(egui::accesskit::Role::ComboBox, "Compare people")
        .focus();
    harness.key_press(egui::Key::Space);
    harness.run_steps(3);
    harness
        .get_by_label("Alexandra Long Contributor Name")
        .focus();
    harness.key_press(egui::Key::Space);
    harness.run_steps(3);
    harness.key_press(egui::Key::Escape);
    harness.run_steps(3);
    assert!(
        harness
            .query_by_label("5 · Alexandra Long Contributor Name")
            .is_some()
    );
    harness.get_by_label("Compare people").scroll_to_me();
    harness.run_steps(3);
    harness.get_by_label("Compare people").click();
    harness.run_steps(3);
    harness.get_by_label("Select all").focus();
    harness.key_press(egui::Key::Space);
    harness.run_steps(3);
    assert_eq!(
        harness.get_by_label("Compare people").value().as_deref(),
        Some("0 selected")
    );
    harness.get_by_label("Select all").focus();
    harness.key_press(egui::Key::Space);
    harness.run_steps(3);
    assert_eq!(
        harness.get_by_label("Compare people").value().as_deref(),
        Some("5 selected")
    );
    harness.key_press(egui::Key::Escape);
    harness.run_steps(3);
    assert!(harness.state().navigation.statistics.open);
    harness.get_by_label("Acceptance").scroll_to_me();
    harness.run_steps(3);
    harness.get_by_label("Acceptance").click();
    harness.run_steps(3);
    assert!(harness.query_by_label("History data").is_none());
    assert!(
        harness
            .query_by_label(&format!("{today}: 17 activities · 15 labeled · 2 reviewed"))
            .is_some(),
        "activity selection must stay independent of history people and metric"
    );
    assert!(
        harness
            .query_all_by_label_contains("Taylor: 90.9% · 400/440")
            .next()
            .is_some()
    );
    for size in [
        egui::vec2(320.0, 568.0),
        egui::vec2(390.0, 844.0),
        egui::vec2(600.0, 800.0),
        egui::vec2(1288.0, 820.0),
        egui::vec2(1440.0, 1000.0),
        egui::vec2(320.0, 320.0),
    ] {
        for scale in [1.0, 2.0, 3.0] {
            harness
                .input_mut()
                .viewports
                .get_mut(&egui::ViewportId::ROOT)
                .unwrap()
                .native_pixels_per_point = Some(scale);
            harness.set_size(size);
            harness.run_steps(3);
            let close = harness.get_by_label("Close statistics");
            let viewport = egui::Rect::from_min_size(egui::Pos2::ZERO, size * scale);
            assert!(
                viewport.contains_rect(close.rect()),
                "size={size:?} scale={scale} close={:?}",
                close.rect()
            );
        }
    }
    harness.state_mut().auth_epoch += 1;
    harness.run_steps(3);
    assert!(harness.query_by_label("Sort by Rank").is_none());
    assert!(harness.query_by_label("Sort rankings").is_some());
    assert!(
        harness
            .query_by_role_and_label(egui::accesskit::Role::ComboBox, "Compare people")
            .is_none()
    );
    assert_eq!(
        harness
            .get_by_label("Period")
            .accesskit_node()
            .value()
            .as_deref(),
        Some("Overall")
    );
    assert_eq!(
        harness.get_by_label("Activity for").value().as_deref(),
        Some("All people")
    );
    harness.key_press(egui::Key::Escape);
    harness.run_steps(3);
    assert!(!harness.state().navigation.statistics.open);
    assert_eq!(harness.state().workspace_epoch, epoch);
}

#[cfg(feature = "inspector-presets")]
#[test]
fn history_people_filter_handles_overflow_without_id_warnings() {
    use crate::inspector_presets::{self, InspectorPreset};
    let mut harness = Harness::builder()
        .with_size(egui::vec2(390.0, 568.0))
        .build_eframe(|ctx| inspector_presets::build(InspectorPreset::Statistics, &ctx.egui_ctx));
    for index in 0..30 {
        harness
            .state_mut()
            .datasets
            .stats
            .contributors
            .as_mut()
            .unwrap()
            .insert(
                UserId::from(format!("extra-{index}")),
                labello_domain::ContributorStats {
                    display_name: format!("Person {index:02} with a name longer than the menu"),
                    history: Vec::new(),
                    ..Default::default()
                },
            );
    }
    harness.run_steps(3);
    harness.get_by_label("History graph").scroll_to_me();
    harness.run_steps(3);
    harness.get_by_label("History graph").click();
    harness.run_steps(3);
    harness.get_by_label("Compare people").scroll_to_me();
    harness.run_steps(3);
    harness.get_by_label("Compare people").focus();
    harness.key_press(egui::Key::Space);
    harness.run_steps(3);
    harness.get_by_label("Search people").focus();
    harness.run_steps(2);
    for letter in ["p", "e", "r", "s", "o", "n", " ", "2", "9", "x"] {
        harness.get_by_label("Search people").type_text(letter);
        for _ in 0..3 {
            harness.step();
            assert!(
                harness.output().shapes.iter().all(|shape| {
                    !matches!(&shape.shape, egui::Shape::Text(text)
                    if text.galley.text().contains("use of widget ID"))
                }),
                "filtered overflow must not paint widget ID warnings"
            );
        }
    }
    assert!(harness.query_by_label("No matching people").is_some());
}

#[test]
fn statistics_overlay_accepts_inflight_save_without_invalidating_assignment_requests() {
    let api = Rc::new(SpyApi::new());
    let mut harness = loaded_work_harness(api);
    let assignment = harness.state().work.assignment.clone().unwrap();
    let state = harness.state().work.current_state.clone().unwrap();
    harness.state_mut().work.active_operation_id = Some(77);
    harness.state_mut().loading.saving = true;
    harness.state_mut().runtime.active_requests.insert(77);
    let request = test_request(harness.state(), 77, Some("demo"));
    harness.state_mut().open_view(AppView::Stats);
    assert!(harness.state().runtime.active_requests.contains(&77));
    harness
        .state()
        .runtime
        .tx
        .send(UiMessage::SaveFinished {
            request,
            operation_id: 77,
            assignment_id: assignment.assignment_id,
            edit_generation: 0,
            completed: false,
            result: Box::new(Ok(state)),
        })
        .unwrap();
    harness.step();
    assert!(harness.state().navigation.statistics.open);
    assert!(!harness.state().loading.saving);
    assert_eq!(harness.state().work.active_operation_id, None);
    assert_eq!(harness.state().work.save_status, SaveStatus::Saved);
}

#[test]
fn statistics_overlay_closes_on_invalidated_assignment_or_authentication() {
    for authentication in [false, true] {
        let api = Rc::new(SpyApi::new());
        let mut harness = loaded_work_harness(api);
        harness.state_mut().open_view(AppView::Stats);
        if authentication {
            harness.state_mut().begin_auth_epoch();
        } else {
            harness.state_mut().work.assignment = None;
        }
        harness.step();
        assert!(!harness.state().navigation.statistics.open);
        assert!(harness.query_by_label("Dataset statistics").is_none());
    }
}

#[cfg(feature = "inspector-presets")]
#[test]
fn statistics_overlay_preserves_unsaved_migration_input_and_pending_revisit() {
    use crate::inspector_presets::{self, InspectorPreset};
    for preset in [
        InspectorPreset::MigrationObject,
        InspectorPreset::MigrationFullImage,
    ] {
        let app = inspector_presets::build(preset, &egui::Context::default());
        let mut harness = Harness::builder()
            .with_size(egui::vec2(1440.0, 1000.0))
            .build_eframe(|_| app);
        harness.state_mut().work.migration.draft_dirty = true;
        harness.state_mut().work.migration.draft = Some(SkeletonGeometry {
            keypoints: vec![KeypointAnnotation {
                name: "head".into(),
                state: KeypointState::Visible,
                point: Some(NormalizedPoint { x: 0.4, y: 0.3 }),
            }],
        });
        harness.state_mut().work.migration.pending_revisit_target =
            Some(labello_domain::ObjectGroupId::from("group-left"));
        let draft = harness.state().work.migration.draft.clone();
        let cursor = harness.state().work.migration.cursor.clone();
        let epoch = harness.state().workspace_epoch;
        harness.state_mut().open_view(AppView::Stats);
        harness.step();
        assert!(harness.query_by_label("Dataset statistics").is_some());
        harness.key_press(egui::Key::Escape);
        harness.step();
        assert_eq!(harness.state().work.migration.draft, draft);
        assert_eq!(harness.state().work.migration.cursor, cursor);
        assert!(
            harness
                .state()
                .work
                .migration
                .pending_revisit_target
                .is_some()
        );
        assert!(harness.state().work.migration.draft_dirty);
        assert_eq!(harness.state().workspace_epoch, epoch);
    }
}

#[test]
fn statistics_overlay_remote_states_and_close_fit_supported_viewports() {
    for (width, height) in [
        (320.0, 568.0),
        (390.0, 844.0),
        (600.0, 800.0),
        (1288.0, 820.0),
        (1440.0, 1000.0),
        (320.0, 320.0),
    ] {
        let mut app = LabelloApp::default();
        app.datasets.last_stats_completion = None;
        app.open_statistics();
        app.datasets.overview.scope = crate::statistics::StatisticsScope::Workspace;
        app.loading.stats = true;
        let mut harness = Harness::builder()
            .with_size(egui::vec2(width, height))
            .build_eframe(|_| app);
        for _ in 0..4 {
            harness.step();
        }
        let viewport = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(width, height));
        let modal = harness
            .get_by_role_and_label(egui::accesskit::Role::Window, "Dataset statistics")
            .rect();
        assert!(
            viewport.expand(1.0).contains_rect(modal),
            "statistics modal outside {width}x{height}: {modal:?}"
        );
        let close = harness.get_by_label("Close statistics").rect();
        assert!(close.height() >= 44.0 && viewport.contains_rect(close));
        assert!(harness.query_by_label("Loading statistics...").is_some());
        harness.state_mut().loading.stats = false;
        harness.state_mut().datasets.stats_error = Some("Service unavailable".into());
        harness.step();
        assert!(harness.query_by_label("Retry statistics").is_some());
        harness.state_mut().datasets.stats = stats(12);
        harness.state_mut().datasets.last_stats_completion = Some(Instant::now());
        harness.step();
        assert!(harness.query_by_label("Metric Images").is_some());
        assert!(
            harness
                .query_by_label("Statistics may be stale. Last refresh failed: Service unavailable")
                .is_some()
        );
        harness.state_mut().datasets.stats_error = None;
        harness.state_mut().loading.stats = true;
        harness.step();
        assert!(harness.query_by_label("Refreshing statistics").is_none());
        assert!(harness.query_by_label("Metric Images").is_some());
        harness.state_mut().loading.stats = false;
        harness.state_mut().datasets.stats = DatasetStats::default();
        harness.step();
        assert!(harness.query_by_label("No enabled workflows").is_some());
        harness.state_mut().runtime.error =
            Some("The workflow request could not complete. ".repeat(12));
        for _ in 0..4 {
            harness.step();
        }
        assert!(
            viewport.expand(1.0).contains_rect(
                harness
                    .get_by_role_and_label(egui::accesskit::Role::Window, "Dataset statistics")
                    .rect()
            )
        );
        for _ in 0..4 {
            harness.step();
        }
        click(&mut harness, "Close statistics");
        assert!(
            !harness.state().navigation.statistics.open,
            "close at {width}x{height}"
        );
    }
}

#[test]
fn statistics_overlay_refresh_coalesces_during_image_load_and_rejects_old_auth_response() {
    let api = Rc::new(SpyApi::new());
    let mut app = base_live_app(api.clone());
    app.setup.started = true;
    app.datasets.metadata = Some(api.metadata());
    app.loading.image = true;
    app.open_statistics();
    let request = app
        .runtime
        .commands
        .iter()
        .find_map(|command| match command {
            UiCommand::Stats { request, .. } => Some(request.clone()),
            _ => None,
        })
        .expect("stats refresh can run during image loading");
    app.request_stats();
    app.refresh_stats_if_due();
    assert_eq!(
        app.runtime
            .commands
            .iter()
            .filter(|command| matches!(command, UiCommand::Stats { .. }))
            .count(),
        1
    );
    assert!(app.loading.image);
    app.begin_auth_epoch();
    app.runtime
        .tx
        .send(UiMessage::StatsLoaded {
            request,
            result: Ok(stats(99)),
        })
        .unwrap();
    app.process_messages(&egui::Context::default());
    assert_eq!(app.datasets.stats.total_images, 0);
    assert!(!app.navigation.statistics.open);
}

#[cfg(feature = "inspector-presets")]
#[test]
fn statistics_overlay_keeps_an_unsaved_annotation_and_its_selection() {
    use crate::inspector_presets::{self, InspectorPreset};
    let mut app = inspector_presets::build(InspectorPreset::Annotation, &egui::Context::default());
    app.create_bbox(BoundingBox {
        x: 0.25,
        y: 0.3,
        width: 0.2,
        height: 0.2,
    });
    let annotations = app.work.annotations.clone();
    let selected = app.work.selected_annotation.clone();
    let assignment = app.work.assignment.clone();
    let queue_len = app.work.queue.len();
    assert_eq!(app.work.save_status, SaveStatus::Dirty);
    app.open_view(AppView::Stats);
    let mut harness = Harness::builder()
        .with_size(egui::vec2(1288.0, 820.0))
        .build_eframe(|_| app);
    for _ in 0..4 {
        harness.step();
    }
    harness.key_press(egui::Key::Escape);
    for _ in 0..3 {
        harness.step();
    }
    assert!(!harness.state().navigation.statistics.open);
    assert_eq!(harness.state().work.annotations, annotations);
    assert_eq!(harness.state().work.selected_annotation, selected);
    assert_eq!(harness.state().work.assignment, assignment);
    assert_eq!(harness.state().work.queue.len(), queue_len);
}

#[cfg(feature = "inspector-presets")]
#[test]
fn statistics_overlay_cannot_mask_companion_reconciliation_and_resumes_after_cancel() {
    use crate::inspector_presets::{self, InspectorPreset};
    for size in [egui::vec2(1440.0, 1000.0), egui::vec2(320.0, 320.0)] {
        let mut harness = Harness::builder().with_size(size).build_eframe(|ctx| {
            inspector_presets::build(InspectorPreset::MigrationDiscovery, &ctx.egui_ctx)
        });
        harness.run_steps(3);
        let assignment = harness.state().work.assignment.clone();
        let annotations = harness.state().work.annotations.clone();
        let cursor = harness.state().work.migration.cursor.clone();
        let epoch = harness.state().workspace_epoch;
        harness.state_mut().open_view(AppView::Stats);
        harness
            .state_mut()
            .work
            .migration
            .pending_companion_reconciliation =
            Some(labello_domain::AnnotationId::from("discovered-object-1"));
        harness.run_steps(3);
        assert!(harness.state().navigation.statistics.open);
        assert!(harness.query_by_label("Reconcile companion box?").is_some());
        assert!(harness.query_by_label("Dataset statistics").is_none());
        harness.key_press(egui::Key::ArrowRight);
        harness.run_steps(2);
        assert!(!harness.state().work.migration.busy);
        harness.key_press(egui::Key::Escape);
        harness.run_steps(3);
        assert!(
            harness
                .state()
                .work
                .migration
                .pending_companion_reconciliation
                .is_none()
        );
        assert!(harness.query_by_label("Dataset statistics").is_some());
        assert!(harness.state().navigation.statistics.open);
        harness.key_press(egui::Key::Escape);
        harness.run_steps(3);
        assert!(!harness.state().navigation.statistics.open);
        assert_eq!(harness.state().work.assignment, assignment);
        assert_eq!(harness.state().work.annotations, annotations);
        assert_eq!(harness.state().work.migration.cursor, cursor);
        assert_eq!(harness.state().workspace_epoch, epoch);
    }
}

#[test]
fn statistics_overlay_resizes_using_immediate_repaints_without_waiting_for_refresh() {
    let api = Rc::new(SpyApi::new());
    let mut harness = loaded_work_harness(api.clone());
    harness.set_size(egui::vec2(1440.0, 1000.0));
    harness.state_mut().open_view(AppView::Stats);
    harness.run();
    let assignment = harness.state().work.assignment.clone();
    let annotations = harness.state().work.annotations.clone();
    let epoch = harness.state().workspace_epoch;
    let counts = api.counts();
    for size in [
        egui::vec2(320.0, 320.0),
        egui::vec2(390.0, 844.0),
        egui::vec2(600.0, 800.0),
        egui::vec2(1288.0, 820.0),
        egui::vec2(1440.0, 1000.0),
    ] {
        harness.set_size(size);
        // Honor immediate repaint requests, without forcing later timer/input frames.
        harness.run();
        let rect = harness.get_by_label("Dataset statistics").rect();
        assert!(
            rect.left() >= -0.5
                && rect.top() >= -0.5
                && rect.right() <= size.x + 0.5
                && rect.bottom() <= size.y + 0.5,
            "statistics did not settle inside {size:?}: {rect:?}"
        );
        assert_control_inside(
            &harness,
            "Close statistics",
            egui::accesskit::Role::Button,
            size.x,
            size.y,
        );
        assert_eq!(harness.state().work.assignment, assignment);
        assert_eq!(harness.state().work.annotations, annotations);
        assert_eq!(harness.state().workspace_epoch, epoch);
    }
    assert_eq!(api.counts().release_assignment, counts.release_assignment);
    assert_eq!(api.counts().record_review, counts.record_review);
}

#[test]
fn mobile_other_highlights_keep_charts_and_empty_states() {
    use crate::inspector_presets::{self, InspectorPreset};
    for size in [
        egui::vec2(195.0, 422.0),
        egui::vec2(320.0, 568.0),
        egui::vec2(390.0, 844.0),
        egui::vec2(600.0, 800.0),
        egui::vec2(320.0, 320.0),
    ] {
        let mut harness = Harness::builder().with_size(size).build_eframe(|ctx| {
            inspector_presets::build(InspectorPreset::Statistics, &ctx.egui_ctx)
        });
        harness.run_steps(4);
        harness.get_by_label("Other highlights").scroll_to_me();
        harness.run_steps(4);
        harness.get_by_label("Other highlights").click();
        harness.run_steps(4);
        let viewport = egui::Rect::from_min_size(egui::Pos2::ZERO, size);
        for metric in ["Labeled", "Reviewed", "Acceptance"] {
            let prefix = format!("{metric}: rank 1, ");
            harness.get_by_label_contains(&prefix).scroll_to_me();
            harness.run_steps(4);
            let bar = harness.get_by_label_contains(&prefix).rect();
            assert!(viewport.contains_rect(bar), "highlight bar outside {size:?}: {bar:?}");
        }
        assert!(harness.get_by_label("Most labeled").rect().top()
            < harness.get_by_label("Most reviewed").rect().top());
        assert!(harness.get_by_label("Most reviewed").rect().top()
            < harness.get_by_label("Highest acceptance").rect().top());
        assert!(harness.query_by_label_contains("Reviewed: rank 1, Alexandra Long Contributor Name").is_some());
        for person in harness.state_mut().datasets.stats.contributors.as_mut().unwrap().values_mut() {
            for day in &mut person.history {
                day.reviewed = 0;
                day.accepted = 0;
                day.rejected = 0;
            }
        }
        harness.run_steps(4);
        assert_eq!(harness.query_all_by_label("No ranked activity").count(), 2);
        assert!(harness.query_by_label("Labeled: rank 1, Taylor, 600").is_some());
    }
}

#[test]
fn statistics_score_chart_leads_and_mobile_controls_are_reachable() {
    use crate::inspector_presets::{self, InspectorPreset};
    for size in [
        egui::vec2(195.0, 422.0),
        egui::vec2(320.0, 568.0),
        egui::vec2(390.0, 844.0),
        egui::vec2(600.0, 800.0),
        egui::vec2(1288.0, 820.0),
        egui::vec2(1440.0, 1000.0),
        egui::vec2(320.0, 320.0),
    ] {
        let mut harness = Harness::builder().with_size(size).build_eframe(|ctx| {
            inspector_presets::build(InspectorPreset::Statistics, &ctx.egui_ctx)
        });
        harness.run_steps(4);
        for (before, after) in [
            ("Leaderboard", "Highest score"),
            ("Highest score", "Rankings"),
            ("Rankings", "Daily activity"),
            ("Daily activity", "Dataset totals"),
            ("Dataset totals", "Per workflow"),
            ("Per workflow", "Per Class"),
            ("Per Class", "Throughput"),
        ] {
            assert!(
                harness.get_by_role_and_label(egui::accesskit::Role::Label, before).rect().bottom()
                    < harness.get_by_label(after).rect().top(),
                "{before} must precede {after} at {size:?}"
            );
        }
        let heading = harness.get_by_role_and_label(egui::accesskit::Role::Label, "Leaderboard").rect();
        let scope = harness.get_by_role_and_label(egui::accesskit::Role::ComboBox, "Statistics for").rect();
        let close = harness.get_by_label("Close statistics").rect();
        assert!(scope.bottom() <= heading.top(), "dataset scope belongs in the fixed header at {size:?}");
        if size.x >= 1288.0 {
            let history = harness.get_by_label("History graph").rect();
            let period = harness.get_by_label("Period").rect();
            assert!((scope.center().y - close.center().y).abs() <= 1.0);
            assert!((heading.center().y - history.center().y).abs() <= 1.0);
            assert!((heading.center().y - period.center().y).abs() <= 1.0);
            assert!(heading.right() < history.left() && history.right() < period.left());
            assert!((period.right() - close.right()).abs() < 40.0,
                "period selector belongs at the right edge");
        }
        assert!(harness.query_by_label("Most labeled").is_none(), "secondary podiums start collapsed");
        assert!(harness.get_by_label("Highest score").rect().top()
            - harness.get_by_role_and_label(egui::accesskit::Role::Label, "Leaderboard").rect().top() < if size.x < 260.0 { 320.0 } else { 230.0 },
            "score chart must lead without expanding a disclosure at {size:?}");
        let score_bar = harness.get_by_label("Score: rank 1, Taylor, 1627, 2648000 score hundredths").rect();
        assert!(score_bar.width() > (size.x.min(1050.0) - 100.0) / 4.0,
            "score chart must use the full content width at {size:?}: {score_bar:?}");
        let viewport = egui::Rect::from_min_size(egui::Pos2::ZERO, size);
        let mut controls = vec![
            "Activity period",
            "Activity for",
            "Activity day",
            "Previous day",
            "Next day",
            "History graph",
            "Period",
        ];
        let compact_sort = harness.query_by_label("Sort rankings").is_some();
        if compact_sort {
            controls.extend(["Sort rankings", "Reverse ranking order"]);
            assert!(harness.query_by_label("Sort by Score").is_none());
            assert_eq!(harness.get_by_label("Sort rankings").value().as_deref(), Some("Score"));
        } else {
            controls.extend(["Sort by Person", "Sort by Labeled", "Sort by Reviewed", "Sort by Acceptance", "Sort by Score"]);
        }
        for label in controls {
            harness.get_by_label(label).scroll_to_me();
            harness.run_steps(4);
            let rect = harness.get_by_label(label).rect();
            assert!(
                viewport.contains_rect(rect),
                "{label} unreachable at {size:?}: {rect:?}"
            );
            assert!(
                rect.height() >= 44.0,
                "{label} has a short touch target: {rect:?}"
            );
        }
        if compact_sort {
            for metric in ["Reviewed", "Acceptance", "Person", "Labeled", "Score"] {
                harness.get_by_label("Sort rankings").scroll_to_me();
                harness.run_steps(3);
                harness.get_by_label("Sort rankings").click();
                harness.run_steps(3);
                harness.get_by_role_and_label(egui::accesskit::Role::Button, metric).scroll_to_me();
                harness.run_steps(3);
                harness.get_by_role_and_label(egui::accesskit::Role::Button, metric).click();
                harness.run_steps(3);
                assert_eq!(harness.get_by_label("Sort rankings").value().as_deref(), Some(metric));
            }
            harness.get_by_label("Reverse ranking order").focus();
            harness.key_press(egui::Key::Space);
            harness.run_steps(3);
            assert_eq!(harness.get_by_label("Reverse ranking order").value().as_deref(), Some("Ascending"));
            assert!(harness.get_by_label("#5  Alexandra Long Contributor Name").rect().top()
                < harness.get_by_label("#1  Taylor").rect().top());
            harness.key_press(egui::Key::Space);
            harness.run_steps(3);
            assert_eq!(harness.get_by_label("Reverse ranking order").value().as_deref(), Some("Descending"));
            if size.x >= 320.0 {
                let first = harness.get_by_label("#1  Taylor").rect();
                let second = harness.get_by_label("#2  Charlie").rect();
                assert!(second.top() - first.top() < 120.0, "mobile rankings should remain compact at {size:?}: {first:?} to {second:?}");
            }
        }
        let name = if size.x < 700.0 {
            "#5  Alexandra Long Contributor Name"
        } else {
            "Alexandra Long Contributor Name"
        };
        assert!(
            harness.query_all_by_label(name).next().is_some(),
            "full contributor name must remain accessible"
        );
        harness.get_by_label("Close statistics").focus();
        for _ in 0..32 {
            harness.key_press(egui::Key::Tab);
            harness.run_steps(4);
            if harness.get_by_label("Previous day").is_focused() {
                break;
            }
        }
        assert!(harness.get_by_label("Previous day").is_focused());
        assert!(viewport.contains_rect(harness.get_by_label("Previous day").rect()));
        harness.key_press(egui::Key::Space);
        harness.run_steps(3);
        let yesterday = labello_domain::now().date_naive() - chrono::Days::new(1);
        assert!(
            harness
                .query_by_label(&format!(
                    "Selected day {yesterday}: 0 activities · 0 labeled · 0 reviewed"
                ))
                .is_some()
        );
        harness.get_by_label("Next day").focus();
        harness.key_press(egui::Key::Space);
        harness.run_steps(3);
        harness.get_by_label("Activity day").scroll_to_me();
        harness.run_steps(4);
        harness.get_by_label("Activity day").click();
        harness.run_steps(3);
        let yesterday = labello_domain::now().date_naive() - chrono::Days::new(1);
        harness.get_by_label(&yesterday.to_string()).click();
        harness.run_steps(3);
        assert!(
            harness
                .query_by_label(&format!(
                    "Selected day {yesterday}: 0 activities · 0 labeled · 0 reviewed"
                ))
                .is_some()
        );
        harness.get_by_label("History graph").scroll_to_me();
        harness.run_steps(4);
        harness.get_by_label("History graph").click();
        harness.run_steps(3);
        harness.get_by_label("Compare people").scroll_to_me();
        harness.run_steps(4);
        let compare = harness.get_by_label("Compare people").rect();
        assert!(
            viewport.contains_rect(compare) && compare.height() >= 44.0,
            "Compare people at {size:?}: {compare:?}"
        );
        harness.get_by_label("Compare people").click();
        harness.run_steps(3);
        let person = harness.get_by_role_and_label(
            egui::accesskit::Role::Button,
            "Alexandra Long Contributor Name",
        );
        assert!(person.rect().width() <= 240.0 && person.rect().height() >= 44.0);
        person.focus();
        harness.key_press(egui::Key::Space);
        harness.run_steps(3);
        harness.key_press(egui::Key::Escape);
        harness.run_steps(3);
        assert!(harness.state().navigation.statistics.open);
        harness.key_press(egui::Key::Escape);
        harness.run_steps(3);
        assert!(!harness.state().navigation.statistics.open);
    }
}

#[cfg(feature = "inspector-presets")]
#[test]
fn populated_statistics_preset_keeps_five_state_counts_inside_resized_overlay() {
    use crate::inspector_presets::{self, InspectorPreset};
    let mut harness = Harness::builder()
        .with_size(egui::vec2(1440.0, 1000.0))
        .build_eframe(|ctx| inspector_presets::build(InspectorPreset::Statistics, &ctx.egui_ctx));
    harness.state_mut().work.tasks[0].name = "A long descriptive task name with several words to exercise wrapping in compact statistics cards".into();
    for (width, height) in viewport_sizes().into_iter().chain([(390.0, 844.0), (320.0, 320.0)]) {
        harness.set_size(egui::vec2(width, height));
        harness.run();
        let rect = harness.get_by_label("Dataset statistics").rect();
        assert!(rect.left() >= -0.5 && rect.right() <= width + 0.5, "overflow at {width}: {rect:?}");
        assert_label_inside(&harness, "Statistics", width, height);

    }
}

#[test]
fn global_statistics_scope_preserves_work_and_rejects_obsolete_results() {
    use crate::statistics::StatisticsScope;
    let mut harness = loaded_work_harness(Rc::new(SpyApi::new()));
    step_until(&mut harness, 20, |app| !app.loading.stats && app.auth.preferences.pending.is_none());
    harness.state_mut().runtime.api = None;
    let dataset = harness.state().config.dataset_id.clone();
    let assignment = harness.state().work.assignment.clone();
    let epoch = harness.state().workspace_epoch;
    let annotations = harness.state().work.annotations.clone();
    harness.state_mut().open_statistics();
    harness.state_mut().select_statistics_scope(StatisticsScope::All);
    harness.state_mut().datasets.overview.pending = Some(700);
    let mut row = labello_client::DatasetStatistics {
        dataset_id: DatasetId::from("other"), name: "Another dataset with a long name".into(),
        tasks: harness.state().work.tasks.clone(), classes: harness.state().work.classes.clone(),
        imbalance: None, stats: stats(30),
    };
    harness.state_mut().accept_overview(699, Ok(vec![row.clone()]));
    assert!(harness.state().datasets.overview.rows.is_empty());
    harness.state_mut().accept_overview(700, Ok(vec![row.clone()]));
    harness.step();
    assert!(harness.query_by_role_and_label(egui::accesskit::Role::ComboBox, "Statistics for").is_some());
    for (width, height) in [(320., 320.), (320., 568.), (390., 844.), (600., 800.), (1288., 820.), (1440., 1000.)] {
        harness.set_size(egui::vec2(width, height));
        harness.step();
        assert_visible_controls_clamped(&harness, width, height);
    }
    harness.state_mut().select_statistics_scope(StatisticsScope::Dataset(row.dataset_id.clone()));
    harness.state_mut().datasets.overview.pending = Some(701);
    harness.state_mut().accept_overview(701, Ok(vec![row.clone()]));
    assert_eq!(harness.state().datasets.overview.rows[0].stats, row.stats);
    assert_eq!(harness.state().config.dataset_id, dataset);
    assert_eq!(harness.state().work.assignment, assignment);
    assert_eq!(harness.state().work.annotations, annotations);
    assert_eq!(harness.state().workspace_epoch, epoch);
    // A successful refresh that no longer contains the selected dataset revokes it.
    harness.state_mut().datasets.overview.pending = Some(702);
    row.dataset_id = DatasetId::from("different");
    harness.state_mut().accept_overview(702, Ok(vec![row]));
    assert!(harness.state().datasets.overview.rows.is_empty());
    assert!(harness.state().datasets.overview.completed.is_none());
    assert!(harness.state().datasets.overview.error.is_some());
    harness.state_mut().begin_auth_epoch();
    assert!(!harness.state().navigation.statistics.open);
    assert!(harness.state().datasets.overview.rows.is_empty());
}

#[test]
fn global_statistics_open_without_loading_a_work_dataset() {
    let mut harness = loaded_work_harness(Rc::new(SpyApi::new()));
    harness.state_mut().datasets.metadata = None;
    harness.state_mut().view = AppView::Setup;
    harness.state_mut().runtime.commands.clear();
    harness.state_mut().open_view(AppView::Stats);
    assert_eq!(harness.state().view, AppView::Setup);
    assert!(harness.state().navigation.statistics.open);
    assert_eq!(harness.state().datasets.overview.scope, crate::statistics::StatisticsScope::All);
    assert!(harness.state().runtime.commands.iter().any(|command| matches!(command, UiCommand::Overview { .. })));
    assert!(!harness.state().runtime.commands.iter().any(|command| matches!(command, UiCommand::LoadDataset { .. })));
}

#[test]
fn global_shortcut_migration_is_explicit_and_preserves_unsaved_edits() {
    let mut harness = loaded_work_harness(Rc::new(SpyApi::new()));
    step_until(&mut harness, 20, |app| app.auth.preferences.pending.is_none());
    harness.state_mut().runtime.api = None;
    harness.state_mut().open_shortcut_settings();
    let old = harness.state().work.keybindings.clone();
    let mut saved = old.clone();
    saved.pan_drag_modifier = labello_domain::PanDragModifier::Alt;
    harness.state_mut().auth.preferences.pending = Some(800);
    harness.state_mut().accept_preferences(800, Ok((old.clone(), vec![labello_client::LegacyKeybindings {
        dataset_id: DatasetId::from("old"), name: "Previous dataset".into(), bindings: saved.clone(),
    }])));
    harness.step();
    harness.step();
    harness.get_by_role_and_label(egui::accesskit::Role::ComboBox, "Choose saved shortcuts").click();
    harness.step();
    harness.get_by_label("Previous dataset (old)").click();
    harness.step();
    assert_eq!(harness.state().work.shortcut_settings.draft.as_ref(), Some(&saved));
    assert_eq!(harness.state().work.keybindings, old);
    // A delayed account load cannot discard the user's chosen migration draft.
    harness.state_mut().auth.preferences.pending = Some(801);
    harness.state_mut().accept_preferences(801, Ok((old, Vec::new())));
    assert_eq!(harness.state().work.shortcut_settings.draft.as_ref(), Some(&saved));
}

#[test]
fn global_statistics_failure_waits_for_overview_retry_without_a_work_dataset() {
    let mut harness = loaded_work_harness(Rc::new(SpyApi::new()));
    step_until(&mut harness, 20, |app| !app.loading.stats && app.auth.preferences.pending.is_none());
    let app = harness.state_mut();
    app.datasets.metadata = None;
    app.datasets.summaries.clear();
    app.datasets.last_stats_attempt = None;
    app.open_statistics();
    let first = app.datasets.overview.pending.unwrap();
    app.accept_overview(first, Err("Service unavailable".to_owned().into()));
    app.runtime.commands.clear();
    app.refresh_stats_if_due();
    assert!(app.datasets.overview.pending.is_none(), "the workspace timer must not immediately hide an overview failure");
    assert!(app.runtime.commands.is_empty());
    assert!(app.datasets.overview.error.is_some());
    app.datasets.overview.attempted = Some(Instant::now() - Duration::from_secs(4));
    app.refresh_stats_if_due();
    assert_eq!(app.runtime.commands.iter().filter(|command| matches!(command, UiCommand::Overview { .. })).count(), 1);
    let retry = app.datasets.overview.pending.unwrap();
    app.accept_overview(retry, Err("Service unavailable".to_owned().into()));
    app.runtime.api = None;
    harness.step();
    harness.get_by_label("Statistics unavailable");
    harness.get_by_label("Retry statistics");
}

#[cfg(feature = "inspector-presets")]
#[test]
fn streak_item_tooltip_wraps_inside_narrow_viewports() {
    for width in [320.0, 390.0, 600.0] {
        let mut harness = Harness::builder().with_size(egui::vec2(width, 568.0)).build_eframe(|ctx| {
            crate::inspector_presets::build(crate::inspector_presets::InspectorPreset::StreakLit, &ctx.egui_ctx)
        });
        harness.get_by_label("Close statistics").click();
        harness.run_steps(3);
        harness.ctx.all_styles_mut(|style| style.interaction.tooltip_delay = 0.0);
        harness.get_by_label_contains("Your streak:").hover();
        harness.run_steps(5);
        let tooltip = harness.get_by_role_and_label(egui::accesskit::Role::Label,
            "Your streak: 4 day streak · 20/20 annotation items today · 2/30 review items today · Flame lit.");
        assert!(tooltip.rect().left() >= 0.0 && tooltip.rect().right() <= width, "tooltip exceeds viewport");
    }
}

#[test]
fn header_success_then_first_summary_failure_offers_retry_without_image_count() {
    let api = Rc::new(SpyApi::new());
    api.state.borrow_mut().personal_activity = Some(labello_client::CurrentUserActivity::sample(
        "demo".into(), "admin".into(), &stats(2), labello_domain::now(), Default::default(),
    ));
    let mut harness = loaded_work_harness(api.clone());
    step_until(&mut harness, 20, |app| app.datasets.personal_activity.is_some());
    assert_eq!(api.counts().dataset_stats, 0);
    api.state.borrow_mut().fail_dataset_stats = true;
    harness.state_mut().open_statistics();
    harness.state_mut().datasets.overview.scope = crate::statistics::StatisticsScope::Workspace;
    step_until(&mut harness, 20, |app| app.datasets.stats_error.is_some());
    harness.step();
    harness.get_by_label("Retry statistics");
    assert!(harness.query_by_label("Metric Images").is_none());
}
