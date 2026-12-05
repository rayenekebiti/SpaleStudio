use serde_json::{json, Value};
use std::path::{Path, PathBuf};

struct Tool {
    id: &'static str,
    name: &'static str,
    command: &'static str,
    flag: &'static str,
}

const TOOLS: [Tool; 16] = [
    Tool { id: "node", name: "Node.js", command: "node", flag: "--version" },
    Tool { id: "npm", name: "npm", command: "npm", flag: "--version" },
    Tool { id: "npx", name: "npx", command: "npx", flag: "--version" },
    Tool { id: "python", name: "Python", command: "python", flag: "--version" },
    Tool { id: "pip", name: "pip", command: "pip", flag: "--version" },
    Tool { id: "gcc", name: "GCC", command: "gcc", flag: "--version" },
    Tool { id: "g++", name: "G++", command: "g++", flag: "--version" },
    Tool { id: "make", name: "Make", command: "make", flag: "--version" },
    Tool { id: "javac", name: "Java Compiler", command: "javac", flag: "-version" },
    Tool { id: "java", name: "Java Runtime", command: "java", flag: "-version" },
    Tool { id: "go", name: "Go", command: "go", flag: "version" },
    Tool { id: "rustc", name: "Rust Compiler", command: "rustc", flag: "--version" },
    Tool { id: "cargo", name: "Cargo", command: "cargo", flag: "--version" },
    Tool { id: "dotnet", name: ".NET", command: "dotnet", flag: "--version" },
    Tool { id: "php", name: "PHP", command: "php", flag: "--version" },
    Tool { id: "tsc", name: "TypeScript Compiler", command: "tsc", flag: "--version" },
];

const PROBE_TIMEOUT_MS: u64 = 5000;

pub fn resolve_on_path(command: &str) -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("where")
        .arg(command)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let first = text.lines().next()?.trim();
    let p = PathBuf::from(first);
    p.is_file().then_some(p)
}

fn antigravity_bin_at(local: &Path) -> Option<PathBuf> {
    let dir = local.join("agy").join("bin");
    dir.join("agy.exe").is_file().then_some(dir)
}

pub(crate) fn antigravity_bin_dir() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()).map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("AppData").join("Local")))?;
    antigravity_bin_at(&local)
}

fn opencode_bin_at(roaming: &Path) -> Option<PathBuf> {
    let dir = roaming.join("npm");
    dir.join("opencode.cmd").is_file().then_some(dir)
}

fn opencode_bin_dir() -> Option<PathBuf> {
    let roaming = std::env::var_os("APPDATA").filter(|v| !v.is_empty()).map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("AppData").join("Roaming")))?;
    opencode_bin_at(&roaming)
}

fn cli_on_paths(command: &str, preferred: Option<PathBuf>, dirs: &[PathBuf]) -> Option<PathBuf> {
    preferred.or_else(|| dirs.iter().find_map(|dir| {
        [".cmd", ".exe", ".bat", ".ps1", ""].iter().find_map(|ext| {
            let path = dir.join(format!("{command}{ext}"));
            path.is_file().then_some(path)
        })
    }))
}

fn prepend_path_dirs(env: &mut Vec<(String, String)>, preferred: &[PathBuf]) {
    if preferred.is_empty() { return; }
    let mut dirs = preferred.to_vec();
    for (_, value) in env.iter().filter(|(key, _)| key.eq_ignore_ascii_case("PATH")) {
        dirs.extend(std::env::split_paths(value));
    }
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| seen.insert(dir.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase()));
    if let Ok(path) = std::env::join_paths(dirs) {
        env.retain(|(key, _)| !key.eq_ignore_ascii_case("PATH"));
        env.push(("PATH".into(), path.to_string_lossy().into_owned()));
    }
}

pub(crate) fn add_installed_cli_paths(env: &mut Vec<(String, String)>) {
    let dirs: Vec<PathBuf> = [antigravity_bin_dir(), opencode_bin_dir()].into_iter().flatten().collect();
    prepend_path_dirs(env, &dirs);
}

pub fn locate_cli(command: &str) -> Option<PathBuf> {
    locate_cli_with_probe(command, true)
}

pub(crate) fn locate_cli_evidence(command: &str) -> Option<PathBuf> {
    locate_cli_with_probe(command, false)
}

fn absolute_cli(found: PathBuf) -> PathBuf {
    if found.is_absolute() { return found; }
    std::path::absolute(&found).unwrap_or(found)
}

fn locate_cli_with_probe(command: &str, probe: bool) -> Option<PathBuf> {
    locate_cli_found(command, probe).map(|(path, _)| absolute_cli(path))
}

pub fn locate_cli_with_source(command: &str) -> Option<(PathBuf, &'static str)> {
    locate_cli_found(command, true).map(|(path, source)| (absolute_cli(path), source))
}

#[cfg(windows)]
fn registry_path_dirs() -> Vec<PathBuf> {
    use crate::registry as reg;
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    let mut dirs = Vec::new();
    for (root, key) in [(HKEY_CURRENT_USER, r"Environment"),
        (HKEY_LOCAL_MACHINE, r"SYSTEMCurrentControlSetControlSession ManagerEnvironment")] {
        let Some(k) = reg::open(root, key) else { continue };
        let value = reg::string_value(k, "Path");
        reg::close(k);
        if let Some(value) = value { dirs.extend(std::env::split_paths(&expand_env(&value))); }
    }
    dirs.retain(|d| d.is_absolute());
    dirs
}
#[cfg(not(windows))]
fn registry_path_dirs() -> Vec<PathBuf> { Vec::new() }

fn expand_env(value: &str) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) if end > 0 => {
                let name = &after[..end];
                match std::env::var(name) { Ok(v) => out.push_str(&v), Err(_) => { out.push('%'); out.push_str(name); out.push('%'); } }
                rest = &after[end + 1..];
            }
            _ => { out.push('%'); rest = after; }
        }
    }
    out.push_str(rest);
    out
}

fn locate_cli_found(command: &str, probe: bool) -> Option<(PathBuf, &'static str)> {
    if probe && crate::automation_cli_install::provider_busy(command){return None;}
    let safe = !command.is_empty() && command.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !safe {
        return None;
    }
    let preferred = match command {
        "agy" => antigravity_bin_dir().map(|dir| dir.join("agy.exe")),
        "opencode" => opencode_bin_dir().map(|dir| dir.join("opencode.cmd")),
        _ => None,
    };
    if let Some(found) = preferred.filter(|p| p.is_file()) { return Some((found, "in-app")); }
    let path_dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|path| std::env::split_paths(&path).collect()).unwrap_or_default();
    if let Some(found) = cli_on_paths(command, None, &path_dirs) { return Some((found, "path")); }
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty()).map(PathBuf::from);
    let home = env("USERPROFILE").or_else(|| env("HOME")).unwrap_or_default();
    let local = env("LOCALAPPDATA").unwrap_or_else(|| home.join("AppData").join("Local"));
    let roaming = env("APPDATA").unwrap_or_else(|| home.join("AppData").join("Roaming"));
    let mut dirs: Vec<(PathBuf, &'static str)> = vec![
        (roaming.join("npm"), "npm"),
        (home.join(".local").join("bin"), "user-bin"),
        (home.join(format!(".{command}")).join("bin"), "user-bin"),
        (home.join(format!(".{command}-code")).join("bin"), "user-bin"),
        (local.join("Programs").join(command), "programs"),
        (local.join("Programs").join(command).join("bin"), "programs"),
        (local.join("pnpm"), "pnpm"),
        (home.join(".bun").join("bin"), "bun"),
        (home.join(".volta").join("bin"), "volta"),
        (home.join("scoop").join("shims"), "scoop"),
        (local.join("Microsoft").join("WinGet").join("Links"), "winget"),
        (home.join(".cargo").join("bin"), "cargo"),
        (home.join("go").join("bin"), "go"),
        (local.join("Yarn").join("bin"), "yarn"),
        (roaming.join("fnm").join("aliases").join("default"), "fnm"),
        (local.join("mise").join("shims"), "mise"),
        (home.join(".local").join("share").join("mise").join("shims"), "mise"),
    ];
    for (var, sub, source) in [("SCOOP", "shims", "scoop"), ("SCOOP_GLOBAL", "shims", "scoop"), ("PNPM_HOME", "", "pnpm"),
        ("NVM_SYMLINK", "", "nvm"), ("MISE_DATA_DIR", "shims", "mise"), ("ChocolateyInstall", "bin", "choco"), ("NPM_CONFIG_PREFIX", "", "npm-prefix")] {
        if let Some(dir) = env(var) { dirs.push((if sub.is_empty() { dir } else { dir.join(sub) }, source)); }
    }
    if let Some(program_data) = env("ProgramData") { dirs.push((program_data.join("scoop").join("shims"), "scoop")); }
    if let Some(pf) = env("ProgramFiles") {
        dirs.push((pf.join("nodejs"), "program-files"));
        dirs.push((pf.join(command), "program-files"));
    }
    for (dir, source) in &dirs {
        if let Some(found) = cli_on_paths(command, None, std::slice::from_ref(dir)) {
            // A folder named after the command is also where a desktop app of
            // that name installs itself.
            if matches!(*source, "programs" | "program-files") && desktop_program(&found) { continue; }
            return Some((found, source));
        }
    }
    let fresh = registry_path_dirs();
    if let Some(found) = cli_on_paths(command, None, &fresh) { return Some((found, "path-registry")); }
    if command == "opencode" {
        let mut all: Vec<PathBuf> = dirs.into_iter().map(|(d, _)| d).collect();
        all.extend(path_dirs);
        all.extend(fresh);
        return packaged_opencode_for_resolution(&all, std::env::consts::ARCH, probe, executable_reports_version).map(|p| (p, "npm-package"));
    }
    None
}

fn packaged_opencode_for_resolution(dirs: &[PathBuf], arch: &str, probe: bool, run: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    packaged_opencode(dirs, arch, |path| !probe || run(path))
}

fn packaged_opencode(dirs: &[PathBuf], arch: &str, usable: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    let arch = match arch { "x86_64" => "x64", "aarch64" => "arm64", _ => return None };
    let packages = if arch == "x64" {
        vec!["opencode-windows-x64-baseline".to_string(), "opencode-windows-x64".to_string()]
    } else {
        vec![format!("opencode-windows-{arch}")]
    };
    let mut seen = std::collections::HashSet::new();
    for dir in dirs {
        let module = dir.join("node_modules").join("opencode-ai");
        let mut candidates = vec![module.join("bin").join("opencode.exe")];
        for parent in [module.join("node_modules"), dir.join("node_modules")] {
            for package in &packages {
                candidates.push(parent.join(package).join("bin").join("opencode.exe"));
            }
        }
        for path in candidates {
            if seen.insert(path.clone()) && complete_windows_image(&path) && usable(&path) {
                return Some(path);
            }
        }
    }
    None
}

fn complete_windows_image(path: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut file) = std::fs::File::open(path) else { return false; };
    let Ok(meta) = file.metadata() else { return false; };
    let mut dos = [0u8; 64];
    if file.read_exact(&mut dos).is_err() || &dos[..2] != b"MZ" { return false; }
    let pe_at = u32::from_le_bytes(dos[60..64].try_into().unwrap()) as u64;
    if pe_at < 64 || pe_at + 24 > meta.len() || file.seek(SeekFrom::Start(pe_at)).is_err() { return false; }
    let mut pe = [0u8; 24];
    if file.read_exact(&mut pe).is_err() || &pe[..4] != b"PE\0\0" { return false; }
    let sections = u16::from_le_bytes(pe[6..8].try_into().unwrap()) as u64;
    let optional = u16::from_le_bytes(pe[20..22].try_into().unwrap()) as u64;
    let table_at = pe_at + 24 + optional;
    if sections == 0 || sections > 96 || table_at + sections * 40 > meta.len() || file.seek(SeekFrom::Start(table_at)).is_err() { return false; }
    for _ in 0..sections {
        let mut section = [0u8; 40];
        if file.read_exact(&mut section).is_err() { return false; }
        let size = u32::from_le_bytes(section[16..20].try_into().unwrap()) as u64;
        let at = u32::from_le_bytes(section[20..24].try_into().unwrap()) as u64;
        if size > 0 && (at == 0 || at + size > meta.len()) { return false; }
    }
    true
}

/// A windowed program that only shares the CLI's name. `Kimi.exe` in
/// `%LOCALAPPDATA%\Programs\kimi` is the Kimi desktop app, not the `kimi` CLI:
/// taken for the CLI, it was opened with `--help` and `--version` on every
/// capability read and killed fifteen seconds later, twice every ten minutes,
/// on a computer where the Kimi CLI was not installed (2026-12-06). A CLI is a
/// console program; the PE header says which of the two an `.exe` is, without
/// running it. Anything that is not a readable `.exe` is left as before.
fn desktop_program(path: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    const WINDOWS_GUI: u16 = 2;
    if !path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe")) { return false; }
    let Ok(mut file) = std::fs::File::open(path) else { return false; };
    let mut dos = [0u8; 64];
    if file.read_exact(&mut dos).is_err() || &dos[..2] != b"MZ" { return false; }
    let pe_at = u32::from_le_bytes(dos[60..64].try_into().unwrap()) as u64;
    if pe_at < 64 || file.seek(SeekFrom::Start(pe_at)).is_err() { return false; }
    // Signature (4), COFF header (20), then the optional header, whose
    // Subsystem field is at offset 68 in both PE32 and PE32+.
    let mut pe = [0u8; 94];
    if file.read_exact(&mut pe).is_err() || &pe[..4] != b"PE\0\0" { return false; }
    let optional = u16::from_le_bytes(pe[20..22].try_into().unwrap());
    optional >= 70 && u16::from_le_bytes(pe[92..94].try_into().unwrap()) == WINDOWS_GUI
}

fn executable_reports_version(path: &Path) -> bool {
    use std::os::windows::process::CommandExt;
    let mut command=std::process::Command::new(path);command.arg("--version").creation_flags(0x0800_0000);
    crate::managed_process::run_provider_probe(command,None,std::time::Duration::from_secs(3),256*1024,"opencode").is_ok_and(|out|out.code==Some(0))
}

fn version_of(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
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
                return Some(
                    chars[start..j].iter().collect::<String>().trim_end_matches('.').to_string(),
                );
            }
            i = j;
        } else {
            i += 1;
        }
    }
    trimmed.lines().next().map(|l| l.trim().to_string())
}

fn probe(tool: &Tool) -> Value {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let resolved = resolve_on_path(tool.command);
    let exe = resolved
        .clone()
        .unwrap_or_else(|| PathBuf::from(tool.command));

    let spawned = std::process::Command::new(&exe)
        .arg(tool.flag)
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn();

    let mut child = match spawned {
        Ok(c) => c,
        Err(_) => {
            return json!({
                "id": tool.id, "name": tool.name, "command": tool.command,
                "installed": false, "version": Value::Null,
                "path": resolved.map(|p| p.to_string_lossy().to_string()),
            });
        }
    };
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(PROBE_TIMEOUT_MS);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                return json!({
                    "id": tool.id, "name": tool.name, "command": tool.command,
                    "installed": false, "version": Value::Null,
                    "path": resolved.map(|p| p.to_string_lossy().to_string()),
                });
            }
        }
    }
    let out = child.wait_with_output().ok();
    let text = out
        .map(|o| {
            format!(
                "{}{}",
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            )
        })
        .unwrap_or_default();
    let version = version_of(&text);
    json!({
        "id": tool.id,
        "name": tool.name,
        "command": tool.command,
        "installed": version.is_some(),
        "version": version,
        "path": resolved.map(|p| p.to_string_lossy().to_string()),
    })
}

pub fn detect_all() -> Value {
    let handles: Vec<_> = TOOLS
        .iter()
        .map(|t| {
            let tool = Tool { id: t.id, name: t.name, command: t.command, flag: t.flag };
            std::thread::spawn(move || probe(&tool))
        })
        .collect();
    Value::Array(handles.into_iter().filter_map(|h| h.join().ok()).collect())
}

pub fn detect_one(id: &str) -> Value {
    match TOOLS.iter().find(|t| t.id == id) {
        Some(t) => probe(t),
        None => Value::Null,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cli_found_through_a_relative_path_entry_is_named_absolutely() {
        for relative in [r"npm\claude.cmd", r".\bin\codex.exe", r"\Users\fixture\AppData\Roaming\npm\claude.cmd"] {
            let found = absolute_cli(PathBuf::from(relative));
            assert!(found.is_absolute(), "{relative}");
            assert!(found.ends_with(relative.trim_start_matches(r".\")), "{relative} -> {}", found.display());
        }
        assert_eq!(absolute_cli(PathBuf::from(r"npm\claude.cmd")), std::env::current_dir().unwrap().join(r"npm\claude.cmd"));
        for kept in ["C:/Users/x/AppData/Roaming/npm/claude.cmd", r"C:\Users\x\.local\bin\claude.exe", r"\\?\C:\x\codex.exe"] {
            assert_eq!(absolute_cli(PathBuf::from(kept)).as_os_str(), kept, "an absolute answer keeps its exact spelling");
        }
    }

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("spale-opencode-resolve-{}-{suffix}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn file(&self, relative: &str, bytes: &[u8]) -> PathBuf {
            let path = self.0.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, bytes).unwrap();
            path
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            if let (Ok(path), Ok(temp)) = (self.0.canonicalize(), std::env::temp_dir().canonicalize()) {
                if path.starts_with(temp) && path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("spale-opencode-resolve-")) {
                    let _ = std::fs::remove_dir_all(path);
                }
            }
        }
    }
    fn image_bytes() -> Vec<u8> {
        let mut image = vec![0u8; 512];
        image[..2].copy_from_slice(b"MZ");
        image[60..64].copy_from_slice(&128u32.to_le_bytes());
        image[128..132].copy_from_slice(b"PE\0\0");
        image[134..136].copy_from_slice(&1u16.to_le_bytes());
        image[168..172].copy_from_slice(&256u32.to_le_bytes());
        image[172..176].copy_from_slice(&256u32.to_le_bytes());
        image
    }

    fn image_with_subsystem(subsystem: u16) -> Vec<u8> {
        let mut image = image_bytes();
        image[148..150].copy_from_slice(&240u16.to_le_bytes());
        image[220..222].copy_from_slice(&subsystem.to_le_bytes());
        image
    }

    #[test]
    fn a_desktop_app_with_the_clis_name_is_not_the_cli() {
        let f = Fixture::new();
        let app = f.file("Programs/kimi/Kimi.exe", &image_with_subsystem(2));
        let cli = f.file("bin/kimi.exe", &image_with_subsystem(3));
        assert!(desktop_program(&app), "a windowed program is a desktop app");
        assert!(!desktop_program(&cli), "a console program is a CLI");
        assert!(!desktop_program(&f.file("npm/kimi.cmd", b"@echo off")), "a shim is never a desktop app");
        assert!(!desktop_program(&f.file("bin/placeholder.exe", b"not an image")), "an unreadable header decides nothing");
        assert!(!desktop_program(&f.file("bin/short.exe", &image_with_subsystem(2)[..200])), "a header cut before the field decides nothing");
        assert!(!desktop_program(&f.0.join("missing.exe")));
    }

    #[test]
    fn automation_setup_file_evidence_never_probes_packaged_opencode() {
        let fixture = Fixture::new();
        fixture.file("node_modules/opencode-ai/bin/opencode.exe", b"incomplete placeholder");
        let installed = fixture.file("node_modules/opencode-windows-x64-baseline/bin/opencode.exe", &image_bytes());
        let found = packaged_opencode_for_resolution(&[fixture.0.clone()], "x86_64", false, |_| panic!("metadata must not execute a probe"));
        assert_eq!(found, Some(installed));
        let probes = std::cell::Cell::new(0);
        assert_eq!(packaged_opencode_for_resolution(&[fixture.0.clone()], "x86_64", true, |_| {probes.set(probes.get()+1);false}), None);
        assert_eq!(probes.get(), 1, "ordinary launch resolution still verifies the packaged executable");
    }

    #[test]
    fn opencode_falls_back_to_nested_native_package_without_npm_shims() {
        let f = Fixture::new();
        f.file("node_modules/opencode-ai/bin/opencode.exe", b"echo postinstall did not run");
        let baseline = f.file("node_modules/opencode-ai/node_modules/opencode-windows-x64-baseline/bin/opencode.exe", &image_bytes());
        let probes = std::cell::RefCell::new(Vec::new());
        let found = packaged_opencode(&[f.0.clone()], "x86_64", |p| { probes.borrow_mut().push(p.to_path_buf()); true });
        assert_eq!(found, Some(baseline.clone()));
        assert_eq!(*probes.borrow(), vec![baseline], "never execute the text placeholder");
    }

    #[test]
    fn opencode_rejects_partial_binaries_and_can_use_hoisted_packages() {
        let f = Fixture::new();
        f.file("node_modules/opencode-ai/bin/opencode.exe", &image_bytes()[..400]);
        let broken = f.file("node_modules/opencode-ai/node_modules/opencode-windows-x64-baseline/bin/opencode.exe", &image_bytes());
        let usable = f.file("node_modules/opencode-windows-x64/bin/opencode.exe", &image_bytes());
        let probes = std::cell::RefCell::new(Vec::new());
        let found = packaged_opencode(&[f.0.clone()], "x86_64", |p| { probes.borrow_mut().push(p.to_path_buf()); p == usable });
        assert_eq!(found, Some(usable.clone()));
        assert_eq!(*probes.borrow(), vec![broken, usable], "a failed version check falls through; truncated sections are never probed");
    }

    #[test]
    fn opencode_prefers_the_installed_main_binary_and_respects_architecture() {
        let f = Fixture::new();
        let main = f.file("node_modules/opencode-ai/bin/opencode.exe", &image_bytes());
        assert_eq!(packaged_opencode(&[f.0.clone()], "x86_64", |_| true), Some(main));
        let arm = Fixture::new();
        arm.file("node_modules/opencode-ai/node_modules/opencode-windows-x64-baseline/bin/opencode.exe", &image_bytes());
        assert_eq!(packaged_opencode(&[arm.0.clone()], "aarch64", |_| true), None);
        let native = arm.file("node_modules/opencode-ai/node_modules/opencode-windows-arm64/bin/opencode.exe", &image_bytes());
        assert_eq!(packaged_opencode(&[arm.0.clone()], "aarch64", |_| true), Some(native));
        assert_eq!(packaged_opencode(&[arm.0.clone()], "unknown", |_| true), None);
    }

    #[test]
    #[ignore = "read-only integration probe of the installed OpenCode binary"]
    fn installed_opencode_is_resolved_and_reports_its_version() {
        let path = locate_cli("opencode").expect("installed OpenCode executable");
        assert!(complete_windows_image(&path));
        assert!(executable_reports_version(&path));
        println!("Verified installed OpenCode: {}", path.display());
    }

    #[test]
    fn antigravity_uses_each_users_local_directory() {
        let first = Fixture::new();
        let second = Fixture::new();
        assert_eq!(antigravity_bin_at(&first.0), None);
        first.file("agy/bin/agy.exe", &image_bytes());
        assert_eq!(antigravity_bin_at(&first.0), Some(first.0.join("agy").join("bin")));
        assert_eq!(antigravity_bin_at(&second.0), None);
        second.file("agy/bin/agy.exe", &image_bytes());
        assert_eq!(antigravity_bin_at(&second.0), Some(second.0.join("agy").join("bin")));
    }

    #[test]
    fn opencode_prefers_installer_prefix_over_old_inherited_path() {
        let user = Fixture::new();
        let old = Fixture::new();
        let older = old.file("opencode.cmd", b"old executable fixture");
        let paths = vec![old.0.clone()];
        assert_eq!(opencode_bin_at(&user.0), None);
        assert_eq!(cli_on_paths("opencode", None, &paths), Some(older));
        let current = user.file("npm/opencode.cmd", b"verified install fixture");
        let preferred = opencode_bin_at(&user.0).map(|dir| dir.join("opencode.cmd"));
        assert_eq!(cli_on_paths("opencode", preferred, &paths), Some(current));
        let other = old.file("codex.cmd", b"custom PATH fixture");
        assert_eq!(cli_on_paths("codex", None, &paths), Some(other));
    }

    #[test]
    fn opencode_prefix_is_per_user_and_requires_the_verified_launcher_name() {
        let first = Fixture::new();
        let second = Fixture::new();
        first.file("npm/opencode.ps1", b"partial npm install");
        assert_eq!(opencode_bin_at(&first.0), None);
        first.file("npm/opencode.cmd", b"launcher");
        assert_eq!(opencode_bin_at(&first.0), Some(first.0.join("npm")));
        assert_eq!(opencode_bin_at(&second.0), None);
    }

    #[test]
    fn fresh_shell_path_adds_installer_bins_once_preserving_other_environment() {
        let npm = PathBuf::from(r"C:\Users\Fixture User\AppData\Roaming\npm");
        let agy = PathBuf::from(r"C:\Users\Fixture User\AppData\Local\agy\bin");
        let mut env = vec![
            ("Path".into(), r"C:\OlderCli;C:\USERS\FIXTURE USER\APPDATA\ROAMING\NPM\;C:\Windows".into()),
            ("PATH".into(), r"C:/Users/Fixture User/AppData/Local/agy/bin;C:\Other".into()),
            ("KEEP_SETTING".into(), "unchanged".into()),
        ];
        prepend_path_dirs(&mut env, &[agy.clone(), npm.clone()]);
        let path: Vec<_> = std::env::split_paths(&env.iter().find(|(key, _)| key == "PATH").unwrap().1).collect();
        assert_eq!(path, vec![agy, npm, PathBuf::from(r"C:\OlderCli"), PathBuf::from(r"C:\Windows"), PathBuf::from(r"C:\Other")]);
        assert_eq!(env.iter().filter(|(key, _)| key.eq_ignore_ascii_case("PATH")).count(), 1);
        assert!(env.contains(&("KEEP_SETTING".into(), "unchanged".into())));
        let before = env.clone();
        prepend_path_dirs(&mut env, &path[..2]);
        assert_eq!(env, before, "repeated environment construction must not grow PATH");
        let mut absent = vec![("KEEP_SETTING".into(), "unchanged".into())];
        prepend_path_dirs(&mut absent, &[]);
        assert_eq!(absent.len(), 1, "no installed bins must not invent PATH");
        prepend_path_dirs(&mut absent, &path[..2]);
        assert_eq!(std::env::split_paths(&absent[1].1).collect::<Vec<_>>(), path[..2]);
    }

    #[test]
    fn a_version_is_found_in_whatever_the_tool_prints() {
        assert_eq!(version_of("v22.11.0").as_deref(), Some("22.11.0"));
        assert_eq!(version_of("Python 3.12.1").as_deref(), Some("3.12.1"));
        assert_eq!(version_of("openjdk version \"21.0.2\" 2024-01-16").as_deref(), Some("21.0.2"));
        assert_eq!(version_of("go version go1.22.0 windows/amd64").as_deref(), Some("1.22.0"));
        assert_eq!(version_of("some banner\nmore").as_deref(), Some("some banner"));
        assert_eq!(version_of("   "), None);
    }
}

#[cfg(test)]
mod cli_source_tests {
    use super::*;
    #[test]
    fn registry_path_values_expand_known_names_and_keep_unknown_ones() {
        std::env::set_var("SPALE_TOOLCHAIN_TEST_DIR", r"C:\fixture");
        assert_eq!(expand_env(r"%SPALE_TOOLCHAIN_TEST_DIR%\bin;%SPALE_NO_SUCH_NAME%\x"), r"C:\fixture\bin;%SPALE_NO_SUCH_NAME%\x");
        assert_eq!(expand_env("50% off"), "50% off");
        assert_eq!(expand_env("%%"), "%%");
    }
    #[test]
    fn a_cli_found_in_an_installer_folder_names_that_folder() {
        let root = std::env::temp_dir().join(format!("spale-cli-source-{}", std::process::id()));
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("fixturecli.cmd"), b"@echo off").unwrap();
        assert_eq!(cli_on_paths("fixturecli", None, std::slice::from_ref(&bin)), Some(bin.join("fixturecli.cmd")));
        assert_eq!(cli_on_paths("fixturecli", None, &[root.join("missing")]), None);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
