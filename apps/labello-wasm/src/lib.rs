#[cfg(target_arch = "wasm32")]
use wasm_bindgen::JsCast;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg(target_arch = "wasm32")]
mod build_information;
#[cfg(any(target_arch = "wasm32", test))]
mod chunk_progress;
#[cfg(any(target_arch = "wasm32", test))]
mod config;
#[cfg(target_arch = "wasm32")]
mod motion;
#[cfg(target_arch = "wasm32")]
mod pen_input;
#[cfg(target_arch = "wasm32")]
mod raw_import;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen(start)]
pub fn start() {
    let mut logging = tracing_wasm::WASMLayerConfigBuilder::new();
    logging
        .set_report_logs_in_timings(false)
        .set_console_config(tracing_wasm::ConsoleConfig::ReportWithoutConsoleColor)
        .set_max_level(if cfg!(debug_assertions) {
            tracing::Level::DEBUG
        } else {
            tracing::Level::WARN
        });
    tracing_wasm::set_as_global_default_with_config(logging.build());
    console_error_panic_hook::set_once();
    tracing::info!(
        event = "wasm.started",
        version = env!("CARGO_PKG_VERSION"),
        "Labello WASM starting"
    );
    wasm_bindgen_futures::spawn_local(async {
        if let Err(error) = run().await {
            tracing::error!(
                event = "wasm.startup.failed",
                "Labello WASM failed to start"
            );
            web_sys::console::error_1(&error);
            show_startup_error(&error);
        }
    });
}

#[cfg(target_arch = "wasm32")]
async fn run() -> Result<(), JsValue> {
    let browser_config = config::load().await?;
    let config = app_config_from_url(&browser_config)?;
    let mut app = labello_ui::LabelloApp::live_http(config);
    app.start_session();
    // Poll discovery before synchronous WebGL setup blocks the browser thread.
    wasm_bindgen_futures::JsFuture::from(js_sys::Promise::resolve(&JsValue::UNDEFINED)).await?;
    let fonts = load_fonts().await;
    let canvas = rendering_canvas()?;
    let options = eframe::WebOptions::default();
    let runner = eframe::WebRunner::new();
    let input_runner = runner.clone();
    runner
        .start(
            canvas.clone(),
            options,
            Box::new(move |creation_context| {
                app.prepare_first_frame(&creation_context.egui_ctx);
                labello_ui::theme::apply_browser(&creation_context.egui_ctx, fonts);
                motion::install(&creation_context.egui_ctx);
                build_information::install(&mut app, &creation_context.egui_ctx);
                app.set_import_chunk_uploader(std::rc::Rc::new(|request| {
                    Box::pin(raw_import::upload_chunk(request))
                }));
                install_presence_visibility_listener(
                    app.presence_visibility_notifier(creation_context.egui_ctx.clone()),
                );
                Ok(Box::new(
                    pen_input::BrowserApp::new(
                        app,
                        canvas.clone(),
                        creation_context.egui_ctx.clone(),
                        &input_runner,
                    )
                    .map_err(|_| "could not install browser pen input")?,
                ))
            }),
        )
        .await?;
    Ok(())
}

#[cfg(target_arch = "wasm32")]
fn rendering_canvas() -> Result<web_sys::HtmlCanvasElement, JsValue> {
    let canvas = web_sys::window()
        .and_then(|window| window.document())
        .and_then(|document| document.get_element_by_id("labello-canvas"))
        .ok_or_else(|| JsValue::from_str("missing #labello-canvas element"))?
        .dyn_into::<web_sys::HtmlCanvasElement>()?;
    // A GPU process restart can invalidate the context created during download.
    // A new canvas lets WebRunner create a fresh context or use WebGL 1.
    if let Some(context) = canvas.get_context("webgl2")?
        && let Ok(gl) = context.dyn_into::<web_sys::WebGl2RenderingContext>()
        && (gl.is_context_lost() || gl.get_supported_extensions().is_none())
    {
        let replacement = canvas
            .clone_node()?
            .dyn_into::<web_sys::HtmlCanvasElement>()?;
        canvas.replace_with_with_node_1(&replacement)?;
        return Ok(replacement);
    }
    Ok(canvas)
}

#[cfg(target_arch = "wasm32")]
async fn load_fonts() -> Option<(Vec<u8>, Vec<u8>)> {
    let global = js_sys::global();
    let key = JsValue::from_str("__labelloFonts");
    let pending: js_sys::Promise = js_sys::Reflect::get(&global, &key).ok()?.dyn_into().ok()?;
    let _ = js_sys::Reflect::delete_property(&global, &key);
    let fonts: js_sys::Array = wasm_bindgen_futures::JsFuture::from(pending)
        .await
        .ok()?
        .dyn_into()
        .ok()?;
    let bytes = |index| {
        let buffer: js_sys::ArrayBuffer = fonts.get(index).dyn_into().ok()?;
        Some(js_sys::Uint8Array::new(&buffer).to_vec())
    };
    Some((bytes(0)?, bytes(1)?))
}

#[cfg(target_arch = "wasm32")]
fn install_presence_visibility_listener(notify: std::rc::Rc<dyn Fn()>) {
    let Some(document) = web_sys::window().and_then(|window| window.document()) else {
        return;
    };
    let current_document = document.clone();
    let listener = Closure::<dyn FnMut(web_sys::Event)>::new(move |_| {
        if !current_document.hidden() {
            notify();
        }
    });
    if document
        .add_event_listener_with_callback("visibilitychange", listener.as_ref().unchecked_ref())
        .is_ok()
    {
        listener.forget();
    }
}

#[cfg(target_arch = "wasm32")]
fn show_startup_error(error: &JsValue) {
    let Some(document) = web_sys::window().and_then(|window| window.document()) else {
        return;
    };
    let Some(status) = document.get_element_by_id("startup-status") else {
        return;
    };
    let message = error.as_string().unwrap_or_else(|| format!("{error:?}"));
    let _ = status.set_attribute("data-error", "true");
    status.set_text_content(Some(&format!(
        "Labello could not start. Reload after rebuilding the WASM application. Details: {message}"
    )));
}

#[cfg(target_arch = "wasm32")]
fn remove_startup_status() {
    if let Some(status) = web_sys::window()
        .and_then(|window| window.document())
        .and_then(|document| document.get_element_by_id("startup-status"))
    {
        status.remove();
    }
}

#[cfg(target_arch = "wasm32")]
fn app_config_from_url(
    browser_config: &config::BrowserConfig,
) -> Result<labello_ui::AppConfig, JsValue> {
    let window = web_sys::window().ok_or_else(|| JsValue::from_str("missing window"))?;
    let location = window.location();
    let search = location.search()?;
    let params = web_sys::UrlSearchParams::new_with_str(&search)?;
    Ok(labello_ui::AppConfig {
        api_base_url: config::resolve_api_base_url(
            params.get("api").as_deref(),
            browser_config,
            &location.protocol()?,
            &location.hostname()?,
        ),
        application_url: Some(location.href()?),
        user_id: labello_domain::UserId::from("demo_user"),
        dataset_id: labello_domain::DatasetId::from(param(&params, "dataset", "demo")),
        queue_size: queue_size(params.get("queueSize").as_deref()),
    })
}

#[cfg(any(target_arch = "wasm32", test))]
fn queue_size(_legacy_value: Option<&str>) -> usize {
    // Dataset administration owns the live queue target.
    labello_ui::IMAGE_QUEUE_SIZE
}

#[cfg(target_arch = "wasm32")]
fn param(params: &web_sys::UrlSearchParams, name: &str, default: &str) -> String {
    params.get(name).unwrap_or_else(|| default.to_string())
}

#[cfg(not(target_arch = "wasm32"))]
pub fn native_placeholder() {}

#[cfg(test)]
mod tests {
    use super::queue_size;

    #[test]
    fn queue_size_ignores_legacy_url_overrides() {
        assert_eq!(queue_size(None), 2);
        assert_eq!(queue_size(Some("invalid")), 2);
        assert_eq!(queue_size(Some("0")), 2);
        assert_eq!(queue_size(Some("1")), 2);
        assert_eq!(queue_size(Some("2")), 2);
        assert_eq!(queue_size(Some("99")), 2);
    }
}
