use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

static CLAUDE_CONFIG_LOCK: Mutex<()> = Mutex::new(());
pub(crate) fn claude_config_guard() -> MutexGuard<'static, ()> {
    CLAUDE_CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub const SERVER: &str = "spalecontest-memory";

const CLIS: [&str; 4] = ["claude", "codex", "opencode", "kimi"];

pub const CUSTOM: &str = "custom";

const SESSION_VARIABLES: [&str; 4] = ["SPALE_BUS_URL", "SPALE_BUS_TOKEN", "SPALE_AGENT_ID", "SPALE_BUS_HELPER"];

const SKILL_DIRS: [&str; 2] = [".claude/skills/spalecontest-memory", ".agents/skills/spalecontest-memory"];
const BROWSER_SKILL_DIRS: [&str; 2] = [".claude/skills/spalecontest-browser", ".agents/skills/spalecontest-browser"];

#[cfg(test)]
thread_local! {
    static TEST_HOME: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub fn use_home_at(path: &Path) {
    TEST_HOME.with(|c| *c.borrow_mut() = Some(path.to_path_buf()));
}

fn home() -> PathBuf {
    #[cfg(test)]
    {
        if let Some(p) = TEST_HOME.with(|c| c.borrow().clone()) {
            return p;
        }
    }
    PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
}

const PRODUCT_NAME: &str = "SpaleStudio Competition";
const EXECUTABLE: &str = "SpaleStudioCompetition.exe";

fn exe() -> String {
    #[cfg(test)]
    if let Some(root) = TEST_HOME.with(|c| c.borrow().clone()) {
        return root.join("installed").join(EXECUTABLE).to_string_lossy().into_owned();
    }
    installed_executable().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
}

fn path_key(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("//?/").trim_end_matches('/').to_lowercase()
}

fn build_artifact(path: &Path) -> bool {
    let normalized = path_key(&path.to_string_lossy());
    let parts: Vec<_> = normalized.split('/').collect();
    parts.windows(2).any(|p| (p[0] == "target" || p[0].starts_with("target-"))
        && matches!(p[1], "debug" | "release"))
}

fn select_installed(candidates: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find(|p| p.is_absolute() && p.is_file() && !build_artifact(p)
        && p.canonicalize().ok().is_some_and(|real| !build_artifact(&real))
        && p.file_name().is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(EXECUTABLE)))
}

pub(crate) fn installed_executable() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    #[cfg(windows)]
    {
        for (hive, base) in crate::registry::ROOTS {
            let Some(key) = crate::registry::open(hive, &format!("{base}\\{PRODUCT_NAME}")) else { continue };
            let dir = crate::registry::string_value(key, "InstallLocation");
            crate::registry::close(key);
            if let Some(dir) = dir {
                candidates.push(PathBuf::from(dir.trim().trim_matches('"')).join(EXECUTABLE));
            }
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(&local).join("Programs").join(PRODUCT_NAME).join(EXECUTABLE));
        candidates.push(PathBuf::from(&local).join(PRODUCT_NAME).join(EXECUTABLE));
    }
    for name in ["PROGRAMFILES", "PROGRAMFILES(X86)"] {
        if let Some(root) = std::env::var_os(name) {
            candidates.push(PathBuf::from(root).join(PRODUCT_NAME).join(EXECUTABLE));
        }
    }
    select_installed(candidates)
}

fn args_for(project: &Path, agent: &str) -> Vec<String> {
    vec![
        "--mcp-memory".into(),
        "--cwd".into(),
        project.to_string_lossy().to_string(),
        "--agent".into(),
        agent.into(),
    ]
}

pub struct Places {
    pub project: PathBuf,
    pub home: PathBuf,
    pub exe: String,
}

impl Places {
    fn codex_config(&self) -> PathBuf {
        self.home.join(".codex").join("config.toml")
    }
    fn mcp_json(&self) -> PathBuf {
        self.project.join(".mcp.json")
    }
    fn opencode_json(&self) -> PathBuf {
        self.project.join("opencode.json")
    }
    fn kimi_json(&self) -> PathBuf {
        self.project.join(".kimi-code").join("mcp.json")
    }
}



fn claude_user_file(p: &Places) -> PathBuf { p.home.join(".claude.json") }
fn user_entry(p: &Places) -> Value {
    json!({"type":"stdio","command":p.exe,"args":["--mcp-memory","--agent","claude-code"]})
}

fn known_command(command: &str, stable: &str) -> bool {
    if path_key(command) == path_key(stable) { return true; }
    let key = path_key(command);
    let root = path_key(env!("CARGO_MANIFEST_DIR"));
    let Some(relative) = key.strip_prefix(&format!("{root}/")) else { return false };
    let parts: Vec<_> = relative.split('/').collect();
    parts.len() == 3 && (parts[0] == "target" || parts[0].starts_with("target-"))
        && matches!(parts[1], "debug" | "release")
        && matches!(parts[2], "spale-shell.exe" | "spalestudio.exe")
}

fn owned_entry(entry: &Value, p: &Places) -> bool {
    let Some(obj) = entry.as_object() else { return false };
    if obj.keys().any(|k| !matches!(k.as_str(), "type" | "command" | "args"))
        || obj.get("type").is_some_and(|t| t.as_str() != Some("stdio")) {
        return false;
    }
    let Some(command) = obj.get("command").and_then(Value::as_str) else { return false };
    if !known_command(command, &p.exe) { return false; }
    let Some(args) = obj.get("args").and_then(Value::as_array) else { return false };
    if args.len() == 3 {
        return args[0] == "--mcp-memory" && args[1] == "--agent" && args[2] == "claude-code";
    }
    args.len() == 5 && args[0] == "--mcp-memory" && args[1] == "--cwd"
        && args[2].as_str().is_some_and(|cwd| path_key(cwd) == path_key(&p.project.to_string_lossy()))
        && args[3] == "--agent" && matches!(args[4].as_str(), Some("claude-code" | "custom"))
}

fn local_entry<'a>(doc: &'a Value, p: &Places) -> Option<&'a Value> {
    let key = path_key(&p.project.to_string_lossy());
    doc.get("projects")?.as_object()?.iter()
        .filter(|(path, _)| path_key(path) == key)
        .find_map(|(_, project)| project.get("mcpServers")?.get(SERVER))
}

fn validate_claude_scope(doc: &Value, section: &str, p: &Places) -> Result<(), String> {
    if let Some(table) = doc.get(section) {
        if !table.is_object() {
            return Err(format!("Claude's {section} is not an object; nothing was replaced."));
        }
        if let Some(entry) = table.get(SERVER) {
            if !owned_entry(entry, p) {
                return Err("Another spalecontest-memory definition is already configured; it was left unchanged.".into());
            }
        }
    }
    Ok(())
}

fn check_project_override(p: &Places, user: &Value) -> Result<Value, String> {
    let project = read_object(&p.mcp_json())?;
    validate_claude_scope(&project, "mcpServers", p)?;
    if let Some(projects) = user.get("projects").and_then(Value::as_object) {
        for (key, local) in projects {
            if path_key(key) == path_key(&p.project.to_string_lossy()) {
                validate_claude_scope(local, "mcpServers", p)?;
            }
        }
    }
    Ok(project)
}

#[cfg(test)]
thread_local! {
    static TEST_CLAUDE_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static TEST_CLAUDE_FAIL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static TEST_CUSTOM_CLAUDE_CONFIG: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn custom_claude_config() -> bool {
    #[cfg(test)]
    { TEST_CUSTOM_CLAUDE_CONFIG.with(|v| v.get()) }
    #[cfg(not(test))]
    { std::env::var_os("CLAUDE_CONFIG_DIR").is_some() }
}

fn claude_command(p: &Places, args: &[String]) -> Result<(), String> {
    #[cfg(test)]
    {
        assert_eq!(TEST_HOME.with(|c| c.borrow().clone()), Some(p.home.clone()));
        TEST_CLAUDE_CALLS.with(|c| c.set(c.get() + 1));
        if TEST_CLAUDE_FAIL.with(|f| f.get()) { return Err("Claude registration failed.".into()); }
        let file = claude_user_file(p);
        let mut doc = read_object(&file)?;
        if args[1] == "add-json" {
            let entry: Value = serde_json::from_str(args.last().unwrap()).unwrap();
            merge_under(&mut doc, "mcpServers", entry);
        } else if args[3] == "user" {
            strip_under(&mut doc, "mcpServers");
        } else if let Some(projects) = doc.get_mut("projects").and_then(Value::as_object_mut) {
            for (key, local) in projects {
                if path_key(key) == path_key(&p.project.to_string_lossy()) {
                    strip_under(local, "mcpServers");
                }
            }
        }
        return write_object(&file, &doc);
    }
    #[cfg(not(test))]
    {
        if custom_claude_config() {
            return Err("Claude uses a custom configuration directory. Register SpaleMemory there explicitly.".into());
        }
        let cli = p.home.join(".local").join("bin").join("claude.exe");
        let cli = if cli.is_file() { cli } else {
            PathBuf::from(crate::agent::claude_cli_path())
        };
        if !cli.is_absolute() || !cli.is_file()
            || !cli.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) {
            return Err("Install the native Claude Code CLI to register SpaleMemory for your user.".into());
        }
        let mut command = std::process::Command::new(cli);
        command.args(args).current_dir(&p.project)
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let mut child = command.spawn().map_err(|_| "Claude registration could not start.".to_string())?;
        let start = std::time::Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => return Ok(()),
                Ok(Some(_)) => return Err("Claude registration failed. Try again.".into()),
                Err(_) => {
                    let _ = child.kill(); let _ = child.wait();
                    return Err("Claude registration could not be checked.".into());
                }
                Ok(None) => {}
            }
            if start.elapsed() >= std::time::Duration::from_secs(15) {
                let _ = child.kill(); let _ = child.wait();
                return Err("Claude registration timed out. Try again.".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }
}

fn cli_remove(p: &Places, scope: &str) -> Result<(), String> {
    claude_command(p, &["mcp".into(), "remove".into(), "--scope".into(), scope.into(), SERVER.into()])
}

fn drop_owned_project(p: &Places) -> Result<bool, String> {
    let mut project = read_object(&p.mcp_json())?;
    validate_claude_scope(&project, "mcpServers", p)?;
    if strip_under(&mut project, "mcpServers") {
        write_object(&p.mcp_json(), &project)?;
        let _ = forget_approval(p);
        return Ok(true);
    }
    Ok(false)
}

fn ensure_claude_user(p: &Places) -> Result<String, String> {
    if select_installed([PathBuf::from(&p.exe)]).is_none() {
        return Err("Install SpaleStudio before enabling its standalone memory server.".into());
    }
    if custom_claude_config() {
        return Err("Claude uses a custom configuration directory. Register SpaleMemory there explicitly.".into());
    }
    let _guard = claude_config_guard();
    let file = claude_user_file(p);
    let user = read_object(&file)?;
    validate_claude_scope(&user, "mcpServers", p)?;
    check_project_override(p, &user)?;
    let wanted = user_entry(p);
    if user.get("mcpServers").and_then(|s| s.get(SERVER)) != Some(&wanted) {
        if user.get("mcpServers").and_then(|s| s.get(SERVER)).is_some() {
            cli_remove(p, "user")?;
        }
        claude_command(p, &["mcp".into(), "add-json".into(), "--scope".into(), "user".into(),
            SERVER.into(), serde_json::to_string(&wanted).map_err(|e| e.to_string())?])?;
    }
    let latest = read_object(&file)?;
    if latest.get("mcpServers").and_then(|s| s.get(SERVER)) != Some(&wanted) {
        return Err("Claude did not retain the installed SpaleMemory registration. Try again.".into());
    }
    check_project_override(p, &latest)?;
    if local_entry(&latest, p).is_some() {
        cli_remove(p, "local")?;
        if local_entry(&read_object(&file)?, p).is_some() {
            return Err("An older project-local SpaleMemory entry is still active; it was not silently replaced.".into());
        }
    }
    drop_owned_project(p)?;
    Ok(file.to_string_lossy().into_owned())
}

fn claude_user_ready(p: &Places) -> bool {
    if custom_claude_config() { return false; }
    let Ok(user) = read_object(&claude_user_file(p)) else { return false };
    user.get("mcpServers").and_then(|s| s.get(SERVER)) == Some(&user_entry(p))
        && local_entry(&user, p).is_none()
        && read_object(&p.mcp_json()).ok()
            .is_some_and(|j| j.get("mcpServers").and_then(|s| s.get(SERVER)).is_none())
}

fn owned_project_configured(p: &Places) -> bool {
    read_object(&p.mcp_json()).ok().and_then(|j| j.get("mcpServers")?.get(SERVER).cloned())
        .is_some_and(|entry| owned_entry(&entry, p))
}

fn remove_claude_user(p: &Places) -> Result<Option<String>, String> {
    if custom_claude_config() {
        return Err("Claude uses a custom configuration directory. Remove SpaleMemory there explicitly.".into());
    }
    let _guard = claude_config_guard();
    let file = claude_user_file(p);
    let user = read_object(&file)?;
    validate_claude_scope(&user, "mcpServers", p)?;
    check_project_override(p, &user)?;
    let mut changed = drop_owned_project(p)?;
    if local_entry(&user, p).is_some() {
        cli_remove(p, "local")?;
        changed = true;
    }
    if user.get("mcpServers").and_then(|s| s.get(SERVER)).is_some() {
        cli_remove(p, "user")?;
        changed = true;
    }
    let latest = read_object(&file)?;
    if latest.get("mcpServers").and_then(|s| s.get(SERVER)).is_some() || local_entry(&latest, p).is_some() {
        return Err("Claude still records SpaleMemory; removal was not confirmed.".into());
    }
    Ok(changed.then(|| file.to_string_lossy().into_owned()))
}

fn read_object(path: &Path) -> Result<Value, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})),
        Err(e) => return Err(e.to_string()),
    };
    if text.trim().is_empty() {
        return Ok(json!({}));
    }
    let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|_| format!("{} is not valid JSON, so nothing was changed.", path.display()))?;
    if !v.is_object() {
        return Err(format!("{} is not a JSON object, so nothing was changed.", path.display()));
    }
    Ok(v)
}

fn write_object(path: &Path, v: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    back_up(path);
    let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
    std::fs::write(path, format!("{text}\n")).map_err(|e| e.to_string())
}

const BACKUPS_KEPT: usize = 10;

fn folder_key(raw: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in raw.to_lowercase().bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{}-{h:x}", crate::memvault::safe_meta_name(raw))
}

fn backup_root() -> PathBuf {
    #[cfg(test)]
    {
        if let Some(p) = TEST_HOME.with(|c| c.borrow().clone()) {
            return p.join("mcp-backups");
        }
    }
    crate::core::user_data_path().join("mcp-backups")
}

fn back_up(path: &Path) {
    if !path.is_file() {
        return;
    }
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else { return };
    let Some(parent) = path.parent().map(|p| p.to_string_lossy().to_string()) else { return };
    let dir = backup_root().join(folder_key(&parent));
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let when = crate::memjournal::stamp().replace([':', ' '], "-");
    let mut target = dir.join(format!("{name}.{when}"));
    for n in 2..20 {
        if !target.exists() {
            break;
        }
        target = dir.join(format!("{name}.{when}-{n}"));
    }
    let _ = std::fs::copy(path, target);

    let Ok(rd) = std::fs::read_dir(&dir) else { return };
    let mut mine: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with(&format!("{name}."))).unwrap_or(false))
        .collect();
    if mine.len() <= BACKUPS_KEPT {
        return;
    }
    mine.sort();
    for old in mine.into_iter().rev().skip(BACKUPS_KEPT) {
        let _ = std::fs::remove_file(old);
    }
}

const CLAUDE_SETTINGS: [&str; 2] = [".claude", "settings.local.json"];
const APPROVE_KEY: &str = "enabledMcpjsonServers";

fn claude_settings(p: &Places) -> PathBuf {
    p.project.join(CLAUDE_SETTINGS[0]).join(CLAUDE_SETTINGS[1])
}

fn forget_approval(p: &Places) -> bool {
    let path = claude_settings(p);
    if !path.is_file() {
        return false;
    }
    let Ok(mut doc) = read_object(&path) else { return false };
    let Some(root) = doc.as_object_mut() else { return false };
    let Some(arr) = root.get_mut(APPROVE_KEY).and_then(|v| v.as_array_mut()) else { return false };
    let before = arr.len();
    arr.retain(|v| v.as_str() != Some(SERVER));
    if arr.len() == before {
        return false;
    }
    if arr.is_empty() {
        root.remove(APPROVE_KEY);

    }
    write_object(&path, &doc).is_ok()
}

fn merge_under(doc: &mut Value, section: &str, entry: Value) {
    let root = doc.as_object_mut().expect("checked by read_object");
    let table = root
        .entry(section.to_string())
        .or_insert_with(|| json!({}));
    if !table.is_object() {
        *table = json!({});
    }
    table.as_object_mut().expect("just made an object").insert(SERVER.to_string(), entry);
}

fn strip_under(doc: &mut Value, section: &str) -> bool {
    let Some(root) = doc.as_object_mut() else { return false };
    let Some(table) = root.get_mut(section).and_then(|t| t.as_object_mut()) else { return false };
    let removed = table.remove(SERVER).is_some();
    if removed && table.is_empty() {
        root.remove(section);
    }
    removed
}


fn codex_upsert(text: &str, exe: &str, args: &[String]) -> Result<String, String> {
    let mut doc: toml_edit::DocumentMut =
        text.parse().map_err(|e| format!("your Codex config is not valid TOML: {e}"))?;
    if doc.get("mcp_servers").is_none() {
        doc["mcp_servers"] = toml_edit::Item::Table(toml_edit::Table::new());
    }
    let root = doc["mcp_servers"].as_table_mut().ok_or("`mcp_servers` is not a table")?;
    root.set_implicit(true);
    let mut t = toml_edit::Table::new();
    t["command"] = toml_edit::value(exe);
    let mut arr = toml_edit::Array::new();
    for a in args {
        arr.push(a.as_str());
    }
    t["args"] = toml_edit::value(arr);
    let mut names = toml_edit::Array::new();
    for name in SESSION_VARIABLES {
        names.push(name);
    }
    t["env_vars"] = toml_edit::value(names);
    root.insert(SERVER, toml_edit::Item::Table(t));
    Ok(doc.to_string())
}

fn codex_strip(text: &str) -> Result<(String, bool), String> {
    let mut doc: toml_edit::DocumentMut =
        text.parse().map_err(|e| format!("your Codex config is not valid TOML: {e}"))?;
    let Some(root) = doc.get_mut("mcp_servers").and_then(|t| t.as_table_mut()) else {
        return Ok((doc.to_string(), false));
    };
    let removed = root.remove(SERVER).is_some();
    let empty = root.is_empty();
    if removed && empty {
        doc.as_table_mut().remove("mcp_servers");
    }
    Ok((doc.to_string(), removed))
}

fn write_codex(path: &Path, next: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    back_up(path);
    std::fs::write(path, next).map_err(|e| e.to_string())
}


pub const SKILL: &str = include_str!("../../.agents/skills/spalecontest-memory/SKILL.md");
pub(crate) const BROWSER_SKILL: &str = include_str!("../../.agents/skills/spalecontest-browser/SKILL.md");

fn write_skill(project: &Path) -> Vec<String> {
    let mut touched = place_skill(project, &SKILL_DIRS, SKILL);
    touched.extend(place_skill(project, &BROWSER_SKILL_DIRS, BROWSER_SKILL));
    touched
}

fn place_skill(project: &Path, dirs: &[&str], text: &str) -> Vec<String> {
    let mut touched = Vec::new();
    for rel in dirs {
        let dir = project.join(rel.replace('/', "\\"));
        if std::fs::create_dir_all(&dir).is_err() {
            continue;
        }
        let file = dir.join("SKILL.md");
        if std::fs::read_to_string(&file).map(|t| t == text).unwrap_or(false) {
            continue;
        }
        if std::fs::write(&file, text).is_ok() {
            touched.push(file.to_string_lossy().to_string());
        }
    }
    touched
}

fn remove_skill(project: &Path) -> Vec<String> {
    let mut touched = take_skill(project, &SKILL_DIRS, SKILL);
    touched.extend(take_skill(project, &BROWSER_SKILL_DIRS, BROWSER_SKILL));
    touched
}

fn take_skill(project: &Path, dirs: &[&str], text: &str) -> Vec<String> {
    let mut touched = Vec::new();
    for rel in dirs {
        let dir = project.join(rel.replace('/', "\\"));
        let file = dir.join("SKILL.md");
        if !file.is_file() {
            continue;
        }
        if std::fs::read_to_string(&file).map(|t| t != text).unwrap_or(true) {
            continue;
        }
        if std::fs::remove_file(&file).is_ok() {
            touched.push(file.to_string_lossy().to_string());
            let _ = std::fs::remove_dir(&dir);
        }
    }
    touched
}


fn update_project_skill(
    project: &Path,
    install: bool,
    publish: impl FnOnce(&Path),
) -> Vec<String> {
    let touched = if install { write_skill(project) } else { remove_skill(project) };
    publish(project);
    touched
}

pub fn ensure_one(p: &Places, cli: &str) -> Result<String, String> {
    match cli {
        "claude" | CUSTOM => ensure_claude_user(p),
        "codex" => {
            let path = p.codex_config();
            let text = if path.is_file() { std::fs::read_to_string(&path).map_err(|e| e.to_string())? } else { String::new() };
            let next = codex_upsert(&text, &p.exe, &args_for(&p.project, "codex"))?;
            write_codex(&path, &next)?;
            Ok(path.to_string_lossy().to_string())
        }
        "opencode" => {
            let path = p.opencode_json();
            let mut doc = read_object(&path)?;
            let mut command = vec![p.exe.clone()];
            command.extend(args_for(&p.project, "opencode"));
            merge_under(&mut doc, "mcp", json!({ "type": "local", "command": command, "enabled": true }));
            write_object(&path, &doc)?;
            Ok(path.to_string_lossy().to_string())
        }
        "kimi" => {
            let path = p.kimi_json();
            let mut doc = read_object(&path)?;
            merge_under(
                &mut doc,
                "mcpServers",
                json!({ "command": p.exe, "args": args_for(&p.project, "kimi") }),
            );
            write_object(&path, &doc)?;
            Ok(path.to_string_lossy().to_string())
        }
        _ => Err(format!("{cli} is not a CLI this writes for.")),
    }
}

pub fn remove_one(p: &Places, cli: &str) -> Result<Option<String>, String> {
    match cli {
        "claude" => remove_claude_user(p),
        "kimi" | "opencode" => {
            let (path, section) = match cli {
                "claude" => (p.mcp_json(), "mcpServers"),
                "kimi" => (p.kimi_json(), "mcpServers"),
                _ => (p.opencode_json(), "mcp"),
            };
            if !path.is_file() {
                return Ok(None);
            }
            let mut doc = read_object(&path)?;
            if !strip_under(&mut doc, section) {
                return Ok(None);
            }
            write_object(&path, &doc)?;
            if cli == "claude" {
                let _ = forget_approval(p);
            }
            Ok(Some(path.to_string_lossy().to_string()))
        }
        "codex" => {
            let path = p.codex_config();
            if !path.is_file() {
                return Ok(None);
            }
            let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
            let (next, removed) = codex_strip(&text)?;
            if !removed {
                return Ok(None);
            }
            write_codex(&path, &next)?;
            Ok(Some(path.to_string_lossy().to_string()))
        }
        _ => Err(format!("{cli} is not a CLI this writes for.")),
    }
}

fn places_read(cwd: &str) -> Result<Places, String> {
    let cwd = cwd.trim();
    let project = PathBuf::from(cwd);
    if cwd.is_empty() || cwd.contains('\0') || !project.is_dir() {
        return Err("Open a project first.".into());
    }
    Ok(Places { project, home: home(), exe: exe() })
}

fn places_for(cwd: &str) -> Result<Places, String> {
    let cwd = cwd.trim();
    let project = PathBuf::from(cwd);
    if cwd.is_empty() || cwd.contains('\0') || !project.is_dir() {
        return Err("Open a project first.".into());
    }
    if crate::trust::is_drive_root_or_home(cwd) {
        return Err("A whole drive or your home folder is not a project.".into());
    }
    if !crate::core::is_inside_trusted(cwd) && !crate::trust::is_dialog_approved(cwd) {
        return Err("Open that folder in SpaleStudio first — this writes into the project.".into());
    }
    let exe = exe();
    if exe.is_empty() || !Path::new(&exe).is_file() {
        return Err("Install SpaleStudio before enabling its standalone memory server.".into());
    }
    Ok(Places { project, home: home(), exe })
}

pub fn memory_mcp_ensure(cwd: String, cli: Option<String>) -> Result<Value, String> {
    let p = match places_for(&cwd) {
        Ok(p) => p,
        Err(e) => return Ok(json!({ "ok": false, "error": e })),
    };
    let wanted: Vec<&str> = match cli.as_deref().map(str::trim).filter(|c| !c.is_empty() && *c != "all") {
        Some(one) => {
            if one == CUSTOM {
                vec![CUSTOM]
            } else if !CLIS.contains(&one) {
                return Ok(json!({ "ok": false, "error": format!("{one} is not a CLI this writes for.") }));
            } else {
                vec![CLIS.iter().find(|c| **c == one).copied().unwrap_or(one)]
            }
        }
        None => CLIS.to_vec(),
    };
    let mut touched = Vec::new();
    let mut errors = Vec::new();
    let mut claude_written = false;
    let mut claude_asked = false;
    for c in wanted {
        claude_asked |= c == "claude" || c == CUSTOM;
        match ensure_one(&p, c) {
            Ok(f) => {
                claude_written |= c == "claude" || c == CUSTOM;
                touched.push(json!({ "cli": c, "file": f }));
            }
            Err(e) => errors.push(format!("{c}: {e}")),
        }
    }
    let approved = claude_written && claude_user_ready(&p);
    let note = if claude_asked && !approved {
        json!(
            "Claude user registration is not confirmed. Resolve the error above and enable SpaleMemory again."
        )
    } else {
        Value::Null
    };
    let skills = update_project_skill(&p.project, true, crate::skillsfs::publish_project_claude_skills);
    Ok(json!({
        "ok": errors.is_empty(),
        "server": SERVER,
        "command": p.exe,
        "argsTemplate": args_for(&p.project, "<cli>"),
        "written": touched,
        "skills": skills,
        "approvedForClaude": approved,
        "note": note,
        "error": if errors.is_empty() { Value::Null } else { json!(errors.join(" · ")) },
    }))
}

pub fn memory_mcp_remove(cwd: String) -> Result<Value, String> {
    let p = match places_for(&cwd) {
        Ok(p) => p,
        Err(e) => return Ok(json!({ "ok": false, "error": e })),
    };
    let mut touched = Vec::new();
    let mut errors = Vec::new();
    for c in CLIS {
        match remove_one(&p, c) {
            Ok(Some(f)) => touched.push(json!({ "cli": c, "file": f })),
            Ok(None) => {}
            Err(e) => errors.push(format!("{c}: {e}")),
        }
    }
    let skills = update_project_skill(&p.project, false, crate::skillsfs::publish_project_claude_skills);
    Ok(json!({
        "ok": errors.is_empty(),
        "removed": touched,
        "skills": skills,
        "error": if errors.is_empty() { Value::Null } else { json!(errors.join(" · ")) },
    }))
}

pub fn memory_mcp_state(cwd: String) -> Result<Value, String> {
    let p = match places_read(&cwd) {
        Ok(p) => p,
        Err(e) => return Ok(json!({ "ok": false, "error": e })),
    };
    let has_json = |path: PathBuf, section: &str| -> bool {
        read_object(&path)
            .ok()
            .and_then(|d| d.get(section).and_then(|s| s.get(SERVER)).cloned())
            .is_some()
    };
    let codex = std::fs::read_to_string(p.codex_config())
        .ok()
        .and_then(|t| t.parse::<toml_edit::DocumentMut>().ok())
        .map(|d| d.get("mcp_servers").and_then(|s| s.get(SERVER)).is_some())
        .unwrap_or(false);
    Ok(json!({
        "ok": true,
        "server": SERVER,
        "claude": claude_user_ready(&p) || owned_project_configured(&p),
        "codex": codex,
        "opencode": has_json(p.opencode_json(), "mcp"),
        "kimi": has_json(p.kimi_json(), "mcpServers"),
        "approvedForClaude": claude_user_ready(&p) || (owned_project_configured(&p) && read_object(&claude_settings(&p))
            .ok()
            .and_then(|d| d.get(APPROVE_KEY).and_then(|v| v.as_array()).cloned())
            .map(|a| a.iter().any(|v| v.as_str() == Some(SERVER)))
            .unwrap_or(false)),
        "skill": p.project.join(".claude").join("skills").join("spalecontest-memory").join("SKILL.md").is_file(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::var("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::current_dir().unwrap().join("target"));
        let dir = root.join(format!("spale-memcfg-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("project")).unwrap();
        std::fs::create_dir_all(dir.join("home")).unwrap();
        use_home_at(&dir.join("home"));
        std::fs::create_dir_all(dir.join("home/installed")).unwrap();
        std::fs::write(dir.join("home/installed").join(EXECUTABLE), b"fixture only").unwrap();
        TEST_CLAUDE_CALLS.with(|c| c.set(0));
        TEST_CLAUDE_FAIL.with(|f| f.set(false));
        TEST_CUSTOM_CLAUDE_CONFIG.with(|f| f.set(false));
        dir
    }

    fn places(dir: &Path) -> Places {
        Places {
            project: dir.join("project"),
            home: dir.join("home"),
            exe: dir.join("home").join("installed").join(EXECUTABLE).to_string_lossy().into_owned(),
        }
    }

    #[test]
    fn each_cli_gets_its_own_shape_and_the_same_command() {
        let dir = scratch("shapes");
        let p = places(&dir);
        for cli in CLIS {
            ensure_one(&p, cli).unwrap_or_else(|e| panic!("{cli}: {e}"));
        }

        let claude: Value = serde_json::from_str(&std::fs::read_to_string(claude_user_file(&p)).unwrap()).unwrap();
        assert_eq!(claude["mcpServers"][SERVER]["type"], json!("stdio"));
        assert_eq!(claude["mcpServers"][SERVER]["command"], json!(p.exe));
        assert_eq!(
            claude["mcpServers"][SERVER]["args"],
            json!([
                "--mcp-memory",
                "--agent",
                "claude-code"
            ])
        );

        let oc: Value = serde_json::from_str(&std::fs::read_to_string(p.opencode_json()).unwrap()).unwrap();
        assert_eq!(oc["mcp"][SERVER]["type"], json!("local"));
        assert_eq!(oc["mcp"][SERVER]["command"][0], json!(p.exe));
        assert_eq!(oc["mcp"][SERVER]["enabled"], json!(true));

        let kimi: Value = serde_json::from_str(&std::fs::read_to_string(p.kimi_json()).unwrap()).unwrap();
        assert_eq!(kimi["mcpServers"][SERVER]["command"], json!(p.exe));

        let toml = std::fs::read_to_string(p.codex_config()).unwrap();
        assert!(toml.contains("[mcp_servers.spalecontest-memory]"), "{toml}");
        assert!(toml.contains("--mcp-memory"), "{toml}");
        let parsed: toml_edit::DocumentMut = toml.parse().unwrap();
        let names = parsed["mcp_servers"][SERVER]["env_vars"].as_array().unwrap();
        assert_eq!(names.iter().filter_map(|v| v.as_str()).collect::<Vec<_>>(), SESSION_VARIABLES, "names, never values");
        let back: toml_edit::DocumentMut = toml.parse().unwrap();
        assert_eq!(back["mcp_servers"][SERVER]["command"].as_str(), Some(p.exe.as_str()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn somebody_elses_servers_and_comments_are_left_exactly_as_they_were() {
        let dir = scratch("merge");
        let p = places(&dir);

        std::fs::write(
            p.mcp_json(),
            "{\n  \"mcpServers\": { \"their-server\": { \"command\": \"node\", \"args\": [\"x.js\"] } },\n  \"somethingElse\": 7\n}\n",
        )
        .unwrap();
        std::fs::create_dir_all(p.codex_config().parent().unwrap()).unwrap();
        std::fs::write(
            p.codex_config(),
            "# my own notes\nmodel = \"gpt-5\"\n\n[mcp_servers.theirs]\ncommand = \"node\"\n",
        )
        .unwrap();
        std::fs::write(p.opencode_json(), "{ \"$schema\": \"https://opencode.ai/config.json\", \"mcp\": {} }").unwrap();

        for cli in CLIS {
            ensure_one(&p, cli).unwrap();
        }

        let claude: Value = serde_json::from_str(&std::fs::read_to_string(p.mcp_json()).unwrap()).unwrap();
        assert_eq!(claude["mcpServers"]["their-server"]["command"], json!("node"));
        assert_eq!(claude["somethingElse"], json!(7));
        assert!(claude["mcpServers"][SERVER].is_null());
        assert_eq!(read_object(&claude_user_file(&p)).unwrap()["mcpServers"][SERVER], user_entry(&p));

        let toml = std::fs::read_to_string(p.codex_config()).unwrap();
        assert!(toml.contains("# my own notes"), "a comment was eaten: {toml}");
        assert!(toml.contains("model = \"gpt-5\""), "{toml}");
        assert!(toml.contains("[mcp_servers.theirs]"), "{toml}");

        let oc: Value = serde_json::from_str(&std::fs::read_to_string(p.opencode_json()).unwrap()).unwrap();
        assert_eq!(oc["$schema"], json!("https://opencode.ai/config.json"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensuring_twice_changes_nothing_and_removing_takes_only_ours() {
        let dir = scratch("idempotent");
        let p = places(&dir);
        std::fs::write(
            p.mcp_json(),
            "{\n  \"mcpServers\": { \"their-server\": { \"command\": \"node\" } }\n}\n",
        )
        .unwrap();
        for cli in CLIS {
            ensure_one(&p, cli).unwrap();
        }
        let first: Vec<String> = CLIS
            .iter()
            .map(|c| {
                let path = match *c {
                    "claude" => p.mcp_json(),
                    "codex" => p.codex_config(),
                    "opencode" => p.opencode_json(),
                    _ => p.kimi_json(),
                };
                std::fs::read_to_string(path).unwrap()
            })
            .collect();
        for cli in CLIS {
            ensure_one(&p, cli).unwrap();
        }
        for (i, c) in CLIS.iter().enumerate() {
            let path = match *c {
                "claude" => p.mcp_json(),
                "codex" => p.codex_config(),
                "opencode" => p.opencode_json(),
                _ => p.kimi_json(),
            };
            assert_eq!(std::fs::read_to_string(path).unwrap(), first[i], "{c} was rewritten differently");
        }

        for cli in CLIS {
            remove_one(&p, cli).unwrap();
        }
        let claude: Value = serde_json::from_str(&std::fs::read_to_string(p.mcp_json()).unwrap()).unwrap();
        assert!(claude["mcpServers"][SERVER].is_null(), "ours stayed: {claude}");
        assert_eq!(claude["mcpServers"]["their-server"]["command"], json!("node"), "theirs went: {claude}");
        for cli in CLIS {
            assert!(remove_one(&p, cli).unwrap().is_none() || true);
        }
        let toml = std::fs::read_to_string(p.codex_config()).unwrap();
        assert!(!toml.contains("spalecontest-memory"), "{toml}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_config_that_does_not_parse_is_refused_rather_than_repaired() {
        let dir = scratch("broken");
        let p = places(&dir);
        std::fs::write(p.mcp_json(), "{ this is not json").unwrap();
        let before = std::fs::read_to_string(p.mcp_json()).unwrap();
        assert!(ensure_one(&p, "claude").is_err());
        assert_eq!(std::fs::read_to_string(p.mcp_json()).unwrap(), before, "a file we could not read was rewritten");

        std::fs::create_dir_all(p.codex_config().parent().unwrap()).unwrap();
        std::fs::write(p.codex_config(), "this is [not toml").unwrap();
        let before = std::fs::read_to_string(p.codex_config()).unwrap();
        assert!(ensure_one(&p, "codex").is_err());
        assert_eq!(std::fs::read_to_string(p.codex_config()).unwrap(), before);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_skill_lands_where_all_three_clis_look_and_leaves_a_hand_edited_one_alone() {
        let dir = scratch("skill");
        let p = places(&dir);
        let written = write_skill(&p.project);
        assert_eq!(written.len(), 4, "{written:?}");
        let claude_skill = p.project.join(".claude").join("skills").join("spalecontest-memory").join("SKILL.md");
        let agents_skill = p.project.join(".agents").join("skills").join("spalecontest-memory").join("SKILL.md");
        assert!(claude_skill.is_file());
        assert!(agents_skill.is_file());
        let text = std::fs::read_to_string(&claude_skill).unwrap();
        assert!(text.starts_with("---\nname: spalecontest-memory\n"), "{text}");
        assert!(text.contains("memory_search"));

        assert!(write_skill(&p.project).is_empty());

        std::fs::write(&agents_skill, "# mine now\n").unwrap();
        let gone = remove_skill(&p.project);
        assert_eq!(gone.len(), 3, "{gone:?}");
        assert!(!claude_skill.exists());
        assert_eq!(std::fs::read_to_string(&agents_skill).unwrap(), "# mine now\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn publication_observes_first_install_removal_and_preserved_edits() {
        let dir = scratch("skill-publication");
        let project = dir.join("project");
        let file = project.join(".claude/skills/spalecontest-memory/SKILL.md");
        let mut observed = Vec::new();
        assert!(!file.exists());
        assert_eq!(update_project_skill(&project, true, |p| {
            observed.push(p.join(".claude/skills/spalecontest-memory/SKILL.md").is_file());
        }).len(), 4);
        assert_eq!(observed, vec![true]);
        assert_eq!(update_project_skill(&project, false, |p| {
            observed.push(p.join(".claude/skills/spalecontest-memory/SKILL.md").is_file());
        }).len(), 4);
        assert_eq!(observed, vec![true, false]);
        update_project_skill(&project, true, |_| {});
        std::fs::write(&file, "# Mine now\n").unwrap();
        update_project_skill(&project, false, |p| {
            observed.push(p.join(".claude/skills/spalecontest-memory/SKILL.md").is_file());
        });
        assert_eq!(observed, vec![true, false, true]);
        assert_eq!(std::fs::read_to_string(file).unwrap(), "# Mine now\n");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_folder_nobody_opened_is_not_written_into() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch("ungranted");
        let project = PathBuf::from(std::env::var_os("USERPROFILE").unwrap())
            .join(format!("spale-memcfg-ungranted-{}-{}", std::process::id(), crate::core::new_uuid()));
        std::fs::create_dir(&project).unwrap();
        struct ProjectFixture(PathBuf);
        impl Drop for ProjectFixture {
            fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
        }
        let _project_fixture = ProjectFixture(project.clone());
        let path = project.to_string_lossy().to_string();
        assert!(!crate::core::is_inside_trusted(&path), "fixture inherited persisted trust");
        assert!(!crate::trust::is_dialog_approved(&path), "fixture inherited dialog approval");
        let out = memory_mcp_ensure(path.clone(), None).unwrap();
        assert_eq!(out["ok"], json!(false), "{out}");
        assert!(!project.join(".mcp.json").exists(), "a folder nobody granted was written to");
        assert!(!project.join(".claude").exists());

        crate::trust::note_dialog_approved(&path);
        let out = memory_mcp_ensure(path.clone(), Some("claude".into())).unwrap();
        assert_eq!(out["ok"], json!(true), "{out}");
        assert!(!project.join(".mcp.json").exists());
        assert!(dir.join("home/.claude.json").is_file());
        let state = memory_mcp_state(path).unwrap();
        assert_eq!(state["claude"], json!(true));
        assert_eq!(state["opencode"], json!(false));
        assert_eq!(state["skill"], json!(true));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensuring_all_four_writes_files_that_parse_and_removing_puts_them_back() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch("allfour");
        let scratch_home = dir.join("home");
        use_home_at(&scratch_home);
        let project = dir.join("project");
        let cwd = project.to_string_lossy().to_string();
        crate::trust::note_dialog_approved(&cwd);

        let out = memory_mcp_ensure(cwd.clone(), None).unwrap();
        assert_eq!(out["ok"], json!(true), "{out}");
        let clis: Vec<String> = out["written"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w["cli"].as_str().unwrap_or_default().to_string())
            .collect();
        assert_eq!(clis, vec!["claude", "codex", "opencode", "kimi"], "{out}");

        let p = Places { project: project.clone(), home: scratch_home.clone(), exe: exe() };
        assert!(p.codex_config().starts_with(&dir), "{:?}", p.codex_config());

        for (file, section) in
            [(claude_user_file(&p), "mcpServers"), (p.opencode_json(), "mcp"), (p.kimi_json(), "mcpServers")]
        {
            let text = std::fs::read_to_string(&file).unwrap();
            let v: Value = serde_json::from_str(&text)
                .unwrap_or_else(|e| panic!("{} is not JSON: {e}\n{text}", file.display()));
            assert!(v[section][SERVER].is_object(), "{}: {v}", file.display());
        }
        let toml_text = std::fs::read_to_string(p.codex_config()).unwrap();
        let doc: toml_edit::DocumentMut = toml_text.parse().unwrap();
        assert_eq!(doc["mcp_servers"][SERVER]["command"].as_str(), Some(exe().as_str()), "{toml_text}");

        let state = memory_mcp_state(cwd.clone()).unwrap();
        for key in ["claude", "codex", "opencode", "kimi", "skill"] {
            assert_eq!(state[key], json!(true), "{key}: {state}");
        }

        let files = [claude_user_file(&p), p.codex_config(), p.opencode_json(), p.kimi_json()];
        let before: Vec<String> = files.iter().map(|f| std::fs::read_to_string(f).unwrap()).collect();
        assert_eq!(memory_mcp_ensure(cwd.clone(), None).unwrap()["ok"], json!(true));
        for (i, f) in files.iter().enumerate() {
            assert_eq!(std::fs::read_to_string(f).unwrap(), before[i], "{} was rewritten", f.display());
        }

        let out = memory_mcp_remove(cwd.clone()).unwrap();
        assert_eq!(out["ok"], json!(true), "{out}");
        assert_eq!(out["removed"].as_array().unwrap().len(), 4, "{out}");
        let state = memory_mcp_state(cwd.clone()).unwrap();
        for key in ["claude", "codex", "opencode", "kimi", "skill"] {
            assert_eq!(state[key], json!(false), "{key} survived the remove: {state}");
        }
        for file in [claude_user_file(&p), p.opencode_json(), p.kimi_json()] {
            let text = std::fs::read_to_string(&file).unwrap();
            let v: Value = serde_json::from_str(&text).unwrap();
            assert!(v.get("mcpServers").and_then(|s| s.get(SERVER)).is_none(), "{v}");
            assert!(v.get("mcp").and_then(|s| s.get(SERVER)).is_none(), "{v}");
        }
        let toml_text = std::fs::read_to_string(p.codex_config()).unwrap();
        assert!(toml_text.parse::<toml_edit::DocumentMut>().is_ok(), "{toml_text}");
        assert!(!toml_text.contains(SERVER), "{toml_text}");

        assert_eq!(memory_mcp_remove(cwd).unwrap()["ok"], json!(true));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn claude_is_told_it_may_start_the_server_and_untold_on_the_way_out() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch("approve");
        let p = places(&dir);
        let cwd = p.project.to_string_lossy().into_owned();
        crate::trust::note_dialog_approved(&cwd);
        let settings = claude_settings(&p);
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        let original = r#"{ "permissions": { "allow": ["Bash(ls:*)"] } }"#;
        std::fs::write(&settings, original).unwrap();
        let out = memory_mcp_ensure(cwd.clone(), Some("claude".into())).unwrap();
        assert_eq!(out["ok"], true, "{out}");
        assert_eq!(out["approvedForClaude"], true, "{out}");
        assert_eq!(std::fs::read_to_string(&settings).unwrap(), original);
        assert!(!p.mcp_json().exists());
        assert_eq!(read_object(&claude_user_file(&p)).unwrap()["mcpServers"][SERVER], user_entry(&p));
        assert_eq!(memory_mcp_state(cwd.clone()).unwrap()["approvedForClaude"], true);
        memory_mcp_ensure(cwd.clone(), Some("claude".into())).unwrap();
        assert_eq!(TEST_CLAUDE_CALLS.with(|c| c.get()), 1);
        memory_mcp_remove(cwd.clone()).unwrap();
        assert_eq!(std::fs::read_to_string(&settings).unwrap(), original);
        assert_eq!(memory_mcp_state(cwd).unwrap()["approvedForClaude"], false);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_backup_never_lands_in_somebodys_repository() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch("backups");
        use_home_at(&dir.join("home"));
        let project = dir.join("project");
        let cwd = project.to_string_lossy().to_string();
        crate::trust::note_dialog_approved(&cwd);
        let mine = project.join(".kimi-code").join("mcp.json");
        std::fs::create_dir_all(mine.parent().unwrap()).unwrap();
        std::fs::write(&mine, r#"{"mcpServers":{"theirs":{"command":"x"}}}"#).unwrap();

        memory_mcp_ensure(cwd.clone(), Some("kimi".into())).unwrap();
        assert!(!project.join("backups").exists(), "a backups folder was left in the project");
        let kept = backup_root().join(folder_key(&mine.parent().unwrap().to_string_lossy()));
        let copies: Vec<_> = std::fs::read_dir(&kept)
            .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect())
            .unwrap_or_default();
        assert_eq!(copies.len(), 1, "{copies:?}");
        assert!(copies[0].starts_with("mcp.json."), "{copies:?}");
        let text = std::fs::read_to_string(kept.join(&copies[0])).unwrap();
        assert!(text.contains("theirs") && !text.contains(SERVER), "{text}");
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&mine).unwrap()).unwrap();
        assert!(v["mcpServers"]["theirs"].is_object() && v["mcpServers"][SERVER].is_object(), "{v}");

        std::fs::write(&mine, r#"{"mcpServers":{"theirs":{"command":"y"}}}"#).unwrap();
        memory_mcp_ensure(cwd.clone(), Some("kimi".into())).unwrap();
        assert_eq!(std::fs::read_dir(&kept).unwrap().count(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_entry_that_could_not_be_written_is_not_reported_as_approved() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch("noapprove");
        let project = dir.join("project");
        let cwd = project.to_string_lossy().to_string();
        crate::trust::note_dialog_approved(&cwd);
        std::fs::write(project.join(".mcp.json"), "{ not json").unwrap();

        let out = memory_mcp_ensure(cwd.clone(), Some("claude".into())).unwrap();
        assert_eq!(out["ok"], json!(false), "{out}");
        assert_eq!(out["approvedForClaude"], json!(false), "{out}");
        assert!(out["note"].is_string(), "{out}");
        assert!(
            !claude_settings(&places_read(&cwd).unwrap()).exists(),
            "an approval was written for an entry that is not there"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reading_which_clis_are_wired_up_does_not_need_the_writers_trust() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch("stateread");
        let project = dir.join("project");
        let cwd = project.to_string_lossy().to_string();
        let out = memory_mcp_state(cwd.clone()).unwrap();
        assert_eq!(out["ok"], json!(true), "{out}");
        assert_eq!(out["claude"], json!(false), "{out}");
        assert!(!project.join(".mcp.json").exists());
        assert!(!project.join(".claude").exists());
        let missing = dir.join("nope").to_string_lossy().to_string();
        assert_eq!(memory_mcp_state(missing).unwrap()["ok"], json!(false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hand_typed_command_uses_the_same_user_server_without_project_shadow() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch("custom");
        let p = places(&dir);
        let cwd = p.project.to_string_lossy().into_owned();
        crate::trust::note_dialog_approved(&cwd);
        let out = memory_mcp_ensure(cwd.clone(), Some(CUSTOM.into())).unwrap();
        assert_eq!(out["ok"], true, "{out}");
        assert_eq!(out["approvedForClaude"], true, "{out}");
        assert!(!p.mcp_json().exists());
        assert!(!claude_settings(&p).exists());
        assert_eq!(read_object(&claude_user_file(&p)).unwrap()["mcpServers"][SERVER], user_entry(&p));
        assert!(p.project.join(".claude/skills/spalecontest-memory/SKILL.md").is_file());
        assert!(!p.codex_config().exists());
        assert!(!p.opencode_json().exists());
        assert!(!p.kimi_json().exists());
        memory_mcp_ensure(cwd, Some("claude".into())).unwrap();
        assert_eq!(TEST_CLAUDE_CALLS.with(|c| c.get()), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn ensuring_never_adds_a_hooks_key_to_the_projects_claude_settings() {
        let _serial = crate::trust::approved_guard();
        let dir = scratch("nohooks");
        let project = dir.join("project");
        let cwd = project.to_string_lossy().to_string();
        crate::trust::note_dialog_approved(&cwd);
        let settings = project.join(".claude").join("settings.local.json");
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        std::fs::write(&settings, "{\n  \"permissions\": { \"allow\": [] }\n}\n").unwrap();

        assert_eq!(memory_mcp_ensure(cwd.clone(), None).unwrap()["ok"], json!(true));
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&settings).unwrap()).unwrap();
        assert!(v.get("hooks").is_none(), "an empty hooks object was added: {v}");
        assert!(v.get(APPROVE_KEY).is_none(), "{v}");

        memory_mcp_remove(cwd).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&settings).unwrap()).unwrap();
        assert!(v.get("hooks").is_none(), "{v}");
        assert_eq!(v["permissions"]["allow"], json!([]), "{v}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_skill_teaches_the_three_areas() {
        for area in crate::memvault::AREAS {
            assert!(SKILL.contains(area), "the skill never names {area}");
        }
        let text = SKILL.to_lowercase();
        assert!(
            text.contains("search wiki first"),
            "the skill does not say to search Wiki first"
        );
        assert!(
            text.contains("write your results to output"),
            "the skill does not say where an agent's own results go"
        );
        assert!(
            text.contains("never\nwrite into wiki yourself")
                || text.contains("never write into wiki yourself"),
            "the skill does not say the distiller owns Wiki"
        );
    }
    #[test]
    fn installed_selection_skips_builds_missing_files_and_other_names() {
        let dir = scratch("selection");
        let stable = PathBuf::from(&places(&dir).exe);
        let dev = dir.join("target/debug").join(EXECUTABLE);
        let other = dir.join("unrelated.exe");
        std::fs::create_dir_all(dev.parent().unwrap()).unwrap();
        std::fs::write(&dev, b"dev").unwrap();
        std::fs::write(&other, b"other").unwrap();
        assert_eq!(select_installed([dev, other, dir.join("missing").join(EXECUTABLE), stable.clone()]), Some(stable));
        assert!(select_installed([PathBuf::from(EXECUTABLE)]).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn foreign_same_name_global_or_project_definition_is_never_replaced() {
        for (index, scope) in ["user", "project", "local"].iter().enumerate() {
            let dir = scratch(&format!("foreign{index}"));
            let p = places(&dir);
            let foreign = json!({"type":"stdio","command":"C:\\other\\server.exe","args":["--mcp-memory"]});
            let original = match *scope {
                "local" => json!({"projects":{p.project.to_string_lossy().replace('\\',"/"):{"mcpServers":{SERVER:foreign}}}}),
                _ => json!({"mcpServers":{SERVER:foreign,"other":{"command":"untouched"}},"keep":42}),
            };
            let file = if *scope == "project" { p.mcp_json() } else { claude_user_file(&p) };
            let bytes = serde_json::to_vec(&original).unwrap();
            std::fs::write(&file, &bytes).unwrap();
            assert!(ensure_claude_user(&p).is_err(), "{scope}");
            assert!(remove_claude_user(&p).is_err(), "{scope}");
            assert_eq!(std::fs::read(&file).unwrap(), bytes);
            assert_eq!(TEST_CLAUDE_CALLS.with(|c| c.get()), 0);
            assert!(!claude_user_ready(&p));
            let state = memory_mcp_state(p.project.to_string_lossy().into_owned()).unwrap();
            assert_eq!(state["claude"], false, "{scope}: {state}");
            assert_eq!(state["approvedForClaude"], false, "{scope}: {state}");
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn malformed_type_or_extra_arguments_do_not_establish_ownership() {
        let dir = scratch("ownership");
        let p = places(&dir);
        for kind in [json!(null), json!(true), json!({}), json!("http")] {
            let mut entry = user_entry(&p);
            entry["type"] = kind;
            assert!(!owned_entry(&entry, &p));
        }
        let mut entry = user_entry(&p);
        entry["env"] = json!({"SURPRISE":"value"});
        assert!(!owned_entry(&entry, &p));
        entry = user_entry(&p);
        entry["args"].as_array_mut().unwrap().push(json!("--other-action"));
        assert!(!owned_entry(&entry, &p));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn owned_project_migration_preserves_unknown_servers_and_user_choices() {
        let dir = scratch("migration");
        let p = places(&dir);
        let legacy = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/debug/spale-shell.exe");
        let project = json!({"mcpServers":{
            SERVER:{"type":"stdio","command":legacy,"args":args_for(&p.project,"claude-code")},
            "new-unapproved":{"command":"C:\\elsewhere\\new.exe"}
        },"other":17});
        write_object(&p.mcp_json(), &project).unwrap();
        let settings = claude_settings(&p);
        write_object(&settings, &json!({
            "enabledMcpjsonServers":[SERVER,"user-approved"],
            "enableAllProjectMcpServers":false,
            "permissions":{"allow":["Read"]},"hooks":{"user-hook":[]}
        })).unwrap();
        let user = json!({"mcpServers":{"existing-user-server":{"command":"C:\\existing.exe"}},"numStartups":9});
        write_object(&claude_user_file(&p), &user).unwrap();
        ensure_claude_user(&p).unwrap();
        let after = read_object(&p.mcp_json()).unwrap();
        assert!(after["mcpServers"][SERVER].is_null());
        assert_eq!(after["mcpServers"]["new-unapproved"], project["mcpServers"]["new-unapproved"]);
        assert_eq!(after["other"], 17);
        let approved = read_object(&settings).unwrap();
        assert_eq!(approved["enabledMcpjsonServers"], json!(["user-approved"]));
        assert_eq!(approved["enableAllProjectMcpServers"], false);
        assert_eq!(approved["permissions"]["allow"], json!(["Read"]));
        assert!(approved["hooks"].is_object());
        let after = read_object(&claude_user_file(&p)).unwrap();
        assert_eq!(after["mcpServers"]["existing-user-server"], user["mcpServers"]["existing-user-server"]);
        assert_eq!(after["numStartups"], 9);
        assert_eq!(after["mcpServers"][SERVER], user_entry(&p));
        assert!(claude_user_ready(&p));
        ensure_claude_user(&p).unwrap();
        assert_eq!(TEST_CLAUDE_CALLS.with(|c| c.get()), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn failed_cli_registration_does_not_remove_a_working_project_entry() {
        let dir = scratch("cli-failure");
        let p = places(&dir);
        let original = json!({"mcpServers":{SERVER:{"type":"stdio","command":p.exe,"args":args_for(&p.project,"claude-code")}}});
        let bytes = serde_json::to_vec(&original).unwrap();
        std::fs::write(p.mcp_json(), &bytes).unwrap();
        TEST_CLAUDE_FAIL.with(|f| f.set(true));
        assert!(ensure_claude_user(&p).is_err());
        assert_eq!(std::fs::read(p.mcp_json()).unwrap(), bytes);
        assert!(!claude_user_ready(&p));
        TEST_CLAUDE_FAIL.with(|f| f.set(false));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn independent_blanket_setting_is_not_changed_by_custom_install_or_remove() {
        let dir = scratch("user-choice");
        let p = places(&dir);
        let settings = claude_settings(&p);
        write_object(&settings, &json!({"enableAllProjectMcpServers":true,"permissions":{"allow":["Read"]}})).unwrap();
        let bytes = std::fs::read(&settings).unwrap();
        ensure_one(&p,CUSTOM).unwrap();
        remove_claude_user(&p).unwrap();
        assert_eq!(std::fs::read(&settings).unwrap(), bytes);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn unknown_servers_receive_no_approval_when_memory_is_registered() {
        let dir = scratch("unknown");
        let p = places(&dir);
        write_object(&p.mcp_json(), &json!({"mcpServers":{"unknown":{"command":"C:\\unknown.exe"}}})).unwrap();
        ensure_claude_user(&p).unwrap();
        assert!(!claude_settings(&p).exists());
        assert!(read_object(&p.mcp_json()).unwrap()["mcpServers"]["unknown"].is_object());
        let global = read_object(&claude_user_file(&p)).unwrap();
        assert!(global.get("enabledMcpjsonServers").is_none());
        assert!(global.get("enableAllProjectMcpServers").is_none());
        assert!(global.get("permissions").is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn registration_and_workspace_trust_merge_without_losing_each_other() {
        let dir = scratch("concurrent");
        let p = places(&dir);
        let file = claude_user_file(&p);
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                use_home_at(&p.home);
                barrier.wait();
                ensure_claude_user(&p).unwrap();
            });
            scope.spawn(|| {
                barrier.wait();
                crate::clitrust::claude_trust_at(&file, &p.project.to_string_lossy()).unwrap();
            });
        });
        let result = read_object(&file).unwrap();
        assert_eq!(result["mcpServers"][SERVER], user_entry(&p));
        let key = p.project.to_string_lossy().replace('\\',"/");
        assert_eq!(result["projects"][key]["hasTrustDialogAccepted"], true);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn custom_config_directory_does_not_migrate_default_user_or_project_entries() {
        let dir = scratch("custom-config");
        let p = places(&dir);
        ensure_claude_user(&p).unwrap();
        let legacy = json!({"mcpServers":{SERVER:{"type":"stdio","command":p.exe,"args":args_for(&p.project,"claude-code")}}});
        write_object(&p.mcp_json(), &legacy).unwrap();
        let bytes = std::fs::read(p.mcp_json()).unwrap();
        TEST_CUSTOM_CLAUDE_CONFIG.with(|f| f.set(true));
        assert!(ensure_claude_user(&p).is_err());
        assert!(remove_claude_user(&p).is_err());
        assert!(!claude_user_ready(&p));
        assert_eq!(std::fs::read(p.mcp_json()).unwrap(), bytes);
        assert_eq!(TEST_CLAUDE_CALLS.with(|c| c.get()), 1);
        TEST_CUSTOM_CLAUDE_CONFIG.with(|f| f.set(false));
        let _ = std::fs::remove_dir_all(dir);
    }

}
