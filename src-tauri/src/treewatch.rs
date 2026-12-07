use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const SETTLE_MS: u64 = 300;
const TICK_MS: u64 = 100;
const FILE_CAP: usize = 64;
const PENDING_MAX: usize = 1024;

struct Watch {
    watcher: RecommendedWatcher,
    dirs: HashMap<String, String>,
    root: String,
    alive: Arc<AtomicBool>,
    files: Arc<AtomicBool>,
}

#[derive(Clone, Debug)]
struct FileEvent {
    path: String,
    kind: &'static str,
    at: i64,
    seen: Instant,
}

fn table() -> &'static Mutex<HashMap<String, Watch>> {
    static T: OnceLock<Mutex<HashMap<String, Watch>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn norm(p: &Path) -> String {
    p.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

pub fn watch_tree(root: &str, emit: impl Fn(&str, Value) + Send + 'static) -> Result<Value, String> {
    if !crate::core::folder_open_to_run(root) {
        return Err(format!("{root} is in SpaleStudio's own data folder, where its keys and secrets are kept."));
    }
    if !Path::new(root).is_dir() {
        return Err(format!("Not a folder: {root}"));
    }

    let id = format!("tree-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = mpsc::sync_channel::<notify::Result<notify::Event>>(128);
    let overflow = Arc::new(AtomicU64::new(0));
    let dropped = overflow.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let bounded = res.as_ref().is_ok_and(|event| event.paths.len() <= 64 &&
            event.paths.iter().map(|path| path.as_os_str().len().saturating_mul(2)).sum::<usize>() <= 16 * 1024);
        if !bounded || tx.try_send(res).is_err() { dropped.fetch_add(1, Ordering::Relaxed); }
    })
    .map_err(|e| e.to_string())?;
    watcher
        .watch(Path::new(root), RecursiveMode::NonRecursive)
        .map_err(|e| e.to_string())?;

    let alive = Arc::new(AtomicBool::new(true));
    let files = Arc::new(AtomicBool::new(false));
    let mut dirs = HashMap::new();
    dirs.insert(norm(Path::new(root)), root.to_string());
    table().lock().unwrap().insert(
        id.clone(),
        Watch {
            watcher,
            dirs,
            root: norm(Path::new(root)),
            alive: alive.clone(),
            files: files.clone(),
        },
    );

    let pump_id = id.clone();
    std::thread::spawn(move || pump(pump_id, rx, alive, files, overflow, emit));
    Ok(json!({ "watchId": id }))
}

pub fn watch_files(id: &str, on: bool) -> Value {
    let t = table().lock().unwrap();
    let Some(w) = t.get(id) else {
        return json!({ "success": false, "error": "No such watch." });
    };
    w.files.store(on, Ordering::Relaxed);
    json!({ "success": true, "files": on })
}

pub fn watch_dirs(id: &str, dirs: &[String]) -> Value {
    let mut t = table().lock().unwrap();
    let Some(w) = t.get_mut(id) else {
        return json!({ "success": false, "error": "No such watch." });
    };
    let mut wanted: HashMap<String, String> = HashMap::new();
    for d in dirs {
        if d.is_empty() {
            continue;
        }
        wanted.insert(norm(Path::new(d)), d.clone());
    }
    let root = w.root.clone();
    wanted.entry(root.clone()).or_insert_with(|| w.dirs.get(&root).cloned().unwrap_or_default());

    let gone: Vec<String> = w.dirs.keys().filter(|k| !wanted.contains_key(*k)).cloned().collect();
    for k in gone {
        if let Some(orig) = w.dirs.remove(&k) {
            let _ = w.watcher.unwatch(Path::new(&orig));
        }
    }
    let mut added = 0usize;
    for (k, orig) in wanted {
        if w.dirs.contains_key(&k) {
            continue;
        }
        if w.watcher.watch(Path::new(&orig), RecursiveMode::NonRecursive).is_ok() {
            w.dirs.insert(k, orig);
            added += 1;
        }
    }
    json!({ "success": true, "watching": w.dirs.len(), "added": added })
}

pub fn unwatch_tree(id: &str) -> Value {
    if let Some(w) = table().lock().unwrap().remove(id) {
        w.alive.store(false, Ordering::Relaxed);
    }
    Value::Null
}

fn implicated(id: &str, path: &Path) -> Vec<(String, String)> {
    let t = table().lock().unwrap();
    let Some(w) = t.get(id) else { return Vec::new() };
    let mut out = Vec::new();
    let own = norm(path);
    if let Some(orig) = w.dirs.get(&own) {
        out.push((own, orig.clone()));
    }
    if let Some(parent) = path.parent() {
        let pn = norm(parent);
        if let Some(orig) = w.dirs.get(&pn) {
            out.push((pn, orig.clone()));
        }
    }
    out
}

fn under(root: &str, path: &str) -> bool {
    path.len() > root.len()
        && path.starts_with(root)
        && path.as_bytes()[root.len()] == b'\\'
        && !root.is_empty()
}

fn file_target(id: &str, path: &Path) -> Option<String> {
    let t = table().lock().unwrap();
    let w = t.get(id)?;
    if !under(&w.root, &norm(path)) {
        return None;
    }
    let parent = norm(path.parent()?);
    w.dirs
        .contains_key(&parent)
        .then(|| path.to_string_lossy().to_string())
}

fn kind_of(kind: notify::EventKind) -> &'static str {
    use notify::event::{EventKind, ModifyKind};
    match kind {
        EventKind::Create(_) => "create",
        EventKind::Remove(_) => "remove",
        EventKind::Modify(ModifyKind::Name(_)) => "rename",
        EventKind::Modify(_) => "modify",
        _ => "other",
    }
}

fn note_file(pending: &mut HashMap<String, FileEvent>, key: String, ev: FileEvent) -> bool {
    if pending.len() >= PENDING_MAX && !pending.contains_key(&key) {
        return false;
    }
    pending.insert(key, ev);
    true
}

fn flush_plan(mut settled: Vec<FileEvent>) -> (Vec<FileEvent>, usize) {
    settled.sort_by_key(|f| f.seen);
    let dropped = settled.len().saturating_sub(FILE_CAP);
    (settled.split_off(dropped), dropped)
}

fn pump(
    id: String,
    rx: mpsc::Receiver<notify::Result<notify::Event>>,
    alive: Arc<AtomicBool>,
    files: Arc<AtomicBool>,
    overflow: Arc<AtomicU64>,
    emit: impl Fn(&str, Value),
) {
    let mut pending: HashMap<String, (String, Instant)> = HashMap::new();
    let mut pending_files: HashMap<String, FileEvent> = HashMap::new();
    let mut unheld = 0usize;
    let mut rescan_owed = 0u64;
    let mut last_rescan = Instant::now();
    loop {
        if !alive.load(Ordering::Relaxed) {
            return;
        }
        match rx.recv_timeout(Duration::from_millis(TICK_MS)) {
            Ok(Ok(ev)) => {
                let now = Instant::now();
                let want_files = files.load(Ordering::Relaxed);
                let kind = kind_of(ev.kind);
                for p in &ev.paths {
                    for (key, orig) in implicated(&id, p) {
                        pending.insert(key, (orig, now));
                    }
                    if !want_files {
                        continue;
                    }
                    if let Some(path) = file_target(&id, p) {
                        if !note_file(
                            &mut pending_files,
                            norm(p),
                            FileEvent { path, kind, at: crate::core::now_ms(), seen: now },
                        ) {
                            unheld += 1;
                        }
                    }
                }
            }
            Ok(Err(_)) => {}
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        rescan_owed = rescan_owed.saturating_add(overflow.swap(0, Ordering::Relaxed));
        if rescan_owed > 0 && last_rescan.elapsed() >= Duration::from_secs(1) {
            let dirs: Vec<String> = table().lock().unwrap().get(&id).map(|w| w.dirs.values().cloned().collect()).unwrap_or_default();
            for dir in dirs { emit("fs:treeChange", json!({"watchId":id,"dir":dir,"rescan":true})); }
            if files.load(Ordering::Relaxed) { emit("fs:treeFile", json!({"watchId":id,"path":"","kind":"overflow","at":crate::core::now_ms(),"dropped":rescan_owed})); }
            rescan_owed = 0; last_rescan = Instant::now();
        }
        if !files.load(Ordering::Relaxed) && !(pending_files.is_empty() && unheld == 0) {
            pending_files.clear();
            unheld = 0;
        }
        if pending.is_empty() && pending_files.is_empty() && unheld == 0 {
            continue;
        }
        let now = Instant::now();
        let settled: Vec<String> = pending
            .iter()
            .filter(|(_, (_, at))| now.duration_since(*at) >= Duration::from_millis(SETTLE_MS))
            .map(|(k, _)| k.clone())
            .collect();
        for key in settled {
            if let Some((dir, _)) = pending.remove(&key) {
                emit("fs:treeChange", json!({ "watchId": id, "dir": dir }));
            }
        }
        let ripe: Vec<String> = pending_files
            .iter()
            .filter(|(_, f)| now.duration_since(f.seen) >= Duration::from_millis(SETTLE_MS))
            .map(|(k, _)| k.clone())
            .collect();
        if ripe.is_empty() && unheld == 0 {
            continue;
        }
        let taken: Vec<FileEvent> = ripe.iter().filter_map(|k| pending_files.remove(k)).collect();
        let (send, capped) = flush_plan(taken);
        let dropped = capped + std::mem::take(&mut unheld);
        for f in send {
            emit(
                "fs:treeFile",
                json!({ "watchId": id, "path": f.path, "at": f.at, "kind": f.kind }),
            );
        }
        if dropped > 0 {
            emit(
                "fs:treeFile",
                json!({
                    "watchId": id, "path": "", "at": crate::core::now_ms(),
                    "kind": "overflow", "dropped": dropped,
                }),
            );
        }
    }
}

pub fn describe() -> Value {
    let t = table().lock().unwrap();
    json!(t
        .iter()
        .map(|(id, w)| json!({
            "watchId": id,
            "dirs": w.dirs.values().collect::<Vec<_>>(),
            "files": w.files.load(Ordering::Relaxed),
        }))
        .collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fe(path: &str, kind: &'static str, seen: Instant) -> FileEvent {
        FileEvent { path: path.to_string(), kind, at: 0, seen }
    }

    #[test]
    fn one_spelling_for_a_path_whichever_way_it_was_written() {
        assert_eq!(norm(Path::new(r"D:\a\B")), r"d:\a\b");
        assert_eq!(norm(Path::new("D:/a/b/")), r"d:\a\b");
    }

    #[test]
    fn a_path_is_only_ours_to_speak_about_inside_the_root_that_was_trusted() {
        assert!(under(r"d:\spalestudio", r"d:\spalestudio\src\main.rs"));
        assert!(under(r"d:\spalestudio", r"d:\spalestudio\a"));
        assert!(!under(r"d:\spalestudio", r"d:\spalestudio-old\secret.txt"));
        assert!(!under(r"d:\spalestudio", r"d:\other\x"));
        assert!(!under(r"d:\spalestudio", r"d:\spalestudio"));
        assert!(!under("", r"d:\anything"));
    }

    #[test]
    fn what_happened_to_a_file_survives_into_the_event() {
        use notify::event::{CreateKind, DataChange, EventKind, ModifyKind, RemoveKind, RenameMode};
        assert_eq!(kind_of(EventKind::Create(CreateKind::File)), "create");
        assert_eq!(kind_of(EventKind::Remove(RemoveKind::File)), "remove");
        assert_eq!(kind_of(EventKind::Modify(ModifyKind::Data(DataChange::Content))), "modify");
        assert_eq!(kind_of(EventKind::Modify(ModifyKind::Name(RenameMode::Both))), "rename");
        assert_eq!(kind_of(EventKind::Any), "other");
    }

    #[test]
    fn one_file_touched_three_times_is_one_event_and_the_last_word_wins() {
        let mut pending: HashMap<String, FileEvent> = HashMap::new();
        let t0 = Instant::now();
        let key = r"d:\p\a.ts".to_string();
        note_file(&mut pending, key.clone(), fe(r"D:\p\a.ts", "create", t0));
        note_file(&mut pending, key.clone(), fe(r"D:\p\a.ts", "modify", t0));
        note_file(&mut pending, key.clone(), fe(r"D:\p\a.ts", "remove", t0));
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[&key].kind, "remove");
        assert_eq!(pending[&key].path, r"D:\p\a.ts");
        assert!(note_file(&mut pending, key, fe(r"D:\p\a.ts", "modify", t0)), "room for one it knows");
    }

    #[test]
    fn what_is_waiting_is_bounded_as_well_as_what_is_sent() {
        let mut pending: HashMap<String, FileEvent> = HashMap::new();
        let t0 = Instant::now();
        for i in 0..PENDING_MAX {
            assert!(note_file(&mut pending, format!("k{i}"), fe(&format!("f{i}"), "create", t0)));
        }
        assert_eq!(pending.len(), PENDING_MAX);
        assert!(!note_file(&mut pending, "new".into(), fe("new", "create", t0)));
        assert_eq!(pending.len(), PENDING_MAX);
        assert!(note_file(&mut pending, "k0".into(), fe("f0", "remove", t0)));
        assert_eq!(pending["k0"].kind, "remove");
    }

    #[test]
    fn a_flush_sends_at_most_the_cap_and_says_when_it_did_not_send_the_rest() {
        let t0 = Instant::now();
        let some: Vec<FileEvent> = (0..5)
            .map(|i| fe(&format!("f{i}"), "modify", t0 + Duration::from_millis(i)))
            .collect();
        let (send, dropped) = flush_plan(some);
        assert_eq!((send.len(), dropped), (5, 0), "an ordinary save is not capped");
        assert_eq!(send.first().unwrap().path, "f0", "oldest first");

        let many: Vec<FileEvent> = (0..300)
            .map(|i| fe(&format!("f{i}"), "create", t0 + Duration::from_millis(i)))
            .collect();
        let (send, dropped) = flush_plan(many);
        assert_eq!(send.len(), FILE_CAP);
        assert_eq!(dropped, 300 - FILE_CAP);
        assert_eq!(send.last().unwrap().path, "f299");
        assert_eq!(send.first().unwrap().path, format!("f{}", 300 - FILE_CAP));
    }

    #[test]
    fn asking_a_watch_that_is_not_there_is_answered_not_panicked() {
        let out = watch_files("tree-does-not-exist", true);
        assert_eq!(out["success"], json!(false));
    }
}
