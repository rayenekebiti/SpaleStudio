use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

static CACHE: Mutex<Option<HashMap<String, (String, Value)>>> = Mutex::new(None);
static READING: Mutex<Option<std::collections::HashSet<String>>> = Mutex::new(None);

pub fn begin_reading(cli_id: &str) -> bool {
    let mut guard = READING.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .get_or_insert_with(std::collections::HashSet::new)
        .insert(cli_id.to_string())
}

pub fn end_reading(cli_id: &str) {
    if let Some(set) = READING.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        set.remove(cli_id);
    }
}

const HELP_TIMEOUT_MS: u64 = 15_000;
const LIST_TIMEOUT_MS: u64 = 60_000;
const SCAN_BUDGET: u64 = 400_000_000;
pub const FRESH_MS: u64 = 10 * 60 * 1000;
const SCAN_CHUNK: usize = 8 * 1024 * 1024;
const SCAN_OVERLAP: usize = 512;
const CODEX_EFFORT_KEY: &str = "model_reasoning_effort";


pub fn capabilities(cli_id: &str, bin: &str, force: bool) -> Value {
    capabilities_with(cli_id, bin, force, None)
}

pub fn capabilities_with(cli_id: &str, bin: &str, force: bool, on_partial: Option<&dyn Fn(Value)>) -> Value {
    let Ok(_installation)=crate::automation_cli_install::probe_guard(cli_id) else {
        return json!({"cli":cli_id,"installed":false,"pending":true,"reason":"CLI installation is active or requires recovery; capability probes were not run."});
    };
    let safe = !bin.is_empty() && bin.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !safe {
        return json!({ "cli": cli_id, "installed": false, "reason": "bad-bin" });
    }
    let Some(exe) = crate::cli_update::locate_for_inspection(bin) else {
        return json!({ "cli": cli_id, "installed": false, "checkedAt": crate::core::now_ms() });
    };
    let fp = fingerprint(cli_id, &exe);
    if !force {
        if let Some(map) = CACHE.lock().unwrap().as_ref() {
            if let Some((seen, v)) = map.get(cli_id) {
                if *seen == fp {
                    return v.clone();
                }
            }
        }
    }
    let v = read_capabilities(cli_id, bin, &exe, on_partial);
    let mut guard = CACHE.lock().unwrap();
    guard.get_or_insert_with(HashMap::new).insert(cli_id.to_string(), (fp, v.clone()));
    v
}

pub fn cached(cli_id: &str, bin: &str) -> Option<Value> {
    let exe = crate::cli_update::locate_for_inspection(bin)?;
    let fp = fingerprint(cli_id, &exe);
    let guard = CACHE.lock().unwrap();
    let (seen, v) = guard.as_ref()?.get(cli_id)?;
    if v.get("incomplete").and_then(|x| x.as_bool()).unwrap_or(false) {
        return None;
    }
    (*seen == fp).then(|| v.clone())
}

fn fingerprint(cli_id: &str, exe: &Path) -> String {
    fingerprint_of(exe, &catalogue_files(cli_id, exe))
}

fn fingerprint_of(exe: &Path, extra: &[PathBuf]) -> String {
    let stamp = |p: &Path| -> String {
        let meta = std::fs::metadata(p).ok();
        let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format!("{}|{len}|{mtime}", p.to_string_lossy())
    };
    let mut fp = stamp(exe);
    for p in extra {
        fp.push(';');
        fp.push_str(&stamp(p));
    }
    fp
}

fn exe_fingerprint(exe: &Path) -> String {
    fingerprint_of(exe, &[])
}

fn home_dir() -> PathBuf {
    PathBuf::from(std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default())
}

fn codex_home() -> PathBuf {
    std::env::var("CODEX_HOME").ok().filter(|s| !s.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| home_dir().join(".codex"))
}

fn catalogue_files(cli_id: &str, exe: &Path) -> Vec<PathBuf> {
    let home = home_dir();
    match cli_id {
        "codex" => vec![codex_home().join("models_cache.json"), codex_home().join("config.toml")],
        "opencode" => vec![home.join(".cache").join("opencode").join("models.json")],
        "cline" => {
            let mut v = vec![home.join(".cline").join("data").join("settings").join("providers.json")];
            if let Some(p) = cline_catalogue_path(exe) {
                v.push(p);
            }
            v
        }
        "kimi" => vec![home.join(".kimi-code").join("config.toml")],
        _ => Vec::new(),
    }
}

fn read_capabilities(cli_id: &str, bin: &str, exe: &Path, on_partial: Option<&dyn Fn(Value)>) -> Value {
    let started = Instant::now();
    let help = run(exe, &["--help"], HELP_TIMEOUT_MS, cli_id).map(|s| strip_ansi(&s)).unwrap_or_default();
    let version = run(exe, &["--version"], HELP_TIMEOUT_MS, cli_id)
        .map(|s| strip_ansi(&s).trim().to_string())
        .filter(|s| !s.is_empty());
    let opts = parse_options(&help);
    let permission_modes = permission_modes(&help);

    let model_opt = opts.iter().find(|o| o.long == "--model" || o.short.as_deref() == Some("-m"));
    let mut model = model_opt.map(|o| Flag {
        flag: if o.long.is_empty() { o.short.clone().unwrap_or_default() } else { o.long.clone() },
        separator: o.separator.clone(),
        choices: choices_in(&o.desc),
        suggestions: quoted_in(&o.desc),
        help: o.desc.clone(),
        source: "help".into(),
        config_key: None,
        via: "flag",
        per_model: None,
    });

    let mut variants: HashMap<String, Vec<String>> = HashMap::new();
    let mut incomplete = false;
    let mut chat: Option<ChatList> = None;
    if let Some(m) = model.as_mut() {
        if cli_id == "antigravity" {
            chat = antigravity_models(exe);
        } else if help_offers_subcommand(&help, "models") {
            let verbose = run(exe, &["models", "--verbose"], LIST_TIMEOUT_MS, cli_id).map(|s| strip_ansi(&s));
            let list = match verbose {
                Some(v) if v.lines().any(|l| looks_like_model_id(l.trim()) && !l.trim().is_empty()) => Some(v),
                _ => {
                    incomplete = true;
                    run(exe, &["models"], LIST_TIMEOUT_MS, cli_id).map(|s| strip_ansi(&s))
                }
            };
            if list.is_none() {
                incomplete = true;
            }
            if let Some(list) = list {
                let ids: Vec<String> = list
                    .lines()
                    .map(|l| l.trim())
                    .filter(|l| !l.is_empty() && looks_like_model_id(l))
                    .map(String::from)
                    .collect();
                if ids.len() >= 2 {
                    m.choices = ids;
                    m.source = "enumerated".into();
                    variants = variants_in(&list);
                }
            }
        }
        if chat.is_none() {
            chat = catalogue_models(cli_id, exe, &help);
        }
        if let Some(c) = chat.as_ref().filter(|c| !c.models.is_empty()) {
            m.choices = c.models.iter().map(|x| x.id.clone()).collect();
            m.source = "config".into();
        }
        if m.choices.is_empty() {
            let aliases = config_aliases(cli_id, &help);
            if !aliases.is_empty() {
                m.choices = aliases;
                m.source = "config".into();
            }
        }
        if let Some(cb) = on_partial {
            if !m.choices.is_empty() {
                cb(json!({
                    "cli": cli_id, "installed": true, "partial": true, "permissionModes": permission_modes,
                    "path": exe.to_string_lossy(), "version": version,
                    "checkedAt": crate::core::now_ms(), "readMs": started.elapsed().as_millis() as u64,
                    "model": Some(Flag { choices: m.choices.clone(), ..m.shallow() }).map(|f| f.to_json()),
                    "effort": Value::Null,
                }));
            }
        }
        if cli_id == "claude" {
            let scan = binary_scan(exe, bin);
            let effort_ids = effort_opt_choices(&opts);
            let list = claude_models(&scan.claude, &m.suggestions, &effort_ids, &scan.models);
            if !list.models.is_empty() {
                m.choices = list.models.iter().map(|x| x.id.clone()).collect();
                m.source = if list.source == "binary" { "binary".into() } else { "help".into() };
                chat = Some(list);
            }
        } else if m.choices.is_empty() && cli_id != "antigravity" {
            let found = binary_scan(exe, bin).models.clone();
            if !found.is_empty() {
                m.choices = found;
                m.source = "binary".into();
            }
        }
    }

    let effort_names = ["--effort", "--reasoning-effort", "--reasoning", "--thinking", "--thinking-level", "--effort-level", "--think"];
    let effort_opt = opts.iter().find(|o| effort_names.contains(&o.long.as_str()));
    let mut effort = effort_opt.map(|o| Flag {
        flag: o.long.clone(),
        separator: o.separator.clone(),
        choices: choices_in(&o.desc),
        suggestions: quoted_in(&o.desc),
        help: o.desc.clone(),
        source: "help".into(),
        config_key: None,
        via: "flag",
        per_model: None,
    });
    if effort.is_none() && !variants.is_empty() {
        let mut union: Vec<String> = Vec::new();
        for names in variants.values() {
            for n in names {
                if !union.contains(n) {
                    union.push(n.clone());
                }
            }
        }
        union.sort_by_key(|n| level_rank(n));
        effort = Some(Flag {
            flag: "variant".into(),
            separator: String::new(),
            choices: union,
            suggestions: Vec::new(),
            help: "Model variant — the reasoning effort this model takes, as `opencode models --verbose` lists it. Applied through OpenCode's config for this agent, not as a flag.".into(),
            source: "enumerated".into(),
            config_key: None,
            via: "env-config",
            per_model: Some(variants.clone()),
        });
    }
    if effort.is_none() {
        let config_opt = config_option(&opts);
        let per_model = chat.as_ref().map(|c| c.per_model_efforts()).filter(|p| !p.is_empty());
        if let (Some(c), Some(per_model)) = (config_opt, per_model) {
            let mut union: Vec<String> = Vec::new();
            for names in per_model.values() {
                for n in names {
                    if !union.contains(n) {
                        union.push(n.clone());
                    }
                }
            }
            union.sort_by_key(|n| level_rank(n));
            effort = Some(Flag {
                flag: if c.short.is_some() { c.short.clone().unwrap() } else { c.long.clone() },
                separator: " ".into(),
                choices: union,
                suggestions: Vec::new(),
                help: c.desc.clone(),
                source: "config".into(),
                config_key: Some(CODEX_EFFORT_KEY.into()),
                via: "flag",
                per_model: Some(per_model),
            });
        } else if let Some(c) = config_opt {
            if let Some((key, levels)) = effort_config_from_binary(exe, bin) {
                effort = Some(Flag {
                    flag: if c.short.is_some() { c.short.clone().unwrap() } else { c.long.clone() },
                    separator: " ".into(),
                    choices: levels,
                    suggestions: Vec::new(),
                    help: c.desc.clone(),
                    source: "binary".into(),
                    config_key: Some(key),
                    via: "flag",
                    per_model: None,
                });
            }
        }
    }

    json!({
        "cli": cli_id,
        "installed": true,
        "path": exe.to_string_lossy(),
        "version": version,
        "checkedAt": crate::core::now_ms(),
        "readMs": started.elapsed().as_millis() as u64,
        "incomplete": incomplete,
        "permissionModes": permission_modes,
        "teleport": cli_id=="claude" && opts.iter().any(|o|o.long=="--teleport"),
        "model": model.map(|f| f.to_json()),
        "effort": effort.map(|f| f.to_json()),
        "serviceTiers": if cli_id == "codex" { codex_service_tiers() } else { json!({}) },
        "chat": chat.map(|c| c.to_json()),
    })
}

fn effort_opt_choices(opts: &[HelpOption]) -> Vec<String> {
    let names = ["--effort", "--reasoning-effort", "--reasoning", "--thinking", "--thinking-level", "--effort-level", "--think"];
    opts.iter().find(|o| names.contains(&o.long.as_str())).map(|o| choices_in(&o.desc)).unwrap_or_default()
}

fn permission_modes(help: &str) -> Vec<String> {
    parse_options(help).into_iter().find(|o| o.long == "--permission-mode")
        .map(|o| { let quoted = quoted_in(&o.desc); if quoted.len() >= 2 { quoted } else { choices_in(&o.desc) } }).unwrap_or_default()
}

struct Flag {
    flag: String,
    separator: String,
    choices: Vec<String>,
    suggestions: Vec<String>,
    help: String,
    source: String,
    config_key: Option<String>,
    via: &'static str,
    per_model: Option<HashMap<String, Vec<String>>>,
}

impl Flag {
    fn shallow(&self) -> Flag {
        Flag {
            flag: self.flag.clone(),
            separator: self.separator.clone(),
            choices: Vec::new(),
            suggestions: self.suggestions.clone(),
            help: self.help.clone(),
            source: self.source.clone(),
            config_key: self.config_key.clone(),
            via: self.via,
            per_model: None,
        }
    }

    fn to_json(self) -> Value {
        json!({
            "flag": self.flag,
            "separator": self.separator,
            "choices": self.choices,
            "suggestions": self.suggestions,
            "help": self.help,
            "source": self.source,
            "configKey": self.config_key,
            "via": self.via,
            "perModel": self.per_model,
        })
    }
}

pub fn config_option(opts: &[HelpOption]) -> Option<&HelpOption> {
    opts.iter().find(|o| o.long == "--config" || (o.long.is_empty() && o.short.as_deref() == Some("-c")))
}

fn level_rank(name: &str) -> usize {
    const ORDER: [&str; 9] = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "auto"];
    ORDER.iter().position(|n| *n == name).unwrap_or(ORDER.len())
}

pub fn variants_in(list: &str) -> HashMap<String, Vec<String>> {
    let mut out = HashMap::new();
    let mut current: Option<String> = None;
    let mut block = String::new();
    let mut depth: i32 = 0;
    for raw in list.lines() {
        let line = raw.trim();
        if depth == 0 {
            if line.starts_with('{') {
                block.clear();
            } else {
                if !line.is_empty() && looks_like_model_id(line) {
                    current = Some(line.to_string());
                }
                continue;
            }
        }
        block.push_str(raw);
        block.push('\n');
        for c in line.chars() {
            match c {
                '{' => depth += 1,
                '}' => depth -= 1,
                _ => {}
            }
        }
        if depth <= 0 {
            depth = 0;
            if let (Some(id), Ok(v)) = (current.take(), serde_json::from_str::<Value>(&block)) {
                let mut names: Vec<String> = v
                    .get("variants")
                    .and_then(|x| x.as_object())
                    .map(|o| o.keys().cloned().collect())
                    .unwrap_or_default();
                names.sort_by_key(|n| (level_rank(n), n.clone()));
                out.insert(id, names);
            }
            block.clear();
        }
    }
    out
}


pub(crate) fn runnable(exe: &Path) -> PathBuf {
    let ext = exe.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if ext.is_empty() || ext == "ps1" {
        let cmd = exe.with_extension("cmd");
        if cmd.is_file() {
            return cmd;
        }
        let exe2 = exe.with_extension("exe");
        if exe2.is_file() {
            return exe2;
        }
    }
    exe.to_path_buf()
}

fn run(exe: &Path, args: &[&str], timeout_ms: u64, provider: &str) -> Option<String> {
    let exe = &runnable(exe);
    let ext = exe.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mut c = match ext.as_str() {
        "cmd" | "bat" => {
            let mut c = Command::new(std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into()));
            let mut line = format!("/d /s /c \"\"{}\"", exe.to_string_lossy());
            for a in args {
                line.push(' ');
                line.push_str(a);
            }
            line.push('"');
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                c.raw_arg(line);
            }
            #[cfg(not(windows))]
            {
                c.arg(line);
            }
            c
        }
        "ps1" => {
            let mut c = Command::new("powershell");
            c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
            c.arg(exe);
            c.args(args);
            c
        }
        _ => {
            let mut c = Command::new(exe);
            c.args(args);
            c
        }
    };
    hidden(&mut c);
    c.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1")
        .env("TERM", "dumb")
        .env("CI", "1");
    let out = crate::managed_process::run_provider_probe(c, None, Duration::from_millis(timeout_ms), 4 * 1024 * 1024, provider).ok()?;
    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    if !out.stderr.is_empty() { text.push('\n'); text.push_str(&String::from_utf8_lossy(&out.stderr)); }
    Some(text)
}

#[cfg(windows)]
pub(crate) fn hidden(c: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    c.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
pub(crate) fn hidden(_c: &mut Command) {}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(&n) = chars.peek() {
                    chars.next();
                    if n.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        if c != '\r' {
            out.push(c);
        }
    }
    out
}


#[derive(Debug, Clone, PartialEq)]
pub struct HelpOption {
    pub short: Option<String>,
    pub long: String,
    pub separator: String,
    pub desc: String,
}

pub fn parse_options(help: &str) -> Vec<HelpOption> {
    let mut out: Vec<HelpOption> = Vec::new();
    let mut current: Option<(usize, HelpOption)> = None;
    for raw in help.lines() {
        let line = raw.trim_end();
        let indent = line.len() - line.trim_start().len();
        let t = line.trim_start();
        let is_option = t.starts_with('-') && t.chars().nth(1).map(|c| c == '-' || c.is_ascii_alphabetic()).unwrap_or(false);
        if is_option {
            if let Some((_, o)) = current.take() {
                out.push(o);
            }
            let (head, desc) = match t.find("  ") {
                Some(i) => (&t[..i], t[i..].trim_start()),
                None => (t, ""),
            };
            let mut short = None;
            let mut long = String::new();
            let mut separator = " ".to_string();
            for piece in head.split(|c: char| c == ',' || c.is_whitespace()).filter(|p| !p.is_empty()) {
                if let Some(rest) = piece.strip_prefix("--") {
                    let (name, sep) = match rest.split_once('=') {
                        Some((n, _)) => (n, "="),
                        None => (rest, " "),
                    };
                    if long.is_empty() {
                        long = format!("--{}", name.trim_end_matches(|c: char| c == '[' || c == '<'));
                        separator = sep.to_string();
                    }
                } else if piece.starts_with('-') && piece.len() >= 2 && short.is_none() {
                    short = Some(piece.trim_end_matches(|c: char| c == '[' || c == '<').to_string());
                }
            }
            if long.is_empty() && short.is_none() {
                continue;
            }
            current = Some((indent, HelpOption { short, long, separator, desc: desc.to_string() }));
        } else if let Some((opt_indent, o)) = current.as_mut() {
            if !t.is_empty() && indent > *opt_indent {
                if !o.desc.is_empty() {
                    o.desc.push(' ');
                }
                o.desc.push_str(t);
            } else if t.is_empty() {
            } else {
                let (_, done) = current.take().unwrap();
                out.push(done);
            }
        }
    }
    if let Some((_, o)) = current.take() {
        out.push(o);
    }
    out
}

pub fn choices_in(desc: &str) -> Vec<String> {
    let mut best: Vec<String> = Vec::new();
    for (open, close) in [('(', ')'), ('[', ']'), ('{', '}')] {
        let mut rest = desc;
        while let Some(i) = rest.find(open) {
            let after = &rest[i + 1..];
            let Some(j) = after.find(close) else { break };
            let mut inner = &after[..j];
            if let Some(k) = inner.find(':') {
                inner = &inner[k + 1..];
            }
            if let Some(items) = enumeration(inner) {
                if items.len() > best.len() {
                    best = items;
                }
            }
            rest = &after[j + 1..];
        }
    }
    if best.is_empty() {
        for word in desc.split_whitespace() {
            if !word.contains('|') {
                continue;
            }
            let w = word.trim_matches(|c: char| c == '.' || c == ',' || c == ';' || c == ':' || c == ')' || c == '(');
            if let Some(items) = enumeration(w) {
                if items.len() > best.len() {
                    best = items;
                }
            }
        }
    }
    if best.is_empty() {
        let lower = desc.to_ascii_lowercase();
        if let Some(i) = lower.find("one of") {
            let tail = &desc[i + 6..];
            let end = tail.find(|c: char| c == '.' || c == ')' || c == ';').unwrap_or(tail.len());
            if let Some(items) = enumeration(tail[..end].trim_start_matches(':').trim()) {
                best = items;
            }
        }
    }
    best
}

fn enumeration(inner: &str) -> Option<Vec<String>> {
    let items: Vec<String> = inner
        .split(|c: char| c == ',' || c == '|' || c == '/')
        .map(|s| s.trim().trim_matches(|c: char| c == '"' || c == '\'' || c == '`').to_string())
        .collect();
    (items.len() >= 2 && items.iter().all(|s| is_plain_value(s))).then_some(items)
}

fn is_plain_value(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 24
        && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

pub fn quoted_in(desc: &str) -> Vec<String> {
    let mut out = Vec::new();
    for q in ['\'', '"', '`'] {
        let mut rest = desc;
        while let Some(i) = rest.find(q) {
            let after = &rest[i + 1..];
            let Some(j) = after.find(q) else { break };
            let inner = &after[..j];
            let is_id = !inner.is_empty()
                && inner.len() <= 64
                && inner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' || c == '/' || c == ':');
            if is_id {
                if !out.contains(&inner.to_string()) {
                    out.push(inner.to_string());
                }
                rest = &after[j + 1..];
            } else {
                rest = &after[j..];
            }
        }
    }
    out
}

fn help_offers_subcommand(help: &str, name: &str) -> bool {
    help.lines().any(|l| {
        let t = l.trim_start();
        if t.starts_with('-') {
            return false;
        }
        let mut words = t.split_whitespace();
        match (words.next(), words.next()) {
            (Some(w), _) if w == name => true,
            (Some(_), Some(w)) if w == name => true,
            _ => false,
        }
    })
}

fn looks_like_model_id(s: &str) -> bool {
    s.len() <= 96
        && !s.contains(' ')
        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' || c == '/' || c == ':')
        && s.chars().any(|c| c.is_ascii_alphanumeric())
}


fn config_aliases(cli_id: &str, help: &str) -> Vec<String> {
    if !help.contains("config.toml") {
        return Vec::new();
    }
    let home = PathBuf::from(std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default());
    let candidates = match cli_id {
        "kimi" => vec![home.join(".kimi-code").join("config.toml"), home.join(".kimi").join("config.toml")],
        _ => Vec::new(),
    };
    let mut out = Vec::new();
    for path in candidates {
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        for line in text.lines() {
            let t = line.trim();
            if let Some(rest) = t.strip_prefix("[models.") {
                let name = rest.trim_end_matches(']').trim_matches('"');
                if !name.is_empty() && !out.contains(&name.to_string()) {
                    out.push(name.to_string());
                }
            }
        }
        if !out.is_empty() {
            break;
        }
    }
    out
}


const MODEL_PREFIXES: [&str; 14] = [
    "claude-", "gpt-", "gemini-", "grok-", "qwen", "deepseek-", "kimi-", "llama-", "mistral-", "codestral", "sonnet-", "opus-", "haiku-", "glm-",
];

fn cli_files(exe: &Path, bin: &str) -> Vec<PathBuf> {
    let exe = &runnable(exe);
    let mut out = vec![exe.to_path_buf()];
    let ext = exe.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if ext == "cmd" || ext == "ps1" || ext == "bat" || ext.is_empty() {
        if let Ok(shim) = std::fs::read_to_string(exe) {
            let text = shim.replace('/', "\\");
            if let Some(i) = text.find("node_modules\\") {
                let tail = &text[i + "node_modules\\".len()..];
                let mut parts = tail.split('\\');
                let first = parts.next().unwrap_or("");
                let pkg = if first.starts_with('@') {
                    format!("{first}\\{}", parts.next().unwrap_or(""))
                } else {
                    first.to_string()
                };
                let root = exe.parent().map(|d| d.join("node_modules").join(&pkg)).unwrap_or_default();
                if root.is_dir() {
                    collect_big_files(&root, &mut out, 0);
                }
            }
        }
    }
    let _ = bin;
    let mut seen: Vec<(u64, u64)> = Vec::new();
    out.retain(|p| {
        let Ok(m) = std::fs::metadata(p) else { return false };
        let secs = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
        let sig = (m.len(), secs);
        if seen.contains(&sig) {
            return false;
        }
        seen.push(sig);
        true
    });
    out
}

fn collect_big_files(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 6 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            collect_big_files(&p, out, depth + 1);
        } else if let Ok(m) = p.metadata() {
            let name = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
            let big = m.len() >= 1_000_000;
            let code = name.ends_with(".js") || name.ends_with(".mjs") || name.ends_with(".cjs") || name.ends_with(".exe") || name.ends_with(".node") || !name.contains('.');
            if big && code && !out.contains(&p) {
                out.push(p);
            }
        }
    }
}

#[derive(Default, Clone, Debug)]
struct BinaryScan {
    models: Vec<String>,
    claude: ClaudeTables,
}

static SCANS: Mutex<Option<HashMap<String, Arc<BinaryScan>>>> = Mutex::new(None);

fn binary_scan(exe: &Path, bin: &str) -> Arc<BinaryScan> {
    let key = exe_fingerprint(exe);
    if let Some(map) = SCANS.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if let Some(s) = map.get(&key) {
            return Arc::clone(s);
        }
    }
    let mut counts: HashMap<String, u32> = HashMap::new();
    let mut tables = ClaudeTables::default();
    scan_files(exe, bin, &mut |chunk| {
        count_model_tokens(chunk, &mut counts);
        claude_tables_in(chunk, &mut tables);
    });
    let mut v: Vec<(String, u32)> = counts.into_iter().filter(|(_, n)| *n >= 2).collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let scan = Arc::new(BinaryScan { models: v.into_iter().map(|(s, _)| s).take(60).collect(), claude: tables });
    let mut guard = SCANS.lock().unwrap_or_else(|e| e.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if map.len() >= 16 {
        map.clear();
    }
    map.insert(key, Arc::clone(&scan));
    scan
}

fn scan_files(exe: &Path, bin: &str, f: &mut dyn FnMut(&[u8])) {
    let mut budget = SCAN_BUDGET;
    for file in cli_files(exe, bin) {
        if budget == 0 {
            break;
        }
        let Ok(mut fh) = std::fs::File::open(&file) else { continue };
        let mut buf = vec![0u8; SCAN_CHUNK + SCAN_OVERLAP];
        let mut carry = 0usize;
        loop {
            let want = SCAN_CHUNK.min(budget as usize);
            if want == 0 {
                break;
            }
            let n = match fh.read(&mut buf[carry..carry + want]) {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            budget -= n as u64;
            let end = carry + n;
            f(&buf[..end]);
            let keep = SCAN_OVERLAP.min(end);
            buf.copy_within(end - keep..end, 0);
            carry = keep;
        }
    }
}

fn count_model_tokens(bytes: &[u8], counts: &mut HashMap<String, u32>) {
    let is_tok = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'.' || b == b'_';
    let mut i = 0;
    while i < bytes.len() {
        if !is_tok(bytes[i]) {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && is_tok(bytes[i]) {
            i += 1;
        }
        let tok = &bytes[start..i];
        if tok.len() < 5 || tok.len() > 48 {
            continue;
        }
        let Ok(s) = std::str::from_utf8(tok) else { continue };
        let lower = s.to_ascii_lowercase();
        let Some(prefix) = MODEL_PREFIXES.iter().find(|p| lower.starts_with(*p)) else { continue };
        let rest = &lower[prefix.len()..];
        if !rest.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }
        if lower.ends_with(".md") || lower.ends_with(".js") || lower.ends_with(".mjs") || lower.ends_with(".json") || lower.ends_with(".ts") || lower.ends_with(".log") || lower.ends_with(".toml") || lower.ends_with(".exe") || lower.ends_with(".rs") || lower.ends_with(".html") || lower.ends_with(".css") || lower.ends_with(".png") || lower.ends_with(".txt") {
            continue;
        }
        if lower.ends_with('-') || lower.ends_with('.') || lower.ends_with('_') || lower.contains("..") || lower.contains("--") {
            continue;
        }
        *counts.entry(lower).or_insert(0) += 1;
    }
}

fn effort_config_from_binary(exe: &Path, bin: &str) -> Option<(String, Vec<String>)> {
    const WORDS: [&str; 9] = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "auto"];
    let mut found_key = false;
    let mut levels: Vec<String> = Vec::new();
    scan_files(exe, bin, &mut |chunk| {
        if !found_key && find(chunk, CODEX_EFFORT_KEY.as_bytes()).is_some() {
            found_key = true;
        }
        let mut from = 0;
        while let Some(off) = find(&chunk[from..], b"lowmediumhigh") {
            let i = from + off;
            let mut s = i;
            while s > 0 && chunk[s - 1].is_ascii_lowercase() {
                s -= 1;
            }
            let mut e = i;
            while e < chunk.len() && chunk[e].is_ascii_lowercase() {
                e += 1;
            }
            let run = std::str::from_utf8(&chunk[s..e]).unwrap_or("");
            let found = segment(run, &WORDS);
            if found.len() > levels.len() {
                levels = found;
            }
            from = e.max(i + 1);
        }
    });
    if found_key && !levels.is_empty() {
        Some((CODEX_EFFORT_KEY.to_string(), levels))
    } else {
        None
    }
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    let (Some(&first), true) = (needle.first(), needle.len() <= hay.len()) else { return None };
    let last = hay.len() - needle.len();
    let mut i = 0;
    while i <= last {
        let Some(off) = hay[i..=last].iter().position(|&b| b == first) else { return None };
        let at = i + off;
        if &hay[at..at + needle.len()] == needle {
            return Some(at);
        }
        i = at + 1;
    }
    None
}

fn rfind(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > hay.len() {
        return None;
    }
    hay.windows(needle.len()).rposition(|w| w == needle)
}

fn segment(run: &str, words: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    let mut sorted: Vec<&str> = words.to_vec();
    sorted.sort_by(|a, b| b.len().cmp(&a.len()));
    let mut stray = String::new();
    while i < run.len() {
        match sorted.iter().find(|w| run[i..].starts_with(*w)) {
            Some(w) => {
                if !stray.is_empty() {
                    out.clear();
                    stray.clear();
                }
                if !out.contains(&w.to_string()) {
                    out.push(w.to_string());
                }
                i += w.len();
            }
            None => {
                stray.push(run.as_bytes()[i] as char);
                i += 1;
            }
        }
    }
    out
}


#[cfg(test)]
mod tests {
    #[test]
    fn service_tiers_only_include_advertised_visible_fast_options() {
        let tiers = super::service_tiers_in(r#"{"models":[
            {"slug":"gpt-example","visibility":"list","service_tiers":[{"id":"priority","name":"Fast"},{"id":"standard"}]},
            {"slug":"hidden-example","visibility":"hide","service_tiers":[{"id":"fast"}]},
            {"slug":"plain-example","visibility":"list"}
        ]}"#);
        assert_eq!(tiers, serde_json::json!({"gpt-example":[{"id":"priority","name":"Fast"}]}));
        assert_eq!(super::service_tiers_in("invalid"), serde_json::json!({}));
    }

    #[test]
    fn antigravity_catalogue_reads_only_cli_table_and_never_assumes_a_default() {
        let list = super::antigravity_models_in("Fetching available models...\ngemini-test-high    Gemini Test (High)\ncustom/model    Local choice\n").unwrap();
        assert_eq!(list.models.len(), 2);
        assert_eq!(list.models[0].id, "gemini-test-high");
        assert_eq!(list.models[0].label, "Gemini Test (High)");
        assert!(list.models.iter().all(|m| !m.is_default));
        assert_eq!(list.models[0].efforts.len(), 3);
        assert!(super::antigravity_models_in("Error: Please sign in to view available models.").is_none());
    }

    use super::*;

    const CLAUDE_HELP: &str = "\
Options:
  -d, --debug [filter]                  Enable debug mode
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --environment <environment_id>        Create a new cloud session that runs on
                                        the given self-hosted environment
                                        (ccpool_...).
  --model <model>                       Model for the current session. Provide
                                        an alias for the latest model (e.g.
                                        'fable', 'opus', or 'sonnet') or a
                                        model's full name (e.g.
                                        'claude-fable-5').
  -h, --help                            Display help for command
";

    const CODEX_HELP: &str = "\
Options:
  -c, --config <key=value>
          Override a configuration value that would otherwise be loaded from `~/.codex/config.toml`.
          Examples: - `-c model=\"o3\"` - `-c 'sandbox_permissions=[\"disk-full-read-access\"]'`
  -m, --model <MODEL>
          Model the agent should use
  -h, --help
          Print help
";

    const OPENCODE_HELP: &str = "\
Commands:
  opencode [project]           start opencode tui                            [default]
  opencode models [provider]   list all available models
Options:
  -m, --model         model to use in the format of provider/model                          [string]
";

    #[test]
    fn claude_names_its_effort_levels_and_its_aliases() {
        let opts = parse_options(CLAUDE_HELP);
        let effort = opts.iter().find(|o| o.long == "--effort").expect("--effort");
        assert_eq!(choices_in(&effort.desc), vec!["low", "medium", "high", "xhigh", "max"]);
        let model = opts.iter().find(|o| o.long == "--model").expect("--model");
        assert_eq!(quoted_in(&model.desc), vec!["fable", "opus", "sonnet", "claude-fable-5"]);
        assert!(choices_in(&model.desc).is_empty(), "examples are not an enumeration");
    }

    #[test]
    fn codex_has_a_short_model_flag_and_a_config_option() {
        let opts = parse_options(CODEX_HELP);
        let model = opts.iter().find(|o| o.short.as_deref() == Some("-m")).expect("-m");
        assert_eq!(model.long, "--model");
        assert!(opts.iter().any(|o| o.short.as_deref() == Some("-c") && o.long == "--config"));
    }

    #[test]
    fn opencode_advertises_a_models_subcommand() {
        assert!(help_offers_subcommand(OPENCODE_HELP, "models"));
        assert!(!help_offers_subcommand(CLAUDE_HELP, "models"));
    }

    #[test]
    fn the_binary_scan_keeps_models_and_drops_the_rest() {
        let bytes = b"\0claude-opus-5\0claude-opus-5\0claude-desktop\0claude-sonnet-5\0claude-sonnet-5\0README.md\0gpt-5.3-codex\0gpt-5.3-codex\0claude-opus-5-1\0claude-opus-5-1\0";
        let mut counts = HashMap::new();
        count_model_tokens(bytes, &mut counts);
        assert_eq!(counts.get("claude-opus-5"), Some(&2));
        assert_eq!(counts.get("claude-opus-5-1"), Some(&2), "a model this program has never heard of is found");
        assert!(counts.get("claude-desktop").is_none(), "no digit after the prefix: not a model");
    }

    #[test]
    fn codex_effort_run_is_split_into_its_levels() {
        let words = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "auto"];
        assert_eq!(segment("noneminimallowmediumhighxhighmaxultra", &words), vec!["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
    }

    #[test]
    fn ansi_is_stripped() {
        assert_eq!(strip_ansi("\u{1b}[1m--model\u{1b}[0m <m>\r\n"), "--model <m>\n");
    }

    #[test]
    fn a_pipe_separated_run_under_the_option_is_its_choices() {
        let help = "\
Options:
  --thinking <level>            Set reasoning effort:
                                none|low|medium|high|xhigh. Bare --thinking uses
                                the model default.
  -m, --model <model-id>        Model to use for the session
";
        let opts = parse_options(help);
        let t = opts.iter().find(|o| o.long == "--thinking").expect("thinking parsed");
        assert_eq!(choices_in(&t.desc), vec!["none", "low", "medium", "high", "xhigh"]);
    }

    #[test]
    fn continue_short_c_is_not_the_config_option() {
        let opts = parse_options("Options:
  -m, --model         model to use in the format of provider/model  [string]
  -c, --continue      continue the last session                     [boolean]
");
        assert!(opts.iter().any(|o| o.long == "--continue" && o.short.as_deref() == Some("-c")));
        assert!(config_option(&opts).is_none(), "OpenCode has no config option");
        let codex = parse_options("Options:\n  -c, --config <key=value>   Override a config value\n");
        assert_eq!(config_option(&codex).map(|o| o.long.as_str()), Some("--config"));
    }

    #[test]
    fn variants_come_per_model_from_the_verbose_listing() {
        let list = "opencode/big-pickle\n{\n  \"id\": \"big-pickle\",\n  \"variants\": {}\n}\nkimi-for-coding/k3\n{\n  \"id\": \"k3\",\n  \"cost\": { \"input\": 0 },\n  \"variants\": {\n    \"high\": { \"reasoningEffort\": \"high\" },\n    \"low\": { \"reasoningEffort\": \"low\" },\n    \"max\": { \"reasoningEffort\": \"max\" }\n  }\n}\n";
        let v = variants_in(list);
        assert_eq!(v.get("opencode/big-pickle").map(|x| x.len()), Some(0));
        assert_eq!(v.get("kimi-for-coding/k3").cloned(), Some(vec!["low".to_string(), "high".to_string(), "max".to_string()]));
    }
}

#[cfg(test)]
mod permission_mode_tests {
    #[test]
    fn current_and_legacy_permission_modes_come_from_help() {
        let current = "  --permission-mode <mode>              Permission mode to use for the session\n                                        (choices: \"acceptEdits\", \"auto\",\n                                        \"bypassPermissions\", \"manual\",\n                                        \"dontAsk\", \"plan\")\n  --print                              Print answer\n";
        assert!(super::permission_modes(current).contains(&"manual".to_string()));
        assert!(!super::permission_modes(current).contains(&"default".to_string()));
        assert!(super::permission_modes(&current.replace("manual","default")).contains(&"default".to_string()));
    }
}


#[derive(Clone, Debug, PartialEq)]
struct ChatEffort {
    id: String,
    label: String,
    detail: Option<String>,
    is_default: bool,
}

impl ChatEffort {
    fn named(id: &str, detail: Option<&str>, is_default: bool) -> ChatEffort {
        let (label, table) = effort_label(id);
        let detail = detail.map(|d| clip(d, 120)).filter(|d| !d.is_empty()).or_else(|| table.map(String::from));
        ChatEffort { id: id.to_string(), label, detail, is_default }
    }

    fn to_json(&self) -> Value {
        let mut v = json!({ "id": self.id, "label": self.label });
        if let Some(d) = &self.detail {
            v["detail"] = json!(d);
        }
        if self.is_default {
            v["isDefault"] = json!(true);
        }
        v
    }
}

#[derive(Clone, Debug, PartialEq)]
struct ChatModel {
    id: String,
    label: String,
    detail: Option<String>,
    is_default: bool,
    efforts: Vec<ChatEffort>,
}

impl ChatModel {
    fn to_json(&self) -> Value {
        let mut v = json!({ "id": self.id, "label": self.label, "efforts": self.efforts.iter().map(|e| e.to_json()).collect::<Vec<_>>() });
        if let Some(d) = &self.detail {
            v["detail"] = json!(d);
        }
        if self.is_default {
            v["isDefault"] = json!(true);
        }
        v
    }
}

#[derive(Clone, Debug, PartialEq)]
struct ChatList {
    source: &'static str,
    models: Vec<ChatModel>,
}

impl ChatList {
    fn push(&mut self, m: ChatModel) {
        if !self.models.iter().any(|x| x.id == m.id) {
            self.models.push(m);
        }
    }

    fn per_model_efforts(&self) -> HashMap<String, Vec<String>> {
        self.models
            .iter()
            .filter(|m| !m.efforts.is_empty())
            .map(|m| (m.id.clone(), m.efforts.iter().map(|e| e.id.clone()).collect()))
            .collect()
    }

    fn to_json(&self) -> Value {
        json!({ "modelsSource": self.source, "models": self.models.iter().map(|m| m.to_json()).collect::<Vec<_>>() })
    }
}

fn effort_label(id: &str) -> (String, Option<&'static str>) {
    match id {
        "none" => ("None".into(), Some("No extended thinking")),
        "low" => ("Low".into(), Some("Answers fast, thinks little")),
        "medium" => ("Medium".into(), Some("Balanced thinking")),
        "high" => ("High".into(), Some("Thinks before it answers")),
        "xhigh" => ("Extra High".into(), Some("Longest deliberation")),
        "max" => ("Max".into(), Some("Maximum reasoning depth")),
        "ultra" => ("Ultra".into(), Some("Maximum reasoning with delegation")),
        other => (title_case(other), None),
    }
}

fn title_case(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

fn clip(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn toml_string(text: &str, key: &str) -> Option<String> {
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            break;
        }
        let Some((k, v)) = t.split_once('=') else { continue };
        if k.trim() != key {
            continue;
        }
        let v = v.split('#').next().unwrap_or("").trim().trim_matches('"').trim_matches('\'').trim();
        return (!v.is_empty()).then(|| v.to_string());
    }
    None
}

fn catalogue_models(cli_id: &str, exe: &Path, help: &str) -> Option<ChatList> {
    match cli_id {
        "codex" => codex_models_at(&codex_home()),
        "cline" => cline_models(exe, help),
        "kimi" => kimi_models(exe),
        _ => None,
    }
}

fn antigravity_models(exe: &Path) -> Option<ChatList> {
    let mut command = Command::new(exe);
    command.arg("models").env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .env("NO_COLOR", "1").stdin(Stdio::null());
    hidden(&mut command);
    let output = crate::managed_process::run(command, None, None, Duration::from_secs(30), 1024 * 1024).ok()?;
    if output.code != Some(0) { return None; }
    antigravity_models_in(&strip_ansi(&String::from_utf8_lossy(&output.stdout)))
}

fn antigravity_models_in(text: &str) -> Option<ChatList> {
    let mut list = ChatList { source: "catalogue", models: Vec::new() };
    for line in text.lines().take(512) {
        let line = line.trim();
        let Some(split) = line.find(char::is_whitespace) else { continue; };
        let (id, label) = line.split_at(split);
        let label = label.trim();
        if !looks_like_model_id(id) || !(id.contains('-') || id.contains('/')) || label.is_empty() { continue; }
        list.push(ChatModel { id: id.into(), label: clip(label, 160), detail: None, is_default: false,
            efforts: ["low", "medium", "high"].iter().map(|id| ChatEffort::named(id, None, false)).collect() });
    }
    (!list.models.is_empty()).then_some(list)
}


fn codex_models_at(home: &Path) -> Option<ChatList> {
    let text = std::fs::read_to_string(home.join("models_cache.json")).ok()?;
    let default = std::fs::read_to_string(home.join("config.toml")).ok().and_then(|t| toml_string(&t, "model"));
    codex_models_in(&text, default.as_deref())
}

fn codex_service_tiers() -> Value {
    std::fs::read_to_string(codex_home().join("models_cache.json")).ok()
        .map(|text| service_tiers_in(&text)).unwrap_or_else(|| json!({}))
}
fn service_tiers_in(text: &str) -> Value {
    let mut out = serde_json::Map::new();
    let Ok(value) = serde_json::from_str::<Value>(text) else { return json!({}); };
    for model in value["models"].as_array().into_iter().flatten() {
        let Some(id) = model["slug"].as_str().filter(|s| is_plain_value(s)) else { continue; };
        if model["visibility"] != "list" { continue; }
        let tiers: Vec<Value> = model["service_tiers"].as_array().into_iter().flatten().filter_map(|tier| {
            let id = tier["id"].as_str().filter(|s| matches!(*s,"fast"|"priority"))?;
            Some(json!({"id":id,"name":tier["name"].as_str().unwrap_or(id)}))
        }).collect();
        if !tiers.is_empty() { out.insert(id.to_string(),json!(tiers)); }
    }
    Value::Object(out)
}

fn codex_models_in(text: &str, default_model: Option<&str>) -> Option<ChatList> {
    let v: Value = serde_json::from_str(text).ok()?;
    let arr = v.get("models")?.as_array()?;
    let mut rows: Vec<(i64, ChatModel)> = Vec::new();
    for m in arr {
        if m.get("visibility").and_then(|x| x.as_str()) != Some("list") {
            continue;
        }
        let Some(slug) = m.get("slug").and_then(|x| x.as_str()).filter(|s| looks_like_model_id(s)) else { continue };
        let label = m.get("display_name").and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).unwrap_or(slug).to_string();
        let detail = m.get("description").and_then(|x| x.as_str()).map(|s| clip(s, 160)).filter(|s| !s.is_empty());
        let default_effort = m.get("default_reasoning_level").and_then(|x| x.as_str());
        let efforts: Vec<ChatEffort> = m
            .get("supported_reasoning_levels")
            .and_then(|x| x.as_array())
            .map(|levels| {
                levels
                    .iter()
                    .filter_map(|l| {
                        let id = l.get("effort")?.as_str()?;
                        if !is_plain_value(id) {
                            return None;
                        }
                        Some(ChatEffort::named(id, l.get("description").and_then(|d| d.as_str()), Some(id) == default_effort))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let priority = m.get("priority").and_then(|x| x.as_i64()).unwrap_or(i64::MAX);
        rows.push((priority, ChatModel { id: slug.to_string(), label, detail, is_default: default_model == Some(slug), efforts }));
    }
    rows.sort_by_key(|(p, _)| *p);
    let models: Vec<ChatModel> = rows.into_iter().map(|(_, m)| m).collect();
    (!models.is_empty()).then_some(ChatList { source: "catalogue", models })
}


#[derive(Default, Debug, PartialEq)]
struct ClineSettings {
    provider: Option<String>,
    model: Option<String>,
    effort: Option<String>,
}

fn cline_settings_in(text: &str) -> ClineSettings {
    let v: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let provider = v.get("lastUsedProvider").and_then(|x| x.as_str()).filter(|s| is_plain_value(s)).map(String::from);
    let settings = provider.as_deref().and_then(|p| v.get("providers")?.get(p)?.get("settings"));
    let model = settings.and_then(|s| s.get("model")).and_then(|x| x.as_str()).filter(|s| looks_like_model_id(s)).map(String::from);
    let effort = settings
        .and_then(|s| s.get("reasoning"))
        .and_then(|r| r.get("effort"))
        .and_then(|x| x.as_str())
        .filter(|s| is_plain_value(s))
        .map(String::from);
    ClineSettings { provider, model, effort }
}

fn cline_catalogue_path(exe: &Path) -> Option<PathBuf> {
    let under_package = exe
        .ancestors()
        .find(|a| a.file_name().map(|n| n == "cline").unwrap_or(false) && a.parent().and_then(|p| p.file_name()).map(|n| n == "node_modules").unwrap_or(false))
        .map(Path::to_path_buf);
    let root = under_package.or_else(|| exe.parent().map(|d| d.join("node_modules").join("cline")))?;
    let p = root.join("node_modules").join("@cline").join("llms").join("dist").join("providers.js");
    p.is_file().then_some(p)
}

fn cline_models(exe: &Path, help: &str) -> Option<ChatList> {
    let settings = std::fs::read_to_string(home_dir().join(".cline").join("data").join("settings").join("providers.json"))
        .map(|t| cline_settings_in(&t))
        .unwrap_or_default();
    let provider = settings.provider.clone().unwrap_or_else(|| "cline".into());
    let thinking = parse_options(help).into_iter().find(|o| o.long == "--thinking").map(|o| choices_in(&o.desc)).unwrap_or_default();
    let catalogue = cline_catalogue_path(exe)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|t| cline_block_models(&provider, &t))
        .unwrap_or_default();
    let parsed = !catalogue.is_empty();
    let mut list = ChatList { source: if parsed { "catalogue" } else { "help" }, models: Vec::new() };
    let selected = |id: &str| settings.model.as_deref() == Some(id);
    for (id, name, values) in catalogue {
        let default_effort = if selected(&id) { settings.effort.as_deref() } else { None };
        let efforts = cline_efforts(&values, &thinking, default_effort);
        let is_default = selected(&id);
        list.push(ChatModel { id, label: name, detail: None, is_default, efforts });
    }
    if let Some(sel) = settings.model.clone() {
        if !list.models.iter().any(|m| m.id == sel) {
            let efforts = cline_efforts(&[], &thinking, settings.effort.as_deref());
            list.models.insert(0, ChatModel { id: sel.clone(), label: sel, detail: Some("Set in Cline".into()), is_default: true, efforts });
        }
    }
    (!list.models.is_empty()).then_some(list)
}

fn cline_efforts(values: &[String], thinking: &[String], default: Option<&str>) -> Vec<ChatEffort> {
    let ids: Vec<&str> = if thinking.is_empty() {
        values.iter().map(String::as_str).collect()
    } else if values.is_empty() {
        Vec::new()
    } else {
        let both: Vec<&str> = thinking.iter().filter(|t| values.contains(t)).map(String::as_str).collect();
        if both.is_empty() {
            thinking.iter().map(String::as_str).collect()
        } else {
            both
        }
    };
    ids.into_iter().map(|id| ChatEffort::named(id, None, Some(id) == default)).collect()
}

fn cline_block_models(provider: &str, text: &str) -> Vec<(String, String, Vec<String>)> {
    let bytes = text.as_bytes();
    let needles = [
        format!(",{provider}:{{\""),
        format!("{{{provider}:{{\""),
        format!(",\"{provider}\":{{\""),
        format!("{{\"{provider}\":{{\""),
    ];
    let Some(open) = needles.iter().find_map(|n| find(bytes, n.as_bytes()).map(|i| i + n.len() - 2)) else { return Vec::new() };
    let Some(close) = js_block_end(bytes, open) else { return Vec::new() };
    let block = &text[open..=close];
    let bb = block.as_bytes();
    let mut out = Vec::new();
    let mut i = 1;
    while i < bb.len() {
        let Some(q) = bb[i..].iter().position(|&b| b == b'"') else { break };
        let ks = i + q + 1;
        let Some(qe) = bb[ks..].iter().position(|&b| b == b'"') else { break };
        let key = &block[ks..ks + qe];
        let after = ks + qe + 1;
        if bb.get(after) != Some(&b':') || bb.get(after + 1) != Some(&b'{') {
            i = after;
            continue;
        }
        let Some(end) = js_block_end(bb, after + 1) else { break };
        let entry = &block[after + 1..=end];
        if looks_like_model_id(key) && (entry.contains("id:\"") || entry.contains("name:\"")) {
            let name = js_string_field(entry, "name").filter(|n| !n.is_empty()).unwrap_or_else(|| key.to_string());
            out.push((key.to_string(), name, js_effort_values(entry)));
        }
        i = end + 1;
    }
    out
}

fn js_block_end(bytes: &[u8], open: usize) -> Option<usize> {
    if bytes.get(open) != Some(&b'{') {
        return None;
    }
    let mut depth = 0i32;
    let mut in_str = false;
    let mut esc = false;
    for (i, &b) in bytes.iter().enumerate().skip(open) {
        if in_str {
            if esc {
                esc = false;
            } else if b == b'\\' {
                esc = true;
            } else if b == b'"' {
                in_str = false;
            }
            continue;
        }
        match b {
            b'"' => in_str = true,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

fn js_string_field(entry: &str, key: &str) -> Option<String> {
    let bytes = entry.as_bytes();
    for lead in ['{', ','] {
        let needle = format!("{lead}{key}:\"");
        if let Some(i) = find(bytes, needle.as_bytes()) {
            let start = i + needle.len();
            let mut end = start;
            let mut esc = false;
            while end < bytes.len() {
                let b = bytes[end];
                if esc {
                    esc = false;
                } else if b == b'\\' {
                    esc = true;
                } else if b == b'"' {
                    break;
                }
                end += 1;
            }
            return Some(entry[start..end].to_string());
        }
    }
    None
}

fn js_effort_values(entry: &str) -> Vec<String> {
    let needle = "type:\"effort\",values:[";
    let Some(i) = entry.find(needle) else { return Vec::new() };
    let rest = &entry[i + needle.len()..];
    let Some(j) = rest.find(']') else { return Vec::new() };
    rest[..j]
        .split(',')
        .map(|s| s.trim().trim_matches('"').to_string())
        .filter(|s| is_plain_value(s))
        .collect()
}


fn kimi_models(exe: &Path) -> Option<ChatList> {
    let config = std::fs::read_to_string(home_dir().join(".kimi-code").join("config.toml")).ok();
    let default_model = config.as_deref().and_then(|t| toml_string(t, "default_model"));
    if let Some(out) = run(exe, &["provider", "list", "--json"], LIST_TIMEOUT_MS, "cline") {
        if let Some(list) = kimi_models_in(&out, default_model.as_deref()) {
            return Some(list);
        }
    }
    config.as_deref().and_then(|t| kimi_config_models(t, default_model.as_deref()))
}

fn kimi_models_in(out: &str, default_model: Option<&str>) -> Option<ChatList> {
    let (a, b) = (out.find('{')?, out.rfind('}')?);
    if b < a {
        return None;
    }
    let v: Value = serde_json::from_str(&out[a..=b]).ok()?;
    let models = v.get("models")?.as_object()?;
    let mut list = ChatList { source: "catalogue", models: Vec::new() };
    for (alias, m) in models {
        if !looks_like_model_id(alias) {
            continue;
        }
        let label = m.get("displayName").and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).unwrap_or(alias).to_string();
        let detail = m.get("maxContextSize").and_then(|x| x.as_i64()).filter(|n| *n > 0).map(context_label);
        let default_effort = m.get("defaultEffort").and_then(|x| x.as_str());
        let efforts: Vec<ChatEffort> = m
            .get("supportEfforts")
            .and_then(|x| x.as_array())
            .map(|a| a.iter().filter_map(|e| e.as_str()).filter(|e| is_plain_value(e)).map(|e| ChatEffort::named(e, None, Some(e) == default_effort)).collect())
            .unwrap_or_default();
        list.push(ChatModel { id: alias.clone(), label, detail, is_default: default_model == Some(alias.as_str()), efforts });
    }
    kimi_default_first(&mut list);
    (!list.models.is_empty()).then_some(list)
}

fn kimi_config_models(text: &str, default_model: Option<&str>) -> Option<ChatList> {
    let mut list = ChatList { source: "catalogue", models: Vec::new() };
    let mut current: Option<ChatModel> = None;
    let mut efforts: Vec<String> = Vec::new();
    let mut default_effort: Option<String> = None;
    let flush = |current: &mut Option<ChatModel>, efforts: &mut Vec<String>, default_effort: &mut Option<String>, list: &mut ChatList| {
        if let Some(mut m) = current.take() {
            m.efforts = efforts.drain(..).map(|e| ChatEffort::named(&e, None, Some(e.as_str()) == default_effort.as_deref())).collect();
            list.push(m);
        }
        *default_effort = None;
    };
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            flush(&mut current, &mut efforts, &mut default_effort, &mut list);
            if let Some(rest) = t.strip_prefix("[models.") {
                let alias = rest.trim_end_matches(']').trim_matches('"');
                if looks_like_model_id(alias) {
                    current = Some(ChatModel { id: alias.to_string(), label: alias.to_string(), detail: None, is_default: default_model == Some(alias), efforts: Vec::new() });
                }
            }
            continue;
        }
        let Some(m) = current.as_mut() else { continue };
        let Some((k, v)) = t.split_once('=') else { continue };
        let v = v.split('#').next().unwrap_or("").trim();
        match k.trim() {
            "display_name" => {
                let name = v.trim_matches('"');
                if !name.is_empty() {
                    m.label = name.to_string();
                }
            }
            "max_context_size" => m.detail = v.parse::<i64>().ok().filter(|n| *n > 0).map(context_label),
            "support_efforts" => {
                efforts = v.trim_matches(|c| c == '[' || c == ']').split(',').map(|s| s.trim().trim_matches('"').to_string()).filter(|s| is_plain_value(s)).collect();
            }
            "default_effort" => default_effort = Some(v.trim_matches('"').to_string()),
            _ => {}
        }
    }
    flush(&mut current, &mut efforts, &mut default_effort, &mut list);
    kimi_default_first(&mut list);
    (!list.models.is_empty()).then_some(list)
}

fn kimi_default_first(list: &mut ChatList) {
    if let Some(i) = list.models.iter().position(|m| m.is_default) {
        let m = list.models.remove(i);
        list.models.insert(0, m);
    }
}

fn context_label(n: i64) -> String {
    if n >= 1024 && n % 1024 == 0 {
        let k = n / 1024;
        if k >= 1024 && k % 1024 == 0 {
            return format!("{}M context", k / 1024);
        }
        return format!("{k}k context");
    }
    format!("{n} context")
}


#[derive(Default, Clone, Debug, PartialEq)]
struct ClaudeTables {
    latest_per_family: Vec<(String, String)>,
    display_names: HashMap<String, String>,
    has_opusplan: bool,
}

fn claude_tables_in(chunk: &[u8], t: &mut ClaudeTables) {
    const LATEST: &[u8] = b"latest_per_family:{";
    let mut from = 0;
    while let Some(off) = find(&chunk[from..], LATEST) {
        let start = from + off + LATEST.len();
        let Some(close) = chunk[start..].iter().position(|&b| b == b'}') else { break };
        if let Ok(s) = std::str::from_utf8(&chunk[start..start + close]) {
            let mut pairs = Vec::new();
            for part in s.split(',') {
                let Some((k, v)) = part.split_once(':') else { continue };
                let (k, v) = (k.trim().trim_matches('"'), v.trim().trim_matches('"'));
                if !k.is_empty() && k.chars().all(|c| c.is_ascii_lowercase()) && v.starts_with("claude-") && looks_like_model_id(v) {
                    pairs.push((k.to_string(), v.to_string()));
                }
            }
            if pairs.len() > t.latest_per_family.len() {
                t.latest_per_family = pairs;
            }
        }
        from = start + close;
    }
    const DISPLAY: &[u8] = b",display_name:\"";
    let mut from = 0;
    while let Some(off) = find(&chunk[from..], DISPLAY) {
        let at = from + off;
        let name_start = at + DISPLAY.len();
        let Some(name_len) = chunk[name_start..].iter().position(|&b| b == b'"') else { break };
        let back = &chunk[at.saturating_sub(160)..at];
        if let Some(id_off) = rfind(back, b"id:\"claude-") {
            let id_start = id_off + 4;
            if let Some(id_len) = back[id_start..].iter().position(|&b| b == b'"') {
                let id = std::str::from_utf8(&back[id_start..id_start + id_len]).unwrap_or("");
                let name = std::str::from_utf8(&chunk[name_start..name_start + name_len]).unwrap_or("");
                if looks_like_model_id(id) && !name.is_empty() && name.len() <= 48 {
                    t.display_names.entry(id.to_string()).or_insert_with(|| name.to_string());
                }
            }
        }
        from = name_start + name_len;
    }
    if !t.has_opusplan && find(chunk, b"\"opusplan\"").is_some() {
        t.has_opusplan = true;
    }
}

fn is_short_alias(s: &str) -> bool {
    (2..=12).contains(&s.len()) && s.chars().all(|c| c.is_ascii_lowercase())
}

fn strict_claude_id(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("claude-") else { return false };
    let mut parts = rest.split('-');
    let family = parts.next().unwrap_or("");
    if family.is_empty() || !family.chars().all(|c| c.is_ascii_lowercase()) {
        return false;
    }
    let num = |p: Option<&str>| p.map(|x| (1..=2).contains(&x.len()) && x.chars().all(|c| c.is_ascii_digit())).unwrap_or(false);
    if !num(parts.next()) {
        return false;
    }
    match parts.next() {
        None => true,
        Some(minor) => num(Some(minor)) && parts.next().is_none(),
    }
}

fn claude_models(t: &ClaudeTables, help_aliases: &[String], efforts: &[String], scan: &[String]) -> ChatList {
    let efforts: Vec<ChatEffort> = efforts.iter().map(|e| ChatEffort::named(e, None, false)).collect();
    let row = |id: &str, label: String, detail: Option<&str>| ChatModel { id: id.to_string(), label, detail: detail.map(String::from), is_default: false, efforts: efforts.clone() };
    let mut list = ChatList { source: "help", models: Vec::new() };
    if !t.latest_per_family.is_empty() {
        list.push(row("default", "Default".into(), Some("Claude Code's own default model")));
        for (family, id) in &t.latest_per_family {
            let name = t.display_names.get(id).cloned().unwrap_or_else(|| title_case(family));
            list.push(row(family, name, Some(id.as_str())));
        }
        for a in help_aliases.iter().filter(|a| is_short_alias(a)) {
            list.push(row(a, title_case(a), None));
        }
        if t.has_opusplan {
            list.push(row("opusplan", "Opus Plan".into(), Some("Plan mode runs on Opus")));
        }
        for (_, id) in &t.latest_per_family {
            let name = t.display_names.get(id).cloned().unwrap_or_else(|| id.clone());
            list.push(row(id, name, Some("Pinned to this version")));
        }
        return list;
    }
    for a in help_aliases.iter().filter(|a| is_short_alias(a)) {
        list.push(row(a, title_case(a), None));
    }
    let mut from_scan = false;
    for id in scan.iter().filter(|id| strict_claude_id(id)) {
        from_scan = true;
        list.push(row(id, id.clone(), None));
    }
    for a in help_aliases.iter().filter(|a| strict_claude_id(a)) {
        list.push(row(a, a.clone(), None));
    }
    if from_scan {
        list.source = "binary";
    }
    list
}


pub fn chat_capabilities(cli_id: &str, bin: &str) -> Value {
    chat_shape(cli_id, &capabilities(cli_id, bin, false))
}

pub fn chat_capabilities_cached(cli_id: &str, bin: &str) -> Option<Value> {
    cached(cli_id, bin).map(|v| chat_shape(cli_id, &v))
}

pub fn chat_shape(cli_id: &str, caps: &Value) -> Value {
    let inner = chat_models_from(caps);
    let installed = inner["installed"].as_bool().unwrap_or(false);
    let label = crate::chat_providers::lookup(cli_id).map(|e| e.label.to_string()).unwrap_or_else(|| title_case(cli_id));
    let mut v = json!({
        "provider": cli_id,
        "label": label,
        "installed": installed,
        "modelsSource": inner["modelsSource"],
        "models": inner["models"],
        "modes": [],
        "supportsPlan": false,
        "supportsResume": false,
        "checkedAt": inner["checkedAt"],
    });
    if !installed {
        v["reason"] = json!("not installed");
    }
    v
}

pub fn chat_models_from(caps: &Value) -> Value {
    let installed = caps["installed"].as_bool().unwrap_or(false);
    let checked = caps["checkedAt"].as_i64().unwrap_or(0);
    if let Some(models) = caps["chat"]["models"].as_array().filter(|a| !a.is_empty()) {
        return json!({
            "installed": installed,
            "checkedAt": checked,
            "modelsSource": caps["chat"]["modelsSource"].as_str().unwrap_or("catalogue"),
            "models": models,
        });
    }
    let strings = |v: &Value| -> Vec<String> {
        v.as_array()
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default()
    };
    let effort = &caps["effort"];
    let effort_all = strings(&effort["choices"]);
    let per_model = effort["perModel"].as_object();
    let efforts_for = |model: &str| -> Vec<Value> {
        let list = match per_model.and_then(|m| m.get(model)) {
            Some(v) => strings(v),
            None if per_model.is_some() && effort["via"] == "env-config" => Vec::new(),
            None => effort_all.clone(),
        };
        list.iter().map(|e| ChatEffort::named(e, None, false).to_json()).collect()
    };
    let model = &caps["model"];
    let mut ids = strings(&model["choices"]);
    for s in strings(&model["suggestions"]) {
        if !ids.contains(&s) {
            ids.push(s);
        }
    }
    let models: Vec<Value> = ids
        .iter()
        .map(|id| json!({ "id": id, "label": id, "efforts": efforts_for(id) }))
        .collect();
    let source = if models.is_empty() {
        "none"
    } else {
        match model["source"].as_str() {
            Some("enumerated") | Some("config") => "catalogue",
            Some("binary") => "binary",
            _ => "help",
        }
    };
    json!({
        "installed": installed,
        "checkedAt": checked,
        "modelsSource": source,
        "models": models,
    })
}

const REFRESH_DELAY: Duration = Duration::from_secs(5);

pub fn start_refresh(emit: impl Fn(&str, Value) + Send + Sync + 'static) {
    let emit: Arc<dyn Fn(&str, Value) + Send + Sync> = Arc::new(emit);
    let spawned = std::thread::Builder::new().name("cli-caps-refresh".into()).spawn(move || {
        let mut last: HashMap<String, Value> = HashMap::new();
        std::thread::sleep(REFRESH_DELAY);
        loop {
            let providers: Vec<(&str, &str)> = crate::chat_providers::providers().iter().map(|p| (p.id, p.bin)).collect();
            let snapshot = || {
                let mut answer = crate::chat_runtime::handle("providers", &json!({}));
                answer["providers"].take()
            };
            refresh_once(&providers, &*emit, &mut last, &snapshot);
            std::thread::sleep(Duration::from_millis(FRESH_MS));
        }
    });
    if let Err(e) = spawned {
        crate::logline(&format!("[clicaps] no refresh thread: {e}"));
    }
}

fn refresh_once(providers: &[(&str, &str)], emit: &dyn Fn(&str, Value), last: &mut HashMap<String, Value>, snapshot: &dyn Fn() -> Value) -> bool {
    let mut changed = false;
    for &(id, bin) in providers {
        if crate::toolchain::locate_cli(bin).is_none() {
            if last.remove(id).is_some() {
                changed = true;
            }
            continue;
        }
        if !begin_reading(id) {
            continue;
        }
        let v = capabilities_with(id, bin, true, Some(&|p: Value| emit("cli:capabilities", p)));
        end_reading(id);
        emit("cli:capabilities", v.clone());
        let now = comparable(chat_shape(id, &v));
        if last.get(id) != Some(&now) {
            last.insert(id.to_string(), now);
            changed = true;
        }
    }
    if changed {
        let providers = snapshot();
        if providers.is_array() {
            emit("chat:event", json!({ "type": "providers", "providers": providers }));
        }
    }
    changed
}

fn comparable(mut v: Value) -> Value {
    if let Some(o) = v.as_object_mut() {
        o.remove("checkedAt");
    }
    v
}

#[cfg(test)]
mod chat_models_tests {
    use super::*;

    #[test]
    fn the_chat_shape_takes_choices_then_suggestions_and_per_model_efforts() {
        let caps = json!({
            "installed": true, "checkedAt": 7,
            "model": { "choices": ["a/x", "b/y"], "suggestions": ["a/x", "opus"], "source": "enumerated" },
            "effort": { "choices": ["low", "high"], "via": "env-config", "perModel": { "a/x": ["high"] } }
        });
        let v = chat_models_from(&caps);
        assert_eq!(v["modelsSource"], "catalogue");
        assert_eq!(v["checkedAt"], 7);
        let models = v["models"].as_array().unwrap();
        assert_eq!(models.len(), 3);
        assert_eq!(models[0]["id"], "a/x");
        assert_eq!(models[0]["efforts"], json!([{ "id": "high", "label": "High", "detail": "Thinks before it answers" }]));
        assert_eq!(models[1]["efforts"], json!([]), "a variant CLI's unlisted model has no efforts");
        assert_eq!(models[2]["id"], "opus");
        let help = json!({ "installed": true, "model": { "choices": [], "suggestions": ["sonnet"], "source": "help" }, "effort": { "choices": ["low"] } });
        let v = chat_models_from(&help);
        assert_eq!(v["modelsSource"], "help");
        assert_eq!(v["models"][0]["efforts"][0]["id"], "low");
        assert_eq!(chat_models_from(&json!({ "installed": false }))["modelsSource"], "none");
    }

    #[test]
    fn a_catalogue_list_in_the_answer_wins_over_the_flag_choices() {
        let caps = json!({
            "installed": true, "checkedAt": 9,
            "model": { "choices": ["claude-3", "claude-code-manifest-v1"], "suggestions": [], "source": "binary" },
            "chat": { "modelsSource": "help", "models": [{ "id": "opus", "label": "Opus 5", "efforts": [] }] }
        });
        let v = chat_models_from(&caps);
        assert_eq!(v["modelsSource"], "help");
        assert_eq!(v["models"], json!([{ "id": "opus", "label": "Opus 5", "efforts": [] }]));
        let shape = chat_shape("claude", &caps);
        assert_eq!(shape["provider"], "claude");
        assert_eq!(shape["label"], "Claude");
        assert_eq!(shape["installed"], true);
        assert_eq!(shape["checkedAt"], 9);
        assert_eq!(shape["modes"], json!([]));
        assert!(shape.get("reason").is_none());
        let missing = chat_shape("codex", &json!({ "installed": false }));
        assert_eq!(missing["reason"], "not installed");
        assert_eq!(missing["modelsSource"], "none");
        assert_eq!(comparable(shape.clone()).get("checkedAt"), None);
        assert_eq!(comparable(shape.clone()), comparable(chat_shape("claude", &{ let mut c = caps.clone(); c["checkedAt"] = json!(10); c })));
    }
}

#[cfg(test)]
mod catalogue_tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("spale-clicaps-{}-{}", std::process::id(), crate::core::new_uuid()));
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }
        fn write(&self, name: &str, text: &str) -> PathBuf {
            let p = self.0.join(name);
            std::fs::write(&p, text).unwrap();
            p
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            if let (Ok(path), Ok(temp)) = (self.0.canonicalize(), std::env::temp_dir().canonicalize()) {
                if path.starts_with(temp) && path.file_name().is_some_and(|n| n.to_string_lossy().starts_with("spale-clicaps-")) {
                    let _ = std::fs::remove_dir_all(path);
                }
            }
        }
    }

    const CODEX_CACHE: &str = r#"{
  "fetched_at": "2026-09-07T02:26:19Z", "etag": "W/\"x\"", "client_version": "0.153.4",
  "models": [
    {"slug": "gpt-5.5", "display_name": "GPT-5.5", "description": "Everyday work.", "default_reasoning_level": "medium",
     "supported_reasoning_levels": [{"effort": "low", "description": "Fast"}, {"effort": "medium", "description": "Balanced"}, {"effort": "high", "description": "Deeper"}],
     "visibility": "list", "priority": 12},
    {"slug": "codex-auto-review", "display_name": "Codex Auto Review", "description": "Hidden.", "default_reasoning_level": "medium",
     "supported_reasoning_levels": [{"effort": "low", "description": "x"}], "visibility": "hide", "priority": 43},
    {"slug": "gpt-6-astra", "display_name": "GPT-6-Astra", "description": "Our most capable model for complex, demanding work.", "default_reasoning_level": "medium",
     "supported_reasoning_levels": [{"effort": "low", "description": "Fast responses with lighter reasoning"}, {"effort": "medium", "description": "Balances speed and depth"}, {"effort": "ultra", "description": "Maximum reasoning with automatic task delegation"}],
     "visibility": "list", "priority": 1}
  ]
}"#;

    #[test]
    fn codex_lists_only_listed_models_in_priority_order_with_their_own_levels() {
        let list = codex_models_in(CODEX_CACHE, Some("gpt-5.5")).expect("parsed");
        assert_eq!(list.source, "catalogue");
        let ids: Vec<&str> = list.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["gpt-6-astra", "gpt-5.5"], "hidden dropped, sorted by priority");
        let astra = &list.models[0];
        assert_eq!(astra.label, "GPT-6-Astra");
        assert_eq!(astra.detail.as_deref(), Some("Our most capable model for complex, demanding work."));
        assert!(!astra.is_default);
        assert!(list.models[1].is_default, "config.toml's model is the default row");
        let efforts: Vec<(&str, &str, Option<&str>, bool)> = astra.efforts.iter().map(|e| (e.id.as_str(), e.label.as_str(), e.detail.as_deref(), e.is_default)).collect();
        assert_eq!(efforts, vec![
            ("low", "Low", Some("Fast responses with lighter reasoning"), false),
            ("medium", "Medium", Some("Balances speed and depth"), true),
            ("ultra", "Ultra", Some("Maximum reasoning with automatic task delegation"), false),
        ]);
        let per = list.per_model_efforts();
        assert_eq!(per.get("gpt-5.5").cloned(), Some(vec!["low".to_string(), "medium".into(), "high".into()]));
        assert!(codex_models_in("{\"models\": []}", None).is_none());
        assert!(codex_models_in("not json", None).is_none());
    }

    #[test]
    fn codex_reads_its_home_and_the_default_model_from_config() {
        let s = Scratch::new();
        s.write("models_cache.json", CODEX_CACHE);
        s.write("config.toml", "# codex\nmodel = \"gpt-6-astra\"\nmodel_reasoning_effort = \"medium\"\n\n[windows]\nsandbox = \"unelevated\"\n");
        let list = codex_models_at(&s.0).expect("read");
        assert!(list.models[0].is_default);
        assert_eq!(list.models[0].id, "gpt-6-astra");
        let json = list.to_json();
        assert_eq!(json["modelsSource"], "catalogue");
        assert_eq!(json["models"][0]["isDefault"], true);
        assert_eq!(json["models"][0]["efforts"][1]["isDefault"], true);
        assert!(json["models"][1].get("isDefault").is_none(), "false is omitted");
        assert!(codex_models_at(&s.0.join("nowhere")).is_none());
    }

    #[test]
    fn the_catalogue_files_change_the_fingerprint_without_the_exe_changing() {
        let s = Scratch::new();
        let exe = s.write("tool.exe", "MZ");
        let cat = s.write("models_cache.json", "{}");
        let before = fingerprint_of(&exe, &[cat.clone()]);
        assert_eq!(before, fingerprint_of(&exe, &[cat.clone()]), "stable while nothing moved");
        let later = std::time::SystemTime::now() + Duration::from_secs(90);
        std::fs::File::options().write(true).open(&cat).unwrap().set_modified(later).unwrap();
        let after = fingerprint_of(&exe, &[cat.clone()]);
        assert_ne!(before, after, "the catalogue's mtime is part of the fingerprint");
        assert_eq!(exe_fingerprint(&exe), fingerprint_of(&exe, &[]), "the exe alone is unchanged");
        let missing = fingerprint_of(&exe, &[s.0.join("absent.json")]);
        assert_ne!(missing, exe_fingerprint(&exe), "a missing catalogue still stamps");
    }

    #[test]
    fn the_storm_guard_admits_one_reading_per_cli() {
        let id = format!("test-guard-{}", crate::core::new_uuid());
        assert!(begin_reading(&id), "first claim wins");
        assert!(!begin_reading(&id), "a second claim joins the first");
        end_reading(&id);
        assert!(begin_reading(&id), "free again once the reading ended");
        end_reading(&id);
    }

    #[test]
    fn claude_tables_are_read_from_the_bytes_between_other_strings() {
        let bytes = b"\0latest_per_family:pe(s(),s()).default({})\0L={latest_per_family:{},alias_migration:{}}\0Q={latest_per_family:{fable:\"claude-fable-5-1\",opus:\"claude-opus-5\",sonnet:\"claude-sonnet-5\",haiku:\"claude-haiku-4-5\"},alias_migration:{}}\0{id:\"claude-opus-5\",family:\"opus\",display_name:\"Opus 5\",knowledge_cutoff:\"May 2026\"}\0{id:\"claude-fable-5-1\",family:\"fable\",display_name:\"Fable 5.1\"}\0{id:\"claude-opus-4-1\",family:\"opus\",display_name:\"Opus 4.1\"}\0y0=[\"sonnet\",\"opus\",\"haiku\",\"fable\",\"best\",\"opusplan\"]\0";
        let mut t = ClaudeTables::default();
        claude_tables_in(bytes, &mut t);
        assert_eq!(t.latest_per_family, vec![
            ("fable".to_string(), "claude-fable-5-1".to_string()),
            ("opus".into(), "claude-opus-5".into()),
            ("sonnet".into(), "claude-sonnet-5".into()),
            ("haiku".into(), "claude-haiku-4-5".into()),
        ]);
        assert_eq!(t.display_names.get("claude-opus-5").map(String::as_str), Some("Opus 5"));
        assert_eq!(t.display_names.get("claude-fable-5-1").map(String::as_str), Some("Fable 5.1"));
        assert!(t.has_opusplan);
        let again = t.clone();
        claude_tables_in(bytes, &mut t);
        assert_eq!(t, again);
    }

    #[test]
    fn claude_ids_are_filtered_by_the_tables_and_the_scan_garbage_is_gone() {
        let mut t = ClaudeTables::default();
        t.latest_per_family = vec![("fable".into(), "claude-fable-5-1".into()), ("opus".into(), "claude-opus-5".into()), ("sonnet".into(), "claude-sonnet-5".into()), ("haiku".into(), "claude-haiku-4-5".into())];
        t.display_names.insert("claude-opus-5".into(), "Opus 5".into());
        t.display_names.insert("claude-fable-5-1".into(), "Fable 5.1".into());
        t.has_opusplan = true;
        let help = vec!["fable".to_string(), "opus".into(), "sonnet".into(), "claude-fable-5".into()];
        let efforts = vec!["low".to_string(), "medium".into(), "high".into(), "xhigh".into(), "max".into()];
        let scan = vec!["claude-3".to_string(), "claude-code-manifest-v1".into(), "claude-opus-4-1".into(), "claude-opus-5".into(), "claude-haiku-4-5-20251001".into(), "claude-desktop-2".into()];
        let list = claude_models(&t, &help, &efforts, &scan);
        assert_eq!(list.source, "help");
        let ids: Vec<&str> = list.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["default", "fable", "opus", "sonnet", "haiku", "opusplan", "claude-fable-5-1", "claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"]);
        assert_eq!(list.models[1].label, "Fable 5.1");
        assert_eq!(list.models[1].detail.as_deref(), Some("claude-fable-5-1"));
        assert_eq!(list.models[2].label, "Opus 5");
        assert_eq!(list.models[4].label, "Haiku", "no display name known: the family, capitalised");
        assert_eq!(list.models[6].label, "Fable 5.1");
        assert_eq!(list.models[0].efforts.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), vec!["low", "medium", "high", "xhigh", "max"]);
        for bad in ["claude-3", "claude-code-manifest-v1", "claude-opus-4-1", "claude-haiku-4-5-20251001", "claude-fable-5"] {
            assert!(!ids.contains(&bad), "{bad} must not be offered");
        }
        let fallback = claude_models(&ClaudeTables::default(), &help, &efforts, &scan);
        assert_eq!(fallback.source, "binary");
        let ids: Vec<&str> = fallback.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["fable", "opus", "sonnet", "claude-opus-4-1", "claude-opus-5", "claude-desktop-2", "claude-fable-5"]);
        let none = claude_models(&ClaudeTables::default(), &help, &efforts, &[]);
        assert_eq!(none.source, "help");
        assert_eq!(none.models.len(), 4);
    }

    #[test]
    fn the_strict_claude_id_table() {
        for ok in ["claude-opus-5", "claude-fable-5-1", "claude-haiku-4-5", "claude-sonnet-4-6", "claude-mythos-5"] {
            assert!(strict_claude_id(ok), "{ok}");
        }
        for bad in ["claude-3", "claude-3-5-haiku", "claude-code-manifest-v1", "claude-haiku-4-5-20251001", "us.anthropic.claude-haiku-4-5", "claude-opus-", "claude-opus-5-1-2", "claude-Opus-5", "opus-5"] {
            assert!(!strict_claude_id(bad), "{bad}");
        }
        assert!(is_short_alias("fable") && is_short_alias("opusplan"));
        assert!(!is_short_alias("claude-fable-5") && !is_short_alias("x"));
    }

    #[test]
    fn cline_reads_three_keys_from_its_settings_and_nothing_else() {
        let text = r#"{"version":1,"lastUsedProvider":"cline","modes":{},"providers":{"cline":{"settings":{"provider":"cline","auth":{"accessToken":"SECRET-TOKEN"},"model":"z-ai/glm-5.3-flash","reasoning":{"enabled":true,"effort":"xhigh"}},"updatedAt":"2026-09-07T01:28:32.621Z","tokenSource":"SECRET-SOURCE"}}}"#;
        let s = cline_settings_in(text);
        assert_eq!(s, ClineSettings { provider: Some("cline".into()), model: Some("z-ai/glm-5.3-flash".into()), effort: Some("xhigh".into()) });
        let dump = format!("{s:?}");
        assert!(!dump.contains("SECRET"), "tokens never leave the file");
        assert_eq!(cline_settings_in("{}"), ClineSettings::default());
        assert_eq!(cline_settings_in("nope"), ClineSettings::default());
    }

    #[test]
    fn cline_takes_the_selected_providers_block_from_providers_js() {
        let js = r#"var X={anthropic:{"claude-opus-5":{id:"claude-opus-5",name:"Claude Opus 5",reasoningOptions:[{type:"effort",values:["low","high"]}],description:"a {brace} in text"}},cline:{"deepseek/deepseek-v4-flash":{id:"deepseek/deepseek-v4-flash",name:"DeepSeek V4 Flash",contextWindow:1048576,reasoningOptions:[{type:"toggle"},{type:"effort",values:["high","xhigh"]}],pricing:{input:0},description:"Fast \"and\" efficient"},"z-ai/glm-5.3-flash":{id:"z-ai/glm-5.3-flash",name:"GLM-5.3-Flash",reasoningOptions:[{type:"effort",values:["low","high","max"]}],family:"glm"},"cline-free/longcat-2.0":{id:"cline-free/longcat-2.0",name:"LongCat 2.0 (free)",reasoningOptions:[{type:"toggle"},{type:"budget_tokens"}]}},"cline-pass":{"cline-pass/qwen3.8-max":{name:"Qwen3.8 Max",id:"cline-pass/qwen3.8-max"}}};"#;
        let rows = cline_block_models("cline", js);
        let ids: Vec<&str> = rows.iter().map(|(id, _, _)| id.as_str()).collect();
        assert_eq!(ids, vec!["deepseek/deepseek-v4-flash", "z-ai/glm-5.3-flash", "cline-free/longcat-2.0"]);
        assert_eq!(rows[0].1, "DeepSeek V4 Flash");
        assert_eq!(rows[0].2, vec!["high", "xhigh"]);
        assert_eq!(rows[1].2, vec!["low", "high", "max"]);
        assert!(rows[2].2.is_empty(), "toggle-only reasoning names no effort");
        let pass = cline_block_models("cline-pass", js);
        assert_eq!(pass.len(), 1);
        assert_eq!(pass[0].1, "Qwen3.8 Max", "name before id parses too");
        assert!(cline_block_models("nobody", js).is_empty());
        let thinking = vec!["none".to_string(), "low".into(), "medium".into(), "high".into(), "xhigh".into()];
        let e = cline_efforts(&rows[1].2, &thinking, Some("high"));
        assert_eq!(e.iter().map(|x| (x.id.as_str(), x.is_default)).collect::<Vec<_>>(), vec![("low", false), ("high", true)], "the flag's levels the model takes, in the flag's order");
        assert!(cline_efforts(&[], &thinking, None).is_empty());
        assert_eq!(cline_efforts(&["max".to_string()], &thinking, None).len(), thinking.len(), "nothing in common: the flag's whole list");
        assert_eq!(cline_efforts(&["max".to_string()], &[], None).len(), 1, "no flag enumeration: the catalogue's list");
    }

    #[test]
    fn cline_catalogue_path_is_found_from_the_shim_and_from_the_exe() {
        let s = Scratch::new();
        let dist = s.0.join("node_modules").join("cline").join("node_modules").join("@cline").join("llms").join("dist");
        std::fs::create_dir_all(&dist).unwrap();
        let providers = dist.join("providers.js");
        std::fs::write(&providers, "{}").unwrap();
        let shim = s.write("cline.cmd", "@node node_modules/cline/bin/cline");
        assert_eq!(cline_catalogue_path(&shim), Some(providers.clone()));
        let exe_dir = s.0.join("node_modules").join("cline").join("node_modules").join("@cline").join("cli-windows-x64").join("bin");
        std::fs::create_dir_all(&exe_dir).unwrap();
        let exe = exe_dir.join("cline.exe");
        std::fs::write(&exe, "MZ").unwrap();
        assert_eq!(cline_catalogue_path(&exe), Some(providers));
        assert_eq!(cline_catalogue_path(&s.0.join("elsewhere").join("cline.exe")), None);
    }

    const KIMI_LIST: &str = r#"{"providers":{"managed:kimi-code":{"type":"kimi","apiKey":"","oauth":{"storage":"file","key":"oauth/kimi-code"}}},"models":{"kimi-code/kimi-for-coding":{"provider":"managed:kimi-code","model":"kimi-for-coding","maxContextSize":262144,"displayName":"K2.7 Coding"},"kimi-code/k3":{"provider":"managed:kimi-code","model":"k3","maxContextSize":1048576,"displayName":"K3","supportEfforts":["low","high","max"],"defaultEffort":"high"}}}"#;

    #[test]
    fn kimi_aliases_come_from_provider_list_with_their_efforts() {
        let list = kimi_models_in(&format!("warning: something\n{KIMI_LIST}\n"), Some("kimi-code/k3")).expect("parsed");
        assert_eq!(list.source, "catalogue");
        let ids: Vec<&str> = list.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["kimi-code/k3", "kimi-code/kimi-for-coding"], "the default first");
        let k3 = &list.models[0];
        assert_eq!(k3.label, "K3");
        assert_eq!(k3.detail.as_deref(), Some("1M context"));
        assert!(k3.is_default);
        assert_eq!(k3.efforts.iter().map(|e| (e.id.as_str(), e.is_default)).collect::<Vec<_>>(), vec![("low", false), ("high", true), ("max", false)]);
        assert!(list.models[1].efforts.is_empty(), "no supportEfforts: the chip stays hidden");
        assert_eq!(list.models[1].detail.as_deref(), Some("256k context"));
        assert!(kimi_models_in("{\"models\":{}}", None).is_none());
        assert!(kimi_models_in("garbage", None).is_none());
    }

    #[test]
    fn kimi_config_tables_are_the_fallback() {
        let toml = "default_model = \"kimi-code/k3\"\n\n[thinking]\nenabled = true\n\n[models.\"kimi-code/kimi-for-coding\"]\nprovider = \"managed:kimi-code\"\nmodel = \"kimi-for-coding\"\nmax_context_size = 262144\ndisplay_name = \"K2.7 Coding\"\n\n[models.\"kimi-code/k3\"]\nmodel = \"k3\"\nmax_context_size = 1048576\ndisplay_name = \"K3\"\nsupport_efforts = [ \"low\", \"high\", \"max\" ]\ndefault_effort = \"high\"\n\n[providers.\"managed:kimi-code\"]\ntype = \"kimi\"\n";
        let default = toml_string(toml, "default_model");
        assert_eq!(default.as_deref(), Some("kimi-code/k3"));
        let list = kimi_config_models(toml, default.as_deref()).expect("parsed");
        let ids: Vec<&str> = list.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["kimi-code/k3", "kimi-code/kimi-for-coding"]);
        assert_eq!(list.models[0].label, "K3");
        assert_eq!(list.models[0].detail.as_deref(), Some("1M context"));
        assert_eq!(list.models[0].efforts.iter().map(|e| (e.id.as_str(), e.is_default)).collect::<Vec<_>>(), vec![("low", false), ("high", true), ("max", false)]);
        assert!(list.models[1].efforts.is_empty());
        assert!(kimi_config_models("[thinking]\nenabled = true\n", None).is_none());
        assert_eq!(toml_string("[models.x]\nmodel = \"y\"\n", "model"), None, "only the top section");
    }

    #[test]
    fn a_pass_over_absent_clis_emits_nothing_and_reports_no_change() {
        let events = Mutex::new(Vec::new());
        let emit = |name: &str, v: Value| events.lock().unwrap().push((name.to_string(), v));
        let mut last = HashMap::new();
        last.insert("ghost-cli-spale".to_string(), json!({ "installed": true }));
        let snapshot = || json!([]);
        let changed = refresh_once(&[("ghost-cli-spale", "spale-no-such-cli-xyz")], &emit, &mut last, &snapshot);
        assert!(changed);
        assert!(last.is_empty());
        let got = events.lock().unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].0, "chat:event");
        assert_eq!(got[0].1["type"], "providers");
        drop(got);
        events.lock().unwrap().clear();
        assert!(!refresh_once(&[("ghost-cli-spale", "spale-no-such-cli-xyz")], &emit, &mut last, &snapshot));
        assert!(events.lock().unwrap().is_empty());
    }

    #[test]
    #[ignore = "read-only probe of the installed CLIs; run with --ignored --nocapture"]
    fn installed_clis_offer_their_own_catalogues() {
        for entry in crate::chat_providers::providers() {
            let started = Instant::now();
            let caps = capabilities(entry.id, entry.bin, true);
            let shape = chat_shape(entry.id, &caps);
            let ids: Vec<String> = shape["models"].as_array().map(|a| a.iter().map(|m| {
                let efforts: Vec<&str> = m["efforts"].as_array().map(|e| e.iter().filter_map(|x| x["id"].as_str()).collect()).unwrap_or_default();
                format!("{}{} [{}]{}", m["id"].as_str().unwrap_or("?"), m["label"].as_str().map(|l| format!(" \"{l}\"")).unwrap_or_default(), efforts.join(","), if m["isDefault"] == true { " *" } else { "" })
            }).collect()).unwrap_or_default();
            println!(
                "\n== {} installed={} source={} version={} readMs={} ({} ms here) model.source={} effort.source={} effort.perModel={}\n   {}",
                entry.id,
                shape["installed"],
                shape["modelsSource"],
                caps["version"].as_str().unwrap_or("-").lines().next().unwrap_or("-"),
                caps["readMs"],
                started.elapsed().as_millis(),
                caps["model"]["source"].as_str().unwrap_or("-"),
                caps["effort"]["source"].as_str().unwrap_or("-"),
                caps["effort"]["perModel"].is_object(),
                ids.join("\n   ")
            );
            if entry.id == "claude" && shape["installed"] == true {
                assert!(!ids.iter().any(|s| s.starts_with("claude-3 ") || s.starts_with("claude-code-manifest")), "the old scan's garbage is out: {ids:?}");
            }
        }
    }

    #[test]
    fn effort_labels_and_helpers() {
        assert_eq!(effort_label("xhigh"), ("Extra High".to_string(), Some("Longest deliberation")));
        assert_eq!(effort_label("minimal"), ("Minimal".to_string(), None));
        assert_eq!(title_case(""), "");
        assert_eq!(clip("abcdef", 4), "abc…");
        assert_eq!(clip("  ab  ", 4), "ab");
        assert_eq!(context_label(1048576), "1M context");
        assert_eq!(context_label(262144), "256k context");
        assert_eq!(context_label(1000), "1000 context");
        assert_eq!(find(b"xxabcabc", b"abc"), Some(2));
        assert_eq!(rfind(b"xxabcabc", b"abc"), Some(5));
        assert_eq!(find(b"ab", b"abc"), None);
        assert_eq!(js_block_end(b"{a:\"}\",b:{c:1}}x", 0), Some(14));
    }
}
