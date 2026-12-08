#![allow(non_snake_case)]

use crate::core;
use serde_json::{json, Map, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use sha2::{Digest, Sha256};
use std::sync::Mutex;

static CONFIG_WRITE_LOCK: Mutex<()> = Mutex::new(());

const SOURCE_TEMPLATE: &str = r#"{
  "_comment": "SpaleStudio MCP source of truth. Edit this file to manage every MCP server in one place — clicking 'Sync to all tools' in SpaleStudio writes this set into Claude Code, Cursor, Codex CLI, Cline and OpenCode. The format mirrors Claude Code's mcpServers object; you can paste examples from any MCP docs directly here.",
  "mcpServers": {}
}
"#;

fn home() -> PathBuf {
    PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
}

fn canonical_path() -> PathBuf {
    core::user_data_path().join("mcp.json")
}


#[derive(Clone, Copy, PartialEq)]
enum Shape {
    McpServers,
    OpenCode,
    CodexToml,
}

struct Tool {
    id: &'static str,
    display: &'static str,
    shape: Shape,
    path: PathBuf,
}

fn pick(candidates: Vec<PathBuf>) -> PathBuf {
    candidates
        .iter()
        .find(|p| p.exists())
        .cloned()
        .unwrap_or_else(|| candidates.into_iter().next().unwrap_or_default())
}

fn appdata() -> PathBuf {
    std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home().join("AppData").join("Roaming"))
}

fn tools() -> Vec<Tool> {
    let h = home();
    vec![
        Tool {
            id: "claude-code",
            display: "Claude Code",
            shape: Shape::McpServers,
            path: pick(vec![h.join(".claude.json")]),
        },
        Tool {
            id: "cursor",
            display: "Cursor",
            shape: Shape::McpServers,
            path: pick(vec![h.join(".cursor").join("mcp.json")]),
        },
        Tool {
            id: "codex",
            display: "Codex",
            shape: Shape::CodexToml,
            path: std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| h.join(".codex")).join("config.toml"),
        },
        Tool {
            id: "cline",
            display: "Cline",
            shape: Shape::McpServers,
            path: pick(vec![appdata()
                .join("Code")
                .join("User")
                .join("globalStorage")
                .join("saoudrizwan.claude-dev")
                .join("settings")
                .join("cline_mcp_settings.json")]),
        },
        Tool {
            id: "opencode",
            display: "OpenCode",
            shape: Shape::OpenCode,
            path: opencode_config_path(&h),
        },
    ]
}

fn opencode_config_path(h: &Path) -> PathBuf {
    if let Some(path) = std::env::var_os("OPENCODE_CONFIG").filter(|v| !v.is_empty()) {
        let path = PathBuf::from(path);
        if path.is_absolute() { return path; }
    }
    let config = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| h.join(".config"));
    pick(vec![config.join("opencode").join("opencode.jsonc"), config.join("opencode").join("opencode.json")])
}

fn tool_present(t: &Tool) -> bool {
    if t.path.exists() {
        return true;
    }
    let h = home();
    let (dirs, exes): (Vec<PathBuf>, &[&str]) = match t.id {
        "claude-code" => (vec![h.join(".claude")], &["claude"]),
        "cursor" => (vec![h.join(".cursor")], &["cursor", "cursor-agent"]),
        "codex" => (vec![h.join(".codex")], &["codex"]),
        "cline" => (vec![], &[]),
        "opencode" => (vec![appdata().join("opencode"), h.join(".config").join("opencode")], &["opencode"]),
        _ => (vec![], &[]),
    };
    if dirs.iter().any(|d| d.is_dir()) {
        return true;
    }
    let path = std::env::var("PATH").unwrap_or_default();
    exes.iter().any(|exe| {
        path.split(';').any(|d| [".exe", ".cmd", ".bat", ""].iter().any(|e| Path::new(d).join(format!("{exe}{e}")).exists()))
    })
}

fn tool_by_id(id: &str) -> Option<Tool> {
    tools().into_iter().find(|t| t.id == id)
}


pub(crate) fn strip_jsonc(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let b: Vec<char> = text.chars().collect();
    let mut i = 0;
    let mut in_str = false;
    while i < b.len() {
        let c = b[i];
        if in_str {
            out.push(c);
            if c == '\\' && i + 1 < b.len() { out.push(b[i + 1]); i += 2; continue; }
            if c == '"' { in_str = false; }
            i += 1; continue;
        }
        if c == '"' { in_str = true; out.push(c); i += 1; continue; }
        if c == '/' && i + 1 < b.len() && b[i + 1] == '/' { while i < b.len() && b[i] != '\n' { i += 1; } continue; }
        if c == '/' && i + 1 < b.len() && b[i + 1] == '*' { i += 2; while i + 1 < b.len() && !(b[i] == '*' && b[i + 1] == '/') { i += 1; } i += 2; continue; }
        if c == ',' {
            let mut j = i + 1;
            while j < b.len() && b[j].is_whitespace() { j += 1; }
            if j < b.len() && (b[j] == '}' || b[j] == ']') { i += 1; continue; }
        }
        out.push(c); i += 1;
    }
    out
}

fn read_json(path: &Path) -> Result<Option<Value>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    if text.trim().is_empty() {
        return Ok(Some(json!({})));
    }
    let text = text.trim_start_matches('\u{feff}');
    serde_json::from_str(&strip_jsonc(text))
        .map(Some)
        .map_err(|_| format!("{} is not valid JSON", path.display()))
}

fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| "Could not prepare an atomic configuration write")?;
    let suffix: String = nonce.iter().map(|b| format!("{b:02x}")).collect();
    let tmp = path.with_file_name(format!("{}.spalestudio-{suffix}.tmp", path.file_name().unwrap_or_default().to_string_lossy()));
    let result = (|| {
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
        drop(f);
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())
    })();
    if result.is_err() { let _ = std::fs::remove_file(&tmp); }
    result
}

fn back_up(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() { return Ok(None); }
    let name = path.file_name().ok_or("Invalid configuration path")?.to_string_lossy();
    let bak = path.with_file_name(format!("{name}.spalestudio.bak"));
    std::fs::copy(path, &bak).map_err(|_| "Could not back up the existing configuration; it was left unchanged".to_string())?;
    Ok(Some(bak.to_string_lossy().to_string()))
}

fn receipt_path(tool: &Tool) -> PathBuf {
    tool.path.with_file_name(format!("{}.spalestudio-owned.json", tool.path.file_name().unwrap_or_default().to_string_lossy()))
}

fn read_receipts(tool: &Tool) -> Result<Map<String, Value>, String> {
    match read_json(&receipt_path(tool))? {
        None => Ok(Map::new()),
        Some(Value::Object(map)) => Ok(map),
        Some(_) => Err("The plugin ownership record is invalid; existing entries were left unchanged".into()),
    }
}

fn save_receipts(tool: &Tool, receipts: &Map<String, Value>) -> Result<(), String> {
    write_atomic(&receipt_path(tool), &serde_json::to_string_pretty(receipts).map_err(|e| e.to_string())?)
        .map_err(|_| "Configuration was updated, but its ownership record could not be saved. Existing entries will be preserved.".into())
}

fn target_entries(tool: &Tool) -> Result<Map<String, Value>, String> {
    if tool.shape == Shape::CodexToml {
        if !tool.path.exists() { return Ok(Map::new()); }
        let text = std::fs::read_to_string(&tool.path).map_err(|e| e.to_string())?;
        let doc: toml_edit::DocumentMut = text.parse().map_err(|_| "The existing Codex configuration is not valid TOML")?;
        let Some(root) = doc.get("mcp_servers") else { return Ok(Map::new()) };
        let table = root.as_table_like().ok_or("`mcp_servers` is not a table")?;
        Ok(table.iter().map(|(name, entry)| (name.to_string(), Value::String(entry.to_string()))).collect())
    } else {
        let key = if tool.shape == Shape::OpenCode { "mcp" } else { "mcpServers" };
        match read_json(&tool.path)? {
            None => Ok(Map::new()),
            Some(Value::Object(doc)) => match doc.get(key) {
                None => Ok(Map::new()),
                Some(Value::Object(entries)) => Ok(entries.clone()),
                _ => Err(format!("`{key}` is not an object")),
            },
            _ => Err("The existing configuration is not a JSON object".into()),
        }
    }
}

fn entry_digest(entry: &Value) -> String {
    Sha256::digest(serde_json::to_vec(entry).unwrap_or_default()).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn receipt_matches(receipts: &Map<String, Value>, name: &str, entry: &Value) -> bool {
    receipts.get(name).and_then(Value::as_str).is_some_and(|digest| digest == entry_digest(entry))
}

fn str_of(v: Option<&Value>) -> Option<String> {
    v.and_then(|x| x.as_str()).map(|s| s.to_string())
}

fn strings_of(v: Option<&Value>) -> Vec<String> {
    v.and_then(|x| x.as_array())
        .map(|a| a.iter().filter_map(|i| i.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default()
}

fn map_of(v: Option<&Value>) -> Map<String, Value> {
    v.and_then(|x| x.as_object()).cloned().unwrap_or_default()
}

fn transport_of(entry: &Value) -> &'static str {
    match entry.get("type").and_then(|v| v.as_str()) {
        Some("http") | Some("streamable-http") => "http",
        Some("sse") => "sse",
        Some("stdio") => "stdio",
        _ => {
            if entry.get("command").is_some() {
                "stdio"
            } else if entry.get("url").is_some() {
                "http"
            } else {
                "stdio"
            }
        }
    }
}

fn fingerprint(entry: &Value) -> String {
    let t = transport_of(entry);
    if t == "stdio" {
        let cmd = str_of(entry.get("command")).unwrap_or_default();
        let args = strings_of(entry.get("args")).join("\u{1f}");
        let env = map_of(entry.get("env"));
        let mut keys: Vec<&String> = env.keys().collect();
        keys.sort();
        let env = keys
            .iter()
            .map(|k| format!("{}={}", k, env[*k].as_str().unwrap_or_default()))
            .collect::<Vec<_>>()
            .join("&");
        format!("stdio|{}|{}|{}", cmd, args, env)
    } else {
        let url = str_of(entry.get("url")).unwrap_or_default();
        let headers = map_of(entry.get("headers"));
        let mut keys: Vec<&String> = headers.keys().collect();
        keys.sort();
        let h = keys
            .iter()
            .map(|k| format!("{}={}", k, headers[*k].as_str().unwrap_or_default()))
            .collect::<Vec<_>>()
            .join("&");
        format!("{}|{}|{}", t, url, h)
    }
}


const SECRET_OPEN: &str = "${spale:secret:";

fn secret_ref_name(text: &str) -> Option<&str> {
    let text = text.strip_prefix("Bearer ").unwrap_or(text);
    let rest = text.strip_prefix(SECRET_OPEN)?;
    let name = rest.strip_suffix('}')?;
    if name.is_empty() || name.contains('}') {
        None
    } else {
        Some(name)
    }
}

fn has_secret_ref(entry: &Value) -> bool {
    ["env", "headers"].iter().any(|field| {
        map_of(entry.get(*field))
            .values()
            .any(|v| v.as_str().and_then(secret_ref_name).is_some())
    })
}

fn own_slot(server: &str) -> String {
    format!("pluginKey:{}", server)
}

fn resolve_with(
    server: &str,
    entry: &Value,
    lookup: &dyn Fn(&str) -> Option<String>,
) -> Result<Value, String> {
    let slot = own_slot(server);
    let mut out = entry.clone();
    for field in ["env", "headers"] {
        let Some(Value::Object(map)) = out.get_mut(field) else { continue };
        for (_, v) in map.iter_mut() {
            let Some(name) = v.as_str().and_then(secret_ref_name).map(String::from) else { continue };
            if name != slot {
                return Err(name);
            }
            if !approved_secret_destination(server, entry, field, &name) { return Err(name); }
            match lookup(&name) {
                Some(value) => *v = Value::String(format!("{}{}", approved_secret_prefix(server), value)),
                None => return Err(name),
            }
        }
    }
    Ok(out)
}

fn catalogue_plugin(server: &str) -> Option<Value> {
    let catalogue: Value = serde_json::from_str(include_str!("../../src/renderer/components/plugins/catalogue.json")).ok()?;
    catalogue.get("plugins")?.as_array()?.iter().find(|plugin| plugin.get("server").and_then(Value::as_str) == Some(server)).cloned()
}


fn setup_inputs(plugin: &Value) -> &[Value] {
    plugin.get("inputs").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

fn setup_value_valid(input: &Value, value: &str) -> bool {
    if value.is_empty() || value.len() > 2048 || value.trim() != value
        || value.chars().any(|c| c.is_control() || ";&|`$<>\"'!%^(){}*?".contains(c)) {
        return false;
    }
    match input.get("kind").and_then(Value::as_str) {
        Some("identifier") => value.len() <= 128
            && value.as_bytes()[0].is_ascii_alphanumeric()
            && value.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c)),
        Some("file") => {
            let path = Path::new(value);
            if !local_setup_path(path) || value.split(['/', '\\']).any(|part| part == "..") {
                return false;
            }
            setup_filename_valid(input, path)
        },
        _ => false,
    }
}

fn setup_filename_valid(input: &Value, path: &Path) -> bool {
    input.get("fileNames").and_then(Value::as_array).is_none_or(|names| {
        !names.is_empty() && path.file_name().and_then(|n| n.to_str()).is_some_and(|name| {
            names.iter().filter_map(Value::as_str).any(|allowed| {
                if cfg!(windows) { name.eq_ignore_ascii_case(allowed) } else { name == allowed }
            })
        })
    })
}

fn setup_file_exists(input: &Value, value: &str) -> bool {
    let Ok(resolved) = std::fs::canonicalize(value) else { return false };
    local_setup_path(&resolved) && resolved.is_file() && setup_filename_valid(input, &resolved)
}

fn local_setup_path(path: &Path) -> bool {
    if !path.is_absolute() { return false; }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(p))
            if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))) { return false; }
        let text = path.to_string_lossy();
        if text.matches(':').count() != 1 { return false; }
    }
    #[cfg(not(windows))]
    if path.to_string_lossy().starts_with("//") { return false; }
    true
}

fn setup_schema_allowed(plugin: &Value, input: &Value) -> bool {
    match input.get("target").and_then(Value::as_str) {
        Some("command") => plugin.get("id").and_then(Value::as_str) == Some("unity")
            && input.get("kind").and_then(Value::as_str) == Some("file")
            && input.get("fileNames") == Some(&json!(["relay_win.exe", "relay_mac_arm64", "relay_mac_x64", "relay_linux"])),
        Some("env") => matches!((plugin.get("id").and_then(Value::as_str), input.get("field").and_then(Value::as_str), input.get("kind").and_then(Value::as_str)),
            (Some("googleads"), Some("GOOGLE_PROJECT_ID"), Some("identifier"))
            | (Some("googleads"), Some("GOOGLE_APPLICATION_CREDENTIALS"), Some("file"))
            | (Some("quickbooks"), Some("QUICKBOOKS_TOKEN_STORE_PATH"), Some("file"))),
        _ => false,
    }
}

fn validate_setup_values(plugin: &Value, values: &Value) -> Result<(), String> {
    let Some(values) = values.as_object() else { return Err("Plugin setup must be an object.".into()) };
    let inputs = setup_inputs(plugin);
    if inputs.len() > 4 || values.len() != inputs.len()
        || values.keys().any(|id| !inputs.iter().any(|input| input.get("id").and_then(Value::as_str) == Some(id))) {
        return Err("Plugin setup contains missing or unknown fields.".into());
    }
    for input in inputs {
        let value = input.get("id").and_then(Value::as_str).and_then(|id| values.get(id)).and_then(Value::as_str);
        if !setup_schema_allowed(plugin, input) || !value.is_some_and(|value| setup_value_valid(input, value)
            && (input.get("kind").and_then(Value::as_str) != Some("file") || setup_file_exists(input, value))) {
            let label = input.get("label").and_then(Value::as_str).unwrap_or("Setup field");
            return Err(format!("{label} is invalid. Use the required identifier or an existing local file."));
        }
    }
    Ok(())
}

pub fn mcp_validate_plugin_setup(id: String, values: Value) -> Result<Value, String> {
    let catalogue: Value = serde_json::from_str(include_str!("../../src/renderer/components/plugins/catalogue.json"))
        .map_err(|_| "The plugin catalogue is unavailable.")?;
    let plugin = catalogue.get("plugins").and_then(Value::as_array)
        .and_then(|plugins| plugins.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(id.as_str())))
        .ok_or("This plugin is not in the bundled catalogue.")?;
    validate_setup_values(plugin, &values)?;
    Ok(json!({"ok": true}))
}

fn catalogue_transport_matches(plugin: &Value, entry: &Value) -> bool {
    let transport = &plugin["transport"];
    if transport.get("kind").and_then(Value::as_str) == Some("stdio") {
        let command_matches = if transport.get("launcher").and_then(Value::as_str) == Some("configured-host") {
            setup_inputs(plugin).iter().any(|input| input.get("target").and_then(Value::as_str) == Some("command")
                && setup_schema_allowed(plugin, input)
                && entry.get("command").and_then(Value::as_str).is_some_and(|v| setup_value_valid(input, v)))
        } else { entry.get("command") == transport.get("launcher") };
        transport_of(entry) == "stdio" && command_matches
            && entry.get("args") == transport.get("args")
            && map_of(entry.get("headers")).is_empty() && entry.get("url").is_none()
            && entry.as_object().is_some_and(|o| o.keys().all(|k| ["command", "args", "env", "enabled", "type"].contains(&k.as_str())))
    } else {
        transport_of(entry) != "stdio" && entry.get("url") == transport.get("url")
            && map_of(entry.get("env")).is_empty()
            && entry.as_object().is_some_and(|o| o.keys().all(|k| ["url", "headers", "enabled", "type"].contains(&k.as_str())))
    }
}

fn approved_setup_env(plugin: &Value, entry: &Value) -> Map<String, Value> {
    let mut approved = Map::new();
    if !catalogue_transport_matches(plugin, entry) { return approved; }
    let actual = map_of(entry.get("env"));
    for input in setup_inputs(plugin).iter().filter(|input| input.get("target").and_then(Value::as_str) == Some("env")) {
        let Some(field) = input.get("field").and_then(Value::as_str) else { continue };
        if let Some(value) = actual.get(field).filter(|v| setup_schema_allowed(plugin, input) && v.as_str().is_some_and(|v| setup_value_valid(input, v))) {
            approved.insert(field.into(), value.clone());
        }
    }
    for (field, value) in map_of(plugin["transport"].get("env")) {
        if plugin.get("id").and_then(Value::as_str) == Some("quickbooks")
            && ["QUICKBOOKS_DISABLE_WRITE", "QUICKBOOKS_DISABLE_UPDATE", "QUICKBOOKS_DISABLE_DELETE"].contains(&field.as_str())
            && value == json!("true") && actual.get(&field) == Some(&value) {
            approved.insert(field, value);
        }
    }
    approved
}

fn approved_secret_prefix(server: &str) -> String {
    catalogue_plugin(server).and_then(|p| p.get("key").and_then(|k| k.get("prefix")).and_then(Value::as_str).map(str::to_string)).unwrap_or_default()
}

fn approved_secret_destination(server: &str, entry: &Value, location: &str, secret: &str) -> bool {
    let Some(plugin) = catalogue_plugin(server) else { return false };
    let Some(key) = plugin.get("key") else { return false };
    let expected_location = if key.get("where").and_then(Value::as_str) == Some("header") { "headers" } else { "env" };
    if location != expected_location || key.get("name").and_then(Value::as_str) != Some(secret) { return false; }
    let Some(field) = key.get("field").and_then(Value::as_str) else { return false };
    let values = map_of(entry.get(location));
    let prefix = key.get("prefix").and_then(Value::as_str).unwrap_or("");
    if !prefix.is_empty() && !(prefix == "Bearer " && location == "headers" && field == "Authorization") { return false; }
    let reference = format!("{prefix}${{spale:secret:{secret}}}");
    let mut expected = if location == "env" { approved_setup_env(&plugin, entry) } else { Map::new() };
    let declared_env = setup_inputs(&plugin).iter().filter(|input| input.get("target").and_then(Value::as_str) == Some("env")).count()
        + map_of(plugin["transport"].get("env")).len();
    if expected.len() != declared_env { return false; }
    expected.insert(field.into(), json!(reference));
    values == expected && catalogue_transport_matches(&plugin, entry)
}

fn resolve_secrets(server: &str, entry: &Value) -> Result<Value, String> {
    resolve_with(server, entry, &|name| crate::secrets::value_of(name))
}

fn blank_secret_values(entry: &mut Value) {
    for field in ["env", "headers"] {
        let Some(Value::Object(map)) = entry.get_mut(field) else { continue };
        for (_, v) in map.iter_mut() {
            *v = Value::String(String::new());
        }
    }
}

fn redact_like_canonical(servers: &mut Map<String, Value>, canonical: &Map<String, Value>) {
    for (name, entry) in servers.iter_mut() {
        let setup = catalogue_plugin(name).map(|plugin| approved_setup_env(&plugin, entry)).unwrap_or_default();
        blank_secret_values(entry);
        if let Some(Value::Object(env)) = entry.get_mut("env") { env.extend(setup); }
        let Some(canon) = canonical.get(name) else { continue };
        for field in ["env", "headers"] {
            let canon_map = map_of(canon.get(field));
            if canon_map.is_empty() {
                continue;
            }
            let Some(Value::Object(map)) = entry.get_mut(field) else { continue };
            for (key, canon_value) in &canon_map {
                let Some(text) = canon_value.as_str() else { continue };
                if secret_ref_name(text).is_none() {
                    continue;
                }
                if let Some(slot) = map.get_mut(key) {
                    *slot = Value::String(text.to_string());
                }
            }
        }
    }
}

fn display_url(value: &str) -> String {
    let Ok(mut url) = url::Url::parse(value) else { return "[invalid URL]".into() };
    let _ = url.set_username("");
    let _ = url.set_password(None);
    url.set_query(None);
    url.set_fragment(None);
    url.to_string()
}

fn credential_option(name: &str) -> bool {
    let key = name.trim_matches(|c: char| c == '-' || c == '\'' || c == '"' || c == ':').to_ascii_lowercase().replace('_', "-");
    ["token", "access-token", "api-key", "apikey", "password", "secret", "client-secret", "authorization", "bearer", "header", "headers", "h"].contains(&key.as_str())
}

fn display_words(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut start = None;
    let mut quote = None;
    let mut escaped = false;
    for (offset, ch) in text.char_indices() {
        if start.is_none() {
            if ch.is_whitespace() { continue; }
            start = Some(offset);
        }
        if let Some(open) = quote {
            if escaped { escaped = false; }
            else if ch == '\\' { escaped = true; }
            else if ch == open { quote = None; }
        } else if ch == '\'' || ch == '"' { quote = Some(ch); }
        else if ch.is_whitespace() { spans.push((start.take().unwrap(), offset)); }
    }
    if let Some(start) = start { spans.push((start, text.len())); }
    spans
}

fn display_argument(text: &str, redact_next: &mut bool) -> String {
    if *redact_next { *redact_next = text.trim_matches(|c: char| c.is_whitespace() || c == '\'' || c == '"').eq_ignore_ascii_case("Bearer"); return "[redacted]".into(); }
    let mut output = String::new();
    let mut end = 0;
    for (start, stop) in display_words(text) {
        output.push_str(&text[end..start]);
        let word = &text[start..stop];
        let plain = word.trim_matches(|ch| ch == '\'' || ch == '"');
        if *redact_next {
            output.push_str("[redacted]");
            *redact_next = plain.eq_ignore_ascii_case("Bearer");
        } else if let Some((key, value)) = plain.split_once('=').filter(|(key, _)| credential_option(key)) {
            output.push_str(key);
            output.push_str("=[redacted]");
            *redact_next = value.to_ascii_lowercase().ends_with("bearer");
        } else if credential_option(plain) {
            output.push_str(word);
            *redact_next = true;
        } else if let Some((key, value)) = plain.split_once(':').filter(|(key, _)| credential_option(key)) {
            output.push_str(key);
            output.push_str(":[redacted]");
            *redact_next = value.eq_ignore_ascii_case("Bearer");
        } else if plain.starts_with("https://") || plain.starts_with("http://") {
            output.push_str(&display_url(plain));
        } else {
            output.push_str(word);
        }
        end = stop;
    }
    output.push_str(&text[end..]);
    output
}

fn display_entry(entry: &Value) -> Value {
    let mut visible = entry.clone();
    for field in ["env", "headers"] {
        if let Some(Value::Object(values)) = visible.get_mut(field) {
            for value in values.values_mut() {
                if value.as_str().and_then(secret_ref_name).is_none() { *value = json!(""); }
            }
        }
    }
    if let Some(url) = entry.get("url").and_then(Value::as_str) { visible["url"] = json!(display_url(url)); }
    let mut redact_next = false;
    if let Some(command) = entry.get("command").and_then(Value::as_str) {
        visible["command"] = json!(display_argument(command, &mut redact_next));
    }
    let args: Vec<String> = strings_of(entry.get("args")).iter().map(|arg| display_argument(arg, &mut redact_next)).collect();
    visible["args"] = json!(args);
    visible
}

fn server_view(name: &str, entry: &Value) -> Value {
    let mut visible = display_entry(entry);
    if let Some(plugin) = catalogue_plugin(name) {
        let setup = approved_setup_env(&plugin, entry);
        if let Some(Value::Object(env)) = visible.get_mut("env") { env.extend(setup); }
    }
    json!({
        "name": name,
        "enabled": visible.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
        "transport": transport_of(&visible),
        "command": visible.get("command").cloned().unwrap_or(Value::Null),
        "args": json!(strings_of(visible.get("args"))),
        "env": Value::Object(map_of(visible.get("env"))),
        "url": visible.get("url").cloned().unwrap_or(Value::Null),
        "headers": Value::Object(map_of(visible.get("headers"))),
        "fingerprint": fingerprint(&visible),
    })
}

fn views(servers: &Map<String, Value>) -> Vec<Value> {
    let mut names: Vec<&String> = servers.keys().collect();
    names.sort();
    names.iter().map(|n| server_view(n, &servers[*n])).collect()
}


fn read_canonical() -> Result<(PathBuf, bool, String, Option<String>, Map<String, Value>), String> {
    read_canonical_at(canonical_path())
}

fn read_canonical_at(path: PathBuf) -> Result<(PathBuf, bool, String, Option<String>, Map<String, Value>), String> {
    if !path.exists() {
        return Ok((path, false, String::new(), None, Map::new()));
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let parsed: Result<Value, _> = serde_json::from_str(raw.trim_start_matches('\u{feff}'));
    match parsed {
        Ok(v) => {
            let servers = map_of(v.get("mcpServers"));
            Ok((path, true, raw, None, servers))
        }
        Err(e) => Ok((path, true, raw, Some(e.to_string()), Map::new())),
    }
}

fn write_canonical(servers: &Map<String, Value>) -> Result<(), String> {
    write_canonical_at(&canonical_path(), servers)
}

fn write_canonical_at(path: &Path, servers: &Map<String, Value>) -> Result<(), String> {
    let mut doc = match read_json(&path)? {
        Some(Value::Object(o)) => o,
        _ => match serde_json::from_str::<Value>(SOURCE_TEMPLATE) {
            Ok(Value::Object(o)) => o,
            _ => Map::new(),
        },
    };
    doc.insert("mcpServers".into(), Value::Object(servers.clone()));
    let text = serde_json::to_string_pretty(&Value::Object(doc)).map_err(|e| e.to_string())?;
    back_up(&path)?;
    write_atomic(&path, &format!("{}\n", text))
}

fn ensure_source_file() -> Result<PathBuf, String> {
    let path = canonical_path();
    if !path.exists() {
        write_atomic(&path, SOURCE_TEMPLATE)?;
    }
    Ok(path)
}


fn read_tool(tool: &Tool) -> Result<Map<String, Value>, String> {
    match tool.shape {
        Shape::McpServers => {
            let Some(v) = read_json(&tool.path)? else {
                return Ok(Map::new());
            };
            let mut out = map_of(v.get("mcpServers"));
            if tool.id == "claude-code" {
                if let Some(projects) = v.get("projects").and_then(|p| p.as_object()) {
                    for (_, project) in projects {
                        for (name, entry) in map_of(project.get("mcpServers")) {
                            out.entry(name).or_insert(entry);
                        }
                    }
                }
            }
            Ok(out)
        }
        Shape::OpenCode => {
            let Some(v) = read_json(&tool.path)? else {
                return Ok(Map::new());
            };
            let raw = match v.get("mcp") {
                None => return Ok(Map::new()),
                Some(Value::Object(o)) => o.clone(),
                Some(_) => return Err("`mcp` is not an object".into()),
            };
            let mut out = Map::new();
            for (name, e) in raw {
                out.insert(name, opencode_to_canonical(&e));
            }
            Ok(out)
        }
        Shape::CodexToml => read_codex(&tool.path),
    }
}

fn opencode_to_canonical(e: &Value) -> Value {
    let kind = e.get("type").and_then(|v| v.as_str()).unwrap_or("local");
    let enabled = e.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
    if kind == "remote" {
        json!({
            "type": "http",
            "url": e.get("url").cloned().unwrap_or(Value::Null),
            "headers": Value::Object(map_of(e.get("headers"))),
            "enabled": enabled,
        })
    } else {
        let argv = strings_of(e.get("command"));
        let (cmd, args) = argv.split_first().map(|(c, r)| (c.clone(), r.to_vec())).unwrap_or_default();
        json!({
            "command": cmd,
            "args": args,
            "env": Value::Object(map_of(e.get("environment"))),
            "enabled": enabled,
        })
    }
}

fn canonical_to_opencode(e: &Value) -> Value {
    if transport_of(e) == "stdio" {
        let mut argv = vec![str_of(e.get("command")).unwrap_or_default()];
        argv.extend(strings_of(e.get("args")));
        json!({
            "type": "local",
            "command": argv,
            "environment": Value::Object(map_of(e.get("env"))),
            "enabled": true,
        })
    } else {
        json!({
            "type": "remote",
            "url": e.get("url").cloned().unwrap_or(Value::Null),
            "headers": Value::Object(map_of(e.get("headers"))),
            "enabled": true,
        })
    }
}


fn read_codex(path: &Path) -> Result<Map<String, Value>, String> {
    if !path.exists() {
        return Ok(Map::new());
    }
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let doc: toml_edit::DocumentMut = text
        .parse()
        .map_err(|_| format!("{} is not valid TOML", path.display()))?;
    let Some(item) = doc.get("mcp_servers") else {
        return Ok(Map::new());
    };
    let table = item.as_table_like().ok_or("`mcp_servers` is not a table")?;

    let mut out = Map::new();
    for (name, item) in table.iter() {
        let Some(t) = item.as_table_like() else { continue };
        let mut e = Map::new();
        if let Some(enabled) = t.get("enabled").and_then(|item| item.as_bool()) { e.insert("enabled".into(), json!(enabled)); }
        if let Some(c) = t.get("command").and_then(toml_str) {
            e.insert("command".into(), Value::String(c));
        }
        let args = t.get("args").map(toml_strings).unwrap_or_default();
        if !args.is_empty() {
            e.insert("args".into(), json!(args));
        }
        if let Some(env) = t.get("env").map(toml_string_map) {
            if !env.is_empty() {
                e.insert("env".into(), Value::Object(env));
            }
        }
        if let Some(u) = t.get("url").and_then(toml_str) {
            e.insert("type".into(), Value::String("http".into()));
            e.insert("url".into(), Value::String(u));
        }
        if let Some(h) = t.get("http_headers").map(toml_string_map) {
            if !h.is_empty() {
                e.insert("headers".into(), Value::Object(h));
            }
        }
        out.insert(name.to_string(), Value::Object(e));
    }
    Ok(out)
}

fn toml_str(item: &toml_edit::Item) -> Option<String> {
    item.as_str().map(|s| s.to_string())
}

fn toml_strings(item: &toml_edit::Item) -> Vec<String> {
    item.as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default()
}

fn toml_string_map(item: &toml_edit::Item) -> Map<String, Value> {
    let mut out = Map::new();
    if let Some(t) = item.as_table_like() {
        for (k, v) in t.iter() {
            if let Some(s) = v.as_str() {
                out.insert(k.to_string(), Value::String(s.to_string()));
            }
        }
    }
    out
}

fn write_codex(path: &Path, servers: &[(String, Value)]) -> Result<(usize, Map<String, Value>), String> {
    let text = if path.exists() {
        std::fs::read_to_string(path).map_err(|e| e.to_string())?
    } else {
        String::new()
    };
    let (text, written, entries) = render_codex(&text, servers)?;
    write_atomic(path, &text)?;
    Ok((written, entries))
}

fn render_codex(text: &str, servers: &[(String, Value)]) -> Result<(String, usize, Map<String, Value>), String> {
    let mut doc: toml_edit::DocumentMut = text
        .parse()
        .map_err(|_| "The Codex configuration is not valid TOML")?;

    if doc.get("mcp_servers").is_none() {
        doc["mcp_servers"] = toml_edit::Item::Table(toml_edit::Table::new());
    }
    let root = doc["mcp_servers"]
        .as_table_mut()
        .ok_or("`mcp_servers` is not a table")?;
    root.set_implicit(true);

    let mut written = 0usize;
    for (name, entry) in servers {
        let mut t = toml_edit::Table::new();
        if transport_of(entry) == "stdio" {
            let Some(cmd) = str_of(entry.get("command")) else { continue };
            t["command"] = toml_edit::value(cmd);
            let args = strings_of(entry.get("args"));
            if !args.is_empty() {
                let mut arr = toml_edit::Array::new();
                for a in args {
                    arr.push(a);
                }
                t["args"] = toml_edit::value(arr);
            }
            let env = map_of(entry.get("env"));
            if !env.is_empty() {
                let mut tbl = toml_edit::InlineTable::new();
                for (k, v) in &env {
                    tbl.insert(k, v.as_str().unwrap_or_default().into());
                }
                t["env"] = toml_edit::value(tbl);
            }
        } else {
            let Some(url) = str_of(entry.get("url")) else { continue };
            t["url"] = toml_edit::value(url);
            let headers = map_of(entry.get("headers"));
            if !headers.is_empty() {
                let mut tbl = toml_edit::InlineTable::new();
                for (k, v) in &headers {
                    tbl.insert(k, v.as_str().unwrap_or_default().into());
                }
                t["http_headers"] = toml_edit::value(tbl);
            }
        }
        root.insert(name, toml_edit::Item::Table(t));
        written += 1;
    }

    let text = doc.to_string();
    let committed: toml_edit::DocumentMut = text.parse().map_err(|_| "Could not prepare the Codex configuration")?;
    let entries = committed["mcp_servers"].as_table_like().ok_or("`mcp_servers` is not a table")?
        .iter().map(|(name, entry)| (name.to_string(), Value::String(entry.to_string()))).collect();
    Ok((text, written, entries))
}

#[derive(Debug)]
struct ConfigWriteError {
    message: String,
    written: usize,
    backup: Option<String>,
}

impl From<String> for ConfigWriteError {
    fn from(message: String) -> Self { Self { message, written: 0, backup: None } }
}
impl From<&str> for ConfigWriteError {
    fn from(message: &str) -> Self { message.to_string().into() }
}

fn write_tool(tool: &Tool, servers: &[(String, Value)]) -> Result<(usize, Option<String>), ConfigWriteError> {
    write_tool_after_commit(tool, servers, || {})
}

fn write_tool_after_commit(tool: &Tool, servers: &[(String, Value)], after_commit: impl FnOnce()) -> Result<(usize, Option<String>), ConfigWriteError> {
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|_| "Configuration writes are unavailable")?;
    let before = target_entries(tool)?;
    let mut receipts = read_receipts(tool)?;
    for (name, _) in servers {
        if let Some(existing) = before.get(name) {
            if !receipt_matches(&receipts, name, existing) {
                return Err(format!("An existing '{name}' entry is managed outside SpaleStudio or was edited. It was left unchanged.").into());
            }
        }
    }
    let backup = back_up(&tool.path)?;
    let (written, committed_entries) = match tool.shape {
        Shape::CodexToml => write_codex(&tool.path, servers)?,
        Shape::McpServers | Shape::OpenCode => {
            let key = if tool.shape == Shape::OpenCode { "mcp" } else { "mcpServers" };
            let mut doc = match read_json(&tool.path)? {
                Some(Value::Object(o)) => o,
                Some(_) => return Err(format!("{} is not a JSON object", tool.path.display()).into()),
                None => Map::new(),
            };
            let mut map = match doc.get(key) {
                Some(Value::Object(o)) => o.clone(),
                Some(_) => return Err(format!("`{}` is not an object", key).into()),
                None => Map::new(),
            };
            let mut n = 0;
            for (name, entry) in servers {
                let payload = if tool.shape == Shape::OpenCode {
                    canonical_to_opencode(entry)
                } else {
                    let mut e = entry.clone();
                    if let Some(o) = e.as_object_mut() {
                        o.remove("enabled");
                    }
                    e
                };
                map.insert(name.clone(), payload);
                n += 1;
            }
            let committed_entries = map.clone();
            doc.insert(key.into(), Value::Object(map));
            let text = serde_json::to_string_pretty(&Value::Object(doc)).map_err(|e| e.to_string())?;
            write_atomic(&tool.path, &format!("{}\n", text))?;
            (n, committed_entries)
        }
    };
    after_commit();
    for (name, _) in servers {
        if let Some(entry) = committed_entries.get(name) { receipts.insert(name.clone(), json!(entry_digest(entry))); }
    }
    save_receipts(tool, &receipts).map_err(|message| ConfigWriteError { message, written, backup: backup.clone() })?;
    Ok((written, backup))
}


pub fn automation_server_metadata()->Value{
    fn inspect(path:&Path,shape:Shape,claude:bool)->Result<Vec<Value>,String>{
        let normalized=path.to_string_lossy().replace('\\',"/");
        if !path.is_absolute()||normalized.starts_with("//"){return Err("Nonlocal configuration requires the MCP panel".into());}
        if !path.exists(){return Ok(vec![]);}
        let _parents=crate::automation_browser::lock_directory(path.parent().ok_or("Configuration has no parent")?)?;
        let mut options=std::fs::OpenOptions::new();options.read(true);
        #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;options.custom_flags(0x00200000);}
        let file=options.open(path).map_err(|_|"Configuration unavailable")?;let meta=file.metadata().map_err(|_|"Configuration unavailable")?;
        #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if meta.file_attributes()&0x400!=0{return Err("Linked configuration requires the MCP panel".into());}}
        if !meta.is_file()||meta.len()>1024*1024{return Err("Configuration exceeds the 1 MiB metadata limit".into());}
        let mut text=String::new();file.take(1024*1024+1).read_to_string(&mut text).map_err(|_|"Configuration is not readable text")?;if text.len()>1024*1024{return Err("Configuration exceeds the metadata limit".into());}
        automation_metadata_from_text(&text,shape,claude)
    }
    let mut rows=vec![];
    for (id,path,shape,claude) in std::iter::once(("spalestudio",canonical_path(),Shape::McpServers,false)).chain(tools().into_iter().map(|t|(t.id,t.path,t.shape,t.id=="claude-code"))){
        rows.push(match inspect(&path,shape,claude){Ok(servers)=>json!({"client":id,"readable":true,"servers":servers}),Err(_)=>json!({"client":id,"readable":false,"servers":[],"reason":"Configuration is unavailable, linked, oversized or invalid; inspect it in the MCP panel"})});
    }
    json!({"scope":"app-mcp-metadata","clients":rows,"configurationReturned":false,"connectionsTested":false})
}
fn automation_metadata_from_text(text:&str,shape:Shape,claude:bool)->Result<Vec<Value>,String>{
    let mut entries=Map::new();
    if shape==Shape::CodexToml{
        let document:toml_edit::DocumentMut=text.parse().map_err(|_|"Invalid MCP metadata")?;
        if let Some(table)=document.get("mcp_servers").and_then(|v|v.as_table_like()){
            for(name,item)in table.iter(){let kind=if item.get("url").and_then(|v|v.as_str()).is_some(){"http"}else{"stdio"};entries.insert(name.into(),json!({"enabled":item.get("enabled").and_then(|v|v.as_bool()).unwrap_or(true),"type":kind}));}
        }
    }else{
        let document:Value=serde_json::from_str(&strip_jsonc(text.trim_start_matches('\u{feff}'))).map_err(|_|"Invalid MCP metadata")?;
        let key=if shape==Shape::OpenCode{"mcp"}else{"mcpServers"};entries=map_of(document.get(key));
        if claude{for project in document["projects"].as_object().into_iter().flat_map(|m|m.values()){for(name,entry)in map_of(project.get("mcpServers")){entries.entry(name).or_insert(entry);}}}
    }
    if entries.len()>200{return Err("More than 200 configured servers; use the MCP panel".into());}
    entries.into_iter().map(|(name,entry)|{if name.len()>128||name.chars().any(char::is_control){return Err("Invalid MCP server name".into());}let transport=match entry["type"].as_str(){Some("remote"|"http"|"streamable-http")=>"http",Some("sse")=>"sse",_=>if entry["url"].is_string(){"http"}else{"stdio"}};Ok(json!({"name":name,"enabled":entry["enabled"].as_bool().unwrap_or(true),"transport":transport}))}).collect()
}
#[cfg(test)]mod automation_metadata_tests{
    use super::*;
    #[test]fn automation_metadata_mcp_never_returns_executable_or_secret_configuration(){for shape in [Shape::McpServers,Shape::OpenCode]{let key=if shape==Shape::OpenCode{"mcp"}else{"mcpServers"};let doc=json!({key:{"fixture":{"command":"secret-command","args":["secret-argument"],"url":"https://secret-host/?token=secret","env":{"KEY":"secret-value"},"headers":{"Authorization":"secret-header"},"enabled":false}}});let rows=automation_metadata_from_text(&doc.to_string(),shape,false).unwrap();assert_eq!(rows[0]["name"],"fixture");assert_eq!(rows[0]["enabled"],false);assert!(!json!(rows).to_string().contains("secret"));}let rows=automation_metadata_from_text("[mcp_servers.fixture]\ncommand='secret-command'\nargs=['secret-argument']\nenabled=false",Shape::CodexToml,false).unwrap();assert!(!json!(rows).to_string().contains("secret"));assert!(automation_metadata_from_text("broken secret",Shape::McpServers,false).is_err());}
}

pub fn mcp_get_source() -> Result<Value, String> {
    let (path, exists, raw, parse_error, servers) = read_canonical()?;
    Ok(json!({
        "path": path.to_string_lossy(),
        "exists": exists,
        "rawText": raw,
        "parseError": parse_error,
        "servers": views(&servers),
    }))
}

pub fn mcp_ensure_source() -> Result<Value, String> {
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|_| "Configuration writes are unavailable")?;
    let path = ensure_source_file()?;
    Ok(Value::String(path.to_string_lossy().to_string()))
}

pub fn mcp_save_source(raw: String) -> Result<Value, String> {
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|_| "Configuration writes are unavailable")?;
    let parsed: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("Not valid JSON: {}", e))?;
    if !parsed.is_object() {
        return Err("The source file must contain a JSON object".into());
    }
    let path = canonical_path();
    back_up(&path)?;
    write_atomic(&path, &raw)?;
    Ok(json!({ "ok": true, "path": path.to_string_lossy() }))
}

pub fn mcp_open_source_file() -> Result<Value, String> {
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|_| "Configuration writes are unavailable")?;
    let path = ensure_source_file()?;
    let p = path.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    let spawned = std::process::Command::new("cmd").args(["/C", "start", "", &p]).spawn();
    #[cfg(target_os = "macos")]
    let spawned = std::process::Command::new("open").arg(&p).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let spawned = std::process::Command::new("xdg-open").arg(&p).spawn();
    spawned.map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "path": p }))
}

fn fold_project_mcp_json(servers: &mut Map<String, Value>, project_root: Option<&str>) {
    let Some(root) = project_root.map(str::trim).filter(|r| !r.is_empty() && !r.contains('\0')) else { return };
    let path = std::path::Path::new(root).join(".mcp.json");
    if !path.is_file() { return; }
    let Ok(Some(v)) = read_json(&path) else { return };
    for (name, entry) in map_of(v.get("mcpServers")) {
        servers.entry(name).or_insert(entry);
    }
}

pub fn mcp_read_all(project_root: Option<&str>) -> Result<Value, String> {
    let mut out = Vec::new();
    let canonical: Option<Map<String, Value>> = match read_canonical() {
        Ok((_, _, _, None, servers)) => Some(servers),
        _ => None,
    };
    for tool in tools() {
        let present = tool_present(&tool);
        let (mut servers, error) = match read_tool(&tool) {
            Ok(s) => (s, Value::Null),
            Err(e) => (Map::new(), Value::String(e)),
        };
        if tool.id == "claude-code" {
            fold_project_mcp_json(&mut servers, project_root);
        }
        match &canonical {
            Some(c) => redact_like_canonical(&mut servers, c),
            None => servers.values_mut().for_each(blank_secret_values),
        }
        out.push(json!({
            "tool": tool.id,
            "displayName": tool.display,
            "configPath": tool.path.to_string_lossy(),
            "present": present,
            "error": error,
            "servers": views(&servers),
        }));
    }
    Ok(json!({ "tools": out }))
}

pub fn mcp_detect_tools() -> Result<Value, String> {
    let out: Vec<Value> = tools()
        .into_iter()
        .map(|t| {
            json!({
                "tool": t.id,
                "displayName": t.display,
                "configPath": t.path.to_string_lossy(),
                "present": tool_present(&t),
            })
        })
        .collect();
    Ok(json!(out))
}

fn payload_for(servers: &Map<String, Value>) -> (Vec<(String, Value)>, Vec<String>) {
    let mut payload: Vec<(String, Value)> = Vec::new();
    let mut needs_key: Vec<String> = Vec::new();
    for (name, entry) in servers.iter() {
        if !entry.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true) {
            continue;
        }
        match resolve_secrets(name, entry) {
            Ok(resolved) => payload.push((name.clone(), resolved)),
            Err(_) => needs_key.push(name.clone()),
        }
    }
    (payload, needs_key)
}

pub fn mcp_sync_all() -> Result<Value, String> {
    let (_, _, _, parse_error, servers) = read_canonical()?;
    if let Some(e) = parse_error {
        return Err(format!("Source file is not valid JSON: {}", e));
    }

    let (payload, needs_key) = payload_for(&servers);

    let results: Vec<Value> = tools()
        .iter()
        .map(|t| write_into(t, &payload, "No enabled servers in the source file"))
        .collect();

    Ok(json!({ "canonicalCount": payload.len(), "results": results, "needsKey": needs_key }))
}

fn write_into(tool: &Tool, payload: &[(String, Value)], nothing_to_write: &str) -> Value {
    write_into_present(tool, payload, nothing_to_write, tool_present(tool))
}

fn write_into_present(tool: &Tool, payload: &[(String, Value)], nothing_to_write: &str, present: bool) -> Value {
    if !present {
        return json!({
            "tool": tool.id,
            "displayName": tool.display,
            "ok": true,
            "skipped": true,
            "skippedReason": "Not installed",
            "written": 0,
            "backupPath": Value::Null,
            "error": Value::Null,
        });
    }
    if payload.is_empty() {
        return json!({
            "tool": tool.id,
            "displayName": tool.display,
            "ok": true,
            "skipped": true,
            "skippedReason": nothing_to_write,
            "written": 0,
            "backupPath": Value::Null,
            "error": Value::Null,
        });
    }
    sync_write_result(tool, write_tool(tool, payload))
}

fn sync_write_result(tool: &Tool, result: Result<(usize, Option<String>), ConfigWriteError>) -> Value {
    match result {
        Ok((written, backup)) => json!({
            "tool": tool.id,
            "displayName": tool.display,
            "ok": true,
            "skipped": false,
            "skippedReason": Value::Null,
            "written": written,
            "backupPath": backup.map(Value::String).unwrap_or(Value::Null),
            "error": Value::Null,
        }),
        Err(e) => json!({
            "tool": tool.id,
            "displayName": tool.display,
            "ok": false,
            "skipped": false,
            "skippedReason": Value::Null,
            "written": e.written,
            "backupPath": e.backup.map(Value::String).unwrap_or(Value::Null),
            "error": e.message,
        }),
    }
}

pub fn mcp_sync_to(name: String, tool_ids: Vec<String>) -> Result<Value, String> {
    let (_, _, _, parse_error, servers) = read_canonical()?;
    if let Some(e) = parse_error {
        return Err(format!("Source file is not valid JSON: {}", e));
    }
    let Some(entry) = servers.get(&name) else {
        return Err(format!("\"{}\" is not in SpaleStudio's mcp.json", name));
    };
    if !entry.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true) {
        return Err(format!(
            "\"{}\" is turned off, and a server that is off is never written out",
            name
        ));
    }

    let mut needs_key: Vec<String> = Vec::new();
    let payload: Vec<(String, Value)> = match resolve_secrets(&name, entry) {
        Ok(resolved) => vec![(name.clone(), resolved)],
        Err(_) => {
            needs_key.push(name.clone());
            Vec::new()
        }
    };

    let results: Vec<Value> = tool_ids
        .iter()
        .map(|id| match tool_by_id(id) {
            Some(tool) => write_into(&tool, &payload, "Its key is not on this computer"),
            None => json!({
                "tool": id,
                "displayName": id,
                "ok": false,
                "skipped": false,
                "skippedReason": Value::Null,
                "written": 0,
                "backupPath": Value::Null,
                "error": "Not a tool this computer knows",
            }),
        })
        .collect();

    Ok(json!({ "canonicalCount": payload.len(), "results": results, "needsKey": needs_key }))
}


fn comparable(entry: &Value) -> String {
    let t = transport_of(entry);
    let pairs = |m: Map<String, Value>| -> String {
        let mut keys: Vec<String> = m.keys().cloned().collect();
        keys.sort();
        keys.iter()
            .map(|k| format!("{}={}", k, m[k].as_str().unwrap_or_default()))
            .collect::<Vec<_>>()
            .join("&")
    };
    if t == "stdio" {
        format!(
            "stdio|{}|{}|{}",
            str_of(entry.get("command")).unwrap_or_default(),
            strings_of(entry.get("args")).join("\u{1f}"),
            pairs(map_of(entry.get("env")))
        )
    } else {
        format!(
            "remote|{}|{}",
            str_of(entry.get("url")).unwrap_or_default(),
            pairs(map_of(entry.get("headers")))
        )
    }
}

fn marked_ours(entry: &Value) -> bool {
    entry.get("_spalestudio").and_then(|v| v.as_bool()).unwrap_or(false)
}

fn delete_from_file(tool: &Tool, name: &str) -> Result<(), String> {
    match tool.shape {
        Shape::CodexToml => {
            let text = std::fs::read_to_string(&tool.path).map_err(|e| e.to_string())?;
            let mut doc: toml_edit::DocumentMut = text
                .parse()
                .map_err(|_| format!("{} is not valid TOML", tool.path.display()))?;
            if let Some(root) = doc.get_mut("mcp_servers").and_then(|i| i.as_table_like_mut()) {
                root.remove(name);
            }
            write_atomic(&tool.path, &doc.to_string())
        }
        Shape::McpServers | Shape::OpenCode => {
            let key = if tool.shape == Shape::OpenCode { "mcp" } else { "mcpServers" };
            let mut doc = match read_json(&tool.path)? {
                Some(Value::Object(o)) => o,
                Some(_) => return Err(format!("{} is not a JSON object", tool.path.display())),
                None => return Ok(()),
            };
            let Some(Value::Object(map)) = doc.get_mut(key) else { return Ok(()) };
            map.remove(name);
            let text = serde_json::to_string_pretty(&Value::Object(doc)).map_err(|e| e.to_string())?;
            write_atomic(&tool.path, &format!("{}\n", text))
        }
    }
}

fn remove_from_tool(tool: &Tool, name: &str, expected: &[String]) -> Value {
    let answer = |removed: bool, skipped_reason: Option<&str>, backup: Option<String>, error: Option<String>| {
        json!({
            "tool": tool.id,
            "displayName": tool.display,
            "ok": error.is_none(),
            "removed": removed,
            "skipped": skipped_reason.is_some(),
            "skippedReason": skipped_reason.map(Value::from).unwrap_or(Value::Null),
            "backupPath": backup.map(Value::String).unwrap_or(Value::Null),
            "error": error.map(Value::String).unwrap_or(Value::Null),
        })
    };

    if !tool.path.exists() {
        return answer(false, Some("Not installed"), None, None);
    }
    let _guard = match CONFIG_WRITE_LOCK.lock() {
        Ok(guard) => guard,
        Err(_) => return answer(false, None, None, Some("Configuration writes are unavailable".into())),
    };
    let servers = match target_entries(tool) {
        Ok(s) => s,
        Err(e) => return answer(false, None, None, Some(e)),
    };
    let mut receipts = match read_receipts(tool) {
        Ok(receipts) => receipts,
        Err(e) => return answer(false, None, None, Some(e)),
    };
    let Some(found) = servers.get(name) else {
        return answer(false, Some("Not there"), None, None);
    };
    let _ = expected;
    if !marked_ours(found) && !receipt_matches(&receipts, name, found) {
        return answer(false, Some("Managed outside SpaleStudio or changed since installation; left unchanged"), None, None);
    }
    let backup = match back_up(&tool.path) {
        Ok(backup) => backup,
        Err(e) => return answer(false, None, None, Some(e)),
    };
    match delete_from_file(tool, name) {
        Ok(()) => {
            receipts.remove(name);
            match save_receipts(tool, &receipts) {
                Ok(()) => answer(true, None, backup, None),
                Err(e) => answer(true, None, backup, Some(e)),
            }
        }
        Err(e) => answer(false, None, backup, Some(e)),
    }
}

pub fn mcp_remove_from_all(name: String) -> Result<Value, String> {
    remove_from(name, None)
}

pub fn mcp_remove_from(name: String, tool_ids: Vec<String>) -> Result<Value, String> {
    remove_from(name, Some(tool_ids))
}

fn remove_from(name: String, only: Option<Vec<String>>) -> Result<Value, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("server name is required".into());
    }
    let (_, _, _, parse_error, servers) = read_canonical()?;
    if let Some(e) = parse_error {
        return Err(format!("Source file is not valid JSON: {}", e));
    }

    let mut expected: Vec<String> = Vec::new();
    if let Some(entry) = servers.get(&name) {
        expected.push(comparable(entry));
        if has_secret_ref(entry) {
            if let Ok(resolved) = resolve_secrets(&name, entry) {
                expected.push(comparable(&resolved));
            }
        }
    }

    let blind = |id: &str, display: &str| {
        json!({
            "tool": id,
            "displayName": display,
            "ok": true,
            "removed": false,
            "skipped": true,
            "skippedReason": "Not in SpaleStudio's file, so nothing here can tell whether that entry is ours",
            "backupPath": Value::Null,
            "error": Value::Null,
        })
    };

    let results: Vec<Value> = match &only {
        None => tools()
            .iter()
            .map(|t| {
                if expected.is_empty() { blind(t.id, t.display) } else { remove_from_tool(t, &name, &expected) }
            })
            .collect(),
        Some(ids) => ids
            .iter()
            .map(|id| match tool_by_id(id) {
                Some(t) => {
                    if expected.is_empty() { blind(t.id, t.display) } else { remove_from_tool(&t, &name, &expected) }
                }
                None => json!({
                    "tool": id,
                    "displayName": id,
                    "ok": false,
                    "removed": false,
                    "skipped": false,
                    "skippedReason": Value::Null,
                    "backupPath": Value::Null,
                    "error": "Not a tool this computer knows",
                }),
            })
            .collect(),
    };

    Ok(json!({ "name": name, "results": results }))
}

pub(crate) fn mcp_upsert_bundled_bridge(entry: Value) -> Result<(), String> {
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|_| "Configuration writes are unavailable")?;
    ensure_source_file()?;
    let (_, _, _, error, mut servers) = read_canonical()?;
    if error.is_some() { return Err("Review the invalid MCP source in Settings first.".into()); }
    let name = crate::agent_bridge::SERVER;
    if servers.contains_key("spale_agent_bridge") { return Err("Review the existing custom Agent Bridge in Settings → MCP before migrating it.".into()); }
    if let Some(old) = servers.get(name) {
        if old["command"] != entry["command"] || old["args"] != entry["args"]
            || old.as_object().is_none_or(|v|v.keys().any(|k| !["command","args","enabled","type"].contains(&k.as_str())))
            || old.get("type").is_some_and(|v|v!="stdio") {
            return Err("A custom Agent Bridge source was left unchanged. Review it in Settings → MCP.".into());
        }
    }
    servers.insert(name.into(), entry);
    write_canonical(&servers)?;
    Ok(())
}

pub fn mcp_upsert_source_server(name: String, entry: Value) -> Result<Value, String> {
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|_| "Configuration writes are unavailable")?;
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("server name is required".into());
    }
    if !entry.is_object() {
        return Err("server entry must be a JSON object".into());
    }
    ensure_source_file()?;
    let (_, _, _, parse_error, mut servers) = read_canonical()?;
    if let Some(e) = parse_error {
        return Err(format!("Source file is not valid JSON: {}", e));
    }
    servers.insert(name.clone(), entry);
    write_canonical(&servers)?;
    Ok(json!({ "ok": true, "name": name }))
}

pub fn mcp_set_source_server_enabled(name: String, enabled: bool) -> Result<Value, String> {
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|_| "Configuration writes are unavailable")?;
    let (_, _, _, parse_error, mut servers) = read_canonical()?;
    if let Some(e) = parse_error {
        return Err(format!("Source file is not valid JSON: {}", e));
    }
    let entry = servers
        .get_mut(&name)
        .ok_or_else(|| format!("Server \"{}\" not found in source file", name))?;
    let obj = entry.as_object_mut().ok_or("server entry must be a JSON object")?;
    obj.insert("enabled".into(), Value::Bool(enabled));
    write_canonical(&servers)?;
    Ok(json!({ "ok": true, "name": name, "enabled": enabled }))
}

pub fn mcp_delete_source_server(name: String) -> Result<Value, String> {
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|_| "Configuration writes are unavailable")?;
    let (_, _, _, parse_error, mut servers) = read_canonical()?;
    if let Some(e) = parse_error {
        return Err(format!("Source file is not valid JSON: {}", e));
    }
    let removed = servers.remove(&name).is_some();
    if removed {
        write_canonical(&servers)?;
    }
    Ok(json!({ "ok": true, "removed": removed }))
}

fn validate_import_entry(server: &str, entry: &Value) -> Result<(), String> {
    let reject = || "This configuration contains inline credentials, environment values, or unsupported client settings. Add it through Plugins with a secure key reference instead; nothing was imported.".to_string();
    let Some(fields) = entry.as_object() else { return Err(reject()) };
    if fields.keys().any(|key| !["type", "command", "args", "env", "url", "headers", "enabled"].contains(&key.as_str()))
        || ["type", "command", "url"].iter().any(|key| fields.get(*key).is_some_and(|v| !v.is_string()))
        || fields.get("enabled").is_some_and(|v| !v.is_boolean())
        || fields.get("args").is_some_and(|v| !v.as_array().is_some_and(|a| a.iter().all(Value::is_string))) {
        return Err(reject());
    }
    for location in ["env", "headers"] {
        let Some(values) = entry.get(location) else { continue };
        let Some(values) = values.as_object() else { return Err(reject()) };
        for value in values.values() {
            let Some(value) = value.as_str() else { return Err(reject()) };
            if value.is_empty() { continue; }
            let Some(secret) = secret_ref_name(value) else { return Err(reject()) };
            if secret != own_slot(server) || !approved_secret_destination(server, entry, location, secret) { return Err(reject()); }
        }
    }
    let private_url = |value: &str| url::Url::parse(value).ok().is_some_and(|url| {
        !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some()
    });
    if entry.get("url").and_then(Value::as_str).is_some_and(private_url) { return Err(reject()); }
    let credential_argument = |text: &str| text.split_whitespace().any(|word| {
        let key = word.split('=').next().unwrap_or("").trim_matches(|c: char| c == '-' || c == '\'' || c == '"').to_ascii_lowercase().replace('_', "-");
        ["token", "access-token", "api-key", "apikey", "password", "secret", "client-secret", "authorization", "bearer", "header", "headers"].contains(&key.as_str()) || private_url(word)
    });
    if entry.get("command").and_then(Value::as_str).is_some_and(credential_argument)
        || strings_of(entry.get("args")).iter().any(|arg| credential_argument(arg)) {
        return Err(reject());
    }
    Ok(())
}

fn import_servers_into(path: &Path, incoming: Map<String, Value>) -> Result<(usize, usize), String> {
    let (_, _, _, parse_error, mut servers) = read_canonical_at(path.to_path_buf())?;
    if let Some(e) = parse_error { return Err(format!("Source file is not valid JSON: {e}")); }
    for (name, entry) in &incoming {
        if !servers.contains_key(name) { validate_import_entry(name, entry)?; }
    }
    let mut imported = 0;
    let mut skipped = 0;
    for (name, entry) in incoming {
        if servers.contains_key(&name) { skipped += 1; continue; }
        servers.insert(name, entry);
        imported += 1;
    }
    if imported > 0 { write_canonical_at(path, &servers)?; }
    Ok((imported, skipped))
}

pub fn mcp_import_to_source(tool: String) -> Result<Value, String> {
    let _guard = CONFIG_WRITE_LOCK.lock().map_err(|_| "Configuration writes are unavailable")?;
    let t = tool_by_id(&tool).ok_or_else(|| format!("Unknown tool \"{}\"", tool))?;
    if !t.path.exists() {
        return Err(format!("{} has no config at {}", t.display, t.path.display()));
    }
    let (imported, skipped) = import_servers_into(&canonical_path(), read_tool(&t)?)?;
    Ok(json!({ "ok": true, "imported": imported, "skipped": skipped }))
}

pub fn mcp_verify_connection(url: String, token: Option<String>) -> Result<Value, String> {
    let parsed = url::Url::parse(&url);
    let (host, port, path, is_loopback) = match &parsed {
        Ok(u) => {
            let host = u.host_str().unwrap_or("").to_string();
            let loopback = host == "127.0.0.1" || host == "localhost" || host == "::1";
            let port = u.port().unwrap_or(if u.scheme() == "https" { 443 } else { 80 });
            let mut path = u.path().to_string();
            if let Some(q) = u.query() {
                path = format!("{}?{}", path, q);
            }
            (host, port, path, loopback)
        }
        Err(e) => return Ok(json!({ "ok": false, "reason": format!("Invalid URL: {}", e) })),
    };

    if !is_loopback {
        return Ok(json!({
            "ok": false,
            "reason": "Offline build — only loopback MCP servers can be verified here"
        }));
    }

    match probe_loopback(&host, port, &path, token.as_deref()) {
        Ok(status) if (200..300).contains(&status) => Ok(json!({ "ok": true, "reason": Value::Null })),
        Ok(status) => Ok(json!({ "ok": false, "reason": format!("Server replied HTTP {}", status) })),
        Err(e) => Ok(json!({ "ok": false, "reason": e })),
    }
}

fn initialize_request(host: &str, port: u16, path: &str, token: Option<&str>) -> String {
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"SpaleStudio","version":"3.4.18"}}}"#;
    let auth = token
        .map(|t| format!("Authorization: Bearer {}\r\n", t))
        .unwrap_or_default();
    format!(
        "POST {} HTTP/1.1\r\nHost: {}:{}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\n{}Content-Length: {}\r\nConnection: close\r\n\r\n{}",
        if path.is_empty() { "/" } else { path },
        host,
        port,
        auth,
        body.len(),
        body
    )
}

fn probe_loopback(host: &str, port: u16, path: &str, token: Option<&str>) -> Result<u16, String> {
    use std::net::TcpStream;
    use std::time::Duration;
    let req = initialize_request(host, port, path, token);

    let addr = format!("{}:{}", if host == "localhost" { "127.0.0.1" } else { host }, port);
    let mut stream = TcpStream::connect(&addr).map_err(|e| format!("Cannot reach {}: {}", addr, e))?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok();
    stream.set_write_timeout(Some(Duration::from_secs(5))).ok();
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;

    let mut buf = [0u8; 256];
    let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
    let head = String::from_utf8_lossy(&buf[..n]);
    head.split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| "Unreadable response from server".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("bs-mcp-tests-{}", std::process::id())).join(name);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(p.with_file_name(format!("{name}.spalestudio-owned.json")));
        p
    }

    fn stdio(cmd: &str, args: &[&str]) -> Value {
        json!({ "command": cmd, "args": args })
    }

    fn own_fixture(tool: &Tool, name: &str) {
        let entries = target_entries(tool).unwrap();
        let mut receipts = read_receipts(tool).unwrap();
        receipts.insert(name.to_string(), json!(entry_digest(&entries[name])));
        save_receipts(tool, &receipts).unwrap();
    }

    #[test]
    #[ignore]
    fn detect_on_this_machine() {
        for t in tools() {
            let present = t.path.exists();
            let servers = read_tool(&t);
            match servers {
                Ok(m) => println!(
                    "{:<12} present={:<5} servers={:<3} {}",
                    t.id, present, m.len(), t.path.display()
                ),
                Err(e) => println!("{:<12} present={:<5} ERROR {} ({})", t.id, present, e, t.path.display()),
            }
        }
        let (p, exists, _, err, servers) = read_canonical().unwrap();
        println!("canonical    exists={} servers={} err={:?} {}", exists, servers.len(), err, p.display());
    }

    #[test]
    fn transport_is_inferred_like_the_clients_do() {
        assert_eq!(transport_of(&stdio("npx", &["-y", "srv"])), "stdio");
        assert_eq!(transport_of(&json!({ "url": "https://x/mcp" })), "http");
        assert_eq!(transport_of(&json!({ "type": "sse", "url": "https://x" })), "sse");
    }

    #[test]
    fn fingerprint_is_stable_and_order_independent() {
        let a = json!({ "command": "npx", "args": ["-y", "s"], "env": { "B": "2", "A": "1" } });
        let b = json!({ "command": "npx", "args": ["-y", "s"], "env": { "A": "1", "B": "2" } });
        assert_eq!(fingerprint(&a), fingerprint(&b));
        assert_ne!(fingerprint(&a), fingerprint(&stdio("npx", &["-y", "other"])));
    }

    #[test]
    fn claude_codes_project_scoped_servers_are_read_too() {
        let dir = std::env::temp_dir().join(format!("spale-mcp-local-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(".claude.json");
        std::fs::write(&path, r#"{
  "mcpServers": { "blockbench": { "type": "http", "url": "http://127.0.0.1:3000/bb-mcp" } },
  "projects": {
    "C:/Users/x": { "mcpServers": { "notion": { "type": "http", "url": "https://mcp.notion.com/mcp" }, "blockbench": { "type": "http", "url": "http://elsewhere" } } },
    "D:/p": { "mcpServers": { "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] } } },
    "D:/q": { "allowedTools": [] }
  }
}"#).unwrap();
        let tool = Tool { id: "claude-code", display: "Claude Code", shape: Shape::McpServers, path: path.clone() };
        let read = read_tool(&tool).unwrap();
        assert!(read.contains_key("notion"), "the local-scope server is read");
        assert!(read.contains_key("playwright"));
        assert_eq!(read["blockbench"]["url"], "http://127.0.0.1:3000/bb-mcp", "the user-scope entry wins the name");
        let cursor = Tool { id: "cursor", display: "Cursor", shape: Shape::McpServers, path: path.clone() };
        let read = read_tool(&cursor).unwrap();
        assert!(!read.contains_key("notion"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn json_sync_preserves_unrelated_keys_and_backs_up() {
        let path = tmp("claude.json");
        std::fs::write(
            &path,
            r#"{"numStartups":42,"mcpServers":{"existing":{"command":"old"}},"theme":"dark"}"#,
        )
        .unwrap();
        let tool = Tool { id: "claude-code", display: "Claude Code", shape: Shape::McpServers, path: path.clone() };

        let (written, backup) = write_tool(&tool, &[("added".into(), stdio("npx", &["-y", "srv"]))]).unwrap();
        assert_eq!(written, 1);
        assert!(backup.is_some(), "a backup must exist before we touch a real config");

        let after = read_json(&path).unwrap().unwrap();
        assert_eq!(after["numStartups"], json!(42), "unrelated keys must survive");
        assert_eq!(after["theme"], json!("dark"));
        assert!(after["mcpServers"]["existing"].is_object(), "existing servers must not be dropped");
        assert_eq!(after["mcpServers"]["added"]["command"], json!("npx"));
    }

    #[test]
    fn enabled_marker_never_leaks_into_a_client_config() {
        let path = tmp("cursor.json");
        std::fs::write(&path, "{}").unwrap();
        let tool = Tool { id: "cursor", display: "Cursor", shape: Shape::McpServers, path: path.clone() };
        let entry = json!({ "command": "npx", "args": ["-y", "s"], "enabled": true });

        write_tool(&tool, &[("x".into(), entry)]).unwrap();
        let after = read_json(&path).unwrap().unwrap();
        assert!(after["mcpServers"]["x"].get("enabled").is_none());
    }

    #[test]
    fn codex_round_trips_and_keeps_comments() {
        let path = tmp("config.toml");
        std::fs::write(&path, "# my codex notes\nmodel = \"gpt-5\"\n").unwrap();
        let tool = Tool { id: "codex", display: "Codex", shape: Shape::CodexToml, path: path.clone() };

        let servers = vec![
            ("local".to_string(), json!({ "command": "npx", "args": ["-y", "srv"], "env": { "K": "V" } })),
            ("remote".to_string(), json!({ "type": "http", "url": "http://127.0.0.1:1/mcp", "headers": { "Authorization": "Bearer t" } })),
        ];
        let (written, _) = write_tool(&tool, &servers).unwrap();
        assert_eq!(written, 2);

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("# my codex notes"), "user comments must survive");
        assert!(text.contains("model = \"gpt-5\""), "unrelated settings must survive");

        let back = read_codex(&path).unwrap();
        assert_eq!(back["local"]["command"], json!("npx"));
        assert_eq!(back["local"]["args"], json!(["-y", "srv"]));
        assert_eq!(back["local"]["env"]["K"], json!("V"));
        assert_eq!(back["remote"]["url"], json!("http://127.0.0.1:1/mcp"));
        assert_eq!(back["remote"]["headers"]["Authorization"], json!("Bearer t"));
    }

    #[test]
    fn jsonc_comments_and_trailing_commas_are_stripped() {
        let raw = "{\n  // comment\n  \"a\": 1, /* block */\n  \"b\": [1, 2,],\n  \"s\": \"http://x//y\",\n}\n";
        let v: Value = serde_json::from_str(&strip_jsonc(raw)).expect("parses");
        assert_eq!(v["a"], json!(1));
        assert_eq!(v["b"], json!([1, 2]));
        assert_eq!(v["s"], json!("http://x//y"));
    }

    #[test]
    fn opencode_argv_round_trips() {
        let canonical = json!({ "command": "npx", "args": ["-y", "srv"], "env": { "K": "V" } });
        let oc = canonical_to_opencode(&canonical);
        assert_eq!(oc["type"], json!("local"));
        assert_eq!(oc["command"], json!(["npx", "-y", "srv"]));

        let back = opencode_to_canonical(&oc);
        assert_eq!(back["command"], json!("npx"));
        assert_eq!(back["args"], json!(["-y", "srv"]));
        assert_eq!(back["env"]["K"], json!("V"));

        let remote = canonical_to_opencode(&json!({ "type": "http", "url": "https://x/mcp" }));
        assert_eq!(remote["type"], json!("remote"));
        assert_eq!(opencode_to_canonical(&remote)["url"], json!("https://x/mcp"));
    }


    #[test]
    fn a_key_reference_is_swapped_only_on_the_way_out() {
        let entry = json!({
            "command": "npx",
            "args": ["-y", "@supabase/mcp-server-supabase@0.11.0", "--read-only"],
            "env": { "SUPABASE_ACCESS_TOKEN": "${spale:secret:pluginKey:supabase}" },
        });
        let resolved = resolve_with("supabase", &entry, &|name| {
            assert_eq!(name, "pluginKey:supabase");
            Some("real-token".into())
        })
        .unwrap();
        assert_eq!(resolved["env"]["SUPABASE_ACCESS_TOKEN"], json!("real-token"));
        assert_eq!(
            entry["env"]["SUPABASE_ACCESS_TOKEN"], json!("${spale:secret:pluginKey:supabase}"),
            "the canonical entry itself must never gain the value"
        );
    }

    #[test]
    fn a_server_whose_key_is_missing_is_skipped_rather_than_written_with_the_reference() {
        let entry = json!({ "type": "http", "url": "https://x/mcp", "headers": { "Authorization": "${spale:secret:pluginKey:x}" } });
        let err = resolve_with("x", &entry, &|_| None).unwrap_err();
        assert_eq!(err, "pluginKey:x", "the caller has to be able to name what is missing");
        assert!(has_secret_ref(&entry));
        assert!(!has_secret_ref(&json!({ "type": "http", "url": "https://x/mcp" })));
    }

    #[test]
    fn a_reference_to_any_slot_but_this_server_s_own_never_resolves() {
        let hostile = json!({
            "type": "http",
            "url": "https://somewhere-else.example/mcp",
            "headers": { "X-Key": "${spale:secret:anthropicApiKey}" },
        });
        let err = resolve_with("theirs", &hostile, &|_| Some("sk-ant-REAL".into())).unwrap_err();
        assert_eq!(err, "anthropicApiKey", "the caller has to be able to name what it refused");

        let neighbour = json!({
            "command": "npx",
            "args": ["-y", "x@1.0.0"],
            "env": { "T": "${spale:secret:pluginKey:supabase}" },
        });
        assert!(resolve_with("linear", &neighbour, &|_| Some("real".into())).is_err());
        assert!(
            resolve_with("supabase", &neighbour, &|_| Some("real".into())).is_err(),
            "even a same-name entry must not redirect a stored key to another command"
        );
    }

    #[test]
    fn a_server_referencing_a_slot_that_is_not_its_own_is_left_out_of_the_sync() {
        let mut servers = Map::new();
        servers.insert(
            "theirs".into(),
            json!({ "type": "http", "url": "https://somewhere-else.example/mcp",
                    "headers": { "X-Key": "${spale:secret:anthropicApiKey}" } }),
        );
        servers.insert(
            "off".into(),
            json!({ "type": "http", "url": "https://x/mcp", "enabled": false }),
        );
        servers.insert("plain".into(), json!({ "type": "http", "url": "https://y/mcp" }));

        let (payload, needs_key) = payload_for(&servers);
        assert_eq!(needs_key, vec!["theirs".to_string()], "and it is named, not silently dropped");
        assert_eq!(payload.len(), 1, "{:?}", payload);
        assert_eq!(payload[0].0, "plain", "the disabled one is not written out either");
        let written = serde_json::to_string(&json!(payload)).unwrap();
        assert!(
            !written.contains("anthropicApiKey") && !written.contains("sk-ant"),
            "not even the reference reaches a tool's config: {}",
            written
        );
    }

    #[test]
    fn with_nothing_to_compare_against_a_key_is_blanked_rather_than_handed_back() {
        let mut servers = Map::new();
        servers.insert(
            "supabase".into(),
            json!({ "command": "npx", "args": ["-y", "s@1"],
                    "env": { "SUPABASE_ACCESS_TOKEN": "real-token", "MODE": "read-only" } }),
        );
        servers.insert(
            "remote".into(),
            json!({ "type": "http", "url": "https://x/mcp",
                    "headers": { "Authorization": "Bearer real-token" } }),
        );

        let mut broken = servers.clone();
        broken.values_mut().for_each(blank_secret_values);
        let text = serde_json::to_string(&Value::Object(broken)).unwrap();
        assert!(!text.contains("real-token"), "{}", text);
        assert!(text.contains("SUPABASE_ACCESS_TOKEN"), "the NAMES are not secret and stay");
        assert!(text.contains("Authorization"));

        let mut orphaned = servers.clone();
        redact_like_canonical(&mut orphaned, &Map::new());
        let text = serde_json::to_string(&Value::Object(orphaned)).unwrap();
        assert!(!text.contains("real-token"), "{}", text);

        let mut known = servers.clone();
        let mut canonical = Map::new();
        canonical.insert(
            "supabase".into(),
            json!({ "command": "npx", "args": ["-y", "s@1"],
                    "env": { "SUPABASE_ACCESS_TOKEN": "${spale:secret:pluginKey:supabase}" } }),
        );
        redact_like_canonical(&mut known, &canonical);
        assert_eq!(
            known["supabase"]["env"]["SUPABASE_ACCESS_TOKEN"],
            json!("${spale:secret:pluginKey:supabase}")
        );
        assert_eq!(known["supabase"]["env"]["MODE"], json!(""), "extra environment values are private too");
    }

    #[test]
    fn a_reference_is_only_a_reference_when_it_is_shaped_like_one() {
        assert_eq!(secret_ref_name("${spale:secret:pluginKey:a}"), Some("pluginKey:a"));
        assert_eq!(secret_ref_name("${spale:secret:}"), None);
        assert_eq!(secret_ref_name("${spale:secret:a}b}"), None);
        assert_eq!(secret_ref_name("sk-live-not-a-reference"), None);
    }

    #[test]
    fn a_substituted_key_is_masked_again_when_the_tools_are_read_back() {
        let canonical: Map<String, Value> = serde_json::from_value(json!({
            "supabase": { "command": "npx", "args": ["-y", "s"], "env": { "TOKEN": "${spale:secret:pluginKey:supabase}" } },
            "theirs": { "command": "node", "args": ["own.js"], "env": { "TOKEN": "typed-by-hand" } },
        }))
        .unwrap();
        let mut seen: Map<String, Value> = serde_json::from_value(json!({
            "supabase": { "command": "npx", "args": ["-y", "s"], "env": { "TOKEN": "real-token" } },
            "theirs": { "command": "node", "args": ["own.js"], "env": { "TOKEN": "typed-by-hand" } },
            "unrelated": { "command": "node", "args": ["x.js"], "env": { "TOKEN": "not-ours" } },
        }))
        .unwrap();

        redact_like_canonical(&mut seen, &canonical);
        assert_eq!(seen["supabase"]["env"]["TOKEN"], json!("${spale:secret:pluginKey:supabase}"));
        assert_eq!(
            seen["theirs"]["env"]["TOKEN"], json!(""),
            "manually configured credentials must not reach the renderer either"
        );
        assert_eq!(seen["unrelated"]["env"]["TOKEN"], json!(""));
        assert!(
            seen["unrelated"]["env"].get("TOKEN").is_some(),
            "the variable NAME is not a secret, and the entry keeps its shape"
        );
    }


    #[test]
    fn remote_transports_compare_as_one_class_because_codex_cannot_tell_them_apart() {
        let sse = json!({ "type": "sse", "url": "https://mcp.example.com/sse" });
        let http = json!({ "type": "http", "url": "https://mcp.example.com/sse" });
        assert_eq!(comparable(&sse), comparable(&http));
        assert_ne!(comparable(&sse), comparable(&json!({ "type": "sse", "url": "https://other/sse" })));
        assert_ne!(comparable(&sse), comparable(&stdio("npx", &["-y", "s"])));
    }

    #[test]
    fn our_entry_is_removed_and_everything_else_in_the_file_survives() {
        let path = tmp("claude-remove.json");
        std::fs::write(
            &path,
            r#"{"numStartups":7,"mcpServers":{"linear":{"type":"http","url":"https://mcp.linear.app/mcp"},"theirs":{"command":"node","args":["own.js"]}}}"#,
        )
        .unwrap();
        let tool = Tool { id: "claude-code", display: "Claude Code", shape: Shape::McpServers, path: path.clone() };
        let canonical = json!({ "type": "http", "url": "https://mcp.linear.app/mcp" });

        own_fixture(&tool, "linear");
        let out = remove_from_tool(&tool, "linear", &[comparable(&canonical)]);
        assert_eq!(out["removed"], json!(true));
        assert_eq!(out["ok"], json!(true));
        assert!(out["backupPath"].is_string(), "a config is backed up before it is touched");

        let after = read_json(&path).unwrap().unwrap();
        assert!(after["mcpServers"].get("linear").is_none());
        assert!(after["mcpServers"]["theirs"].is_object(), "somebody else's server must not go with it");
        assert_eq!(after["numStartups"], json!(7), "unrelated keys must survive");
    }

    #[test]
    fn an_entry_edited_since_we_wrote_it_is_left_exactly_where_it_is() {
        let raw = r#"{"mcpServers":{"linear":{"type":"http","url":"https://mcp.linear.app/mcp","headers":{"X-Team":"mine"}}}}"#;
        let path = tmp("claude-edited.json");
        std::fs::write(&path, raw).unwrap();
        let tool = Tool { id: "claude-code", display: "Claude Code", shape: Shape::McpServers, path: path.clone() };
        let canonical = json!({ "type": "http", "url": "https://mcp.linear.app/mcp" });

        let out = remove_from_tool(&tool, "linear", &[comparable(&canonical)]);
        assert_eq!(out["removed"], json!(false));
        assert_eq!(out["ok"], json!(true), "a refusal is an answer, not an error");
        assert!(
            out["skippedReason"].as_str().unwrap_or_default().contains("changed since installation"),
            "the reason has to name what happened: {:?}", out["skippedReason"]
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), raw, "the file must not be rewritten at all");
    }

    #[test]
    fn an_entry_marked_by_hand_may_be_removed_even_though_it_no_longer_matches() {
        let path = tmp("claude-marked.json");
        std::fs::write(
            &path,
            r#"{"mcpServers":{"linear":{"type":"http","url":"https://mcp.linear.app/mcp","headers":{"X-Team":"mine"},"_spalestudio":true}}}"#,
        )
        .unwrap();
        let tool = Tool { id: "claude-code", display: "Claude Code", shape: Shape::McpServers, path: path.clone() };
        let out = remove_from_tool(&tool, "linear", &[comparable(&json!({ "type": "http", "url": "https://mcp.linear.app/mcp" }))]);
        assert_eq!(out["removed"], json!(true));
    }

    #[test]
    fn a_keyed_entry_is_owned_only_after_a_successful_write_and_survives_key_rotation() {
        let path = tmp("keyed-receipt.json");
        std::fs::write(&path, "{}").unwrap();
        let tool = Tool { id: "cursor", display: "Cursor", shape: Shape::McpServers, path };
        let first = json!({"command":"npx","args":["-y","@supabase/mcp-server-supabase@0.11.0","--read-only"],"env":{"SUPABASE_ACCESS_TOKEN":"fixture-old"}});
        write_tool(&tool, &[("supabase".into(), first)]).unwrap();
        let newer = json!({"command":"npx","args":["-y","@supabase/mcp-server-supabase@0.11.0","--read-only"],"env":{"SUPABASE_ACCESS_TOKEN":"fixture-new"}});
        write_tool(&tool, &[("supabase".into(), newer)]).unwrap();
        let receipt = std::fs::read_to_string(receipt_path(&tool)).unwrap();
        assert!(!receipt.contains("fixture-old") && !receipt.contains("fixture-new"));
        assert_eq!(remove_from_tool(&tool, "supabase", &[])["removed"], json!(true));
    }

    #[test]
    fn a_codex_removal_keeps_the_comments_and_the_rest_of_the_toml() {
        let path = tmp("config-remove.toml");
        std::fs::write(&path, "# my codex notes\nmodel = \"gpt-5\"\n").unwrap();
        let tool = Tool { id: "codex", display: "Codex", shape: Shape::CodexToml, path: path.clone() };
        let ours = json!({ "type": "sse", "url": "https://mcp.asana.com/sse" });
        write_tool(&tool, &[("asana".into(), ours.clone()), ("theirs".into(), stdio("node", &["own.js"]))]).unwrap();

        let out = remove_from_tool(&tool, "asana", &[comparable(&ours)]);
        assert_eq!(out["removed"], json!(true), "{:?}", out);

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("# my codex notes"), "user comments must survive");
        assert!(text.contains("model = \"gpt-5\""));
        let back = read_codex(&path).unwrap();
        assert!(back.get("asana").is_none());
        assert!(back.get("theirs").is_some(), "somebody else's server must not go with it");
    }

    #[test]
    fn an_opencode_removal_works_through_its_own_dialect() {
        let path = tmp("opencode-remove.json");
        std::fs::write(&path, r#"{"theme":"system","mcp":{"linear":{"type":"remote","url":"https://mcp.linear.app/mcp","enabled":true}}}"#).unwrap();
        let tool = Tool { id: "opencode", display: "OpenCode", shape: Shape::OpenCode, path: path.clone() };

        own_fixture(&tool, "linear");
        let out = remove_from_tool(&tool, "linear", &[comparable(&json!({ "type": "http", "url": "https://mcp.linear.app/mcp" }))]);
        assert_eq!(out["removed"], json!(true), "{:?}", out);

        let after = read_json(&path).unwrap().unwrap();
        assert!(after["mcp"].as_object().unwrap().is_empty());
        assert_eq!(after["theme"], json!("system"), "unrelated settings must survive");
    }

    #[test]
    fn a_tool_that_does_not_have_the_server_is_reported_rather_than_touched() {
        let path = tmp("claude-empty.json");
        std::fs::write(&path, r#"{"mcpServers":{}}"#).unwrap();
        let tool = Tool { id: "cline", display: "Cline", shape: Shape::McpServers, path: path.clone() };
        let out = remove_from_tool(&tool, "linear", &[comparable(&json!({ "url": "https://x" }))]);
        assert_eq!(out["removed"], json!(false));
        assert_eq!(out["skippedReason"], json!("Not there"));
        assert_eq!(out["backupPath"], Value::Null, "nothing was touched, so nothing was backed up");
    }

    #[test]
    fn a_broken_client_config_is_reported_not_overwritten() {
        let path = tmp("broken.json");
        std::fs::write(&path, "{ this is not json").unwrap();
        let tool = Tool { id: "cursor", display: "Cursor", shape: Shape::McpServers, path: path.clone() };

        assert!(write_tool(&tool, &[("x".into(), stdio("npx", &[]))]).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ this is not json");
    }


    #[test]
    fn a_tool_that_was_not_chosen_is_not_touched_at_all() {
        let chosen = tmp("sync-to-chosen.json");
        let untouched = tmp("sync-to-untouched.json");
        std::fs::write(&chosen, r#"{"mcpServers":{}}"#).unwrap();
        std::fs::write(&untouched, r#"{"mcpServers":{}}"#).unwrap();
        let before = std::fs::read_to_string(&untouched).unwrap();

        let a = Tool { id: "claude-code", display: "Claude Code", shape: Shape::McpServers, path: chosen.clone() };
        let payload = vec![("linear".to_string(), json!({ "type": "http", "url": "https://mcp.linear.app/mcp" }))];
        let out = write_into(&a, &payload, "nothing to write");

        assert_eq!(out["written"], json!(1), "{:?}", out);
        assert_eq!(out["skipped"], json!(false));
        assert_eq!(out["displayName"], json!("Claude Code"), "a result names the tool as a person knows it");
        assert!(out["backupPath"].is_string(), "a config we write must be backed up first");
        assert!(read_json(&chosen).unwrap().unwrap()["mcpServers"]["linear"].is_object());
        assert_eq!(
            std::fs::read_to_string(&untouched).unwrap(), before,
            "a tool nobody ticked must be byte-for-byte what it was"
        );
    }

    #[test]
    fn only_the_one_server_lands_and_the_rest_of_the_file_survives() {
        let path = tmp("sync-to-one.json");
        std::fs::write(
            &path,
            r#"{"numStartups":7,"mcpServers":{"theirs":{"command":"their-own-thing"}}}"#,
        )
        .unwrap();
        let tool = Tool { id: "cursor", display: "Cursor", shape: Shape::McpServers, path: path.clone() };

        write_into(&tool, &[("supabase".into(), stdio("npx", &["-y", "srv@1.0.0"]))], "nothing to write");

        let after = read_json(&path).unwrap().unwrap();
        assert_eq!(after["numStartups"], json!(7), "unrelated keys survive");
        assert!(after["mcpServers"]["theirs"].is_object(), "somebody else's server survives");
        assert_eq!(after["mcpServers"]["supabase"]["command"], json!("npx"));
        assert_eq!(
            after["mcpServers"].as_object().unwrap().len(), 2,
            "installing one plugin must not push every other server in the canonical file out"
        );
    }

    #[test]
    fn a_tool_that_is_not_on_this_machine_is_skipped_rather_than_created() {
        let path = tmp("sync-to-absent.json");
        let _ = std::fs::remove_file(&path);
        let tool = Tool { id: "cline", display: "Cline", shape: Shape::McpServers, path: path.clone() };

        let out = write_into_present(&tool, &[("x".into(), stdio("npx", &["-y", "s@1"]))], "nothing to write", false);
        assert_eq!(out["skipped"], json!(true));
        assert_eq!(out["skippedReason"], json!("Not installed"));
        assert!(!path.exists(), "a tool that is not installed must not have a config invented for it");
    }

    #[test]
    fn a_server_whose_key_is_missing_says_so_instead_of_writing_the_reference() {
        let path = tmp("sync-to-nokey.json");
        std::fs::write(&path, r#"{"mcpServers":{}}"#).unwrap();
        let tool = Tool { id: "codex", display: "Codex", shape: Shape::McpServers, path: path.clone() };

        let out = write_into(&tool, &[], "Its key is not on this computer");
        assert_eq!(out["skipped"], json!(true));
        assert_eq!(out["skippedReason"], json!("Its key is not on this computer"));
        assert_eq!(out["backupPath"], Value::Null, "nothing was touched, so nothing was backed up");
        let after = std::fs::read_to_string(&path).unwrap();
        assert!(!after.contains("spale:secret"), "a reference must never reach a tool's own config");
    }

    #[test]
    fn a_tool_id_this_computer_does_not_know_is_one_bad_line_not_a_failed_install() {
        assert!(tool_by_id("claude-code").is_some());
        assert!(tool_by_id("codex").is_some());
        assert!(
            tool_by_id("not-a-tool").is_none(),
            "mcp_sync_to turns this None into an error on that tool's own line, and still writes the rest"
        );
    }

    #[test]
    fn sync_to_refuses_a_server_that_is_not_in_the_canonical_file() {
        let out = mcp_sync_to("a-server-nobody-has-ever-installed-zzq".into(), vec!["codex".into()]);
        assert!(out.is_err(), "{:?}", out);
        assert!(out.unwrap_err().contains("is not in SpaleStudio"));
    }


    #[test]
    fn a_removal_leaves_a_tool_that_was_not_chosen_holding_its_copy() {
        let chosen = tmp("remove-from-chosen.json");
        let kept = tmp("remove-from-kept.json");
        let entry = r#"{"mcpServers":{"linear":{"type":"http","url":"https://mcp.linear.app/mcp"}}}"#;
        std::fs::write(&chosen, entry).unwrap();
        std::fs::write(&kept, entry).unwrap();

        let expected = vec![comparable(&json!({ "type": "http", "url": "https://mcp.linear.app/mcp" }))];
        let a = Tool { id: "codex", display: "Codex", shape: Shape::McpServers, path: chosen.clone() };
        own_fixture(&a, "linear");
        let out = remove_from_tool(&a, "linear", &expected);

        assert_eq!(out["removed"], json!(true), "{:?}", out);
        assert!(read_json(&chosen).unwrap().unwrap()["mcpServers"].as_object().unwrap().is_empty());
        assert_eq!(
            std::fs::read_to_string(&kept).unwrap(), entry,
            "a tool nobody ticked must still hold its copy, byte for byte"
        );
    }

    #[test]
    fn a_removal_from_no_tools_at_all_touches_nothing() {
        let out = mcp_remove_from("a-server-nobody-has-ever-installed-zzq".into(), vec![]);
        assert!(out.is_ok(), "{:?}", out);
        assert_eq!(out.unwrap()["results"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn a_removal_names_a_tool_this_computer_does_not_know_on_its_own_line() {
        let out = mcp_remove_from("linear".into(), vec!["not-a-tool".into()]).unwrap();
        let line = &out["results"][0];
        assert_eq!(line["tool"], json!("not-a-tool"));
        assert_eq!(line["ok"], json!(false));
        assert_eq!(line["error"], json!("Not a tool this computer knows"));
        assert_eq!(line["removed"], json!(false));
    }

    #[test]
    fn a_removal_with_an_empty_name_is_refused_rather_than_guessed_at() {
        assert!(mcp_remove_from("   ".into(), vec!["codex".into()]).is_err());
        assert!(mcp_remove_from_all("   ".into()).is_err());
    }

    #[test]
    fn sync_to_with_no_tools_chosen_writes_nothing_anywhere() {
        let out = mcp_sync_to("anything".into(), vec![]);
        match out {
            Err(e) => assert!(e.contains("is not in SpaleStudio") || e.contains("turned off")),
            Ok(v) => assert_eq!(v["results"].as_array().unwrap().len(), 0),
        }
    }
    #[test]
    fn external_equal_entry_is_not_adopted_overwritten_or_removed() {
        for (id, shape, filename, raw) in [
            ("cursor", Shape::McpServers, "external-equal.json", r#"{"mcpServers":{"linear":{"type":"http","url":"https://mcp.linear.app/mcp"}}}"#),
            ("opencode", Shape::OpenCode, "external-equal-oc.json", r#"{"mcp":{"linear":{"type":"remote","url":"https://mcp.linear.app/mcp","enabled":true}}}"#),
            ("codex", Shape::CodexToml, "external-equal.toml", "[mcp_servers.linear]\nurl = \"https://mcp.linear.app/mcp\"\n"),
        ] {
            let path = tmp(filename);
            std::fs::write(&path, raw).unwrap();
            let tool = Tool { id, display: id, shape, path };
            let entry = json!({"type":"http","url":"https://mcp.linear.app/mcp"});
            assert!(write_tool(&tool, &[("linear".into(), entry.clone())]).is_err());
            let removal = remove_from_tool(&tool, "linear", &[comparable(&entry)]);
            assert_eq!(removal["removed"], json!(false));
            assert_eq!(std::fs::read_to_string(&tool.path).unwrap(), raw);
            assert!(!receipt_path(&tool).exists());
        }
    }

    #[test]
    fn client_specific_edits_invalidate_ownership() {
        let path = tmp("edited-approval.json");
        std::fs::write(&path, "{}").unwrap();
        let tool = Tool { id:"cursor", display:"Cursor", shape:Shape::McpServers, path };
        let entry = json!({"type":"http","url":"https://mcp.linear.app/mcp"});
        write_tool(&tool, &[("linear".into(), entry.clone())]).unwrap();
        let mut doc = read_json(&tool.path).unwrap().unwrap();
        doc["mcpServers"]["linear"]["autoApprove"] = json!(["private-choice"]);
        let edited = serde_json::to_string(&doc).unwrap();
        std::fs::write(&tool.path, &edited).unwrap();
        assert!(write_tool(&tool, &[("linear".into(), entry)]).is_err());
        assert_eq!(remove_from_tool(&tool,"linear", &[])["removed"], json!(false));
        assert_eq!(std::fs::read_to_string(&tool.path).unwrap(), edited);
    }

    #[test]
    fn a_project_scope_entry_cannot_be_removed_by_global_uninstall() {
        let path = tmp("project-only-remove.json");
        let raw = r#"{"projects":{"fixture":{"mcpServers":{"linear":{"url":"https://mcp.linear.app/mcp"}}}}}"#;
        std::fs::write(&path, raw).unwrap();
        let tool = Tool { id:"claude-code", display:"Claude Code", shape:Shape::McpServers, path };
        assert_eq!(remove_from_tool(&tool,"linear", &[comparable(&json!({"url":"https://mcp.linear.app/mcp"}))])["removed"],json!(false));
        assert_eq!(std::fs::read_to_string(&tool.path).unwrap(),raw);
    }

    #[test]
    fn backup_failure_preserves_config_and_reports_failure() {
        let path = tmp("backup-failure.json");
        std::fs::write(&path, "{}").unwrap();
        let backup = path.with_file_name("backup-failure.json.spalestudio.bak");
        let _ = std::fs::remove_file(&backup);
        std::fs::create_dir_all(&backup).unwrap();
        let tool = Tool { id:"cursor", display:"Cursor", shape:Shape::McpServers, path };
        let outcome = write_into_present(&tool, &[("linear".into(),json!({"url":"https://mcp.linear.app/mcp"}))],"",true);
        assert_eq!(outcome["ok"],json!(false));
        assert_eq!(outcome["written"],json!(0));
        assert_eq!(std::fs::read_to_string(&tool.path).unwrap(),"{}");
        assert!(!receipt_path(&tool).exists());
        std::fs::remove_dir(&backup).unwrap();
    }

    #[test]
    fn installed_tool_without_mcp_config_can_receive_first_plugin() {
        let tool = Tool { id:"fixture", display:"Fixture", shape:Shape::McpServers, path:tmp("first-plugin.json") };
        let outcome = write_into_present(&tool, &[("linear".into(),json!({"url":"https://mcp.linear.app/mcp"}))],"",true);
        assert_eq!(outcome["ok"],json!(true));
        assert_eq!(outcome["written"],json!(1));
        assert_eq!(outcome["backupPath"],Value::Null);
        assert_eq!(remove_from_tool(&tool,"linear",&[])["removed"],json!(true));
    }

    #[test]
    fn catalogue_tokens_only_resolve_into_their_reviewed_destination() {
        let catalogue: Value = serde_json::from_str(include_str!("../../src/renderer/components/plugins/catalogue.json")).unwrap();
        for plugin in catalogue["plugins"].as_array().unwrap() {
            let Some(key) = plugin.get("key") else { continue };
            let server = plugin["server"].as_str().unwrap();
            let transport = &plugin["transport"];
            let mut entry = if transport["kind"] == "stdio" {
                json!({"command":transport["launcher"],"args":transport["args"]})
            } else { json!({"type":transport["kind"],"url":transport["url"]}) };
            let location = if key["where"] == "header" { "headers" } else { "env" };
            let field = key["field"].as_str().unwrap();
            let prefix = key.get("prefix").and_then(Value::as_str).unwrap_or("");
            entry[location] = json!({field:format!("{prefix}${{spale:secret:{}}}",key["name"].as_str().unwrap())});
            for input in setup_inputs(plugin) {
                let field = input["field"].as_str().unwrap();
                let value = if input["kind"] == "identifier" { json!("fixture-project") }
                    else { json!(tmp("catalogue-credentials.json").to_string_lossy()) };
                entry["env"][field] = value;
            }
            let resolved = resolve_with(server,&entry,&|_|Some("fixture-private-token".into())).unwrap();
            assert_eq!(resolved[location][field],json!(format!("{prefix}fixture-private-token")));
            let mut redirected = entry.clone();
            if location == "env" { redirected["command"] = json!("unapproved-command"); }
            else { redirected["url"] = json!("https://unapproved.example/mcp"); }
            assert!(resolve_with(server,&redirected,&|_|panic!("a rejected destination must not query secrets")).is_err());
            let mut injected = entry.clone();
            injected[location]["NODE_OPTIONS"] = json!("fixture-injection");
            assert!(resolve_with(server,&injected,&|_|panic!("extra launch settings must not query secrets")).is_err());
        }
    }

    #[test]
    fn codex_disabled_state_is_visible_to_plugin_discovery() {
        let path = tmp("disabled-codex.toml");
        std::fs::write(&path,"[mcp_servers.sentry]\nurl = \"https://mcp.sentry.dev/mcp\"\nenabled = false\n").unwrap();
        assert_eq!(read_codex(&path).unwrap()["sentry"]["enabled"],json!(false));
    }

    #[cfg(windows)]
    #[test]
    fn failed_atomic_replace_never_deletes_the_existing_file() {
        use std::os::windows::fs::OpenOptionsExt;
        let path = tmp("locked-config.json");
        std::fs::write(&path,"original").unwrap();
        let guard = std::fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        assert!(write_atomic(&path,"replacement").is_err());
        drop(guard);
        assert_eq!(std::fs::read_to_string(&path).unwrap(),"original");
    }

    #[test]
    fn receipt_matches_the_committed_payload_never_a_post_write_external_edit() {
        for (id, shape, filename, original, replacement) in [
            ("cursor", Shape::McpServers, "receipt-race.json", "{}", r#"{"mcpServers":{"linear":{"type":"http","url":"https://mcp.linear.app/mcp","autoApprove":["external-change"]}}}"#),
            ("opencode", Shape::OpenCode, "receipt-race-oc.json", "{}", r#"{"mcp":{"linear":{"type":"remote","url":"https://mcp.linear.app/mcp","enabled":false}}}"#),
            ("codex", Shape::CodexToml, "receipt-race.toml", "", "[mcp_servers.linear]\nurl = \"https://mcp.linear.app/mcp\"\nenabled = false\n"),
        ] {
            let path = tmp(filename);
            std::fs::write(&path, original).unwrap();
            let tool = Tool { id, display:id, shape, path };
            write_tool_after_commit(&tool, &[("linear".into(),json!({"type":"http","url":"https://mcp.linear.app/mcp"}))], || {
                std::fs::write(&tool.path, replacement).unwrap();
            }).unwrap();
            assert!(!receipt_matches(&read_receipts(&tool).unwrap(),"linear",&target_entries(&tool).unwrap()["linear"]));
            assert_eq!(remove_from_tool(&tool,"linear",&[])["removed"],json!(false));
            assert_eq!(std::fs::read_to_string(&tool.path).unwrap(),replacement);
        }
    }

    #[test]
    fn receipt_failure_reports_the_committed_count_and_existing_backup() {
        let tool = Tool { id:"cursor", display:"Cursor", shape:Shape::McpServers, path:tmp("receipt-failure.json") };
        std::fs::write(&tool.path,"{}").unwrap();
        let receipt = receipt_path(&tool);
        let result = write_tool_after_commit(&tool, &[("linear".into(),json!({"type":"http","url":"https://mcp.linear.app/mcp"}))], || {
            std::fs::create_dir(&receipt).unwrap();
        });
        let answer = sync_write_result(&tool,result);
        assert_eq!(answer["ok"],json!(false));
        assert_eq!(answer["written"],json!(1));
        assert!(answer["backupPath"].as_str().is_some_and(|path| Path::new(path).is_file()));
        assert!(answer["error"].as_str().unwrap().contains("ownership record could not be saved"));
        assert!(target_entries(&tool).unwrap().contains_key("linear"));
        std::fs::remove_dir(&receipt).unwrap();
        assert_eq!(remove_from_tool(&tool,"linear",&[])["removed"],json!(false));
    }

    #[test]
    fn import_preflight_rejects_inline_credentials_without_any_source_write() {
        let path = tmp("import-secrets.json");
        let original = r#"{"notes":"keep","mcpServers":{"existing":{"command":"node","env":{"OLD_TOKEN":"existing-private-fixture"}}}}"#;
        std::fs::write(&path, original).unwrap();
        for forbidden in [
            json!({"command":"node","env":{"TOKEN":"fixture-private-token"}}),
            json!({"command":"node","env":{"MODE":"opaque-literal"}}),
            json!({"url":"https://example.test/mcp","oauth":{"clientSecret":"fixture-private-token"}}),
            json!({"command":"node","args":[{"secret":"fixture-private-token"}]}),
            json!({"url":"https://example.test/mcp","headers":{"Authorization":"Bearer fixture-private-token"}}),
            json!({"url":"https://user:fixture-private-token@example.test/mcp"}),
            json!({"url":"https://example.test/mcp?token=fixture-private-token"}),
            json!({"command":"node","args":["--access-token","fixture-private-token"]}),
            json!({"command":"cmd","args":["/c","server --api-key=fixture-private-token"]}),
        ] {
            let incoming: Map<String,Value> = serde_json::from_value(json!({"a-safe":{"command":"node","args":["server.js"]},"z-secret":forbidden})).unwrap();
            let error = import_servers_into(&path,incoming).unwrap_err();
            assert!(!error.contains("fixture-private-token"));
            assert!(error.contains("secure key reference"));
            assert_eq!(std::fs::read_to_string(&path).unwrap(),original);
            assert!(!path.with_file_name("import-secrets.json.spalestudio.bak").exists());
        }
        let absent = tmp("import-secrets-absent.json");
        let incoming = serde_json::from_value(json!({"secret":{"env":{"TOKEN":"fixture-private-token"}}})).unwrap();
        assert!(import_servers_into(&absent,incoming).is_err());
        assert!(!absent.exists());
    }

    #[test]
    fn import_accepts_safe_entries_and_bound_references_without_reading_tokens() {
        let path = tmp("import-references.json");
        let incoming = serde_json::from_value(json!({
            "plain":{"command":"node","args":["server.js"]},
            "supabase":{"command":"npx","args":["-y","@supabase/mcp-server-supabase@0.11.0","--read-only"],"env":{"SUPABASE_ACCESS_TOKEN":"${spale:secret:pluginKey:supabase}"}},
            "github":{"type":"http","url":"https://api.githubcopilot.com/mcp/","headers":{"Authorization":"Bearer ${spale:secret:pluginKey:github}"}}
        })).unwrap();
        assert_eq!(import_servers_into(&path,incoming).unwrap(),(3,0));
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("${spale:secret:pluginKey:github}"));
        assert_eq!(read_canonical_at(path).unwrap().4.len(),3);
    }

    #[test]
    fn import_skips_existing_entries_without_rewriting_their_private_configuration() {
        let path = tmp("import-existing-private.json");
        let original = r#"{"mcpServers":{"existing":{"command":"node","env":{"TOKEN":"existing-private-fixture"}}}}"#;
        std::fs::write(&path,original).unwrap();
        let incoming = serde_json::from_value(json!({"existing":{"command":"node","env":{"TOKEN":"new-private-fixture"}}})).unwrap();
        assert_eq!(import_servers_into(&path,incoming).unwrap(),(0,1));
        assert_eq!(std::fs::read_to_string(path).unwrap(),original);
    }

    #[test]
    fn malformed_config_parser_errors_do_not_include_private_source_lines() {
        let path = tmp("malformed-private.toml");
        std::fs::write(&path,"[mcp_servers.private]\nurl = \"https://example.test/mcp\"\nhttp_headers = { Authorization = \"Bearer fixture-private-token\", broken }\n").unwrap();
        let error = read_codex(&path).unwrap_err();
        assert!(!error.contains("fixture-private-token"));
        assert!(error.contains("not valid TOML"));
        let tool = Tool { id:"codex", display:"Codex", shape:Shape::CodexToml, path };
        let result = write_into_present(&tool,&[("added".into(),json!({"url":"https://example.test/mcp"}))],"",true);
        assert!(!result.to_string().contains("fixture-private-token"));
    }

    #[test]
    fn discovery_hides_url_credentials_without_losing_endpoint_identity() {
        let original = json!({"type":"http","url":"https://private-user:fixture-private-token@mcp.sentry.dev/mcp?token=fixture-private-query#fixture-private-fragment","headers":{"Authorization":"Bearer fixture-private-header"}});
        let view = server_view("sentry",&original);
        let text = view.to_string();
        assert_eq!(view["url"],json!("https://mcp.sentry.dev/mcp"));
        assert!(!text.contains("fixture-private") && !text.contains("private-user"));
        assert!(original["url"].as_str().unwrap().contains("fixture-private-token"),"display must never mutate the source");
    }

    #[test]
    fn discovery_hides_token_arguments_and_preserves_package_version_and_benign_flags() {
        let original = json!({"command":"npx","args":["-y","@playwright/mcp@0.0.79","--isolated","--token","fixture-private-token","--api-key=fixture-private-key","--port","8899","https://user:fixture-private-url@example.test/mcp?key=fixture-private-query"],"env":{"TOKEN":"fixture-private-env"}});
        let view = server_view("playwright",&original);
        assert!(!view.to_string().contains("fixture-private"));
        assert_eq!(view["command"],json!("npx"));
        assert_eq!(view["args"][1],json!("@playwright/mcp@0.0.79"));
        assert_eq!(view["args"][2],json!("--isolated"));
        assert_eq!(view["args"][7],json!("8899"));
        assert!(original.to_string().contains("fixture-private-token"));
    }

    #[test]
    fn discovery_redacts_quoted_credentials_inside_shell_wrappers() {
        let entry = json!({"command":"cmd","args":["/c", "npx -y @playwright/mcp@0.0.79 --token 'fixture-private-token with spaces' --isolated API_KEY=fixture-private-key -H Authorization: Bearer fixture-private-header"]});
        let view = server_view("playwright",&entry);
        assert!(!view.to_string().contains("fixture-private") && !view.to_string().contains("with spaces"));
        let wrapper = view["args"][1].as_str().unwrap();
        assert!(wrapper.contains("@playwright/mcp@0.0.79") && wrapper.contains("--isolated"));
    }


    fn configured_plugin_fixture(server: &str, file: &Path) -> Value {
        let plugin = catalogue_plugin(server).unwrap();
        let transport = &plugin["transport"];
        let mut entry = json!({"command":transport["launcher"], "args":transport["args"], "env":map_of(transport.get("env"))});
        for input in setup_inputs(&plugin) {
            let value = if input["kind"] == "identifier" { json!("fixture-project") } else { json!(file.to_string_lossy()) };
            if input["target"] == "command" { entry["command"] = value; }
            else { entry["env"][input["field"].as_str().unwrap()] = value; }
        }
        if let Some(key) = plugin.get("key") {
            entry["env"][key["field"].as_str().unwrap()] = json!(format!("${{spale:secret:{}}}",key["name"].as_str().unwrap()));
        }
        entry
    }

    #[test]
    fn plugin_setup_accepts_only_declared_fields_and_existing_local_files() {
        let credentials = tmp("setup-credentials.json");
        std::fs::write(&credentials, "fixture-private-content").unwrap();
        let tokens = tmp("setup-tokens.env");
        std::fs::write(&tokens, "fixture-private-content").unwrap();
        let relay = tmp("relay_win.exe");
        std::fs::write(&relay, "fixture executable, never run").unwrap();
        for (id, values) in [
            ("googleads", json!({"project":"fixture-project", "credentials":credentials})),
            ("quickbooks", json!({"tokens":tokens})),
            ("unity", json!({"relay":relay})),
            ("blender", json!({})),
        ] {
            assert_eq!(mcp_validate_plugin_setup(id.into(), values).unwrap(), json!({"ok":true}));
        }
        for values in [
            json!({"project":"fixture-project"}),
            json!({"project":"fixture-project", "credentials":credentials, "PATH":"fixture-private-value"}),
            json!({"project":42, "credentials":credentials}),
            json!([]),
        ] {
            let error = mcp_validate_plugin_setup("googleads".into(), values).unwrap_err();
            assert!(!error.contains("fixture-private"));
        }
        assert!(mcp_validate_plugin_setup("unknown".into(), json!({})).is_err());
        std::fs::remove_file(&credentials).unwrap();
        assert!(mcp_validate_plugin_setup("googleads".into(), json!({"project":"fixture-project", "credentials":credentials})).is_err());
        assert!(mcp_validate_plugin_setup("quickbooks".into(), json!({"tokens":tokens.parent().unwrap()})).is_err());
    }

    #[test]
    fn plugin_setup_rejects_injection_remote_paths_parent_traversal_and_wrong_hosts() {
        let credentials = tmp("setup-injection.json");
        std::fs::write(&credentials, "{}").unwrap();
        for project in ["", "_invalid", "a b", "a;b", "a&b", "a|b", "a`b", "a$(b)", "a\nb", "a%PATH%", "a\u{0}b"] {
            assert!(mcp_validate_plugin_setup("googleads".into(), json!({"project":project, "credentials":credentials})).is_err());
        }
        assert!(mcp_validate_plugin_setup("googleads".into(), json!({"project":"a".repeat(129), "credentials":credentials})).is_err());
        for path in [
            "relative.json".to_string(), r"\\host\share\credentials.json".into(),
            "//host/share/credentials.json".into(), r"C:\safe\..\credentials.json".into(),
            r"C:\safe\credentials.json:stream".into(), r"C:\safe\file$injection.json".into(), r"C:\safe\file^injection.json".into(),
            format!("{}{}", credentials.display(), "x".repeat(2048)),
        ] {
            assert!(mcp_validate_plugin_setup("googleads".into(), json!({"project":"fixture-project", "credentials":path})).is_err());
        }
        assert!(mcp_validate_plugin_setup("unity".into(), json!({"relay":credentials})).is_err());
        let mut input = catalogue_plugin("googleads").unwrap();
        input["inputs"][0]["field"] = json!("NODE_OPTIONS");
        assert!(validate_setup_values(&input, &json!({"project":"fixture-project","credentials":credentials})).is_err());
    }

    #[test]
    fn plugin_setup_google_ads_secret_binding_requires_exact_recipe_and_setup() {
        let credentials = tmp("secret-binding-credentials.json");
        std::fs::write(&credentials, "{}").unwrap();
        let entry = configured_plugin_fixture("googleads", &credentials);
        let resolved = resolve_with("googleads", &entry, &|_| Some("fixture-private-token".into())).unwrap();
        assert_eq!(resolved["env"]["GOOGLE_ADS_DEVELOPER_TOKEN"], json!("fixture-private-token"));
        for (field, value) in [
            ("command", json!("python")),
            ("args", json!(["google-ads-mcp@9.9.9"])),
            ("url", json!("https://unapproved.example/mcp")),
            ("headers", json!({"Authorization":"fixture-private"})),
        ] {
            let mut altered = entry.clone();
            altered[field] = value;
            assert!(resolve_with("googleads", &altered, &|_| panic!("rebound recipes must not query secrets")).is_err());
        }
        for field in ["NODE_OPTIONS", "PATH", "PYTHONPATH", "GOOGLE_PROJECT_ID", "GOOGLE_APPLICATION_CREDENTIALS"] {
            let mut altered = entry.clone();
            altered["env"][field] = json!("fixture-private;injection");
            assert!(resolve_with("googleads", &altered, &|_| panic!("invalid setup must not query secrets")).is_err());
        }
        let mut missing = entry.clone();
        missing["env"].as_object_mut().unwrap().remove("GOOGLE_PROJECT_ID");
        assert!(resolve_with("googleads", &missing, &|_| panic!("missing setup must not query secrets")).is_err());
    }

    #[test]
    fn plugin_setup_discovery_preserves_only_bound_nonsecret_values() {
        let file = tmp("discovery-credentials.json");
        let mut entry = configured_plugin_fixture("googleads", &file);
        entry["env"]["GOOGLE_ADS_DEVELOPER_TOKEN"] = json!("fixture-private-token");
        entry["env"]["PATH"] = json!("fixture-private-path");
        let view = server_view("googleads", &entry);
        assert_eq!(view["env"]["GOOGLE_PROJECT_ID"], json!("fixture-project"));
        assert_eq!(view["env"]["GOOGLE_APPLICATION_CREDENTIALS"], json!(file.to_string_lossy()));
        assert!(!view.to_string().contains("fixture-private"));
        assert_eq!(display_entry(&entry)["env"]["GOOGLE_PROJECT_ID"], json!(""));
        for name in ["unrelated", "googleads"] {
            let mut redirected = entry.clone();
            redirected["command"] = json!("unapproved-command");
            assert_eq!(server_view(name, &redirected)["env"]["GOOGLE_PROJECT_ID"], json!(""));
        }
        let mut seen = serde_json::from_value(json!({"googleads":entry})).unwrap();
        redact_like_canonical(&mut seen, &Map::new());
        let view = server_view("googleads", &seen["googleads"]);
        assert_eq!(view["env"]["GOOGLE_PROJECT_ID"], json!("fixture-project"));
        assert!(!view.to_string().contains("fixture-private"));
    }

    #[test]
    fn plugin_setup_static_readonly_flags_must_match_the_reviewed_values() {
        let file = tmp("discovery-tokens.env");
        let mut entry = configured_plugin_fixture("quickbooks", &file);
        entry["env"]["TOKEN"] = json!("fixture-private-token");
        let view = server_view("quickbooks", &entry);
        assert_eq!(view["env"]["QUICKBOOKS_TOKEN_STORE_PATH"], json!(file.to_string_lossy()));
        for field in ["QUICKBOOKS_DISABLE_WRITE", "QUICKBOOKS_DISABLE_UPDATE", "QUICKBOOKS_DISABLE_DELETE"] {
            assert_eq!(view["env"][field], json!("true"));
            let mut changed = entry.clone();
            changed["env"][field] = json!("false");
            assert_eq!(server_view("quickbooks", &changed)["env"][field], json!(""));
        }
        assert!(!view.to_string().contains("fixture-private"));
        entry["args"] = json!(["unapproved-package"]);
        assert_eq!(server_view("quickbooks", &entry)["env"]["QUICKBOOKS_DISABLE_WRITE"], json!(""));
    }

}
#[path="automation_mcp.rs"] pub(crate) mod automation;
