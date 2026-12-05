use serde_json::{json, Value};
use std::io::Write;
use std::sync::atomic::{AtomicI64, Ordering};

const RATE_MS: i64 = 100;
const MAX_BYTES: usize = 50 * 1024 * 1024;

static LAST_IMAGE_READ: AtomicI64 = AtomicI64::new(0);

pub fn write_text(app: &tauri::AppHandle, text: &str) -> Value {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    json!(app.clipboard().write_text(text.to_string()).is_ok())
}

fn read_text(app: &tauri::AppHandle) -> String {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard().read_text().unwrap_or_default()
}

fn read_image_path(app: &tauri::AppHandle) -> String {
    use tauri_plugin_clipboard_manager::ClipboardExt;

    let now = crate::core::now_ms();
    let last = LAST_IMAGE_READ.load(Ordering::Relaxed);
    if now - last < RATE_MS {
        return String::new();
    }
    LAST_IMAGE_READ.store(now, Ordering::Relaxed);

    let Ok(image) = app.clipboard().read_image() else { return String::new() };
    let (w, h) = (image.width(), image.height());
    if w == 0 || h == 0 {
        return String::new();
    }
    let rgba = image.rgba();
    if (w as usize) * (h as usize) * 4 > MAX_BYTES {
        return String::new();
    }

    let mut png: Vec<u8> = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, w, h);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let Ok(mut writer) = encoder.write_header() else { return String::new() };
        if writer.write_image_data(rgba).is_err() {
            return String::new();
        }
    }
    if png.is_empty() || png.len() > MAX_BYTES {
        return String::new();
    }

    let file = std::env::temp_dir().join(format!("spalestudio-paste-{now}.png"));
    let Ok(mut f) = std::fs::File::create(&file) else { return String::new() };
    if f.write_all(&png).is_err() {
        let _ = std::fs::remove_file(&file);
        return String::new();
    }
    file.to_string_lossy().to_string()
}

const MAX_CLIPBOARD_FILES: u32 = 40;

#[cfg(windows)]
fn read_files() -> Vec<String> {
    use windows::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
    const CF_HDROP: u32 = 15;
    unsafe {
        if IsClipboardFormatAvailable(CF_HDROP).is_err() {
            return Vec::new();
        }
        if OpenClipboard(None).is_err() {
            return Vec::new();
        }
        let mut out: Vec<String> = Vec::new();
        if let Ok(handle) = GetClipboardData(CF_HDROP) {
            let drop = HDROP(handle.0);
            let count = DragQueryFileW(drop, u32::MAX, None).min(MAX_CLIPBOARD_FILES);
            for i in 0..count {
                let len = DragQueryFileW(drop, i, None);
                if len == 0 || len > 4096 {
                    continue;
                }
                let mut buf = vec![0u16; len as usize + 1];
                let n = DragQueryFileW(drop, i, Some(&mut buf));
                if n == 0 {
                    continue;
                }
                out.push(String::from_utf16_lossy(&buf[..n as usize]));
            }
        }
        let _ = CloseClipboard();
        out
    }
}

#[cfg(not(windows))]
fn read_files() -> Vec<String> {
    Vec::new()
}

pub fn snapshot(app: &tauri::AppHandle) -> Value {
    let files = read_files();
    let image = if files.is_empty() { read_image_path(app) } else { String::new() };
    json!({
        "text": read_text(app),
        "hasImage": !image.is_empty(),
        "imagePath": image,
        "files": files,
    })
}
