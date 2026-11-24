use std::sync::OnceLock;
use tauri::Manager;

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

pub fn init(app: &tauri::AppHandle) {
    let _ = APP.set(app.clone());
}

fn is_app_renderer(label: &str) -> bool {
    label == "main" || label.starts_with("float-")
}

pub fn tick(release_inactive: bool) {
    let Some(app) = APP.get() else { return };
    for label in app.webview_windows().keys().filter(|s| is_app_renderer(s)) {
        if let Some(view) = app.get_webview(label) {
            apply(view, release_inactive);
        }
    }
}

pub fn focused(window: &tauri::Window) {
    if is_app_renderer(window.label()) {
        if let Some(view) = window.get_webview(window.label()) {
            apply(view, false);
        }
    }
}

#[cfg(windows)]
fn apply(view: tauri::Webview, allow_low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows061::core::Interface;
    let window = view.window();
    let _ = view.with_webview(move |platform| {
        let drawing_popout = window.label() == "main" && crate::popout::any_visible(window.app_handle());
        let inactive = !drawing_popout && (!window.is_focused().unwrap_or(true)
            || window.is_minimized().unwrap_or(false)
            || !window.is_visible().unwrap_or(true));
        let target = if allow_low && inactive {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        unsafe {
            let Ok(core) = platform.controller().CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_19>()) else { return };
            let mut current = COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL;
            if core.MemoryUsageTargetLevel(&mut current).is_ok() && current != target {
                let _ = core.SetMemoryUsageTargetLevel(target);
            }
        }
    });
}

#[cfg(not(windows))]
fn apply(_: tauri::Webview, _: bool) {}
