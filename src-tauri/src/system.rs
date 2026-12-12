use crate::core;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};


fn watchers() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static W: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(HashMap::new()))
}

const POLL_MS: u64 = 1000;

fn stamp(path: &Path) -> Option<(u64, i64)> {
    let m = std::fs::metadata(path).ok()?;
    let modified = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Some((m.len(), modified))
}

pub fn watch(path: &str, emit: impl Fn(&str, Value) + Send + 'static) -> Value {
    if path.is_empty() {
        return Value::Null;
    }
    unwatch(path);

    let alive = Arc::new(AtomicBool::new(true));
    watchers().lock().unwrap().insert(path.to_string(), alive.clone());

    let owned = path.to_string();
    std::thread::spawn(move || {
        let p = PathBuf::from(&owned);
        let mut last = stamp(&p);
        while alive.load(Ordering::Relaxed) {
            std::thread::sleep(std::time::Duration::from_millis(POLL_MS));
            if !alive.load(Ordering::Relaxed) {
                return;
            }
            let now = stamp(&p);
            if now == last {
                continue;
            }
            let kind = match (&last, &now) {
                (Some(_), None) => "rename",
                _ => "change",
            };
            last = now;
            emit("fs:fileChanged", json!({ "path": owned, "event": kind }));
        }
    });
    Value::Null
}

pub fn unwatch(path: &str) -> Value {
    if let Some(flag) = watchers().lock().unwrap().remove(path) {
        flag.store(false, Ordering::Relaxed);
    }
    Value::Null
}


pub fn file_url(path: &str) -> Value {
    let normalized = path.replace('\\', "/");
    json!(format!("file:///{}", normalized.trim_start_matches('/')))
}


const TOAST_ICON: &[u8] = include_bytes!("../icons/toast.png");

const BRAND_ICONS: &[(&str, &[u8])] = &[
    ("swarm", include_bytes!("../icons/notify/swarm.png")),
    ("space", include_bytes!("../icons/notify/space.png")),
    ("board", include_bytes!("../icons/notify/board.png")),
    ("memory", include_bytes!("../icons/notify/memory.png")),
    ("emulator", include_bytes!("../icons/notify/emulator.png")),
];

fn brand_icon(source: &str) -> Option<std::path::PathBuf> {
    let (_, bytes) = BRAND_ICONS.iter().find(|(name, _)| *name == source)?;
    let dir = core::user_data_path().join("notify-icons");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join(format!("{source}.png"));
    let same = std::fs::read(&path).map(|on_disk| on_disk == *bytes).unwrap_or(false);
    if same || std::fs::write(&path, bytes).is_ok() { Some(path) } else { None }
}

fn put_icon(path: &std::path::Path) -> bool {
    if std::fs::read(path).map(|on_disk| on_disk == TOAST_ICON).unwrap_or(false) {
        return true;
    }
    std::fs::write(path, TOAST_ICON).is_ok()
}

pub fn register_toast_identity(app: &tauri::AppHandle) {
    // The installed SpaleStudio's name and icon in notifications are its own: another copy of it under the same
    // identity would put its icon there. A build with an identity of its own registers that one.
    if !installed_program() && app.config().identifier == INSTALLED_IDENTIFIER { return; }
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("app-icon.png")));
    let icon = match beside {
        Some(path) if put_icon(&path) => path,
        _ => {
            let fallback = core::user_data_path().join("app-icon.png");
            let _ = std::fs::create_dir_all(core::user_data_path());
            if !put_icon(&fallback) {
                crate::logline("[notify] could not write the toast icon anywhere");
                return;
            }
            fallback
        }
    };

    let name = app.config().product_name.clone().unwrap_or_else(|| "SpaleStudio".into());
    let path = format!(r"Software\Classes\AppUserModelID\{}", app.config().identifier);
    write_string_values(
        &path,
        &[("DisplayName", name.as_str()), ("IconUri", &icon.to_string_lossy())],
    );
}

#[cfg(windows)]
fn write_string_values(path: &str, values: &[(&str, &str)]) {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE,
    };

    let mut key = HKEY::default();
    let opened = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(path),
            None,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_READ | KEY_WRITE,
            None,
            &mut key,
            None,
        )
    };
    if opened.is_err() {
        crate::logline("[notify] could not register the toast identity");
        return;
    }

    for (name, want) in values {
        let mut kind = REG_VALUE_TYPE(0);
        let mut len = 0u32;
        let already = unsafe {
            RegQueryValueExW(key, &HSTRING::from(*name), None, Some(&mut kind), None, Some(&mut len))
        };
        if already.is_ok() && len > 0 {
            let mut buf = vec![0u8; len as usize];
            let mut got = len;
            let read = unsafe {
                RegQueryValueExW(
                    key,
                    &HSTRING::from(*name),
                    None,
                    Some(&mut kind),
                    Some(buf.as_mut_ptr()),
                    Some(&mut got),
                )
            };
            if read.is_ok() {
                let wide: Vec<u16> = buf
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .take_while(|&c| c != 0)
                    .collect();
                if String::from_utf16_lossy(&wide) == *want {
                    continue;
                }
            }
        }

        let wide: Vec<u16> = want.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes = unsafe {
            std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2)
        };
        let _ = unsafe { RegSetValueExW(key, &HSTRING::from(*name), None, REG_SZ, Some(bytes)) };
    }
    let _ = unsafe { RegCloseKey(key) };
}

#[cfg(not(windows))]
fn write_string_values(_path: &str, _values: &[(&str, &str)]) {}

const INSTALLED_IDENTIFIER: &str = "com.spalestudio.app";

/// Whether this process is the installed SpaleStudio, the one the installer put in place, and not a build in a
/// `target` folder or a copy started from anywhere else. Only that one registers itself at start: to start at
/// sign-in, under App Paths, as the Open SpaleStudio task, in Claude Code's hook entries. Another copy, a build
/// being tried or a server run from a scratch folder, so never changes what the installed one set up.
pub fn installed_program() -> bool {
    static INSTALLED: OnceLock<bool> = OnceLock::new();
    *INSTALLED.get_or_init(|| std::env::current_exe()
        .is_ok_and(|exe| is_installed_program(&exe, crate::memcfg::installed_executable().as_deref())))
}

/// `installed` is where the installer put SpaleStudio, when it was found; with none found, a SpaleStudio.exe that
/// is not a build counts as the installed one.
fn is_installed_program(exe: &Path, installed: Option<&Path>) -> bool {
    let key = |path: &Path| path.canonicalize().unwrap_or_else(|_| path.to_path_buf()).to_string_lossy()
        .replace('\\', "/").trim_start_matches("//?/").to_lowercase();
    let own = key(exe);
    let parts: Vec<&str> = own.split('/').collect();
    let built = parts.windows(2).any(|p| (p[0] == "target" || p[0].starts_with("target-")) && matches!(p[1], "debug" | "release"));
    exe.file_name().is_some_and(|name| name.eq_ignore_ascii_case("SpaleStudio.exe")) && !built
        && installed.is_none_or(|installed| key(installed) == own)
}

#[cfg(windows)]
pub fn apply_login_item(on: bool) {
    use windows::core::HSTRING;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE,
    };
    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    // The sign-in entry is the installed SpaleStudio's: another copy neither points it at itself nor takes it away.
    if !installed_program() { return; }
    if on {
        let Ok(exe) = std::env::current_exe() else { return };
        let quoted = format!("\"{}\"", exe.to_string_lossy());
        write_string_values(RUN, &[("SpaleStudio", quoted.as_str())]);
    } else {
        let mut key = HKEY::default();
        let opened = unsafe {
            RegOpenKeyExW(HKEY_CURRENT_USER, &HSTRING::from(RUN), None, KEY_SET_VALUE, &mut key)
        };
        if opened.is_ok() {
            let _ = unsafe { RegDeleteValueW(key, &HSTRING::from("SpaleStudio")) };
            let _ = unsafe { RegCloseKey(key) };
        }
    }
}

#[cfg(not(windows))]
pub fn apply_login_item(_on: bool) {}

pub fn notify(
    app: &tauri::AppHandle,
    title: &str,
    body: &str,
    route: &Value,
    brand: &Value,
    emit: impl Fn(&str, Value) + Send + 'static,
) -> Value {
    let brand = match (brand.get("source").and_then(|s| s.as_str()), brand.get("label").and_then(|s| s.as_str())) {
        (Some(source), Some(label)) if !label.is_empty() => Some((brand_icon(source), label.chars().take(60).collect::<String>())),
        _ => None,
    };
    let safe_route = route_of(route);
    if !matches!(safe_route, Some(Route::Notification(_))) {
        *PENDING_ROUTE.lock().unwrap() = safe_route.clone();
    }
    show_toast(app, title, body, safe_route, brand, emit);
    Value::Null
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Route {
    News(String),
    Notification(String),
}

fn route_of(route: &Value) -> Option<Route> {
    match route.get("kind").and_then(|k| k.as_str()) {
        Some("news") => route
            .get("id")
            .and_then(|i| i.as_str())
            .filter(|id| !id.is_empty())
            .map(|id| Route::News(id.to_string())),
        Some("notification") => route
            .get("id")
            .and_then(|i| i.as_str())
            .filter(|id| id.starts_with("notif_") && id.len() > 6 && id.len() <= 128
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
            .map(|id| Route::Notification(id.to_string())),
        _ => None,
    }
}

fn activated(app: &tauri::AppHandle, route: &Option<Route>, emit: &dyn Fn(&str, Value)) {
    crate::tray::raise(app);
    match route {
        Some(Route::News(id)) => {
            *PENDING_ROUTE.lock().unwrap() = None;
            emit("notification:activate", json!({ "kind": "news", "id": id }));
        }
        Some(Route::Notification(id)) => {
            *PENDING_ROUTE.lock().unwrap() = Some(Route::Notification(id.clone()));
            emit("notification:activate", json!({ "kind": "notification", "id": id }));
        }
        None => {}
    }
}

#[cfg(windows)]
fn show_toast(
    app: &tauri::AppHandle,
    title: &str,
    body: &str,
    route: Option<Route>,
    brand: Option<(Option<std::path::PathBuf>, String)>,
    emit: impl Fn(&str, Value) + Send + 'static,
) {
    let handle = app.clone();
    let mut toast = tauri_winrt_notification::Toast::new(&app.config().identifier)
        .title(title)
        .text1(body);
    if let Some((icon, label)) = &brand {
        if !matches!(route, Some(Route::Notification(_))) {
            toast = toast.text2(label);
        }
        if let Some(icon) = icon {
            toast = toast.icon(icon, tauri_winrt_notification::IconCrop::Square, label);
        }
    }
    if matches!(route, Some(Route::Notification(_))) {
        toast = toast.add_button("View result", "open-result");
    }
    let built = toast
        .sound(None)
        .on_activated(move |_action| {
            activated(&handle, &route, &emit);
            Ok(())
        })
        .show();
    if let Err(e) = built {
        crate::logline(&format!("[notify] the clickable toast failed, falling back: {e}"));
        use tauri_plugin_notification::NotificationExt;
        let _ = app.notification().builder().title(title).body(body).show();
    }
}

#[cfg(not(windows))]
fn show_toast(
    app: &tauri::AppHandle,
    title: &str,
    body: &str,
    _route: Option<Route>,
    brand: Option<(Option<std::path::PathBuf>, String)>,
    _emit: impl Fn(&str, Value) + Send + 'static,
) {
    use tauri_plugin_notification::NotificationExt;
    let body = match &brand { Some((_, label)) => format!("{body}\n{label}"), None => body.to_string() };
    let _ = app.notification().builder().title(title).body(body).show();
}

static PENDING_ROUTE: Mutex<Option<Route>> = Mutex::new(None);

pub fn acknowledge_route(id: &str) -> Value {
    let mut pending = PENDING_ROUTE.lock().unwrap();
    if matches!(pending.as_ref(), Some(Route::Notification(current)) if current == id) {
        *pending = None;
    }
    Value::Null
}

pub fn taken_route() -> Value {
    match PENDING_ROUTE.lock().unwrap().take() {
        Some(Route::News(id)) => json!({ "kind": "news", "id": id }),
        Some(Route::Notification(id)) => json!({ "kind": "notification", "id": id }),
        None => Value::Null,
    }
}


pub(crate) fn reports_dir() -> PathBuf {
    core::user_data_path().join("crash-reports")
}

fn crash_log_path() -> PathBuf {
    core::user_data_path().join("crash-log.txt")
}

fn running_marker() -> PathBuf {
    core::user_data_path().join("running.flag")
}

const CRASH_LOG_MAX: u64 = 256 * 1024;

fn crash_log_tail(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes { return text; }
    let mut start = text.len() - max_bytes;
    while !text.is_char_boundary(start) { start += 1; }
    let tail = &text[start..];
    tail.find('\n').map(|i| &tail[i + 1..]).unwrap_or(tail)
}

pub fn note_crash(line: &str) {
    let stamped = format!("{}  {}\n", core::now_iso(), line);
    crate::logline(&format!("[crash] {line}"));
    let file = crash_log_path();
    if let Ok(meta) = std::fs::metadata(&file) {
        if meta.len() > CRASH_LOG_MAX {
            if let Ok(text) = std::fs::read_to_string(&file) {
                let tail = crash_log_tail(&text, (CRASH_LOG_MAX / 2) as usize);
                let _ = std::fs::write(&file, tail);
            }
        }
    }
    let _ = std::fs::create_dir_all(core::user_data_path());
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
        use std::io::Write;
        let _ = f.write_all(stamped.as_bytes());
    }
}

pub fn memory() -> Value {
    let sample = crate::resource_system::Sampler::default().sample();
    if !sample.valid { return Value::Null; }
    let mb = |bytes: u64| bytes / (1024 * 1024);
    json!({ "totalPhysMb": mb(sample.physical_total_bytes), "availPhysMb": mb(sample.physical_available_bytes),
        "commitLimitMb": mb(sample.commit_limit_bytes), "commitAvailMb": mb(sample.commit_headroom_bytes) })
}

pub fn recent_crash_lines() -> Vec<String> {
    std::fs::read_to_string(crash_log_path())
        .map(|t| t.lines().rev().take(8).map(str::to_string).collect::<Vec<_>>())
        .map(|mut v| {
            v.reverse();
            v
        })
        .unwrap_or_default()
}

fn dump_dir() -> PathBuf {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    PathBuf::from(local)
        .join("com.spalestudio.app")
        .join("EBWebView")
        .join("Crashpad")
        .join("reports")
}

fn count_dumps() -> i64 {
    std::fs::read_dir(dump_dir())
        .map(|d| {
            d.flatten()
                .filter(|e| e.path().extension().is_some_and(|x| x == "dmp"))
                .count() as i64
        })
        .unwrap_or(0)
}

fn real_crash_evidence(since_iso: Option<&str>) -> bool {
    let Some(since) = since_iso.and_then(core::parse_iso_ms) else { return false };
    if let Ok(entries) = std::fs::read_dir(dump_dir()) {
        for e in entries.flatten() {
            if e.path().extension().is_some_and(|x| x == "dmp") {
                if let Ok(meta) = e.metadata() {
                    if let Ok(modified) = meta.modified() {
                        if let Ok(age) = modified.duration_since(std::time::UNIX_EPOCH) {
                            if age.as_millis() as i64 > since {
                                return true;
                            }
                        }
                    }
                }
            }
        }
    }
    if let Ok(text) = std::fs::read_to_string(crash_log_path()) {
        for line in text.lines() {
            let Some(at) = line.get(..24).and_then(core::parse_iso_ms) else { continue };
            if at < since {
                continue;
            }
            if line.contains("process-gone") && ["crashed", "oom", "integrity-failure"].iter().any(|r| line.contains(r)) {
                return true;
            }
        }
    }
    false
}

pub fn start_crash_watch() {
    let marker = running_marker();
    let previous = std::fs::read_to_string(&marker)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok());
    if let Some(prev) = previous {
        let started = prev.get("startedAt").and_then(Value::as_str).map(str::to_string);
        if real_crash_evidence(started.as_deref()) && !pending_path().exists() {
            note_crash(&format!("previous run crashed (started {})", started.clone().unwrap_or_else(|| "unknown".into())));
            let pending = json!({
                "crashed": true,
                "startedAt": started,
                "lines": recent_crash_lines(),
                "dumps": count_dumps(),
            });
            if let Ok(text) = serde_json::to_string_pretty(&pending) {
                let _ = std::fs::write(pending_path(), text);
            }
        } else {
            note_crash(&format!(
                "previous run was ended externally (started {}) — no prompt",
                started.unwrap_or_else(|| "unknown".into())
            ));
        }
    }
    let _ = std::fs::create_dir_all(core::user_data_path());
    let _ = std::fs::write(
        &marker,
        json!({ "pid": std::process::id(), "startedAt": core::now_iso() }).to_string(),
    );
}

pub fn end_crash_watch() {
    let _ = std::fs::remove_file(running_marker());
}

pub fn crash_open_folder() -> Value {
    let dir = reports_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return json!({ "ok": false, "error": "could not open the reports folder" });
    }
    crate::agent::reveal_in_explorer(&dir);
    json!({ "ok": true })
}

fn pending_path() -> PathBuf {
    core::user_data_path().join("pending-crash.json")
}

pub fn crash_get_pending() -> Value {
    std::fs::read_to_string(pending_path())
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null)
}

pub fn crash_dismiss() -> Value {
    let _guard=automation_crash_guard().lock().unwrap();
    let _ = std::fs::remove_file(pending_path());
    json!({ "ok": true })
}

fn automation_crash_guard()->&'static Mutex<()>{static G:OnceLock<Mutex<()>>=OnceLock::new();G.get_or_init(||Mutex::new(()))}
fn automation_crash_snapshot_in(path:&Path)->Result<Value,String>{
    use std::io::Read;
    let _parents=if let Some(parent)=path.parent().filter(|p|p.is_dir()){crate::automation_browser::lock_directory(parent)?}else{Vec::new()};
    let mut options=std::fs::OpenOptions::new();options.read(true);
    #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;options.share_mode(1).custom_flags(0x00200000);}
    let file=match options.open(path){Ok(file)=>file,Err(e)if e.kind()==std::io::ErrorKind::NotFound=>return Ok(json!({"scope":"app-local-report-content","pending":null,"revision":null})),Err(_)=>return Err("Pending crash report is unavailable".into())};
    let metadata=file.metadata().map_err(|_|"Pending crash metadata unavailable")?;
    #[cfg(windows)]{use std::os::windows::io::AsRawHandle;use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};let mut info=BY_HANDLE_FILE_INFORMATION::default();unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info)}.map_err(|_|"Pending crash file identity unavailable")?;if info.dwFileAttributes&0x400!=0||info.nNumberOfLinks!=1{return Err("Linked crash reports require the Reports UI".into());}}
    if !metadata.is_file()||metadata.len()>256*1024{return Err("Pending crash report exceeds the 256 KiB automation limit".into());}
    let mut bytes=Vec::new();file.take(256*1024+1).read_to_end(&mut bytes).map_err(|_|"Pending crash report is unavailable")?;
    if bytes.len()>256*1024{return Err("Pending crash report grew beyond the automation limit".into());}
    let pending:Value=serde_json::from_slice(&bytes).map_err(|_|"Pending crash report is invalid")?;
    if !pending.is_object(){return Err("Pending crash report is invalid".into());}
    let empty_lines=Vec::new();
    let modern=pending["crashed"]==true&&pending["diagnosticId"].as_str().is_some_and(crate::diagnostic_report::valid_id)&&pending["details"].is_object();
    let lines=if !pending.as_object().unwrap().contains_key("lines")&&modern{&empty_lines}else{pending["lines"].as_array().ok_or("Pending crash report has no supported log lines")?};
    if lines.len()>200||lines.iter().any(|v|v.as_str().is_none_or(|s|s.len()>4096)){return Err("Pending crash log exceeds the automation limit; use the Reports UI".into());}
    for key in ["startedAt","diagnosticId"]{if !pending[key].is_null()&&pending[key].as_str().is_none_or(|s|s.len()>256){return Err("Pending crash metadata is invalid".into());}}
    use sha2::{Digest,Sha256};let revision:String=Sha256::digest(pending.to_string().as_bytes()).iter().map(|b|format!("{b:02x}")).collect();
    let mut visible=json!({"crashed":pending["crashed"]==true,"startedAt":pending["startedAt"],"diagnosticId":pending["diagnosticId"],"lines":lines,"dumps":pending["dumps"].as_u64().unwrap_or(0)});
    if pending["details"].is_object(){visible["details"]=crate::diagnostic_details::sanitize(&pending["details"]);}
    Ok(json!({"scope":"app-local-report-content","pending":visible,"revision":revision}))
}
pub fn automation_crash_snapshot()->Result<Value,String>{let _guard=automation_crash_guard().lock().unwrap();automation_crash_snapshot_in(&pending_path())}
fn automation_crash_review(path:&Path,expected:&str)->Result<Value,String>{
    let snapshot=automation_crash_snapshot_in(path)?;
    if snapshot["pending"].is_null()||snapshot["revision"]!=expected{return Err("Pending crash report changed; read reports_crash_pending again".into());}Ok(snapshot)
}
fn automation_crash_dismiss_in(path:&Path,expected:&str)->Result<Value,String>{
    automation_crash_review(path,expected)?;
    std::fs::remove_file(path).map_err(|_|"Could not dismiss the reviewed pending crash report")?;
    Ok(json!({"dismissed":true,"sent":false}))
}
pub fn automation_crash_dismiss(expected:&str)->Result<Value,String>{let _guard=automation_crash_guard().lock().unwrap();automation_crash_dismiss_in(&pending_path(),expected)}
fn automation_crash_save_in(path:&Path,directory:&Path,expected:&str,message:&str)->Result<Value,String>{
    use std::io::Write;
    if message.len()>8000||message.chars().any(|c|c.is_control()&&!matches!(c,'\n'|'\r'|'\t')){return Err("Report message must be at most 8000 bytes of text".into());}
    let snapshot=automation_crash_review(path,expected)?;
    std::fs::create_dir_all(directory).map_err(|_|"Could not create the local reports folder")?;
    let destination=directory.join(format!("report-automation-{}.json",core::new_uuid()));
    let report=json!({"writtenAt":core::now_iso(),"message":message,"app":env!("CARGO_PKG_VERSION"),"platform":format!("windows {}",std::env::consts::ARCH),"pending":snapshot["pending"],"reviewedRevision":expected,"note":"Saved locally. This file is not sent anywhere. The pending report is retained until separately dismissed."});
    let text=serde_json::to_vec_pretty(&report).map_err(|_|"Could not prepare the local report")?;
    let mut file=std::fs::OpenOptions::new().create_new(true).write(true).open(&destination).map_err(|_|"Could not create a new local report")?;
    file.write_all(&text).and_then(|_|file.sync_all()).map_err(|_|"Local report write failed; the pending report is retained")?;
    Ok(json!({"saved":true,"path":destination,"sent":false,"pendingRetained":true}))
}
pub fn automation_crash_save(expected:&str,message:&str)->Result<Value,String>{let _guard=automation_crash_guard().lock().unwrap();automation_crash_save_in(&pending_path(),&reports_dir(),expected,message)}

#[cfg(test)]mod automation_reports_crash_tests{
    use super::*;
    #[test]fn automation_reports_crash_modern_fatal_snapshot_is_sanitized_and_revision_bound(){
        let root=std::env::temp_dir().join(format!("spale-automation-modern-crash-{}",core::new_uuid()));std::fs::create_dir(&root).unwrap();let path=root.join("pending.json");
        let mut pending=json!({"crashed":true,"diagnosticId":"11111111-1111-4111-8111-111111111111","details":{"component":"native","errorCode":"native-panic","message":"must-not-cross"}});std::fs::write(&path,pending.to_string()).unwrap();
        let snapshot=automation_crash_snapshot_in(&path).unwrap();assert_eq!(snapshot["pending"]["lines"],json!([]));assert!(!snapshot.to_string().contains("must-not-cross"));let revision=snapshot["revision"].as_str().unwrap();
        #[cfg(windows)]{let alias=root.join("pending-alias.json");std::fs::hard_link(&path,&alias).unwrap();assert!(automation_crash_snapshot_in(&path).is_err());assert!(std::fs::read_to_string(&alias).unwrap().contains("must-not-cross"));std::fs::remove_file(alias).unwrap();}
        pending["details"]["errorCode"]=json!("unknown");std::fs::write(&path,pending.to_string()).unwrap();assert!(automation_crash_review(&path,revision).is_err());
        for invalid in [json!({"crashed":true,"details":{}}),json!({"crashed":true,"diagnosticId":"bad","details":{}}),json!({"crashed":true,"diagnosticId":"11111111-1111-4111-8111-111111111111","details":{},"lines":null})]{std::fs::write(&path,invalid.to_string()).unwrap();assert!(automation_crash_snapshot_in(&path).is_err());}
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]fn automation_reports_crash_revision_safe_local_save_and_dismiss(){
        let root=std::env::temp_dir().join(format!("spale-automation-reports-{}",core::new_uuid()));std::fs::create_dir(&root).unwrap();let path=root.join("pending.json");let pending=json!({"crashed":true,"startedAt":null,"lines":["Fixture crash line"],"dumps":0,"unknownSecret":"must-not-cross","details":{"token":"must-not-cross"}});std::fs::write(&path,pending.to_string()).unwrap();
        let snapshot=automation_crash_snapshot_in(&path).unwrap();assert!(!snapshot.to_string().contains("must-not-cross"));let revision=snapshot["revision"].as_str().unwrap();assert!(automation_crash_dismiss_in(&path,"stale").is_err());assert!(path.exists());
        let blocked=root.join("blocked");std::fs::write(&blocked,"occupied").unwrap();assert!(automation_crash_save_in(&path,&blocked,revision,"").is_err());assert!(path.exists());
        let saved=automation_crash_save_in(&path,&root.join("reports"),revision,"User note").unwrap();assert_eq!(saved["sent"],false);assert!(path.exists());let text=std::fs::read_to_string(saved["path"].as_str().unwrap()).unwrap();assert!(text.contains("User note"));assert!(!text.contains("must-not-cross"));let second=automation_crash_save_in(&path,&root.join("reports"),revision,"").unwrap();assert_ne!(saved["path"],second["path"]);
        std::fs::write(&path,json!({"crashed":true,"startedAt":null,"lines":["New crash"],"dumps":0}).to_string()).unwrap();assert!(automation_crash_dismiss_in(&path,revision).is_err());let current=automation_crash_snapshot_in(&path).unwrap();automation_crash_dismiss_in(&path,current["revision"].as_str().unwrap()).unwrap();assert!(automation_crash_snapshot_in(&path).unwrap()["pending"].is_null());std::fs::remove_dir_all(root).unwrap();
    }
}

pub fn crash_save(input: &Value) -> Value {
    let dir = reports_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return json!({ "ok": false, "error": "could not write the report" });
    }
    let written_at = core::now_iso();
    let trim = |k: &str, max: usize| -> String {
        input
            .get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .chars()
            .take(max)
            .collect()
    };
    let report = json!({
        "writtenAt": written_at,
        "email": trim("email", 200),
        "message": trim("message", 8000),
        "app": env!("CARGO_PKG_VERSION"),
        "platform": format!("windows {}", std::env::consts::ARCH),
        "pending": crash_get_pending(),
        "note": "Saved locally. This file is not sent anywhere.",
    });
    let name = format!("report-{}.json", written_at.replace([':', '.'], "-"));
    let file = dir.join(name);
    let Ok(text) = serde_json::to_string_pretty(&report) else {
        return json!({ "ok": false, "error": "could not write the report" });
    };
    if std::fs::write(&file, text).is_err() {
        return json!({ "ok": false, "error": "could not write the report" });
    }
    json!({ "ok": true, "path": file.to_string_lossy() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_installed_program_counts_as_installed() {
        let installed = Path::new("C:/Users/me/AppData/Local/Programs/SpaleStudio/SpaleStudio.exe");
        assert!(is_installed_program(installed, Some(installed)));
        assert!(is_installed_program(Path::new("c:\\users\\me\\appdata\\local\\programs\\spalestudio\\SPALESTUDIO.EXE"), Some(installed)));
        // A build, wherever it is, and a copy of the installed one somewhere else are not.
        assert!(!is_installed_program(Path::new("C:/work/SpaleStudio/src-tauri/target/release/SpaleStudio.exe"), Some(installed)));
        assert!(!is_installed_program(Path::new("C:/work/SpaleStudio/src-tauri/target/release/SpaleStudio.exe"), None));
        assert!(!is_installed_program(Path::new("C:/work/target-x/debug/SpaleStudio.exe"), None));
        assert!(!is_installed_program(Path::new("C:/scratch/SpaleStudio.exe"), Some(installed)));
        // Under another name it is not SpaleStudio's own program, installed or not.
        assert!(!is_installed_program(Path::new("C:/scratch/spale-server-test.exe"), None));
        // With nothing installed, the program that is not a build is the one there is.
        assert!(is_installed_program(Path::new("D:/Apps/SpaleStudio/SpaleStudio.exe"), None));
    }

    #[test]
    fn crash_log_rotation_keeps_utf8_valid_and_bounded() {
        let unicode = "\u{1f680}".repeat(100);
        for limit in 0..16 {
            let tail = crash_log_tail(&unicode, limit);
            assert!(tail.len() <= limit);
            assert!(unicode.ends_with(tail));
        }
        assert_eq!(crash_log_tail("old \u{1f680}\nnew \u{010d}\n", 12), "new \u{010d}\n");
        assert_eq!(crash_log_tail("short \u{010d}", 100), "short \u{010d}");
    }

    #[test]
    fn a_registered_identity_can_be_read_back() {
        let path = r"Software\Classes\AppUserModelID\com.spalestudio.selftest";
        write_string_values(path, &[("DisplayName", "SpaleStudio"), ("IconUri", r"C:\x\i.png")]);
        let out = std::process::Command::new("reg")
            .args(["query", &format!(r"HKCU\{path}"), "/v", "DisplayName"])
            .output()
            .expect("reg query");
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        let _ = std::process::Command::new("reg")
            .args(["delete", &format!(r"HKCU\{path}"), "/f"])
            .output();
        assert!(text.contains("SpaleStudio"), "not written: {text}");
    }

    #[test]
    fn a_windows_path_becomes_a_file_url() {
        assert_eq!(file_url(r"D:\a\b.png"), json!("file:///D:/a/b.png"));
        assert_eq!(file_url("/tmp/x.png"), json!("file:///tmp/x.png"));
    }

    #[test]
    fn a_notification_route_is_validated_not_trusted() {
        assert_eq!(route_of(&json!({ "kind": "news", "id": "abc" })), Some(Route::News("abc".into())));
        assert_eq!(route_of(&json!({ "kind": "notification", "id": "notif_123_abcd" })),
            Some(Route::Notification("notif_123_abcd".into())));
        for bad in [
            json!({ "kind": "notification", "id": "../terminal" }),
            json!({ "kind": "notification", "id": "notif_" }),
            json!({ "kind": "notification", "id": "notif_123;calc.exe" }),
            json!({ "kind": "notification", "id": "notif_".to_string() + &"x".repeat(130) }),
            json!({ "kind": "notification", "id": 5 }),
            json!({ "kind": "shell", "id": "calc.exe" }),
            json!({ "kind": "news", "id": 5 }),
            json!({ "kind": "news" }),
            json!(null),
        ] {
            assert_eq!(route_of(&bad), None, "{bad} must not become a route");
        }
        *PENDING_ROUTE.lock().unwrap() = Some(Route::News("n1".into()));
        assert_eq!(taken_route(), json!({ "kind": "news", "id": "n1" }));
        assert_eq!(taken_route(), Value::Null);
        *PENDING_ROUTE.lock().unwrap() = Some(Route::Notification("notif_123_abcd".into()));
        acknowledge_route("notif_old");
        assert_eq!(taken_route(), json!({ "kind": "notification", "id": "notif_123_abcd" }));
        *PENDING_ROUTE.lock().unwrap() = Some(Route::Notification("notif_123_abcd".into()));
        acknowledge_route("notif_123_abcd");
        assert_eq!(taken_route(), Value::Null);
    }

    #[test]
    fn a_report_bounds_what_the_user_typed() {
        let huge = json!({ "email": "x".repeat(5000), "message": "y".repeat(50_000) });
        let saved = crash_save(&huge);
        assert_eq!(saved["ok"], json!(true), "{saved}");
        let path = saved["path"].as_str().unwrap().to_string();
        let text = std::fs::read_to_string(&path).unwrap();
        let back: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(back["email"].as_str().unwrap().len(), 200);
        assert_eq!(back["message"].as_str().unwrap().len(), 8000);
        assert!(back["note"].as_str().unwrap().contains("not sent anywhere"));
        let _ = std::fs::remove_file(path);
    }
}
