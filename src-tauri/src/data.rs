use crate::core;
use rusqlite::types::Value as Sql;
use serde_json::{json, Value};


pub fn current_user_id() -> Option<i64> {
    let token = core::read_secure_store_existing()?
        .get("sessionToken")?
        .as_str()?
        .to_string();
    if token.is_empty() {
        return None;
    }
    let conn = core::db_open()?;
    conn.query_row(
        "SELECT s.user_id FROM sessions s JOIN users u ON s.user_id = u.id \
         WHERE s.token = ?1 AND ( \
             s.expires_at IS NULL OR s.expires_at = '' \
             OR julianday(replace(replace(s.expires_at, 'T', ' '), 'Z', '')) IS NULL \
             OR julianday(replace(replace(s.expires_at, 'T', ' '), 'Z', '')) > julianday('now') \
         )",
        [&token],
        |r| r.get::<_, i64>(0),
    )
    .ok()
}

pub fn current_user_id_existing()->Result<Option<i64>,String>{
    if !core::secure_store_exists(){return Ok(None);}
    let store=core::read_secure_store_existing().ok_or("Existing account store is unavailable")?;
    let Some(token)=store.get("sessionToken").and_then(serde_json::Value::as_str).filter(|s|!s.is_empty())else{return Ok(None)};
    let conn=rusqlite::Connection::open_with_flags(core::db_path(),rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY|rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|_|"Existing account database is unavailable")?;
    use rusqlite::OptionalExtension;
    conn.query_row("SELECT s.user_id FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token = ?1 AND (s.expires_at IS NULL OR s.expires_at = '' OR julianday(replace(replace(s.expires_at, 'T', ' '), 'Z', '')) IS NULL OR julianday(replace(replace(s.expires_at, 'T', ' '), 'Z', '')) > julianday('now'))",[token],|r|r.get::<_,i64>(0)).optional().map_err(|_|"Existing account session cannot be verified".into())
}


pub fn read_uid() -> i64 {
    current_user_id().unwrap_or(-1)
}

fn first_user_id() -> Option<i64> {
    let conn = core::db_open()?;
    conn.query_row("SELECT MIN(id) FROM users", [], |r| r.get::<_, Option<i64>>(0)).ok().flatten()
}

pub fn write_uid() -> i64 {
    match read_uid() {
        u if u >= 0 => u,
        _ => first_user_id().unwrap_or(0),
    }
}

pub const UID_SCOPE: &str = "(?1 < 0 OR user_id = ?1 OR user_id = 0)";

pub fn uid_scope_for(table: &str) -> String {
    format!("(?1 < 0 OR {table}.user_id = ?1 OR {table}.user_id = 0)")
}


fn value_of(r: &rusqlite::Row, i: usize) -> Value {
    match r.get_ref(i) {
        Ok(rusqlite::types::ValueRef::Null) => Value::Null,
        Ok(rusqlite::types::ValueRef::Integer(n)) => json!(n),
        Ok(rusqlite::types::ValueRef::Real(f)) => json!(f),
        Ok(rusqlite::types::ValueRef::Text(t)) => json!(String::from_utf8_lossy(t)),
        Ok(rusqlite::types::ValueRef::Blob(_)) | Err(_) => Value::Null,
    }
}

fn rows(sql: &str, params: Vec<Sql>) -> Value {
    let Some(conn) = core::db_open() else {
        return json!([]);
    };
    let Ok(mut stmt) = conn.prepare(sql) else {
        return json!([]);
    };
    let names: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let mut out = Vec::new();
    if let Ok(mut rs) = stmt.query(rusqlite::params_from_iter(params)) {
        while let Ok(Some(r)) = rs.next() {
            let mut obj = serde_json::Map::new();
            for (i, name) in names.iter().enumerate() {
                obj.insert(name.clone(), value_of(r, i));
            }
            out.push(shape(Value::Object(obj)));
        }
    }
    Value::Array(out)
}

fn one(sql: &str, params: Vec<Sql>) -> Value {
    match rows(sql, params) {
        Value::Array(mut v) if !v.is_empty() => v.remove(0),
        _ => Value::Null,
    }
}

fn exec(sql: &str, params: Vec<Sql>) -> bool {
    core::db_write(|conn| conn.execute(sql, rusqlite::params_from_iter(params))).is_some()
}

fn shape(mut v: Value) -> Value {
    let Some(obj) = v.as_object_mut() else { return v };
    if let Some(n) = obj.get("pinned").and_then(|x| x.as_i64()) {
        obj.insert("pinned".into(), json!(n != 0));
    }
    if let Some(s) = obj.get("tags").and_then(|x| x.as_str()) {
        let parsed: Value = serde_json::from_str(s).unwrap_or_else(|_| json!([]));
        obj.insert("tags".into(), parsed);
    }
    v
}

fn s(v: Option<&Value>) -> String {
    v.and_then(|x| x.as_str()).unwrap_or("").to_string()
}

fn opt_str(v: Option<&Value>) -> Sql {
    match v.and_then(|x| x.as_str()) {
        Some(t) if !t.is_empty() => Sql::Text(t.to_string()),
        _ => Sql::Null,
    }
}

fn i64_of(v: Option<&Value>) -> i64 {
    v.and_then(|x| x.as_i64())
        .or_else(|| v.and_then(|x| x.as_str()).and_then(|t| t.parse().ok()))
        .unwrap_or(0)
}

const HISTORY_COLS: &str =
    "id, command, cwd, terminal_id as terminalId, pinned, timestamp, source";
const SNIPPET_COLS: &str = "id, name, command, tags, folder, created_at as createdAt";
const AGENT_COLS: &str = "id, user_id as userId, project_id as projectId, name, description, \
     system_prompt as systemPrompt, avatar, pinned, last_cwd as lastCwd, \
     created_at as createdAt, updated_at as updatedAt";
const CONV_COLS: &str = "id, agent_id as agentId, project_id as projectId, user_id as userId, \
     title, created_at as createdAt, updated_at as updatedAt";
const MSG_COLS: &str = "id, conversation_id as conversationId, role, content, timestamp";
const MEM_COLS: &str = "id, agent_id as agentId, project_id as projectId, user_id as userId, \
     memory_type as memoryType, key, content, created_at as createdAt, updated_at as updatedAt";


pub fn get_history(limit: i64) -> Value {
    let limit = if limit > 0 { limit } else { 100 };
    rows(
        &format!("SELECT {HISTORY_COLS} FROM command_history WHERE {UID_SCOPE} \
                  ORDER BY timestamp DESC LIMIT ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(limit)],
    )
}

pub fn get_history_for_terminal(terminal_id: &str, limit: i64) -> Value {
    if terminal_id.is_empty() {
        return json!([]);
    }
    let limit = if limit > 0 { limit } else { 1000 };
    rows(
        &format!("SELECT {HISTORY_COLS} FROM command_history WHERE {UID_SCOPE} \
                  AND terminal_id = ?2 ORDER BY timestamp ASC, id ASC LIMIT ?3"),
        vec![
            Sql::Integer(read_uid()),
            Sql::Text(terminal_id.to_string()),
            Sql::Integer(limit),
        ],
    )
}

pub fn add_history(entry: &Value) -> Value {
    let g = |k: &str| entry.get(k);
    let source = match g("source").and_then(|v| v.as_str()) {
        Some(t) if !t.is_empty() => t.to_string(),
        _ => "terminal".to_string(),
    };
    exec(
        "INSERT INTO command_history (user_id, command, cwd, terminal_id, pinned, timestamp, source) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        vec![
            Sql::Integer(write_uid()),
            Sql::Text(s(g("command"))),
            Sql::Text(s(g("cwd"))),
            Sql::Text(s(g("terminalId"))),
            Sql::Integer(g("pinned").and_then(|v| v.as_bool()).unwrap_or(false) as i64),
            Sql::Integer(i64_of(g("timestamp"))),
            Sql::Text(source),
        ],
    );
    Value::Null
}

pub fn clear_history() -> Value {
    exec(
        &format!("DELETE FROM command_history WHERE {UID_SCOPE}"),
        vec![Sql::Integer(read_uid())],
    );
    Value::Null
}

fn forget_lines_in(conn: &rusqlite::Connection, lines: &[String]) -> rusqlite::Result<usize> {
    let mut gone = 0;
    for line in lines.iter().map(|line| line.trim()).filter(|line| !line.is_empty()) {
        gone += conn.execute("DELETE FROM command_history WHERE command = ?1", rusqlite::params![line])?;
    }
    Ok(gone)
}

/// Takes out of the command history every line that is exactly one of `lines`, and says how many went. Versions
/// before 1.8.85 wrote a line typed at ssh's password question there as if it were a command. The passwords the
/// app itself holds (saved with a computer, or typed and kept) are the ones it can know and take out.
pub fn forget_history_lines(lines: &[String]) -> usize {
    if lines.iter().all(|line| line.trim().is_empty()) { return 0; }
    core::db_write(|conn| forget_lines_in(conn, lines)).unwrap_or(0)
}

pub fn toggle_pin(id: i64) -> Value {
    exec(
        &format!(
            "UPDATE command_history SET pinned = CASE WHEN pinned = 1 THEN 0 ELSE 1 END \
             WHERE {UID_SCOPE} AND id = ?2"
        ),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    Value::Null
}

pub fn delete_history(id: i64) -> Value {
    exec(
        &format!("DELETE FROM command_history WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    Value::Null
}

pub fn search_history(query: &str) -> Value {
    rows(
        &format!("SELECT {HISTORY_COLS} FROM command_history WHERE {UID_SCOPE} \
                  AND command LIKE ?2 ORDER BY timestamp DESC LIMIT 50"),
        vec![Sql::Integer(read_uid()), Sql::Text(format!("%{query}%"))],
    )
}

pub fn usage_summary(since_ms: i64) -> Value {
    rows(
        &format!(
            "SELECT source, COUNT(*) as count FROM command_history \
             WHERE {UID_SCOPE} AND timestamp >= ?2 \
             GROUP BY source ORDER BY count DESC"
        ),
        vec![Sql::Integer(read_uid()), Sql::Integer(since_ms)],
    )
}


pub fn get_snippets() -> Value {
    rows(
        &format!("SELECT {SNIPPET_COLS} FROM snippets WHERE {UID_SCOPE} ORDER BY created_at DESC"),
        vec![Sql::Integer(read_uid())],
    )
}

pub fn add_snippet(snippet: &Value) -> Value {
    let g = |k: &str| snippet.get(k);
    let tags = g("tags").cloned().unwrap_or_else(|| json!([]));
    let folder = match g("folder").and_then(|v| v.as_str()) {
        Some(t) if !t.is_empty() => t.to_string(),
        _ => "General".to_string(),
    };
    let created = match i64_of(g("createdAt")) {
        0 => core::now_ms(),
        n => n,
    };
    if !exec(
        "INSERT INTO snippets (user_id, name, command, tags, folder, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        vec![
            Sql::Integer(write_uid()),
            Sql::Text(s(g("name"))),
            Sql::Text(s(g("command"))),
            Sql::Text(tags.to_string()),
            Sql::Text(folder),
            Sql::Integer(created),
        ],
    ) {
        return Value::Null;
    }
    one(
        &format!("SELECT {SNIPPET_COLS} FROM snippets WHERE {UID_SCOPE} ORDER BY id DESC LIMIT 1"),
        vec![Sql::Integer(read_uid())],
    )
}

pub fn update_snippet(id: i64, updates: &Value) -> Value {
    let mut sets: Vec<String> = Vec::new();
    let mut params: Vec<Sql> = vec![Sql::Integer(read_uid())];
    let set = |col: &str, v: Sql, sets: &mut Vec<String>, params: &mut Vec<Sql>| {
        params.push(v);
        sets.push(format!("{col} = ?{}", params.len()));
    };
    if let Some(v) = updates.get("name").and_then(|v| v.as_str()) {
        set("name", Sql::Text(v.to_string()), &mut sets, &mut params);
    }
    if let Some(v) = updates.get("command").and_then(|v| v.as_str()) {
        set("command", Sql::Text(v.to_string()), &mut sets, &mut params);
    }
    if let Some(v) = updates.get("tags") {
        set("tags", Sql::Text(v.to_string()), &mut sets, &mut params);
    }
    if let Some(v) = updates.get("folder").and_then(|v| v.as_str()) {
        set("folder", Sql::Text(v.to_string()), &mut sets, &mut params);
    }
    if sets.is_empty() {
        return json!(false);
    }
    params.push(Sql::Integer(id));
    let sql = format!(
        "UPDATE snippets SET {} WHERE {UID_SCOPE} AND id = ?{}",
        sets.join(", "),
        params.len()
    );
    json!(exec(&sql, params))
}

pub fn delete_snippet(id: i64) -> Value {
    exec(
        &format!("DELETE FROM snippets WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    Value::Null
}

pub fn search_snippets(query: &str) -> Value {
    let like = format!("%{query}%");
    rows(
        &format!("SELECT {SNIPPET_COLS} FROM snippets WHERE {UID_SCOPE} \
                  AND (name LIKE ?2 OR command LIKE ?3 OR tags LIKE ?4) \
                  ORDER BY created_at DESC LIMIT 50"),
        vec![
            Sql::Integer(read_uid()),
            Sql::Text(like.clone()),
            Sql::Text(like.clone()),
            Sql::Text(like),
        ],
    )
}


pub fn get_agents(project_id: Option<&str>) -> Value {
    match project_id.filter(|p| !p.is_empty()) {
        Some(p) => rows(
            &format!("SELECT {AGENT_COLS} FROM agents WHERE {UID_SCOPE} \
                      AND (project_id = ?2 OR project_id IS NULL) \
                      ORDER BY pinned DESC, updated_at DESC"),
            vec![Sql::Integer(read_uid()), Sql::Text(p.to_string())],
        ),
        None => rows(
            &format!("SELECT {AGENT_COLS} FROM agents WHERE {UID_SCOPE} \
                      ORDER BY pinned DESC, updated_at DESC"),
            vec![Sql::Integer(read_uid())],
        ),
    }
}

pub fn create_agent(input: &Value) -> Value {
    let g = |k: &str| input.get(k);
    if !exec(
        "INSERT INTO agents (user_id, project_id, name, description, system_prompt, avatar) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        vec![
            Sql::Integer(write_uid()),
            opt_str(g("projectId")),
            Sql::Text(s(g("name"))),
            Sql::Text(s(g("description"))),
            Sql::Text(s(g("systemPrompt"))),
            Sql::Text(s(g("avatar"))),
        ],
    ) {
        return Value::Null;
    }
    one(
        &format!("SELECT {AGENT_COLS} FROM agents WHERE {UID_SCOPE} ORDER BY id DESC LIMIT 1"),
        vec![Sql::Integer(read_uid())],
    )
}

pub fn update_agent(id: i64, updates: &Value) -> Value {
    let mut sets: Vec<String> = vec!["updated_at = datetime('now')".into()];
    let mut params: Vec<Sql> = vec![Sql::Integer(read_uid())];
    let set = |col: &str, v: Sql, sets: &mut Vec<String>, params: &mut Vec<Sql>| {
        params.push(v);
        sets.push(format!("{col} = ?{}", params.len()));
    };
    for (key, col) in [
        ("name", "name"),
        ("description", "description"),
        ("systemPrompt", "system_prompt"),
        ("avatar", "avatar"),
    ] {
        if let Some(v) = updates.get(key).and_then(|v| v.as_str()) {
            set(col, Sql::Text(v.to_string()), &mut sets, &mut params);
        }
    }
    for (key, col) in [("projectId", "project_id"), ("lastCwd", "last_cwd")] {
        if let Some(v) = updates.get(key) {
            set(col, opt_str(Some(v)), &mut sets, &mut params);
        }
    }
    if let Some(v) = updates.get("pinned").and_then(|v| v.as_bool()) {
        set("pinned", Sql::Integer(v as i64), &mut sets, &mut params);
    }
    params.push(Sql::Integer(id));
    let sql = format!(
        "UPDATE agents SET {} WHERE {UID_SCOPE} AND id = ?{}",
        sets.join(", "),
        params.len()
    );
    json!(exec(&sql, params))
}

pub fn delete_agent(id: i64) -> Value {
    let owned = one(
        &format!("SELECT id FROM agents WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    if owned.is_null() {
        return Value::Null;
    }
    exec(
        &format!(
            "DELETE FROM agent_messages WHERE conversation_id IN \
             (SELECT id FROM agent_conversations WHERE {UID_SCOPE} AND agent_id = ?2)"
        ),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    exec(
        &format!("DELETE FROM agent_conversations WHERE {UID_SCOPE} AND agent_id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    exec(
        &format!("DELETE FROM agent_memory WHERE {UID_SCOPE} AND agent_id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    exec(
        &format!("DELETE FROM agents WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    Value::Null
}

pub fn duplicate_agent(id: i64) -> Value {
    let src = one(
        &format!(
            "SELECT project_id, name, description, system_prompt, avatar \
             FROM agents WHERE {UID_SCOPE} AND id = ?2"
        ),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    if src.is_null() {
        return Value::Null;
    }
    let g = |k: &str| src.get(k);
    if !exec(
        "INSERT INTO agents (user_id, project_id, name, description, system_prompt, avatar) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        vec![
            Sql::Integer(write_uid()),
            opt_str(g("project_id")),
            Sql::Text(format!("{} (Copy)", s(g("name")))),
            Sql::Text(s(g("description"))),
            Sql::Text(s(g("system_prompt"))),
            Sql::Text(s(g("avatar"))),
        ],
    ) {
        return Value::Null;
    }
    one(
        &format!("SELECT {AGENT_COLS} FROM agents WHERE {UID_SCOPE} ORDER BY id DESC LIMIT 1"),
        vec![Sql::Integer(read_uid())],
    )
}


pub fn get_conversations(agent_id: i64) -> Value {
    rows(
        &format!("SELECT {CONV_COLS} FROM agent_conversations WHERE {UID_SCOPE} \
                  AND agent_id = ?2 ORDER BY updated_at DESC"),
        vec![Sql::Integer(read_uid()), Sql::Integer(agent_id)],
    )
}

pub fn create_conversation(input: &Value) -> Value {
    let title = match input.get("title").and_then(|v| v.as_str()) {
        Some(t) if !t.is_empty() => t.to_string(),
        _ => "New Conversation".to_string(),
    };
    if !exec(
        "INSERT INTO agent_conversations (agent_id, project_id, user_id, title) \
         VALUES (?1, ?2, ?3, ?4)",
        vec![
            Sql::Integer(i64_of(input.get("agentId"))),
            opt_str(input.get("projectId")),
            Sql::Integer(write_uid()),
            Sql::Text(title),
        ],
    ) {
        return Value::Null;
    }
    one(
        &format!("SELECT {CONV_COLS} FROM agent_conversations WHERE {UID_SCOPE} \
                  ORDER BY id DESC LIMIT 1"),
        vec![Sql::Integer(read_uid())],
    )
}

pub fn delete_conversation(id: i64) -> Value {
    exec(
        &format!(
            "DELETE FROM agent_messages WHERE conversation_id IN \
             (SELECT id FROM agent_conversations WHERE {UID_SCOPE} AND id = ?2)"
        ),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    exec(
        &format!("DELETE FROM agent_conversations WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    Value::Null
}


pub fn get_messages(conversation_id: i64) -> Value {
    let scope = uid_scope_for("c");
    rows(
        &format!(
            "SELECT m.id, m.conversation_id as conversationId, m.role, m.content, m.timestamp \
             FROM agent_messages m JOIN agent_conversations c ON m.conversation_id = c.id \
             WHERE {scope} AND m.conversation_id = ?2 ORDER BY m.timestamp ASC, m.id ASC"
        ),
        vec![Sql::Integer(read_uid()), Sql::Integer(conversation_id)],
    )
}

pub fn add_message(conversation_id: i64, role: &str, content: &str) -> Value {
    let owns = one(
        &format!("SELECT id FROM agent_conversations WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(conversation_id)],
    );
    if owns.is_null() {
        return Value::Null;
    }
    if !matches!(role, "user" | "assistant" | "system") {
        return Value::Null;
    }
    if !exec(
        "INSERT INTO agent_messages (conversation_id, role, content) VALUES (?1, ?2, ?3)",
        vec![
            Sql::Integer(conversation_id),
            Sql::Text(role.to_string()),
            Sql::Text(content.to_string()),
        ],
    ) {
        return Value::Null;
    }
    exec(
        &format!(
            "UPDATE agent_conversations SET updated_at = datetime('now') \
             WHERE {UID_SCOPE} AND id = ?2"
        ),
        vec![Sql::Integer(read_uid()), Sql::Integer(conversation_id)],
    );
    one(
        &format!("SELECT {MSG_COLS} FROM agent_messages WHERE conversation_id = ?1 \
                  ORDER BY id DESC LIMIT 1"),
        vec![Sql::Integer(conversation_id)],
    )
}


pub fn get_agent_memory(agent_id: i64, project_id: Option<&str>) -> Value {
    match project_id.filter(|p| !p.is_empty()) {
        Some(p) => rows(
            &format!("SELECT {MEM_COLS} FROM agent_memory WHERE {UID_SCOPE} AND agent_id = ?2 \
                      AND (project_id = ?3 OR project_id IS NULL) ORDER BY updated_at DESC"),
            vec![
                Sql::Integer(read_uid()),
                Sql::Integer(agent_id),
                Sql::Text(p.to_string()),
            ],
        ),
        None => rows(
            &format!("SELECT {MEM_COLS} FROM agent_memory WHERE {UID_SCOPE} AND agent_id = ?2 \
                      ORDER BY updated_at DESC"),
            vec![Sql::Integer(read_uid()), Sql::Integer(agent_id)],
        ),
    }
}

pub fn add_agent_memory(input: &Value) -> Value {
    let g = |k: &str| input.get(k);
    let kind = s(g("memoryType"));
    if !matches!(kind.as_str(), "fact" | "preference" | "context" | "note") {
        return Value::Null;
    }
    if !exec(
        "INSERT INTO agent_memory (agent_id, project_id, user_id, memory_type, key, content) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        vec![
            Sql::Integer(i64_of(g("agentId"))),
            opt_str(g("projectId")),
            Sql::Integer(write_uid()),
            Sql::Text(kind),
            Sql::Text(s(g("key"))),
            Sql::Text(s(g("content"))),
        ],
    ) {
        return Value::Null;
    }
    one(
        &format!("SELECT {MEM_COLS} FROM agent_memory WHERE {UID_SCOPE} ORDER BY id DESC LIMIT 1"),
        vec![Sql::Integer(read_uid())],
    )
}

pub fn update_agent_memory(id: i64, content: &str) -> Value {
    json!(exec(
        &format!(
            "UPDATE agent_memory SET content = ?2, updated_at = datetime('now') \
             WHERE {UID_SCOPE} AND id = ?3"
        ),
        vec![
            Sql::Integer(read_uid()),
            Sql::Text(content.to_string()),
            Sql::Integer(id),
        ],
    ))
}

pub fn delete_agent_memory(id: i64) -> Value {
    exec(
        &format!("DELETE FROM agent_memory WHERE {UID_SCOPE} AND id = ?2"),
        vec![Sql::Integer(read_uid()), Sql::Integer(id)],
    );
    Value::Null
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_password_the_app_holds_is_taken_out_of_the_command_history_and_nothing_else_is() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE command_history(id INTEGER PRIMARY KEY, user_id INTEGER, command TEXT, cwd TEXT, terminal_id TEXT, pinned INTEGER, timestamp INTEGER, source TEXT);").unwrap();
        for (user, command) in [(0, "ssh me@lab-pc"), (0, "hunter2"), (0, "ls"), (7, "hunter2"), (0, "echo hunter2"), (0, "Hunter2"), (0, "open sesame"), (0, "cd proj")] {
            conn.execute("INSERT INTO command_history(user_id, command, cwd, terminal_id, pinned, timestamp, source) VALUES(?1, ?2, '', 't1', 0, 1, 'terminal')", rusqlite::params![user, command]).unwrap();
        }
        let left = |conn: &rusqlite::Connection| -> Vec<String> {
            conn.prepare("SELECT command FROM command_history ORDER BY id").unwrap().query_map([], |row| row.get(0)).unwrap().map(|row| row.unwrap()).collect()
        };
        // Nothing to look for takes nothing out.
        assert_eq!(forget_lines_in(&conn, &[]).unwrap(), 0);
        assert_eq!(forget_lines_in(&conn, &["".into(), "   ".into()]).unwrap(), 0);
        assert_eq!(left(&conn).len(), 8);
        // The exact line goes, whoever was signed in when it was typed: a line as typed was kept trimmed.
        assert_eq!(forget_lines_in(&conn, &["hunter2".into(), " open sesame ".into(), "never typed".into()]).unwrap(), 3);
        assert_eq!(left(&conn), vec!["ssh me@lab-pc", "ls", "echo hunter2", "Hunter2", "cd proj"]);
        assert_eq!(forget_lines_in(&conn, &["hunter2".into()]).unwrap(), 0);
    }
}
