use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const ENTRY: &str = "--cline-hub-daemon";
const STATUS_TIMEOUT_MS: u64 = 4_000;
static ENSURE_LOCK: Mutex<()> = Mutex::new(());

pub fn ensure(root: &str) -> Result<Value, String> {
    let _guard = ENSURE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(shim) = crate::toolchain::locate_cli("cline") else {
        return Ok(json!({ "running": false, "started": false, "error": "cline not installed" }));
    };
    if let Some(v) = status(&shim, STATUS_TIMEOUT_MS) {
        if v.get("running").and_then(|x| x.as_bool()).unwrap_or(false) {
            return Ok(json!({ "running": true, "started": false, "pid": v.get("pid").cloned().unwrap_or(Value::Null) }));
        }
    }
    let Some(exe) = hub_exe(&shim) else {
        return Ok(json!({ "running": false, "started": false, "error": "cline.exe not found beside the shim" }));
    };
    let cwd = if Path::new(root).is_dir() { root.to_string() } else { std::env::var("USERPROFILE").unwrap_or_default() };
    let lease = crate::resource::acquire_cline_hub()?;
    lease.check_start()?;
    let mut child = daemon_command(&exe, &cwd).spawn().map_err(|e| e.to_string())?;
    let tree = match crate::lifetime::ProcessTree::assign(child.id()) {
        Ok(tree) => std::sync::Arc::new(tree),
        Err(error) => { let _ = child.kill(); let _ = child.wait(); return Err(error); }
    };
    lease.bind_tree(tree.clone(), child.id());
    let pid = child.id();
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(400));
        let remaining = deadline.saturating_duration_since(Instant::now()).as_millis() as u64;
        if remaining == 0 { break; }
        if let Some(v) = status(&exe, remaining.min(STATUS_TIMEOUT_MS)) {
            if v.get("running").and_then(|x| x.as_bool()).unwrap_or(false) {
                if v.get("pid").and_then(|v| v.as_u64()).is_some_and(|found| found != pid as u64) {
                    tree.terminate(); let _ = child.kill(); let _ = child.wait();
                    return Ok(json!({"running":true,"started":false,"pid":v.get("pid").cloned().unwrap_or(Value::Null)}));
                }
                crate::managed_process::supervise(child, tree, lease)?;
                return Ok(json!({ "running": true, "started": true, "pid": v.get("pid").cloned().unwrap_or(json!(pid)) }));
            }
        }
        if let Ok(Some(exit)) = child.try_wait() {
            return Ok(json!({ "running": false, "started": true, "pid": pid, "error": format!("the hub exited before becoming ready ({exit})") }));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Ok(json!({ "running": false, "started": true, "pid": pid, "error": "the hub did not answer within eight seconds" }))
}

fn daemon_command(exe: &Path, cwd: &str) -> Command {
    let mut c = Command::new(exe);
    c.arg(ENTRY).args(["--cwd", cwd]).current_dir(cwd)
        .env("CLINE_RUN_AS_HUB_DAEMON", "1").env("CLINE_NO_INTERACTIVE", "1")
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000 | 0x0000_0200);
    }
    c
}

fn status(shim: &Path, timeout_ms: u64) -> Option<Value> {
    let out = run_shim(shim, &["hub", "status"], timeout_ms)?;
    let start = out.find('{')?;
    let end = out.rfind('}')?;
    serde_json::from_str::<Value>(&out[start..=end]).ok()
}

fn hub_exe(shim: &Path) -> Option<PathBuf> {
    if shim.extension().is_some_and(|ext| ext.to_string_lossy().eq_ignore_ascii_case("exe")) && shim.is_file() {
        return Some(shim.to_path_buf());
    }
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    for prefix in shim.parent()?.ancestors() {
        for modules in [prefix.join("node_modules").join("cline").join("node_modules"), prefix.join("node_modules")] {
            let exe = modules.join("@cline").join(format!("cli-windows-{arch}")).join("bin").join("cline.exe");
            if exe.is_file() { return Some(exe); }
        }
    }
    None
}

fn run_shim(shim: &Path, args: &[&str], timeout_ms: u64) -> Option<String> {
    let ext = shim.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let shim = if ext.is_empty() { let c = shim.with_extension("cmd"); if c.is_file() { c } else { shim.to_path_buf() } } else { shim.to_path_buf() };
    let direct = hub_exe(&shim);
    let mut c = if let Some(exe) = direct {
        let mut command = Command::new(exe);
        command.args(args);
        command
    } else {
        let mut command = Command::new(std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into()));
        let line = format!("/d /s /c \"\"{}\" {}\"", shim.to_string_lossy(), args.join(" "));
        #[cfg(windows)]
        { use std::os::windows::process::CommandExt; command.raw_arg(line); }
        #[cfg(not(windows))]
        { command.arg(line); }
        command
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).env("NO_COLOR", "1").env("CI", "1");
    crate::resource::check_light_spawn().ok()?;
    let mut child = c.spawn().ok()?;
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let out = child.wait_with_output().ok()?;
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("spale-clinehub-{}-{suffix}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn file(&self, relative: &str) -> PathBuf {
            let file = self.0.join(relative);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, b"fixture").unwrap();
            file
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            if let (Ok(path), Ok(temp)) = (self.0.canonicalize(), std::env::temp_dir().canonicalize()) {
                if path.starts_with(temp) && path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("spale-clinehub-")) {
                    let _ = std::fs::remove_dir_all(path);
                }
            }
        }
    }

    #[test]
    fn daemon_uses_compiled_entry_and_noninteractive_environment() {
        let command = daemon_command(Path::new(r"C:\Program Files\Cline\cline.exe"), r"D:\My Project");
        let args: Vec<_> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(args, ["--cline-hub-daemon", "--cwd", r"D:\My Project"]);
        for key in ["CLINE_RUN_AS_HUB_DAEMON", "CLINE_NO_INTERACTIVE"] {
            assert!(command.get_envs().any(|(name, value)| name == key && value.is_some_and(|value| value == "1")));
        }
    }

    #[test]
    fn executable_resolver_accepts_direct_native_install() {
        let fixture = Fixture::new();
        let exe = fixture.file("native/cline.exe");
        assert_eq!(hub_exe(&exe), Some(exe));
    }

    #[test]
    fn executable_resolver_finds_nested_and_hoisted_npm_layouts() {
        let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
        for modules in ["node_modules/cline/node_modules", "node_modules"] {
            let fixture = Fixture::new();
            let shim = fixture.file("cline.cmd");
            let exe = fixture.file(&format!("{modules}/@cline/cli-windows-{arch}/bin/cline.exe"));
            assert_eq!(hub_exe(&shim), Some(exe));
        }
    }

    #[test]
    fn executable_resolver_ignores_unrelated_packages() {
        let fixture = Fixture::new();
        let shim = fixture.file("cline.cmd");
        fixture.file("node_modules/cline/node_modules/@cline/core/bin/cline.exe");
        assert_eq!(hub_exe(&shim), None);
    }
}
