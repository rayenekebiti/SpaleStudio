use regex::Regex;
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

const SOURCE: &[&str] = &["astro", "cjs", "css", "htm", "html", "js", "jsx", "less", "mjs", "sass", "scss", "svelte", "ts", "tsx", "vue"];
const LEFT_BEHIND: &[&str] = &[".astro", ".cache", ".git", ".next", ".nuxt", ".output", ".svelte-kit", ".turbo", ".venv", "__pycache__", "build", "coverage", "dist", "node_modules", "out", "target", "vendor"];
const MOST_BYTES: u64 = 512 * 1024;
const MOST_FILES: usize = 6000;
const SETTLE: Duration = Duration::from_millis(120);
const MOST_CODE: usize = 400;

fn counts(path: &Path, folder: &Path) -> bool {
    let inside = path.strip_prefix(folder).unwrap_or(path);
    let hidden = inside.components().any(|part| LEFT_BEHIND.contains(&part.as_os_str().to_string_lossy().as_ref()));
    !hidden && path.extension().is_some_and(|e| SOURCE.contains(&e.to_string_lossy().to_ascii_lowercase().as_str()))
}

fn line_id(line: &str) -> u64 {
    let mut hash = DefaultHasher::new();
    line.trim().hash(&mut hash);
    hash.finish()
}
fn lines_of(text: &str) -> HashSet<u64> {
    text.lines().map(line_id).collect()
}

fn read(path: &Path) -> Option<String> {
    if std::fs::metadata(path).ok()?.len() > MOST_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn remember(dir: &Path, folder: &Path, seen: &mut HashMap<PathBuf, HashSet<u64>>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if seen.len() >= MOST_FILES {
            return;
        }
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            if !LEFT_BEHIND.contains(&entry.file_name().to_string_lossy().as_ref()) {
                remember(&path, folder, seen);
            }
        } else if kind.is_file() && counts(&path, folder) {
            if let Some(text) = read(&path) {
                seen.insert(path, lines_of(&text));
            }
        }
    }
}

pub fn targets(now: &str, had: &HashSet<u64>) -> Vec<String> {
    static RULE: OnceLock<Regex> = OnceLock::new();
    static CLASS: OnceLock<Regex> = OnceLock::new();
    static ID: OnceLock<Regex> = OnceLock::new();
    static STATE: OnceLock<Regex> = OnceLock::new();
    let rule_at = RULE.get_or_init(|| Regex::new(r"^([.#a-zA-Z\[][^{};@]*?)\s*\{").unwrap());
    let class_at = CLASS.get_or_init(|| Regex::new(r#"class(?:Name)?="([\w-]+)"#).unwrap());
    let id_at = ID.get_or_init(|| Regex::new(r#"\sid="([\w-]+)""#).unwrap());
    let state_at = STATE.get_or_init(|| Regex::new(r":(hover|focus|focus-visible|active|before|after|root)\b.*$").unwrap());
    let mut out: Vec<String> = Vec::new();
    let mut rule: Option<String> = None;
    for raw in now.lines() {
        let line = raw.trim();
        if let Some(head) = rule_at.captures(line) {
            rule = head[1].split(',').next().map(|first| first.trim().to_string());
        }
        if line.starts_with('}') && !line.contains('{') {
            rule = None;
        }
        if line.chars().count() < 3 || had.contains(&line_id(line)) {
            continue;
        }
        if let Some(class) = class_at.captures(line) {
            out.push(format!(".{}", &class[1]));
        } else if let Some(rule) = &rule {
            out.push(state_at.replace(rule, "").trim().to_string());
        }
        if let Some(id) = id_at.captures(line) {
            out.insert(0, format!("#{}", &id[1]));
        }
    }
    let mut once = HashSet::new();
    out.retain(|target| !target.is_empty() && once.insert(target.clone()));
    out.truncate(12);
    out
}

pub fn named_in(code: &str) -> Vec<String> {
    static NAME: OnceLock<Regex> = OnceLock::new();
    let name_at = NAME.get_or_init(|| Regex::new(r#"\b(class(?:Name)?|id)=["']([\w-]+)"#).unwrap());
    let mut once = HashSet::new();
    let mut out: Vec<String> = name_at.captures_iter(code).map(|name| format!("{}{}", if &name[1] == "id" { '#' } else { '.' }, &name[2])).filter(|target| once.insert(target.clone())).take(12).collect();
    if out.is_empty() {
        out = targets(code, &HashSet::new());
    }
    out
}

pub fn saved(file: &str, now: &str, had: &HashSet<u64>) -> Option<Value> {
    saved_at(file, "", now, had)
}
fn saved_at(file: &str, path: &str, now: &str, had: &HashSet<u64>) -> Option<Value> {
    let added: Vec<&str> = now.lines().map(str::trim).filter(|line| line.chars().count() > 2 && !had.contains(&line_id(line))).collect();
    if added.is_empty() {
        return None;
    }
    let code: String = added.join("\n").chars().take(MOST_CODE).collect();
    Some(json!({"file":file,"path":path,"targets":targets(now, had),"code":code}))
}

pub fn watch(folder: String, ended: Arc<AtomicBool>, first: impl Fn() + Send + 'static, tell: impl Fn(Value) + Send + 'static) {
    std::thread::spawn(move || {
        use notify::Watcher;
        let root = PathBuf::from(&folder);
        let (send, saves) = std::sync::mpsc::channel();
        let Ok(mut watcher) = notify::recommended_watcher(send) else { return };
        if watcher.watch(&root, notify::RecursiveMode::Recursive).is_err() {
            return;
        }
        let mut seen = HashMap::new();
        remember(&root, &root, &mut seen);
        let mut settling: HashMap<PathBuf, Instant> = HashMap::new();
        while !ended.load(Ordering::SeqCst) {
            if let Ok(Ok(event)) = saves.recv_timeout(Duration::from_millis(60)) {
                let event: notify::Event = event;
                if matches!(event.kind, notify::EventKind::Create(_) | notify::EventKind::Modify(_)) {
                    for path in event.paths {
                        if counts(&path, &root) {
                            if settling.is_empty() {
                                first();
                            }
                            settling.insert(path, Instant::now());
                        }
                    }
                }
            }
            let ready: Vec<PathBuf> = settling.iter().filter(|(_, at)| at.elapsed() >= SETTLE).map(|(path, _)| path.clone()).collect();
            for path in ready {
                settling.remove(&path);
                let Some(now) = read(&path) else { continue };
                let had = seen.insert(path.clone(), lines_of(&now)).unwrap_or_default();
                let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                if let Some(edit) = saved_at(&name, &path.to_string_lossy(), &now, &had) {
                    tell(edit);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_that_changed_names_its_selector_and_markup_names_its_class() {
        let had = lines_of(".hero__h {\n  color: red;\n}\n<p class=\"lead\">old</p>");
        let css = ".hero__h, .other:hover {\n  color: blue;\n}";
        assert_eq!(targets(css, &had), vec![".hero__h"]);
        assert_eq!(targets(".go:hover {\n  color: blue;\n}", &HashSet::new()), vec![".go"]);
        assert_eq!(targets("<p class=\"lead big\">new</p>", &had), vec![".lead"]);
        assert_eq!(targets("<section id=\"why\" class=\"band\">", &had), vec!["#why", ".band"]);
        assert!(targets("<p class=\"lead\">old</p>", &had).is_empty(), "nothing new, nothing touched");
    }

    #[test]
    fn an_edit_names_what_it_touches_wherever_it_is_in_the_file() {
        assert_eq!(named_in("<section id=\"plans\" class=\"band wide\"><h2 class='band__h'>Plans</h2></section>"), vec!["#plans", ".band", ".band__h"]);
        assert_eq!(named_in(".plans {\n  color: red;\n}"), vec![".plans"]);
        assert!(named_in("just words").is_empty());
    }

    #[test]
    fn a_save_says_only_what_it_added() {
        let had = lines_of("a {\n  color: red;\n}");
        let edit = saved("hero.css", "a {\n  color: red;\n  margin: 0;\n}", &had).unwrap();
        assert_eq!(edit["code"], "margin: 0;");
        assert_eq!(edit["file"], "hero.css");
        assert!(saved("hero.css", "a {\n  color: red;\n}", &had).is_none());
        let long = saved("big.css", &"x: 1;\n".repeat(1).replace("x: 1;", &"y".repeat(900)), &HashSet::new()).unwrap();
        assert_eq!(long["code"].as_str().unwrap().chars().count(), MOST_CODE);
    }

    #[test]
    fn keys_and_what_a_build_leaves_behind_are_never_shown() {
        let root = Path::new("F:/site");
        assert!(counts(Path::new("F:/site/src/hero.css"), root));
        assert!(counts(Path::new("F:/site/src/Hero.ASTRO"), root));
        for path in ["F:/site/.env", "F:/site/.env.local", "F:/site/key.pem", "F:/site/config.json", "F:/site/node_modules/a/b.js", "F:/site/dist/a.js", "F:/site/.git/x.js", "F:/site/src-tauri/target/a.js"] {
            assert!(!counts(Path::new(path), root), "{path}");
        }
    }

    #[test]
    fn a_folder_is_read_once_and_a_save_lands_with_only_its_new_lines() {
        let dir = std::env::temp_dir().join(format!("spale-edits-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("hero.css");
        std::fs::write(&file, ".a {\n  color: red;\n}\n").unwrap();
        let ended = Arc::new(AtomicBool::new(false));
        let (send, heard) = std::sync::mpsc::channel();
        let (started, begun) = std::sync::mpsc::channel();
        let early = move || {
            let _ = started.send(());
        };
        watch(dir.to_string_lossy().to_string(), ended.clone(), early, move |edit| {
            let _ = send.send(edit);
        });
        std::thread::sleep(Duration::from_millis(500));
        std::fs::write(&file, ".a {\n  color: red;\n  margin: 0;\n}\n").unwrap();
        let edit = heard.recv_timeout(Duration::from_secs(5)).expect("the save is heard");
        begun.try_recv().expect("its first sign came ahead of it");
        ended.store(true, Ordering::SeqCst);
        assert_eq!(edit["code"], "margin: 0;");
        assert_eq!(edit["targets"], json!([".a"]));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
