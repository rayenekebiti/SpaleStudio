#![allow(non_snake_case)]

#[path = "memory_scan.rs"]
mod memory_scan;

use crate::core;
use serde_json::{json, Value};
#[path = "automation_memory_save.rs"]
pub mod automation_save;
use std::path::{Path, PathBuf};

pub const HUB_DIR: &str = ".spalecontestmemory";
pub(crate) const PUBLICATION_PENDING: &str = ".spalecontest-memory-publication.pending";
pub(crate) fn publication_pending(hub:&Path)->bool{
    !matches!(std::fs::symlink_metadata(hub.join(PUBLICATION_PENDING)),Err(e) if e.kind()==std::io::ErrorKind::NotFound)
}
pub(crate) fn publication_ready(hub:&str)->Result<(),String>{
    if publication_pending(Path::new(hub)){return Err("Memory publication is pending or was interrupted. Inspect the pending hub before recovery; do not remove the marker until the incomplete directory is moved aside.".into());}
    Ok(())
}
pub(crate) fn modern_hub_ready(hub:&Path)->bool{!publication_pending(hub)&&hub.join(HUB_DIR).is_dir()}

const LAYOUT_FILE: &str = "_layout.json";

const INDEX_FILE: &str = "index.json";

pub const META_DIR: &str = "_spale";

pub const ENTRY_FILE: &str = "MEMORY.md";
pub const ENTRY_TITLE: &str = "Memory index";

const GLOBAL_HUB_DIR: &str = "SpaleMemoryContest";

pub const LOG_MAX_LINES: usize = 2000;
pub const LOG_MAX_BYTES: usize = 256 * 1024;
pub const HOT_MAX_BYTES: usize = 8 * 1024;
pub const SESSION_MAX_BYTES: usize = 512 * 1024;
const SESSION_MAX_FILES: usize = 200;
const FRONT_MAX_LINES: usize = 64;
const FRONT_MAX_BYTES: usize = 4096;
const TITLE_HEAD_BYTES: usize = 4096;
const EDITABLE_NOTE_MAX_BYTES: usize = 4 * 1024 * 1024;
const OFFER_MAX: usize = 512;

fn read_index(hub: &str) -> serde_json::Map<String, Value> {
    std::fs::read_to_string(memories_dir(hub).join(INDEX_FILE))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn write_index(hub: &str, doc: &serde_json::Map<String, Value>) -> Result<(), String> {
    publication_ready(hub)?;
    let dir = memories_dir(hub);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text =
        serde_json::to_string_pretty(&Value::Object(doc.clone())).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(INDEX_FILE), text).map_err(|e| e.to_string())
}

fn sections_of(hub: &str) -> Vec<Value> {
    let files: std::collections::HashSet<String> = hub_files(hub)
        .iter()
        .filter_map(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
        .collect();
    read_index(hub)
        .get("sections")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|sec| {
                    sec.get("id").and_then(|v| v.as_str()).is_some()
                        && sec.get("name").and_then(|v| v.as_str()).is_some()
                })
                .map(|sec| {
                    let members: Vec<Value> = sec
                        .get("memoryFiles")
                        .and_then(|v| v.as_array())
                        .map(|a| {
                            a.iter()
                                .filter(|f| f.as_str().map(|n| files.contains(n)).unwrap_or(false))
                                .cloned()
                                .collect()
                        })
                        .unwrap_or_default();
                    json!({ "id": sec["id"], "name": sec["name"], "memoryFiles": members })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn hub_display_name(hub: &str) -> String {
    read_index(hub)
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|n| !n.trim().is_empty())
        .map(|n| n.to_string())
        .unwrap_or_else(|| {
            Path::new(hub)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| hub.to_string())
        })
}

#[cfg(test)]
thread_local! {
    static TEST_HUBS_FILE: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub fn use_hub_list_at(path: &Path) {
    TEST_HUBS_FILE.with(|c| *c.borrow_mut() = Some(path.to_path_buf()));
}

fn hubs_file() -> PathBuf {
    #[cfg(test)]
    {
        if let Some(p) = TEST_HUBS_FILE.with(|c| c.borrow().clone()) {
            return p;
        }
    }
    core::user_data_path().join("memory-hubs.json")
}


fn read_hub_list() -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(hubs_file()) else {
        return Vec::new();
    };
    serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}'))
        .ok()
        .and_then(|v| v.as_array().cloned())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

fn write_hub_list(list: &[String]) -> Result<(), String> {
    let path = hubs_file();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(&json!(list)).map_err(|e| e.to_string())?;
    use std::io::Write;
    let temporary=path.with_file_name(format!(".memory-hubs-{}.tmp",core::new_uuid()));
    let result=(||->std::io::Result<()>{
        let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(&temporary)?;
        file.write_all(text.as_bytes())?;file.sync_all()?;drop(file);
        std::fs::rename(&temporary,&path)
    })();
    if result.is_err(){let _=std::fs::remove_file(&temporary);}
    result.map_err(|e|e.to_string())
}

fn lock_hub_registry()->Result<std::fs::File,String>{
    let path=hubs_file().with_extension("lock");
    if let Some(parent)=path.parent(){std::fs::create_dir_all(parent).map_err(|e|e.to_string())?;}
    let mut options=std::fs::OpenOptions::new();options.read(true).write(true).create(true);
    #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;options.share_mode(0).custom_flags(0x00200000);}
    options.open(path).map_err(|_|"The Memory hub list is changing. Retry after the current action finishes.".into())
}

fn memories_dir(hub: &str) -> PathBuf {
    memory_dir_of(Path::new(hub))
}

pub fn memory_dir_of(hub: &Path) -> PathBuf {
    if publication_pending(hub) {
        return hub.join(PUBLICATION_PENDING);
    }
    hub.join(HUB_DIR)
}

pub fn is_hub_dir(dir: &Path) -> bool {
    modern_hub_ready(dir)
}

fn hub_files(hub: &str) -> Vec<PathBuf> {
    let dir = memories_dir(hub);
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension().map(|x| x.eq_ignore_ascii_case("md")).unwrap_or(false)
                && !p.file_name().map(|n| n.to_string_lossy().starts_with('_')).unwrap_or(false)
        })
        .collect();
    out.sort();
    out
}


struct Front {
    title: String,
    extras: Vec<String>,
    body: String,
    truncated: bool,
    has_front: bool,
}

fn is_fence(line: &str) -> bool {
    line.trim_end_matches('\r') == "---"
}

fn split_front(raw: &str, path: &Path) -> Front {
    let text = raw.trim_start_matches('\u{feff}');
    let fallback = || {
        path.file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".into())
    };

    let (first, after) = match text.find('\n') {
        Some(i) => (&text[..i], &text[i + 1..]),
        None => (text, ""),
    };
    if is_fence(first) {
        let mut scanned = 0usize;
        let mut block: Option<(usize, usize)> = None;
        for line in after.split_inclusive('\n') {
            if is_fence(line.strip_suffix('\n').unwrap_or(line)) {
                block = Some((scanned, scanned + line.len()));
                break;
            }
            scanned += line.len();
        }
        if let Some((front_len, body_at)) = block {
            let front = &after[..front_len];
            let body = after[body_at..]
                .trim_start_matches(['\r', '\n'])
                .to_string();
            let mut title: Option<String> = None;
            let mut extras: Vec<String> = Vec::new();
            let mut budget = FRONT_MAX_BYTES;
            let mut truncated = false;
            for line in front.lines() {
                let line = line.trim_end_matches('\r');
                if line.starts_with("title:") {
                    if title.is_none() {
                        let t = line.trim_start_matches("title:").trim().to_string();
                        if !t.is_empty() {
                            title = Some(t);
                        }
                    }
                    continue;
                }
                if line.trim().is_empty() && extras.is_empty() {
                    continue;
                }
                if extras.len() >= FRONT_MAX_LINES || line.len() + 1 > budget {
                    truncated = true;
                    break;
                }
                budget -= line.len() + 1;
                extras.push(line.to_string());
            }
            while extras.last().map(|l| l.trim().is_empty()).unwrap_or(false) {
                extras.pop();
            }
            return Front {
                title: title.unwrap_or_else(fallback),
                extras,
                body,
                truncated,
                has_front: true,
            };
        }
    }
    Front {
        title: fallback(),
        extras: Vec::new(),
        body: text.to_string(),
        truncated: false,
        has_front: false,
    }
}

fn drop_leading_h1(body: &str, title: &str) -> String {
    let want = title.trim();
    if want.is_empty() {
        return body.to_string();
    }
    let mut rest = body.trim_start_matches(['\r', '\n']);
    let head = match rest.find('\n') {
        Some(i) => &rest[..i],
        None => rest,
    };
    let line = head.trim_end_matches('\r').trim();
    let Some(text) = line.strip_prefix("# ") else {
        return body.to_string();
    };
    if !text.trim().eq_ignore_ascii_case(want) {
        return body.to_string();
    }
    rest = match rest.find('\n') {
        Some(i) => &rest[i + 1..],
        None => "",
    };
    rest.trim_start_matches(['\r', '\n']).to_string()
}

fn split_note(raw: &str, path: &Path) -> (String, String) {
    let f = split_front(raw, path);
    (f.title, f.body)
}

pub fn title_of(path: &Path) -> String {
    use std::io::Read;
    let stem = || {
        path.file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".into())
    };
    let mut buf = vec![0u8; TITLE_HEAD_BYTES];
    let read = std::fs::File::open(path).and_then(|mut f| f.read(&mut buf));
    let Ok(n) = read else { return stem() };
    buf.truncate(n);
    split_front(&String::from_utf8_lossy(&buf), path).title
}

fn compose_note_keeping(title: &str, extras: &[String], body: &str) -> String {
    let kept: Vec<&str> = extras
        .iter()
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.contains('\n') && !l.contains('\0'))
        .filter(|l| !l.starts_with("---") && !l.starts_with("title:"))
        .take(FRONT_MAX_LINES)
        .collect();
    if kept.is_empty() {
        return format!("---\ntitle: {}\n---\n\n{}\n", title.trim(), body.trim_end());
    }
    format!(
        "---\ntitle: {}\n{}\n---\n\n{}\n",
        title.trim(),
        kept.join("\n"),
        body.trim_end()
    )
}

fn compose_note(title: &str, body: &str) -> String {
    compose_note_keeping(title, &[], body)
}

pub fn outgoing_links(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut at = 0usize;
    while let Some(relative) = body[at..].find("[[") {
        let start = at + relative + 2;
        let rest = &body[start..];
        let line_end = rest.find('\n').unwrap_or(rest.len());
        if let Some(end) = rest[..line_end].find("]]") {
            let target = rest[..end].split('|').next().unwrap_or("").trim();
            if !target.is_empty() && seen.insert(target.to_ascii_lowercase()) {
                out.push(target.to_string());
            }
            at = start + end + 2;
        } else {
            at = start;
        }
    }
    out
}

fn word_count(body: &str) -> usize {
    body.split_whitespace().filter(|w| !w.is_empty()).count()
}

fn preview(body: &str) -> String {
    for line in body.lines() {
        let l = line.trim();
        if l.is_empty() || l.starts_with('#') {
            continue;
        }
        let clean = l.replace("[[", "").replace("]]", "");
        return if clean.chars().count() <= 140 {
            clean
        } else {
            clean.chars().take(140).collect::<String>() + "…"
        };
    }
    String::new()
}

pub fn modified_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

struct Note {
    path: PathBuf,
    hub: String,
    title: String,
    preview: String,
    words: usize,
    links: Vec<String>,
    partial: bool,
}

fn read_all(hubs: &[String]) -> Vec<Note> {
    let mut out = Vec::new();
    let mut remaining = (crate::resource::index_cache_bytes() / 2)
        .clamp(2 * 1024 * 1024, 32 * 1024 * 1024) as usize;
    for hub in hubs {
        for path in hub_files(hub) {
            let Some(meta) = memory_scan::metadata(&path, remaining.min(1024 * 1024)) else {
                continue;
            };
            remaining = remaining.saturating_sub(meta.links.iter().map(String::len).sum::<usize>());
            out.push(Note {
                path,
                hub: hub.clone(),
                title: meta.title,
                preview: meta.preview,
                words: meta.words,
                links: meta.links,
                partial: meta.partial,
            });
        }
    }
    out
}

fn as_id(p: &Path) -> String {
    p.to_string_lossy().to_string()
}


fn same_hub(a: &str, b: &str) -> bool {
    a == b || same_folder(a, b)
}

fn resolve_link<'a>(all: &'a [Note], from_hub: &str, title: &str) -> Option<&'a Note> {
    let want = title.trim();
    if want.is_empty() {
        return None;
    }
    all.iter()
        .find(|n| n.title.eq_ignore_ascii_case(want) && same_hub(&n.hub, from_hub))
        .or_else(|| all.iter().find(|n| n.title.eq_ignore_ascii_case(want)))
}


pub fn memory_hubs_get() -> Result<Value, String> {
    let list = read_hub_list();
    let out: Vec<Value> = list
        .iter()
        .map(|h| {
            json!({
                "path": h,
                "name": hub_display_name(h),
                "sections": sections_of(h),
                "count": hub_files(h).len(),
                "present": memories_dir(h).is_dir(),
            })
        })
        .collect();
    Ok(json!(out))
}

pub fn memory_hub_add(path: String) -> Result<Value, String> {
    publication_ready(&path)?;
    let path = path.trim().to_string();
    if path.is_empty() {
        return Ok(json!({ "ok": false, "error": "Pick a folder first." }));
    }
    if !Path::new(&path).is_dir() {
        return Ok(json!({ "ok": false, "error": format!("{path} is not a folder.") }));
    }
    if !matches!(
        crate::trust::assess(&path, "trusted"),
        crate::trust::Verdict::Allow
    ) {
        return Ok(
            json!({ "ok": false, "error": "Open that folder in SpaleStudio first — a hub has to be a folder you have trusted." }),
        );
    }
    std::fs::create_dir_all(memories_dir(&path)).map_err(|e| e.to_string())?;

    let _registry=lock_hub_registry()?;
    let mut list = read_hub_list();
    if list.iter().any(|h| same_folder(h, &path)) {
        return Ok(json!({ "ok": true, "already": true, "path": path }));
    }
    list.push(path.clone());
    write_hub_list(&list)?;
    crate::memchange::record(
        crate::memchange::Change::new(&path, "created", &hub_display_name(&path), "you")
            .with_summary("hub added"),
    );
    Ok(json!({ "ok": true, "path": path }))
}

pub(crate) fn memory_hub_register_existing(path: String) -> Result<Value, String> {
    if !crate::core::is_inside_trusted(&path) || !modern_hub_ready(Path::new(&path)) {
        return Err("Choose an existing hub inside an already trusted folder.".into());
    }
    let _registry=lock_hub_registry()?;
    let mut list = read_hub_list();
    if list.iter().any(|h| same_folder(h, &path)) {
        return Ok(json!({"ok":true,"already":true,"path":path}));
    }
    list.push(path.clone());
    write_hub_list(&list)?;
    let title=Path::new(&path).file_name().unwrap_or_default().to_string_lossy().to_string();
    crate::memchange::announce(crate::memchange::Change::new(&path,"created",&title,"you").with_summary("existing hub registered"));
    Ok(json!({"ok":true,"path":path,"folderTrustChanged":false,"contentAccessExpanded":false}))
}

pub fn memory_hub_remove(path: String) -> Result<Value, String> {
    let _registry=lock_hub_registry()?;
    let mut list = read_hub_list();
    let before = list.len();
    list.retain(|h| !same_folder(h, &path));
    if list.len() != before {
        write_hub_list(&list)?;
        crate::memchange::announce(
            crate::memchange::Change::new(&path, "deleted", &hub_display_name(&path), "you")
                .with_summary("hub removed from the list"),
        );
    }
    Ok(json!({ "ok": true, "removed": before != list.len() }))
}

pub fn memory_notes_get() -> Result<Value, String> {
    let hubs = read_hub_list();
    let all = read_all(&hubs);
    let incomplete = all.iter().any(|note| note.partial);

    let mut inbound: std::collections::HashMap<PathBuf, i64> = std::collections::HashMap::new();
    for n in &all {
        for t in &n.links {
            if let Some(target) = resolve_link(&all, &n.hub, &t) {
                *inbound.entry(target.path.clone()).or_insert(0) += 1;
            }
        }
    }

    let out: Vec<Value> = all
        .iter()
        .map(|n| {
            let links_out = n.links.len() as i64;
            let links_in = *inbound.get(&n.path).unwrap_or(&0);
            json!({
                "id": as_id(&n.path),
                "hub": n.hub,
                "title": n.title,
                "file": n.path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default(),
                "preview": n.preview,
                "words": n.words,
                "linksOut": links_out,
                "linksIn": links_in,
                "orphan": if incomplete { Value::Null } else { json!(links_in == 0 && links_out == 0) },
                "metadataPartial": incomplete,
                "updatedAtMs": modified_ms(&n.path),
            })
        })
        .collect();
    Ok(json!(out))
}


fn note_in_a_hub(id: &str) -> Option<PathBuf> {
    let p = PathBuf::from(id);
    if p.extension()
        .and_then(|e| e.to_str())
        .map(|e| !e.eq_ignore_ascii_case("md"))
        .unwrap_or(true)
    {
        return None;
    }
    if p.components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return None;
    }
    let real = dunce::canonicalize(&p).ok()?;
    for hub in read_hub_list() {
        let Ok(dir) = dunce::canonicalize(memories_dir(&hub)) else {
            continue;
        };
        if real.parent() == Some(dir.as_path()) {
            return Some(real);
        }
    }
    None
}

pub fn hub_list() -> Vec<String> {
    read_hub_list()
}

pub fn same_folder(a: &str, b: &str) -> bool {
    if let (Ok(x), Ok(y)) = (dunce::canonicalize(a), dunce::canonicalize(b)) {
        return x == y;
    }
    let norm = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_lowercase();
    norm(a) == norm(b)
}

pub fn hub_registered(hub: &str) -> bool {
    read_hub_list().iter().any(|h| same_folder(h, hub))
}


pub fn hub_dir(hub: &str) -> PathBuf {
    memories_dir(hub)
}

pub fn notes_in(hub: &str) -> Vec<PathBuf> {
    hub_files(hub)
}

#[cfg(test)]
pub fn note_parts(path: &Path) -> Option<(String, Vec<String>, String)> {
    note_parts_checked(path).ok()
}

pub fn note_parts_checked(path: &Path) -> Result<(String, Vec<String>, String), String> {
    let raw = read_editable_note(path)?
        .ok_or("That memory could not be read safely; the source file is unchanged.")?;
    let f = split_front(&raw, path);
    Ok((f.title, f.extras, f.body))
}

pub fn note_parts_bounded(path: &Path, max_bytes: usize) -> Option<(String, String, bool)> {
    note_preview(path, max_bytes).map(|(title, _, body, clipped)| (title, body, clipped))
}

pub fn note_preview(path: &Path, max_bytes: usize) -> Option<(String, Vec<String>, String, bool)> {
    let max_bytes = max_bytes.min(EDITABLE_NOTE_MAX_BYTES);
    use std::io::Read;
    let file = std::fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let mut raw = Vec::with_capacity(max_bytes.min(64 * 1024));
    file.take(max_bytes as u64 + 4).read_to_end(&mut raw).ok()?;
    let valid = match std::str::from_utf8(&raw[..raw.len().min(max_bytes)]) {
        Ok(text) => text.len(),
        Err(error) if error.error_len().is_none() => error.valid_up_to(),
        Err(_) => return None,
    };
    let text = std::str::from_utf8(&raw[..valid]).ok()?;
    let front = split_front(text, path);
    Some((front.title, front.extras, front.body, size > valid as u64))
}

pub fn hub_of_path(path: &Path) -> Option<String> {
    let parent = dunce::canonicalize(path.parent()?).ok()?;
    read_hub_list().into_iter().find(|hub| {
        dunce::canonicalize(memories_dir(hub))
            .map(|d| d == parent)
            .unwrap_or(false)
    })
}

pub fn find_by_title(hub: &str, title: &str) -> Option<PathBuf> {
    let want = title.trim();
    if want.is_empty() {
        return None;
    }
    hub_files(hub)
        .into_iter()
        .find(|p| title_of(p).eq_ignore_ascii_case(want))
}

pub fn file_for_title(hub: &str, title: &str) -> PathBuf {
    memories_dir(hub).join(format!("{}.md", safe_file_name(title)))
}

fn oversized_note_error() -> String {
    "This memory is larger than the 4 MiB editor limit. The complete Markdown file is unchanged on disk. Open it in an external editor to view or edit the full file.".into()
}

fn read_editable_note(path: &Path) -> Result<Option<String>, String> {
    use std::io::Read;
    let Ok(file) = std::fs::File::open(path) else {
        return Ok(None);
    };
    let Ok(metadata) = file.metadata() else {
        return Ok(None);
    };
    if metadata.len() > EDITABLE_NOTE_MAX_BYTES as u64 {
        return Err(oversized_note_error());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize + 1);
    if file
        .take(EDITABLE_NOTE_MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return Ok(None);
    }
    if bytes.len() > EDITABLE_NOTE_MAX_BYTES {
        return Err(oversized_note_error());
    }
    Ok(String::from_utf8(bytes).ok())
}

pub fn memory_note_get(id: String) -> Result<Value, String> {
    let Some(path) = note_in_a_hub(&id) else {
        return Ok(Value::Null);
    };
    let Some(raw) = read_editable_note(&path)? else {
        return Ok(Value::Null);
    };
    let (title, body) = split_note(&raw, &path);
    remember_read(&path, &body);
    let hubs = read_hub_list();
    let all = read_all(&hubs);

    let hub = all
        .iter()
        .find(|n| n.path == path)
        .map(|n| n.hub.clone())
        .or_else(|| hub_of_path(&path))
        .unwrap_or_default();

    let links: Vec<Value> = outgoing_links(&body)
        .into_iter()
        .map(|t| {
            let id = resolve_link(&all, &hub, &t)
                .map(|n| json!(as_id(&n.path)))
                .unwrap_or(Value::Null);
            json!({ "title": t, "id": id })
        })
        .collect();

    let backlinks: Vec<Value> = all
        .iter()
        .filter(|n| n.path != path)
        .filter(|n| {
            n.links.iter().any(|t| {
                resolve_link(&all, &n.hub, t)
                    .map(|m| m.path == path)
                    .unwrap_or(false)
            })
        })
        .map(|n| json!({ "id": as_id(&n.path), "title": n.title }))
        .collect();

    Ok(json!({
        "id": as_id(&path),
        "hub": hub,
        "title": title,
        "file": path.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default(),
        "body": body,
        "words": word_count(&body),
        "links": links,
        "backlinks": backlinks,
        "metadataPartial": all.iter().any(|note| note.partial),
        "updatedAtMs": modified_ms(&path),
    }))
}

fn is_device_stem(stem: &str) -> bool {
    let s = stem.trim().to_ascii_uppercase();
    matches!(s.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (s.len() == 4
            && (s.starts_with("COM") || s.starts_with("LPT"))
            && s.as_bytes()[3].is_ascii_digit())
}

fn safe_file_name(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| {
            if r#"<>:"/\|?*"#.contains(c) || (c as u32) < 32 {
                '-'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        return "Untitled".into();
    }
    match trimmed.split_once('.') {
        Some((stem, rest)) if is_device_stem(stem) => format!("{stem}-.{rest}"),
        None if is_device_stem(&trimmed) => format!("{trimmed}-"),
        _ => trimmed,
    }
}

pub fn memory_note_create(hub: String, title: String) -> Result<Value, String> {
    create_note(&hub, &title, "you", true)
}

pub fn create_note(hub: &str, title: &str, by: &str, announce: bool) -> Result<Value, String> {
    publication_ready(hub)?;
    let title = title.trim().to_string();
    if title.is_empty() {
        return Ok(json!({ "ok": false, "error": "Give the memory a title." }));
    }
    if !hub_registered(hub) {
        return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
    }
    ensure_areas_once(hub);
    let dir = memories_dir(hub);
    if !dir.is_dir() {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    let path = dir.join(format!("{}.md", safe_file_name(&title)));
    let guard = lock_hub(hub);
    if !guard.held {
        return Err("The memory hub is busy. Retry creating the note; no file was changed.".into());
    }
    if path.exists() {
        return Ok(
            json!({ "ok": false, "error": format!("\"{title}\" already exists in this hub.") }),
        );
    }
    std::fs::write(&path, compose_note(&title, "")).map_err(|e| e.to_string())?;
    if announce {
        crate::memchange::record(crate::memchange::Change::new(hub, "created", &title, by));
    }
    Ok(json!({ "ok": true, "id": as_id(&path), "title": title }))
}


const RELINK_MAX_NOTES: usize = 2000;
const RELINK_MAX_BYTES: u64 = 1024 * 1024;

fn rewrite_links(raw: &str, old: &str, new: &str) -> Option<String> {
    let old = old.trim();
    if old.is_empty() {
        return None;
    }
    let chars: Vec<char> = raw.chars().collect();
    let mut out = String::with_capacity(raw.len() + 16);
    let mut i = 0usize;
    let mut changed = false;
    while i < chars.len() {
        if i + 1 < chars.len() && chars[i] == '[' && chars[i + 1] == '[' {
            let start = i + 2;
            let mut j = start;
            let mut closed = false;
            while j + 1 < chars.len() {
                if chars[j] == ']' && chars[j + 1] == ']' {
                    closed = true;
                    break;
                }
                if chars[j] == '\n' {
                    break;
                }
                j += 1;
            }
            if closed {
                let inner: String = chars[start..j].iter().collect();
                let (target, alias) = match inner.split_once('|') {
                    Some((t, a)) => (t, Some(a)),
                    None => (inner.as_str(), None),
                };
                if target.trim().eq_ignore_ascii_case(old) {
                    changed = true;
                    out.push_str("[[");
                    out.push_str(new.trim());
                    if let Some(a) = alias {
                        out.push('|');
                        out.push_str(a);
                    }
                    out.push_str("]]");
                } else {
                    out.push_str("[[");
                    out.push_str(&inner);
                    out.push_str("]]");
                }
                i = j + 2;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    changed.then_some(out)
}

fn relink(hub: &str, old: &str, new: &str, skip: &Path) -> Vec<Value> {
    let mut done = Vec::new();
    if old.trim().eq_ignore_ascii_case(new.trim()) {
        return done;
    }
    for path in notes_in(hub).into_iter().take(RELINK_MAX_NOTES) {
        if path == skip {
            continue;
        }
        if std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) > RELINK_MAX_BYTES {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Some(next) = rewrite_links(&raw, old, new) else {
            continue;
        };
        if std::fs::write(&path, next).is_err() {
            continue;
        }
        done.push(json!({ "id": as_id(&path), "title": title_of(&path) }));
    }
    done
}

fn relink_everywhere(hub: &str, old: &str, new: &str, skip: &Path) -> Vec<Value> {
    let mut done = relink(hub, old, new, skip);
    let others: Vec<String> = read_hub_list()
        .into_iter()
        .filter(|h| !same_hub(h, hub))
        .collect();
    if others.iter().any(|h| find_by_title(h, old).is_some()) {
        return done;
    }
    for other in others {
        if find_by_title(&other, new).is_some() {
            continue;
        }
        done.extend(relink(&other, old, new, skip));
    }
    done
}

fn safe_front_key(raw: &str) -> String {
    let k: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(32)
        .collect();
    if k.eq_ignore_ascii_case("title") {
        String::new()
    } else {
        k
    }
}

fn safe_front_value(raw: &str) -> String {
    let flat: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let squeezed = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = squeezed.chars().take(200).collect();
    if clipped.contains("---") {
        clipped.replace("---", "- - -")
    } else {
        clipped
    }
}

fn safe_tag(raw: &str) -> String {
    let one = safe_front_value(raw);
    let cleaned: String = one
        .chars()
        .map(|c| match c {
            ',' | '[' | ']' => ' ',
            _ => c,
        })
        .collect();
    cleaned
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(TAG_MAX_CHARS)
        .collect()
}

const TAGS_MAX: usize = 32;

const TAG_MAX_CHARS: usize = 64;
const TAGS_LINE_MAX_CHARS: usize = 1024;

fn tag_items(value: &str) -> Vec<String> {
    value
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .split(',')
        .map(|t| {
            t.trim()
                .trim_matches('"')
                .trim_matches('\'')
                .trim()
                .to_string()
        })
        .filter(|t| !t.is_empty())
        .collect()
}

fn apply_upserts(extras: &mut Vec<String>, upserts: &[(String, String)]) {
    for (key, value) in upserts {
        let key = safe_front_key(key);
        if key.is_empty() {
            continue;
        }
        let head = format!("{key}:");
        let existing = extras.iter().position(|l| l.starts_with(&head));
        let line = if key.eq_ignore_ascii_case("tags") {
            let mut all: Vec<String> = existing
                .map(|i| tag_items(extras[i].trim_start_matches(&head)))
                .unwrap_or_default();
            for t in tag_items(value) {
                if !all.iter().any(|k| k.eq_ignore_ascii_case(&t)) {
                    all.push(t);
                }
            }
            all.truncate(TAGS_MAX);
            let mut kept: Vec<String> = Vec::new();
            let mut width = 0usize;
            for t in all {
                let t = safe_tag(&t);
                if t.is_empty() {
                    continue;
                }
                let n = t.chars().count() + if kept.is_empty() { 0 } else { 2 };
                if width + n > TAGS_LINE_MAX_CHARS {
                    break;
                }
                width += n;
                kept.push(t);
            }
            format!("{key}: [{}]", kept.join(", "))
        } else {
            format!("{key}: {}", safe_front_value(value))
        };
        match existing {
            Some(i) => extras[i] = line,
            None => extras.push(line),
        }
    }
}

const LOCK_FILE: &str = "write.lock";
const LOCK_WAIT_MS: u128 = 4_000;
const LOCK_STALE_MS: u128 = 30_000;

pub struct HubLock {
    path: PathBuf,
    held: bool,
}

impl Drop for HubLock {
    fn drop(&mut self) {
        if self.held {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

pub fn lock_hub(hub: &str) -> HubLock {
    let dir = meta_dir(hub);
    let path = dir.join(LOCK_FILE);
    if std::fs::create_dir_all(&dir).is_err() {
        return HubLock { path, held: false };
    }
    let started = std::time::Instant::now();
    loop {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                use std::io::Write;
                let _ = write!(f, "{}", std::process::id());
                return HubLock { path, held: true };
            }
            Err(_) => {
                let stale = std::fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .map(|d| d.as_millis() > LOCK_STALE_MS)
                    .unwrap_or(false);
                if stale {
                    let _ = std::fs::remove_file(&path);
                    continue;
                }
            }
        }
        if started.elapsed().as_millis() > LOCK_WAIT_MS {
            return HubLock { path, held: false };
        }
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct ReadBaseline {
    bytes: usize,
    digest: [u8; 32],
    #[serde(skip)]
    persisted: bool,
}
fn last_read() -> &'static std::sync::Mutex<std::collections::HashMap<String, ReadBaseline>> {
    static L: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, ReadBaseline>>,
    > = std::sync::OnceLock::new();
    L.get_or_init(Default::default)
}
fn read_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}
fn baseline_path(key: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    let dir = DIR.get_or_init(|| {
        let born = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        crate::core::user_data_path()
            .join("memory-editor-baselines")
            .join(format!("{}-{born:x}", std::process::id()))
    });
    dir.join(
        Sha256::digest(key.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
            + ".json",
    )
}
fn remember_read(path: &Path, body: &str) {
    use sha2::{Digest, Sha256};
    let body = body.trim_end();
    let mut baseline = ReadBaseline {
        bytes: body.len(),
        digest: Sha256::digest(body.as_bytes()).into(),
        persisted: false,
    };
    let key = read_key(path);
    let mut map = last_read().lock().unwrap_or_else(|e| e.into_inner());
    let target = baseline_path(&key);
    let saved = (|| -> std::io::Result<()> {
        std::fs::create_dir_all(target.parent().unwrap())?;
        let temp = target.with_extension("saving");
        std::fs::write(
            &temp,
            serde_json::to_vec(&baseline).map_err(std::io::Error::other)?,
        )?;
        std::fs::rename(temp, &target)
    })();
    match saved {
        Ok(()) => baseline.persisted = true,
        Err(error) => crate::logline(&format!(
            "[memory] editor baseline remains pinned in RAM: {error}"
        )),
    }
    if map.len() >= 256 {
        if let Some(old) = map
            .iter()
            .find(|(_, value)| value.persisted)
            .map(|(key, _)| key.clone())
        {
            map.remove(&old);
        }
    }
    map.insert(key, baseline);
}
fn read_baseline(path: &Path) -> Option<ReadBaseline> {
    use std::io::Read;
    let key = read_key(path);
    if let Some(value) = last_read()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        return Some(value);
    }
    let mut bytes = Vec::new();
    std::fs::File::open(baseline_path(&key))
        .ok()?
        .take(4096)
        .read_to_end(&mut bytes)
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}
fn keep_an_unseen_append(path: &Path, on_disk: &str, wanted: &str) -> (String, bool) {
    use sha2::{Digest, Sha256};
    let Some(base) = read_baseline(path).filter(|base| base.bytes > 0) else {
        return (wanted.to_string(), false);
    };
    let disk = on_disk.trim_end();
    let want = wanted.trim_end();
    let matches = |text: &str| {
        text.get(..base.bytes).is_some_and(|prefix| {
            let digest: [u8; 32] = Sha256::digest(prefix.as_bytes()).into();
            digest == base.digest
        })
    };
    if disk.len() == base.bytes || !matches(disk) || !matches(want) {
        return (wanted.to_string(), false);
    }
    let tail = &disk[base.bytes..];
    if tail.trim().is_empty() || want.contains(tail.trim()) {
        return (wanted.to_string(), false);
    }
    (format!("{want}{tail}"), true)
}

pub enum NewBody<'a> {
    Set(String),
    Rewrite(Box<dyn FnOnce(&str) -> String + 'a>),
    CheckedRewrite(Box<dyn FnOnce(&str) -> Result<String, String> + 'a>),
}

pub fn memory_note_save(id: String, title: String, body: String) -> Result<Value, String> {
    save_note(id, title, NewBody::Set(body), &[], "you", None)
}

pub fn save_note(
    id: String,
    title: String,
    body: NewBody<'_>,
    upserts: &[(String, String)],
    by: &str,
    kind_hint: Option<&str>,
) -> Result<Value, String> {
    let Some(path) = note_in_a_hub(&id) else {
        return Ok(json!({ "ok": false, "error": "That is not a memory in one of your hubs." }));
    };
    let title = title.trim().to_string();
    if title.is_empty() {
        return Ok(json!({ "ok": false, "error": "Give the memory a title." }));
    }
    if !path.exists() {
        return Ok(json!({ "ok": false, "error": "That memory is no longer on disk." }));
    }

    let hub = hub_of_path(&path);
    if let Some(h) = hub.as_deref() {
        publication_ready(h)?;
        ensure_areas_once(h);
    }
    let _guard = hub.as_deref().map(lock_hub);

    let raw = match read_editable_note(&path) {
        Ok(Some(raw)) => raw,
        Ok(None) => {
            return Ok(
                json!({ "ok": false, "error": "This memory could not be read safely. The file is unchanged; check it in an external editor before saving again." }),
            )
        }
        Err(error) => return Ok(json!({ "ok": false, "error": error })),
    };
    let front = Some(split_front(&raw, &path));
    drop(raw);
    let was = front.as_ref().map(|f| f.title.clone()).unwrap_or_default();
    let mut extras = front.as_ref().map(|f| f.extras.clone()).unwrap_or_default();
    apply_upserts(&mut extras, upserts);
    let trimmed = front.as_ref().map(|f| f.truncated).unwrap_or(false);

    let on_disk = front.as_ref().map(|f| f.body.clone()).unwrap_or_default();
    let (body, kept_tail, editor_has) = match body {
        NewBody::Set(text) => {
            let (out, kept) = keep_an_unseen_append(&path, &on_disk, &text);
            (out, kept, Some(text))
        }
        NewBody::Rewrite(f) => {
            let base = if front.as_ref().map(|f| f.has_front).unwrap_or(true) {
                on_disk.clone()
            } else {
                drop_leading_h1(&on_disk, &title)
            };
            (f(&base), false, None)
        }
        NewBody::CheckedRewrite(f) => {
            let base = if front.as_ref().map(|f| f.has_front).unwrap_or(true) {
                on_disk.clone()
            } else {
                drop_leading_h1(&on_disk, &title)
            };
            match f(&base) {
                Ok(next) => (next, false, None),
                Err(error) => return Ok(json!({"ok":false,"error":error})),
            }
        }
    };

    let with_note = |v: Value| -> Value {
        let mut v = v;
        if let Some(o) = v.as_object_mut() {
            if trimmed {
                o.entry("note".to_string()).or_insert(Value::String(
                    "Saved. This note had more front matter than SpaleStudio carries, and the lines past that were not written back.".into(),
                ));
            }
            if kept_tail {
                o.insert("keptAnotherWritersAppend".to_string(), Value::Bool(true));
                o.entry("note".to_string()).or_insert(Value::String(
                    "Saved. Something else had added to this memory while it was open, and that text was kept at the end.".into(),
                ));
            }
        }
        v
    };
    let section = hub
        .as_deref()
        .map(|h| section_of_path(h, &path))
        .unwrap_or_default();
    let announce = |kind: &str, title: &str, summary: &str, links: Vec<String>| {
        if let Some(h) = hub.as_deref() {
            crate::memchange::record(
                crate::memchange::Change::new(h, kind, title, by)
                    .with_summary(summary)
                    .with_links(links)
                    .with_section(&section),
            );
        }
    };

    std::fs::write(&path, compose_note_keeping(&title, &extras, &body))
        .map_err(|e| e.to_string())?;
    if let Some(text) = &editor_has {
        remember_read(&path, text);
    }
    let links = outgoing_links(&body);

    let wanted = path.with_file_name(format!("{}.md", safe_file_name(&title)));
    if wanted != path && !was.trim().eq_ignore_ascii_case(title.trim()) {
        if wanted.exists() {
            announce(kind_hint.unwrap_or("updated"), &title, "saved", links);
            return Ok(with_note(json!({
                "ok": true, "id": as_id(&path), "title": title,
                "note": "Saved, but the file keeps its old name: another memory already uses the new one."
            })));
        }
        std::fs::rename(&path, &wanted).map_err(|e| e.to_string())?;
        if let Some(text) = &editor_has {
            remember_read(&wanted, text);
        }
        if let Some(h) = hub.as_deref() {
            rename_in_sections(h, &path, &wanted);
        }
        let relinked = match hub.as_deref() {
            Some(h) if !was.trim().is_empty() => relink_everywhere(h, &was, &title, &wanted),
            _ => Vec::new(),
        };
        announce(
            kind_hint.unwrap_or("renamed"),
            &title,
            &format!("renamed from {was}; {} note(s) relinked", relinked.len()),
            links,
        );
        return Ok(with_note(json!({
            "ok": true, "id": as_id(&wanted), "title": title, "renamed": true,
            "wasTitle": was, "relinked": relinked,
        })));
    }
    announce(kind_hint.unwrap_or("updated"), &title, "saved", links);
    Ok(with_note(
        json!({ "ok": true, "id": as_id(&path), "title": title }),
    ))
}

pub fn memory_note_delete(id: String) -> Result<Value, String> {
    let Some(path) = note_in_a_hub(&id) else {
        return Ok(json!({ "ok": false, "error": "That is not a memory in one of your hubs." }));
    };
    let title = title_of(&path);
    let hub = hub_of_path(&path);
    if let Some(h)=hub.as_deref(){publication_ready(h)?;}
    let section = hub
        .as_deref()
        .map(|h| section_of_path(h, &path))
        .unwrap_or_default();
    let ok = std::fs::remove_file(&path).is_ok();
    if ok {
        if let Some(h) = hub.as_deref() {
            crate::memchange::record(
                crate::memchange::Change::new(h, "deleted", &title, "you").with_section(&section),
            );
        }
    }
    Ok(json!({ "ok": ok }))
}


fn section_id() -> String {
    let n = core::now_ms();
    format!("sec-{:x}", n)
}

pub fn memory_section_create(hub: String, name: String) -> Result<Value, String> {
    if !hub_registered(&hub) {
        return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
    }
    let name = name.trim().to_string();
    if name.is_empty() {
        return Ok(json!({ "ok": false, "error": "Give the section a name." }));
    }
    let mut doc = read_index(&hub);
    let mut list = doc
        .get("sections")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let id = section_id();
    list.push(json!({ "id": id, "name": name, "memoryFiles": [] }));
    doc.insert("sections".into(), Value::Array(list));
    write_index(&hub, &doc)?;
    Ok(json!({ "ok": true, "id": id, "name": name }))
}

pub fn memory_section_rename(hub: String, id: String, name: String) -> Result<Value, String> {
    if !hub_registered(&hub) {
        return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
    }
    let name = name.trim().to_string();
    if name.is_empty() {
        return Ok(json!({ "ok": false, "error": "Give the section a name." }));
    }
    let mut doc = read_index(&hub);
    let mut list = doc
        .get("sections")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut found = false;
    for sec in list.iter_mut() {
        if sec.get("id").and_then(|v| v.as_str()) == Some(id.as_str()) {
            sec["name"] = Value::String(name.clone());
            found = true;
        }
    }
    if !found {
        return Ok(json!({ "ok": false, "error": "That section is gone." }));
    }
    doc.insert("sections".into(), Value::Array(list));
    write_index(&hub, &doc)?;
    Ok(json!({ "ok": true }))
}

pub fn memory_section_delete(hub: String, id: String) -> Result<Value, String> {
    if !hub_registered(&hub) {
        return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
    }
    let mut doc = read_index(&hub);
    let list: Vec<Value> = doc
        .get("sections")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|sec| sec.get("id").and_then(|v| v.as_str()) != Some(id.as_str()))
        .collect();
    doc.insert("sections".into(), Value::Array(list));
    write_index(&hub, &doc)?;
    Ok(json!({ "ok": true }))
}

pub fn memory_section_assign(hub: String, file: String, section: String) -> Result<Value, String> {
    if !hub_registered(&hub) {
        return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
    }
    let mut doc = read_index(&hub);
    let mut list = doc
        .get("sections")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for sec in list.iter_mut() {
        let is_target = sec.get("id").and_then(|v| v.as_str()) == Some(section.as_str());
        let mut members: Vec<Value> = sec
            .get("memoryFiles")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|f| f.as_str() != Some(file.as_str()))
            .collect();
        if is_target {
            members.push(Value::String(file.clone()));
        }
        sec["memoryFiles"] = Value::Array(members);
    }
    doc.insert("sections".into(), Value::Array(list));
    write_index(&hub, &doc)?;
    Ok(json!({ "ok": true }))
}


pub const AREA_RAW: &str = "Raw";
pub const AREA_WIKI: &str = "Wiki";
pub const AREA_OUTPUT: &str = "Output";
pub const AREAS: [&str; 3] = [AREA_RAW, AREA_WIKI, AREA_OUTPUT];

fn area_id(area: &str) -> String {
    format!("sec-area-{}", area.to_ascii_lowercase())
}

pub fn area_section_id(hub: &str, area: &str) -> Option<String> {
    read_index(hub)
        .get("sections")?
        .as_array()?
        .iter()
        .find(|s| {
            s.get("name")
                .and_then(|n| n.as_str())
                .map(|n| n.trim().eq_ignore_ascii_case(area))
                .unwrap_or(false)
        })
        .and_then(|s| s.get("id").and_then(|v| v.as_str()).map(String::from))
}

pub fn ensure_areas(hub: &str) -> Result<(), String> {
    let mut doc = read_index(hub);
    let mut list = doc
        .get("sections")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let named = |list: &[Value], name: &str| {
        list.iter().any(|s| {
            s.get("name")
                .and_then(|n| n.as_str())
                .map(|n| n.trim().eq_ignore_ascii_case(name))
                .unwrap_or(false)
        })
    };
    let mut added = false;
    for area in AREAS {
        if !named(&list, area) {
            list.push(json!({ "id": area_id(area), "name": area, "memoryFiles": [] }));
            added = true;
        }
    }
    if !added {
        return Ok(());
    }
    doc.insert("sections".into(), Value::Array(list));
    write_index(hub, &doc)
}

fn areas_seen() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static S: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}

pub fn ensure_areas_once(hub: &str) {
    {
        let mut seen = areas_seen().lock().unwrap_or_else(|e| e.into_inner());
        if seen.len() > 256 {
            seen.clear();
        }
        if !seen.insert(hub.to_lowercase()) {
            return;
        }
    }
    if let Err(e) = ensure_areas(hub) {
        crate::logline(&format!("[memory] could not write the areas in {hub}: {e}"));
    }
}

pub fn section_map(hub: &str) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    let Some(sections) = read_index(hub)
        .get("sections")
        .and_then(|v| v.as_array())
        .cloned()
    else {
        return out;
    };
    for sec in sections {
        let Some(name) = sec.get("name").and_then(|n| n.as_str()) else {
            continue;
        };
        let Some(members) = sec.get("memoryFiles").and_then(|v| v.as_array()) else {
            continue;
        };
        for f in members {
            if let Some(file) = f.as_str() {
                out.entry(file.to_lowercase())
                    .or_insert_with(|| name.to_string());
            }
        }
    }
    out
}

pub fn section_of_file(hub: &str, file_name: &str) -> String {
    section_map(hub)
        .remove(&file_name.to_lowercase())
        .unwrap_or_default()
}

pub fn section_of_path(hub: &str, path: &Path) -> String {
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else {
        return String::new();
    };
    section_of_file(hub, &name)
}

pub fn file_into_area(hub: &str, path: &Path, area: &str) -> bool {
    if !AREAS.contains(&area) {
        return false;
    }
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else {
        return false;
    };
    if ensure_areas(hub).is_err() {
        return false;
    }
    if !section_of_file(hub, &name).is_empty() {
        return false;
    }
    let Some(id) = area_section_id(hub, area) else {
        return false;
    };
    memory_section_assign(hub.to_string(), name, id)
        .map(|v| v["ok"] == json!(true))
        .unwrap_or(false)
}

pub fn notes_in_area(hub: &str, area: &str) -> Vec<PathBuf> {
    let Some(id) = area_section_id(hub, area) else {
        return Vec::new();
    };
    let members: std::collections::HashSet<String> = read_index(hub)
        .get("sections")
        .and_then(|v| v.as_array())
        .and_then(|a| {
            a.iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
                .cloned()
        })
        .and_then(|s| s.get("memoryFiles").and_then(|v| v.as_array()).cloned())
        .map(|a| {
            a.iter()
                .filter_map(|f| f.as_str())
                .map(|n| n.to_lowercase())
                .collect()
        })
        .unwrap_or_default();
    let mut out: Vec<(i64, PathBuf)> = hub_files(hub)
        .into_iter()
        .filter(|p| {
            p.file_name()
                .map(|n| members.contains(&n.to_string_lossy().to_lowercase()))
                .unwrap_or(false)
        })
        .map(|p| (modified_ms(&p), p))
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().map(|(_, p)| p).collect()
}

fn rename_in_sections(hub: &str, was: &Path, now: &Path) {
    let (Some(old), Some(new)) = (
        was.file_name().map(|n| n.to_string_lossy().to_string()),
        now.file_name().map(|n| n.to_string_lossy().to_string()),
    ) else {
        return;
    };
    let mut doc = read_index(hub);
    let Some(mut list) = doc.get("sections").and_then(|v| v.as_array()).cloned() else {
        return;
    };
    let mut moved = false;
    for sec in list.iter_mut() {
        let Some(members) = sec.get("memoryFiles").and_then(|v| v.as_array()).cloned() else {
            continue;
        };
        let next: Vec<Value> = members
            .into_iter()
            .map(|f| match f.as_str() {
                Some(n) if n.eq_ignore_ascii_case(&old) => {
                    moved = true;
                    Value::String(new.clone())
                }
                _ => f,
            })
            .collect();
        sec["memoryFiles"] = Value::Array(next);
    }
    if !moved {
        return;
    }
    doc.insert("sections".into(), Value::Array(list));
    if let Err(e) = write_index(hub, &doc) {
        crate::logline(&format!(
            "[memory] a rename in {hub} left its section behind: {e}"
        ));
    }
}

pub fn front_key_of(path: &Path, key: &str) -> String {
    let Some((_, extras, _, _)) = note_preview(path, 64 * 1024) else {
        return String::new();
    };
    let head = format!("{}:", key.to_lowercase());
    extras
        .iter()
        .find(|l| l.to_lowercase().starts_with(&head))
        .map(|l| l[head.len()..].trim().to_string())
        .unwrap_or_default()
}

#[cfg(test)]
pub fn set_front_key(path: &Path, key: &str, value: &str) -> Result<bool, String> {
    set_front_key_checked(path, key, value, None)
}

pub fn set_front_key_if_body_matches(
    path: &Path,
    key: &str,
    value: &str,
    expected_title: &str,
    expected_body: &str,
) -> Result<bool, String> {
    set_front_key_checked(path, key, value, Some((expected_title, expected_body)))
}

fn set_front_key_checked(
    path: &Path,
    key: &str,
    value: &str,
    expected: Option<(&str, &str)>,
) -> Result<bool, String> {
    let Some(path) = note_in_a_hub(&path.to_string_lossy()) else {
        return Ok(false);
    };
    let hub = hub_of_path(&path);
    if let Some(h)=hub.as_deref(){publication_ready(h)?;}
    let _guard = hub.as_deref().map(lock_hub);
    let raw = read_editable_note(&path)?
        .ok_or("This memory could not be read safely; the source file is unchanged.")?;
    let front = split_front(&raw, &path);
    if expected.is_some_and(|(title, body)| title != front.title || body != front.body) {
        return Ok(false);
    }
    let mut extras = front.extras.clone();
    apply_upserts(&mut extras, &[(key.to_string(), value.to_string())]);
    std::fs::write(
        &path,
        compose_note_keeping(&front.title, &extras, &front.body),
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

pub fn memory_hub_rename(hub: String, name: String) -> Result<Value, String> {
    if !hub_registered(&hub) {
        return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
    }
    let name = name.trim().to_string();
    if name.is_empty() {
        return Ok(json!({ "ok": false, "error": "Give the hub a name." }));
    }
    let mut doc = read_index(&hub);
    doc.insert("name".into(), Value::String(name.clone()));
    write_index(&hub, &doc)?;
    Ok(json!({ "ok": true, "name": name }))
}

pub fn memory_discover_hubs(
    roots: Option<Vec<String>>,
    max_depth: Option<usize>,
) -> Result<Value, String> {
    let depth = max_depth.unwrap_or(3).min(4);
    let roots = roots.unwrap_or_else(|| {
        let mut r = Vec::new();
        if let Ok(h) = std::env::var("USERPROFILE") {
            if Path::new(&h).is_dir() {
                r.push(h);
            }
        }
        for d in ["D:\\", "D:\\projects"] {
            if Path::new(d).is_dir() {
                r.push(d.to_string());
            }
        }
        r
    });
    let known: Vec<String> = read_hub_list().iter().map(|h| h.to_lowercase()).collect();
    let started = std::time::Instant::now();
    let mut found: Vec<Value> = Vec::new();

    fn walk(
        dir: &Path,
        depth: usize,
        max: usize,
        known: &[String],
        out: &mut Vec<Value>,
        started: &std::time::Instant,
    ) {
        if depth > max || started.elapsed() > std::time::Duration::from_secs(3) {
            return;
        }
        if is_hub_dir(dir) {
            let root = dir.to_string_lossy().to_string();
            if !known.contains(&root.to_lowercase())
                && !out
                    .iter()
                    .any(|h| h["path"].as_str() == Some(root.as_str()))
            {
                out.push(json!({
                    "path": root,
                    "name": hub_display_name(&root),
                    "count": hub_files(&root).len(),
                }));
            }
        }
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for e in rd.flatten() {
            let p = e.path();
            if !p.is_dir() {
                continue;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') && name != HUB_DIR {
                continue;
            }
            if matches!(
                name.as_str(),
                "node_modules"
                    | "target"
                    | "AppData"
                    | "Windows"
                    | "$Recycle.Bin"
                    | "Program Files"
                    | "Program Files (x86)"
                    | "ProgramData"
                    | "dist"
                    | "build"
                    | "venv"
                    | "__pycache__"
                    | "vendor"
                    | "OneDrive"
                    | "System Volume Information"
            ) {
                continue;
            }
            walk(&p, depth + 1, max, known, out, started);
        }
    }

    for r in &roots {
        walk(Path::new(r), 0, depth, &known, &mut found, &started);
    }
    for h in &found {
        if let Some(p) = h["path"].as_str() {
            remember(discovered(), p);
        }
    }
    Ok(json!(found))
}

pub fn memory_graph() -> Result<Value, String> {
    let hubs = read_hub_list();
    let all = read_all(&hubs);

    let mut positions = serde_json::Map::new();
    for hub in &hubs {
        let p = memories_dir(hub).join(LAYOUT_FILE);
        if let Ok(text) = std::fs::read_to_string(&p) {
            if let Ok(v) = serde_json::from_str::<Value>(&text) {
                if let Some(map) = v.get("positions").and_then(|x| x.as_object()) {
                    for (k, val) in map {
                        positions.insert(k.clone(), val.clone());
                    }
                }
            }
        }
    }

    let nodes: Vec<Value> = all
        .iter()
        .map(|n| {
            let id = as_id(&n.path);
            let pos = positions.get(&id);
            json!({
                "id": id,
                "title": n.title,
                "hub": n.hub,
                "words": n.words,
                "x": pos.and_then(|p| p.get("x")).cloned().unwrap_or(Value::Null),
                "y": pos.and_then(|p| p.get("y")).cloned().unwrap_or(Value::Null),
            })
        })
        .collect();

    let mut edges = Vec::new();
    for n in &all {
        for t in &n.links {
            if let Some(target) = resolve_link(&all, &n.hub, &t) {
                edges.push(json!({ "from": as_id(&n.path), "to": as_id(&target.path) }));
            }
        }
    }

    Ok(
        json!({ "nodes": nodes, "edges": edges, "metadataPartial": all.iter().any(|note| note.partial) }),
    )
}

pub fn memory_layout_save(hub: String, positions: Value) -> Result<Value, String> {
    publication_ready(&hub)?;
    if !hub_registered(&hub) {
        return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
    }
    let dir = memories_dir(&hub);
    if !dir.is_dir() {
        return Ok(json!({ "ok": false }));
    }
    let path = dir.join(LAYOUT_FILE);
    let mut doc = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    doc.insert("positions".into(), positions);
    let text = serde_json::to_string(&Value::Object(doc)).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

pub fn memory_summary() -> Result<Value, String> {
    let hubs = read_hub_list();
    let all = read_all(&hubs);
    let mut links = 0usize;
    for n in &all {
        links += n.links.len();
    }
    Ok(
        json!({ "hubs": hubs.len(), "notes": all.len(), "links": links, "metadataPartial": all.iter().any(|note| note.partial) }),
    )
}


pub fn meta_dir(hub: &str) -> PathBuf {
    if publication_pending(Path::new(hub)){return Path::new(hub).join(PUBLICATION_PENDING);}
    memories_dir(hub).join(META_DIR)
}

pub fn hot_path(hub: &str) -> PathBuf {
    meta_dir(hub).join("hot.md")
}

pub fn log_path(hub: &str) -> PathBuf {
    meta_dir(hub).join("log.md")
}

pub fn sessions_dir(hub: &str) -> PathBuf {
    meta_dir(hub).join("sessions")
}

pub fn safe_meta_name(raw: &str) -> String {
    let base = safe_file_name(raw);
    let mut base = base.replace("..", "-");
    while base.contains("..") {
        base = base.replace("..", "-");
    }
    let clipped: String = base.chars().take(64).collect();
    let trimmed = clipped.trim().trim_matches('.').trim().to_string();
    if trimmed.is_empty() {
        return "session".into();
    }
    let fixed = match trimmed.split_once('.') {
        Some((stem, rest)) if is_device_stem(stem) => format!("{stem}-.{rest}"),
        None if is_device_stem(&trimmed) => format!("{trimmed}-"),
        _ => trimmed,
    };
    let out: String = fixed.chars().take(64).collect();
    let out = out.trim_end_matches(['.', ' ']).to_string();
    if out.is_empty() {
        return "session".into();
    }
    out
}

pub fn session_path(hub: &str, session: &str) -> PathBuf {
    sessions_dir(hub).join(format!("{}.md", safe_meta_name(session)))
}

fn cap_head(lines: Vec<String>, max_lines: usize, max_bytes: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut bytes = 0usize;
    for line in lines.into_iter().take(max_lines) {
        let n = line.len() + 1;
        if bytes + n > max_bytes {
            break;
        }
        bytes += n;
        out.push(line);
    }
    out
}

fn ensure_meta(hub: &str) -> Result<(), String> {
    std::fs::create_dir_all(sessions_dir(hub)).map_err(|e| e.to_string())
}

fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    let tmp = path.with_extension(format!("writing.{}", std::process::id()));
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

fn prune_sessions(hub: &str) {
    let Ok(rd) = std::fs::read_dir(sessions_dir(hub)) else {
        return;
    };
    let mut files: Vec<(i64, PathBuf)> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .map(|x| x.eq_ignore_ascii_case("md"))
                    .unwrap_or(false)
        })
        .map(|p| (modified_ms(&p), p))
        .collect();
    if files.len() < SESSION_MAX_FILES {
        return;
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, p) in files.into_iter().skip(SESSION_MAX_FILES - 1) {
        let _ = std::fs::remove_file(p);
    }
}

pub fn log_prepend(hub: &str, lines: &[String]) -> Result<(), String> {
    if lines.is_empty() {
        return Ok(());
    }
    ensure_meta(hub)?;
    let _guard = lock_hub(hub);
    let path = log_path(hub);
    let old = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => {
            return Err(format!(
                "the journal is there but could not be read back: {e}"
            ))
        }
    };
    let mut all: Vec<String> = lines
        .iter()
        .rev()
        .map(|l| l.trim_end().to_string())
        .collect();
    all.extend(
        old.lines()
            .map(|l| l.trim_end().to_string())
            .filter(|l| !l.is_empty()),
    );
    let kept = cap_head(all, LOG_MAX_LINES, LOG_MAX_BYTES);
    write_atomic(&path, &(kept.join("\n") + "\n"))
}

pub fn log_head(hub: &str, n: usize) -> Vec<String> {
    std::fs::read_to_string(log_path(hub))
        .unwrap_or_default()
        .lines()
        .filter(|l| !l.trim().is_empty())
        .take(n.min(LOG_MAX_LINES))
        .map(|l| l.to_string())
        .collect()
}

pub fn session_append(hub: &str, session: &str, lines: &[String]) -> Result<(), String> {
    if lines.is_empty() {
        return Ok(());
    }
    ensure_meta(hub)?;
    let path = session_path(hub, session);
    let mut size = std::fs::metadata(&path)
        .map(|m| m.len() as usize)
        .unwrap_or(0);
    if size >= SESSION_MAX_BYTES {
        return Ok(());
    }
    let mut text = String::new();
    if size == 0 {
        prune_sessions(hub);
        let head = format!("# Session {}\n\n", safe_meta_name(session));
        size += head.len();
        text.push_str(&head);
    }
    let mut full = false;
    for l in lines {
        let one = l.trim_end();
        if size + one.len() + 1 > SESSION_MAX_BYTES {
            full = true;
            break;
        }
        size += one.len() + 1;
        text.push_str(one);
        text.push('\n');
    }
    let closing = if full {
        "\nThis slice reached its size limit and stops here.\n"
    } else {
        ""
    };
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    if !closing.is_empty() {
        let _ = f.write_all(closing.as_bytes());
    }
    Ok(())
}

pub fn hot_write(hub: &str, text: &str) -> Result<(), String> {
    ensure_meta(hub)?;
    let mut out = String::new();
    for line in text.lines() {
        if out.len() + line.len() + 1 > HOT_MAX_BYTES {
            break;
        }
        out.push_str(line);
        out.push('\n');
    }
    write_atomic(&hot_path(hub), &out)
}

pub fn hot_read(hub: &str, max_bytes: usize) -> String {
    let raw = std::fs::read_to_string(hot_path(hub)).unwrap_or_default();
    let cap = max_bytes.min(HOT_MAX_BYTES);
    let mut out = String::new();
    for line in raw.lines() {
        if out.len() + line.len() + 1 > cap {
            break;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

pub fn entry_note(hub: &str, max_bytes: usize) -> String {
    let named = memories_dir(hub).join(ENTRY_FILE);
    let path = if named.is_file() {
        Some(named)
    } else {
        hub_files(hub)
            .into_iter()
            .find(|p| title_of(p).eq_ignore_ascii_case(ENTRY_TITLE))
    };
    let Some(path) = path else {
        return String::new();
    };
    let max_bytes = max_bytes.min(512 * 1024);
    let Some((_, body, _)) =
        note_parts_bounded(&path, max_bytes.saturating_add(FRONT_MAX_BYTES + 1024))
    else {
        return String::new();
    };
    let mut out = String::new();
    for line in body.lines() {
        if out.len() + line.len() + 1 > max_bytes {
            break;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}


fn global_hub() -> Option<PathBuf> {
    let home = std::env::var("USERPROFILE").ok()?;
    if home.trim().is_empty() {
        return None;
    }
    Some(Path::new(&home).join(GLOBAL_HUB_DIR))
}

const ENTRY_BODY: &str = "\
# Memory index

This hub is a folder of plain Markdown. Every `.md` beside this file is one \
memory, and `[[Double brackets]]` link them by title.

## How it is organised

- One memory per claim worth keeping: a decision, a root cause, a convention.
- The title is the front-matter `title:` key, and it is what links point at.
- `_spale/` holds what SpaleStudio writes for itself — the journal, the daily \
digest, one file per session. It is not part of this index, it is regenerated, \
and it is not a place to write by hand.

## What an agent may do here

- Read this file first, then the memory it names.
- Add a memory when the fact will still be true in three weeks and is not \
obvious from reading the code.
- Never rewrite `index.json` or `_layout.json`. They are how the panel draws \
this folder, not content.
";

fn seed_hub_files(hub: &Path) -> Result<(), String> {
    publication_ready(&hub.to_string_lossy())?;
    let dir = memory_dir_of(hub);
    std::fs::create_dir_all(dir.join(META_DIR).join("sessions")).map_err(|e| e.to_string())?;
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
        let _ = std::fs::write(&ignore, "*\n");
    }
    let entry = dir.join(ENTRY_FILE);
    if !entry.exists() && find_by_title(&hub.to_string_lossy(), ENTRY_TITLE).is_none() {
        std::fs::write(&entry, compose_note(ENTRY_TITLE, ENTRY_BODY)).map_err(|e| e.to_string())?;
    }
    ensure_areas(&hub.to_string_lossy())?;
    Ok(())
}

pub(crate) fn automation_seed_files() -> Result<Vec<(String, Vec<u8>)>, String> {
    let sections:Vec<Value>=AREAS.iter().map(|area|json!({"id":area_id(area),"name":area,"memoryFiles":[]})).collect();
    Ok(vec![
        (".gitignore".into(),b"*\n".to_vec()),
        (ENTRY_FILE.into(),compose_note(ENTRY_TITLE,ENTRY_BODY).into_bytes()),
        (INDEX_FILE.into(),serde_json::to_vec_pretty(&json!({"sections":sections})).map_err(|e|e.to_string())?),
    ])
}

pub(crate) fn automation_register_published_hub(path:&str)->Result<bool,String>{register(path)}

fn register(path: &str) -> Result<bool, String> {
    let _registry=lock_hub_registry()?;
    let mut list = read_hub_list();
    if list.iter().any(|h| same_folder(h, path)) {
        return Ok(false);
    }
    list.push(path.to_string());
    write_hub_list(&list)?;
    Ok(true)
}

pub fn global_hub_path() -> Option<String> {
    global_hub().map(|p| p.to_string_lossy().to_string())
}

pub fn memory_global_hub_state() -> Result<Value, String> {
    let Some(p) = global_hub() else {
        return Ok(json!({ "ok": false, "error": "This machine has no user profile folder." }));
    };
    let path = p.to_string_lossy().to_string();
    Ok(json!({
        "ok": true,
        "path": path,
        "exists": is_hub_dir(&p),
        "registered": hub_registered(&path),
        "count": hub_files(&path).len(),
    }))
}

pub fn memory_seed_global_hub() -> Result<Value, String> {
    let Some(p) = global_hub() else {
        return Ok(json!({ "ok": false, "error": "This machine has no user profile folder." }));
    };
    std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
    seed_hub_files(&p)?;
    let path = p.to_string_lossy().to_string();
    let added = register(&path)?;
    if added {
        crate::memchange::record(
            crate::memchange::Change::new(
                &path,
                "created",
                &hub_display_name(&path),
                "SpaleStudio",
            )
            .with_summary("global hub seeded"),
        );
    }
    Ok(json!({ "ok": true, "path": path, "created": added, "count": hub_files(&path).len() }))
}

type Offers = std::sync::Mutex<std::collections::VecDeque<String>>;

fn offered() -> &'static Offers {
    static S: std::sync::OnceLock<Offers> = std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}

fn remember(set: &Offers, path: &str) {
    let key = path.to_lowercase();
    let mut s = set.lock().unwrap_or_else(|e| e.into_inner());
    if s.iter().any(|p| *p == key) {
        return;
    }
    while s.len() >= OFFER_MAX {
        s.pop_front();
    }
    s.push_back(key);
}

fn was_named(set: &Offers, path: &str) -> bool {
    let key = path.to_lowercase();
    set.lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|p| *p == key)
}

pub(crate) fn hub_refusal(path: &str) -> Option<String> {
    let p = Path::new(path);
    if path.trim().is_empty() || path.contains('\0') {
        return Some("Pick a folder first.".into());
    }
    if !p.is_dir() {
        return Some(format!("{path} is not a folder."));
    }
    if crate::trust::is_drive_root_or_home(path) {
        return Some(
            "A whole drive or your home folder is too big to be a hub. Pick a folder inside it."
                .into(),
        );
    }
    let user_data = core::real_resolve_public(&core::user_data_path().to_string_lossy());
    if core::contains_public(&user_data, &core::real_resolve_public(path)) {
        return Some("That folder belongs to SpaleStudio itself.".into());
    }
    None
}

pub fn memory_project_hub_state(project: String) -> Result<Value, String> {
    let project = project.trim().to_string();
    if let Some(error) = hub_refusal(&project) {
        return Ok(json!({ "ok": false, "error": error }));
    }
    remember(offered(), &project);
    let exists = is_hub_dir(Path::new(&project));
    Ok(json!({
        "ok": true,
        "path": project,
        "exists": exists,
        "registered": hub_registered(&project),
        "count": if exists { hub_files(&project).len() } else { 0 },
    }))
}

pub fn memory_project_hub_create(project: String) -> Result<Value, String> {
    let project = project.trim().to_string();
    if let Some(error) = hub_refusal(&project) {
        return Ok(json!({ "ok": false, "error": error }));
    }
    if !was_named(offered(), &project) {
        return Ok(json!({ "ok": false, "error": "Open that project in SpaleStudio first." }));
    }
    if !core::is_inside_trusted(&project) && !crate::trust::is_dialog_approved(&project) {
        return Ok(
            json!({ "ok": false, "error": "Open that folder in SpaleStudio first — a hub has to be a folder you have trusted." }),
        );
    }
    seed_hub_files(Path::new(&project))?;
    let added = register(&project)?;
    if added {
        crate::memchange::record(
            crate::memchange::Change::new(&project, "created", &hub_display_name(&project), "you")
                .with_summary("project hub created"),
        );
    }
    Ok(json!({ "ok": true, "path": project, "created": added, "count": hub_files(&project).len() }))
}

fn discovered() -> &'static Offers {
    static S: std::sync::OnceLock<Offers> = std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}

pub fn memory_hub_trust_and_add(path: String) -> Result<Value, String> {
    publication_ready(&path)?;
    let path = path.trim().to_string();
    if let Some(error) = hub_refusal(&path) {
        return Ok(json!({ "ok": false, "error": error }));
    }
    if !was_named(discovered(), &path) {
        return Ok(
            json!({ "ok": false, "error": "That folder was not one of the hubs SpaleStudio found." }),
        );
    }
    if !is_hub_dir(Path::new(&path)) {
        return Ok(json!({ "ok": false, "error": "That folder is no longer a hub." }));
    }
    let added = register(&path)?;
    if added {
        crate::memchange::record(
            crate::memchange::Change::new(&path, "created", &hub_display_name(&path), "you")
                .with_summary("hub added"),
        );
    }
    Ok(json!({ "ok": true, "path": path, "added": added, "count": hub_files(&path).len() }))
}

#[cfg(test)]
mod tests {
    use super::NewBody;
    use super::{
        apply_upserts, cap_head, compose_note, compose_note_keeping, hub_files, is_device_stem,
        lock_hub, memory_note_get, memory_note_save, meta_dir, note_parts, outgoing_links,
        safe_file_name, safe_front_value, safe_meta_name, safe_tag, save_note, seed_hub_files,
        split_front, split_note, tag_items, title_of, word_count, ENTRY_FILE, ENTRY_TITLE,
        LOCK_FILE, TAGS_LINE_MAX_CHARS, TAGS_MAX, TAG_MAX_CHARS,
    };
    use serde_json::json;
    use std::path::Path;

    #[test]
    fn finds_links_in_order_without_duplicates() {
        let body = "see [[NSIS installer traps]] and [[Tauri window controls]], \
                    then [[nsis installer traps]] again";
        assert_eq!(
            outgoing_links(body),
            vec!["NSIS installer traps", "Tauri window controls"]
        );
    }

    #[test]
    fn half_typed_brackets_are_not_links() {
        assert!(outgoing_links("a [[ half written").is_empty());
        assert!(outgoing_links("[[spanning\nlines]]").is_empty());
        assert!(outgoing_links("[[]]").is_empty());
    }

    #[test]
    fn reads_the_front_matter_title() {
        let raw = "---\ntitle: SpaleStudio releases\n---\n\nBody here.\n";
        let (title, body) = split_note(raw, Path::new("whatever.md"));
        assert_eq!(title, "SpaleStudio releases");
        assert_eq!(body.trim(), "Body here.");
    }

    #[test]
    fn a_plain_markdown_file_is_still_a_memory() {
        let (title, body) = split_note("no front matter\n", Path::new(r"C:\hub\Dobrodosao.md"));
        assert_eq!(title, "Dobrodosao");
        assert_eq!(body.trim(), "no front matter");
    }

    #[test]
    fn round_trips_through_compose() {
        let text = compose_note("A title", "line one\nline two");
        let (title, body) = split_note(&text, Path::new("x.md"));
        assert_eq!(title, "A title");
        assert_eq!(body.trim(), "line one\nline two");
    }

    #[test]
    fn file_names_survive_windows() {
        assert_eq!(safe_file_name("a/b:c?"), "a-b-c-");
        assert_eq!(safe_file_name("   "), "Untitled");
    }

    #[test]
    fn counts_words_not_characters() {
        assert_eq!(word_count("one two  three\nfour"), 4);
        assert_eq!(word_count("   "), 0);
    }


    #[test]
    fn keeps_every_key_it_does_not_know_in_the_order_it_found_them() {
        let raw = "---\ntitle: Hub registration\ntype: decision\ncreated: 2026-08-30\n\
                   status: seed\nsource: claude-code/tile-3\n---\n\nThe body.\n";
        let f = split_front(raw, Path::new("x.md"));
        assert!(!f.truncated);
        let (title, extras, body) = (f.title, f.extras, f.body);
        assert_eq!(title, "Hub registration");
        assert_eq!(
            extras,
            vec![
                "type: decision",
                "created: 2026-08-30",
                "status: seed",
                "source: claude-code/tile-3",
            ]
        );
        let out = compose_note_keeping(&title, &extras, &body);
        assert_eq!(out, raw);
        let back = split_front(&out, Path::new("x.md"));
        assert_eq!(
            (back.title.as_str(), back.body.trim()),
            ("Hub registration", "The body.")
        );
        assert_eq!(back.extras, extras);
    }

    #[test]
    fn a_human_edit_does_not_eat_the_rest_of_the_front_matter() {
        let on_disk = "---\ntitle: Old title\ntype: decision\n# a comment\nlinks:\n  - one\n\
                       ---\n\nfirst\n";
        let extras = split_front(on_disk, Path::new("x.md")).extras;
        let saved = compose_note_keeping("New title", &extras, "first\nsecond");
        let f = split_front(&saved, Path::new("x.md"));
        assert_eq!(f.title, "New title");
        assert_eq!(
            f.extras,
            vec!["type: decision", "# a comment", "links:", "  - one"]
        );
        assert_eq!(f.body.trim(), "first\nsecond");
    }

    #[test]
    fn a_note_with_no_title_key_still_resolves_the_way_it_always_did() {
        let f = split_front(
            "---\ntype: note\n---\n\nbody\n",
            Path::new(r"C:\h\Dobrodosao.md"),
        );
        assert_eq!(f.title, "Dobrodosao");
        assert_eq!(f.extras, vec!["type: note"]);
        assert_eq!(f.body.trim(), "body");
        let f2 = split_front("just text\n", Path::new(r"C:\h\Plain.md"));
        assert_eq!((f2.title.as_str(), f2.body.trim()), ("Plain", "just text"));
        assert!(f2.extras.is_empty());
    }

    #[test]
    fn an_indented_title_belongs_to_the_key_above_it() {
        let raw = "---\ntitle: The real one\ndescription:\n  title: a caption\n---\n\nbody\n";
        let f = split_front(raw, Path::new("x.md"));
        assert_eq!(f.title, "The real one");
        assert_eq!(f.extras, vec!["description:", "  title: a caption"]);
        let saved = compose_note_keeping(&f.title, &f.extras, &f.body);
        assert_eq!(saved, raw);
    }

    #[test]
    fn only_a_line_that_is_exactly_three_dashes_ends_the_front_matter() {
        let raw = "---\ntitle: T\n--- see below\nkeep: me\n-----\nalso: me\n---\n\nbody\n";
        let f = split_front(raw, Path::new("x.md"));
        assert_eq!(f.title, "T");
        assert_eq!(f.body.trim(), "body", "front matter leaked into the body");
        assert_eq!(
            f.extras,
            vec!["--- see below", "keep: me", "-----", "also: me"]
        );

        let rule = split_front("---\njust a rule\nand text\n", Path::new(r"C:\h\Notes.md"));
        assert_eq!(rule.title, "Notes");
        assert!(rule.body.contains("just a rule"), "{}", rule.body);
        assert!(rule.extras.is_empty());

        let crlf = split_front(
            "---\r\ntitle: T\r\ntype: decision\r\n---\r\n\r\nbody\r\n",
            Path::new("x.md"),
        );
        assert_eq!((crlf.title.as_str(), crlf.body.trim()), ("T", "body"));
        assert_eq!(crlf.extras, vec!["type: decision"]);
    }

    #[test]
    fn a_note_with_nothing_extra_is_written_exactly_as_before() {
        assert_eq!(compose_note("A", "b"), "---\ntitle: A\n---\n\nb\n");
        assert_eq!(compose_note_keeping("A", &[], "b"), compose_note("A", "b"));
    }

    #[test]
    fn a_key_that_would_break_the_block_is_not_written_back() {
        let evil = vec![
            "---".to_string(),
            "title: a second identity".to_string(),
            "ok: yes".to_string(),
        ];
        let out = compose_note_keeping("Real", &evil, "body");
        assert_eq!(out, "---\ntitle: Real\nok: yes\n---\n\nbody\n");
        assert_eq!(split_front(&out, Path::new("x.md")).title, "Real");
    }

    #[test]
    fn front_matter_is_bounded() {
        let mut raw = String::from("---\ntitle: T\n");
        for i in 0..500 {
            raw.push_str(&format!("k{i}: v\n"));
        }
        raw.push_str("---\n\nbody\n");
        let f = split_front(&raw, Path::new("x.md"));
        assert!(
            f.extras.len() <= super::FRONT_MAX_LINES,
            "{} lines",
            f.extras.len()
        );
        assert!(f.truncated);
    }


    fn scratch(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("spale-memvault-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".spalecontestmemory").join("_spale").join("sessions")).unwrap();
        dir
    }

    #[test]
    fn the_apps_own_files_are_not_memories() {
        let dir = scratch("hidden");
        let hub = dir.to_string_lossy().to_string();
        let mem = dir.join(".spalecontestmemory");
        std::fs::write(mem.join("A real note.md"), compose_note("A real note", "x")).unwrap();
        std::fs::write(mem.join("_layout.json"), "{}").unwrap();
        super::log_prepend(&hub, &["- one".into()]).unwrap();
        super::hot_write(&hub, "# Hot\n").unwrap();
        super::session_append(&hub, "sess-1", &["- started".into()]).unwrap();

        let files = super::hub_files(&hub);
        assert_eq!(files.len(), 1, "only the top-level note counts: {files:?}");
        assert!(super::log_path(&hub).is_file());
        assert!(super::hot_path(&hub).is_file());
        assert!(super::session_path(&hub, "sess-1").is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_journal_is_newest_first_and_bounded() {
        let dir = scratch("log");
        let hub = dir.to_string_lossy().to_string();
        super::log_prepend(&hub, &["- one".into(), "- two".into()]).unwrap();
        super::log_prepend(&hub, &["- three".into()]).unwrap();
        let head = super::log_head(&hub, 10);
        assert_eq!(head, vec!["- three", "- two", "- one"]);

        let many: Vec<String> = (0..super::LOG_MAX_LINES + 500)
            .map(|i| format!("- line {i}"))
            .collect();
        super::log_prepend(&hub, &many).unwrap();
        let all = super::log_head(&hub, super::LOG_MAX_LINES + 1000);
        assert!(all.len() <= super::LOG_MAX_LINES, "{} lines", all.len());
        let size = std::fs::metadata(super::log_path(&hub)).unwrap().len() as usize;
        assert!(size <= super::LOG_MAX_BYTES + 1, "{size} bytes");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_digest_is_bounded_however_much_is_handed_to_it() {
        let dir = scratch("hot");
        let hub = dir.to_string_lossy().to_string();
        let huge: String = (0..4000).map(|i| format!("- line {i}\n")).collect();
        super::hot_write(&hub, &huge).unwrap();
        let size = std::fs::metadata(super::hot_path(&hub)).unwrap().len() as usize;
        assert!(size <= super::HOT_MAX_BYTES, "{size} bytes");
        assert!(super::hot_read(&hub, 200).len() <= 200);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_journal_that_cannot_be_read_is_not_replaced_by_the_batch() {
        let dir = scratch("unreadable");
        let hub = dir.to_string_lossy().to_string();
        let path = super::log_path(&hub);
        let mut bytes = b"- the history\n".to_vec();
        bytes.extend_from_slice(&[0xff, 0xfe, 0x80, 0x9f]);
        std::fs::write(&path, &bytes).unwrap();

        assert!(super::log_prepend(&hub, &["- the new line".into()]).is_err());
        assert_eq!(
            std::fs::read(&path).unwrap(),
            bytes,
            "the journal was overwritten"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn one_call_cannot_walk_past_the_session_ceiling() {
        let dir = scratch("session-cap");
        let hub = dir.to_string_lossy().to_string();
        let flood: Vec<String> = (0..100_000).map(|i| format!("- line {i}")).collect();
        super::session_append(&hub, "s1", &flood).unwrap();
        let size = std::fs::metadata(super::session_path(&hub, "s1"))
            .unwrap()
            .len() as usize;
        assert!(size <= super::SESSION_MAX_BYTES + 80, "{size} bytes");
        let text = std::fs::read_to_string(super::session_path(&hub, "s1")).unwrap();
        assert!(
            text.ends_with("stops here.\n"),
            "the slice does not say it stopped"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn old_session_slices_do_not_pile_up_forever() {
        let dir = scratch("session-prune");
        let hub = dir.to_string_lossy().to_string();
        for i in 0..super::SESSION_MAX_FILES + 20 {
            super::session_append(&hub, &format!("s{i}"), &["- x".into()]).unwrap();
        }
        let n = std::fs::read_dir(super::sessions_dir(&hub))
            .unwrap()
            .count();
        assert!(n <= super::SESSION_MAX_FILES, "{n} slices");
        let last = format!("s{}", super::SESSION_MAX_FILES + 19);
        assert!(super::session_path(&hub, &last).is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_title_is_read_from_the_head_and_not_from_the_body() {
        let dir = scratch("title");
        let mem = dir.join(".spalecontestmemory");
        let path = mem.join("MEMORY.md");
        let mut raw = compose_note("Memory index", "the index");
        raw.push_str(&"filler filler filler\n".repeat(2000));
        std::fs::write(&path, raw).unwrap();
        assert_eq!(super::title_of(&path), "Memory index");
        let plain = mem.join("Dobrodosao.md");
        std::fs::write(&plain, "no front matter").unwrap();
        assert_eq!(super::title_of(&plain), "Dobrodosao");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_same_folder_test_folds_more_than_ascii() {
        assert!(super::same_folder(r"D:\Projekat\Šema", r"d:\projekat\šema"));
        assert!(super::same_folder(
            r"D:\Projekat\Šema\",
            r"D:\Projekat\Šema"
        ));
        assert!(!super::same_folder(
            r"D:\Projekat\Sema",
            r"D:\Projekat\Šema"
        ));
    }

    #[test]
    fn a_full_offer_list_drops_the_oldest_and_not_the_promise() {
        let set: super::Offers = Default::default();
        for i in 0..super::OFFER_MAX + 5 {
            super::remember(&set, &format!(r"D:\p{i}"));
        }
        assert!(!super::was_named(&set, r"D:\p0"));
        assert!(super::was_named(
            &set,
            &format!(r"D:\p{}", super::OFFER_MAX + 4)
        ));
        assert!(super::was_named(
            &set,
            &format!(r"D:\p{}", super::OFFER_MAX)
        ));
        assert!(set.lock().unwrap().len() <= super::OFFER_MAX);
    }

    #[test]
    fn bytes_bound_the_cap_as_well_as_lines() {
        let lines: Vec<String> = (0..10).map(|_| "x".repeat(100)).collect();
        assert_eq!(cap_head(lines.clone(), 100, 350).len(), 3);
        assert_eq!(cap_head(lines, 2, 100_000).len(), 2);
    }


    #[test]
    fn a_session_id_cannot_name_a_file_outside_the_folder() {
        let dir = std::path::PathBuf::from(r"C:\hub");
        for hostile in [
            r"..\..\..\Users\alex\.claude\settings",
            "../../evil",
            "..",
            "C:/Windows/System32/x",
            "a\nb",
            "   ",
            "",
        ] {
            let p = super::session_path(&dir.to_string_lossy(), hostile);
            assert_eq!(
                p.parent().map(|x| x.to_path_buf()),
                Some(super::sessions_dir(&dir.to_string_lossy())),
                "{hostile} escaped to {p:?}"
            );
            assert!(
                !p.to_string_lossy().contains(".."),
                "{hostile} kept a traversal"
            );
        }
    }


    fn scratch_outside_appdata(name: &str) -> std::path::PathBuf {
        let root = std::env::var("CARGO_TARGET_DIR")
            .map(|v| std::path::PathBuf::from(v.replace('/', "\\")))
            .unwrap_or_else(|_| std::env::current_dir().unwrap().join("target"));
        let dir = root.join(format!("spale-memvault-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".spalecontestmemory")).unwrap();
        dir
    }

    #[test]
    fn a_hub_nobody_discovered_cannot_be_added_by_asking() {
        let dir = scratch_outside_appdata("undiscovered");
        let path = dir.to_string_lossy().to_string();
        let out = super::memory_hub_trust_and_add(path.clone()).unwrap();
        assert_eq!(out["ok"], serde_json::json!(false));
        assert!(out["error"].as_str().unwrap().contains("found"), "{out}");
        assert!(!super::read_hub_list()
            .iter()
            .any(|h| h.eq_ignore_ascii_case(&path)));

        super::remember(super::discovered(), &path);
        assert!(super::was_named(super::discovered(), &path.to_uppercase()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn trust_rows_for(path: &str) -> i64 {
        let Some(conn) = super::core::db_open() else {
            return -1;
        };
        conn.query_row(
            "SELECT COUNT(*) FROM trusted_folders WHERE folder_path = ?1",
            [path],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(-2)
    }

    fn own_hub_list(dir: &Path) {
        let f = dir.join("memory-hubs.json");
        let _ = std::fs::write(&f, "[]");
        super::use_hub_list_at(&f);
    }

    #[test]
    #[cfg(windows)]
    fn automation_content_registry_serializes_writers_and_publishes_whole_lists() {
        let directory=std::env::temp_dir().join(format!("spale-hub-registry-{}",super::core::new_uuid()));
        std::fs::create_dir(&directory).unwrap();
        let previous=super::TEST_HUBS_FILE.with(|v|v.borrow().clone());
        own_hub_list(&directory);
        let guard=super::lock_hub_registry().unwrap();
        assert!(super::lock_hub_registry().is_err());
        super::write_hub_list(&["first".into()]).unwrap();
        assert_eq!(super::read_hub_list(),vec!["first"]);
        super::write_hub_list(&["first".into(),"second".into()]).unwrap();
        assert_eq!(super::read_hub_list(),vec!["first","second"]);
        drop(guard);assert!(super::lock_hub_registry().is_ok());
        super::TEST_HUBS_FILE.with(|v|*v.borrow_mut()=previous);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_discovered_hub_is_added_and_leaves_no_trust_grant_behind() {
        let dir = scratch_outside_appdata("discovered-add");
        own_hub_list(&dir);
        let path = dir.to_string_lossy().to_string();
        let before = trust_rows_for(&path);
        assert!(
            before >= 0,
            "the trust table was not readable, so this test would prove nothing"
        );

        super::remember(super::discovered(), &path);
        let out = super::memory_hub_trust_and_add(path.clone()).unwrap();
        assert_eq!(out["ok"], serde_json::json!(true), "{out}");
        assert_eq!(out["added"], serde_json::json!(true));
        assert!(
            super::hub_registered(&path),
            "the hub was not written to the list"
        );

        assert_eq!(trust_rows_for(&path), before, "a trust row was written");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_hub_that_was_offered_is_created_and_seeded() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch_outside_appdata("offered-create");
        own_hub_list(&dir);
        let path = dir.to_string_lossy().to_string();
        let before = trust_rows_for(&path);
        assert!(
            before >= 0,
            "the trust table was not readable, so this test would prove nothing"
        );
        crate::trust::note_dialog_approved(&path);

        let state = super::memory_project_hub_state(path.clone()).unwrap();
        assert_eq!(state["ok"], serde_json::json!(true), "{state}");
        let out = super::memory_project_hub_create(path.clone()).unwrap();
        assert_eq!(out["ok"], serde_json::json!(true), "{out}");
        assert!(super::hub_registered(&path));

        let mem = dir.join(".spalecontestmemory");
        assert!(mem.join(super::ENTRY_FILE).is_file());
        assert!(mem.join(super::META_DIR).join("sessions").is_dir());
        assert_eq!(
            std::fs::read_to_string(mem.join(".gitignore")).unwrap(),
            "*\n"
        );
        assert_eq!(
            super::title_of(&mem.join(super::ENTRY_FILE)),
            super::ENTRY_TITLE
        );
        assert_eq!(super::hub_files(&path).len(), 1);
        assert_eq!(trust_rows_for(&path), before, "a trust row was written");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_says_when_it_could_not_carry_all_the_front_matter() {
        let dir = scratch_outside_appdata("save-note");
        own_hub_list(&dir);
        let path = dir.to_string_lossy().to_string();
        super::remember(super::discovered(), &path);
        super::memory_hub_trust_and_add(path.clone()).unwrap();

        let file = dir.join(".spalecontestmemory").join("Big front matter.md");
        let mut raw = String::from("---\ntitle: Big front matter\n");
        for i in 0..500 {
            raw.push_str(&format!("k{i}: v\n"));
        }
        raw.push_str("---\n\nbody\n");
        std::fs::write(&file, raw).unwrap();

        let out = super::memory_note_save(
            file.to_string_lossy().to_string(),
            "Big front matter".into(),
            "body, edited".into(),
        )
        .unwrap();
        assert_eq!(out["ok"], serde_json::json!(true), "{out}");
        assert!(
            out["note"]
                .as_str()
                .unwrap_or_default()
                .contains("front matter"),
            "{out}"
        );

        let small = dir.join(".spalecontestmemory").join("Small.md");
        std::fs::write(&small, "---\ntitle: Small\ntype: decision\n---\n\nx\n").unwrap();
        let ok = super::memory_note_save(
            small.to_string_lossy().to_string(),
            "Small".into(),
            "y".into(),
        )
        .unwrap();
        assert!(ok["note"].is_null(), "{ok}");
        assert!(std::fs::read_to_string(&small)
            .unwrap()
            .contains("type: decision"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_hub_is_only_created_where_it_was_offered() {
        let dir = scratch_outside_appdata("unoffered");
        let path = dir.to_string_lossy().to_string();
        let out = super::memory_project_hub_create(path).unwrap();
        assert_eq!(out["ok"], serde_json::json!(false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_note_id_cannot_follow_a_junction_out_of_its_hub() {
        let dir = scratch_outside_appdata("junction");
        own_hub_list(&dir);
        let hub = dir.to_string_lossy().to_string();
        super::register(&hub).unwrap();
        assert!(super::hub_registered(&hub));

        let outside = dir.with_file_name(format!(
            "spale-memvault-junction-target-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&outside);
        std::fs::create_dir_all(&outside).unwrap();
        let victim = outside.join("secret.md");
        let before = "---\ntitle: Secret\n---\n\nnot ours\n";
        std::fs::write(&victim, before).unwrap();

        let link = dir.join(".spalecontestmemory").join("out");
        let made = std::process::Command::new("cmd")
            .args([
                "/c",
                "mklink",
                "/J",
                &link.to_string_lossy(),
                &outside.to_string_lossy(),
            ])
            .output()
            .expect("mklink did not run");
        assert!(
            link.is_dir(),
            "no junction was made, so this test would prove nothing: {}",
            format!(
                "{}{}",
                String::from_utf8_lossy(&made.stdout),
                String::from_utf8_lossy(&made.stderr)
            )
        );

        let id = link.join("secret.md").to_string_lossy().to_string();
        let saved =
            super::memory_note_save(id.clone(), "Owned".into(), "rewritten".into()).unwrap();
        assert_eq!(saved["ok"], serde_json::json!(false), "{saved}");
        assert_eq!(
            std::fs::read_to_string(&victim).unwrap(),
            before,
            "a save went through the junction"
        );
        assert!(
            !outside.join("Owned.md").exists(),
            "a rename went through the junction"
        );

        let deleted = super::memory_note_delete(id).unwrap();
        assert_eq!(deleted["ok"], serde_json::json!(false), "{deleted}");
        assert!(victim.is_file(), "a delete went through the junction");

        let dotted = dir
            .join(".spalecontestmemory")
            .join("..")
            .join("..")
            .join(outside.file_name().unwrap())
            .join("secret.md")
            .to_string_lossy()
            .to_string();
        assert_eq!(
            super::memory_note_delete(dotted).unwrap()["ok"],
            serde_json::json!(false)
        );
        assert!(victim.is_file());

        let _ = std::fs::remove_dir(&link);
        assert!(victim.is_file(), "the cleanup itself followed the junction");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn asking_about_a_folder_is_not_permission_to_write_into_it() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch_outside_appdata("ungranted");
        own_hub_list(&dir);
        let path = dir.to_string_lossy().to_string();

        let state = super::memory_project_hub_state(path.clone()).unwrap();
        assert_eq!(state["ok"], serde_json::json!(true), "{state}");
        let out = super::memory_project_hub_create(path.clone()).unwrap();
        assert_eq!(out["ok"], serde_json::json!(false), "{out}");

        let mem = dir.join(".spalecontestmemory");
        assert!(
            !mem.join(super::ENTRY_FILE).exists(),
            "a folder nobody granted was seeded"
        );
        assert!(
            !mem.join(".gitignore").exists(),
            "a folder nobody granted was written to"
        );
        assert!(!super::hub_registered(&path));
        assert!(
            !crate::trust::is_dialog_approved(&path),
            "a trust approval was handed out"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hub_is_one_row_however_its_name_is_spelled() {
        let dir = scratch_outside_appdata("šema");
        own_hub_list(&dir);
        let path = dir.to_string_lossy().to_string();
        let other_spelling = path.replace('š', "Š");
        assert_ne!(
            other_spelling, path,
            "the scratch folder has no non-ascii letter in it"
        );
        assert!(
            Path::new(&other_spelling).is_dir(),
            "the filesystem sees two folders, so this would prove nothing"
        );

        super::remember(super::discovered(), &path);
        assert_eq!(
            super::memory_hub_trust_and_add(path.clone()).unwrap()["added"],
            serde_json::json!(true)
        );

        super::remember(super::discovered(), &other_spelling);
        let again = super::memory_hub_trust_and_add(other_spelling.clone()).unwrap();
        assert_eq!(
            again["added"],
            serde_json::json!(false),
            "the same folder went in twice: {again}"
        );
        assert_eq!(
            super::read_hub_list().len(),
            1,
            "{:?}",
            super::read_hub_list()
        );

        let rm = super::memory_hub_remove(other_spelling).unwrap();
        assert_eq!(rm["removed"], serde_json::json!(true), "{rm}");
        assert!(
            !super::hub_registered(&path),
            "Remove left the folder on the list"
        );
        assert!(
            super::read_hub_list().is_empty(),
            "{:?}",
            super::read_hub_list()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_seeded_index_heading_matches_its_metadata_title() {
        let text = compose_note(super::ENTRY_TITLE, super::ENTRY_BODY);
        let f = split_front(&text, Path::new("MEMORY.md"));
        assert_eq!(f.title, super::ENTRY_TITLE);
        assert_eq!(
            f.body.lines().next(),
            Some(&*format!("# {}", super::ENTRY_TITLE)),
            "the seeded index has no H1"
        );
    }


    #[test]
    fn a_hub_gets_the_three_areas_and_keeps_the_ones_somebody_made() {
        let dir = scratch_outside_appdata("areas");
        own_hub_list(&dir);
        let hub = dir.to_string_lossy().to_string();
        super::register(&hub).unwrap();

        super::memory_section_create(hub.clone(), "Klijenti".into()).unwrap();
        let theirs = super::memory_section_create(hub.clone(), "wiki".into()).unwrap();
        let their_wiki = theirs["id"].as_str().unwrap().to_string();

        super::ensure_areas(&hub).unwrap();
        let names: Vec<String> = super::sections_of(&hub)
            .iter()
            .map(|s| s["name"].as_str().unwrap_or("").to_string())
            .collect();
        assert!(
            names.contains(&"Klijenti".to_string()),
            "a person's section was lost: {names:?}"
        );
        assert!(names.contains(&super::AREA_RAW.to_string()), "{names:?}");
        assert!(names.contains(&super::AREA_OUTPUT.to_string()), "{names:?}");
        assert_eq!(
            names
                .iter()
                .filter(|n| n.eq_ignore_ascii_case("wiki"))
                .count(),
            1,
            "{names:?}"
        );
        assert_eq!(
            super::area_section_id(&hub, super::AREA_WIKI).as_deref(),
            Some(their_wiki.as_str())
        );

        super::ensure_areas(&hub).unwrap();
        assert_eq!(super::sections_of(&hub).len(), names.len());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_memory_is_filed_once_and_a_rename_does_not_drop_it_out_of_its_area() {
        let dir = scratch_outside_appdata("areas-filing");
        own_hub_list(&dir);
        let hub = dir.to_string_lossy().to_string();
        super::register(&hub).unwrap();
        super::ensure_areas(&hub).unwrap();

        let note = dir.join(".spalecontestmemory").join("A capture.md");
        std::fs::write(&note, "---\ntitle: A capture\n---\n\nsomething\n").unwrap();
        assert!(super::file_into_area(&hub, &note, super::AREA_RAW));
        assert_eq!(super::section_of_path(&hub, &note), super::AREA_RAW);

        assert!(!super::file_into_area(&hub, &note, super::AREA_OUTPUT));
        assert_eq!(super::section_of_path(&hub, &note), super::AREA_RAW);

        let saved = super::memory_note_save(
            note.to_string_lossy().to_string(),
            "A better name".into(),
            "something".into(),
        )
        .unwrap();
        assert_eq!(saved["renamed"], serde_json::json!(true), "{saved}");
        let moved = dir.join(".spalecontestmemory").join("A better name.md");
        assert!(moved.is_file());
        assert_eq!(
            super::section_of_path(&hub, &moved),
            super::AREA_RAW,
            "the rename left the memory outside its area"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_front_matter_key_can_be_set_without_touching_the_body() {
        let dir = scratch_outside_appdata("front-key");
        own_hub_list(&dir);
        let hub = dir.to_string_lossy().to_string();
        super::register(&hub).unwrap();

        let note = dir.join(".spalecontestmemory").join("Marked.md");
        let body = "---\ntitle: Marked\ntype: decision\n---\n\nThe body, [[linked]] and all.\n";
        std::fs::write(&note, body).unwrap();
        assert!(super::set_front_key(&note, "distilled", "2026-08-31 12:00:00").unwrap());

        let (title, extras, kept) = super::note_parts(&note).unwrap();
        assert_eq!(title, "Marked");
        assert_eq!(kept.trim(), "The body, [[linked]] and all.");
        assert!(extras.iter().any(|l| l == "type: decision"), "{extras:?}");
        assert_eq!(
            super::front_key_of(&note, "distilled"),
            "2026-08-31 12:00:00"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_places_a_hub_may_never_be() {
        assert!(super::hub_refusal(r"C:\").is_some());
        if let Ok(home) = std::env::var("USERPROFILE") {
            assert!(super::hub_refusal(&home).is_some());
        }
        assert!(super::hub_refusal(&super::core::user_data_path().to_string_lossy()).is_some());
        assert!(super::hub_refusal("").is_some());
        assert!(super::hub_refusal(r"D:\this-does-not-exist-at-all").is_some());
    }

    #[test]
    fn a_session_id_cannot_be_a_windows_device() {
        assert_eq!(safe_meta_name("NUL"), "NUL-");
        assert_eq!(safe_meta_name("com1.md"), "com1-.md");
        assert_eq!(safe_meta_name("console"), "console");
        assert!(safe_meta_name(&"x".repeat(400)).len() <= 64);
        assert_eq!(safe_file_name("a/b"), "a-b");
    }

    #[test]
    fn a_memory_cannot_be_named_after_a_device() {
        assert_eq!(safe_file_name("NUL"), "NUL-");
        assert_eq!(safe_file_name("nul"), "nul-");
        assert_eq!(safe_file_name("Lpt9"), "Lpt9-");
        assert_eq!(safe_file_name("con.notes"), "con-.notes");
        assert_eq!(safe_file_name("Console layout"), "Console layout");
        assert_eq!(safe_file_name("Conventions"), "Conventions");
        for hostile in [
            "NUL",
            "nul.md",
            "CON.",
            "AUX",
            "com9.notes.md",
            "LPT1",
            "prn",
        ] {
            for name in [safe_file_name(hostile), safe_meta_name(hostile)] {
                let stem = name.split('.').next().unwrap_or("").to_string();
                assert!(!super::is_device_stem(&stem), "{hostile} produced {name}");
            }
        }
    }

    #[test]
    fn a_front_matter_value_can_never_look_like_a_fence() {
        let v = safe_front_value("a]\n---\ntitle: Hijacked\n");
        assert!(!v.contains("---"), "{v}");
        assert!(v.contains("- - -"), "{v}");
        assert_eq!(safe_front_value("--- leading"), "- - - leading");
        assert_eq!(safe_front_value("plain"), "plain");
    }

    #[test]
    fn an_agents_tags_are_added_to_a_persons_and_do_not_replace_them() {
        let mut extras = vec![
            "owner: spale".to_string(),
            "tags: [alpha, beta]".to_string(),
        ];
        apply_upserts(
            &mut extras,
            &[
                ("tags".into(), "[gamma, ALPHA]".into()),
                ("source".into(), "claude-code".into()),
            ],
        );
        let tags = extras
            .iter()
            .find(|l| l.starts_with("tags:"))
            .cloned()
            .unwrap();
        assert!(
            tags.contains("alpha") && tags.contains("beta") && tags.contains("gamma"),
            "{tags}"
        );
        assert_eq!(
            tag_items(tags.trim_start_matches("tags:")).len(),
            3,
            "{tags}"
        );
        assert!(extras.iter().any(|l| l == "owner: spale"));
        assert!(extras.iter().any(|l| l == "source: claude-code"));
        let many = (0..200)
            .map(|i| format!("t{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        apply_upserts(&mut extras, &[("tags".into(), many)]);
        let tags = extras
            .iter()
            .find(|l| l.starts_with("tags:"))
            .cloned()
            .unwrap();
        assert!(
            tag_items(tags.trim_start_matches("tags:")).len() <= TAGS_MAX,
            "{tags}"
        );
    }

    #[test]
    fn a_long_list_of_tags_loses_whole_tags_and_never_half_of_one() {
        let hand: Vec<String> = (0..12)
            .map(|i| format!("a-fairly-long-hand-written-tag-{i}"))
            .collect();
        let mut extras = vec![format!("tags: [{}]", hand.join(", "))];
        apply_upserts(&mut extras, &[("tags".into(), "[agent-tag]".into())]);
        let line = extras
            .iter()
            .find(|l| l.starts_with("tags:"))
            .cloned()
            .unwrap();
        let out = tag_items(line.trim_start_matches("tags:"));
        assert_eq!(out.len(), 13, "tags were dropped: {line}");
        for t in &hand {
            assert!(out.iter().any(|k| k == t), "{t} did not survive: {line}");
        }
        assert!(
            out.iter().any(|k| k == "agent-tag"),
            "the agent's own tag was not written: {line}"
        );
        for t in &out {
            assert!(
                hand.iter().any(|h| h == t) || t == "agent-tag",
                "a tag nobody wrote appeared: {t} in {line}"
            );
        }

        let many = (0..TAGS_MAX)
            .map(|i| format!("{}-{i}", "w".repeat(60)))
            .collect::<Vec<_>>();
        let mut extras = vec![format!("tags: [{}]", many.join(", "))];
        apply_upserts(&mut extras, &[("tags".into(), "[z]".into())]);
        let line = extras
            .iter()
            .find(|l| l.starts_with("tags:"))
            .cloned()
            .unwrap();
        assert!(
            line.chars().count() <= TAGS_LINE_MAX_CHARS + 16,
            "{}",
            line.chars().count()
        );
        for t in tag_items(line.trim_start_matches("tags:")) {
            assert!(
                many.iter().any(|m| m == &t) || t == "z",
                "a half tag was written: {t}"
            );
        }
    }

    #[test]
    fn a_tag_cannot_end_the_block_or_split_itself_in_two() {
        assert!(!safe_tag("a]\n---\ntitle: Hijacked").contains("---"));
        assert!(
            !safe_tag("one, two").contains(','),
            "a comma would be two tags on the way back"
        );
        assert!(!safe_tag("shut]").contains(']'));
        assert!(safe_tag(&"x".repeat(400)).chars().count() <= TAG_MAX_CHARS);
    }

    #[test]
    fn a_meta_name_keeps_its_bound_even_when_the_device_fix_adds_a_dash() {
        for raw in [
            "CON.".to_string() + &"y".repeat(200),
            "NUL".into(),
            "com1.md".into(),
            "x".repeat(400),
        ] {
            let out = safe_meta_name(&raw);
            assert!(
                out.chars().count() <= 64,
                "{} chars for {raw}: {out}",
                out.chars().count()
            );
        }
        let out = safe_meta_name(&("CON.".to_string() + &"y".repeat(200)));
        assert!(
            !is_device_stem(out.split('.').next().unwrap_or("")),
            "{out}"
        );
        assert_eq!(safe_meta_name("NUL"), "NUL-");
        assert_eq!(safe_meta_name("com1.md"), "com1-.md");
    }

    #[test]
    fn the_first_agent_write_does_not_leave_the_title_in_the_file_twice() {
        let dir = scratch_outside_appdata("h1-dupe");
        own_hub_list(&dir);
        let hub = dir.to_string_lossy().to_string();
        super::write_hub_list(&[hub.clone()]).unwrap();
        let file = dir.join(".spalecontestmemory").join("NSIS fork.md");
        std::fs::write(&file, "# NSIS fork\n\nThe installer is ours.\n").unwrap();

        let out = save_note(
            file.to_string_lossy().to_string(),
            "NSIS fork".into(),
            NewBody::Rewrite(Box::new(|old: &str| {
                format!("{}\n\nRelated: [[Release pipeline]]", old.trim_end())
            })),
            &[("updated".to_string(), "2026-08-30".to_string())],
            "claude-code",
            Some("linked"),
        )
        .unwrap();
        assert_eq!(out["ok"], json!(true), "{out}");
        let raw = std::fs::read_to_string(&file).unwrap();
        assert!(raw.starts_with("---\ntitle: NSIS fork\n"), "{raw}");
        assert!(
            !raw.contains("# NSIS fork"),
            "the heading is still there twice: {raw}"
        );
        assert!(
            raw.contains("The installer is ours."),
            "the body was lost: {raw}"
        );
        assert!(raw.contains("[[Release pipeline]]"), "{raw}");

        let other = dir.join(".spalecontestmemory").join("Kept.md");
        std::fs::write(&other, "# Something else\n\nbody\n").unwrap();
        save_note(
            other.to_string_lossy().to_string(),
            "Kept".into(),
            NewBody::Rewrite(Box::new(|old: &str| format!("{}\n\nmore", old.trim_end()))),
            &[],
            "claude-code",
            None,
        )
        .unwrap();
        assert!(std::fs::read_to_string(&other)
            .unwrap()
            .contains("# Something else"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn one_note_hub(name: &str, title: &str, body: &str) -> (std::path::PathBuf, String, String) {
        let dir = scratch_outside_appdata(name);
        own_hub_list(&dir);
        let hub = dir.to_string_lossy().to_string();
        super::write_hub_list(&[hub.clone()]).unwrap();
        let file = dir
            .join(".spalecontestmemory")
            .join(format!("{}.md", safe_file_name(title)));
        std::fs::write(&file, compose_note(title, body)).unwrap();
        (dir, hub, file.to_string_lossy().to_string())
    }

    #[test]
    fn note_open_accepts_the_exact_editor_byte_limit_and_rejects_larger_sources_unchanged() {
        let (dir, _hub, id) = one_note_hub("note-editor-budget", "Large", "small");
        let path = std::path::Path::new(&id);
        let unicode = "ž".repeat(1_100_000);
        std::fs::write(path, &unicode).unwrap();
        let opened = memory_note_get(id.clone()).unwrap();
        assert_eq!(opened["body"].as_str(), Some(unicode.as_str()));
        drop(opened);
        drop(unicode);

        let at_limit = "x".repeat(super::EDITABLE_NOTE_MAX_BYTES);
        std::fs::write(path, &at_limit).unwrap();
        let opened = memory_note_get(id.clone()).unwrap();
        assert_eq!(opened["body"].as_str(), Some(at_limit.as_str()));
        drop(opened);
        drop(at_limit);

        use std::io::Write;
        std::fs::OpenOptions::new()
            .append(true)
            .open(path)
            .unwrap()
            .write_all(b"y")
            .unwrap();
        let error = memory_note_get(id.clone()).unwrap_err();
        assert!(
            error.contains("4 MiB")
                && error.contains("unchanged")
                && error.contains("external editor")
        );
        let saved = memory_note_save(id.clone(), "Large".into(), "replacement".into()).unwrap();
        assert_eq!(saved["ok"], json!(false));
        assert_eq!(
            std::fs::metadata(path).unwrap().len(),
            super::EDITABLE_NOTE_MAX_BYTES as u64 + 1
        );
        let bytes = std::fs::read(path).unwrap();
        assert!(bytes[..super::EDITABLE_NOTE_MAX_BYTES]
            .iter()
            .all(|b| *b == b'x'));
        assert_eq!(bytes.last(), Some(&b'y'));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unreadable_note_is_never_saved_as_an_empty_existing_body() {
        let (dir, _hub, id) = one_note_hub("note-invalid-utf8", "Invalid", "initial");
        std::fs::write(&id, [0xff, 0xfe, 0x80]).unwrap();
        let result = memory_note_save(id.clone(), "Invalid".into(), "replacement".into()).unwrap();
        assert_eq!(result["ok"], json!(false));
        assert_eq!(std::fs::read(&id).unwrap(), vec![0xff, 0xfe, 0x80]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_ordinary_append_does_not_rename_the_persons_file() {
        let dir = scratch_outside_appdata("entry-rename");
        own_hub_list(&dir);
        let hub = dir.to_string_lossy().to_string();
        super::write_hub_list(&[hub.clone()]).unwrap();
        seed_hub_files(&dir).unwrap();
        let entry = dir.join(".spalecontestmemory").join(ENTRY_FILE);
        assert!(entry.is_file());

        let out = save_note(
            entry.to_string_lossy().to_string(),
            ENTRY_TITLE.into(),
            NewBody::Rewrite(Box::new(|old: &str| {
                format!("{old}\n\n- a line an agent added")
            })),
            &[],
            "claude-code",
            Some("updated"),
        )
        .unwrap();
        assert_eq!(out["ok"], json!(true), "{out}");
        assert!(
            out.get("renamed").is_none(),
            "the file was moved for a title that did not change: {out}"
        );
        assert!(entry.is_file(), "MEMORY.md is gone");
        assert!(!dir.join(".spalecontestmemory").join("Memory index.md").exists());

        seed_hub_files(&dir).unwrap();
        let named: Vec<_> = hub_files(&hub)
            .into_iter()
            .filter(|p| title_of(p) == ENTRY_TITLE)
            .collect();
        assert_eq!(named.len(), 1, "{named:?}");

        let out = memory_note_save(
            entry.to_string_lossy().to_string(),
            "Index of memories".into(),
            "b".into(),
        )
        .unwrap();
        assert_eq!(out["renamed"], json!(true), "{out}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_appends_to_one_note_all_land() {
        let (dir, _hub, id) = one_note_hub("append-race", "Shared", "");
        let list = dir.join("memory-hubs.json");
        const WRITERS: usize = 4;
        const EACH: usize = 10;
        let mut hands = Vec::new();
        for w in 0..WRITERS {
            let id = id.clone();
            let list = list.clone();
            hands.push(std::thread::spawn(move || {
                super::use_hub_list_at(&list);
                for i in 0..EACH {
                    let line = format!("- w{w} line {i}");
                    let out = save_note(
                        id.clone(),
                        "Shared".into(),
                        NewBody::Rewrite(Box::new(move |old: &str| {
                            if old.trim().is_empty() {
                                line
                            } else {
                                format!("{}\n{}", old.trim_end(), line)
                            }
                        })),
                        &[],
                        "agent",
                        Some("updated"),
                    )
                    .unwrap();
                    assert_eq!(out["ok"], json!(true), "{out}");
                }
            }));
        }
        for h in hands {
            h.join().unwrap();
        }
        let (_, _, body) = note_parts(std::path::Path::new(&id)).unwrap();
        let lines = body.lines().filter(|l| l.starts_with("- w")).count();
        assert_eq!(
            lines,
            WRITERS * EACH,
            "lost {} of {}\n{body}",
            WRITERS * EACH - lines,
            WRITERS * EACH
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_whole_body_save_keeps_an_append_it_never_saw() {
        let (dir, _hub, id) = one_note_hub("autosave-merge", "Shared note", "first paragraph");
        let opened = memory_note_get(id.clone()).unwrap();
        assert_eq!(opened["body"].as_str().unwrap().trim(), "first paragraph");

        save_note(
            id.clone(),
            "Shared note".into(),
            NewBody::Rewrite(Box::new(|old: &str| {
                format!("{}\n\n- from an agent", old.trim_end())
            })),
            &[],
            "codex",
            Some("updated"),
        )
        .unwrap();

        let out = memory_note_save(
            id.clone(),
            "Shared note".into(),
            "first paragraph and my own edit".into(),
        )
        .unwrap();
        assert_eq!(out["keptAnotherWritersAppend"], json!(true), "{out}");
        let (_, _, body) = note_parts(std::path::Path::new(&id)).unwrap();
        assert!(
            body.contains("and my own edit"),
            "the person's text was lost: {body}"
        );
        assert!(
            body.contains("- from an agent"),
            "the agent's append was erased: {body}"
        );

        let out = memory_note_save(
            id.clone(),
            "Shared note".into(),
            "first paragraph and my own edit, continued".into(),
        )
        .unwrap();
        assert_eq!(out["keptAnotherWritersAppend"], json!(true), "{out}");
        let (_, _, body) = note_parts(std::path::Path::new(&id)).unwrap();
        assert!(
            body.contains("- from an agent"),
            "the append was lost on the second autosave: {body}"
        );
        assert!(body.contains(", continued"), "{body}");

        let out = memory_note_save(id.clone(), "Shared note".into(), "start again".into()).unwrap();
        assert!(out.get("keptAnotherWritersAppend").is_none(), "{out}");
        let (_, _, body) = note_parts(std::path::Path::new(&id)).unwrap();
        assert_eq!(body.trim(), "start again", "{body}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hub_lock_is_given_up_rather_than_waited_on_for_ever() {
        let dir = scratch_outside_appdata("lock-stale");
        let hub = dir.to_string_lossy().to_string();
        let first = lock_hub(&hub);
        assert!(first.held);
        let path = meta_dir(&hub).join(LOCK_FILE);
        assert!(path.is_file());
        drop(first);
        assert!(!path.exists(), "the lock file outlived its guard");

        assert!(lock_hub(&hub).held);
        assert!(lock_hub(&hub).held);
        let _ = std::fs::remove_dir_all(&dir);
    }


    const TAGS: [&str; 3] = ["global", "project", "third"];

    fn three_hubs_sharing_a_title(name: &str, shared: &str) -> std::path::PathBuf {
        let root = scratch_outside_appdata(name);
        own_hub_list(&root);
        let mut hubs = Vec::new();
        for tag in TAGS {
            let mem = root.join(tag).join(".spalecontestmemory");
            std::fs::create_dir_all(&mem).unwrap();
            std::fs::write(
                mem.join(format!("{}.md", safe_file_name(shared))),
                compose_note(shared, &format!("The index of the {tag} hub.")),
            )
            .unwrap();
            std::fs::write(
                mem.join(format!("{tag} note.md")),
                compose_note(&format!("{tag} note"), &format!("points at [[{shared}]]")),
            )
            .unwrap();
            hubs.push(root.join(tag).to_string_lossy().to_string());
        }
        super::write_hub_list(&hubs).unwrap();
        root
    }

    fn note_at(root: &Path, tag: &str, file: &str) -> String {
        root.join(tag)
            .join(".spalecontestmemory")
            .join(file)
            .to_string_lossy()
            .to_string()
    }

    #[test]
    fn a_shared_title_resolves_inside_its_own_hub_first() {
        let root = three_hubs_sharing_a_title("link-same-hub", "Memory index");

        for tag in TAGS {
            let out = memory_note_get(note_at(&root, tag, &format!("{tag} note.md"))).unwrap();
            assert_eq!(
                out["links"][0]["id"],
                json!(note_at(&root, tag, "Memory index.md")),
                "{tag} linked out of its own hub: {out}"
            );

            let idx = memory_note_get(note_at(&root, tag, "Memory index.md")).unwrap();
            let backs = idx["backlinks"].as_array().unwrap();
            assert_eq!(backs.len(), 1, "{tag}: {idx}");
            assert_eq!(
                backs[0]["title"],
                json!(format!("{tag} note")),
                "{tag}: {idx}"
            );
        }

        let g = super::memory_graph().unwrap();
        let edges = g["edges"].as_array().unwrap();
        assert_eq!(edges.len(), 3, "{g}");
        for e in edges {
            let from = Path::new(e["from"].as_str().unwrap()).parent();
            let to = Path::new(e["to"].as_str().unwrap()).parent();
            assert_eq!(from, to, "an edge crossed hubs: {e}");
        }

        let rows = super::memory_notes_get().unwrap();
        let indexes: Vec<&serde_json::Value> = rows
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["title"] == json!("Memory index"))
            .collect();
        assert_eq!(indexes.len(), 3, "{rows}");
        for row in indexes {
            assert_eq!(row["linksIn"], json!(1), "{row}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_title_its_own_hub_does_not_have_still_reaches_across() {
        let root = three_hubs_sharing_a_title("link-across-hubs", "Memory index");
        let fourth = root.join("fourth").join(".spalecontestmemory");
        std::fs::create_dir_all(&fourth).unwrap();
        std::fs::write(
            fourth.join("Stranger.md"),
            compose_note("Stranger", "points at [[Memory index]]"),
        )
        .unwrap();
        let mut hubs = super::read_hub_list();
        hubs.push(root.join("fourth").to_string_lossy().to_string());
        super::write_hub_list(&hubs).unwrap();

        let out = memory_note_get(note_at(&root, "fourth", "Stranger.md")).unwrap();
        assert_eq!(
            out["links"][0]["id"],
            json!(note_at(&root, "global", "Memory index.md")),
            "a link with no note of its own name did not reach the first hub that had one: {out}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_rename_moves_the_links_that_pointed_here_and_leaves_the_ones_that_did_not() {
        let root = three_hubs_sharing_a_title("rename-three-hubs", "Memory index");
        let id = note_at(&root, "project", "Memory index.md");
        memory_note_get(id.clone()).unwrap();
        let out = memory_note_save(
            id,
            "Project index".into(),
            "The index of the project hub.".into(),
        )
        .unwrap();
        assert_eq!(out["renamed"], json!(true), "{out}");
        assert_eq!(out["relinked"].as_array().unwrap().len(), 1, "{out}");

        let read = |tag: &str| {
            std::fs::read_to_string(note_at(&root, tag, &format!("{tag} note.md"))).unwrap()
        };
        assert!(
            read("project").contains("[[Project index]]"),
            "{}",
            read("project")
        );
        for tag in ["global", "third"] {
            assert!(
                read(tag).contains("[[Memory index]]"),
                "the {tag} hub's link to its OWN index was rewritten: {}",
                read(tag)
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_rename_crosses_hubs_only_when_nothing_else_answered_to_the_name() {
        let root = scratch_outside_appdata("rename-across-hubs");
        own_hub_list(&root);
        let hubs: Vec<String> = ["owner", "reader"]
            .iter()
            .map(|tag| {
                std::fs::create_dir_all(root.join(tag).join(".spalecontestmemory")).unwrap();
                root.join(tag).to_string_lossy().to_string()
            })
            .collect();
        super::write_hub_list(&hubs).unwrap();

        let only = note_at(&root, "owner", "Only copy.md");
        std::fs::write(&only, compose_note("Only copy", "the one")).unwrap();
        let reader = note_at(&root, "reader", "Reader.md");
        std::fs::write(&reader, compose_note("Reader", "see [[Only copy]]")).unwrap();
        memory_note_get(only.clone()).unwrap();
        let out = memory_note_save(only, "Renamed copy".into(), "the one".into()).unwrap();
        assert_eq!(out["renamed"], json!(true), "{out}");
        assert!(
            std::fs::read_to_string(&reader)
                .unwrap()
                .contains("[[Renamed copy]]"),
            "a link that pointed here across hubs was left dangling: {out}"
        );

        let shared = note_at(&root, "owner", "Shared.md");
        std::fs::write(&shared, compose_note("Shared", "owner's own")).unwrap();
        std::fs::write(
            note_at(&root, "reader", "Shared.md"),
            compose_note("Shared", "reader's own"),
        )
        .unwrap();
        let reader2 = note_at(&root, "reader", "Reader two.md");
        std::fs::write(&reader2, compose_note("Reader two", "see [[Shared]]")).unwrap();
        memory_note_get(shared.clone()).unwrap();
        let out = memory_note_save(shared, "Owner shared".into(), "owner's own".into()).unwrap();
        assert_eq!(out["renamed"], json!(true), "{out}");
        assert_eq!(out["relinked"].as_array().unwrap().len(), 0, "{out}");
        assert!(
            std::fs::read_to_string(&reader2)
                .unwrap()
                .contains("[[Shared]]"),
            "a link that resolved inside its own hub was rewritten by another hub's rename"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_spale_memory_is_a_hub_and_resolution_has_no_side_effects() {
        let dir = std::env::temp_dir().join(format!("spale-hub-directory-{}", crate::core::new_uuid()));
        let unrelated = dir.join(".other-memory");
        std::fs::create_dir_all(&unrelated).unwrap();
        std::fs::write(unrelated.join("Kept.md"), "untouched").unwrap();
        let notes = dir.join(".spalecontestmemory");
        assert_eq!(super::memory_dir_of(&dir), notes);
        assert!(!super::is_hub_dir(&dir));
        assert!(!notes.exists(), "resolving a hub must not create or rename folders");
        std::fs::create_dir(&notes).unwrap();
        std::fs::write(notes.join("Current.md"), "current").unwrap();
        assert!(super::is_hub_dir(&dir));
        assert_eq!(super::memory_dir_of(&dir), notes);
        let pending = dir.join(super::PUBLICATION_PENDING);
        std::fs::write(&pending, "pending").unwrap();
        assert!(!super::is_hub_dir(&dir));
        assert_eq!(super::memory_dir_of(&dir), pending);
        assert_eq!(std::fs::read_to_string(unrelated.join("Kept.md")).unwrap(), "untouched");
        assert_eq!(std::fs::read_to_string(notes.join("Current.md")).unwrap(), "current");
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod resource_memory_tests {
    use super::*;
    #[test]
    fn hundreds_of_opened_notes_do_not_lose_the_first_append_baseline() {
        let root =
            std::env::temp_dir().join(format!("spale-baseline-probe-{}", std::process::id()));
        let first = root.join("first.md");
        let body = "šema baze\n".repeat(100_000);
        remember_read(&first, &body);
        for i in 0..300 {
            remember_read(&root.join(format!("{i}.md")), "tiny baseline");
        }
        let disk = body.trim_end().to_owned() + "\nagent append";
        let wanted = body.trim_end().to_owned() + "\nmy append";
        let (merged, kept) = keep_an_unseen_append(&first, &disk, &wanted);
        assert!(kept && merged.ends_with("my append\nagent append"));
        assert!(last_read().lock().unwrap().len() <= 256);
        assert!(
            std::mem::size_of::<ReadBaseline>() < 64,
            "baseline must not contain its original body"
        );
        let (rewritten, kept) = keep_an_unseen_append(&first, &disk, "rewritten middle");
        assert!(!kept);
        assert_eq!(rewritten, "rewritten middle");
    }
    #[test]
    fn link_scanning_preserves_unicode_alias_dedup_and_unclosed_lines() {
        assert_eq!(
            outgoing_links("[[Šema|alias]] [[Šema]] [[šema]] [[A\nbroken]] [[ B ]]"),
            vec!["Šema", "šema", "B"]
        );
    }
}
