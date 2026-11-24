use crate::core;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};


fn has_spalestudio_pkg(dir: &Path) -> bool {
    let pkg = dir.join("package.json");
    let Ok(text) = std::fs::read_to_string(pkg) else { return false };
    serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|v| v.get("name").and_then(|n| n.as_str()).map(String::from))
        .as_deref()
        == Some("spalestudio")
}

pub(crate) fn log_directory_path() -> PathBuf {
    if let Ok(cwd) = std::env::current_dir() {
        let mut d = cwd.as_path();
        for _ in 0..6 {
            if has_spalestudio_pkg(d) && !d.to_string_lossy().contains("app.asar") {
                return d.join("agent-logs");
            }
            match d.parent() {
                Some(p) => d = p,
                None => break,
            }
        }
    }
    core::user_data_path().join("agent-logs")
}

pub fn log_dir() -> PathBuf {
    let chosen = log_directory_path();
    let _ = std::fs::create_dir_all(&chosen);
    chosen
}

fn inside_log_dir(full: &Path) -> bool {
    let dir = core::real_resolve_public(&log_dir().to_string_lossy());
    let target = core::real_resolve_public(&full.to_string_lossy());
    target != dir && core::contains_public(&dir, &target)
}

fn ms_of(t: std::io::Result<std::time::SystemTime>) -> i64 {
    t.ok()
        .and_then(|x| x.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn log_list() -> Value {
    let dir = log_dir();
    let Ok(entries) = std::fs::read_dir(&dir) else { return json!([]) };
    let mut out: Vec<Value> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let mut header = json!({});
        let mut entry_count = 0i64;
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            let Ok(obj) = serde_json::from_str::<Value>(line) else { continue };
            if obj.get("__meta__").is_some() {
                header = obj;
            } else {
                entry_count += 1;
            }
        }
        if entry_count == 0 {
            continue;
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
        let g = |k: &str| header.get(k).and_then(|v| v.as_str()).map(String::from);
        out.push(json!({
            "file": path.to_string_lossy(),
            "id": g("id").unwrap_or(name),
            "agentLabel": g("agentLabel").unwrap_or_else(|| "Agent".into()),
            "cwd": g("cwd").unwrap_or_default(),
            "createdAt": header.get("createdAt").and_then(|v| v.as_i64())
                .unwrap_or_else(|| ms_of(meta.created())),
            "updatedAt": ms_of(meta.modified()),
            "entryCount": entry_count,
            "sizeBytes": meta.len(),
        }));
    }
    out.sort_by(|a, b| {
        b["updatedAt"].as_i64().unwrap_or(0).cmp(&a["updatedAt"].as_i64().unwrap_or(0))
    });
    Value::Array(out)
}

pub fn log_read(file: &str) -> Value {
    let full = PathBuf::from(file);
    if !inside_log_dir(&full) {
        return Value::Null;
    }
    let Ok(meta) = std::fs::metadata(&full) else { return Value::Null };
    let Ok(text) = std::fs::read_to_string(&full) else { return Value::Null };
    let mut header = json!({});
    let mut entries: Vec<Value> = Vec::new();
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let Ok(obj) = serde_json::from_str::<Value>(line) else { continue };
        if obj.get("__meta__").is_some() {
            header = obj;
        } else if obj.get("text").is_some() {
            entries.push(obj);
        }
    }
    let name = full.file_name().unwrap_or_default().to_string_lossy().to_string();
    let g = |k: &str| header.get(k).and_then(|v| v.as_str()).map(String::from);
    json!({
        "meta": {
            "file": full.to_string_lossy(),
            "id": g("id").unwrap_or(name),
            "agentLabel": g("agentLabel").unwrap_or_else(|| "Agent".into()),
            "cwd": g("cwd").unwrap_or_default(),
            "createdAt": header.get("createdAt").and_then(|v| v.as_i64())
                .unwrap_or_else(|| ms_of(meta.created())),
            "updatedAt": ms_of(meta.modified()),
            "entryCount": entries.len(),
            "sizeBytes": meta.len(),
        },
        "entries": entries,
    })
}

pub fn log_delete(file: &str) -> Value {
    let full = PathBuf::from(file);
    if !inside_log_dir(&full) {
        return json!({ "ok": false });
    }
    json!({ "ok": std::fs::remove_file(&full).is_ok() })
}

pub fn log_clear_all() -> Value {
    let dir = log_dir();
    let mut removed = 0;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("jsonl")
                && std::fs::remove_file(&p).is_ok()
            {
                removed += 1;
            }
        }
    }
    json!({ "ok": true, "removed": removed })
}

pub fn log_reveal() -> Value {
    let dir = log_dir();
    reveal_in_explorer(&dir);
    Value::Null
}

pub fn log_get_dir() -> Value {
    json!(log_dir().to_string_lossy())
}

pub fn reveal_in_explorer(dir: &Path) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = std::process::Command::new("explorer.exe")
        .arg(dir)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}


pub fn claude_cli_path() -> String {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    for target in ["claude.exe", "claude.cmd"] {
        if let Ok(out) = std::process::Command::new("where")
            .arg(target)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(first) = text.lines().next().map(str::trim).filter(|s| !s.is_empty()) {
                if Path::new(first).is_file() {
                    return first.to_string();
                }
            }
        }
    }

    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let roaming = std::env::var("APPDATA").unwrap_or_default();
    let mut candidates: Vec<PathBuf> = vec![PathBuf::from(r"C:\Program Files\nodejs\claude.cmd")];
    if !local.is_empty() {
        candidates.push(Path::new(&local).join("Programs").join("claude-code").join("bin").join("claude.exe"));
        candidates.push(Path::new(&local).join("Programs").join("claude-code").join("bin").join("claude.cmd"));
    }
    if !roaming.is_empty() {
        candidates.push(Path::new(&roaming).join("npm").join("claude.cmd"));
    }
    if !home.is_empty() {
        candidates.push(Path::new(&home).join("AppData").join("Roaming").join("npm").join("claude.cmd"));
        candidates.push(Path::new(&home).join(".local").join("bin").join("claude.exe"));
        candidates.push(Path::new(&home).join(".bun").join("bin").join("claude.exe"));
    }
    for p in candidates {
        if p.is_file() {
            return p.to_string_lossy().to_string();
        }
    }
    "claude.cmd".to_string()
}

pub fn claude_resource_context(cli: &Path, args: &[String], cwd: &Path, variant: &str) -> crate::provider_resources::ContextInput {
    crate::provider_resources::adapter_context("claude", cli, args, cwd, variant)
}

fn parse_version(text: &str) -> Option<String> {
    let bytes: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            let mut dots = 0;
            let mut j = i;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == '.') {
                if bytes[j] == '.' {
                    dots += 1;
                }
                j += 1;
            }
            if dots >= 2 {
                return Some(bytes[start..j].iter().collect::<String>().trim_end_matches('.').to_string());
            }
            i = j;
        } else {
            i += 1;
        }
    }
    text.lines().next().map(|l| l.trim().to_string()).filter(|s| !s.is_empty())
}

const DETECT_TIMEOUT_MS: u64 = 8000;

pub fn claude_detect() -> Value {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Ok(_installation)=crate::automation_cli_install::probe_guard("claude") else {
        return json!({"status":"not-detected","message":"Claude installation is active or requires recovery; detection was not run."});
    };
    let cli = claude_cli_path();
    let mut command=std::process::Command::new(&cli);
    command.arg("--version").creation_flags(CREATE_NO_WINDOW);
    let out=match crate::managed_process::run_provider_probe(command,None,std::time::Duration::from_millis(DETECT_TIMEOUT_MS),256*1024,"claude") {
        Ok(out)=>out,
        Err(error)=>return json!({"status":"not-detected","message":format!("Claude Code CLI detection did not complete: {error}")}),
    };
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    match parse_version(&text) {
        Some(version) => json!({
            "status": "connected",
            "message": "Claude Code CLI detected.",
            "version": version,
        }),
        None => json!({ "status": "connected", "message": "Claude Code CLI detected." }),
    }
}


const MAX_TITLE: usize = 120;
const HEAD_BYTES: usize = 64 * 1024;
const MAX_SESSIONS: usize = 500;

fn projects_root() -> PathBuf {
    PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
        .join(".claude")
        .join("projects")
}

fn is_transcript(path: &Path) -> bool {
    if path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase())
        != Some("jsonl".into())
    {
        return false;
    }
    let root = core::real_resolve_public(&projects_root().to_string_lossy());
    let target = core::real_resolve_public(&path.to_string_lossy());
    core::contains_public(&root, &target)
}

fn decode_project_dir(segment: &str) -> String {
    let chars: Vec<char> = segment.chars().collect();
    if chars.len() > 3 && chars[0].is_ascii_alphabetic() && chars[1] == '-' && chars[2] == '-' {
        let rest: String = chars[3..].iter().collect();
        return format!("{}:\\{}", chars[0], rest.replace('-', "\\"));
    }
    let s = segment.strip_prefix('-').map(|r| format!("/{r}")).unwrap_or_else(|| segment.to_string());
    s.replace('-', "/")
}

fn clean_title(value: &str) -> String {
    let replaced: String = value
        .chars()
        .map(|c| if c.is_control() || ('\u{7f}'..='\u{9f}').contains(&c) { ' ' } else { c })
        .collect();
    let collapsed = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(MAX_TITLE).collect()
}

fn read_head(path: &Path) -> (String, String) {
    use std::io::Read;
    let mut title = String::new();
    let mut cwd = String::new();
    let Ok(mut f) = std::fs::File::open(path) else { return (title, cwd) };
    let mut buf = vec![0u8; HEAD_BYTES];
    let read = f.read(&mut buf).unwrap_or(0);
    let text = String::from_utf8_lossy(&buf[..read]).to_string();
    let mut lines: Vec<&str> = text.split('\n').collect();
    if !text.ends_with('\n') {
        lines.pop();
    }
    for line in lines {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(line) else { continue };
        if cwd.is_empty() {
            if let Some(c) = entry.get("cwd").and_then(|v| v.as_str()) {
                cwd = clean_title(c);
            }
        }
        if title.is_empty() {
            if entry.get("type").and_then(|v| v.as_str()) != Some("user")
                || entry.get("isMeta").and_then(|v| v.as_bool()).unwrap_or(false)
            {
                continue;
            }
            let content = entry.get("message").and_then(|m| m.get("content"));
            let raw = match content {
                Some(Value::String(s)) => Some(s.clone()),
                Some(Value::Array(items)) => items
                    .iter()
                    .find(|c| c.get("type").and_then(|t| t.as_str()) == Some("text"))
                    .and_then(|c| c.get("text").and_then(|t| t.as_str()).map(String::from)),
                _ => None,
            };
            let candidate = clean_title(&raw.unwrap_or_default());
            if candidate.is_empty() || candidate.starts_with('<') || candidate.starts_with('/') {
                continue;
            }
            title = candidate;
        }
        if !title.is_empty() && !cwd.is_empty() {
            break;
        }
    }
    (title, cwd)
}

pub fn claude_sessions() -> Value {
    let root = projects_root();
    let Ok(dirs) = std::fs::read_dir(&root) else {
        return json!([]);
    };
    let project_dirs: Vec<String> = dirs
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();

    let mut out: Vec<(String, String, i64, u64)> = Vec::new();
    for dir in &project_dirs {
        let abs = root.join(dir);
        let Ok(files) = std::fs::read_dir(&abs) else { continue };
        for f in files.flatten() {
            let p = f.path();
            if p.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase())
                != Some("jsonl".into())
            {
                continue;
            }
            let Ok(meta) = f.metadata() else { continue };
            if !meta.is_file() || meta.len() == 0 {
                continue;
            }
            let id = p.file_stem().unwrap_or_default().to_string_lossy().to_string();
            out.push((id, decode_project_dir(dir), ms_of(meta.modified()), meta.len()));
        }
    }
    out.sort_by(|a, b| b.2.cmp(&a.2));
    out.truncate(MAX_SESSIONS);

    let list: Vec<Value> = out
        .into_iter()
        .map(|(id, project_path, modified, size)| {
            let mut path_out = project_path.clone();
            let mut title = String::new();
            if let Some(dir) = project_dirs.iter().find(|d| decode_project_dir(d) == project_path) {
                let file = root.join(dir).join(format!("{id}.jsonl"));
                if is_transcript(&file) {
                    let (t, c) = read_head(&file);
                    title = t;
                    if !c.is_empty() {
                        path_out = c;
                    }
                }
            }
            json!({
                "id": id,
                "projectPath": path_out,
                "title": title,
                "modifiedMs": modified,
                "sizeBytes": size,
            })
        })
        .collect();
    Value::Array(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_folder_name_decodes_back_to_a_path() {
        assert_eq!(decode_project_dir("D--demo"), r"D:\demo");
        assert_eq!(decode_project_dir("D--projects-demo-upload-time"), r"D:\projects\demo\upload\time");
    }

    #[test]
    fn a_title_cannot_carry_an_escape_into_the_page() {
        let nasty = "hello\u{1b}[2Jworld\u{7}";
        let clean = clean_title(nasty);
        assert!(!clean.contains('\u{1b}'), "{clean}");
        assert!(!clean.contains('\u{7}'), "{clean}");
        assert!(clean.contains("hello") && clean.contains("world"));
    }

    #[test]
    fn a_title_is_bounded() {
        let long = "x".repeat(500);
        assert_eq!(clean_title(&long).chars().count(), MAX_TITLE);
    }

    #[test]
    fn only_transcripts_under_the_projects_root_are_readable() {
        let home = std::env::var("USERPROFILE").unwrap();
        assert!(!is_transcript(Path::new(&format!(r"{home}\.claude\.credentials.json"))));
        assert!(!is_transcript(Path::new(&format!(r"{home}\.claude\settings.json"))));
        assert!(!is_transcript(Path::new(&format!(r"{home}\.claude\history.jsonl"))));
        assert!(!is_transcript(Path::new(&format!(r"{home}\.claude\projects\..\..\secret.jsonl"))));
        assert!(!is_transcript(Path::new(r"C:\Windows\System32\drivers\etc\hosts")));
    }

    #[test]
    fn a_version_is_pulled_out_of_whatever_the_cli_prints() {
        assert_eq!(parse_version("1.2.3 (Claude Code)").as_deref(), Some("1.2.3"));
        assert_eq!(parse_version("claude 0.14.7-beta").as_deref(), Some("0.14.7"));
        assert_eq!(parse_version("some banner\nmore").as_deref(), Some("some banner"));
    }
}
