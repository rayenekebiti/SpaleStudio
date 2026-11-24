use crate::core;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default)]
pub struct ReadOptions {
    pub show_hidden: bool,
    pub show_ignored: bool,
    pub ignored: Vec<String>,
    pub root: Option<PathBuf>,
}

impl ReadOptions {
    pub fn from_json(v: &Value) -> Option<ReadOptions> {
        let o = v.as_object()?;
        Some(ReadOptions {
            show_hidden: o.get("showHidden").and_then(Value::as_bool).unwrap_or(false),
            show_ignored: o.get("showIgnored").and_then(Value::as_bool).unwrap_or(false),
            ignored: o
                .get("ignored")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default(),
            root: o
                .get("root")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from),
        })
    }
}


#[derive(Debug, Clone, PartialEq)]
struct Rule {
    pattern: String,
    dir_only: bool,
    anchored: bool,
}

#[derive(Debug, Clone, Default)]
pub struct Ignore {
    names: Vec<String>,
    rules: Vec<Rule>,
}

impl Ignore {
    pub fn new(names: &[String], gitignore_text: Option<&str>) -> Ignore {
        Ignore {
            names: names.iter().map(|n| n.to_string()).collect(),
            rules: gitignore_text.map(parse_gitignore).unwrap_or_default(),
        }
    }

    pub fn matches(&self, name: &str, rel: &str, is_dir: bool) -> bool {
        if self.names.iter().any(|n| n.eq_ignore_ascii_case(name)) {
            return true;
        }
        self.rules.iter().any(|r| rule_matches(r, name, rel, is_dir))
    }
}

fn rule_matches(rule: &Rule, name: &str, rel: &str, is_dir: bool) -> bool {
    if !rule.anchored {
        if rule.dir_only {
            if is_dir && glob_match(&rule.pattern, name) {
                return true;
            }
            return rel
                .split('/')
                .take(rel.matches('/').count())
                .any(|seg| glob_match(&rule.pattern, seg));
        }
        if glob_match(&rule.pattern, name) {
            return true;
        }
        return ancestors(rel).any(|a| glob_match(&rule.pattern, last_segment(a)))
            && !rule.pattern.contains('*');
    }
    if rule.dir_only && !is_dir && glob_match(&rule.pattern, rel) {
        return false;
    }
    if glob_match(&rule.pattern, rel) {
        return true;
    }
    ancestors(rel).any(|a| glob_match(&rule.pattern, a))
}

fn last_segment(p: &str) -> &str {
    p.rsplit('/').next().unwrap_or(p)
}

fn ancestors(rel: &str) -> impl Iterator<Item = &str> {
    let mut out = Vec::new();
    let mut end = rel.len();
    while let Some(i) = rel[..end].rfind('/') {
        out.push(&rel[..i]);
        end = i;
    }
    out.into_iter()
}

fn parse_gitignore(text: &str) -> Vec<Rule> {
    let mut out = Vec::new();
    for raw in text.lines() {
        let line = raw.trim_end();
        let line = line.trim_start();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('!') {
            continue;
        }
        let mut pat = line.replace('\\', "/");
        let dir_only = pat.ends_with('/');
        if dir_only {
            pat.truncate(pat.len() - 1);
        }
        let leading = pat.starts_with('/');
        if leading {
            pat.remove(0);
        }
        let pat = pat.strip_prefix("**/").map(String::from).unwrap_or(pat);
        if pat.is_empty() {
            continue;
        }
        let anchored = leading || pat.contains('/');
        out.push(Rule { pattern: pat, dir_only, anchored });
    }
    out
}

pub fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().flat_map(|c| c.to_lowercase()).collect();
    let t: Vec<char> = text.chars().flat_map(|c| c.to_lowercase()).collect();
    glob_at(&p, 0, &t, 0)
}

fn glob_at(p: &[char], mut pi: usize, t: &[char], mut ti: usize) -> bool {
    while pi < p.len() {
        match p[pi] {
            '*' => {
                let double = pi + 1 < p.len() && p[pi + 1] == '*';
                if double {
                    let mut next = pi + 2;
                    if next < p.len() && p[next] == '/' {
                        next += 1;
                    }
                    if next >= p.len() {
                        return true;
                    }
                    for k in ti..=t.len() {
                        if glob_at(p, next, t, k) {
                            return true;
                        }
                    }
                    return false;
                }
                for k in ti..=t.len() {
                    if glob_at(p, pi + 1, t, k) {
                        return true;
                    }
                    if k < t.len() && t[k] == '/' {
                        break;
                    }
                }
                return false;
            }
            '?' => {
                if ti >= t.len() || t[ti] == '/' {
                    return false;
                }
                pi += 1;
                ti += 1;
            }
            c => {
                if ti >= t.len() || t[ti] != c {
                    return false;
                }
                pi += 1;
                ti += 1;
            }
        }
    }
    ti == t.len()
}


fn ms(t: std::io::Result<std::time::SystemTime>) -> i64 {
    t.ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn entry_json(e: &std::fs::DirEntry, meta: &std::fs::Metadata, is_ignored: bool) -> Option<Value> {
    let p = e.path();
    let name = p.file_name()?.to_string_lossy().to_string();
    let is_symlink = meta.file_type().is_symlink();
    let target = if is_symlink { std::fs::metadata(&p).ok() } else { None };
    let looked_at = target.as_ref().unwrap_or(meta);
    let mut v = json!({
        "name": name,
        "path": p.to_string_lossy(),
        "isDirectory": looked_at.is_dir(),
        "isFile": if is_symlink { target.as_ref().map(|m| m.is_file()).unwrap_or(false) } else { meta.is_file() },
        "size": if is_symlink { target.as_ref().map(|m| m.len()).unwrap_or(0) } else { meta.len() },
        "modifiedAt": ms(meta.modified()),
        "createdAt": ms(meta.created()),
        "extension": p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default(),
        "isHidden": name.starts_with('.'),
        "isSymlink": is_symlink,
    });
    if is_ignored {
        v["isIgnored"] = json!(true);
    }
    Some(v)
}

fn relative_to(root: &Path, dir: &Path) -> Option<String> {
    let r = root.to_string_lossy().replace('\\', "/");
    let d = dir.to_string_lossy().replace('\\', "/");
    let r = r.trim_end_matches('/');
    if d.eq_ignore_ascii_case(r) {
        return Some(String::new());
    }
    let prefix = format!("{r}/");
    if d.len() > prefix.len() && d[..prefix.len()].eq_ignore_ascii_case(&prefix) {
        return Some(d[prefix.len()..].to_string());
    }
    None
}

pub fn list(dir: &str, opts: Option<&ReadOptions>) -> Result<Value, String> {
    let rd = std::fs::read_dir(dir).map_err(|e| e.to_string())?;

    let (ignore, base_rel) = match opts {
        Some(o) => {
            let gitignore = o
                .root
                .as_ref()
                .and_then(|r| std::fs::read_to_string(r.join(".gitignore")).ok());
            let rel = o.root.as_ref().and_then(|r| relative_to(r, Path::new(dir)));
            (Some(Ignore::new(&o.ignored, gitignore.as_deref())), rel)
        }
        None => (None, None),
    };

    let mut out: Vec<Value> = Vec::new();
    for e in rd.filter_map(Result::ok) {
        let name = e.file_name().to_string_lossy().to_string();
        let hidden = name.starts_with('.');
        let Ok(meta) = e.metadata() else { continue };
        let mut ignored = false;
        if let Some(o) = opts {
            if hidden && !o.show_hidden {
                continue;
            }
            let is_dir = meta.is_dir();
            let rel = match &base_rel {
                Some(b) if b.is_empty() => name.clone(),
                Some(b) => format!("{b}/{name}"),
                None => name.clone(),
            };
            ignored = ignore
                .as_ref()
                .map(|i| i.matches(&name, &rel, is_dir))
                .unwrap_or(false);
            if ignored && !o.show_ignored {
                continue;
            }
        }
        if let Some(v) = entry_json(&e, &meta, ignored) {
            out.push(v);
        }
    }
    out.sort_by(|a, b| {
        let da = a["isDirectory"].as_bool().unwrap_or(false);
        let db = b["isDirectory"].as_bool().unwrap_or(false);
        db.cmp(&da).then_with(|| {
            a["name"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
        })
    });
    Ok(Value::Array(out))
}

pub fn read_directory(dir: &str, options: &Value) -> Result<Value, String> {
    if dir.is_empty() || dir.contains('\0') {
        return Err("That is not a folder path.".into());
    }
    let resolved = core::real_resolve_public(dir);
    let user_data = core::real_resolve_public(&core::user_data_path().to_string_lossy());
    if core::contains_public(&user_data, &resolved) {
        return Err("That folder belongs to SpaleStudio itself.".into());
    }
    let opts = ReadOptions::from_json(options);
    list(dir, opts.as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn default_names_are_omitted_at_any_depth_and_any_case() {
        let ig = Ignore::new(&s(&["node_modules", "Thumbs.db", ".git"]), None);
        assert!(ig.matches("node_modules", "node_modules", true));
        assert!(ig.matches("node_modules", "packages/a/node_modules", true));
        assert!(ig.matches("thumbs.db", "pics/thumbs.db", false));
        assert!(ig.matches(".git", ".git", true));
        assert!(!ig.matches("src", "src", true));
        assert!(!ig.matches("node_modules.txt", "node_modules.txt", false));
    }

    #[test]
    fn gitignore_names_dirs_and_extensions() {
        let text = "# build output\n\ndist/\n*.log\ntarget\n!keep.log\n";
        let ig = Ignore::new(&[], Some(text));
        assert!(ig.matches("dist", "dist", true));
        assert!(ig.matches("dist", "packages/x/dist", true));
        assert!(!ig.matches("dist", "dist", false));
        assert!(ig.matches("bundle.js", "dist/bundle.js", false));
        assert!(ig.matches("app.log", "app.log", false));
        assert!(ig.matches("app.log", "logs/app.log", false));
        assert!(ig.matches("keep.log", "keep.log", false));
        assert!(ig.matches("target", "target", true));
        assert!(ig.matches("target", "target", false));
        assert!(ig.matches("a.o", "target/debug/a.o", false));
        assert!(!ig.matches("src", "src", true));
        assert!(!ig.matches("log.txt", "log.txt", false));
    }

    #[test]
    fn gitignore_anchored_and_path_patterns() {
        let text = "/build\ndocs/*.tmp\n**/generated\nsrc/**/*.snap\n";
        let ig = Ignore::new(&[], Some(text));
        assert!(ig.matches("build", "build", true));
        assert!(!ig.matches("build", "tools/build", true));
        assert!(ig.matches("x", "build/x", false));
        assert!(ig.matches("a.tmp", "docs/a.tmp", false));
        assert!(!ig.matches("a.tmp", "other/a.tmp", false));
        assert!(!ig.matches("a.tmp", "docs/deep/a.tmp", false));
        assert!(ig.matches("generated", "generated", true));
        assert!(ig.matches("generated", "src/lib/generated", true));
        assert!(ig.matches("a.snap", "src/a.snap", false));
        assert!(ig.matches("a.snap", "src/x/y/a.snap", false));
        assert!(!ig.matches("a.snap", "test/a.snap", false));
    }

    #[test]
    fn glob_semantics() {
        assert!(glob_match("*.log", "app.log"));
        assert!(!glob_match("*.log", "dir/app.log"));
        assert!(glob_match("**/*.log", "dir/app.log"));
        assert!(glob_match("a?c", "abc"));
        assert!(!glob_match("a?c", "a/c"));
        assert!(glob_match("README", "readme"));
        assert!(!glob_match("abc", "abcd"));
    }

    #[test]
    fn options_are_optional_on_the_wire() {
        assert!(ReadOptions::from_json(&Value::Null).is_none());
        assert!(ReadOptions::from_json(&json!("x")).is_none());
        let o = ReadOptions::from_json(&json!({ "showHidden": true, "ignored": ["dist", 3], "root": "" })).unwrap();
        assert!(o.show_hidden);
        assert!(!o.show_ignored);
        assert_eq!(o.ignored, vec!["dist".to_string()]);
        assert!(o.root.is_none());
    }

    #[test]
    fn relative_paths_are_case_insensitive_and_forward_slashed() {
        let root = Path::new("D:\\Proj");
        assert_eq!(relative_to(root, Path::new("d:/proj")).as_deref(), Some(""));
        assert_eq!(relative_to(root, Path::new("D:\\Proj\\src\\lib")).as_deref(), Some("src/lib"));
        assert!(relative_to(root, Path::new("D:\\Other")).is_none());
    }

    #[test]
    fn listing_omits_hidden_and_ignored_or_marks_them() {
        let dir = std::env::temp_dir().join(format!("spale-fsdir-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("node_modules")).unwrap();
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join("dist")).unwrap();
        std::fs::write(dir.join(".gitignore"), "dist/\n*.log\n").unwrap();
        std::fs::write(dir.join("app.log"), "").unwrap();
        std::fs::write(dir.join("main.rs"), "").unwrap();
        std::fs::write(dir.join(".env"), "").unwrap();

        let names = |v: &Value| -> Vec<String> {
            v.as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap().to_string()).collect()
        };

        let all = list(dir.to_str().unwrap(), None).unwrap();
        assert_eq!(all.as_array().unwrap().len(), 7);
        assert_eq!(
            names(&all),
            vec!["dist".to_string(), "node_modules".into(), "src".into(), ".env".into(), ".gitignore".into(), "app.log".into(), "main.rs".into()]
        );

        let opts = ReadOptions {
            show_hidden: false,
            show_ignored: false,
            ignored: s(&["node_modules"]),
            root: Some(dir.clone()),
        };
        let shown = list(dir.to_str().unwrap(), Some(&opts)).unwrap();
        assert_eq!(names(&shown), vec!["src".to_string(), "main.rs".into()]);

        let dimmed = list(dir.to_str().unwrap(), Some(&ReadOptions { show_ignored: true, ..opts.clone() })).unwrap();
        assert_eq!(names(&dimmed), vec!["dist".to_string(), "node_modules".into(), "src".into(), "app.log".into(), "main.rs".into()]);
        let flags: Vec<bool> = dimmed.as_array().unwrap().iter().map(|e| e["isIgnored"].as_bool().unwrap_or(false)).collect();
        assert_eq!(flags, vec![true, true, false, true, false]);

        let hidden = list(dir.to_str().unwrap(), Some(&ReadOptions { show_hidden: true, ..opts })).unwrap();
        assert_eq!(names(&hidden), vec!["src".to_string(), ".env".into(), ".gitignore".into(), "main.rs".into()]);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
