use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const INDEX_FILE: &str = "search.sqlite3";
const VERSION: i64 = 1;
const MAX_NOTES: usize = 5000;
const MAX_NOTE_BYTES: usize = 512 * 1024;
const MAX_LINKS_PER_NOTE: usize = 200;
const MAX_TERMS_PER_NOTE: usize = 400;
const MIN_TERM_LEN: usize = 2;
const MAX_TERM_LEN: usize = 32;
const MAX_QUERY_TERMS: usize = 16;
const SNIPPET_CHARS: usize = 240;
const STOP: [&str; 18] = [
    "the", "and", "for", "that", "this", "with", "from", "was", "were", "are", "not", "but", "you",
    "its", "it's", "has", "have", "had",
];

fn index_path(hub: &str) -> PathBuf {
    crate::memvault::meta_dir(hub).join(INDEX_FILE)
}
fn stamp_of(path: &Path) -> (i64, u64) {
    let Ok(m) = std::fs::metadata(path) else {
        return (0, 0);
    };
    (
        m.modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0),
        m.len(),
    )
}
fn index_gate() -> &'static Mutex<()> {
    static G: OnceLock<Mutex<()>> = OnceLock::new();
    G.get_or_init(Default::default)
}
fn last_diagnostics() -> &'static Mutex<Value> {
    static D: OnceLock<Mutex<Value>> = OnceLock::new();
    D.get_or_init(|| Mutex::new(json!({"active":false,"cacheBytes":0})))
}
pub fn diagnostics() -> Value {
    last_diagnostics()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

fn terms_of(text: &str, out: &mut BTreeMap<String, u32>) {
    let mut word = String::new();
    let mut chars = 0usize;
    let flush = |word: &mut String, chars: &mut usize, out: &mut BTreeMap<String, u32>| {
        if (MIN_TERM_LEN..=MAX_TERM_LEN).contains(chars) && !STOP.contains(&word.as_str()) {
            let value = out.entry(std::mem::take(word)).or_insert(0);
            *value = value.saturating_add(1);
        } else {
            word.clear();
        }
        *chars = 0;
    };
    for c in text.chars() {
        if c.is_alphanumeric() {
            for lc in c.to_lowercase() {
                chars = chars.saturating_add(1);
                if chars <= MAX_TERM_LEN {
                    word.push(lc);
                }
            }
        } else {
            flush(&mut word, &mut chars, out);
        }
    }
    flush(&mut word, &mut chars, out);
}
fn query_terms(query: &str) -> Vec<String> {
    let mut out = BTreeMap::new();
    terms_of(query, &mut out);
    out.into_keys().take(MAX_QUERY_TERMS).collect()
}

fn open_index(hub: &str, cache_bytes: u64) -> Result<Connection, String> {
    let path = index_path(hub);
    std::fs::create_dir_all(path.parent().ok_or("Invalid index directory")?)
        .map_err(|e| e.to_string())?;
    let open = || -> rusqlite::Result<Connection> {
        let conn = Connection::open(&path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(&format!("PRAGMA mmap_size=0; PRAGMA temp_store=FILE; PRAGMA cache_size=-{}; PRAGMA cache_spill=ON; PRAGMA foreign_keys=ON;",cache_bytes/1024))?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version != 0 && version != VERSION {
            conn.execute_batch("BEGIN IMMEDIATE; DROP TABLE IF EXISTS postings; DROP TABLE IF EXISTS links; DROP TABLE IF EXISTS files; COMMIT;")?;
        }
        conn.execute_batch("CREATE TABLE IF NOT EXISTS files(file TEXT PRIMARY KEY, mtime INTEGER NOT NULL, bytes INTEGER NOT NULL, title TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE IF NOT EXISTS postings(file TEXT NOT NULL REFERENCES files(file) ON DELETE CASCADE, term TEXT NOT NULL, tf INTEGER NOT NULL, title_hit INTEGER NOT NULL, PRIMARY KEY(file,term)) WITHOUT ROWID;
          CREATE INDEX IF NOT EXISTS postings_term ON postings(term,file);
          CREATE TABLE IF NOT EXISTS links(file TEXT NOT NULL REFERENCES files(file) ON DELETE CASCADE, ordinal INTEGER NOT NULL, target TEXT NOT NULL, PRIMARY KEY(file,ordinal)) WITHOUT ROWID;
          CREATE INDEX IF NOT EXISTS links_target ON links(target COLLATE NOCASE,file);
          PRAGMA user_version=1;")?;
        Ok(conn)
    };
    match open() {
        Ok(conn) => Ok(conn),
        Err(error)
            if matches!(
                error.sqlite_error_code(),
                Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
            ) =>
        {
            let suffix = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            std::fs::rename(&path, path.with_extension(format!("corrupt-{suffix}")))
                .map_err(|e| format!("Could not recover derived index: {e}"))?;
            open().map_err(|e| e.to_string())
        }
        Err(error) => Err(error.to_string()),
    }
}

#[derive(Default, Clone)]
struct Refresh {
    reindexed: usize,
    notes: usize,
    truncated: usize,
    partial: bool,
    pending: usize,
}

#[cfg(test)]
std::thread_local! { static FIXTURE_INDEX_POLICY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }
#[cfg(test)]
pub(crate) fn allow_indexing_for_fixture() { FIXTURE_INDEX_POLICY.with(|policy|policy.set(true)); }
fn refresh(conn: &mut Connection, hub: &str) -> Result<Refresh, String> {
    #[cfg(test)]
    if FIXTURE_INDEX_POLICY.with(|policy|policy.get()) {return refresh_with_policy(conn,hub,||true);}
    refresh_with_policy(conn, hub, crate::resource::indexing_allowed)
}
fn refresh_with_policy(
    conn: &mut Connection,
    hub: &str,
    background_allowed: impl Fn() -> bool,
) -> Result<Refresh, String> {
    let paths = crate::memvault::notes_in(hub);
    let mut stats = Refresh {
        partial: paths.len() > MAX_NOTES,
        ..Default::default()
    };
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    tx.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS present(file TEXT PRIMARY KEY); DELETE FROM present;",
    )
    .map_err(|e| e.to_string())?;
    for path in paths.iter().take(MAX_NOTES) {
        let Some(file) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        tx.execute("INSERT INTO present(file) VALUES (?)", [&file])
            .map_err(|e| e.to_string())?;
        let (mtime, bytes) = stamp_of(path);
        let old = tx
            .query_row("SELECT mtime,bytes FROM files WHERE file=?", [&file], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)? as u64))
            })
            .optional()
            .map_err(|e| e.to_string())?;
        if old == Some((mtime, bytes)) {
            continue;
        }
        if !background_allowed() {
            stats.pending += 1;
            continue;
        }
        let Some((title, body, clipped)) =
            crate::memvault::note_parts_bounded(path, MAX_NOTE_BYTES)
        else {
            stats.pending += 1;
            continue;
        };
        let mut counts = BTreeMap::new();
        terms_of(&body, &mut counts);
        let links = crate::memvault::outgoing_links(&body);
        let truncated =
            clipped || counts.len() > MAX_TERMS_PER_NOTE || links.len() > MAX_LINKS_PER_NOTE;
        let mut ranked: Vec<_> = counts.into_iter().collect();
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        let mut postings: BTreeMap<String, (u32, bool)> = ranked
            .into_iter()
            .take(MAX_TERMS_PER_NOTE)
            .map(|(term, tf)| (term, (tf, false)))
            .collect();
        let mut titles = BTreeMap::new();
        terms_of(&title, &mut titles);
        for term in titles.into_keys() {
            postings.entry(term).or_insert((1, false)).1 = true;
        }
        tx.execute("DELETE FROM files WHERE file=?", [&file])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO files(file,mtime,bytes,title,truncated) VALUES (?,?,?,?,?)",
            params![file, mtime, bytes as i64, title, truncated],
        )
        .map_err(|e| e.to_string())?;
        {
            let mut insert = tx
                .prepare_cached("INSERT INTO postings(file,term,tf,title_hit) VALUES (?,?,?,?)")
                .map_err(|e| e.to_string())?;
            for (term, (tf, title_hit)) in postings {
                insert
                    .execute(params![file, term, tf, title_hit])
                    .map_err(|e| e.to_string())?;
            }
        }
        {
            let mut insert = tx
                .prepare_cached("INSERT INTO links(file,ordinal,target) VALUES (?,?,?)")
                .map_err(|e| e.to_string())?;
            for (i, target) in links.into_iter().take(MAX_LINKS_PER_NOTE).enumerate() {
                insert
                    .execute(params![file, i as i64, target])
                    .map_err(|e| e.to_string())?;
            }
        }
        stats.reindexed += 1;
    }
    tx.execute(
        "DELETE FROM files WHERE file NOT IN (SELECT file FROM present)",
        [],
    )
    .map_err(|e| e.to_string())?;
    stats.notes = tx
        .query_row("SELECT COUNT(*) FROM files", [], |r| r.get::<_, i64>(0))
        .map_err(|e| e.to_string())? as usize;
    stats.truncated = tx
        .query_row("SELECT COUNT(*) FROM files WHERE truncated<>0", [], |r| {
            r.get::<_, i64>(0)
        })
        .map_err(|e| e.to_string())? as usize;
    stats.partial |= stats.truncated > 0 || stats.pending > 0;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(stats)
}

fn with_index<T>(
    hub: &str,
    run: impl FnOnce(&Connection, &Refresh) -> Result<T, String>,
) -> Result<T, String> {
    let _gate = index_gate().lock().unwrap_or_else(|e| e.into_inner());
    static MCP: OnceLock<bool> = OnceLock::new();
    let helper = *MCP.get_or_init(|| std::env::args_os().any(|arg| arg == "--mcp-memory"));
    let ceiling = if helper {
        32 * 1024 * 1024
    } else {
        256 * 1024 * 1024
    };
    let cache_bytes = crate::resource::index_cache_bytes().clamp(4 * 1024 * 1024, ceiling);
    *last_diagnostics().lock().unwrap_or_else(|e| e.into_inner()) =
        json!({"active":true,"cacheBytes":cache_bytes});
    let result = (|| {
        let mut conn = open_index(hub, cache_bytes)?;
        let stats = refresh(&mut conn, hub)?;
        let out = run(&conn, &stats)?;
        *last_diagnostics().lock().unwrap_or_else(|e| e.into_inner()) = json!({"active":false,"cacheBytes":0,"cacheLimitBytes":cache_bytes,"indexedNotes":stats.notes,"reindexedNotes":stats.reindexed,"truncatedNotes":stats.truncated,"pendingNotes":stats.pending,"partial":stats.partial,"diskBytes":std::fs::metadata(index_path(hub)).map(|m|m.len()).unwrap_or(0)});
        Ok(out)
    })();
    if let Err(error) = &result {
        *last_diagnostics().lock().unwrap_or_else(|e| e.into_inner()) =
            json!({"active":false,"cacheBytes":0,"error":error});
    }
    result
}

pub struct Hit {
    pub file: String,
    pub title: String,
    pub score: f64,
}
fn compare_hit(a: &Hit, b: &Hit) -> std::cmp::Ordering {
    b.score
        .partial_cmp(&a.score)
        .unwrap_or(std::cmp::Ordering::Equal)
        .then(a.title.cmp(&b.title))
        .then(a.file.cmp(&b.file))
}

fn rank_sql(conn: &Connection, query: &str, limit: usize) -> Result<Vec<Hit>, String> {
    let wanted = query_terms(query);
    let limit = limit.min(1000);
    if wanted.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let n = conn
        .query_row("SELECT COUNT(*) FROM files", [], |r| r.get::<_, i64>(0))
        .map_err(|e| e.to_string())? as f64;
    let mut weights = BTreeMap::new();
    for term in &wanted {
        let df = conn
            .query_row("SELECT COUNT(*) FROM postings WHERE term=?", [term], |r| {
                r.get::<_, i64>(0)
            })
            .map_err(|e| e.to_string())?;
        if df > 0 {
            weights.insert(term.clone(), (1.0 + n / df as f64).ln());
        }
    }
    let sql=format!("SELECT p.file,f.title,p.term,p.tf,p.title_hit FROM postings p JOIN files f ON f.file=p.file WHERE p.term IN ({}) ORDER BY p.file,p.term",vec!["?";wanted.len()].join(","));
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query(rusqlite::params_from_iter(wanted.iter()))
        .map_err(|e| e.to_string())?;
    let mut best = Vec::new();
    let mut current: Option<Hit> = None;
    let mut hits = 0usize;
    let finish = |current: Option<Hit>, hits: usize, best: &mut Vec<Hit>| {
        if let Some(mut hit) = current {
            if hits == wanted.len() && hits > 1 {
                hit.score *= 1.5;
            }
            if hit.score > 0.0 {
                best.push(hit);
                best.sort_by(compare_hit);
                best.truncate(limit);
            }
        }
    };
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let file: String = row.get(0).map_err(|e| e.to_string())?;
        if current.as_ref().is_some_and(|hit| hit.file != file) {
            finish(current.take(), hits, &mut best);
            hits = 0;
        }
        let title: String = row.get(1).map_err(|e| e.to_string())?;
        let term: String = row.get(2).map_err(|e| e.to_string())?;
        let tf: u32 = row.get(3).map_err(|e| e.to_string())?;
        let title_hit: bool = row.get(4).map_err(|e| e.to_string())?;
        let hit = current.get_or_insert(Hit {
            file,
            title,
            score: 0.0,
        });
        let idf = weights[&term];
        hit.score += (1.0 + (tf as f64).ln()) * idf;
        if title_hit {
            hit.score += 3.0 * idf;
        }
        hits += 1;
    }
    finish(current, hits, &mut best);
    Ok(best)
}
#[cfg(test)]
pub fn rank(hub: &str, query: &str, limit: usize) -> Vec<Hit> {
    with_index(hub, |conn, _| rank_sql(conn, query, limit)).unwrap_or_else(|error| {
        crate::logline(&format!("[memory-index] {error}"));
        Vec::new()
    })
}
pub fn backlinks(hub: &str, title: &str, limit: usize) -> Vec<(String, String)> {
    if title.trim().is_empty() {
        return Vec::new();
    }
    with_index(hub,|conn,_|{
        let mut stmt=conn.prepare("SELECT DISTINCT f.file,f.title FROM links l JOIN files f ON f.file=l.file WHERE l.target=? COLLATE NOCASE ORDER BY f.file LIMIT ?").map_err(|e|e.to_string())?;
        let rows=stmt.query_map(params![title.trim(),limit.min(1000) as i64],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e|e.to_string())
    }).unwrap_or_else(|error|{crate::logline(&format!("[memory-index] {error}"));Vec::new()})
}
pub fn recent(hub: &str, n: usize) -> Vec<(String, i64, String)> {
    with_index(hub, |conn, _| {
        let mut stmt = conn
            .prepare("SELECT file,mtime,title FROM files ORDER BY mtime DESC,file LIMIT ?")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([n.min(1000) as i64], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())
    })
    .unwrap_or_else(|error| {
        crate::logline(&format!("[memory-index] {error}"));
        Vec::new()
    })
}

#[cfg(test)]
struct Index {
    files: BTreeMap<String, (i64, u64, String)>,
}
#[cfg(test)]
fn ensure(hub: &str) -> (Index, usize) {
    with_index(hub, |conn, stats| {
        let mut stmt = conn
            .prepare("SELECT file,mtime,bytes,title FROM files")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    (r.get(1)?, r.get::<_, i64>(2)? as u64, r.get(3)?),
                ))
            })
            .map_err(|e| e.to_string())?;
        let files = rows
            .collect::<rusqlite::Result<BTreeMap<_, _>>>()
            .map_err(|e| e.to_string())?;
        Ok((Index { files }, stats.reindexed))
    })
    .unwrap()
}

pub fn snippet(path: &Path, query: &str) -> String {
    let wanted = query_terms(query);
    let Some((_, body, _)) = crate::memvault::note_parts_bounded(path, MAX_NOTE_BYTES) else {
        return String::new();
    };
    let clip = |line: &str| -> String {
        let clean = line.trim().replace("[[", "").replace("]]", "");
        if clean.chars().count() <= SNIPPET_CHARS {
            clean
        } else {
            clean.chars().take(SNIPPET_CHARS).collect::<String>() + "…"
        }
    };
    for line in body.lines() {
        let l = line.trim();
        if l.is_empty() || l.starts_with('#') {
            continue;
        }
        let lower = l.to_lowercase();
        if wanted.iter().any(|t| lower.contains(t.as_str())) {
            return clip(l);
        }
    }
    for line in body.lines() {
        let l = line.trim();
        if !l.is_empty() && !l.starts_with('#') {
            return clip(l);
        }
    }
    String::new()
}

pub fn memory_search(
    query: String,
    hub: Option<String>,
    limit: Option<usize>,
) -> Result<Value, String> {
    let want = limit.unwrap_or(10).clamp(1, 25);
    let hubs: Vec<String> = match hub {
        Some(h) if !h.trim().is_empty() => {
            if !crate::memvault::hub_registered(h.trim()) {
                return Ok(json!({ "ok": false, "error": "That folder is not one of your hubs." }));
            }
            vec![h.trim().to_string()]
        }
        _ => crate::memvault::hub_list(),
    };
    let mut all: Vec<Value> = Vec::new();
    let mut index_state = Vec::new();
    for h in &hubs {
        let dir = crate::memvault::hub_dir(h);
        let shelves = crate::memvault::section_map(h);
        let (hits, state) = with_index(h, |conn, stats| {
            Ok((
                rank_sql(conn, &query, want)?,
                json!({"hub":h,"partial":stats.partial,"pendingNotes":stats.pending,"truncatedNotes":stats.truncated}),
            ))
        })?;
        index_state.push(state);
        for hit in hits {
            let path = dir.join(&hit.file);
            all.push(json!({
                "hub": h,
                "id": path.to_string_lossy(),
                "file": hit.file,
                "title": hit.title,
                "area": shelves.get(&hit.file.to_lowercase()).cloned().unwrap_or_default(),
                "score": (hit.score * 1000.0).round() / 1000.0,
                "snippet": snippet(&path, &query),
                "updatedAtMs": stamp_of(&path).0,
            }));
        }
    }
    let wiki_first = |v: &Value| -> u8 {
        let area = v["area"].as_str().unwrap_or_default();
        u8::from(!area.eq_ignore_ascii_case(crate::memvault::AREA_WIKI))
    };
    all.sort_by(|a, b| {
        b["score"]
            .as_f64()
            .unwrap_or(0.0)
            .partial_cmp(&a["score"].as_f64().unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| wiki_first(a).cmp(&wiki_first(b)))
    });
    all.truncate(want);
    Ok(json!({ "ok": true, "query": query, "hits": all, "index": index_state }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        allow_indexing_for_fixture();
        let root = std::env::var("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::current_dir().unwrap().join("target"));
        let dir = root.join(format!("spale-memindex-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join(".spalecontestmemory").join("_spale")).unwrap();
        dir
    }

    fn note(dir: &Path, title: &str, body: &str) -> PathBuf {
        let p = dir.join(".spalecontestmemory").join(format!("{title}.md"));
        std::fs::write(&p, format!("---\ntitle: {title}\n---\n\n{body}\n")).unwrap();
        p
    }

    #[test]
    fn a_title_hit_outranks_a_body_that_only_mentions_it() {
        let dir = scratch("rank");
        let hub = dir.to_string_lossy().to_string();
        note(&dir, "Trust model", "how folders are allowed");
        note(
            &dir,
            "Something else",
            "trust trust trust trust trust in passing",
        );
        let hits = rank(&hub, "trust", 10);
        assert_eq!(
            hits.len(),
            2,
            "{:?}",
            hits.iter().map(|h| &h.title).collect::<Vec<_>>()
        );
        assert_eq!(hits[0].title, "Trust model");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_index_notices_a_note_that_changed_a_note_that_went_and_a_note_that_arrived() {
        let dir = scratch("stale");
        let hub = dir.to_string_lossy().to_string();
        let a = note(&dir, "Alpha", "the word herring appears here");
        note(&dir, "Beta", "nothing of interest");

        let (_, first) = ensure(&hub);
        assert_eq!(first, 2, "the first pass must read both notes");
        let (_, again) = ensure(&hub);
        assert_eq!(again, 0, "an unchanged hub was re-read");
        assert_eq!(rank(&hub, "herring", 5).len(), 1);

        std::fs::write(
            &a,
            "---\ntitle: Alpha\n---\n\nnow it says mackerel instead\n",
        )
        .unwrap();
        let (_, after) = ensure(&hub);
        assert_eq!(after, 1, "only the note that changed is re-read");
        assert!(
            rank(&hub, "herring", 5).is_empty(),
            "the old body is still indexed"
        );
        assert_eq!(rank(&hub, "mackerel", 5).len(), 1);

        std::fs::remove_file(&a).unwrap();
        ensure(&hub);
        assert!(
            rank(&hub, "mackerel", 5).is_empty(),
            "a deleted note still answers"
        );
        assert!(rank(&hub, "alpha", 5).is_empty());

        note(&dir, "Gamma", "a brand new claim about sardines");
        let (idx, fresh) = ensure(&hub);
        assert_eq!(fresh, 1);
        assert_eq!(idx.files.len(), 2);
        assert_eq!(rank(&hub, "sardines", 5).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_corrupt_or_older_index_is_rebuilt_rather_than_believed() {
        let dir = scratch("corrupt");
        let hub = dir.to_string_lossy().to_string();
        note(&dir, "Alpha", "walrus");
        ensure(&hub);
        assert_eq!(rank(&hub, "walrus", 5).len(), 1);

        std::fs::write(index_path(&hub), "{ not json at all").unwrap();
        assert_eq!(
            rank(&hub, "walrus", 5).len(),
            1,
            "a broken index was not rebuilt"
        );

        std::fs::write(
            index_path(&hub),
            "{\"version\":99,\"files\":{},\"terms\":{}}",
        )
        .unwrap();
        assert_eq!(
            rank(&hub, "walrus", 5).len(),
            1,
            "an index from another build was believed"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_folds_case_and_serbian_letters_stay_one_word() {
        let dir = scratch("unicode");
        let hub = dir.to_string_lossy().to_string();
        note(&dir, "Šema baze", "Kruševac i šema podataka");
        assert_eq!(rank(&hub, "ŠEMA", 5).len(), 1);
        assert_eq!(rank(&hub, "kruševac", 5).len(), 1);
        assert!(rank(&hub, "sema", 5).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_apps_own_meta_files_are_never_indexed() {
        let dir = scratch("meta");
        let hub = dir.to_string_lossy().to_string();
        note(&dir, "Alpha", "ordinary");
        std::fs::write(
            dir.join(".spalecontestmemory").join("_spale").join("log.md"),
            "- 2026-08-30 · claude-code · prompt: unrepeatable\n",
        )
        .unwrap();
        std::fs::write(dir.join(".spalecontestmemory").join("_layout.json"), "{}").unwrap();
        let (idx, _) = ensure(&hub);
        assert_eq!(idx.files.len(), 1);
        assert!(
            rank(&hub, "unrepeatable", 5).is_empty(),
            "the journal was indexed as a memory"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backlinks_and_recent_come_off_the_index_and_not_off_every_body() {
        let dir = scratch("backlinks");
        let hub = dir.to_string_lossy().to_string();
        note(&dir, "Trust model", "the claim");
        note(
            &dir,
            "Pointer",
            "see [[Trust model]] and [[trust MODEL|it]]",
        );
        note(&dir, "Elsewhere", "no links at all");

        let back = backlinks(&hub, "Trust model", 50);
        assert_eq!(back.len(), 1, "{back:?}");
        assert_eq!(back[0].1, "Pointer");
        let (_, reindexed) = ensure(&hub);
        assert_eq!(reindexed, 0, "the index re-read notes nothing had touched");
        assert_eq!(backlinks(&hub, "trust MODEL", 50).len(), 1);
        assert!(backlinks(&hub, "Elsewhere", 50).is_empty());

        std::fs::write(
            dir.join(".spalecontestmemory").join("Pointer.md"),
            "---\ntitle: Pointer\n---\n\nnothing\n",
        )
        .unwrap();
        assert!(backlinks(&hub, "Trust model", 50).is_empty());

        let recent = recent(&hub, 2);
        assert_eq!(recent.len(), 2);
        assert!(recent[0].1 >= recent[1].1, "not newest first: {recent:?}");
        assert!(recent.iter().all(|(_, _, t)| !t.is_empty()), "{recent:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hit_says_which_shelf_it_came_off_and_wiki_wins_a_tie() {
        let dir = scratch("areas");
        let hub = dir.to_string_lossy().to_string();
        let list = dir.join("memory-hubs.json");
        std::fs::write(&list, format!("[{}]", json!(hub.clone()))).unwrap();
        crate::memvault::use_hub_list_at(&list);
        crate::memvault::ensure_areas(&hub).unwrap();

        let raw = note(&dir, "Walrus one", "the walrus said");
        let wiki = note(&dir, "Walrus two", "the walrus said");
        assert!(crate::memvault::file_into_area(
            &hub,
            &raw,
            crate::memvault::AREA_RAW
        ));
        assert!(crate::memvault::file_into_area(
            &hub,
            &wiki,
            crate::memvault::AREA_WIKI
        ));

        let out = memory_search("walrus".into(), Some(hub.clone()), Some(10)).unwrap();
        let hits = out["hits"].as_array().cloned().unwrap_or_default();
        assert_eq!(hits.len(), 2, "{out}");
        assert_eq!(
            hits[0]["score"], hits[1]["score"],
            "the two hits were not a tie: {out}"
        );
        assert_eq!(
            hits[0]["title"], "Walrus two",
            "a Wiki hit did not win the tie: {out}"
        );
        assert_eq!(hits[0]["area"], crate::memvault::AREA_WIKI);
        assert_eq!(hits[1]["area"], crate::memvault::AREA_RAW);

        note(&dir, "Loose walrus", "the walrus said");
        let out = memory_search("walrus".into(), Some(hub.clone()), Some(10)).unwrap();
        let loose = out["hits"]
            .as_array()
            .and_then(|a| a.iter().find(|h| h["title"] == "Loose walrus").cloned())
            .expect("the unfiled note was not found");
        assert_eq!(loose["area"], "");

        let better = note(&dir, "Walrus", "walrus walrus walrus");
        assert!(crate::memvault::file_into_area(
            &hub,
            &better,
            crate::memvault::AREA_RAW
        ));
        let out = memory_search("walrus".into(), Some(hub.clone()), Some(10)).unwrap();
        assert_eq!(
            out["hits"][0]["title"], "Walrus",
            "the shelf outranked the score: {out}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_snippet_shows_the_line_the_query_matched() {
        let dir = scratch("snippet");
        let p = note(
            &dir,
            "Alpha",
            "first line here\nthe pelican paragraph\nlast line",
        );
        assert_eq!(snippet(&p, "pelican"), "the pelican paragraph");
        assert_eq!(snippet(&p, "nothingatall"), "first line here");
        let _ = std::fs::remove_dir_all(&dir);
    }
    #[test]
    fn sqlite_retains_a_large_derived_index_without_rebuilding_it_each_query() {
        let dir = scratch("large-sqlite");
        let hub = dir.to_string_lossy().into_owned();
        for file in 0..160 {
            let body = (0..399)
                .map(|term| format!("unique{file:03}term{term:03}word "))
                .collect::<String>()
                + "common";
            note(&dir, &format!("Note {file:03}"), &body);
        }
        let mut conn = open_index(&hub, 4 * 1024 * 1024).unwrap();
        assert_eq!(
            refresh_with_policy(&mut conn, &hub, || true)
                .unwrap()
                .reindexed,
            160
        );
        assert!(
            std::fs::metadata(index_path(&hub)).unwrap().len() > 4 * 1024 * 1024,
            "fixture must exceed the former JSON deletion threshold"
        );
        assert_eq!(
            refresh_with_policy(&mut conn, &hub, || true)
                .unwrap()
                .reindexed,
            0
        );
        assert_eq!(rank_sql(&conn, "common", 3).unwrap().len(), 3);
        assert_eq!(
            conn.pragma_query_value(None, "cache_size", |r| r.get::<_, i64>(0))
                .unwrap(),
            -4096
        );
        assert_eq!(
            conn.pragma_query_value(None, "mmap_size", |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        drop(conn);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn bounded_source_read_preserves_disk_and_explicitly_reports_partial_index() {
        use std::io::Write;
        let dir = scratch("large-note");
        let hub = dir.to_string_lossy().into_owned();
        let path = note(&dir, "Large", "needle");
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        let block = "šema ".repeat(8192);
        for _ in 0..40 {
            file.write_all(block.as_bytes()).unwrap();
        }
        file.write_all(b"trailingunindexedtoken").unwrap();
        drop(file);
        let original = std::fs::metadata(&path).unwrap().len();
        let (_, body, partial) =
            crate::memvault::note_parts_bounded(&path, MAX_NOTE_BYTES).unwrap();
        assert!(partial && body.len() <= MAX_NOTE_BYTES);
        assert!(!body.contains('�'));
        let mut conn = open_index(&hub, 4 * 1024 * 1024).unwrap();
        let stats = refresh_with_policy(&mut conn, &hub, || true).unwrap();
        assert!(stats.partial);
        assert_eq!(stats.truncated, 1);
        assert_eq!(rank_sql(&conn, "needle", 5).unwrap().len(), 1);
        assert!(rank_sql(&conn, "trailingunindexedtoken", 5)
            .unwrap()
            .is_empty());
        assert_eq!(std::fs::metadata(&path).unwrap().len(), original);
        drop(conn);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn pressure_defers_indexing_then_resumes_incrementally() {
        let dir = scratch("index-pressure");
        let hub = dir.to_string_lossy().into_owned();
        for i in 0..10 {
            note(&dir, &format!("Note {i}"), "sharedword");
        }
        let mut conn = open_index(&hub, 4 * 1024 * 1024).unwrap();
        let limited = refresh_with_policy(&mut conn, &hub, || false).unwrap();
        assert_eq!((limited.reindexed, limited.pending), (0, 10));
        assert!(limited.partial);
        let resumed = refresh_with_policy(&mut conn, &hub, || true).unwrap();
        assert_eq!((resumed.reindexed, resumed.pending), (10, 0));
        assert!(!resumed.partial);
        assert_eq!(rank_sql(&conn, "sharedword", 20).unwrap().len(), 10);
        assert_eq!(
            refresh_with_policy(&mut conn, &hub, || true)
                .unwrap()
                .reindexed,
            0
        );
        drop(conn);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn sqlite_scores_preserve_tf_idf_title_and_complete_query_bonus() {
        let dir = scratch("score-parity");
        let hub = dir.to_string_lossy().into_owned();
        note(&dir, "Alpha", "beta beta");
        note(&dir, "Other", "alpha alpha alpha");
        note(&dir, "Neither", "gamma");
        let hits = rank(&hub, "alpha beta", 10);
        let alpha_idf = (1.0f64 + 3.0 / 2.0).ln();
        let beta_idf = (1.0f64 + 3.0).ln();
        let expected = (4.0 * alpha_idf + (1.0 + 2.0f64.ln()) * beta_idf) * 1.5;
        assert_eq!(hits[0].title, "Alpha");
        assert!((hits[0].score - expected).abs() < 1e-12);
        assert!((hits[1].score - (1.0 + 3.0f64.ln()) * alpha_idf).abs() < 1e-12);
        let _ = std::fs::remove_dir_all(dir);
    }
}
