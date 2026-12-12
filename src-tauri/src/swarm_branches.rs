use crate::core;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const INTEGRATION: &str = "spale/integration";
const PREFIX: &str = "spale/";
const GIT_LIMIT: Duration = Duration::from_secs(300);
const CHECK_LIMIT: Duration = Duration::from_secs(20 * 60);
const DIFF_LIMIT: usize = 200 * 1024;
const OUTPUT_KEPT: usize = 6000;
const FILES_KEPT: usize = 500;
static QUEUE: Mutex<()> = Mutex::new(());

struct Ran {
    ok: bool,
    out: String,
    err: String,
    timed_out: bool,
}

struct Repo {
    top: PathBuf,
    copies: PathBuf,
    sub: PathBuf,
}

fn quiet(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    c
}

fn kill_tree(child: &mut std::process::Child) {
    #[cfg(windows)]
    {
        let _ = quiet("taskkill").args(["/T", "/F", "/PID", &child.id().to_string()]).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn drain(stream: Option<impl Read + Send + 'static>) -> mpsc::Receiver<Vec<u8>> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut s) = stream {
            let _ = s.read_to_end(&mut bytes);
        }
        let _ = tx.send(bytes);
    });
    rx
}

fn wait(mut c: Command, limit: Duration) -> Ran {
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = match c.spawn() {
        Ok(child) => child,
        Err(e) => return Ran { ok: false, out: String::new(), err: e.to_string(), timed_out: false },
    };
    let (out, err) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            _ => {
                kill_tree(&mut child);
                break None;
            }
        }
    };
    let take = |rx: mpsc::Receiver<Vec<u8>>| String::from_utf8_lossy(&rx.recv_timeout(Duration::from_secs(5)).unwrap_or_default()).into_owned();
    Ran { ok: status.is_some_and(|s| s.success()), out: take(out), err: take(err), timed_out: status.is_none() }
}

fn git_in(dir: &Path, args: &[&str]) -> Ran {
    let mut c = quiet("git");
    c.arg("-C").arg(dir).args(args).env("GIT_TERMINAL_PROMPT", "0").env("GIT_OPTIONAL_LOCKS", "0");
    wait(c, GIT_LIMIT)
}

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let r = git_in(dir, args);
    if r.ok {
        return Ok(r.out);
    }
    let said = r.err.trim();
    Err(if said.is_empty() { format!("git {} failed", args.iter().find(|a| !a.starts_with('-')).unwrap_or(&"")) } else { said.to_string() })
}

fn line(dir: &Path, args: &[&str]) -> Result<String, String> {
    git(dir, args).map(|s| s.trim().to_string())
}

fn count(dir: &Path, range: &str) -> u64 {
    line(dir, &["rev-list", "--count", range]).ok().and_then(|s| s.parse().ok()).unwrap_or(0)
}

fn branch_exists(top: &Path, branch: &str) -> bool {
    git_in(top, &["rev-parse", "--verify", "-q", &format!("refs/heads/{branch}")]).ok
}

fn ancestor(dir: &Path, older: &str, newer: &str) -> bool {
    git_in(dir, &["merge-base", "--is-ancestor", older, newer]).ok
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn canonical(path: &Path) -> PathBuf {
    dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn tail(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    chars[chars.len().saturating_sub(OUTPUT_KEPT)..].iter().collect()
}

struct WorktreeFingerprint {
    root: String,
    head: String,
    clean: bool,
    tree_hash: String,
}

fn verification_dir() -> PathBuf {
    if let Ok(raw) = std::env::var("SPALE_VERIFICATION_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".spalestudio").join("verification")
}

fn evidence_required() -> bool {
    std::env::var("SPALE_REQUIRE_EVIDENCE").as_deref() == Ok("1")
}

fn snapshot_worktree(dir: &Path) -> Result<WorktreeFingerprint, String> {
    let top = canonical(&PathBuf::from(line(dir, &["rev-parse", "--show-toplevel"])?));
    let head = line(&top, &["rev-parse", "HEAD"])?;
    let listed = git(&top, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"])?;
    let status = git(&top, &["status", "--porcelain=v1", "--untracked-files=all"])?;

    let mut entries: Vec<&str> = listed.split('\0').filter(|s| !s.is_empty()).collect();
    entries.sort_unstable();

    let mut hasher = Sha256::new();
    for rel in entries {
        let full = top.join(rel);
        hasher.update(rel.as_bytes());
        hasher.update([0u8]);
        let Ok(meta) = std::fs::symlink_metadata(&full) else {
            hasher.update(b"missing\0");
            continue;
        };
        let ft = meta.file_type();
        if ft.is_symlink() {
            hasher.update(b"symlink\0");
            if let Ok(target) = std::fs::read_link(&full) {
                hasher.update(target.to_string_lossy().as_bytes());
            }
            hasher.update([0u8]);
        } else if ft.is_file() {
            #[cfg(unix)]
            let mode = {
                use std::os::unix::fs::PermissionsExt;
                meta.permissions().mode() & 0o7777
            };
            #[cfg(not(unix))]
            let mode: u32 = if meta.permissions().readonly() { 0o444 } else { 0o644 };
            hasher.update(format!("file\0{mode:04o}\0").as_bytes());
            if let Ok(bytes) = std::fs::read(&full) {
                hasher.update(&bytes);
            }
        } else if ft.is_dir() {
            hasher.update(b"gitlink\0");
        }
    }
    hasher.update(b"status\0");
    hasher.update(status.as_bytes());
    let digest = hasher.finalize();
    let mut tree_hash = String::with_capacity(digest.len() * 2);
    for b in digest {
        tree_hash.push_str(&format!("{b:02x}"));
    }
    Ok(WorktreeFingerprint {
        root: text(&top),
        head,
        clean: status.trim().is_empty(),
        tree_hash,
    })
}

fn write_evidence_record(snap: &WorktreeFingerprint, check: &str, exit_code: i32, worktree_changed: bool) -> Option<String> {
    let mut raw = [0u8; 16];
    if getrandom::fill(&mut raw).is_err() {
        return None;
    }
    let mut id = String::with_capacity(32);
    for b in raw {
        id.push_str(&format!("{b:02x}"));
    }
    let dir = verification_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return None;
    }
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let record = json!({
        "version": 1,
        "recordType": "check",
        "id": id,
        "kind": "check",
        "command": [check],
        "createdAt": ts.to_string(),
        "root": snap.root,
        "head": snap.head,
        "clean": snap.clean,
        "treeHash": snap.tree_hash,
        "exitCode": exit_code,
        "worktreeChanged": worktree_changed,
    });
    let path = dir.join(format!("{id}.json"));
    let Ok(bytes) = serde_json::to_vec_pretty(&record) else {
        return None;
    };
    if std::fs::write(&path, bytes).is_err() {
        return None;
    }
    Some(id)
}

fn has_valid_evidence_for(dir: &Path) -> Result<bool, String> {
    let current = snapshot_worktree(dir)?;
    let store = verification_dir();
    let Ok(entries) = std::fs::read_dir(&store) else {
        return Ok(false);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if val.get("version").and_then(Value::as_u64) == Some(1)
            && val.get("recordType").and_then(Value::as_str) == Some("check")
            && val.get("exitCode").and_then(Value::as_i64) == Some(0)
            && val.get("worktreeChanged").and_then(Value::as_bool) == Some(false)
            && val.get("root").and_then(Value::as_str) == Some(current.root.as_str())
            && val.get("head").and_then(Value::as_str) == Some(current.head.as_str())
            && val.get("treeHash").and_then(Value::as_str) == Some(current.tree_hash.as_str())
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn usable_branch(branch: &str) -> bool {
    branch.starts_with(PREFIX)
        && branch != INTEGRATION
        && branch.len() <= 120
        && !branch.contains("..")
        && !branch.ends_with('/')
        && branch.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
}

fn usable_commit(commit: &str) -> bool {
    (7..=64).contains(&commit.len()) && commit.chars().all(|c| c.is_ascii_hexdigit())
}

pub fn slug(label: &str) -> String {
    let mut out = String::new();
    for c in label.trim().to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').chars().take(40).collect::<String>();
    if out.is_empty() || out == "integration" { "agent".into() } else { out }
}

fn repo(root: &str) -> Result<Repo, String> {
    if root.trim().is_empty() || root.contains('\0') {
        return Err("No project folder.".into());
    }
    if !cfg!(test) && !core::folder_open_to_run(root) {
        return Err(core::DATA_FOLDER_REFUSAL.into());
    }
    let top = line(Path::new(root), &["rev-parse", "--show-toplevel"]).map_err(|_| "The project folder is not a git repository.".to_string())?;
    let top = canonical(Path::new(&top));
    let name = top.file_name().map(|n| n.to_string_lossy().into_owned()).ok_or("The repository is at the root of a drive, so there is no room beside it for copies.")?;
    let parent = top.parent().ok_or("The repository has no folder above it for copies.")?;
    let sub = canonical(Path::new(root)).strip_prefix(&top).map(Path::to_path_buf).unwrap_or_default();
    Ok(Repo { copies: parent.join(format!("{name}.spale")), top, sub })
}

fn identity(top: &Path) -> Vec<String> {
    let mut out = vec![format!("core.hooksPath={}", text(&top.join(".git").join("spale-no-hooks")))];
    if line(top, &["config", "user.email"]).map_or(true, |s| s.is_empty()) {
        out.push("user.name=SpaleStudio".into());
        out.push("user.email=spalestudio@localhost".into());
    }
    out
}

fn committing<'a>(settings: &'a [String], args: &[&'a str]) -> Vec<&'a str> {
    let mut out = Vec::new();
    for s in settings {
        out.push("-c");
        out.push(s.as_str());
    }
    out.extend_from_slice(args);
    out
}

fn conflicts(dir: &Path) -> Vec<String> {
    git(dir, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default().lines().map(str::to_string).filter(|s| !s.is_empty()).take(FILES_KEPT).collect()
}

fn worktree_of(top: &Path, branch: &str) -> Option<PathBuf> {
    let list = git(top, &["worktree", "list", "--porcelain"]).ok()?;
    let mut path = None;
    for row in list.lines() {
        if let Some(p) = row.strip_prefix("worktree ") {
            path = Some(PathBuf::from(p));
        } else if row == format!("branch refs/heads/{branch}") {
            return path.map(|p| canonical(&p));
        }
    }
    None
}

fn uncommitted(dir: &Path) -> Vec<String> {
    if !dir.is_dir() {
        return Vec::new();
    }
    git(dir, &["status", "--porcelain", "--untracked-files=normal"]).unwrap_or_default().lines().filter(|s| s.len() > 3).map(|s| s[3..].to_string()).take(FILES_KEPT).collect()
}

fn integration_path(repo: &Repo) -> PathBuf {
    repo.copies.join("integration")
}

fn ensure_integration(repo: &Repo) -> Result<PathBuf, Value> {
    let dir = integration_path(repo);
    let fail = |message: String| json!({"ok": true, "state": "error", "message": message});
    let head = line(&repo.top, &["rev-parse", "--verify", "-q", "HEAD^{commit}"]).map_err(|_| fail("The repository has no commit yet.".into()))?;
    std::fs::create_dir_all(&repo.copies).map_err(|e| fail(format!("The folder for copies could not be made: {e}")))?;
    if !branch_exists(&repo.top, INTEGRATION) {
        let _ = git(&repo.top, &["worktree", "prune"]);
        git(&repo.top, &["worktree", "add", "-b", INTEGRATION, &text(&dir), &head]).map_err(fail)?;
        return Ok(canonical(&dir));
    }
    if worktree_of(&repo.top, INTEGRATION).is_none() {
        let _ = git(&repo.top, &["worktree", "prune"]);
        git(&repo.top, &["worktree", "add", &text(&dir), INTEGRATION]).map_err(fail)?;
    }
    let dir = worktree_of(&repo.top, INTEGRATION).unwrap_or_else(|| canonical(&dir));
    let _ = git(&dir, &["merge", "--abort"]);
    git(&dir, &["reset", "--hard", "-q"]).map_err(fail)?;
    if ancestor(&dir, &head, "HEAD") {
        return Ok(dir);
    }
    if ancestor(&dir, "HEAD", &head) {
        git(&dir, &["reset", "--hard", "-q", &head]).map_err(fail)?;
        return Ok(dir);
    }
    let settings = identity(&repo.top);
    let user = line(&repo.top, &["symbolic-ref", "--quiet", "--short", "HEAD"]).unwrap_or_else(|_| "your branch".into());
    let message = format!("Bring in {user}");
    let r = git_in(&dir, &committing(&settings, &["merge", "--no-ff", "--no-edit", "-m", &message, &head]));
    if !r.ok {
        let files = conflicts(&dir);
        let _ = git(&dir, &["merge", "--abort"]);
        let _ = git(&dir, &["reset", "--hard", "-q"]);
        return Err(json!({"ok": true, "state": "conflict", "files": files,
            "message": format!("The agents' merged work and new commits on {user} conflict, so nothing was merged. Resolve it in git, or take the merged work over first.")}));
    }
    Ok(dir)
}

fn run_check(dir: &Path, check: &str) -> Ran {
    #[cfg(windows)]
    let c = {
        use std::os::windows::process::CommandExt;
        let mut c = quiet("cmd");
        c.args(["/d", "/s", "/c"]).raw_arg(format!("\"{check}\""));
        c
    };
    #[cfg(not(windows))]
    let c = {
        let mut c = quiet("sh");
        c.args(["-c", check]);
        c
    };
    let mut c = c;
    c.current_dir(dir).env("CI", "1");
    wait(c, CHECK_LIMIT)
}

fn checked(dir: &Path, check: &str) -> Option<Value> {
    let check = check.trim();
    if check.is_empty() {
        return None;
    }
    let r = run_check(dir, check);
    if r.ok {
        return None;
    }
    let output = tail(&format!("{}{}", r.out, r.err));
    Some(json!({"timedOut": r.timed_out, "output": output}))
}

fn wrap(result: Result<Value, String>) -> Value {
    result.unwrap_or_else(|e| json!({"ok": false, "error": e}))
}

pub fn prepare(root: &str, label: &str) -> Value {
    wrap((|| {
        let repo = repo(root)?;
        let base = line(&repo.top, &["rev-parse", "--verify", "-q", "HEAD^{commit}"]).map_err(|_| "The repository has no commit yet, so there is nothing to copy.".to_string())?;
        let name = slug(label);
        let _queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
        std::fs::create_dir_all(&repo.copies).map_err(|e| format!("The folder for copies could not be made: {e}"))?;
        let (branch, dir) = (1..1000)
            .map(|n| if n == 1 { name.clone() } else { format!("{name}-{n}") })
            .map(|n| (format!("{PREFIX}{n}"), repo.copies.join(&n)))
            .find(|(b, d)| !branch_exists(&repo.top, b) && !d.exists())
            .ok_or("No free name was left for the copy.")?;
        git(&repo.top, &["worktree", "add", "-b", &branch, &text(&dir), &base])?;
        let dir = canonical(&dir);
        let cwd = if repo.sub.as_os_str().is_empty() { dir.clone() } else { dir.join(&repo.sub) };
        Ok(json!({"ok": true, "branch": branch, "path": text(&dir), "cwd": text(&cwd), "base": base}))
    })())
}

pub fn status(root: &str) -> Value {
    let repo = match repo(root) {
        Ok(repo) => repo,
        Err(reason) => return json!({"ok": true, "repo": false, "reason": reason}),
    };
    let user = line(&repo.top, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok();
    if !branch_exists(&repo.top, INTEGRATION) {
        return json!({"ok": true, "repo": true, "userBranch": user, "integration": false, "waiting": 0, "behind": 0, "files": []});
    }
    let waiting = count(&repo.top, &format!("HEAD..{INTEGRATION}"));
    let behind = count(&repo.top, &format!("{INTEGRATION}..HEAD"));
    let files: Vec<Value> = if waiting == 0 {
        Vec::new()
    } else {
        git(&repo.top, &["diff", "--name-status", "--no-renames", &format!("HEAD...{INTEGRATION}")]).unwrap_or_default().lines()
            .filter_map(|row| row.split_once('\t').map(|(s, p)| json!({"status": s, "path": p})))
            .take(FILES_KEPT).collect()
    };
    json!({"ok": true, "repo": true, "userBranch": user, "integration": true, "waiting": waiting, "behind": behind, "files": files,
        "integrationPath": worktree_of(&repo.top, INTEGRATION).map(|p| text(&p))})
}

pub fn branches(root: &str, list: &Value) -> Value {
    let repo = match repo(root) {
        Ok(repo) => repo,
        Err(e) => return json!({"ok": false, "error": e}),
    };
    let target = if branch_exists(&repo.top, INTEGRATION) { INTEGRATION } else { "HEAD" };
    let rows: Vec<Value> = list.as_array().into_iter().flatten().take(64).filter_map(|row| {
        let branch = row["branch"].as_str().filter(|b| usable_branch(b))?;
        if !branch_exists(&repo.top, branch) {
            return Some(json!({"branch": branch, "exists": false}));
        }
        let ahead = count(&repo.top, &format!("{target}..{branch}"));
        let files = git(&repo.top, &["diff", "--name-only", &format!("{target}...{branch}")]).unwrap_or_default().lines().filter(|l| !l.is_empty()).count();
        let dirty = worktree_of(&repo.top, branch).map(|p| uncommitted(&p).len()).unwrap_or(0);
        Some(json!({"branch": branch, "exists": true, "ahead": ahead, "files": files, "uncommitted": dirty}))
    }).collect();
    json!({"ok": true, "branches": rows})
}

pub fn merge(root: &str, branch: &str, label: &str, check: &str) -> Value {
    if !usable_branch(branch) {
        return json!({"ok": false, "error": "Only an agent's own spale/ branch can be merged."});
    }
    let _queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
    let repo = match repo(root) {
        Ok(repo) => repo,
        Err(e) => return json!({"ok": false, "error": e}),
    };
    if !branch_exists(&repo.top, branch) {
        return json!({"ok": true, "state": "missing", "message": format!("{branch} does not exist any more.")});
    }
    let dir = match ensure_integration(&repo) {
        Ok(dir) => dir,
        Err(answer) => return answer,
    };
    let before = match line(&dir, &["rev-parse", "HEAD"]) {
        Ok(sha) => sha,
        Err(e) => return json!({"ok": true, "state": "error", "message": e}),
    };
    if count(&dir, &format!("HEAD..{branch}")) == 0 {
        let left = worktree_of(&repo.top, branch).map(|p| uncommitted(&p)).unwrap_or_default();
        let message = if left.is_empty() {
            format!("{branch} has nothing new: everything on it is already merged, or its agent has not committed yet.")
        } else {
            format!("{branch} has no new commit, but {} changed file(s) in its copy are not committed. Ask its agent to commit them.", left.len())
        };
        return json!({"ok": true, "state": "nothing", "uncommitted": left, "message": message});
    }
    let settings = identity(&repo.top);
    let message = if label.trim().is_empty() { format!("Merge {branch}") } else { format!("Merge {branch} ({})", label.trim().chars().take(80).collect::<String>()) };
    let r = git_in(&dir, &committing(&settings, &["merge", "--no-ff", "--no-edit", "-m", &message, branch]));
    if !r.ok {
        let files = conflicts(&dir);
        let _ = git(&dir, &["merge", "--abort"]);
        let _ = git(&dir, &["reset", "--hard", "-q", &before]);
        let said = if files.is_empty() { r.err.trim().lines().last().unwrap_or("git refused the merge").to_string() } else { format!("{} conflicts with work merged before it", branch) };
        return json!({"ok": true, "state": "conflict", "files": files, "message": said});
    }
    let commit = line(&dir, &["rev-parse", "HEAD"]).unwrap_or_default();
    let files: Vec<String> = git(&dir, &["diff", "--name-only", &before, &commit]).unwrap_or_default().lines().map(str::to_string).filter(|s| !s.is_empty()).take(FILES_KEPT).collect();
    let run_in = if repo.sub.as_os_str().is_empty() { dir.clone() } else { dir.join(&repo.sub) };
    let mut evidence_id: Option<String> = None;
    if !check.trim().is_empty() {
        let before_snap = if evidence_required() { snapshot_worktree(&dir).ok() } else { None };
        if let Some(failed) = checked(&run_in, check) {
            if let Some((b, after_snap)) = before_snap.as_ref().and_then(|b| snapshot_worktree(&dir).ok().map(|a| (b, a))) {
                let changed = b.tree_hash != after_snap.tree_hash;
                let _ = write_evidence_record(&after_snap, check, 1, changed);
            }
            let _ = git(&dir, &["reset", "--hard", "-q", &before]);
            return json!({"ok": true, "state": "checks_failed", "files": files, "timedOut": failed["timedOut"], "output": failed["output"],
                "message": if failed["timedOut"] == true { "The checks did not finish within 20 minutes, so the merge was taken out again." } else { "The checks failed, so the merge was taken out again." }});
        }
        if let Some((b, after_snap)) = before_snap.and_then(|b| snapshot_worktree(&dir).ok().map(|a| (b, a))) {
            let changed = b.tree_hash != after_snap.tree_hash;
            if changed {
                let _ = write_evidence_record(&after_snap, check, 0, true);
                let _ = git(&dir, &["reset", "--hard", "-q", &before]);
                return json!({"ok": true, "state": "checks_failed", "files": files, "timedOut": false, "worktreeChanged": true,
                    "output": "", "message": "The checks modified files in the worktree while running, so the merge was taken out again."});
            }
            evidence_id = write_evidence_record(&after_snap, check, 0, false);
        }
    }
    json!({"ok": true, "state": "merged", "commit": commit, "files": files, "checked": !check.trim().is_empty(), "evidenceId": evidence_id})
}

pub fn changes(root: &str, branch: &str, commit: &str) -> Value {
    let repo = match repo(root) {
        Ok(repo) => repo,
        Err(e) => return json!({"ok": false, "error": e}),
    };
    let (range, left): (Vec<String>, Vec<String>) = if !commit.is_empty() {
        if !usable_commit(commit) {
            return json!({"ok": false, "error": "Not a commit."});
        }
        (vec![format!("{commit}^1"), commit.to_string()], Vec::new())
    } else if branch == INTEGRATION && branch_exists(&repo.top, INTEGRATION) {
        (vec![format!("HEAD...{INTEGRATION}")], Vec::new())
    } else if usable_branch(branch) && branch_exists(&repo.top, branch) {
        let target = if branch_exists(&repo.top, INTEGRATION) { INTEGRATION } else { "HEAD" };
        (vec![format!("{target}...{branch}")], worktree_of(&repo.top, branch).map(|p| uncommitted(&p)).unwrap_or_default())
    } else {
        return json!({"ok": false, "error": "That branch does not exist."});
    };
    let range: Vec<&str> = range.iter().map(String::as_str).collect();
    let mut numstat = vec!["diff", "--numstat", "--no-renames"];
    numstat.extend(&range);
    let files: Vec<Value> = git(&repo.top, &numstat).unwrap_or_default().lines().filter_map(|row| {
        let mut parts = row.splitn(3, '\t');
        let (added, removed, path) = (parts.next()?, parts.next()?, parts.next()?);
        Some(json!({"path": path, "added": added.parse::<u64>().ok(), "removed": removed.parse::<u64>().ok()}))
    }).take(FILES_KEPT).collect();
    let mut patch = vec!["diff", "--no-color", "--no-ext-diff", "--no-renames"];
    patch.extend(&range);
    let mut diff = git(&repo.top, &patch).unwrap_or_default();
    let cut = diff.len() > DIFF_LIMIT;
    if cut {
        let mut at = DIFF_LIMIT;
        while !diff.is_char_boundary(at) {
            at -= 1;
        }
        diff.truncate(at);
    }
    json!({"ok": true, "files": files, "diff": diff, "truncated": cut, "uncommitted": left})
}

pub fn take_over(root: &str) -> Value {
    let _queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
    let repo = match repo(root) {
        Ok(repo) => repo,
        Err(e) => return json!({"ok": false, "error": e}),
    };
    let Ok(user) = line(&repo.top, &["symbolic-ref", "--quiet", "--short", "HEAD"]) else {
        return json!({"ok": true, "state": "refused", "message": "Your folder is not on a branch, so there is nothing to move forward."});
    };
    if !branch_exists(&repo.top, INTEGRATION) || count(&repo.top, &format!("HEAD..{INTEGRATION}")) == 0 {
        return json!({"ok": true, "state": "nothing", "message": "Nothing is waiting to be taken over."});
    }
    let integration_dir = match ensure_integration(&repo) {
        Ok(dir) => dir,
        Err(answer) => return answer,
    };
    if evidence_required() {
        match has_valid_evidence_for(&integration_dir) {
            Ok(true) => {}
            Ok(false) => {
                return json!({"ok": true, "state": "refused", "message": "Takeover requires valid, current exit-0 verification evidence on spale/integration."});
            }
            Err(e) => {
                return json!({"ok": true, "state": "refused", "message": format!("Could not verify integration evidence: {e}")});
            }
        }
    }
    let files = count(&repo.top, &format!("HEAD..{INTEGRATION}"));
    let r = git_in(&repo.top, &["merge", "--ff-only", INTEGRATION]);
    if !r.ok {
        let said = r.err.trim();
        return json!({"ok": true, "state": "refused", "message": if said.is_empty() { "git refused to move your branch forward.".to_string() } else { said.to_string() }});
    }
    json!({"ok": true, "state": "taken", "branch": user, "commits": files})
}

pub fn undo(root: &str, commit: &str, check: &str) -> Value {
    if !usable_commit(commit) {
        return json!({"ok": false, "error": "Not a commit."});
    }
    let _queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
    let repo = match repo(root) {
        Ok(repo) => repo,
        Err(e) => return json!({"ok": false, "error": e}),
    };
    if !branch_exists(&repo.top, INTEGRATION) {
        return json!({"ok": true, "state": "refused", "message": "There is no merged work to undo."});
    }
    let dir = match ensure_integration(&repo) {
        Ok(dir) => dir,
        Err(answer) => return answer,
    };
    let parents = line(&dir, &["rev-list", "--parents", "-n", "1", commit]).unwrap_or_default();
    if parents.split_whitespace().count() != 3 || !ancestor(&dir, commit, "HEAD") {
        return json!({"ok": true, "state": "refused", "message": "That merge is not on the integration branch."});
    }
    let before = line(&dir, &["rev-parse", "HEAD"]).unwrap_or_default();
    let settings = identity(&repo.top);
    let r = git_in(&dir, &committing(&settings, &["revert", "-m", "1", "--no-edit", commit]));
    if !r.ok {
        let files = conflicts(&dir);
        let _ = git(&dir, &["revert", "--abort"]);
        let _ = git(&dir, &["reset", "--hard", "-q", &before]);
        return json!({"ok": true, "state": "conflict", "files": files, "message": "Work merged after it builds on it, so it cannot be taken out alone."});
    }
    let run_in = if repo.sub.as_os_str().is_empty() { dir.clone() } else { dir.join(&repo.sub) };
    if let Some(failed) = checked(&run_in, check) {
        let _ = git(&dir, &["reset", "--hard", "-q", &before]);
        return json!({"ok": true, "state": "checks_failed", "timedOut": failed["timedOut"], "output": failed["output"],
            "message": "Without it the checks fail, so something still needs it. Nothing was changed."});
    }
    json!({"ok": true, "state": "undone", "commit": line(&dir, &["rev-parse", "HEAD"]).unwrap_or_default()})
}

pub fn remove(root: &str, path: &str, branch: &str, base: &str) -> Value {
    wrap((|| {
        let repo = repo(root)?;
        if !usable_branch(branch) {
            return Err("Only an agent's own spale/ branch is removed here.".into());
        }
        let folder = canonical(Path::new(path));
        if path.trim().is_empty() || !core::contains_public(&canonical(&repo.copies), &folder) || folder == canonical(&integration_path(&repo)) {
            return Err("That folder is not an agent's copy.".into());
        }
        let _queue = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
        let left = uncommitted(&folder);
        if !left.is_empty() {
            return Ok(json!({"ok": true, "removed": false, "reason": format!("{} file(s) in it are not committed", left.len())}));
        }
        if branch_exists(&repo.top, branch) {
            let tip = line(&repo.top, &["rev-parse", branch])?;
            let merged = tip == base.trim()
                || ancestor(&repo.top, &tip, "HEAD")
                || (branch_exists(&repo.top, INTEGRATION) && ancestor(&repo.top, &tip, INTEGRATION));
            if !merged {
                return Ok(json!({"ok": true, "removed": false, "reason": "its commits are not merged yet"}));
            }
        }
        let mut tries = 0u64;
        while folder.exists() {
            match git(&repo.top, &["worktree", "remove", &text(&folder)]) {
                Ok(_) => break,
                Err(_) if tries < 4 => {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(600 * tries));
                }
                Err(e) => return Err(e),
            }
        }
        let _ = git(&repo.top, &["worktree", "prune"]);
        if branch_exists(&repo.top, branch) {
            git(&repo.top, &["branch", "-D", branch])?;
        }
        Ok(json!({"ok": true, "removed": true}))
    })())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        root: PathBuf,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.root.parent().unwrap());
        }
    }

    fn run(dir: &Path, args: &[&str]) -> String {
        let mut all = vec!["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main"];
        all.extend_from_slice(args);
        git(dir, &all).unwrap_or_else(|e| panic!("git {args:?}: {e}"))
    }

    fn fixture(name: &str) -> Fixture {
        let base = std::env::temp_dir().join(format!("spale-branches-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let root = base.join("project");
        std::fs::create_dir_all(&root).unwrap();
        run(&root, &["init", "-q"]);
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        std::fs::write(root.join("b.txt"), "two\n").unwrap();
        run(&root, &["add", "-A"]);
        run(&root, &["commit", "-q", "-m", "first"]);
        Fixture { root: canonical(&root) }
    }

    fn commit_in(dir: &Path, file: &str, body: &str) {
        std::fs::write(dir.join(file), body).unwrap();
        run(dir, &["add", "-A"]);
        run(dir, &["commit", "-q", "-m", file]);
    }

    fn pass() -> &'static str {
        if cfg!(windows) { "exit 0" } else { "true" }
    }

    fn fail_when(file: &str) -> String {
        if cfg!(windows) { format!("if exist {file} (echo broken by {file} & exit 1) else (exit 0)") } else { format!("if [ -e {file} ]; then echo broken by {file}; exit 1; fi") }
    }

    fn prepared(root: &Path, label: &str) -> (String, PathBuf, String) {
        let r = prepare(&text(root), label);
        assert_eq!(r["ok"], true, "{r}");
        (r["branch"].as_str().unwrap().to_string(), PathBuf::from(r["path"].as_str().unwrap()), r["base"].as_str().unwrap().to_string())
    }

    #[test]
    fn a_copy_sits_beside_the_project_on_its_own_branch_and_names_are_never_reused() {
        let f = fixture("copy");
        let (branch, path, base) = prepared(&f.root, "Builder 1");
        assert_eq!(branch, "spale/builder-1");
        assert_eq!(path, canonical(&f.root.parent().unwrap().join("project.spale").join("builder-1")));
        assert!(path.join("a.txt").exists());
        assert_eq!(base, line(&f.root, &["rev-parse", "HEAD"]).unwrap());
        let (again, other, _) = prepared(&f.root, "Builder 1");
        assert_eq!(again, "spale/builder-1-2");
        assert_ne!(other, path);
        assert_eq!(slug("  Claude 2 (fix) "), "claude-2-fix");
        assert_eq!(slug("integration"), "agent");
        assert_eq!(slug("??"), "agent");
    }

    #[test]
    fn a_folder_without_a_commit_or_git_gets_no_copy() {
        let base = std::env::temp_dir().join(format!("spale-branches-plain-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let empty = base.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        run(&empty, &["init", "-q"]);
        let r = prepare(&text(&empty), "Builder");
        assert_eq!(r["ok"], false);
        assert!(r["error"].as_str().unwrap().contains("no commit"), "{r}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn work_is_merged_checked_and_taken_out_again_when_the_checks_fail() {
        let f = fixture("merge");
        let root = text(&f.root);
        let (good, good_dir, _) = prepared(&f.root, "Builder 1");
        let (bad, bad_dir, _) = prepared(&f.root, "Builder 2");
        let nothing = merge(&root, &good, "Builder 1", pass());
        assert_eq!(nothing["state"], "nothing", "{nothing}");
        std::fs::write(good_dir.join("c.txt"), "draft\n").unwrap();
        let unsaved = merge(&root, &good, "Builder 1", pass());
        assert_eq!(unsaved["state"], "nothing");
        assert_eq!(unsaved["uncommitted"].as_array().unwrap().len(), 1, "{unsaved}");
        commit_in(&good_dir, "c.txt", "good\n");
        let merged = merge(&root, &good, "Builder 1", pass());
        assert_eq!(merged["state"], "merged", "{merged}");
        assert_eq!(merged["files"], json!(["c.txt"]));
        commit_in(&bad_dir, "broken.txt", "x\n");
        let refused = merge(&root, &bad, "Builder 2", &fail_when("broken.txt"));
        assert_eq!(refused["state"], "checks_failed", "{refused}");
        assert!(refused["output"].as_str().unwrap().contains("broken by broken.txt"), "{refused}");
        let s = status(&root);
        assert_eq!(s["waiting"], 2, "the work and its merge, {s}");
        assert_eq!(s["files"], json!([{"status": "A", "path": "c.txt"}]));
        assert_eq!(line(&f.root, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap(), "main");
        assert!(!f.root.join("c.txt").exists(), "the user's folder is never touched by a merge");
    }

    #[test]
    fn a_conflict_is_called_off_in_the_integration_copy() {
        let f = fixture("conflict");
        let root = text(&f.root);
        let (one, one_dir, _) = prepared(&f.root, "A");
        let (two, two_dir, _) = prepared(&f.root, "B");
        commit_in(&one_dir, "a.txt", "from one\n");
        commit_in(&two_dir, "a.txt", "from two\n");
        assert_eq!(merge(&root, &one, "A", "")["state"], "merged");
        let clash = merge(&root, &two, "B", "");
        assert_eq!(clash["state"], "conflict", "{clash}");
        assert_eq!(clash["files"], json!(["a.txt"]));
        let integ = PathBuf::from(status(&root)["integrationPath"].as_str().unwrap());
        assert!(uncommitted(&integ).is_empty(), "nothing half merged is left behind");
        assert_eq!(std::fs::read_to_string(integ.join("a.txt")).unwrap().trim(), "from one");
    }

    #[test]
    fn taking_over_moves_the_users_branch_forward_and_new_user_commits_are_brought_in() {
        let f = fixture("take");
        let root = text(&f.root);
        let (one, one_dir, base) = prepared(&f.root, "A");
        commit_in(&one_dir, "c.txt", "c\n");
        assert_eq!(merge(&root, &one, "A", "")["state"], "merged");
        commit_in(&f.root, "d.txt", "user\n");
        let (two, two_dir, _) = prepared(&f.root, "B");
        commit_in(&two_dir, "e.txt", "e\n");
        let merged = merge(&root, &two, "B", "");
        assert_eq!(merged["state"], "merged", "{merged}");
        assert_eq!(status(&root)["behind"], 0);
        let waiting: Vec<_> = changes(&root, INTEGRATION, "")["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap().to_string()).collect();
        assert_eq!(waiting, vec!["c.txt", "e.txt"], "what taking over brings, without the user's own commit");
        std::fs::write(f.root.join("c.txt"), "my own edit\n").unwrap();
        let blocked = take_over(&root);
        assert_eq!(blocked["state"], "refused", "{blocked}");
        std::fs::remove_file(f.root.join("c.txt")).unwrap();
        let taken = take_over(&root);
        assert_eq!(taken["state"], "taken", "{taken}");
        for file in ["c.txt", "d.txt", "e.txt"] {
            assert!(f.root.join(file).exists(), "{file}");
        }
        assert_eq!(status(&root)["waiting"], 0);
        let removed = remove(&root, &text(&one_dir), &one, &base);
        assert_eq!(removed["removed"], true, "{removed}");
        assert!(!one_dir.exists());
        assert!(!branch_exists(&f.root, &one));
    }

    #[test]
    fn undo_takes_one_merge_out_and_keeps_the_rest() {
        let f = fixture("undo");
        let root = text(&f.root);
        let (one, one_dir, _) = prepared(&f.root, "A");
        let (two, two_dir, _) = prepared(&f.root, "B");
        commit_in(&one_dir, "c.txt", "c\n");
        commit_in(&two_dir, "e.txt", "e\n");
        let first = merge(&root, &one, "A", "");
        assert_eq!(merge(&root, &two, "B", "")["state"], "merged");
        let commit = first["commit"].as_str().unwrap();
        let undone = undo(&root, commit, pass());
        assert_eq!(undone["state"], "undone", "{undone}");
        let paths: Vec<_> = status(&root)["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap().to_string()).collect();
        assert_eq!(paths, vec!["e.txt"]);
        assert_eq!(undo(&root, "0123456789abcdef", "")["state"], "refused");
        let shown = changes(&root, "", commit);
        assert_eq!(shown["files"][0]["path"], "c.txt", "{shown}");
        assert!(shown["diff"].as_str().unwrap().contains("+c"));
    }

    #[test]
    fn a_copy_with_work_that_is_not_merged_is_kept() {
        let f = fixture("keep");
        let root = text(&f.root);
        let (one, one_dir, base) = prepared(&f.root, "A");
        std::fs::write(one_dir.join("x.txt"), "x\n").unwrap();
        assert_eq!(remove(&root, &text(&one_dir), &one, &base)["removed"], false);
        run(&one_dir, &["add", "-A"]);
        run(&one_dir, &["commit", "-q", "-m", "x"]);
        let kept = remove(&root, &text(&one_dir), &one, &base);
        assert_eq!(kept["removed"], false, "{kept}");
        assert!(kept["reason"].as_str().unwrap().contains("not merged"));
        let shown = changes(&root, &one, "");
        assert_eq!(shown["files"][0]["path"], "x.txt");
        assert_eq!(remove(&root, &text(&f.root), &one, &base)["ok"], false, "only a copy beside the project is removed");
        assert_eq!(merge(&root, "main", "", "")["ok"], false);
        assert_eq!(merge(&root, INTEGRATION, "", "")["ok"], false);
    }
}
