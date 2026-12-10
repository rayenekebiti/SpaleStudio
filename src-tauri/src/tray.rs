use serde_json::Value;
use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

const TRAY_ID: &str = "spalestudio";

pub struct Brand {
    pub id: &'static str,
    pub png: &'static [u8],
    pub ico: &'static [u8],
}

macro_rules! brand_table {
    ($($id:literal),* $(,)?) => {
        [$(Brand {
            id: $id,
            png: include_bytes!(concat!("../icons/brand/", $id, ".png")),
            ico: include_bytes!(concat!("../icons/brand/", $id, ".ico")),
        }),*]
    };
}

static BRANDS: [Brand; 14] = brand_table![
    "dark", "pink", "graphite", "light", "void", "neon-rain", "nocturne", "driftwood", "kiln",
    "glacier", "acid", "velvet", "rosewood", "chalk",
];

pub fn brand(id: &str) -> &'static Brand {
    BRANDS.iter().find(|b| b.id == id).unwrap_or(&BRANDS[0])
}

fn tray_image(id: &str) -> Option<Image<'static>> {
    match Image::from_bytes(brand(id).png) {
        Ok(img) => Some(img),
        Err(e) => {
            crate::logline(&format!("[tray] brand icon for {id}: {e}"));
            None
        }
    }
}

#[derive(Clone)]
struct Status {
    tooltip: String,
}

impl Default for Status {
    fn default() -> Self {
        Status { tooltip: "SpaleStudio".to_string() }
    }
}

fn status() -> &'static Mutex<Status> {
    static S: std::sync::OnceLock<Mutex<Status>> = std::sync::OnceLock::new();
    S.get_or_init(|| Mutex::new(Status::default()))
}

pub static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Started with `--server`: this once with no window, whatever the settings say, and with the tray icon as the way
/// back to it.
pub static SERVING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The main window was built hidden and has not been shown yet.
static UNSHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn serving() -> bool { SERVING.load(std::sync::atomic::Ordering::SeqCst) }
pub fn started_hidden() { UNSHOWN.store(true, std::sync::atomic::Ordering::SeqCst); }

/// Whether the tray icon is wanted: when it is switched on, and always for a server, which has no other way back.
fn wants_tray(settings: &Settings, serving: bool) -> bool { serving || settings.enabled }

/// Whether SpaleStudio starts with no window: as a server, or straight to the tray when that is set. Either needs
/// the tray icon, the one way back to the window.
pub fn starts_hidden(settings: &Settings, serving: bool, tray: bool) -> bool { tray && (serving || settings.start_minimized) }

/// Whether closing the main window leaves SpaleStudio running in the tray rather than quitting it.
pub fn hides_on_close(settings: &Settings, serving: bool, tray: bool) -> bool { tray && (serving || settings.minimize_to_tray_on_close) }

pub struct Settings {
    pub enabled: bool,
    pub minimize_to_tray_on_close: bool,
    pub start_minimized: bool,
    pub start_on_startup: bool,
}

pub fn settings() -> Settings {
    let all = crate::core::read_settings(crate::data::current_user_id());
    let tray = all.get("tray").cloned().unwrap_or(Value::Null);
    settings_from(&tray)
}
fn settings_from(tray:&Value)->Settings {
    let flag = |k: &str, default: bool| tray.get(k).and_then(|v| v.as_bool()).unwrap_or(default);
    Settings {
        enabled: tray.get("enabled").and_then(Value::as_bool).unwrap_or_else(||flag("trayEnabled", true)),
        minimize_to_tray_on_close: flag("minimizeToTrayOnClose", false),
        start_minimized: flag("startMinimized", false),
        start_on_startup: flag("startOnStartup", false),
    }
}

#[cfg(test)]
mod automation_settings_tests {
    use super::*;
    #[test]
    fn automation_tray_current_enabled_precedes_legacy_without_profile_io(){
        assert!(!settings_from(&serde_json::json!({"enabled":false,"trayEnabled":true})).enabled);
        assert!(settings_from(&serde_json::json!({"enabled":true,"trayEnabled":false})).enabled);
        assert!(!settings_from(&serde_json::json!({"trayEnabled":false})).enabled);
        assert!(settings_from(&serde_json::json!({})).enabled);
        let settings=settings_from(&serde_json::json!({"minimizeToTrayOnClose":true,"startMinimized":true,"startOnStartup":true}));
        assert!(settings.minimize_to_tray_on_close&&settings.start_minimized&&settings.start_on_startup);
    }

    #[test]
    fn a_server_starts_with_no_window_keeps_its_tray_and_stays_when_closed_whatever_the_settings_say(){
        let plain=settings_from(&serde_json::json!({"enabled":false}));
        // Started normally with nothing set: a window, no tray, and closing it quits.
        assert!(!wants_tray(&plain,false)&&!starts_hidden(&plain,false,false)&&!hides_on_close(&plain,false,false));
        // With `--server`: the tray is there though switched off, no window, and closing the window keeps it running.
        assert!(wants_tray(&plain,true)&&starts_hidden(&plain,true,true)&&hides_on_close(&plain,true,true));
        // Without a tray icon there is no way back to a hidden window: it starts with one after all.
        assert!(!starts_hidden(&plain,true,false)&&!hides_on_close(&plain,true,false));
        // The three settings that make a server of it do the same on every start.
        let kept=settings_from(&serde_json::json!({"minimizeToTrayOnClose":true,"startMinimized":true,"startOnStartup":true}));
        assert!(wants_tray(&kept,false)&&starts_hidden(&kept,false,true)&&hides_on_close(&kept,false,true));
    }
}

pub fn exists(app: &AppHandle) -> bool {
    app.tray_by_id(TRAY_ID).is_some()
}

/// Shows the main window. One started hidden opens maximized the first time, as it does when started normally.
fn show(w: &tauri::Window) {
    if w.label() == "main" && UNSHOWN.swap(false, std::sync::atomic::Ordering::SeqCst) { let _ = w.maximize(); }
    let _ = w.show();
}

pub fn raise(app: &AppHandle) {
    if let Some(w) = app.get_window("main") {
        show(&w);
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(app, "openSpaleStudio", crate::i18n::text("Open SpaleStudio"), true, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "openTerminal", crate::i18n::text("Launch Claude Code terminal"), true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "openSettings", crate::i18n::text("Settings"), true, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "quit", crate::i18n::text("Quit"), true, None::<&str>)?)?;
    Ok(menu)
}

fn quit_targets(labels: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut targets = Vec::new();
    for label in labels {
        if label == "main" { return vec![label]; }
        if label.starts_with("float-") { targets.push(label); }
    }
    targets.sort();
    targets
}

pub fn init(app: &AppHandle) -> bool {
    if exists(app) {
        return true;
    }
    let menu = match build_menu(app) {
        Ok(m) => m,
        Err(e) => {
            crate::logline(&format!("[tray] menu: {e}"));
            return false;
        }
    };
    let tooltip = status().lock().unwrap_or_else(|e| e.into_inner()).tooltip.clone();
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(tooltip)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref().to_string();
            match id.as_str() {
                "quit" => {
                    QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
                    let targets = quit_targets(app.windows().into_keys());
                    if targets.is_empty() {
                        app.exit(0);
                    } else {
                        for label in targets {
                            if let Some(w) = app.get_window(&label) {
                                show(&w);
                                let _ = w.unminimize();
                                if let Err(error) = w.close() {
                                    crate::logline(&format!("[tray] guarded window close failed: {error}"));
                                }
                            }
                        }
                    }
                }
                action => {
                    raise(app);
                    let _ = app.emit("tray:action", serde_json::json!({ "action": action }));
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                raise(tray.app_handle());
            }
        });
    if let Some(icon) = tray_image(&crate::dialogs::theme_id()).or_else(|| app.default_window_icon().cloned()) {
        builder = builder.icon(icon);
    }
    match builder.build(app) {
        Ok(_) => true,
        Err(e) => {
            crate::logline(&format!("[tray] unavailable, continuing without it: {e}"));
            false
        }
    }
}

pub fn destroy(app: &AppHandle) {
    if let Some(t) = app.tray_by_id(TRAY_ID) {
        let _ = t.set_visible(false);
    }
    let _ = app.remove_tray_by_id(TRAY_ID);
}

pub fn apply_settings(app: &AppHandle) {
    if wants_tray(&settings(), serving()) {
        init(app);
    } else {
        destroy(app);
    }
}

pub fn set_status(app: &AppHandle, next: &Value) -> Value {
    {
        let mut s = status().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(t) = next.get("tooltip").and_then(|v| v.as_str()) {
            s.tooltip = t.to_string();
        }
    }
    if let Some(t) = app.tray_by_id(TRAY_ID) {
        let tooltip = status().lock().unwrap_or_else(|e| e.into_inner()).tooltip.clone();
        let _ = t.set_tooltip(Some(tooltip));
        if let Ok(menu) = build_menu(app) {
            let _ = t.set_menu(Some(menu));
        }
    }
    Value::Bool(true)
}

pub fn language_changed(app: &AppHandle) {
    if let Some(t) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_menu(app) {
            let _ = t.set_menu(Some(menu));
        }
    }
}

pub fn set_theme(app: &AppHandle, id: &str) -> Value {
    let b = brand(id);
    if let Some(t) = app.tray_by_id(TRAY_ID) {
        if let Some(img) = tray_image(b.id) {
            if let Err(e) = t.set_icon(Some(img)) {
                crate::logline(&format!("[tray] set icon for {id}: {e}"));
            }
        }
    }
    #[cfg(windows)]
    {
        let handle = app.clone();
        let ico = b.ico;
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = handle.get_webview_window("main") {
                crate::set_native_window_icon_bytes(&w, ico);
            }
        });
    }
    Value::Bool(true)
}

#[cfg(test)]
mod brand_tests {
    use super::{brand, BRANDS};
    #[test]
    fn every_theme_has_both_rasters_and_unknown_falls_back_to_dark() {
        for b in BRANDS.iter() {
            assert!(b.png.starts_with(b"\x89PNG"), "{} png", b.id);
            assert_eq!(&b.ico[..4], &[0, 0, 1, 0], "{} ico header", b.id);
        }
        assert_eq!(brand("kiln").id, "kiln");
        assert_eq!(brand("no-such-theme").id, "dark");
        assert_eq!(brand("").id, "dark");
    }
}

#[cfg(test)]
mod quit_tests {
    use super::quit_targets;
    fn targets(labels: &[&str]) -> Vec<String> {
        quit_targets(labels.iter().map(|s| s.to_string()))
    }
    #[test]
    fn main_keeps_its_existing_confirmation_owner() {
        assert_eq!(targets(&["float-editor", "main", "float-agent"]), vec!["main"]);
    }
    #[test]
    fn absent_main_never_authorizes_exit_over_detached_work() {
        assert_eq!(targets(&["overlay", "float-editor", "browser-1", "float-agent"]),
            vec!["float-agent", "float-editor"]);
        assert_eq!(targets(&["float-only"]), vec!["float-only"]);
    }
    #[test]
    fn direct_exit_requires_no_draft_capable_windows() {
        assert!(targets(&[]).is_empty());
        assert!(targets(&["overlay", "browser-1"]).is_empty());
    }
}
