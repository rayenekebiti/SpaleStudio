use crate::core;
use crate::core::now_iso;
use crate::data::{read_uid, uid_scope_for, write_uid, UID_SCOPE};
use rusqlite::types::Value as Sql;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};

pub const STATUSES: [&str; 5] = ["todo", "doing", "review", "done", "cancelled"];

fn rows(sql: &str, params: Vec<Sql>) -> Vec<Value> {
    let Some(conn) = core::db_open() else { return Vec::new() };
    let Ok(mut stmt) = conn.prepare(sql) else { return Vec::new() };
    let names: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let mut out = Vec::new();
    if let Ok(mut rs) = stmt.query(rusqlite::params_from_iter(params)) {
        while let Ok(Some(r)) = rs.next() {
            let mut obj = serde_json::Map::new();
            for (i, name) in names.iter().enumerate() {
                obj.insert(
                    name.clone(),
                    match r.get_ref(i) {
                        Ok(rusqlite::types::ValueRef::Null) => Value::Null,
                        Ok(rusqlite::types::ValueRef::Integer(n)) => json!(n),
                        Ok(rusqlite::types::ValueRef::Real(f)) => json!(f),
                        Ok(rusqlite::types::ValueRef::Text(t)) => json!(String::from_utf8_lossy(t)),
                        _ => Value::Null,
                    },
                );
            }
            out.push(Value::Object(obj));
        }
    }
    out
}

fn one(sql: &str, params: Vec<Sql>) -> Option<Value> {
    rows(sql, params).into_iter().next()
}

fn exec(sql: &str, params: Vec<Sql>) -> bool {
    core::db_write(|conn| conn.execute(sql, rusqlite::params_from_iter(params)))
        .is_some_and(|n| n > 0)
}

fn text(s: &str) -> Sql {
    Sql::Text(s.to_string())
}



fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    if getrandom::fill(&mut b).is_err() {
        let n = core::now_ms() as u128;
        b.copy_from_slice(&n.to_le_bytes());
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

fn trim_title(raw: &str) -> String {
    let t = raw.trim();
    if t.chars().count() <= 200 { t.to_string() } else { t.chars().take(200).collect() }
}

fn valid_status(s: &str) -> bool {
    STATUSES.contains(&s)
}


fn open_project() -> Sql {
    match crate::project::current() {
        Some(p) => Sql::Text(p),
        None => Sql::Null,
    }
}

fn projects_sql() -> String {
    let project_scope = uid_scope_for("p");
    let task_scope = uid_scope_for("t");
    format!(
        "SELECT p.id, p.name, p.created_at as createdAt, p.last_opened_at as lastOpenedAt, \
                (SELECT COUNT(*) FROM board_tasks t \
                  WHERE t.project_id = p.id AND {task_scope}) as taskCount \
           FROM board_projects p WHERE {project_scope} AND p.spv_project_id IS ?2 \
          ORDER BY COALESCE(p.last_opened_at, p.created_at) DESC, p.id"
    )
}

pub fn projects() -> Value {
    json!(rows(&projects_sql(), vec![Sql::Integer(read_uid()), open_project()]))
}

fn touch_project(conn: &rusqlite::Connection, id: &str, uid: i64, at: &str) -> rusqlite::Result<bool> {
    conn.execute(&format!("UPDATE board_projects SET last_opened_at = ?3 WHERE {UID_SCOPE} AND id = ?2"),
        rusqlite::params![uid, id, at]).map(|n| n > 0)
}

pub fn project_opened(id: &str) -> Value {
    let at = now_iso();
    let ok = core::db_write(|conn| touch_project(conn, id, read_uid(), &at)).unwrap_or(false);
    json!({"ok": ok, "lastOpenedAt": if ok { Some(at) } else { None }})
}

fn linked_board(conn: &rusqlite::Connection, id: &str, uid: i64) -> rusqlite::Result<Option<Value>> {
    conn.query_row(
        &format!("SELECT id, name, created_at, (SELECT COUNT(*) FROM board_tasks WHERE project_id = p.id), last_opened_at \
                  FROM board_projects p WHERE id = ?1 AND {}", uid_scope_for("p").replace("?1", "?2")),
        rusqlite::params![id, uid],
        |r| Ok(json!({ "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?,
            "createdAt": r.get::<_, String>(2)?, "taskCount": r.get::<_, i64>(3)?, "lastOpenedAt": r.get::<_, Option<String>>(4)? })),
    ).optional()
}

fn resolve_board(conn: &rusqlite::Connection, identity: &crate::project::BoardIdentity,
    project_id: Option<&str>, chosen: Option<&str>, uid: i64, writer: i64) -> rusqlite::Result<Value> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS board_project_links (
        repository_key TEXT PRIMARY KEY, board_id TEXT NOT NULL, spv_project_id TEXT)")?;
    let linked = tx.query_row("SELECT board_id FROM board_project_links WHERE repository_key = ?1",
        [&identity.key], |r| r.get::<_, String>(0)).optional()?;
    if chosen.is_none() {
        if let Some(board) = linked.as_deref().map(|id| linked_board(&tx, id, uid)).transpose()?.flatten() {
            tx.commit()?;
            return Ok(json!({ "ok": true, "project": board, "rootPath": identity.root }));
        }
    }
    let valid_project = project_id.filter(|id| identity.project_ids.iter().any(|p| p == id))
        .or_else(|| if identity.project_ids.len() == 1 { Some(identity.project_ids[0].as_str()) } else { None });
    let mut candidates = Vec::new();
    for id in &identity.project_ids {
        let mut stmt = tx.prepare(&format!("SELECT id FROM board_projects WHERE spv_project_id = ?1 AND {}",
            UID_SCOPE.replace("?1", "?2")))?;
        let ids = stmt.query_map(rusqlite::params![id, uid], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for id in ids {
            if let Some(board) = linked_board(&tx, &id, uid)? { candidates.push(board); }
        }
    }
    let board = if let Some(id) = chosen {
        let candidate = candidates.iter().find(|b| b["id"].as_str() == Some(id));
        let unfiled = tx.query_row(&format!("SELECT id FROM board_projects WHERE id = ?1 AND spv_project_id IS NULL AND {}",
            UID_SCOPE.replace("?1", "?2")), rusqlite::params![id, uid], |r| r.get::<_, String>(0)).optional()?;
        if candidate.is_none() && unfiled.is_none() {
            return Ok(json!({ "ok": false, "error": "That board belongs to another project. Choose a board from this project." }));
        }
        let other: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM board_project_links WHERE board_id = ?1 AND repository_key <> ?2)",
            rusqlite::params![id, identity.key], |r| r.get(0))?;
        if other { return Ok(json!({ "ok": false, "error": "That board is linked to a different repository." })); }
        linked_board(&tx, id, uid)?.ok_or(rusqlite::Error::QueryReturnedNoRows)?
    } else if candidates.len() == 1 {
        candidates.remove(0)
    } else if candidates.len() > 1 || (identity.project_ids.len() > 1 && valid_project.is_none()) {
        return Ok(json!({ "ok": false, "candidates": candidates, "rootPath": identity.root,
            "error": "Several saved project boards match this folder. Choose the board to use." }));
    } else {
        let id = uuid_v4();
        let folder = std::path::Path::new(&identity.root).file_name().and_then(|n| n.to_str()).unwrap_or("Project");
        let name = trim_title(&crate::entity_names::free_name(&board_names(&tx, valid_project, uid)?, folder, None, "Project"));
        let now = now_iso();
        tx.execute("INSERT INTO board_projects (id, user_id, name, created_at, spv_project_id) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![id, writer, name, now, valid_project])?;
        json!({ "id": id, "name": name, "createdAt": now, "taskCount": 0 })
    };
    tx.execute("INSERT INTO board_project_links (repository_key, board_id, spv_project_id) VALUES (?1, ?2, ?3)
        ON CONFLICT(repository_key) DO UPDATE SET board_id = excluded.board_id, spv_project_id = excluded.spv_project_id",
        rusqlite::params![identity.key, board["id"].as_str(), valid_project])?;
    tx.commit()?;
    Ok(json!({ "ok": true, "project": board, "rootPath": identity.root }))
}

pub fn project_resolve(opts: &Value) -> Value {
    let root = opts.get("rootPath").and_then(Value::as_str).unwrap_or("");
    let identity = match crate::project::board_identity(root) {
        Ok(identity) => identity,
        Err(error) => return json!({ "ok": false, "error": error }),
    };
    core::db_write(|conn| resolve_board(conn, &identity,
        opts.get("projectId").and_then(Value::as_str), opts.get("boardId").and_then(Value::as_str), read_uid(), write_uid()))
        .unwrap_or_else(|| json!({ "ok": false, "error": "Could not save the project board association." }))
}


fn board_names(conn: &rusqlite::Connection, spv: Option<&str>, uid: i64) -> rusqlite::Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare(&format!("SELECT id, name FROM board_projects WHERE {UID_SCOPE} AND spv_project_id IS ?2"))?;
    let rows = stmt.query_map(rusqlite::params![uid, spv], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default())))?;
    rows.collect()
}

fn create_named(conn: &rusqlite::Connection, name: &str, spv: Option<&str>, uid: i64, writer: i64, now: &str) -> rusqlite::Result<Value> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    if let Some((other, _)) = crate::entity_names::taken(&board_names(&tx, spv, uid)?, name, None) {
        crate::logline(&format!("[board] refused a new board: board:{other} in this project already has that name"));
        return Ok(json!({ "ok": false, "error": crate::entity_names::duplicate_message("Board", name) }));
    }
    let id = uuid_v4();
    tx.execute("INSERT INTO board_projects (id, user_id, name, created_at, spv_project_id) VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![id, writer, name, now, spv])?;
    tx.commit()?;
    Ok(json!({ "ok": true, "project": { "id": id, "name": name, "taskCount": 0 } }))
}

pub fn project_create(name: &str) -> Value {
    let name = trim_title(&crate::entity_names::clean(name));
    if name.is_empty() {
        return json!({ "ok": false, "error": "Give the project a name." });
    }
    let spv = crate::project::current();
    core::db_write(|conn| create_named(conn, &name, spv.as_deref(), read_uid(), write_uid(), &now_iso()))
        .unwrap_or_else(|| json!({ "ok": false, "error": "Could not save the project." }))
}

pub fn project_delete(id: &str) -> Value {
    let uid = read_uid();
    let tasks_sql = format!("DELETE FROM board_tasks WHERE {UID_SCOPE} AND project_id = ?2");
    let project_sql = format!("DELETE FROM board_projects WHERE {UID_SCOPE} AND id = ?2");
    let removed = core::db_write(|conn| {
        let tx = conn.unchecked_transaction()?;
        tx.execute(&tasks_sql, rusqlite::params![uid, id])?;
        let n = tx.execute(&project_sql, rusqlite::params![uid, id])?;
        tx.commit()?;
        Ok(n)
    });
    match removed {
        Some(n) if n > 0 => json!({ "ok": true }),
        _ => json!({ "ok": false, "error": "That project is no longer on the board." }),
    }
}


pub fn tasks(project_id: &str) -> Value {
    core::db_write(|conn| {
        let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
        source_schema(&tx)?;
        let result = task_rows(&tx, project_id, read_uid())?;
        tx.commit()?;
        Ok(json!(result))
    }).unwrap_or_else(|| {
        eprintln!("[board] Could not read tasks for project {project_id}");
        json!([])
    })
}

fn task_rows(conn: &rusqlite::Connection, project_id: &str, uid: i64) -> rusqlite::Result<Vec<Value>> {
    let mut stmt = conn.prepare(&format!("SELECT id,title,status,sort_order,created_at,updated_at,operator_status,operator_status_at,project_id
        FROM board_tasks WHERE {UID_SCOPE} AND project_id=?2 ORDER BY sort_order,created_at"))?;
    let result = stmt.query_map(rusqlite::params![uid,project_id], |r| Ok(json!({
        "id":r.get::<_,String>(0)?,"projectId":r.get::<_,String>(8)?,"title":r.get::<_,String>(1)?,"status":r.get::<_,String>(2)?,
        "sortOrder":r.get::<_,i64>(3)?,"createdAt":r.get::<_,Option<String>>(4)?,"updatedAt":r.get::<_,Option<String>>(5)?,
        "operatorStatus":r.get::<_,Option<String>>(6)?,"operatorStatusAt":r.get::<_,Option<String>>(7)?
    })))?.collect();
    result
}

fn next_order(project_id: &str, status: &str) -> i64 {
    one(
        &format!(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 as n FROM board_tasks \
              WHERE {UID_SCOPE} AND project_id = ?2 AND status = ?3"
        ),
        vec![Sql::Integer(read_uid()), text(project_id), text(status)],
    )
    .and_then(|v| v.get("n").and_then(|n| n.as_i64()))
    .unwrap_or(0)
}

pub fn task_create(project_id: &str, title: &str, status: Option<&str>) -> Value {
    let title = trim_title(title);
    if title.is_empty() {
        return json!({ "ok": false, "error": "Give the task a title." });
    }
    let owns = one(
        &format!("SELECT id FROM board_projects WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), text(project_id)],
    )
    .is_some();
    if !owns {
        return json!({ "ok": false, "error": "That project is no longer on the board." });
    }

    let status = status.filter(|s| valid_status(s)).unwrap_or("todo");
    let id = uuid_v4();
    let now = now_iso();
    let ok = exec(
        "INSERT INTO board_tasks (id, user_id, project_id, title, status, sort_order, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        vec![
            text(&id),
            Sql::Integer(write_uid()),
            text(project_id),
            text(&title),
            text(status),
            Sql::Integer(next_order(project_id, status)),
            text(&now),
        ],
    );
    if !ok {
        return json!({ "ok": false, "error": "Could not save the task." });
    }
    json!({ "ok": true, "task": { "id": id, "projectId": project_id, "title": title, "status": status } })
}

fn source_schema(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS board_task_sources (
        project_id TEXT NOT NULL, source_key TEXT NOT NULL, task_id TEXT NOT NULL,
        board_task_id TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL, desired_json TEXT NOT NULL,
        payload_json TEXT, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(project_id, source_key, task_id))")?;
    let source_columns: Vec<String> = conn.prepare("PRAGMA table_info(board_task_sources)")?
        .query_map([], |r| r.get(1))?.collect::<rusqlite::Result<_>>()?;
    if !source_columns.iter().any(|column| column == "payload_json") {
        conn.execute_batch("ALTER TABLE board_task_sources ADD COLUMN payload_json TEXT")?;
    }
    let columns: Vec<String> = conn.prepare("PRAGMA table_info(board_tasks)")?
        .query_map([], |r| r.get(1))?.collect::<rusqlite::Result<_>>()?;
    for (name, kind) in [("operator_status", "TEXT"), ("operator_status_at", "TEXT"), ("operator_title", "INTEGER NOT NULL DEFAULT 0")] {
        if !columns.iter().any(|column| column == name) {
            conn.execute_batch(&format!("ALTER TABLE board_tasks ADD COLUMN {name} {kind}"))?;
        }
    }
    Ok(())
}

fn source_card(conn: &rusqlite::Connection, project_id: &str, id: &str, uid: i64) -> rusqlite::Result<Option<Value>> {
    conn.query_row(&format!("SELECT id, title, status, operator_status, operator_status_at FROM board_tasks WHERE id = ?1 AND project_id = ?2 AND {}",
        UID_SCOPE.replace("?1", "?3")), rusqlite::params![id, project_id, uid],
        |r| Ok(json!({"id":r.get::<_, String>(0)?, "projectId":project_id,
            "title":r.get::<_, String>(1)?, "status":r.get::<_, String>(2)?,
            "operatorStatus":r.get::<_,Option<String>>(3)?,"operatorStatusAt":r.get::<_,Option<String>>(4)?}))).optional()
}

const SOURCE_FIELDS: [&str; 10] = ["goalId", "title", "description", "status", "ownerAgentLabel",
    "ownedFiles", "acceptanceCriteria", "dependsOn", "blockedReason", "completedAt"];

fn source_key_for(field: &str) -> &str {
    match field { "title" => "planTitle", "status" => "planStatus", _ => field }
}

fn source_stamp(value: &Value) -> Result<(i64, &str), String> {
    let timestamp = value["timestamp"].as_i64().filter(|n| (0..=9_007_199_254_740_991).contains(n));
    match (timestamp, value["eventId"].as_str()) {
        (Some(timestamp), Some(id)) => Ok((timestamp, id)),
        _ => Err("A source field needs a safe timestamp and event ID.".into()),
    }
}

fn compare_source_stamps(a: &Value, b: &Value) -> Result<std::cmp::Ordering, String> {
    let (at, aid) = source_stamp(a)?;
    let (bt, bid) = source_stamp(b)?;
    Ok(at.cmp(&bt).then_with(|| aid.encode_utf16().cmp(bid.encode_utf16())))
}

fn derive_source_card(source: &mut Value) -> Result<(), String> {
    let raw = source["planTitle"].as_str().ok_or("A versioned source needs planTitle.")?;
    let plan_status = source["planStatus"].as_str().ok_or("A versioned source needs planStatus.")?;
    let status = match plan_status {
        "open" | "assigned" => "todo", "planning" | "building" | "blocked" => "doing",
        "review" => "review", "done" => "done", "cancelled" => "cancelled",
        _ => return Err("Invalid plan status in board source.".into()),
    };
    let title = trim_title(&if plan_status == "blocked" { format!("{raw} — blocked") } else { raw.into() });
    if title.is_empty() { return Err("A versioned source needs a task title.".into()); }
    source["title"] = json!(title);
    source["status"] = json!(status);
    Ok(())
}

fn merge_source_notes(previous: &Value, incoming: &Value) -> Result<Value, String> {
    let mut notes = std::collections::BTreeMap::<String, Value>::new();
    for source in [previous, incoming] {
        let Some(list) = source.get("notes") else { continue };
        let list = list.as_array().ok_or("Source notes must be an array.")?;
        for note in list {
            let id = note["id"].as_str().filter(|id| !id.is_empty()).ok_or("A source note needs an immutable ID.")?;
            if note["timestamp"].as_i64().is_none() { return Err("A source note needs a timestamp.".into()); }
            if let Some(saved) = notes.get(id) {
                if saved != note { return Err(format!("Conflicting content for immutable board note {id}.")); }
            } else { notes.insert(id.into(), note.clone()); }
        }
    }
    let mut notes: Vec<_> = notes.into_values().collect();
    notes.sort_by(|a,b| a["timestamp"].as_i64().cmp(&b["timestamp"].as_i64()).then_with(||
        a["id"].as_str().unwrap().encode_utf16().cmp(b["id"].as_str().unwrap().encode_utf16())));
    if notes.len() > 20 { notes.drain(..notes.len()-20); }
    Ok(json!(notes))
}

fn merge_versioned_source(previous: Option<&Value>, fallback: Option<&Value>, incoming: &Value) -> Result<Value, String> {
    for field in SOURCE_FIELDS { source_stamp(&incoming["fieldVersions"][field])?; }
    let mut merged = previous.cloned().unwrap_or_else(|| incoming.clone());
    if let Some(previous) = previous {
        let legacy_stamp = json!({"timestamp":previous["updatedAt"],"eventId":""});
        if !merged["fieldVersions"].is_object() { merged["fieldVersions"] = json!({}); }
        for field in SOURCE_FIELDS {
            let key = source_key_for(field);
            if merged.get(key).is_none() && (field == "title" || field == "status") {
                merged[key] = fallback.and_then(|p| p.get(key)).or_else(|| fallback.and_then(|p| p.get(field)))
                    .unwrap_or(&previous[field]).clone();
                if field == "status" {
                    merged[key] = json!(match merged[key].as_str().unwrap_or("") {
                        "todo" => "open", "doing" => "building", other => other,
                    });
                }
            }
            let saved = previous["fieldVersions"].get(field).unwrap_or(&legacy_stamp);
            merged["fieldVersions"][field] = saved.clone();
            if compare_source_stamps(&incoming["fieldVersions"][field], saved)?.is_gt() {
                match incoming.get(key) {
                    Some(value) => { merged[key] = value.clone(); }
                    None => { merged.as_object_mut().unwrap().remove(key); }
                }
                merged["fieldVersions"][field] = incoming["fieldVersions"][field].clone();
            }
        }
        merged["updatedAt"] = json!(previous["updatedAt"].as_i64().unwrap_or(0).max(incoming["updatedAt"].as_i64().unwrap_or(0)));
    }
    merged["notes"] = merge_source_notes(previous.unwrap_or(&Value::Null), incoming)?;
    derive_source_card(&mut merged)?;
    Ok(merged)
}

fn sync_source(conn: &rusqlite::Connection, project_id: &str, source_key: &str, task_id: &str,
    desired: &Value, legacy: Option<&str>, uid: i64, writer: i64) -> rusqlite::Result<Value> {
    let title = trim_title(desired.get("title").and_then(Value::as_str).unwrap_or(""));
    let status = desired.get("status").and_then(Value::as_str).unwrap_or("");
    let revision = desired.get("updatedAt").and_then(Value::as_i64);
    if source_key.trim().is_empty() || task_id.trim().is_empty() || title.is_empty() || !valid_status(status) || revision.is_none() {
        return Ok(json!({"ok":false,"error":"A board sync needs a source, task, title, valid status and revision."}));
    }
    let mut revision = revision.unwrap();
    let versioned = desired.get("fieldVersions").is_some();
    let mut normalized = desired.clone();
    normalized["title"] = json!(title);
    let payload_json = normalized.to_string();
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    source_schema(&tx)?;
    if linked_board(&tx, project_id, uid)?.is_none() {
        return Ok(json!({"ok":false,"error":"That project is no longer on the board."}));
    }
    let previous = tx.query_row("SELECT board_task_id, revision, desired_json, deleted, payload_json FROM board_task_sources
        WHERE project_id = ?1 AND source_key = ?2 AND task_id = ?3", rusqlite::params![project_id, source_key, task_id],
        |r| Ok((r.get::<_,String>(0)?, r.get::<_,i64>(1)?, r.get::<_,String>(2)?, r.get::<_,bool>(3)?, r.get::<_,Option<String>>(4)?))).optional()?;
    let mut baseline = None;
    let mut prior_payload = None;
    let mut card = None;
    let id;
    if let Some((prior_id, prior_revision, raw, deleted, payload)) = &previous {
        id = prior_id.clone();
        if *deleted { tx.commit()?; return Ok(json!({"ok":true,"changed":false,"deleted":true})); }
        card = source_card(&tx, project_id, &id, uid)?;
        if card.is_none() {
            tx.execute("UPDATE board_task_sources SET deleted = 1 WHERE board_task_id = ?1", [&id])?;
            tx.commit()?;
            return Ok(json!({"ok":true,"changed":false,"deleted":true}));
        }
        baseline = Some(serde_json::from_str::<Value>(raw).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?);
        prior_payload = Some(serde_json::from_str::<Value>(payload.as_deref().unwrap_or(raw))
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?);
        if !versioned && (baseline.as_ref().unwrap().get("fieldVersions").is_some()
            || revision < *prior_revision || (revision == *prior_revision && prior_payload.as_ref() == Some(&normalized))) {
            tx.commit()?;
            return Ok(json!({"ok":true,"changed":false,"task":card}));
        }
    } else if let Some(legacy) = legacy {
        card = source_card(&tx, project_id, legacy, uid)?;
        if card.is_none() { return Ok(json!({"ok":false,"error":"The legacy card does not belong to this board."})); }
        let claimed: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM board_task_sources WHERE board_task_id = ?1)", [legacy], |r| r.get(0))?;
        if claimed { return Ok(json!({"ok":false,"error":"The legacy card already belongs to another source task."})); }
        id = legacy.to_string();
    } else { id = uuid_v4(); }

    let metadata_changed;
    if versioned {
        normalized = match merge_versioned_source(baseline.as_ref(), prior_payload.as_ref(), &normalized) {
            Ok(source) => source,
            Err(error) => return Ok(json!({"ok":false,"error":error})),
        };
        let mut previous_source = baseline.clone();
        if let Some(source) = &mut previous_source {
            if source.get("fieldVersions").is_some() {
                if let Err(error) = derive_source_card(source) { return Ok(json!({"ok":false,"error":error})); }
            }
        }
        metadata_changed = previous_source.as_ref() != Some(&normalized);
        if !metadata_changed {
            tx.commit()?;
            return Ok(json!({"ok":true,"changed":false,"task":card}));
        }
        revision = normalized["updatedAt"].as_i64().unwrap();
    } else { metadata_changed = prior_payload.as_ref() != Some(&normalized); }
    let title = normalized["title"].as_str().unwrap().to_string();
    let status = normalized["status"].as_str().unwrap().to_string();
    let now = now_iso();
    if let Some(existing) = &card {
        if let Some(previous) = &baseline {
            let title_override: bool = tx.query_row("SELECT operator_title FROM board_tasks WHERE id=?1", [&id], |r| r.get(0))?;
            if title_override || existing["title"] != previous["title"] {
                normalized["title"] = previous["title"].clone();
                tx.execute("UPDATE board_tasks SET operator_title=1 WHERE id=?1", [&id])?;
            } else if existing["title"] != normalized["title"] {
                tx.execute("UPDATE board_tasks SET title = ?1, updated_at = ?2 WHERE id = ?3", rusqlite::params![title, now, id])?;
            }
            if !existing["operatorStatus"].is_null() || existing["status"] != previous["status"] {
                normalized["status"] = previous["status"].clone();
                tx.execute("UPDATE board_tasks SET operator_status=status,
                    operator_status_at=COALESCE(operator_status_at,updated_at,?1) WHERE id=?2", rusqlite::params![now,id])?;
            } else if existing["status"].as_str() != Some(status.as_str()) {
                tx.execute("UPDATE board_tasks SET status = ?1, updated_at = ?2, sort_order =
                    (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM board_tasks WHERE project_id = ?3 AND status = ?1)
                    WHERE id = ?4", rusqlite::params![status, now, project_id, id])?;
            }
        } else {
            normalized["title"] = Value::Null;
            normalized["status"] = Value::Null;
            tx.execute("UPDATE board_tasks SET operator_title=1,operator_status=COALESCE(operator_status,status),
                operator_status_at=COALESCE(operator_status_at,updated_at,?1) WHERE id=?2", rusqlite::params![now,id])?;
        }
    } else {
        tx.execute("INSERT INTO board_tasks (id,user_id,project_id,title,status,sort_order,created_at,updated_at)
            VALUES (?1,?2,?3,?4,?5,(SELECT COALESCE(MAX(sort_order),-1)+1 FROM board_tasks WHERE project_id=?3 AND status=?5),?6,?6)",
            rusqlite::params![id, writer, project_id, title, status, now])?;
    }
    tx.execute("INSERT INTO board_task_sources (project_id,source_key,task_id,board_task_id,revision,desired_json,payload_json)
        VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(project_id,source_key,task_id)
        DO UPDATE SET revision=excluded.revision,desired_json=excluded.desired_json,payload_json=excluded.payload_json",
        rusqlite::params![project_id,source_key,task_id,id,revision,normalized.to_string(),payload_json])?;
    let result = source_card(&tx, project_id, &id, uid)?;
    let changed = metadata_changed || result != card;
    tx.commit()?;
    Ok(json!({"ok":true,"task":result,"changed":changed}))
}

pub fn task_sync(project_id: &str, source_key: &str, task_id: &str, desired: &Value, legacy: Option<&str>) -> Value {
    core::db_write(|conn| sync_source(conn, project_id, source_key, task_id, desired, legacy, read_uid(), write_uid()))
        .unwrap_or_else(|| json!({"ok":false,"error":"Could not persist the board task update."}))
}

fn remove_source(conn: &rusqlite::Connection, project_id: &str, source_key: &str, task_id: &str, uid: i64) -> rusqlite::Result<Value> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    source_schema(&tx)?;
    if linked_board(&tx, project_id, uid)?.is_none() { return Ok(json!({"ok":false,"error":"That project is no longer on the board."})); }
    let source = tx.query_row("SELECT board_task_id, desired_json, deleted FROM board_task_sources
        WHERE project_id=?1 AND source_key=?2 AND task_id=?3", rusqlite::params![project_id,source_key,task_id],
        |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,bool>(2)?))).optional()?;
    let mut changed = false;
    if let Some((id, raw, deleted)) = source {
        if !deleted {
            let previous: Value = serde_json::from_str(&raw).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
            if let Some(card) = source_card(&tx, project_id, &id, uid)? {
                let title_override: bool = tx.query_row("SELECT operator_title FROM board_tasks WHERE id=?1", [&id], |r| r.get(0))?;
                if !title_override && card["operatorStatus"].is_null() && card["title"] == previous["title"] && card["status"] == previous["status"] {
                    changed = tx.execute("DELETE FROM board_tasks WHERE id=?1", [&id])? > 0;
                }
            }
            tx.execute("UPDATE board_task_sources SET deleted=1 WHERE board_task_id=?1", [&id])?;
        }
    }
    tx.commit()?;
    Ok(json!({"ok":true,"changed":changed}))
}

pub fn task_remove_source(project_id: &str, source_key: &str, task_id: &str, _legacy: Option<&str>) -> Value {
    core::db_write(|conn| remove_source(conn, project_id, source_key, task_id, read_uid()))
        .unwrap_or_else(|| json!({"ok":false,"error":"Could not persist the board task removal."}))
}

pub fn task_move(id: &str, status: &str) -> Value {
    if !valid_status(status) {
        return json!({ "ok": false, "error": "That is not one of the board's columns." });
    }
    core::db_write(|conn| manual_edit(conn, id, Some(status), None, read_uid()))
        .unwrap_or_else(|| json!({"ok":false,"error":"Could not save the board placement."}))
}

pub fn task_rename(id: &str, title: &str) -> Value {
    let title = trim_title(title);
    if title.is_empty() {
        return json!({ "ok": false, "error": "Give the task a title." });
    }
    core::db_write(|conn| manual_edit(conn, id, None, Some(&title), read_uid()))
        .unwrap_or_else(|| json!({"ok":false,"error":"Could not save the task title."}))
}

fn manual_edit(conn: &rusqlite::Connection, id: &str, status: Option<&str>, title: Option<&str>, uid: i64) -> rusqlite::Result<Value> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    source_schema(&tx)?;
    let project_id: Option<String> = tx.query_row(&format!("SELECT project_id FROM board_tasks WHERE {UID_SCOPE} AND id=?2"),
        rusqlite::params![uid,id], |r| r.get(0)).optional()?;
    let Some(project_id) = project_id else { return Ok(json!({"ok":false,"error":"That task is no longer on the board."})); };
    let now = now_iso();
    let result;
    if let Some(status) = status {
        tx.execute("UPDATE board_tasks SET status=?1,operator_status=?1,operator_status_at=?2,updated_at=?2,
            sort_order=(SELECT COALESCE(MAX(sort_order),-1)+1 FROM board_tasks WHERE project_id=?3 AND status=?1) WHERE id=?4",
            rusqlite::params![status,now,project_id,id])?;
        result = json!({"ok":true,"status":status,"operatorStatus":status,"operatorStatusAt":now});
    } else if let Some(title) = title {
        tx.execute("UPDATE board_tasks SET title=?1,operator_title=1,updated_at=?2 WHERE id=?3", rusqlite::params![title,now,id])?;
        result = json!({"ok":true,"title":title});
    } else { return Ok(json!({"ok":false,"error":"Choose a board field to edit."})); }
    tx.commit()?;
    Ok(result)
}

pub fn task_delete(id: &str) -> Value {
    if !exec(
        &format!("DELETE FROM board_tasks WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), text(id)],
    ) {
        return json!({ "ok": false, "error": "That task is no longer on the board." });
    }
    json!({ "ok": true })
}

pub fn summary() -> Value {
    if crate::project::current().is_none() {
        return json!({ "projects": 0, "open": 0, "inFlight": 0 });
    }
    let task_scope = uid_scope_for("t");
    let counts = one(
        &format!(
            "SELECT (SELECT COUNT(*) FROM board_projects WHERE {UID_SCOPE} AND spv_project_id IS ?2) as projects, \
                    (SELECT COUNT(*) FROM board_tasks t JOIN board_projects p ON p.id = t.project_id \
                      WHERE {task_scope} AND p.spv_project_id IS ?2 \
                      AND t.status IN ('todo','doing','review')) as open, \
                    (SELECT COUNT(*) FROM board_tasks t JOIN board_projects p ON p.id = t.project_id \
                      WHERE {task_scope} AND p.spv_project_id IS ?2 \
                      AND t.status IN ('doing','review')) as inFlight"
        ),
        vec![Sql::Integer(read_uid()), open_project()],
    );
    counts.unwrap_or_else(|| json!({ "projects": 0, "open": 0, "inFlight": 0 }))
}


#[cfg(test)]
mod tests {
    use super::*;

    fn seeded() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE board_projects (id TEXT PRIMARY KEY, user_id INTEGER, name TEXT, \
             created_at TEXT, spv_project_id TEXT); \
             CREATE TABLE board_tasks (id TEXT PRIMARY KEY, user_id INTEGER, project_id TEXT, \
             title TEXT, status TEXT); \
             INSERT INTO board_projects VALUES ('a', 0, 'A', '2026-09-01', 'proj_1'); \
             INSERT INTO board_projects VALUES ('b', 0, 'B', '2026-09-02', 'proj_2'); \
             INSERT INTO board_projects VALUES ('c', 0, 'C', '2026-09-03', NULL); \
             INSERT INTO board_tasks VALUES ('t1', 0, 'a', 'one', 'todo'); \
             INSERT INTO board_tasks VALUES ('t2', 0, 'b', 'two', 'doing');",
        )
        .unwrap();
        conn.execute_batch("ALTER TABLE board_projects ADD COLUMN last_opened_at TEXT").unwrap();
        conn
    }

    #[test]
    fn opening_an_older_board_moves_it_first_and_preserves_creation() {
        let conn = seeded();
        conn.execute("UPDATE board_projects SET spv_project_id = NULL", []).unwrap();
        assert!(touch_project(&conn, "a", -1, "2026-09-18T00:00:00Z").unwrap());
        assert_eq!(names(&conn, None), vec!["A", "C", "B"]);
        assert!(!touch_project(&conn, "missing", -1, "2026-09-18").unwrap());
        conn.execute("UPDATE board_projects SET user_id = 123 WHERE id = 'b'", []).unwrap();
        assert!(!touch_project(&conn, "b", 999, "2026-09-18").unwrap());
        let created: String = conn.query_row("SELECT created_at FROM board_projects WHERE id = 'a'", [], |r| r.get(0)).unwrap();
        assert_eq!(created, "2026-09-01");
    }

    fn names(conn: &rusqlite::Connection, project: Option<&str>) -> Vec<String> {
        let mut stmt = conn.prepare(&projects_sql()).unwrap();
        let p: Sql = match project {
            Some(s) => Sql::Text(s.to_string()),
            None => Sql::Null,
        };
        stmt.query_map(rusqlite::params![-1i64, p], |r| r.get::<_, String>(1))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    }

    #[test]
    fn a_board_is_listed_only_under_its_project() {
        let conn = seeded();
        assert_eq!(names(&conn, Some("proj_1")), vec!["A"]);
        assert_eq!(names(&conn, Some("proj_2")), vec!["B"]);
        assert_eq!(names(&conn, Some("proj_9")), Vec::<String>::new());
        assert_eq!(names(&conn, None), vec!["C"]);
    }

    fn identity(key: &str, ids: &[&str]) -> crate::project::BoardIdentity {
        crate::project::BoardIdentity { key: key.into(), root: format!("C:/projects/{key}/same-name"),
            project_ids: ids.iter().map(|s| s.to_string()).collect() }
    }

    fn sync_db() -> rusqlite::Connection {
        let conn = seeded();
        conn.execute_batch("ALTER TABLE board_tasks ADD COLUMN sort_order INTEGER DEFAULT 0;
            ALTER TABLE board_tasks ADD COLUMN created_at TEXT; ALTER TABLE board_tasks ADD COLUMN updated_at TEXT;").unwrap();
        conn
    }

    #[test]
    fn source_sync_is_idempotent_and_preserves_manual_fields_and_tombstones() {
        let conn = sync_db();
        let desired = json!({"title":"Build it","status":"doing","updatedAt":100,"notes":["first"],"dependsOn":["setup"]});
        let first = sync_source(&conn,"a","swarm-one","task-one",&desired,None,-1,0).unwrap();
        let id = first["task"]["id"].as_str().unwrap();
        assert_eq!(sync_source(&conn,"a","swarm-one","task-one",&desired,None,-1,0).unwrap()["changed"], false);
        conn.execute("UPDATE board_tasks SET title='My title',status='review' WHERE id=?1", [id]).unwrap();
        let next = json!({"title":"Build more","status":"done","updatedAt":200,"notes":["second"],"dependsOn":[]});
        let result = sync_source(&conn,"a","swarm-one","task-one",&next,None,-1,0).unwrap();
        assert_eq!(result["task"]["title"], "My title");
        assert_eq!(result["task"]["status"], "review");
        assert_eq!(sync_source(&conn,"a","swarm-one","task-one",&desired,None,-1,0).unwrap()["changed"], false);
        conn.execute("DELETE FROM board_tasks WHERE id=?1", [id]).unwrap();
        assert_eq!(sync_source(&conn,"a","swarm-one","task-one",&next,None,-1,0).unwrap()["deleted"], true);
        assert_eq!(sync_source(&conn,"a","swarm-one","task-one",&desired,None,-1,0).unwrap()["deleted"], true);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM board_tasks WHERE id=?1", [id], |r| r.get::<_,i64>(0)).unwrap(),0);
    }

    #[test]
    fn stamped_source_orders_equal_ticks_and_independent_delayed_fields() {
        for reversed in [false,true] {
            let conn = sync_db();
            let base = stamped_source("First","open",100,"created");
            sync_source(&conn,"a","swarm","one",&base,None,-1,0).unwrap();
            let mut progress = base.clone();
            progress["planStatus"] = json!("building"); progress["status"] = json!("doing");
            progress["fieldVersions"]["status"] = json!({"timestamp":300,"eventId":"progress"});
            progress["updatedAt"] = json!(300);
            let mut assignment = base.clone();
            assignment["ownerAgentLabel"] = json!("Builder 1");
            assignment["fieldVersions"]["ownerAgentLabel"] = json!({"timestamp":200,"eventId":"assignment"});
            assignment["updatedAt"] = json!(200);
            let events = if reversed { [&assignment,&progress] } else { [&progress,&assignment] };
            for event in events { assert_eq!(sync_source(&conn,"a","swarm","one",event,None,-1,0).unwrap()["changed"],true); }
            let stored = stored_source(&conn,"one");
            assert_eq!(stored["planStatus"],"building");
            assert_eq!(stored["ownerAgentLabel"],"Builder 1");
            assert_eq!(stored["updatedAt"],300);
            assert_eq!(sync_source(&conn,"a","swarm","one",&base,None,-1,0).unwrap()["changed"],false);
        }
        for reversed in [false,true] {
            let conn = sync_db();
            let older = stamped_source("First","open",100,"a");
            let newer = stamped_source("Second","review",100,"z");
            let events = if reversed { [&newer,&older] } else { [&older,&newer] };
            for event in events { sync_source(&conn,"a","swarm","one",event,None,-1,0).unwrap(); }
            assert_eq!(stored_source(&conn,"one")["planTitle"],"Second");
            assert_eq!(stored_source(&conn,"one")["planStatus"],"review");
            assert_eq!(sync_source(&conn,"a","swarm","one",&older,None,-1,0).unwrap()["changed"],false);
        }
    }

    fn stamped_source(title: &str, status: &str, timestamp: i64, event: &str) -> Value {
        let mut source = json!({"planTitle":title,"planStatus":status,"updatedAt":timestamp,"goalId":"g",
            "ownedFiles":[],"acceptanceCriteria":[],"dependsOn":[],"notes":[],"fieldVersions":{}});
        for field in SOURCE_FIELDS { source["fieldVersions"][field] = json!({"timestamp":timestamp,"eventId":event}); }
        derive_source_card(&mut source).unwrap();
        source
    }

    fn stored_source(conn: &rusqlite::Connection, task: &str) -> Value {
        let raw: String = conn.query_row("SELECT desired_json FROM board_task_sources WHERE task_id=?1",[task],|r|r.get(0)).unwrap();
        serde_json::from_str(&raw).unwrap()
    }

    #[test]
    fn stamped_clears_notes_and_blocked_title_are_derived_after_merge() {
        let conn = sync_db();
        let mut first = stamped_source("First","blocked",100,"a");
        first["description"] = json!("Old description"); first["blockedReason"] = json!("Waiting");
        first["notes"] = json!([{"id":"one","timestamp":10,"text":"First note"}]);
        sync_source(&conn,"a","swarm","one",&first,None,-1,0).unwrap();
        let mut incoming = first.clone();
        incoming["planTitle"] = json!("Renamed");
        incoming["fieldVersions"]["title"] = json!({"timestamp":200,"eventId":"rename"});
        incoming["fieldVersions"]["description"] = json!({"timestamp":200,"eventId":"clear"});
        incoming.as_object_mut().unwrap().remove("description");
        incoming["updatedAt"] = json!(200);
        incoming["notes"] = json!([{"id":"two","timestamp":20,"text":"Second note"}]);
        let result = sync_source(&conn,"a","swarm","one",&incoming,None,-1,0).unwrap();
        assert_eq!(result["task"]["title"],"Renamed — blocked");
        assert_eq!(result["task"]["status"],"doing");
        let stored = stored_source(&conn,"one");
        assert!(stored.get("description").is_none());
        assert_eq!(stored["notes"].as_array().unwrap().len(),2);
        let mut late = first.clone();
        late["notes"] = json!([{"id":"late","timestamp":5,"text":"Late arrival"}]);
        sync_source(&conn,"a","swarm","one",&late,None,-1,0).unwrap();
        assert_eq!(stored_source(&conn,"one")["notes"][0]["id"],"late");
        assert_eq!(stored_source(&conn,"one")["planTitle"],"Renamed");
        let mut many = incoming.clone();
        many["notes"] = json!((30..55).map(|n|json!({"id":format!("n{n}"),"timestamp":n,"text":"note"})).collect::<Vec<_>>());
        sync_source(&conn,"a","swarm","one",&many,None,-1,0).unwrap();
        assert_eq!(stored_source(&conn,"one")["notes"].as_array().unwrap().len(),20);
        assert_eq!(sync_source(&conn,"a","swarm","one",&late,None,-1,0).unwrap()["changed"],false);
    }

    #[test]
    fn stamped_provenance_survives_manual_baselines_restart_and_legacy_replay() {
        let conn = sync_db();
        let older = stamped_source("First","open",100,"a");
        let newer = stamped_source("Second","review",100,"z");
        let first = sync_source(&conn,"a","swarm","one",&older,None,-1,0).unwrap();
        let id = first["task"]["id"].as_str().unwrap();
        manual_edit(&conn,id,Some("doing"),None,-1).unwrap();
        manual_edit(&conn,id,None,Some("Operator"),-1).unwrap();
        sync_source(&conn,"a","swarm","one",&newer,None,-1,0).unwrap();
        let baseline = stored_source(&conn,"one");
        assert_eq!(baseline["title"],"First"); assert_eq!(baseline["status"],"todo");
        assert_eq!(baseline["planTitle"],"Second"); assert_eq!(baseline["planStatus"],"review");
        let file = std::env::temp_dir().join(format!("spale-board-stamps-{}.sqlite",uuid_v4()));
        conn.execute("VACUUM INTO ?1",[file.to_str().unwrap()]).unwrap(); drop(conn);
        let conn = rusqlite::Connection::open(&file).unwrap();
        assert_eq!(sync_source(&conn,"a","swarm","one",&older,None,-1,0).unwrap()["changed"],false);
        let legacy = json!({"title":"Legacy","status":"done","updatedAt":999});
        assert_eq!(sync_source(&conn,"a","swarm","one",&legacy,None,-1,0).unwrap()["changed"],false);
        let card = source_card(&conn,"a",id,-1).unwrap().unwrap();
        assert_eq!(card["title"],"Operator"); assert_eq!(card["status"],"doing");
        assert_eq!(remove_source(&conn,"a","swarm","one",-1).unwrap()["changed"],false);
        assert_eq!(sync_source(&conn,"a","swarm","one",&newer,None,-1,0).unwrap()["deleted"],true);
        drop(conn); std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn concurrent_stamped_snapshots_merge_without_losing_disjoint_updates() {
        let conn = sync_db();
        let base = stamped_source("Base","open",100,"created");
        sync_source(&conn,"a","swarm","one",&base,None,-1,0).unwrap();
        let file = std::env::temp_dir().join(format!("spale-board-field-callers-{}.sqlite",uuid_v4()));
        conn.execute("VACUUM INTO ?1",[file.to_str().unwrap()]).unwrap(); drop(conn);
        let workers: Vec<_> = (0..4).map(|n| {
            let file = file.clone(); let mut input = base.clone();
            let (field,key,value) = match n {
                0 => ("title","planTitle",json!("New title")),
                1 => ("status","planStatus",json!("review")),
                2 => ("ownerAgentLabel","ownerAgentLabel",json!("Builder 1")),
                _ => ("description","description",json!("Added context")),
            };
            input[key] = value;
            input["fieldVersions"][field] = json!({"timestamp":200,"eventId":format!("event-{n}")});
            input["updatedAt"] = json!(200);
            input["notes"] = json!([{"id":format!("note-{n}"),"timestamp":n,"text":"Independent note"}]);
            std::thread::spawn(move || {
                let conn = rusqlite::Connection::open(file).unwrap();
                conn.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
                assert_eq!(sync_source(&conn,"a","swarm","one",&input,None,-1,0).unwrap()["ok"],true);
            })
        }).collect();
        for worker in workers { worker.join().unwrap(); }
        let conn = rusqlite::Connection::open(&file).unwrap();
        let source = stored_source(&conn,"one");
        assert_eq!(source["planTitle"],"New title"); assert_eq!(source["planStatus"],"review");
        assert_eq!(source["ownerAgentLabel"],"Builder 1"); assert_eq!(source["description"],"Added context");
        assert_eq!(source["notes"].as_array().unwrap().len(),4);
        let mut conflict = base.clone();
        conflict["notes"] = json!([{"id":"note-0","timestamp":0,"text":"Changed immutable text"}]);
        assert_eq!(sync_source(&conn,"a","swarm","one",&conflict,None,-1,0).unwrap()["ok"],false);
        assert_eq!(stored_source(&conn,"one"),source);
        drop(conn); std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn legacy_sources_keep_their_floor_when_field_provenance_is_introduced() {
        let conn = sync_db();
        let legacy = json!({"title":"Saved","status":"review","updatedAt":300,"notes":[]});
        sync_source(&conn,"a","swarm","one",&legacy,None,-1,0).unwrap();
        let mut incoming = stamped_source("Old","open",100,"old");
        incoming["ownerAgentLabel"] = json!("New owner");
        incoming["fieldVersions"]["ownerAgentLabel"] = json!({"timestamp":400,"eventId":"new-owner"});
        incoming["updatedAt"] = json!(400);
        let result = sync_source(&conn,"a","swarm","one",&incoming,None,-1,0).unwrap();
        assert_eq!(result["task"]["title"],"Saved"); assert_eq!(result["task"]["status"],"review");
        assert_eq!(stored_source(&conn,"one")["ownerAgentLabel"],"New owner");
        let mut invalid = incoming.clone(); invalid["fieldVersions"]["title"]["timestamp"] = json!("bad");
        assert_eq!(sync_source(&conn,"a","swarm","one",&invalid,None,-1,0).unwrap()["ok"],false);
    }

    #[test]
    fn equal_revision_compares_normalized_payload_and_accepts_note_changes() {
        let conn = sync_db();
        let first = json!({"title":"First","status":"todo","updatedAt":100,"notes":[]});
        let second = json!({"title":"Second","status":"review","updatedAt":100,"notes":[]});
        let initial = sync_source(&conn,"a","swarm","one",&first,None,-1,0).unwrap();
        let changed = sync_source(&conn,"a","swarm","one",&second,None,-1,0).unwrap();
        assert_eq!(changed["changed"],true);
        assert_eq!(changed["task"]["id"],initial["task"]["id"]);
        assert_eq!(changed["task"]["title"],"Second");
        assert_eq!(changed["task"]["status"],"review");
        let replay: Value = serde_json::from_str(r#"{"updatedAt":100,"status":"review","notes":[],"title":" Second "}"#).unwrap();
        assert_eq!(sync_source(&conn,"a","swarm","one",&replay,None,-1,0).unwrap()["changed"],false);
        let stale = json!({"title":"Old","status":"todo","updatedAt":99,"notes":[]});
        assert_eq!(sync_source(&conn,"a","swarm","one",&stale,None,-1,0).unwrap()["changed"],false);
        let mut with_note = second.clone();
        with_note["notes"] = json!([{"id":"late-note","text":"New context","timestamp":50}]);
        assert_eq!(sync_source(&conn,"a","swarm","one",&with_note,None,-1,0).unwrap()["changed"],true);
        assert_eq!(sync_source(&conn,"a","swarm","one",&with_note,None,-1,0).unwrap()["changed"],false);
        let raw: String = conn.query_row("SELECT desired_json FROM board_task_sources WHERE board_task_id=?1",
            [initial["task"]["id"].as_str().unwrap()], |r| r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&raw).unwrap()["notes"],with_note["notes"]);
    }

    #[test]
    fn equal_revision_replay_survives_manual_baselines_and_database_reopen() {
        let conn = sync_db();
        let first = json!({"title":"First","status":"todo","updatedAt":100});
        let second = json!({"title":"Second","status":"review","updatedAt":100});
        let initial = sync_source(&conn,"a","swarm","one",&first,None,-1,0).unwrap();
        let id = initial["task"]["id"].as_str().unwrap();
        manual_edit(&conn,id,Some("doing"),None,-1).unwrap();
        manual_edit(&conn,id,None,Some("Operator title"),-1).unwrap();
        let updated = sync_source(&conn,"a","swarm","one",&second,None,-1,0).unwrap();
        assert_eq!(updated["changed"],true);
        assert_eq!(updated["task"]["title"],"Operator title");
        assert_eq!(updated["task"]["status"],"doing");
        let (raw, payload): (String,String) = conn.query_row("SELECT desired_json,payload_json FROM board_task_sources WHERE board_task_id=?1",
            [id], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&raw).unwrap()["title"],"First");
        assert_eq!(serde_json::from_str::<Value>(&payload).unwrap(),second);
        let file = std::env::temp_dir().join(format!("spale-board-replay-{}.sqlite",uuid_v4()));
        conn.execute("VACUUM INTO ?1",[file.to_str().unwrap()]).unwrap();
        drop(conn);
        let conn = rusqlite::Connection::open(&file).unwrap();
        assert_eq!(sync_source(&conn,"a","swarm","one",&second,None,-1,0).unwrap()["changed"],false);
        assert_eq!(source_card(&conn,"a",id,-1).unwrap().unwrap()["operatorStatus"],"doing");
        drop(conn);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn equal_revision_migrates_old_source_rows_and_serializes_duplicate_callers() {
        let conn = sync_db();
        conn.execute_batch("CREATE TABLE board_task_sources (
            project_id TEXT NOT NULL,source_key TEXT NOT NULL,task_id TEXT NOT NULL,
            board_task_id TEXT NOT NULL UNIQUE,revision INTEGER NOT NULL,desired_json TEXT NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(project_id,source_key,task_id));").unwrap();
        let first = json!({"title":"First","status":"todo","updatedAt":100});
        conn.execute("UPDATE board_tasks SET title='First',status='todo' WHERE id='t1'",[]).unwrap();
        conn.execute("INSERT INTO board_task_sources VALUES('a','swarm','one','t1',100,?1,0)",[first.to_string()]).unwrap();
        assert_eq!(sync_source(&conn,"a","swarm","one",&first,None,-1,0).unwrap()["changed"],false);
        let file = std::env::temp_dir().join(format!("spale-board-equal-callers-{}.sqlite",uuid_v4()));
        conn.execute("VACUUM INTO ?1",[file.to_str().unwrap()]).unwrap();
        drop(conn);
        let workers: Vec<_> = (0..4).map(|_| {
            let file = file.clone();
            std::thread::spawn(move || {
                let conn = rusqlite::Connection::open(file).unwrap();
                conn.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
                sync_source(&conn,"a","swarm","one",&json!({"title":"Second","status":"review","updatedAt":100}),None,-1,0).unwrap()
            })
        }).collect();
        let results: Vec<_> = workers.into_iter().map(|worker| worker.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|result| result["changed"] == true).count(),1);
        assert!(results.iter().all(|result| result["task"]["id"] == "t1" && result["task"]["title"] == "Second"));
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn operator_placement_survives_plan_catch_up_and_advancement() {
        let conn = sync_db();
        let desired = |title: &str, status: &str, revision| json!({"title":title,"status":status,"updatedAt":revision});
        let first = sync_source(&conn,"a","swarm","one",&desired("First","todo",1),None,-1,0).unwrap();
        let id = first["task"]["id"].as_str().unwrap();
        manual_edit(&conn,id,Some("doing"),None,-1).unwrap();
        let file = std::env::temp_dir().join(format!("spale-board-placement-{}.sqlite", uuid_v4()));
        conn.execute("VACUUM INTO ?1", [file.to_str().unwrap()]).unwrap();
        drop(conn);
        let conn = rusqlite::Connection::open(&file).unwrap();
        sync_source(&conn,"a","swarm","one",&desired("Second","doing",2),None,-1,0).unwrap();
        let last = sync_source(&conn,"a","swarm","one",&desired("Third","review",3),None,-1,0).unwrap();
        assert_eq!(last["task"]["status"],"doing");
        assert_eq!(last["task"]["title"],"Third");
        assert_eq!(last["task"]["operatorStatus"],"doing");
        let (revision, raw): (i64,String) = conn.query_row("SELECT revision,desired_json FROM board_task_sources WHERE board_task_id=?1",[id],|r| Ok((r.get(0)?,r.get(1)?))).unwrap();
        let baseline: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(revision,3);
        assert_eq!(baseline["status"],"todo");
        assert_eq!(baseline["title"],"Third");
        let rows = task_rows(&conn,"a",-1).unwrap();
        let card = rows.iter().find(|row| row["id"] == id).unwrap();
        assert_eq!(card["operatorStatus"],"doing");
        assert!(card["operatorStatusAt"].as_str().is_some_and(|at| !at.is_empty()));
        assert_eq!(sync_source(&conn,"a","swarm","one",&desired("Stale","done",2),None,-1,0).unwrap()["changed"],false);
        drop(conn);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn detected_manual_fields_keep_last_written_baseline_and_intent() {
        let conn = sync_db();
        let desired = |title: &str, status: &str, revision| json!({"title":title,"status":status,"updatedAt":revision});
        let first = sync_source(&conn,"a","swarm","one",&desired("Automatic","todo",1),None,-1,0).unwrap();
        let id = first["task"]["id"].as_str().unwrap();
        conn.execute("UPDATE board_tasks SET title='Operator',status='doing' WHERE id=?1",[id]).unwrap();
        sync_source(&conn,"a","swarm","one",&desired("Operator","doing",2),None,-1,0).unwrap();
        let next = sync_source(&conn,"a","swarm","one",&desired("Later","review",3),None,-1,0).unwrap();
        assert_eq!(next["task"]["title"],"Operator");
        assert_eq!(next["task"]["status"],"doing");
        conn.execute("UPDATE board_tasks SET title='Automatic',status='todo' WHERE id=?1",[id]).unwrap();
        let later = sync_source(&conn,"a","swarm","one",&desired("Latest","done",4),None,-1,0).unwrap();
        assert_eq!(later["task"]["title"],"Automatic");
        assert_eq!(later["task"]["status"],"todo");
        assert_eq!(remove_source(&conn,"a","swarm","one",-1).unwrap()["changed"],false);
    }

    #[test]
    fn same_lane_operator_choice_and_legacy_adoption_remain_manual() {
        let conn = sync_db();
        let desired = json!({"title":"Automatic","status":"todo","updatedAt":1});
        let first = sync_source(&conn,"a","swarm","one",&desired,None,-1,0).unwrap();
        let id = first["task"]["id"].as_str().unwrap();
        manual_edit(&conn,id,Some("todo"),None,-1).unwrap();
        assert_eq!(remove_source(&conn,"a","swarm","one",-1).unwrap()["changed"],false);
        let adopted = sync_source(&conn,"a","swarm","legacy",&desired,Some("t1"),-1,0).unwrap();
        manual_edit(&conn,"t1",None,Some("Mine"),-1).unwrap();
        let next = json!({"title":"Mine","status":adopted["task"]["status"],"updatedAt":2});
        sync_source(&conn,"a","swarm","legacy",&next,None,-1,0).unwrap();
        let later = json!({"title":"Replacement","status":"done","updatedAt":3});
        let result = sync_source(&conn,"a","swarm","legacy",&later,None,-1,0).unwrap();
        assert_eq!(result["task"]["title"],"Mine");
        assert_eq!(result["task"]["status"],adopted["task"]["status"]);
        conn.execute("UPDATE board_tasks SET user_id=33 WHERE id='t2'",[]).unwrap();
        assert_eq!(manual_edit(&conn,"t2",Some("done"),None,77).unwrap()["ok"],false);
    }

    #[test]
    fn source_identity_does_not_adopt_titles_or_cross_board_legacy_cards() {
        let conn = sync_db();
        let desired = json!({"title":"one","status":"todo","updatedAt":100});
        let one = sync_source(&conn,"a","swarm-one","same",&desired,None,-1,0).unwrap();
        let two = sync_source(&conn,"a","swarm-two","same",&desired,None,-1,0).unwrap();
        assert_ne!(one["task"]["id"], "t1");
        assert_ne!(one["task"]["id"], two["task"]["id"]);
        assert_eq!(sync_source(&conn,"a","swarm-one","foreign",&desired,Some("t2"),-1,0).unwrap()["ok"],false);
        assert_eq!(sync_source(&conn,"a","swarm-one","adopt",&desired,Some("t1"),-1,0).unwrap()["task"]["id"],"t1");
        assert_eq!(sync_source(&conn,"a","swarm-two","adopt",&desired,Some("t1"),-1,0).unwrap()["ok"],false);
    }

    #[test]
    fn source_removal_only_deletes_unedited_owned_cards() {
        let conn = sync_db();
        let desired = json!({"title":"Automatic","status":"todo","updatedAt":100});
        let a = sync_source(&conn,"a","swarm","one",&desired,None,-1,0).unwrap();
        let b = sync_source(&conn,"a","swarm","two",&desired,None,-1,0).unwrap();
        let b_id = b["task"]["id"].as_str().unwrap();
        conn.execute("UPDATE board_tasks SET title='My note' WHERE id=?1", [b_id]).unwrap();
        assert_eq!(remove_source(&conn,"a","swarm","one",-1).unwrap()["changed"],true);
        assert_eq!(remove_source(&conn,"a","swarm","one",-1).unwrap()["changed"],false);
        assert_eq!(remove_source(&conn,"a","swarm","two",-1).unwrap()["changed"],false);
        assert!(source_card(&conn,"a",a["task"]["id"].as_str().unwrap(),-1).unwrap().is_none());
        assert_eq!(source_card(&conn,"a",b_id,-1).unwrap().unwrap()["title"],"My note");
        assert!(source_card(&conn,"a","t1",-1).unwrap().is_some());
    }

    #[test]
    fn project_board_reuses_legacy_board_and_never_claims_unfiled_rows() {
        let conn = seeded();
        let project = identity("repo-one", &["proj_1"]);
        let a = resolve_board(&conn, &project, Some("proj_2"), None, -1, 0).unwrap();
        let b = resolve_board(&conn, &project, None, None, -1, 0).unwrap();
        assert_eq!(a["project"]["id"], "a");
        assert_eq!(a, b);
        assert_eq!(names(&conn, None), vec!["C"]);
    }

    #[test]
    fn same_named_repositories_stay_isolated_and_explicit_choice_is_checked() {
        let conn = seeded();
        let a = identity("first", &[]);
        let b = identity("second", &[]);
        let one = resolve_board(&conn, &a, None, None, -1, 0).unwrap();
        let two = resolve_board(&conn, &b, None, None, -1, 0).unwrap();
        assert_eq!(one["project"]["name"], "same-name");
        assert_eq!(two["project"]["name"], "same-name 2");
        assert_ne!(one["project"]["id"], two["project"]["id"]);
        assert_eq!(resolve_board(&conn, &b, None, one["project"]["id"].as_str(), -1, 0).unwrap()["ok"], false);
    }

    #[test]
    fn ambiguous_legacy_boards_require_a_choice() {
        let conn = seeded();
        conn.execute("INSERT INTO board_projects (id,user_id,name,created_at,spv_project_id) VALUES ('d', 0, 'D', '2026-09-04', 'proj_1')", []).unwrap();
        let project = identity("repo", &["proj_1"]);
        let ambiguous = resolve_board(&conn, &project, Some("proj_1"), None, -1, 0).unwrap();
        assert_eq!(ambiguous["ok"], false);
        assert_eq!(ambiguous["candidates"].as_array().unwrap().len(), 2);
        assert_eq!(resolve_board(&conn, &project, None, Some("d"), -1, 0).unwrap()["project"]["id"], "d");
        assert_eq!(resolve_board(&conn, &project, None, None, -1, 0).unwrap()["project"]["id"], "d");
    }

    #[test]
    fn repository_association_survives_reopen_and_concurrent_resolution() {
        let file = std::env::temp_dir().join(format!("spale-board-test-{}.sqlite", uuid_v4()));
        {
            let conn = rusqlite::Connection::open(&file).unwrap();
            conn.execute_batch("CREATE TABLE board_projects (id TEXT PRIMARY KEY, user_id INTEGER, name TEXT, created_at TEXT, spv_project_id TEXT, last_opened_at TEXT);
                CREATE TABLE board_tasks (id TEXT PRIMARY KEY, project_id TEXT);").unwrap();
        }
        let workers: Vec<_> = (0..4).map(|_| {
            let file = file.clone();
            std::thread::spawn(move || {
                let conn = rusqlite::Connection::open(file).unwrap();
                conn.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
                resolve_board(&conn, &identity("shared", &[]), None, None, -1, 0).unwrap()["project"]["id"].clone()
            })
        }).collect();
        let ids: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
        assert!(ids.iter().all(|id| id == &ids[0]));
        let conn = rusqlite::Connection::open(&file).unwrap();
        assert_eq!(resolve_board(&conn, &identity("shared", &[]), None, None, -1, 0).unwrap()["project"]["id"], ids[0]);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM board_projects", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        drop(conn);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn board_names_are_unique_per_project_and_legacy_duplicates_still_list() {
        let conn = seeded();
        let made = create_named(&conn, "Release", Some("proj_1"), -1, 0, "2026-11-02").unwrap();
        assert_eq!(made["ok"], true);
        for clash in ["release", "  RELEASE ", "Release", "release\u{a0}"] {
            let refused = create_named(&conn, clash, Some("proj_1"), -1, 0, "2026-11-02").unwrap();
            assert_eq!(refused["ok"], false, "{clash}");
            assert_eq!(refused["error"], format!("A Board named \"{}\" already exists.", clash.trim()));
        }
        assert_eq!(create_named(&conn, "Caf\u{e9}", Some("proj_1"), -1, 0, "x").unwrap()["ok"], true);
        assert_eq!(create_named(&conn, "Cafe\u{301}", Some("proj_1"), -1, 0, "x").unwrap()["ok"], false);
        assert_eq!(create_named(&conn, "Release", Some("proj_2"), -1, 0, "x").unwrap()["ok"], true);
        assert_eq!(create_named(&conn, "Release", None, -1, 0, "x").unwrap()["ok"], true);
        conn.execute("INSERT INTO board_projects (id,user_id,name,created_at,spv_project_id) VALUES ('dup1',0,'Same','2026-01-01','proj_3'),('dup2',0,'Same','2026-01-02','proj_3')", []).unwrap();
        assert_eq!(names(&conn, Some("proj_3")), vec!["Same", "Same"]);
        assert_eq!(create_named(&conn, "same", Some("proj_3"), -1, 0, "x").unwrap()["ok"], false);
    }

    #[test]
    fn board_cards_carry_their_own_board_id() {
        let conn = sync_db();
        conn.execute_batch("ALTER TABLE board_tasks ADD COLUMN operator_status TEXT; ALTER TABLE board_tasks ADD COLUMN operator_status_at TEXT;").unwrap();
        conn.execute("INSERT INTO board_projects (id,user_id,name,created_at,spv_project_id) VALUES ('twin',0,'A','2026-09-05','proj_9')", []).unwrap();
        conn.execute("INSERT INTO board_tasks (id,user_id,project_id,title,status) VALUES ('tw',0,'twin','twin card','todo')", []).unwrap();
        let a = task_rows(&conn, "a", -1).unwrap();
        assert_eq!(a.len(), 1);
        assert_eq!(a[0]["projectId"], "a");
        assert_eq!(a[0]["title"], "one");
        let twin = task_rows(&conn, "twin", -1).unwrap();
        assert_eq!(twin.iter().map(|t| t["title"].as_str().unwrap()).collect::<Vec<_>>(), vec!["twin card"]);
        assert!(twin.iter().all(|t| t["projectId"] == "twin"), "two boards called A never share cards");
    }
}
