use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static WRITES: Mutex<()> = Mutex::new(());
const DRAFT_BYTES: usize = 16 * 1024;
const PAGE_BYTES: usize = 128 * 1024;

fn path() -> PathBuf {
    crate::core::user_data_path().join("agent-session-history.sqlite")
}
fn open(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_secs(3))
        .map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-1024; PRAGMA mmap_size=0; PRAGMA temp_store=FILE;
      CREATE TABLE IF NOT EXISTS sessions(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
        session_id TEXT NOT NULL, provider TEXT NOT NULL, title TEXT NOT NULL,
        cwd TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        mode TEXT NOT NULL DEFAULT 'terminal', title_custom INTEGER NOT NULL DEFAULT 0,
        task_titled INTEGER NOT NULL DEFAULT 0, native_id TEXT, draft BLOB, draft_rev INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS session_cwd_page ON sessions(cwd,seq DESC);
      CREATE INDEX IF NOT EXISTS session_created_page ON sessions(created_at DESC,seq DESC);
      CREATE INDEX IF NOT EXISTS session_identity_time ON sessions(session_id,created_at);
      CREATE TABLE IF NOT EXISTS continuation_bindings(archive TEXT PRIMARY KEY, native_id TEXT NOT NULL, provenance TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS input_requests(archive TEXT NOT NULL, request TEXT NOT NULL, digest BLOB NOT NULL,
        acknowledged INTEGER NOT NULL DEFAULT 0, payload BLOB, PRIMARY KEY(archive,request));").map_err(|e| e.to_string())?;
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if version < 1 {
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| e.to_string())?;
        for (table, column, definition) in [
            ("sessions", "draft_rev", "INTEGER NOT NULL DEFAULT 0"),
            ("input_requests", "payload", "BLOB"),
        ] {
            let present: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
                    params![table, column],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !present {
                conn.execute_batch(&format!(
                    "ALTER TABLE {table} ADD COLUMN {column} {definition}"
                ))
                .map_err(|e| e.to_string())?;
            }
        }
        conn.execute_batch("PRAGMA user_version=1; COMMIT")
            .map_err(|e| e.to_string())?;
    }
    Ok(conn)
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}
fn id(input: &Value) -> Result<&str, String> {
    input["id"]
        .as_str()
        .filter(|id| valid_id(id))
        .ok_or_else(|| "Invalid session history identity".into())
}
fn provider(value: &str) -> String {
    if !value.is_empty()
        && value.len() <= 96
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        value.to_ascii_lowercase()
    } else {
        "unknown".into()
    }
}
fn title(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(160)
        .collect()
}
fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut value = json!({"id":r.get::<_,String>(0)?,"sessionId":r.get::<_,String>(1)?,
      "provider":r.get::<_,String>(2)?,"title":r.get::<_,String>(3)?,"cwd":r.get::<_,String>(4)?,
      "createdAt":r.get::<_,i64>(5)?,"updatedAt":r.get::<_,i64>(6)?,"mode":r.get::<_,String>(7)?});
    if let Some(native) = r.get::<_, Option<String>>(8)? {
        value["nativeSessionId"] = json!(native);
    }
    Ok(value)
}
const COLS: &str = "id,session_id,provider,title,cwd,created_at,updated_at,mode,native_id";

fn register_at(
    path: &Path,
    archive: &str,
    session: &str,
    cli: &str,
    name: &str,
    cwd: &str,
    now: i64,
) -> Result<(), String> {
    if !valid_id(archive) || session.is_empty() || session.len() > 128 || cwd.len() > 16 * 1024 {
        return Err("Invalid session metadata".into());
    }
    let _guard = WRITES
        .lock()
        .map_err(|_| "Session history writer unavailable")?;
    let conn = open(path)?;
    let name = title(name);
    conn.execute(
        "INSERT INTO sessions(id,session_id,provider,title,cwd,created_at,updated_at)
      VALUES(?1,?2,?3,?4,?5,?6,?6) ON CONFLICT(id) DO NOTHING",
        params![
            archive,
            session,
            provider(cli),
            if name.is_empty() {
                "Agent session"
            } else {
                &name
            },
            cwd,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn register(
    archive: &str,
    session: &str,
    cli: &str,
    name: &str,
    cwd: &str,
) -> Result<(), String> {
    register_at(
        &path(),
        archive,
        session,
        cli,
        name,
        cwd,
        crate::core::now_ms(),
    )
}

pub(crate) fn import_legacy(
    archive: &str,
    session: &str,
    name: &str,
    created_at: i64,
) -> Result<(), String> {
    register_at(&path(), archive, session, "terminal", name, "", created_at)
}

fn lookup(conn: &Connection, id: &str) -> Result<Value, String> {
    conn.query_row(
        &format!("SELECT {COLS} FROM sessions WHERE id=?1"),
        params![id],
        row,
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "Session is not in Studio history".into())
}

fn for_session_at(path: &Path, input: &Value) -> Result<Value, String> {
    let session = input["sessionId"]
        .as_str()
        .filter(|value| !value.is_empty() && value.len() <= 128)
        .ok_or("Invalid terminal session identity")?;
    let after = input["createdAfter"]
        .as_i64()
        .filter(|at| *at >= 0)
        .ok_or("Invalid terminal history start")?;
    let before = input["createdBefore"]
        .as_i64()
        .filter(|at| *at >= after)
        .ok_or("Invalid terminal history end")?;
    let cli = input["provider"]
        .as_str()
        .filter(|value| !value.is_empty() && value.len() <= 96)
        .ok_or("Invalid terminal history provider")?;
    let native = input
        .get("nativeSessionId")
        .filter(|value| !value.is_null())
        .map(|value| {
            value
                .as_str()
                .filter(|value| !value.is_empty() && value.len() <= 256)
                .ok_or("Invalid provider session identity")
        })
        .transpose()?;
    let cwd = input
        .get("cwd")
        .filter(|value| !value.is_null())
        .map(|value| {
            value
                .as_str()
                .filter(|value| !value.is_empty() && value.len() <= 16 * 1024)
                .ok_or("Invalid terminal working directory")
        })
        .transpose()?;
    let conn = open(path)?;
    find_session(&conn, session, after, before, cli, native, cwd)
}

fn find_session(
    conn: &Connection,
    session: &str,
    after: i64,
    before: i64,
    cli: &str,
    native: Option<&str>,
    cwd: Option<&str>,
) -> Result<Value, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let lookup = |native_filter: Option<&str>| -> Result<Vec<Value>, String> {
        let mut statement = tx.prepare(&format!(
            "SELECT {COLS} FROM sessions WHERE session_id=?1 AND created_at>=?2 AND created_at<=?3 AND provider=?4 AND (?5 IS NULL OR native_id=?5) AND (?6 IS NULL OR cwd=?6 COLLATE NOCASE) LIMIT 2"
        )).map_err(|error| error.to_string())?;
        let entries = statement
            .query_map(
                params![session, after, before, provider(cli), native_filter, cwd],
                row,
            )
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        Ok(entries)
    };
    let mut entries = lookup(native)?;
    if entries.len() > 1 {
        return Err(
            "Saved terminal identity matches multiple archives; history was not attached".into(),
        );
    }
    if let Some(entry) = entries.pop() {
        return Ok(json!({"ok":true,"entry":entry}));
    }
    if native.is_some() && cwd.is_some() {
        let mut fallback = lookup(None)?;
        if fallback.len() > 1 {
            return Err(
                "Saved terminal identity matches multiple archives; history was not attached"
                    .into(),
            );
        }
        if let Some(mut entry) = fallback.pop() {
            if entry["nativeSessionId"].as_str().is_none_or(str::is_empty) {
                entry.as_object_mut().unwrap().remove("nativeSessionId");
                return Ok(json!({"ok":true,"entry":entry,"matchKind":"launch-metadata"}));
            }
        }
    }
    Ok(json!({"ok":true}))
}

fn list_at(path: &Path, input: &Value) -> Result<Value, String> {
    let conn = open(path)?;
    let before = match input.get("before").filter(|v| !v.is_null()) {
        None => (i64::MAX, i64::MAX),
        Some(v) => v
            .as_str()
            .and_then(|s| s.split_once(':'))
            .and_then(|(at, seq)| Some((at.parse::<i64>().ok()?, seq.parse::<i64>().ok()?)))
            .filter(|(at, seq)| *at >= 0 && *seq > 0)
            .ok_or("Invalid history cursor")?,
    };
    let limit = input["limit"].as_u64().unwrap_or(40).clamp(1, 60) as usize;
    let cwd = input
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    if cwd.is_some_and(|s| s.len() > 16 * 1024) {
        return Err("Invalid project filter".into());
    }
    let search = input["search"].as_str().unwrap_or("");
    if search.len() > 256 {
        return Err("Search is too long".into());
    }
    let mut stmt=conn.prepare(&format!("SELECT {COLS},seq FROM sessions WHERE (created_at<?1 OR (created_at=?1 AND seq<?5)) AND (?2 IS NULL OR cwd=?2 COLLATE NOCASE) AND (?4='' OR instr(lower(title || ' ' || provider || ' ' || cwd),lower(?4))>0) ORDER BY created_at DESC,seq DESC LIMIT ?3")).map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(
            params![before.0, cwd, (limit + 1) as i64, search, before.1],
            |r| Ok((row(r)?, r.get::<_, i64>(9)?)),
        )
        .map_err(|e| e.to_string())?;
    let mut entries = Vec::new();
    let mut bytes = 0;
    let mut cursor = None;
    let mut more = false;
    for value in rows {
        let (value, seq) = value.map_err(|e| e.to_string())?;
        let n = value.to_string().len();
        if entries.len() >= limit || (!entries.is_empty() && bytes + n > PAGE_BYTES) {
            more = true;
            break;
        }
        bytes += n;
        cursor = Some(format!(
            "{}:{seq}",
            value["createdAt"].as_i64().unwrap_or(0)
        ));
        entries.push(value);
    }
    Ok(json!({"ok":true,"entries":entries,"more":more,"nextBefore":cursor}))
}

fn update_at(path: &Path, input: &Value, sealed_draft: Option<&[u8]>) -> Result<Value, String> {
    let id = id(input)?;
    let requested_title = input
        .get("title")
        .map(|v| {
            v.as_str()
                .filter(|s| s.len() <= 4096)
                .ok_or("Invalid title")
        })
        .transpose()?;
    let mode = input
        .get("mode")
        .map(|v| {
            v.as_str()
                .filter(|s| matches!(*s, "gui" | "terminal"))
                .ok_or("Invalid presentation mode")
        })
        .transpose()?;
    let _guard = WRITES
        .lock()
        .map_err(|_| "Session history writer unavailable")?;
    let mut conn = open(path)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    lookup(&tx, id)?;
    if let Some(name) = requested_title {
        let name = title(name);
        if name.is_empty() {
            return Err("A session title cannot be empty".into());
        }
        tx.execute(
            "UPDATE sessions SET title=?2,title_custom=1,updated_at=?3 WHERE id=?1",
            params![id, name, crate::core::now_ms()],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(mode) = mode {
        tx.execute("UPDATE sessions SET mode=?2 WHERE id=?1", params![id, mode])
            .map_err(|e| e.to_string())?;
    }
    if let Some(bytes) = sealed_draft {
        let revision = input["draftRevision"]
            .as_i64()
            .filter(|v| *v >= 0)
            .ok_or("A saved draft revision is required")?;
        let changed = tx
            .execute(
                "UPDATE sessions SET draft=?2,draft_rev=draft_rev+1 WHERE id=?1 AND draft_rev=?3",
                params![id, bytes, revision],
            )
            .map_err(|e| e.to_string())?;
        if changed != 1 {
            return Err("Draft changed in another window. Your local text was kept; copy it or explicitly reload the saved draft before continuing.".into());
        }
    }
    let entry = lookup(&tx, id)?;
    let revision: i64 = tx
        .query_row(
            "SELECT draft_rev FROM sessions WHERE id=?1",
            params![id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({"ok":true,"entry":entry,"draftRevision":revision}))
}

#[cfg(windows)]
pub(crate) fn protect_draft(text: &str) -> Option<Vec<u8>> {
    use windows::Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::Cryptography::{CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB},
    };
    let mut input = text.as_bytes().to_vec();
    let blob = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptProtectData(
            &blob,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .ok()?;
    }
    let mut sealed = b"SPALE-DRAFT-DPAPI-1\0".to_vec();
    sealed.extend_from_slice(unsafe {
        std::slice::from_raw_parts(output.pbData, output.cbData as usize)
    });
    unsafe {
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _)));
    }
    Some(sealed)
}
#[cfg(windows)]
pub(crate) fn unprotect_draft(sealed: &[u8]) -> Option<String> {
    use windows::Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::Cryptography::{
            CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let mut input = sealed.strip_prefix(b"SPALE-DRAFT-DPAPI-1\0")?.to_vec();
    let blob = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(
            &blob,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .ok()?;
    }
    let plain =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe {
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _)));
    }
    String::from_utf8(plain).ok()
}
#[cfg(not(windows))]
pub(crate) fn protect_draft(text: &str) -> Option<Vec<u8>> {
    crate::core::safe_encrypt(text)
}
#[cfg(not(windows))]
pub(crate) fn unprotect_draft(sealed: &[u8]) -> Option<String> {
    crate::core::safe_decrypt(sealed)
}

pub fn input_status(
    archive: &str,
    request: &str,
    digest: &[u8; 32],
) -> Result<Option<bool>, String> {
    let result: Option<(Vec<u8>, bool)> = open(&path())?
        .query_row(
            "SELECT digest,acknowledged FROM input_requests WHERE archive=?1 AND request=?2",
            params![archive, request],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    result
        .map(|(previous, ack)| {
            if previous == digest {
                Ok(ack)
            } else {
                Err("Request identity was reused for different input".into())
            }
        })
        .transpose()
}
pub fn reserve_input(
    archive: &str,
    request: &str,
    digest: &[u8; 32],
    text: &str,
) -> Result<(), String> {
    if text.len() > DRAFT_BYTES {
        return Err("Input is too large".into());
    }
    let sealed =
        protect_draft(text).ok_or("Input encryption unavailable; your message was not sent")?;
    let _guard = WRITES.lock().map_err(|_| "History writer unavailable")?;
    open(&path())?
        .execute(
            "INSERT INTO input_requests(archive,request,digest,payload) VALUES(?1,?2,?3,?4)",
            params![archive, request, digest.as_slice(), sealed],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn forget_unqueued_input(archive: &str, request: &str) -> Result<(), String> {
    let _guard = WRITES.lock().map_err(|_| "History writer unavailable")?;
    open(&path())?
        .execute(
            "DELETE FROM input_requests WHERE archive=?1 AND request=?2 AND acknowledged=0",
            params![archive, request],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn acknowledge_input(archive: &str, request: &str) -> Result<(), String> {
    let _guard = WRITES.lock().map_err(|_| "History writer unavailable")?;
    open(&path())?
        .execute(
            "UPDATE input_requests SET acknowledged=1,payload=NULL WHERE archive=?1 AND request=?2",
            params![archive, request],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn first_task(archive: &str, text: &str) -> Result<(), String> {
    if !valid_id(archive) || text.len() > DRAFT_BYTES {
        return Err("Invalid task title source".into());
    }
    let _guard = WRITES
        .lock()
        .map_err(|_| "Session history writer unavailable")?;
    let conn = open(&path())?;
    conn.execute("UPDATE sessions SET title=CASE WHEN title_custom=0 AND task_titled=0 THEN ?2 ELSE title END,
      task_titled=1,updated_at=?3 WHERE id=?1",params![archive,title(text),crate::core::now_ms()]).map_err(|e|e.to_string())?;
    Ok(())
}

fn bind_native_at(path: &Path, archive: &str, cli: &str, native: &str, provenance: &str) -> Result<(), String> {
    if !valid_id(archive) || native.is_empty() || native.len() > 128
        || !native.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':')) {
        return Err("Invalid provider session identity".into());
    }
    let _guard = WRITES.lock().map_err(|_| "Session history writer unavailable")?;
    for attempt in 0..3 {
        let write = || -> Result<(), String> {
            let mut conn = open(path)?;
            conn.busy_timeout(std::time::Duration::from_millis(250)).map_err(|e|e.to_string())?;
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
            let row: Option<(String,Option<String>)> = tx.query_row("SELECT provider,native_id FROM sessions WHERE id=?1",[archive],|r|Ok((r.get(0)?,r.get(1)?)))
                .optional().map_err(|e|e.to_string())?;
            let Some((stored_provider, stored_native)) = row else { return Err("The terminal archive is not registered.".into()); };
            if stored_provider != cli || stored_native.as_deref().is_some_and(|id| !id.is_empty() && id != native) {
                return Err("The terminal archive already belongs to a different conversation.".into());
            }
            tx.execute("UPDATE sessions SET native_id=?2 WHERE id=?1",params![archive,native]).map_err(|e|e.to_string())?;
            let recorded = tx.execute("INSERT INTO continuation_bindings(archive,native_id,provenance) VALUES(?1,?2,?3)
              ON CONFLICT(archive) DO UPDATE SET provenance=CASE WHEN excluded.provenance='hook' THEN 'hook' ELSE continuation_bindings.provenance END
              WHERE continuation_bindings.native_id=excluded.native_id",params![archive,native,provenance]).map_err(|e|e.to_string())?;
            if recorded != 1 { return Err("The saved resume target names a different conversation.".into()); }
            tx.commit().map_err(|e|e.to_string())
        };
        match write() {
            Err(error) if attempt < 2 && (error.contains("locked") || error.contains("busy")) => std::thread::sleep(std::time::Duration::from_millis(25 * (attempt+1))),
            result => return result,
        }
    }
    unreachable!()
}
pub fn bind_native(archive: &str, cli: &str, native: &str) -> Result<(), String> {
    bind_native_at(&path(), archive, cli, native, "hook")
}

fn adopt_manual_at(path: &Path, archive: &str, cli: &str, native: &str, lineage: &[String]) -> Result<(), String> {
    if !valid_id(archive) || cli.is_empty() || cli.len() > 96 || native.is_empty() || native.len() > 128
        || !native.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')) {
        return Err("Invalid provider session identity".into());
    }
    let _guard = WRITES.lock().map_err(|_| "Session history writer unavailable")?;
    let mut conn = open(path)?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    let provider: Option<String> = tx.query_row("SELECT provider FROM sessions WHERE id=?1",[archive],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    let Some(provider) = provider else { return Err("The terminal archive is not registered.".into()); };
    let typed: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM continuation_bindings WHERE archive=?1 AND provenance='manual')",[archive],|r|r.get(0)).map_err(|e|e.to_string())?;
    if provider != "terminal" && !typed { return Err("The terminal archive belongs to a launched agent.".into()); }
    {
        let mut stmt = tx.prepare("SELECT id FROM sessions WHERE provider=?1 AND native_id=?2 LIMIT 1025").map_err(|e|e.to_string())?;
        let rows = stmt.query_map(params![cli,native],|r|r.get::<_,String>(0)).map_err(|e|e.to_string())?;
        for row in rows {
            let owner = row.map_err(|e|e.to_string())?;
            if owner != archive && !lineage.contains(&owner) { return Err("That conversation already belongs to another terminal.".into()); }
        }
    }
    tx.execute("UPDATE sessions SET provider=?2,native_id=?3,updated_at=?4 WHERE id=?1",params![archive,cli,native,crate::core::now_ms()]).map_err(|e|e.to_string())?;
    tx.execute("INSERT INTO continuation_bindings(archive,native_id,provenance) VALUES(?1,?2,'manual')
      ON CONFLICT(archive) DO UPDATE SET native_id=excluded.native_id,provenance='manual'",params![archive,native]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e|e.to_string())
}
pub fn adopt_manual(archive: &str, cli: &str, native: &str, lineage: &[String]) -> Result<(), String> {
    adopt_manual_at(&path(), archive, cli, native, lineage)
}
/// The conversation a running agent process was seen to hold, kept for the archive of the terminal it runs in.
/// Unlike a hook, whose sender is known only by the tile's stamp (`adopt_manual`), here the app saw the process
/// itself as that terminal's agent and read the conversation from the agent's own files. So two things are allowed
/// that a hook is refused:
/// - `typed`: the run was typed into the terminal after its launched agent had ended, or into a plain terminal. It
///   takes the archive over, with its own CLI and folder: that run is what the terminal holds now, and what it
///   comes back with.
/// - otherwise the launched agent itself moved to another conversation (its own resume or clear): the archive
///   follows it.
/// A conversation that another terminal's archive already holds is never taken.
fn witness_run_at(path: &Path, archive: &str, cli: &str, native: &str, cwd: Option<&str>, lineage: &[String], typed: bool) -> Result<(), String> {
    if !valid_id(archive) || cli.is_empty() || cli.len() > 96 || cli == "terminal" || native.is_empty() || native.len() > 128
        || !native.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')) {
        return Err("Invalid provider session identity".into());
    }
    if cwd.is_some_and(|cwd| cwd.is_empty() || cwd.len() > 32768 || cwd.chars().any(char::is_control)) {
        return Err("Invalid conversation working folder".into());
    }
    let _guard = WRITES.lock().map_err(|_| "Session history writer unavailable")?;
    let mut conn = open(path)?;
    conn.busy_timeout(std::time::Duration::from_millis(400)).map_err(|e|e.to_string())?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    let provider: Option<String> = tx.query_row("SELECT provider FROM sessions WHERE id=?1",[archive],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    let Some(provider) = provider else { return Err("The terminal archive is not registered.".into()); };
    if !typed && provider != cli { return Err("The terminal archive belongs to a different agent.".into()); }
    {
        let mut stmt = tx.prepare("SELECT id FROM sessions WHERE provider=?1 AND native_id=?2 LIMIT 1025").map_err(|e|e.to_string())?;
        let rows = stmt.query_map(params![cli,native],|r|r.get::<_,String>(0)).map_err(|e|e.to_string())?;
        for row in rows {
            let owner = row.map_err(|e|e.to_string())?;
            if owner != archive && !lineage.contains(&owner) { return Err("That conversation already belongs to another terminal.".into()); }
        }
    }
    tx.execute("UPDATE sessions SET provider=?2,native_id=?3,cwd=COALESCE(?4,cwd),updated_at=?5 WHERE id=?1",
        params![archive,cli,native,cwd.filter(|_| typed),crate::core::now_ms()]).map_err(|e|e.to_string())?;
    tx.execute("INSERT INTO continuation_bindings(archive,native_id,provenance) VALUES(?1,?2,?3)
      ON CONFLICT(archive) DO UPDATE SET provenance=CASE WHEN excluded.provenance='manual'
          OR continuation_bindings.native_id<>excluded.native_id THEN excluded.provenance ELSE continuation_bindings.provenance END,
        native_id=excluded.native_id",params![archive,native,if typed {"manual"} else {"witness"}]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e|e.to_string())
}
pub fn witness_run(archive: &str, cli: &str, native: &str, cwd: Option<&str>, lineage: &[String], typed: bool) -> Result<(), String> {
    witness_run_at(&path(), archive, cli, native, cwd, lineage, typed)
}
/// Other terminals' sessions of this CLI that started close enough to `created` to be mistaken for a run typed
/// then, for the search of that run's conversation by its start time. `false` when there are too many to tell.
pub fn launch_rivals(cli: &str, created: i64, own: &str) -> (Vec<crate::provider_history::resume::Launch>, bool) {
    use crate::provider_history::resume::Launch;
    let read = || -> Result<(Vec<Launch>, bool), String> {
        let conn = Connection::open_with_flags(path(), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?;
        conn.busy_timeout(std::time::Duration::from_millis(400)).map_err(|e|e.to_string())?;
        let mut stmt = conn.prepare("SELECT id,created_at,substr(cwd,1,32768),native_id,task_titled FROM sessions WHERE provider=?1 AND id<>?4 AND created_at BETWEEN ?2 AND ?3 LIMIT 257").map_err(|e|e.to_string())?;
        let rows = stmt.query_map(params![cli,created.saturating_sub(30000),created.saturating_add(30000),own], |r|
            Ok(Launch { archive:r.get(0)?, created:r.get(1)?, cwd:r.get(2)?, native:r.get(3)?, prompted:r.get::<_,i64>(4)? != 0 })).map_err(|e|e.to_string())?;
        let rivals = rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        let complete = rivals.len() <= 256;
        Ok((rivals, complete))
    };
    read().unwrap_or((Vec::new(), false))
}
pub(crate) fn ensure_binding_schema(dir: &Path) -> Result<(), String> {
    open(&dir.join("agent-session-history.sqlite")).map(|_| ())
}
pub fn record_resume_intent(archive: &str, cli: &str, native: &str) -> Result<(), String> {
    bind_native_at(&path(), archive, cli, native, "verified-resume")
}

pub fn continuation_resume(dir: &Path, archives: &[String], cli: &str, native: Option<&str>, cwd: &str)
    -> crate::provider_history::resume::Resolution {
    use crate::provider_history::resume::{Launch, Resolution};
    let path = dir.join("agent-session-history.sqlite");
    let read = || -> Result<(Vec<Launch>, Vec<Launch>, bool, bool), String> {
        let conn = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?;
        conn.busy_timeout(std::time::Duration::from_millis(400)).map_err(|e|e.to_string())?;
        conn.execute_batch("PRAGMA cache_size=-1024; PRAGMA mmap_size=0;").map_err(|e|e.to_string())?;
        let mut launches = Vec::new();
        let mut metadata_complete = true;
        for archive in archives.iter().rev() {
            let row = conn.query_row("SELECT provider,created_at,substr(cwd,1,32768),native_id,(task_titled<>0 OR EXISTS(SELECT 1 FROM input_requests WHERE archive=sessions.id AND acknowledged=1)) FROM sessions WHERE id=?1", [archive], |r| {
                Ok((r.get::<_,String>(0)?, Launch { archive: archive.clone(), created:r.get(1)?, cwd:r.get(2)?, native:r.get(3)?, prompted:r.get::<_,i64>(4)? != 0 }))
            }).optional().map_err(|e|e.to_string())?;
            let Some((provider, launch)) = row else { metadata_complete = false; continue };
            if provider != cli { break; }
            launches.push(launch);
        }
        let mut competitors = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let own: std::collections::HashSet<_> = launches.iter().map(|l| l.archive.as_str()).collect();
        let mut complete = launches.len() <= 64;
        if matches!(cli, "codex" | "opencode") && native.is_none() && complete {
            for launch in &launches {
                let mut stmt = conn.prepare("SELECT id,created_at,substr(cwd,1,32768),native_id,task_titled FROM sessions WHERE provider=?1 AND created_at BETWEEN ?2 AND ?3 LIMIT 257").map_err(|e|e.to_string())?;
                let rows = stmt.query_map(params![cli,launch.created.saturating_sub(30000),launch.created.saturating_add(30000)], |r|
                    Ok(Launch { archive:r.get(0)?, created:r.get(1)?, cwd:r.get(2)?, native:r.get(3)?, prompted:r.get::<_,i64>(4)? != 0 })).map_err(|e|e.to_string())?;
                for (index, row) in rows.enumerate() {
                    let row = row.map_err(|e|e.to_string())?;
                    if index >= 256 { complete = false; break; }
                    if !own.contains(row.archive.as_str()) && seen.insert(row.archive.clone()) { competitors.push(row); }
                    if competitors.len() > 256 { complete = false; break; }
                }
                if !complete { break; }
            }
        }
        Ok((launches,competitors,complete,metadata_complete))
    };
    let Ok((launches,competitors,complete,metadata_complete)) = read() else {
        return Resolution::status("missing").with_conversation_evidence(native, &[], false);
    };
    let mut resolution = crate::provider_history::resume::resolve(cli,native,cwd,&launches,&competitors,complete);
    if let (Some(archive), Some(id)) = (&resolution.matched_archive, &resolution.native) {
        if remember_discovered_native(&path,archive,cli,id,archives).is_err() { resolution = Resolution::status("ambiguous"); }
    }
    resolution.with_conversation_evidence(native, &launches, complete && metadata_complete)
}
fn remember_discovered_native(path: &Path, archive: &str, cli: &str, native: &str, lineage: &[String]) -> Result<(), String> {
    let _guard = WRITES.lock().map_err(|_| "Session history writer unavailable")?;
    let mut conn = open(path)?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    {
        let mut stmt = tx.prepare("SELECT id FROM sessions WHERE provider=?1 AND native_id=?2 LIMIT 1025").map_err(|e|e.to_string())?;
        let rows = stmt.query_map(params![cli,native], |r|r.get::<_,String>(0)).map_err(|e|e.to_string())?;
        for row in rows {
            if !lineage.contains(&row.map_err(|e|e.to_string())?) { return Err("Provider session already belongs to another terminal".into()); }
        }
    }
    let changed = tx.execute("UPDATE sessions SET native_id=?3 WHERE id=?1 AND provider=?2 AND (native_id IS NULL OR native_id='' OR native_id=?3)", params![archive,cli,native]).map_err(|e|e.to_string())?;
    if changed != 1 { return Err("Provider session binding changed during recovery".into()); }
    tx.commit().map_err(|e|e.to_string())
}

pub fn hook(archive: String, cli: String, event: &Value) -> Result<(), String> {
    if let Some(native) = event["session_id"].as_str().filter(|id| !id.contains(':') && !id.is_empty() && id.len() <= 128) {
        bind_native(&archive, &cli, native)?;
    }
    if event["hook_event_name"] == "UserPromptSubmit" {
        if let Some(text) = event["prompt"].as_str() { let _ = first_task(&archive, text); }
    }
    Ok(())
}

fn run(op: &str, input: &Value) -> Result<Value, String> {
    if op == "forSession" {
        return for_session_at(&path(), input);
    }
    if op == "list" {
        crate::session_history_migration::start();
        let mut result = list_at(&path(), input)?;
        result["importingLegacy"] = json!(crate::session_history_migration::is_running());
        return Ok(result);
    }
    let archive = id(input)?;
    match op {
        "get" => {
            let conn = open(&path())?;
            let entry = lookup(&conn, archive)?;
            let (sealed, revision): (Option<Vec<u8>>, i64) = conn
                .query_row(
                    "SELECT draft,draft_rev FROM sessions WHERE id=?1",
                    params![archive],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|e| e.to_string())?;
            let draft = sealed
                .map(|bytes| {
                    unprotect_draft(&bytes)
                        .ok_or("Saved draft could not be decrypted; it has been kept on disk")
                })
                .transpose()?
                .unwrap_or_default();
            Ok(json!({"ok":true,"entry":entry,"draft":draft,"draftRevision":revision}))
        }
        "update" => {
            let draft = input
                .get("draft")
                .map(|v| {
                    v.as_str()
                        .filter(|s| s.len() <= DRAFT_BYTES)
                        .ok_or("Invalid draft size/type")
                })
                .transpose()?;
            let sealed = draft
                .map(|s| {
                    protect_draft(s).ok_or("Draft encryption unavailable; keep the editor open")
                })
                .transpose()?;
            update_at(&path(), input, sealed.as_deref())
        }
        "forget" => {
            let _guard = WRITES
                .lock()
                .map_err(|_| "Session history writer unavailable")?;
            let conn = open(&path())?;
            lookup(&conn, archive)?;
            conn.execute("DELETE FROM sessions WHERE id=?1", params![archive])
                .map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM input_requests WHERE archive=?1", params![archive])
                .map_err(|e| e.to_string())?;
            Ok(json!({"ok":true}))
        }
        "read" => {
            lookup(&open(&path())?, archive)?;
            let max = input["maxBytes"]
                .as_u64()
                .unwrap_or(64 * 1024)
                .clamp(1024, 128 * 1024) as usize;
            let mut page = if input["tail"].as_bool() == Some(true) {
                crate::terminal_archive::read_tail(archive, input["before"].as_u64(), max)?
            } else {
                crate::terminal_archive::read(archive, input["cursor"].as_u64().unwrap_or(0), max)?
            };
            page["ok"] = json!(true);
            Ok(page)
        }
        _ => Err("Unknown session history operation".into()),
    }
}
pub fn handle(op: &str, input: &Value) -> Value {
    run(op, input).unwrap_or_else(|error| json!({"ok":false,"error":error}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn scratch() -> (PathBuf, PathBuf) {
        let root =
            std::env::temp_dir().join(format!("spale-session-history-{}", crate::core::new_uuid()));
        (root.join("history.sqlite"), root)
    }
    fn cleanup(root: &Path) {
        let root = root.canonicalize().unwrap();
        let temp = std::env::temp_dir().canonicalize().unwrap();
        assert!(
            root.starts_with(temp)
                && root
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("spale-session-history-")
        );
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn binding_is_durable_beyond_old_queue_capacity_and_conflicts_never_overwrite() {
        let (path,root)=scratch();
        for i in 0..80 {
            let archive=format!("archive-{i}");
            register_at(&path,&archive,&format!("t{i}"),"codex","Fixture","D:/fixture",i).unwrap();
            bind_native_at(&path,&archive,"codex",&format!("native-{i}"),"verified-resume").unwrap();
        }
        let db=open(&path).unwrap();
        assert_eq!(db.query_row("SELECT COUNT(*) FROM sessions WHERE native_id IS NOT NULL",[],|r|r.get::<_,i64>(0)).unwrap(),80);
        assert_eq!(db.query_row("SELECT COUNT(*) FROM continuation_bindings WHERE provenance='verified-resume'",[],|r|r.get::<_,i64>(0)).unwrap(),80);
        assert!(bind_native_at(&path,"archive-0","codex","other-id","hook").is_err());
        assert!(bind_native_at(&path,"archive-0","claude","native-0","hook").is_err());
        assert!(bind_native_at(&path,"unknown","codex","native-0","hook").is_err());
        bind_native_at(&path,"archive-0","codex","native-0","hook").unwrap();
        assert_eq!(db.query_row("SELECT native_id FROM sessions WHERE id='archive-0'",[],|r|r.get::<_,String>(0)).unwrap(),"native-0");
        assert_eq!(db.query_row("SELECT provenance FROM continuation_bindings WHERE archive='archive-0'",[],|r|r.get::<_,String>(0)).unwrap(),"hook");
        drop(db);cleanup(&root);
    }
    #[test]
    fn typed_cli_binds_its_plain_tile_but_never_a_launched_or_foreign_conversation() {
        let (path,root)=scratch();
        register_at(&path,"launched","t1","claude","Roan","D:/fixture",100).unwrap();
        bind_native_at(&path,"launched","claude","launch-conversation","hook").unwrap();
        register_at(&path,"shell","t1","terminal","Terminal","D:/fixture",200).unwrap();
        register_at(&path,"elsewhere","t2","claude","Kai","D:/fixture",300).unwrap();
        bind_native_at(&path,"elsewhere","claude","other-tile","hook").unwrap();
        let lineage=vec!["launched".to_string(),"shell".to_string()];
        let row=|id:&str| open(&path).unwrap().query_row("SELECT provider,native_id FROM sessions WHERE id=?1",[id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?))).unwrap();
        assert!(adopt_manual_at(&path,"launched","claude","typed",&lineage).is_err(),"a launched agent's archive is never rebound");
        assert!(adopt_manual_at(&path,"shell","claude","other-tile",&lineage).is_err(),"another tile's conversation is never taken");
        assert!(adopt_manual_at(&path,"shell","claude","bad:id",&lineage).is_err());
        assert_eq!(row("shell"),("terminal".into(),None));
        adopt_manual_at(&path,"shell","claude","typed-first",&lineage).unwrap();
        assert_eq!(row("shell"),("claude".into(),Some("typed-first".into())));
        adopt_manual_at(&path,"shell","claude","launch-conversation",&lineage).unwrap();
        adopt_manual_at(&path,"shell","claude","typed-second",&lineage).unwrap();
        assert_eq!(row("shell"),("claude".into(),Some("typed-second".into())));
        assert_eq!(row("launched"),("claude".into(),Some("launch-conversation".into())));
        let db=open(&path).unwrap();
        assert_eq!(db.query_row("SELECT native_id||'/'||provenance FROM continuation_bindings WHERE archive='shell'",[],|r|r.get::<_,String>(0)).unwrap(),"typed-second/manual");
        drop(db);cleanup(&root);
    }
    #[test]
    fn a_run_seen_in_a_terminal_is_kept_for_it_and_never_taken_from_another() {
        let (path,root)=scratch();
        register_at(&path,"launched","t1","claude","Roan","D:/fixture",100).unwrap();
        register_at(&path,"elsewhere","t2","claude","Kai","D:/fixture",300).unwrap();
        bind_native_at(&path,"elsewhere","claude","other-tile","hook").unwrap();
        let lineage=vec!["launched".to_string()];
        let row=|id:&str| open(&path).unwrap().query_row("SELECT provider,native_id,cwd FROM sessions WHERE id=?1",[id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?))).unwrap();
        let bound=|id:&str| open(&path).unwrap().query_row("SELECT native_id||'/'||provenance FROM continuation_bindings WHERE archive=?1",[id],|r|r.get::<_,String>(0)).unwrap();
        // The launched agent's own conversation, learned without a hook, and followed when that agent moves on.
        witness_run_at(&path,"launched","claude","first",Some("E:/elsewhere"),&lineage,false).unwrap();
        assert_eq!(row("launched"),("claude".into(),Some("first".into()),"D:/fixture".into()),"a launched agent keeps the folder it was started in");
        assert_eq!(bound("launched"),"first/witness");
        bind_native_at(&path,"launched","claude","first","hook").unwrap();
        witness_run_at(&path,"launched","claude","first",None,&lineage,false).unwrap();
        assert_eq!(bound("launched"),"first/hook","seeing the same conversation again changes nothing");
        witness_run_at(&path,"launched","claude","after-clear",None,&lineage,false).unwrap();
        assert_eq!(bound("launched"),"after-clear/witness");
        assert!(witness_run_at(&path,"launched","codex","codex-run",None,&lineage,false).is_err(),"another CLI is not the launched agent");
        assert!(witness_run_at(&path,"launched","claude","other-tile",None,&lineage,false).is_err(),"another terminal's conversation is never taken");
        assert_eq!(row("launched").1,Some("after-clear".into()));
        // A run typed after that agent ended takes the archive over: its CLI, its conversation, its folder.
        witness_run_at(&path,"launched","codex","typed-codex",Some("E:/elsewhere"),&lineage,true).unwrap();
        assert_eq!(row("launched"),("codex".into(),Some("typed-codex".into()),"E:/elsewhere".into()));
        assert_eq!(bound("launched"),"typed-codex/manual");
        witness_run_at(&path,"launched","claude","typed-claude",Some("F:/third"),&lineage,true).unwrap();
        assert_eq!(row("launched"),("claude".into(),Some("typed-claude".into()),"F:/third".into()));
        assert!(witness_run_at(&path,"launched","claude","other-tile",Some("F:/third"),&lineage,true).is_err());
        assert!(witness_run_at(&path,"launched","claude","bad:id",None,&lineage,true).is_err());
        assert!(witness_run_at(&path,"launched","terminal","x",None,&lineage,true).is_err());
        assert!(witness_run_at(&path,"launched","claude","x",Some("C:/a\nb"),&lineage,true).is_err());
        assert!(witness_run_at(&path,"absent","claude","x",None,&lineage,true).is_err());
        assert_eq!(row("launched").1,Some("typed-claude".into()));
        assert_eq!(row("elsewhere"),("claude".into(),Some("other-tile".into()),"D:/fixture".into()));
        cleanup(&root);
    }
    #[test]
    fn conversation_evidence_reads_only_complete_lineage_metadata_and_acknowledged_input() {
        let (_, root) = scratch();
        let path = root.join("agent-session-history.sqlite");
        let provider = "fixture-cli";
        register_at(&path, "older", "t1", provider, "Agent", "D:/fixture", 100).unwrap();
        register_at(&path, "newer", "t2", provider, "Agent", "D:/fixture", 200).unwrap();
        let lineage = vec!["older".into(), "newer".into()];
        let evidence = |archives: &[String]| continuation_resume(&root, archives, provider, None, "D:/fixture").conversation_evidence;
        assert_eq!(evidence(&lineage), Some("unknown"));
        assert_eq!(evidence(&[]), None);
        assert_eq!(evidence(&["older".into(), "unavailable".into(), "newer".into()]), None);
        let db = open(&path).unwrap();
        db.execute("INSERT INTO input_requests(archive,request,digest,acknowledged) VALUES('older','fixture',x'00',0)", []).unwrap();
        assert_eq!(evidence(&lineage), Some("unknown"), "unqueued/unacknowledged drafts do not prove a conversation");
        db.execute("UPDATE input_requests SET acknowledged=1 WHERE archive='older'", []).unwrap();
        assert_eq!(evidence(&lineage), Some("recorded"), "an older accepted GUI input survives newer empty generations");
        db.execute("DELETE FROM input_requests", []).unwrap();
        db.execute("UPDATE sessions SET task_titled=1 WHERE id='older'", []).unwrap();
        assert_eq!(evidence(&lineage), Some("recorded"));
        db.execute("UPDATE sessions SET task_titled=0,native_id='exact-fixture-id' WHERE id='older'", []).unwrap();
        assert_eq!(evidence(&lineage), Some("recorded"));
        drop(db);
        cleanup(&root);
    }
    #[test]
    fn conversation_evidence_keeps_known_native_failure_when_catalog_is_unavailable() {
        let (_, root) = scratch();
        let lineage = vec!["missing-archive".into()];
        let unknown = continuation_resume(&root, &lineage, "fixture-cli", None, "D:/fixture");
        assert_eq!(unknown.status, "missing");
        assert_eq!(unknown.conversation_evidence, None);
        let known = continuation_resume(&root, &lineage, "fixture-cli", Some("exact-fixture-id"), "D:/fixture");
        assert_eq!(known.status, "missing");
        assert_eq!(known.conversation_evidence, Some("recorded"));
        assert!(!root.exists(), "read-only failure must not create a catalog");
    }
    #[test]
    fn metadata_recovery_binding_is_idempotent_and_never_overwrites_hook_or_other_terminal() {
        let (path, root) = scratch();
        register_at(&path,"original","t1","codex","Cy","D:/fixture",100).unwrap();
        register_at(&path,"other","t2","codex","Other","D:/fixture",110).unwrap();
        let mine = vec!["original".to_string()];
        remember_discovered_native(&path,"original","codex","verified-id",&mine).unwrap();
        remember_discovered_native(&path,"original","codex","verified-id",&mine).unwrap();
        assert!(remember_discovered_native(&path,"other","codex","verified-id",&["other".into()]).is_err());
        assert!(remember_discovered_native(&path,"original","codex","replacement-id",&mine).is_err());
        assert!(remember_discovered_native(&path,"absent","codex","new-id",&mine).is_err());
        let db=open(&path).unwrap();
        let original:String=db.query_row("SELECT native_id FROM sessions WHERE id='original'",[],|r|r.get(0)).unwrap();
        let other:Option<String>=db.query_row("SELECT native_id FROM sessions WHERE id='other'",[],|r|r.get(0)).unwrap();
        assert_eq!(original,"verified-id"); assert_eq!(other,None); drop(db);
        cleanup(&root);
    }
    #[test]
    fn opencode_discovery_claim_is_durable_and_cannot_steal_another_archive() {
        let (path,root)=scratch();
        register_at(&path,"oc-original","t1","opencode","Cleo","D:/fixture",100).unwrap();
        register_at(&path,"oc-other","t2","opencode","Other","D:/fixture",110).unwrap();
        remember_discovered_native(&path,"oc-original","opencode","ses_exact",&["oc-original".into()]).unwrap();
        assert!(remember_discovered_native(&path,"oc-other","opencode","ses_exact",&["oc-other".into()]).is_err());
        assert!(remember_discovered_native(&path,"oc-original","opencode","ses_replacement",&["oc-original".into()]).is_err());
        let db=open(&path).unwrap();
        let id:String=db.query_row("SELECT native_id FROM sessions WHERE id='oc-original'",[],|r|r.get(0)).unwrap();
        let other:Option<String>=db.query_row("SELECT native_id FROM sessions WHERE id='oc-other'",[],|r|r.get(0)).unwrap();
        assert_eq!(id,"ses_exact");assert_eq!(other,None);drop(db);cleanup(&root);
    }
    #[test]
    fn exact_session_lookup_survives_restart_without_reusing_another_archive() {
        let (path, root) = scratch();
        register_at(
            &path,
            "first-archive",
            "t1",
            "codex",
            "Same name",
            "D:/first",
            100,
        )
        .unwrap();
        register_at(
            &path,
            "later-archive",
            "t1",
            "codex",
            "Same name",
            "D:/second",
            900,
        )
        .unwrap();
        register_at(
            &path,
            "other-terminal",
            "t2",
            "codex",
            "Same name",
            "D:/first",
            110,
        )
        .unwrap();
        let query =
            json!({"sessionId":"t1","provider":"codex","createdAfter":90,"createdBefore":200});
        assert_eq!(
            for_session_at(&path, &query).unwrap()["entry"]["id"],
            "first-archive"
        );
        assert_eq!(
            for_session_at(&path, &query).unwrap()["entry"]["cwd"],
            "D:/first"
        );
        assert!(for_session_at(
            &path,
            &json!({"sessionId":"t1","provider":"claude","createdAfter":90,"createdBefore":200})
        )
        .unwrap()
        .get("entry")
        .is_none());
        assert!(for_session_at(
            &path,
            &json!({"sessionId":"t1","provider":"codex","createdAfter":90,"createdBefore":1000})
        )
        .is_err());
        assert!(for_session_at(&path, &json!({"sessionId":"t1","provider":"codex"})).is_err());
        assert!(for_session_at(
            &path,
            &json!({"sessionId":"t1","provider":"codex","createdAfter":200,"createdBefore":90})
        )
        .is_err());
        let conn = open(&path).unwrap();
        conn.execute(
            "UPDATE sessions SET native_id='native-first' WHERE id='first-archive'",
            [],
        )
        .unwrap();
        let mut scoped = query.clone();
        scoped["cwd"] = json!("d:/FIRST");
        scoped["nativeSessionId"] = json!("native-first");
        assert_eq!(
            for_session_at(&path, &scoped).unwrap()["entry"]["id"],
            "first-archive"
        );
        scoped["nativeSessionId"] = json!("native-other");
        assert!(for_session_at(&path, &scoped)
            .unwrap()
            .get("entry")
            .is_none());
        scoped["nativeSessionId"] = json!("native-first");
        scoped["cwd"] = json!("D:/second");
        assert!(for_session_at(&path, &scoped)
            .unwrap()
            .get("entry")
            .is_none());
        scoped["nativeSessionId"] = json!("");
        assert!(for_session_at(&path, &scoped).is_err());
        let plan: String = conn.query_row("EXPLAIN QUERY PLAN SELECT id FROM sessions WHERE session_id='t1' AND created_at>=90 AND created_at<=200", [], |row| row.get(3)).unwrap();
        assert!(plan.contains("session_identity_time"), "{plan}");
        drop(conn);
        cleanup(&root);
    }
    #[test]
    fn missing_native_hook_uses_unique_complete_launch_scope_without_binding_it() {
        let (path, root) = scratch();
        register_at(
            &path,
            "legacy-codex",
            "t34",
            "codex",
            "Builder",
            "D:/fixture",
            100,
        )
        .unwrap();
        let query = json!({"sessionId":"t34","provider":"codex","createdAfter":90,"createdBefore":200,
            "cwd":"d:/FIXTURE","nativeSessionId":"known-swarm-provider-session"});
        let result = for_session_at(&path, &query).unwrap();
        assert_eq!(result["matchKind"], "launch-metadata");
        assert_eq!(result["entry"]["id"], "legacy-codex");
        assert!(result["entry"]["nativeSessionId"].is_null());
        let db = open(&path).unwrap();
        let native: Option<String> = db
            .query_row(
                "SELECT native_id FROM sessions WHERE id='legacy-codex'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            native.is_none(),
            "read-only archive matching must never manufacture a native conversation binding"
        );
        for (field, value) in [
            ("sessionId", json!("t35")),
            ("provider", json!("claude")),
            ("cwd", json!("D:/elsewhere")),
            ("createdAfter", json!(101)),
            ("createdBefore", json!(99)),
        ] {
            let mut bad = query.clone();
            bad[field] = value;
            assert!(
                for_session_at(&path, &bad).unwrap()["entry"].is_null(),
                "{field} must remain exact"
            );
        }
        let mut no_folder = query.clone();
        no_folder.as_object_mut().unwrap().remove("cwd");
        assert!(
            for_session_at(&path, &no_folder).unwrap()["entry"].is_null(),
            "missing native ID cannot relax missing folder scope"
        );
        db.execute(
            "UPDATE sessions SET native_id='' WHERE id='legacy-codex'",
            [],
        )
        .unwrap();
        assert_eq!(
            for_session_at(&path, &query).unwrap()["matchKind"],
            "launch-metadata"
        );
        drop(db);
        cleanup(&root);
    }

    #[test]
    fn missing_hook_fallback_rejects_conflict_ambiguity_and_preserves_strict_native_match() {
        let (path, root) = scratch();
        register_at(&path, "first", "t34", "codex", "Builder", "D:/fixture", 100).unwrap();
        let query = json!({"sessionId":"t34","provider":"codex","createdAfter":90,"createdBefore":200,
            "cwd":"D:/fixture","nativeSessionId":"requested-native"});
        let db = open(&path).unwrap();
        db.execute(
            "UPDATE sessions SET native_id='other-native' WHERE id='first'",
            [],
        )
        .unwrap();
        assert!(
            for_session_at(&path, &query).unwrap()["entry"].is_null(),
            "a conflicting hook is never ignored"
        );
        register_at(
            &path,
            "second",
            "t34",
            "codex",
            "Builder",
            "D:/fixture",
            110,
        )
        .unwrap();
        assert!(
            for_session_at(&path, &query).is_err(),
            "one unbound plus one conflicting candidate is ambiguous"
        );
        db.execute("UPDATE sessions SET native_id=NULL WHERE id='first'", [])
            .unwrap();
        assert!(
            for_session_at(&path, &query).is_err(),
            "two missing-hook candidates never choose newest"
        );
        db.execute(
            "UPDATE sessions SET native_id='requested-native' WHERE id='first'",
            [],
        )
        .unwrap();
        let exact = for_session_at(&path, &query).unwrap();
        assert_eq!(exact["entry"]["id"], "first");
        assert_eq!(exact["entry"]["nativeSessionId"], "requested-native");
        assert!(
            exact["matchKind"].is_null(),
            "a proven native match keeps the original strict path"
        );
        drop(db);
        cleanup(&root);
    }

    #[test]
    #[ignore]
    fn inspect_readonly_legacy_swarm_archive_matches() {
        let file = std::env::var_os("SPALE_SESSION_MATCH_PROBE").expect("metadata fixture path");
        let fixture: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        let db = Connection::open_with_flags(
            fixture["database"].as_str().unwrap(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        db.busy_timeout(std::time::Duration::from_secs(2)).unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let input = &case["input"];
            let result = find_session(
                &db,
                input["sessionId"].as_str().unwrap(),
                input["createdAfter"].as_i64().unwrap(),
                input["createdBefore"].as_i64().unwrap(),
                input["provider"].as_str().unwrap(),
                input["nativeSessionId"].as_str(),
                input["cwd"].as_str(),
            )
            .unwrap();
            assert_eq!(result["entry"]["id"], case["expectedArchive"]);
            assert_eq!(result["matchKind"], "launch-metadata");
            assert!(result["entry"]["nativeSessionId"].is_null());
            println!(
                "matched {} with launch-metadata; native ID remains unbound",
                case["expectedArchive"].as_str().unwrap()
            );
        }
    }

    #[test]
    fn paged_metadata_survives_restart_and_runtime_id_reuse() {
        let (path, root) = scratch();
        for n in 0..83 {
            register_at(
                &path,
                &format!("archive-{n}"),
                "t1",
                if n % 2 == 0 { "codex" } else { "custom-cli" },
                "hello",
                "D:/p",
                n,
            )
            .unwrap();
        }
        let first = list_at(&path, &json!({"limit":40})).unwrap();
        assert_eq!(first["entries"].as_array().unwrap().len(), 40);
        assert_eq!(first["more"], true);
        let second = list_at(&path, &json!({"before":first["nextBefore"],"limit":40})).unwrap();
        assert_ne!(first["entries"][0]["id"], second["entries"][0]["id"]);
        let third = list_at(&path, &json!({"before":second["nextBefore"]})).unwrap();
        assert_eq!(third["entries"].as_array().unwrap().len(), 3);
        assert_eq!(third["more"], false);
        assert_eq!(
            list_at(&path, &json!({"cwd":"D:/other"})).unwrap()["entries"],
            json!([])
        );
        cleanup(&root);
    }
    #[test]
    fn names_modes_and_sealed_drafts_are_transactional_and_do_not_copy_output() {
        let (path, root) = scratch();
        register_at(&path, "archive-1", "t1", "claude", "Initial", "D:/p", 1).unwrap();
        update_at(
            &path,
            &json!({"id":"archive-1","title":"My work","mode":"gui","draftRevision":0}),
            Some(b"sealed-fixture"),
        )
        .unwrap();
        let conn = open(&path).unwrap();
        let entry = lookup(&conn, "archive-1").unwrap();
        assert_eq!(entry["title"], "My work");
        assert_eq!(entry["mode"], "gui");
        assert!(update_at(
            &path,
            &json!({"id":"archive-1","title":"Oops","mode":"unsafe"}),
            Some(b"overwrite")
        )
        .is_err());
        assert_eq!(lookup(&conn, "archive-1").unwrap()["title"], "My work");
        let draft: Vec<u8> = conn
            .query_row("SELECT draft FROM sessions WHERE id='archive-1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(draft, b"sealed-fixture");
        let tables:i64=conn.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",[],|r|r.get(0)).unwrap();
        assert_eq!(tables, 3);
        drop(conn);
        cleanup(&root);
    }
    #[test]
    fn paths_and_hostile_metadata_are_never_executable() {
        for id in ["../outside", "a/b", "a\\b", "", "a.act", "%2e%2e"] {
            assert!(!valid_id(id));
        }
        let (path, root) = scratch();
        register_at(
            &path,
            "safe-id",
            "t1",
            "custom-cli",
            "<img onerror=run()>\u{1b}",
            "D:/p",
            1,
        )
        .unwrap();
        let page = list_at(&path, &json!({})).unwrap();
        assert_eq!(page["entries"][0]["title"], "<img onerror=run()>");
        assert!(list_at(&path, &json!({"before":"0 OR 1=1"})).is_err());
        assert!(update_at(&path, &json!({"id":"../safe-id"}), None).is_err());
        cleanup(&root);
    }
    #[cfg(windows)]
    #[test]
    fn drafts_are_user_protected_and_tampering_fails_closed() {
        for value in [
            "",
            "private message\nsecond line",
            "\u{043f}\u{0440}\u{0438}\u{0432}\u{0435}\u{0442}",
        ] {
            let sealed = protect_draft(value).unwrap();
            assert_eq!(unprotect_draft(&sealed).as_deref(), Some(value));
            let mut changed = sealed.clone();
            let last = changed.len() - 1;
            changed[last] ^= 1;
            assert!(unprotect_draft(&changed).is_none());
        }
        assert!(unprotect_draft(b"plain text").is_none());
    }

    #[test]
    fn legacy_import_keeps_richer_metadata_and_does_not_sort_old_work_as_new() {
        let (path, root) = scratch();
        register_at(&path, "new-archive", "t1", "codex", "Current", "D:/p", 900).unwrap();
        register_at(&path, "old-archive", "t1", "terminal", "Old", "", 10).unwrap();
        register_at(&path, "new-archive", "t1", "terminal", "Legacy", "", 1).unwrap();
        let page = list_at(&path, &json!({"limit":1})).unwrap();
        assert_eq!(page["entries"][0]["id"], "new-archive");
        assert_eq!(page["entries"][0]["provider"], "codex");
        assert_eq!(page["entries"][0]["cwd"], "D:/p");
        assert_eq!(
            list_at(&path, &json!({"before":page["nextBefore"]})).unwrap()["entries"][0]["id"],
            "old-archive"
        );
        cleanup(&root);
    }
    #[test]
    fn concurrent_draft_writers_cannot_overwrite_each_other() {
        let (path, root) = scratch();
        register_at(&path, "draft-cas", "t1", "custom", "Work", "D:/p", 1).unwrap();
        let first = update_at(
            &path,
            &json!({"id":"draft-cas","draftRevision":0}),
            Some(b"first-window"),
        )
        .unwrap();
        assert_eq!(first["draftRevision"], 1);
        assert!(update_at(
            &path,
            &json!({"id":"draft-cas","draftRevision":0}),
            Some(b"stale-window")
        )
        .is_err());
        let conn = open(&path).unwrap();
        let saved: Vec<u8> = conn
            .query_row("SELECT draft FROM sessions WHERE id='draft-cas'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(saved, b"first-window");
        drop(conn);
        assert_eq!(
            update_at(
                &path,
                &json!({"id":"draft-cas","draftRevision":1}),
                Some(b"newer")
            )
            .unwrap()["draftRevision"],
            2
        );
        cleanup(&root);
    }
}
