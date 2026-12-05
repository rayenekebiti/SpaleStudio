use crate::procs;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};


pub fn valid_device_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
}

pub fn valid_package(name: &str) -> bool {
    if name.is_empty() || name.len() > 512 {
        return false;
    }
    let mut parts = name.splitn(2, '/');
    let pkg = parts.next().unwrap_or("");
    let activity = parts.next();
    let ok_pkg = !pkg.is_empty()
        && pkg.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_'));
    let ok_activity = match activity {
        None => true,
        Some(a) => {
            !a.is_empty()
                && a.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '$'))
        }
    };
    ok_pkg && ok_activity
}

pub fn safe_local_path(p: &str) -> bool {
    !p.is_empty() && !p.starts_with('-') && !p.contains('\0')
}

pub fn safe_remote_path(p: &str) -> bool {
    if p.is_empty() || p.len() > 4096 || !p.starts_with('/') || p.contains('\0') {
        return false;
    }
    !p.split('/').any(|seg| seg == "..")
}

const FORBIDDEN_REMOTE_ROOTS: [&str; 8] =
    ["/system", "/vendor", "/proc", "/dev", "/sys", "/apex", "/odm", "/product"];

pub fn forbidden_write(p: &str) -> bool {
    FORBIDDEN_REMOTE_ROOTS
        .iter()
        .any(|root| p == *root || p.starts_with(&format!("{root}/")))
}

pub(crate) fn remote_argument(path: &str) -> String { format!("'{}'",path.replace('\'',"'\\''")) }

pub(crate) struct AutomationOutput { pub stdout: Vec<u8>, pub stderr: String }
pub(crate) fn automation_adb(target:crate::automation_adb::Target<'_>,args: &[String], timeout_ms: u64, sink: Option<std::fs::File>, max_bytes: u64) -> Result<AutomationOutput, String> {
    automation_adb_with_input(target,args,timeout_ms,sink,max_bytes,None)
}
pub(crate) fn automation_adb_with_input(target:crate::automation_adb::Target<'_>,args: &[String], timeout_ms: u64, sink: Option<std::fs::File>, max_bytes: u64,input:Option<std::fs::File>) -> Result<AutomationOutput, String> {
    let _work = crate::automation_android_disconnect::admit_work()?;
    let command=match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice(){
        ["shell",command]|["shell","-T",command]|["exec-out",command]=>command.to_string(),
        ["uninstall",package] if !package.is_empty()&&package.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'||b==b'.')=>format!("cmd package uninstall {}",remote_argument(package)),
        ["emu","avd","name"]=>"getprop ro.boot.qemu.avd_name; getprop ro.kernel.qemu.avd_name".into(),
        _=>return Err("Unsupported finite automation ADB operation; no client process was started".into()),
    };
    crate::automation_adb::shell(target,&command,timeout_ms,sink,max_bytes,input)
}
pub(crate) fn disconnect_devices(_guard: &crate::automation_android_disconnect::DisconnectGuard) -> Result<serde_json::Value, String> {
    crate::automation_adb::devices()
}
pub(crate) fn disconnect_endpoint(_guard: &crate::automation_android_disconnect::DisconnectGuard, endpoint: &str,server:&serde_json::Value) -> Result<AutomationOutput, String> {
    let address = endpoint.parse::<std::net::SocketAddrV4>().map_err(|_| "Invalid reviewed Wi-Fi endpoint")?;
    if address.port() == 0 || address.to_string() != endpoint { return Err("Invalid reviewed Wi-Fi endpoint".into()); }
    Ok(AutomationOutput{stdout:crate::automation_adb::disconnect(endpoint,server)?,stderr:String::new()})
}


fn adb() -> Option<PathBuf> {
    procs::find_adb()
}

fn hidden(mut c: Command) -> Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

struct Ran {
    ok: bool,
    stdout: String,
    stderr: String,
}

fn run(args: &[&str], timeout_ms: u64) -> Option<Ran> {
    let _work = match crate::automation_android_disconnect::admit_work() {
        Ok(work) => work,
        Err(error) => return Some(Ran { ok: false, stdout: String::new(), stderr: error }),
    };
    let exe = adb()?;
    let mut cmd = hidden(Command::new(exe));
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().ok()?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Ok(None) => {
                let _ = child.kill();
                return Some(Ran {
                    ok: false,
                    stdout: String::new(),
                    stderr: "the device did not answer in time".into(),
                });
            }
            Err(e) => {
                return Some(Ran { ok: false, stdout: String::new(), stderr: e.to_string() })
            }
        }
    }
    let out = child.wait_with_output().ok()?;
    Some(Ran {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    })
}

fn classify(stderr: &str) -> &'static str {
    let lower = stderr.to_lowercase();
    if lower.contains("permission denied") {
        "permission_denied"
    } else if lower.contains("no such file") || lower.contains("does not exist") {
        "not_found"
    } else if lower.contains("device offline")
        || lower.contains("device not found")
        || (lower.contains("device '") && lower.contains("not found"))
    {
        "offline"
    } else {
        "unknown"
    }
}


struct Shell {
    child: Child,
    last_used: std::time::Instant,
    _work: crate::automation_android_disconnect::AndroidWorkGuard,
}

fn shells() -> &'static Mutex<HashMap<String, Shell>> {
    static S: OnceLock<Mutex<HashMap<String, Shell>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}

const SHELL_IDLE_MS: u64 = 120_000;

fn shell_cmd(device_id: &str, cmd: &str) -> bool {
    let Ok(_work) = crate::automation_android_disconnect::admit_work() else { return false; };
    if !valid_device_id(device_id) {
        return false;
    }
    if cmd.contains('\r') || cmd.contains('\n') {
        return false;
    }
    {
        let mut map = shells().lock().unwrap();
        map.retain(|_, s| matches!(s.child.try_wait(), Ok(None)));
        if let Some(shell) = map.get_mut(device_id) {
            if let Some(stdin) = shell.child.stdin.as_mut() {
                if stdin.write_all(format!("{cmd}\n").as_bytes()).is_ok() && stdin.flush().is_ok() {
                    shell.last_used = std::time::Instant::now();
                    return true;
                }
            }
            map.remove(device_id);
        }
    }
    if open_shell(device_id) {
        let mut map = shells().lock().unwrap();
        if let Some(shell) = map.get_mut(device_id) {
            if let Some(stdin) = shell.child.stdin.as_mut() {
                if stdin.write_all(format!("{cmd}\n").as_bytes()).is_ok() && stdin.flush().is_ok() {
                    shell.last_used = std::time::Instant::now();
                    return true;
                }
            }
        }
    }
    run(&["-s", device_id, "shell", cmd], 5000).is_some_and(|r| r.ok)
}

fn open_shell(device_id: &str) -> bool {
    let Ok(work) = crate::automation_android_disconnect::admit_work() else { return false; };
    let Ok(generation) = crate::lifetime::project_generation() else { return false };
    let Some(exe) = adb() else { return false };
    let mut cmd = hidden(Command::new(exe));
    cmd.args(["-s", device_id, "shell"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let Ok(mut project) = crate::lifetime::project_spawn_guard(generation) else { return false };
    match cmd.spawn() {
        Ok(mut child) => {
            if project.assign(child.id()).is_err() { let _ = child.kill(); let _ = child.wait(); return false; }
            shells()
                .lock()
                .unwrap()
                .insert(device_id.to_string(), Shell { child, last_used: std::time::Instant::now(), _work: work });
            true
        }
        Err(_) => false,
    }
}

pub fn prewarm_shell(device_id: &str) -> Value {
    let Ok(_work) = crate::automation_android_disconnect::admit_work() else { return json!(false); };
    if !valid_device_id(device_id) {
        return json!(false);
    }
    let already = {
        let mut map = shells().lock().unwrap();
        map.retain(|_, s| matches!(s.child.try_wait(), Ok(None)));
        map.contains_key(device_id)
    };
    json!(already || open_shell(device_id))
}

pub fn cleanup_shell(device_id: &str) -> Value {
    if let Some(mut shell) = shells().lock().unwrap().remove(device_id) {
        let _ = shell.child.kill();
    }
    Value::Null
}

pub fn start_shell_reaper() {
    std::thread::spawn(|| loop {
        std::thread::sleep(std::time::Duration::from_secs(60));
        let mut map = shells().lock().unwrap();
        let idle: Vec<String> = map
            .iter()
            .filter(|(_, s)| s.last_used.elapsed().as_millis() as u64 > SHELL_IDLE_MS)
            .map(|(id, _)| id.clone())
            .collect();
        for id in idle {
            if let Some(mut s) = map.remove(&id) {
                let _ = s.child.kill();
            }
        }
    });
}


fn ok(done: bool) -> Value {
    json!({ "success": done })
}

pub fn tap(device_id: &str, x: f64, y: f64) -> Value {
    ok(shell_cmd(device_id, &format!("input tap {} {}", x.round(), y.round())))
}

pub fn swipe(device_id: &str, x1: f64, y1: f64, x2: f64, y2: f64, ms: i64) -> Value {
    let duration = if ms > 0 { ms } else { 300 };
    ok(shell_cmd(
        device_id,
        &format!(
            "input swipe {} {} {} {} {duration}",
            x1.round(),
            y1.round(),
            x2.round(),
            y2.round()
        ),
    ))
}

pub fn key_event(device_id: &str, keycode: i64) -> Value {
    if !(0..=1000).contains(&keycode) {
        return ok(false);
    }
    ok(shell_cmd(device_id, &format!("input keyevent {keycode}")))
}

pub fn motion(device_id: &str, phase: &str, x: f64, y: f64) -> Value {
    let verb = match phase {
        "start" => "DOWN",
        "move" => "MOVE",
        "end" => "UP",
        _ => return ok(false),
    };
    ok(shell_cmd(device_id, &format!("input motionevent {verb} {} {}", x.round(), y.round())))
}

pub fn input_text(device_id: &str, text: &str) -> Value {
    if text.chars().any(char::is_control) { return ok(false); }
    ok(shell_cmd(device_id, &format!("input text {}", remote_argument(text))))
}

pub fn screen_size(device_id: &str) -> Value {
    if !valid_device_id(device_id) {
        return Value::Null;
    }
    let Some(r) = run(&["-s", device_id, "shell", "wm", "size"], 3000) else { return Value::Null };
    screen_size_from_output(&r.stdout)
}

pub(crate) fn screen_size_from_output(output: &str) -> Value {
    let physical = output.lines().find_map(|line| line.trim().strip_prefix("Physical size:").and_then(parse_size));
    let logical = output.lines().rev().find_map(|line| line.trim().strip_prefix("Override size:").and_then(parse_size))
        .or(physical).or_else(|| output.lines().rev().find_map(parse_size));
    let Some((width, height)) = logical else { return Value::Null };
    let mut size = json!({"width":width,"height":height});
    if let Some((width, height)) = physical {
        size["physicalWidth"] = json!(width);
        size["physicalHeight"] = json!(height);
    }
    size
}

fn parse_size(line: &str) -> Option<(i64, i64)> {
    let digits: Vec<&str> = line.split(|c: char| !c.is_ascii_digit() && c != 'x').collect();
    for chunk in digits {
        if let Some((a, b)) = chunk.split_once('x') {
            if let (Ok(w), Ok(h)) = (a.parse::<i64>(), b.parse::<i64>()) {
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
        }
    }
    None
}


pub fn restart_adb() -> Value {
    let _work = match crate::automation_android_disconnect::admit_work() { Ok(work) => work, Err(error) => return json!({"success":false,"error":error}) };
    run(&["kill-server"], 8000);
    run(&["start-server"], 15_000);
    procs::list_devices()
}


fn refuse(kind: &str, message: &str) -> Value {
    json!({ "ok": false, "entries": [], "error": kind, "errorMessage": message })
}

pub(crate) fn parse_ls_line(line: &str, parent: &str) -> Option<Value> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.to_lowercase().starts_with("total ") {
        return None;
    }
    let mut fields = trimmed.split_whitespace();
    let perm = fields.next()?;
    let perm_ok = perm.len() >= 10
        && matches!(perm.chars().next()?, 'd' | 'l' | 'b' | 'c' | 'p' | 's' | '-');
    if !perm_ok {
        return None;
    }
    let _links = fields.next()?;
    let _owner = fields.next()?;
    let _group = fields.next()?;
    let size: i64 = fields.next()?.parse().ok()?;
    let date = fields.next()?;
    let time = fields.next()?;
    if date.len() != 10 || time.len() != 5 {
        return None;
    }
    let after_time = trimmed.find(time).map(|i| i + time.len())?;
    let mut name = trimmed[after_time..].trim_start().to_string();
    let is_symlink = perm.starts_with('l');
    if is_symlink {
        if let Some(arrow) = name.find(" -> ") {
            name.truncate(arrow);
        }
    }
    if name.is_empty() || name == "." || name == ".." {
        return None;
    }
    let child = if parent.ends_with('/') {
        format!("{parent}{name}")
    } else {
        format!("{parent}/{name}")
    };
    Some(json!({
        "name": name,
        "path": child,
        "isDirectory": perm.starts_with('d'),
        "isSymlink": is_symlink,
        "size": size,
        "modifiedAt": format!("{date} {time}"),
        "permissions": perm,
    }))
}

pub fn files_list(device_id: &str, remote: &str) -> Value {
    if !valid_device_id(device_id) || !safe_remote_path(remote) {
        return refuse("invalid_path", "that is not a path on the device");
    }
    if adb().is_none() {
        return refuse("offline", "adb not found");
    }
    let Some(r) = run(&["-s", device_id, "shell", "ls", "-la", "--color=never", &remote_argument(remote)], 10_000)
    else {
        return refuse("unknown", "adb could not be started");
    };
    if !r.ok && r.stdout.trim().is_empty() {
        return json!({
            "ok": false, "entries": [],
            "error": classify(&r.stderr), "errorMessage": r.stderr.trim(),
        });
    }
    let mut entries: Vec<Value> = r
        .stdout
        .lines()
        .filter_map(|l| parse_ls_line(l, remote))
        .collect();
    entries.sort_by(|a, b| {
        let (da, db) = (a["isDirectory"].as_bool().unwrap_or(false), b["isDirectory"].as_bool().unwrap_or(false));
        db.cmp(&da).then_with(|| {
            a["name"].as_str().unwrap_or("").to_lowercase().cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
        })
    });
    json!({ "ok": true, "entries": entries })
}

fn write_result(r: Option<Ran>) -> Value {
    match r {
        Some(x) if x.ok => json!({ "ok": true }),
        Some(x) => json!({ "ok": false, "error": classify(&x.stderr), "errorMessage": x.stderr.trim() }),
        None => json!({ "ok": false, "error": "unknown", "errorMessage": "adb could not be started" }),
    }
}

pub fn files_mkdir(device_id: &str, remote: &str) -> Value {
    if !valid_device_id(device_id) || !safe_remote_path(remote) || forbidden_write(remote) {
        return json!({ "ok": false, "error": "invalid_path" });
    }
    write_result(run(&["-s", device_id, "shell", "mkdir", "-p", &remote_argument(remote)], 10_000))
}

pub fn files_rm(device_id: &str, remote: &str, recursive: bool) -> Value {
    if !valid_device_id(device_id) || !safe_remote_path(remote) || forbidden_write(remote) {
        return json!({ "ok": false, "error": "invalid_path" });
    }
    if remote == "/" || remote == "/sdcard" || remote == "/storage" {
        return json!({ "ok": false, "error": "invalid_path" });
    }
    let quoted=remote_argument(remote);
    let args: Vec<&str> = if recursive {
        vec!["-s", device_id, "shell", "rm", "-rf", &quoted]
    } else {
        vec!["-s", device_id, "shell", "rm", "-f", &quoted]
    };
    write_result(run(&args, 20_000))
}

pub fn files_mv(device_id: &str, from: &str, to: &str) -> Value {
    if !valid_device_id(device_id)
        || !safe_remote_path(from)
        || !safe_remote_path(to)
        || forbidden_write(from)
        || forbidden_write(to)
    {
        return json!({ "ok": false, "error": "invalid_path" });
    }
    write_result(run(&["-s", device_id, "shell", "mv", &remote_argument(from), &remote_argument(to)], 20_000))
}

pub fn files_pull(device_id: &str, remote: &str, local: &str) -> Value {
    if !valid_device_id(device_id) || !safe_remote_path(remote) || !safe_local_path(local) {
        return json!({ "ok": false, "error": "invalid_path" });
    }
    if !crate::core::is_inside_trusted(local) && !crate::trust::is_dialog_approved(local) {
        return json!({ "ok": false, "error": "invalid_path", "errorMessage": "That folder is not one you have trusted." });
    }
    write_result(run(&["-s", device_id, "pull", remote, local], 300_000))
}

pub fn files_push(device_id: &str, local: &str, remote: &str) -> Value {
    if !valid_device_id(device_id) || !safe_remote_path(remote) || !safe_local_path(local) {
        return json!({ "ok": false, "error": "invalid_path" });
    }
    if forbidden_write(remote) {
        return json!({ "ok": false, "error": "invalid_path" });
    }
    if !Path::new(local).is_file() {
        return json!({ "ok": false, "error": "not_found" });
    }
    write_result(run(&["-s", device_id, "push", local, remote], 300_000))
}

pub fn files_storage(device_id: &str, mount: &str) -> Value {
    if !valid_device_id(device_id) {
        return Value::Null;
    }
    let point = if mount.is_empty() { "/sdcard" } else { mount };
    if !safe_remote_path(point) {
        return Value::Null;
    }
    let Some(r) = run(&["-s", device_id, "shell", "df", "-k", &remote_argument(point)], 8000) else {
        return Value::Null;
    };
    for line in r.stdout.lines().skip(1) {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.len() >= 4 {
            if let (Ok(total), Ok(used), Ok(free)) =
                (f[1].parse::<i64>(), f[2].parse::<i64>(), f[3].parse::<i64>())
            {
                return json!({
                    "totalBytes": total * 1024,
                    "usedBytes": used * 1024,
                    "freeBytes": free * 1024,
                    "mountPoint": point,
                });
            }
        }
    }
    Value::Null
}


pub fn install_apk(apk: &str, device_id: &str) -> Value {
    if !valid_device_id(device_id) || !safe_local_path(apk) {
        return json!({ "success": false, "error": "That is not an APK this can install." });
    }
    if !Path::new(apk).is_file() {
        return json!({ "success": false, "error": "That APK is not on this computer." });
    }
    match run(&["-s", device_id, "install", "-r", apk], 300_000) {
        Some(r) if r.stdout.contains("Success") => json!({ "success": true }),
        Some(r) => {
            let why = if r.stderr.trim().is_empty() { r.stdout.trim().to_string() } else { r.stderr.trim().to_string() };
            json!({ "success": false, "error": why })
        }
        None => json!({ "success": false, "error": "adb could not be started." }),
    }
}

pub fn uninstall_app(device_id: &str, package: &str) -> Value {
    if !valid_device_id(device_id) || !valid_package(package) || package.contains('/') {
        return json!({ "success": false, "error": "That is not a package name." });
    }
    match run(&["-s", device_id, "uninstall", package], 60_000) {
        Some(r) if r.stdout.contains("Success") => json!({ "success": true }),
        Some(r) => json!({ "success": false, "error": r.stderr.trim().to_string() }),
        None => json!({ "success": false, "error": "adb could not be started." }),
    }
}

pub fn launch_app(device_id: &str, package: &str, activity: &str) -> Value {
    if !valid_device_id(device_id) || !valid_package(package) {
        return json!({ "success": false, "error": "That is not a package name." });
    }
    let r = if activity.is_empty() {
        run(
            &["-s", device_id, "shell", "monkey", "-p", package, "-c",
              "android.intent.category.LAUNCHER", "1"],
            20_000,
        )
    } else {
        let component = format!("{package}/{activity}");
        if !valid_package(&component) {
            return json!({ "success": false, "error": "That is not an activity name." });
        }
        run(&["-s", device_id, "shell", "am", "start", "-n", &component], 20_000)
    };
    match r {
        Some(x) if x.ok && !x.stdout.to_lowercase().contains("error") => json!({ "success": true }),
        Some(x) => {
            let why = if x.stderr.trim().is_empty() { x.stdout.trim() } else { x.stderr.trim() };
            json!({ "success": false, "error": why })
        }
        None => json!({ "success": false, "error": "adb could not be started." }),
    }
}


fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 255
        && host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
}

fn valid_port(port: &str) -> bool {
    !port.is_empty() && port.len() <= 5 && port.chars().all(|c| c.is_ascii_digit())
}

pub fn wifi_pair(host: &str, port: &str, code: &str) -> Value {
    if !valid_host(host) || !valid_port(port) {
        return json!({ "success": false, "error": "That is not an address and port." });
    }
    if code.is_empty() || !code.chars().all(|c| c.is_ascii_digit()) {
        return json!({ "success": false, "error": "The pairing code is six digits." });
    }
    let target = format!("{host}:{port}");
    match run(&["pair", &target, code], 30_000) {
        Some(r) if r.stdout.to_lowercase().contains("successfully") => json!({ "success": true }),
        Some(r) => {
            let why = if r.stderr.trim().is_empty() { r.stdout.trim() } else { r.stderr.trim() };
            json!({ "success": false, "error": why })
        }
        None => json!({ "success": false, "error": "adb could not be started." }),
    }
}

pub fn wifi_connect(host: &str, port: &str) -> Value {
    if !valid_host(host) || !valid_port(port) {
        return json!({ "success": false, "error": "That is not an address and port." });
    }
    let target = format!("{host}:{port}");
    match run(&["connect", &target], 30_000) {
        Some(r) if r.stdout.to_lowercase().contains("connected") => json!({ "success": true }),
        Some(r) => {
            let why = if r.stderr.trim().is_empty() { r.stdout.trim() } else { r.stderr.trim() };
            json!({ "success": false, "error": why })
        }
        None => json!({ "success": false, "error": "adb could not be started." }),
    }
}

pub fn wifi_disconnect(device_id: &str) -> Value {
    if !valid_device_id(device_id) {
        return json!({ "success": false, "error": "That is not a device." });
    }
    match run(&["disconnect", device_id], 15_000) {
        Some(_) => json!({ "success": true }),
        None => json!({ "success": false, "error": "adb could not be started." }),
    }
}

pub fn scan_mdns() -> Value {
    let Some(r) = run(&["mdns", "services"], 10_000) else { return json!([]) };
    let mut out: Vec<Value> = Vec::new();
    for line in r.stdout.lines() {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.len() < 3 {
            continue;
        }
        let (name, service, address) = (f[0], f[1], f[2]);
        let Some((host, port)) = address.rsplit_once(':') else { continue };
        if !valid_host(host) || !valid_port(port) {
            continue;
        }
        out.push(json!({
            "name": name,
            "service": service,
            "host": host,
            "port": port,
            "kind": if service.contains("pairing") { "pairing" } else { "connect" },
        }));
    }
    json!(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn automation_remote_arguments_are_literals_on_the_device_shell() {
        assert_eq!(super::remote_argument("/sdcard/user's `file` $(id);a"),"'/sdcard/user'\\''s `file` $(id);a'");
        assert_eq!(super::remote_argument("two words"),"'two words'");
    }
    use super::*;

    #[test]
    fn a_device_id_is_an_id_and_not_an_option() {
        assert!(valid_device_id("emulator-5554"));
        assert!(valid_device_id("192.168.1.5:5555"));
        assert!(valid_device_id("R58M12ABCDE"));
        assert!(!valid_device_id(""));
        assert!(!valid_device_id("emulator 5554"), "a space splits an argument");
        assert!(!valid_device_id("id;calc.exe"));
        assert!(!valid_device_id("id\nkill-server"));
    }

    #[test]
    fn a_package_name_cannot_carry_a_command() {
        assert!(valid_package("com.example.app"));
        assert!(valid_package("com.example.app/.MainActivity"));
        assert!(valid_package("com.example.app/com.example.Main$Inner"));
        assert!(!valid_package("com.example.app; rm -rf /"));
        assert!(!valid_package("com.example.app/../other"));
        assert!(!valid_package(""));
    }

    #[test]
    fn a_remote_path_cannot_walk_out_of_where_you_are_looking() {
        assert!(safe_remote_path("/sdcard/Download"));
        assert!(safe_remote_path("/sdcard/a file with spaces.txt"));
        assert!(!safe_remote_path("relative/path"), "must be absolute");
        assert!(!safe_remote_path("/sdcard/../../system"), "no walking out");
        assert!(!safe_remote_path("/sdcard/.."));
        assert!(!safe_remote_path(""));
    }

    #[test]
    fn the_system_is_never_written_to() {
        for p in ["/system", "/system/bin/sh", "/proc/1", "/dev/block", "/apex/x", "/vendor/lib"] {
            assert!(forbidden_write(p), "{p}");
        }
        assert!(!forbidden_write("/systemx"));
        assert!(!forbidden_write("/sdcard/Download"));
    }

    #[test]
    fn a_local_path_that_is_really_a_flag_is_refused() {
        assert!(safe_local_path(r"D:\builds\app.apk"));
        assert!(!safe_local_path("-e"));
        assert!(!safe_local_path(""));
    }

    #[test]
    fn an_ls_line_survives_a_name_with_spaces_and_an_arrow() {
        let dir = parse_ls_line("drwxrwx--x  2 root sdcard_rw 4096 2024-05-20 10:15 My Music", "/sdcard").unwrap();
        assert_eq!(dir["name"], json!("My Music"));
        assert_eq!(dir["path"], json!("/sdcard/My Music"));
        assert_eq!(dir["isDirectory"], json!(true));

        let link = parse_ls_line("lrw-rw---- 1 root root 21 2024-05-20 09:00 sdcard -> /storage/self", "/").unwrap();
        assert_eq!(link["name"], json!("sdcard"), "the arrow is not part of the name");
        assert_eq!(link["isSymlink"], json!(true));

        let file = parse_ls_line("-rw-rw---- 1 u0_a123 sdcard_rw 1024 2024-05-20 09:00 notes.txt", "/sdcard").unwrap();
        assert_eq!(file["size"], json!(1024));
        assert_eq!(file["isDirectory"], json!(false));

        assert!(parse_ls_line("total 48", "/sdcard").is_none());
        assert!(parse_ls_line("ls: /x: Permission denied", "/sdcard").is_none());
        assert!(parse_ls_line("", "/sdcard").is_none());
        assert!(parse_ls_line("drwx------ 2 root root 4096 2024-05-20 10:15 .", "/sdcard").is_none());
    }

    #[test]
    fn screen_size_keeps_logical_adb_and_physical_emulator_coordinates() {
        assert_eq!(screen_size_from_output("Physical size: 1080x2400\nOverride size: 720x1600\n"),
            json!({"width":720,"height":1600,"physicalWidth":1080,"physicalHeight":2400}));
        assert_eq!(screen_size_from_output("Physical size: 720x1280\n"),
            json!({"width":720,"height":1280,"physicalWidth":720,"physicalHeight":1280}));
        assert_eq!(screen_size_from_output("Override size: 720x1600\n"), json!({"width":720,"height":1600}));
        assert_eq!(screen_size_from_output("device offline"), Value::Null);
    }

    #[test]
    fn a_screen_size_is_read_out_of_wm_size() {
        assert_eq!(parse_size("Physical size: 1080x2400"), Some((1080, 2400)));
        assert_eq!(parse_size("Override size: 720x1600"), Some((720, 1600)));
        assert_eq!(parse_size("nothing here"), None);
    }
}
