use crate::core;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};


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


pub fn list_names(dir: &str) -> Result<serde_json::Value, String> {
    if !core::is_inside_trusted(dir) {
        return Err("That folder is not one you have trusted.".into());
    }
    let rd = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
    let names: Vec<serde_json::Value> = rd
        .filter_map(Result::ok)
        .map(|e| serde_json::json!(e.file_name().to_string_lossy()))
        .collect();
    Ok(serde_json::Value::Array(names))
}

const BINARY_EXTENSIONS: [&str; 42] = [
    "png", "jpg", "jpeg", "gif", "bmp", "ico", "webp", "svg", "avif",
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
    "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso", "cab", "tgz",
    "exe", "dll", "so", "dylib",
    "mp3", "mp4", "avi", "mkv", "wav", "flac",
    "ttf", "otf", "woff", "woff2",
    "class", "bin",
];

const MAX_TEXT_SIZE: u64 = 10 * 1024 * 1024;

pub fn read_file(path: &str) -> Result<serde_json::Value, String> {
    if !core::is_inside_trusted(path) {
        return Err("That file is not inside a folder you have trusted.".into());
    }
    read_file_contents(path)
}

fn read_file_contents(path: &str) -> Result<serde_json::Value, String> {
    use base64::Engine;
    use std::io::Read;

    let meta = std::fs::metadata(path).map_err(|e| format!("Failed to read file: {e}"))?;
    let size = meta.len();
    let modified_at = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let ext = std::path::Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    if BINARY_EXTENSIONS.contains(&ext.as_str()) {
        let bytes = std::fs::read(path).map_err(|e| format!("Failed to read file: {e}"))?;
        return Ok(serde_json::json!({
            "content": base64::engine::general_purpose::STANDARD.encode(&bytes),
            "encoding": "base64",
            "size": size,
            "modifiedAt": modified_at,
            "path": path,
            "isBinary": true,
        }));
    }

    let content = if size > MAX_TEXT_SIZE {
        let mut file = std::fs::File::open(path).map_err(|e| format!("Failed to read file: {e}"))?;
        let mut buf = vec![0u8; 1024 * 1024];
        let read = file.read(&mut buf).map_err(|e| format!("Failed to read file: {e}"))?;
        buf.truncate(read);
        String::from_utf8_lossy(&buf).into_owned()
    } else {
        let bytes = std::fs::read(path).map_err(|e| format!("Failed to read file: {e}"))?;
        String::from_utf8_lossy(&bytes).into_owned()
    };

    Ok(serde_json::json!({
        "content": content,
        "encoding": "utf-8",
        "size": size,
        "modifiedAt": modified_at,
        "path": path,
        "isBinary": false,
    }))
}

fn external_handler_command() -> Result<Command, String> {
    #[cfg(windows)] {
        use std::os::windows::ffi::OsStringExt;
        use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
        let mut buffer=vec![0u16;32768];
        let length=unsafe{GetSystemDirectoryW(Some(&mut buffer))} as usize;
        if length==0 || length>=buffer.len(){return Err("The Windows system directory is unavailable.".into());}
        let system=PathBuf::from(std::ffi::OsString::from_wide(&buffer[..length]));
        let mut handler=system.join("url.dll").into_os_string();handler.push(",FileProtocolHandler");
        let mut command=Command::new(system.join("rundll32.exe"));command.arg(handler);
        Ok(hidden(command))
    }
    #[cfg(not(windows))] {Err("External file viewing is supported on Windows only.".into())}
}
pub fn open_external(path: &str) -> Result<serde_json::Value, String> {
    if !core::is_inside_trusted(path) {
        return Err("That path is not inside a folder you have trusted.".into());
    }
    external_handler_command()?
        .arg(path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!(true))
}

pub fn reveal(path: &str) -> Result<serde_json::Value, String> {
    if !core::is_inside_trusted(path) {
        return Err("That path is not inside a folder you have trusted.".into());
    }
    Command::new("explorer.exe")
        .arg(format!("/select,{path}"))
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!(true))
}


const GIT_ACTION_TIMEOUT_MS: u64 = 600_000;
const GIT_READ_TIMEOUT_MS: u64 = 20_000;

struct GitOut {
    ok: bool,
    stdout: Vec<u8>,
    stderr: String,
}

fn run_git(root: Option<&str>, args: &[&str], timeout_ms: u64) -> Result<GitOut, String> {
    use std::io::Read;
    use std::process::Stdio;

    let mut c = hidden(Command::new("git"));
    if let Some(r) = root {
        c.arg("-C").arg(r);
    }
    c.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0");
    let mut child = c.spawn().map_err(|e| format!("git could not be started: {e}"))?;

    let mut so = child.stdout.take();
    let mut se = child.stderr.take();
    let t_out = std::thread::spawn(move || {
        let mut v = Vec::new();
        if let Some(mut s) = so.take() {
            let _ = s.read_to_end(&mut v);
        }
        v
    });
    let t_err = std::thread::spawn(move || {
        let mut v = Vec::new();
        if let Some(mut s) = se.take() {
            let _ = s.read_to_end(&mut v);
        }
        v
    });

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut poll_ms = 2u64;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(poll_ms));
                poll_ms = (poll_ms * 2).min(25);
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    if status.is_none() {
        return Err(format!("git timed out after {} ms: git {}", timeout_ms, args.join(" ")));
    }
    let stdout = t_out.join().unwrap_or_default();
    let stderr = String::from_utf8_lossy(&t_err.join().unwrap_or_default())
        .trim()
        .to_string();
    match status {
        Some(s) => Ok(GitOut { ok: s.success(), stdout, stderr }),
        None => {
            let verb = args
                .iter()
                .find(|a| !a.starts_with('-') && a.chars().all(|c| c.is_ascii_alphabetic() || c == '-'))
                .copied()
                .unwrap_or("");
            Err(format!("git {verb} did not finish within {} s", timeout_ms / 1000))
        }
    }
}

fn git(args: &[&str], cwd: Option<&str>) -> Result<String, String> {
    let out = run_git(cwd, args, GIT_ACTION_TIMEOUT_MS)?;
    if !out.ok {
        return Err(out.stderr);
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn git_read(root: &str, args: &[&str]) -> Result<String, String> {
    let out = run_git(Some(root), args, GIT_READ_TIMEOUT_MS)?;
    if !out.ok {
        return Err(if out.stderr.is_empty() {
            format!("git {} failed", args.first().copied().unwrap_or(""))
        } else {
            out.stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub fn is_repo(dir: &str) -> serde_json::Value {
    if !core::is_inside_trusted(dir) {
        return serde_json::json!(false);
    }
    serde_json::json!(git(&["rev-parse", "--is-inside-work-tree"], Some(dir))
        .map(|s| s.trim() == "true")
        .unwrap_or(false))
}

pub fn get_config(key: &str) -> serde_json::Value {
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_') {
        return serde_json::json!("");
    }
    serde_json::json!(git(&["config", "--global", "--get", key], None)
        .map(|s| s.trim().to_string())
        .unwrap_or_default())
}

pub fn get_status(repo: &str) -> serde_json::Value {
    if !core::is_inside_trusted(repo) {
        return serde_json::Value::Null;
    }
    let Ok(root) = git(&["rev-parse", "--show-toplevel"], Some(repo)) else {
        return serde_json::Value::Null;
    };
    let root = root.trim().replace('/', "\\");
    let Ok(text) = git(&["status", "--porcelain=v2", "--branch", "-z", "-uall"], Some(repo)) else {
        return serde_json::Value::Null;
    };

    let mut branch = String::new();
    let (mut ahead, mut behind) = (0i64, 0i64);
    let mut files = Vec::new();
    let mut conflicts = false;
    let (mut has_commits, mut has_upstream) = (false, false);

    for rec in text.split('\0').filter(|r| !r.is_empty()) {
        if let Some(rest) = rec.strip_prefix("# branch.head ") {
            branch = rest.trim().to_string();
        } else if let Some(rest) = rec.strip_prefix("# branch.oid ") {
            has_commits = rest.trim() != "(initial)";
        } else if rec.starts_with("# branch.upstream ") {
            has_upstream = true;
        } else if let Some(rest) = rec.strip_prefix("# branch.ab ") {
            for part in rest.split_whitespace() {
                if let Some(n) = part.strip_prefix('+') {
                    ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    behind = n.parse().unwrap_or(0);
                }
            }
        } else if rec.starts_with("1 ") || rec.starts_with("2 ") {
            let mut it = rec.splitn(9, ' ');
            let _ = it.next();
            let xy = it.next().unwrap_or("..").to_string();
            let path = it.last().unwrap_or("").to_string();
            let staged = xy.chars().next().unwrap_or('.') != '.';
            files.push(serde_json::json!({
                "path": path.clone(),
                "name": path.rsplit('/').next().unwrap_or(&path),
                "status": xy,
                "area": if staged { "staged" } else { "unstaged" },
                "isSensitive": path_risk(&path) != "none",
                "risk": path_risk(&path),
            }));
        } else if rec.starts_with("u ") {
            conflicts = true;
            let path = rec.rsplit(' ').next().unwrap_or("").to_string();
            files.push(serde_json::json!({
                "path": path.clone(),
                "name": path.rsplit('/').next().unwrap_or(&path),
                "status": "UU", "area": "conflict",
                "isSensitive": path_risk(&path) != "none",
                "risk": path_risk(&path),
            }));
        } else if let Some(p) = rec.strip_prefix("? ") {
            files.push(serde_json::json!({
                "path": p, "name": p.rsplit('/').next().unwrap_or(p),
                "status": "??", "area": "untracked",
                "isSensitive": path_risk(p) != "none",
                "risk": path_risk(p),
            }));
        }
    }

    let mut warnings: Vec<String> = Vec::new();
    if branch == "(detached)" {
        warnings.push("detached HEAD".into());
    }
    if has_commits && !has_upstream {
        warnings.push("upstream not set".into());
    }

    let remotes: Vec<serde_json::Value> = git(&["remote", "-v"], Some(repo))
        .unwrap_or_default()
        .lines()
        .filter(|l| l.ends_with("(fetch)"))
        .filter_map(|l| {
            let mut p = l.split_whitespace();
            let name = p.next()?;
            let url = p.next()?;
            Some(serde_json::json!({ "name": name, "fetchUrl": url, "pushUrl": url }))
        })
        .collect();

    serde_json::json!({
        "root": root,
        "name": Path::new(&root).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        "currentBranch": branch,
        "files": files,
        "remotes": remotes,
        "ahead": ahead,
        "behind": behind,
        "isClean": files.is_empty(),
        "hasConflicts": conflicts,
        "warnings": warnings,
    })
}

pub fn get_branches(repo: &str) -> serde_json::Value {
    if !core::is_inside_trusted(repo) {
        return serde_json::json!([]);
    }
    let current = git(&["rev-parse", "--abbrev-ref", "HEAD"], Some(repo))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let text = git(
        &["for-each-ref", "--format=%(refname:short)\t%(upstream:short)", "refs/heads", "refs/remotes"],
        Some(repo),
    )
    .unwrap_or_default();
    let out: Vec<serde_json::Value> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let mut p = l.split('\t');
            let name = p.next().unwrap_or("").to_string();
            let tracking = p.next().unwrap_or("").to_string();
            serde_json::json!({
                "name": name.clone(),
                "isRemote": name.starts_with("origin/") || name.contains('/') && !name.starts_with("refs/"),
                "isCurrent": name == current,
                "tracking": if tracking.is_empty() { serde_json::Value::Null } else { serde_json::json!(tracking) },
            })
        })
        .collect();
    serde_json::Value::Array(out)
}

pub fn get_log(repo: &str, limit: i64) -> serde_json::Value {
    if !core::is_inside_trusted(repo) {
        return serde_json::json!([]);
    }
    let n = format!("-{}", limit.clamp(1, 500));
    let text = git(
        &[&n, "--no-color", "log", "--format=%H\x1f%h\x1f%an\x1f%ae\x1f%aI\x1f%s\x1f%D"],
        Some(repo),
    )
    .or_else(|_| {
        git(
            &["log", &n, "--no-color", "--format=%H\x1f%h\x1f%an\x1f%ae\x1f%aI\x1f%s\x1f%D"],
            Some(repo),
        )
    })
    .unwrap_or_default();
    let out: Vec<serde_json::Value> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let f: Vec<&str> = l.split('\x1f').collect();
            let at = |i: usize| f.get(i).copied().unwrap_or("").to_string();
            serde_json::json!({
                "hash": at(0), "shortHash": at(1), "author": at(2),
                "email": at(3), "date": at(4), "message": at(5), "refs": at(6),
            })
        })
        .collect();
    serde_json::Value::Array(out)
}

pub fn stash_list(repo: &str) -> serde_json::Value {
    if !core::is_inside_trusted(repo) {
        return serde_json::json!([]);
    }
    let text = git(&["stash", "list", "--format=%gd\x1f%s"], Some(repo)).unwrap_or_default();
    let out: Vec<serde_json::Value> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .enumerate()
        .map(|(i, l)| {
            let mut p = l.split('\x1f');
            let _ref = p.next().unwrap_or("");
            serde_json::json!({ "index": i, "message": p.next().unwrap_or("") })
        })
        .collect();
    serde_json::Value::Array(out)
}


fn action(r: Result<String, String>) -> serde_json::Value {
    match r {
        Ok(out) => serde_json::json!({ "success": true, "output": out.trim(), "warnings": [] }),
        Err(e) => serde_json::json!({ "success": false, "error": e, "warnings": [] }),
    }
}

fn guard(repo: &str) -> Option<serde_json::Value> {
    if core::is_inside_trusted(repo) {
        None
    } else {
        Some(serde_json::json!({
            "success": false,
            "error": "That folder is not one you have trusted."
        }))
    }
}

fn plain_ref(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.contains("..")
        && !name.contains(' ')
        && !name.contains('\0')
        && !name.contains('~')
        && !name.contains('^')
        && !name.contains(':')
}

pub fn add(repo: &str, files: &[String]) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    if files.is_empty() { return serde_json::json!({ "success": true, "output": "" }); }
    let mut args: Vec<&str> = vec!["add", "--"];
    args.extend(files.iter().map(|s| s.as_str()));
    action(git(&args, Some(repo)))
}

pub fn add_all(repo: &str) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    action(git(&["add", "-A"], Some(repo)))
}

pub fn unstage(repo: &str, files: &[String]) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    if files.is_empty() { return serde_json::json!({ "success": true, "output": "" }); }
    let mut args: Vec<&str> = vec!["restore", "--staged", "--"];
    args.extend(files.iter().map(|s| s.as_str()));
    match git(&args, Some(repo)) {
        Ok(out) => serde_json::json!({ "success": true, "output": out.trim(), "warnings": [] }),
        Err(e) if e.contains("could not resolve 'HEAD'") => {
            let mut alt: Vec<&str> = vec!["rm", "--cached", "-q", "--"];
            alt.extend(files.iter().map(|s| s.as_str()));
            action(git(&alt, Some(repo)))
        }
        Err(e) => serde_json::json!({ "success": false, "error": e }),
    }
}

pub fn discard(repo: &str, files: &[String]) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    if files.is_empty() { return serde_json::json!({ "success": true, "output": "" }); }
    let mut args: Vec<&str> = vec!["restore", "--worktree", "--staged", "--source=HEAD", "--"];
    args.extend(files.iter().map(|s| s.as_str()));
    action(git(&args, Some(repo)))
}

pub fn commit(repo: &str, message: &str) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    if message.trim().is_empty() {
        return serde_json::json!({ "success": false, "error": "A commit needs a message." });
    }
    match git(&["commit", "-m", message], Some(repo)) {
        Ok(out) => {
            let hash = git(&["rev-parse", "HEAD"], Some(repo))
                .map(|h| h.trim().to_string())
                .unwrap_or_default();
            serde_json::json!({ "success": true, "output": out.trim(), "hash": hash, "warnings": [] })
        }
        Err(e) => serde_json::json!({ "success": false, "error": e, "warnings": [] }),
    }
}

pub fn init(dir: &str) -> serde_json::Value {
    if let Some(no) = guard(dir) { return no; }
    action(git(&["init"], Some(dir)))
}

pub fn fetch(repo: &str) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    action(git(&["fetch", "--all", "--prune"], Some(repo)))
}

pub fn pull(repo: &str) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    action(git(&["pull", "--ff-only"], Some(repo)))
}

pub fn push(repo: &str, force: bool) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    let args: Vec<&str> = if force {
        vec!["push", "--force-with-lease"]
    } else {
        vec!["push"]
    };
    action(git(&args, Some(repo)))
}

pub fn create_branch(repo: &str, name: &str, checkout: bool) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    if !plain_ref(name) {
        return serde_json::json!({ "success": false, "error": "That is not a usable branch name." });
    }
    let args: Vec<&str> = if checkout { vec!["checkout", "-b", name] } else { vec!["branch", name] };
    action(git(&args, Some(repo)))
}

pub fn delete_branch(repo: &str, name: &str, force: bool) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    if !plain_ref(name) {
        return serde_json::json!({ "success": false, "error": "That is not a usable branch name." });
    }
    action(git(&["branch", if force { "-D" } else { "-d" }, name], Some(repo)))
}

pub fn switch_branch(repo: &str, branch: &str) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    if !plain_ref(branch) {
        return serde_json::json!({ "success": false, "error": "That is not a usable branch name." });
    }
    action(git(&["checkout", branch], Some(repo)))
}

pub fn stash(repo: &str, message: Option<&str>) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    match message.filter(|m| !m.trim().is_empty()) {
        Some(m) => action(git(&["stash", "push", "-m", m], Some(repo))),
        None => action(git(&["stash", "push"], Some(repo))),
    }
}

pub fn stash_pop(repo: &str) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    action(git(&["stash", "pop"], Some(repo)))
}

pub fn remove_remote(repo: &str, name: &str) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    if !plain_ref(name) {
        return serde_json::json!({ "success": false, "error": "That is not a usable remote name." });
    }
    action(git(&["remote", "remove", name], Some(repo)))
}

pub fn add_remote(repo: &str, name: &str, url: &str) -> serde_json::Value {
    if let Some(no) = guard(repo) { return no; }
    if !plain_ref(name) || url.is_empty() || url.starts_with('-') {
        return serde_json::json!({ "success": false, "error": "That is not a usable remote." });
    }
    action(git(&["remote", "add", name, url], Some(repo)))
}

const ALLOWED_CONFIG_KEYS: [&str; 6] = [
    "user.name", "user.email", "init.defaultBranch", "pull.rebase", "push.default", "core.autocrlf",
];

pub fn set_config(key: &str, value: &str) -> serde_json::Value {
    if key.is_empty()
        || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
    {
        return serde_json::json!({ "success": false, "error": "That is not a config key." });
    }
    if !ALLOWED_CONFIG_KEYS.contains(&key) {
        return serde_json::json!({ "success": false, "error": "Config key not allowed" });
    }
    action(git(&["config", "--global", key, value], None))
}

pub fn clone(url: &str, dest: &str) -> serde_json::Value {
    if let Some(no) = guard(dest) { return no; }
    if url.is_empty() || url.starts_with('-') {
        return serde_json::json!({ "success": false, "error": "That is not a usable URL." });
    }
    action(git(&["clone", "--", url, dest], None))
}

pub fn get_diff(repo: &str, file: &str, staged: bool) -> serde_json::Value {
    if !core::is_inside_trusted(repo) {
        return serde_json::Value::Null;
    }
    if is_blocked(file) {
        return serde_json::json!({
            "path": file, "hunks": [], "additions": 0, "deletions": 0,
            "blocked": true, "redacted": false,
            "warnings": [format!("sensitive file, diff withheld: {file}")],
        });
    }
    let mut redacted = false;
    let mut args: Vec<&str> = vec!["diff", "--no-color", "--no-ext-diff", "-U3"];
    if staged {
        args.push("--staged");
    }
    args.push("--");
    args.push(file);
    let Ok(text) = git(&args, Some(repo)).map(|t| drop_blocked(&t).0) else {
        return serde_json::Value::Null;
    };

    let mut hunks: Vec<serde_json::Value> = Vec::new();
    let mut lines: Vec<serde_json::Value> = Vec::new();
    let (mut old_start, mut old_count, mut new_start, mut new_count) = (0i64, 0i64, 0i64, 0i64);
    let (mut old_no, mut new_no) = (0i64, 0i64);
    let (mut additions, mut deletions) = (0i64, 0i64);
    let mut in_hunk = false;
    let mut in_key = false;

    let flush = |hunks: &mut Vec<serde_json::Value>,
                 lines: &mut Vec<serde_json::Value>,
                 os: i64, oc: i64, ns: i64, nc: i64| {
        if !lines.is_empty() {
            hunks.push(serde_json::json!({
                "oldStart": os, "oldCount": oc, "newStart": ns, "newCount": nc,
                "lines": std::mem::take(lines),
            }));
        }
    };

    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("@@ ") {
            flush(&mut hunks, &mut lines, old_start, old_count, new_start, new_count);
            let head = rest.split("@@").next().unwrap_or("");
            let mut parts = head.split_whitespace();
            let parse = |tok: Option<&str>| -> (i64, i64) {
                let t = tok.unwrap_or("").trim_start_matches(['-', '+']);
                let mut it = t.split(',');
                let a = it.next().unwrap_or("0").parse().unwrap_or(0);
                let b = it.next().unwrap_or("1").parse().unwrap_or(1);
                (a, b)
            };
            let (os, oc) = parse(parts.next());
            let (ns, nc) = parse(parts.next());
            old_start = os; old_count = oc; new_start = ns; new_count = nc;
            old_no = os; new_no = ns;
            in_hunk = true;
            continue;
        }
        if !in_hunk {
            continue;
        }
        let (kind, mut content) = match line.chars().next() {
            Some('+') => ("add", &line[1..]),
            Some('-') => ("remove", &line[1..]),
            Some(' ') => ("context", &line[1..]),
            _ => continue,
        };
        let key_start = content.contains("-----BEGIN ") && content.contains("PRIVATE KEY-----");
        let key_end = in_key && content.contains("-----END ");
        if key_start { in_key = true; }
        let hide = in_key || looks_like_secret(content);
        if key_end { in_key = false; }
        if hide {
            redacted = true;
            content = "[redacted]";
        }
        let mut row = serde_json::Map::new();
        row.insert("type".into(), serde_json::json!(kind));
        row.insert("content".into(), serde_json::json!(content));
        match kind {
            "add" => {
                additions += 1;
                row.insert("newLineNumber".into(), serde_json::json!(new_no));
                new_no += 1;
            }
            "remove" => {
                deletions += 1;
                row.insert("oldLineNumber".into(), serde_json::json!(old_no));
                old_no += 1;
            }
            _ => {
                row.insert("oldLineNumber".into(), serde_json::json!(old_no));
                row.insert("newLineNumber".into(), serde_json::json!(new_no));
                old_no += 1;
                new_no += 1;
            }
        }
        lines.push(serde_json::Value::Object(row));
    }
    flush(&mut hunks, &mut lines, old_start, old_count, new_start, new_count);

    let warnings: Vec<String> = if redacted {
        vec!["secret-looking lines were redacted".into()]
    } else {
        Vec::new()
    };
    serde_json::json!({
        "path": file, "hunks": hunks, "additions": additions, "deletions": deletions,
        "blocked": false, "redacted": redacted, "warnings": warnings,
    })
}



pub fn path_risk(path: &str) -> &'static str {
    let lower = path.replace('\\', "/").to_lowercase();
    let segs: Vec<&str> = lower.split('/').filter(|s| !s.is_empty()).collect();
    let Some((name, dirs)) = segs.split_last() else { return "none" };
    let name: &str = name;
    if dirs.iter().any(|d| matches!(*d, ".ssh" | ".gnupg" | ".aws")) {
        return "high";
    }
    if name.starts_with(".env") || name.ends_with(".env") || name == ".flaskenv" {
        let template = [".example", ".sample", ".template", ".dist"]
            .iter()
            .any(|s| name.ends_with(s));
        return if template { "none" } else { "high" };
    }
    let ext = name.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    if matches!(ext, "pem" | "key" | "p12" | "pfx" | "keystore" | "jks" | "ppk") {
        return "high";
    }
    if ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"].iter().any(|p| name.starts_with(p)) {
        return "high";
    }
    if matches!(name, ".npmrc" | ".netrc" | "_netrc" | ".htpasswd" | ".pypirc" | ".git-credentials") {
        return "high";
    }
    if name.starts_with("service-account") && name.ends_with(".json") {
        return "high";
    }
    if name.contains("credentials") || name.contains("secret") || name.contains("token") {
        return "medium";
    }
    "none"
}

fn is_blocked(path: &str) -> bool {
    path_risk(path) == "high"
}


fn run_len(bytes: &[u8], pred: impl Fn(u8) -> bool) -> usize {
    bytes.iter().take_while(|b| pred(**b)).count()
}

fn alnum(b: u8) -> bool {
    b.is_ascii_alphanumeric()
}

fn benign_value(v: &str) -> bool {
    v.starts_with("process.env")
        || v.starts_with("os.environ")
        || v.starts_with("os.getenv")
        || v.starts_with("${")
        || v.starts_with("{{")
        || v.starts_with('<')
        || (v.contains('(')
            && v.chars().next().map(|c| c.is_ascii_alphabetic() || c == '_').unwrap_or(false)
            && v[..v.find('(').unwrap_or(0)].chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.'))
}

fn known_token_prefix(s: &str) -> bool {
    ["sk_live_", "rk_live_", "sk_test_", "github_pat_", "glpat-", "xoxb-", "xoxp-", "xoxa-", "npm_", "AIza", "ya29.", "SG.", "pypi-"]
        .iter()
        .any(|p| s.contains(p))
}

pub fn looks_like_secret(line: &str) -> bool {
    if known_token_prefix(line) {
        return true;
    }
    let b = line.as_bytes();

    for (i, _) in line.match_indices("AKIA") {
        if run_len(&b[i + 4..], |c| c.is_ascii_digit() || c.is_ascii_uppercase()) >= 16 {
            return true;
        }
    }
    for (i, _) in line.match_indices("gh") {
        let kind = b.get(i + 2).copied().unwrap_or(0);
        if matches!(kind, b'p' | b'o' | b'u' | b's' | b'r')
            && b.get(i + 3) == Some(&b'_')
            && run_len(&b[i + 4..], alnum) >= 20
        {
            return true;
        }
    }
    for (i, _) in line.match_indices("sk-") {
        let rest = &b[i + 3..];
        let n = run_len(rest, |c| alnum(c) || c == b'-' || c == b'_');
        if rest[..n]
            .split(|c| *c == b'-')
            .any(|seg| seg.iter().filter(|c| alnum(**c)).count() >= 20)
        {
            return true;
        }
    }
    for (i, _) in line.match_indices("-----BEGIN ") {
        let rest = &line[i + 11..];
        let n = run_len(rest.as_bytes(), |c| c.is_ascii_uppercase() || c == b' ');
        if rest[..n].trim_end().ends_with("PRIVATE KEY") && rest[n..].starts_with("-----") {
            return true;
        }
    }
    for (i, _) in line.match_indices("Bearer ") {
        if run_len(&b[i + 7..], |c| alnum(c) || matches!(c, b'.' | b'_' | b'-')) >= 20 {
            return true;
        }
    }
    for (i, _) in line.match_indices("://") {
        let rest = &b[i + 3..];
        let u = run_len(rest, |c| !matches!(c, b':' | b'/' | b'@' | b' ' | b'\t'));
        if u > 0 && rest.get(u) == Some(&b':') {
            let pw = run_len(&rest[u + 1..], |c| !matches!(c, b'@' | b'/' | b' ' | b'\t'));
            if pw >= 4 && rest.get(u + 1 + pw) == Some(&b'@') {
                return true;
            }
        }
    }
    let lower = line.to_ascii_lowercase();
    let lb = lower.as_bytes();
    let blank = |c: u8| c == b' ' || c == b'\t';
    let quote = |c: u8| c == b'\'' || c == b'"';
    for kw in ["password", "passwd", "secret", "token", "api_key", "api-key", "apikey", "private_key", "access_key", "client_secret"] {
        for (i, _) in lower.match_indices(kw) {
            let mut j = i + kw.len();
            j += run_len(&lb[j..], |c| alnum(c) || c == b'_' || c == b'-');
            if lb.get(j).map_or(false, |c| quote(*c)) {
                j += 1;
            }
            j += run_len(&lb[j..], blank);
            if !matches!(lb.get(j), Some(b':') | Some(b'=')) {
                continue;
            }
            j += 1;
            j += run_len(&lb[j..], blank);
            if lb.get(j).map_or(false, |c| quote(*c)) {
                j += 1;
            }
            let n = run_len(&lb[j..], |c| !quote(c) && !c.is_ascii_whitespace());
            if n >= 8 && !benign_value(&line[j..j + n]) {
                return true;
            }
        }
    }
    false
}

pub fn redact(text: &str) -> (String, bool) {
    let mut out = String::with_capacity(text.len());
    let mut any = false;
    let mut in_key = false;
    for line in text.split_inclusive('\n') {
        let body = line.trim_end_matches(['\n', '\r']);
        let key_start = body.contains("-----BEGIN ") && body.contains("PRIVATE KEY-----");
        let key_end = in_key && body.contains("-----END ");
        if key_start { in_key = true; }
        let hide = in_key || looks_like_secret(body);
        if key_end { in_key = false; }
        if hide {
            any = true;
            let keep = match body.as_bytes().first() {
                Some(b'+') | Some(b'-') | Some(b' ') => &body[..1],
                _ => "",
            };
            out.push_str(keep);
            out.push_str("[redacted]");
            out.push_str(&line[body.len()..]);
        } else {
            out.push_str(line);
        }
    }
    (out, any)
}


const DIFF_MAX_BYTES: usize = 2 * 1024 * 1024;
const DIFF_MAX_LINES: usize = 4000;
const UNTRACKED_MAX_BYTES: u64 = 512 * 1024;

fn floor_char_boundary(s: &str, mut i: usize) -> usize {
    i = i.min(s.len());
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

pub fn cap_diff(text: &str, max_bytes: usize, max_lines: usize) -> (String, bool, Option<String>) {
    let total_lines = text.lines().count();
    if text.len() <= max_bytes && total_lines <= max_lines {
        return (text.to_string(), false, None);
    }
    let mut out = String::new();
    let mut lines = 0usize;
    for line in text.split_inclusive('\n') {
        if lines >= max_lines {
            break;
        }
        if out.len() + line.len() > max_bytes {
            if out.is_empty() {
                let end = floor_char_boundary(line, max_bytes);
                out.push_str(&line[..end]);
                out.push('\n');
            }
            break;
        }
        out.push_str(line);
        lines += 1;
    }
    let why = if lines >= max_lines {
        format!("diff truncated after {lines} of {total_lines} lines")
    } else {
        format!("diff truncated at {} KB of {} KB", out.len() / 1024, text.len() / 1024)
    };
    (out, true, Some(why))
}

struct Chunk {
    paths: Vec<String>,
    text: String,
}

fn push_unique(v: &mut Vec<String>, s: &str) {
    if !v.iter().any(|x| x == s) {
        v.push(s.to_string());
    }
}

fn header_paths(rest: &str) -> Vec<String> {
    if rest.len() >= 5 && (rest.len() - 5) % 2 == 0 {
        let n = (rest.len() - 5) / 2;
        if rest.starts_with("a/")
            && rest.get(2 + n..5 + n) == Some(" b/")
            && rest.get(2..2 + n) == rest.get(5 + n..)
        {
            return vec![rest[2..2 + n].to_string()];
        }
    }
    match rest.rfind(" b/") {
        Some(k) => vec![
            rest[..k].trim_start_matches("a/").to_string(),
            rest[k + 3..].to_string(),
        ],
        None => {
            if rest.len() % 2 == 1 {
                let n = rest.len() / 2;
                if rest.as_bytes()[n] == b' ' && rest[..n] == rest[n + 1..] {
                    return vec![rest[..n].to_string()];
                }
            }
            vec![rest.to_string()]
        }
    }
}

fn split_diff(text: &str) -> Vec<Chunk> {
    let mut chunks: Vec<Chunk> = Vec::new();
    let mut in_header = false;
    for line in text.split_inclusive('\n') {
        let body = line.trim_end_matches(['\n', '\r']);
        if let Some(rest) = body
            .strip_prefix("diff --git ")
            .or_else(|| body.strip_prefix("diff --cc "))
            .or_else(|| body.strip_prefix("diff --combined "))
        {
            chunks.push(Chunk { paths: header_paths(rest), text: String::new() });
            in_header = true;
        } else if chunks.is_empty() {
            chunks.push(Chunk { paths: Vec::new(), text: String::new() });
        }
        let cur = chunks.last_mut().expect("a chunk was just ensured");
        if in_header {
            if body.starts_with("@@") || body.starts_with("Binary files") {
                in_header = false;
            } else if let Some(p) = body
                .strip_prefix("--- a/")
                .or_else(|| body.strip_prefix("+++ b/"))
                .or_else(|| body.strip_prefix("--- ").filter(|p| *p != "/dev/null"))
                .or_else(|| body.strip_prefix("+++ ").filter(|p| *p != "/dev/null"))
                .or_else(|| body.strip_prefix("rename from "))
                .or_else(|| body.strip_prefix("rename to "))
                .or_else(|| body.strip_prefix("copy from "))
                .or_else(|| body.strip_prefix("copy to "))
            {
                push_unique(&mut cur.paths, p);
            }
        }
        cur.text.push_str(line);
    }
    chunks
}

fn drop_blocked(text: &str) -> (String, Vec<String>) {
    let mut out = String::with_capacity(text.len());
    let mut blocked = Vec::new();
    for ch in split_diff(text) {
        let hits: Vec<&String> = ch.paths.iter().filter(|p| is_blocked(p)).collect();
        if hits.is_empty() {
            out.push_str(&ch.text);
        } else {
            for p in hits {
                push_unique(&mut blocked, p);
            }
        }
    }
    (out, blocked)
}

struct DiffText {
    diff: String,
    truncated: bool,
    redacted: bool,
    blocked: Vec<String>,
    warnings: Vec<String>,
}

fn diff_text(root: &str, cmd: &[&str], paths: &[String], max_bytes: usize) -> Result<DiffText, String> {
    let mut warnings: Vec<String> = Vec::new();
    let mut blocked: Vec<String> = Vec::new();
    let allowed: Vec<&str> = paths
        .iter()
        .filter(|p| {
            if is_blocked(p) {
                push_unique(&mut blocked, p);
                false
            } else {
                true
            }
        })
        .map(String::as_str)
        .collect();
    if !paths.is_empty() && allowed.is_empty() {
        warnings.push("every requested path is a sensitive file; no diff returned".into());
        return Ok(DiffText { diff: String::new(), truncated: false, redacted: false, blocked, warnings });
    }
    let mut args: Vec<&str> = vec!["-c", "core.quotePath=false"];
    args.extend_from_slice(cmd);
    args.push("--");
    args.extend(allowed.iter().copied());
    let raw = git_read(root, &args)?;

    let (kept, more) = drop_blocked(&raw);
    for p in more {
        push_unique(&mut blocked, &p);
    }
    if !blocked.is_empty() {
        warnings.push(format!("{} sensitive file(s) withheld from the diff", blocked.len()));
    }
    let (capped, truncated, why) = cap_diff(&kept, max_bytes, DIFF_MAX_LINES);
    if let Some(w) = why {
        warnings.push(w);
    }
    let (diff, redacted) = redact(&capped);
    if redacted {
        warnings.push("secret-looking lines were redacted".into());
    }
    Ok(DiffText { diff, truncated, redacted, blocked, warnings })
}

pub fn failure(e: String) -> Value {
    json!({ "error": e, "warnings": [] })
}

fn diff_response(root: &str, staged: bool, paths: &[String], d: DiffText, oid: Option<&str>) -> Value {
    let mut v = json!({
        "repoRoot": root,
        "staged": staged,
        "paths": paths,
        "diff": d.diff,
        "truncated": d.truncated,
        "redacted": d.redacted,
        "blockedPaths": d.blocked,
        "warnings": d.warnings,
    });
    if let Some(o) = oid {
        v["oid"] = json!(o);
    }
    v
}


fn opt_bool(o: &Value, key: &str, default: bool) -> bool {
    o.get(key).and_then(Value::as_bool).unwrap_or(default)
}

fn opt_usize(o: &Value, key: &str, default: usize) -> usize {
    o.get(key)
        .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
        .map(|n| n as usize)
        .unwrap_or(default)
}

fn str_list(o: &Value, key: &str) -> Vec<String> {
    o.get(key)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default()
}

fn native(p: &str) -> String {
    if cfg!(windows) { p.replace('/', "\\") } else { p.to_string() }
}

fn repo_root(repo: &str) -> Result<String, String> {
    if !core::is_inside_trusted(repo) {
        return Err(format!("That folder is not one you have trusted: {repo}"));
    }
    let root = git_read(repo, &["rev-parse", "--show-toplevel"])
        .map_err(|_| format!("Not a git repository: {repo}"))?;
    Ok(native(root.trim()))
}


struct StatusFile {
    path: String,
    orig: Option<String>,
    xy: String,
    staged: bool,
    unstaged: bool,
    area: &'static str,
}

struct Status {
    head: Option<String>,
    branch: String,
    upstream: Option<String>,
    ahead: i64,
    behind: i64,
    files: Vec<StatusFile>,
    warnings: Vec<String>,
}

fn change_type(f: &StatusFile) -> &'static str {
    if f.area == "conflict" {
        return "conflicted";
    }
    if f.xy == "??" {
        return "untracked";
    }
    let mut c = f.xy.chars();
    let x = c.next().unwrap_or('.');
    let y = c.next().unwrap_or('.');
    match if x != '.' { x } else { y } {
        'A' => "added",
        'D' => "deleted",
        'R' => "renamed",
        'C' => "copied",
        'T' => "typechange",
        'U' => "conflicted",
        _ => "modified",
    }
}

fn file_entry(f: &StatusFile) -> Value {
    json!({
        "path": f.path,
        "name": f.path.rsplit('/').next().unwrap_or(&f.path),
        "oldPath": f.orig,
        "status": f.xy,
        "area": f.area,
        "staged": f.staged,
        "unstaged": f.unstaged,
        "changeType": change_type(f),
        "isSensitive": path_risk(&f.path) != "none",
        "risk": path_risk(&f.path),
    })
}

fn read_status(root: &str, untracked_all: bool) -> Result<Status, String> {
    let args = [
        "status", "--porcelain=v2", "--branch", "-z",
        if untracked_all { "-uall" } else { "-unormal" },
    ];
    let text = git_read(root, &args)?;
    let mut st = Status {
        head: None,
        branch: String::new(),
        upstream: None,
        ahead: 0,
        behind: 0,
        files: Vec::new(),
        warnings: Vec::new(),
    };
    let mut has_commits = false;
    let mut toks = text.split('\0').filter(|r| !r.is_empty());
    while let Some(rec) = toks.next() {
        if let Some(r) = rec.strip_prefix("# branch.oid ") {
            has_commits = r.trim() != "(initial)";
            st.head = if has_commits { Some(r.trim().to_string()) } else { None };
        } else if let Some(r) = rec.strip_prefix("# branch.head ") {
            st.branch = r.trim().to_string();
        } else if let Some(r) = rec.strip_prefix("# branch.upstream ") {
            st.upstream = Some(r.trim().to_string());
        } else if let Some(r) = rec.strip_prefix("# branch.ab ") {
            for part in r.split_whitespace() {
                if let Some(n) = part.strip_prefix('+') {
                    st.ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    st.behind = n.parse().unwrap_or(0);
                }
            }
        } else if rec.starts_with("1 ") || rec.starts_with("2 ") {
            let rename = rec.starts_with("2 ");
            let mut it = rec.splitn(if rename { 10 } else { 9 }, ' ');
            let _ = it.next();
            let xy = it.next().unwrap_or("..").to_string();
            let path = it.last().unwrap_or("").to_string();
            let orig = if rename { toks.next().map(String::from) } else { None };
            let staged = xy.chars().next().unwrap_or('.') != '.';
            let unstaged = xy.chars().nth(1).unwrap_or('.') != '.';
            st.files.push(StatusFile {
                path,
                orig,
                xy,
                staged,
                unstaged,
                area: if staged { "staged" } else { "unstaged" },
            });
        } else if rec.starts_with("u ") {
            let mut it = rec.splitn(11, ' ');
            let _ = it.next();
            let xy = it.next().unwrap_or("UU").to_string();
            let path = it.last().unwrap_or("").to_string();
            st.files.push(StatusFile {
                path,
                orig: None,
                xy,
                staged: false,
                unstaged: true,
                area: "conflict",
            });
        } else if let Some(p) = rec.strip_prefix("? ") {
            st.files.push(StatusFile {
                path: p.to_string(),
                orig: None,
                xy: "??".into(),
                staged: false,
                unstaged: false,
                area: "untracked",
            });
        }
    }
    if st.branch == "(detached)" {
        st.warnings.push("detached HEAD".into());
    }
    if has_commits && st.upstream.is_none() {
        st.warnings.push("upstream not set".into());
    }
    if !has_commits {
        st.warnings.push("no commits yet".into());
    }
    Ok(st)
}

fn untracked_as_diff(root: &str, rel: &str) -> Result<String, String> {
    let full = Path::new(root).join(rel);
    if std::fs::symlink_metadata(&full).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err(format!("untracked link not followed: {rel}"));
    }
    let real = dunce::canonicalize(&full).map_err(|e| format!("untracked file skipped: {rel}: {e}"))?;
    let real_root = dunce::canonicalize(root).map_err(|e| e.to_string())?;
    if !real.starts_with(&real_root) {
        return Err(format!("untracked file skipped, it points outside the repository: {rel}"));
    }
    let real_rel = real
        .strip_prefix(&real_root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default();
    if is_blocked(&real_rel) {
        return Err(format!("untracked file skipped, it is a credential file: {rel}"));
    }
    let meta = std::fs::metadata(&full).map_err(|e| format!("untracked file skipped: {rel}: {e}"))?;
    if meta.is_dir() {
        return Err(format!("untracked folder not expanded: {rel}"));
    }
    if meta.len() > UNTRACKED_MAX_BYTES {
        return Err(format!(
            "untracked file skipped, {} KB is over the {} KB limit: {rel}",
            meta.len() / 1024,
            UNTRACKED_MAX_BYTES / 1024
        ));
    }
    let bytes = std::fs::read(&full).map_err(|e| format!("untracked file skipped: {rel}: {e}"))?;
    let ext = full
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let binary = BINARY_EXTENSIONS.contains(&ext.as_str()) || bytes.iter().take(8192).any(|b| *b == 0);
    let mut out = format!("diff --git a/{rel} b/{rel}\nnew file mode 100644\n");
    if binary {
        out.push_str(&format!("Binary files /dev/null and b/{rel} differ\n"));
        return Ok(out);
    }
    if bytes.is_empty() {
        return Ok(out);
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    out.push_str(&format!("--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{} @@\n", lines.len()));
    for l in &lines {
        out.push('+');
        out.push_str(l.strip_suffix('\n').unwrap_or(l));
        out.push('\n');
    }
    if !text.ends_with('\n') {
        out.push_str("\\ No newline at end of file\n");
    }
    Ok(out)
}


pub fn discover_repository(path: &str) -> Value {
    let none = |w: Vec<String>| {
        json!({
            "path": path, "isRepository": false, "repoRoot": null,
            "branch": null, "head": null, "warnings": w,
        })
    };
    if path.is_empty() {
        return none(Vec::new());
    }
    if !core::is_inside_trusted(path) {
        return none(vec![format!("not inside a trusted folder: {path}")]);
    }
    let Ok(root) = git_read(path, &["rev-parse", "--show-toplevel"]) else {
        return none(Vec::new());
    };
    let root = native(root.trim());
    let mut warnings: Vec<String> = Vec::new();
    let branch = match git_read(&root, &["symbolic-ref", "-q", "--short", "HEAD"]) {
        Ok(b) => Some(b.trim().to_string()),
        Err(_) => {
            warnings.push("detached HEAD".into());
            None
        }
    };
    let head = match git_read(&root, &["rev-parse", "--verify", "--quiet", "HEAD"]) {
        Ok(h) => Some(h.trim().to_string()),
        Err(_) => {
            warnings.push("no commits yet".into());
            None
        }
    };
    json!({
        "path": path, "isRepository": true, "repoRoot": root,
        "branch": branch, "head": head, "warnings": warnings,
    })
}

pub fn automation_state(repo: &str) -> Result<Value, String> {
    if let Some(_) = guard(repo) { return Err("Repository is not trusted".into()); }
    automation_state_in(repo)
}
fn automation_state_in(repo: &str) -> Result<Value, String> {
    use sha2::{Digest, Sha256};
    let head = git_read(repo, &["rev-parse", "--verify", "HEAD"]).unwrap_or_default();
    let status = git_read(repo, &["status", "--porcelain=v1", "-z", "--untracked-files=all"])?;
    let staged = git_read(repo, &["diff", "--cached", "--raw", "--no-abbrev", "--no-ext-diff", "--no-textconv"])?;
    let worktree = git_read(repo, &["diff", "--no-ext-diff", "--no-textconv", "--no-color"])?;
    let config=git_read(repo,&["config","--null","--list"])?;
    if status.len() + staged.len() + worktree.len() > 8 * 1024 * 1024 { return Err("Repository diff exceeds the automation review limit".into()); }
    let mut hash = Sha256::new();
    for value in [&head, &status, &staged, &worktree, &config] { hash.update((value.len() as u64).to_le_bytes()); hash.update(value.as_bytes()); }
    let files=git_read(repo,&["ls-files","-z","--modified","--others","--exclude-standard"])?;
    let mut names:Vec<_>=files.split('\0').filter(|p|!p.is_empty()).collect();names.sort();names.dedup();
    if names.len()>5000 {return Err("Too many changed files for an automation snapshot".into());}
    let root=std::fs::canonicalize(repo).map_err(|_|"Repository is unavailable")?;
    let mut total=0u64;
    for name in names {
        hash.update((name.len() as u64).to_le_bytes());hash.update(name.as_bytes());
        let path=root.join(name);
        let metadata=match std::fs::symlink_metadata(&path) {Ok(m)=>m,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>continue,Err(_)=>return Err("Changed file is unavailable".into())};
        let resolved=std::fs::canonicalize(&path).map_err(|_|"Changed file is unavailable")?;
        if !resolved.starts_with(&root)||!metadata.is_file()||metadata.file_type().is_symlink() {return Err("Linked files or submodules require manual Git review".into());}
        total+=metadata.len();if total>64*1024*1024 {return Err("Changed files exceed the 64 MiB automation review limit".into());}
        use std::io::Read;
        let mut bytes=Vec::new();std::fs::File::open(path).map_err(|_|"Cannot read changed file")?.take(64*1024*1024+1).read_to_end(&mut bytes).map_err(|_|"Cannot read changed file")?;
        if bytes.len() as u64!=metadata.len() {return Err("Changed file was modified during review".into());}
        hash.update((bytes.len() as u64).to_le_bytes());hash.update(&bytes);
    }
    let revision: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    let destinations:Vec<_>=config.split('\0').filter_map(|entry|entry.split_once('\n')).filter(|(key,_)|key.starts_with("remote.")&&(key.ends_with(".url")||key.ends_with(".pushurl"))).map(|(key,value)|json!({"name":key,"destination":safe_remote_destination(value)})).collect();
    Ok(json!({"revision":revision,"head":head.trim(),"status":automation_status(repo),"destinations":destinations}))
}
pub fn automation_status(repo:&str)->Value {redacted_automation_status(get_status(repo))}
fn redacted_automation_status(mut status:Value)->Value {
    for remote in status["remotes"].as_array_mut().into_iter().flatten(){
        for field in ["fetchUrl","pushUrl"]{if let Some(raw)=remote[field].as_str(){remote[field]=json!(safe_remote_destination(raw));}}
    }
    status
}
fn safe_remote_destination(raw:&str)->String {
    if let Ok(mut u)=url::Url::parse(raw) {let _=u.set_username("");let _=u.set_password(None);u.set_query(None);u.set_fragment(None);return u.to_string();}
    let value=raw.rsplit_once('@').map(|(_,v)|v).unwrap_or(raw);
    value.split(['?','#']).next().unwrap_or("").to_string()
}

const DISCOVER_SKIP: [&str; 6] = ["node_modules", "target", ".git", "dist", "build", "vendor"];
const DISCOVER_BUDGET_MS: u64 = 2_000;
const DISCOVER_MAX_DIRS: usize = 5_000;

pub fn discover_repositories(path: &str, max_depth: i64) -> Value {
    if path.is_empty() || !core::is_inside_trusted(path) {
        return json!([]);
    }
    let max_depth = max_depth.clamp(0, 10) as usize;
    let deadline = Instant::now() + Duration::from_millis(DISCOVER_BUDGET_MS);
    let mut found: Vec<Value> = Vec::new();
    let mut stack: Vec<(PathBuf, usize)> = vec![(PathBuf::from(path), 0)];
    let mut visited = 0usize;
    while let Some((dir, depth)) = stack.pop() {
        if Instant::now() > deadline || visited >= DISCOVER_MAX_DIRS {
            break;
        }
        visited += 1;
        if std::fs::symlink_metadata(dir.join(".git")).is_ok() {
            found.push(discover_repository(&dir.to_string_lossy()));
            continue;
        }
        if depth >= max_depth {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut subs: Vec<PathBuf> = rd
            .filter_map(Result::ok)
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .map(|e| e.path())
            .filter(|p| {
                let n = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
                !DISCOVER_SKIP.contains(&n.as_str())
            })
            .collect();
        subs.sort();
        for s in subs.into_iter().rev() {
            stack.push((s, depth + 1));
        }
    }
    Value::Array(found)
}


pub fn get_diff_text(repo: &str, opts: &Value) -> Result<Value, String> {
    let root = repo_root(repo)?;
    let staged = opt_bool(opts, "staged", false);
    let paths = str_list(opts, "paths");
    let max_bytes = opt_usize(opts, "maxBytes", DIFF_MAX_BYTES).clamp(4096, DIFF_MAX_BYTES);
    let mut cmd = vec!["diff", "--no-color", "--no-ext-diff", "-M"];
    if staged {
        cmd.push("--staged");
    }
    let d = diff_text(&root, &cmd, &paths, max_bytes)?;
    Ok(diff_response(&root, staged, &paths, d, None))
}


pub fn review_diffs(repo: &str, opts: &Value) -> Result<Value, String> {
    let root = repo_root(repo)?;
    let include_untracked = opt_bool(opts, "includeUntracked", true);
    let st = read_status(&root, include_untracked)?;
    let mut warnings = st.warnings.clone();
    let mut blocked: Vec<String> = Vec::new();
    let mut truncated = false;
    let mut redacted = false;
    let mut sections: Vec<Value> = Vec::new();

    let staged_paths: Vec<String> = st.files.iter().filter(|f| f.staged).map(|f| f.path.clone()).collect();
    let wt_paths: Vec<String> = st
        .files
        .iter()
        .filter(|f| f.unstaged || f.area == "conflict")
        .map(|f| f.path.clone())
        .collect();
    let untracked: Vec<String> = st
        .files
        .iter()
        .filter(|f| f.area == "untracked")
        .map(|f| f.path.clone())
        .collect();

    let base = ["diff", "--no-color", "--no-ext-diff", "-M"];
    let mut staged_cmd: Vec<&str> = base.to_vec();
    staged_cmd.push("--staged");
    let wt_cmd: Vec<&str> = base.to_vec();
    for (scope, cmd, paths) in [("staged", &staged_cmd, &staged_paths), ("working tree", &wt_cmd, &wt_paths)] {
        if paths.is_empty() {
            continue;
        }
        let d = diff_text(&root, cmd, &[], DIFF_MAX_BYTES)?;
        truncated |= d.truncated;
        redacted |= d.redacted;
        for p in &d.blocked {
            push_unique(&mut blocked, p);
        }
        let shown: Vec<&String> = paths.iter().filter(|p| !is_blocked(p)).collect();
        sections.push(json!({
            "scope": scope,
            "paths": shown,
            "diff": d.diff,
            "truncated": d.truncated,
            "warnings": d.warnings,
            "blockedPaths": d.blocked,
        }));
    }

    if include_untracked && !untracked.is_empty() {
        let mut text = String::new();
        let mut sw: Vec<String> = Vec::new();
        let mut sb: Vec<String> = Vec::new();
        let mut shown: Vec<String> = Vec::new();
        for (i, p) in untracked.iter().enumerate() {
            if is_blocked(p) {
                push_unique(&mut sb, p);
                continue;
            }
            match untracked_as_diff(&root, p) {
                Ok(t) => {
                    text.push_str(&t);
                    shown.push(p.clone());
                }
                Err(w) => sw.push(w),
            }
            if text.len() > DIFF_MAX_BYTES {
                let left = untracked.len() - i - 1;
                if left > 0 {
                    sw.push(format!("untracked diff stopped at the size cap; {left} more file(s) not rendered"));
                }
                break;
            }
        }
        if !sb.is_empty() {
            sw.push(format!("{} sensitive untracked file(s) withheld", sb.len()));
        }
        let (capped, t, why) = cap_diff(&text, DIFF_MAX_BYTES, DIFF_MAX_LINES);
        if let Some(w) = why {
            sw.push(w);
        }
        let (diff, r) = redact(&capped);
        if r {
            sw.push("secret-looking lines were redacted".into());
        }
        truncated |= t;
        redacted |= r;
        for p in &sb {
            push_unique(&mut blocked, p);
        }
        sections.push(json!({
            "scope": "untracked",
            "paths": shown,
            "diff": diff,
            "truncated": t,
            "warnings": sw,
            "blockedPaths": sb,
        }));
    }

    if !blocked.is_empty() {
        warnings.push(format!("{} sensitive file(s) withheld", blocked.len()));
    }
    let files: Vec<Value> = st.files.iter().map(file_entry).collect();
    Ok(json!({
        "repoRoot": root,
        "branch": if st.branch == "(detached)" { Value::Null } else { json!(st.branch) },
        "upstream": st.upstream,
        "ahead": st.ahead,
        "behind": st.behind,
        "head": st.head,
        "files": files,
        "sections": sections,
        "blockedPaths": blocked,
        "warnings": warnings,
        "truncated": truncated,
        "redacted": redacted,
    }))
}


const LOG_FORMAT: &str = "--format=%H\x1f%h\x1f%an\x1f%ae\x1f%aI\x1f%s\x1f%b\x1e";

fn parse_log_entry(rec: &str) -> Value {
    let f: Vec<&str> = rec.splitn(7, '\x1f').collect();
    let at = |i: usize| f.get(i).copied().unwrap_or("").to_string();
    json!({
        "oid": at(0),
        "shortOid": at(1),
        "authorName": at(2),
        "authorEmail": at(3),
        "timestamp": at(4),
        "summary": at(5),
        "body": at(6).trim_end().to_string(),
    })
}

fn log_entries(root: &str, limit: i64, range: Option<&str>) -> Result<Vec<Value>, String> {
    let n = limit.clamp(1, 500).to_string();
    let mut args = vec!["log", "--no-color", "-n", &n, LOG_FORMAT];
    if let Some(r) = range {
        args.push(r);
    }
    args.push("--");
    let text = match git_read(root, &args) {
        Ok(t) => t,
        Err(e) if e.contains("does not have any commits") => String::new(),
        Err(e) => return Err(e),
    };
    Ok(text
        .split('\x1e')
        .map(|r| r.trim_start_matches(['\n', '\r']))
        .filter(|r| !r.trim().is_empty())
        .map(parse_log_entry)
        .collect())
}

pub fn get_recent_log(repo: &str, limit: i64) -> Result<Value, String> {
    let root = repo_root(repo)?;
    Ok(Value::Array(log_entries(&root, limit, None)?))
}

pub fn get_history_comparison(repo: &str, limit: i64) -> Result<Value, String> {
    let root = repo_root(repo)?;
    let mut warnings: Vec<String> = Vec::new();
    if git_read(&root, &["symbolic-ref", "-q", "HEAD"]).is_err() {
        warnings.push("detached HEAD".into());
    }
    let upstream = git_read(&root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.starts_with('-'));
    let Some(up) = upstream else {
        warnings.push("upstream not set".into());
        return Ok(json!({
            "repoRoot": root, "upstream": null, "ahead": 0, "behind": 0,
            "localOnly": [], "remoteOnly": [], "warnings": warnings,
        }));
    };
    let sym = format!("{up}...HEAD");
    let counts = git_read(&root, &["rev-list", "--left-right", "--count", &sym, "--"])?;
    let mut it = counts.split_whitespace();
    let behind: i64 = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let ahead: i64 = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let local_range = format!("{up}..HEAD");
    let remote_range = format!("HEAD..{up}");
    let local_only = log_entries(&root, limit, Some(&local_range))?;
    let remote_only = log_entries(&root, limit, Some(&remote_range))?;
    let shown = limit.clamp(1, 500);
    if ahead > shown {
        warnings.push(format!("only the first {shown} of {ahead} local-only commits are listed"));
    }
    if behind > shown {
        warnings.push(format!("only the first {shown} of {behind} upstream-only commits are listed"));
    }
    Ok(json!({
        "repoRoot": root, "upstream": up, "ahead": ahead, "behind": behind,
        "localOnly": local_only, "remoteOnly": remote_only, "warnings": warnings,
    }))
}


fn resolve_commit(root: &str, rev: &str) -> Result<String, String> {
    let rev = rev.trim();
    let hex = !rev.is_empty() && rev.len() <= 64 && rev.chars().all(|c| c.is_ascii_hexdigit());
    if !(hex || plain_ref(rev)) {
        return Err("That is not a usable commit id.".into());
    }
    let spec = format!("{rev}^{{commit}}");
    let out = git_read(root, &["rev-parse", "--verify", "--quiet", "--end-of-options", &spec])
        .map_err(|_| format!("Unknown commit: {rev}"))?;
    Ok(out.trim().to_string())
}

fn commit_parents(root: &str, oid: &str) -> Result<Vec<String>, String> {
    let line = git_read(root, &["rev-list", "--parents", "-n", "1", oid, "--"])?;
    Ok(line.split_whitespace().skip(1).map(String::from).collect())
}

fn commit_files(root: &str, oid: &str, parent: Option<&str>) -> Result<Vec<Value>, String> {
    let args: Vec<&str> = match parent {
        Some(p) => vec!["-c", "core.quotePath=false", "diff", "--name-status", "-M", "-z", p, oid, "--"],
        None => vec![
            "-c", "core.quotePath=false", "diff-tree", "--root", "-r", "--no-commit-id",
            "--name-status", "-M", "-z", oid, "--",
        ],
    };
    let text = git_read(root, &args)?;
    let mut toks = text.split('\0').filter(|t| !t.is_empty());
    let mut files = Vec::new();
    while let Some(status) = toks.next() {
        let kind = status.chars().next().unwrap_or('M');
        let change = match kind {
            'A' => "added",
            'D' => "deleted",
            'R' => "renamed",
            'C' => "copied",
            'T' => "typechange",
            _ => "modified",
        };
        let (old, path) = if matches!(kind, 'R' | 'C') {
            let o = toks.next();
            (o, toks.next())
        } else {
            (None, toks.next())
        };
        let Some(path) = path else { break };
        files.push(json!({
            "path": path,
            "oldPath": old,
            "changeType": change,
            "isSensitive": path_risk(path) != "none",
            "risk": path_risk(path),
        }));
    }
    Ok(files)
}

pub fn get_commit(repo: &str, rev: &str) -> Result<Value, String> {
    let root = repo_root(repo)?;
    let oid = resolve_commit(&root, rev)?;
    let mut warnings: Vec<String> = Vec::new();
    let text = git_read(&root, &["log", "--no-color", "-n", "1", LOG_FORMAT, &oid, "--"])?;
    let rec = text.split('\x1e').next().unwrap_or("");
    let mut v = parse_log_entry(rec);
    let parents = commit_parents(&root, &oid)?;
    if parents.len() > 1 {
        warnings.push("merge commit: files and diff are against the first parent".into());
    }
    let files = commit_files(&root, &oid, parents.first().map(String::as_str))?;
    v["parents"] = json!(parents);
    v["files"] = Value::Array(files);
    v["warnings"] = json!(warnings);
    Ok(v)
}

pub fn get_commit_diff(repo: &str, rev: &str, paths: &[String], max_bytes: Option<usize>) -> Result<Value, String> {
    let root = repo_root(repo)?;
    let oid = resolve_commit(&root, rev)?;
    let parents = commit_parents(&root, &oid)?;
    let max_bytes = max_bytes.unwrap_or(DIFF_MAX_BYTES).clamp(4096, DIFF_MAX_BYTES);
    let cmd: Vec<&str> = match parents.first() {
        Some(p) => vec!["diff", "--no-color", "--no-ext-diff", "-M", p, &oid],
        None => vec![
            "diff-tree", "--root", "-r", "-p", "--no-commit-id", "--no-color", "--no-ext-diff", "-M", &oid,
        ],
    };
    let mut d = diff_text(&root, &cmd, paths, max_bytes)?;
    if parents.len() > 1 {
        d.warnings.push("merge commit: diff is against the first parent".into());
    }
    Ok(diff_response(&root, false, paths, d, Some(&oid)))
}


pub fn branch_name_ok(name: &str) -> bool {
    if name.is_empty()
        || name == "@"
        || name.starts_with('-')
        || name.starts_with('/')
        || name.ends_with('/')
        || name.ends_with('.')
        || name.contains("..")
        || name.contains("//")
        || name.contains("@{")
    {
        return false;
    }
    if name
        .split('/')
        .any(|seg| seg.is_empty() || seg.starts_with('.') || seg.ends_with(".lock"))
    {
        return false;
    }
    !name.chars().any(|c| {
        c.is_ascii_control()
            || c == ' '
            || c == '\u{7f}'
            || matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\')
    })
}

fn worktree_refusal(root: &str, target: &str, branch: &str, error: String, stderr: &str) -> Value {
    json!({
        "ok": false, "error": error, "repoRoot": root, "worktreePath": target,
        "branch": branch, "head": null, "stdout": "", "stderr": stderr, "warnings": [],
    })
}

pub fn create_worktree(repo: &str, opts: &Value) -> Result<Value, String> {
    let root = repo_root(repo)?;
    let target = opts.get("targetPath").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let branch = opts.get("branchName").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let base = opts
        .get("baseRef")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("HEAD")
        .to_string();
    let create = opt_bool(opts, "createBranch", true);
    let refuse = |msg: String, stderr: &str| Ok(worktree_refusal(&root, &target, &branch, msg, stderr));

    if target.is_empty() {
        return refuse("A worktree needs a target path.".into(), "");
    }
    if !Path::new(&target).is_absolute() {
        return refuse(format!("The worktree folder must be an absolute path: {target}"), "");
    }
    if !core::is_inside_trusted(&target) {
        return refuse(format!("The worktree folder is not inside a folder you have trusted: {target}"), "");
    }
    if !branch_name_ok(&branch) {
        return refuse(format!("That is not a usable branch name: {branch}"), "");
    }
    let check = run_git(Some(&root), &["check-ref-format", "--branch", &branch], GIT_READ_TIMEOUT_MS)?;
    if !check.ok {
        return refuse(format!("git refuses that branch name: {branch}"), &check.stderr);
    }
    let base_is_hex = base.chars().all(|c| c.is_ascii_hexdigit());
    if !(base_is_hex || plain_ref(&base)) {
        return refuse(format!("That is not a usable base ref: {base}"), "");
    }
    let spec = format!("{base}^{{commit}}");
    if git_read(&root, &["rev-parse", "--verify", "--quiet", "--end-of-options", &spec]).is_err() {
        return refuse(format!("Unknown base ref: {base}"), "");
    }

    let tp = Path::new(&target);
    match std::fs::metadata(tp) {
        Ok(m) if m.is_file() => return refuse(format!("The target path is a file: {target}"), ""),
        Ok(_) => {
            let occupied = std::fs::read_dir(tp).map(|mut rd| rd.next().is_some()).unwrap_or(true);
            if occupied {
                return refuse(format!("The target folder exists and is not empty: {target}"), "");
            }
        }
        Err(_) => {
            if let Some(parent) = tp.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
            }
        }
    }

    let args: Vec<&str> = if create {
        vec!["worktree", "add", "-b", &branch, &target, &base]
    } else {
        vec!["worktree", "add", &target, &branch]
    };
    let out = run_git(Some(&root), &args, GIT_ACTION_TIMEOUT_MS)?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !out.ok {
        let msg = if out.stderr.is_empty() { "git worktree add failed".to_string() } else { out.stderr.clone() };
        return refuse(msg, &out.stderr);
    }
    let head = git_read(&target, &["rev-parse", "HEAD"]).ok().map(|h| h.trim().to_string());
    let mut warnings: Vec<String> = Vec::new();
    if !create {
        warnings.push(format!("checked out the existing branch {branch}"));
    }
    Ok(json!({
        "ok": true,
        "repoRoot": root,
        "worktreePath": native(&target),
        "branch": branch,
        "head": head,
        "stdout": stdout,
        "stderr": out.stderr,
        "warnings": warnings,
    }))
}


const INFO_TTL: Duration = Duration::from_secs(2);
const INFO_TIMEOUT_MS: u64 = 2_000;

fn system_info_compute(cwd: &str) -> Value {
    let none = json!({ "cwd": cwd, "gitBranch": null, "gitDirty": false, "detached": false });
    if cwd.is_empty() || !Path::new(cwd).is_dir() || !core::is_inside_trusted(cwd) {
        return none;
    }
    let ok = |r: Result<GitOut, String>| r.ok().filter(|o| o.ok).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    let (branch, detached) = match ok(run_git(Some(cwd), &["symbolic-ref", "-q", "--short", "HEAD"], INFO_TIMEOUT_MS)) {
        Some(b) => (b, false),
        None => match ok(run_git(Some(cwd), &["rev-parse", "--short", "HEAD"], INFO_TIMEOUT_MS)) {
            Some(h) => (h, true),
            None => return none,
        },
    };
    let dirty = ok(run_git(
        Some(cwd),
        &["status", "--porcelain", "-uno", "--ignore-submodules"],
        INFO_TIMEOUT_MS,
    ))
    .map(|s| !s.is_empty())
    .unwrap_or(false);
    json!({ "cwd": cwd, "gitBranch": branch, "gitDirty": dirty, "detached": detached })
}

pub fn system_info(cwd: &str) -> Value {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Value)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(c) = cache.lock() {
        if let Some((at, v)) = c.get(cwd) {
            if at.elapsed() < INFO_TTL {
                return v.clone();
            }
        }
    }
    let v = system_info_compute(cwd);
    if let Ok(mut c) = cache.lock() {
        if c.len() > 64 {
            c.retain(|_, (at, _)| at.elapsed() < INFO_TTL);
        }
        c.insert(cwd.to_string(), (Instant::now(), v.clone()));
    }
    v
}

#[cfg(test)]
mod review {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn automation_external_handler_resolves_system_executable_and_dll_without_launching() {
        let command=external_handler_command().unwrap();
        let program=Path::new(command.get_program());
        assert!(program.is_absolute());assert_eq!(program.file_name().unwrap(),"rundll32.exe");
        let args:Vec<_>=command.get_args().collect();assert_eq!(args.len(),1);
        let handler=args[0].to_string_lossy();let dll=handler.strip_suffix(",FileProtocolHandler").unwrap();
        assert_eq!(Path::new(dll),program.parent().unwrap().join("url.dll"));
    }

    #[test]
    fn credential_files_are_high_risk_by_name() {
        for p in [
            ".env", ".env.local", "app/.env.production", "certs/server.pem", "id_rsa", "id_rsa.pub",
            "keys/app.p12", "x.pfx", "release.keystore", ".npmrc", ".netrc", ".htpasswd",
            "service-account-prod.json", ".ssh/config", "home/.aws/config", ".gnupg/pubring.kbx",
            r"C:\Users\me\.ssh\known_hosts", "ops/server.key",
        ] {
            assert_eq!(path_risk(p), "high", "{p}");
            assert!(is_blocked(p), "{p}");
        }
    }

    #[test]
    fn secret_looking_names_are_medium_risk_and_not_blocked() {
        for p in ["aws-credentials.json", "config/secret.yml", "token.txt", "src/tokenizer.ts", "secrets.rs"] {
            assert_eq!(path_risk(p), "medium", "{p}");
            assert!(!is_blocked(p), "{p}");
        }
    }

    #[test]
    fn ordinary_files_are_not_sensitive() {
        for p in [
            "src/main.rs", "README.md", ".env.example", ".env.sample", "environment.ts",
            "keyboard.rs", "monkey.ts", "docs/pemberton.md", "assets/logo.png",
        ] {
            assert_eq!(path_risk(p), "none", "{p}");
        }
    }

    #[test]
    fn every_secret_pattern_has_a_true_positive() {
        let positives = [
            "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE",
            "token: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
            "OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz0123",
            "key = sk-proj-abcdefghijklmnopqrstuvwxyz0123456789",
            "-----BEGIN RSA PRIVATE KEY-----",
            "-----BEGIN OPENSSH PRIVATE KEY-----",
            "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc",
            "password = hunter2hunter2",
            "\"secret\": \"s3cr3t-v4lu3-here\"",
            "API_KEY: 'abcdefgh12345678'",
            "api-key=abcdefghijkl",
            "token='0123456789abcdef'",
        ];
        for p in positives {
            assert!(looks_like_secret(p), "should match: {p}");
        }
    }

    #[test]
    fn near_misses_are_left_alone() {
        let negatives = [
            "token_count = 5",
            "const token = getToken();",
            "password: string;",
            "let secret_len = 12;",
            "Bearer token",
            "Authorization: Bearer ${token}",
            "class=\"sk-loading-spinner-wrapper\"",
            "-----BEGIN CERTIFICATE-----",
            "AKIA is the prefix",
            "ghp_short",
            "password: process.env.DB_PASSWORD,",
            "apiKey: settings.get('apiKey')",
            "The secret: none.",
            "Token: abc",
            "api_key: \"\"",
        ];
        for n in negatives {
            assert!(!looks_like_secret(n), "should not match: {n}");
        }
    }

    #[test]
    fn redaction_keeps_the_diff_marker_and_the_other_lines() {
        let diff = "@@ -1,2 +1,2 @@\n-AWS_KEY=AKIAIOSFODNN7EXAMPLE\n+AWS_KEY=see vault\n context line\n";
        let (out, any) = redact(diff);
        assert!(any);
        assert_eq!(out, "@@ -1,2 +1,2 @@\n-[redacted]\n+AWS_KEY=see vault\n context line\n");
        let (same, none) = redact("+nothing here\n");
        assert!(!none);
        assert_eq!(same, "+nothing here\n");
    }

    #[test]
    fn branch_names_follow_check_ref_format() {
        for ok in ["main", "feature/thing", "fix-123", "release/v1.7.1", "user/topic_2"] {
            assert!(branch_name_ok(ok), "{ok}");
        }
        for bad in [
            "", "-x", "--upload-pack=evil", "a..b", "a b", "a~1", "a^", "a:b", "a?", "a*", "a[b",
            "a\\b", "a/", "/a", "a.", "a.lock", "a//b", "a/.b", ".hidden", "@", "a@{b", "a\u{7}b",
        ] {
            assert!(!branch_name_ok(bad), "{bad:?}");
        }
    }

    #[test]
    fn git_agrees_with_the_local_branch_rule() {
        let probe = run_git(None, &["--version"], 5_000);
        if !matches!(probe, Ok(GitOut { ok: true, .. })) {
            return;
        }
        for (name, expect) in [("feature/thing", true), ("a..b", false), ("a.lock", false), ("a b", false)] {
            let r = run_git(None, &["check-ref-format", "--branch", name], 5_000).expect("git ran");
            assert_eq!(r.ok, expect, "{name}");
            assert_eq!(branch_name_ok(name), expect, "{name}");
        }
    }

    #[test]
    fn the_line_cap_holds() {
        let text: String = (0..5000).map(|i| format!("+line {i}\n")).collect();
        let (out, truncated, why) = cap_diff(&text, DIFF_MAX_BYTES, DIFF_MAX_LINES);
        assert!(truncated);
        assert_eq!(out.lines().count(), DIFF_MAX_LINES);
        assert!(why.unwrap().contains("4000 of 5000 lines"));
    }

    #[test]
    fn the_byte_cap_holds() {
        let line = format!("+{}\n", "x".repeat(1023));
        let text: String = std::iter::repeat(line.as_str()).take(3000).collect();
        let (out, truncated, why) = cap_diff(&text, DIFF_MAX_BYTES, DIFF_MAX_LINES);
        assert!(truncated);
        assert!(out.len() <= DIFF_MAX_BYTES);
        assert!(out.ends_with('\n'));
        assert!(why.unwrap().contains("KB"));
        let (small, not, none) = cap_diff("+one\n", DIFF_MAX_BYTES, DIFF_MAX_LINES);
        assert_eq!(small, "+one\n");
        assert!(!not && none.is_none());
    }

    #[test]
    fn a_blocked_file_is_cut_out_of_a_multi_file_diff() {
        let diff = "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-a\n+b\n\
                    diff --git a/.env b/.env\n--- a/.env\n+++ b/.env\n@@ -1 +1 @@\n-KEY=1\n+KEY=2\n\
                    diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-x\n+y\n";
        let (kept, blocked) = drop_blocked(diff);
        assert_eq!(blocked, vec![".env".to_string()]);
        assert!(kept.contains("b/src/app.ts") && kept.contains("b/README.md"));
        assert!(!kept.contains("KEY=2"));
        let (kept2, blocked2) = drop_blocked(
            "diff --git a/notes.txt b/certs/server.pem\nsimilarity index 100%\nrename from notes.txt\nrename to certs/server.pem\n",
        );
        assert!(kept2.is_empty());
        assert_eq!(blocked2, vec!["certs/server.pem".to_string()]);
    }

    #[test]
    fn header_paths_survive_a_space_in_the_name() {
        assert_eq!(header_paths("a/my file.txt b/my file.txt"), vec!["my file.txt".to_string()]);
        assert_eq!(header_paths("a/old.txt b/new.txt"), vec!["old.txt".to_string(), "new.txt".to_string()]);
    }

    #[test]
    fn a_review_option_object_reads_with_defaults() {
        let o = json!({ "staged": true, "paths": ["a", 1, "b"], "maxBytes": "4096" });
        assert!(opt_bool(&o, "staged", false));
        assert!(opt_bool(&o, "includeUntracked", true));
        assert_eq!(str_list(&o, "paths"), vec!["a".to_string(), "b".to_string()]);
        assert_eq!(opt_usize(&o, "maxBytes", 1), 4096);
        assert_eq!(opt_usize(&Value::Null, "maxBytes", 7), 7);
    }
}

#[cfg(test)]
mod readshape {
    use super::*;

    #[test]
    fn automation_snapshot_witnesses_untracked_binary_staged_and_head_changes() {
        let dir=std::env::temp_dir().join(format!("spale-automation-git-{}-{}",std::process::id(),core::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();let repo=dir.to_str().unwrap();
        let git=|args:&[&str]|{let r=run_git(Some(repo),args,10000).unwrap();assert!(r.ok,"{}",r.stderr);};
        git(&["init"]);git(&["config","user.name","Automation fixture"]);git(&["config","user.email","fixture@example.invalid"]);
        let snapshot=||automation_state_in(repo).unwrap()["revision"].as_str().unwrap().to_owned();
        let empty=snapshot();std::fs::write(dir.join("bytes.bin"),[0,1,255]).unwrap();let untracked=snapshot();assert_ne!(empty,untracked);
        std::fs::write(dir.join("bytes.bin"),[0,2,255]).unwrap();assert_ne!(untracked,snapshot());
        git(&["add","--","bytes.bin"]);let staged=snapshot();git(&["commit","-m","fixture"]);assert_ne!(staged,snapshot());
        std::fs::write(dir.join("bytes.bin"),[0,3,255]).unwrap();let binary=snapshot();std::fs::write(dir.join("bytes.bin"),[0,4,255]).unwrap();assert_ne!(binary,snapshot());
        let before=snapshot();git(&["remote","add","origin","https://user:fixture-secret@example.invalid/repo?access=secret"]);assert_ne!(before,snapshot());
        let destinations=automation_state_in(repo).unwrap()["destinations"].to_string();assert!(destinations.contains("example.invalid/repo"));assert!(!destinations.contains("secret"));assert!(!destinations.contains("user:"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn advertised_image_formats_are_binary() {
        for ext in ["png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "svg", "avif"] {
            assert!(BINARY_EXTENSIONS.contains(&ext), "{ext} must be read as bytes");
        }
    }
    #[test]
    fn automation_status_redacts_nested_remote_credentials() {
        let status=redacted_automation_status(json!({"remotes":[{"name":"origin","fetchUrl":"https://user:fixture-secret@example.invalid/repo?access=secret#token","pushUrl":"git@example.invalid:repo?secret"}]}));
        let shown=status.to_string();assert!(shown.contains("example.invalid"));for secret in ["fixture-secret","access=","user:","#token","git@"]{assert!(!shown.contains(secret),"{shown}");}
    }

    #[test]
    fn avif_reads_preserve_bytes_and_binary_metadata() {
        use base64::Engine;
        let bytes = b"\x00\x00\x00\x20ftypavif\x00\x00\x00\x00avifmif1miafMA1B\xff\x80";
        let dir = std::env::temp_dir().join(format!("spale-avif-read-{}-{}", std::process::id(), core::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["image.avif", "image.AVIF"] {
            let path = dir.join(name);
            std::fs::write(&path, bytes).unwrap();
            let read = read_file_contents(&path.to_string_lossy()).unwrap();
            assert_eq!(read["isBinary"], true);
            assert_eq!(read["encoding"], "base64");
            assert_eq!(read["size"], bytes.len());
            assert_eq!(base64::engine::general_purpose::STANDARD.decode(read["content"].as_str().unwrap()).unwrap(), bytes);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }


    #[test]
    fn a_file_outside_a_trusted_folder_is_refused() {
        assert!(read_file(r"C:\Windows\System32\drivers\etc\hosts").is_err());
    }

    #[test]
    fn our_own_profile_is_refused_even_though_it_is_ours() {
        let inside = crate::core::user_data_path().join("secure.enc");
        assert!(read_file(&inside.to_string_lossy()).is_err());
    }

    #[test]
    fn nothing_is_read_through_an_empty_or_poisoned_path() {
        assert!(read_file("").is_err());
        assert!(read_file("C:\\Users\\x\\a\0b.txt").is_err());
    }
}
