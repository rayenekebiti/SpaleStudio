use rusqlite::{params, Connection, OptionalExtension};
use std::sync::atomic::{AtomicBool, Ordering};

static RUNNING: AtomicBool = AtomicBool::new(false);
fn path() -> std::path::PathBuf {
    crate::core::user_data_path().join("resource-work.sqlite")
}
fn open() -> Result<Connection, String> {
    let path = path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let db = Connection::open(path).map_err(|e| e.to_string())?;
    db.busy_timeout(std::time::Duration::from_secs(2))
        .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA cache_size=-1024; PRAGMA mmap_size=0; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS distill(hub TEXT PRIMARY KEY, force INTEGER NOT NULL, version INTEGER NOT NULL, queued_at INTEGER NOT NULL);")
        .map_err(|e| e.to_string())?;
    Ok(db)
}

pub fn enqueue(hub: &str, force: bool) -> Result<(), String> {
    if hub.len() > 32_768 || !crate::memvault::hub_registered(hub) {
        return Err("That folder is not a registered memory hub.".into());
    }
    let mut db = open()?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    let count: i64 = tx
        .query_row("SELECT count(*) FROM distill", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let exists: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM distill WHERE hub=?1)",
            [hub],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if count >= 128 && !exists {
        return Err("The background queue is full; the raw notes remain on disk. Try again when queued work finishes.".into());
    }
    tx.execute("INSERT INTO distill VALUES(?1,?2,1,?3) ON CONFLICT(hub) DO UPDATE SET force=MAX(force,excluded.force),version=version+1",
        params![hub, force, crate::core::now_ms()]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub fn tick() {
    if !path().is_file() || RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let next = (|| -> Result<Option<(String, bool, i64)>, String> {
        open()?
            .query_row(
                "SELECT hub,force,version FROM distill ORDER BY force DESC,queued_at LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())
    })();
    let (hub, force, version) = match next {
        Ok(Some(next)) => next,
        Ok(None) => {
            RUNNING.store(false, Ordering::Release);
            return;
        }
        Err(error) => {
            crate::logline(&format!(
                "[resources] background queue unavailable: {error}"
            ));
            RUNNING.store(false, Ordering::Release);
            return;
        }
    };
    if !force && !crate::resource::background_allowed() {
        RUNNING.store(false, Ordering::Release);
        return;
    }
    if std::thread::Builder::new()
        .name("memory-background".into())
        .spawn(move || {
            struct Reset;
            impl Drop for Reset {
                fn drop(&mut self) {
                    RUNNING.store(false, Ordering::Release);
                }
            }
            let _reset = Reset;
            let result = crate::memdistill::distill(&hub, force);
            let deferred = result.as_ref().err().is_some_and(|e| {
                e.starts_with("RESOURCE_DEFERRED:") || e == "another hub is being distilled"
            });
            if deferred {
                return;
            }
            if let Err(error) = result {
                crate::logline(&format!("[memory] distillation ended: {error}"));
            }
            if let Err(error) = open().and_then(|db| {
                db.execute(
                    "DELETE FROM distill WHERE hub=?1 AND version=?2",
                    params![hub, version],
                )
                .map(|_| ())
                .map_err(|e| e.to_string())
            }) {
                crate::logline(&format!(
                    "[resources] completed background intent could not be retired: {error}"
                ));
            }
        })
        .is_err()
    {
        RUNNING.store(false, Ordering::Release);
    }
}
