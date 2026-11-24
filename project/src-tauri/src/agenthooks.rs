use serde_json::{json, Value};
use std::path::PathBuf;

fn read_hook_file(path:impl AsRef<std::path::Path>)->std::io::Result<String> {
    let path=path.as_ref();
    if let Some(result)=crate::addons_hooks::automation::read(path){return result;}
    std::fs::read_to_string(path)
}

const MARKER: &str = "spalecontest-agent.mjs";

const MARKER_HOOK: &str = "spalecontest-agent-hook.mjs";
const CODEX_NOTIFY_CHAIN_NAME: &str = "spalecontest-codex-notify-chain.mjs";
const CODEX_NOTIFY_CHAIN: &str = include_str!(concat!(env!("OUT_DIR"), "/codex_notify_chain.mjs"));
fn codex_notify_chain_path() -> PathBuf { crate::core::shared_dir().join(CODEX_NOTIFY_CHAIN_NAME) }


fn home() -> PathBuf {
    PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
}

fn relay() -> String {
    crate::core::shared_dir()
        .join("spalecontest-agent.mjs")
        .to_string_lossy()
        .replace('\\', "/")
}

fn shim() -> String {
    crate::core::shared_dir()
        .join(MARKER_HOOK)
        .to_string_lossy()
        .replace('\\', "/")
}

fn command(agent: &str, event: &str) -> String {
    format!("node \"{}\" --agent {} --event {}", relay(), agent, event)
}

pub(crate) fn hook_command(agent: &str, event: &str) -> String {
    format!("node \"{}\" --agent {} --event {}", shim(), agent, event)
}

pub(crate) fn ensure_shim() -> bool {
    crate::hooks::write_script(&crate::core::shared_dir().join(MARKER_HOOK), HOOK_SCRIPT_PROTECTED)
}

#[cfg(test)]
const HOOK_SCRIPT: &str = include_str!("agent_hook.js");
const HOOK_SCRIPT_PROTECTED: &str = include_str!(concat!(env!("OUT_DIR"), "/agent_hook.js"));

fn read_json(p: &PathBuf) -> Result<Value, String> {
    if !p.is_file() {
        return Ok(json!({}));
    }
    let text = read_hook_file(p).map_err(|e| e.to_string())?;
    if text.trim().is_empty() {
        return Ok(json!({}));
    }
    let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|_| format!("{} is not valid JSON, so nothing was changed.", p.display()))?;
    if !v.is_object() {
        return Err(format!(
            "{} is not a JSON object, so nothing was changed.",
            p.display()
        ));
    }
    Ok(v)
}

fn write_json(p: &PathBuf, v: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
    write_text(p, &format!("{text}\n"))
}

fn write_text(p: &PathBuf, text: &str) -> Result<(), String> {
    if let Some(result)=crate::addons_hooks::automation::write(p,text){return result;}
    if read_hook_file(p).ok().as_deref() == Some(text) {
        return Ok(());
    }
    back_up(p);
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension(format!("spale-{}.tmp", crate::core::new_uuid()));
    let result = std::fs::write(&tmp, text).and_then(|()| std::fs::rename(&tmp, p));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}

fn back_up(p: &PathBuf) {
    if crate::addons_hooks::automation::active(){return;}
    if !p.is_file() {
        return;
    }
    if let Some(dir) = p.parent() {
        let b = dir.join("backups");
        let _ = std::fs::create_dir_all(&b);
        if let Some(name) = p.file_name() {
            let _ = std::fs::copy(
                p,
                b.join(format!("{}.before-spale", name.to_string_lossy())),
            );
        }
    }
}

fn cmd_of(entry: &Value) -> &str {
    entry
        .get("command")
        .or_else(|| entry.get("bash"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
}

fn ours_cmd(c: &str) -> bool {
    c.contains(MARKER) || c.contains(MARKER_HOOK) || c.contains(CODEX_NOTIFY_CHAIN_NAME)
}

fn is_ours(entry: &Value) -> bool {
    ours_cmd(cmd_of(entry))
        || entry
            .get("hooks")
            .and_then(|h| h.as_array())
            .is_some_and(|l| l.iter().any(|x| ours_cmd(cmd_of(x))))
}


fn hooks_object(
    doc: &Value,
    path: &std::path::Path,
) -> Result<serde_json::Map<String, Value>, String> {
    match doc.get("hooks") {
        None | Some(Value::Null) => Ok(Default::default()),
        Some(Value::Object(o)) => Ok(o.clone()),
        Some(_) => Err(format!(
            "`hooks` in {} is not the shape SpaleStudio knows how to merge into, so nothing was changed.",
            path.display()
        )),
    }
}

fn hooks_list(
    hooks: &serde_json::Map<String, Value>,
    setting: &str,
    path: &std::path::Path,
) -> Result<Vec<Value>, String> {
    match hooks.get(setting) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(a)) => Ok(a.clone()),
        Some(_) => Err(format!(
            "`hooks.{setting}` in {} is not a list, so nothing was changed.",
            path.display()
        )),
    }
}

fn overflow_entry(agent: &str, event: &str, timeout: Option<u64>) -> Option<Value> {
    if agent != "antigravity" || event != "stop" {
        return None;
    }
    let mut entry = json!({ "type": "command", "command": hook_command(agent, crate::hooks::STOP_OVERFLOW) });
    if let Some(t) = timeout {
        entry["timeout"] = json!(t);
    }
    Some(entry)
}


fn install_flat(
    path: PathBuf,
    agent: &str,
    events: &[(&str, &str)],
    timeout: Option<u64>,
) -> Result<(), String> {
    let mut doc = read_json(&path)?;
    let mut hooks = hooks_object(&doc, &path)?;
    for (setting, event) in events {
        let mut list: Vec<Value> = hooks_list(&hooks, setting, &path)?;
        list.retain(|e| !is_ours(e));
        let mut entry = json!({ "type": "command", "command": command(agent, event) });
        if let Some(t) = timeout {
            entry["timeout"] = json!(t);
        }
        list.push(entry);
        list.extend(overflow_entry(agent, event, timeout));
        hooks.insert(setting.to_string(), Value::Array(list));
    }
    doc["hooks"] = Value::Object(hooks);
    write_json(&path, &doc)
}

fn install_grouped(path: PathBuf, agent: &str, events: &[(&str, &str)]) -> Result<(), String> {
    install_grouped_with(path, agent, events, false)
}

fn install_grouped_with(
    path: PathBuf,
    agent: &str,
    events: &[(&str, &str)],
    shim: bool,
) -> Result<(), String> {
    let mut doc = read_json(&path)?;
    let mut hooks = hooks_object(&doc, &path)?;
    for (setting, event) in events {
        let mut groups: Vec<Value> = hooks_list(&hooks, setting, &path)?;
        for g in groups.iter_mut() {
            if let Some(list) = g.get_mut("hooks").and_then(|h| h.as_array_mut()) {
                list.retain(|e| !is_ours(e));
            }
        }
        groups.retain(|g| {
            g.get("hooks")
                .and_then(|h| h.as_array())
                .is_some_and(|l| !l.is_empty())
        });
        let line = if shim {
            hook_command(agent, event)
        } else {
            command(agent, event)
        };
        let matcher = if agent == "codex" && matches!(*event, "PreToolUse" | "PostToolUse") {
            "^(apply_patch|Read|Edit|Write|MultiEdit|NotebookEdit)$"
        } else { "" };
        let mut handler = json!({ "type": "command", "command": line });
        if agent == "codex" { handler["timeout"] = json!(3); }
        groups.push(json!({ "matcher": matcher, "hooks": [handler] }));
        hooks.insert(setting.to_string(), Value::Array(groups));
    }
    doc["hooks"] = Value::Object(hooks);
    write_json(&path, &doc)
}

fn install_copilot(path: PathBuf) -> Result<(), String> {
    let events = [
        ("agentStop", "stop", 5u64),
        ("userPromptSubmitted", "user-prompt-submit", 5),
        ("errorOccurred", "error", 5),
        ("sessionEnd", "session-end", 3),
    ];
    let mut doc = read_json(&path)?;
    let mut hooks = hooks_object(&doc, &path)?;
    for (setting, event, t) in events {
        let mut list: Vec<Value> = hooks_list(&hooks, setting, &path)?;
        list.retain(|e| !is_ours(e));
        list.push(json!({ "type": "command", "bash": command("copilot", event), "timeoutSec": t }));
        hooks.insert(setting.to_string(), Value::Array(list));
    }
    doc["hooks"] = Value::Object(hooks);
    write_json(&path, &doc)
}

fn uninstall_json(path: PathBuf) -> Result<(), String> {
    if !path.is_file() {
        return Ok(());
    }
    let mut doc = read_json(&path)?;
    let Some(hooks) = doc.get("hooks").and_then(|h| h.as_object()).cloned() else {
        return Ok(());
    };
    let mut out = serde_json::Map::new();
    let mut changed = false;
    for (k, v) in hooks {
        let Some(list) = v.as_array() else {
            out.insert(k, v);
            continue;
        };
        let kept: Vec<Value> = list
            .iter()
            .filter_map(|e| {
                let mut e = e.clone();
                if let Some(inner) = e.get_mut("hooks").and_then(|h| h.as_array_mut()) {
                    inner.retain(|x| !is_ours(x));
                    return if inner.is_empty() { None } else { Some(e) };
                }
                if is_ours(&e) {
                    None
                } else {
                    Some(e)
                }
            })
            .collect();
        if kept.as_slice() != list.as_slice() {
            changed = true;
        }
        if !kept.is_empty() {
            out.insert(k, Value::Array(kept));
        } else {
            changed = true;
        }
    }
    if !changed {
        return Ok(());
    }
    if out.is_empty() {
        doc.as_object_mut().map(|o| o.remove("hooks"));
    } else {
        doc["hooks"] = Value::Object(out);
    }
    write_json(&path, &doc)
}

fn installed_json(path: &PathBuf) -> bool {
    read_json(path)
        .ok()
        .and_then(|d| d.get("hooks").cloned())
        .and_then(|h| h.as_object().cloned())
        .is_some_and(|h| {
            h.values()
                .any(|v| v.as_array().is_some_and(|l| l.iter().any(is_ours)))
        })
}

fn codex_dir() -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".codex"))
}
fn codex_path() -> PathBuf {
    codex_dir().join("config.toml")
}

fn codex_notify_parts(doc: &toml_edit::DocumentMut) -> Result<Option<Vec<String>>, String> {
    let Some(item) = doc.get("notify") else { return Ok(None); };
    let Some(parts) = item.as_array() else { return Err("Codex notify has an unsupported shape; it was preserved.".into()); };
    let parts = parts.iter().map(|v| v.as_str().map(str::to_owned).ok_or_else(|| "Codex notify contains a non-string argument.".to_string())).collect::<Result<Vec<_>,_>>()?;
    validate_codex_notify(&parts)?;
    Ok(Some(parts))
}
fn validate_codex_notify(parts: &[String]) -> Result<(), String> {
    if parts.is_empty() || parts.len() > 128 || parts[0].is_empty()
        || parts.iter().any(|s|s.contains('\0')) || parts.iter().map(String::len).sum::<usize>() > 128*1024 {
        return Err("Codex notify cannot be safely composed; its command was preserved.".into());
    }
    Ok(())
}
fn codex_direct_notify(parts: &[String]) -> bool {
    if parts.first().map(String::as_str)!=Some("node") {return false;}
    let Some(script)=parts.get(1) else{return false;};
    script==&shim() || script==&crate::core::shared_dir().join(MARKER).to_string_lossy()
        || script==MARKER || script==MARKER_HOOK
}
fn codex_direct_command() -> Vec<String> {
    vec!["node".into(),shim(),"--agent".into(),"codex".into(),"--event".into(),"Stop".into()]
}
fn codex_cua_wrapped_direct_with(parts: &[String], known_cua: &impl Fn(&str) -> bool) -> Option<Vec<String>> {
    if parts.len()!=4 || parts[1]!="turn-ended" || parts[2]!="--previous-notify" || !known_cua(&parts[0]) {return None;}
    let inner: Vec<String> = serde_json::from_str(&parts[3]).ok()?;
    codex_direct_notify(&inner).then_some(inner)
}
fn codex_cua_wrapped_direct(parts: &[String]) -> Option<Vec<String>> {
    codex_cua_wrapped_direct_with(parts, &codex_known_cua_runtime)
}
fn codex_cua_relative<'a>(path: &'a std::path::Path, root: &std::path::Path) -> Option<Vec<&'a str>> {
    if !path.is_absolute() || !root.is_absolute() { return None; }
    let relative = path.strip_prefix(root).ok()?;
    relative.components().map(|part| match part {
        std::path::Component::Normal(part) => part.to_str(), _ => None,
    }).collect()
}
fn codex_cua_package_tail(parts: &[&str]) -> bool {
    parts.len() == 7 && parts[..6] == ["bin", "node_modules", "@oai", "sky", "bin", "windows"]
        && matches!(parts[6], "codex-computer-use.exe" | "codex-computer-use-arm64.exe")
}
fn codex_cua_runtime_layout(path: &std::path::Path, root: &std::path::Path) -> bool {
    let Some(parts) = codex_cua_relative(path, root) else { return false; };
    parts.len() == 8 && parts[0].len() == 16 && parts[0].bytes().all(|byte| byte.is_ascii_hexdigit())
        && codex_cua_package_tail(&parts[1..])
}
fn codex_store_package_dir(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("OpenAI.Codex_") else { return false; };
    let Some((version_arch, publisher)) = rest.rsplit_once("__") else { return false; };
    if publisher != "2p2nqsd0c76g0" { return false; }
    let Some((version, arch)) = version_arch.rsplit_once('_') else { return false; };
    matches!(arch, "x64" | "arm64") && version.split('.').count() == 4
        && version.split('.').all(|part| (1..=10).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_digit()))
}
fn codex_cua_store_layout(path: &std::path::Path, root: &std::path::Path) -> bool {
    let Some(parts) = codex_cua_relative(path, root) else { return false; };
    parts.len() == 11 && codex_store_package_dir(parts[0])
        && parts[1..4] == ["app", "resources", "cua_node"] && codex_cua_package_tail(&parts[4..])
}
fn codex_cua_layout_root(path: &std::path::Path) -> Option<PathBuf> {
    if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|value| !value.is_empty()) {
        let root = PathBuf::from(local).join("OpenAI/Codex/runtimes/cua_node");
        if codex_cua_runtime_layout(path, &root) { return Some(root); }
    }
    for name in ["ProgramW6432", "ProgramFiles"] {
        let Some(programs) = std::env::var_os(name).filter(|value| !value.is_empty()) else { continue; };
        let root = PathBuf::from(programs).join("WindowsApps");
        if codex_cua_store_layout(path, &root) { return Some(root); }
    }
    None
}
fn codex_known_cua_runtime(executable: &str) -> bool {
    let path = std::path::Path::new(executable);
    let Some(root) = codex_cua_layout_root(path) else { return false; };
    if !path.is_file() { return false; }
    if !path.ancestors().all(|part| std::fs::symlink_metadata(part).is_ok_and(|metadata| {
        #[cfg(windows)] { use std::os::windows::fs::MetadataExt;
            !metadata.file_type().is_symlink() && metadata.file_attributes() & 0x400 == 0 }
        #[cfg(not(windows))] { !metadata.file_type().is_symlink() }
    })) { return false; }
    let (Ok(path), Ok(root)) = (path.canonicalize(), root.canonicalize()) else { return false; };
    if !path.starts_with(root) { return false; }
    let Some(package) = path.ancestors().nth(3).map(|sky| sky.join("package.json")) else { return false; };
    crate::addons_hooks::read_text(&package).ok().flatten().and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .is_some_and(|package| package["name"] == "@oai/sky")
}
fn codex_notify_previous(parts: &[String]) -> Result<Option<Vec<String>>, String> {
    codex_notify_previous_with(parts, &codex_known_cua_runtime, 0)
}
fn codex_notify_previous_with(parts: &[String], known_cua: &impl Fn(&str) -> bool, depth: usize) -> Result<Option<Vec<String>>, String> {
    validate_codex_notify(parts)?;
    if depth > 8 { return Err("The Codex notification wrapper chain is too deep; it was preserved.".into()); }
    let path = codex_notify_chain_path().to_string_lossy().into_owned();
    if parts.get(1) != Some(&path) {
        if parts.get(1).is_some_and(|arg|std::path::Path::new(arg).file_name().is_some_and(|name|name==CODEX_NOTIFY_CHAIN_NAME)) {
            return Err("The Codex notification chain path changed; its previous command was preserved.".into());
        }
        if parts.len() == 4 && parts[1] == "turn-ended" && parts[2] == "--previous-notify" && known_cua(&parts[0]) {
            let previous: Vec<String> = serde_json::from_str(&parts[3])
                .map_err(|_| "The CUA notification wrapper has invalid previous arguments; it was preserved.".to_string())?;
            if let Some(previous) = codex_notify_previous_with(&previous, known_cua, depth + 1)? {
                let mut restored = parts.to_vec();
                restored[3] = serde_json::to_string(&previous).map_err(|_| "Could not preserve CUA notify arguments.".to_string())?;
                return Ok(Some(restored));
            }
        }
        return Ok(None);
    }
    if parts.len()!=4 || parts[0]!="node" || parts[2]!="--previous-notify" {
        return Err("The Codex notification chain is not valid; it was preserved.".into());
    }
    let previous: Vec<String> = serde_json::from_str(&parts[3]).map_err(|_| "The preserved Codex notification command could not be read.".to_string())?;
    validate_codex_notify(&previous)?;
    if previous.iter().any(|arg|ours_cmd(arg)) {
        return Err("The preserved notify may already forward Studio; it was kept to avoid duplicate delivery.".into());
    }
    if previous.get(1).is_some_and(|arg|std::path::Path::new(arg).file_name().is_some_and(|name|name==CODEX_NOTIFY_CHAIN_NAME)) {
        return Err("A recursive Codex notification chain was preserved without running it.".into());
    }
    Ok(Some(previous))
}
fn codex_notify_command(doc: &toml_edit::DocumentMut, compose: bool) -> Result<Vec<String>, String> {
    codex_notify_command_with(doc, compose, &codex_known_cua_runtime)
}
fn codex_notify_command_with(doc: &toml_edit::DocumentMut, compose: bool, known_cua: &impl Fn(&str) -> bool) -> Result<Vec<String>, String> {
    if let Some(parts) = codex_notify_parts(doc)? {
        if let Some(inner) = codex_cua_wrapped_direct_with(&parts, known_cua) {
            let direct = codex_direct_command();
            if inner == direct { return Ok(parts); }
            let mut wrapped = parts;
            wrapped[3] = serde_json::to_string(&direct).map_err(|_| "Could not preserve CUA notify arguments.".to_string())?;
            return Ok(wrapped);
        }
        let previous = codex_notify_previous_with(&parts, known_cua, 0)?;
        if previous.is_some() { return Ok(parts); }
        if !codex_direct_notify(&parts) {
            if previous.is_none() && !compose {
                return Err("Codex already has a custom notify command. It was preserved; connect its completion hook in Addons.".into());
            }
            if previous.is_none() && parts.iter().any(|arg|ours_cmd(arg)) {
                return Err("The existing notify may already forward Studio; it was kept to avoid duplicate delivery.".into());
            }
            let previous = previous.unwrap_or(parts);
            return Ok(vec!["node".into(),codex_notify_chain_path().to_string_lossy().into_owned(),"--previous-notify".into(),
                serde_json::to_string(&previous).map_err(|_|"Could not preserve Codex notify arguments.".to_string())?]);
        }
    }
    Ok(codex_direct_command())
}
fn restore_codex_notify_chain(text: &str) -> Result<Option<String>, String> {
    restore_codex_notify_chain_with(text, &codex_known_cua_runtime)
}
fn restore_codex_notify_chain_with(text: &str, known_cua: &impl Fn(&str) -> bool) -> Result<Option<String>, String> {
    let mut doc: toml_edit::DocumentMut = text.parse().map_err(|_|"Codex config is invalid TOML; it was preserved.".to_string())?;
    let Some(parts)=codex_notify_parts(&doc)? else{return Ok(None);};
    let previous=if codex_cua_wrapped_direct_with(&parts, known_cua).is_some() {parts[..2].to_vec()} else {
        let Some(previous)=codex_notify_previous_with(&parts, known_cua, 0)? else{return Ok(None);};
        previous
    };
    let mut command=toml_edit::Array::new();for part in previous {command.push(part);}
    doc["notify"]=toml_edit::value(command);
    Ok(Some(doc.to_string()))
}

fn codex_line() -> String {
    let esc = |s: &str| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""));
    let parts = ["node", &shim(), "--agent", "codex", "--event", "Stop"];
    format!(
        "notify = [{}]",
        parts.iter().map(|p| esc(p)).collect::<Vec<_>>().join(", ")
    )
}

fn install_codex() -> Result<(), String> {
    let p = codex_path();
    let text = if p.is_file() {
        read_hook_file(&p).map_err(|e| e.to_string())?
    } else {
        String::new()
    };
    if text.parse::<toml_edit::DocumentMut>().ok().and_then(|doc| codex_notify_parts(&doc).ok().flatten())
        .and_then(|parts| codex_cua_wrapped_direct(&parts)).is_some_and(|inner| inner == codex_direct_command()) {
        return Ok(());
    }
    let mut out: Vec<String> = Vec::new();
    let mut placed = false;
    let mut in_table = false;
    for line in text.lines() {
        let t = line.trim_start();
        if t.starts_with('[') {
            if !placed {
                out.push(codex_line());
                placed = true;
            }
            in_table = true;
        }
        if !in_table && t.starts_with("notify") && t[6..].trim_start().starts_with('=') {
            if !ours_cmd(line) {
                out.push(format!("# {}", line.trim()));
            }
            continue;
        }
        out.push(line.to_string());
    }
    if !placed {
        out.push(codex_line());
    }
    back_up(&p);
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    write_text(&p, &format!("{}\n", out.join("\n").trim_end()))
}

fn uninstall_codex() -> Result<(), String> {
    let p = codex_path();
    if !p.is_file() {
        return Ok(());
    }
    let text = read_hook_file(&p).map_err(|e| e.to_string())?;
    if let Some(restored)=restore_codex_notify_chain(&text)? {return write_text(&p,&restored);}
    let doc:toml_edit::DocumentMut=text.parse().map_err(|_|"Codex config is invalid TOML; it was preserved.".to_string())?;
    if !codex_notify_parts(&doc)?.is_some_and(|parts|codex_direct_notify(&parts)) {return Ok(());}
    if !text
        .lines()
        .any(|l| ours_cmd(l) && l.trim_start().starts_with("notify"))
    {
        return Ok(());
    }
    let mut restored = false;
    let kept: Vec<String> = text
        .lines()
        .filter(|l| !(ours_cmd(l) && l.trim_start().starts_with("notify")))
        .map(|l| {
            let t = l.trim_start();
            let theirs =
                t.starts_with('#') && t[1..].trim_start().starts_with("notify") && !ours_cmd(l);
            if !restored && theirs {
                restored = true;
                t[1..].trim_start().to_string()
            } else {
                l.to_string()
            }
        })
        .collect();
    back_up(&p);
    write_text(&p, &format!("{}\n", kept.join("\n").trim_end()))
}

fn installed_codex() -> bool {
    let Ok(text)=read_hook_file(codex_path()) else{return false;};
    let Ok(doc)=text.parse::<toml_edit::DocumentMut>() else{return false;};
    let Ok(Some(parts))=codex_notify_parts(&doc) else{return false;};
    codex_direct_notify(&parts) || codex_cua_wrapped_direct(&parts).is_some() || matches!(codex_notify_previous(&parts),Ok(Some(_)))
}

fn codex_hooks_path() -> PathBuf {
    codex_dir().join("hooks.json")
}

const CODEX_HOOKS: [(&str, &str); 6] = [
    ("SessionStart", "SessionStart"),
    ("UserPromptSubmit", "UserPromptSubmit"),
    ("PreToolUse", "PreToolUse"),
    ("PostToolUse", "PostToolUse"),
    ("Interrupt", "Interrupt"),
    ("SessionEnd", "SessionEnd"),
];

fn install_codex_hooks() -> Result<(), String> {
    install_grouped_with(codex_hooks_path(), "codex", &CODEX_HOOKS, true)
}

fn uninstall_codex_hooks() -> Result<(), String> {
    uninstall_json(codex_hooks_path())
}

fn kimi_dir() -> PathBuf {
    let newer = home().join(".kimi-code");
    let older = home().join(".kimi");
    if newer.is_dir() || !older.is_dir() {
        newer
    } else {
        older
    }
}

fn kimi_path() -> PathBuf {
    kimi_dir().join("config.toml")
}

const KIMI_HOOKS: [&str; 6] = ["SessionStart", "UserPromptSubmit", "SessionEnd", "Stop", "StopFailure", "Interrupt"];

fn install_kimi() -> Result<(), String> {
    install_kimi_at(kimi_path())
}

fn install_kimi_at(p: PathBuf) -> Result<(), String> {
    let text = if p.is_file() {
        read_hook_file(&p).map_err(|e| e.to_string())?
    } else {
        String::new()
    };
    let mut doc: toml_edit::DocumentMut = text.parse().map_err(|e| {
        format!(
            "{} is not valid TOML, so nothing was changed: {e}",
            p.display()
        )
    })?;

    let existing = match doc.get("hooks") {
        None => None,
        Some(item) if item.is_array_of_tables() => item.as_array_of_tables(),
        Some(_) => {
            return Err(format!(
                "`hooks` in {} is not the [[hooks]] list SpaleStudio knows how to merge into, so nothing was changed.",
                p.display()
            ))
        }
    };
    let mut kept = toml_edit::ArrayOfTables::new();
    if let Some(existing) = existing {
        for t in existing.iter() {
            let cmd = t.get("command").and_then(|v| v.as_str()).unwrap_or("");
            if !ours_cmd(cmd) {
                kept.push(t.clone());
            }
        }
    }
    for event in KIMI_HOOKS {
        let mut t = toml_edit::Table::new();
        t["event"] = toml_edit::value(event);
        t["command"] = toml_edit::value(hook_command("kimi", event));
        t["timeout"] = toml_edit::value(10i64);
        kept.push(t);
    }
    doc["hooks"] = toml_edit::Item::ArrayOfTables(kept);

    back_up(&p);
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    write_text(&p, &doc.to_string())
}

fn uninstall_kimi() -> Result<(), String> {
    uninstall_kimi_at(kimi_path())
}

fn uninstall_kimi_at(p: PathBuf) -> Result<(), String> {
    if !p.is_file() {
        return Ok(());
    }
    let text = read_hook_file(&p).map_err(|e| e.to_string())?;
    let mut doc: toml_edit::DocumentMut = text.parse().map_err(|e| {
        format!(
            "{} is not valid TOML, so nothing was changed: {e}",
            p.display()
        )
    })?;
    let Some(existing) = doc
        .get("hooks")
        .and_then(|h| h.as_array_of_tables())
        .cloned()
    else {
        return Ok(());
    };
    let mut kept = toml_edit::ArrayOfTables::new();
    let mut removed = false;
    for t in existing.iter() {
        if ours_cmd(t.get("command").and_then(|v| v.as_str()).unwrap_or("")) {
            removed = true;
        } else {
            kept.push(t.clone());
        }
    }
    if !removed {
        return Ok(());
    }
    back_up(&p);
    if kept.is_empty() {
        doc.as_table_mut().remove("hooks");
    } else {
        doc["hooks"] = toml_edit::Item::ArrayOfTables(kept);
    }
    write_text(&p, &doc.to_string())
}

fn installed_kimi() -> bool {
    installed_kimi_at(kimi_path())
}

fn installed_kimi_at(p: PathBuf) -> bool {
    read_hook_file(p)
        .ok()
        .and_then(|t| t.parse::<toml_edit::DocumentMut>().ok())
        .and_then(|d| d.get("hooks").and_then(|h| h.as_array_of_tables()).cloned())
        .is_some_and(|a| {
            a.iter()
                .any(|t| ours_cmd(t.get("command").and_then(|v| v.as_str()).unwrap_or("")))
        })
}

fn opencode_dir() -> PathBuf {
    std::env::var_os("OPENCODE_CONFIG_DIR")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::var_os("XDG_CONFIG_HOME")
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| home().join(".config"))
                .join("opencode")
        })
}

fn opencode_plugin() -> PathBuf {
    opencode_dir().join("plugins").join("spalestudio-contest-notify.js")
}

fn opencode_source() -> String {
    let shim = shim();
    include_str!(concat!(env!("OUT_DIR"), "/opencode_notify.js")).replace("%SHIM%", &shim)
}

fn install_opencode() -> Result<(), String> {
    let p = opencode_plugin();
    if let Some(dir) = p.parent() { std::fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    write_text(&p, &opencode_source())
}

fn uninstall_opencode() -> Result<(), String> {
    uninstall_opencode_at(&opencode_plugin(), &opencode_source())
}
fn uninstall_opencode_at(path: &std::path::Path, expected: &str) -> Result<(), String> {
    if let Some(result)=crate::addons_hooks::automation::remove(path,expected){return result;}
    use std::io::Read;
    if !path.try_exists().map_err(|_|"The OpenCode plugin could not be checked.")? { return Ok(()); }
    let ordinary = |p:&std::path::Path| std::fs::symlink_metadata(p).is_ok_and(|m| {
        #[cfg(windows)] {use std::os::windows::fs::MetadataExt; !m.file_type().is_symlink() && m.file_attributes() & 0x400 == 0}
        #[cfg(not(windows))] {!m.file_type().is_symlink()}
    });
    if !path.ancestors().all(ordinary) {return Err("Linked OpenCode plugin paths are preserved.".into());}
    #[cfg(not(windows))] {return Err("Safe OpenCode plugin removal is not supported by this build.".into());}
    #[cfg(windows)] {
        use std::os::windows::{fs::OpenOptionsExt,io::AsRawHandle};
        use windows::Win32::Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION,SetFileInformationByHandle,FileDispositionInfo,FILE_DISPOSITION_INFO};
        let mut parents=Vec::new();
        for parent in path.ancestors().skip(1) {
            let handle=std::fs::OpenOptions::new().read(true).share_mode(1).custom_flags(0x02000000|0x00200000).open(parent).map_err(|_|"The OpenCode plugin folder could not be locked.")?;
            if !ordinary(parent) {return Err("Linked OpenCode plugin folders are preserved.".into());}
            parents.push(handle);
        }
        let mut file=std::fs::OpenOptions::new().read(true).access_mode(0x80000000|0x00010000).share_mode(0).custom_flags(0x00200000).open(path).map_err(|_|"The OpenCode plugin is in use or cannot be removed.")?;
        if !ordinary(path) || !file.metadata().map_err(|_|"The OpenCode plugin could not be checked.")?.is_file() {return Err("The OpenCode plugin is not a regular file; it was kept.".into());}
        let handle=windows::Win32::Foundation::HANDLE(file.as_raw_handle());
        let mut info=BY_HANDLE_FILE_INFORMATION::default();
        if unsafe {GetFileInformationByHandle(handle,&mut info)}.is_err() || info.nNumberOfLinks!=1 {return Err("Linked OpenCode plugins are preserved.".into());}
        let mut bytes=Vec::new();(&mut file).take(2*1024*1024+1).read_to_end(&mut bytes).map_err(|_|"The OpenCode plugin could not be read.")?;
        if bytes!=expected.as_bytes() {return Err("The OpenCode plugin differs from this Studio version. It was kept; review your local changes before uninstalling.".into());}
        let disposition=FILE_DISPOSITION_INFO{DeleteFile:true};
        unsafe {SetFileInformationByHandle(handle,FileDispositionInfo,&disposition as *const _ as *const std::ffi::c_void,std::mem::size_of_val(&disposition) as u32)}.map_err(|_|"The OpenCode plugin could not be removed; it was kept.")?;
        drop(file);
        if !matches!(path.try_exists(),Ok(false)) {return Err("OpenCode plugin removal could not be verified. Refresh to check it.".into());}
        Ok(())
    }
}


struct Agent {
    id: &'static str,
    name: &'static str,
    present: fn() -> bool,
    install: fn() -> Result<(), String>,
    uninstall: fn() -> Result<(), String>,
    installed: fn() -> bool,
}

fn on_path(exe: &str) -> bool {
    let path = std::env::var("PATH").unwrap_or_default();
    path.split(';').any(|d| {
        [".exe", ".cmd", ".bat", ""]
            .iter()
            .any(|e| PathBuf::from(d).join(format!("{exe}{e}")).exists())
    })
}

fn agents() -> Vec<Agent> {
    vec![
        Agent {
            id: "codex",
            name: "Codex",
            present: || on_path("codex") || codex_path().is_file(),
            install: || {
                install_codex()?;
                install_codex_hooks()
            },
            uninstall: || {
                uninstall_codex()?;
                uninstall_codex_hooks()
            },
            installed: || installed_codex() || installed_json(&codex_hooks_path()),
        },
        Agent {
            id: "kimi",
            name: "Kimi",
            present: || {
                on_path("kimi")
                    || home().join(".kimi-code").is_dir()
                    || home().join(".kimi").is_dir()
            },
            install: install_kimi,
            uninstall: uninstall_kimi,
            installed: installed_kimi,
        },
        Agent {
            id: "antigravity",
            name: "Antigravity",
            present: || {
                on_path("antigravity") || home().join(".gemini").join("settings.json").is_file()
            },
            install: || {
                install_flat(
                    home().join(".gemini").join("settings.json"),
                    "antigravity",
                    &[("AfterAgent", "stop"), ("SessionEnd", "session-end")],
                    Some(10_000),
                )
            },
            uninstall: || uninstall_json(home().join(".gemini").join("settings.json")),
            installed: || installed_json(&home().join(".gemini").join("settings.json")),
        },
        Agent {
            id: "opencode",
            name: "OpenCode",
            present: || on_path("opencode") || opencode_dir().is_dir(),
            install: install_opencode,
            uninstall: uninstall_opencode,
            installed: || opencode_plugin().is_file(),
        },
        Agent {
            id: "cursor",
            name: "Cursor",
            present: || {
                on_path("cursor-agent") || on_path("cursor") || home().join(".cursor").is_dir()
            },
            install: || {
                install_flat(
                    home().join(".cursor").join("hooks.json"),
                    "cursor",
                    &[("stop", "stop"), ("afterAgentResponse", "agent-response")],
                    None,
                )
            },
            uninstall: || uninstall_json(home().join(".cursor").join("hooks.json")),
            installed: || installed_json(&home().join(".cursor").join("hooks.json")),
        },
        Agent {
            id: "droid",
            name: "Droid",
            present: || on_path("droid") || home().join(".factory").is_dir(),
            install: || {
                install_grouped(
                    home().join(".factory").join("settings.json"),
                    "droid",
                    &[
                        ("Stop", "stop"),
                        ("UserPromptSubmit", "user-prompt-submit"),
                        ("Notification", "notification"),
                        ("SessionEnd", "session-end"),
                    ],
                )
            },
            uninstall: || uninstall_json(home().join(".factory").join("settings.json")),
            installed: || installed_json(&home().join(".factory").join("settings.json")),
        },
        Agent {
            id: "copilot",
            name: "Copilot",
            present: || on_path("copilot") || home().join(".copilot").is_dir(),
            install: || install_copilot(home().join(".copilot").join("config.json")),
            uninstall: || uninstall_json(home().join(".copilot").join("config.json")),
            installed: || installed_json(&home().join(".copilot").join("config.json")),
        },
    ]
}


pub fn list() -> Value {
    json!(agents()
        .iter()
        .map(|a| json!({
            "id": a.id, "displayName": a.name,
            "present": (a.present)(), "installed": (a.installed)(),
        }))
        .collect::<Vec<_>>())
}

fn config_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    &LOCK
}

pub(crate) fn automation_configuration_paths(id:&str)->Result<Vec<PathBuf>,String> {
    Ok(match id {
        "claude"=>vec![home().join(".claude/settings.json")],
        "codex"=>vec![codex_path(),codex_hooks_path()],
        "kimi"=>vec![kimi_path()],
        "opencode"=>vec![opencode_plugin()],
        "antigravity"=>vec![home().join(".gemini/settings.json")],
        "cursor"=>vec![home().join(".cursor/hooks.json")],
        "droid"=>vec![home().join(".factory/settings.json")],
        "copilot"=>vec![home().join(".copilot/config.json")],
        _=>return Err("Unknown hook provider".into()),
    })
}

pub(crate) fn automation_notify_metadata_paths(text:&str)->Result<Vec<PathBuf>,String>{
    let doc:toml_edit::DocumentMut=text.parse().map_err(|_|"Codex configuration is invalid; it was preserved")?;
    let Some(mut parts)=codex_notify_parts(&doc)? else{return Ok(vec![]);};
    let mut paths=vec![];
    for _ in 0..9 {
        if parts.len()!=4||parts[1]!="turn-ended"||parts[2]!="--previous-notify"{return Ok(paths);}
        let path=std::path::Path::new(&parts[0]);
        if codex_cua_layout_root(path).is_none(){return Ok(paths);}
        let package=path.ancestors().nth(3).ok_or("Invalid CUA package layout")?.join("package.json");
        if !paths.contains(&package){paths.push(package);}
        parts=serde_json::from_str(&parts[3]).map_err(|_|"Invalid CUA notification wrapper; it was preserved")?;
    }
    Err("Codex notification wrappers exceed the existing depth limit".into())
}

pub fn swarm_hook_supported(id: &str) -> bool {
    matches!(
        id,
        "claude" | "codex" | "opencode" | "kimi" | "cursor" | "droid" | "copilot"
    )
}

#[cfg(test)]
fn install_codex_swarm_at(path: PathBuf) -> Result<(), String> { install_codex_notify_at(path,false) }
fn install_codex_notify_at(path: PathBuf, compose: bool) -> Result<(), String> {
    let text=if path.is_file(){read_hook_file(&path).map_err(|e|e.to_string())?}else{String::new()};
    let mut doc:toml_edit::DocumentMut=text.parse().map_err(|_|"Codex config is invalid TOML; it was preserved.".to_string())?;
    let parts=codex_notify_command(&doc,compose)?;
    if codex_notify_previous(&parts)?.is_some() && !crate::hooks::write_script(&codex_notify_chain_path(),CODEX_NOTIFY_CHAIN) {
        return Err("Could not prepare the preserved Codex notification chain.".into());
    }
    let mut command=toml_edit::Array::new();for part in parts {command.push(part);}
    doc["notify"]=toml_edit::value(command);
    write_text(&path,&doc.to_string())
}

pub fn ensure_addon(id: &str) -> Value { ensure_with_notify_composition(id,true) }
fn ensure_with_notify_composition(id: &str, compose: bool) -> Value {
    let _guard = config_lock().lock().unwrap_or_else(|e| e.into_inner());
    let result = (|| -> Result<(), String> {
        if !swarm_hook_supported(id) {
            return Err(format!("{id} has no verified automatic handoff adapter. Its CLI must exit, or you can stop it after its work is safely complete, before a queued worker uses its slot."));
        }
        if !crate::hooks::ensure_relay() || !ensure_shim() {
            return Err("Could not prepare authenticated completion scripts.".into());
        }
        if id == "claude" {
            return crate::hooks::ensure_swarm_entries();
        }
        if id == "codex" {
            install_codex_notify_at(codex_path(),compose)?;
            return install_codex_hooks();
        }
        if id == "opencode" {
            let path = opencode_plugin();
            if path.is_file()
                && !read_hook_file(&path)
                    .map_err(|e| e.to_string())?
                    .contains(MARKER)
            {
                return Err(
                    "The OpenCode completion plugin path contains a custom file; it was preserved."
                        .into(),
                );
            }
        }
        let agent = agents()
            .into_iter()
            .find(|a| a.id == id)
            .ok_or("No completion adapter")?;
        (agent.install)()
    })();
    match result {
        Ok(()) => json!({"cooperative":true}),
        Err(reason) => json!({"cooperative":false,"reason":reason}),
    }
}

pub fn install(id: &str) -> Value {
    let _guard = config_lock().lock().unwrap_or_else(|e| e.into_inner());
    if !crate::hooks::ensure_relay() {
        return json!({ "ok": false, "error": "Could not write the relay script." });
    }
    if !ensure_shim() {
        return json!({ "ok": false, "error": "Could not write the hook script." });
    }
    match agents().iter().find(|a| a.id == id) {
        Some(a) => match (a.install)() {
            Ok(()) => json!({ "ok": true, "installed": true }),
            Err(e) => json!({ "ok": false, "error": e }),
        },
        None => json!({ "ok": false, "error": "Unknown agent." }),
    }
}

pub fn uninstall(id: &str) -> Value {
    let _guard = config_lock().lock().unwrap_or_else(|e| e.into_inner());
    match agents().iter().find(|a| a.id == id) {
        Some(a) => match (a.uninstall)() {
            Ok(()) => json!({ "ok": true, "installed": false }),
            Err(e) => json!({ "ok": false, "error": e }),
        },
        None => json!({ "ok": false, "error": "Unknown agent." }),
    }
}

pub fn install_all() -> Value {
    let _guard = config_lock().lock().unwrap_or_else(|e| e.into_inner());
    if !crate::hooks::ensure_relay() {
        return json!({ "ok": false, "error": "Could not write the relay script." });
    }
    if !ensure_shim() {
        return json!({ "ok": false, "error": "Could not write the hook script." });
    }
    let mut errors = Vec::new();
    for a in agents() {
        if !(a.present)() {
            continue;
        }
        if let Err(e) = (a.install)() {
            errors.push(format!("{}: {}", a.name, e));
        }
    }
    json!({ "ok": errors.is_empty(), "error": if errors.is_empty() { Value::Null } else { json!(errors.join(" · ")) } })
}

pub fn uninstall_all() -> Value {
    let _guard = config_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut errors = Vec::new();
    for a in agents() {
        if let Err(e) = (a.uninstall)() {
            errors.push(format!("{}: {}", a.name, e));
        }
    }
    json!({ "ok": errors.is_empty(), "error": if errors.is_empty() { Value::Null } else { json!(errors.join(" · ")) } })
}

fn known_legacy_observation_script(text: &str) -> bool {
    use sha2::Digest;
    sha2::Sha256::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect::<String>() == "bbfcf1e7d7aaf30f89cde877536240b221e457c947e6e33841bac8cf0ff16b65"
}
fn observation_script_configuration() -> crate::addons_hooks::Configuration {
    let path=crate::core::shared_dir().join(MARKER_HOOK);
    let inspected=crate::addons_hooks::inspect_script(&path,HOOK_SCRIPT_PROTECTED,"SpaleStudio observation shim");
    if inspected.state=="conflict" && crate::addons_hooks::read_text(&path).ok().flatten().is_some_and(|text|known_legacy_observation_script(&text)) {
        return crate::addons_hooks::Configuration::outdated();
    }
    inspected
}

pub(crate) fn addon_dependencies(id: &str) -> crate::addons_hooks::Configuration {
    if id=="codex" {
        let chain=crate::addons_hooks::inspect_script(&codex_notify_chain_path(),CODEX_NOTIFY_CHAIN,"SpaleStudio Codex notify composition");
        if matches!(chain.state,"conflict"|"error") {return chain;}
    }
    let relay=crate::hooks::addon_relay_configuration();
    if matches!(relay.state,"conflict"|"error") {return relay;}
    let shim=observation_script_configuration();
    if matches!(shim.state,"conflict"|"error") {return shim;}
    crate::addons_hooks::Configuration::current()
}

pub(crate) fn addon_configuration(id: &str) -> crate::addons_hooks::Configuration { addon_configuration_with_composition(id,false) }
pub(crate) fn addon_install_configuration(id: &str) -> crate::addons_hooks::Configuration { addon_configuration_with_composition(id,id=="codex") }
pub(crate) fn codex_addon_is_removed() -> bool {
    let text=match crate::addons_hooks::read_text(&codex_path()) {Ok(Some(text))=>text,Ok(None)=>String::new(),Err(_)=>return false};
    let Ok(doc)=text.parse::<toml_edit::DocumentMut>() else{return false;};
    let Ok(parts)=codex_notify_parts(&doc) else{return false;};
    if parts.is_some_and(|parts|codex_direct_notify(&parts) || codex_cua_wrapped_direct(&parts).is_some() || !matches!(codex_notify_previous(&parts),Ok(None))) {return false;}
    crate::addons_hooks::inspect_json(&codex_hooks_path(),&json!({}),is_ours).state=="missing"
}
pub(crate) fn can_compose_codex_notify() -> bool {
    let Ok(text)=read_hook_file(codex_path()) else{return false;};
    let Ok(doc)=text.parse::<toml_edit::DocumentMut>() else{return false;};
    let Ok(Some(parts))=codex_notify_parts(&doc) else{return false;};
    !codex_direct_notify(&parts) && codex_cua_wrapped_direct(&parts).is_none() && matches!(codex_notify_previous(&parts),Ok(None)) && matches!(addon_configuration_with_composition("codex",true).state,"current"|"outdated"|"missing")
        && !matches!(addon_dependencies("codex").state,"conflict"|"error")
}
fn addon_configuration_with_composition(id: &str, compose: bool) -> crate::addons_hooks::Configuration {
    let mut notify_chain=false;
    use crate::addons_hooks::{Configuration as C, inspect_json, read_text, inspect_script};
    let flat = |events: &[(&str, &str)], timeout: Option<u64>| {
        let mut hooks = serde_json::Map::new();
        for (setting, event) in events {
            let mut h = json!({"type":"command","command":command(id,event)});
            if let Some(t) = timeout { h["timeout"] = json!(t); }
            let mut list = vec![h];
            list.extend(overflow_entry(id, event, timeout));
            hooks.insert(setting.to_string(), Value::Array(list));
        }
        Value::Object(hooks)
    };
    let grouped = |events: &[(&str, &str)], use_shim: bool| {
        let mut hooks = serde_json::Map::new();
        for (setting,event) in events {
            let matcher = if id == "codex" && matches!(*event,"PreToolUse"|"PostToolUse") { "^(apply_patch|Read|Edit|Write|MultiEdit|NotebookEdit)$" } else { "" };
            let mut h = json!({"type":"command","command":if use_shim {hook_command(id,event)} else {command(id,event)}});
            if id == "codex" { h["timeout"] = json!(3); }
            hooks.insert(setting.to_string(),json!([{"matcher":matcher,"hooks":[h]}]));
        }
        Value::Object(hooks)
    };
    let configured = match id {
        "codex" => {
            let text = match read_text(&codex_path()) { Ok(Some(t))=>t, Ok(None)=>String::new(), Err(e)=>return C::error(e) };
            let doc: toml_edit::DocumentMut = match text.parse() { Ok(d)=>d,Err(_)=>return C::conflict("Codex config is not valid TOML; it was preserved.") };
            if doc.get("features").and_then(|f|f.get("codex_hooks")).and_then(|v|v.as_bool()) == Some(false) {
                return C::conflict("Codex hooks are disabled in the CLI configuration.");
            }
            let notify = match codex_notify_parts(&doc) {
                Err(error)=>return C::conflict(error),
                Ok(None)=>C::missing(),
                Ok(Some(parts))=> {
                    match codex_notify_previous(&parts) {
                        Err(error)=>return C::conflict(error),
                        Ok(Some(_))=>{notify_chain=true;C::current()},
                        Ok(None)=> {
                            let direct=codex_cua_wrapped_direct(&parts).unwrap_or_else(||parts.clone());
                            if !codex_direct_notify(&direct) {
                                if compose && !parts.iter().any(|arg|ours_cmd(arg)) {C::outdated()} else {return C::conflict("Codex has a custom notify command; it will not be replaced.");}
                            } else if direct==codex_direct_command() {C::current()} else {C::outdated()}
                        }
                    }
                }
            };
            notify.combine(inspect_json(&codex_hooks_path(),&grouped(&CODEX_HOOKS,true),is_ours))
        },
        "kimi" => {
            let text=match read_text(&kimi_path()) {Ok(Some(t))=>t,Ok(None)=>return C::missing(),Err(e)=>return C::error(e)};
            let doc:toml_edit::DocumentMut=match text.parse(){Ok(d)=>d,Err(_)=>return C::conflict("Kimi config is not valid TOML; it was preserved.")};
            match doc.get("hooks") {
                None=>C::missing(),
                Some(item)=> {
                    let Some(rows)=item.as_array_of_tables() else {return C::conflict("Kimi hooks are not a supported list.");};
                    let owned:Vec<_>=rows.iter().filter(|r|r.get("command").and_then(|v|v.as_str()).is_some_and(ours_cmd)).collect();
                    if owned.is_empty(){C::missing()} else if owned.len()==KIMI_HOOKS.len() && KIMI_HOOKS.iter().all(|event|owned.iter().filter(|r|r.get("event").and_then(|v|v.as_str())==Some(*event) && r.get("command").and_then(|v|v.as_str())==Some(hook_command("kimi",event).as_str()) && r.get("timeout").and_then(|v|v.as_integer())==Some(10)).count()==1){C::current()} else {C::outdated()}
                }
            }
        },
        "opencode" => inspect_script(&opencode_plugin(),&opencode_source(),MARKER),
        "antigravity" => inspect_json(&home().join(".gemini/settings.json"),&flat(&[("AfterAgent","stop"),("SessionEnd","session-end")],Some(10_000)),is_ours),
        "cursor" => inspect_json(&home().join(".cursor/hooks.json"),&flat(&[("stop","stop"),("afterAgentResponse","agent-response")],None),is_ours),
        "droid" => inspect_json(&home().join(".factory/settings.json"),&grouped(&[("Stop","stop"),("UserPromptSubmit","user-prompt-submit"),("Notification","notification"),("SessionEnd","session-end")],false),is_ours),
        "copilot" => {
            let mut hooks=serde_json::Map::new();
            for (event,kind,timeout) in [("agentStop","stop",5),("userPromptSubmitted","user-prompt-submit",5),("errorOccurred","error",5),("sessionEnd","session-end",3)] {
                hooks.insert(event.to_string(),json!([{"type":"command","bash":command(id,kind),"timeoutSec":timeout}]));
            }
            inspect_json(&home().join(".copilot/config.json"),&Value::Object(hooks),is_ours)
        },
        _=>return C::error("Unknown hook add-on."),
    };
    if configured.state != "current" {return configured;}
    let relay=crate::hooks::addon_relay_configuration();
    if relay.state != "current" {return relay;}
    if notify_chain {
        let chain=inspect_script(&codex_notify_chain_path(),CODEX_NOTIFY_CHAIN,"SpaleStudio Codex notify composition").as_dependency();
        if chain.state!="current" {return chain;}
    }
    if matches!(id,"codex"|"kimi"|"opencode") {
        return observation_script_configuration().as_dependency();
    }
    configured
}

#[cfg(test)]
mod tests {

    #[test]
    fn automation_hooks_actual_copilot_merge_and_remove_preserve_foreign_config(){
        let dir=std::env::temp_dir().join(format!("spale-hooks-composer-{}",crate::core::new_uuid()));std::fs::create_dir(&dir).unwrap();
        let path=dir.join("config.json");let original=serde_json::json!({"credential":"fixture-only-secret","other":{"keep":true},"hooks":{"agentStop":[{"type":"command","bash":"fixture-user-hook"}]}});std::fs::write(&path,original.to_string()).unwrap();
        let (_,changes)=crate::addons_hooks::automation::fixture_io(vec![path.clone()],||{
            super::install_copilot(path.clone())?;
            let configured:serde_json::Value=serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            assert_eq!(configured["credential"],original["credential"]);assert_eq!(configured["other"],original["other"]);assert_eq!(configured["hooks"]["agentStop"].as_array().unwrap().len(),2);
            super::uninstall_json(path.clone())?;let removed:serde_json::Value=serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();assert_eq!(removed,original);Ok(())
        }).unwrap();
        assert!(!serde_json::to_string(&changes).unwrap().contains("fixture-only-secret"));assert!(!dir.join("backups").exists());assert_eq!(changes.iter().filter(|c|c["status"]=="published").count(),2);std::fs::remove_dir_all(dir).unwrap();
    }

    fn notify_document(parts: &[String]) -> toml_edit::DocumentMut {
        let mut doc:toml_edit::DocumentMut="model='keep'\n# user configuration\n".parse().unwrap();
        let mut args=toml_edit::Array::new();for p in parts {args.push(p.as_str());}
        doc["notify"]=toml_edit::value(args);doc
    }
    #[test]
    fn codex_notify_composition_preserves_nested_cua_and_previous_argv() {
        use super::*;
        let previous=vec!["C:\\fixture\\codex-computer-use.exe".into(),"turn-ended".into(),"--previous-notify".into(),
            serde_json::to_string(&vec!["node","C:\\fixture\\bs-agent-notify.cjs","--agent","codex"]).unwrap()];
        let doc=notify_document(&previous);
        assert!(codex_notify_command(&doc,false).is_err());
        let command=codex_notify_command(&doc,true).unwrap();
        assert_eq!(codex_notify_previous(&command).unwrap(),Some(previous));
        assert_eq!(command.len(),4);
    }
    #[test]
    fn codex_notify_composition_never_owns_a_wrapper_by_embedded_json() {
        use super::*;
        let previous=vec!["C:\\fixture\\codex-computer-use.exe".into(),"turn-ended".into(),"--previous-notify".into(),
            serde_json::to_string(&vec!["node",shim().as_str(),"--agent","codex","--event","Stop"]).unwrap()];
        let doc=notify_document(&previous);
        assert!(!codex_direct_notify(&previous));
        assert!(codex_notify_command(&doc,false).is_err());
        assert!(codex_notify_command(&doc,true).is_err(),"ambiguous existing forwarder must not deliver Spale twice");
        assert_eq!(codex_notify_parts(&doc).unwrap(),Some(previous));
    }
    #[test]
    fn codex_notify_composition_updates_once_and_uninstall_restores_original() {
        use super::*;
        let previous=vec!["node".into(),"custom notify.cjs".into(),"literal argument with spaces".into()];
        let original=notify_document(&previous);
        let command=codex_notify_command(&original,true).unwrap();
        let installed=notify_document(&command);
        assert_eq!(codex_notify_command(&installed,true).unwrap(),command);
        assert_eq!(codex_notify_command(&installed,false).unwrap(),command);
        let restored=restore_codex_notify_chain(&installed.to_string()).unwrap().unwrap();
        let restored:toml_edit::DocumentMut=restored.parse().unwrap();
        assert_eq!(codex_notify_parts(&restored).unwrap(),Some(previous));
        assert_eq!(restored["model"].as_str(),Some("keep"));
        assert!(restored.to_string().contains("# user configuration"));
    }
    #[test]
    fn codex_notify_composition_rejects_broken_and_recursive_preserved_commands() {
        use super::*;
        let path=codex_notify_chain_path().to_string_lossy().into_owned();
        let mut command=vec!["node".into(),path.clone(),"--previous-notify".into(),"invalid JSON".into()];
        assert!(codex_notify_command(&notify_document(&command),true).is_err());
        command[3]=serde_json::to_string(&vec!["node",path.as_str()]).unwrap();
        assert!(codex_notify_command(&notify_document(&command),true).is_err());
        command[1]=format!("elsewhere/{CODEX_NOTIFY_CHAIN_NAME}");
        assert!(codex_notify_command(&notify_document(&command),true).is_err());
        assert!(validate_codex_notify(&["".into()]).is_err());
        assert!(validate_codex_notify(&["node".into(),"bad\0argument".into()]).is_err());
    }
    #[test]
    fn codex_notify_composition_keeps_unconfigured_and_owned_notify_direct() {
        use super::*;
        let empty:toml_edit::DocumentMut="".parse().unwrap();
        let direct=codex_notify_command(&empty,true).unwrap();
        assert_eq!(direct,vec!["node",shim().as_str(),"--agent","codex","--event","Stop"]);
        assert!(codex_notify_previous(&direct).unwrap().is_none());
        assert_eq!(codex_notify_command(&notify_document(&direct),true).unwrap(),direct);
    }

    fn verified_cua(parts: &[String]) -> Vec<String> {
        vec!["C:\\verified\\codex-computer-use.exe".into(), "turn-ended".into(), "--previous-notify".into(), serde_json::to_string(parts).unwrap()]
    }
    fn fixture_cua(path: &str) -> bool { path == "C:\\verified\\codex-computer-use.exe" }
    fn owned_notify_chain(previous: &[String]) -> Vec<String> {
        vec!["node".into(), super::codex_notify_chain_path().to_string_lossy().into_owned(), "--previous-notify".into(), serde_json::to_string(previous).unwrap()]
    }
    #[test]
    fn codex_notify_verified_cua_keeps_existing_command_and_removes_only_nested_owned_chain() {
        use super::*;
        let custom: Vec<String> = vec!["node".into(), "C:/custom/notify with spaces.cjs".into(), "--title".into(), "keep exact arguments".into()];
        let previous = vec!["C:/removed-runtime/codex-computer-use.exe".into(), "turn-ended".into(), "--previous-notify".into(), serde_json::to_string_pretty(&custom).unwrap()];
        let nested = verified_cua(&verified_cua(&owned_notify_chain(&previous)));
        let doc = notify_document(&nested);
        for compose in [false, true] { assert_eq!(codex_notify_command_with(&doc, compose, &fixture_cua).unwrap(), nested); }
        let expected = verified_cua(&verified_cua(&previous));
        assert_eq!(codex_notify_previous_with(&nested, &fixture_cua, 0).unwrap(), Some(expected.clone()));
        let restored = restore_codex_notify_chain_with(&doc.to_string(), &fixture_cua).unwrap().unwrap();
        let restored: toml_edit::DocumentMut = restored.parse().unwrap();
        assert_eq!(codex_notify_parts(&restored).unwrap(), Some(expected));
        assert_eq!(restored["model"].as_str(), Some("keep"));
        assert!(restored.to_string().contains("# user configuration"));
    }
    #[test]
    fn codex_notify_unverified_cua_never_grants_ownership_from_nested_chain() {
        use super::*;
        let chain = owned_notify_chain(&["node".into(), "custom.cjs".into()]);
        let mut wrapped = verified_cua(&chain);
        wrapped[0] = "C:\\fixture\\codex-computer-use.exe".into();
        assert!(codex_notify_previous_with(&wrapped, &fixture_cua, 0).unwrap().is_none());
        assert!(codex_notify_command_with(&notify_document(&wrapped), true, &fixture_cua).is_err());
        assert!(restore_codex_notify_chain_with(&notify_document(&wrapped).to_string(), &fixture_cua).unwrap().is_none());
    }
    #[test]
    fn codex_notify_verified_cua_around_direct_notify_is_connected_and_removal_keeps_the_wrapper() {
        use super::*;
        let wrapped = verified_cua(&codex_direct_command());
        assert_eq!(codex_cua_wrapped_direct_with(&wrapped, &fixture_cua), Some(codex_direct_command()));
        let doc = notify_document(&wrapped);
        for compose in [false, true] { assert_eq!(codex_notify_command_with(&doc, compose, &fixture_cua).unwrap(), wrapped); }
        let mut older = codex_direct_command(); older[1] = MARKER.into();
        assert_eq!(codex_notify_command_with(&notify_document(&verified_cua(&older)), false, &fixture_cua).unwrap(), wrapped);
        let restored: toml_edit::DocumentMut = restore_codex_notify_chain_with(&doc.to_string(), &fixture_cua).unwrap().unwrap().parse().unwrap();
        assert_eq!(codex_notify_parts(&restored).unwrap(), Some(wrapped[..2].to_vec()));
        assert!(restored.to_string().contains("# user configuration"));
        let mut unverified = wrapped.clone(); unverified[0] = "C:\\fixture\\codex-computer-use.exe".into();
        assert!(codex_cua_wrapped_direct_with(&unverified, &fixture_cua).is_none());
        assert!(codex_cua_wrapped_direct_with(&verified_cua(&["node".into(), "custom.cjs".into()]), &fixture_cua).is_none());
    }
    #[test]
    fn codex_notify_verified_cua_rejects_bad_previous_duplicate_delivery_and_excess_depth() {
        use super::*;
        let chain = owned_notify_chain(&["node".into(), "custom.cjs".into()]);
        for bad in ["not JSON", "[]", "[1]", "null"] {
            let mut wrapped = verified_cua(&chain); wrapped[3] = bad.into();
            assert!(codex_notify_previous_with(&wrapped, &fixture_cua, 0).is_err());
        }
        let duplicate = verified_cua(&owned_notify_chain(&chain));
        assert!(codex_notify_command_with(&notify_document(&duplicate), true, &fixture_cua).is_err());
        let mut deep = chain.clone(); for _ in 0..10 { deep = verified_cua(&deep); }
        assert!(codex_notify_previous_with(&deep, &fixture_cua, 0).is_err());
        let mut extra = verified_cua(&chain); extra.push("--custom".into());
        assert!(codex_notify_command_with(&notify_document(&extra), true, &fixture_cua).is_err());
        let mut moved = chain; moved[1] = format!("elsewhere/{CODEX_NOTIFY_CHAIN_NAME}");
        assert!(codex_notify_previous_with(&verified_cua(&moved), &fixture_cua, 0).is_err());
    }
    #[test]
    fn codex_notify_cua_runtime_requires_exact_layout_under_known_root() {
        use super::*;
        let root = std::env::temp_dir().join("codex-layout-fixture");
        let tail = "0123456789abcdef/bin/node_modules/@oai/sky/bin/windows/codex-computer-use.exe";
        assert!(codex_cua_runtime_layout(&root.join(tail), &root));
        assert!(!codex_cua_runtime_layout(&root.join("other.exe"), &root));
        assert!(!codex_cua_runtime_layout(&root.with_extension("other").join(tail), &root));
        assert!(!codex_cua_runtime_layout(&root.join(tail.replace("0123456789abcdef", "custom")), &root));
        assert!(!codex_cua_runtime_layout(&root.join(tail.replace("@oai", "@other")), &root));
        assert!(!codex_cua_runtime_layout(&root.join(format!("../{tail}")), &root));
        assert!(!codex_known_cua_runtime(&root.join(tail).to_string_lossy()));
        let store = root.join("WindowsApps");
        let package = "OpenAI.Codex_26.1103.4239.0_x64__2p2nqsd0c76g0/app/resources/cua_node/bin/node_modules/@oai/sky/bin/windows/codex-computer-use.exe";
        assert!(codex_cua_store_layout(&store.join(package), &store));
        assert!(codex_cua_store_layout(&store.join(package.replace("x64", "arm64").replace("codex-computer-use.exe", "codex-computer-use-arm64.exe")), &store));
        assert!(!codex_cua_runtime_layout(&store.join(package), &store));
        assert!(!codex_cua_store_layout(&root.join(tail), &root));
        assert!(!codex_cua_store_layout(&store.join(package.replace("2p2nqsd0c76g0", "attacker")), &store));
        assert!(!codex_cua_store_layout(&store.join(package.replace("OpenAI.Codex_", "Other.Codex_")), &store));
        assert!(!codex_cua_store_layout(&store.join(package.replace("@oai/sky", "@oai/cua")), &store));
        assert!(!codex_cua_store_layout(&store.join(package.replace("26.1103.4239.0_x64", "26.1103.4239.0_x64_en-us")), &store));
        assert!(!codex_cua_store_layout(&store.join(format!("../{package}")), &store));
        assert!(!codex_store_package_dir("OpenAI.Codex_26.1103.4239.0_x86__2p2nqsd0c76g0"));
        assert!(!codex_known_cua_runtime(&store.join(package).to_string_lossy()));
    }

    #[test]
    fn installed_store_cua_wrapping_studio_notify_is_connected() {
        use super::*;
        let Some(programs) = std::env::var_os("ProgramFiles").filter(|value| !value.is_empty()) else { return; };
        let Ok(entries) = std::fs::read_dir(PathBuf::from(programs).join("WindowsApps")) else { return; };
        for entry in entries.flatten() {
            let Some(name) = entry.file_name().into_string().ok() else { continue; };
            if !codex_store_package_dir(&name) { continue; }
            let exe = entry.path().join("app/resources/cua_node/bin/node_modules/@oai/sky/bin/windows/codex-computer-use.exe");
            if !exe.is_file() { continue; }
            let exe = exe.to_string_lossy().into_owned();
            assert!(codex_known_cua_runtime(&exe), "{exe}");
            let inner = codex_direct_command();
            let wrapped = vec![exe, "turn-ended".into(), "--previous-notify".into(), serde_json::to_string(&inner).unwrap()];
            assert_eq!(codex_cua_wrapped_direct(&wrapped).as_ref(), Some(&inner));
        }
    }

    #[test]
    fn codex_notify_composition_legacy_shim_requires_proven_exact_bytes() {
        use super::*;
        let legacy=include_str!("../tests/fixtures/spalecontest-agent-hook-legacy-20260912.mjs");
        assert!(known_legacy_observation_script(legacy));
        assert!(!known_legacy_observation_script(&format!("{legacy}\n// custom change")));
        assert!(!known_legacy_observation_script(HOOK_SCRIPT));
    }

    #[test]
    fn addon_remove_persists_inner_change_without_removing_foreign_handler() {
        let dir=std::env::temp_dir().join(format!("spale-addon-remove-{}",crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();let path=dir.join("hooks.json");
        let custom=serde_json::json!({"type":"command","command":"custom-script"});
        let document=serde_json::json!({"unrelated":true,"hooks":{"Stop":[{"matcher":"*","hooks":[{"type":"command","command":"node spalecontest-agent.mjs"},custom.clone()]}]}});
        std::fs::write(&path,document.to_string()).unwrap();
        super::uninstall_json(path.clone()).unwrap();
        let after:serde_json::Value=serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(after["hooks"]["Stop"][0]["hooks"],serde_json::json!([custom]));
        assert_eq!(after["unrelated"],true);std::fs::remove_dir_all(dir).unwrap();
    }
    use super::*;

    #[test]
    fn automatic_codex_install_preserves_custom_notify_and_auth_config() {
        let dir = std::env::temp_dir().join(format!(
            "spale-codex-swarm-hooks-{}",
            crate::core::new_uuid()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        for original in [
            "notify = ['my-own-hook', '--arg']\nmodel = 'preserve'\n",
            "notify = 'unsupported'\n",
            "not valid TOML!",
        ] {
            std::fs::write(&path, original).unwrap();
            assert!(install_codex_swarm_at(path.clone()).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        }
        let original="# keep this comment\nmodel = 'preserve'\n[mcp_servers.private]\ncommand = 'my-server'\n[profiles.mine]\napproval_policy = 'never'\n";
        std::fs::write(&path, original).unwrap();
        install_codex_swarm_at(path.clone()).unwrap();
        install_codex_swarm_at(path.clone()).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let doc: toml_edit::DocumentMut = text.parse().unwrap();
        assert_eq!(doc["model"].as_str(), Some("preserve"));
        assert_eq!(
            doc["mcp_servers"]["private"]["command"].as_str(),
            Some("my-server")
        );
        assert_eq!(
            doc["profiles"]["mine"]["approval_policy"].as_str(),
            Some("never")
        );
        assert!(text.contains("# keep this comment"));
        assert_eq!(doc["notify"].as_array().unwrap().len(), 6);
        std::fs::write(
            &path,
            "notify = [\n 'node',\n 'spalecontest-agent.mjs',\n]\nmodel='preserve'\n",
        )
        .unwrap();
        install_codex_swarm_at(path.clone()).unwrap();
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .parse::<toml_edit::DocumentMut>()
            .is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cooperative_capabilities_do_not_invent_an_idle_adapter() {
        for id in [
            "claude", "codex", "opencode", "kimi", "cursor", "copilot", "droid",
        ] {
            assert!(swarm_hook_supported(id));
        }
        for id in [
            "cline",
            "grok-build",
            "gemini",
            "antigravity",
            "qwen-coder",
            "aider",
            "custom",
        ] {
            assert!(!swarm_hook_supported(id));
        }
    }

    #[test]
    fn antigravity_stop_runs_the_relay_and_the_overflow_hook_and_installing_twice_stacks_nothing() {
        let dir = std::env::temp_dir().join(format!("spale-antigravity-overflow-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        std::fs::write(&path, r#"{"hooks":{"AfterAgent":[{"type":"command","command":"my-own-hook"}]}}"#).unwrap();
        let events = [("AfterAgent", "stop"), ("SessionEnd", "session-end")];
        install_flat(path.clone(), "antigravity", &events, Some(10_000)).unwrap();
        install_flat(path.clone(), "antigravity", &events, Some(10_000)).unwrap();
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        let after: Vec<&str> = doc["hooks"]["AfterAgent"].as_array().unwrap().iter().map(cmd_of).collect();
        assert_eq!(after.len(), 3, "{after:?}");
        assert_eq!(after[0], "my-own-hook");
        assert_eq!(after[1], command("antigravity", "stop"));
        assert_eq!(after[2], hook_command("antigravity", crate::hooks::STOP_OVERFLOW));
        assert_eq!(doc["hooks"]["AfterAgent"][2]["timeout"], 10_000);
        assert_eq!(doc["hooks"]["SessionEnd"].as_array().unwrap().len(), 1, "only the turn end has text");
        for (agent, event) in [("cursor", "stop"), ("antigravity", "session-end")] {
            assert!(overflow_entry(agent, event, None).is_none());
        }
    }

    #[test]
    fn ours_is_found_flat_and_grouped() {
        let flat = json!({ "type": "command", "command": "node \"x/spalecontest-agent.mjs\" --agent cursor --event stop" });
        let theirs = json!({ "type": "command", "command": "echo hi" });
        let grouped = json!({ "matcher": "", "hooks": [flat.clone()] });
        assert!(is_ours(&flat));
        assert!(!is_ours(&theirs));
        assert!(is_ours(&grouped));
        let copilot = json!({ "type": "command", "bash": "node \"x/spalecontest-agent.mjs\" --agent copilot --event stop" });
        assert!(is_ours(&copilot));
    }

    #[test]
    fn codex_line_is_quoted_toml() {
        let l = codex_line();
        assert!(l.starts_with("notify = [\"node\", \""));
        assert!(l.contains("\"--agent\", \"codex\""));
        assert!(l.ends_with("\"Stop\"]"));
        assert!(l.contains(MARKER_HOOK) && !l.contains(&format!("{MARKER}\"")));
    }

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::var("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::current_dir().unwrap().join("target"));
        let dir = root.join(format!("spalecontest-agenthooks-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_shim_is_found_by_an_uninstall_that_only_knew_the_older_name() {
        let shim = json!({ "type": "command", "command": "node \"x/spalecontest-agent-hook.mjs\" --agent codex --event SessionStart" });
        assert!(is_ours(&shim));
        assert!(
            !"node \"x/spalecontest-agent-hook.mjs\"".contains(MARKER),
            "the two names overlap after all"
        );
        assert!(ours_cmd("node \"x/spalecontest-agent-hook.mjs\""));
        assert!(ours_cmd("node \"x/spalecontest-agent.mjs\""));
        assert!(!ours_cmd("node my-own-hook.mjs"));
    }

    #[test]
    fn codex_gets_the_two_events_notify_cannot_give_and_keeps_the_users_own() {
        let dir = scratch("codex-hooks");
        let path = dir.join("hooks.json");
        std::fs::write(
            &path,
            "{\n \"hooks\": { \"SessionStart\": [ { \"matcher\": \"\", \"hooks\": [ { \"type\": \"command\", \"command\": \"echo mine\" } ] } ] },\n \"other\": 1\n}\n",
        )
        .unwrap();
        install_grouped_with(path.clone(), "codex", &CODEX_HOOKS, true).unwrap();

        let doc: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(doc["other"], json!(1), "the rest of the file was rewritten");
        let starts = doc["hooks"]["SessionStart"].as_array().unwrap();
        assert!(starts
            .iter()
            .any(|g| g["hooks"][0]["command"] == json!("echo mine")));
        let ours: Vec<&Value> = starts.iter().filter(|g| is_ours(g)).collect();
        assert_eq!(ours.len(), 1, "{starts:?}");
        let cmd = ours[0]["hooks"][0]["command"].as_str().unwrap();
        assert!(cmd.contains(MARKER_HOOK), "{cmd}");
        assert!(cmd.ends_with("--event SessionStart"), "{cmd}");
        assert!(doc["hooks"]["UserPromptSubmit"].is_array());
        assert!(doc["hooks"]["Stop"].is_null(), "{doc}");

        install_grouped_with(path.clone(), "codex", &CODEX_HOOKS, true).unwrap();
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(
            doc["hooks"]["SessionStart"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|g| is_ours(g))
                .count(),
            1
        );

        uninstall_json(path.clone()).unwrap();
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert!(
            !doc["hooks"]["SessionStart"]
                .as_array()
                .unwrap()
                .iter()
                .any(|g| is_ours(g)),
            "{doc}"
        );
        assert!(doc["hooks"]["SessionStart"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["hooks"][0]["command"] == json!("echo mine")));
        assert!(
            doc["hooks"]["UserPromptSubmit"].is_null(),
            "an emptied event was left behind: {doc}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn kimi_gets_a_flat_array_of_tables_and_the_users_comments_survive() {
        let dir = scratch("kimi");
        let path = dir.join("config.toml");
        std::fs::write(
            &path,
            "# my kimi config\nmodel = \"k2\"\n\n[[hooks]]\nevent = \"Stop\"\ncommand = \"echo theirs\"\n",
        )
        .unwrap();
        install_kimi_at(path.clone()).unwrap();

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(
            text.contains("# my kimi config"),
            "a comment was eaten: {text}"
        );
        assert!(text.contains("model = \"k2\""), "{text}");
        assert!(
            text.contains("echo theirs"),
            "the person's own hook went: {text}"
        );
        assert!(installed_kimi_at(path.clone()));

        let doc: toml_edit::DocumentMut = text.parse().unwrap();
        let hooks = doc["hooks"].as_array_of_tables().unwrap();
        let mine: Vec<&toml_edit::Table> = hooks
            .iter()
            .filter(|t| ours_cmd(t.get("command").and_then(|v| v.as_str()).unwrap_or("")))
            .collect();
        assert_eq!(mine.len(), KIMI_HOOKS.len(), "{text}");
        let events: Vec<&str> = mine.iter().map(|t| t["event"].as_str().unwrap()).collect();
        assert_eq!(events, KIMI_HOOKS.to_vec());
        assert!(mine[0]["command"].as_str().unwrap().contains(MARKER_HOOK));
        assert_eq!(mine[0]["timeout"].as_integer(), Some(10));

        install_kimi_at(path.clone()).unwrap();
        let doc: toml_edit::DocumentMut = std::fs::read_to_string(&path).unwrap().parse().unwrap();
        assert_eq!(
            doc["hooks"]
                .as_array_of_tables()
                .unwrap()
                .iter()
                .filter(|t| ours_cmd(t.get("command").and_then(|v| v.as_str()).unwrap_or("")))
                .count(),
            KIMI_HOOKS.len()
        );

        uninstall_kimi_at(path.clone()).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains(MARKER_HOOK), "{text}");
        assert!(
            text.contains("echo theirs"),
            "the uninstall took the person's hook with it: {text}"
        );
        assert!(!installed_kimi_at(path.clone()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_kimi_config_that_does_not_parse_is_refused_rather_than_repaired() {
        let dir = scratch("kimi-broken");
        let path = dir.join("config.toml");
        std::fs::write(&path, "this is [not toml").unwrap();
        let before = std::fs::read_to_string(&path).unwrap();
        assert!(install_kimi_at(path.clone()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_shim_names_the_event_it_was_given() {
        let line = hook_command("kimi", "SessionStart");
        assert!(line.contains("--agent kimi"), "{line}");
        assert!(line.ends_with("--event SessionStart"), "{line}");
        assert!(line.contains(MARKER_HOOK), "{line}");
        assert!(
            HOOK_SCRIPT.contains("hook_event_name: failed ? 'PostToolUseFailure' : EVENT"),
            "the shim does not send the name it was given"
        );
        assert!(
            HOOK_SCRIPT.contains("x-spale-token"),
            "the shim does not present the token"
        );
        assert!(
            HOOK_SCRIPT.contains("SPALE_AGENT_ID"),
            "the shim reports from terminals that are not ours"
        );
    }

    #[test]
    fn the_shim_reads_codex_notify_from_its_last_argument_and_forwards_the_thread_id() {
        assert!(
            HOOK_SCRIPT.contains("const lastArg = process.argv[process.argv.length - 1]"),
            "the shim ignores argv"
        );
        assert!(
            HOOK_SCRIPT.contains("body || argBody"),
            "the argv JSON is not parsed when stdin is empty"
        );
        assert!(
            HOOK_SCRIPT.contains("'thread-id'") && HOOK_SCRIPT.contains("'session-id'"),
            "Codex's id keys are not picked"
        );
        assert!(
            codex_line().contains(MARKER_HOOK),
            "Codex notify still runs the shared relay, which cannot read argv"
        );
    }

    #[test]
    fn the_shim_posts_one_event_however_slow_the_answer_is() {
        assert!(
            HOOK_SCRIPT.contains("let sent = false;"),
            "the shim has no already-sent guard"
        );
        assert!(
            HOOK_SCRIPT.contains("if (sent) return;"),
            "the guard is not checked"
        );
        assert!(
            !HOOK_SCRIPT.contains("stdin.emit('end')"),
            "the shim still fakes an end-of-input event"
        );
        assert_eq!(
            HOOK_SCRIPT.matches("req.end(").count(),
            1,
            "the shim has more than one place it posts from"
        );
        assert!(
            HOOK_SCRIPT.contains("process.stdin.on('end', send)"),
            "{HOOK_SCRIPT}"
        );
        assert!(
            HOOK_SCRIPT.contains("setTimeout(send, 600)"),
            "{HOOK_SCRIPT}"
        );
    }

    #[test]
    fn a_kimi_hooks_key_of_another_shape_is_refused_rather_than_replaced() {
        for text in [
            "[hooks]\nSessionStart = \"my-own-script.sh\"\nnotify = true\n",
            "hooks = [ { event = \"Stop\", command = \"mine.sh\" } ]\n",
            "hooks = 3\n",
        ] {
            let dir = scratch("kimi-shape");
            let path = dir.join("config.toml");
            std::fs::write(&path, text).unwrap();
            let err = install_kimi_at(path.clone()).unwrap_err();
            assert!(err.contains("nothing was changed"), "{err}");
            assert_eq!(
                std::fs::read_to_string(&path).unwrap(),
                text,
                "the person's config was rewritten"
            );
            uninstall_kimi_at(path.clone()).unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_json_hooks_key_of_another_shape_is_refused_rather_than_replaced() {
        for text in [
            r#"{"hooks": ["mine.sh"]}"#,
            r#"{"hooks": "mine.sh"}"#,
            r#"{"hooks": {"SessionStart": "mine.sh", "Stop": "mine.sh"}}"#,
        ] {
            let dir = scratch("json-shape");
            let path = dir.join("hooks.json");
            std::fs::write(&path, text).unwrap();
            let err = install_grouped_with(path.clone(), "codex", &CODEX_HOOKS, true).unwrap_err();
            assert!(err.contains("nothing was changed"), "{err}");
            assert_eq!(
                std::fs::read_to_string(&path).unwrap(),
                text,
                "the person's config was rewritten"
            );

            let err = install_flat(path.clone(), "cursor", &[("Stop", "stop")], None).unwrap_err();
            assert!(err.contains("nothing was changed"), "{err}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

#[cfg(test)]
mod opencode_uninstall_tests {
    use super::*;
    #[test] fn exact_plugin_removed_but_marker_preserving_edits_and_links_are_kept() {
        let root=std::env::temp_dir().join(format!("opencode-remove-{}",crate::core::new_uuid()));std::fs::create_dir_all(&root).unwrap();
        let file=root.join("spalestudio-contest-notify.js");let sibling=root.join("custom.js");std::fs::write(&sibling,b"user plugin").unwrap();
        let expected="// SpaleStudio owned hook\nexport const plugin = 1;";
        let edited=format!("{expected}\n// user changes");std::fs::write(&file,&edited).unwrap();
        assert!(uninstall_opencode_at(&file,expected).unwrap_err().contains("differs"));assert_eq!(std::fs::read_to_string(&file).unwrap(),edited);
        std::fs::write(&file,expected).unwrap();let link=root.join("linked.js");std::fs::hard_link(&file,&link).unwrap();
        assert!(uninstall_opencode_at(&file,expected).is_err());assert_eq!(std::fs::read_to_string(&link).unwrap(),expected);std::fs::remove_file(&link).unwrap();
        uninstall_opencode_at(&file,expected).unwrap();assert!(!file.exists());assert_eq!(std::fs::read(&sibling).unwrap(),b"user plugin");
        uninstall_opencode_at(&file,expected).unwrap();std::fs::remove_dir_all(root).unwrap();
    }
}
