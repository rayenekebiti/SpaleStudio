use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

const MAX_GENERATIONS: usize = 1024;
const START_BYTES: u64 = 128 * 1024;
#[path = "terminal_continuity_legacy.rs"]
mod legacy;

fn directory() -> PathBuf { crate::core::user_data_path() }
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}
fn validate_ids(key: &str, fallback: Option<&str>) -> Result<(), String> {
    if !valid_id(key) { return Err("Invalid terminal history identity".into()); }
    if fallback.is_some_and(|id| !valid_id(id) || id.len() > 120) {
        return Err("Invalid terminal history archive identity".into());
    }
    Ok(())
}
fn open(dir: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let db = Connection::open(dir.join("terminal-continuity.sqlite")).map_err(|e| e.to_string())?;
    db.busy_timeout(std::time::Duration::from_secs(3)).map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-1024; PRAGMA mmap_size=0;
      CREATE TABLE IF NOT EXISTS heads(history_key TEXT PRIMARY KEY, archive_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS links(archive_id TEXT PRIMARY KEY, parent_archive_id TEXT);
      CREATE TABLE IF NOT EXISTS locations(archive_id TEXT PRIMARY KEY, cwd TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runtime_boundaries(archive_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS manual_runs(archive_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS legacy_anchors(history_key TEXT PRIMARY KEY, archive_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS owners(history_key TEXT PRIMARY KEY, owner TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS owner_meta(name TEXT PRIMARY KEY, value TEXT NOT NULL);").map_err(|e| e.to_string())?;
    Ok(db)
}


pub type OwnerSeed = Vec<(String, String)>;

fn claim_at(dir: &Path, owner: &str, keys: &[String], seed: impl FnOnce() -> Result<OwnerSeed, String>) -> Result<Vec<String>, String> {
    if !crate::entity_names::valid_owner(owner) { return Err("Invalid terminal history owner".into()); }
    if keys.len() > 256 { return Err("Too many terminal history lines".into()); }
    for key in keys { validate_ids(key, None)?; }
    let mut db = open(dir)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let seeded: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM owner_meta WHERE name='seeded')", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if !seeded {
        match seed() {
            Ok(pairs) => {
                for (seed_owner, key) in pairs {
                    if !crate::entity_names::valid_owner(&seed_owner) || !valid_id(&key) { continue; }
                    tx.execute("INSERT OR IGNORE INTO owners(history_key,owner) VALUES(?1,?2)", params![key, seed_owner]).map_err(|e| e.to_string())?;
                }
                tx.execute("INSERT INTO owner_meta(name,value) VALUES('seeded',?1)", [crate::core::now_iso()]).map_err(|e| e.to_string())?;
            }
            Err(error) => crate::logline(&format!("[history] owner migration deferred: {error}")),
        }
    }
    let mut refused = Vec::new();
    for key in keys {
        let current: Option<String> = tx.query_row("SELECT owner FROM owners WHERE history_key=?1", [key], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
        match current {
            None => { tx.execute("INSERT INTO owners(history_key,owner) VALUES(?1,?2)", params![key, owner]).map_err(|e| e.to_string())?; }
            Some(found) if found == owner => {}
            Some(found) => {
                crate::logline(&format!("[history] refused line {key} to {owner}: it belongs to {found}"));
                refused.push(key.clone());
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(refused)
}

fn saved_owners(dir: &Path) -> Result<OwnerSeed, String> {
    let mut out = OwnerSeed::new();
    let keys_in = |value: &Value, path: &[&str]| -> Vec<String> {
        let mut node = value;
        for step in path { node = &node[*step]; }
        node.as_array().into_iter().flatten().filter_map(|c| c["historyKey"].as_str().map(str::to_owned)).collect()
    };
    if let Some(conn) = crate::core::db_open() {
        let mut stmt = conn.prepare("SELECT id, state_json FROM workspaces ORDER BY created_at, id").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))).map_err(|e| e.to_string())?;
        for row in rows {
            let (id, raw) = row.map_err(|e| e.to_string())?;
            let Ok(state) = serde_json::from_str::<Value>(raw.as_deref().unwrap_or("")) else { continue };
            let owner = crate::entity_names::owner_key("space", &id);
            for path in [&["terminalConfigs"][..], &["terminals"][..], &["gridState", "terminals"][..]] {
                for key in keys_in(&state, path) { out.push((owner.clone(), key)); }
            }
        }
    }
    let swarms = dir.join("swarm-history.sqlite");
    if swarms.is_file() {
        let conn = Connection::open_with_flags(swarms, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare("SELECT workspace, record FROM swarms ORDER BY json_extract(record,'$.createdAt'), workspace").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
        for row in rows {
            let (ws, raw) = row.map_err(|e| e.to_string())?;
            let Ok(record) = serde_json::from_str::<Value>(&raw) else { continue };
            let owner = crate::entity_names::owner_key("swarm", &ws);
            for key in keys_in(&record, &["agents"]) { out.push((owner.clone(), key)); }
        }
    }
    Ok(out)
}

pub fn claim(owner: &str, keys: &Value) -> Result<Value, String> {
    let keys: Vec<String> = keys.as_array().ok_or("Invalid terminal history lines")?
        .iter().map(|k| k.as_str().map(str::to_owned).ok_or("Invalid terminal history line")).collect::<Result<_, _>>()?;
    let dir = directory();
    let refused = claim_at(&dir, owner, &keys, || saved_owners(&dir))?;
    Ok(json!({ "ok": true, "refused": refused }))
}
fn archive_exists(dir: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) || id.len() > 120 { return Err("Invalid terminal history archive identity".into()); }
    let file = std::fs::File::open(dir.join("terminal-history").join(format!("{id}.jsonl")))
        .map_err(|e| format!("Terminal history archive {id} is unavailable: {e}"))?;
    let mut first = Vec::new();
    BufReader::new(file.take(START_BYTES + 1)).read_until(b'\n', &mut first).map_err(|e| e.to_string())?;
    if first.len() as u64 > START_BYTES || !first.ends_with(b"\n") {
        return Err(format!("Terminal history archive {id} has no complete start record"));
    }
    let record: Value = serde_json::from_slice(&first).map_err(|_| format!("Terminal history archive {id} is invalid"))?;
    if record["kind"] != "start" || record["seq"] != 1 {
        return Err(format!("Terminal history archive {id} has an invalid start record"));
    }
    Ok(())
}
fn head(db: &Connection, key: &str) -> Result<Option<String>, String> {
    db.query_row("SELECT archive_id FROM heads WHERE history_key=?1", [key], |row| row.get(0))
        .optional().map_err(|e| e.to_string())
}
fn lineage(db: &Connection, dir: &Path, latest: Option<String>) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut newest_first = Vec::new();
    let mut next = latest;
    while let Some(id) = next {
        if !seen.insert(id.clone()) { return Err("Terminal history contains a cycle".into()); }
        if newest_first.len() >= MAX_GENERATIONS {
            return Err("Terminal history exceeds the supported generation count; its archives have been kept".into());
        }
        archive_exists(dir, &id)?;
        next = db.query_row("SELECT parent_archive_id FROM links WHERE archive_id=?1", [&id], |row| row.get::<_, Option<String>>(0))
            .optional().map_err(|e| e.to_string())?.flatten();
        newest_first.push(id);
    }
    newest_first.reverse();
    Ok(newest_first)
}

#[derive(Default)]
struct Metadata { provider: String, native: Option<String>, cwd: String, title: String }
fn metadata(dir: &Path, archives: &[String]) -> Result<Option<Metadata>, String> {
    let path = dir.join("agent-session-history.sqlite");
    if !path.is_file() || archives.is_empty() { return Ok(None); }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    db.busy_timeout(std::time::Duration::from_secs(3)).map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA cache_size=-1024; PRAGMA mmap_size=0;").map_err(|e| e.to_string())?;
    let mut latest: Option<Metadata> = None;
    for archive in archives.iter().rev() {
        let row = db.query_row("SELECT substr(provider,1,96),CASE WHEN length(native_id)<=128 THEN native_id ELSE NULL END,substr(cwd,1,32768),substr(title,1,512) FROM sessions WHERE id=?1", [archive], |r| {
            Ok(Metadata { provider: r.get(0)?, native: r.get(1)?, cwd: r.get(2)?, title: r.get(3)? })
        }).optional().map_err(|e| e.to_string())?;
        let Some(mut row) = row else { continue };
        row.native = row.native.filter(|id| !id.is_empty() && id.len() <= 128
            && id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b':')));
        if let Some(latest) = latest.as_mut() {
            if row.provider != latest.provider { break; }
            if row.native.is_some() { latest.native = row.native; break; }
        } else {
            let found = row.native.is_some();
            latest = Some(row);
            if found { break; }
        }
    }
    Ok(latest)
}

fn resume_boundary(db: &Connection, archives: &[String]) -> Result<usize, String> {
    let mut query = db.prepare("SELECT EXISTS(SELECT 1 FROM runtime_boundaries WHERE archive_id=?1)
      AND NOT EXISTS(SELECT 1 FROM manual_runs WHERE archive_id=?1)").map_err(|e|e.to_string())?;
    for (index,archive) in archives.iter().enumerate().rev() {
        if query.query_row([archive],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())? { return Ok(index+1); }
    }
    Ok(0)
}
fn disable_resume_at(dir:&Path, archive:&str)->Result<(),String> {
    archive_exists(dir,archive)?;
    open(dir)?.execute("INSERT OR IGNORE INTO runtime_boundaries(archive_id) VALUES(?1)",[archive]).map_err(|e|e.to_string())?;
    Ok(())
}
pub fn disable_resume(archive:&str)->Result<(),String> { disable_resume_at(&directory(),archive) }
fn keep_manual_run_at(dir:&Path, archive:&str)->Result<(),String> {
    archive_exists(dir,archive)?;
    open(dir)?.execute("INSERT OR IGNORE INTO manual_runs(archive_id) VALUES(?1)",[archive]).map_err(|e|e.to_string())?;
    Ok(())
}
pub fn keep_manual_run(archive:&str)->Result<(),String> { keep_manual_run_at(&directory(),archive) }
/// Another run was typed into the same terminal and its conversation is not known yet: the one kept for the run
/// before it is no longer what the terminal holds, so nothing is resumed in its place until the new one is kept.
fn forget_manual_run_at(dir:&Path, archive:&str)->Result<(),String> {
    archive_exists(dir,archive)?;
    open(dir)?.execute("DELETE FROM manual_runs WHERE archive_id=?1",[archive]).map_err(|e|e.to_string())?;
    Ok(())
}
pub fn forget_manual_run(archive:&str)->Result<(),String> { forget_manual_run_at(&directory(),archive) }

fn resolve_at(dir: &Path, key: &str, fallback: Option<&str>) -> Result<Value, String> {
    validate_ids(key, fallback)?;
    let mut db = open(dir)?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    let latest = head(&tx, key)?.or_else(|| fallback.map(str::to_string));
    let archives = lineage(&tx, dir, latest)?;
    let cwd: Option<String> = match archives.last() {
        Some(id) => tx.query_row("SELECT cwd FROM locations WHERE archive_id=?1", [id], |r| r.get(0)).optional().map_err(|e| e.to_string())?,
        None => None,
    };
    let boundary = resume_boundary(&tx, &archives)?;
    let mixed_head = !archives.is_empty() && boundary == archives.len();
    tx.commit().map_err(|e| e.to_string())?;
    let mut result = json!({"historyKey":key,"latestArchiveId":archives.last(),"archiveIds":archives});
    let metadata_archives = if mixed_head { &archives[archives.len()-1..] } else { &archives[boundary..] };
    if let Some(details) = metadata(dir, metadata_archives)? {
        result["provider"] = json!(details.provider);
        result["cwd"] = json!(details.cwd);
        result["title"] = json!(details.title);
        if let Some(native) = details.native { result["nativeSessionId"] = json!(native); }
    }
    if mixed_head {
        result.as_object_mut().unwrap().remove("nativeSessionId");
        result["historyBindingValid"] = json!(false);
        result["resumeStatus"] = json!("missing");
        result["conversationEvidence"] = json!("unknown");
    }
    if let Some(cwd) = cwd {
        if !valid_cwd(&cwd) { return Err("The terminal history working folder is invalid".into()); }
        result["cwd"] = json!(cwd);
    }
    Ok(result)
}
fn resolve_with_provider_at(dir: &Path, key: &str, fallback: Option<&str>, uid: i64) -> Result<Value, String> {
    validate_ids(key, fallback)?;
    legacy::recover(dir, key, fallback, uid)?;
    let mut result = resolve_at(dir, key, fallback)?;
    if let Some(provider) = result["provider"].as_str().filter(|p| *p != "terminal" && result["historyBindingValid"] != false) {
        let archives: Vec<String> = result["archiveIds"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_owned)).collect();
        let boundary = resume_boundary(&open(dir)?, &archives)?;
        let resume = crate::session_history::continuation_resume(dir, &archives[boundary..], provider,
            result["nativeSessionId"].as_str(), result["cwd"].as_str().unwrap_or(""));
        result["resumeStatus"] = json!(resume.status);
        if let Some(evidence) = resume.conversation_evidence { result["conversationEvidence"] = json!(evidence); }
        result.as_object_mut().unwrap().remove("nativeSessionId");
        if let Some(id) = resume.native { result["nativeSessionId"] = json!(id); }
        if let Some(cwd) = resume.cwd { result["cwd"] = json!(cwd); }
    }
    Ok(result)
}

pub fn archive_ids(key: &str, fallback: Option<&str>) -> Result<Vec<String>, String> {
    let value = resolve_at(&directory(), key, fallback)?;
    Ok(value["archiveIds"].as_array().into_iter().flatten()
        .filter_map(|id| id.as_str().map(str::to_string)).collect())
}

pub fn automation_target(key: &str) -> Result<Value, String> { resolve_at(&directory(), key, None) }
pub fn automation_resume_target(key:&str,fallback:&str)->Result<Value,String>{resolve_at(&directory(),key,Some(fallback))}

pub fn resolve(key: &str, fallback: Option<&str>) -> Result<Value, String> {
    resolve_with_provider_at(&directory(), key, fallback, crate::data::read_uid())
}

fn reconnect_at(dir: &Path, key: &str, expected: &str, provider: &str, native: &str,
    verify: impl FnOnce(&str, &str, &str) -> Result<(), String>) -> Result<Value, String> {
    validate_ids(key, Some(expected))?;
    archive_exists(dir, expected)?;
    crate::session_history::ensure_binding_schema(dir)?;
    let mut db = open(dir)?;
    db.execute("ATTACH DATABASE ?1 AS catalogue", [dir.join("agent-session-history.sqlite").to_string_lossy().as_ref()]).map_err(|e|e.to_string())?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    if head(&tx, key)?.is_some_and(|current| current != expected) {
        return Err("The saved terminal changed. Reopen its history before reconnecting.".into());
    }
    let archives = lineage(&tx, dir, Some(expected.into()))?;
    if resume_boundary(&tx, &archives)? != 0 {
        return Err("This terminal contains a different manual run. Its conversation cannot be reconnected.".into());
    }
    let row: Option<(String, String, String)> = tx.query_row("SELECT provider,cwd,title FROM catalogue.sessions WHERE id=?1",[expected],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))
        .optional().map_err(|e|e.to_string())?;
    let Some((stored_provider,cwd,title)) = row else { return Err("The selected terminal archive is not registered.".into()); };
    if stored_provider != provider || !valid_cwd(&cwd) {
        return Err("The selected terminal provider or working folder does not match.".into());
    }
    for archive in &archives {
        let binding: Option<(String,Option<String>)> = tx.query_row("SELECT provider,native_id FROM catalogue.sessions WHERE id=?1",[archive],|r|Ok((r.get(0)?,r.get(1)?)))
            .optional().map_err(|e|e.to_string())?;
        if binding.is_some_and(|(cli,id)| cli == provider && id.as_deref().is_some_and(|id| !id.is_empty() && id != native)) {
            return Err("This terminal history already belongs to a different conversation.".into());
        }
    }
    let foreign = {
        let mut query = tx.prepare("SELECT id FROM catalogue.sessions WHERE provider=?1 AND native_id=?2 LIMIT 1025").map_err(|e|e.to_string())?;
        let rows = query.query_map(params![provider,native],|r|r.get::<_,String>(0)).map_err(|e|e.to_string())?;
        let mut found = false;
        for row in rows { if !archives.contains(&row.map_err(|e|e.to_string())?) { found = true; break; } }
        found
    };
    if foreign { return Err("That conversation already belongs to another terminal history.".into()); }
    let prior_intent: Option<String> = tx.query_row("SELECT native_id FROM catalogue.continuation_bindings WHERE archive=?1",[expected],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if prior_intent.as_deref().is_some_and(|id|id != native) { return Err("The saved resume target already names a different conversation.".into()); }
    verify(provider, native, &cwd)?;
    let changed = tx.execute("UPDATE catalogue.sessions SET native_id=?2 WHERE id=?1 AND provider=?3 AND (native_id IS NULL OR native_id='' OR native_id=?2)",params![expected,native,provider]).map_err(|e|e.to_string())?;
    if changed != 1 { return Err("The saved conversation binding changed. Reopen its history.".into()); }
    tx.execute("INSERT INTO catalogue.continuation_bindings(archive,native_id,provenance) VALUES(?1,?2,'explicit-selection')
      ON CONFLICT(archive) DO NOTHING",params![expected,native]).map_err(|e|e.to_string())?;
    tx.execute("INSERT INTO heads(history_key,archive_id) VALUES(?1,?2) ON CONFLICT(history_key) DO NOTHING",params![key,expected]).map_err(|e|e.to_string())?;
    let result = json!({"historyKey":key,"latestArchiveId":expected,"archiveIds":archives,"provider":provider,
        "cwd":cwd,"title":title,"resumeStatus":"verified","nativeSessionId":native,"conversationEvidence":"recorded"});
    tx.commit().map_err(|e|e.to_string())?;
    Ok(result)
}
pub fn reconnect(key: &str, expected: &str, provider: &str, native: &str) -> Result<Value, String> {
    reconnect_at(&directory(),key,expected,provider,native,crate::provider_history::resume::verify_explicit)
}

fn validate_start_at(dir: &Path, key: &str, parent: Option<&str>) -> Result<(), String> {
    validate_ids(key, parent)?;
    let db = open(dir)?;
    if head(&db, key)?.is_some_and(|current| Some(current.as_str()) != parent) {
        return Err("Terminal history changed while reopening; reopen the saved SpaleSpace again".into());
    }
    let old = lineage(&db, dir, parent.map(str::to_string))?;
    if old.len() >= MAX_GENERATIONS { return Err("Terminal history has reached its generation limit; its archives have been kept".into()); }
    Ok(())
}
pub fn validate_start(key: &str, parent: Option<&str>) -> Result<(), String> {
    validate_start_at(&directory(), key, parent)
}

fn validate_resume_target_at(dir: &Path,key: &str,parent: Option<&str>,provider: &str,native: &str)->Result<(),String> {
    validate_start_at(dir,key,parent)?;
    let db=open(dir)?;
    let archives=lineage(&db,dir,parent.map(str::to_owned))?;
    let boundary=resume_boundary(&db,&archives)?;
    if !archives.is_empty() && boundary==archives.len() {return Err("This terminal history contains a different manual run.".into());}
    if let Some(details)=metadata(dir,&archives[boundary..])? {
        if details.provider!=provider || details.native.as_deref().is_some_and(|id|id!=native) {
            return Err("The requested resume does not match this terminal's saved conversation.".into());
        }
    }
    Ok(())
}
pub fn validate_resume_target(key:&str,parent:Option<&str>,provider:&str,native:&str)->Result<(),String> {
    validate_resume_target_at(&directory(),key,parent,provider,native)
}

fn record_start_at(dir: &Path, key: &str, parent: Option<&str>, archive: &str) -> Result<(), String> {
    validate_ids(key, parent)?;
    archive_exists(dir, archive)?;
    let mut db = open(dir)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    if head(&tx, key)?.is_some_and(|current| Some(current.as_str()) != parent) {
        return Err("Terminal history changed while starting; this duplicate continuation was stopped".into());
    }
    let previous = lineage(&tx, dir, parent.map(str::to_string))?;
    if previous.len() >= MAX_GENERATIONS || previous.iter().any(|id| id == archive) {
        return Err("Terminal history lineage is invalid; existing archives have been kept".into());
    }
    tx.execute("INSERT INTO links(archive_id,parent_archive_id) VALUES(?1,?2)", params![archive, parent]).map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO heads(history_key,archive_id) VALUES(?1,?2) ON CONFLICT(history_key) DO UPDATE SET archive_id=excluded.archive_id", params![key, archive]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}
pub fn record_start(key: &str, parent: Option<&str>, archive: &str) -> Result<(), String> {
    record_start_at(&directory(), key, parent, archive)
}

fn valid_cwd(cwd: &str) -> bool {
    !cwd.is_empty() && cwd.len() <= 32768 && !cwd.chars().any(char::is_control) && Path::new(cwd).is_absolute()
}
fn remember_cwd_at(dir: &Path, key: &str, archive: &str, cwd: &str) -> Result<(), String> {
    validate_ids(key, Some(archive))?;
    if !valid_cwd(cwd) { return Err("Invalid terminal history working folder".into()); }
    let db = open(dir)?;
    db.execute("INSERT INTO locations(archive_id,cwd) SELECT archive_id,?3 FROM heads WHERE history_key=?1 AND archive_id=?2
      ON CONFLICT(archive_id) DO UPDATE SET cwd=excluded.cwd", params![key,archive,cwd]).map_err(|e|e.to_string())?;
    Ok(())
}
pub fn remember_cwd(key: &str, archive: &str, cwd: &str) -> Result<(), String> {
    remember_cwd_at(&directory(), key, archive, cwd)
}
fn fork_many_at(dir: &Path, branches: &[(String, Option<String>)]) -> Result<(), String> {
    if branches.len() > 256 { return Err("Too many terminal history branches".into()); }
    let mut keys = HashSet::new();
    for (key, archive) in branches {
        validate_ids(key, archive.as_deref())?;
        if !keys.insert(key.as_str()) { return Err("Duplicate terminal history fork identity".into()); }
    }
    let mut db = open(dir)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    for (key, archive) in branches {
        if head(&tx, key)?.is_some_and(|current| Some(current.as_str()) != archive.as_deref()) {
            return Err("Terminal history fork identity already belongs to another continuation".into());
        }
        lineage(&tx, dir, archive.clone())?;
        if let Some(archive) = archive {
            tx.execute("INSERT INTO heads(history_key,archive_id) VALUES(?1,?2) ON CONFLICT(history_key) DO NOTHING", params![key, archive]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}
pub fn fork_many(branches: &[(String, Option<String>)]) -> Result<(), String> {
    fork_many_at(&directory(), branches)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore]
    fn copied_catalog_provider_resume_diagnostic() {
        let dir=PathBuf::from(std::env::var_os("SPALE_RESUME_FIXTURE_DIR").expect("Provide an isolated fixture directory")).canonicalize().unwrap();
        let temp=std::env::temp_dir().canonicalize().unwrap();
        assert!(dir.starts_with(&temp) && dir.file_name().unwrap().to_string_lossy().starts_with("spale-resume-proof-"));
        let cases:Value=serde_json::from_slice(&std::fs::read(dir.join("resume-cases.json")).unwrap()).unwrap();
        for case in cases.as_array().unwrap() {
            let result=resolve_with_provider_at(&dir,case["historyKey"].as_str().unwrap(),case["archiveId"].as_str(), -1).unwrap();
            println!("provider={} status={} native_id={} archive_count={}",result["provider"],result["resumeStatus"],result["nativeSessionId"],result["archiveIds"].as_array().unwrap().len());
            assert_eq!(result["resumeStatus"],case["expectedStatus"]);
            assert_eq!(result["nativeSessionId"],case["expectedNativeId"]);
            if !case["expectedArchiveIds"].is_null() { assert_eq!(result["archiveIds"],case["expectedArchiveIds"]); }
            if !case["expectedHead"].is_null() { assert_eq!(result["latestArchiveId"],case["expectedHead"]); }
        }
    }
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("spale-terminal-continuity-{}", crate::core::new_uuid()));
            std::fs::create_dir_all(path.join("terminal-history")).unwrap();
            Self(path)
        }
        fn archive(&self, id: &str) {
            std::fs::write(self.0.join("terminal-history").join(format!("{id}.jsonl")), b"{\"kind\":\"start\",\"seq\":1,\"cols\":80,\"rows\":24}\n{\"kind\":\"output\",\"seq\":2,\"data\":\"keep all output\"}\n{\"kind\":\"end\",\"seq\":3}\n").unwrap();
        }
        fn resolve(&self, key: &str, fallback: Option<&str>) -> Value { resolve_at(&self.0, key, fallback).unwrap() }
        fn register(&self, key: &str, parent: Option<&str>, id: &str) { self.archive(id); record_start_at(&self.0, key, parent, id).unwrap(); }
        fn catalog(&self, id: &str, provider: &str, native: Option<&str>, cwd: &str) {
            let db = Connection::open(self.0.join("agent-session-history.sqlite")).unwrap();
            db.execute_batch("CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,provider TEXT,native_id TEXT,cwd TEXT,title TEXT)").unwrap();
            db.execute("INSERT INTO sessions VALUES(?1,?2,?3,?4,'Saved terminal')", params![id,provider,native,cwd]).unwrap();
        }
    }
    #[test]
    fn completed_codex_and_claude_keep_durable_resume_but_replacements_do_not() {
        use crate::terminal_runtime::{Process, Processes, Tracker};
        for provider in ["codex", "claude"] {
            let f=Fixture::new(); f.register("key",None,"original");
            f.catalog("original",provider,Some("original-conversation"),"D:/fixture");
            let shell=Process { pid:1,parent:0,generation:Some(1),cli:None,shell:true,uncertain:false,remote:None,launch:None };
            let agent=Process { pid:2,parent:1,generation:Some(2),cli:Some(provider.into()),shell:false,uncertain:false,remote:None,launch:None };
            let mut tracker=Tracker::default();
            tracker.observe(Some(1),false,Some(provider),&Processes{complete:true,rows:vec![shell.clone(),agent.clone()]});
            tracker.observe(Some(1),false,Some(provider),&Processes{complete:true,rows:vec![shell.clone()]});
            assert!(!tracker.history_valid(),"finished CLI no longer owns live input");
            if !tracker.saved_history_valid() { disable_resume_at(&f.0,"original").unwrap(); }
            tracker.observe(Some(1),true,Some(provider),&Processes::default());
            assert_eq!(f.resolve("key",None)["nativeSessionId"],"original-conversation","exit and close must preserve durable resume");
            let replacement=Process { pid:3,generation:Some(3),..agent };
            tracker.observe(Some(1),false,Some(provider),&Processes{complete:true,rows:vec![shell,replacement]});
            if !tracker.saved_history_valid() { disable_resume_at(&f.0,"original").unwrap(); }
            assert_eq!(f.resolve("key",None)["historyBindingValid"],false,"a replacement must remain blocked after reopening the catalogue");
        }
    }
    fn reconnect_fixture() -> Fixture {
        let f=Fixture::new();f.register("key",None,"original");
        crate::session_history::ensure_binding_schema(&f.0).unwrap();
        let db=Connection::open(f.0.join("agent-session-history.sqlite")).unwrap();
        db.execute("INSERT INTO sessions(id,session_id,provider,title,cwd,created_at,updated_at) VALUES('original','t1','codex','Saved','D:/fixture',1,1)",[]).unwrap();
        f
    }
    fn reconnect_test(f:&Fixture,key:&str,archive:&str,native:&str)->Result<Value,String> {
        reconnect_at(&f.0,key,archive,"codex",native,|provider,id,cwd| {
            assert_eq!(provider,"codex");assert_eq!(cwd,"D:/fixture");
            if id=="selected-native" {Ok(())} else {Err("Provider metadata did not verify".into())}
        })
    }
    #[test]
    fn explicit_reconnect_preserves_bytes_drafts_and_idempotent_binding() {
        let f=reconnect_fixture();let file=f.0.join("terminal-history/original.jsonl");let bytes=std::fs::read(&file).unwrap();
        let db=Connection::open(f.0.join("agent-session-history.sqlite")).unwrap();
        db.execute("UPDATE sessions SET draft=x'010203',draft_rev=7 WHERE id='original'",[]).unwrap();
        let result=reconnect_test(&f,"key","original","selected-native").unwrap();
        assert_eq!(result["nativeSessionId"],"selected-native");assert_eq!(result["resumeStatus"],"verified");
        assert_eq!(result["archiveIds"],json!(["original"]));
        reconnect_test(&f,"key","original","selected-native").unwrap();
        assert_eq!(std::fs::read(file).unwrap(),bytes);
        assert_eq!(db.query_row("SELECT draft,draft_rev FROM sessions WHERE id='original'",[],|r|Ok((r.get::<_,Vec<u8>>(0)?,r.get::<_,i64>(1)?))).unwrap(),(vec![1,2,3],7));
        assert_eq!(db.query_row("SELECT provenance FROM continuation_bindings WHERE archive='original'",[],|r|r.get::<_,String>(0)).unwrap(),"explicit-selection");
    }
    #[test]
    fn reconnect_rejects_stale_head_boundary_foreign_claim_and_failed_verification() {
        let f=reconnect_fixture();
        assert!(reconnect_test(&f,"key","original","unavailable").is_err());
        assert!(f.resolve("key",None)["nativeSessionId"].is_null());
        assert!(reconnect_at(&f.0,"key","original","claude","selected-native",|_,_,_|panic!("provider mismatch must precede verification")).is_err());
        f.register("key",Some("original"),"newer");
        assert!(reconnect_test(&f,"key","original","selected-native").unwrap_err().contains("changed"));
        let f=reconnect_fixture();disable_resume_at(&f.0,"original").unwrap();
        assert!(reconnect_test(&f,"key","original","selected-native").unwrap_err().contains("manual run"));
        let f=reconnect_fixture();let db=Connection::open(f.0.join("agent-session-history.sqlite")).unwrap();
        db.execute("INSERT INTO sessions(id,session_id,provider,title,cwd,created_at,updated_at,native_id) VALUES('foreign','t2','codex','Other','D:/fixture',2,2,'selected-native')",[]).unwrap();
        assert!(reconnect_test(&f,"key","original","selected-native").unwrap_err().contains("another terminal history"));
        db.execute("DELETE FROM sessions WHERE id='foreign'",[]).unwrap();
        db.execute("UPDATE sessions SET native_id='conflicting' WHERE id='original'",[]).unwrap();
        assert!(reconnect_test(&f,"key","original","selected-native").unwrap_err().contains("different conversation"));
        assert_eq!(f.resolve("key",None)["nativeSessionId"],"conflicting");
    }
    #[test]
    fn explicit_reconnect_seeds_legacy_key_without_guessing_a_head() {
        let f=reconnect_fixture();
        let db=open(&f.0).unwrap();db.execute("DELETE FROM heads",[]).unwrap();
        let result=reconnect_test(&f,"legacy-key","original","selected-native").unwrap();
        assert_eq!(result["latestArchiveId"],"original");
        assert_eq!(head(&db,"legacy-key").unwrap().as_deref(),Some("original"));
    }
    #[test]
    fn future_resume_intent_cannot_replace_source_identity_or_manual_boundary() {
        let f=reconnect_fixture();
        assert!(validate_resume_target_at(&f.0,"key",Some("original"),"codex","selected-native").is_ok());
        reconnect_test(&f,"key","original","selected-native").unwrap();
        assert!(validate_resume_target_at(&f.0,"key",Some("original"),"codex","selected-native").is_ok());
        assert!(validate_resume_target_at(&f.0,"key",Some("original"),"codex","different-native").is_err());
        assert!(validate_resume_target_at(&f.0,"key",Some("original"),"claude","selected-native").is_err());
        disable_resume_at(&f.0,"original").unwrap();
        assert!(validate_resume_target_at(&f.0,"key",Some("original"),"codex","selected-native").is_err());
    }
    #[test]
    fn two_reopens_follow_latest_without_saving_layout_or_copying_output() {
        let f = Fixture::new();
        assert_eq!(f.resolve("never-started", None)["archiveIds"], json!([]));
        assert!(f.resolve("never-started", None)["latestArchiveId"].is_null());
        f.register("saved-key", None, "first");
        let original = std::fs::read(f.0.join("terminal-history/first.jsonl")).unwrap();
        f.catalog("first", "codex", Some("native-first"), "C:\\first");
        f.register("saved-key", Some("first"), "second");
        f.catalog("second", "codex", None, "C:\\second");
        f.register("saved-key", Some("second"), "third");
        f.catalog("third", "codex", None, "C:\\third");
        let result = f.resolve("saved-key", Some("first"));
        assert_eq!(result["archiveIds"], json!(["first","second","third"]));
        assert_eq!(result["latestArchiveId"], "third");
        assert_eq!(result["nativeSessionId"], "native-first");
        assert_eq!(result["cwd"], "C:\\third");
        assert_eq!(std::fs::read(f.0.join("terminal-history/first.jsonl")).unwrap(), original);
        let db = open(&f.0).unwrap();
        assert_eq!(db.query_row("SELECT count(*) FROM pragma_table_info('links')", [], |r| r.get::<_,i64>(0)).unwrap(), 2);
        assert_eq!(std::fs::read_dir(f.0.join("terminal-history")).unwrap().count(), 3);
    }
    #[test]
    fn mixed_runtime_boundary_blocks_old_conversation_without_rewriting_archive_or_provider() {
        let f=Fixture::new();f.register("key",None,"original");
        f.catalog("original","codex",Some("old-conversation"),"C:\\fixture");
        let bytes=std::fs::read(f.0.join("terminal-history/original.jsonl")).unwrap();
        disable_resume_at(&f.0,"original").unwrap();
        let mixed=resolve_with_provider_at(&f.0,"key",None,0).unwrap();
        assert!(mixed["nativeSessionId"].is_null());assert_eq!(mixed["historyBindingValid"],false);
        assert_eq!(mixed["resumeStatus"],"missing");assert_eq!(mixed["archiveIds"],json!(["original"]));
        assert_eq!(mixed["provider"],"codex");
        assert_eq!(std::fs::read(f.0.join("terminal-history/original.jsonl")).unwrap(),bytes);
        let db=Connection::open(f.0.join("agent-session-history.sqlite")).unwrap();
        assert_eq!(db.query_row("SELECT native_id FROM sessions WHERE id='original'",[],|r|r.get::<_,String>(0)).unwrap(),"old-conversation");
        f.register("key",Some("original"),"new-run");f.catalog("new-run","codex",None,"C:\\fixture");
        assert!(f.resolve("key",None)["nativeSessionId"].is_null());
        db.execute("UPDATE sessions SET native_id='fresh-conversation' WHERE id='new-run'",[]).unwrap();
        assert_eq!(f.resolve("key",None)["nativeSessionId"],"fresh-conversation");
    }

    #[test]
    fn saved_typed_run_continues_where_an_unsaved_one_stays_a_boundary() {
        let f=Fixture::new();f.register("key",None,"launched");
        f.catalog("launched","claude",Some("launch-conversation"),"C:\\fixture");
        f.register("key",Some("launched"),"shell");f.catalog("shell","terminal",None,"C:\\fixture");
        disable_resume_at(&f.0,"shell").unwrap();
        let typed=f.resolve("key",None);
        assert_eq!(typed["historyBindingValid"],false);assert!(typed["nativeSessionId"].is_null());
        Connection::open(f.0.join("agent-session-history.sqlite")).unwrap()
            .execute("UPDATE sessions SET provider='claude',native_id='typed-conversation' WHERE id='shell'",[]).unwrap();
        keep_manual_run_at(&f.0,"shell").unwrap();
        let kept=f.resolve("key",None);
        assert!(kept["historyBindingValid"].is_null());
        assert_eq!(kept["provider"],"claude");assert_eq!(kept["nativeSessionId"],"typed-conversation");
        assert_eq!(kept["archiveIds"],json!(["launched","shell"]));
        assert!(keep_manual_run_at(&f.0,"absent").is_err());
        // A later run typed there, not known yet: the earlier one is not resumed in its place.
        forget_manual_run_at(&f.0,"shell").unwrap();
        let unknown=f.resolve("key",None);
        assert_eq!(unknown["historyBindingValid"],false);assert!(unknown["nativeSessionId"].is_null());
        keep_manual_run_at(&f.0,"shell").unwrap();
        assert_eq!(f.resolve("key",None)["nativeSessionId"],"typed-conversation");
        assert!(forget_manual_run_at(&f.0,"absent").is_err());
    }

    #[test]
    fn a_run_typed_after_the_launched_agent_takes_the_terminal_over() {
        // Codex typed into a terminal that was opened with Claude Code, in the same run of that terminal: once its
        // conversation is kept for the archive, the terminal comes back with Codex, not with nothing.
        let f=Fixture::new();f.register("key",None,"opened");
        f.catalog("opened","claude",Some("claude-conversation"),"C:\\fixture");
        disable_resume_at(&f.0,"opened").unwrap();
        let cut=f.resolve("key",None);
        assert_eq!(cut["historyBindingValid"],false);assert!(cut["nativeSessionId"].is_null());
        Connection::open(f.0.join("agent-session-history.sqlite")).unwrap()
            .execute("UPDATE sessions SET provider='codex',native_id='codex-conversation',cwd='C:\\elsewhere' WHERE id='opened'",[]).unwrap();
        keep_manual_run_at(&f.0,"opened").unwrap();
        remember_cwd_at(&f.0,"key","opened","C:\\elsewhere").unwrap();
        let kept=f.resolve("key",None);
        assert!(kept["historyBindingValid"].is_null());
        assert_eq!(kept["provider"],"codex");assert_eq!(kept["nativeSessionId"],"codex-conversation");
        assert_eq!(kept["cwd"],"C:\\elsewhere");
        assert!(validate_resume_target_at(&f.0,"key",Some("opened"),"codex","codex-conversation").is_ok());
        assert!(validate_resume_target_at(&f.0,"key",Some("opened"),"claude","claude-conversation").is_err(),"the conversation it was opened with is no longer this terminal's");
    }

    #[test]
    fn duplicate_keys_branch_from_same_history_without_crossing_future_runs() {
        let f = Fixture::new();
        f.register("original-key", None, "root");
        assert_eq!(f.resolve("copied-key", Some("root"))["archiveIds"], json!(["root"]));
        f.register("copied-key", Some("root"), "copy-run");
        f.register("original-key", Some("root"), "original-run");
        assert_eq!(f.resolve("copied-key", Some("root"))["archiveIds"], json!(["root","copy-run"]));
        assert_eq!(f.resolve("original-key", Some("root"))["archiveIds"], json!(["root","original-run"]));
        assert!(validate_start_at(&f.0, "original-key", Some("root")).is_err());
        f.archive("stale-run");
        assert!(record_start_at(&f.0,"original-key",Some("root"),"stale-run").is_err());
        assert_eq!(f.resolve("original-key",None)["latestArchiveId"], "original-run");
    }
    #[test]
    fn missing_corrupt_or_cyclic_archives_fail_without_dropping_history() {
        let f = Fixture::new();
        assert!(resolve_at(&f.0,"key",Some("missing")).is_err());
        f.archive("first");
        std::fs::write(f.0.join("terminal-history/bad.jsonl"), b"{not a record}\n").unwrap();
        assert!(resolve_at(&f.0,"key",Some("bad")).is_err());
        let db = open(&f.0).unwrap();
        db.execute("INSERT INTO links VALUES('first','first')", []).unwrap();
        assert!(resolve_at(&f.0,"key",Some("first")).unwrap_err().contains("cycle"));
        db.execute("UPDATE links SET parent_archive_id='missing'", []).unwrap();
        assert!(resolve_at(&f.0,"key",Some("first")).is_err());
        for bad in ["", "../escape", "C:\\escape", "with space", "a_b", "a.b"] {
            assert!(validate_ids(bad,None).is_err());
            assert!(validate_ids("good-key",Some(bad)).is_err());
        }
    }
    #[test]
    fn provider_identity_never_crosses_a_provider_change() {
        let f = Fixture::new();
        f.register("key",None,"first");
        f.catalog("first","claude",Some("claude-session"),"C:\\original");
        f.register("key",Some("first"),"second");
        f.catalog("second","codex",None,"C:\\current");
        let result=f.resolve("key",None);
        assert_eq!(result["provider"],"codex");
        assert!(result.get("nativeSessionId").is_none());
    }
    #[test]
    fn observed_cwd_is_durable_and_old_run_hints_cannot_change_latest() {
        let f=Fixture::new();
        f.register("key",None,"first");
        let first_cwd=f.0.join("first-folder").to_string_lossy().to_string();
        let second_cwd=f.0.join("second-folder").to_string_lossy().to_string();
        remember_cwd_at(&f.0,"key","first",&first_cwd).unwrap();
        assert_eq!(f.resolve("key",None)["cwd"],first_cwd);
        f.register("key",Some("first"),"second");
        remember_cwd_at(&f.0,"key","second",&second_cwd).unwrap();
        remember_cwd_at(&f.0,"key","first",&second_cwd).unwrap();
        assert_eq!(f.resolve("key",None)["cwd"],second_cwd);
        assert_eq!(f.resolve("copy",Some("first"))["cwd"],first_cwd);
        assert!(remember_cwd_at(&f.0,"key","second","relative-folder").is_err());
    }
    #[test]
    fn live_fork_seeds_a_new_head_without_rewriting_archives_or_old_key() {
        let f=Fixture::new(); f.register("old-key",None,"first");
        fork_many_at(&f.0,&[("new-key".into(),Some("first".into()))]).unwrap();
        assert_eq!(f.resolve("new-key",None)["archiveIds"],json!(["first"]));
        f.register("new-key",Some("first"),"second");
        assert_eq!(f.resolve("old-key",None)["latestArchiveId"],"first");
        assert_eq!(f.resolve("new-key",None)["archiveIds"],json!(["first","second"]));
        assert!(fork_many_at(&f.0,&[("new-key".into(),Some("first".into()))]).is_err());
        fork_many_at(&f.0,&[("early-key".into(),None)]).unwrap();
        assert!(f.resolve("early-key",None)["archiveIds"].as_array().unwrap().is_empty());
    }
    #[test]
    fn batch_fork_is_atomic_and_same_head_rebinding_is_idempotent() {
        let f = Fixture::new();
        f.register("first-key", None, "first");
        f.register("second-key", None, "second");
        let branches = vec![("copy-first".into(),Some("first".into())),("copy-second".into(),Some("second".into()))];
        fork_many_at(&f.0, &branches).unwrap();
        fork_many_at(&f.0, &branches).unwrap();
        let failed = vec![("uncommitted-copy".into(),Some("first".into())),("second-key".into(),Some("first".into()))];
        assert!(fork_many_at(&f.0, &failed).is_err());
        assert!(f.resolve("uncommitted-copy", None)["latestArchiveId"].is_null());
        assert_eq!(f.resolve("second-key", None)["latestArchiveId"], "second");
        assert!(fork_many_at(&f.0, &[("duplicate".into(),Some("first".into())),("duplicate".into(),Some("second".into()))]).is_err());
        assert!(f.resolve("duplicate", None)["latestArchiveId"].is_null());
    }
    #[test]
    fn oversized_chain_is_an_error_not_a_truncated_success() {
        let f = Fixture::new();
        let db = open(&f.0).unwrap();
        for i in 0..=MAX_GENERATIONS {
            let id=format!("run-{i}"); f.archive(&id);
            let parent=(i>0).then(||format!("run-{}",i-1));
            db.execute("INSERT INTO links VALUES(?1,?2)",params![id,parent]).unwrap();
        }
        assert!(resolve_at(&f.0,"key",Some(&format!("run-{MAX_GENERATIONS}"))).unwrap_err().contains("generation count"));
    }

    fn no_seed() -> Result<OwnerSeed, String> { Ok(Vec::new()) }
    fn claim(f: &Fixture, owner: &str, keys: &[&str]) -> Vec<String> {
        claim_at(&f.0, owner, &keys.iter().map(|k| k.to_string()).collect::<Vec<_>>(), no_seed).unwrap()
    }

    #[test]
    fn a_history_line_belongs_to_one_space_and_a_look_alike_is_refused() {
        let f = Fixture::new();
        f.register("line-a", None, "run-a");
        f.register("line-b", None, "run-b");
        assert!(claim(&f, "space:aaaa", &["line-a"]).is_empty());
        assert!(claim(&f, "space:bbbb", &["line-b"]).is_empty());
        assert!(claim(&f, "space:aaaa", &["line-a"]).is_empty());
        assert_eq!(claim(&f, "space:bbbb", &["line-b", "line-a"]), vec!["line-a".to_string()]);
        assert!(claim(&f, "space:aaaa", &["line-a"]).is_empty());
        assert_eq!(f.resolve("line-a", None)["latestArchiveId"], "run-a");
        assert_eq!(f.resolve("line-b", None)["latestArchiveId"], "run-b");
    }

    #[test]
    fn a_swarm_and_a_space_with_one_id_never_share_a_line() {
        let f = Fixture::new();
        assert!(claim(&f, "space:same-id", &["space-line"]).is_empty());
        assert!(claim(&f, "swarm:same-id", &["agent-line"]).is_empty());
        assert_eq!(claim(&f, "swarm:same-id", &["space-line"]), vec!["space-line".to_string()]);
        assert_eq!(claim(&f, "space:same-id", &["agent-line"]), vec!["agent-line".to_string()]);
    }

    #[test]
    fn migration_gives_a_shared_legacy_line_to_the_oldest_record_once() {
        let f = Fixture::new();
        let seed = || Ok(vec![
            ("space:original".to_string(), "shared".to_string()),
            ("space:copy".to_string(), "shared".to_string()),
            ("space:copy".to_string(), "copy-own".to_string()),
            ("swarm:legacy".to_string(), "agent".to_string()),
            ("bogus".to_string(), "ignored".to_string()),
        ]);
        let keys = |k: &[&str]| k.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(claim_at(&f.0, "space:copy", &keys(&["shared", "copy-own"]), seed).unwrap(), vec!["shared".to_string()]);
        assert!(claim(&f, "space:original", &["shared"]).is_empty());
        assert!(claim(&f, "swarm:legacy", &["agent"]).is_empty());
        let again = claim_at(&f.0, "space:new", &keys(&["fresh"]), || Err("must not run".into())).unwrap();
        assert!(again.is_empty());
        let db = open(&f.0).unwrap();
        let owners: i64 = db.query_row("SELECT COUNT(*) FROM owners WHERE history_key='ignored'", [], |r| r.get(0)).unwrap();
        assert_eq!(owners, 0, "a malformed owner is not seeded");
    }

    #[test]
    fn a_failed_migration_is_retried_and_bad_owners_are_rejected() {
        let f = Fixture::new();
        assert!(claim_at(&f.0, "space:a", &["k".to_string()], || Err("locked".into())).unwrap().is_empty());
        let retried = claim_at(&f.0, "space:b", &["k".to_string()], || Ok(vec![("space:z".to_string(), "k".to_string())])).unwrap();
        assert_eq!(retried, vec!["k".to_string()], "space:a claimed it while the seed was deferred");
        assert!(claim_at(&f.0, "folder:x", &["k".to_string()], no_seed).is_err());
        assert!(claim_at(&f.0, "space:a", &["bad key!".to_string()], no_seed).is_err());
    }
}
