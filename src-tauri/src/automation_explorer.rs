use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
const RESULTS: usize = 300;
const VISITED: usize = 10000;
const DEPTH: usize = 12;
const MILLIS: u64 = 1500;
const SKIP: [&str; 6] = ["node_modules", ".git", "target", "dist", "build", ".venv"];
pub fn handles(name: &str) -> bool {
    matches!(name,"file_search"|"git_repository_candidates")
}
fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input[key].as_str().ok_or_else(|| format!("Missing {key}"))
}
fn query(raw: &str) -> Result<String, String> {
    let text = raw.trim();
    if text.is_empty()
        || raw.len() > 512
        || raw.chars().count() > 128
        || raw.chars().any(char::is_control)
    {
        return Err("Search requires 1 to 128 non-control characters".into());
    }
    Ok(text.to_lowercase())
}
fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}
fn stamp(time: std::io::Result<SystemTime>) -> u64 {
    time.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
#[derive(Clone, Copy)]
struct Limits {
    results: usize,
    visited: usize,
    depth: usize,
    millis: u64,
}
const LIMITS: Limits = Limits {
    results: RESULTS,
    visited: VISITED,
    depth: DEPTH,
    millis: MILLIS,
};
fn search_at(root: &Path, needle: &str, limits: Limits) -> Result<Value, String> {
    let _root = crate::automation_browser::lock_directory(root)?;
    if !root.is_dir() {
        return Err("Search root is not an available directory".into());
    }
    let started = Instant::now();
    let mut pending = vec![(root.to_path_buf(), 0usize)];
    let mut results = Vec::new();
    let mut visited = 0usize;
    let mut skipped = 0usize;
    let mut reasons = BTreeSet::new();
    'walk: while let Some((dir, depth)) = pending.pop() {
        if started.elapsed() >= Duration::from_millis(limits.millis) {
            reasons.insert("time");
            break;
        }
        let _parents = match crate::automation_browser::lock_directory(&dir) {
            Ok(g) => g,
            Err(_) => {
                skipped += 1;
                continue;
            }
        };
        let entries = match fs::read_dir(&dir) {
            Ok(v) => v,
            Err(_) => {
                skipped += 1;
                continue;
            }
        };
        for entry in entries {
            if visited >= limits.visited {
                reasons.insert("entries");
                break 'walk;
            }
            if started.elapsed() >= Duration::from_millis(limits.millis) {
                reasons.insert("time");
                break 'walk;
            }
            visited += 1;
            let Ok(entry) = entry else {
                skipped += 1;
                continue;
            };
            let Ok(name) = entry.file_name().into_string() else {
                skipped += 1;
                continue;
            };
            let path = entry.path();
            if !path.starts_with(root) || crate::automation::protected(&path.to_string_lossy()) {
                skipped += 1;
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                skipped += 1;
                continue;
            };
            if linked(&meta) || (!meta.is_dir() && !meta.is_file()) {
                skipped += 1;
                continue;
            }
            if meta.is_dir() && SKIP.contains(&name.to_ascii_lowercase().as_str()) {
                skipped += 1;
                continue;
            }
            if name.to_lowercase().contains(needle) {
                results.push(json!({"name":name,"path":path,"isDirectory":meta.is_dir(),"isFile":meta.is_file(),"size":if meta.is_file(){meta.len()}else{0},"modifiedAt":stamp(meta.modified()),"createdAt":stamp(meta.created()),"extension":path.extension().and_then(|s|s.to_str()).map(|s|format!(".{s}")).unwrap_or_default(),"isHidden":name.starts_with('.'),"isSymlink":false}));
                if results.len() >= limits.results {
                    reasons.insert("results");
                    break 'walk;
                }
            }
            if meta.is_dir() {
                if depth < limits.depth {
                    pending.push((path, depth + 1));
                } else {
                    reasons.insert("depth");
                }
            }
        }
    }
    results.sort_by_key(|row| row["path"].as_str().unwrap_or("").to_lowercase());
    Ok(
        json!({"path":root,"results":results,"visitedEntries":visited,"skippedEntries":skipped,"truncated":!reasons.is_empty(),"limitReasons":reasons,"limits":{"results":limits.results,"visitedEntries":limits.visited,"depth":limits.depth,"milliseconds":limits.millis},"semantics":"case-insensitive filename substring; metadata only; protected paths, links and standard build folders omitted; independent of Explorer display flags and .gitignore; live bounded observation"}),
    )
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if !handles(name) {
        return Err("Unsupported Explorer native operation".into());
    }
    let path = field(input, "path")?;
    crate::automation::check_path(path, root)?;
    if name=="git_repository_candidates" {
        let _parents=crate::automation_browser::lock_directory(Path::new(path))?;
        return Ok(json!({"operation":name,"path":crate::core::real_resolve_public(path),"limits":{"results":100,"directories":400,"entries":2000,"depth":3,"milliseconds":1500}}));
    }
    let needle = query(field(input, "query")?)?;
    let _parents = crate::automation_browser::lock_directory(Path::new(path))?;
    let path = crate::core::real_resolve_public(path);
    Ok(
        json!({"operation":name,"path":path,"query":needle,"limits":{"results":RESULTS,"visitedEntries":VISITED,"depth":DEPTH,"milliseconds":MILLIS}}),
    )
}
pub fn execute(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    let review = preflight(name, input, root)?;
    let path = PathBuf::from(field(&review, "path")?);
    let _parents = crate::automation_browser::lock_directory(&path)?;
    crate::automation::check_path(path.to_str().ok_or("Invalid search path")?, root)?;
    if name=="git_repository_candidates"{return repository_candidates(&path);}
    search_at(&path, field(&review, "query")?, LIMITS)
}

fn repository_candidates(root:&Path)->Result<Value,String>{
    let start=Instant::now();let mut queue=std::collections::VecDeque::from([(root.to_path_buf(),0usize)]);
    let mut rows=Vec::new();let mut directories=0;let mut entries=0;let mut skipped=0;let mut reasons=BTreeSet::new();
    while let Some((dir,depth))=queue.pop_front(){
        if directories>=400{reasons.insert("directories");break;}
        if rows.len()>=100{reasons.insert("results");break;}
        if start.elapsed()>Duration::from_millis(1500){reasons.insert("time");break;}
        directories+=1;
        let Ok(_held)=crate::automation_browser::lock_directory(&dir) else{skipped+=1;continue};
        let marker=dir.join(".git");
        if let Ok(meta)=fs::symlink_metadata(&marker){
            if linked(&meta){skipped+=1;continue;}
            if meta.is_dir()||meta.is_file(){rows.push(json!({"path":dir,"marker":if meta.is_dir(){"directory"}else{"gitfile"},"verified":false}));continue;}
        }
        let Ok(children)=fs::read_dir(&dir)else{skipped+=1;continue};
        for child in children {
            if entries>=2000{reasons.insert("entries");queue.clear();break;}
            if start.elapsed()>Duration::from_millis(1500){reasons.insert("time");queue.clear();break;}
            entries+=1;let Ok(child)=child else{skipped+=1;continue};let path=child.path();
            let name=child.file_name().to_string_lossy().into_owned();
            if name.starts_with('.')||SKIP.contains(&name.to_ascii_lowercase().as_str())||crate::automation::protected(&path.to_string_lossy()){continue;}
            let Ok(meta)=fs::symlink_metadata(&path) else{skipped+=1;continue};
            if linked(&meta){skipped+=1;continue;}
            if !meta.is_dir(){continue;}
            if depth>=3{reasons.insert("depth");continue;}
            queue.push_back((path,depth+1));
        }
    }
    rows.sort_by_key(|row|row["path"].as_str().unwrap_or("").to_lowercase());
    Ok(json!({"repositories":rows,"truncated":!reasons.is_empty(),"limitReasons":reasons,"visitedDirectories":directories,"visitedEntries":entries,"skippedEntries":skipped,"semantics":"Local .git-marker candidates only, without reading Git files or executing tools. Stops at each candidate; use git_snapshot on the selected approved path to validate repository scope and inspect branch/status."}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "spale-explorer-fixture-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&dir).unwrap();
        dir
    }
    #[test]fn automation_repository_candidates_do_not_read_gitfiles_or_descend_into_repositories(){
        let dir=fixture();fs::create_dir_all(dir.join("a/.git")).unwrap();fs::create_dir_all(dir.join("a/nested/.git")).unwrap();
        fs::create_dir_all(dir.join("b")).unwrap();fs::write(dir.join("b/.git"),b"gitdir: C:/private/never-read").unwrap();
        fs::create_dir_all(dir.join("node_modules/hidden/.git")).unwrap();
        let result=repository_candidates(&dir).unwrap();assert_eq!(result["repositories"].as_array().unwrap().len(),2);
        assert!(!result.to_string().contains("never-read"));assert!(!result["repositories"].to_string().contains("nested"));
        assert!(result["repositories"].as_array().unwrap().iter().all(|r|r["verified"]==false));
        assert_eq!(fs::read(dir.join("b/.git")).unwrap(),b"gitdir: C:/private/never-read");fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_explorer_search_metadata_preserves_files_and_excludes_protected() {
        let dir = fixture();
        fs::write(dir.join("Match.txt"), b"untouched\0binary").unwrap();
        fs::write(dir.join(".hidden-match"), b"hidden").unwrap();
        fs::write(dir.join("credentials-match.json"), b"not returned").unwrap();
        for name in [".git", "node_modules", "target"] {
            fs::create_dir(dir.join(name)).unwrap();
            fs::write(dir.join(name).join("match.txt"), b"omitted").unwrap();
        }
        fs::create_dir(dir.join("match-folder")).unwrap();
        fs::write(dir.join("match-folder/child-match.bin"), [0, 255, 1]).unwrap();
        let before = fs::read(dir.join("Match.txt")).unwrap();
        let result = search_at(&dir, &query("  MATCH  ").unwrap(), LIMITS).unwrap();
        assert_eq!(result["results"].as_array().unwrap().len(), 4);
        assert_eq!(result["truncated"], false);
        assert!(!result.to_string().contains("not returned"));
        assert!(!result["results"].to_string().contains("credentials"));
        assert_eq!(fs::read(dir.join("Match.txt")).unwrap(), before);
        assert!(result["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row.get("content").is_none() && row["isSymlink"] == false));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_explorer_search_limits_are_explicit() {
        let dir = fixture();
        for i in 0..12 {
            fs::write(dir.join(format!("match-{i}.txt")), b"fixture").unwrap();
        }
        let rows = search_at(
            &dir,
            "match",
            Limits {
                results: 2,
                ..LIMITS
            },
        )
        .unwrap();
        assert_eq!(rows["results"].as_array().unwrap().len(), 2);
        assert!(rows["limitReasons"]
            .as_array()
            .unwrap()
            .contains(&json!("results")));
        let entries = search_at(
            &dir,
            "not-present",
            Limits {
                visited: 3,
                ..LIMITS
            },
        )
        .unwrap();
        assert_eq!(entries["visitedEntries"], 3);
        assert_eq!(entries["truncated"], true);
        fs::create_dir(dir.join("deep")).unwrap();
        fs::write(dir.join("deep/only-deep.txt"), b"fixture").unwrap();
        let depth = search_at(&dir, "only-deep", Limits { depth: 0, ..LIMITS }).unwrap();
        assert!(depth["results"].as_array().unwrap().is_empty());
        assert!(depth["limitReasons"]
            .as_array()
            .unwrap()
            .contains(&json!("depth")));
        let timed = search_at(
            &dir,
            "match",
            Limits {
                millis: 0,
                ..LIMITS
            },
        )
        .unwrap();
        assert_eq!(timed["visitedEntries"], 0);
        assert!(timed["limitReasons"]
            .as_array()
            .unwrap()
            .contains(&json!("time")));
        for value in ["", " ", "bad\nquery"] {
            assert!(query(value).is_err());
        }
        assert!(query(&"a".repeat(129)).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
