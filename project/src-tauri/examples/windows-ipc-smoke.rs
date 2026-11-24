#![cfg_attr(windows, windows_subsystem = "windows")]
use std::sync::{atomic::{AtomicUsize, Ordering}, Mutex};
use tauri::{ipc::Channel, Manager};
#[path = "../src/ipc_security.rs"]
mod ipc_security;
#[path = "../src/main_viewport.rs"]
mod main_viewport;
mod ui_watch { pub fn geometry() {} }

#[derive(Default)]
struct Fixture {
    calls: AtomicUsize,
    channel: Mutex<Option<Channel<serde_json::Value>>>,
}

#[tauri::command]
fn bridge(value: serde_json::Value, webview: tauri::Webview, state: tauri::State<'_, Fixture>) -> Result<serde_json::Value, String> {
    ipc_security::require_app(&webview)?;
    if value == "bounds" {
        let size = webview.window().inner_size().map_err(|e| e.to_string())?;
        return Ok(serde_json::json!({"width":size.width,"height":size.height}));
    }
    let calls = state.calls.fetch_add(1, Ordering::SeqCst) + 1;
    Ok(serde_json::json!({"calls":calls,"value":value}))
}

#[tauri::command]
fn terminal_subscribe(channel: Channel<serde_json::Value>, webview: tauri::Webview, state: tauri::State<'_, Fixture>) -> Result<(), String> {
    ipc_security::require_app(&webview)?;
    *state.channel.lock().unwrap() = Some(channel);
    Ok(())
}

#[tauri::command]
fn jslog(value: serde_json::Value, webview: tauri::Webview, state: tauri::State<'_, Fixture>) -> Result<(), String> {
    ipc_security::require_app(&webview)?;
    state.channel.lock().unwrap().as_ref().ok_or("No channel")?.send(value).map_err(|e| e.to_string())
}

#[tauri::command]
fn frames_subscribe(width: u32, height: u32, viewport_only: Option<bool>, webview: tauri::Webview) -> Result<(), String> {
    ipc_security::require_app(&webview)?;
    if viewport_only == Some(true) {
        return webview.set_size(tauri::PhysicalSize::new(width, height)).map_err(|e| e.to_string());
    }
    webview.window().set_size(tauri::PhysicalSize::new(width, height)).map_err(|e| e.to_string())
}

#[tauri::command]
fn call_summary(webview: tauri::Webview) -> Result<tauri::ipc::Response, String> {
    ipc_security::require_app(&webview)?;
    Ok(tauri::ipc::Response::new((0..65536).map(|n| (n % 256) as u8).collect::<Vec<_>>()))
}

#[tauri::command]
fn frames_unsubscribe(app: tauri::AppHandle) { app.exit(0); }

fn main() {
    let directory = std::env::args().nth(1).expect("Pass an isolated WebView2 profile directory");
    let baseline = std::env::args().any(|arg| arg == "--baseline");
    let viewport_baseline = std::env::args().any(|arg| arg == "--viewport-baseline");
    let builder = tauri::Builder::default();
    let builder = if viewport_baseline { builder } else {
        builder.on_window_event(main_viewport::on_window_event)
            .on_page_load(|view, payload| main_viewport::on_page_load(view, payload.event()))
    };
    let builder = if baseline { builder } else { builder.invoke_system(include_str!("../src/ipc-windows.js")) };
    builder.manage(Fixture::default())
        .register_uri_scheme_protocol("tauri", |_, _| tauri::http::Response::builder()
            .header("Content-Type", "text/html")
            .body(b"<!doctype html><title>SpaleStudio connection test</title><p>Isolated display/IPC test</p><script>window.fixtureReady=true</script>".to_vec()).unwrap())
        .invoke_handler(tauri::generate_handler![bridge, terminal_subscribe, jslog, frames_subscribe, call_summary, frames_unsubscribe])
        .setup(move |app| {
            let win = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
                .title("SpaleStudio connection test")
                .data_directory(std::path::PathBuf::from(&directory))
                .inner_size(1280.0, 720.0).build()?;
            if viewport_baseline {
            let handle = app.handle().clone();
            win.on_window_event(move |event| {
                if let tauri::WindowEvent::Resized(size) = event {
                    if size.width > 0 && size.height > 0 {
                        if let Some(webview) = handle.get_webview("main") {
                            if webview.size().map(|s| s != *size).unwrap_or(true) {
                                let _ = webview.set_position(tauri::PhysicalPosition::new(0, 0));
                                let _ = webview.set_size(*size);
                            }
                        }
                    }
                }
            });
            }
            Ok(())
        })
        .run({ let mut context = tauri::generate_context!(); context.config_mut().build.dev_url = None; context })
        .expect("Native IPC fixture failed");
}
