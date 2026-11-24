use crate::{memjournal, memvault};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const DISTILLED_KEY: &str = "distilled";
const INDEXED_KEY: &str = "memory-indexed";
const RAW_INDEX_TITLE: &str = "Raw beleške";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DistillationMode { Off, SwarmEnd, Always }

fn mode_from_settings(settings: &Value) -> DistillationMode {
    match settings["swarmMemoryDistillation"].as_str() {
        Some("swarm-end") => DistillationMode::SwarmEnd,
        Some("always") => DistillationMode::Always,
        _ => DistillationMode::Off,
    }
}

fn configured_mode() -> DistillationMode {
    mode_from_settings(&crate::core::read_settings(crate::data::current_user_id()))
}

fn automatic_trigger(mode: DistillationMode, swarm_done: bool) -> bool {
    mode != DistillationMode::SwarmEnd || swarm_done
}

fn protected_title(title: &str) -> bool {
    let key = title.trim().to_lowercase();
    key.starts_with("swarm:") || key == RAW_INDEX_TITLE.to_lowercase()
        || key.starts_with(&format!("{} - ", RAW_INDEX_TITLE.to_lowercase()))
}

const DEBOUNCE_MS: i64 = 30 * 60 * 1000;

const RAW_BUDGET: usize = 24 * 1024;
const RAW_MAX_NOTES: usize = 16;
const RAW_SCAN_MAX: usize = 200;
const RAW_NOTE_MAX: usize = 8 * 1024;

const WIKI_TITLES_MAX: usize = 120;
const TITLE_CHARS: usize = 120;

const UPSERTS_MAX: usize = 8;
const UPSERT_BODY_MAX: usize = 8 * 1024;
const NOTE_BODY_MAX: usize = 128 * 1024;

const REPLY_MAX_BYTES: usize = 512 * 1024;
const TIMEOUT_MS: u64 = 5 * 60 * 1000;

pub const METERED_ENV: [&str; 8] = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_API_URL",
    "ANTHROPIC_CUSTOM_HEADERS",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "AWS_BEARER_TOKEN_BEDROCK",
];


#[derive(Default)]
struct Runs {
    last: std::collections::HashMap<String, i64>,
    indexed: std::collections::HashMap<String, i64>,
    outcome: std::collections::HashMap<String, (usize, usize)>,
    deferred: std::collections::HashMap<String, usize>,
    busy: bool,
    hub: Option<String>,
}

fn runs() -> &'static Mutex<Runs> {
    static R: std::sync::OnceLock<Mutex<Runs>> = std::sync::OnceLock::new();
    R.get_or_init(Default::default)
}

pub fn due(last: Option<i64>, now: i64, force: bool) -> bool {
    if force {
        return true;
    }
    match last {
        None => true,
        Some(then) => now.saturating_sub(then) >= DEBOUNCE_MS,
    }
}

pub struct Floor;

impl Drop for Floor {
    fn drop(&mut self) {
        let mut r = runs().lock().unwrap_or_else(|e| e.into_inner());
        r.busy = false;
        r.hub = None;
    }
}

pub fn take_the_floor() -> Option<Floor> {
    let mut r = runs().lock().unwrap_or_else(|e| e.into_inner());
    if r.busy {
        return None;
    }
    r.busy = true;
    Some(Floor)
}

fn last_run(hub: &str) -> Option<i64> {
    runs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .last
        .get(&hub.to_lowercase())
        .copied()
}

fn mark_run(hub: &str) {
    let mut r = runs().lock().unwrap_or_else(|e| e.into_inner());
    if r.last.len() > 256 {
        r.last.clear();
    }
    r.last.insert(hub.to_lowercase(), crate::core::now_ms());
}

fn last_index(hub: &str) -> Option<i64> {
    runs().lock().unwrap_or_else(|e| e.into_inner()).indexed.get(&hub.to_lowercase()).copied()
}

fn mark_index(hub: &str) {
    let mut r = runs().lock().unwrap_or_else(|e| e.into_inner());
    if r.indexed.len() > 256 { r.indexed.clear(); }
    r.indexed.insert(hub.to_lowercase(), crate::core::now_ms());
}

fn automatic_due(hub: &str, mode: DistillationMode, swarm_done: bool, now: i64) -> bool {
    let last = if mode == DistillationMode::Off { last_index(hub) } else { last_run(hub) };
    automatic_trigger(mode, swarm_done) && due(last, now, false)
}

fn last_outcome(hub: &str) -> Option<(usize, usize)> {
    runs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .outcome
        .get(&hub.to_lowercase())
        .copied()
}

fn mark_outcome(hub: &str, read: usize, made: usize) {
    let mut r = runs().lock().unwrap_or_else(|e| e.into_inner());
    if r.outcome.len() > 256 {
        r.outcome.clear();
    }
    r.outcome.insert(hub.to_lowercase(), (read, made));
}

fn running_hub() -> Option<String> {
    runs().lock().unwrap_or_else(|e| e.into_inner()).hub.clone()
}

fn mark_running(hub: &str) {
    runs().lock().unwrap_or_else(|e| e.into_inner()).hub = Some(hub.to_string());
}


#[cfg(test)]
fn test_cli() -> &'static Mutex<Option<PathBuf>> {
    static C: std::sync::OnceLock<Mutex<Option<PathBuf>>> = std::sync::OnceLock::new();
    C.get_or_init(Default::default)
}

#[cfg(test)]
pub fn use_cli_at(path: Option<&Path>) {
    *test_cli().lock().unwrap_or_else(|e| e.into_inner()) = path.map(|p| p.to_path_buf());
}

const CLI_MEMO_MS: i64 = 5 * 60 * 1000;

fn cli_memo() -> &'static Mutex<Option<(i64, Option<PathBuf>)>> {
    static C: std::sync::OnceLock<Mutex<Option<(i64, Option<PathBuf>)>>> =
        std::sync::OnceLock::new();
    C.get_or_init(Default::default)
}

pub fn cli_path() -> Option<PathBuf> {
    #[cfg(test)]
    {
        if let Some(p) = test_cli().lock().unwrap_or_else(|e| e.into_inner()).clone() {
            return Some(p);
        }
    }
    let now = crate::core::now_ms();
    if let Some((asked, answer)) = cli_memo().lock().unwrap_or_else(|e| e.into_inner()).clone() {
        if now.saturating_sub(asked) < CLI_MEMO_MS {
            return answer;
        }
    }
    let found = crate::toolchain::locate_cli("claude").or_else(|| {
        let p = PathBuf::from(crate::agent::claude_cli_path());
        p.is_file().then_some(p)
    });
    *cli_memo().lock().unwrap_or_else(|e| e.into_inner()) = Some((now, found.clone()));
    found
}

pub fn build_command(cli: &Path, cwd: &Path) -> std::process::Command {
    let mut cmd = std::process::Command::new(cli);
    cmd.arg("-p")
        .arg("--output-format")
        .arg("json")
        .current_dir(cwd)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    for key in METERED_ENV {
        cmd.env_remove(key);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn ask(
    cli: &Path,
    cwd: &Path,
    prompt: &str,
    lease: crate::resource::Lease,
) -> Result<String, String> {
    let out = crate::managed_process::run(
        build_command(cli, cwd),
        Some(prompt),
        Some(lease),
        std::time::Duration::from_millis(TIMEOUT_MS),
        REPLY_MAX_BYTES,
    )?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() {
        let why = String::from_utf8_lossy(&out.stderr)
            .trim()
            .chars()
            .take(200)
            .collect::<String>();
        return Err(if why.is_empty() {
            "the CLI said nothing".into()
        } else {
            why
        });
    }
    Ok(text)
}


pub struct RawNote {
    pub title: String,
    pub body: String,
}

pub fn build_prompt(raw: &[RawNote], shelf: &[String]) -> String {
    let mut out = String::with_capacity(RAW_BUDGET + 2048);
    out.push_str(
        "You are the librarian of a personal knowledge vault. The vault has three areas: \
Raw (notes dropped in as they were thought), Wiki (the structured reference shelf), and \
Output (things made by agents).\n\n\
Read the RAW NOTES below and write what belongs on the WIKI shelf: encyclopedic entries, \
each about ONE subject, written so somebody reading it in a year understands the thing \
without the raw note beside them. Merge related raw notes into one entry. Link between \
entries with [[Double brackets]] around the exact title, and prefer linking to a title \
that is already on the shelf.\n\n\
Answer with STRICT JSON and nothing else: an array of objects, at most 8, each\n\
  { \"title\": \"...\", \"body\": \"markdown...\", \"mergesInto\": \"an existing shelf title, or omit\" }\n\
No prose before or after the array, no code fence. If the raw notes say nothing worth \
shelving, answer with [].\n\n",
    );

    out.push_str("SHELF (existing wiki titles):\n");
    if shelf.is_empty() {
        out.push_str("- (the shelf is empty)\n");
    }
    for title in shelf.iter().take(WIKI_TITLES_MAX) {
        out.push_str("- ");
        out.push_str(&one_line(title, TITLE_CHARS));
        out.push('\n');
    }

    out.push_str("\nRAW NOTES:\n");
    let mut left = RAW_BUDGET;
    for note in raw {
        let title = one_line(&note.title, TITLE_CHARS);
        let head = format!("\n--- {title} ---\n");
        if left <= head.len() {
            break;
        }
        left -= head.len();
        let share = left.saturating_sub(1).min(RAW_NOTE_MAX);
        let mut end = note.body.len().min(share);
        while !note.body.is_char_boundary(end) {
            end -= 1;
        }
        let body = &note.body[..end];
        left = left.saturating_sub(body.len() + 1);
        out.push_str(&head);
        out.push_str(&body);
        out.push('\n');
    }
    out
}

fn one_line(raw: &str, max: usize) -> String {
    let flat: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    flat.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}


#[derive(Debug, Clone, PartialEq)]
pub struct Upsert {
    pub title: String,
    pub body: String,
    pub merges_into: String,
}

pub fn parse_reply(raw: &str) -> Vec<Upsert> {
    let inner = envelope_text(raw);
    let Some(value) = first_json_value(&inner) else {
        return Vec::new();
    };
    let items: Vec<Value> = match &value {
        Value::Array(a) => a.clone(),
        Value::Object(o) => o
            .values()
            .find_map(|v| v.as_array().cloned())
            .unwrap_or_else(|| vec![value.clone()]),
        _ => return Vec::new(),
    };

    let mut out: Vec<Upsert> = Vec::new();
    for item in items {
        if out.len() >= UPSERTS_MAX {
            break;
        }
        let Some(o) = item.as_object() else { continue };
        let title = one_line(
            o.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            TITLE_CHARS,
        );
        if title.is_empty() {
            continue;
        }
        let body: String = o
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(UPSERT_BODY_MAX)
            .collect();
        if body.trim().is_empty() {
            continue;
        }
        let merges_into = one_line(
            o.get("mergesInto").and_then(|v| v.as_str()).unwrap_or(""),
            TITLE_CHARS,
        );
        if out.iter().any(|u| u.title.eq_ignore_ascii_case(&title)) {
            continue;
        }
        out.push(Upsert {
            title,
            body,
            merges_into,
        });
    }
    out
}

fn envelope_text(raw: &str) -> String {
    let Ok(v) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}').trim()) else {
        return raw.to_string();
    };
    if v.get("is_error").and_then(|e| e.as_bool()).unwrap_or(false) {
        return String::new();
    }
    match v.get("result").and_then(|r| r.as_str()) {
        Some(text) => text.to_string(),
        None => raw.to_string(),
    }
}

fn first_json_value(text: &str) -> Option<Value> {
    let bytes = text.as_bytes();
    for (start, open) in text.char_indices() {
        let close = match open {
            '[' => b']',
            '{' => b'}',
            _ => continue,
        };
        let open = open as u8;
        let mut depth = 0usize;
        let mut in_string = false;
        let mut escaped = false;
        for i in start..bytes.len() {
            let b = bytes[i];
            if in_string {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    in_string = false;
                }
                continue;
            }
            match b {
                b'"' => in_string = true,
                x if x == open => depth += 1,
                x if x == close => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        return serde_json::from_str::<Value>(&text[start..=i]).ok();
                    }
                }
                _ => {}
            }
        }
        return None;
    }
    None
}


fn pending_raw(hub: &str) -> Vec<PathBuf> {
    memvault::notes_in_area(hub, memvault::AREA_RAW)
        .into_iter()
        .take(RAW_SCAN_MAX)
        .filter(|p| memvault::front_key_of(p, DISTILLED_KEY).trim().is_empty())
        .collect()
}

struct RawBatch {
    notes: Vec<RawNote>,
    consumed: Vec<(PathBuf, String, String)>,
    deferred: usize,
}

fn raw_batch(pending: &[PathBuf]) -> RawBatch {
    let mut batch = RawBatch {
        notes: Vec::new(),
        consumed: Vec::new(),
        deferred: 0,
    };
    let mut left = RAW_BUDGET;
    for path in pending {
        if batch.consumed.len() >= RAW_MAX_NOTES {
            batch.deferred += 1;
            continue;
        }
        let Some((title, body, clipped)) = memvault::note_parts_bounded(path, RAW_NOTE_MAX + 8192)
        else {
            batch.deferred += 1;
            continue;
        };
        let cost = format!("\n--- {} ---\n", one_line(&title, TITLE_CHARS)).len() + body.len() + 1;
        if clipped || body.len() > RAW_NOTE_MAX || (!body.trim().is_empty() && cost > left) {
            batch.deferred += 1;
            continue;
        }
        batch
            .consumed
            .push((path.clone(), title.clone(), body.clone()));
        if !body.trim().is_empty() {
            left -= cost;
            batch.notes.push(RawNote { title, body });
        }
    }
    batch
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

fn journal_line(read: usize, written: usize) -> String {
    if written == 0 {
        return format!(
            "read {}, nothing new for the wiki",
            plural(read, "raw note", "raw notes")
        );
    }
    format!(
        "distilled {} into {}",
        plural(read, "raw note", "raw notes"),
        plural(written, "wiki entry", "wiki entries"),
    )
}

fn shelf(hub: &str) -> Vec<String> {
    memvault::notes_in_area(hub, memvault::AREA_WIKI)
        .iter()
        .take(WIKI_TITLES_MAX)
        .map(|p| memvault::title_of(p))
        .filter(|t| !t.trim().is_empty() && !protected_title(t))
        .collect()
}

fn write_wiki(hub: &str, up: &Upsert) -> Option<String> {
    if protected_title(&up.title) || protected_title(&up.merges_into) {
        crate::logline("[memory] model output cannot replace or merge into a generated swarm note or Raw index");
        return None;
    }
    let merged = (!up.merges_into.trim().is_empty())
        .then(|| memvault::find_by_title(hub, &up.merges_into))
        .flatten();
    let title = match &merged {
        Some(p) => memvault::title_of(p),
        None => memvault::find_by_title(hub, &up.title)
            .map(|p| memvault::title_of(&p))
            .unwrap_or_else(|| up.title.clone()),
    };

    let existing = merged.or_else(|| memvault::find_by_title(hub, &title));
    let (path, created) = match existing {
        Some(p) => (p, false),
        None => {
            let out = memvault::create_note(hub, &title, "SpaleStudio", false).ok()?;
            let made = out["ok"] == json!(true);
            match (made, memvault::find_by_title(hub, &title)) {
                (true, _) => (memvault::file_for_title(hub, &title), true),
                (false, Some(p)) => (p, false),
                (false, None) => return None,
            }
        }
    };
    memvault::file_into_area(hub, &path, memvault::AREA_WIKI);

    let addition = up.body.trim_end().to_string();
    let heading = format!(
        "## {}",
        memjournal::stamp().chars().take(10).collect::<String>()
    );
    let next = memvault::NewBody::CheckedRewrite(Box::new(move |old: &str| {
        let joined = if old.trim().is_empty() {
            addition
        } else {
            format!("{}\n\n{heading}\n\n{addition}", old.trim_end())
        };
        if joined.len() > NOTE_BODY_MAX {
            return Err("This distillation would exceed the 128 KiB agent note budget. The existing wiki note is unchanged; use a linked continuation note.".into());
        }
        Ok(joined)
    }));

    let day: String = memjournal::stamp().chars().take(10).collect();
    let mut upserts = vec![("updated".to_string(), day.clone())];
    if created {
        upserts.push(("created".to_string(), day));
        upserts.push(("source".to_string(), "distiller".to_string()));
    }
    let saved = memvault::save_note(
        path.to_string_lossy().to_string(),
        title.clone(),
        next,
        &upserts,
        "SpaleStudio",
        Some(if created { "created" } else { "updated" }),
    )
    .ok()?;
    (saved["ok"] == json!(true)).then(|| saved["title"].as_str().unwrap_or(&title).to_string())
}

pub fn distill(hub: &str, force: bool) -> Result<(usize, usize), String> {
    distill_with_mode(hub, force, configured_mode())
}

fn distill_with_mode(hub: &str, force: bool, mode: DistillationMode) -> Result<(usize, usize), String> {
    if !force && mode == DistillationMode::Off {
        if !memvault::hub_registered(hub) { return Err("that folder is not one of your hubs".into()); }
        let Some(_floor) = take_the_floor() else { return Err("another hub is being distilled".into()); };
        if !due(last_index(hub), crate::core::now_ms(), false) { return Err("indexed recently".into()); }
        let indexed = index_raw(hub)?;
        mark_index(hub);
        return Ok((indexed, 0));
    }
    let out = distill_run(hub, force);
    if let Ok((read, made)) = out {
        mark_outcome(hub, read, made);
    }
    out
}

fn distill_run(hub: &str, force: bool) -> Result<(usize, usize), String> {
    if !memvault::hub_registered(hub) {
        return Err("that folder is not one of your hubs".into());
    }
    let Some(_floor) = take_the_floor() else {
        return Err("another hub is being distilled".into());
    };
    if !due(last_run(hub), crate::core::now_ms(), force) {
        return Err("distilled recently".into());
    }
    let Some(cli) = cli_path() else {
        return Err("the claude CLI is not installed on this computer".into());
    };
    let profile = crate::agent::claude_resource_context(
        &cli, &["-p".into(), "--output-format".into(), "json".into()], Path::new(hub),
        "native-memory-distill",
    );
    let lease = crate::resource::acquire_with_profile(
        "claude",
        &format!("memory-distill:{hub}"),
        if force { "interactive" } else { "background" },
        None, Some(profile),
    )?;
    mark_running(hub);

    memvault::ensure_areas_once(hub);

    let pending = pending_raw(hub);
    if pending.is_empty() {
        mark_run(hub);
        return Ok((0, 0));
    }
    let batch = raw_batch(&pending);
    {
        let mut state = runs().lock().unwrap_or_else(|e| e.into_inner());
        if state.deferred.len() >= 256 {
            state.deferred.clear();
        }
        state.deferred.insert(hub.to_lowercase(), batch.deferred);
    }
    if batch.deferred > 0 {
        crate::logline(&format!("[memory] {} raw notes remain pending; oversized, unreadable, or outside this prompt budget. Source files are unchanged.", batch.deferred));
    }
    if batch.consumed.is_empty() {
        mark_run(hub);
        return Err("No pending raw note fits a complete 8 KiB distillation input. Sources are unchanged and remain pending; split large notes into smaller linked notes to distill them.".into());
    }
    if batch.notes.is_empty() {
        mark_run(hub);
        mark_distilled(&batch.consumed);
        return Ok((batch.consumed.len(), 0));
    }

    let prompt = build_prompt(&batch.notes, &shelf(hub));
    let reply = ask(&cli, Path::new(hub), &prompt, lease);
    if reply
        .as_ref()
        .err()
        .is_none_or(|error| !error.starts_with("RESOURCE_DEFERRED:"))
    {
        mark_run(hub);
    }
    let reply = reply?;
    let upserts = parse_reply(&reply);

    let mut written = 0usize;
    for up in &upserts {
        if write_wiki(hub, up).is_some() {
            written += 1;
        }
    }
    if written < upserts.len() {
        return Err("Some wiki entries could not be saved. Raw sources remain pending and unchanged; review the wiki before retrying.".into());
    }
    mark_distilled(&batch.consumed);

    let line = journal_line(batch.consumed.len(), written);
    memjournal::journal_now(
        hub,
        &memjournal::Event {
            kind: "note".into(),
            agent: "spalestudio".into(),
            session: format!(
                "distiller-{}",
                memjournal::stamp().chars().take(10).collect::<String>()
            ),
            cwd: hub.to_string(),
            text: line,
            at: String::new(),
        },
    );
    Ok((batch.consumed.len(), written))
}

fn indexed_body(old: &str, block: &str) -> Result<String, String> {
    const START: &str = "<!-- spale-raw-index:start -->";
    const END: &str = "<!-- spale-raw-index:end -->";
    let generated = format!("{START}\n{block}\n{END}");
    let next = if let Some(start) = old.find(START) {
        let end = old[start..].find(END).ok_or("The Raw index has an incomplete generated block; its content is unchanged.")? + start + END.len();
        format!("{}{generated}{}", &old[..start], &old[end..])
    } else if old.trim().is_empty() {
        format!("{generated}\n")
    } else {
        format!("{}\n\n{generated}\n", old.trim_end())
    };
    if next.len() > NOTE_BODY_MAX {
        return Err("The Raw index page exceeds the note budget; its original content is unchanged.".into());
    }
    Ok(next)
}

fn write_index_page(hub: &str, title: &str, block: String) -> Result<(), String> {
    let path = match memvault::find_by_title(hub, title) {
        Some(path) => path,
        None => {
            let made = memvault::create_note(hub, title, "SpaleStudio", false)?;
            if made["ok"] != json!(true) {
                return Err(made["error"].as_str().unwrap_or("Could not create the Raw index").into());
            }
            memvault::find_by_title(hub, title).ok_or("Created Raw index could not be found")?
        }
    };
    let area = memvault::section_of_path(hub, &path);
    if !area.is_empty() && !area.eq_ignore_ascii_case(memvault::AREA_WIKI) {
        return Err(format!("The index title {title} already belongs to a note in {area}; that note is unchanged."));
    }
    memvault::file_into_area(hub, &path, memvault::AREA_WIKI);
    if !memvault::section_of_path(hub, &path).eq_ignore_ascii_case(memvault::AREA_WIKI) {
        return Err(format!("Could not file {title} in Wiki"));
    }
    let (_, _, old) = memvault::note_parts_checked(&path)?;
    if indexed_body(&old, &block)? == old { return Ok(()); }
    let saved = memvault::save_note(
        path.to_string_lossy().to_string(), title.to_string(),
        memvault::NewBody::CheckedRewrite(Box::new(move |old| indexed_body(old, &block))),
        &[("source".into(), "memory-index".into()), ("updated".into(), memjournal::stamp().chars().take(10).collect())],
        "SpaleStudio", Some("updated"),
    )?;
    if saved["ok"] != json!(true) {
        return Err(saved["error"].as_str().unwrap_or("Could not save the Raw index").into());
    }
    Ok(())
}

fn index_raw(hub: &str) -> Result<usize, String> {
    memvault::ensure_areas(hub)?;
    let mut raw = memvault::notes_in_area(hub, memvault::AREA_RAW);
    raw.sort();
    if raw.is_empty() { return Ok(0); }
    const PAGE_SIZE: usize = 200;
    let pages = raw.len().div_ceil(PAGE_SIZE);
    let title_at = |page: usize| if page == 0 { RAW_INDEX_TITLE.to_string() } else { format!("{RAW_INDEX_TITLE} - {}", page + 1) };
    for page in (0..pages).rev() {
        let mut lines = vec!["Index of original Raw notes. Generated without a model; source text is unchanged.".to_string()];
        if page > 0 { lines.push(format!("Part of [[{RAW_INDEX_TITLE}]].")); }
        for path in raw.iter().skip(page * PAGE_SIZE).take(PAGE_SIZE) {
            let title = memvault::title_of(path);
            if title.trim().is_empty() { return Err(format!("Could not read the title of {}", path.display())); }
            let created = memvault::front_key_of(path, "created");
            let date = if created.trim().is_empty() { memvault::front_key_of(path, "updated") } else { created };
            let date = if date.trim().is_empty() { "date not recorded".to_string() } else { one_line(&date, 40) };
            lines.push(format!("- [[{title}]] — {date}"));
        }
        if page + 1 < pages { lines.push(format!("Continued in [[{}]].", title_at(page + 1))); }
        write_index_page(hub, &title_at(page), lines.join("\n"))?;
    }
    let at = memjournal::stamp();
    let mut indexed = 0;
    for path in &raw {
        if memvault::front_key_of(path, INDEXED_KEY).trim().is_empty() {
            let (title, _, body) = memvault::note_parts_checked(path)?;
            if !memvault::set_front_key_if_body_matches(path, INDEXED_KEY, &at, &title, &body)? {
                return Err(format!("Could not mark {} indexed", path.display()));
            }
            indexed += 1;
        }
    }
    Ok(indexed)
}

fn mark_distilled(notes: &[(PathBuf, String, String)]) {
    let at = memjournal::stamp();
    for (path, title, body) in notes {
        match memvault::set_front_key_if_body_matches(path, DISTILLED_KEY, &at, title, body) {
            Ok(true) => {}
            Ok(false) => crate::logline(
                "[memory] raw source changed during distillation; it remains pending",
            ),
            Err(error) => crate::logline(&format!(
                "[memory] could not mark {} distilled: {error}",
                path.display()
            )),
        }
    }
}

fn spawn(hub: String, force: bool) {
    if let Err(error) = crate::background_work::enqueue(&hub, force) {
        crate::logline(&format!(
            "[memory] distillation could not be queued: {error}"
        ));
    }
}

pub fn on_session_end(hub: &str, swarm_done: bool) {
    let mode = configured_mode();
    if !automatic_due(hub, mode, swarm_done, crate::core::now_ms()) {
        return;
    }
    if mode != DistillationMode::Off && cli_path().is_none() {
        return;
    }
    spawn(hub.to_string(), false);
}


pub fn memory_distill_now(hub: String) -> Result<Value, String> {
    let hub = hub.trim().to_string();
    if !memvault::hub_registered(&hub) {
        return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
    }
    if cli_path().is_none() {
        return Ok(json!({
            "ok": false,
            "error": "The Claude Code CLI is not installed on this computer, and it is the only thing SpaleStudio distils memories with.",
        }));
    }
    if runs().lock().unwrap_or_else(|e| e.into_inner()).busy {
        return Ok(json!({ "ok": false, "error": "A distillation is already running." }));
    }
    crate::background_work::enqueue(&hub, true)?;
    Ok(json!({ "ok": true, "hub": hub, "started": false, "queued": true }))
}

pub fn memory_distill_status() -> Result<Value, String> {
    let busy = runs().lock().unwrap_or_else(|e| e.into_inner()).busy;
    let hubs: Vec<Value> = memvault::hub_list()
        .into_iter()
        .take(64)
        .map(|hub| {
            let last = last_run(&hub);
            let (read, made) = match last_outcome(&hub) {
                Some((r, m)) => (Some(r), Some(m)),
                None => (None, None),
            };
            json!({
                "hub": hub.clone(),
                "lastRun": last,
                "lastRead": read,
                "lastMade": made,
                "pending": pending_raw(&hub).len(),
                "deferred": runs().lock().unwrap_or_else(|e| e.into_inner()).deferred.get(&hub.to_lowercase()).copied().unwrap_or(0),
                "wiki": memvault::notes_in_area(&hub, memvault::AREA_WIKI).len(),
                "due": due(last, crate::core::now_ms(), false),
            })
        })
        .collect();
    Ok(json!({
        "ok": true,
        "running": busy,
        "runningHub": running_hub(),
        "cli": cli_path().map(|p| p.to_string_lossy().to_string()),
        "debounceMs": DEBOUNCE_MS,
        "hubs": hubs,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one_at_a_time() -> std::sync::MutexGuard<'static, ()> {
        static M: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();
        M.get_or_init(|| Mutex::new(()))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::var("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::current_dir().unwrap().join("target"));
        let dir = root.join(format!("spale-memdistill-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".spalecontestmemory")).unwrap();
        dir
    }


    #[test]
    fn a_hub_is_not_distilled_twice_inside_the_debounce() {
        let now = 1_000_000_000i64;
        assert!(due(None, now, false), "a hub never distilled is owed one");
        assert!(
            !due(Some(now - 60_000), now, false),
            "a minute later is not another run"
        );
        assert!(
            due(Some(now - DEBOUNCE_MS), now, false),
            "half an hour later it is"
        );
        assert!(due(Some(now - 1), now, true));
        assert!(!due(Some(now + 5_000), now, false));
    }

    #[test]
    fn the_journal_says_what_the_head_line_says() {
        assert_eq!(
            journal_line(3, 2),
            "distilled 3 raw notes into 2 wiki entries"
        );
        assert_eq!(journal_line(1, 1), "distilled 1 raw note into 1 wiki entry");
        assert_eq!(
            journal_line(4, 0),
            "read 4 raw notes, nothing new for the wiki"
        );
        assert_eq!(
            journal_line(1, 0),
            "read 1 raw note, nothing new for the wiki"
        );
        for read in 1..4usize {
            for made in 0..4usize {
                let line = journal_line(read, made);
                assert!(!line.contains(" 0 "), "a count of zero was printed: {line}");
                assert!(
                    !line.contains("1 raw notes") && !line.contains("1 wiki entries"),
                    "{line}"
                );
            }
        }
    }

    #[test]
    fn only_one_distillation_runs_at_a_time() {
        let _serial = one_at_a_time();
        let first = take_the_floor().expect("nothing else should hold the floor");
        assert!(
            take_the_floor().is_none(),
            "two distillations were allowed at once"
        );
        drop(first);
        let again = take_the_floor().expect("the floor was not released");
        drop(again);
    }


    #[test]
    fn the_child_can_never_be_billed() {
        let cmd = build_command(Path::new("claude.cmd"), Path::new("."));
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().to_string(),
                    v.map(|x| x.to_string_lossy().to_string()),
                )
            })
            .collect();
        for key in METERED_ENV {
            let found = envs.iter().find(|(k, _)| k.eq_ignore_ascii_case(key));
            assert!(
                found.is_some(),
                "{key} is not stripped from the distiller's environment"
            );
            assert!(
                found.unwrap().1.is_none(),
                "{key} is set rather than removed"
            );
        }
        assert!(
            envs.iter().all(|(_, v)| v.is_none()),
            "the distiller sets an environment variable"
        );
        let bare = std::process::Command::new("claude.cmd");
        assert_eq!(
            bare.get_envs().count(),
            0,
            "get_envs reports more than our own changes"
        );
        assert_eq!(cmd.get_program().to_string_lossy(), "claude.cmd");
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert_eq!(args, vec!["-p", "--output-format", "json"]);
    }


    #[test]
    fn reads_the_envelope_the_cli_actually_prints() {
        let reply = json!({
            "type": "result",
            "subtype": "success",
            "is_error": false,
            "result": "[{\"title\":\"NSIS fork\",\"body\":\"It ships with [[SpaleStudio releases]].\"}]",
        })
        .to_string();
        let out = parse_reply(&reply);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].title, "NSIS fork");
        assert!(out[0].body.contains("[[SpaleStudio releases]]"));
    }

    #[test]
    fn a_turn_that_failed_writes_nothing() {
        let reply =
            json!({ "is_error": true, "result": "[{\"title\":\"x\",\"body\":\"y\"}]" }).to_string();
        assert!(
            parse_reply(&reply).is_empty(),
            "an error envelope was read as an answer"
        );
    }

    #[test]
    fn a_fenced_array_with_a_sentence_in_front_of_it_still_parses() {
        let text = "Sure! Here is the JSON:\n```json\n[{\"title\": \"A\", \"body\": \"one\"}]\n```\nHope that helps.";
        let out = parse_reply(&json!({ "result": text }).to_string());
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].title, "A");
    }

    #[test]
    fn brackets_inside_a_body_do_not_end_the_array() {
        let text = r#"[{"title":"Links","body":"see [[A]] and [[B]] and a ] bracket"}]"#;
        let out = parse_reply(&json!({ "result": text }).to_string());
        assert_eq!(out.len(), 1);
        assert!(out[0].body.contains("[[B]]"), "{:?}", out[0].body);
    }

    #[test]
    fn an_object_holding_the_array_is_still_an_answer() {
        let text = r#"{"entries":[{"title":"A","body":"one"},{"title":"B","body":"two"}]}"#;
        assert_eq!(parse_reply(&json!({ "result": text }).to_string()).len(), 2);
    }

    #[test]
    fn nothing_a_model_can_say_gets_past_the_caps() {
        let long_title = "T".repeat(5000);
        let long_body = "B".repeat(200_000);
        let mut items: Vec<Value> = Vec::new();
        for i in 0..80 {
            items.push(json!({ "title": format!("{long_title}{i}"), "body": long_body }));
        }
        let out = parse_reply(&Value::Array(items).to_string());
        assert!(out.len() <= UPSERTS_MAX, "{} upserts came out", out.len());
        for u in &out {
            assert!(u.title.chars().count() <= TITLE_CHARS);
            assert!(u.body.chars().count() <= UPSERT_BODY_MAX);
        }
    }

    #[test]
    fn the_same_title_twice_is_one_entry() {
        let text = r#"[{"title":"A","body":"one"},{"title":"a","body":"two"}]"#;
        assert_eq!(parse_reply(text).len(), 1);
    }

    #[test]
    fn the_parser_survives_anything_at_all() {
        let seeds = [
            "",
            "[",
            "]",
            "[{",
            "{\"result\":",
            "null",
            "42",
            "\"just a string\"",
            "[[[[[[[[[[[[[[[[[[[[",
            "{\"result\":\"[{\\\"title\\\":\\\"a\\\"\"}",
            "[{\"title\":\"a\",\"body\":\"\\\"}]",
            "Ne mogu to da uradim.",
            "[{\"title\":null,\"body\":123}]",
            "[{\"title\":\"ćčžšđ\",\"body\":\"тест\"}]",
            "\u{feff}[{\"title\":\"bom\",\"body\":\"b\"}]",
        ];
        for a in seeds {
            for n in 0..=a.len() {
                if !a.is_char_boundary(n) {
                    continue;
                }
                let _ = parse_reply(&a[..n]);
            }
            for b in seeds {
                let _ = parse_reply(&format!("{a}{b}"));
                let _ = parse_reply(&format!("{a}\n{b}"));
            }
        }
        assert_eq!(
            parse_reply("[{\"title\":\"ok\",\"body\":\"fine\"}]").len(),
            1
        );
    }


    #[test]
    fn raw_batch_keeps_only_complete_prompt_inputs_and_leaves_large_or_changed_sources_pending() {
        let dir = scratch("raw-byte-batch");
        let hub = dir.to_string_lossy().to_string();
        let list = dir.join("memory-hubs.json");
        std::fs::write(&list, json!([hub.clone()]).to_string()).unwrap();
        memvault::use_hub_list_at(&list);
        let large = dir.join(".spalecontestmemory").join("Large.md");
        let large_text = "z".repeat(2 * 1024 * 1024);
        std::fs::write(&large, &large_text).unwrap();
        let mut paths = vec![large.clone()];
        for i in 0..8 {
            let path = dir.join(".spalecontestmemory").join(format!("Small{i}.md"));
            std::fs::write(
                &path,
                format!("---\ntitle: Small{i}\n---\n\n{}", "ž".repeat(3000)),
            )
            .unwrap();
            paths.push(path);
        }
        let batch = raw_batch(&paths);
        assert_eq!(batch.notes.len(), 4);
        assert_eq!(batch.deferred, 5);
        assert!(
            batch
                .notes
                .iter()
                .map(|note| note.body.len())
                .sum::<usize>()
                <= RAW_BUDGET
        );
        let prompt = build_prompt(&batch.notes, &[]);
        for note in &batch.notes {
            assert!(prompt.contains(&note.body));
        }
        use std::io::Write;
        std::fs::OpenOptions::new()
            .append(true)
            .open(&paths[1])
            .unwrap()
            .write_all(b"new unseen text")
            .unwrap();
        mark_distilled(&batch.consumed);
        assert!(memvault::front_key_of(&paths[1], DISTILLED_KEY).is_empty());
        assert!(!memvault::front_key_of(&paths[2], DISTILLED_KEY).is_empty());
        assert!(memvault::front_key_of(&large, DISTILLED_KEY).is_empty());
        assert_eq!(std::fs::read_to_string(&large).unwrap(), large_text);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn wiki_append_budget_never_truncates_existing_source_text() {
        let dir = scratch("wiki-append-budget");
        let hub = dir.to_string_lossy().to_string();
        let list = dir.join("memory-hubs.json");
        std::fs::write(&list, json!([hub.clone()]).to_string()).unwrap();
        memvault::use_hub_list_at(&list);
        memvault::ensure_areas(&hub).unwrap();
        let path = dir.join(".spalecontestmemory").join("Full.md");
        let original = format!("---\ntitle: Full\n---\n\n{}", "x".repeat(NOTE_BODY_MAX));
        std::fs::write(&path, &original).unwrap();
        memvault::file_into_area(&hub, &path, memvault::AREA_WIKI);
        let up = Upsert {
            title: "Full".into(),
            body: "new addition".into(),
            merges_into: String::new(),
        };
        assert!(write_wiki(&hub, &up).is_none());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_prompt_is_bounded_however_much_raw_there_is() {
        let raw: Vec<RawNote> = (0..40)
            .map(|i| RawNote {
                title: format!("Raw {i}"),
                body: "x".repeat(20_000),
            })
            .collect();
        let shelf: Vec<String> = (0..500).map(|i| format!("Shelf {i}")).collect();
        let prompt = build_prompt(&raw, &shelf);
        assert!(
            prompt.len() < RAW_BUDGET + 32 * 1024,
            "the prompt was {} bytes",
            prompt.len()
        );
        assert!(
            prompt.contains("Raw 0"),
            "the newest raw note is not in the prompt"
        );
        assert!(prompt.contains("Shelf 0"));
        assert!(
            !prompt.contains("Shelf 400"),
            "the shelf list is not bounded"
        );
    }


    #[test]
    fn a_raw_note_becomes_a_wiki_entry_and_is_marked_read() {
        let _serial = one_at_a_time();
        let dir = scratch("whole-path");
        let hub = dir.to_string_lossy().to_string();
        let list = dir.join("memory-hubs.json");
        std::fs::write(&list, format!("[{}]", json!(hub.clone()))).unwrap();
        memvault::use_hub_list_at(&list);
        assert!(
            memvault::hub_registered(&hub),
            "the scratch hub did not register"
        );
        memvault::ensure_areas(&hub).unwrap();

        let note = dir.join(".spalecontestmemory").join("A thought.md");
        std::fs::write(
            &note,
            "---\ntitle: A thought\n---\n\nThe NSIS fork is ours.\n",
        )
        .unwrap();
        assert!(
            memvault::file_into_area(&hub, &note, memvault::AREA_RAW),
            "the note was not filed"
        );
        assert_eq!(pending_raw(&hub).len(), 1);

        let stub = dir.join("fake-claude.cmd");
        let canned =
            r#"[{\"title\": \"NSIS fork\", \"body\": \"Ours, and it ships. See [[A thought]].\"}]"#;
        std::fs::write(
            &stub,
            format!(
                "@echo off\r\nmore > nul\r\necho {{\"type\":\"result\",\"is_error\":false,\"result\":\"{canned}\"}}\r\n"
            ),
        )
        .unwrap();
        use_cli_at(Some(&stub));

        let (read, made) = distill(&hub, true).expect("the distillation did not run");
        use_cli_at(None);
        assert_eq!(read, 1, "the raw note was not read");
        assert_eq!(made, 1, "no wiki entry was written");

        let wiki = memvault::notes_in_area(&hub, memvault::AREA_WIKI);
        assert_eq!(wiki.len(), 1, "the entry was not filed under Wiki");
        let (title, extras, body) = memvault::note_parts(&wiki[0]).unwrap();
        assert_eq!(title, "NSIS fork");
        assert!(body.contains("[[A thought]]"), "{body}");
        assert!(
            extras.iter().any(|l| l.starts_with("source: distiller")),
            "{extras:?}"
        );

        assert!(
            !memvault::front_key_of(&note, DISTILLED_KEY).is_empty(),
            "the raw note was not marked"
        );
        assert!(
            pending_raw(&hub).is_empty(),
            "a marked note is still pending"
        );

        let st = memory_distill_status().unwrap();
        assert_eq!(st["running"], json!(false), "{st}");
        assert_eq!(st["runningHub"], Value::Null, "{st}");
        let row = st["hubs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|h| h["hub"].as_str() == Some(hub.as_str()))
            .cloned()
            .expect("the hub is not in the status");
        assert_eq!(row["lastRead"], json!(1), "{row}");
        assert_eq!(row["lastMade"], json!(1), "{row}");
        assert!(row["lastRun"].as_i64().unwrap_or(0) > 0, "{row}");
        assert_eq!(row["pending"], json!(0), "{row}");
        assert_eq!(row["wiki"], json!(1), "{row}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_refused_run_does_not_become_a_result() {
        let _serial = one_at_a_time();
        let dir = scratch("no-result");
        let hub = dir.to_string_lossy().to_string();
        let list = dir.join("memory-hubs.json");
        std::fs::write(&list, format!("[{}]", json!(hub.clone()))).unwrap();
        memvault::use_hub_list_at(&list);
        memvault::ensure_areas(&hub).unwrap();

        assert_eq!(
            last_outcome(&hub),
            None,
            "an untouched hub already has a result"
        );

        let note = dir.join(".spalecontestmemory").join("A thought.md");
        std::fs::write(&note, "---\ntitle: A thought\n---\n\nSomething.\n").unwrap();
        assert!(memvault::file_into_area(&hub, &note, memvault::AREA_RAW));
        let stub = dir.join("fake-claude.cmd");
        std::fs::write(
            &stub,
            "@echo off\r\nmore > nul\r\necho {\"type\":\"result\",\"is_error\":false,\"result\":\"[]\"}\r\n",
        )
        .unwrap();
        use_cli_at(Some(&stub));

        assert_eq!(distill(&hub, true).unwrap(), (1, 0));
        assert_eq!(
            last_outcome(&hub),
            Some((1, 0)),
            "the finished run was not remembered"
        );

        assert!(
            distill_with_mode(&hub, false, DistillationMode::Always).is_err(),
            "the debounce let a second run through"
        );
        use_cli_at(None);
        assert_eq!(
            last_outcome(&hub),
            Some((1, 0)),
            "a refusal overwrote the result"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_machine_without_the_cli_distils_nothing_and_says_so() {
        let _serial = one_at_a_time();
        let dir = scratch("no-cli");
        let hub = dir.to_string_lossy().to_string();
        let list = dir.join("memory-hubs.json");
        std::fs::write(&list, format!("[{}]", json!(hub.clone()))).unwrap();
        memvault::use_hub_list_at(&list);
        memvault::ensure_areas(&hub).unwrap();
        let note = dir.join(".spalecontestmemory").join("Raw thought.md");
        std::fs::write(&note, "---\ntitle: Raw thought\n---\n\nSomething.\n").unwrap();
        assert!(memvault::file_into_area(&hub, &note, memvault::AREA_RAW));

        use_cli_at(Some(&dir.join("nothing-here.cmd")));
        let out = distill(&hub, true);
        use_cli_at(None);
        assert!(out.is_err(), "{out:?}");
        assert!(memvault::notes_in_area(&hub, memvault::AREA_WIKI).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn model_policy_defaults_off_and_distinguishes_swarm_completion() {
        assert_eq!(mode_from_settings(&json!({})), DistillationMode::Off);
        assert_eq!(mode_from_settings(&json!({"swarmMemoryDistillation": "unknown"})), DistillationMode::Off);
        assert_eq!(mode_from_settings(&json!({"swarmMemoryDistillation": "always"})), DistillationMode::Always);
        let mode = mode_from_settings(&json!({"swarmMemoryDistillation": "swarm-end"}));
        assert!(!automatic_trigger(mode, false));
        assert!(automatic_trigger(mode, true));
        assert!(automatic_trigger(DistillationMode::Off, false));
    }

    #[test]
    fn model_cannot_merge_into_generated_swarm_notes() {
        assert!(protected_title(" SWARM: a run "));
        assert!(write_wiki("unused", &Upsert { title: "Swarm: a run".into(), body: "bad".into(), merges_into: String::new() }).is_none());
        assert!(write_wiki("unused", &Upsert { title: "Other".into(), body: "bad".into(), merges_into: "Swarm: a run".into() }).is_none());
    }

    #[test]
    fn off_indexes_all_raw_sources_without_a_cli_or_distilled_marks() {
        let _serial = one_at_a_time();
        let dir = scratch("token-free-index");
        let hub = dir.to_string_lossy().to_string();
        let list = dir.join("memory-hubs.json");
        std::fs::write(&list, json!([hub.clone()]).to_string()).unwrap();
        memvault::use_hub_list_at(&list);
        memvault::ensure_areas(&hub).unwrap();
        for i in 0..205 {
            let path = dir.join(".spalecontestmemory").join(format!("Raw {i:03}.md"));
            std::fs::write(&path, format!("---\ntitle: Raw {i:03}\ncreated: 2026-09-08\n---\n\nOriginal {i}.\n")).unwrap();
            assert!(memvault::file_into_area(&hub, &path, memvault::AREA_RAW));
        }
        use_cli_at(Some(&dir.join("no-cli-must-be-needed.cmd")));
        assert_eq!(distill_with_mode(&hub, false, DistillationMode::Off).unwrap(), (205, 0));
        let indexed_at = last_index(&hub).expect("a completed index records its debounce");
        assert!(!automatic_due(&hub, DistillationMode::Off, false, indexed_at + 1));
        assert!(!automatic_due(&hub, DistillationMode::Off, true, indexed_at + DEBOUNCE_MS - 1));
        assert!(automatic_due(&hub, DistillationMode::Off, false, indexed_at + DEBOUNCE_MS));
        assert_eq!(distill_with_mode(&hub, false, DistillationMode::Off).unwrap_err(), "indexed recently");
        assert_eq!(last_run(&hub), None, "an index must not consume the model debounce");
        assert!(automatic_due(&hub, DistillationMode::Always, false, indexed_at + 1));
        use_cli_at(None);
        assert_eq!(last_outcome(&hub), None, "an index is not a model result");
        let raw = memvault::notes_in_area(&hub, memvault::AREA_RAW);
        assert_eq!(raw.len(), 205);
        for path in raw {
            assert!(memvault::front_key_of(&path, DISTILLED_KEY).is_empty());
            assert!(!memvault::front_key_of(&path, INDEXED_KEY).is_empty());
            assert!(memvault::note_parts(&path).unwrap().2.starts_with("Original "));
        }
        let index = memvault::find_by_title(&hub, RAW_INDEX_TITLE).unwrap();
        let body = memvault::note_parts(&index).unwrap().2;
        assert!(body.contains("[[Raw 000]] — 2026-09-08"));
        assert!(body.contains("[[Raw beleške - 2]]"));
        let continuation = memvault::find_by_title(&hub, "Raw beleške - 2").unwrap();
        assert!(memvault::note_parts(&continuation).unwrap().2.contains("[[Raw 204]]"));
        let before = std::fs::read(&index).unwrap();
        assert_eq!(index_raw(&hub).unwrap(), 0);
        assert_eq!(std::fs::read(&index).unwrap(), before, "unchanged index is not rewritten");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn index_refresh_preserves_surrounding_text_and_rejects_broken_markers() {
        let first = indexed_body("Keep this introduction.", "- [[A]]").unwrap();
        let updated = indexed_body(&format!("{first}\nKeep this ending."), "- [[A]]\n- [[B]]").unwrap();
        assert!(updated.starts_with("Keep this introduction."));
        assert!(updated.ends_with("Keep this ending."));
        assert_eq!(updated.matches("[[A]]").count(), 1);
        assert!(indexed_body("<!-- spale-raw-index:start -->\nuser text", "- [[A]]").is_err());
    }
}
