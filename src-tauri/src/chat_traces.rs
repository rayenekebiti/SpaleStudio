use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{fs, io::{BufRead, BufReader, Read, Write}, path::{Path, PathBuf}};

const HEADER_LIMIT: u64 = 256 * 1024;

fn index(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_secs(2)).map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS traces(token TEXT PRIMARY KEY, thread TEXT NOT NULL, root TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS traces_thread ON traces(thread);").map_err(|e| e.to_string())?;
    Ok(conn)
}

#[cfg(not(test))]
pub fn registry_path() -> PathBuf { crate::core::user_data_path().join("chat-trace-index.sqlite") }

fn plain_file(path: &Path) -> Result<fs::Metadata, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    let linked = metadata.file_type().is_symlink();
    #[cfg(windows)]
    let linked = linked || {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    };
    if linked { return Err("Chat diagnostic path is linked; deletion was not confirmed".into()); }
    Ok(metadata)
}

pub struct Trace { root: PathBuf, thread: String, token: String }
impl Trace {
    fn path(&self) -> PathBuf { self.root.join(format!("spale-chat-{}-{}.stdout.jsonl", self.thread, self.token)) }
    fn tail_path(&self) -> PathBuf { self.path().with_extension("stderr.txt") }
    fn witness(&self) -> Value { json!({"schema":1,"threadId":self.thread,"token":self.token}) }
    pub fn write_tail(&self, text: &str) {
        if let Ok(mut file) = fs::OpenOptions::new().write(true).create_new(true).open(self.tail_path()) {
            let _ = writeln!(file, "{}", json!({"spaleChatTrace": self.witness()}));
            let _ = file.write_all(text.as_bytes());
        }
    }
    fn validate(&self, path: &Path) -> Result<bool, String> {
        match fs::symlink_metadata(path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err("Could not inspect this chat's diagnostic file".into()),
            Ok(_) => {}
        }
        if !plain_file(path)?.is_file() || dunce::canonicalize(path).map_err(|_| "Could not resolve chat diagnostic file")? != path {
            return Err("Chat diagnostic ownership changed; deletion was not confirmed".into());
        }
        let file = fs::File::open(path).map_err(|_| "Could not read chat diagnostic ownership")?;
        let mut first = String::new();
        BufReader::new(file.take(HEADER_LIMIT + 1)).read_line(&mut first).map_err(|_| "Could not read chat diagnostic ownership")?;
        if first.len() as u64 > HEADER_LIMIT { return Err("Chat diagnostic ownership header is invalid".into()); }
        let value: Value = serde_json::from_str(&first).map_err(|_| "Chat diagnostic ownership header is invalid")?;
        if value.get("spaleChatTrace") != Some(&self.witness()) { return Err("Chat diagnostic belongs to a different owner".into()); }
        Ok(true)
    }
}

pub fn create(registry: &Path, directory: &Path, thread: &str, spawn: Value) -> Result<(Trace, fs::File), String> {
    if !crate::chat_store::valid_id(thread) { return Err("Invalid chat trace identity".into()); }
    let root = dunce::canonicalize(directory).map_err(|_| "Chat diagnostic directory is unavailable")?;
    if !plain_file(&root)?.is_dir() { return Err("Chat diagnostic directory is invalid".into()); }
    let trace = Trace { root, thread: thread.into(), token: crate::core::new_uuid() };
    let mut conn = index(registry)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO traces(token,thread,root) VALUES(?1,?2,?3)", params![trace.token, trace.thread, trace.root.to_string_lossy()]).map_err(|e| e.to_string())?;
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(trace.path()).map_err(|e| e.to_string())?;
    if let Err(error) = tx.commit() {
        drop(file); let _ = fs::remove_file(trace.path()); return Err(error.to_string());
    }
    let header = json!({"spaleChatTrace":trace.witness(),"spawn":spawn});
    writeln!(file, "{header}").and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
    Ok((trace, file))
}

pub fn purge(registry: &Path, thread: &str) -> Result<(), String> {
    if !crate::chat_store::valid_id(thread) { return Err("Invalid chat trace identity".into()); }
    if !registry.exists() { return Ok(()); }
    let mut conn = index(registry)?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let traces = {
        let mut statement = tx.prepare("SELECT token,root FROM traces WHERE thread=?1").map_err(|e| e.to_string())?;
        let found = statement.query_map(params![thread], |row| Ok(Trace { token: row.get(0)?, root: PathBuf::from(row.get::<_, String>(1)?), thread: thread.into() })).map_err(|e| e.to_string())?;
        found.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
    };
    let mut remove = Vec::new();
    for trace in &traces {
        if !crate::chat_store::valid_id(&trace.token) { return Err("Invalid chat diagnostic receipt".into()); }
        if trace.root.exists() && (!plain_file(&trace.root)?.is_dir() || dunce::canonicalize(&trace.root).map_err(|e| e.to_string())? != trace.root) {
            return Err("Chat diagnostic folder ownership changed".into());
        }
        for path in [trace.path(), trace.tail_path()] { if trace.validate(&path)? { remove.push((trace, path)); } }
    }
    for (trace, path) in remove {
        if trace.validate(&path)? { fs::remove_file(path).map_err(|_| "Could not remove this chat's diagnostic file")?; }
    }
    tx.execute("DELETE FROM traces WHERE thread=?1", params![thread]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_trace_purge_keeps_other_threads_and_unowned_files() {
        let root = std::env::temp_dir().join(format!("chat-trace-test-{}", crate::core::new_uuid()));
        fs::create_dir(&root).unwrap();
        let registry = root.join("index.sqlite");
        let (a, mut first) = create(&registry, &root, "thread-a", json!({"args":["private-a"]})).unwrap();
        writeln!(first, "private response").unwrap(); drop(first); a.write_tail("private stderr");
        let (b, second) = create(&registry, &root, "thread-b", json!({})).unwrap(); drop(second);
        let unowned = root.join("claude-100.stdout.jsonl"); fs::write(&unowned, "unregistered fixture").unwrap();
        purge(&registry, "thread-a").unwrap();
        assert!(!a.path().exists()); assert!(!a.tail_path().exists());
        assert!(b.path().exists()); assert!(unowned.exists());
        purge(&registry, "thread-a").unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn changed_trace_file_fails_without_forgetting_receipt() {
        let root = std::env::temp_dir().join(format!("chat-trace-test-{}", crate::core::new_uuid()));
        fs::create_dir(&root).unwrap(); let registry = root.join("index.sqlite");
        let (trace, file) = create(&registry, &root, "thread-a", json!({})).unwrap(); drop(file);
        fs::write(trace.path(), "foreign contents").unwrap();
        assert!(purge(&registry, "thread-a").is_err());
        assert_eq!(fs::read_to_string(trace.path()).unwrap(), "foreign contents");
        let count: i64 = index(&registry).unwrap().query_row("SELECT count(*) FROM traces WHERE thread='thread-a'", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 1); fs::remove_dir_all(root).unwrap();
    }
}
