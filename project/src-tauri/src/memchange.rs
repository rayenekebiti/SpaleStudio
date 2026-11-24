use crate::memvault;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

pub const CHANGES_FILE: &str = "changes.ndjson";

const MAX_BYTES: u64 = 192 * 1024;
const MAX_LINES: usize = 2000;
const KEEP_LINES: usize = MAX_LINES / 2;
const KEEP_BYTES: usize = (MAX_BYTES / 2) as usize;

const TITLE_CHARS: usize = 200;
const BY_CHARS: usize = 64;
const SUMMARY_CHARS: usize = 240;
const LINK_CHARS: usize = 200;
const LINKS_MAX: usize = 20;
const SECTION_CHARS: usize = 80;

const POLL_MS: u64 = 1500;
const TAIL_PER_POLL: usize = 200;

const COALESCE_MS: i64 = 60_000;

pub const KINDS: [&str; 5] = ["created", "updated", "linked", "renamed", "deleted"];

#[derive(Clone, Debug, Default)]
pub struct Change {
    pub hub: String,
    pub title: String,
    pub kind: String,
    pub by: String,
    pub links: Vec<String>,
    pub summary: String,
    pub section: String,
}

impl Change {
    pub fn new(hub: &str, kind: &str, title: &str, by: &str) -> Self {
        Change {
            hub: hub.to_string(),
            title: title.to_string(),
            kind: kind.to_string(),
            by: by.to_string(),
            links: Vec::new(),
            summary: String::new(),
            section: String::new(),
        }
    }
    pub fn with_summary(mut self, s: &str) -> Self {
        self.summary = s.to_string();
        self
    }
    pub fn with_links(mut self, l: Vec<String>) -> Self {
        self.links = l;
        self
    }
    pub fn with_section(mut self, s: &str) -> Self {
        self.section = s.to_string();
        self
    }
}

fn clean(raw: &str, max: usize) -> String {
    let flat: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let squeezed = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    squeezed.chars().take(max).collect()
}

fn changes_path(hub: &str) -> PathBuf {
    memvault::meta_dir(hub).join(CHANGES_FILE)
}

fn cursors() -> &'static Mutex<HashMap<String, u64>> {
    static C: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

fn key_of(hub: &str) -> String {
    hub.trim().trim_end_matches(['\\', '/']).to_lowercase()
}

type Emit = Box<dyn Fn(&str, Value) + Send + Sync + 'static>;

fn emitter() -> &'static OnceLock<Emit> {
    static E: OnceLock<Emit> = OnceLock::new();
    &E
}

pub fn set_emitter(f: impl Fn(&str, Value) + Send + Sync + 'static) {
    let _ = emitter().set(Box::new(f));
}

fn announce_value(v: &Value) {
    if let Some(f) = emitter().get() {
        f("memory:changed", v.clone());
    }
}

pub(crate) fn to_value(c: &Change) -> Value {
    let links: Vec<String> =
        c.links.iter().take(LINKS_MAX).map(|l| clean(l, LINK_CHARS)).filter(|l| !l.is_empty()).collect();
    let by = clean(&c.by, BY_CHARS);
    let by = if by.is_empty() { "SpaleStudio".to_string() } else { by };
    json!({
        "when": crate::core::now_ms(),
        "at": crate::memjournal::stamp(),
        "hub": c.hub,
        "title": clean(&c.title, TITLE_CHARS),
        "kind": c.kind,
        "by": by,
        "links": links,
        "summary": clean(&c.summary, SUMMARY_CHARS),
        "section": clean(&c.section, SECTION_CHARS),
    })
}

pub fn announce(c: Change) -> Value {
    let v = to_value(&c);
    announce_value(&v);
    v
}

fn last_edit() -> &'static Mutex<HashMap<String, i64>> {
    static L: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();
    L.get_or_init(Default::default)
}

fn is_a_repeat(c: &Change) -> bool {
    if c.kind != "updated" || !c.by.eq_ignore_ascii_case("you") {
        return false;
    }
    let key = format!("{}|{}", key_of(&c.hub), c.title.to_lowercase());
    let now = crate::core::now_ms();
    let mut map = last_edit().lock().unwrap_or_else(|e| e.into_inner());
    if map.len() > 512 {
        map.clear();
    }
    match map.insert(key, now) {
        Some(then) => now.saturating_sub(then) < COALESCE_MS,
        None => false,
    }
}

pub fn record(c: Change) -> Value {
    if !KINDS.contains(&c.kind.as_str()) {
        return Value::Null;
    }
    if is_a_repeat(&c) {
        return Value::Null;
    }
    let v = to_value(&c);
    let Ok(line) = serde_json::to_string(&v) else { return v };
    let path = changes_path(&c.hub);
    {
        let mut cur = cursors().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        rotate_if_full(&path);
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = f.write_all(line.as_bytes());
            let _ = f.write_all(b"\n");
        }
        let len = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        cur.insert(key_of(&c.hub), len);
    }
    announce_value(&v);
    v
}

fn rotate_if_full(path: &std::path::Path) {
    if std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) <= MAX_BYTES {
        return;
    }
    let Ok(text) = std::fs::read_to_string(path) else { return };
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let mut keep: Vec<&str> = Vec::new();
    let mut bytes = 0usize;
    for line in lines.iter().rev() {
        if keep.len() >= KEEP_LINES || bytes + line.len() + 1 > KEEP_BYTES {
            break;
        }
        bytes += line.len() + 1;
        keep.push(line);
    }
    keep.reverse();
    let tmp = path.with_extension(format!("ndjson.writing.{}", std::process::id()));
    if std::fs::write(&tmp, keep.join("\n") + "\n").is_ok() && std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

fn clean_record(v: &Value, hub: &str) -> Option<Value> {
    let o = v.as_object()?;
    let kind = o.get("kind").and_then(|k| k.as_str()).unwrap_or("");
    if !KINDS.contains(&kind) {
        return None;
    }
    let by = clean(o.get("by").and_then(|b| b.as_str()).unwrap_or(""), BY_CHARS);
    let links: Vec<String> = o
        .get("links")
        .and_then(|l| l.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .map(|s| clean(s, LINK_CHARS))
                .filter(|s| !s.is_empty())
                .take(LINKS_MAX)
                .collect()
        })
        .unwrap_or_default();
    Some(json!({
        "when": o.get("when").and_then(|w| w.as_i64()).unwrap_or(0),
        "at": clean(o.get("at").and_then(|a| a.as_str()).unwrap_or(""), 32),
        "hub": hub,
        "title": clean(o.get("title").and_then(|t| t.as_str()).unwrap_or(""), TITLE_CHARS),
        "kind": kind,
        "by": if by.is_empty() { "SpaleStudio".to_string() } else { by },
        "links": links,
        "summary": clean(o.get("summary").and_then(|s| s.as_str()).unwrap_or(""), SUMMARY_CHARS),
        "section": clean(o.get("section").and_then(|s| s.as_str()).unwrap_or(""), SECTION_CHARS),
    }))
}

fn read_hub(hub: &str, since: Option<i64>, out: &mut Vec<Value>) {
    let Ok(text) = std::fs::read_to_string(changes_path(hub)) else { return };
    for line in text.lines().rev() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if let Some(floor) = since {
            if v.get("when").and_then(|w| w.as_i64()).unwrap_or(0) <= floor {
                break;
            }
        }
        if let Some(clean) = clean_record(&v, hub) {
            out.push(clean);
        }
    }
}

pub fn memory_changes(hub: Option<String>, since: Option<i64>, limit: Option<usize>) -> Result<Value, String> {
    let want = limit.unwrap_or(100).clamp(1, 500);
    let mut out: Vec<Value> = Vec::new();
    match hub {
        Some(h) if !h.trim().is_empty() => {
            if !memvault::hub_registered(h.trim()) {
                return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
            }
            read_hub(h.trim(), since, &mut out);
        }
        _ => {
            for h in memvault::hub_list() {
                read_hub(&h, since, &mut out);
            }
        }
    }
    out.sort_by(|a, b| {
        b.get("when").and_then(|w| w.as_i64()).unwrap_or(0).cmp(&a.get("when").and_then(|w| w.as_i64()).unwrap_or(0))
    });
    out.truncate(want);
    Ok(json!({ "ok": true, "changes": out }))
}


pub fn start_tailer() {
    let spawned = std::thread::Builder::new().name("memchanges".into()).spawn(|| loop {
        std::thread::sleep(std::time::Duration::from_millis(POLL_MS));
        tick();
    });
    if spawned.is_err() {
        crate::logline("[memory] no change tailer; writes from other processes will not be announced");
    }
}

fn tick() {
    for hub in memvault::hub_list() {
        for v in fresh_lines(&hub) {
            announce_value(&v);
        }
    }
}

fn fresh_lines(hub: &str) -> Vec<Value> {
    let path = changes_path(hub);
    let Ok(meta) = std::fs::metadata(&path) else { return Vec::new() };
    let len = meta.len();
    let key = key_of(hub);
    let from = {
        let mut cur = cursors().lock().unwrap_or_else(|e| e.into_inner());
        match cur.get(&key).copied() {
            None => {
                cur.insert(key, len);
                return Vec::new();
            }
            Some(seen) if seen > len => 0,
            Some(seen) => seen,
        }
    };
    if len <= from {
        return Vec::new();
    }
    let Ok(text) = std::fs::read_to_string(&path) else { return Vec::new() };
    let start = (from as usize).min(text.len());
    let tail = match text.get(start..) {
        Some(t) => t,
        None => match text.as_bytes()[start..].iter().position(|b| *b == b'\n') {
            Some(i) => &text[start + i + 1..],
            None => "",
        },
    };
    let mut out = Vec::new();
    let at = text.len() - tail.len();
    let mut eaten = 0usize;
    for chunk in tail.split_inclusive('\n') {
        if out.len() >= TAIL_PER_POLL {
            break;
        }
        if !chunk.ends_with('\n') {
            break;
        }
        eaten += chunk.len();
        let line = chunk.trim();
        if line.is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(line) {
            if let Some(v) = clean_record(&v, hub) {
                out.push(v);
            }
        }
    }
    cursors().lock().unwrap_or_else(|e| e.into_inner()).insert(key, (at + eaten) as u64);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::var("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::current_dir().unwrap().join("target"));
        let dir = root.join(format!("spale-memchange-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".spalecontestmemory").join("_spale")).unwrap();
        dir
    }

    #[test]
    fn a_record_is_one_json_line_whatever_was_put_in_it() {
        let dir = scratch("oneline");
        let hub = dir.to_string_lossy().to_string();
        record(
            Change::new(&hub, "created", "A\nsecond line\r\nand a third", "claude-code\nagent")
                .with_summary("wrote\na note")
                .with_links(vec!["Other\nnote".into()]),
        );
        let text = std::fs::read_to_string(changes_path(&hub)).unwrap();
        assert_eq!(text.lines().count(), 1, "{text}");
        let v: Value = serde_json::from_str(text.trim()).unwrap();
        assert_eq!(v["title"], json!("A second line and a third"));
        assert_eq!(v["by"], json!("claude-code agent"));
        assert_eq!(v["kind"], json!("created"));
        assert_eq!(v["links"], json!(["Other note"]));
        assert!(v["when"].as_i64().unwrap() > 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_kind_this_file_does_not_know_is_not_written() {
        let dir = scratch("kind");
        let hub = dir.to_string_lossy().to_string();
        assert!(record(Change::new(&hub, "exfiltrated", "x", "someone")).is_null());
        assert!(!changes_path(&hub).exists(), "an unknown kind reached the file");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn typing_in_the_panel_does_not_write_a_record_a_second() {
        let dir = scratch("coalesce");
        let hub = dir.to_string_lossy().to_string();
        for _ in 0..40 {
            record(Change::new(&hub, "updated", "A note being typed", "you"));
        }
        let text = std::fs::read_to_string(changes_path(&hub)).unwrap();
        assert_eq!(text.lines().count(), 1, "forty autosaves became {} records", text.lines().count());

        record(Change::new(&hub, "updated", "Another note", "you"));
        record(Change::new(&hub, "updated", "A note being typed", "claude-code"));
        record(Change::new(&hub, "updated", "A note being typed", "codex"));
        record(Change::new(&hub, "renamed", "A note being typed", "you"));
        record(Change::new(&hub, "deleted", "A note being typed", "you"));
        let text = std::fs::read_to_string(changes_path(&hub)).unwrap();
        assert_eq!(text.lines().count(), 6, "{text}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_file_is_bounded_and_keeps_the_newest_half() {
        let dir = scratch("bounded");
        let hub = dir.to_string_lossy().to_string();
        let filler = "x".repeat(300);
        for i in 0..MAX_LINES + 400 {
            record(Change::new(&hub, "updated", &format!("note {i}"), "SpaleStudio").with_summary(&filler));
        }
        let size = std::fs::metadata(changes_path(&hub)).unwrap().len();
        assert!(size <= MAX_BYTES + 2048, "{size} bytes");
        let text = std::fs::read_to_string(changes_path(&hub)).unwrap();
        assert!(text.lines().count() <= MAX_LINES, "{} lines", text.lines().count());
        let shortest = text.lines().map(|l| l.len()).min().unwrap_or(0);
        assert!(shortest > (MAX_BYTES as usize) / MAX_LINES, "a record was {shortest} bytes");
        assert!(text.contains(&format!("note {}", MAX_LINES + 399)));
        assert!(!text.contains("\"note 0\""));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_tailer_reads_only_what_it_has_not_seen_and_never_replays_the_past() {
        let dir = scratch("tail");
        let hub = dir.to_string_lossy().to_string();
        let path = changes_path(&hub);
        std::fs::write(
            &path,
            "{\"when\":1,\"hub\":\"h\",\"title\":\"old\",\"kind\":\"created\"}\n",
        )
        .unwrap();
        assert!(fresh_lines(&hub).is_empty(), "the tailer replayed history at first sight");

        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        f.write_all(b"{\"when\":2,\"hub\":\"h\",\"title\":\"new\",\"kind\":\"updated\"}\n").unwrap();
        drop(f);
        let got = fresh_lines(&hub);
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0]["title"], json!("new"));
        assert!(fresh_lines(&hub).is_empty());

        std::fs::write(&path, "{\"when\":3,\"hub\":\"h\",\"title\":\"after\",\"kind\":\"created\"}\n").unwrap();
        let after = fresh_lines(&hub);
        assert_eq!(after.len(), 1);
        assert_eq!(after[0]["title"], json!("after"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_line_somebody_else_wrote_is_rebuilt_before_it_is_believed() {
        let dir = scratch("hostile");
        let hub = dir.to_string_lossy().to_string();
        let path = changes_path(&hub);
        let mut hostile = json!({
            "when": 5,
            "at": "x".repeat(500),
            "hub": r"C:\Users\somebody\Secrets",
            "title": "T".repeat(5000),
            "kind": "updated",
            "by": "y".repeat(5000),
            "summary": "s".repeat(5000),
            "section": "S".repeat(5000),
            "links": (0..200).map(|i| format!("L{i}")).collect::<Vec<_>>(),
            "onclick": "anything at all",
            "html": "<script>",
        });
        let mut text = format!("{hostile}\n");
        hostile["kind"] = json!("exfiltrated");
        text.push_str(&format!("{hostile}\n"));
        std::fs::write(&path, &text).unwrap();

        let mut out = Vec::new();
        read_hub(&hub, None, &mut out);
        assert_eq!(out.len(), 1, "{out:?}");
        let v = &out[0];
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 9, "{keys:?}");
        assert!(v.get("onclick").is_none() && v.get("html").is_none(), "{v}");
        assert_eq!(v["hub"], json!(hub));
        assert!(v["title"].as_str().unwrap().chars().count() <= TITLE_CHARS);
        assert!(v["by"].as_str().unwrap().chars().count() <= BY_CHARS);
        assert!(v["summary"].as_str().unwrap().chars().count() <= SUMMARY_CHARS);
        assert!(v["links"].as_array().unwrap().len() <= LINKS_MAX);
        assert!(v["at"].as_str().unwrap().chars().count() <= 32);
        assert!(v["section"].as_str().unwrap().chars().count() <= SECTION_CHARS);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_cursor_inside_a_character_does_not_kill_the_tailer() {
        let dir = scratch("boundary");
        let hub = dir.to_string_lossy().to_string();
        let path = changes_path(&hub);
        let line = json!({ "when": 1, "hub": "h", "title": "Šema podataka", "kind": "created" });
        std::fs::write(&path, format!("{line}\n{line}\n")).unwrap();
        let inside = std::fs::read_to_string(&path).unwrap().find('Š').unwrap() + 1;
        cursors().lock().unwrap().insert(key_of(&hub), inside as u64);
        let got = fresh_lines(&hub);
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0]["title"], json!("Šema podataka"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn our_own_write_is_not_announced_twice() {
        let dir = scratch("nodouble");
        let hub = dir.to_string_lossy().to_string();
        let _ = std::fs::write(changes_path(&hub), "");
        assert!(fresh_lines(&hub).is_empty());
        record(Change::new(&hub, "created", "Mine", "you"));
        assert!(fresh_lines(&hub).is_empty(), "the tailer re-announced a record this process wrote");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
