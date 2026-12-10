use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};

const LABEL: &str = "overlay";
const WIDTH: f64 = 320.0;
const MARGIN: f64 = 16.0;

static INTERACTIVE: AtomicBool = AtomicBool::new(false);

pub fn is_open(app: &tauri::AppHandle) -> bool {
    use tauri::Manager;
    app.get_webview_window(LABEL).is_some()
}

pub fn create(app: &tauri::AppHandle, init_script: &str) -> bool {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    if is_open(app) {
        return true;
    }
    let (x, y, height) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let size = m.size();
            let scale = m.scale_factor();
            let w = size.width as f64 / scale;
            let h = size.height as f64 / scale;
            let tall = 560.0_f64.min(h - MARGIN * 2.0);
            (w - WIDTH - MARGIN, MARGIN, tall)
        })
        .unwrap_or((100.0, MARGIN, 560.0));

    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html?overlay=true".into()))
        .title("")
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .skip_taskbar(true)
        .focused(false)
        .always_on_top(true)
        .shadow(false)
        .inner_size(WIDTH, height)
        .position(x, y)
        .on_navigation(|url| crate::ipc_security::app_document(url, cfg!(debug_assertions)))
        .additional_browser_args(crate::BROWSER_ARGS)
        .initialization_script(init_script)
        .build();

    match built {
        Ok(win) => {
            let _ = win.set_ignore_cursor_events(true);
            let _ = win.set_always_on_top(true);
            INTERACTIVE.store(false, Ordering::SeqCst);
            true
        }
        Err(_) => false,
    }
}

pub fn close(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(win) = app.get_webview_window(LABEL) {
        let _ = win.destroy();
    }
    INTERACTIVE.store(false, Ordering::SeqCst);
}

pub fn toggle(app: &tauri::AppHandle, init_script: &str, allowed: bool) -> Value {
    if !allowed {
        close(app);
        return json!(false);
    }
    if is_open(app) {
        close(app);
        return json!(false);
    }
    json!(create(app, init_script))
}

pub fn set_interactive(
    app: &tauri::AppHandle,
    next: bool,
    emit: &dyn Fn(&str, Value),
) -> Value {
    use tauri::Manager;
    let Some(win) = app.get_webview_window(LABEL) else { return json!(false) };
    INTERACTIVE.store(next, Ordering::SeqCst);
    let _ = win.set_ignore_cursor_events(!next);
    emit("overlay:interactive", json!({ "interactive": next }));
    json!(next)
}

pub fn is_interactive() -> Value {
    json!(INTERACTIVE.load(Ordering::SeqCst))
}

pub fn show_hint(
    app: &tauri::AppHandle,
    init_script: &str,
    accelerator: &str,
    emit: impl Fn(&str, Value) + Send + 'static,
) -> Value {
    let fresh = !is_open(app);
    if fresh {
        create(app, init_script);
    }
    if !is_open(app) {
        return json!(false);
    }
    emit("overlay:hint", json!({ "accelerator": accelerator }));

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(7));
        emit("overlay:hint", json!({ "accelerator": Value::Null }));
        if fresh {
            close(&handle);
        }
    });
    json!(true)
}

pub fn push_state(app: &tauri::AppHandle, state: &Value, emit: &dyn Fn(&str, Value)) {
    if !is_open(app) {
        return;
    }
    emit("overlay:state", state.clone());
}
