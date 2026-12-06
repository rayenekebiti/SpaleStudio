// Brings a renderer back after its WebView2 process is gone.
//
// Something outside the app can end WebView2 (a script that frees VRAM by killing every
// msedgewebview2.exe, a crash, Task Manager). The native window stays and shows nothing but
// white. A dead render process is fixed by reloading the page. A dead browser process takes the
// whole WebView2 environment with it, so the app starts again: right away when a SpaleStudio
// window is in front, otherwise as soon as one comes to the front (so a game that freed VRAM
// keeps it while it runs). Focus events come from the webview itself and stop with it, so the
// foreground window is watched instead.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

static BROWSER_GONE: AtomicBool = AtomicBool::new(false);

fn is_app_renderer(label: &str) -> bool {
    label == "main" || label.starts_with("float-")
}

#[cfg(windows)]
fn app_window_in_front(app: &tauri::AppHandle) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let front = unsafe { GetForegroundWindow() };
    if front.0.is_null() {
        return false;
    }
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| is_app_renderer(label))
        .any(|(_, window)| window.hwnd().is_ok_and(|h| h.0 as isize == front.0 as isize))
}

#[cfg(windows)]
fn browser_gone(app: tauri::AppHandle, label: &str) {
    if BROWSER_GONE.swap(true, Ordering::AcqRel) {
        return; // every app window reports the same browser process; one watcher is enough
    }
    crate::logline(&format!("[webview] {label}: WebView2 browser process exited"));
    std::thread::spawn(move || {
        let mut waited = false;
        while !app_window_in_front(&app) {
            waited = true;
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        let why = if waited { "came to the front" } else { "was in front" };
        crate::logline(&format!("[webview] a SpaleStudio window {why}; starting again"));
        relaunch(&app);
    });
}

const RELAUNCH_AFTER: &str = "--relaunch-after";

/// Starts a new SpaleStudio and leaves. The new one is taken out of this process's job (which
/// ends everything started here together with it) and waits for this process to be gone, so the
/// single-instance check lets it through.
#[cfg(windows)]
fn relaunch(app: &tauri::AppHandle) {
    use std::os::windows::process::CommandExt;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    let spawned = std::env::current_exe().and_then(|exe| {
        std::process::Command::new(exe)
            .args([RELAUNCH_AFTER, &std::process::id().to_string()])
            .creation_flags(CREATE_BREAKAWAY_FROM_JOB)
            .spawn()
    });
    match spawned {
        Ok(_) => {
            let exit = app.clone();
            let _ = app.run_on_main_thread(move || exit.exit(0));
        }
        Err(error) => crate::logline(&format!("[webview] could not start SpaleStudio again: {error}")),
    }
}

/// In a SpaleStudio started by `relaunch`: wait (at most 20 s) for the one that started it to end.
#[cfg(windows)]
pub fn wait_for_previous() {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some(RELAUNCH_AFTER) {
        return;
    }
    let Some(pid) = args.next().and_then(|p| p.parse::<u32>().ok()) else { return };
    unsafe {
        if let Ok(handle) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            WaitForSingleObject(handle, 20_000);
            let _ = CloseHandle(handle);
        }
    }
}

#[cfg(not(windows))]
pub fn wait_for_previous() {}

#[cfg(windows)]
pub fn attach(view: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    };
    if !is_app_renderer(view.label()) {
        return;
    }
    let target = view.clone();
    let _ = view.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else { return };
        let handler = webview2_com::ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                args.ProcessFailedKind(&mut kind)?;
            }
            let label = target.label().to_string();
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                browser_gone(target.app_handle().clone(), &label);
            } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE
            {
                crate::logline(&format!("[webview] {label}: render process failed (kind {}); reloading", kind.0));
                let view = target.clone();
                let _ = target.app_handle().run_on_main_thread(move || {
                    let _ = view.reload();
                });
            }
            Ok(())
        }));
        let _ = core.add_ProcessFailed(&handler, &mut 0i64);
    });
}

#[cfg(not(windows))]
pub fn attach(_: &tauri::WebviewWindow) {}
