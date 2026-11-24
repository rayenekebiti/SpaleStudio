use std::path::PathBuf;
use std::process::{Command, Stdio};


#[cfg(windows)]
fn hidden(mut c: Command) -> Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

#[cfg(not(windows))]
fn hidden(c: Command) -> Command {
    c
}


pub fn find_adb() -> Option<PathBuf> {
    if let Some(sdk) = crate::androidsdk::selected_sdk_root() {
        let adb = sdk.join("platform-tools").join("adb.exe");
        return adb.is_file().then_some(adb);
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(v) = std::env::var("ANDROID_HOME") {
        roots.push(PathBuf::from(v));
    }
    if let Ok(v) = std::env::var("ANDROID_SDK_ROOT") {
        roots.push(PathBuf::from(v));
    }
    if let Ok(v) = std::env::var("LOCALAPPDATA") {
        roots.push(PathBuf::from(v).join("Android").join("Sdk"));
    }
    roots.push(PathBuf::from(r"C:\Program Files (x86)\Android\android-sdk"));
    roots.push(PathBuf::from(r"C:\Program Files\Android\android-sdk"));

    for r in roots {
        let p = r.join("platform-tools").join("adb.exe");
        if p.exists() {
            return Some(p);
        }
    }
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            let p = dir.join("adb.exe");
            if p.exists() {
                return Some(p);
            }
        }
    }
    None
}

pub fn list_devices() -> serde_json::Value {
    let Ok(_work) = crate::automation_android_disconnect::admit_work() else { return serde_json::json!([]); };
    let Some(adb) = find_adb() else {
        return serde_json::json!([]);
    };
    let _ = hidden(Command::new(&adb))
        .arg("start-server")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();

    let Ok(out) = hidden(Command::new(&adb)).args(["devices", "-l"]).output() else {
        return serde_json::json!([]);
    };
    let text = String::from_utf8_lossy(&out.stdout);

    let field = |details: &str, key: &str| -> Option<String> {
        details
            .split_whitespace()
            .find_map(|t| t.strip_prefix(key).map(String::from))
    };

    let mut devices = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with("List of") {
            continue;
        }
        let mut parts = line.splitn(2, char::is_whitespace);
        let Some(id) = parts.next() else { continue };
        let rest = parts.next().unwrap_or("").trim();
        let mut words = rest.splitn(2, char::is_whitespace);
        let raw_status = words.next().unwrap_or("").to_lowercase();
        let details = words.next().unwrap_or("");

        let status = match raw_status.as_str() {
            "device" => "online",
            "offline" => "offline",
            "unauthorized" => "unauthorized",
            "authorizing" => "authorizing",
            "connecting" => "booting",
            s if s.contains("no") => "no_permissions",
            _ => continue,
        };

        let model = field(details, "model:");
        let device = field(details, "device:");
        let is_emulator = id.starts_with("emulator-");
        let is_wifi = id.split(':').count() == 2
            && id.split(':').next().unwrap_or("").split('.').count() == 4;

        let name = model
            .clone()
            .map(|m| m.replace('_', " "))
            .or_else(|| device.clone())
            .unwrap_or_else(|| {
                if is_emulator { format!("Emulator {id}") } else { id.to_string() }
            });

        let mut row = serde_json::json!({
            "id": id,
            "name": name,
            "type": if is_emulator { "emulator" } else { "physical" },
            "status": status,
            "model": model,
            "transportId": field(details, "transport_id:"),
            "connectionType": if is_emulator { "emulator" } else if is_wifi { "wifi" } else { "usb" },
        });
        if is_emulator && status == "online" {
            let (avd_name, boot_completed) = crate::androidsdk::emulator_device_state(&adb, id);
            if let Some(avd_name) = avd_name { row["avdName"] = serde_json::json!(avd_name); }
            row["bootCompleted"] = serde_json::json!(boot_completed);
        }
        devices.push(row);
    }
    serde_json::Value::Array(devices)
}

pub fn adb_state() -> serde_json::Value {
    let _work = match crate::automation_android_disconnect::admit_work() { Ok(work) => work, Err(error) => return serde_json::json!({"found":false,"error":error}) };
    match find_adb() {
        Some(p) => {
            let version = hidden(Command::new(&p))
                .arg("--version")
                .output()
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).lines().next().unwrap_or("").to_string())
                .unwrap_or_default();
            serde_json::json!({ "found": true, "path": p.to_string_lossy(), "version": version })
        }
        None => serde_json::json!({ "found": false, "path": null, "version": "" }),
    }
}

#[cfg(windows)]
pub fn internet_reachable() -> bool {
    use windows::Win32::Networking::WinInet::{InternetGetConnectedState, INTERNET_CONNECTION};
    let mut flags = INTERNET_CONNECTION::default();
    unsafe { InternetGetConnectedState(&mut flags, None).is_ok() }
}

#[cfg(not(windows))]
pub fn internet_reachable() -> bool {
    true
}
