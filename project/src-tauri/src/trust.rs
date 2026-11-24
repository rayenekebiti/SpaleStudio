use crate::core;
use crate::data::{read_uid, write_uid, UID_SCOPE};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::Path;
use std::sync::Mutex;

const DIALOG_APPROVED_MAX: usize = 256;
static DIALOG_APPROVED: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

fn resolved(path: &str) -> String {
    core::real_resolve_public(path).to_string_lossy().to_string()
}

fn contains(outer: &str, inner: &str) -> bool {
    core::contains_public(Path::new(outer), Path::new(inner))
}

pub fn is_drive_root_or_home(target: &str) -> bool {
    let norm = core::real_resolve_public(target);
    let s = norm.to_string_lossy().to_string();
    if s.is_empty() {
        return true;
    }
    if norm.parent().is_none() {
        return true;
    }
    let unc = s.replace('/', "\\");
    if let Some(rest) = unc.strip_prefix("\\\\") {
        let parts: Vec<&str> = rest.trim_end_matches('\\').split('\\').filter(|p| !p.is_empty()).collect();
        if parts.len() <= 2 {
            return true;
        }
    }
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    if !home.is_empty() {
        let home_r = resolved(&home);
        if s.eq_ignore_ascii_case(&home_r) {
            return true;
        }
        if let Some(parent) = Path::new(&home_r).parent() {
            if s.eq_ignore_ascii_case(&parent.to_string_lossy()) {
                return true;
            }
        }
    }
    for var in [
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramData",
        "SystemRoot",
        "windir",
        "ProgramFiles",
        "ProgramFiles(x86)",
    ] {
        let Ok(raw) = std::env::var(var) else { continue };
        if raw.is_empty() {
            continue;
        }
        if contains(&resolved(&raw), &s) {
            return true;
        }
    }
    false
}

pub fn note_dialog_approved(target: &str) {
    if target.is_empty() || target.contains('\0') {
        return;
    }
    let canonical = resolved(target);
    let mut set = DIALOG_APPROVED.lock().unwrap();
    if set.iter().any(|p| p.eq_ignore_ascii_case(&canonical)) {
        return;
    }
    if set.len() >= DIALOG_APPROVED_MAX {
        set.pop_front();
    }
    set.push_back(canonical);
}

pub fn is_dialog_approved(target: &str) -> bool {
    if target.is_empty() || target.contains('\0') {
        return false;
    }
    let set = DIALOG_APPROVED.lock().unwrap();
    if set.is_empty() {
        return false;
    }
    let r = resolved(target);
    if contains(&resolved(&core::user_data_path().to_string_lossy()), &r) {
        return false;
    }
    set.iter().any(|picked| {
        if is_drive_root_or_home(picked) {
            picked.eq_ignore_ascii_case(&r)
        } else {
            contains(picked, &r)
        }
    })
}


fn read_always_trust(conn: &rusqlite::Connection) -> bool {
    conn.query_row("SELECT always_trust FROM trust_preferences WHERE id = 1", [], |r| r.get::<_, bool>(0))
        .unwrap_or(false)
}

fn write_always_trust(conn: &rusqlite::Connection, enabled: bool) -> rusqlite::Result<usize> {
    conn.execute(
        "INSERT INTO trust_preferences (id, always_trust) VALUES (1, ?1)
         ON CONFLICT(id) DO UPDATE SET always_trust = excluded.always_trust",
        [enabled],
    )
}

pub fn always_trust() -> bool {
    core::db_open().is_some_and(|conn| read_always_trust(&conn))
}

pub fn set_always_trust(enabled: bool) -> Value {
    json!({ "ok": core::db_write(|conn| write_always_trust(conn, enabled)).is_some() })
}

pub fn load_folders() -> Value {
    let uid = read_uid();
    let Some(conn) = core::db_open() else { return json!([]) };
    let Ok(mut stmt) = conn.prepare(&format!(
        "SELECT folder_path, trust_level, indicators, trusted_at \
         FROM trusted_folders WHERE {UID_SCOPE} ORDER BY id"
    )) else {
        return json!([]);
    };
    let mut out = Vec::new();
    if let Ok(mut rs) = stmt.query([uid]) {
        while let Ok(Some(r)) = rs.next() {
            let path: String = r.get(0).unwrap_or_default();
            let level: String = r.get(1).unwrap_or_default();
            let indicators: String = r.get(2).unwrap_or_default();
            let trusted_at: String = r.get(3).unwrap_or_default();
            out.push(json!({
                "path": path,
                "level": level,
                "indicators": serde_json::from_str::<Value>(&indicators).unwrap_or_else(|_| json!([])),
                "trustedAt": core::epoch_ms_public(&trusted_at),
            }));
        }
    }
    Value::Array(out)
}

pub fn remove_folder(folder: &str) -> Value {
    {
        let uid = read_uid();
        core::db_write(|c| {
            c.execute(
                &format!("DELETE FROM trusted_folders WHERE {UID_SCOPE} AND folder_path = ?2"),
                rusqlite::params![uid, folder],
            )
        });
    }
    Value::Null
}

pub enum Verdict {
    Allow,
    Ask { resolved: String, level: String },
    Refuse(&'static str),
}


fn covers(roots: &[String], resolved_target: &str) -> bool {
    roots.iter().any(|root| contains(&resolved(root), resolved_target))
}

fn covered_by_trusted_root(resolved_target: &str) -> bool {
    let user_data = resolved(&core::user_data_path().to_string_lossy());
    if contains(&user_data, resolved_target) {
        return false;
    }
    let uid = read_uid();
    let Some(conn) = core::db_open() else { return false };
    let roots: Vec<String> = match conn.prepare(&format!(
        "SELECT folder_path FROM trusted_folders WHERE {UID_SCOPE} AND trust_level = 'trusted'"
    )) {
        Ok(mut stmt) => match stmt.query_map([uid], |r| r.get::<_, String>(0)) {
            Ok(rows) => rows.filter_map(|r| r.ok()).collect(),
            Err(_) => return false,
        },
        Err(_) => return false,
    };
    covers(&roots, resolved_target)
}

static PENDING_ASKS: Mutex<Option<std::collections::HashMap<String, Vec<Value>>>> = Mutex::new(None);

pub fn queue_ask(resolved_path: &str, ticket: Value) -> bool {
    let mut guard = PENDING_ASKS.lock().unwrap();
    let map = guard.get_or_insert_with(std::collections::HashMap::new);
    match map.get_mut(resolved_path) {
        Some(list) => {
            list.push(ticket);
            false
        }
        None => {
            map.insert(resolved_path.to_string(), vec![ticket]);
            true
        }
    }
}

pub fn drain_asks(resolved_path: &str) -> Vec<Value> {
    let mut guard = PENDING_ASKS.lock().unwrap();
    match guard.as_mut().and_then(|m| m.remove(resolved_path)) {
        Some(list) => list,
        None => Vec::new(),
    }
}

pub fn assess(folder: &str, level: &str) -> Verdict {
    assess_with_preference(folder, level, always_trust())
}

fn assess_with_preference(folder: &str, level: &str, auto_trust: bool) -> Verdict {
    if folder.is_empty() || folder.contains('\0') {
        return Verdict::Refuse("invalid");
    }
    let level = if level == "read-only" { "read-only" } else { "trusted" };

    let r = resolved(folder);
    if r.is_empty() || !Path::new(&r).is_dir() {
        return Verdict::Refuse("invalid");
    }

    if already_trusted(folder) {
        return Verdict::Allow;
    }
    if is_drive_root_or_home(&r) {
        return Verdict::Refuse("unsafe-root");
    }
    if contains(&resolved(&core::user_data_path().to_string_lossy()), &r) {
        return Verdict::Refuse("unsafe-root");
    }
    if auto_trust {
        return Verdict::Allow;
    }
    if is_dialog_approved(&r) {
        return Verdict::Allow;
    }
    if covered_by_trusted_root(&r) {
        return Verdict::Allow;
    }
    Verdict::Ask { resolved: r, level: level.to_string() }
}

fn already_trusted(folder: &str) -> bool {
    let uid = read_uid();
    let Some(conn) = core::db_open() else { return false };
    conn.query_row(
        &format!("SELECT 1 FROM trusted_folders WHERE {UID_SCOPE} AND folder_path = ?2"),
        rusqlite::params![uid, folder],
        |_| Ok(()),
    )
    .is_ok()
}

pub fn write(folder: &str, level: &str, indicators: &Value) -> Value {
    write_with_preference(folder, level, indicators, false)
}

pub fn write_with_preference(folder: &str, level: &str, indicators: &Value, remember: bool) -> Value {
    let uid = write_uid();
    let level = if level == "read-only" { "read-only" } else { "trusted" };
    let safe: Vec<&str> = indicators
        .as_array()
        .map(|a| a.iter().filter_map(|i| i.as_str()).collect())
        .unwrap_or_default();
    let ok = core::db_write(|c| {
        let transaction = c.unchecked_transaction()?;
        transaction.execute(
            "INSERT INTO trusted_folders (user_id, folder_path, trust_level, indicators, trusted_at) \
             VALUES (?1, ?2, ?3, ?4, datetime('now')) \
             ON CONFLICT(user_id, folder_path) DO UPDATE SET \
               trust_level = excluded.trust_level, \
               indicators = excluded.indicators, \
               trusted_at = datetime('now')",
            rusqlite::params![uid, folder, level, json!(safe).to_string()],
        )?;
        if remember && level == "trusted" {
            write_always_trust(&transaction, true)?;
        }
        transaction.commit()
    })
    .is_some();
    if ok {
        json!({ "ok": true, "alwaysTrust": always_trust() })
    } else {
        json!({ "ok": false, "reason": "invalid" })
    }
}

#[cfg(test)]
pub fn approved_guard() -> std::sync::MutexGuard<'static, ()> {
    static GATE: Mutex<()> = Mutex::new(());
    GATE.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn always_trust_defaults_off_and_can_be_saved_and_disabled() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        assert!(!read_always_trust(&conn), "missing storage never opts in");
        conn.execute_batch("CREATE TABLE trust_preferences (id INTEGER PRIMARY KEY, always_trust INTEGER NOT NULL)").unwrap();
        assert!(!read_always_trust(&conn));
        write_always_trust(&conn, true).unwrap();
        assert!(read_always_trust(&conn));
        write_always_trust(&conn, false).unwrap();
        assert!(!read_always_trust(&conn));
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM trust_preferences", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    }

    #[test]
    fn always_trust_skips_future_questions_but_keeps_path_restrictions() {
        let _serial = approved_guard();
        let project = std::env::temp_dir().join(format!("spale-trust-future-{}", std::process::id()));
        std::fs::create_dir_all(&project).unwrap();
        let path = project.to_string_lossy();
        let cwd = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).to_string_lossy();
        assert!(matches!(assess_with_preference(&cwd, "trusted", true), Verdict::Allow));
        for path in ["".to_string(), "C:\\".to_string(), std::env::var("USERPROFILE").unwrap(),
            core::user_data_path().to_string_lossy().to_string(), format!("{path}/missing")] {
            assert!(matches!(assess_with_preference(&path, "trusted", true), Verdict::Refuse(_)), "{path}");
        }
        std::fs::remove_dir(&project).unwrap();
    }

    #[test]
    fn the_places_that_must_never_be_a_trust_root() {
        assert!(is_drive_root_or_home(r"C:\"));
        assert!(is_drive_root_or_home(r"\\server\share"));
        assert!(is_drive_root_or_home(r"\\server\share\"));
        let home = std::env::var("USERPROFILE").unwrap();
        assert!(is_drive_root_or_home(&home), "home itself");
        assert!(is_drive_root_or_home(&format!(r"{home}\..")), "the folder above home");
        let appdata = std::env::var("APPDATA").unwrap();
        assert!(is_drive_root_or_home(&appdata));
        assert!(is_drive_root_or_home(&format!(r"{appdata}\Microsoft\Windows\Start Menu")));
        let windir = std::env::var("SystemRoot").unwrap();
        assert!(is_drive_root_or_home(&format!(r"{windir}\Temp")), "no door beside the wall");

        assert!(!is_drive_root_or_home(&format!(r"{home}\Documents")));
        assert!(!is_drive_root_or_home(&format!(r"{home}\code\thing")));
    }

    #[test]
    fn a_dialog_pick_approves_its_descendants_but_a_root_pick_does_not() {
        let _serial = approved_guard();
        DIALOG_APPROVED.lock().unwrap().clear();
        let home = std::env::var("USERPROFILE").unwrap();
        let picked = format!(r"{home}\Documents");
        note_dialog_approved(&picked);
        assert!(is_dialog_approved(&picked));
        assert!(is_dialog_approved(&format!(r"{picked}\some\deep\file.txt")));
        assert!(!is_dialog_approved(&format!(r"{home}\Desktop")));

        DIALOG_APPROVED.lock().unwrap().clear();
        note_dialog_approved(r"C:\");
        assert!(!is_dialog_approved(r"C:\Windows\System32"));

        DIALOG_APPROVED.lock().unwrap().clear();
    }

    #[test]
    fn our_own_profile_is_never_approved_however_it_was_picked() {
        let _serial = approved_guard();
        DIALOG_APPROVED.lock().unwrap().clear();
        let udata = core::user_data_path().to_string_lossy().to_string();
        note_dialog_approved(&udata);
        assert!(!is_dialog_approved(&udata));
        assert!(!is_dialog_approved(&format!(r"{udata}\secure.enc")));
        DIALOG_APPROVED.lock().unwrap().clear();
    }

    #[test]
    fn a_trusted_root_covers_its_subfolders_but_a_read_only_one_covers_nothing() {
        let home = std::env::var("USERPROFILE").unwrap();
        let roots = vec![format!(r"{home}\Documents")];
        assert!(covers(&roots, &resolved(&format!(r"{home}\Documents\pair-live2"))));
        assert!(covers(&roots, &resolved(&format!(r"{home}\Documents"))), "the root itself");
        assert!(covers(&roots, &resolved(&format!(r"{home}\DOCUMENTS\deep\er"))), "case-insensitive");
        assert!(!covers(&roots, &resolved(&format!(r"{home}\Desktop\x"))));
    }

    #[test]
    fn identical_asks_share_one_dialog_and_one_answer() {
        let key = r"D:\probe\ask-dedupe";
        assert!(drain_asks(key).is_empty(), "clean slate");
        assert!(queue_ask(key, json!({ "id": "a" })), "the first ask shows the window");
        assert!(!queue_ask(key, json!({ "id": "b" })), "the second rides along");
        assert!(!queue_ask(key, json!({ "id": "c" })));
        let drained = drain_asks(key);
        assert_eq!(drained.len(), 3);
        assert_eq!(drained[0]["id"], "a");
        assert_eq!(drained[2]["id"], "c");
        assert!(queue_ask(key, json!({ "id": "d" })), "after the answer, a fresh ask is a fresh window");
        drain_asks(key);
    }

    #[test]
    fn the_approved_set_is_bounded() {
        let _serial = approved_guard();
        DIALOG_APPROVED.lock().unwrap().clear();
        for i in 0..(DIALOG_APPROVED_MAX + 20) {
            note_dialog_approved(&format!(r"D:\probe\{i}"));
        }
        assert_eq!(DIALOG_APPROVED.lock().unwrap().len(), DIALOG_APPROVED_MAX);
        DIALOG_APPROVED.lock().unwrap().clear();
    }
}
