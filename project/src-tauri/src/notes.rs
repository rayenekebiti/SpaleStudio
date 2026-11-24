use crate::core;
use crate::data::{read_uid, write_uid, UID_SCOPE};
use rusqlite::types::Value as Sql;
use serde_json::{json, Value};

#[path = "automation_note_save.rs"]
pub mod automation;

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

const NOTE_COLS: &str = "id, user_id as userId, notebook_id as notebookId, title, content, tags, \
     category, is_pinned as isPinned, is_journal as isJournal, journal_date as journalDate, \
     template, project_path as projectPath, word_count as wordCount, \
     created_at as createdAt, updated_at as updatedAt";
const NOTEBOOK_COLS: &str = "id, user_id as userId, name, icon, color, sort_order as sortOrder, \
     created_at as createdAt, updated_at as updatedAt";
const SESSION_COLS: &str = "id, user_id as userId, type, duration_ms as durationMs, \
     actual_ms as actualMs, note_id as noteId, category, completed_at as completedAt, date";

fn text(v: Option<&Value>, fallback: &str) -> String {
    match v.and_then(|x| x.as_str()) {
        Some(t) if !t.is_empty() => t.to_string(),
        _ => fallback.to_string(),
    }
}

fn opt_int(v: Option<&Value>) -> Sql {
    match v.and_then(|x| x.as_i64().or_else(|| x.as_str().and_then(|t| t.parse().ok()))) {
        Some(n) => Sql::Integer(n),
        None => Sql::Null,
    }
}

fn tags_text(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        Some(Value::Array(a)) => Value::Array(a.clone()).to_string(),
        _ => "[]".to_string(),
    }
}

fn word_count(content: &str) -> i64 {
    content.split_whitespace().count() as i64
}

fn bool_int(v: Option<&Value>) -> i64 {
    match v {
        Some(Value::Bool(b)) => *b as i64,
        Some(Value::Number(n)) => (n.as_i64().unwrap_or(0) != 0) as i64,
        _ => 0,
    }
}


pub fn all() -> Value {
    json!(rows(
        &format!(
            "SELECT {NOTE_COLS} FROM notes WHERE {UID_SCOPE} \
              ORDER BY is_pinned DESC, updated_at DESC"
        ),
        vec![Sql::Integer(read_uid())],
    ))
}

fn newest_note() -> Value {
    one(
        &format!("SELECT {NOTE_COLS} FROM notes WHERE {UID_SCOPE} ORDER BY id DESC LIMIT 1"),
        vec![Sql::Integer(read_uid())],
    )
    .unwrap_or(Value::Null)
}

pub fn create(input: &Value) -> Value {
    let g = |k: &str| input.get(k);
    let content = text(g("content"), "");
    let ok = exec(
        "INSERT INTO notes (user_id, notebook_id, title, content, tags, category, is_pinned, \
         is_journal, journal_date, template, project_path, word_count, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, datetime('now'), datetime('now'))",
        vec![
            Sql::Integer(write_uid()),
            opt_int(g("notebookId")),
            Sql::Text(text(g("title"), "Untitled")),
            Sql::Text(content.clone()),
            Sql::Text(tags_text(g("tags"))),
            Sql::Text(text(g("category"), "General")),
            Sql::Integer(bool_int(g("isPinned"))),
            Sql::Integer(bool_int(g("isJournal"))),
            match g("journalDate").and_then(|v| v.as_str()) {
                Some(d) if !d.is_empty() => Sql::Text(d.to_string()),
                _ => Sql::Null,
            },
            match g("template").and_then(|v| v.as_str()) {
                Some(t) if !t.is_empty() => Sql::Text(t.to_string()),
                _ => Sql::Null,
            },
            match g("projectPath").and_then(|v| v.as_str()) {
                Some(p) if !p.is_empty() => Sql::Text(p.to_string()),
                _ => Sql::Null,
            },
            Sql::Integer(word_count(&content)),
        ],
    );
    if !ok {
        return Value::Null;
    }
    newest_note()
}

pub fn update(id: i64, updates: &Value) -> Value {
    let mut sets: Vec<String> = vec!["updated_at = datetime('now')".into()];
    let mut params: Vec<Sql> = vec![Sql::Integer(read_uid())];
    let set = |col: &str, v: Sql, sets: &mut Vec<String>, params: &mut Vec<Sql>| {
        params.push(v);
        sets.push(format!("{col} = ?{}", params.len()));
    };
    if let Some(v) = updates.get("title").and_then(|v| v.as_str()) {
        set("title", Sql::Text(v.to_string()), &mut sets, &mut params);
    }
    if let Some(v) = updates.get("content").and_then(|v| v.as_str()) {
        set("content", Sql::Text(v.to_string()), &mut sets, &mut params);
        set("word_count", Sql::Integer(word_count(v)), &mut sets, &mut params);
    }
    if updates.get("tags").is_some() {
        set("tags", Sql::Text(tags_text(updates.get("tags"))), &mut sets, &mut params);
    }
    if let Some(v) = updates.get("category").and_then(|v| v.as_str()) {
        set("category", Sql::Text(v.to_string()), &mut sets, &mut params);
    }
    if let Some(v) = updates.get("template").and_then(|v| v.as_str()) {
        set("template", Sql::Text(v.to_string()), &mut sets, &mut params);
    }
    if let Some(v) = updates.get("projectPath").and_then(|v| v.as_str()) {
        set("project_path", Sql::Text(v.to_string()), &mut sets, &mut params);
    }
    if let Some(v) = updates.get("journalDate").and_then(|v| v.as_str()) {
        set("journal_date", Sql::Text(v.to_string()), &mut sets, &mut params);
    }
    if updates.get("notebookId").is_some() {
        set("notebook_id", opt_int(updates.get("notebookId")), &mut sets, &mut params);
    }
    for (key, col) in [("isPinned", "is_pinned"), ("isJournal", "is_journal")] {
        if updates.get(key).is_some() {
            set(col, Sql::Integer(bool_int(updates.get(key))), &mut sets, &mut params);
        }
    }
    params.push(Sql::Integer(id));
    let sql = format!(
        "UPDATE notes SET {} WHERE {UID_SCOPE} AND id = ?{}",
        sets.join(", "),
        params.len()
    );
    json!(exec(&sql, params))
}

pub fn delete(id: i64) -> Value {
    json!(exec(
        &format!("DELETE FROM notes WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    ))
}

pub fn duplicate(id: i64) -> Value {
    let Some(src) = one(
        &format!(
            "SELECT notebook_id, title, content, tags, category, is_journal, journal_date, \
                    template, project_path, word_count \
               FROM notes WHERE {UID_SCOPE} AND id = ?2"
        ),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    ) else {
        return Value::Null;
    };
    let g = |k: &str| src.get(k);
    let ok = exec(
        "INSERT INTO notes (user_id, notebook_id, title, content, tags, category, is_pinned, \
         is_journal, journal_date, template, project_path, word_count, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, ?9, ?10, ?11, datetime('now'), datetime('now'))",
        vec![
            Sql::Integer(write_uid()),
            opt_int(g("notebook_id")),
            Sql::Text(format!("{} (Copy)", text(g("title"), "Untitled"))),
            Sql::Text(text(g("content"), "")),
            Sql::Text(tags_text(g("tags"))),
            Sql::Text(text(g("category"), "General")),
            Sql::Integer(bool_int(g("is_journal"))),
            match g("journal_date").and_then(|v| v.as_str()) {
                Some(d) if !d.is_empty() => Sql::Text(d.to_string()),
                _ => Sql::Null,
            },
            match g("template").and_then(|v| v.as_str()) {
                Some(t) if !t.is_empty() => Sql::Text(t.to_string()),
                _ => Sql::Null,
            },
            match g("project_path").and_then(|v| v.as_str()) {
                Some(p) if !p.is_empty() => Sql::Text(p.to_string()),
                _ => Sql::Null,
            },
            Sql::Integer(g("word_count").and_then(|v| v.as_i64()).unwrap_or(0)),
        ],
    );
    if !ok {
        return Value::Null;
    }
    newest_note()
}

pub fn search(query: &str) -> Value {
    if query.trim().is_empty() {
        return json!([]);
    }
    let like = format!("%{query}%");
    json!(rows(
        &format!(
            "SELECT {NOTE_COLS} FROM notes WHERE {UID_SCOPE} \
              AND (title LIKE ?2 OR content LIKE ?3 OR tags LIKE ?4) \
              ORDER BY is_pinned DESC, updated_at DESC LIMIT 50"
        ),
        vec![
            Sql::Integer(read_uid()),
            Sql::Text(like.clone()),
            Sql::Text(like.clone()),
            Sql::Text(like),
        ],
    ))
}


pub fn notebooks() -> Value {
    json!(rows(
        &format!("SELECT {NOTEBOOK_COLS} FROM notebooks WHERE {UID_SCOPE} ORDER BY sort_order, name"),
        vec![Sql::Integer(read_uid())],
    ))
}

pub fn notebook_create(name: &str, icon: &str, color: &str) -> Value {
    let name = name.trim();
    if name.is_empty() {
        return Value::Null;
    }
    let next = one(
        &format!(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 as n FROM notebooks WHERE {UID_SCOPE}"
        ),
        vec![Sql::Integer(read_uid())],
    )
    .and_then(|v| v.get("n").and_then(|n| n.as_i64()))
    .unwrap_or(0);
    let ok = exec(
        "INSERT INTO notebooks (user_id, name, icon, color, sort_order, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, datetime('now'), datetime('now'))",
        vec![
            Sql::Integer(write_uid()),
            Sql::Text(name.to_string()),
            Sql::Text(if icon.is_empty() { "📓".to_string() } else { icon.to_string() }),
            Sql::Text(if color.is_empty() { "#6366f1".to_string() } else { color.to_string() }),
            Sql::Integer(next),
        ],
    );
    if !ok {
        return Value::Null;
    }
    one(
        &format!("SELECT {NOTEBOOK_COLS} FROM notebooks WHERE {UID_SCOPE} ORDER BY id DESC LIMIT 1"),
        vec![Sql::Integer(read_uid())],
    )
    .unwrap_or(Value::Null)
}

pub fn notebook_update(id: i64, name: &str, icon: &str, color: &str) -> Value {
    let mut sets: Vec<String> = vec!["updated_at = datetime('now')".into()];
    let mut params: Vec<Sql> = vec![Sql::Integer(read_uid())];
    let set = |col: &str, v: Sql, sets: &mut Vec<String>, params: &mut Vec<Sql>| {
        params.push(v);
        sets.push(format!("{col} = ?{}", params.len()));
    };
    if !name.trim().is_empty() {
        set("name", Sql::Text(name.trim().to_string()), &mut sets, &mut params);
    }
    if !icon.is_empty() {
        set("icon", Sql::Text(icon.to_string()), &mut sets, &mut params);
    }
    if !color.is_empty() {
        set("color", Sql::Text(color.to_string()), &mut sets, &mut params);
    }
    params.push(Sql::Integer(id));
    let sql = format!(
        "UPDATE notebooks SET {} WHERE {UID_SCOPE} AND id = ?{}",
        sets.join(", "),
        params.len()
    );
    json!(exec(&sql, params))
}

pub fn notebook_delete(id: i64) -> Value {
    let uid = read_uid();
    let unfile = format!("UPDATE notes SET notebook_id = NULL WHERE {UID_SCOPE} AND notebook_id = ?2");
    let remove = format!("DELETE FROM notebooks WHERE {UID_SCOPE} AND id = ?2");
    let removed = core::db_write(|conn| {
        let tx = conn.unchecked_transaction()?;
        tx.execute(&unfile, rusqlite::params![uid, id])?;
        let n = tx.execute(&remove, rusqlite::params![uid, id])?;
        tx.commit()?;
        Ok(n)
    });
    json!(matches!(removed, Some(n) if n > 0))
}


pub fn study_sessions(limit: i64) -> Value {
    let limit = if limit > 0 { limit } else { 50 };
    json!(rows(
        &format!(
            "SELECT {SESSION_COLS} FROM study_sessions WHERE {UID_SCOPE} \
              ORDER BY completed_at DESC LIMIT ?2"
        ),
        vec![Sql::Integer(read_uid()), Sql::Integer(limit)],
    ))
}

pub fn study_session_save(input: &Value) -> Value {
    let g = |k: &str| input.get(k);
    let ok = exec(
        "INSERT INTO study_sessions \
           (user_id, type, duration_ms, actual_ms, note_id, category, completed_at, date) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'), date('now'))",
        vec![
            Sql::Integer(write_uid()),
            Sql::Text(text(g("type"), "focus")),
            Sql::Integer(g("durationMs").and_then(|v| v.as_i64()).unwrap_or(0)),
            Sql::Integer(g("actualMs").and_then(|v| v.as_i64()).unwrap_or(0)),
            opt_int(g("noteId")),
            Sql::Text(text(g("category"), "")),
        ],
    );
    if !ok {
        return Value::Null;
    }
    one(
        &format!(
            "SELECT {SESSION_COLS} FROM study_sessions WHERE {UID_SCOPE} ORDER BY id DESC LIMIT 1"
        ),
        vec![Sql::Integer(read_uid())],
    )
    .unwrap_or(Value::Null)
}

pub fn study_stats() -> Value {
    let count = |extra: &str| -> (i64, i64) {
        let row = one(
            &format!(
                "SELECT COUNT(*) as cnt, COALESCE(SUM(actual_ms), 0) as ms FROM study_sessions \
                  WHERE {UID_SCOPE} AND type = 'focus' {extra}"
            ),
            vec![Sql::Integer(read_uid())],
        );
        (
            row.as_ref().and_then(|r| r.get("cnt")).and_then(|v| v.as_i64()).unwrap_or(0),
            row.as_ref().and_then(|r| r.get("ms")).and_then(|v| v.as_i64()).unwrap_or(0),
        )
    };
    let today = count("AND date = date('now')");
    let week = count("AND date >= date('now', '-7 days')");
    let total = count("");
    let minutes = |ms: i64| (ms as f64 / 60_000.0).round() as i64;
    json!({
        "todaySessions": today.0, "todayMinutes": minutes(today.1),
        "weekSessions": week.0, "weekMinutes": minutes(week.1),
        "totalSessions": total.0, "totalMinutes": minutes(total.1),
    })
}
