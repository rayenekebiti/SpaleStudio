use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

static CANCELLED: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);

fn marker() -> PathBuf {
    crate::core::user_data_path().join("setup-done")
}

pub fn was_shown() -> Value {
    json!(marker().is_file())
}

pub fn mark_shown() -> Value {
    let _ = std::fs::write(marker(), crate::core::now_iso());
    Value::Null
}

const SETUP_CLIS: &[(&str, &str)] = &[
    ("cli:claude", "claude"), ("cli:codex", "codex"),
    ("cli:opencode", "opencode"), ("cli:kimi", "kimi"),
    ("cli:grok-build", "grok"), ("cli:antigravity", "agy"),
    ("cli:gemini", "gemini"), ("cli:aider", "aider"),
    ("cli:cline", "cline"), ("cli:qwen-coder", "qwen"),
    ("cli:cursor", "cursor-agent"), ("cli:droid", "droid"),
    ("cli:copilot", "copilot"),
];
const ANDROID_ITEMS: &[&str] = &[
    "jdk", "android-sdk", "adb", "usb-driver", "emulator",
    "system-image", "android-studio", "gradle",
];
const SCAN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);

fn setup_ids() -> Vec<&'static str> {
    ["node", "git"].into_iter().chain(SETUP_CLIS.iter().map(|(id, _)| *id))
        .chain(ANDROID_ITEMS.iter().copied()).collect()
}

fn found_item(id: &str, path: Option<PathBuf>) -> Value {
    json!({ "id": id, "installed": path.is_some(),
        "status": if path.is_some() { "installed" } else { "missing" },
        "version": Value::Null, "path": path.map(|p| p.to_string_lossy().into_owned()) })
}

fn unknown_item(id: &str) -> Value {
    json!({ "id": id, "installed": false, "status": "unknown", "version": Value::Null,
        "path": Value::Null, "problem": "The check did not finish. Check again before installing." })
}

enum ScanResult { Item(Value), SdkRoot(PathBuf), Online(bool) }

fn collect_scan(
    receiver: std::sync::mpsc::Receiver<ScanResult>,
    ids: &[&str],
    timeout: std::time::Duration,
) -> (Vec<Value>, Option<PathBuf>, bool) {
    let deadline = std::time::Instant::now() + timeout;
    let mut found = std::collections::HashMap::new();
    let mut location = None;
    let mut online = None;
    while found.len() < ids.len() || location.is_none() || online.is_none() {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() { break; }
        match receiver.recv_timeout(remaining) {
            Ok(ScanResult::Item(row)) => {
                if let Some(id) = row["id"].as_str().filter(|id| ids.contains(id)) {
                    found.insert(id.to_string(), row);
                }
            }
            Ok(ScanResult::SdkRoot(path)) => location = Some(path),
            Ok(ScanResult::Online(value)) => online = Some(value),
            Err(_) => break,
        }
    }
    (ids.iter().map(|id| found.remove(*id).unwrap_or_else(|| unknown_item(id))).collect(),
        location, online.unwrap_or(true))
}

fn first_file(paths: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    paths.into_iter().find(|path| path.is_file())
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from)
}

fn core_path(command: &str) -> Option<PathBuf> {
    crate::toolchain::locate_cli(command).or_else(|| {
        if command != "git" { return None; }
        first_file([env_dir("ProgramFiles"), env_dir("ProgramFiles(x86)"),
            env_dir("LOCALAPPDATA").map(|p| p.join("Programs"))]
            .into_iter().flatten().flat_map(|root| [root.join("Git/cmd/git.exe"), root.join("Git/bin/git.exe")]))
    })
}

fn child_dirs(path: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(path) else { return Vec::new(); };
    entries.take(256).flatten()
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .map(|entry| entry.path()).collect()
}

fn android_path(id: &str, root: &Path) -> Option<PathBuf> {
    match id {
        "android-sdk" => first_file([
            root.join("cmdline-tools/latest/bin/sdkmanager.bat"), root.join("tools/bin/sdkmanager.bat"),
        ]).or_else(|| first_file(child_dirs(&root.join("cmdline-tools")).into_iter().map(|p| p.join("bin/sdkmanager.bat")))),
        "jdk" => {
            let installed = crate::toolinstall::installed_jdk_home();
            first_file([env_dir("JAVA_HOME"), installed].into_iter().flatten().map(|p| p.join("bin/javac.exe")))
                .or_else(|| crate::toolchain::locate_cli("javac"))
                .or_else(|| {
                    let mut bases: Vec<PathBuf> = [env_dir("ProgramFiles"), env_dir("ProgramFiles(x86)"),
                        env_dir("LOCALAPPDATA").map(|p| p.join("Programs"))].into_iter().flatten()
                        .flat_map(|p| [p.join("Java"), p.join("Eclipse Adoptium"), p.join("Microsoft")]).collect();
                    if let Some(home) = env_dir("USERPROFILE") { bases.push(home.join(".jdks")); }
                    first_file(bases.iter().flat_map(|p| child_dirs(p)).map(|p| p.join("bin/javac.exe")))
                })
        }
        "adb" => first_file([root.join("platform-tools/adb.exe")])
            .or_else(crate::procs::find_adb),
        "emulator" => first_file([root.join("emulator/emulator.exe")]),
        "gradle" => crate::toolinstall::installed_gradle_bin()
            .or_else(|| crate::toolchain::locate_cli("gradle")),
        "usb-driver" => first_file([root.join("extras/google/usb_driver/android_winusb.inf")]),
        "system-image" => child_dirs(&root.join("system-images")).iter()
            .flat_map(|api| child_dirs(api)).flat_map(|tag| child_dirs(&tag))
            .find(|image| image.join("system.img").is_file()),
        "android-studio" => first_file([
            env_dir("ANDROID_STUDIO_HOME"),
            env_dir("ProgramFiles").map(|p| p.join("Android/Android Studio")),
            env_dir("ProgramFiles(x86)").map(|p| p.join("Android/Android Studio")),
            env_dir("LOCALAPPDATA").map(|p| p.join("Programs/Android Studio")),
        ].into_iter().flatten().flat_map(|p| [p.join("bin/studio64.exe"), p.join("bin/studio.exe")]))
            .or_else(|| crate::toolchain::locate_cli("studio64")),
        _ => None,
    }
}

pub fn detect() -> Value {
    let (sender, receiver) = std::sync::mpsc::channel();
    for id in ["node", "git"] {
        let sender = sender.clone();
        std::thread::spawn(move || { let _ = sender.send(ScanResult::Item(found_item(id, core_path(id)))); });
    }
    for &(id, command) in SETUP_CLIS {
        let sender = sender.clone();
        std::thread::spawn(move || {
            let _ = sender.send(ScanResult::Item(found_item(id, crate::toolchain::locate_cli(command))));
        });
    }
    let android_sender = sender.clone();
    std::thread::spawn(move || {
        let root = crate::androidsdk::sdk_root();
        let _ = android_sender.send(ScanResult::SdkRoot(root.clone()));
        for id in ANDROID_ITEMS {
            let _ = android_sender.send(ScanResult::Item(found_item(id, android_path(id, &root))));
        }
    });
    std::thread::spawn(move || { let _ = sender.send(ScanResult::Online(crate::procs::internet_reachable())); });
    let (detected, location, online) = collect_scan(receiver, &setup_ids(), SCAN_TIMEOUT);
    let location = location.unwrap_or_else(|| env_dir("LOCALAPPDATA").unwrap_or_default().join("Android/Sdk"));

    let on_path: Vec<String> = std::env::var_os("PATH").map(|path|
        std::env::split_paths(&path).map(|p| p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase()).collect()
    ).unwrap_or_default();
    let problems: Vec<Value> = detected.iter().filter_map(|item| {
        let id = item["id"].as_str()?;
        if item["installed"] != json!(true) || matches!(id, "android-sdk" | "system-image" | "usb-driver" | "android-studio") { return None; }
        let path = Path::new(item["path"].as_str()?);
        let dir = path.parent()?;
        let key = dir.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
        (!on_path.contains(&key)).then(|| json!({ "what": id, "dir": dir.to_string_lossy() }))
    }).collect();
    json!({ "platform": "win32", "online": online, "detected": detected,
        "locations": { "androidSdk": location.to_string_lossy() }, "pathProblems": problems })
}

pub(crate) fn automation_existing_metadata() -> Value {
    let (sender, receiver) = std::sync::mpsc::channel();
    for id in ["node", "git"] {
        let sender = sender.clone();
        std::thread::spawn(move || { let _ = sender.send(ScanResult::Item(found_item(id, core_path(id)))); });
    }
    for &(id, command) in SETUP_CLIS {
        let sender = sender.clone();
        std::thread::spawn(move || {
            let _ = sender.send(ScanResult::Item(found_item(id, crate::toolchain::locate_cli_evidence(command))));
        });
    }
    let android_sender = sender.clone();
    std::thread::spawn(move || {
        let root = crate::androidsdk::sdk_root();
        let _ = android_sender.send(ScanResult::SdkRoot(root.clone()));
        for id in ANDROID_ITEMS {
            let _ = android_sender.send(ScanResult::Item(found_item(id, android_path(id, &root))));
        }
    });
    let _ = sender.send(ScanResult::Online(false));
    drop(sender);
    let (rows, _, _) = collect_scan(receiver, &setup_ids(), SCAN_TIMEOUT);
    automation_projection(&rows)
}

fn automation_projection(rows: &[Value]) -> Value {
    let detected: Vec<Value> = setup_ids().iter().map(|id| {
        let row = rows.iter().find(|row| row["id"].as_str() == Some(*id));
        let status = row.and_then(|row| row["status"].as_str())
            .filter(|status| matches!(*status, "installed" | "missing" | "unknown")).unwrap_or("unknown");
        json!({"id":id,"status":status,"installed":match status {"installed"=>Some(true),"missing"=>Some(false),_=>None}})
    }).collect();
    json!({"platform":"win32","scope":"OS-profile installed prerequisite evidence; not project contents",
        "evidence":"Existing files only; not version, login, executable readiness or security verification",
        "detected":detected,"networkChecked":false,"processesStarted":false,"settingsChanged":false})
}

pub(crate) fn automation_path_candidate(id: &str) -> Result<PathBuf, String> {
    let found = if matches!(id, "node" | "git") {
        core_path(id)
    } else if let Some((_, command)) = SETUP_CLIS.iter().find(|(name, _)| *name == id) {
        crate::toolchain::locate_cli_evidence(command)
    } else if matches!(id, "jdk" | "adb" | "emulator" | "gradle") {
        android_path(id, &crate::androidsdk::sdk_root())
    } else {
        return Err("Select a named executable from the Setup wizard".into());
    };
    found.ok_or_else(|| "The selected Setup executable is not installed; no PATH change was prepared".into())
}


pub fn set_location(dir: &str) -> Value {
    crate::androidsdk::set_sdk_root(dir)
}

pub fn add_to_path(dir: &str) -> Value {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let target = dir.trim();
    if target.is_empty() || !Path::new(target).is_absolute() {
        return json!({ "ok": false, "error": "That is not a full path." });
    }
    if !Path::new(target).is_dir() {
        return json!({ "ok": false, "error": "That folder does not exist." });
    }
    let script = [
        "$dir = $env:SPS_PATH_DIR",
        "$user = [Environment]::GetEnvironmentVariable('Path','User')",
        "if ($null -eq $user) { $user = '' }",
        "$parts = $user -split ';' | Where-Object { $_ -ne '' }",
        "if ($parts -contains $dir) { Write-Output 'ALREADY'; exit 0 }",
        "$next = (@($parts) + $dir) -join ';'",
        "[Environment]::SetEnvironmentVariable('Path', $next, 'User')",
        "Write-Output 'ADDED'",
    ]
    .join("; ");

    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &script])
        .env("SPS_PATH_DIR", target)
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    match out {
        Ok(o) => {
            let text = String::from_utf8_lossy(&o.stdout);
            if text.contains("ADDED") || text.contains("ALREADY") {
                json!({ "ok": true })
            } else {
                json!({ "ok": false, "error": "Windows did not confirm the change." })
            }
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

pub fn cancel() -> Value {
    CANCELLED.store(true, Ordering::SeqCst);
    Value::Null
}

pub fn run(ids: &[String], emit: impl Fn(&str, Value) + Send + 'static) -> Value {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return json!({ "outcomes": [], "cancelled": false });
    }
    CANCELLED.store(false, Ordering::SeqCst);

    let chosen: Vec<String> = ids.iter().take(50).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    let total = chosen.len();
    let mut outcomes: Vec<Value> = Vec::new();

    for (i, id) in chosen.iter().enumerate() {
        if CANCELLED.load(Ordering::SeqCst) {
            break;
        }
        emit(
            "setup:progress",
            json!({ "id": id, "name": id, "percent": 0, "message": "Starting…", "index": i + 1, "total": total }),
        );
        let step = |percent: i64, message: &str| {
            emit(
                "setup:progress",
                json!({ "id": id, "name": id, "percent": percent, "message": message, "index": i + 1, "total": total }),
            );
        };

        let result = if id.starts_with("system-images;")
            || id.starts_with("platforms;")
            || id.starts_with("build-tools;")
            || id.starts_with("platform-tools")
            || id.starts_with("cmdline-tools;")
        {
            crate::androidsdk::install_system_image(id, &step)
        } else {
            crate::toolinstall::install_tool(id, &step)
        };

        let ok = result.get("success").and_then(Value::as_bool).unwrap_or(false);
        let outcome = match result.get("error").and_then(Value::as_str) {
            Some(error) if !ok => json!({ "id": id, "name": id, "ok": false, "error": error }),
            _ => json!({ "id": id, "name": id, "ok": ok }),
        };
        outcomes.push(outcome);
    }

    RUNNING.store(false, Ordering::SeqCst);
    json!({ "outcomes": outcomes, "cancelled": CANCELLED.load(Ordering::SeqCst) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_that_is_not_a_full_one_is_refused() {
        assert_eq!(add_to_path("bin")["ok"], json!(false));
        assert_eq!(add_to_path("")["ok"], json!(false));
        assert_eq!(add_to_path(r"D:\definitely-not-here-12345")["ok"], json!(false));
    }
}

#[cfg(test)]
mod detection_tests {
    use super::*;

    #[test]
    fn automation_setup_projection_omits_profile_paths_errors_and_unknown_tools() {
        let rows = vec![json!({"id":"node","status":"installed","path":"private-path","version":"private-version","problem":"private-error"}),
            json!({"id":"git","status":"missing"}),json!({"id":"cli:claude","status":"private-status"}),
            json!({"id":"private-extra-tool","status":"installed"})];
        let view=automation_projection(&rows);
        assert_eq!(view["detected"].as_array().unwrap().len(), setup_ids().len());
        assert_eq!(view["detected"][0],json!({"id":"node","status":"installed","installed":true}));
        assert_eq!(view["detected"][1]["installed"],false);
        assert_eq!(view["detected"][2]["status"],"unknown");
        assert_eq!(view["detected"][2]["installed"],Value::Null);
        assert!(!view.to_string().contains("private-"));
        assert!(view.get("online").is_none());
        assert_eq!(view["networkChecked"],false);
        assert_eq!(view["processesStarted"],false);
    }

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("spale-setup-detection-{}-{suffix}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn file(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, b"fixture").unwrap();
            path
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            if let (Ok(path), Ok(temp)) = (self.0.canonicalize(), std::env::temp_dir().canonicalize()) {
                if path.starts_with(temp) && path.file_name().is_some_and(|n| n.to_string_lossy().starts_with("spale-setup-detection-")) {
                    let _ = std::fs::remove_dir_all(path);
                }
            }
        }
    }

    #[test]
    fn every_wizard_catalogue_item_has_a_detector() {
        let source = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/shared/agent-clis.ts"));
        let mut agents = Vec::new();
        for line in source.lines() {
            if let (Some((_, id)), Some((_, bin))) = (line.split_once("id: '"), line.split_once("bin: '")) {
                agents.push((format!("cli:{}", id.split('\'').next().unwrap()), bin.split('\'').next().unwrap().to_string()));
            }
        }
        assert_eq!(agents, SETUP_CLIS.iter().map(|(id, bin)| (id.to_string(), bin.to_string())).collect::<Vec<_>>());
        let source = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/shared/setup-plan.ts"));
        let mut expected: std::collections::BTreeSet<String> = source.lines().filter_map(|line|
            line.trim().strip_prefix("id: '").map(|tail| tail.split('\'').next().unwrap().to_string())).collect();
        expected.extend(agents.into_iter().map(|(id, _)| id));
        assert_eq!(expected, setup_ids().into_iter().map(str::to_string).collect());
    }

    #[test]
    fn a_bare_sdk_directory_is_not_command_line_tools() {
        let root = Fixture::new();
        assert!(android_path("android-sdk", &root.0).is_none());
        let manager = root.file("cmdline-tools/19.0/bin/sdkmanager.bat");
        assert_eq!(android_path("android-sdk", &root.0), Some(manager));
    }

    #[test]
    fn android_optional_packages_require_the_installed_files() {
        let root = Fixture::new();
        std::fs::create_dir_all(root.0.join("system-images/android-35/google_apis/x86_64")).unwrap();
        assert!(android_path("system-image", &root.0).is_none());
        assert!(android_path("usb-driver", &root.0).is_none());
        root.file("system-images/android-35/google_apis/x86_64/system.img");
        let driver = root.file("extras/google/usb_driver/android_winusb.inf");
        assert_eq!(android_path("system-image", &root.0), Some(root.0.join("system-images/android-35/google_apis/x86_64")));
        assert_eq!(android_path("usb-driver", &root.0), Some(driver));
    }

    #[test]
    fn slow_detection_keeps_completed_items_and_marks_only_unfinished_as_unknown() {
        let (sender, receiver) = std::sync::mpsc::channel();
        sender.send(ScanResult::Item(found_item("git", Some(PathBuf::from(r"C:\Git\cmd\git.exe"))))).unwrap();
        sender.send(ScanResult::Item(found_item("cli:kimi", None))).unwrap();
        sender.send(ScanResult::SdkRoot(PathBuf::from(r"C:\Android\Sdk"))).unwrap();
        sender.send(ScanResult::Online(false)).unwrap();
        let start = std::time::Instant::now();
        let (rows, root, online) = collect_scan(receiver, &["git", "cli:codex", "cli:kimi"], std::time::Duration::from_millis(20));
        assert!(start.elapsed() < std::time::Duration::from_secs(1));
        assert_eq!(rows[0]["status"], "installed");
        assert_eq!(rows[0]["installed"], true);
        assert_eq!(rows[1]["status"], "unknown");
        assert!(rows[1]["problem"].as_str().is_some_and(|p| !p.is_empty()));
        assert_eq!(rows[2]["status"], "missing");
        assert_eq!(root, Some(PathBuf::from(r"C:\Android\Sdk")));
        assert!(!online);
    }
}
