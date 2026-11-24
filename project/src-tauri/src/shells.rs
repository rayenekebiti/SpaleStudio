use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

const WSL_LIST_TIMEOUT_MS: u64 = 2_000;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, PartialEq)]
pub struct Shell {
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: &'static str,
    pub is_default: bool,
    pub distro: Option<String>,
}

fn to_json(s: &Shell) -> serde_json::Value {
    serde_json::json!({
        "id": s.id,
        "name": s.name,
        "path": s.path,
        "kind": s.kind,
        "isDefault": s.is_default,
        "distro": s.distro,
    })
}

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from).filter(|p| !p.as_os_str().is_empty())
}

fn first_existing(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find(|p| p.is_file())
}

fn find_on_path(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe)).find(|p| p.is_file())
}

fn same_file(a: &str, b: &str) -> bool {
    a.replace('/', "\\").eq_ignore_ascii_case(&b.replace('/', "\\"))
}

pub fn detect() -> Vec<Shell> {
    let mut out: Vec<Shell> = Vec::new();

    let default_shell = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into());

    let system32 = env_dir("SystemRoot")
        .or_else(|| env_dir("windir"))
        .unwrap_or_else(|| PathBuf::from("C:\\Windows"))
        .join("System32");

    if let Some(p) = first_existing(vec![system32.join("WindowsPowerShell\\v1.0\\powershell.exe")]) {
        let path = p.to_string_lossy().to_string();
        out.push(Shell {
            id: "powershell".into(),
            name: "Windows PowerShell".into(),
            is_default: same_file(&path, &default_shell),
            path,
            kind: "powershell",
            distro: None,
        });
    }

    {
        let mut candidates = Vec::new();
        for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Some(pf) = env_dir(var) {
                candidates.push(pf.join("PowerShell\\7\\pwsh.exe"));
                candidates.push(pf.join("PowerShell\\7-preview\\pwsh.exe"));
            }
        }
        let found = first_existing(candidates).or_else(|| find_on_path("pwsh.exe"));
        if let Some(p) = found {
            let path = p.to_string_lossy().to_string();
            out.push(Shell {
                id: "pwsh".into(),
                name: "PowerShell 7".into(),
                is_default: same_file(&path, &default_shell),
                path,
                kind: "pwsh",
                distro: None,
            });
        }
    }

    {
        let comspec = env_dir("COMSPEC").filter(|p| p.is_file()).unwrap_or_else(|| system32.join("cmd.exe"));
        if comspec.is_file() {
            let path = comspec.to_string_lossy().to_string();
            out.push(Shell {
                id: "cmd".into(),
                name: "Command Prompt".into(),
                is_default: same_file(&path, &default_shell),
                path,
                kind: "cmd",
                distro: None,
            });
        }
    }

    {
        let mut candidates = Vec::new();
        for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Some(pf) = env_dir(var) {
                candidates.push(pf.join("Git\\bin\\bash.exe"));
            }
        }
        if let Some(local) = env_dir("LOCALAPPDATA") {
            candidates.push(local.join("Programs\\Git\\bin\\bash.exe"));
        }
        if let Some(p) = first_existing(candidates) {
            let path = p.to_string_lossy().to_string();
            out.push(Shell {
                id: "git-bash".into(),
                name: "Git Bash".into(),
                is_default: same_file(&path, &default_shell),
                path,
                kind: "git-bash",
                distro: None,
            });
        }
    }

    let wsl_exe = system32.join("wsl.exe");
    if wsl_exe.is_file() {
        let wsl_path = wsl_exe.to_string_lossy().to_string();
        for distro in wsl_distros(&wsl_exe) {
            out.push(Shell {
                id: format!("wsl:{distro}"),
                name: format!("{distro} (WSL)"),
                path: wsl_path.clone(),
                kind: "wsl",
                is_default: false,
                distro: Some(distro),
            });
        }
    }

    out
}

pub fn detect_json() -> serde_json::Value {
    serde_json::Value::Array(detect().iter().map(to_json).collect())
}

fn wsl_distros(wsl_exe: &Path) -> Vec<String> {
    let mut cmd = Command::new(wsl_exe);
    cmd.args(["-l", "-q"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let Ok(mut child) = cmd.spawn() else { return Vec::new() };
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        return Vec::new();
    };
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    match rx.recv_timeout(Duration::from_millis(WSL_LIST_TIMEOUT_MS)) {
        Ok(buf) => {
            let _ = child.wait();
            decode_wsl_list(&buf)
        }
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            Vec::new()
        }
    }
}

pub fn decode_wsl_list(bytes: &[u8]) -> Vec<String> {
    if bytes.is_empty() {
        return Vec::new();
    }
    let has_bom = bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE;
    let looks_utf16 = has_bom || bytes.iter().skip(1).step_by(2).take(16).any(|b| *b == 0);
    let text = if looks_utf16 {
        let body = if has_bom { &bytes[2..] } else { bytes };
        let units: Vec<u16> = body
            .chunks(2)
            .filter(|c| c.len() == 2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).to_string()
    };
    text.lines()
        .map(|l| l.trim_matches(|c: char| c == '\0' || c == '\r' || c.is_whitespace()))
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect()
}


pub fn quote_pwsh(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

pub fn quote_cmd(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

#[allow(dead_code)]
pub fn quote_posix(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

pub fn elevated_args(shell_id: &str, cwd: &str) -> Option<(&'static str, String)> {
    match shell_id {
        "cmd" => Some(("cmd", format!("/k cd /d {}", quote_cmd(cwd)))),
        "powershell" | "pwsh" => Some((
            if shell_id == "pwsh" { "pwsh" } else { "powershell" },
            format!("-NoExit -Command Set-Location -LiteralPath {}", quote_pwsh(cwd)),
        )),
        _ => None,
    }
}

pub fn open_elevated(shell_id: &str, cwd: &str) -> Result<serde_json::Value, String> {
    let Some((kind, params)) = elevated_args(shell_id, cwd) else {
        return Err("Run as administrator is available for PowerShell and Command Prompt only.".into());
    };
    let exe = detect()
        .into_iter()
        .find(|s| s.id == kind)
        .map(|s| s.path)
        .ok_or_else(|| format!("{kind} is not installed on this machine."))?;
    let dir = if Path::new(cwd).is_dir() { Some(cwd) } else { None };
    shell_execute_runas(&exe, &params, dir)?;
    Ok(serde_json::json!({ "ok": true, "file": exe }))
}

#[cfg(windows)]
fn shell_execute_runas(exe: &str, params: &str, dir: Option<&str>) -> Result<(), String> {
    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }
    const SW_SHOWNORMAL: i32 = 1;
    let op = wide("runas");
    let file = wide(exe);
    let args = wide(params);
    let dir_w = dir.map(wide);
    let r = unsafe {
        ShellExecuteW(
            0,
            op.as_ptr(),
            file.as_ptr(),
            args.as_ptr(),
            dir_w.as_ref().map(|d| d.as_ptr()).unwrap_or(std::ptr::null()),
            SW_SHOWNORMAL,
        )
    };
    if r > 32 {
        Ok(())
    } else if r == 5 {
        Err("The administrator prompt was declined.".into())
    } else {
        Err(format!("Windows could not start the elevated console (code {r})."))
    }
}

#[cfg(not(windows))]
fn shell_execute_runas(_exe: &str, _params: &str, _dir: Option<&str>) -> Result<(), String> {
    Err("Run as administrator is a Windows feature.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utf16le(s: &str, bom: bool) -> Vec<u8> {
        let mut out = Vec::new();
        if bom {
            out.extend_from_slice(&[0xFF, 0xFE]);
        }
        for u in s.encode_utf16() {
            out.extend_from_slice(&u.to_le_bytes());
        }
        out
    }

    #[test]
    fn wsl_list_decodes_utf16_with_bom() {
        let bytes = utf16le("Ubuntu\r\nDebian\r\ndocker-desktop\r\n", true);
        assert_eq!(decode_wsl_list(&bytes), vec!["Ubuntu", "Debian", "docker-desktop"]);
    }

    #[test]
    fn wsl_list_decodes_utf16_without_bom() {
        let bytes = utf16le("Ubuntu-22.04\r\n", false);
        assert_eq!(decode_wsl_list(&bytes), vec!["Ubuntu-22.04"]);
    }

    #[test]
    fn wsl_list_read_as_utf8_would_be_garbage_but_is_not() {
        let bytes = utf16le("Ubuntu\r\n", true);
        let names = decode_wsl_list(&bytes);
        assert_eq!(names.len(), 1);
        assert!(!names[0].contains('\0'));
    }

    #[test]
    fn wsl_list_accepts_plain_utf8_and_blank_lines() {
        assert_eq!(decode_wsl_list(b"Ubuntu\n\n  \nkali-linux\n"), vec!["Ubuntu", "kali-linux"]);
        assert!(decode_wsl_list(b"").is_empty());
        assert!(decode_wsl_list(&[0xFF, 0xFE]).is_empty());
    }

    #[test]
    fn wsl_list_keeps_non_ascii_names() {
        let bytes = utf16le("Ubuntu-\u{00e9}\r\n", true);
        assert_eq!(decode_wsl_list(&bytes), vec!["Ubuntu-\u{00e9}"]);
    }

    #[test]
    fn pwsh_quoting_doubles_single_quotes() {
        assert_eq!(quote_pwsh("D:\\work"), "'D:\\work'");
        assert_eq!(quote_pwsh("D:\\it's here"), "'D:\\it''s here'");
    }

    #[test]
    fn cmd_quoting_wraps_in_double_quotes() {
        assert_eq!(quote_cmd("D:\\My Work"), "\"D:\\My Work\"");
        assert_eq!(quote_cmd("a\"b"), "\"a\"\"b\"");
    }

    #[test]
    fn posix_quoting_escapes_single_quotes() {
        assert_eq!(quote_posix("/home/me/x"), "'/home/me/x'");
        assert_eq!(quote_posix("it's"), "'it'\\''s'");
    }

    #[test]
    fn elevated_args_open_in_the_folder() {
        assert_eq!(
            elevated_args("cmd", "D:\\My Work"),
            Some(("cmd", "/k cd /d \"D:\\My Work\"".to_string()))
        );
        assert_eq!(
            elevated_args("powershell", "D:\\it's"),
            Some(("powershell", "-NoExit -Command Set-Location -LiteralPath 'D:\\it''s'".to_string()))
        );
        assert_eq!(elevated_args("pwsh", "C:\\").map(|a| a.0), Some("pwsh"));
        assert_eq!(elevated_args("git-bash", "C:\\"), None);
        assert_eq!(elevated_args("wsl:Ubuntu", "C:\\"), None);
    }
}
