use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    path::Path,
};
type Result<T> = std::result::Result<T, String>;
const FILE_LIMIT: u64 = 8 * 1024 * 1024;
const TOTAL_LIMIT: u64 = 64 * 1024 * 1024;
fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn content_revision(sha: &str) -> String {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    digest(format!("{}:{sha}", KEY.get_or_init(crate::core::new_uuid)).as_bytes())
}
fn names(dir: &Path) -> Result<Vec<String>> {
    let mut names = Vec::new();
    let mut scanned = 0;
    for entry in fs::read_dir(dir).map_err(|_| "Input log directory is unavailable")? {
        scanned += 1;
        if scanned > 4096 {
            return Err("Too many directory entries for bounded profile log cleanup".into());
        }
        let entry = entry.map_err(|_| "Input log directory changed")?;
        if entry.path().extension().and_then(|s| s.to_str()) != Some("jsonl") {
            continue;
        }
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| "An input log filename is not UTF-8")?;
        if name.len() > 240
            || name
                .chars()
                .any(|c| c.is_control() || matches!(c, ':' | '/' | '\\'))
        {
            return Err("An input log filename needs manual review".into());
        }
        names.push(name);
        if names.len() > 256 {
            return Err("More than 256 input logs; use bounded batches in the app".into());
        }
    }
    names.sort();
    Ok(names)
}
fn identity(file: &File) -> Result<Value> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| "Cannot inspect exact input log identity")?;
    if info.nNumberOfLinks != 1 || info.dwFileAttributes & 0x410 != 0 {
        return Err("Linked or non-file input logs need manual review".into());
    }
    Ok(
        json!({"volume":info.dwVolumeSerialNumber,"high":info.nFileIndexHigh,"low":info.nFileIndexLow}),
    )
}
fn snapshot(dir: &Path, write: bool) -> Result<(Value, Vec<File>, Vec<File>)> {
    if !dir
        .try_exists()
        .map_err(|_| "Cannot inspect input log directory")?
    {
        return Ok((
            json!({"directory":dir,"files":[],"totalBytes":0}),
            Vec::new(),
            Vec::new(),
        ));
    }
    let guards = crate::automation_browser::lock_directory(dir)?;
    let selected = names(dir)?;
    let mut rows = Vec::new();
    let mut files = Vec::new();
    let mut total = 0;
    for name in &selected {
        use std::os::windows::fs::OpenOptionsExt;
        let mut options = OpenOptions::new();
        options
            .access_mode(0x80000000 | if write { 0x10000 } else { 0 })
            .share_mode(if write { 0 } else { 1 })
            .custom_flags(0x00200000);
        let mut file = options.open(dir.join(name)).map_err(|_| {
            "An input log is busy or unavailable; preserve active work and retry after it closes"
        })?;
        let id = identity(&file)?;
        let length = file
            .metadata()
            .map_err(|_| "Cannot inspect input log size")?
            .len();
        if length > FILE_LIMIT || total + length > TOTAL_LIMIT {
            return Err(
                "Profile log cleanup exceeds the 8 MiB per-file or 64 MiB total limit".into(),
            );
        }
        let mut hasher = Sha256::new();
        let mut buffer = [0u8; 65536];
        let mut actual = 0;
        loop {
            let count = file
                .read(&mut buffer)
                .map_err(|_| "Cannot read exact input log bytes")?;
            if count == 0 {
                break;
            }
            actual += count as u64;
            if actual > length {
                return Err("Input log changed during review".into());
            }
            hasher.update(&buffer[..count]);
        }
        if actual != length {
            return Err("Input log changed during review".into());
        }
        let sha: String = hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        rows.push(json!({"name":name,"bytes":length,"contentRevision":content_revision(&sha),"identity":id}));
        files.push(file);
        total += length;
    }
    if names(dir)? != selected {
        return Err("The input log manifest changed; review again".into());
    }
    Ok((
        json!({"directory":dir,"files":rows,"totalBytes":total}),
        files,
        guards,
    ))
}
fn review_at(dir: &Path, account: &str) -> Result<Value> {
    let (manifest, _, _) = snapshot(dir, false)?;
    let revision =
        digest(&serde_json::to_vec(&manifest).map_err(|_| "Cannot encode log manifest")?);
    Ok(
        json!({"account":account,"revision":revision,"manifest":manifest,"scope":"Entire current OS-profile input-log folder across all projects (checkout log folder when running from source)","effect":"Remove only these exact direct .jsonl files from the log list by same-folder no-replace recovery rename. Original bytes remain in named .spale-log-recovery files. Empty and malformed logs are included; unrelated files and newly created logs are preserved.","contentReturned":false,"requiresNoRegisteredTerminals":true}),
    )
}
pub fn handles(name: &str) -> bool {
    matches!(name, "agent_logs_profile_plan" | "agent_logs_profile_purge")
}
pub fn preflight(name: &str, input: &Value) -> Result<Value> {
    if !handles(name) {
        return Err("Unsupported profile log operation".into());
    }
    let account = crate::automation::current_account_binding().ok_or("No current account")?;
    let review = review_at(&crate::agent::log_directory_path(), &account)?;
    if name == "agent_logs_profile_purge" && input["expectedRevision"] != review["revision"] {
        return Err("Profile logs changed; read a fresh cleanup plan".into());
    }
    Ok(review)
}
fn purge_at(dir: &Path, review: &Value, active: impl Fn() -> bool) -> Result<Value> {
    let (manifest, files, _guards) = snapshot(dir, true)?;
    if manifest != review["manifest"] {
        return Err("The reviewed profile log manifest changed".into());
    }
    let mut moved = Vec::new();
    let mut error = None;
    for (row, file) in manifest["files"]
        .as_array()
        .unwrap()
        .iter()
        .zip(files.iter())
    {
        if !active() {
            error = Some("Account or access session changed; remaining logs preserved".to_owned());
            break;
        }
        let name = row["name"].as_str().unwrap();
        let recovery = format!(".spale-log-recovery-{}", crate::core::new_uuid());
        if let Err(problem) =
            crate::automation_skills_local::rename_held(file, std::ffi::OsStr::new(&recovery))
        {
            error = Some(problem);
            break;
        }
        moved.push(json!({"name":name,"recoveryPath":dir.join(recovery),"contentRevision":row["contentRevision"],"bytes":row["bytes"]}));
    }
    Ok(
        json!({"complete":error.is_none(),"partial":error.is_some()&&!moved.is_empty(),"removedFromLogList":moved.len(),"recovery":moved,"error":error,"bytesDeleted":false,"retryAutomatically":false}),
    )
}
pub fn execute(
    name: &str,
    input: &Value,
    review: &Value,
    session: &str,
    terminals: &crate::term::Terminals,
) -> Result<Value> {
    if preflight(name, input)? != *review {
        return Err("Reviewed profile cleanup changed".into());
    }
    if name == "agent_logs_profile_plan" {
        return Ok(review.clone());
    }
    crate::lifetime::with_idle_project(|| {
        if !terminals.list().as_array().is_some_and(Vec::is_empty) {
            return Err("Registered terminals still own work. Close them explicitly before profile-wide cleanup".into());
        }
        purge_at(&crate::agent::log_directory_path(), review, || {
            crate::automation::native_action_active(session)
                && crate::automation::current_account_binding().as_deref()
                    == review["account"].as_str()
        })
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_profile_logs_late_arrival_is_not_part_of_the_reviewed_purge() {
        let dir = fixture();
        fs::write(dir.join("a.jsonl"), b"old").unwrap();
        let review = review_at(&dir, "fixture").unwrap();
        let out = purge_at(&dir, &review, || {
            fs::write(dir.join("late.jsonl"), b"concurrent").unwrap();
            true
        })
        .unwrap();
        assert_eq!(out["removedFromLogList"], 1);
        assert_eq!(fs::read(dir.join("late.jsonl")).unwrap(), b"concurrent");
        fs::remove_dir_all(dir).unwrap();
    }
    fn fixture() -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("spale-log-fixture-{}", crate::core::new_uuid()));
        fs::create_dir(&p).unwrap();
        p
    }
    #[test]
    fn automation_profile_logs_exact_recovery_preserves_bytes_and_unrelated_files() {
        let dir = fixture();
        fs::write(dir.join("a.jsonl"), b"private bytes").unwrap();
        fs::write(dir.join("empty.jsonl"), b"").unwrap();
        fs::write(dir.join("other.txt"), b"retain").unwrap();
        let review = review_at(&dir, "fixture").unwrap();
        assert!(!review.to_string().contains("private bytes"));
        let out = purge_at(&dir, &review, || true).unwrap();
        assert_eq!(out["removedFromLogList"], 2);
        assert_eq!(out["bytesDeleted"], false);
        assert_eq!(
            fs::read(out["recovery"][0]["recoveryPath"].as_str().unwrap()).unwrap(),
            b"private bytes"
        );
        assert!(dir.join("other.txt").exists());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_profile_logs_new_files_and_changed_bytes_refuse_before_any_rename() {
        let dir = fixture();
        fs::write(dir.join("a.jsonl"), b"first").unwrap();
        let review = review_at(&dir, "fixture").unwrap();
        fs::write(dir.join("b.jsonl"), b"new").unwrap();
        assert!(purge_at(&dir, &review, || true).is_err());
        fs::remove_file(dir.join("b.jsonl")).unwrap();
        fs::write(dir.join("a.jsonl"), b"other").unwrap();
        assert!(purge_at(&dir, &review, || true).is_err());
        assert!(dir.join("a.jsonl").exists());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_profile_logs_busy_hardlink_and_revocation_preserve_sources() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = fixture();
        fs::write(dir.join("a.jsonl"), b"first").unwrap();
        let review = review_at(&dir, "fixture").unwrap();
        let busy = OpenOptions::new()
            .write(true)
            .share_mode(1)
            .open(dir.join("a.jsonl"))
            .unwrap();
        assert!(purge_at(&dir, &review, || true).is_err());
        drop(busy);
        let out = purge_at(&dir, &review, || false).unwrap();
        assert_eq!(out["removedFromLogList"], 0);
        fs::hard_link(dir.join("a.jsonl"), dir.join("alias.txt")).unwrap();
        assert!(review_at(&dir, "fixture").is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
