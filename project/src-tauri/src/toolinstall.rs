use crate::androidsdk;
use crate::core;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const GRADLE_VERSION: &str = "8.12";
pub const JDK_MAJOR: &str = "17";
const CMDLINE_TOOLS_BUILD: &str = "11076708";

const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const TIMEOUT_SECS: u64 = 60 * 30;

pub fn tools_root() -> PathBuf {
    core::user_data_path().join("tools")
}

pub fn tool_dir(name: &str) -> PathBuf {
    tools_root().join(name)
}

pub fn installed_gradle_bin() -> Option<PathBuf> {
    let root = tool_dir("gradle");
    if !root.is_dir() {
        return None;
    }
    let launcher = if cfg!(windows) { "gradle.bat" } else { "gradle" };
    let direct = root.join("bin").join(launcher);
    if direct.is_file() {
        return Some(direct);
    }
    for entry in std::fs::read_dir(&root).ok()?.flatten() {
        let candidate = entry.path().join("bin").join(launcher);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn installed_jdk_home() -> Option<PathBuf> {
    let root = tool_dir("jdk");
    if !root.is_dir() {
        return None;
    }
    let javac = if cfg!(windows) { "javac.exe" } else { "javac" };
    let mut candidates = vec![root.clone(), root.join("Contents").join("Home")];
    for entry in std::fs::read_dir(&root).ok()?.flatten() {
        candidates.push(entry.path());
        candidates.push(entry.path().join("Contents").join("Home"));
    }
    candidates.into_iter().find(|home| home.join("bin").join(javac).is_file())
}


fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .max_redirects(10)
        .timeout_global(Some(std::time::Duration::from_secs(TIMEOUT_SECS)))
        .build()
        .into()
}

fn download(url: &str, dest: &Path, on_bytes: &dyn Fn(u64, Option<u64>)) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not prepare the download folder: {e}"))?;
    }
    let part = dest.with_extension("part");
    let _ = std::fs::remove_file(&part);

    let mut resp = agent()
        .get(url)
        .call()
        .map_err(|e| format!("The download could not be started: {e}"))?;
    if resp.status() != 200 {
        return Err(format!("The download server answered {} for {url}", resp.status()));
    }
    let total: Option<u64> = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok());
    if total.is_some_and(|t| t > MAX_BYTES) {
        return Err("That download is implausibly large.".to_string());
    }

    let mut out = std::fs::File::create(&part).map_err(|e| format!("Could not write the download: {e}"))?;
    let mut reader = resp.body_mut().as_reader();
    let mut buf = vec![0u8; 256 * 1024];
    let mut received: u64 = 0;
    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) => {
                drop(out);
                let _ = std::fs::remove_file(&part);
                return Err(format!("The download could not be completed: {e}"));
            }
        };
        received += n as u64;
        if received > MAX_BYTES {
            drop(out);
            let _ = std::fs::remove_file(&part);
            return Err("That download is implausibly large.".to_string());
        }
        if let Err(e) = out.write_all(&buf[..n]) {
            drop(out);
            let _ = std::fs::remove_file(&part);
            return Err(format!("Could not write the download: {e}"));
        }
        on_bytes(received, total);
    }
    out.flush().map_err(|e| format!("Could not write the download: {e}"))?;
    drop(out);

    let _ = std::fs::remove_file(dest);
    std::fs::rename(&part, dest).map_err(|e| format!("Could not finish the download: {e}"))?;
    Ok(())
}

fn unzip(archive: &Path, dest: &Path, on_entry: &dyn Fn(usize, usize)) -> Result<(), String> {
    let file = std::fs::File::open(archive).map_err(|e| format!("The archive could not be opened: {e}"))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("The archive is not readable: {e}"))?;
    let total = zip.len();
    std::fs::create_dir_all(dest).map_err(|e| format!("Could not prepare the install folder: {e}"))?;

    for i in 0..total {
        let mut entry = zip.by_index(i).map_err(|e| format!("The archive is damaged: {e}"))?;
        let Some(rel) = entry.enclosed_name() else {
            return Err("The archive contains a path that points outside it.".to_string());
        };
        let out_path = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path).map_err(|e| format!("Could not create {}: {e}", out_path.display()))?;
        } else {
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
            }
            let mut out = std::fs::File::create(&out_path)
                .map_err(|e| format!("Could not write {}: {e}", out_path.display()))?;
            std::io::copy(&mut entry, &mut out).map_err(|e| format!("Could not write {}: {e}", out_path.display()))?;
        }
        on_entry(i + 1, total);
    }
    Ok(())
}

fn collapse_single_root(dir: &Path) -> PathBuf {
    let Ok(entries) = std::fs::read_dir(dir) else { return dir.to_path_buf() };
    let items: Vec<_> = entries.flatten().collect();
    if items.len() == 1 && items[0].path().is_dir() {
        return items[0].path();
    }
    dir.to_path_buf()
}


struct Prog<'a> {
    emit: &'a dyn Fn(i64, &str),
    last: std::cell::Cell<i64>,
}

impl<'a> Prog<'a> {
    fn new(emit: &'a dyn Fn(i64, &str)) -> Self {
        Prog { emit, last: std::cell::Cell::new(-1) }
    }
    fn at(&self, percent: i64, message: &str) {
        (self.emit)(percent, message);
        self.last.set(percent);
    }
    fn step(&self, percent: i64, message: &str) {
        if percent == self.last.get() {
            return;
        }
        self.at(percent, message);
    }
}

fn mb(n: u64) -> String {
    format!("{:.1}", n as f64 / (1024.0 * 1024.0))
}

fn fetch_and_unpack(url: &str, dir_name: &str, label: &str, p: &Prog) -> Result<PathBuf, String> {
    let dest = tool_dir(dir_name);
    let staging = tools_root().join(format!("{dir_name}.installing"));
    let archive = std::env::temp_dir().join(format!("spalestudio-{dir_name}.zip"));

    let _ = std::fs::remove_dir_all(&staging);
    p.at(1, &format!("Fetching {label}..."));

    download(url, &archive, &|received, total| match total {
        Some(t) if t > 0 => {
            let percent = ((received as f64 / t as f64) * 70.0).round() as i64;
            p.step(
                percent.clamp(1, 70),
                &format!("Downloading {label} — {} MB of {} MB", mb(received), mb(t)),
            );
        }
        _ => {
            let rounded = (received / (1024 * 1024)) as i64;
            if rounded != p.last.get() {
                p.at(35, &format!("Downloading {label} — {} MB", mb(received)));
                p.last.set(rounded);
            }
        }
    })?;

    p.at(70, &format!("Unpacking {label}..."));
    let unpack = unzip(&archive, &staging, &|done, total| {
        let percent = if total > 0 {
            70 + ((done as f64 / total as f64) * 28.0).round() as i64
        } else {
            80
        };
        p.step(percent.min(98), &format!("Unpacking {label}..."));
    });
    let _ = std::fs::remove_file(&archive);
    unpack?;

    let _ = std::fs::remove_dir_all(&dest);
    if let Some(parent) = dest.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::rename(&staging, &dest).map_err(|e| format!("Could not put {label} in place: {e}"))?;
    Ok(dest)
}


fn install_gradle(p: &Prog) -> Result<(), String> {
    let url = format!("https://services.gradle.org/distributions/gradle-{GRADLE_VERSION}-bin.zip");
    let dir = fetch_and_unpack(&url, "gradle", &format!("Gradle {GRADLE_VERSION}"), p)?;
    let home = collapse_single_root(&dir);
    let bin = home.join("bin").join(if cfg!(windows) { "gradle.bat" } else { "gradle" });
    if !bin.is_file() {
        return Err("Gradle unpacked, but its launcher is not where it should be. Try installing again.".to_string());
    }
    p.at(100, &format!("Gradle {GRADLE_VERSION} installed"));
    Ok(())
}

fn adoptium_arch() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "aarch64",
        "x86" => "x86",
        _ => "x64",
    }
}

fn install_jdk(p: &Prog) -> Result<(), String> {
    let os = if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "mac"
    } else {
        "linux"
    };
    let url = format!(
        "https://api.adoptium.net/v3/binary/latest/{JDK_MAJOR}/ga/{os}/{}/jdk/hotspot/normal/eclipse",
        adoptium_arch()
    );
    let dir = fetch_and_unpack(&url, "jdk", &format!("Java {JDK_MAJOR} (Temurin)"), p)?;
    let _ = collapse_single_root(&dir);
    let Some(home) = installed_jdk_home() else {
        return Err("Java unpacked, but the compiler is not where it should be. Try installing again.".to_string());
    };
    p.at(100, &format!("Java {JDK_MAJOR} installed ({})", home.display()));
    Ok(())
}

fn install_cmdline_tools(p: &Prog) -> Result<(), String> {
    let platform = if cfg!(windows) {
        "win"
    } else if cfg!(target_os = "macos") {
        "mac"
    } else {
        "linux"
    };
    let url = format!(
        "https://dl.google.com/android/repository/commandlinetools-{platform}-{CMDLINE_TOOLS_BUILD}_latest.zip"
    );
    let staged = fetch_and_unpack(&url, "cmdline-tools-download", "Android command-line tools", p)?;

    p.at(96, "Arranging the SDK folder...");
    let sdk_root = androidsdk::sdk_root();
    let unpacked = staged.join("cmdline-tools");
    let source = if unpacked.is_dir() { unpacked } else { staged.clone() };
    let target = sdk_root.join("cmdline-tools").join("latest");

    let _ = std::fs::remove_dir_all(&target);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not prepare the SDK folder: {e}"))?;
    }
    if std::fs::rename(&source, &target).is_err() {
        copy_tree(&source, &target)?;
        let _ = std::fs::remove_dir_all(&source);
    }
    let _ = std::fs::remove_dir_all(&staged);

    let sdkmanager = target
        .join("bin")
        .join(if cfg!(windows) { "sdkmanager.bat" } else { "sdkmanager" });
    if !sdkmanager.is_file() {
        return Err("The command-line tools unpacked, but sdkmanager is not where it should be.".to_string());
    }
    p.at(100, "Android command-line tools installed");
    Ok(())
}

fn copy_tree(from: &Path, to: &Path) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|e| format!("Could not create {}: {e}", to.display()))?;
    for entry in std::fs::read_dir(from).map_err(|e| format!("Could not read {}: {e}", from.display()))? {
        let entry = entry.map_err(|e| format!("Could not read {}: {e}", from.display()))?;
        let src = entry.path();
        let dst = to.join(entry.file_name());
        if src.is_dir() {
            copy_tree(&src, &dst)?;
        } else {
            std::fs::copy(&src, &dst).map_err(|e| format!("Could not copy {}: {e}", src.display()))?;
        }
    }
    Ok(())
}

fn install_sdk_package(tool_id: &str, p: &Prog) -> Result<(), String> {
    let package = match tool_id {
        "adb" | "platform-tools" => "platform-tools",
        "emulator" => "emulator",
        "build-tools" => "build-tools;34.0.0",
        "usb-driver" => "extras;google;usb_driver",
        other => return Err(format!("Unknown tool \"{other}\". Cannot auto-install.")),
    };
    let Some(sdkmanager) = androidsdk::sdkmanager_path_public() else {
        return Err("sdkmanager not found. Install Android SDK Command-line Tools first.".to_string());
    };
    if std::env::var_os("JAVA_HOME").is_none() && installed_jdk_home().is_none() {
        return Err("Java is needed to install SDK components — install Java JDK first, then try again.".to_string());
    }
    androidsdk::run_sdkmanager_package(&sdkmanager, package, &|percent, line| {
        p.step(percent, line);
    })
}

pub fn manual_command(tool_id: &str) -> Value {
    let (command, description) = match tool_id {
        "android-sdk" | "sdk" => ("sdk-install", "Download and install Android SDK Command-line Tools"),
        "jdk" => ("jdk-install", "Install JDK 17 (Adoptium Temurin)"),
        "gradle" => ("gradle-install", "Download and install Gradle 8.12"),
        "adb" => ("sdkmanager \"platform-tools\"", "Install Android Platform Tools via SDK Manager"),
        "emulator" => ("sdkmanager \"emulator\"", "Install Android Emulator via SDK Manager"),
        _ => return Value::Null,
    };
    json!({ "command": command, "description": description })
}

pub fn host_arch() -> Value {
    match std::env::consts::ARCH {
        "aarch64" => json!({
            "nodeArch": "arm64",
            "osArch": "arm64",
            "emulatorArch": "arm64-v8a",
            "compatibleArchs": ["arm64-v8a"],
            "label": "ARM64 (Apple Silicon / Snapdragon)",
        }),
        "x86" => json!({
            "nodeArch": "ia32",
            "osArch": "ia32",
            "emulatorArch": "x86",
            "compatibleArchs": ["x86"],
            "label": "x86 (32-bit)",
        }),
        _ => json!({
            "nodeArch": "x64",
            "osArch": "x64",
            "emulatorArch": "x86_64",
            "compatibleArchs": ["x86_64", "x86"],
            "label": "x86_64 (Intel/AMD 64-bit)",
        }),
    }
}


pub fn install_tool(tool_id: &str, emit: &dyn Fn(i64, &str)) -> Value {
    let p = Prog::new(emit);
    let outcome = match tool_id {
        "gradle" => install_gradle(&p),
        "jdk" => install_jdk(&p),
        "sdk" | "android-sdk" => install_cmdline_tools(&p),
        "adb" | "emulator" | "platform-tools" | "build-tools" | "usb-driver" => {
            install_sdk_package(tool_id, &p)
        }
        other => Err(format!("Unknown tool \"{other}\". Cannot auto-install.")),
    };
    match outcome {
        Ok(()) => json!({ "success": true }),
        Err(error) => {
            p.at(p.last.get().max(0), &error);
            json!({ "success": false, "error": error })
        }
    }
}
