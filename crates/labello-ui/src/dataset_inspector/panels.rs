use super::*;
use egui::AtomExt as _;

impl LabelloApp {
    pub(crate) fn inspection_initial_loading(&self) -> bool {
        self.view == crate::app::AppView::Inspect
            && self.inspection.page.is_none()
            && self.inspection.gallery_error.is_none()
    }

    pub(crate) fn inspection_panels(&mut self, ui: &mut egui::Ui, layout: LayoutMode) {
        if self.inspection.drawer.is_none() && self.inspection.drawer_invoker.is_some() {
            if ui.ctx().memory(|m| m.top_modal_layer().is_none()) {
                let id = self.inspection.drawer_invoker.take().unwrap();
                ui.ctx().memory_mut(|m| m.request_focus(id));
            } else {
                ui.ctx().request_repaint();
            }
        }
        self.schedule_inspection_image();
        if self.inspection.page.is_none()
            && self.inspection.gallery_error.is_none()
            && !self
                .inspection
                .pending
                .values()
                .any(|a| matches!(a, InspectorAction::List(_)))
        {
            self.inspect_request(InspectorAction::List(self.inspection.query.clone()));
        }
        let available = (ui.available_width() - 30.0).max(1.0);
        let labels = if layout == LayoutMode::Compact {
            ["", "", "Fit image", "‹", "›", "↻"]
        } else {
            [
                "",
                "",
                "Fit image",
                crate::glossary::PREVIOUS_IMAGE,
                crate::glossary::NEXT_IMAGE,
                "Refresh image",
            ]
        };
        let mut rows = 1;
        let mut used = 0.0;
        for label in labels {
            let galley = egui::WidgetText::from(label).into_galley(
                ui,
                Some(egui::TextWrapMode::Extend),
                f32::INFINITY,
                egui::TextStyle::Button,
            );
            let width = (galley.size().x + 2.0 * ui.spacing().button_padding.x).max(44.0);
            if used > 0.0 && used + width > available {
                rows += 1;
                used = 0.0;
            }
            used += width + ui.spacing().item_spacing.x;
        }
        let height = 18.0 + rows as f32 * 44.0 + (rows - 1) as f32 * ui.spacing().item_spacing.y;
        egui::Panel::top("inspection-context")
            .min_size(height)
            .frame(theme::top_bar_frame().fill(theme::PANEL))
            .show(ui, |ui| self.inspection_context(ui, layout));
        if layout == LayoutMode::Wide {
            self.inspection.drawer = None;
            if !self.inspection.images_collapsed {
                egui::Panel::left("inspection-images")
                    .exact_size(420.0)
                    .resizable(false)
                    .frame(theme::side_frame().inner_margin(8.0))
                    .show(ui, |ui| {
                        self.inspection_gallery(ui);
                    });
            } else {
                ui.skip_ahead_auto_ids(1);
            }
            if !self.inspection.overlays_collapsed {
                egui::Panel::right("inspection-overlays")
                    .exact_size(300.0)
                    .resizable(false)
                    .frame(theme::side_frame())
                    .show(ui, |ui| {
                        egui::ScrollArea::vertical()
                            .scroll_source(crate::pointer_input::scroll_source(ui.ctx()))
                            .id_salt("inspection-overlays-scroll")
                            .show(ui, |ui| self.inspection_sidebar(ui));
                    });
            } else {
                ui.skip_ahead_auto_ids(1);
            }
        }
    }

    fn inspection_context(&mut self, ui: &mut egui::Ui, layout: LayoutMode) {
        if self.inspection_initial_loading() {
            return;
        }
        ui.spacing_mut().interact_size.x = ui.spacing().interact_size.x.max(44.0);
        let navigation_allowed = (self.inspection.replacement.is_none()
            || self.inspection.image_error.is_some())
            && self.inspection.reason.is_empty()
            && !self.inspection.busy()
            && !self
                .inspection
                .pending
                .values()
                .any(|a| matches!(a, InspectorAction::List(q) if q.page == 1));
        ui.horizontal_wrapped(|ui| {
            for (right, title) in [
                (false, crate::glossary::IMAGES),
                (true, crate::glossary::OVERLAYS),
            ] {
                let selected = if layout == LayoutMode::Wide {
                    if right {
                        !self.inspection.overlays_collapsed
                    } else {
                        !self.inspection.images_collapsed
                    }
                } else {
                    self.inspection.drawer == Some(right)
                };
                let icon_id = ui.id().with(("inspection-panel-icon", title));
                let icon = egui::Atom::custom(icon_id, egui::vec2(25.0, 16.0));
                let choice = egui::Button::new(egui::Atoms::new(icon))
                    .selected(selected)
                    .min_size(egui::vec2(44.0, 44.0))
                    .atom_ui(ui);
                let rect = choice.rect(icon_id);
                let response = choice.response.on_hover_text(title);
                response.widget_info(|| {
                    egui::WidgetInfo::selected(egui::WidgetType::Button, true, selected, title)
                });
                if let Some(rect) = rect {
                    crate::panels::paint_side_panel_toggle_icon(
                        ui,
                        rect,
                        !selected,
                        right,
                        ui.style().interact(&response).fg_stroke.color,
                    );
                }
                if response.clicked() {
                    if layout == LayoutMode::Wide {
                        if right {
                            self.inspection.overlays_collapsed = selected;
                        } else {
                            self.inspection.images_collapsed = selected;
                        }
                    } else {
                        self.inspection.drawer = if selected { None } else { Some(right) };
                        self.inspection.drawer_invoker = Some(response.id);
                    }
                }
            }
            if ui.button("Fit image").clicked() {
                self.inspection.canvas.fit_view();
            }
            let navigation = {
                let items = self
                    .inspection
                    .page
                    .as_ref()
                    .map(|p| p.items.as_slice())
                    .unwrap_or_default();
                let position = self
                    .inspection
                    .selected
                    .as_ref()
                    .and_then(|r| items.iter().position(|i| i.image.image_id == r.image_id));
                [
                    (true, crate::glossary::PREVIOUS_IMAGE, "‹"),
                    (false, crate::glossary::NEXT_IMAGE, "›"),
                ]
                .map(|(previous, label, icon)| {
                    let target = position
                        .and_then(|p| {
                            if previous {
                                p.checked_sub(1)
                            } else {
                                p.checked_add(1)
                            }
                        })
                        .and_then(|p| items.get(p))
                        .map(|i| i.image.clone());
                    (previous, label, icon, target, position)
                })
            };
            for (previous, label, icon, target, position) in navigation {
                let page_target = position.and(self.inspection.page.as_ref()).and_then(|p| {
                    if !previous
                        && p.page < p.total_pages
                        && self.inspection.gallery_error.is_none()
                    {
                        Some(p.page + 1)
                    } else {
                        None
                    }
                });
                let enabled = navigation_allowed && (target.is_some() || page_target.is_some());
                let response = ui.add_enabled(
                    enabled,
                    egui::Button::new(if layout == LayoutMode::Compact {
                        icon
                    } else {
                        label
                    })
                    .min_size(egui::vec2(44.0, 44.0)),
                );
                response.widget_info(|| {
                    egui::WidgetInfo::labeled(egui::WidgetType::Button, enabled, label)
                });
                if response.on_hover_text(label).clicked() {
                    if let Some(target) = target {
                        self.select_inspection_image(target);
                    } else if page_target.is_some() {
                        self.inspection.navigate_page = Some(false);
                        self.load_more_inspection_images();
                    }
                }
            }
            let refresh = ui.add_enabled(
                !self.inspection.busy()
                    && self.inspection.selected.is_some()
                    && !self
                        .inspection
                        .pending
                        .values()
                        .any(|a| matches!(a, InspectorAction::State(_))),
                egui::Button::new(if layout == LayoutMode::Compact {
                    "↻"
                } else {
                    "Refresh image"
                })
                .min_size(egui::vec2(44.0, 44.0)),
            );
            refresh.widget_info(|| {
                egui::WidgetInfo::labeled(
                    egui::WidgetType::Button,
                    refresh.enabled(),
                    "Refresh image",
                )
            });
            if refresh.on_hover_text("Refresh image").clicked() {
                let record = self.inspection.requested_image().cloned().unwrap();
                if self.inspection.reason.is_empty() {
                    self.select_inspection_image(record);
                } else {
                    self.inspection.return_tasks.clear();
                    self.inspection.retry = None;
                    self.inspection.state = None;
                    self.inspect_request(InspectorAction::State(record.image_id));
                }
            }
        });
    }

    fn inspection_sidebar(&mut self, ui: &mut egui::Ui) {
        if self.inspection.drawer == Some(true) {
            self.inspection_feedback(ui);
        }
        if let Some(record) = self.inspection.selected.clone() {
            let busy = self.inspection.busy()
                || self.inspection.replacement.is_some()
                || self.inspection.state.is_none()
                || self
                    .inspection
                    .pending
                    .values()
                    .any(|a| matches!(a, InspectorAction::State(id) if *id == record.image_id));
            self.inspection_controls(ui, &record, busy);
        } else {
            ui.label("Choose an image to see its annotations.");
        }
    }

    pub(crate) fn inspection_drawer(&mut self, ctx: &egui::Context, layout: LayoutMode) {
        if layout == LayoutMode::Wide {
            return;
        }
        let Some(right) = self.inspection.drawer else {
            return;
        };
        let screen = ctx.content_rect();
        let width = (if right { 300.0_f32 } else { 420.0_f32 }).min(screen.width() - 48.0);
        let height = (screen.height() - 64.0).max(120.0);
        let title = if right {
            crate::glossary::OVERLAYS
        } else {
            crate::glossary::IMAGES
        };
        let id = egui::Id::new("inspection-drawer");
        let area = egui::Modal::default_area(id)
            .anchor(
                if right {
                    egui::Align2::RIGHT_CENTER
                } else {
                    egui::Align2::LEFT_CENTER
                },
                egui::vec2(if right { -12.0 } else { 12.0 }, 0.0),
            )
            .default_width(width)
            .constrain_to(screen);
        let mut close = false;
        let response = theme::modal(ctx, id).area(area).show(ctx, |ui| {
            ui.set_width(width);
            ui.set_max_height(height);
            let button = ui.button(format!("Close {title}"));
            if self
                .inspection
                .drawer_invoker
                .is_some_and(|id| ctx.memory(|m| m.focused()) == Some(id))
            {
                button.request_focus();
            }
            close = button.clicked();
            if right {
                egui::ScrollArea::vertical()
                    .scroll_source(crate::pointer_input::scroll_source(ui.ctx()))
                    .id_salt("inspection-drawer-scroll")
                    .max_height((height - 54.0).max(60.0))
                    .show(ui, |ui| self.inspection_sidebar(ui));
            } else {
                egui::ScrollArea::vertical()
                    .scroll_source(crate::pointer_input::scroll_source(ui.ctx()))
                    .id_salt("inspection-images-drawer-scroll")
                    .max_height((height - 54.0).max(60.0))
                    .show(ui, |ui| {
                        ui.allocate_ui_with_layout(
                            egui::vec2(width, (height - 54.0).max(480.0)),
                            egui::Layout::top_down(egui::Align::Min),
                            |ui| self.inspection_gallery(ui),
                        );
                    });
            }
        });
        response
            .response
            .widget_info(|| egui::WidgetInfo::labeled(egui::WidgetType::Window, true, title));
        if close || response.should_close() || self.inspection.drawer.is_none() {
            self.inspection.drawer = None;
            ctx.request_repaint();
        }
    }
}

/// Icon-only toggle with the same type artwork as Annotate and Review workflows.
pub(super) fn annotation_type_toggle(
    ui: &mut egui::Ui,
    selected: &mut bool,
    annotation_type: &AnnotationType,
    label: &str,
) -> egui::Response {
    ui.push_id(label, |ui| {
        ui.scope(|ui| {
            ui.spacing_mut().button_padding = egui::vec2(8.0, 8.0);
            let icon_id = ui.id().with("annotation-type");
            let icon = egui::Atom::custom(icon_id, egui::vec2(28.0, 28.0));
            let choice = egui::Button::new(egui::Atoms::new(icon))
                .selected(*selected)
                .min_size(egui::vec2(44.0, 44.0))
                .atom_ui(ui);
            if let Some(rect) = choice.rect(icon_id) {
                crate::panels::workflow_type_icon(ui, icon_id, rect, annotation_type);
            }
            let mut response = choice
                .response
                .on_hover_text(label)
                .on_disabled_hover_text(label);
            if response.clicked() {
                *selected = !*selected;
                response.mark_changed();
            }
            response.widget_info(|| {
                egui::WidgetInfo::selected(
                    egui::WidgetType::Button,
                    ui.is_enabled(),
                    *selected,
                    label,
                )
            });
            response
        })
        .inner
    })
    .inner
}

pub(super) fn return_workflow_choice(
    ui: &mut egui::Ui,
    task: &labello_domain::TaskDefinition,
    selected: bool,
    eligible: bool,
    explanation: Option<&str>,
) -> egui::Response {
    ui.push_id(("return-workflow", &task.task_id), |ui| {
        ui.horizontal(|ui| {
            let info_width = if explanation.is_some() {
                44.0 + ui.spacing().item_spacing.x
            } else {
                0.0
            };
            let width = ui.available_width() - info_width;
            let icon_id = ui.id().with("type-icon");
            let choice = ui
                .add_enabled_ui(eligible, |ui| {
                    ui.set_width(width);
                    let choice = egui::Button::new((
                        egui::Atom::custom(icon_id, egui::vec2(28.0, 28.0)),
                        task.name
                            .as_str()
                            .atom_grow(true)
                            .atom_align(egui::Align2::LEFT_CENTER),
                    ))
                    .selected(selected)
                    .min_size(egui::vec2(width, 44.0))
                    .wrap()
                    .atom_ui(ui);
                    if let Some(rect) = choice.rect(icon_id) {
                        crate::panels::workflow_type_icon(ui, icon_id, rect, &task.annotation_type);
                    }
                    choice.response
                })
                .inner;
            choice.widget_info(|| {
                egui::WidgetInfo::selected(
                    egui::WidgetType::Button,
                    eligible && ui.is_enabled(),
                    selected,
                    format!("Return {} to review", task.name),
                )
            });
            if let Some(explanation) = explanation {
                let info = ui.add_sized([44.0, 44.0], egui::Button::new("i").frame(false));
                ui.painter().circle_stroke(
                    info.rect.center(),
                    9.0,
                    ui.style().interact(&info).fg_stroke,
                );
                info.widget_info(|| {
                    egui::WidgetInfo::labeled(
                        egui::WidgetType::Button,
                        ui.is_enabled(),
                        format!("Why {} cannot return to review", task.name),
                    )
                });
                ui.ctx()
                    .accesskit_node_builder(info.id, |node| node.set_description(explanation));
                info.clone().on_hover_text(explanation);
                let popup = egui::Popup::menu(&info);
                let restore_focus =
                    popup.is_open() && ui.input(|input| input.key_pressed(egui::Key::Escape));
                popup.show(|ui| {
                    ui.set_max_width(260.0);
                    ui.label(explanation);
                });
                if restore_focus {
                    info.request_focus();
                }
            }
            choice
        })
        .inner
    })
    .inner
}

#[cfg(test)]
mod refresh_tests {
    use super::*;
    use egui_kittest::{Harness, kittest::Queryable};
    #[test]
    fn d13_refresh_with_reason_requests_state() {
        for reason in ["", "Recheck this work"] {
            let mut app = crate::inspector_presets::build(
                crate::inspector_presets::InspectorPreset::DatasetInspection,
                &egui::Context::default(),
            );
            app.inspection.reason = reason.into();
            let mut harness = Harness::builder()
                .with_size(egui::vec2(1440.0, 1000.0))
                .build_ui_state(
                    |ui, app: &mut LabelloApp| app.inspection_context(ui, LayoutMode::Wide),
                    app,
                );
            harness.run();
            harness.get_by_label("Refresh image").click();
            harness.run();
            assert_eq!(harness.state().inspection.reason, reason);
            assert!(
                harness
                    .state()
                    .inspection
                    .pending
                    .values()
                    .any(|action| matches!(action, InspectorAction::State(_))),
                "missing state request with reason {reason:?}"
            );
        }
    }
}
