use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

fn hidden(mut c: Command) -> Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

fn output_of(exe: &Path, args: &[&str], timeout_ms: u64) -> Option<String> {
    match command_output(exe, args, timeout_ms) {
        Ok((text, _)) => Some(text),
        Err(error) => {
            eprintln!("[androidsdk] {error}");
            None
        }
    }
}

fn checked_output_of(exe: &Path, args: &[&str], timeout_ms: u64) -> Result<String, String> {
    let (text, status) = command_output(exe, args, timeout_ms)?;
    if status.success() {
        Ok(text)
    } else {
        let detail: String = text.trim().chars().take(500).collect();
        Err(format!("{} exited with {status}: {detail}", exe.display()))
    }
}

fn command_output(
    exe: &Path,
    args: &[&str],
    timeout_ms: u64,
) -> Result<(String, std::process::ExitStatus), String> {
    let (stdout, stderr, status) = command_output_parts(exe, args, timeout_ms, None)?;
    Ok((format!("{stdout}\n{stderr}"), status))
}
fn command_output_parts(
    exe: &Path,
    args: &[&str],
    timeout_ms: u64,
    input: Option<&[u8]>,
) -> Result<(String, String, std::process::ExitStatus), String> {
    use std::io::Read;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut cmd = hidden(Command::new(exe));
    cmd.args(args)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("{} could not start: {e}", exe.display()))?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        use std::io::Write;
        let _ = stdin.write_all(input);
    }
    let tree = match crate::lifetime::ProcessTree::assign(child.id()) {
        Ok(tree) => Some(tree),
        Err(_) if matches!(child.try_wait(), Ok(Some(_))) => None,
        Err(error) => {
            if child.kill().is_ok() {
                let _ = child.wait();
            }
            return Err(format!(
                "{} process tracking failed: {error}",
                exe.display()
            ));
        }
    };
    let (sender, receiver) = mpsc::channel();
    let pipes: [(bool, Box<dyn Read + Send>); 2] = [
        (true, Box::new(child.stdout.take().expect("piped stdout"))),
        (false, Box::new(child.stderr.take().expect("piped stderr"))),
    ];
    for (is_stdout, mut pipe) in pipes {
        let sender = sender.clone();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let result = pipe.read_to_end(&mut bytes).map(|_| bytes);
            let _ = sender.send((is_stdout, result));
        });
    }
    drop(sender);

    let result = (|| {
        let mut stdout = None;
        let mut stderr = None;
        loop {
            for (is_stdout, result) in receiver.try_iter() {
                let bytes = result
                    .map_err(|e| format!("{} output could not be read: {e}", exe.display()))?;
                if is_stdout {
                    stdout = Some(bytes);
                } else {
                    stderr = Some(bytes);
                }
            }
            if let Some(status) = child
                .try_wait()
                .map_err(|e| format!("{} could not be waited for: {e}", exe.display()))?
            {
                if let (Some(stdout), Some(stderr)) = (&stdout, &stderr) {
                    return Ok((
                        String::from_utf8_lossy(stdout).into_owned(),
                        String::from_utf8_lossy(stderr).into_owned(),
                        status,
                    ));
                }
            }
            if Instant::now() >= deadline {
                return Err(format!("{} timed out after {timeout_ms} ms", exe.display()));
            }
            std::thread::sleep(
                Duration::from_millis(25).min(deadline.saturating_duration_since(Instant::now())),
            );
        }
    })();
    if result.is_err() {
        if let Some(tree) = &tree {
            tree.terminate();
        }
        match child.try_wait() {
            Ok(Some(_)) => {}
            _ => {
                let _ = child.kill();
            }
        }
    }
    result
}


fn preferred_root() -> &'static Mutex<Option<String>> {
    static P: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(None))
}

fn all_sdk_paths() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    for var in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Ok(v) = std::env::var(var) {
            if !v.is_empty() {
                out.push(PathBuf::from(v));
            }
        }
    }
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let profile = std::env::var("USERPROFILE").unwrap_or_default();
    out.push(PathBuf::from(r"C:\Android\Sdk"));
    if !local.is_empty() {
        out.push(Path::new(&local).join("Android").join("Sdk"));
    }
    if !profile.is_empty() {
        out.push(Path::new(&profile).join("AppData").join("Local").join("Android").join("Sdk"));
    }
    out.push(PathBuf::from(r"C:\Program Files\Android\android-sdk"));
    out.push(PathBuf::from(r"C:\Program Files (x86)\Android\android-sdk"));
    out.push(PathBuf::from(r"C:\Program Files\Android\Android Studio\Sdk"));
    out.push(PathBuf::from(r"C:\Program Files (x86)\Android\Android Studio\Sdk"));
    out.dedup();
    out
}

pub fn sdk_root() -> PathBuf {
    if let Some(p) = preferred_root().lock().unwrap().clone() {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    if let Some(found) = all_sdk_paths().into_iter().find(|p| p.is_dir()) {
        return found;
    }
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    if local.is_empty() {
        PathBuf::from(r"C:\Android\Sdk")
    } else {
        Path::new(&local).join("Android").join("Sdk")
    }
}

pub fn set_sdk_root(dir: &str) -> Value {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        *preferred_root().lock().unwrap() = None;
        return json!({ "ok": true });
    }
    let p = Path::new(trimmed);
    if !p.is_absolute() {
        return json!({ "ok": false, "error": "Choose a full path, like C:\\Android\\Sdk." });
    }
    *preferred_root().lock().unwrap() = Some(trimmed.to_string());
    json!({ "ok": true })
}

pub(crate) fn valid_adapter_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 256 && name.chars().all(|c| !c.is_control())
}

fn current_vulkan_adapters() -> Result<Vec<Value>, String> {
    let executable = std::env::current_exe()
        .map_err(|_| "The Vulkan discovery helper could not be located.".to_string())?;
    let (stdout, _, status) = command_output_parts(
        &executable, &[crate::android_gpu::HELPER_FLAG], 8000, None,
    )?;
    if !status.success() {
        return Err("The Vulkan discovery driver stopped unexpectedly. Automatic selection remains available.".into());
    }
    crate::android_gpu::decode_reply(&stdout)
}

pub fn list_emulator_gpu_adapters() -> Value {
    match current_vulkan_adapters() {
        Ok(adapters) => json!({"adapters":adapters}),
        Err(error) => json!({"adapters":[],"error":error}),
    }
}

fn validated_adapter_choice(
    settings: &Value,
    adapters: &[Value],
) -> Result<Option<String>, String> {
    if settings["gpuMode"] != "host" {
        return Ok(None);
    }
    let requested = settings["gpuAdapter"].as_str().unwrap_or("auto");
    if requested == "auto" {
        return Ok(None);
    }
    let matches: Vec<_> = adapters
        .iter()
        .filter_map(|adapter| adapter["name"].as_str())
        .filter(|name| name.eq_ignore_ascii_case(requested))
        .collect();
    if matches.len() != 1 {
        return Err("The selected Vulkan adapter is no longer available. Choose an available adapter or Automatic in Settings.".into());
    }
    Ok(Some(matches[0].to_string()))
}

pub fn selected_sdk_root() -> Option<PathBuf> {
    preferred_root().lock().unwrap().clone().filter(|root| !root.is_empty()).map(PathBuf::from)
}

fn sdk_tool(relative: &[&str]) -> Option<PathBuf> {
    if let Some(root) = preferred_root()
        .lock()
        .unwrap()
        .clone()
        .filter(|path| !path.is_empty())
    {
        let path = relative
            .iter()
            .fold(PathBuf::from(root), |path, part| path.join(part));
        return path.is_file().then_some(path);
    }
    for root in all_sdk_paths() {
        let mut p = root.clone();
        for part in relative {
            p = p.join(part);
        }
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn emulator_path() -> Option<PathBuf> {
    sdk_tool(&["emulator", "emulator.exe"])
}

fn emulator_graphics_settings_for_launcher(
    launcher: Option<&Path>,
    open: bool,
    open_settings: impl FnOnce() -> bool,
) -> Value {
    let renderer = launcher.and_then(Path::parent).map(|directory| {
        directory.join("qemu").join("windows-x86_64").join("qemu-system-x86_64-headless.exe")
    });
    let Some(renderer) = renderer.filter(|path| path.is_absolute() && path.is_file()) else {
        return json!({"opened":false,"error":"The headless emulator renderer was not found in the selected Android SDK. Install Android Emulator from Toolchain first."});
    };
    let opened = open && open_settings();
    let mut result = json!({"rendererPath":renderer.to_string_lossy(),"opened":opened});
    if open && !opened {
        result["error"] = json!("Windows graphics settings could not be opened. Open Settings > System > Display > Graphics and add the emulator path shown here.");
    }
    result
}

pub fn emulator_graphics_settings(open: bool) -> Value {
    let launcher = emulator_path();
    emulator_graphics_settings_for_launcher(launcher.as_deref(), open, || {
        use windows::core::HSTRING;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let result = unsafe {
            ShellExecuteW(None, &HSTRING::from("open"),
                &HSTRING::from("ms-settings:display-advancedgraphics"), None, None, SW_SHOWNORMAL)
        };
        result.0 as isize > 32
    })
}

fn avdmanager_path() -> Option<PathBuf> {
    sdk_tool(&["cmdline-tools", "latest", "bin", "avdmanager.bat"])
        .or_else(|| sdk_tool(&["tools", "bin", "avdmanager.bat"]))
}

pub fn sdkmanager_path_public() -> Option<PathBuf> {
    sdkmanager_path()
}

fn sdkmanager_path() -> Option<PathBuf> {
    sdk_tool(&["cmdline-tools", "latest", "bin", "sdkmanager.bat"])
        .or_else(|| sdk_tool(&["tools", "bin", "sdkmanager.bat"]))
}


fn tool_status(id: &str, name: &str, path: Option<PathBuf>, version: Option<String>) -> Value {
    json!({
        "id": id,
        "name": name,
        "installed": path.is_some(),
        "version": version,
        "path": path.map(|p| p.to_string_lossy().to_string()),
    })
}

fn newest_dir(dir: &Path, keep: impl Fn(&str) -> bool) -> Option<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| keep(n))
        .collect();
    names.sort();
    names.pop()
}

pub fn detect_toolchain() -> Value {
    let root = all_sdk_paths().into_iter().find(|p| p.is_dir());
    let sdk_version = root.as_ref().and_then(|r| {
        newest_dir(&r.join("build-tools"), |n| {
            n.split('.').count() == 3 && n.chars().all(|c| c.is_ascii_digit() || c == '.')
        })
        .map(|v| format!("Build Tools {v}"))
        .or_else(|| {
            newest_dir(&r.join("platforms"), |n| n.starts_with("android-"))
                .map(|v| v.replace("android-", "API "))
        })
    });
    let sdk = tool_status("android-sdk", "Android SDK", root.clone(), sdk_version);

    let java_home = std::env::var("JAVA_HOME").ok().filter(|v| Path::new(v).is_dir());
    let jdk_version = java_home
        .as_ref()
        .map(PathBuf::from)
        .map(|h| h.join("bin").join("java.exe"))
        .filter(|p| p.is_file())
        .and_then(|p| output_of(&p, &["-version"], 8000))
        .and_then(|t| first_version(&t));
    let jdk = match java_home.as_ref().map(PathBuf::from).or_else(crate::toolinstall::installed_jdk_home) {
        Some(home) => {
            let version = jdk_version.or_else(|| {
                output_of(&home.join("bin").join("java.exe"), &["-version"], 8000)
                    .and_then(|t| first_version(&t))
            });
            tool_status("jdk", "Java JDK", Some(home), version)
        }
        None => {
            let probe = crate::toolchain::detect_one("java");
            json!({
                "id": "jdk",
                "name": "Java JDK",
                "installed": probe["installed"].as_bool().unwrap_or(false),
                "version": probe["version"].clone(),
                "path": probe["path"].clone(),
            })
        }
    };

    let gradle = {
        let path = crate::toolinstall::installed_gradle_bin()
            .or_else(|| crate::toolchain::resolve_on_path("gradle"));
        let version = path
            .as_ref()
            .and_then(|p| output_of(p, &["--version"], 15_000))
            .and_then(|t| first_version(&t));
        tool_status("gradle", "Gradle", path, version)
    };

    let adb_path = crate::procs::find_adb();
    let adb_version = adb_path
        .as_ref()
        .and_then(|p| output_of(p, &["version"], 8000))
        .and_then(|t| first_version(&t));
    let adb = tool_status("adb", "Android Debug Bridge", adb_path, adb_version);

    let emu = emulator_path();
    let emu_version = emu.as_ref().and_then(|p| output_of(p, &["-version"], 8000)).and_then(|t| first_version(&t));
    let emulator = tool_status("emulator", "Android Emulator", emu, emu_version);

    let ready = sdk["installed"] == json!(true)
        && jdk["installed"] == json!(true)
        && adb["installed"] == json!(true);

    json!({ "sdk": sdk, "jdk": jdk, "gradle": gradle, "adb": adb, "emulator": emulator, "ready": ready })
}

fn first_version(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_digit() {
            let start = i;
            let mut j = i;
            let mut dots = 0;
            while j < chars.len() && (chars[j].is_ascii_digit() || chars[j] == '.') {
                if chars[j] == '.' {
                    dots += 1;
                }
                j += 1;
            }
            if dots >= 1 {
                return Some(chars[start..j].iter().collect::<String>().trim_end_matches('.').into());
            }
            i = j;
        } else {
            i += 1;
        }
    }
    None
}


fn valid_avd_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('-')
        && name != "."
        && name != ".."
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn avds_from_output(stdout: &str) -> Vec<Value> {
    stdout
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty() && valid_avd_name(name))
        .map(|name| json!({"name":name,"device":name,"path":"","target":"","apiLevel":""}))
        .collect()
}
fn checked_avds(emu: &Path) -> Result<Vec<Value>, String> {
    let (stdout, stderr, status) = command_output_parts(emu, &["-list-avds"], 15_000, None)?;
    if !status.success() {
        return Err(format!(
            "Emulator discovery exited with {status}: {}",
            stderr.trim().chars().take(500).collect::<String>()
        ));
    }
    Ok(avds_from_output(&stdout))
}
pub fn list_avds() -> Value {
    let result = emulator_path()
        .ok_or_else(|| "The Android emulator is not installed in the selected SDK.".to_string())
        .and_then(|emu| checked_avds(&emu));
    match result {
        Ok(avds) => json!(avds),
        Err(error) => json!({"error":error}),
    }
}
fn valid_image_id(image: &str) -> bool {
    let parts: Vec<_> = image.split(';').collect();
    parts.len() == 4
        && parts[0] == "system-images"
        && parts[1].starts_with("android-")
        && parts[1].len() > 8
        && parts.iter().all(|part| {
            !part.is_empty()
                && part.len() <= 128
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
        })
}
fn create_avd_with(
    name: &str,
    image: &str,
    device: &str,
    mut list: impl FnMut() -> Result<Vec<Value>, String>,
    run: impl FnOnce(&[&str]) -> Result<String, String>,
) -> Value {
    let failure = |error: String| json!({"success":false,"error":error});
    if !valid_avd_name(name) {
        return failure("That is not a usable name.".into());
    }
    if !valid_image_id(image) {
        return failure("That is not a system image.".into());
    }
    if device.len() > 128
        || device.starts_with('-')
        || !device
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ' '))
    {
        return failure("That is not a usable device profile.".into());
    }
    let existing = match list() {
        Ok(list) => list,
        Err(error) => return failure(error),
    };
    if existing.iter().any(|entry| {
        entry["name"]
            .as_str()
            .is_some_and(|existing| existing.eq_ignore_ascii_case(name))
    }) {
        return failure(
            "An emulator with that name already exists. Choose a different name.".into(),
        );
    }
    let mut args = vec!["create", "avd", "-n", name, "-k", image];
    if !device.is_empty() {
        args.extend(["--device", device]);
    }
    if let Err(error) = run(&args) {
        return failure(error);
    }
    match list() {
        Ok(avds) if avds.iter().any(|entry| entry["name"] == name) => json!({"success":true}),
        Ok(_) => {
            json!({"success":false,"created":true,"error":"The SDK command finished, but the emulator was not found in the device list. Refresh Devices before trying again."})
        }
        Err(error) => {
            json!({"success":false,"created":true,"error":format!("The SDK command finished, but its emulator could not be verified: {error}. Refresh Devices before trying again.")})
        }
    }
}
fn avd_creation_options(request: &Value) -> (&str, &str, &str) {
    let name = request.get("name").and_then(Value::as_str).unwrap_or("");
    let image = request
        .get("systemImage")
        .and_then(Value::as_str)
        .unwrap_or("");
    let device = request
        .get("deviceProfile")
        .or_else(|| request.get("device"))
        .and_then(Value::as_str)
        .unwrap_or("");
    (name, image, device)
}

pub fn create_avd_request(request: &Value) -> Value {
    let (name, image, device) = avd_creation_options(request);
    create_avd(name, image, device)
}

pub fn create_avd(name: &str, image: &str, device: &str) -> Value {
    let _maintenance=match avd_maintenance_guard(){Ok(guard)=>guard,Err(error)=>return json!({"success":false,"error":error})};
    let Some(avdmanager) = avdmanager_path() else {
        return json!({"success":false,"error":"The SDK command-line tools are not installed."});
    };
    let Some(emu) = emulator_path() else {
        return json!({"success":false,"error":"The Android emulator is not installed in the selected SDK."});
    };
    create_avd_with(
        name,
        image,
        device,
        || checked_avds(&emu),
        |args| {
            let (stdout, stderr, status) =
                command_output_parts(&avdmanager, args, 120_000, Some(b"no\n"))?;
            let text = format!("{stdout}\n{stderr}");
            if status.success() {
                Ok(text)
            } else {
                Err(format!(
                    "avdmanager exited with {status}: {}",
                    text.trim().chars().take(500).collect::<String>()
                ))
            }
        },
    )
}

pub fn delete_avd(name: &str) -> Value {
    let _maintenance=match avd_maintenance_guard(){Ok(guard)=>guard,Err(error)=>return json!({"success":false,"error":error})};
    if !valid_avd_name(name) {
        return json!({ "success": false, "error": "That is not a usable name." });
    }
    let Some(avdmanager) = avdmanager_path() else {
        return json!({ "success": false, "error": "The SDK command-line tools are not installed." });
    };
    match output_of(&avdmanager, &["delete", "avd", "-n", name], 60_000) {
        Some(t) if t.to_lowercase().contains("error") => {
            json!({ "success": false, "error": t.trim().chars().take(300).collect::<String>() })
        }
        Some(_) => json!({ "success": true }),
        None => json!({ "success": false, "error": "avdmanager did not answer." }),
    }
}

fn emulator_running() -> bool {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let tasklist = Path::new(&root).join("System32").join("tasklist.exe");
    output_of(&tasklist, &["/FO", "CSV", "/NH"], 10_000)
        .map(|t| {
            let lower = t.to_lowercase();
            lower.contains("qemu-system") || lower.contains("emulator.exe")
        })
        .unwrap_or(false)
}

fn emulator_transition() -> &'static Mutex<()> {
    static TRANSITION: Mutex<()> = Mutex::new(());
    &TRANSITION
}

const EXPECTED_PROJECT_EXIT: u8 = 1;
const EXPECTED_DEVICE_STOP: u8 = 2;
#[derive(Clone)]
struct TrackedEmulator {
    name: String,
    launch_id: String,
    tree: std::sync::Arc<crate::lifetime::ProcessTree>,
    expected: std::sync::Arc<std::sync::atomic::AtomicU8>,
}
fn expected_exit() -> &'static Mutex<Option<TrackedEmulator>> {
    static E: OnceLock<Mutex<Option<TrackedEmulator>>> = OnceLock::new();
    E.get_or_init(|| Mutex::new(None))
}
#[derive(Default)]
struct EmulatorLaunches {
    entries: std::collections::VecDeque<(String, String, bool)>,
}
impl EmulatorLaunches {
    fn begin(&mut self, name: &str, launch_id: &str) {
        self.entries.push_back((name.into(), launch_id.into(), false));
        while self.entries.len() > 128 { self.entries.pop_front(); }
    }
    fn finish(&mut self, name: &str, launch_id: &str) {
        if let Some(entry) = self.entries.iter_mut().find(|(n, id, _)| n == name && id == launch_id) {
            entry.2 = true;
        }
    }
    fn status(&self, name: &str, launch_id: &str) -> &'static str {
        match self.entries.iter().find(|(n, id, _)| n == name && id == launch_id) {
            Some((_, _, true)) => "exited",
            Some(_) => "running",
            None => "unknown",
        }
    }
}
fn emulator_launches() -> &'static Mutex<EmulatorLaunches> {
    static LAUNCHES: OnceLock<Mutex<EmulatorLaunches>> = OnceLock::new();
    LAUNCHES.get_or_init(|| Mutex::new(EmulatorLaunches::default()))
}
fn valid_emulator_launch_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}
fn new_emulator_launch_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "The emulator launch identity could not be created.".to_string())?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}
pub fn emulator_launch_status(request: &Value) -> Value {
    let name = request["avdName"].as_str().unwrap_or("");
    let launch_id = request["launchId"].as_str().unwrap_or("");
    if !valid_avd_name(name) || !valid_emulator_launch_id(launch_id) {
        return json!({"avdName":name,"launchId":launch_id,"state":"unknown"});
    }
    let tracked = expected_exit().lock().unwrap().as_ref()
        .filter(|run| run.name == name && run.launch_id == launch_id).cloned();
    if tracked.is_some_and(|run| run.tree.wait_empty(std::time::Duration::ZERO)) {
        emulator_launches().lock().unwrap().finish(name, launch_id);
    }
    let state = emulator_launches().lock().unwrap().status(name, launch_id);
    json!({"avdName":name,"launchId":launch_id,"state":state})
}

pub fn expect_emulator_exit() {
    if let Some(emulator) = expected_exit().lock().unwrap().as_ref() {
        emulator.expected.fetch_or(EXPECTED_PROJECT_EXIT, std::sync::atomic::Ordering::SeqCst);
    }
}
type LaunchTail = std::sync::Arc<Mutex<std::collections::VecDeque<u8>>>;

fn launch_diagnostics() -> &'static Mutex<Option<(String, LaunchTail)>> {
    static LOG: OnceLock<Mutex<Option<(String, LaunchTail)>>> = OnceLock::new();
    LOG.get_or_init(|| Mutex::new(None))
}

fn append_launch_output(tail: &LaunchTail, bytes: &[u8]) {
    let mut buffer = tail.lock().unwrap();
    for byte in bytes {
        buffer.push_back(*byte);
    }
    while buffer.len() > 16 * 1024 {
        buffer.pop_front();
    }
}

fn launch_output_detail(tail: &LaunchTail) -> String {
    let bytes: Vec<u8> = tail.lock().unwrap().iter().copied().collect();
    let text = String::from_utf8_lossy(&bytes);
    text.lines()
        .filter(|line| {
            let lower = line.to_ascii_lowercase();
            !["token", "authorization", "secret", "jwt", "jwks"]
                .iter()
                .any(|word| lower.contains(word))
        })
        .rev()
        .take(12)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|line| {
            line.chars()
                .filter(|c| !c.is_control() || *c == '\t')
                .take(300)
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn emulator_launch_diagnostics(name: &str) -> Value {
    let log = launch_diagnostics().lock().unwrap();
    let detail = log
        .as_ref()
        .filter(|(avd, _)| avd == name)
        .map(|(_, tail)| launch_output_detail(tail))
        .unwrap_or_default();
    json!({"avdName": name, "detail": detail})
}

fn read_launch_output(mut pipe: impl std::io::Read + Send + 'static, tail: LaunchTail) {
    std::thread::spawn(move || {
        let mut bytes = [0u8; 4096];
        loop {
            match pipe.read(&mut bytes) {
                Ok(0) | Err(_) => break,
                Ok(count) => append_launch_output(&tail, &bytes[..count]),
            }
        }
    });
}

fn avd_setting<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    text.lines().rev().find_map(|line| {
        let (name, value) = line.split_once('=')?;
        (name.trim() == key).then_some(value.trim())
    })
}

fn minimum_phone_memory(config: &str, image_properties: &str) -> Option<u32> {
    let api = avd_setting(image_properties, "AndroidVersion.ApiLevel")?
        .split('.')
        .next()?
        .parse::<u32>()
        .ok()?;
    if api < 37 {
        return None;
    }
    let ram = avd_setting(config, "hw.ramSize")?.parse::<u32>().ok()?;
    if ram >= 4096 {
        return None;
    }
    let profile = avd_setting(config, "hw.device.name")
        .unwrap_or("")
        .to_ascii_lowercase()
        .replace(' ', "_");
    let tag = avd_setting(config, "tag.id").unwrap_or("");
    let phone = matches!(
        profile.as_str(),
        "galaxy_nexus"
            | "nexus_one"
            | "nexus_s"
            | "nexus_4"
            | "nexus_5"
            | "nexus_5x"
            | "nexus_6"
            | "nexus_6p"
            | "pixel"
            | "pixel_xl"
            | "pixel_2"
            | "pixel_2_xl"
            | "pixel_3"
            | "pixel_3_xl"
            | "pixel_3a"
            | "pixel_3a_xl"
            | "pixel_4"
            | "pixel_4_xl"
            | "pixel_4a"
            | "pixel_5"
            | "pixel_6"
            | "pixel_6_pro"
            | "pixel_6a"
            | "pixel_7"
            | "pixel_7_pro"
            | "pixel_8"
            | "pixel_8_pro"
            | "pixel_8a"
            | "pixel_9"
            | "pixel_9_pro"
            | "pixel_9_pro_xl"
            | "pixel_9a"
            | "small_phone"
            | "medium_phone"
    );
    (phone && matches!(tag, "default" | "google_apis" | "google_apis_playstore")).then_some(4096)
}

fn emulator_memory_floor(name: &str, emulator: &Path, settings: Option<&Value>) -> Option<u32> {
    let mut config = std::fs::read_to_string(avd_dir(name)?.join("config.ini")).ok()?;
    if let Some(ram) = settings.and_then(|settings| settings["ramMb"].as_u64()) {
        config.push_str(&format!(
            "
hw.ramSize={ram}
"
        ));
    }
    let image = avd_setting(&config, "image.sysdir.1")?;
    let image_path = Path::new(image);
    let directory = if image_path.is_absolute() {
        image_path.to_path_buf()
    } else {
        emulator.parent()?.parent()?.join(image_path)
    };
    let properties = std::fs::read_to_string(directory.join("source.properties")).ok()?;
    minimum_phone_memory(&config, &properties)
}

fn parsed_emulator_avd_name(output: &str) -> Option<String> {
    let lines: Vec<_> = output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if lines.len() == 2 && lines[1] == "OK" && valid_avd_name(lines[0]) {
        Some(lines[0].to_string())
    } else {
        None
    }
}

pub fn emulator_device_state(adb: &Path, id: &str) -> (Option<String>, bool) {
    if !id
        .strip_prefix("emulator-")
        .is_some_and(|port| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()))
    {
        return (None, false);
    }
    let name = command_output_parts(adb, &["-s", id, "emu", "avd", "name"], 2000, None)
        .ok()
        .and_then(|(stdout, _, status)| {
            status
                .success()
                .then(|| parsed_emulator_avd_name(&stdout))
                .flatten()
        });
    let booted = name.is_some()
        && command_output_parts(
            adb,
            &["-s", id, "shell", "getprop", "sys.boot_completed"],
            2000,
            None,
        )
        .ok()
        .is_some_and(|(stdout, _, status)| status.success() && stdout.trim() == "1");
    (name, booted)
}

pub fn launch_emulator(name: &str, headless: bool, on_crash:impl Fn(String,String,String)+Send+'static) -> Value {
    let Ok(_transition) = emulator_transition().try_lock() else {
        return json!({"success":false,"deferred":true,"error":"An emulator is already starting or stopping. Wait for it to finish."});
    };
    let generation = match crate::lifetime::project_generation() {
        Ok(generation) => generation, Err(error) => return json!({"success":false,"error":error}),
    };
    if !valid_avd_name(name) {
        return json!({ "success": false, "error": "That is not a usable name." });
    }
    let Some(emu) = emulator_path() else {
        return json!({ "success": false, "error": "Android Emulator not found. Install it from the Toolchain tab." });
    };
    if emulator_running() {
        return json!({
            "success": false,
            "error": format!("\"{name}\" cannot start while another emulator is running. Stop it first."),
        });
    }
    let lease = match crate::resource::acquire("android-emulator", &format!("emulator:{name}"), "interactive", None) {
        Ok(lease) => lease, Err(error) => return json!({"success":false,"error":error,"deferred":true}),
    };
    clean_stale_locks(name);

    let mut args: Vec<String> = vec!["-avd".into(), name.into()];
    if headless {
        args.push("-no-window".into());
        args.push("-grpc-use-token".into());
    }
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let saved_settings = match std::fs::read_to_string(settings_file()) {
        Ok(text) => match parse_saved_emulator_settings(&text) {
            Ok(settings) => Some(settings),
            Err(()) => return json!({"success":false,"error":"Saved emulator settings are invalid. Restore a valid settings file before starting."}),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return json!({"success":false,"error":"Saved emulator settings could not be read."}),
    };
    let floor = emulator_memory_floor(name, &emu, saved_settings.as_ref());
    args.extend(emulator_setting_args(saved_settings.as_ref(), floor));
    let selected_adapter = if let Some(settings) = saved_settings.as_ref().filter(|settings| settings["gpuMode"] == "host" && settings["gpuAdapter"] != "auto") {
        match current_vulkan_adapters().and_then(|adapters| validated_adapter_choice(settings, &adapters)) {
            Ok(adapter) => adapter,
            Err(error) => return json!({"success":false,"error":error}),
        }
    } else { None };
    let tail: LaunchTail = Default::default();
    *launch_diagnostics().lock().unwrap() = Some((name.to_string(), tail.clone()));
    if let Err(error) = lease.check_start() { return json!({"success":false,"error":error,"deferred":true}); }
    let mut project = match crate::lifetime::project_spawn_guard(generation) {
        Ok(project) => project, Err(error) => return json!({"success":false,"error":error}),
    };
    let mut command = Command::new(&emu);
    if saved_settings.is_some() { command.env_remove("ANDROID_EMU_VK_SELECT_GPU"); }
    if let Some(adapter) = selected_adapter { command.env("ANDROID_EMU_VK_SELECT_GPU", adapter); }
    if let Some(sdk) = emu.parent().and_then(Path::parent) {
        command.env("ANDROID_HOME", sdk).env("ANDROID_SDK_ROOT", sdk);
    }
    let launch_id = match new_emulator_launch_id() {
        Ok(id) => id,
        Err(error) => return json!({"success":false,"error":error}),
    };
    let spawned = command
        .args(&args)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    match spawned {
        Ok(mut child) => {
            let tree = match project.assign_tree(child.id()) {
                Ok(tree) => std::sync::Arc::new(tree),
                Err(error) => { let _ = child.kill(); let _ = child.wait(); return json!({"success":false,"error":error}); }
            };
            lease.bind_tree(tree.clone(), child.id());
            if let Some(stdout) = child.stdout.take() { read_launch_output(stdout, tail.clone()); }
            if let Some(stderr) = child.stderr.take() { read_launch_output(stderr, tail.clone()); }
            let expected = std::sync::Arc::new(std::sync::atomic::AtomicU8::new(0));
            *expected_exit().lock().unwrap() = Some(TrackedEmulator {
                name: name.to_string(), launch_id: launch_id.clone(), tree: tree.clone(), expected: expected.clone(),
            });
            drop(project);
            let avd=name.to_string();
            emulator_launches().lock().unwrap().begin(name, &launch_id);
            let exited_launch_id = launch_id.clone();
            match crate::managed_process::supervise_with_exit(child, tree, lease,move|code|{
                emulator_launches().lock().unwrap().finish(&avd, &exited_launch_id);
                if expected.load(std::sync::atomic::Ordering::SeqCst) == 0 && code!=Some(0){
                    crate::android_diagnostics::fault("emulator-exit");
                    let detail = launch_output_detail(&tail);
                    on_crash(avd,format!("Android emulator exited unexpectedly (code {code:?}). {detail}"),exited_launch_id);
                }
            }) {
                Ok(()) => json!({ "success": true, "launchId": launch_id }),
                Err(error) => json!({"success":false,"error":error}),
            }
        }
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}

fn avd_roots_with(mut environment: impl FnMut(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(root) = environment("ANDROID_AVD_HOME") {
        roots.push(root);
    }
    for variable in ["ANDROID_EMULATOR_HOME", "ANDROID_USER_HOME"] {
        if let Some(root) = environment(variable) {
            roots.push(root.join("avd"));
        }
    }
    if let Some(root) = environment("USERPROFILE") {
        roots.push(root.join(".android").join("avd"));
    }
    roots.retain(|path| !path.as_os_str().is_empty());
    roots.dedup();
    roots
}

fn avd_dir_in_roots(name: &str, roots: &[PathBuf]) -> Option<PathBuf> {
    if !valid_avd_name(name) {
        return None;
    }
    for root in roots {
        let index_path = root.join(format!("{name}.ini"));
        match std::fs::read_to_string(&index_path) {
            Ok(index) => {
                let path = avd_setting(&index, "path")?;
                return Path::new(path).is_absolute().then(|| PathBuf::from(path));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return None,
        }
    }
    None
}

fn avd_dir(name: &str) -> Option<PathBuf> {
    let roots = avd_roots_with(|variable| {
        std::env::var_os(variable)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
    });
    avd_dir_in_roots(name, &roots)
}

fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_attributes() & 0x400 != 0
}

fn recognizable_avd_config(name: &str, dir: &Path, config: &str) -> bool {
    if !avd_setting(config, "image.sysdir.1").is_some_and(|image| !image.is_empty())
        || !matches!(
            avd_setting(config, "abi.type"),
            Some("x86" | "x86_64" | "arm64-v8a" | "armeabi-v7a")
        )
    {
        return false;
    }
    let identities: Vec<_> = ["AvdId", "avd.id", "avd.name"]
        .iter()
        .filter_map(|key| avd_setting(config, key))
        .filter(|id| !id.is_empty() && *id != "<build>")
        .collect();
    if identities.iter().any(|id| *id != name) {
        return false;
    }
    !identities.is_empty()
        || dir
            .file_name()
            .is_some_and(|file| file == format!("{name}.avd").as_str())
}

fn clean_stale_locks_at(name: &str, dir: &Path) {
    let Ok(metadata) = std::fs::symlink_metadata(dir) else {
        return;
    };
    if !metadata.is_dir() || is_reparse_point(&metadata) {
        return;
    }
    let config_path = dir.join("config.ini");
    let Ok(metadata) = std::fs::symlink_metadata(&config_path) else {
        return;
    };
    if !metadata.is_file() || is_reparse_point(&metadata) {
        return;
    }
    let Ok(config) = std::fs::read_to_string(config_path) else {
        return;
    };
    if !recognizable_avd_config(name, dir, &config) {
        return;
    }
    for lock in ["multiinstance.lock", "hardware-qemu.ini.lock"] {
        let path = dir.join(lock);
        let Ok(metadata) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if is_reparse_point(&metadata) {
            continue;
        }
        if metadata.is_file() {
            let _ = std::fs::remove_file(&path);
        } else if metadata.is_dir() {
            let _ = std::fs::remove_dir(&path);
        }
    }
}

fn clean_stale_locks(name: &str) {
    if let Some(dir) = avd_dir(name) {
        clean_stale_locks_at(name, &dir);
    }
}

fn adb_device_present(output: &str, device_id: &str) -> Result<bool, String> {
    if !output.lines().any(|line| line.trim() == "List of devices attached") {
        return Err("ADB did not return a usable device list while stopping the emulator.".into());
    }
    Ok(output.lines().any(|line| line.split_whitespace().next() == Some(device_id)))
}

fn request_emulator_stop_and_wait(
    expected: Option<&std::sync::atomic::AtomicU8>,
    request: impl FnOnce() -> Result<(), String>,
    mut has_stopped: impl FnMut() -> Result<bool, String>,
    timeout: std::time::Duration,
    poll: std::time::Duration,
) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let previous = expected.map(|expected| expected.fetch_or(EXPECTED_DEVICE_STOP, Ordering::SeqCst));
    if let Err(error) = request() {
        if previous.is_some_and(|value| value & EXPECTED_DEVICE_STOP == 0) {
            if let Some(expected) = expected { expected.fetch_and(!EXPECTED_DEVICE_STOP, Ordering::SeqCst); }
        }
        return Err(error);
    }
    let deadline = std::time::Instant::now() + timeout;
    loop {
        if has_stopped()? { return Ok(()); }
        if std::time::Instant::now() >= deadline {
            return Err("The emulator is still stopping. Wait a moment and retry; it has not been force-stopped.".into());
        }
        std::thread::sleep(poll.min(deadline.saturating_duration_since(std::time::Instant::now())));
    }
}

fn emulator_stop_request(request: &Value) -> Result<(&str, &str), String> {
    let device_id = request.get("deviceId").and_then(Value::as_str).unwrap_or("");
    let name = request.get("expectedAvdName").and_then(Value::as_str).unwrap_or("");
    let serial = crate::android::valid_device_id(device_id)
        && device_id.strip_prefix("emulator-").is_some_and(|port| !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()));
    let owned_without_serial = device_id.is_empty() && request.get("expectedLaunchId")
        .and_then(Value::as_str).is_some_and(valid_emulator_launch_id);
    if valid_avd_name(name) && (serial || owned_without_serial) { Ok((device_id, name)) }
    else { Err("Refresh Devices before stopping this emulator; its expected identity is missing.".into()) }
}

fn stop_owned_emulator(
    expected: &std::sync::atomic::AtomicU8,
    request: impl FnOnce() -> Result<(), String>,
    mut stopped: impl FnMut() -> bool,
    terminate: impl FnOnce(),
    grace: std::time::Duration,
    forced_wait: std::time::Duration,
) -> Result<(), String> {
    use std::time::{Duration, Instant};
    if stopped() { return Ok(()); }
    expected.fetch_or(EXPECTED_DEVICE_STOP, std::sync::atomic::Ordering::SeqCst);
    if request().is_ok() {
        let deadline = Instant::now() + grace;
        loop {
            if stopped() { return Ok(()); }
            if Instant::now() >= deadline { break; }
            std::thread::sleep(Duration::from_millis(50).min(deadline.saturating_duration_since(Instant::now())));
        }
    }
    if stopped() { return Ok(()); }
    terminate();
    let deadline = Instant::now() + forced_wait;
    loop {
        if stopped() { return Ok(()); }
        if Instant::now() >= deadline {
            return Err("Android could not finish stopping. Its process is still running; retry Stop.".into());
        }
        std::thread::sleep(Duration::from_millis(50).min(deadline.saturating_duration_since(Instant::now())));
    }
}

fn verify_emulator_stop_generation(
    expected: Option<&Value>,
    actual: Option<&str>,
    tree_empty: bool,
) -> Result<(), String> {
    let Some(expected) = expected else { return Ok(()); };
    let id = expected.as_str().filter(|id| valid_emulator_launch_id(id))
        .ok_or_else(|| "The emulator launch identity is invalid. Refresh Devices.".to_string())?;
    if actual != Some(id) || tree_empty {
        return Err("This emulator launch has ended or changed. Refresh Devices before stopping it.".into());
    }
    Ok(())
}

fn with_verified_emulator_stop<T>(
    expected_name: &str,
    actual_name: Option<&str>,
    stop: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    match actual_name {
        Some(name) if name == expected_name => stop(),
        Some(_) => Err("This device now belongs to another emulator. Refresh Devices before stopping it.".into()),
        None => Err("The emulator identity could not be verified. Refresh Devices and try again.".into()),
    }
}

pub fn kill_emulator(request: &Value) -> Value {
    let (device_id, expected_name) = match emulator_stop_request(request) {
        Ok(target) => target,
        Err(error) => return json!({"success":false,"error":error}),
    };
    let Ok(_transition) = emulator_transition().try_lock() else {
        return json!({"success":false,"error":"An emulator is already starting or stopping. Wait for it to finish."});
    };
    if let Some(expected_id) = request.get("expectedLaunchId") {
        let owned = expected_exit().lock().unwrap().as_ref()
            .filter(|run| run.name == expected_name).cloned();
        if let Err(error) = verify_emulator_stop_generation(
            Some(expected_id), owned.as_ref().map(|run| run.launch_id.as_str()), false,
        ) { return json!({"success":false,"error":error}); }
        let owned = owned.expect("verified managed emulator");
        let result = stop_owned_emulator(
            &owned.expected,
            || {
                let adb = crate::procs::find_adb().ok_or("ADB is unavailable")?;
                if device_id.is_empty() { return Err("The emulator is not connected to ADB".into()); }
                let actual = command_output_parts(&adb, &["-s", device_id, "emu", "avd", "name"], 2000, None)
                    .ok().and_then(|(stdout, _, status)| status.success().then(|| parsed_emulator_avd_name(&stdout)).flatten());
                with_verified_emulator_stop(expected_name, actual.as_deref(), || {
                    checked_output_of(&adb, &["-s", device_id, "emu", "kill"], 5000).map(|_| ())
                })
            },
            || owned.tree.wait_empty(std::time::Duration::ZERO),
            || owned.tree.terminate(),
            std::time::Duration::from_secs(15),
            std::time::Duration::from_secs(5),
        );
        return match result {
            Ok(()) => {
                emulator_launches().lock().unwrap().finish(&owned.name, &owned.launch_id);
                crate::stream::stop();
                json!({"success":true})
            },
            Err(error) => json!({"success":false,"error":error}),
        };
    }
    let Some(adb) = crate::procs::find_adb() else {
        return json!({ "success": false, "error": "adb not found." });
    };
    let name = command_output_parts(&adb, &["-s", device_id, "emu", "avd", "name"], 2000, None)
        .ok().and_then(|(stdout, _, status)| status.success().then(|| parsed_emulator_avd_name(&stdout)).flatten());
    let owned = expected_exit().lock().unwrap().as_ref()
        .filter(|emulator| name.as_deref() == Some(emulator.name.as_str())).cloned();
    if let Err(error) = verify_emulator_stop_generation(
        request.get("expectedLaunchId"), owned.as_ref().map(|run| run.launch_id.as_str()),
        owned.as_ref().is_none_or(|run| run.tree.wait_empty(std::time::Duration::ZERO)),
    ) { return json!({"success":false,"error":error}); }
    let result = with_verified_emulator_stop(expected_name, name.as_deref(), || request_emulator_stop_and_wait(
        owned.as_ref().map(|emulator| emulator.expected.as_ref()),
        || {
            checked_output_of(&adb, &["-s", device_id, "emu", "kill"], 20_000)?;
            crate::stream::stop();
            Ok(())
        },
        || {
            let devices = checked_output_of(&adb, &["devices"], 2000)?;
            let absent = !adb_device_present(&devices, device_id)?;
            let retired = owned.as_ref().is_none_or(|emulator| emulator.tree.wait_empty(std::time::Duration::ZERO));
            Ok(absent && retired)
        },
        std::time::Duration::from_secs(15),
        std::time::Duration::from_millis(250),
    ));
    match result {
        Ok(()) => json!({"success":true}),
        Err(error) => json!({"success":false,"error":error}),
    }
}

fn settings_file() -> PathBuf {
    crate::core::user_data_path().join("emulator-settings.json")
}

fn default_settings() -> Value {
    json!({ "ramMb": 2048, "cpuCores": 2, "gpuMode": "auto", "gpuAdapter": "auto", "profile": "custom" })
}

fn emulator_setting_args(settings: Option<&Value>, memory_floor: Option<u32>) -> Vec<String> {
    let mut args = Vec::new();
    let memory = settings
        .and_then(|value| value["ramMb"].as_u64())
        .map(|ram| ram as u32);
    if let Some(memory) = memory.into_iter().chain(memory_floor).max() {
        args.extend(["-memory".to_string(), memory.to_string()]);
    }
    if let Some(settings) = settings {
        args.extend([
            "-cores".to_string(),
            settings["cpuCores"].to_string(),
            "-gpu".to_string(),
            settings["gpuMode"].as_str().unwrap_or("auto").to_string(),
        ]);
    }
    args
}

pub fn get_emulator_settings() -> Value {
    get_emulator_settings_at(&settings_file())
}

fn get_emulator_settings_at(path: &Path) -> Value {
    match std::fs::read_to_string(path) {
        Ok(text) => match parse_saved_emulator_settings(&text) {
            Ok(settings) => settings,
            Err(()) => json!({"error":"Saved emulator settings are invalid. Restore a valid settings file, then retry."}),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => default_settings(),
        Err(_) => json!({"error":"Saved emulator settings could not be read. Check file access, then retry."}),
    }
}

fn parse_saved_emulator_settings(text: &str) -> Result<Value, ()> {
    match serde_json::from_str::<Value>(text) {
        Ok(settings) if settings.is_object() => Ok(normalize_settings(&settings)),
        _ => Err(()),
    }
}

pub fn save_emulator_settings(settings: &Value) -> Value {
    save_emulator_settings_at(&settings_file(), settings)
}
pub(crate) fn avd_maintenance_guard()->Result<std::sync::MutexGuard<'static,()>,String>{
    emulator_transition().try_lock().map_err(|_|"An AVD operation or emulator transition is in progress; wait for it to finish".into())
}
pub(crate) fn automation_avd_roots()->Vec<PathBuf>{avd_roots_with(|key|std::env::var_os(key).filter(|v|!v.is_empty()).map(PathBuf::from))}

pub(crate) fn emulator_preference_hardware() -> Value {
    json!({"totalRamMb":total_ram_mb(),"cpuCores":std::thread::available_parallelism().map(|n|n.get()).unwrap_or(0)})
}

pub(crate) fn normalize_settings(settings: &Value) -> Value {
    let ram = settings
        .get("ramMb")
        .and_then(Value::as_i64)
        .unwrap_or(2048)
        .clamp(512, 65536);
    let cores = settings
        .get("cpuCores")
        .and_then(Value::as_i64)
        .unwrap_or(2)
        .clamp(1, 64);
    let gpu = match settings
        .get("gpuMode")
        .and_then(Value::as_str)
        .unwrap_or("auto")
    {
        mode @ ("auto"
        | "host"
        | "software"
        | "lavapipe"
        | "swiftshader"
        | "swangle"
        | "swiftshader_indirect"
        | "angle_indirect"
        | "off") => mode,
        _ => "auto",
    };
    let profile = settings
        .get("profile")
        .and_then(Value::as_str)
        .filter(|profile| {
            !profile.is_empty()
                && profile.len() <= 64
                && profile
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
        .unwrap_or("custom");
    let adapter = settings
        .get("gpuAdapter")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| valid_adapter_name(name))
        .unwrap_or("auto");
    json!({"ramMb":ram,"cpuCores":cores,"gpuMode":gpu,"gpuAdapter":adapter,"profile":profile})
}

fn save_emulator_settings_at(path: &Path, settings: &Value) -> Value {
    let body = normalize_settings(settings);
    let Ok(text) = serde_json::to_string_pretty(&body) else {
        return json!({"ok":false,"error":"Emulator settings could not be encoded."});
    };
    match std::fs::write(path, text) {
        Ok(()) => json!({"ok":true,"settings":body}),
        Err(error) => {
            json!({"ok":false,"error":format!("Emulator settings could not be saved: {error}")})
        }
    }
}

pub fn apply_emulator_settings(avd: &str, settings: &Value) -> Value {
    let _maintenance=match avd_maintenance_guard(){Ok(guard)=>guard,Err(error)=>return json!({"success":false,"error":error})};
    if !valid_avd_name(avd) {
        return json!({ "success": false, "error": "That is not a usable name." });
    }
    let Some(dir) = avd_dir(avd) else {
        return json!({ "success": false, "error": "No AVD folder for this user." });
    };
    let config = dir.join("config.ini");
    if !config.is_file() {
        return json!({ "success": false, "error": format!("AVD config not found: {avd}") });
    }
    let Ok(text) = std::fs::read_to_string(&config) else {
        return json!({ "success": false, "error": "The AVD config could not be read." });
    };
    let ram = settings.get("ramMb").and_then(|v| v.as_i64()).unwrap_or(2048).clamp(512, 65536);
    let cores = settings.get("cpuCores").and_then(|v| v.as_i64()).unwrap_or(2).clamp(1, 64);
    let gpu = settings.get("gpuMode").and_then(|v| v.as_str()).unwrap_or("auto");
    let gpu_enabled = if gpu == "off" { "no" } else { "yes" };

    let mut lines: Vec<String> = text.lines().map(String::from).collect();
    let mut set = |key: &str, value: String| {
        let prefix = format!("{key}=");
        match lines.iter_mut().find(|l| l.trim_start().starts_with(&prefix)) {
            Some(existing) => *existing = format!("{key}={value}"),
            None => lines.push(format!("{key}={value}")),
        }
    };
    set("hw.ramSize", ram.to_string());
    set("hw.cpu.ncore", cores.to_string());
    set("hw.gpu.enabled", gpu_enabled.to_string());
    set("hw.gpu.mode", gpu.to_string());

    match std::fs::write(&config, lines.join("\n")) {
        Ok(()) => json!({ "success": true }),
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}


pub fn list_system_images() -> Value {
    let Some(sdkmanager) = sdkmanager_path() else {
        return json!({ "error": "Android SDK Command-line Tools were not found. Install them in the Toolchain tab, then retry." });
    };
    let installed = checked_output_of(&sdkmanager, &["--list_installed"], 60_000);
    let available = checked_output_of(&sdkmanager, &["--list"], 20_000);
    system_images_result(installed, available)
}

fn system_images_result(installed: Result<String, String>, available: Result<String, String>) -> Value {
    match (installed, available) {
        (Ok(installed), Ok(available)) => json!(merge_system_image_catalogues(&installed, &available)),
        (Ok(installed), Err(error)) => {
            eprintln!("[androidsdk] System image repository unavailable: {error}");
            let images = merge_system_image_catalogues(&installed, "");
            if images.is_empty() { json!({ "error": error }) } else { json!(images) }
        }
        (Err(error), Ok(available)) => {
            eprintln!("[androidsdk] Installed image query failed: {error}");
            json!(merge_system_image_catalogues(&available, &available))
        }
        (Err(installed), Err(available)) => json!({ "error": format!("System images could not be loaded: {installed}; {available}") }),
    }
}

fn parse_system_images(text: &str, installed: bool) -> Vec<Value> {
    let mut in_section = installed;
    let mut out: Vec<Value> = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.eq_ignore_ascii_case("installed packages:") {
            in_section = installed;
            continue;
        }
        if line.eq_ignore_ascii_case("available packages:") {
            in_section = !installed;
            continue;
        }
        if line.ends_with(':') && !line.contains('|') {
            in_section = false;
            continue;
        }
        if !in_section {
            continue;
        }
        let id = line.split('|').next().unwrap_or("").trim();
        let parts: Vec<&str> = id.split(';').collect();
        if parts.len() != 4 || parts[0] != "system-images" || parts.iter().any(|p| p.is_empty() || p.contains(char::is_whitespace)) {
            continue;
        }
        let Some(api_level) = parts[1].strip_prefix("android-").filter(|api| !api.is_empty()) else {
            continue;
        };
        out.push(json!({
            "id": id,
            "apiLevel": api_level,
            "tag": parts[2],
            "abi": parts[3],
            "variant": parts[2],
            "arch": parts[3],
            "installed": installed,
        }));
    }
    out
}

fn merge_system_image_catalogues(installed: &str, available: &str) -> Vec<Value> {
    let mut images = std::collections::BTreeMap::new();
    for image in parse_system_images(available, false).into_iter().chain(parse_system_images(installed, true)) {
        images.insert(image["id"].as_str().unwrap().to_string(), image);
    }
    images.into_values().collect()
}

const KNOWN_PROFILES: [(&str, &str); 6] = [
    ("pixel_7", "Pixel 7"),
    ("pixel_6", "Pixel 6"),
    ("pixel_4", "Pixel 4"),
    ("Nexus 5X", "Nexus 5X"),
    ("pixel_tablet", "Pixel Tablet"),
    ("medium_phone", "Medium Phone"),
];

pub fn list_device_profiles() -> Value {
    if let Some(avdmanager) = avdmanager_path() {
        if let Some(text) = output_of(&avdmanager, &["list", "device", "-c"], 20_000) {
            let out: Vec<Value> = text
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.contains(' ') || l.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ' ')))
                .filter(|l| !l.is_empty())
                .map(|name| json!({ "id": name, "name": name, "manufacturer": "", "screenSize": "" }))
                .collect();
            if !out.is_empty() {
                return json!(out);
            }
        }
    }
    json!(KNOWN_PROFILES
        .iter()
        .map(|(id, name)| json!({ "id": id, "name": name, "manufacturer": "Google", "screenSize": "" }))
        .collect::<Vec<_>>())
}

pub fn run_sdkmanager_package(
    sdkmanager: &Path,
    package: &str,
    progress: &dyn Fn(i64, &str),
) -> Result<(), String> {
    use std::io::{BufRead, BufReader, Write};

    let mut cmd = hidden(Command::new(sdkmanager));
    cmd.args([package])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("sdkmanager could not be started: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(b"y\ny\ny\ny\ny\n");
    }

    let errors = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
    let drain = child.stderr.take().map(|stderr| {
        let sink = errors.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let line = line.trim().to_string();
                if line.is_empty() {
                    continue;
                }
                let mut held = sink.lock().unwrap_or_else(|e| e.into_inner());
                held.push(line);
                if held.len() > 20 {
                    held.remove(0);
                }
            }
        })
    });

    let mut last_percent: i64 = 0;
    if let Some(stdout) = child.stdout.take() {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let text = line.trim().to_string();
            if text.is_empty() {
                continue;
            }
            if let Some(percent) = text
                .split('%')
                .next()
                .and_then(|s| s.rsplit(|c: char| !c.is_ascii_digit()).next())
                .and_then(|s| s.parse::<i64>().ok())
                .filter(|p| (0..=100).contains(p))
            {
                last_percent = percent;
            }
            progress(last_percent, &text);
        }
    }

    let ok = child.wait().map(|s| s.success()).unwrap_or(false);
    if let Some(handle) = drain {
        let _ = handle.join();
    }
    if ok {
        return Ok(());
    }
    let held = errors.lock().unwrap_or_else(|e| e.into_inner());
    let tail = held.join(" ");
    Err(if tail.is_empty() {
        format!("sdkmanager could not install {package}.")
    } else {
        tail.chars().take(300).collect()
    })
}

pub fn install_system_image(image: &str, progress: &dyn Fn(i64, &str)) -> Value {
    if image.is_empty() || image.starts_with('-') || image.contains(' ') || !image.contains(';') {
        return json!({ "success": false, "error": "That is not a system image." });
    }
    let Some(sdkmanager) = sdkmanager_path() else {
        return json!({ "success": false, "error": "The SDK command-line tools are not installed." });
    };
    match run_sdkmanager_package(&sdkmanager, image, progress) {
        Ok(()) => json!({ "success": true }),
        Err(error) => json!({ "success": false, "error": error }),
    }
}


pub fn system_hardware() -> Value {
    let ram_mb = total_ram_mb();
    let cores = std::thread::available_parallelism().map(|n| n.get() as i64).unwrap_or(0);
    let (hypervisor, cpu_virtualization, hypervisor_running) = hypervisor_state();
    json!({
        "totalRamMb": ram_mb,
        "cpuCores": cores,
        "cpuModel": cpu_model().unwrap_or_else(|| "Unknown".to_string()),
        "hypervisor": hypervisor,
        "cpuVirtualization": cpu_virtualization,
        "hypervisorRunning": hypervisor_running,
        "recommendedRamMb": (ram_mb / 2).clamp(1024, 8192),
        "recommendedCores": (cores / 2).clamp(1, 8),
        "arch": std::env::consts::ARCH,
    })
}

#[cfg(windows)]
fn cpu_model() -> Option<String> {
    use crate::registry as reg;
    use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
    let key = reg::open(HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")?;
    let name = reg::string_value(key, "ProcessorNameString");
    reg::close(key);
    name.map(|n| n.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|n| !n.is_empty())
}

#[cfg(not(windows))]
fn cpu_model() -> Option<String> {
    None
}

#[cfg(windows)]
fn hypervisor_state() -> (String, bool, bool) {
    let script = "(Get-CimInstance Win32_ComputerSystem).HypervisorPresent; \
        (Get-CimInstance Win32_Processor | Select-Object -First 1).VirtualizationFirmwareEnabled; \
        (Get-CimInstance Win32_OptionalFeature -Filter 'InstallState=1' | Select-Object -ExpandProperty Name) -join ','";
    let out = output_of(
        Path::new("powershell.exe"),
        &["-NoProfile", "-NonInteractive", "-Command", script],
        15_000,
    )
    .unwrap_or_default();
    let mut lines = out.lines().map(str::trim);
    let present = lines.next().unwrap_or("").eq_ignore_ascii_case("true");
    let firmware = lines.next().unwrap_or("").eq_ignore_ascii_case("true");
    let features: std::collections::HashSet<&str> =
        lines.next().unwrap_or("").split(',').map(str::trim).collect();
    let hypervisor = if features.contains("HypervisorPlatform") {
        "WHPX"
    } else if features.contains("Microsoft-Hyper-V") || features.contains("Microsoft-Hyper-V-Hypervisor") {
        "Hyper-V"
    } else {
        "none"
    };
    (hypervisor.to_string(), firmware || present, present)
}

#[cfg(not(windows))]
fn hypervisor_state() -> (String, bool, bool) {
    ("none".to_string(), false, false)
}

#[cfg(windows)]
fn total_ram_mb() -> i64 {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    unsafe {
        if GlobalMemoryStatusEx(&mut status).is_ok() {
            return (status.ullTotalPhys / (1024 * 1024)) as i64;
        }
    }
    0
}

#[cfg(not(windows))]
fn total_ram_mb() -> i64 {
    0
}

pub fn open_windows_features() -> Value {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let exe = Path::new(&root).join("System32").join("OptionalFeatures.exe");
    use std::os::windows::process::CommandExt;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    json!(Command::new(exe).creation_flags(DETACHED_PROCESS).spawn().is_ok())
}

#[cfg(test)]
mod tests {

    #[test]
    fn emulator_launch_witnesses_require_exact_identity_and_retirement() {
        let mut launches = EmulatorLaunches::default();
        launches.begin("Phone", "first");
        assert_eq!(launches.status("Phone", "first"), "running");
        assert_eq!(launches.status("Other", "first"), "unknown");
        assert_eq!(launches.status("Phone", "foreign"), "unknown");
        launches.begin("Phone", "replacement");
        launches.finish("Phone", "first");
        assert_eq!(launches.status("Phone", "first"), "exited");
        assert_eq!(launches.status("Phone", "replacement"), "running");
        launches.finish("Wrong", "replacement");
        assert_eq!(launches.status("Phone", "replacement"), "running");
    }

    #[test]
    fn emulator_launch_witnesses_are_bounded_and_eviction_is_unknown() {
        let mut launches = EmulatorLaunches::default();
        for index in 0..140 {
            launches.begin("Phone", &index.to_string());
            launches.finish("Phone", &index.to_string());
        }
        assert_eq!(launches.entries.len(), 128);
        assert_eq!(launches.status("Phone", "0"), "unknown");
        assert_eq!(launches.status("Phone", "139"), "exited");
    }

    #[test]
    fn emulator_stop_generation_rejects_replacement_and_retired_job() {
        let id = "a".repeat(32);
        let other = "b".repeat(32);
        let expected = json!(id);
        assert!(verify_emulator_stop_generation(Some(&expected), Some(&id), false).is_ok());
        assert!(verify_emulator_stop_generation(Some(&expected), Some(&other), false).is_err());
        assert!(verify_emulator_stop_generation(Some(&expected), Some(&id), true).is_err());
        assert!(verify_emulator_stop_generation(Some(&expected), None, false).is_err());
        assert!(verify_emulator_stop_generation(Some(&json!(null)), Some(&id), false).is_err());
        assert!(verify_emulator_stop_generation(None, None, false).is_ok());
    }
    use super::*;


    #[test]
    fn emulator_stop_rejects_reused_or_unverified_identity_before_any_request() {
        let request = json!({"deviceId":"emulator-5554","expectedAvdName":"Galaxy_Nexus_API_36"});
        let (id, name) = emulator_stop_request(&request).unwrap();
        assert_eq!(id, "emulator-5554");
        let result = with_verified_emulator_stop(name, Some("Galaxy_Nexus_API_36"), || Ok("one stop")).unwrap();
        assert_eq!(result, "one stop");
        let error = with_verified_emulator_stop::<()>(name, Some("Galaxy_Nexus_API_37"), || panic!("Reused serial must not send kill")).unwrap_err();
        assert!(error.contains("another emulator"));
        let error = with_verified_emulator_stop::<()>(name, None, || panic!("Unverified identity must not send kill")).unwrap_err();
        assert!(error.contains("could not be verified"));
        for invalid in [
            json!("emulator-5554"),
            json!({"deviceId":"emulator-5554"}),
            json!({"deviceId":"emulator-5554","expectedAvdName":""}),
            json!({"deviceId":"physical-device","expectedAvdName":"Galaxy_Nexus_API_36"}),
            json!({"deviceId":"emulator-5554","expectedAvdName":"../../foreign"}),
        ] {
            assert!(emulator_stop_request(&invalid).is_err(), "{invalid}");
        }
    }

    #[test]
    fn owned_stop_uses_job_after_adb_failure_or_grace_timeout() {
        use std::{cell::Cell, sync::atomic::{AtomicU8, Ordering}, time::Duration};
        for adb_works in [false, true] {
            let expected = AtomicU8::new(EXPECTED_PROJECT_EXIT);
            let empty = Cell::new(false);
            let forced = Cell::new(0);
            stop_owned_emulator(&expected,
                || if adb_works { Ok(()) } else { Err("ADB offline".into()) },
                || empty.get(), || { forced.set(forced.get()+1); empty.set(true); },
                Duration::ZERO, Duration::ZERO).unwrap();
            assert_eq!(forced.get(), 1);
            assert_eq!(expected.load(Ordering::SeqCst), EXPECTED_PROJECT_EXIT | EXPECTED_DEVICE_STOP);
        }
    }

    #[test]
    fn owned_stop_preserves_graceful_exit_and_does_not_claim_failed_termination() {
        use std::{cell::Cell, sync::atomic::AtomicU8, time::Duration};
        let expected = AtomicU8::new(0);
        let empty = Cell::new(false);
        stop_owned_emulator(&expected, || { empty.set(true); Ok(()) }, || empty.get(),
            || panic!("Graceful exit must not be force-stopped"), Duration::ZERO, Duration::ZERO).unwrap();
        stop_owned_emulator(&expected, || panic!("Retired job is idempotent"), || true,
            || panic!("Retired job must not be killed"), Duration::ZERO, Duration::ZERO).unwrap();
        assert!(stop_owned_emulator(&expected, || Err("offline".into()), || false,
            || {}, Duration::ZERO, Duration::ZERO).unwrap_err().contains("still running"));
    }

    #[test]
    fn owned_stop_requires_launch_identity_without_adb_serial() {
        let id = "c".repeat(32);
        assert!(emulator_stop_request(&json!({"deviceId":"", "expectedAvdName":"Phone", "expectedLaunchId":id})).is_ok());
        assert!(emulator_stop_request(&json!({"expectedAvdName":"Phone", "expectedLaunchId":id})).is_ok());
        for request in [json!({"deviceId":"Phone","expectedAvdName":"Phone","expectedLaunchId":id}),
            json!({"deviceId":"","expectedAvdName":"Phone"}),
            json!({"deviceId":"","expectedAvdName":"Phone","expectedLaunchId":"invalid"})] {
            assert!(emulator_stop_request(&request).is_err());
        }
    }

    #[test]
    fn owned_stop_retires_real_windows_process_tree_without_adb() {
        use std::{process::{Command, Stdio}, os::windows::process::CommandExt, sync::atomic::AtomicU8, time::Duration};
        let mut child = Command::new("cmd.exe").args(["/D", "/C", "ping -n 60 127.0.0.1 >nul"])
            .creation_flags(0x0800_0000).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let tree = crate::lifetime::ProcessTree::assign(child.id()).unwrap();
        assert!(!tree.wait_empty(Duration::ZERO));
        stop_owned_emulator(&AtomicU8::new(0), || Err("No ADB connection".into()),
            || tree.wait_empty(Duration::ZERO), || tree.terminate(), Duration::ZERO, Duration::from_secs(5)).unwrap();
        assert!(tree.wait_empty(Duration::ZERO));
        assert!(child.wait().is_ok());
    }

    #[test]
    fn emulator_stop_rejects_command_failure_and_restores_only_its_expectation() {
        use std::sync::atomic::{AtomicU8, Ordering};
        use std::time::Duration;
        let expected = AtomicU8::new(0);
        let error = request_emulator_stop_and_wait(
            Some(&expected),
            || {
                assert_eq!(expected.load(Ordering::SeqCst), EXPECTED_DEVICE_STOP);
                checked_output_of(Path::new("cmd.exe"), &["/d", "/c", "echo adb-stop-failed 1>&2 & exit /b 7"], 5000).map(|_| ())
            },
            || panic!("Failed request must not wait for or claim completion"),
            Duration::from_secs(1), Duration::from_millis(1),
        ).unwrap_err();
        assert!(error.contains("adb-stop-failed") && error.contains('7'), "{error}");
        assert_eq!(expected.load(Ordering::SeqCst), 0);
        request_emulator_stop_and_wait(
            Some(&expected),
            || { expected.fetch_or(EXPECTED_PROJECT_EXIT, Ordering::SeqCst); Err("request failed".into()) },
            || panic!("No completion after failure"),
            Duration::ZERO, Duration::ZERO,
        ).unwrap_err();
        assert_eq!(expected.load(Ordering::SeqCst), EXPECTED_PROJECT_EXIT);
    }

    #[test]
    fn emulator_stop_waits_for_exact_device_and_asynchronous_tree_retirement() {
        use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
        use std::time::{Duration, Instant};
        let expected = AtomicU8::new(0);
        let retired = AtomicBool::new(false);
        let began = Instant::now();
        let mut polls = 0;
        std::thread::scope(|scope| {
            scope.spawn(|| { std::thread::sleep(Duration::from_millis(60)); retired.store(true, Ordering::SeqCst); });
            request_emulator_stop_and_wait(
                Some(&expected), || Ok(()),
                || {
                    polls += 1;
                    let devices = if polls == 1 { "List of devices attached\nemulator-5554 offline\nemulator-5556 device\n" }
                        else { "List of devices attached\nemulator-5556 device\n" };
                    Ok(!adb_device_present(devices, "emulator-5554")? && retired.load(Ordering::SeqCst))
                },
                Duration::from_secs(2), Duration::from_millis(5),
            ).unwrap();
        });
        assert!(polls > 2 && began.elapsed() >= Duration::from_millis(50));
        assert_eq!(expected.load(Ordering::SeqCst), EXPECTED_DEVICE_STOP);
    }

    #[test]
    fn emulator_stop_timeout_and_unusable_discovery_never_claim_success() {
        use std::sync::atomic::{AtomicU8, Ordering};
        use std::time::Duration;
        let expected = AtomicU8::new(0);
        let error = request_emulator_stop_and_wait(Some(&expected), || Ok(()), || Ok(false), Duration::ZERO, Duration::ZERO).unwrap_err();
        assert!(error.contains("still stopping"));
        assert_eq!(expected.load(Ordering::SeqCst), EXPECTED_DEVICE_STOP);
        let error = request_emulator_stop_and_wait(Some(&expected), || Ok(()),
            || adb_device_present("daemon unavailable", "emulator-5554").map(|present| !present),
            Duration::ZERO, Duration::ZERO).unwrap_err();
        assert!(error.contains("usable device list"));
        assert_eq!(expected.load(Ordering::SeqCst), EXPECTED_DEVICE_STOP);
        request_emulator_stop_and_wait(Some(&expected), || Err("retry unavailable".into()),
            || panic!("failed retry must not poll"), Duration::ZERO, Duration::ZERO).unwrap_err();
        assert_eq!(expected.load(Ordering::SeqCst), EXPECTED_DEVICE_STOP);
        assert_eq!(AtomicU8::new(0).load(Ordering::SeqCst), 0, "a replacement launch has its own expectation");
        assert!(adb_device_present("List of devices attached\nemulator-55540 device\n", "emulator-5554").is_ok_and(|present| !present));
    }

    #[test]
    fn graphics_settings_only_opens_explicitly_for_selected_headless_renderer() {
        let root = std::env::temp_dir().join(format!("spale-graphics-settings-{}", crate::core::new_uuid()));
        let renderer = root.join("emulator").join("qemu").join("windows-x86_64").join("qemu-system-x86_64-headless.exe");
        std::fs::create_dir_all(renderer.parent().unwrap()).unwrap();
        std::fs::write(&renderer, b"fixture").unwrap();
        let launcher = root.join("emulator/emulator.exe");
        let read = emulator_graphics_settings_for_launcher(Some(&launcher), false, || panic!("read must not open Windows"));
        assert_eq!(read["rendererPath"], renderer.to_string_lossy().as_ref());
        assert_eq!(read["opened"], false);
        let opened = emulator_graphics_settings_for_launcher(Some(&launcher), true, || true);
        assert_eq!(opened["opened"], true);
        let refused = emulator_graphics_settings_for_launcher(Some(&launcher), true, || false);
        assert_eq!(refused["rendererPath"], read["rendererPath"]);
        assert!(refused["error"].as_str().unwrap().contains("could not be opened"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn graphics_settings_missing_headless_renderer_never_opens_or_guesses_launcher() {
        let missing = PathBuf::from(r"C:\nonexistent-spale-sdk-fixture\emulator\emulator.exe");
        let result = emulator_graphics_settings_for_launcher(Some(&missing), true, || panic!("missing renderer must not open Windows"));
        assert!(result.get("rendererPath").is_none());
        assert_eq!(result["opened"], false);
        assert!(result["error"].is_string());
    }

    const INSTALLED_IMAGES: &str = "Installed packages:\n\
        Path | Version | Description | Location\n\
        ------- | ------- | ------- | -------\n\
        platform-tools | 35.0.1 | Android SDK Platform-Tools | platform-tools\n\
        system-images;android-34;google_apis;x86_64 | 12 | Google APIs Intel x86_64 | system-images/android-34/google_apis/x86_64\n\
        system-images;android-28;default;x86 | 6 | Intel x86 | system-images/android-28/default/x86\n";

    const AVAILABLE_IMAGES: &str = "Loading remote repository...\n\
        Installed packages:\n\
        system-images;android-99;default;x86 | 1 | Ignore this section | ignored\n\
        Available Packages:\n\
        Path | Version | Description\n\
        ------- | ------- | -------\n\
        system-images;android-34;google_apis;x86_64 | 13 | Google APIs Intel x86_64\n\
        system-images;android-35;google_apis_playstore;arm64-v8a | 9 | Google Play ARM 64 v8a\n\
        system-images;android-35;google_apis_playstore;arm64-v8a | 9 | Duplicate row\n\
        system-images;android-35;google_apis | 1 | Malformed row\n\
        system-images;android-;google_apis;x86_64 | 1 | Missing API\n\
        system-images;android-35;;x86_64 | 1 | Missing tag\n\
        platforms;android-35 | 2 | Android SDK Platform 35\n\
        Available Updates:\n\
        ID | Installed | Available\n\
        system-images;android-98;default;x86 | 1 | 2\n";

    #[test]
    fn emulator_vulkan_adapter_selection_is_vendor_neutral_stable_and_unambiguous() {
        let adapters = crate::android_gpu::selectable_adapters(vec![
            json!({"id":"NVIDIA GeForce RTX 3070 Ti Laptop GPU","name":"NVIDIA GeForce RTX 3070 Ti Laptop GPU","vendorId":0x10de,"deviceType":"discrete"}),
            json!({"id":"AMD Radeon(TM) Graphics","name":"AMD Radeon(TM) Graphics","vendorId":0x1002,"deviceType":"integrated"}),
            json!({"id":"Intel Arc Graphics","name":"Intel Arc Graphics","vendorId":0x8086,"deviceType":"integrated"}),
        ]);
        assert_eq!(adapters.len(), 3);
        assert_eq!(adapters[1]["vendorId"], 0x1002);
        assert_eq!(adapters[1]["deviceType"], "integrated");
        let settings =
            normalize_settings(&json!({"gpuMode":"host","gpuAdapter":"amd radeon(tm) graphics"}));
        assert_eq!(
            validated_adapter_choice(&settings, &adapters).unwrap(),
            Some("AMD Radeon(TM) Graphics".into())
        );
        assert!(validated_adapter_choice(
            &normalize_settings(&json!({"gpuMode":"host","gpuAdapter":"Missing GPU"})),
            &adapters
        )
        .is_err());
        for mode in ["software", "lavapipe", "swiftshader", "swangle", "auto"] {
            let settings = normalize_settings(&json!({"gpuMode":mode,"gpuAdapter":"Missing GPU"}));
            assert_eq!(settings["gpuMode"], mode);
            assert_eq!(validated_adapter_choice(&settings, &[]).unwrap(), None);
        }
        assert!(!valid_adapter_name("bad\0name"));
        assert_eq!(normalize_settings(&json!({"gpuAdapter":"123 Numeric GPU"}))["gpuAdapter"], "123 Numeric GPU");
        assert_eq!(
            normalize_settings(&json!({"gpuAdapter":"  AMD Radeon(TM) Graphics  "}))["gpuAdapter"],
            "AMD Radeon(TM) Graphics"
        );
    }

    #[test]
    fn emulator_avd_roots_honor_user_home_and_registered_custom_path() {
        let root =
            std::env::temp_dir().join(format!("spale-avd-paths-{}", crate::core::new_uuid()));
        let user = root.join("android-user");
        let custom = root.join("relocated").join("Phone.avd");
        std::fs::create_dir_all(user.join("avd")).unwrap();
        std::fs::create_dir_all(&custom).unwrap();
        std::fs::write(
            user.join("avd").join("Phone.ini"),
            format!("path={}\n", custom.display()),
        )
        .unwrap();
        let roots = avd_roots_with(|key| match key {
            "ANDROID_USER_HOME" => Some(user.clone()),
            "USERPROFILE" => Some(root.clone()),
            _ => None,
        });
        assert_eq!(roots[0], user.join("avd"));
        assert_eq!(avd_dir_in_roots("Phone", &roots), Some(custom));
        let explicit = root.join("explicit");
        std::fs::create_dir_all(&explicit).unwrap();
        std::fs::write(explicit.join("Phone.ini"), "path=relative-and-invalid\n").unwrap();
        let roots = avd_roots_with(|key| match key {
            "ANDROID_AVD_HOME" => Some(explicit.clone()),
            "ANDROID_USER_HOME" => Some(user.clone()),
            _ => None,
        });
        assert_eq!(
            avd_dir_in_roots("Phone", &roots),
            None,
            "broken primary registration cannot select another owner"
        );
    }

    #[test]
    fn emulator_lock_cleanup_preserves_unrelated_nonempty_and_foreign_paths() {
        let root =
            std::env::temp_dir().join(format!("spale-avd-locks-{}", crate::core::new_uuid()));
        let dir = root.join("Phone.avd");
        std::fs::create_dir_all(&dir).unwrap();
        let config = "abi.type=x86_64\nimage.sysdir.1=system-images/android-37.0/default/x86_64\navd.name=<build>\n";
        std::fs::write(dir.join("config.ini"), config).unwrap();
        std::fs::write(dir.join("multiinstance.lock"), b"stale").unwrap();
        std::fs::create_dir(dir.join("hardware-qemu.ini.lock")).unwrap();
        std::fs::create_dir(dir.join("important.lock")).unwrap();
        std::fs::write(dir.join("important.lock").join("keep.txt"), b"user file").unwrap();
        clean_stale_locks_at("Phone", &dir);
        assert!(!dir.join("multiinstance.lock").exists());
        assert!(!dir.join("hardware-qemu.ini.lock").exists());
        assert!(dir.join("important.lock").join("keep.txt").is_file());
        std::fs::create_dir(dir.join("hardware-qemu.ini.lock")).unwrap();
        std::fs::write(
            dir.join("hardware-qemu.ini.lock").join("keep.txt"),
            b"owned elsewhere",
        )
        .unwrap();
        clean_stale_locks_at("Phone", &dir);
        assert!(dir
            .join("hardware-qemu.ini.lock")
            .join("keep.txt")
            .is_file());
        std::fs::write(dir.join("multiinstance.lock"), b"keep").unwrap();
        std::fs::write(
            dir.join("config.ini"),
            config.replace("<build>", "AnotherPhone"),
        )
        .unwrap();
        clean_stale_locks_at("Phone", &dir);
        assert!(dir.join("multiinstance.lock").is_file());
        let foreign = root.join("unrelated-folder");
        std::fs::create_dir(&foreign).unwrap();
        std::fs::write(foreign.join("config.ini"), config).unwrap();
        std::fs::write(foreign.join("multiinstance.lock"), b"keep").unwrap();
        clean_stale_locks_at("Phone", &foreign);
        assert!(foreign.join("multiinstance.lock").is_file());
        let linked_avd = root.join("LinkedPhone.avd");
        let target = root.join("retained-lock-target");
        std::fs::create_dir(&linked_avd).unwrap();
        std::fs::create_dir(&target).unwrap();
        std::fs::write(linked_avd.join("config.ini"), config).unwrap();
        std::fs::write(target.join("keep.txt"), b"keep through junction").unwrap();
        let junction = linked_avd.join("hardware-qemu.ini.lock");
        let made = hidden(Command::new("cmd.exe")).args(["/d", "/c", "mklink", "/J"])
            .arg(&junction).arg(&target).stdout(Stdio::null()).stderr(Stdio::null()).status().unwrap();
        assert!(made.success(), "isolated junction fixture must exist");
        clean_stale_locks_at("LinkedPhone", &linked_avd);
        assert!(std::fs::symlink_metadata(&junction).is_ok());
        assert!(target.join("keep.txt").is_file());
    }

    #[test]
    fn emulator_runtime_settings_preserve_explicit_values_and_api37_phone_floor() {
        let config =
            "hw.device.name = Galaxy Nexus\ntag.id = google_apis_playstore\nhw.ramSize = 1024\n";
        let image = "AndroidVersion.ApiLevel=37.0\n";
        assert_eq!(minimum_phone_memory(config, image), Some(4096));
        assert_eq!(
            minimum_phone_memory(config, "AndroidVersion.ApiLevel=36\n"),
            None
        );
        assert_eq!(
            minimum_phone_memory(&config.replace("1024", "8192"), image),
            None
        );
        for profile in [
            "Nexus 10",
            "pixel_tablet",
            "custom_device",
            "wearos_large_round",
        ] {
            assert_eq!(
                minimum_phone_memory(&config.replace("Galaxy Nexus", profile), image),
                None
            );
        }
        assert_eq!(emulator_setting_args(None, None), Vec::<String>::new());
        assert_eq!(emulator_setting_args(None, Some(4096)), ["-memory", "4096"]);
        let low = normalize_settings(&json!({"ramMb":2048,"cpuCores":2,"gpuMode":"auto"}));
        assert_eq!(
            emulator_setting_args(Some(&low), Some(4096)),
            ["-memory", "4096", "-cores", "2", "-gpu", "auto"]
        );
        let explicit = normalize_settings(&json!({"ramMb":8192,"cpuCores":6,"gpuMode":"host"}));
        assert_eq!(
            emulator_setting_args(Some(&explicit), Some(4096)),
            ["-memory", "8192", "-cores", "6", "-gpu", "host"]
        );
    }

    #[test]
    fn emulator_launch_diagnostics_are_bounded_and_redact_auth_lines() {
        let tail: LaunchTail = Default::default();
        append_launch_output(&tail, &vec![b'x'; 20000]);
        append_launch_output(&tail, b"\nAuthorization: fixture-secret\ngRPC token fixture-key\nWHPX initialized\nGuest failed to boot\n");
        assert_eq!(tail.lock().unwrap().len(), 16 * 1024);
        let detail = launch_output_detail(&tail);
        assert!(detail.contains("WHPX initialized"));
        assert!(detail.contains("Guest failed to boot"));
        assert!(!detail.contains("fixture-secret"));
        assert!(!detail.contains("fixture-key"));
        assert!(detail.len() <= 12 * 301);
    }

    #[test]
    fn emulator_adb_identity_requires_exact_name_and_finished_boot() {
        assert_eq!(
            parsed_emulator_avd_name("Galaxy_Nexus_API_37\r\nOK\r\n"),
            Some("Galaxy_Nexus_API_37".into())
        );
        for output in [
            "Galaxy_Nexus_API_37",
            "warning\nGalaxy_Nexus_API_37\nOK",
            "../other\nOK",
            "KO: offline",
        ] {
            assert_eq!(parsed_emulator_avd_name(output), None);
        }
        let root =
            std::env::temp_dir().join(format!("spale-adb-identity-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&root).unwrap();
        let script = root.join("adb fixture.bat");
        std::fs::write(&script, b"@echo off\r\nif \"%~3\"==\"emu\" (\r\necho Galaxy_Nexus_API_37\r\necho OK\r\n) else (\r\necho 1\r\n)\r\n").unwrap();
        assert_eq!(
            emulator_device_state(&script, "emulator-5554"),
            (Some("Galaxy_Nexus_API_37".into()), true)
        );
        std::fs::write(&script, b"@echo off\r\necho KO: offline\r\nexit /b 1\r\n").unwrap();
        assert_eq!(
            emulator_device_state(&script, "emulator-5554"),
            (None, false)
        );
        assert_eq!(
            emulator_device_state(&script, "physical-device"),
            (None, false)
        );
    }

    #[test]
    fn avd_request_forwards_selected_profile_and_legacy_device_to_sdk() {
        for (fields, expected) in [
            (json!({"deviceProfile": "pixel_7"}), "pixel_7"),
            (json!({"device": "Nexus 5X"}), "Nexus 5X"),
            (
                json!({"deviceProfile": "pixel_7", "device": "pixel_4"}),
                "pixel_7",
            ),
            (json!({"deviceProfile": "", "device": "pixel_4"}), ""),
            (json!({}), ""),
        ] {
            let mut request = json!({"name":"Bridge_test", "systemImage":"system-images;android-37.0;google_apis_playstore;x86_64"});
            request
                .as_object_mut()
                .unwrap()
                .extend(fields.as_object().unwrap().clone());
            let (name, image, device) = avd_creation_options(&request);
            let calls = std::cell::Cell::new(0);
            let result = create_avd_with(
                name,
                image,
                device,
                || {
                    calls.set(calls.get() + 1);
                    Ok(if calls.get() == 1 {
                        vec![]
                    } else {
                        vec![json!({"name":"Bridge_test"})]
                    })
                },
                |args| {
                    assert_eq!(
                        &args[..6],
                        &[
                            "create",
                            "avd",
                            "-n",
                            "Bridge_test",
                            "-k",
                            "system-images;android-37.0;google_apis_playstore;x86_64"
                        ]
                    );
                    if expected.is_empty() {
                        assert!(!args.contains(&"--device"));
                    } else {
                        assert_eq!(&args[6..], &["--device", expected]);
                    }
                    Ok(String::new())
                },
            );
            assert_eq!(result["success"], true);
        }
    }

    #[test]
    fn avd_create_requires_successful_command_and_fresh_exact_registration() {
        let calls = std::cell::Cell::new(0);
        let result = create_avd_with(
            "Pixel_test",
            "system-images;android-37.0;google_apis_playstore;x86_64",
            "pixel_7",
            || {
                calls.set(calls.get() + 1);
                Ok(if calls.get() == 1 {
                    vec![]
                } else {
                    vec![json!({"name":"Pixel_test"})]
                })
            },
            |args| {
                assert!(!args.contains(&"--force"));
                assert_eq!(&args[args.len() - 2..], &["--device", "pixel_7"]);
                Ok("A harmless warning mentioning error recovery".into())
            },
        );
        assert_eq!(result["success"], true);
        assert_eq!(calls.get(), 2);
        let calls = std::cell::Cell::new(0);
        let result = create_avd_with(
            "Pixel_test",
            "system-images;android-34;google_apis;x86_64",
            "",
            || {
                calls.set(calls.get() + 1);
                Ok(vec![])
            },
            |_| Err("Java exited with status 7: failed before creation".into()),
        );
        assert_eq!(result["success"], false);
        assert!(result["error"].as_str().unwrap().contains("status 7"));
        assert_eq!(calls.get(), 1);
    }
    #[test]
    fn avd_create_never_overwrites_existing_or_hides_unconfirmed_creation() {
        let image = "system-images;android-34;google_apis;x86_64";
        let existing = create_avd_with(
            "Pixel_test",
            image,
            "",
            || Ok(vec![json!({"name":"pixel_TEST"})]),
            |_| panic!("existing AVD must not be changed"),
        );
        assert_eq!(existing["success"], false);
        assert!(existing["error"]
            .as_str()
            .unwrap()
            .contains("already exists"));
        let unavailable = create_avd_with(
            "Pixel_test",
            image,
            "",
            || Err("SDK discovery failed".into()),
            |_| panic!("cannot mutate without preflight"),
        );
        assert_eq!(unavailable["success"], false);
        let absent = create_avd_with(
            "Pixel_test",
            image,
            "",
            || Ok(vec![]),
            |_| Ok(String::new()),
        );
        assert_eq!(absent["success"], false);
        assert_eq!(absent["created"], true);
        let calls = std::cell::Cell::new(0);
        let lost = create_avd_with(
            "Pixel_test",
            image,
            "",
            || {
                calls.set(calls.get() + 1);
                if calls.get() == 1 {
                    Ok(vec![])
                } else {
                    Err("list failed".into())
                }
            },
            |_| Ok(String::new()),
        );
        assert_eq!(lost["success"], false);
        assert_eq!(lost["created"], true);
        assert!(lost["error"].as_str().unwrap().contains("list failed"));
    }
    #[test]
    fn avd_batch_arguments_reject_shell_syntax_and_path_aliases() {
        let image = "system-images;android-34;google_apis;x86_64";
        for (name, image, device) in [
            ("..", image, "pixel_7"),
            (".", image, "pixel_7"),
            (
                "valid",
                "system-images;android-34;google_apis;x86_64&whoami",
                "pixel_7",
            ),
            ("valid", image, "pixel_7&whoami"),
            ("valid", image, "%PATH%"),
        ] {
            assert_eq!(
                create_avd_with(
                    name,
                    image,
                    device,
                    || panic!("invalid request must not run discovery"),
                    |_| panic!("invalid request must not execute")
                )["success"],
                false
            );
        }
        assert!(valid_image_id(
            "system-images;android-37.0;google_apis_playstore;x86_64"
        ));
    }
    #[test]
    fn avd_prompt_input_reaches_batch_tool_and_stderr_is_not_a_device_name() {
        let root =
            std::env::temp_dir().join(format!("spale-avd-batch-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&root).unwrap();
        let script = root.join("fixture tool.bat");
        std::fs::write(&script,b"@echo off\r\nset /p reply=\r\necho %reply%\r\necho Fake_Emulator 1>&2\r\nexit /b 0\r\n").unwrap();
        let (stdout, stderr, status) =
            command_output_parts(&script, &[], 5000, Some(b"no\n")).unwrap();
        assert!(status.success());
        assert_eq!(stdout.trim(), "no");
        assert!(stderr.contains("Fake_Emulator"));
        assert!(avds_from_output(&stdout)
            .iter()
            .all(|entry| entry["name"] != "Fake_Emulator"));
    }

    #[test]
    fn image_catalogue_merges_installed_and_available_rows_by_id() {
        let images = merge_system_image_catalogues(INSTALLED_IMAGES, AVAILABLE_IMAGES);
        assert_eq!(images.len(), 3);
        let installed = images.iter().find(|image| image["id"] == "system-images;android-34;google_apis;x86_64").unwrap();
        assert_eq!(installed, &json!({
            "id": "system-images;android-34;google_apis;x86_64",
            "apiLevel": "34", "tag": "google_apis", "abi": "x86_64",
            "variant": "google_apis", "arch": "x86_64", "installed": true,
        }));
        let available = images.iter().find(|image| image["id"] == "system-images;android-35;google_apis_playstore;arm64-v8a").unwrap();
        assert_eq!(available, &json!({
            "id": "system-images;android-35;google_apis_playstore;arm64-v8a",
            "apiLevel": "35", "tag": "google_apis_playstore", "abi": "arm64-v8a",
            "variant": "google_apis_playstore", "arch": "arm64-v8a", "installed": false,
        }));
        assert_eq!(images.iter().filter(|image| image["installed"] == true).count(), 2);
    }

    #[test]
    fn image_catalogue_keeps_installed_images_when_remote_output_is_missing() {
        assert_eq!(merge_system_image_catalogues(INSTALLED_IMAGES, ""), parse_system_images(INSTALLED_IMAGES, true).into_iter().rev().collect::<Vec<_>>());
        let remote_only = merge_system_image_catalogues("", AVAILABLE_IMAGES);
        assert_eq!(remote_only.len(), 2);
        assert!(remote_only.iter().all(|image| image["installed"] == false));
    }

    #[test]
    fn image_catalogue_failures_are_visible_unless_usable_images_remain() {
        let images = system_images_result(Ok(INSTALLED_IMAGES.into()), Err("offline".into()));
        assert_eq!(images.as_array().unwrap().len(), 2);
        assert_eq!(system_images_result(Ok(String::new()), Err("offline".into()))["error"], "offline");
        assert!(system_images_result(Err("local".into()), Err("remote".into()))["error"].as_str().unwrap().contains("local; remote"));
        let images = system_images_result(Err("local".into()), Ok(AVAILABLE_IMAGES.into()));
        assert!(images.as_array().unwrap().iter().any(|image| image["id"] == "system-images;android-99;default;x86" && image["installed"] == true));
    }

    #[test]
    fn command_output_drains_large_stdout_and_stderr_before_exit() {
        let output = checked_output_of(
            Path::new("powershell.exe"),
            &["-NoProfile", "-NonInteractive", "-Command", "[Console]::Out.Write('a' * 131072); [Console]::Error.Write('b' * 131072)"],
            15_000,
        ).unwrap();
        assert_eq!(output.bytes().filter(|b| *b == b'a').count(), 131072);
        assert_eq!(output.bytes().filter(|b| *b == b'b').count(), 131072);
    }

    #[test]
    fn command_output_rejects_nonzero_exit_with_diagnostics() {
        let error = checked_output_of(Path::new("cmd.exe"), &["/d", "/c", "echo sdk-failure 1>&2 & exit /b 7"], 5000).unwrap_err();
        assert!(error.contains("sdk-failure"), "{error}");
        assert!(error.contains('7'), "{error}");
    }

    #[test]
    fn legacy_output_preserves_command_diagnostics_on_nonzero_exit() {
        let output = output_of(Path::new("cmd.exe"), &["/d", "/c", "echo avd-error 1>&2 & exit /b 7"], 5000).unwrap();
        assert!(output.contains("avd-error"), "{output}");
    }

    #[test]
    fn command_output_timeout_is_bounded_even_with_a_child_process() {
        let start = std::time::Instant::now();
        let error = checked_output_of(Path::new("cmd.exe"), &["/d", "/c", "ping -n 30 127.0.0.1 >nul"], 200).unwrap_err();
        assert!(error.contains("timed out"), "{error}");
        assert!(start.elapsed() < std::time::Duration::from_secs(5));
    }

    #[test]
    fn an_avd_name_cannot_become_an_option_or_a_path() {
        assert!(valid_avd_name("Pixel_7_API_34"));
        assert!(!valid_avd_name("--help"));
        assert!(!valid_avd_name("../../etc"));
        assert!(!valid_avd_name("name with spaces"));
        assert!(!valid_avd_name(""));
    }

    #[test]
    fn emulator_settings_read_errors_are_not_reported_as_defaults() {
        let root = std::env::temp_dir().join(format!("spale-settings-read-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("emulator-settings.json");
        assert_eq!(get_emulator_settings_at(&path), default_settings());
        for text in ["{broken fixture-private-content", "[]", "null", "42"] {
            std::fs::write(&path, text).unwrap();
            let result = get_emulator_settings_at(&path);
            assert!(result["error"].as_str().unwrap().contains("invalid"));
            assert!(!result.to_string().contains("fixture-private-content"));
            assert!(result.get("ramMb").is_none());
        }
        let unreadable = get_emulator_settings_at(&root);
        assert!(unreadable["error"].as_str().unwrap().contains("could not be read"));
        std::fs::write(&path, r#"{"ramMb":6144,"cpuCores":4,"gpuMode":"software"}"#).unwrap();
        assert_eq!(get_emulator_settings_at(&path)["ramMb"], 6144);
        assert_eq!(get_emulator_settings_at(&path)["gpuMode"], "software");
    }

    #[test]
    fn emulator_settings_are_bounded_before_they_are_written() {
        let directory = std::env::temp_dir().join(format!("spale-emulator-settings-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&directory).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_file(self.0.join("emulator-settings.json"));
                let _ = std::fs::remove_dir(&self.0);
            }
        }
        let _cleanup = Cleanup(directory.clone());
        let path = directory.join("emulator-settings.json");
        let wild = json!({ "ramMb": 99_999_999, "cpuCores": -4, "gpuMode": "rm -rf /", "profile": "a; b" });
        let saved = save_emulator_settings_at(&path, &wild);
        assert_eq!(saved["ok"], json!(true));
        let back = get_emulator_settings_at(&path);
        assert_eq!(back["ramMb"], json!(65536));
        assert_eq!(back["cpuCores"], json!(1));
        assert_eq!(back["gpuMode"], json!("auto"), "an unknown gpu mode falls back");
        assert_eq!(back["profile"], json!("custom"));
        assert_eq!(saved["settings"], back);
        let failed = save_emulator_settings_at(&directory, &wild);
        assert_eq!(failed["ok"], false);
        assert!(failed["error"].as_str().unwrap().contains("could not be saved"));
        assert_eq!(get_emulator_settings_at(&path), back);
    }

    #[test]
    fn a_version_is_found_in_whatever_a_tool_prints() {
        assert_eq!(first_version("Android Debug Bridge version 1.0.41").as_deref(), Some("1.0.41"));
        assert_eq!(first_version("openjdk version \"21.0.2\"").as_deref(), Some("21.0.2"));
        assert_eq!(first_version("nothing"), None);
    }
}
