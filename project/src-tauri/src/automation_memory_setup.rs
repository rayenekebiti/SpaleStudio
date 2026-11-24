use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

const MAX_ENTRIES: usize = 512;
const MAX_DEPTH: usize = 8;

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn revision(value: &Value) -> String {
    hash(&serde_json::to_vec(value).unwrap())
}
fn exists(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("Cannot inspect the Memory setup destination.".into()),
    }
}
fn no_reparse(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        !metadata.file_type().is_symlink() && metadata.file_attributes() & 0x400 == 0
    }
    #[cfg(not(windows))]
    {
        !metadata.file_type().is_symlink()
    }
}
fn identity(file: &File) -> Result<Value, String> {
    let metadata = file
        .metadata()
        .map_err(|_| "Cannot inspect a pinned Memory source.")?;
    if !no_reparse(&metadata) {
        return Err("Linked Memory sources are not supported.".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| "Cannot identify the Memory source.")?;
        if metadata.is_file() && info.nNumberOfLinks != 1 {
            return Err("Hard-linked Memory files are not supported.".into());
        }
        return Ok(
            json!({"id":[info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow,info.ftCreationTime.dwHighDateTime,info.ftCreationTime.dwLowDateTime],"directory":metadata.is_dir()}),
        );
    }
    #[cfg(not(windows))]
    {
        let _ = metadata;
        Err("Secure Memory publication requires Windows.".into())
    }
}
fn directory(path: &Path) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x02000000 | 0x00200000).share_mode(1);
    }
    let file = options
        .open(path)
        .map_err(|_| "Memory folder is busy, missing or cannot be pinned.")?;
    if identity(&file)?["directory"] != true {
        return Err("The Memory source is not a regular folder.".into());
    }
    Ok(file)
}
fn name_ok(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    !name.is_empty()
        && name.len() <= 240
        && name != "."
        && name != ".."
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':', '\0', '<', '>', '"', '|', '?', '*'])
        && !name.chars().any(char::is_control)
        && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        && !((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
}
struct Plan {
    review: Value,
    _guards: Vec<File>,
}
fn inspect_at(path: &Path, allow_new_root: bool) -> Result<Plan, String> {
    let present = exists(path)?;
    if !present && !allow_new_root {
        return Err("The approved project root is unavailable.".into());
    }
    let pin = if present {
        path
    } else {
        path.parent()
            .ok_or("The global hub has no existing parent.")?
    };
    let guards = crate::automation_browser::lock_directory(pin)?;
    let root_identity = identity(guards.last().ok_or("Memory destination is unavailable.")?)?;
    if crate::memvault::publication_pending(path) {
        return Err("Memory publication is pending or interrupted. Inspect and move the inactive .spalecontestmemory aside, then remove its root publication marker last; request a fresh plan.".into());
    }
    let modern = path.join(crate::memvault::HUB_DIR);
    if exists(&modern)? {
        return Err(
            "A SpaleMemory hub already exists. Setup never overwrites it.".into(),
        );
    }
    let mut rows = Vec::new();
    let mut total = 0;
    for directory in ["_spale", "_spale/sessions"] {
        rows.push(json!({"path":directory,"kind":"directory"}));
    }
    for (name, bytes) in crate::memvault::automation_seed_files()? {
        total += bytes.len() as u64;
        rows.push(json!({"path":name,"kind":"file","bytes":bytes.len(),"sha256":hash(&bytes)}));
    }
    rows.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    let mut review = json!({"path":path,"destination":modern,"rootExists":present,"rootIdentity":root_identity,"mode":"new-hub","manifest":rows,"totalBytes":total,"folderTrustChanged":false,"contentAccessExpanded":false,"staging":"new inactive .spalecontestmemory guarded by a root .spalecontest-memory-publication.pending file; retained on failure","publication":"atomic app visibility by deleting only the held pending-marker identity after every file is complete; no directory rename or existing hub replacement","registration":"add to Studio saved hubs after publication; app Memory views/background work can then include it"});
    review["revision"] = json!(revision(&review));
    Ok(Plan {
        review,
        _guards: guards,
    })
}
pub fn handles(name: &str) -> bool {
    matches!(name, "memory_hub_setup_plan" | "memory_hub_setup")
}
fn target(input: &Value, root: &str) -> Result<(PathBuf, bool), String> {
    match input["target"].as_str() {
        Some("project") => {
            if !Path::new(root).is_absolute() {
                return Err("The granted project root is unavailable.".into());
            }
            if let Some(reason) = crate::memvault::hub_refusal(root) {
                return Err(reason);
            }
            Ok((PathBuf::from(root), false))
        }
        Some("global") => crate::memvault::global_hub_path()
            .filter(|p| Path::new(p).is_absolute())
            .map(|p| (PathBuf::from(p), true))
            .ok_or("The fixed global hub folder is unavailable.".into()),
        _ => Err("Select target project or global; arbitrary hub paths are not accepted.".into()),
    }
}
fn plan_operation(name: &str) -> bool {
    name.ends_with("_plan")
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if !handles(name) {
        return Err("Unsupported Memory setup operation.".into());
    }
    let (path, allow_new) = target(input, root)?;
    let plan = inspect_at(&path, allow_new)?;
    if !plan_operation(name) && input["expectedRevision"] != plan.review["revision"] {
        return Err("Memory setup state changed; request a fresh plan.".into());
    }
    Ok(plan.review)
}
fn create_marker(path: &Path, review: &Value) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options
            .access_mode(0x80000000 | 0x40000000 | 0x00010000)
            .share_mode(0)
            .custom_flags(0x00200000);
    }
    let mut marker = options
        .open(path.join(crate::memvault::PUBLICATION_PENDING))
        .map_err(|_| {
            "A Memory publication is already pending; inspect its inactive copy before retrying."
        })?;
    identity(&marker)?;
    let data=serde_json::to_vec_pretty(&json!({"version":1,"review":review,"recovery":"With Memory writers stopped, inspect/move the inactive .spalecontestmemory aside, then remove this marker last and request a fresh plan. Never remove only this marker to activate an incomplete copy."})).map_err(|_|"Cannot encode Memory recovery metadata.")?;
    marker
        .write_all(&data)
        .and_then(|_| marker.sync_all())
        .map_err(|_| {
            "Cannot save the pending Memory recovery manifest; the marker remains inactive."
        })?;
    Ok(marker)
}
fn publish_marker(marker: File) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{
                FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
            },
        };
        let info = FILE_DISPOSITION_INFO {
            DeleteFile: true.into(),
        };
        unsafe {
            SetFileInformationByHandle(
                HANDLE(marker.as_raw_handle()),
                FileDispositionInfo,
                (&info as *const FILE_DISPOSITION_INFO).cast(),
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        }
        .map_err(|_| {
            "Memory publication marker could not be removed; the completed copy remains inactive."
        })?;
        drop(marker);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = marker;
        Err("Secure Memory publication requires Windows.".into())
    }
}
fn staged_names(
    base: &Path,
    relative: &str,
    out: &mut BTreeSet<String>,
    depth: usize,
    started: std::time::Instant,
) -> Result<(), String> {
    if depth > MAX_DEPTH || started.elapsed() > std::time::Duration::from_secs(15) {
        return Err("The final Memory tree scan exceeds depth 8 or 15 seconds.".into());
    }
    let parent = if relative.is_empty() {
        base.to_path_buf()
    } else {
        base.join(relative)
    };
    for entry in fs::read_dir(parent).map_err(|_| "Cannot verify the complete staging tree.")? {
        if out.len() >= MAX_ENTRIES || started.elapsed() > std::time::Duration::from_secs(15) {
            return Err("The staging tree gained unexpected entries.".into());
        }
        let entry = entry.map_err(|_| "The staging tree changed.")?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| "The staging tree has an unexpected filename.")?;
        if !name_ok(&name) {
            return Err("The final Memory tree contains an unsafe filename.".into());
        }
        let rel = if relative.is_empty() {
            name
        } else {
            format!("{relative}/{name}")
        };
        out.insert(rel.clone());
        let meta = fs::symlink_metadata(entry.path()).map_err(|_| "Staging entry changed.")?;
        if !no_reparse(&meta) {
            return Err("The staging tree contains an unexpected link.".into());
        }
        if meta.is_dir() {
            staged_names(base, &rel, out, depth + 1, started)?;
        }
    }
    Ok(())
}
fn publish_at(
    path: &Path,
    allow_new: bool,
    review: &Value,
    register: impl FnOnce(&str) -> Result<bool, String>,
) -> Result<Value, String> {
    let mut plan = inspect_at(path, allow_new)?;
    if &plan.review != review {
        return Err("The reviewed Memory manifest changed; request a fresh plan.".into());
    }
    if review["rootExists"] == false {
        fs::create_dir(path).map_err(|_| {
            "The fixed global hub destination changed; no existing folder was overwritten."
        })?;
        plan._guards.push(directory(path)?);
    }
    let marker = create_marker(path, review)?;
    let stage = path.join(crate::memvault::HUB_DIR);
    let result = (|| -> Result<Value, String> {
        fs::create_dir(&stage).map_err(|_| {
            "Cannot create a new inactive Memory directory; no existing directory was overwritten."
        })?;
        let _stage_guard = directory(&stage)?;
        let mut directories = Vec::new();
        let mut files = Vec::new();
        let rows = review["manifest"]
            .as_array()
            .ok_or("Missing reviewed Memory manifest.")?;
        let mut dirs: Vec<_> = rows.iter().filter(|r| r["kind"] == "directory").collect();
        dirs.sort_by_key(|r| r["path"].as_str().unwrap().split('/').count());
        for row in dirs {
            let p = stage.join(row["path"].as_str().unwrap());
            fs::create_dir(&p).map_err(|_| "Cannot create a new reviewed Memory directory.")?;
            directories.push(directory(&p)?);
        }
        let seed = crate::memvault::automation_seed_files()?;
        for row in rows.iter().filter(|r| r["kind"] == "file") {
            let relative = row["path"].as_str().unwrap();
            let bytes = &seed.iter()
                .find(|(p, _)| p == relative)
                .ok_or("Missing seed bytes.")?
                .1;
            if json!(hash(bytes)) != row["sha256"] || json!(bytes.len()) != row["bytes"] {
                return Err("Reviewed Memory bytes changed before publication.".into());
            }
            let mut file = crate::automation_browser::create_new_file(&stage.join(relative))
                .map_err(|_| "Cannot create an exact new Memory file.")?;
            file.write_all(bytes)
                .and_then(|_| file.sync_all())
                .map_err(|_| "Cannot finish the staged Memory copy.")?;
            files.push(file);
        }
        let expected: BTreeSet<_> = rows
            .iter()
            .map(|r| r["path"].as_str().unwrap().to_owned())
            .collect();
        let mut actual = BTreeSet::new();
        staged_names(&stage, "", &mut actual, 0, std::time::Instant::now())?;
        if actual != expected {
            return Err("The Memory staging tree changed before publication.".into());
        }
        publish_marker(marker)?;
        let registered=register(&path.to_string_lossy()).map_err(|e|format!("The complete Memory hub was published at {}, but registration failed: {e}. Keep the published hub and register it in Memory.",path.join(crate::memvault::HUB_DIR).display()))?;
        Ok(
            json!({"created":true,"path":path,"destination":path.join(crate::memvault::HUB_DIR),"registered":true,"registrationAdded":registered,"filesCreated":files.len(),"totalBytes":review["totalBytes"],"folderTrustChanged":false,"contentAccessExpanded":false}),
        )
    })();
    result.map_err(|e|format!("{e} New-copy/recovery location: {}. If {} remains, the copy is inactive: with Memory writers stopped, inspect/move the incomplete modern copy aside and remove the marker last before retrying. Never remove only the marker to activate incomplete data. Existing hub files were not overwritten.",stage.display(),path.join(crate::memvault::PUBLICATION_PENDING).display()))
}
pub fn execute(name: &str, input: &Value, root: &str, review: &Value) -> Result<Value, String> {
    if preflight(name, input, root)? != *review {
        return Err("Memory setup changed after approval; request a fresh plan.".into());
    }
    if plan_operation(name) {
        return Ok(review.clone());
    }
    let (path, allow_new) = target(input, root)?;
    publish_at(
        &path,
        allow_new,
        review,
        crate::memvault::automation_register_published_hub,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "spalecontest-memory-publication-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&p).unwrap();
        p
    }
    #[test]
    fn automation_memory_setup_is_create_only_and_matches_app_seed() {
        let root = fixture();
        let review = inspect_at(&root, false).unwrap().review;
        assert!(!root.join(crate::memvault::HUB_DIR).exists());
        let result = publish_at(&root, false, &review, |_| Ok(true)).unwrap();
        assert_eq!(result["created"], true);
        for (relative, bytes) in crate::memvault::automation_seed_files().unwrap() {
            assert_eq!(
                fs::read(root.join(crate::memvault::HUB_DIR).join(relative)).unwrap(),
                bytes
            );
        }
        assert!(root.join(".spalecontestmemory/_spale/sessions").is_dir());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1, "setup creates only the SpaleMemory directory");
        assert!(inspect_at(&root, false).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_setup_binds_review_and_leaves_other_folders_untouched() {
        let root = fixture();
        let other = root.join(".other-memory");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("private.md"), b"PRIVATE NOTE").unwrap();
        let review = inspect_at(&root, false).unwrap().review;
        assert!(!review.to_string().contains("PRIVATE NOTE"));
        let mut changed = review.clone();
        changed["manifest"][0]["path"] = json!("unexpected.md");
        assert!(publish_at(&root, false, &changed, |_| Ok(true)).is_err());
        assert!(!root.join(crate::memvault::HUB_DIR).exists());
        assert!(!root.join(crate::memvault::PUBLICATION_PENDING).exists());
        publish_at(&root, false, &review, |_| Ok(true)).unwrap();
        assert_eq!(fs::read(other.join("private.md")).unwrap(), b"PRIVATE NOTE");
        assert!(!root.join(".spalecontestmemory/private.md").exists());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_setup_pins_the_reviewed_directory() {
        let root = fixture();
        {
            let _plan = inspect_at(&root, false).unwrap();
            assert!(fs::rename(&root, root.with_extension("moved")).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_new_global_leaf_and_registration_failure_keep_complete_data() {
        let root = fixture();
        let global = root.join("SpaleMemoryContest");
        let review = inspect_at(&global, true).unwrap().review;
        assert_eq!(review["rootExists"], false);
        assert!(!global.exists());
        let error = publish_at(&global, true, &review, |_| {
            Err("fixture registry unavailable".into())
        })
        .unwrap_err();
        assert!(error.contains("complete Memory hub was published"));
        assert!(global.join(".spalecontestmemory/MEMORY.md").is_file());
        assert!(inspect_at(&global, true).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_final_scan_rejects_unexpected_deep_or_expired_tree() {
        let root = fixture();
        let mut path = root.clone();
        for _ in 0..=MAX_DEPTH {
            path = path.join("nested");
            fs::create_dir(&path).unwrap();
        }
        assert!(staged_names(
            &root,
            "",
            &mut BTreeSet::new(),
            0,
            std::time::Instant::now()
        )
        .is_err());
        assert!(staged_names(
            &root,
            "",
            &mut BTreeSet::new(),
            0,
            std::time::Instant::now() - std::time::Duration::from_secs(16)
        )
        .is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_marker_publication_keeps_exclusive_children_and_parent_guards() {
        let root = fixture();
        let _parents = crate::automation_browser::lock_directory(&root).unwrap();
        let marker = create_marker(&root, &json!({"fixture":true})).unwrap();
        let marker_path = root.join(crate::memvault::PUBLICATION_PENDING);
        assert!(create_marker(&root, &json!({})).is_err());
        assert!(fs::remove_file(&marker_path).is_err());
        assert!(fs::rename(&marker_path, root.join("swapped")).is_err());
        let stage = root.join(crate::memvault::HUB_DIR);
        fs::create_dir(&stage).unwrap();
        let guard = directory(&stage).unwrap();
        let mut file =
            crate::automation_browser::create_new_file(&stage.join("locked.md")).unwrap();
        file.write_all(b"exact").unwrap();
        file.sync_all().unwrap();
        assert!(!crate::memvault::is_hub_dir(&root));
        assert_eq!(crate::memvault::memory_dir_of(&root), marker_path);
        assert!(fs::rename(&root, root.with_extension("moved")).is_err());
        publish_marker(marker).unwrap();
        assert!(!marker_path.exists());
        assert!(crate::memvault::is_hub_dir(&root));
        assert_eq!(crate::memvault::memory_dir_of(&root), stage);
        assert!(fs::write(stage.join("locked.md"), b"race").is_err());
        assert!(fs::rename(&stage, root.join("replaced")).is_err());
        drop(file);
        drop(guard);
        drop(_parents);
        assert_eq!(
            fs::read(root.join(".spalecontestmemory/locked.md")).unwrap(),
            b"exact"
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_memory_interrupted_setup_blocks_discovery_and_writes() {
        let root = fixture();
        let marker = create_marker(&root, &json!({"fixture":true})).unwrap();
        let modern = root.join(crate::memvault::HUB_DIR);
        fs::create_dir(&modern).unwrap();
        fs::write(modern.join("partial.md"), b"partial").unwrap();
        drop(marker);
        assert_eq!(crate::memvault::memory_dir_of(&root), root.join(crate::memvault::PUBLICATION_PENDING));
        assert!(!crate::memvault::is_hub_dir(&root));
        assert!(!crate::memvault::modern_hub_ready(&root));
        assert!(super::super::existing_hub_identity(&root).is_err());
        assert!(crate::memvault::publication_ready(root.to_str().unwrap()).is_err());
        assert_eq!(
            crate::memvault::meta_dir(root.to_str().unwrap()),
            root.join(crate::memvault::PUBLICATION_PENDING)
        );
        assert!(crate::memvault::create_note(
            root.to_str().unwrap(),
            "must not create",
            "fixture",
            false
        )
        .is_err());
        assert!(inspect_at(&root, false).is_err());
        assert_eq!(fs::read(modern.join("partial.md")).unwrap(), b"partial");
        fs::remove_dir_all(root).unwrap();
    }
}
