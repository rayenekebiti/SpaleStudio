use crate::core;
use crate::data::{current_user_id, read_uid, write_uid, UID_SCOPE};
use rusqlite::types::Value as Sql;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const SPV_MAGIC: &str = "SPALESTUDIO_SPV";
const SPV_FORMAT_VERSION: i64 = 1;
const APP_VERSION: &str = "1.0.0";

#[derive(Debug)]
pub struct BoardIdentity {
    pub key: String,
    pub root: String,
    pub project_ids: Vec<String>,
}

fn path_key(path: &Path) -> String {
    let value = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) { value.to_lowercase() } else { value }
}

fn canonical_dir(path: &Path) -> Result<PathBuf, String> {
    let path = dunce::canonicalize(path).map_err(|e| format!("Could not resolve project folder: {e}"))?;
    if !path.is_dir() { return Err("Choose a project folder that exists.".into()); }
    Ok(path)
}

fn repository_identity(cwd: &Path) -> Result<Option<(String, PathBuf)>, String> {
    for parent in cwd.ancestors() {
        let marker = parent.join(".git");
        if !marker.exists() { continue; }
        let git_dir = if marker.is_dir() { marker } else {
            let raw = std::fs::read_to_string(&marker).map_err(|e| format!("Could not read Git worktree metadata: {e}"))?;
            let target = raw.trim().strip_prefix("gitdir:").ok_or("Invalid Git worktree metadata; choose the project folder explicitly.")?.trim();
            parent.join(target)
        };
        let mut common = canonical_dir(&git_dir)?;
        let common_file = common.join("commondir");
        if common_file.exists() {
            let raw = std::fs::read_to_string(common_file).map_err(|e| format!("Could not read Git common directory: {e}"))?;
            common = canonical_dir(&common.join(raw.trim()))?;
        }
        let root = if common.file_name().is_some_and(|n| n == ".git") {
            common.parent().unwrap_or(parent).to_path_buf()
        } else { parent.to_path_buf() };
        return Ok(Some((format!("git:{}", path_key(&common)), root)));
    }
    Ok(None)
}

pub fn board_identity(root_path: &str) -> Result<BoardIdentity, String> {
    if root_path.trim().is_empty() || !Path::new(root_path).is_absolute() {
        return Err("Choose the project's absolute working folder.".into());
    }
    let cwd = canonical_dir(Path::new(root_path))?;
    let repository = repository_identity(&cwd)?;
    let mut root = repository.as_ref().map(|(_, root)| root.clone()).unwrap_or_else(|| cwd.clone());
    if repository.is_none() {
        for parent in cwd.ancestors() {
            if parent.file_name().is_some_and(|n| n == "swarms")
                && parent.parent().and_then(Path::file_name).is_some_and(|n| n == ".spalecontest") {
                if let Some(owner) = parent.parent().and_then(Path::parent) { root = owner.to_path_buf(); }
                break;
            }
        }
    }
    let mut registered = Vec::new();
    for entry in recent().as_array().into_iter().flatten() {
        let Some(file) = entry.get("filePath").and_then(Value::as_str) else { continue };
        let data = read_spv(file);
        let Some(data) = data.get("data") else { continue };
        let Some(id) = data.pointer("/metadata/id").and_then(Value::as_str) else { continue };
        let folder = data.get("explorerRootPath").and_then(Value::as_str).map(Path::new)
            .or_else(|| Path::new(file).parent());
        if let Some(folder) = folder.and_then(|p| canonical_dir(p).ok()) {
            registered.push((folder, id.to_string()));
        }
    }
    if repository.is_none() {
        if let Some((folder, _)) = registered.iter().filter(|(p, _)| cwd.starts_with(p))
            .max_by_key(|(p, _)| p.components().count()) { root = folder.clone(); }
        for parent in root.ancestors() {
            let entries = std::fs::read_dir(parent).map_err(|e| format!("Could not inspect project metadata: {e}"))?;
            let mut found = false;
            for entry in entries.flatten().filter(|e| is_spv(&e.path().to_string_lossy())) {
                let data = read_spv(&entry.path().to_string_lossy());
                if let Some(id) = data.pointer("/data/metadata/id").and_then(Value::as_str) {
                    registered.push((parent.to_path_buf(), id.to_string()));
                    found = true;
                }
            }
            if found { root = parent.to_path_buf(); break; }
        }
    } else {
        for entry in std::fs::read_dir(&root).map_err(|e| format!("Could not inspect project metadata: {e}"))?.flatten() {
            if !is_spv(&entry.path().to_string_lossy()) { continue; }
            let data = read_spv(&entry.path().to_string_lossy());
            if let Some(id) = data.pointer("/data/metadata/id").and_then(Value::as_str) {
                registered.push((root.clone(), id.to_string()));
            }
        }
    }
    let key = repository.map(|(key, _)| key).unwrap_or_else(|| format!("dir:{}", path_key(&root)));
    let mut project_ids = Vec::new();
    for (folder, id) in registered {
        let same = folder == root || repository_identity(&folder)?.is_some_and(|(other, _)| other == key);
        if same && !project_ids.contains(&id) { project_ids.push(id); }
    }
    Ok(BoardIdentity { key, root: root.to_string_lossy().into_owned(), project_ids })
}

#[cfg(test)]
mod board_identity_tests {
    use super::*;

    #[test]
    fn nested_directories_and_linked_worktrees_share_repository_identity() {
        let base = std::env::temp_dir().join(format!("spale-project-identity-{}", core::now_ms()));
        let repo = base.join("one").join("same-name");
        let other = base.join("two").join("same-name");
        let worktree = base.join("swarm-worktree");
        std::fs::create_dir_all(repo.join(".git/worktrees/worker")).unwrap();
        std::fs::create_dir_all(repo.join("src/nested")).unwrap();
        std::fs::create_dir_all(other.join(".git")).unwrap();
        std::fs::create_dir_all(worktree.join("src")).unwrap();
        std::fs::write(worktree.join(".git"), format!("gitdir: {}", repo.join(".git/worktrees/worker").display())).unwrap();
        std::fs::write(repo.join(".git/worktrees/worker/commondir"), "../..").unwrap();
        let first = repository_identity(&canonical_dir(&repo).unwrap()).unwrap().unwrap();
        let nested = repository_identity(&canonical_dir(&repo.join("src/nested")).unwrap()).unwrap().unwrap();
        let linked = repository_identity(&canonical_dir(&worktree.join("src")).unwrap()).unwrap().unwrap();
        let separate = repository_identity(&canonical_dir(&other).unwrap()).unwrap().unwrap();
        assert_eq!(first, nested);
        assert_eq!(first, linked);
        assert_ne!(first.0, separate.0);
        std::fs::remove_dir_all(base).unwrap();
    }
}


fn is_spv(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("spv"))
}

fn validate(v: &Value) -> Result<(), String> {
    let Some(o) = v.as_object() else {
        return Err("Invalid file: not a valid object".into());
    };
    if o.get("magic").and_then(|x| x.as_str()) != Some(SPV_MAGIC) {
        return Err("Invalid file: not a SpaleStudio project file".into());
    }
    let fv = o.get("formatVersion").and_then(|x| x.as_i64()).unwrap_or(0);
    if fv < 1 {
        return Err("Invalid file: missing or invalid format version".into());
    }
    if fv > SPV_FORMAT_VERSION {
        return Err(format!(
            "This project was created with a newer version of SpaleStudio (format v{fv}). Please update SpaleStudio."
        ));
    }
    let meta = o.get("metadata").and_then(|m| m.as_object());
    let named = meta.is_some_and(|m| {
        m.get("id").and_then(|x| x.as_str()).is_some()
            && m.get("name").and_then(|x| x.as_str()).is_some()
    });
    if !named {
        return Err("Invalid file: missing project metadata".into());
    }
    let Some(terminals) = o.get("terminals").and_then(|t| t.as_array()) else {
        return Err("Invalid file: missing terminal configurations".into());
    };
    for (i, t) in terminals.iter().enumerate() {
        let ok = t.as_object().is_some_and(|m| {
            m.get("name").and_then(|x| x.as_str()).is_some()
                && m.get("cwd").and_then(|x| x.as_str()).is_some()
        });
        if !ok {
            return Err(format!("Invalid file: terminal {i} has invalid configuration"));
        }
    }
    Ok(())
}

pub fn read_spv(path: &str) -> Value {
    if !Path::new(path).is_file() {
        return json!({ "error": "File not found" });
    }
    let Ok(raw) = std::fs::read_to_string(path) else {
        return json!({ "error": "Failed to read file" });
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return json!({ "error": "Invalid file: not valid JSON" });
    };
    match validate(&parsed) {
        Ok(()) => {
            let mut data = parsed;
            core::drop_scrollback(&mut data);
            json!({ "data": data, "filePath": path })
        }
        Err(e) => json!({ "error": e }),
    }
}

pub fn write_spv(path: &str, data: &Value) -> bool {
    if !is_spv(path) {
        return false;
    }
    let mut body = data.clone();
    if let Some(o) = body.as_object_mut() {
        o.insert("appVersion".into(), json!(APP_VERSION));
        if let Some(meta) = o.get_mut("metadata").and_then(|m| m.as_object_mut()) {
            meta.insert("updatedAt".into(), json!(crate::core::now_iso()));
        }
    }
    let Ok(json_text) = serde_json::to_string_pretty(&body) else {
        return false;
    };
    let tmp = format!("{path}.tmp");
    if std::fs::write(&tmp, json_text).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    true
}

fn safe_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.trim_end_matches(['.', ' ']).to_string()
}

pub fn rename_spv(path: &str, name: &str) -> String {
    let p = Path::new(path);
    if path.is_empty() || !p.is_file() {
        return path.to_string();
    }
    let safe = safe_stem(name);
    if safe.is_empty() {
        return path.to_string();
    }
    let Some(dir) = p.parent() else { return path.to_string() };
    let target = dir.join(format!("{safe}.spv"));

    let same = target
        .to_string_lossy()
        .eq_ignore_ascii_case(&p.to_string_lossy());
    if same {
        return path.to_string();
    }
    if target.exists() {
        return path.to_string();
    }
    if std::fs::rename(p, &target).is_ok() {
        return target.to_string_lossy().to_string();
    }
    if std::fs::copy(p, &target).is_ok() {
        let same_size = match (std::fs::metadata(&target), std::fs::metadata(p)) {
            (Ok(a), Ok(b)) => a.len() == b.len(),
            _ => false,
        };
        if !same_size {
            let _ = std::fs::remove_file(&target);
            return path.to_string();
        }
        if std::fs::remove_file(p).is_ok() {
            return target.to_string_lossy().to_string();
        }
    }
    let _ = std::fs::remove_file(&target);
    path.to_string()
}


fn exec(sql: &str, params: Vec<Sql>) -> bool {
    core::db_write(|conn| conn.execute(sql, rusqlite::params_from_iter(params))).is_some()
}


pub fn remove_recent(file_path: &str) -> Value {
    if !file_path.is_empty() {
        exec(
            &format!("DELETE FROM user_recent_projects WHERE {UID_SCOPE} AND file_path = ?2"),
            vec![Sql::Integer(read_uid()), Sql::Text(file_path.to_string())],
        );
    }
    Value::Null
}

pub fn set_recent_pinned(file_path: &str, pinned: bool) -> Value {
    if !file_path.is_empty() {
        exec(
            &format!(
                "UPDATE user_recent_projects SET pinned = ?3 WHERE {UID_SCOPE} AND file_path = ?2"
            ),
            vec![
                Sql::Integer(read_uid()),
                Sql::Text(file_path.to_string()),
                Sql::Integer(pinned as i64),
            ],
        );
    }
    Value::Null
}

static CURRENT_PROJECT: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

pub fn set_current(id: Option<&str>) {
    *CURRENT_PROJECT.lock().unwrap_or_else(|e| e.into_inner()) =
        id.filter(|s| !s.is_empty()).map(str::to_string);
}

pub fn current() -> Option<String> {
    CURRENT_PROJECT.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

pub fn add_recent(name: &str, file_path: &str, project_id: &str) {
    if file_path.is_empty() {
        return;
    }
    exec(
        &format!("DELETE FROM user_recent_projects WHERE {UID_SCOPE} AND file_path = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Text(file_path.to_string())],
    );
    exec(
        "INSERT INTO user_recent_projects (user_id, project_id, file_path, name, last_opened, pinned) \
         VALUES (?1, ?2, ?3, ?4, ?5, 0)",
        vec![
            Sql::Integer(write_uid()),
            Sql::Text(project_id.to_string()),
            Sql::Text(file_path.to_string()),
            Sql::Text(name.to_string()),
            Sql::Text(core::now_iso()),
        ],
    );
    exec(
        &format!(
            "DELETE FROM user_recent_projects WHERE {UID_SCOPE} AND id NOT IN \
             (SELECT id FROM user_recent_projects WHERE {UID_SCOPE} ORDER BY last_opened DESC LIMIT 20)"
        ),
        vec![Sql::Integer(read_uid())],
    );
}

pub fn open_path(file_path: &str) -> Value {
    let result = read_spv(file_path);
    if result.get("error").is_some() {
        return Value::Null;
    }
    let meta = result.get("data").and_then(|d| d.get("metadata"));
    let name = meta.and_then(|m| m.get("name")).and_then(|v| v.as_str()).unwrap_or("");
    let id = meta.and_then(|m| m.get("id")).and_then(|v| v.as_str()).unwrap_or("");
    let path = result.get("filePath").and_then(|v| v.as_str()).unwrap_or(file_path);
    add_recent(name, path, id);
    result
}

pub fn save(file_path: &str, data: &Value) -> Value {
    let ok = write_spv(file_path, data);
    if ok {
        let meta = data.get("metadata");
        add_recent(
            meta.and_then(|m| m.get("name")).and_then(|v| v.as_str()).unwrap_or(""),
            file_path,
            meta.and_then(|m| m.get("id")).and_then(|v| v.as_str()).unwrap_or(""),
        );
    }
    json!(ok)
}

fn projects_dir(cwd: &str) -> PathBuf {
    let chosen = Path::new(cwd);
    if !cwd.is_empty() && chosen.is_dir() {
        return chosen.to_path_buf();
    }
    let home = PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default());
    let docs = home.join("Documents");
    if docs.is_dir() { docs } else { home }
}

fn free_spv_path(dir: &Path, stem: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.spv"));
    if !first.exists() {
        return first;
    }
    for n in 2..1000 {
        let next = dir.join(format!("{stem} ({n}).spv"));
        if !next.exists() {
            return next;
        }
    }
    first
}

pub fn create_file(name: &str, cwd: &str, data: &Value) -> Value {
    let stem = match safe_stem(name) {
        s if s.is_empty() => "Untitled Project".to_string(),
        s => s,
    };
    let dir = projects_dir(cwd);
    if !dir.is_dir() {
        return Value::Null;
    }
    let path = free_spv_path(&dir, &stem);
    let path_str = path.to_string_lossy().to_string();
    if save(&path_str, data) == json!(true) {
        crate::trust::note_dialog_approved(&path_str);
        json!(path_str)
    } else {
        Value::Null
    }
}

pub fn rename_file(file_path: &str, data: &Value) -> Value {
    write_spv(file_path, data);
    let next = rename_spv(file_path, {
        data.get("metadata")
            .and_then(|m| m.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
    });
    let meta = data.get("metadata");
    let name = meta.and_then(|m| m.get("name")).and_then(|v| v.as_str()).unwrap_or("");
    let id = meta.and_then(|m| m.get("id")).and_then(|v| v.as_str()).unwrap_or("");
    if next != file_path {
        remove_recent(file_path);
    }
    add_recent(name, &next, id);
    json!(next)
}


static SESSION_IO_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn session_path_at(root: &Path, uid: Option<i64>) -> PathBuf {
    let name = match uid {
        Some(uid) => format!("session_{uid}.spv"),
        None => "session.spv".to_string(),
    };
    root.join(name)
}

fn project_session_path(root: &Path, uid: Option<i64>, project_id: &str) -> Option<PathBuf> {
    use sha2::{Digest, Sha256};
    if project_id.is_empty() || project_id.len() > 1024 || project_id.chars().any(char::is_control) {
        return None;
    }
    let key: String = Sha256::digest(project_id.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect();
    let owner = uid.map(|id| format!("user-{id}")).unwrap_or_else(|| "guest".into());
    Some(root.join("project-recovery").join(owner).join(format!("{key}.spv")))
}

fn atomic_session_write(path: &Path, text: &[u8]) -> bool {
    use std::io::Write;
    let Some(parent) = path.parent() else { return false };
    if std::fs::create_dir_all(parent).is_err() { return false; }
    let tmp = path.with_extension(format!("spv.{}.tmp", core::new_uuid()));
    let written = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(text)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)
    })();
    if written.is_err() { let _ = std::fs::remove_file(&tmp); }
    written.is_ok()
}

fn save_session_at(root: &Path, uid: Option<i64>, data: &Value) -> bool {
    let _io = SESSION_IO_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    if validate(data).is_err() { return false; }
    let Some(project_id) = data.pointer("/metadata/id").and_then(Value::as_str) else { return false };
    let Some(scoped) = project_session_path(root, uid, project_id) else { return false };
    let Ok(text) = serde_json::to_vec_pretty(data) else { return false };
    if !atomic_session_write(&scoped, &text) { return false; }
    atomic_session_write(&session_path_at(root, uid), &text)
}

pub fn save_session(data: &Value) -> Value {
    json!(save_session_at(&core::user_data_path(), current_user_id(), data))
}

fn read_session(path: &Path) -> Value {
    read_spv(&path.to_string_lossy()).get("data").cloned().unwrap_or(Value::Null)
}

fn load_session_at(root: &Path, uid: Option<i64>, project_id: Option<&str>) -> Value {
    let _io = SESSION_IO_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(project_id) = project_id {
        let Some(path) = project_session_path(root, uid, project_id) else { return Value::Null };
        let scoped = read_session(&path);
        if scoped.pointer("/metadata/id").and_then(Value::as_str) == Some(project_id) {
            return scoped;
        }
        let legacy = read_session(&session_path_at(root, uid));
        return if legacy.pointer("/metadata/id").and_then(Value::as_str) == Some(project_id) {
            legacy
        } else { Value::Null };
    }
    read_session(&session_path_at(root, uid))
}

pub fn load_session(project_id: Option<&str>) -> Value {
    load_session_at(&core::user_data_path(), current_user_id(), project_id)
}

pub fn automation_recovery(project_id:&str)->Result<Value,String>{
    let _io=SESSION_IO_LOCK.lock().unwrap_or_else(|e|e.into_inner());
    let root=core::user_data_path();let uid=current_user_id();
    let scoped=project_session_path(&root,uid,project_id).ok_or("Invalid recovery project identity")?;
    let path=if scoped.exists(){scoped}else{session_path_at(&root,uid)};
    let data=crate::automation_projects::read_reviewed_document(&path)?;
    if data["metadata"]["id"].as_str()!=Some(project_id){return Err("No recovery snapshot belongs to this project and account.".into());}Ok(data)
}

fn clear_session_at(root: &Path, uid: Option<i64>) {
    let _io = SESSION_IO_LOCK.lock().unwrap_or_else(|error| error.into_inner());
    let _ = std::fs::remove_file(session_path_at(root, uid));
}

pub fn clear_session() -> Value {
    clear_session_at(&core::user_data_path(), current_user_id());
    Value::Null
}

#[cfg(test)]
mod project_recovery_tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("spale-project-recovery-{}", core::new_uuid()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn save(&self, uid: Option<i64>, data: &Value) { assert!(save_session_at(&self.0, uid, data)); }
        fn load(&self, uid: Option<i64>, id: Option<&str>) -> Value { load_session_at(&self.0, uid, id) }
    }
    fn snapshot(id: &str, marker: usize) -> Value {
        json!({"magic":SPV_MAGIC,"formatVersion":SPV_FORMAT_VERSION,"appVersion":"fixture",
            "metadata":{"id":id,"name":format!("Project {id}"),"updatedAt":"2026-09-11T00:00:00.000Z"},
            "terminals":[{"name":"Kept","cwd":"C:/fixture","historyKey":format!("history-{marker}"),"archiveId":"retained-archive","scrollback":"legacy viewport"}],
            "openRows":{"entries":[{"key":"row-one","kind":"terminals","workspaceId":"one","contents":["terminals"]},{"key":"row-two","kind":"terminals","workspaceId":"two","contents":["terminals"]}],"activeKey":"row-two"},
            "workspaceStates":{"one":{"id":"one","terminalConfigs":[{"name":"First","cwd":"C:/one","historyKey":"first-history"}],"openFilePaths":["C:/one/kept.ts"]},"two":{"id":"two","terminalConfigs":[{"name":"Second","cwd":"C:/two","historyKey":"second-history"}]}},
            "currentWorkspaceId":"two","workspaceCapturedAt":"2026-09-11T00:00:01.000Z","marker":marker})
    }
    #[test]
    fn alternating_projects_retain_their_own_latest_snapshot_and_history_ids() {
        let f=Fixture::new(); f.save(Some(7),&snapshot("A",1)); f.save(Some(7),&snapshot("B",2));
        assert_eq!(f.load(Some(7),Some("A"))["marker"],1);
        assert_eq!(f.load(Some(7),Some("B"))["marker"],2);
        assert_eq!(f.load(Some(7),None)["metadata"]["id"],"B");
        f.save(Some(7),&snapshot("A",3));
        let a=f.load(Some(7),Some("A"));
        assert_eq!(a["terminals"][0]["historyKey"],"history-3");
        assert_eq!(a["terminals"][0]["archiveId"],"retained-archive");
        assert!(a["terminals"][0].get("scrollback").is_none(),"existing viewport migration stays unchanged");
        assert_eq!(a["openRows"],snapshot("A",3)["openRows"]);
        assert_eq!(a["workspaceStates"],snapshot("A",3)["workspaceStates"]);
        assert_eq!(f.load(Some(7),Some("B"))["marker"],2);
    }
    #[test]
    fn accounts_and_guest_never_share_scoped_or_legacy_recovery() {
        let f=Fixture::new(); f.save(Some(1),&snapshot("shared-id",1));
        assert!(f.load(Some(2),Some("shared-id")).is_null()); assert!(f.load(None,Some("shared-id")).is_null());
        f.save(Some(2),&snapshot("shared-id",2)); f.save(None,&snapshot("shared-id",3));
        assert_eq!(f.load(Some(1),Some("shared-id"))["marker"],1);
        assert_eq!(f.load(Some(2),Some("shared-id"))["marker"],2);
        assert_eq!(f.load(None,Some("shared-id"))["marker"],3);
        assert_eq!(f.load(Some(1),None)["marker"],1);
    }
    #[test]
    fn legacy_fallback_requires_the_requested_project_id() {
        let f=Fixture::new();
        assert!(atomic_session_write(&session_path_at(&f.0,Some(1)),&serde_json::to_vec(&snapshot("legacy",4)).unwrap()));
        assert_eq!(f.load(Some(1),Some("legacy"))["marker"],4);
        assert!(f.load(Some(1),Some("different")).is_null());
        assert!(f.load(Some(2),Some("legacy")).is_null());
        f.save(Some(1),&snapshot("legacy",5)); f.save(Some(1),&snapshot("different",6));
        assert_eq!(f.load(Some(1),Some("legacy"))["marker"],5);
    }
    #[test]
    fn corrupt_or_mismatched_scoped_data_never_imports_a_different_project() {
        let f=Fixture::new(); f.save(Some(1),&snapshot("A",1)); f.save(Some(1),&snapshot("B",2));
        let path=project_session_path(&f.0,Some(1),"A").unwrap();
        std::fs::write(&path,b"{invalid JSON").unwrap();
        assert!(f.load(Some(1),Some("A")).is_null());
        assert!(atomic_session_write(&path,&serde_json::to_vec(&snapshot("B",8)).unwrap()));
        assert!(f.load(Some(1),Some("A")).is_null());
        assert!(atomic_session_write(&session_path_at(&f.0,Some(1)),&serde_json::to_vec(&snapshot("A",9)).unwrap()));
        assert_eq!(f.load(Some(1),Some("A"))["marker"],9);
    }
    #[test]
    fn clearing_startup_fallback_keeps_every_project_recovery() {
        let f=Fixture::new(); f.save(Some(1),&snapshot("A",1)); f.save(Some(1),&snapshot("B",2));
        clear_session_at(&f.0,Some(1));
        assert!(f.load(Some(1),None).is_null());
        assert_eq!(f.load(Some(1),Some("A"))["marker"],1); assert_eq!(f.load(Some(1),Some("B"))["marker"],2);
    }
    #[test]
    fn project_ids_are_hashed_and_invalid_snapshots_cannot_replace_recovery() {
        let f=Fixture::new(); f.save(Some(1),&snapshot("valid",1));
        let odd="../../outside\\project";
        let path=project_session_path(&f.0,Some(1),odd).unwrap();
        assert_eq!(path.parent().unwrap(),f.0.join("project-recovery/user-1"));
        assert_eq!(path.file_stem().unwrap().to_string_lossy().len(),64);
        f.save(Some(1),&snapshot(odd,2)); assert_eq!(f.load(Some(1),Some(odd))["marker"],2);
        for bad in ["", "bad\nproject"] {
            assert!(!save_session_at(&f.0,Some(1),&snapshot(bad,9)));
            assert!(f.load(Some(1),Some(bad)).is_null());
        }
        let mut bad=snapshot("valid",9); bad["magic"]=json!("not a project");
        assert!(!save_session_at(&f.0,Some(1),&bad));
        assert_eq!(f.load(Some(1),Some("valid"))["marker"],1);
    }
    #[test]
    fn failed_atomic_replace_keeps_legacy_and_leaves_no_temporary_files() {
        let f=Fixture::new(); f.save(Some(1),&snapshot("A",1));
        let blocked=project_session_path(&f.0,Some(1),"blocked").unwrap();
        std::fs::create_dir_all(&blocked).unwrap();
        assert!(!save_session_at(&f.0,Some(1),&snapshot("blocked",2)));
        assert_eq!(f.load(Some(1),None)["metadata"]["id"],"A");
        assert!(std::fs::read_dir(blocked.parent().unwrap()).unwrap().flatten().all(|entry| !entry.file_name().to_string_lossy().ends_with(".tmp")));
    }
    #[test]
    fn concurrent_project_writers_preserve_complete_latest_files() {
        let f=Fixture::new();
        let workers:Vec<_>=(0..4).map(|worker| {
            let root=f.0.clone();
            std::thread::spawn(move || { for revision in 1..=3 { assert!(save_session_at(&root,Some(1),&snapshot(&format!("project-{worker}"),revision))); } })
        }).collect();
        for worker in workers { worker.join().unwrap(); }
        for worker in 0..4 { assert_eq!(f.load(Some(1),Some(&format!("project-{worker}")))["marker"],3); }
        assert_eq!(f.load(Some(1),None)["marker"],3);
        let entries:Vec<_>=std::fs::read_dir(f.0.join("project-recovery/user-1")).unwrap().flatten().collect();
        assert_eq!(entries.len(),4); assert!(entries.iter().all(|entry|entry.path().extension().unwrap()=="spv"));
    }
}


fn settings_path(uid: Option<i64>) -> PathBuf {
    match uid {
        Some(id) if id > 0 => core::user_data_path().join(format!("settings_{id}.json")),
        _ => core::user_data_path().join("settings.json"),
    }
}

fn settings_write_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}
pub fn saved_run_targets() -> (Option<i64>, Value) {
    let _lock = settings_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    let uid=current_user_id();
    (uid,core::read_settings(uid).get("runTargets").cloned().unwrap_or_else(|| json!([])))
}
pub fn compare_save_run_targets(expected_uid: Option<i64>, expected: &Value, replacement: &Value) -> Result<(), String> {
    let _lock = settings_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    let uid = current_user_id();
    if uid!=expected_uid { return Err("The settings account changed; read saved targets again.".into()); }
    let settings = replaced_run_targets(core::read_settings(uid),expected,replacement)?;
    if save_settings_with(&settings, uid) != json!(true) { return Err("Saved run targets could not be persisted.".into()); }
    Ok(())
}
fn replaced_run_targets(mut settings: Value, expected: &Value, replacement: &Value) -> Result<Value,String> {
    let current = settings.get("runTargets").cloned().unwrap_or_else(|| json!([]));
    if &current != expected { return Err("Saved run targets changed; read the list again.".into()); }
    if !replacement.is_array() { return Err("Invalid saved run targets.".into()); }
    if !settings.is_object() { return Err("Settings could not be read.".into()); }
    settings["runTargets"] = replacement.clone();
    Ok(settings)
}
pub fn save_settings(patch: &Value) -> Value {
    let _lock = settings_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    save_settings_with(patch, current_user_id())
}
pub(crate) fn automation_save_provider_configuration(uid:Option<i64>,expected:&Value,replacement:&Value,select:fn(&Value)->Result<Value,String>,active:impl FnOnce()->bool)->Result<Value,String>{
    let _lock=settings_write_lock().lock().unwrap_or_else(|e|e.into_inner());
    if crate::data::current_user_id_existing()?!=uid{return Err("Provider account changed before save".into());}
    let keys=["ai","localEndpoint","localModel"];
    if replacement.as_object().is_none_or(|o|o.len()!=3||o.keys().any(|k|!keys.contains(&k.as_str())))||keys.iter().any(|k|!replacement[*k].is_string()){return Err("Unsupported provider preference fields".into());}
    crate::settings_storage::save_selected_fields(uid,expected,select,|settings|{if settings["providers"].is_null(){settings["providers"]=json!({});}if !settings["providers"].is_object(){return Err("Stored provider preferences are malformed".into());}for key in keys{settings["providers"][key]=replacement[key].clone();}Ok(())},||crate::data::current_user_id_existing().ok()==Some(uid)&&active())
}
pub(crate) fn automation_save_shortcuts(uid: Option<i64>, expected: &Value, replacement: &Value) -> Result<(),String> {
    let _lock=settings_write_lock().lock().unwrap_or_else(|e|e.into_inner());
    if crate::data::current_user_id_existing()? != uid {return Err("The shortcut account changed".into());}
    let current=crate::core::read_settings(uid).get("shortcutMap").cloned().unwrap_or_else(||json!({}));
    if &current!=expected {return Err("Global shortcuts changed before save".into());}
    if save_settings_with(&json!({"shortcutMap":replacement}),uid)!=true {return Err("Global shortcuts were not saved".into());}
    Ok(())
}
pub(crate) fn automation_save_ai_model(uid:Option<i64>,expected_provider:&Value,expected_model:&Value,model:&str)->Result<(),String>{
    let _lock=settings_write_lock().lock().unwrap_or_else(|e|e.into_inner());
    if crate::data::current_user_id_existing()?!=uid{return Err("The Assist settings account changed".into())}
    let patch=reviewed_ai_model_patch(&crate::core::read_settings(uid),expected_provider,expected_model,model)?;
    if save_settings_with(&patch,uid)!=true{return Err("The Assist model preference could not be saved".into())}Ok(())
}
fn reviewed_ai_model_patch(settings:&Value,expected_provider:&Value,expected_model:&Value,model:&str)->Result<Value,String>{
    if &settings["providers"]["ai"]!=expected_provider||&settings["aiModels"]["claude-code-max"]!=expected_model{return Err("The Assist provider or chosen model changed before save".into())}
    if model.len()>128||model.trim()!=model||!crate::ai::valid_model_name(model){return Err("Invalid Assist model name".into())}
    Ok(json!({"aiModels":{"claude-code-max":model}}))
}
#[cfg(test)]mod automation_ai_model_writer_tests{
    use super::*;
    #[test]fn automation_ai_model_patch_is_exact_and_preserves_unrelated_setting_authority(){
        let settings=json!({"providers":{"ai":"claude-code-max"},"aiModels":{"claude-code-max":"old","other":"keep"},"theme":"keep"});
        let patch=reviewed_ai_model_patch(&settings,&json!("claude-code-max"),&json!("old"),"new-model").unwrap();assert_eq!(patch,json!({"aiModels":{"claude-code-max":"new-model"}}));
        assert!(reviewed_ai_model_patch(&settings,&json!("none"),&json!("old"),"new-model").is_err());assert!(reviewed_ai_model_patch(&settings,&json!("claude-code-max"),&json!("stale"),"new-model").is_err());
        for invalid in ["--dangerously-skip-permissions","model; run"," model","a/b"]{assert!(reviewed_ai_model_patch(&settings,&json!("claude-code-max"),&json!("old"),invalid).is_err());}
        assert_eq!(settings["aiModels"]["other"],"keep");assert_eq!(settings["theme"],"keep");
    }
}
fn save_settings_with(patch: &Value, uid: Option<i64>) -> Value {
    let path = settings_path(uid);
    let current: Value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| json!({}));

    let mut out = current.as_object().cloned().unwrap_or_default();
    if let Some(p) = patch.as_object() {
        for (key, value) in p {
            let existing = out.get(key);
            let both_objects = value.is_object()
                && existing.is_some_and(|e| e.is_object());
            if both_objects {
                let mut merged = existing.unwrap().as_object().cloned().unwrap_or_default();
                for (k, v) in value.as_object().unwrap() {
                    merged.insert(k.clone(), v.clone());
                }
                out.insert(key.clone(), Value::Object(merged));
            } else {
                out.insert(key.clone(), value.clone());
            }
        }
    }

    let text = match serde_json::to_string_pretty(&Value::Object(out)) {
        Ok(t) => t,
        Err(_) => return json!(false),
    };
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, text).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return json!(false);
    }
    json!(std::fs::rename(&tmp, &path).is_ok())
}


pub fn places() -> Value {
    let mut out: Vec<Value> = Vec::new();
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let named: [(&str, &str, &str); 4] = [
        ("home", "Home", ""),
        ("desktop", "Desktop", "Desktop"),
        ("documents", "Documents", "Documents"),
        ("downloads", "Downloads", "Downloads"),
    ];
    for (id, label, sub) in named {
        if home.is_empty() {
            continue;
        }
        let p = if sub.is_empty() {
            PathBuf::from(&home)
        } else {
            Path::new(&home).join(sub)
        };
        if p.is_dir() {
            out.push(json!({
                "id": id, "label": label,
                "path": p.to_string_lossy(), "kind": id,
            }));
        }
    }
    for letter in "CDEFGHIJKLMNOPQRSTUVWXYZ".chars() {
        let root = format!("{letter}:\\");
        if Path::new(&root).is_dir() {
            out.push(json!({
                "id": format!("drive_{letter}"), "label": format!("{letter}:"),
                "path": root, "kind": "drive",
            }));
        }
    }
    Value::Array(out)
}


pub fn get_session() -> Value {
    let Some(store) = core::read_secure_store() else {
        return json!({ "success": false, "error": "No session" });
    };
    let Some(token) = store.get("sessionToken").and_then(|v| v.as_str()) else {
        return json!({ "success": false, "error": "No session" });
    };
    let Some(uid) = current_user_id() else {
        return json!({ "success": false, "error": "Invalid session" });
    };
    let Some(conn) = core::db_open() else {
        return json!({ "success": false, "error": "Invalid session" });
    };
    let user = conn
        .query_row(
            "SELECT id, email, display_name, created_at FROM users WHERE id = ?1",
            [uid],
            |r| {
                Ok(json!({
                    "id": r.get::<_, i64>(0)?,
                    "email": r.get::<_, String>(1).unwrap_or_default(),
                    "displayName": r.get::<_, String>(2).unwrap_or_default(),
                    "createdAt": r.get::<_, String>(3).unwrap_or_default(),
                }))
            },
        )
        .ok();
    let Some(user) = user else {
        return json!({ "success": false, "error": "Invalid session" });
    };
    drop(conn);

    let next = core::iso_days_from_now(30);
    exec(
        "UPDATE sessions SET expires_at = ?1 WHERE token = ?2",
        vec![Sql::Text(next), Sql::Text(token.to_string())],
    );

    json!({ "success": true, "user": user, "token": token })
}

pub fn recent() -> Value {
    let uid = read_uid();
    let Some(conn) = core::db_open() else { return json!([]) };
    let Ok(mut stmt) = conn.prepare(&format!(
        "SELECT name, file_path, last_opened, pinned, project_id \
         FROM user_recent_projects WHERE {UID_SCOPE} \
         ORDER BY pinned DESC, last_opened DESC LIMIT 20"
    )) else {
        return json!([]);
    };
    let mut out = Vec::new();
    if let Ok(mut rs) = stmt.query([uid]) {
        while let Ok(Some(r)) = rs.next() {
            out.push(json!({
                "name": r.get::<_, String>(0).unwrap_or_default(),
                "filePath": r.get::<_, String>(1).unwrap_or_default(),
                "lastOpened": r.get::<_, String>(2).unwrap_or_default(),
                "pinned": r.get::<_, i64>(3).unwrap_or(0) != 0,
                "id": r.get::<_, String>(4).unwrap_or_default(),
            }));
        }
    }
    Value::Array(out)
}

#[cfg(test)]
mod automation_runner_settings_tests {
    use super::*;
    #[test]
    fn automation_saved_targets_cas_preserves_unrelated_settings_and_rejects_stale_array() {
        let current=json!({"theme":"dark","runTargets":[{"id":"foreign","command":"never replay"}]});
        let expected=current["runTargets"].clone();
        let next=json!([{"id":"foreign","command":"never replay"},{"id":"file","filePath":"D:/fixture/main.py"}]);
        let out=replaced_run_targets(current.clone(),&expected,&next).unwrap();
        assert_eq!(out["theme"],current["theme"]);assert_eq!(out["runTargets"][0],current["runTargets"][0]);
        assert!(replaced_run_targets(out,&expected,&json!([])).is_err());
        assert!(replaced_run_targets(current,&expected,&json!({})).is_err());
        assert_eq!(replaced_run_targets(json!({}),&json!([]),&next).unwrap()["runTargets"],next);
    }
}
