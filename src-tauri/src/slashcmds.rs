use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

const MAX_COMMANDS: usize = 400;
const MAX_HEAD_BYTES: usize = 16 * 1024;
const MAX_DEPTH: usize = 4;
const MAX_ENTRIES: usize = 2000;
const PROBE_TIMEOUT_MS: u64 = 25_000;
const PROBE_BYTES: usize = 4 * 1024 * 1024;
const FRESH_MS: u64 = 5 * 60 * 1000;
const PROBE_REQUEST: &str = "spale-commands";

static PROBED: Mutex<Option<HashMap<String, (u64, Vec<Value>)>>> = Mutex::new(None);
static PROBING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn home() -> PathBuf {
    PathBuf::from(std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default())
}

fn codex_home(home: &Path) -> PathBuf {
    std::env::var("CODEX_HOME").ok().filter(|s| !s.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".codex"))
}

fn one_line(s: &str, max: usize) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= max {
        return flat;
    }
    let mut out: String = flat.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn name_ok(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else { return false };
    name.chars().count() <= 80
        && first.is_alphanumeric()
        && chars.all(|c| c.is_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-'))
}

fn unquote(s: &str) -> &str {
    let t = s.trim();
    for q in ['"', '\''] {
        if t.len() >= 2 && t.starts_with(q) && t.ends_with(q) {
            return &t[1..t.len() - 1];
        }
    }
    t
}

fn read_head(path: &Path) -> Option<String> {
    use std::io::Read;
    let file = std::fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_HEAD_BYTES as u64).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).replace("\r\n", "\n").trim_start_matches('\u{feff}').to_string())
}

#[derive(Default)]
struct Meta {
    name: String,
    detail: String,
    hint: String,
    hidden: bool,
}

fn markdown_meta(text: &str) -> Meta {
    let mut meta = Meta::default();
    let mut body = text;
    if let Some(rest) = text.strip_prefix("---\n") {
        let (front, after) = match rest.find("\n---") {
            Some(end) => (&rest[..end], rest[end + 4..].trim_start_matches(|c| c != '\n')),
            None => (rest, ""),
        };
        body = after;
        let lines: Vec<&str> = front.lines().collect();
        let mut at = 0;
        while at < lines.len() {
            let line = lines[at];
            at += 1;
            if line.starts_with(|c: char| c.is_whitespace() || c == '#') {
                continue;
            }
            let Some((key, raw)) = line.split_once(':') else { continue };
            let mut value = unquote(raw).to_string();
            if matches!(value.as_str(), ">" | "|" | ">-" | "|-" | ">+" | "|+") {
                let mut folded = Vec::new();
                while at < lines.len() && (lines[at].starts_with(char::is_whitespace) || lines[at].is_empty()) {
                    folded.push(lines[at].trim());
                    at += 1;
                }
                value = folded.join(" ");
            }
            match key.trim() {
                "name" => meta.name = value.trim().to_string(),
                "description" => meta.detail = value,
                "argument-hint" => meta.hint = value,
                "user-invocable" => meta.hidden = value.trim().eq_ignore_ascii_case("false"),
                _ => {}
            }
        }
    }
    if meta.detail.trim().is_empty() {
        let mut heading = "";
        let mut said = "";
        for line in body.lines().map(str::trim) {
            if line.is_empty() {
                continue;
            }
            if line.starts_with('#') {
                if heading.is_empty() {
                    heading = line.trim_start_matches('#').trim();
                }
                continue;
            }
            said = line;
            break;
        }
        meta.detail = if said.is_empty() { heading } else { said }.to_string();
    }
    meta
}

fn toml_meta(text: &str) -> Meta {
    let mut meta = Meta::default();
    for line in text.lines() {
        let Some((key, raw)) = line.split_once('=') else { continue };
        if key.trim() != "description" {
            continue;
        }
        let value = raw.trim().trim_start_matches("\"\"\"").trim_end_matches("\"\"\"");
        meta.detail = unquote(value).to_string();
        break;
    }
    meta
}

struct Spec {
    dir: PathBuf,
    source: &'static str,
    exts: &'static [&'static str],
    join: Option<&'static str>,
    prefix: &'static str,
    slug: bool,
}

fn slugged(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars() {
        if c.is_alphanumeric() {
            out.extend(c.to_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

fn push(out: &mut Vec<Value>, seen: &mut HashSet<String>, name: String, meta: &Meta, source: &str) {
    if out.len() >= MAX_COMMANDS || meta.hidden || !name_ok(&name) || !seen.insert(name.to_lowercase()) {
        return;
    }
    out.push(json!({ "name": name, "detail": one_line(&meta.detail, 160), "hint": one_line(&meta.hint, 80), "source": source }));
}

fn walk(dir: &Path, rel: &mut Vec<String>, budget: &mut usize, each: &mut dyn FnMut(&Path, &[String], &str, &str)) {
    if rel.len() > MAX_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if *budget == 0 {
            return;
        }
        *budget -= 1;
        let Some(file_name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else { continue };
        if file_name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            rel.push(file_name);
            walk(&path, rel, budget, each);
            rel.pop();
            continue;
        }
        let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        each(&path, rel, &stem, &ext);
    }
}

fn command_files(spec: &Spec, out: &mut Vec<Value>, seen: &mut HashSet<String>) {
    let mut budget = MAX_ENTRIES;
    let mut rel = Vec::new();
    walk(&spec.dir, &mut rel, &mut budget, &mut |path, rel, stem, ext| {
        if !spec.exts.contains(&ext) {
            return;
        }
        let Some(text) = read_head(path) else { return };
        let meta = if ext == "toml" { toml_meta(&text) } else { markdown_meta(&text) };
        let leaf = if spec.slug { slugged(stem) } else { stem.to_string() };
        let name = match spec.join {
            Some(sep) if !rel.is_empty() => format!("{}{sep}{leaf}", rel.join(sep)),
            _ => leaf,
        };
        push(out, seen, format!("{}{name}", spec.prefix), &meta, spec.source);
    });
}

fn skill_folders(dir: &Path, prefix: &str, out: &mut Vec<Value>, seen: &mut HashSet<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    paths.sort();
    for path in paths.into_iter().take(MAX_ENTRIES) {
        let Some(text) = read_head(&path.join("SKILL.md")) else { continue };
        let meta = markdown_meta(&text);
        let folder = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let name = if name_ok(&meta.name) { meta.name.clone() } else { folder };
        push(out, seen, format!("{prefix}{name}"), &meta, "skill");
    }
}

const MD: &[&str] = &["md"];
const TOML: &[&str] = &["toml"];
const MD_TOML: &[&str] = &["md", "toml"];

fn scan_at(cli: &str, home: &Path, codex: &Path, project: Option<&Path>) -> Vec<Value> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let commands = |dir: PathBuf, source: &'static str, exts: &'static [&'static str], join: Option<&'static str>, prefix: &'static str, slug: bool, out: &mut Vec<Value>, seen: &mut HashSet<String>| {
        command_files(&Spec { dir, source, exts, join, prefix, slug }, out, seen);
    };
    let both = |sub: &[&str]| -> Vec<(PathBuf, &'static str)> {
        let under = |base: &Path| sub.iter().fold(base.to_path_buf(), |path, part| path.join(part));
        let mut roots = Vec::new();
        if let Some(project) = project {
            if project != home {
                roots.push((under(project), "project"));
            }
        }
        roots.push((under(home), "user"));
        roots
    };
    match cli {
        "claude" => {
            for (dir, source) in both(&[".claude", "commands"]) {
                commands(dir, source, MD, None, "", false, &mut out, &mut seen);
            }
            for (dir, _) in both(&[".claude", "skills"]) {
                skill_folders(&dir, "", &mut out, &mut seen);
            }
        }
        "codex" => commands(codex.join("prompts"), "user", MD, None, "prompts:", false, &mut out, &mut seen),
        "gemini" => {
            for (dir, source) in both(&[".gemini", "commands"]) {
                commands(dir, source, TOML, Some(":"), "", false, &mut out, &mut seen);
            }
        }
        "qwen-coder" => {
            for (dir, source) in both(&[".qwen", "commands"]) {
                commands(dir, source, MD_TOML, Some(":"), "", false, &mut out, &mut seen);
            }
        }
        "opencode" => {
            for folder in ["commands", "command"] {
                if let Some(project) = project {
                    commands(project.join(".opencode").join(folder), "project", MD, Some("/"), "", false, &mut out, &mut seen);
                }
                commands(home.join(".config").join("opencode").join(folder), "user", MD, Some("/"), "", false, &mut out, &mut seen);
            }
        }
        "droid" => {
            for (dir, source) in both(&[".factory", "commands"]) {
                commands(dir, source, MD, None, "", true, &mut out, &mut seen);
            }
        }
        "cursor" => {
            for (dir, source) in both(&[".cursor", "commands"]) {
                commands(dir, source, MD, None, "", false, &mut out, &mut seen);
            }
        }
        _ => {}
    }
    out
}

fn project_dir(cwd: &str) -> Option<PathBuf> {
    let path = PathBuf::from(cwd.trim());
    (path.is_absolute() && path.is_dir()).then_some(path)
}

pub fn scan(cli: &str, cwd: &str) -> Vec<Value> {
    let home = home();
    scan_at(cli, &home, &codex_home(&home), project_dir(cwd).as_deref())
}

pub fn probes(cli: &str) -> bool {
    cli == "claude"
}

fn key(cli: &str, cwd: &str) -> String {
    format!("{cli}\u{0}{}", cwd.trim().to_lowercase())
}

pub fn probed(cli: &str, cwd: &str) -> Option<(Vec<Value>, bool)> {
    let guard = PROBED.lock().ok()?;
    let (at, commands) = guard.as_ref()?.get(&key(cli, cwd))?;
    Some((commands.clone(), (crate::core::now_ms() as u64).saturating_sub(*at) < FRESH_MS))
}

pub fn begin_probe(cli: &str, cwd: &str) -> bool {
    PROBING.lock().map(|mut guard| guard.get_or_insert_with(HashSet::new).insert(key(cli, cwd))).unwrap_or(false)
}

pub fn end_probe(cli: &str, cwd: &str) {
    if let Ok(mut guard) = PROBING.lock() {
        if let Some(set) = guard.as_mut() {
            set.remove(&key(cli, cwd));
        }
    }
}

fn reported(out: &str) -> Option<Vec<Value>> {
    for line in out.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
        if v["type"] != "control_response" || v["response"]["request_id"] != PROBE_REQUEST {
            continue;
        }
        let mut list = Vec::new();
        let mut seen = HashSet::new();
        for command in v["response"]["response"]["commands"].as_array()? {
            let name = command["name"].as_str().unwrap_or("").trim().to_string();
            if name.starts_with("__") {
                continue;
            }
            let meta = Meta {
                name: String::new(),
                detail: command["description"].as_str().unwrap_or("").to_string(),
                hint: command["argumentHint"].as_str().unwrap_or("").to_string(),
                hidden: false,
            };
            push(&mut list, &mut seen, name, &meta, "cli");
        }
        return Some(list);
    }
    None
}

fn remember(cli: &str, cwd: &str, answer: Option<Vec<Value>>) {
    let Ok(mut guard) = PROBED.lock() else { return };
    let map = guard.get_or_insert_with(HashMap::new);
    let key = key(cli, cwd);
    let list = answer.or_else(|| map.get(&key).map(|(_, list)| list.clone())).unwrap_or_default();
    if map.len() >= 64 && !map.contains_key(&key) {
        map.clear();
    }
    map.insert(key, (crate::core::now_ms() as u64, list));
}

pub fn probe(cli: &str, bin: &str, cwd: &str) -> Option<Vec<Value>> {
    let answer = ask_cli(cli, bin, cwd);
    remember(cli, cwd, answer.clone());
    answer
}

fn ask_cli(cli: &str, bin: &str, cwd: &str) -> Option<Vec<Value>> {
    if !probes(cli) || bin.is_empty() || !bin.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return None;
    }
    let exe = crate::clicaps::runnable(&crate::cli_update::locate_for_inspection(bin)?);
    let ext = exe.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
    let mut command = match ext.as_str() {
        "cmd" | "bat" => {
            let mut command = Command::new(std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into()));
            let line = format!("/d /s /c \"\"{}\" {}\"", exe.to_string_lossy(), args.join(" "));
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.raw_arg(line);
            }
            #[cfg(not(windows))]
            {
                command.arg(line);
            }
            command
        }
        "ps1" => {
            let mut command = Command::new("powershell");
            command.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]).arg(&exe).args(args);
            command
        }
        _ => {
            let mut command = Command::new(&exe);
            command.args(args).args(["--strict-mcp-config", "--mcp-config", "{\"mcpServers\":{}}"]);
            command
        }
    };
    crate::clicaps::hidden(&mut command);
    command.current_dir(project_dir(cwd).unwrap_or_else(home)).env("NO_COLOR", "1").env_remove("SPALE_AGENT_ID");
    let ask = format!("{}\n", json!({ "type": "control_request", "request_id": PROBE_REQUEST, "request": { "subtype": "initialize" } }));
    let output = crate::managed_process::run_provider_probe(command, Some(&ask), Duration::from_millis(PROBE_TIMEOUT_MS), PROBE_BYTES, cli).ok()?;
    reported(&String::from_utf8_lossy(&output.stdout))
}

pub fn merged(first: Vec<Value>, rest: Vec<Value>) -> Vec<Value> {
    let mut seen: HashSet<String> = first.iter().filter_map(|c| c["name"].as_str()).map(str::to_lowercase).collect();
    let mut out = first;
    for command in rest {
        if out.len() >= MAX_COMMANDS {
            break;
        }
        if command["name"].as_str().is_some_and(|name| seen.insert(name.to_lowercase())) {
            out.push(command);
        }
    }
    out
}

pub fn answer(cli: &str, cwd: &str, commands: Vec<Value>, pending: bool) -> Value {
    json!({ "cli": cli, "cwd": cwd, "commands": commands, "pending": pending })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Tree(PathBuf);
    impl Tree {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Tree {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn tree(files: &[(&str, &str)]) -> Tree {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!("spale-slashcmds-{}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        for (path, text) in files {
            let full = root.join(path);
            std::fs::create_dir_all(full.parent().unwrap()).unwrap();
            std::fs::write(full, text).unwrap();
        }
        Tree(root)
    }

    fn scan_in(cli: &str, home: &Tree, project: Option<&Tree>) -> Vec<String> {
        names(&scan_at(cli, home.path(), &home.path().join(".codex"), project.map(Tree::path)))
    }

    fn names(list: &[Value]) -> Vec<String> {
        list.iter().map(|c| format!("{}|{}|{}|{}", c["name"].as_str().unwrap(), c["source"].as_str().unwrap(), c["detail"].as_str().unwrap(), c["hint"].as_str().unwrap())).collect()
    }

    #[test]
    fn claude_lists_its_commands_and_skills_project_first() {
        let home = tree(&[
            (".claude/commands/ship.md", "---\ndescription: \"Ship from home\"\nargument-hint: [branch]\n---\nbody"),
            (".claude/commands/notes.md", "# Notes\n\nKeep the notes tidy.\n"),
            (".claude/skills/pdf-tools/SKILL.md", "---\nname: pdf\ndescription: >\n  Work with\n  PDF files\n---\n"),
            (".claude/skills/quiet/SKILL.md", "---\nname: quiet\nuser-invocable: false\n---\n"),
            (".claude/skills/no-file/readme.txt", "x"),
        ]);
        let project = tree(&[(".claude/commands/ship.md", "---\ndescription: Ship this project\n---\n"), (".claude/commands/.hidden.md", "x")]);
        assert_eq!(scan_in("claude", &home, Some(&project)), [
            "ship|project|Ship this project|",
            "notes|user|Keep the notes tidy.|",
            "pdf|skill|Work with PDF files|",
        ]);
        assert_eq!(scan_in("claude", &home, None), ["notes|user|Keep the notes tidy.|", "ship|user|Ship from home|[branch]", "pdf|skill|Work with PDF files|"]);
    }

    #[test]
    fn each_cli_names_nested_commands_its_own_way() {
        let home = tree(&[
            (".gemini/commands/git/commit.toml", "description = \"Write a commit\"\nprompt = \"\"\"x\"\"\""),
            (".gemini/commands/skip.md", "not a gemini command"),
            (".qwen/commands/git/commit.md", "---\ndescription: Commit it\n---\n"),
            (".qwen/commands/old.toml", "description = 'Old form'"),
            (".config/opencode/commands/team/review.md", "---\ndescription: Team review\n---\n"),
            (".factory/commands/Code Review.md", "Review the code."),
            (".cursor/commands/plan.md", "# Plan the work\n"),
            (".codex/prompts/draft.md", "---\ndescription: Draft a reply\nargument-hint: TOPIC\n---\n"),
        ]);
        let at = |cli: &str| scan_in(cli, &home, None);
        assert_eq!(at("gemini"), ["git:commit|user|Write a commit|"]);
        assert_eq!(at("qwen-coder"), ["git:commit|user|Commit it|", "old|user|Old form|"]);
        assert_eq!(at("opencode"), ["team/review|user|Team review|"]);
        assert_eq!(at("droid"), ["code-review|user|Review the code.|"]);
        assert_eq!(at("cursor"), ["plan|user|Plan the work|"]);
        assert_eq!(at("codex"), ["prompts:draft|user|Draft a reply|TOPIC"]);
        assert!(at("kimi").is_empty() && at("nothing").is_empty());
    }

    #[test]
    fn names_are_narrow_and_text_is_clipped() {
        assert!(name_ok("git:commit") && name_ok("team/review") && name_ok("план") && name_ok("a.b_c-d"));
        for bad in ["", "-x", ".x", "a b", "a\"b", "a;b", "a\nb", &"x".repeat(81)] {
            assert!(!name_ok(bad), "{bad:?}");
        }
        assert_eq!(one_line("a\n  b\tc", 10), "a b c");
        assert_eq!(one_line("abcdefghij", 5), "abcd…");
        assert_eq!(slugged("  Code  Review!! "), "code-review");
    }

    #[test]
    fn the_cli_answer_is_read_and_internal_commands_are_left_out() {
        let line = json!({ "type": "control_response", "response": { "subtype": "success", "request_id": PROBE_REQUEST, "response": { "commands": [
            { "name": "compact", "description": "Free up context", "argumentHint": "<instructions>" },
            { "name": "__remote-workflow", "description": "internal" },
            { "name": "compact", "description": "again" },
            { "name": "bad name", "description": "x" },
            { "name": "plug:run", "description": "" },
        ] } } });
        let out = format!("not json\n{}\n{line}\n", json!({ "type": "control_response", "response": { "request_id": "other" } }));
        assert_eq!(names(&reported(&out).unwrap()), ["compact|cli|Free up context|<instructions>", "plug:run|cli||"]);
        assert!(reported("{\"type\":\"system\"}\n").is_none());
    }

    #[test]
    fn merging_keeps_the_first_of_a_name() {
        let a = vec![json!({ "name": "Ship", "source": "cli" })];
        let b = vec![json!({ "name": "ship", "source": "user" }), json!({ "name": "notes", "source": "user" })];
        let all = merged(a, b);
        assert_eq!(all.iter().map(|c| c["name"].as_str().unwrap()).collect::<Vec<_>>(), ["Ship", "notes"]);
        assert_eq!(answer("claude", "C:\\x", all, true)["pending"], true);
    }

    #[test]
    fn a_cli_that_does_not_answer_keeps_its_last_list_and_is_not_asked_again_at_once() {
        let cwd = format!("C:\\spale-slashcmds-remember-{}", std::process::id());
        assert!(probed("claude", &cwd).is_none());
        remember("claude", &cwd, None);
        assert_eq!(probed("claude", &cwd), Some((vec![], true)));
        remember("claude", &cwd, Some(vec![json!({ "name": "ship" })]));
        remember("claude", &cwd.to_uppercase(), None);
        assert_eq!(probed("claude", &cwd), Some((vec![json!({ "name": "ship" })], true)));
        assert!(begin_probe("claude", &cwd) && !begin_probe("claude", &cwd));
        end_probe("claude", &cwd);
        assert!(begin_probe("claude", &cwd));
        end_probe("claude", &cwd);
    }

    #[test]
    #[ignore = "asks the Claude CLI installed on this computer"]
    fn the_installed_claude_cli_reports_its_commands() {
        let cwd = std::env::temp_dir().to_string_lossy().to_string();
        let list = probe("claude", "claude", &cwd).expect("the CLI answered");
        let names: Vec<&str> = list.iter().filter_map(|c| c["name"].as_str()).collect();
        assert!(names.len() > 20 && names.contains(&"compact") && names.iter().all(|name| !name.starts_with("__")), "{names:?}");
        assert_eq!(probed("claude", &cwd).map(|(list, fresh)| (list.len(), fresh)), Some((names.len(), true)));
    }

    #[test]
    fn a_missing_or_relative_folder_is_not_a_project() {
        assert!(project_dir("").is_none() && project_dir("relative/path").is_none());
        assert!(project_dir(&std::env::temp_dir().to_string_lossy()).is_some());
    }
}
