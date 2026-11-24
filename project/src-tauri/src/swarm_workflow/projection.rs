use super::{model::Result, store::Receipt};
use serde_json::{json, Value};
use std::{
    io::Write,
    path::{Path, PathBuf},
};
pub fn event(r: &Receipt) -> Value {
    json!({"schema":1,"id":format!("workflow-{}",r.commit_id),"type":"workflow_committed","requestId":r.request_id,"commitId":r.commit_id,"workspaceId":r.binding.workspace_id,"scopeId":r.binding.scope_id,"swarmCreatedAt":r.binding.swarm_created_at,"timestamp":r.committed_at,"actorLabel":"Operator","roles":r.record["agents"],"taskUpdates":r.record["tasks"]})
}
fn reparse(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|m| {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                m.file_attributes() & 0x400 != 0
            }
            #[cfg(not(windows))]
            {
                m.file_type().is_symlink()
            }
        })
        .unwrap_or(false)
}
fn directory(r: &Receipt) -> Result<PathBuf> {
    if r.binding.scope_id.len() != 14
        || !r
            .binding
            .scope_id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || r.commit_id.len() != 48
        || !r
            .commit_id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err("invalid_projection_identity".into());
    }
    let root =
        std::fs::canonicalize(&r.binding.root_path).map_err(|_| "projection_root_missing")?;
    if !root.is_dir() {
        return Err("projection_root_missing".into());
    }
    let mut dir = root.clone();
    for component in [
        ".spalecontest",
        "swarms",
        r.binding.scope_id.as_str(),
        "plan",
        "events",
    ] {
        dir.push(component);
        if reparse(&dir) {
            return Err("projection_link_refused".into());
        }
        std::fs::create_dir_all(&dir).map_err(|_| "projection_directory_unavailable")?;
        if !std::fs::canonicalize(&dir)
            .map_err(|_| "projection_directory_unavailable")?
            .starts_with(&root)
        {
            return Err("projection_outside_root".into());
        }
    }
    Ok(dir)
}
pub fn project(r: &Receipt) -> Result<()> {
    let dir = directory(r)?;
    let dest = dir.join(format!("workflow-{}.json", r.commit_id));
    let value = event(r);
    if dest.exists() {
        if reparse(&dest) {
            return Err("projection_link_refused".into());
        }
        let meta = std::fs::metadata(&dest).map_err(|_| "projection_unavailable")?;
        if meta.len() > 64 * 1024 * 1024 {
            return Err("projection_mismatch".into());
        }
        let old: Value =
            serde_json::from_slice(&std::fs::read(&dest).map_err(|_| "projection_unavailable")?)
                .map_err(|_| "projection_mismatch")?;
        return if old == value {
            Ok(())
        } else {
            Err("projection_mismatch".into())
        };
    }
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| "secure_random_unavailable")?;
    let suffix: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let tmp = dir.join(format!("workflow-{suffix}.tmp"));
    let write = || -> Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|_| "projection_unavailable")?;
        file.write_all(value.to_string().as_bytes())
            .map_err(|_| "projection_unavailable")?;
        file.sync_all().map_err(|_| "projection_unavailable")?;
        drop(file);
        std::fs::rename(&tmp, &dest).map_err(|_| "projection_unavailable")?;
        Ok(())
    };
    let result = write();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    fn receipt() -> (PathBuf, Receipt) {
        let (root, path, mut b, mut c, p, request) = super::super::store::tests::setup();
        b.root_path = root.to_string_lossy().into();
        let conn = crate::swarm_history::open(&path).unwrap();
        conn.execute(
            "UPDATE swarms SET record=json_set(record,'$.rootPath',?1)",
            [&b.root_path],
        )
        .unwrap();
        c.refresh_revisions().unwrap();
        let r =
            super::super::store::commit(&path, &b, &c, &request, &p, &"a".repeat(48), 999).unwrap();
        (path, r)
    }
    #[test]
    fn one_file_contains_whole_bundle_and_retry_is_idempotent() {
        let (_, r) = receipt();
        project(&r).unwrap();
        project(&r).unwrap();
        let files: Vec<_> = std::fs::read_dir(directory(&r).unwrap()).unwrap().collect();
        assert_eq!(files.len(), 1);
        let e = event(&r);
        assert_eq!(e["roles"].as_array().unwrap().len(), 2);
        assert_eq!(e["taskUpdates"].as_array().unwrap().len(), 1);
        assert!(!e.to_string().contains("keep-model"));
        assert!(!e.to_string().contains("messages"));
    }
    #[test]
    fn failed_projection_does_not_undo_durable_commit() {
        let (path, mut r) = receipt();
        r.binding.root_path.push_str("/missing");
        assert!(project(&r).is_err());
        assert_eq!(
            super::super::store::read(&path, &r.request_id)
                .unwrap()
                .unwrap()
                .commit_id,
            r.commit_id
        );
    }
    #[test]
    fn unrelated_event_is_never_overwritten() {
        let (_, r) = receipt();
        let dest = directory(&r)
            .unwrap()
            .join(format!("workflow-{}.json", r.commit_id));
        std::fs::write(&dest, b"{}").unwrap();
        assert_eq!(project(&r).unwrap_err(), "projection_mismatch");
        assert_eq!(std::fs::read(dest).unwrap(), b"{}");
    }
}
