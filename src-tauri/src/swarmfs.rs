use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;

fn ok() -> serde_json::Value {
    serde_json::json!({ "success": true })
}

fn fail(e: impl std::fmt::Display) -> serde_json::Value {
    serde_json::json!({ "success": false, "error": e.to_string() })
}

fn refused(path: &str) -> serde_json::Value {
    serde_json::json!({ "success": false, "error": format!("{path} is in SpaleStudio's own data folder, where its keys and secrets are kept.") })
}

fn ms_of(t: std::io::Result<std::time::SystemTime>) -> u64 {
    t.ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn mkdir_all(path: &str) -> serde_json::Value {
    if path.is_empty() || !crate::core::folder_open_to_run(path) {
        return refused(path);
    }
    match std::fs::create_dir_all(path) {
        Ok(()) => ok(),
        Err(e) => fail(e),
    }
}

pub fn write_file(path: &str, content: &str, exclusive: bool) -> serde_json::Value {
    if path.is_empty() || !crate::core::folder_open_to_run(path) {
        return refused(path);
    }
    let target = Path::new(path);
    if let Some(parent) = target.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return fail(e);
        }
    }
    if exclusive {
        return match std::fs::OpenOptions::new().write(true).create_new(true).open(target) {
            Ok(mut f) => {
                use std::io::Write;
                match f.write_all(content.as_bytes()) {
                    Ok(()) => ok(),
                    Err(e) => fail(e),
                }
            }
            Err(e) => fail(e),
        };
    }
    let tmp = target.with_file_name(format!(
        ".{}.{}.saving",
        target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        std::process::id()
    ));
    if let Err(e) = std::fs::write(&tmp, content) {
        return fail(e);
    }
    match std::fs::rename(&tmp, target) {
        Ok(()) => ok(),
        Err(_) => {
            let _ = std::fs::remove_file(&tmp);
            match std::fs::write(target, content) {
                Ok(()) => ok(),
                Err(e) => fail(e),
            }
        }
    }
}

pub fn list_dir(path: &str) -> serde_json::Value {
    if path.is_empty() || !crate::core::folder_open_to_run(path) {
        return serde_json::json!([]);
    }
    let Ok(rd) = std::fs::read_dir(path) else {
        return serde_json::json!([]);
    };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.ends_with(".saving") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        out.push(serde_json::json!({
            "name": name,
            "isDirectory": meta.is_dir(),
            "size": meta.len(),
            "modifiedAt": ms_of(meta.modified()),
        }));
    }
    serde_json::Value::Array(out)
}

pub fn read_files(paths: &[String]) -> serde_json::Value {
    let out: Vec<serde_json::Value> = paths
        .iter()
        .map(|p| {
            if p.is_empty() || !crate::core::folder_open_to_run(p) {
                return serde_json::Value::Null;
            }
            match std::fs::read_to_string(p) {
                Ok(s) => serde_json::Value::String(s),
                Err(_) => serde_json::Value::Null,
            }
        })
        .collect();
    serde_json::Value::Array(out)
}

pub fn inside_spale(path: &str) -> bool {
    let mut stack: Vec<std::ffi::OsString> = Vec::new();
    for c in Path::new(path).components() {
        match c {
            std::path::Component::ParentDir => { stack.pop(); }
            std::path::Component::CurDir => {}
            other => stack.push(other.as_os_str().to_os_string()),
        }
    }
    stack.iter().any(|c| c.to_string_lossy().eq_ignore_ascii_case(".spale"))
}

pub fn remove(path: &str) -> serde_json::Value {
    if path.is_empty() || !crate::core::folder_open_to_run(path) {
        return refused(path);
    }
    if !inside_spale(path) {
        return serde_json::json!({ "success": false, "error": "swarmRemove only works inside a .spale folder." });
    }
    let p = Path::new(path);
    let Ok(meta) = std::fs::symlink_metadata(p) else {
        return ok();
    };
    let r = if meta.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
    match r {
        Ok(()) => ok(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => ok(),
        Err(e) => fail(e),
    }
}

pub fn copy_file(src: &str, dst: &str) -> serde_json::Value {
    if src.is_empty() || dst.is_empty() || !crate::core::folder_open_to_run(dst) || !crate::core::folder_open_to_run(src) {
        return refused(dst);
    }
    if let Some(parent) = Path::new(dst).parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            return fail(e);
        }
    }
    match std::fs::copy(src, dst) {
        Ok(_) => ok(),
        Err(e) => fail(e),
    }
}

pub fn set_executable(path: &str) -> serde_json::Value {
    if path.is_empty() || !crate::core::folder_open_to_run(path) {
        return refused(path);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        return match std::fs::metadata(path) {
            Ok(meta) => {
                let mut perms = meta.permissions();
                perms.set_mode(perms.mode() | 0o755);
                match std::fs::set_permissions(path, perms) {
                    Ok(()) => ok(),
                    Err(e) => fail(e),
                }
            }
            Err(e) => fail(e),
        };
    }
    #[cfg(not(unix))]
    {
        ok()
    }
}

pub fn process_has_children(pid: i64) -> serde_json::Value {
    if pid <= 0 {
        return serde_json::json!(false);
    }
    serde_json::json!(has_children(pid as u32))
}

#[cfg(windows)]
fn has_children(pid: u32) -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return false;
        };
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut found = false;
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                if entry.th32ParentProcessID == pid && entry.th32ProcessID != pid {
                    found = true;
                    break;
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        found
    }
}

#[cfg(target_os = "linux")]
fn has_children(pid: u32) -> bool {
    let Ok(rd) = std::fs::read_dir("/proc") else { return false };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else { continue };
        let Some(close) = stat.rfind(')') else { continue };
        let mut fields = stat[close + 1..].split_whitespace();
        let _state = fields.next();
        if fields.next().and_then(|p| p.parse::<u32>().ok()) == Some(pid) {
            return true;
        }
    }
    false
}

#[cfg(all(unix, not(target_os = "linux")))]
fn has_children(pid: u32) -> bool {
    std::process::Command::new("pgrep")
        .arg("-P")
        .arg(pid.to_string())
        .output()
        .map(|o| o.status.success() && !o.stdout.is_empty())
        .unwrap_or(false)
}

#[cfg(test)]
pub fn scope_id(workspace_id: &str, seed: u32) -> String {
    let mut h1: u32 = 0xdeadbeef ^ seed;
    let mut h2: u32 = 0x41c6ce57 ^ seed;
    for ch in workspace_id.encode_utf16() {
        let ch = ch as u32;
        h1 = (h1 ^ ch).wrapping_mul(2654435761);
        h2 = (h2 ^ ch).wrapping_mul(1597334677);
    }
    h1 = (h1 ^ (h1 >> 16)).wrapping_mul(2246822507);
    h1 ^= (h2 ^ (h2 >> 13)).wrapping_mul(3266489909);
    h2 = (h2 ^ (h2 >> 16)).wrapping_mul(2246822507);
    h2 ^= (h1 ^ (h1 >> 13)).wrapping_mul(3266489909);
    format!("{:06x}{:08x}", h2 & 2097151, h1)
}

#[cfg(test)]
pub fn swarm_dir(root: &str, scope: &str) -> PathBuf {
    Path::new(root).join(".spale").join("swarms").join(scope)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_id_is_fourteen_hex_digits_and_stable() {
        let a = scope_id("default", 0);
        assert_eq!(a.len(), 14, "{a}");
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()), "{a}");
        assert_eq!(a, scope_id("default", 0));
        assert_ne!(a, scope_id("Default", 0));
        assert_ne!(a, scope_id("default", 1));
    }

    #[test]
    fn scope_id_matches_the_renderer() {
        assert_eq!(scope_id("default", 0), "13158eb7985464");
        assert_eq!(scope_id("", 0), "0bdcb81aee8d83");
        assert_eq!(scope_id("ws-1", 0), "1a9e349d3b02d7");
    }

    #[test]
    fn remove_refuses_anything_outside_dot_spale() {
        assert!(inside_spale(r"D:\proj\.spale\swarms\abc\nudges"));
        assert!(inside_spale("/home/me/proj/.spale/swarms/abc"));
        assert!(!inside_spale(r"D:\proj\src\.spalex"));
        assert!(!inside_spale("/home/me/proj"));
        assert!(!inside_spale(r"D:\proj\.spale-not"));
    }

    #[test]
    fn swarm_dir_has_the_renderers_shape() {
        let p = swarm_dir("/r", "abc");
        assert!(p.ends_with(Path::new(".spale").join("swarms").join("abc")));
    }

    #[test]
    fn a_process_with_no_children_says_so() {
        assert!(!has_children(u32::MAX - 7));
        assert_eq!(process_has_children(0), serde_json::json!(false));
        assert_eq!(process_has_children(-1), serde_json::json!(false));
    }

    #[test]
    fn this_test_process_is_somebodys_child() {
        #[cfg(target_os = "linux")]
        {
            let stat = std::fs::read_to_string("/proc/self/stat").unwrap();
            let close = stat.rfind(')').unwrap();
            let ppid: u32 = stat[close + 1..].split_whitespace().nth(1).unwrap().parse().unwrap();
            assert!(has_children(ppid));
        }
        #[cfg(windows)]
        {
            let mut child = std::process::Command::new("cmd")
                .args(["/C", "ping -n 3 127.0.0.1 >nul"])
                .spawn()
                .expect("spawn cmd");
            std::thread::sleep(std::time::Duration::from_millis(300));
            assert!(has_children(std::process::id()));
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
