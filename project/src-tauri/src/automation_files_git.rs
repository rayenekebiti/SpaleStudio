use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
#[path = "automation_git_reviewed.rs"]
mod reviewed;
pub fn owns_review(name: &str) -> bool { reviewed::handles(name) }

const ARCHIVE_BYTES: u64 = 32 * 1024 * 1024;
const MEMBER_BYTES: u64 = 16 * 1024 * 1024;
const EXPANDED_BYTES: u64 = 64 * 1024 * 1024;
const MEMBERS: usize = 2000;
const GIT_OUTPUT: u64 = 512 * 1024;

pub fn handles(name: &str) -> bool {
    reviewed::handles(name) || matches!(
        name,
        "archive_inspect"
            | "archive_extract"
            | "file_import_binary"
            | "git_clone"
            | "git_clone_checkout"
            | "git_remote_add"
            | "git_remote_remove"
            | "git_worktrees"
            | "git_worktree_create"
            | "git_commit_details"
            | "git_history_comparison"
    )
}
fn field<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing {key}"))
}
fn blocked(name: &str) -> bool {
    let p = name.to_lowercase();
    [
        ".git",
        ".ssh",
        ".aws",
        ".azure",
        ".codex",
        ".claude",
        ".agents",
        ".spalecontest",
        ".spalecontestswarm",
        "node_modules",
        ".mcp.json",
        "mcp.json",
        "secure.enc",
        ".npmrc",
        ".netrc",
    ]
    .contains(&p.as_str())
        || p.starts_with(".env")
        || p.contains("credentials")
        || [".pem", ".key", ".pfx", ".p12", ".keystore"]
            .iter()
            .any(|s| p.ends_with(s))
}
fn component(name: &str) -> Result<(), String> {
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.ends_with([' ', '.'])
        || name
            .chars()
            .any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
        || blocked(name)
        || ["CON", "PRN", "AUX", "NUL", "CLOCK$", "CONIN$", "CONOUT$"].contains(&stem.as_str())
        || (stem.starts_with("COM") || stem.starts_with("LPT"))
            && (matches!(stem.get(3..), Some("¹" | "²" | "³"))
                || stem.len() == 4 && matches!(stem.as_bytes()[3], b'0'..=b'9'))
    {
        return Err("Archive or destination contains a protected or invalid path component".into());
    }
    Ok(())
}
fn linked(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    m.file_type().is_symlink()
}
fn no_links(path: &Path) -> Result<(), String> {
    for p in path.ancestors() {
        match fs::symlink_metadata(p) {
            Ok(m) if linked(&m) => {
                return Err("Links and junctions require manual file operations".into())
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("Cannot inspect path ancestry".into()),
        }
    }
    Ok(())
}
fn scope(path: &str, root: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if !p.is_absolute()
        || path.starts_with(r"\\")
        || path.contains('\0')
        || path.get(2..).is_some_and(|p| p.contains(':'))
    {
        return Err("Choose an absolute local project path".into());
    }
    let actual = crate::core::real_resolve_public(path);
    let base = crate::core::real_resolve_public(root);
    if !crate::core::contains_public(&base, &actual) || !crate::core::is_inside_trusted(path) {
        return Err("Path is outside the approved trusted project".into());
    }
    for c in p.components() {
        if let std::path::Component::Normal(c) = c {
            component(c.to_str().ok_or("Non-Unicode path")?)?;
        }
    }
    no_links(p)?;
    Ok(p.to_path_buf())
}
fn new_destination(path: &Path) -> Result<(), String> {
    if fs::symlink_metadata(path).is_ok() {
        return Err("Destination already exists; choose a new path".into());
    }
    let parent = path.parent().ok_or("Destination has no parent")?;
    if !parent.is_dir() {
        return Err("Destination parent must already exist".into());
    }
    no_links(parent)
}
fn bytes(path: &Path, cap: u64) -> Result<Vec<u8>, String> {
    let _parents = crate::automation_browser::lock_directory(
        path.parent().ok_or("Source parent is unavailable")?,
    )?;
    no_links(path)?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1).custom_flags(0x00200000);
    }
    let file = options.open(path).map_err(|_| "File is unavailable")?;
    let m = file
        .metadata()
        .map_err(|_| "File metadata is unavailable")?;
    if !m.is_file() || linked(&m) || m.len() > cap {
        return Err("Expected a regular file within the operation size limit".into());
    }
    let mut out = Vec::new();
    file.take(cap + 1)
        .read_to_end(&mut out)
        .map_err(|_| "Cannot read file")?;
    if out.len() as u64 > cap || out.len() as u64 != m.len() {
        return Err("File exceeded its limit or changed while reading".into());
    }
    Ok(out)
}
fn hash(data: &[u8]) -> String {
    Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn archive_name(raw: &str) -> Result<String, String> {
    if raw.len() > 512 || raw.starts_with('/') || raw.contains('\\') {
        return Err("Archive member path is too long or ambiguous".into());
    }
    let name = raw.strip_suffix('/').unwrap_or(raw);
    for part in name.split('/') {
        component(part)?;
    }
    Ok(name.to_owned())
}
fn inspect_bytes(data: &[u8]) -> Result<Value, String> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(data))
        .map_err(|_| "Only readable ZIP archives are supported")?;
    if zip.len() > MEMBERS {
        return Err("Archive exceeds 2000 members".into());
    }
    let mut names = HashSet::new();
    let mut files = HashSet::new();
    let mut rows = Vec::new();
    let mut total = 0u64;
    for i in 0..zip.len() {
        let e = zip
            .by_index(i)
            .map_err(|_| "Encrypted or unreadable ZIP member")?;
        let name = archive_name(e.name())?;
        let key = name.to_lowercase();
        if !names.insert(key.clone()) {
            return Err("Archive contains duplicate or case-colliding destinations".into());
        }
        let mode = e.unix_mode().unwrap_or(0) & 0o170000;
        if mode != 0 && mode != 0o100000 && mode != 0o040000 {
            return Err("Archive links and special files are not supported".into());
        }
        if (mode == 0o040000 && !e.is_dir()) || (mode == 0o100000 && e.is_dir()) {
            return Err("Archive member type is inconsistent".into());
        }
        total = total.checked_add(e.size()).ok_or("Archive size overflow")?;
        if e.size() > MEMBER_BYTES
            || total > EXPANDED_BYTES
            || e.size() > 1024 * 1024 && e.size() > e.compressed_size().saturating_mul(200)
        {
            return Err("Archive exceeds expanded size or compression ratio limits".into());
        }
        if !e.is_dir() {
            files.insert(key);
        }
        rows.push(json!({"path":name,"size":e.size(),"isDirectory":e.is_dir()}));
    }
    for row in &rows {
        let name = row["path"].as_str().unwrap().to_lowercase();
        let mut prefix = String::new();
        let parts: Vec<_> = name.split('/').collect();
        for part in parts.iter().take(parts.len().saturating_sub(1)) {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            if files.contains(&prefix) {
                return Err("Archive file conflicts with a member directory".into());
            }
        }
    }
    let out = json!({"sha256":hash(data),"compressedBytes":data.len(),"expandedBytes":total,"members":rows});
    if out.to_string().len() > GIT_OUTPUT as usize {
        return Err("Archive manifest exceeds the 512 KiB result limit".into());
    }
    Ok(out)
}
fn archive_data(input: &Value) -> Result<(Vec<u8>, Value), String> {
    let data = bytes(Path::new(field(input, "path")?), ARCHIVE_BYTES)?;
    let info = inspect_bytes(&data)?;
    Ok((data, info))
}
fn binary(input: &Value) -> Result<Vec<u8>, String> {
    let encoded = field(input, "base64")?;
    if encoded.len() > 65536 {
        return Err("Binary import is limited to 48 KiB per new file".into());
    }
    let data = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid standard base64")?;
    if data.len() > 49152 || hash(&data) != field(input, "sha256")? {
        return Err("Binary payload size or SHA-256 does not match".into());
    }
    Ok(data)
}
fn remote_url(raw: &str) -> Result<(), String> {
    let u = url::Url::parse(raw).map_err(|_| "Invalid Git HTTPS URL")?;
    if u.scheme() != "https"
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
        || raw.chars().any(char::is_control)
    {
        return Err("Use an HTTPS repository URL without credentials, query or fragment".into());
    }
    Ok(())
}
fn remote_name(raw: &str) -> Result<(), String> {
    if raw.is_empty()
        || raw.len() > 64
        || !raw.as_bytes()[0].is_ascii_alphanumeric()
        || !raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    {
        return Err("Remote names use letters, digits, underscore and hyphen".into());
    }
    Ok(())
}
fn oid(raw: &str) -> Result<(), String> {
    if !matches!(raw.len(), 40 | 64) || !raw.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Select the full immutable commit hash from git_log".into());
    }
    Ok(())
}
fn anonymous_transport() -> Result<(), String> {
    let mut homes: Vec<PathBuf> = ["HOME", "USERPROFILE"]
        .iter()
        .filter_map(|k| std::env::var_os(k).map(PathBuf::from))
        .collect();
    if let (Some(d), Some(p)) = (std::env::var_os("HOMEDRIVE"), std::env::var_os("HOMEPATH")) {
        homes.push(PathBuf::from(format!(
            "{}{}",
            d.to_string_lossy(),
            p.to_string_lossy()
        )));
    }
    if homes
        .iter()
        .any(|h| [".netrc", "_netrc"].iter().any(|n| h.join(n).exists()))
    {
        return Err("A netrc credential file exists; anonymous automation clone is unavailable. Use the manual authenticated clone workflow.".into());
    }
    Ok(())
}
fn empty_checkout(repo: &str) -> Result<(), String> {
    for entry in fs::read_dir(repo).map_err(|_| "Cannot inspect checkout directory")? {
        if entry
            .map_err(|_| "Cannot inspect checkout entry")?
            .file_name()
            != ".git"
        {
            return Err("Initial clone checkout requires an otherwise empty working directory; use normal Git review for existing files".into());
        }
    }
    Ok(())
}

fn git(repo: &str, args: &[&str]) -> Result<String, String> {
    let mut c = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    for (key, _) in std::env::vars_os() {
        let k = key.to_string_lossy().to_ascii_uppercase();
        if k.starts_with("GIT_")
            || k.starts_with("SPALE_AUTOMATION_")
            || ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NETRC"].contains(&k.as_str())
        {
            c.env_remove(key);
        }
    }
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    c.current_dir(repo)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_SYSTEM", null)
        .env("GIT_CONFIG_GLOBAL", null)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_ATTR_NOSYSTEM", "1")
        .env("GIT_CEILING_DIRECTORIES", repo);
    c.args([
        "-c",
        &format!("core.hooksPath={null}"),
        "-c",
        &format!("core.attributesFile={null}"),
        "-c",
        "core.fsmonitor=false",
        "-c",
        "credential.helper=",
        "-c",
        "protocol.allow=never",
        "-c",
        "protocol.https.allow=always",
        "-c",
        "http.followRedirects=false",
        "-c",
        "http.extraHeader=",
        "-c",
        "http.proxy=",
        "-c",
        "http.sslCert=",
        "-c",
        "http.sslKey=",
        "-c",
        "http.cookieFile=",
        "-c",
        "http.saveCookies=false",
        "-c",
        "http.sslVerify=true",
    ]);
    c.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    run_command(c)
}
fn run_command(c: Command) -> Result<String, String> {
    run_command_owned(c, false)
}
fn run_command_owned(c: Command, owned_tree: bool) -> Result<String, String> {
    String::from_utf8(run_command_bytes(c, owned_tree, GIT_OUTPUT as usize)?).map_err(|_| "Git returned non-Unicode data".into())
}
fn run_command_bytes(mut c: Command, owned_tree: bool, output_limit: usize) -> Result<Vec<u8>, String> {
    let mut child = c.spawn().map_err(|_| "Git is unavailable")?;
    let _tree = if owned_tree {
        match crate::lifetime::ProcessTree::assign(child.id()) {
            Ok(tree) => Some(tree),
            Err(_) => { let _ = child.kill(); let _ = child.wait(); return Err("Cannot contain the reviewed Git process tree; no further action was attempted".into()); }
        }
    } else { None };
    fn drain(mut pipe: impl Read, limit: usize) -> (Vec<u8>, bool) {
        let mut v = Vec::new();
        let mut buf = [0u8; 8192];
        let mut truncated = false;
        loop {
            let n = match pipe.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            let keep = n.min(limit.saturating_sub(v.len()));
            v.extend_from_slice(&buf[..keep]);
            truncated |= keep < n;
        }
        (v, truncated)
    }
    let out = child.stdout.take().unwrap();
    let err = child.stderr.take().unwrap();
    let (out_tx, stdout) = std::sync::mpsc::channel();
    let (err_tx, stderr) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = out_tx.send(drain(out, output_limit));
    });
    std::thread::spawn(move || {
        let _ = err_tx.send(drain(err, GIT_OUTPUT as usize));
    });
    let deadline = Instant::now() + Duration::from_secs(60);
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(
                    "Git did not finish within 60 seconds; inspect the destination before retrying"
                        .into(),
                );
            }
        }
    };
    let (out, overflow) = stdout
        .recv_timeout(Duration::from_secs(2))
        .map_err(|_| "Git output did not close; inspect the destination before retrying")?;
    let (_, err_overflow) = stderr
        .recv_timeout(Duration::from_secs(2))
        .map_err(|_| "Git error output did not close; inspect the destination before retrying")?;
    if !status.success() {
        return Err("Git refused this operation; inspect the repository in Studio. No credential-bearing process output is returned.".into());
    }
    if overflow || err_overflow {
        return Err("Git output exceeded this operation's byte limit; narrow this request".into());
    }
    Ok(out)
}
fn repo_scope(repo: &str, root: &str) -> Result<(), String> {
    scope(repo, root)?;
    for arg in ["--show-toplevel", "--absolute-git-dir", "--git-common-dir"] {
        let out = git(repo, &["rev-parse", arg])?;
        let p = Path::new(out.trim());
        let p = if p.is_absolute() {
            p.to_path_buf()
        } else {
            Path::new(repo).join(p)
        };
        no_links(&p)?;
        let actual = crate::core::real_resolve_public(&p.to_string_lossy());
        if !crate::core::contains_public(&crate::core::real_resolve_public(root), &actual) {
            return Err("Repository metadata is outside this approved project".into());
        }
    }
    Ok(())
}
fn checkout_safe(repo: &str, commit: &str) -> Result<(), String> {
    let config = git(repo, &["config", "--includes", "--null", "--list"])?;
    if config.split('\0').any(|row| {
        row.split_once('\n').is_some_and(|(key, _)| {
            key.starts_with("filter.")
                || key == "core.sshcommand"
                || key.starts_with("url.") && key.ends_with(".insteadof")
        })
    }) {
        return Err(
            "Configured filters or custom transports require the manual worktree workflow".into(),
        );
    }
    let tree = git(repo, &["ls-tree", "-rlz", commit])?;
    let mut count = 0;
    let mut total = 0u64;
    let mut paths = Vec::new();
    for entry in tree.split('\0').filter(|r| !r.is_empty()) {
        count += 1;
        if count > 5000 {
            return Err("Worktree exceeds 5000 tracked entries".into());
        }
        let (meta, name) = entry.split_once('\t').ok_or("Invalid Git tree entry")?;
        if !meta.starts_with("100644 blob ") && !meta.starts_with("100755 blob ") {
            return Err("Worktrees with symlinks or submodules require the manual workflow".into());
        }
        let size = meta
            .split_whitespace()
            .nth(3)
            .and_then(|n| n.parse::<u64>().ok())
            .ok_or("Cannot bound worktree object size")?;
        total = total.checked_add(size).ok_or("Worktree size overflow")?;
        if size > 64 * 1024 * 1024 || total > 256 * 1024 * 1024 {
            return Err("Worktree exceeds 64 MiB per file or 256 MiB in total".into());
        }
        archive_name(name)?;
        paths.push(name);
    }
    let source = format!("--source={commit}");
    for batch in paths.chunks(32) {
        let mut args = vec!["check-attr", &source, "-z", "--all", "--"];
        args.extend_from_slice(batch);
        let attributes = git(repo, &args)?;
        let rows: Vec<_> = attributes.split_terminator('\0').collect();
        if rows.len() % 3 != 0 {
            return Err("Cannot verify the reviewed commit's checkout attributes".into());
        }
        for row in rows.chunks_exact(3) {
            if !batch.contains(&row[0]) || row[1].is_empty() {
                return Err("Git returned unexpected checkout attributes".into());
            }
            if row[1] == "filter" {
                return Err("Committed checkout filters require the manual workflow; raw filtered or LFS pointer files will not be silently substituted".into());
            }
        }
    }
    Ok(())
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if reviewed::handles(name) { return reviewed::preflight(name, input, root); }
    if !handles(name) {
        return Err("Unsupported bounded file/Git operation".into());
    }
    let path = scope(field(input, "path")?, root)?;
    let mut review = json!({"operation":name,"path":path});
    match name {
        "archive_inspect" => {
            review["archive"] = archive_data(input)?.1;
        }
        "archive_extract" => {
            let (_, info) = archive_data(input)?;
            if info["sha256"] != input["expectedSha256"] {
                return Err("Archive changed; request archive_inspect again".into());
            }
            let dest = scope(field(input, "destination")?, root)?;
            new_destination(&dest)?;
            if let Some(member) = input["member"].as_str() {
                let safe = archive_name(member)?;
                if !info["members"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|r| r["path"] == safe && r["isDirectory"] == false)
                {
                    return Err("Choose an exact regular member from archive_inspect".into());
                }
            }
            review["archive"] = info;
            review["destination"] = json!(dest);
            review["member"] = input["member"].clone();
        }
        "file_import_binary" => {
            new_destination(&path)?;
            let data = binary(input)?;
            review["bytes"] = json!(data.len());
            review["sha256"] = json!(hash(&data));
        }
        "git_clone" => {
            new_destination(&path)?;
            remote_url(field(input, "url")?)?;
            anonymous_transport()?;
            review["url"] = input["url"].clone();
            review["checkedOut"] = json!(false);
        }
        _ => {
            repo_scope(field(input, "path")?, root)?;
            if matches!(
                name,
                "git_remote_add"
                    | "git_remote_remove"
                    | "git_worktree_create"
                    | "git_clone_checkout"
            ) {
                let state = crate::fsgit::automation_state(field(input, "path")?)?;
                if state["revision"] != input["expectedRevision"] {
                    return Err("Repository changed; request git_snapshot again".into());
                }
                review["repository"] = state;
            }
            match name {
                "git_remote_add" => {
                    remote_name(field(input, "name")?)?;
                    remote_url(field(input, "url")?)?;
                }
                "git_remote_remove" => {
                    remote_name(field(input, "name")?)?;
                }
                "git_worktree_create" => {
                    let dest = scope(field(input, "destination")?, root)?;
                    new_destination(&dest)?;
                    let branch = field(input, "branch")?;
                    if !crate::fsgit::branch_name_ok(branch) {
                        return Err("Invalid new worktree branch".into());
                    }
                    let commit = field(input, "commit")?;
                    oid(commit)?;
                    checkout_safe(field(input, "path")?, commit)?;
                }
                "git_clone_checkout" => {
                    let commit = field(input, "commit")?;
                    oid(commit)?;
                    empty_checkout(field(input, "path")?)?;
                    checkout_safe(field(input, "path")?, commit)?;
                }
                "git_commit_details" => oid(field(input, "commit")?)?,
                "git_history_comparison" => {
                    if !input["limit"]
                        .as_u64()
                        .is_some_and(|n| (1..=100).contains(&n))
                    {
                        return Err("History limit must be 1 to 100".into());
                    }
                }
                _ => {}
            }
        }
    }
    Ok(review)
}
fn archive_directory(
    dest: &Path,
    path: &Path,
    known: &mut HashSet<PathBuf>,
    guards: &mut Vec<fs::File>,
) -> Result<(), String> {
    let relative = path
        .strip_prefix(dest)
        .map_err(|_| "Archive directory escaped its destination")?;
    let mut current = dest.to_path_buf();
    for part in relative.components() {
        current.push(part);
        if known.contains(&current) {
            continue;
        }
        match fs::create_dir(&current) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err("Cannot create archive directory".into()),
        }
        let mut pinned = crate::automation_browser::lock_directory(&current)?;
        guards.push(
            pinned
                .pop()
                .ok_or("Archive directory could not be pinned")?,
        );
        known.insert(current.clone());
    }
    Ok(())
}
fn extract(data: &[u8], dest: &Path, only: Option<&str>) -> Result<Value, String> {
    inspect_bytes(data)?;
    let _parents = crate::automation_browser::lock_directory(
        dest.parent()
            .ok_or("Archive destination parent is unavailable")?,
    )?;
    new_destination(dest)?;
    fs::create_dir(dest).map_err(|_| "Cannot reserve new extraction directory")?;
    let mut guards = crate::automation_browser::lock_directory(dest)?;
    let mut known = HashSet::from([dest.to_path_buf()]);
    let result = (|| -> Result<Value, String> {
        let mut zip =
            zip::ZipArchive::new(std::io::Cursor::new(data)).map_err(|_| "Invalid archive")?;
        let mut written = 0;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).map_err(|_| "Cannot open member")?;
            let name = archive_name(entry.name())?;
            if only.is_some_and(|s| s != name) {
                continue;
            }
            let target = dest.join(&name);
            no_links(&target)?;
            if entry.is_dir() {
                archive_directory(dest, &target, &mut known, &mut guards)?;
                continue;
            }
            archive_directory(
                dest,
                target.parent().ok_or("Member has no parent")?,
                &mut known,
                &mut guards,
            )?;
            no_links(&target)?;
            let mut out = crate::automation_browser::create_new_file(&target)
                .map_err(|_| "Member destination exists or cannot be created")?;
            let expected = entry.size();
            let copied = std::io::copy(&mut entry.by_ref().take(expected + 1), &mut out)
                .map_err(|_| "Member data or CRC is invalid")?;
            if copied != expected {
                return Err("Expanded member does not match its declared size".into());
            }
            out.sync_all()
                .map_err(|_| "Cannot flush extracted member")?;
            written += 1;
        }
        Ok(json!({"destination":dest,"files":written}))
    })();
    result.map_err(|e| {
        format!(
            "{e}; partial files may remain only in {}. Inspect that destination before retrying.",
            dest.display()
        )
    })
}
pub fn execute(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if reviewed::handles(name) { return reviewed::execute(name, input, root); }
    preflight(name, input, root)?;
    let path = field(input, "path")?;
    let source = Path::new(path);
    let _parents = crate::automation_browser::lock_directory(if source.is_dir() {
        source
    } else {
        source.parent().ok_or("Operation parent is unavailable")?
    })?;
    let _destination = if let Some(path) = input["destination"].as_str() {
        crate::automation_browser::lock_directory(
            Path::new(path)
                .parent()
                .ok_or("Destination parent is unavailable")?,
        )?
    } else {
        Vec::new()
    };
    preflight(name, input, root)?;
    match name {
        "archive_inspect" => Ok(archive_data(input)?.1),
        "archive_extract" => {
            let (data, info) = archive_data(input)?;
            if info["sha256"] != input["expectedSha256"] {
                return Err("Archive changed before extraction".into());
            }
            extract(
                &data,
                Path::new(field(input, "destination")?),
                input["member"].as_str(),
            )
        }
        "file_import_binary" => {
            let data = binary(input)?;
            no_links(Path::new(path))?;
            let mut out = crate::automation_browser::create_new_file(Path::new(path))
                .map_err(|_| "Destination exists or cannot be created")?;
            out.write_all(&data)
                .and_then(|_| out.sync_all())
                .map_err(|_| "Could not finish binary import; inspect the new destination")?;
            Ok(json!({"path":path,"bytes":data.len(),"sha256":hash(&data)}))
        }
        "git_clone" => {
            fs::create_dir(path).map_err(|_| "Cannot reserve new clone destination")?;
            let _clone = crate::automation_browser::lock_directory(Path::new(path))?;
            git(
                path,
                &[
                    "clone",
                    "--depth=1",
                    "--single-branch",
                    "--no-tags",
                    "--no-checkout",
                    "--no-recurse-submodules",
                    "--template=",
                    "--",
                    field(input, "url")?,
                    ".",
                ],
            )?;
            Ok(
                json!({"path":path,"cloned":true,"checkedOut":false,"shallow":true,"note":"Read git_log and git_snapshot, then separately approve git_clone_checkout with an exact commit. Failed clones may leave this new directory; inspect it before retrying."}),
            )
        }
        "git_clone_checkout" => {
            git(
                path,
                &[
                    "checkout",
                    "--detach",
                    "--force",
                    field(input, "commit")?,
                    "--",
                ],
            )?;
            Ok(json!({"path":path,"checkedOut":true,"commit":input["commit"],"detached":true}))
        }
        "git_remote_add" => {
            git(
                path,
                &[
                    "remote",
                    "add",
                    "--",
                    field(input, "name")?,
                    field(input, "url")?,
                ],
            )?;
            Ok(json!({"added":input["name"]}))
        }
        "git_remote_remove" => {
            git(path, &["remote", "remove", "--", field(input, "name")?])?;
            Ok(json!({"removed":input["name"]}))
        }
        "git_worktree_create" => {
            git(
                path,
                &[
                    "worktree",
                    "add",
                    "-b",
                    field(input, "branch")?,
                    "--",
                    field(input, "destination")?,
                    field(input, "commit")?,
                ],
            )?;
            Ok(
                json!({"path":input["destination"],"branch":input["branch"],"commit":input["commit"]}),
            )
        }
        "git_worktrees" => {
            let text = git(path, &["worktree", "list", "--porcelain", "-z"])?;
            let mut rows = Vec::new();
            let mut row = json!({});
            for field in text.split('\0') {
                if field.is_empty() {
                    if row.get("path").is_some() {
                        rows.push(row);
                        row = json!({});
                    }
                    continue;
                }
                if let Some(p) = field.strip_prefix("worktree ") {
                    if scope(p, root).is_err() {
                        row = json!({});
                    } else {
                        row["path"] = json!(p);
                    }
                } else if row.get("path").is_some() {
                    if let Some(v) = field.strip_prefix("HEAD ") {
                        row["commit"] = json!(v);
                    } else if let Some(v) = field.strip_prefix("branch ") {
                        row["branch"] = json!(v);
                    } else if field == "detached" {
                        row["detached"] = json!(true);
                    }
                }
            }
            if row.get("path").is_some() {
                rows.push(row);
            }
            Ok(json!({"worktrees":rows}))
        }
        "git_commit_details" => commit_details(path, field(input, "commit")?),
        "git_history_comparison" => history_comparison(path, input["limit"].as_u64().unwrap_or(20)),
        _ => Err("Unsupported bounded file/Git operation".into()),
    }
}

fn commit_details(path: &str, commit: &str) -> Result<Value, String> {
    let text = git(
        path,
        &[
            "show",
            "--no-patch",
            "--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%b",
            commit,
            "--",
        ],
    )?;
    let fields: Vec<_> = text.splitn(6, '\0').collect();
    if fields.len() != 6 {
        return Err("Cannot parse commit metadata".into());
    }
    let changes = git(
        path,
        &[
            "show",
            "--format=",
            "--name-status",
            "--first-parent",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            commit,
            "--",
        ],
    )?;
    let result = json!({"commit":fields[0],"parents":fields[1].split_whitespace().collect::<Vec<_>>(),"author":fields[2],"authoredAt":fields[3],"subject":fields[4],"body":fields[5],"changesText":changes,"note":"Git-quoted paths; merge changes compare the first parent. No file contents."});
    if result.to_string().len() > GIT_OUTPUT as usize {
        return Err("Commit details exceed the 512 KiB result cap".into());
    }
    Ok(result)
}
fn history_comparison(path: &str, limit: u64) -> Result<Value, String> {
    let head = git(path, &["rev-parse", "--verify", "HEAD^{commit}"])?;
    let head = head.trim();
    oid(head)?;
    let upstream = match git(path, &["rev-parse", "--verify", "@{upstream}^{commit}"]) {
        Ok(s) => s,
        Err(_) => {
            return Ok(
                json!({"head":head,"upstreamCommit":null,"localOnlyText":"","remoteOnlyText":"","warnings":["No resolvable local upstream; this operation never fetches."]}),
            )
        }
    };
    let upstream = upstream.trim();
    oid(upstream)?;
    let count = git(
        path,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{head}...{upstream}"),
            "--",
        ],
    )?;
    let limit = format!("--max-count={}", limit.clamp(1, 100));
    let format = "--format=%H%x09%aI%x09%an%x09%s";
    let local = git(
        path,
        &[
            "log",
            "--no-color",
            &limit,
            format,
            &format!("{upstream}..{head}"),
            "--",
        ],
    )?;
    let remote = git(
        path,
        &[
            "log",
            "--no-color",
            &limit,
            format,
            &format!("{head}..{upstream}"),
            "--",
        ],
    )?;
    let counts: Vec<_> = count.split_whitespace().collect();
    let out = json!({"head":head,"upstreamCommit":upstream,"ahead":counts.first().and_then(|s|s.parse::<u64>().ok()),"behind":counts.get(1).and_then(|s|s.parse::<u64>().ok()),"localOnlyText":local,"remoteOnlyText":remote,"format":"hash TAB author date TAB author TAB subject","warnings":[]});
    if out.to_string().len() > GIT_OUTPUT as usize {
        return Err("History comparison exceeds the 512 KiB result cap".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, data) in entries {
            w.start_file(
                *name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored),
            )
            .unwrap();
            w.write_all(data).unwrap();
        }
        w.finish().unwrap().into_inner()
    }
    #[test]
    fn automation_archive_refuses_traversal_aliases_and_protected_entries() {
        for bad in [
            "../escape",
            "/absolute",
            "C:/drive",
            "dir\\file",
            "dir/../escape",
            ".git/config",
            "x/.env",
            "x/NUL.txt",
            "x/conin$",
            "a./b",
            "a//b",
        ] {
            assert!(inspect_bytes(&fixture(&[(bad, b"x")])).is_err(), "{bad}");
        }
        for rows in [
            vec![("A.txt", &b"1"[..]), ("a.txt", &b"2"[..])],
            vec![("parent", &b"1"[..]), ("parent/child", &b"2"[..])],
        ] {
            assert!(inspect_bytes(&fixture(&rows)).is_err());
        }
    }
    #[test]
    fn automation_archive_extracts_only_new_directory_and_preserves_bytes() {
        let dir = std::env::temp_dir().join(format!(
            "spale-automation-archive-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&dir).unwrap();
        let data = fixture(&[("dir/file.bin", &[0, 255, 2]), ("other.txt", b"untouched")]);
        let dest = dir.join("new");
        let info = inspect_bytes(&data).unwrap();
        assert_eq!(info["members"].as_array().unwrap().len(), 2);
        let out = extract(&data, &dest, Some("dir/file.bin")).unwrap();
        assert_eq!(out["files"], 1);
        assert_eq!(fs::read(dest.join("dir/file.bin")).unwrap(), [0, 255, 2]);
        assert!(!dest.join("other.txt").exists());
        assert!(extract(&data, &dest, None).is_err());
        assert_eq!(fs::read(dest.join("dir/file.bin")).unwrap(), [0, 255, 2]);
        fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn automation_binary_import_and_git_url_bounds() {
        let data = [0, 255, 1];
        let v = json!({"base64":base64::engine::general_purpose::STANDARD.encode(data),"sha256":hash(&data)});
        assert_eq!(binary(&v).unwrap(), data);
        let mut bad = v.clone();
        bad["sha256"] = json!("wrong");
        assert!(binary(&bad).is_err());
        assert!(remote_url("https://example.invalid/repo.git").is_ok());
        for url in [
            "file:///tmp/repo",
            "ext::evil",
            "ssh://example/repo",
            "https://user:pass@example/repo",
            "https://example/repo?token=secret",
            "https://example/repo#fragment",
        ] {
            assert!(remote_url(url).is_err(), "{url}");
        }
        for name in ["--upload-pack=evil", "a.b", "../origin"] {
            assert!(remote_name(name).is_err());
        }
    }
    #[test]
    fn automation_git_worktree_does_not_run_hooks_and_refuses_filters() {
        let dir = std::env::temp_dir().join(format!(
            "spale-automation-worktree-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&dir).unwrap();
        let repo = dir.to_str().unwrap();
        git(repo, &["init"]).unwrap();
        fs::write(dir.join("source.txt"), "fixture").unwrap();
        git(repo, &["add", "--", "source.txt"]).unwrap();
        git(
            repo,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "-m",
                "fixture",
            ],
        )
        .unwrap();
        let commit = git(repo, &["rev-parse", "HEAD"]).unwrap();
        let commit = commit.trim();
        checkout_safe(repo, commit).unwrap();
        let detail = commit_details(repo, commit).unwrap();
        assert_eq!(detail["subject"], "fixture");
        assert!(detail["changesText"]
            .as_str()
            .unwrap()
            .contains("source.txt"));
        assert!(history_comparison(repo, 20).unwrap()["upstreamCommit"].is_null());
        let hook = dir.join(".git/hooks/post-checkout");
        fs::write(&hook, "#!/bin/sh\nprintf unexpected > hook-ran.txt\n").unwrap();
        let dest = dir.join("worktree");
        git(
            repo,
            &[
                "worktree",
                "add",
                "-b",
                "fixture-worktree",
                "--",
                dest.to_str().unwrap(),
                commit,
            ],
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(dest.join("source.txt")).unwrap(),
            "fixture"
        );
        assert!(!dest.join("hook-ran.txt").exists());
        git(
            repo,
            &[
                "remote",
                "add",
                "--",
                "fixture",
                "https://example.invalid/repo.git",
            ],
        )
        .unwrap();
        git(repo, &["remote", "remove", "--", "fixture"]).unwrap();
        git(
            repo,
            &["config", "filter.fixture.smudge", "forbidden-helper"],
        )
        .unwrap();
        assert!(checkout_safe(repo, commit).unwrap_err().contains("filters"));
        git(repo, &["config", "--remove-section", "filter.fixture"]).unwrap();
        git(repo, &["worktree", "remove", "--", dest.to_str().unwrap()]).unwrap();
        let clone = dir.join("empty-clone");
        git(
            repo,
            &[
                "-c",
                "protocol.file.allow=always",
                "clone",
                "--no-checkout",
                "--no-hardlinks",
                "--",
                repo,
                clone.to_str().unwrap(),
            ],
        )
        .unwrap();
        let clone_path = clone.to_str().unwrap();
        empty_checkout(clone_path).unwrap();
        checkout_safe(clone_path, commit).unwrap();
        let comparison = history_comparison(clone_path, 20).unwrap();
        assert_eq!(comparison["ahead"], 0);
        assert_eq!(comparison["behind"], 0);
        git(
            clone_path,
            &["checkout", "--detach", "--force", commit, "--"],
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(clone.join("source.txt")).unwrap(),
            "fixture"
        );
        assert!(empty_checkout(clone_path).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_git_committed_filter_attributes_are_not_silently_bypassed() {
        let dir = std::env::temp_dir().join(format!(
            "spale-automation-attributes-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&dir).unwrap();
        let repo = dir.to_str().unwrap();
        git(repo, &["init"]).unwrap();
        fs::write(dir.join("source.txt"), "fixture").unwrap();
        git(repo, &["add", "--", "source.txt"]).unwrap();
        let commit_args = [
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "-m",
            "fixture",
        ];
        git(repo, &commit_args).unwrap();
        let ordinary = git(repo, &["rev-parse", "HEAD"]).unwrap();
        checkout_safe(repo, ordinary.trim()).unwrap();
        fs::write(
            dir.join(".gitattributes"),
            "[attr]opaque filter=lfs\n*.txt opaque\n",
        )
        .unwrap();
        git(repo, &["add", "--", ".gitattributes"]).unwrap();
        git(repo, &commit_args).unwrap();
        let filtered = git(repo, &["rev-parse", "HEAD"]).unwrap();
        assert!(checkout_safe(repo, filtered.trim())
            .unwrap_err()
            .contains("filters"));
        for driver in ["unset", "unspecified"] {
            fs::write(
                dir.join(".gitattributes"),
                format!("*.txt filter={driver}\n"),
            )
            .unwrap();
            git(repo, &["add", "--", ".gitattributes"]).unwrap();
            git(repo, &commit_args).unwrap();
            let commit = git(repo, &["rev-parse", "HEAD"]).unwrap();
            assert!(checkout_safe(repo, commit.trim())
                .unwrap_err()
                .contains("filters"));
        }
        fs::write(dir.join(".gitattributes"), "*.txt -filter\n").unwrap();
        assert!(checkout_safe(repo, filtered.trim())
            .unwrap_err()
            .contains("filters"));
        checkout_safe(repo, ordinary.trim()).unwrap();
        let external = dir.join("external-attributes");
        fs::write(&external, "*.txt filter=external\n").unwrap();
        git(
            repo,
            &["config", "core.attributesFile", external.to_str().unwrap()],
        )
        .unwrap();
        checkout_safe(repo, ordinary.trim()).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_archive_rejects_link_and_resource_bombs() {
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        writer
            .add_symlink(
                "link",
                "../escape",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        let data = writer.finish().unwrap().into_inner();
        assert!(inspect_bytes(&data).unwrap_err().contains("links"));
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        writer
            .start_file(
                "huge.bin",
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
        writer.write_all(&vec![0u8; 2 * 1024 * 1024]).unwrap();
        let data = writer.finish().unwrap().into_inner();
        assert!(inspect_bytes(&data).unwrap_err().contains("compression"));
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for i in 0..=MEMBERS {
            writer
                .start_file(
                    format!("file-{i}"),
                    zip::write::SimpleFileOptions::default(),
                )
                .unwrap();
        }
        let data = writer.finish().unwrap().into_inner();
        assert!(inspect_bytes(&data).unwrap_err().contains("2000"));
    }
}
