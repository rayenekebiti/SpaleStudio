use base64::Engine;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpListener;
#[path = "hooks_status_rpc.rs"]
mod status_rpc;

#[cfg(test)]
pub(crate) fn publish_status_descriptor(root: &std::path::Path, descriptor: &Value) -> std::io::Result<()> {
    status_rpc::publish_descriptor(root, descriptor, "test")
}
use std::path::PathBuf;

fn read_hook_file(path:impl AsRef<std::path::Path>)->std::io::Result<String> {
    let path=path.as_ref();
    if let Some(result)=crate::addons_hooks::automation::read(path){return result;}
    std::fs::read_to_string(path)
}
use std::sync::atomic::{AtomicBool, Ordering};

pub fn start_addon_status_service() -> Result<(), String> {
    static START: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();
    START.get_or_init(|| status_rpc::start(crate::core::instance_dir(&shared_dir()), env!("CARGO_PKG_VERSION"), crate::addons_hooks::status)).clone()
}

const PORT: u16 = 47655;
const PATHNAME: &str = "/spale-notify/v1";

fn listen_port() -> u16 {
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("SPALE_DEV_HOOK_PORT").ok().and_then(|v| v.parse().ok()) {
        return port;
    }
    PORT
}

static LISTENING: AtomicBool = AtomicBool::new(false);
static SWARM_REQUIRED: AtomicBool = AtomicBool::new(false);
fn listener_thread() -> &'static std::sync::Mutex<Option<std::thread::JoinHandle<()>>> {
    static THREAD: std::sync::OnceLock<std::sync::Mutex<Option<std::thread::JoinHandle<()>>>> =
        std::sync::OnceLock::new();
    THREAD.get_or_init(Default::default)
}

fn last_cwd() -> &'static std::sync::Mutex<std::collections::HashMap<String, String>> {
    static L: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
        std::sync::OnceLock::new();
    L.get_or_init(Default::default)
}

fn shared_dir() -> PathBuf {
    crate::core::shared_dir()
}

fn token_file() -> PathBuf {
    shared_dir().join("notify.json")
}

fn relay_path() -> PathBuf {
    shared_dir().join("spalecontest-agent.mjs")
}

fn settings_path() -> PathBuf {
    PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default())
        .join(".claude")
        .join("settings.json")
}

fn token() -> String {
    if let Ok(text) = read_hook_file(token_file()) {
        if let Ok(doc) = serde_json::from_str::<Value>(&text) {
            if let Some(t) = doc.get("token").and_then(|v| v.as_str()) {
                if t.len() >= 32 {
                    return t.to_string();
                }
            }
        }
    }
    let mut bytes = [0u8; 24];
    if getrandom::fill(&mut bytes).is_err(){return String::new();}
    let fresh = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
    let mut doc = read_notify_file();
    doc.insert("token".into(), json!(fresh));
    write_notify_file(&doc);
    fresh
}

fn read_notify_file() -> serde_json::Map<String, Value> {
    read_hook_file(token_file())
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn write_notify_file(doc: &serde_json::Map<String, Value>) {
    if let Ok(text) = serde_json::to_string_pretty(&Value::Object(doc.clone())) {
        if crate::addons_hooks::automation::write(&token_file(),&text).is_some(){return;}
        let _ = std::fs::create_dir_all(shared_dir());
        let _ = std::fs::write(token_file(), text);
    }
}

const RELAY_SCRIPT: &str = r#"#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { homedir } from 'node:os';
const AGENT = process.env.SPALE_AGENT_ID;
if (!AGENT) process.exit(0);
const argv = process.argv.slice(2);
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const OTHER = argOf('--agent');
const KIND = argOf('--event');
const mapped = {stop:'Stop',error:'StopFailure','session-end':'SessionEnd',notification:'Notification',
  'agent-response':'AgentResponse','user-prompt-submit':'UserPromptSubmit','session-start':'SessionStart'};
const events = new Set(['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','PostToolUseFailure',
  'Stop','StopFailure','SessionEnd','Interrupt','Notification','SubagentStart','SubagentStop','AgentResponse']);
const text = (v,max=4096) => typeof v === 'string' && v.trim() && v.length <= max ? v : undefined;
const summary = v => typeof v === 'string' && v.trim() ? v.slice(0,8192) : undefined;
function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const cli = OTHER ?? 'claude';
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(cli)) return;
  let name = OTHER ? (Object.hasOwn(mapped,KIND) ? mapped[KIND] : undefined) : raw.hook_event_name;
  if (!events.has(name)) return;
  const pick = (...keys) => {for (const k of keys) {const v=text(raw[k]);if(v)return v;}};
  const session = pick('session_id','sessionId','conversation_id','conversationId','thread-id','thread_id');
  if (!session) return;
  if (cli === 'cursor' && name === 'Stop') {
    if (raw.status === 'aborted') name='Interrupt';
    else if (raw.status === 'error') name='StopFailure';
    else if (raw.status !== 'completed') return;
  }
  const stopReason=raw.stop_reason ?? raw.stopReason;
  if (cli === 'copilot' && name === 'Stop' && stopReason !== undefined && stopReason !== 'end_turn') return;
  return {
    ...raw,
    hook_event_name:name, provider_event_name:text(raw.hook_event_name,128) ?? name,
    session_id:session, agent:cli, cli,
    cwd:pick('cwd','workspace','project_dir','projectDir') ?? process.cwd(),
    turn_id:pick('turn_id','turnId','turn-id','generation_id'),
    parent_session_id:pick('parent_session_id','parentSessionId','parent_id','parentID'),
    prompt:pick('prompt','user_prompt','userPrompt'),
    last_assistant_message:summary(raw.last_assistant_message) ?? summary(raw['last-assistant-message'])
      ?? (name === 'AgentResponse' ? summary(raw.text) : undefined)
      ?? (cli === 'antigravity' && name === 'Stop' ? summary(raw.response) : undefined),
    notification_type:pick('notification_type','notificationType') ?? (name === 'Notification' ? 'agent_needs_input' : undefined),
    stop_reason:text(raw.stop_reason ?? raw.stopReason,128),
    is_interrupt:name === 'Interrupt' || raw.is_interrupt === true,
  };
}
const PORT = 47655;
const PATHNAME = '/spale-notify/v1';
function sharedDir() {
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'SpaleStudioContest');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'SpaleStudioContest');
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'SpaleStudioContest');
}
function token() {
  try { return String(JSON.parse(readFileSync(join(sharedDir(), 'notify.json'), 'utf8')).token ?? ''); }
  catch { return ''; }
}
const quit = () => process.exit(0);
setTimeout(quit, 4000);
let body = '', oversized = false, sent = false;
process.stdin.setEncoding('utf8');
process.stdin.on('error', quit);
process.stdin.on('data', (c) => {
  if (oversized || sent) return;
  body += c;
  if (Buffer.byteLength(body,'utf8') > 65536) {oversized=true;body='';}
});
process.stdin.on('end', () => {
  if (sent) return;
  sent=true;
  if (oversized || !body.trim()) return quit();
  let payload;
  try {payload=normalize(JSON.parse(body));} catch {return quit();}
  if (!payload) return quit();
  const encoded=JSON.stringify(payload);
  if (Buffer.byteLength(encoded,'utf8') > 65536) return quit();
  const auth=token();if (!auth) return quit();
  const req = request({
    host:'127.0.0.1',port:PORT,path:PATHNAME,method:'POST',
    headers:{'content-type':'application/json','x-spale-token':auth,'x-spale-agent':AGENT},timeout:2000,
  }, (res) => {res.resume();res.on('end',quit);res.on('error',quit);});
  req.on('timeout',() => {try {req.destroy();} catch {} quit();});
  req.on('error',quit);
  req.end(encoded);
});
"#;

const EVENTS: [(&str, &str); 11] = [
    ("SessionStart", "*"),
    ("UserPromptSubmit", "*"),
    (
        "Notification",
        "permission_prompt|agent_needs_input|elicitation_dialog|idle_prompt",
    ),
    ("Stop", "*"),
    ("StopFailure", "*"),
    ("SessionEnd", "*"),
    ("SubagentStart", "*"),
    ("SubagentStop", "*"),
    ("PreToolUse", "Read"),
    ("PostToolUse", "Read|Edit|Write|MultiEdit|NotebookEdit"),
    ("PostToolUseFailure", "Read|Edit|Write|MultiEdit|NotebookEdit"),
];

fn handler() -> Value {
    json!({
        "type": "command",
        "command": format!("node \"{}\"", relay_path().to_string_lossy()),
        "timeout": 10,
    })
}

pub(crate) const STOP_OVERFLOW: &str = "StopOverflow";

fn overflow_handler() -> Value {
    json!({
        "type": "command",
        "command": crate::agenthooks::hook_command("claude", STOP_OVERFLOW),
        "timeout": 10,
    })
}

fn event_groups(event: &str, matcher: &str) -> Value {
    let mut handlers = vec![handler()];
    if event == "Stop" {
        handlers.push(overflow_handler());
    }
    json!([{ "matcher": matcher, "hooks": handlers }])
}

fn is_overflow(h: &Value) -> bool {
    h.get("command")
        .and_then(Value::as_str)
        .is_some_and(|c| c.contains("spalecontest-agent-hook.mjs") && c.contains(STOP_OVERFLOW))
}

fn is_ours(h: &Value) -> bool {
    if let Some(url) = h.get("url").and_then(|v| v.as_str()) {
        if url.starts_with(&format!("http://127.0.0.1:{PORT}{PATHNAME}")) {
            return true;
        }
    }
    h.get("command")
        .and_then(|v| v.as_str())
        .is_some_and(|c| c.contains("spalecontest-agent.mjs"))
        || is_overflow(h)
}

pub fn is_installed() -> bool {
    let doc = read_notify_file();
    if let Some(on) = doc.get("enabled").and_then(|v| v.as_bool()) {
        return on;
    }
    hooks_present()
}

fn hooks_present() -> bool {
    let Ok(text) = read_hook_file(settings_path()) else {
        return false;
    };
    let Ok(doc) = serde_json::from_str::<Value>(&text) else {
        return false;
    };
    let Some(hooks) = doc.get("hooks").and_then(|h| h.as_object()) else {
        return false;
    };
    hooks.values().any(|groups| {
        groups.as_array().is_some_and(|gs| {
            gs.iter().any(|g| {
                g.get("hooks")
                    .and_then(|h| h.as_array())
                    .is_some_and(|hs| hs.iter().any(is_ours))
            })
        })
    })
}

fn set_enabled_flag(on: bool) {
    let mut doc = read_notify_file();
    doc.insert("enabled".into(), json!(on));
    if !doc.contains_key("token") {
        doc.insert("token".into(), json!(token()));
    }
    write_notify_file(&doc);
}

fn write_settings(doc: &Value) -> Value {
    write_settings_at(&settings_path(), doc)
}

fn write_settings_at(p: &std::path::Path, doc: &Value) -> Value {
    let Ok(text) = serde_json::to_string_pretty(doc) else {
        return json!({ "ok": false, "message": "Could not write your Claude settings." });
    };
    let text = format!("{text}\n");
    if let Some(result)=crate::addons_hooks::automation::write(p,&text){return match result{Ok(())=>json!({"ok":true}),Err(e)=>json!({"ok":false,"message":e})};}
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if read_hook_file(p).ok().as_deref() == Some(text.as_str()) {
        return json!({"ok":true});
    }
    let tmp = p.with_extension(format!("json.spale-{}.tmp", crate::core::new_uuid()));
    if std::fs::write(&tmp, text).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return json!({ "ok": false, "message": "Could not write your Claude settings." });
    }
    if std::fs::rename(&tmp, &p).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return json!({ "ok": false, "message": "Could not write your Claude settings." });
    }
    json!({ "ok": true })
}

pub fn ensure_relay() -> bool {
    let expected = token();
    if expected.len()<32{return false;}
    if read_notify_file().get("token").and_then(Value::as_str) != Some(expected.as_str()) {
        return false;
    }
    write_script(&relay_path(), RELAY_SCRIPT)
}

pub(crate) fn write_script(path: &std::path::Path, text: &str) -> bool {
    if let Some(result)=crate::addons_hooks::automation::write(path,text){return result.is_ok();}
    if read_hook_file(path).ok().as_deref() == Some(text) {
        return true;
    }
    if let Some(parent) = path.parent() {
        if std::fs::create_dir_all(parent).is_err() {
            return false;
        }
    }
    let tmp = path.with_extension(format!("spale-{}.tmp", crate::core::new_uuid()));
    let result = std::fs::write(&tmp, text).and_then(|()| std::fs::rename(&tmp, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.is_ok()
}

pub fn install(emit: impl Fn(&str, Value) + Send + Sync + 'static) -> Value {
    set_enabled_flag(true);
    let result = write_entries();
    if result["ok"] == json!(true) {
        start_listening(emit);
    }
    result
}

fn settings_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    &LOCK
}

fn write_entries() -> Value {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    if !ensure_relay() {
        return json!({"ok":false,"message":"Could not write the relay script."});
    }
    if !crate::agenthooks::ensure_shim() {
        return json!({"ok":false,"message":"Could not write the hook script."});
    }
    write_entries_at(settings_path())
}

pub fn ensure_swarm_entries() -> Result<(), String> {
    if !read_notify_file().contains_key("enabled") {
        set_enabled_flag(is_installed());
    }
    let result = write_entries();
    if result["ok"] == json!(true) {
        Ok(())
    } else {
        Err(result["message"]
            .as_str()
            .unwrap_or("Could not prepare Claude completion hooks.")
            .into())
    }
}

fn write_entries_at(p: PathBuf) -> Value {
    let mut doc: Value = json!({});
    if p.is_file() {
        let Ok(text) = read_hook_file(&p) else {
            return json!({ "ok": false, "message": "Your Claude settings file could not be read, so nothing was changed." });
        };
        match serde_json::from_str::<Value>(&text) {
            Ok(v) if v.is_object() => doc = v,
            Ok(_) => {
                return json!({ "ok": false, "message": "Your Claude settings file is not in a shape we can edit safely." })
            }
            Err(_) => {
                return json!({ "ok": false, "message": "Your Claude settings file could not be read, so nothing was changed." })
            }
        }
        let backups = p.parent().map(|d| d.join("backups"));
        if let Some(dir) = backups.filter(|_|!crate::addons_hooks::automation::active()) {
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::copy(&p, dir.join("settings.before-spalecontest-notify.json"));
        }
    }

    if doc.get("disableAllHooks").and_then(Value::as_bool) == Some(true) {
        return json!({"ok":false,"message":"Claude hooks are disabled in your settings; automatic swarm handoff is unavailable."});
    }
    if let Some(hooks) = doc.get("hooks") {
        let Some(hooks) = hooks.as_object() else {
            return json!({"ok":false,"message":"Claude hooks are not an object; your configuration was preserved."});
        };
        for (event, _) in EVENTS {
            if let Some(groups) = hooks.get(event) {
                let Some(groups) = groups.as_array() else {
                    return json!({"ok":false,"message":"A Claude hook event is not a list; your configuration was preserved."});
                };
                if groups
                    .iter()
                    .any(|g| !g.get("hooks").is_some_and(Value::is_array))
                {
                    return json!({"ok":false,"message":"A Claude hook group is not supported; your configuration was preserved."});
                }
            }
        }
    }

    let mut hooks = doc
        .get("hooks")
        .and_then(|h| h.as_object())
        .cloned()
        .unwrap_or_default();

    for (event, matcher) in EVENTS {
        let mut groups: Vec<Value> = hooks
            .get(event)
            .and_then(|g| g.as_array())
            .cloned()
            .unwrap_or_default();
        for g in groups.iter_mut() {
            if let Some(list) = g.get_mut("hooks").and_then(|h| h.as_array_mut()) {
                list.retain(|h| !is_ours(h));
            }
        }
        groups.extend(event_groups(event, matcher).as_array().cloned().unwrap_or_default());
        groups.retain(|g| {
            g.get("hooks")
                .and_then(|h| h.as_array())
                .is_some_and(|l| !l.is_empty())
        });
        hooks.insert(event.to_string(), json!(groups));
    }

    let Some(root) = doc.as_object_mut() else {
        return json!({ "ok": false, "message": "Your Claude settings file is not in a shape we can edit safely." });
    };
    root.insert("hooks".into(), Value::Object(hooks));

    write_settings_at(&p, &doc)
}

fn entries_are_current() -> bool {
    let Ok(text) = read_hook_file(settings_path()) else {
        return false;
    };
    let Ok(doc) = serde_json::from_str::<Value>(&text) else {
        return false;
    };
    let Some(hooks) = doc.get("hooks").and_then(|h| h.as_object()) else {
        return false;
    };
    has_stop_overflow(hooks)
        && EVENTS.iter().all(|(event, matcher)| {
            hooks
                .get(*event)
                .and_then(|g| g.as_array())
                .is_some_and(|gs| {
                    gs.iter().any(|g| {
                        g.get("matcher").and_then(Value::as_str) == Some(*matcher)
                            && g.get("hooks")
                                .and_then(|h| h.as_array())
                                .is_some_and(|hs| hs.iter().any(is_ours))
                    })
                })
        })
}

fn has_stop_overflow(hooks: &serde_json::Map<String, Value>) -> bool {
    hooks.get("Stop").and_then(Value::as_array).is_some_and(|groups| {
        groups.iter().any(|g| {
            g.get("hooks")
                .and_then(Value::as_array)
                .is_some_and(|hs| hs.iter().any(is_overflow))
        })
    })
}

pub fn uninstall() -> Value {
    set_enabled_flag(false);
    if SWARM_REQUIRED.load(Ordering::SeqCst) {
        json!({"ok":true})
    } else {
        stop_listening();
        remove_entries()
    }
}

fn remove_entries() -> Value {
    let _guard = settings_lock().lock().unwrap_or_else(|e| e.into_inner());
    let p = settings_path();
    let Ok(text) = read_hook_file(&p) else {
        return json!({ "ok": true });
    };
    let Ok(mut doc) = serde_json::from_str::<Value>(&text) else {
        return json!({ "ok": true });
    };
    let Some(hooks) = doc.get_mut("hooks").and_then(|h| h.as_object_mut()) else {
        return json!({ "ok": true });
    };
    let events: Vec<String> = hooks.keys().cloned().collect();
    for event in events {
        let Some(groups) = hooks.get_mut(&event).and_then(|g| g.as_array_mut()) else {
            continue;
        };
        for g in groups.iter_mut() {
            if let Some(list) = g.get_mut("hooks").and_then(|h| h.as_array_mut()) {
                list.retain(|h| !is_ours(h));
            }
        }
        groups.retain(|g| {
            g.get("hooks")
                .and_then(|h| h.as_array())
                .is_none_or(|l| !l.is_empty())
        });
        if groups.is_empty() {
            hooks.remove(&event);
        }
    }
    if hooks.is_empty() {
        doc.as_object_mut().map(|o| o.remove("hooks"));
    }
    write_settings(&doc)
}

fn relay_recognition() -> crate::addons_hooks::Configuration {
    use crate::addons_hooks::Configuration;
    match crate::addons_hooks::read_text(&relay_path()) {
        Ok(None) => Configuration::missing(),
        Ok(Some(text)) if text == RELAY_SCRIPT => Configuration::current(),
        Ok(Some(_)) => Configuration::outdated(),
        Err(error) => Configuration::error(error),
    }
}

pub(crate) fn addon_relay_configuration() -> crate::addons_hooks::Configuration {
    let script=relay_recognition().as_dependency();
    if matches!(script.state,"conflict"|"error") {return script;}
    let text=match crate::addons_hooks::read_text(&token_file()) {
        Ok(Some(text))=>text,
        Ok(None)=>return crate::addons_hooks::Configuration::outdated(),
        Err(error)=>return crate::addons_hooks::Configuration::error(error),
    };
    let doc:Value=match serde_json::from_str::<Value>(&text) {
        Ok(doc) if doc.is_object()=>doc,
        _=>return crate::addons_hooks::Configuration::conflict("The shared hook preferences are invalid; they were preserved."),
    };
    if !doc.get("token").and_then(Value::as_str).is_some_and(|t|t.len()>=32) {
        return crate::addons_hooks::Configuration::outdated();
    }
    script
}
pub(crate) fn outdated_part() -> u8 {
    let mut expected=serde_json::Map::new();
    for (event,matcher) in EVENTS { expected.insert(event.to_string(),event_groups(event,matcher)); }
    let entries=crate::addons_hooks::inspect_json(&settings_path(),&Value::Object(expected),is_ours);
    if entries.state=="outdated" {return 1;}
    if entries.state!="current" {return 0;}
    if relay_recognition().as_dependency().state=="outdated" {return 2;}
    match crate::addons_hooks::read_text(&token_file()) {
        Ok(None)=>3,
        Ok(Some(text))=>match serde_json::from_str::<Value>(&text) {
            Ok(doc) if !doc.get("token").and_then(Value::as_str).is_some_and(|t|t.len()>=32)=>4,
            _=>0,
        },
        Err(_)=>0,
    }
}
pub(crate) fn addon_configuration() -> crate::addons_hooks::Configuration {
    let mut expected=serde_json::Map::new();
    for (event,matcher) in EVENTS { expected.insert(event.to_string(),event_groups(event,matcher)); }
    let state=crate::addons_hooks::inspect_json(&settings_path(),&Value::Object(expected),is_ours);
    if state.state=="current" {addon_relay_configuration()} else {state}
}
pub(crate) fn remove_addon_entries() -> Value {
    remove_entries()
}

pub fn state() -> Value {
    json!({
        "installed": is_installed(),
        "listening": LISTENING.load(Ordering::SeqCst),
        "port": listen_port(),
    })
}

pub(crate) fn automation_listener_listening() -> bool {
    LISTENING.load(Ordering::SeqCst)
}
pub(crate) fn automation_listener_required()->bool {SWARM_REQUIRED.load(Ordering::SeqCst)}


pub fn start_listening(emit: impl Fn(&str, Value) + Send + Sync + 'static) {
    if !entries_are_current() {
        let out = write_entries();
        if out["ok"] != json!(true) {
            crate::logline(
                "[claude-hooks] the entries are from an older version and could not be topped up",
            );
        }
    }
    if let Err(reason) = ensure_listening(emit) {
        crate::logline(&format!("[claude-hooks] {reason}"));
    }
}

pub fn ensure_swarm_listener(
    emit: impl Fn(&str, Value) + Send + Sync + 'static,
) -> Result<(), String> {
    crate::addons_hooks::automation::checkpoint()?;
    SWARM_REQUIRED.store(true, Ordering::SeqCst);
    ensure_listening(emit)
}

pub fn ensure_existing_listener(emit: impl Fn(&str, Value) + Send + Sync + 'static) -> Result<(), String> {
    crate::addons_hooks::automation::checkpoint()?;
    SWARM_REQUIRED.store(true, Ordering::SeqCst);
    ensure_listening_with(emit, false)
}

fn ensure_listening(emit: impl Fn(&str, Value) + Send + Sync + 'static) -> Result<(), String> {
    ensure_listening_with(emit, true)
}

fn ensure_listening_with(emit: impl Fn(&str, Value) + Send + Sync + 'static, prepare: bool) -> Result<(), String> {
    let mut thread = listener_thread().lock().unwrap_or_else(|e| e.into_inner());
    if LISTENING.load(Ordering::SeqCst) {
        return Ok(());
    }
    let expected = if prepare {
        if !ensure_relay() {
            return Err("Could not durably prepare the authenticated completion relay.".into());
        }
        token()
    } else {
        if addon_relay_configuration().state != "current" {
            return Err("The authenticated relay is not current. Enable or update it in Addons.".into());
        }
        read_notify_file().get("token").and_then(Value::as_str).filter(|t| t.len() >= 32)
            .map(str::to_owned).ok_or("The authenticated relay token is unavailable. Enable hooks in Addons.")?
    };
    crate::addons_hooks::automation::checkpoint()?;
    let port = listen_port();
    let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| {
        format!("Could not listen for authenticated agent completion on {port}: {e}")
    })?;
    LISTENING.store(true, Ordering::SeqCst);
    match std::thread::Builder::new()
        .name("agent-hooks".into())
        .stack_size(256 * 1024)
        .spawn(move || {
            serve(
                listener,
                &expected,
                || LISTENING.load(Ordering::SeqCst),
                emit,
            );
        }) {
        Ok(handle) => {
            *thread = Some(handle);
            Ok(())
        }
        Err(e) => {
            LISTENING.store(false, Ordering::SeqCst);
            Err(format!(
                "Could not start the agent completion listener: {e}"
            ))
        }
    }
}

fn serve(
    listener: TcpListener,
    expected: &str,
    running: impl Fn() -> bool,
    emit: impl Fn(&str, Value),
) {
    for stream in listener.incoming() {
        if !running() {
            return;
        }
        let Ok(mut stream) = stream else { continue };
        let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(2)));
        let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(2)));
        let mut raw = Vec::new();
        let mut buf = [0u8; 8192];
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            let _ = stream.set_read_timeout(Some(remaining));
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    raw.extend_from_slice(&buf[..n]);
                    if raw.len() > 96 * 1024 {
                        break;
                    }
                    if let Some(len) = content_length(&raw) {
                        if let Some(start) = body_start(&raw) {
                            if raw.len() >= start + len {
                                break;
                            }
                        }
                    }
                }
                Err(_) => break,
            }
        }
        let text = String::from_utf8_lossy(&raw).to_string();
        let ok_path = text.starts_with("POST ") && text.contains(PATHNAME);
        let agent = header(&text, "x-spale-agent").unwrap_or_default();
        let ok_agent = crate::agentbus::generation_for_stamp(&agent).is_some();
        let ok_token = token_ok(header(&text, "x-spale-token").as_deref(), &expected, || {
            read_notify_file()
                .get("token")
                .and_then(|v| v.as_str())
                .map(String::from)
        });
        let status = if !ok_path {
            "404 Not Found"
        } else if !ok_token || !ok_agent {
            "403 Forbidden"
        } else {
            "204 No Content"
        };
        let _ = stream.write_all(
            format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .as_bytes(),
        );
        let _ = stream.flush();
        if status != "204 No Content" {
            continue;
        }
        let body = body_start(&raw)
            .map(|s| String::from_utf8_lossy(&raw[s..]).to_string())
            .unwrap_or_default();
        if let Some(mut event) = parse_report(body.trim()) {
            let Some(archive) = crate::agentbus::generation_for_stamp(&agent) else { continue; };
            let Some(fields) = event.as_object_mut() else { continue; };
            fields.insert("spale_archive_id".into(), json!(archive));
            if !observation_paths_allowed(&event, crate::core::is_inside_trusted) {
                continue;
            }
            let cwd = event.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
            if !agent.is_empty() && !cwd.is_empty() && crate::core::is_inside_trusted(cwd) {
                let moved = {
                    let mut last = last_cwd().lock().unwrap();
                    let changed = last.get(&agent).map(String::as_str) != Some(cwd);
                    last.insert(agent.clone(), cwd.to_string());
                    changed
                };
                if moved && crate::agentbus::generation_for_stamp(&agent).as_deref() == Some(archive.as_str()) {
                    emit("agent:movedTo", json!({ "cwd": cwd, "agentId": agent, "spale_archive_id": archive }));
                }
            }
            if crate::agentbus::generation_for_stamp(&agent).as_deref() != Some(archive.as_str()) { continue; }
            crate::memjournal::record_hook(&agent, &event);
            emit(
                "claude:hookEvent",
                json!({ "agentId": agent, "event": event }),
            );
        }
    }
}

fn parse_report(body: &str) -> Option<Value> {
    serde_json::from_str(body).ok().or_else(|| serde_json::from_str(&mend_surrogates(body)).ok())
}

fn mend_surrogates(json: &str) -> String {
    let unit = |s: &str| {
        s.strip_prefix("\\u").and_then(|hex| hex.get(..4)).and_then(|hex| u16::from_str_radix(hex, 16).ok())
    };
    let mut out = String::with_capacity(json.len());
    let mut rest = json;
    while let Some(at) = rest.find('\\') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let taken = match unit(rest) {
            Some(0xD800..=0xDBFF) if matches!(unit(&rest[6..]), Some(0xDC00..=0xDFFF)) => 12,
            Some(0xD800..=0xDFFF) => {
                out.push_str("\\ufffd");
                rest = &rest[6..];
                continue;
            }
            _ => 1 + rest[1..].chars().next().map_or(0, char::len_utf8),
        };
        out.push_str(&rest[..taken]);
        rest = &rest[taken..];
    }
    out.push_str(rest);
    out
}

fn observation_paths_allowed(event: &Value, trusted: impl Fn(&str) -> bool) -> bool {
    let name = event.get("hook_event_name").and_then(Value::as_str).unwrap_or("");
    if !matches!(name, "PreToolUse" | "PostToolUse" | "PostToolUseFailure") { return true; }
    let cwd = event.get("cwd").and_then(Value::as_str).unwrap_or("");
    if cwd.is_empty() || !trusted(cwd) { return false; }
    let input = event.get("observation_tool_input").or_else(|| event.get("tool_input"));
    let file = input.and_then(|v| ["file_path", "notebook_path", "filePath"].iter()
        .find_map(|key| v.get(*key).and_then(Value::as_str))).unwrap_or("").trim();
    if file.is_empty() { return false; }
    let path = std::path::Path::new(file);
    let full = if path.is_absolute() { path.to_path_buf() } else { std::path::Path::new(cwd).join(path) };
    trusted(&full.to_string_lossy())
}

pub fn stop_listening() {
    let mut thread = listener_thread().lock().unwrap_or_else(|e| e.into_inner());
    LISTENING.store(false, Ordering::SeqCst);
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], listen_port()));
    let _ = std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_millis(100));
    if let Some(handle) = thread.take() {
        let _ = handle.join();
    }
}

fn token_ok(
    presented: Option<&str>,
    snapshot: &str,
    current: impl FnOnce() -> Option<String>,
) -> bool {
    let Some(p) = presented else { return false };
    if !p.is_empty() && p == snapshot {
        return true;
    }
    current().is_some_and(|t| t.len() >= 32 && t == p)
}

fn body_start(raw: &[u8]) -> Option<usize> {
    raw.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4)
}

fn content_length(raw: &[u8]) -> Option<usize> {
    let text = String::from_utf8_lossy(raw);
    header(&text, "content-length").and_then(|v| v.trim().parse().ok())
}

fn header(text: &str, name: &str) -> Option<String> {
    for line in text.split("\r\n") {
        if line.is_empty() {
            break;
        }
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        if k.trim().eq_ignore_ascii_case(name) {
            return Some(v.trim().to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swarm_fresh_settings_merge_and_disabled_or_malformed_hooks_are_preserved() {
        let dir =
            std::env::temp_dir().join(format!("spale-swarm-hooks-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        assert_eq!(write_entries_at(path.clone())["ok"], true);
        let fresh: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert!(fresh["hooks"]["Stop"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["hooks"].as_array().unwrap().iter().any(is_ours)));
        let original = json!({"env":{"MY_SETTING":"keep"},"permissions":{"defaultMode":"manual"},"hooks":{"Stop":[{"matcher":"*","hooks":[{"type":"command","command":"my-completion-tool"}]}]}});
        std::fs::write(&path, original.to_string()).unwrap();
        assert_eq!(write_entries_at(path.clone())["ok"], true);
        assert_eq!(write_entries_at(path.clone())["ok"], true);
        let merged: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(merged["env"], original["env"]);
        assert_eq!(merged["permissions"], original["permissions"]);
        let handlers: Vec<_> = merged["hooks"]["Stop"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|g| g["hooks"].as_array().unwrap())
            .collect();
        assert_eq!(handlers.iter().filter(|h| is_ours(h)).count(), 2);
        assert_eq!(handlers.iter().filter(|h| is_overflow(h)).count(), 1);
        assert!(handlers
            .iter()
            .any(|h| h["command"] == "my-completion-tool"));
        for original in [
            r#"{"disableAllHooks":true,"hooks":{}}"#,
            r#"{"hooks":{"Stop":"custom-schema"}}"#,
            r#"{"hooks":{"Stop":[{"unexpected":"keep"}]}}"#,
        ] {
            std::fs::write(&path, original).unwrap();
            assert_eq!(write_entries_at(path.clone())["ok"], false);
            assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn synchronous_bound_listener_delivers_only_authenticated_stop() {
        use std::sync::{atomic::AtomicBool, Arc};
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let running = Arc::new(AtomicBool::new(true));
        let live = running.clone();
        let (send, receive) = std::sync::mpsc::channel();
        let secret = "fixture-authentication-token-32-characters";
        let thread = std::thread::spawn(move || {
            serve(
                listener,
                secret,
                || live.load(Ordering::SeqCst),
                move |name, event| {
                    let _ = send.send((name.to_owned(), event));
                },
            )
        });
        struct Cleanup {
            running: Arc<AtomicBool>,
            address: std::net::SocketAddr,
            thread: Option<std::thread::JoinHandle<()>>,
        }
        impl Drop for Cleanup {
            fn drop(&mut self) {
                self.running.store(false, Ordering::SeqCst);
                let _ = std::net::TcpStream::connect(self.address);
                if let Some(thread) = self.thread.take() {
                    let _ = thread.join();
                }
            }
        }
        let _cleanup = Cleanup {
            running,
            address,
            thread: Some(thread),
        };
        crate::agentbus::begin_generation("fixture", "fixture-hook-archive");
        let stamp = crate::agentbus::stamp("fixture");
        let post = |token: &str| {
            let mut stream = std::net::TcpStream::connect(address).unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(3)))
                .unwrap();
            let body =
                r#"{"hook_event_name":"Stop","session_id":"real-provider-session","cwd":"","spale_archive_id":"spoofed-archive"}"#;
            write!(stream,"POST {PATHNAME} HTTP/1.1\r\nHost: localhost\r\nx-spale-token: {token}\r\nx-spale-agent: {stamp}\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).unwrap();
            response
        };
        assert!(post("not-authenticated").starts_with("HTTP/1.1 403"));
        assert!(receive.try_recv().is_err());
        assert!(post(secret).starts_with("HTTP/1.1 204"));
        let (name, event) = receive
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap();
        assert_eq!(name, "claude:hookEvent");
        assert_eq!(event["agentId"], stamp);
        assert_eq!(event["event"]["hook_event_name"], "Stop");
        assert_eq!(event["event"]["session_id"], "real-provider-session");
        assert_eq!(event["event"]["spale_archive_id"], "fixture-hook-archive", "native witness must replace untrusted caller input");
        crate::agentbus::begin_generation("fixture", "fixture-replacement-archive");
        assert!(post(secret).starts_with("HTTP/1.1 403"), "a valid predecessor stamp must be rejected after replacement");
        assert!(receive.try_recv().is_err());
        crate::agentbus::unregister_generation("fixture", "fixture-replacement-archive");
    }

    #[test]
    fn only_our_own_entries_are_recognised() {
        assert!(is_ours(
            &json!({ "command": "node \"C:\\\\x\\\\spalecontest-agent.mjs\"" })
        ));
        assert!(is_ours(&overflow_handler()));
        for other in ["spale-agent.mjs", "spale-notify.mjs", "spale-agent-hook.mjs"] {
            assert!(!is_ours(&json!({ "command": format!("node \"C:/x/{other}\" --agent claude --event StopOverflow") })));
        }
        assert!(!is_ours(
            &json!({ "command": "node \"C:/x/spalecontest-agent-hook.mjs\" --agent claude --event Stop" })
        ));
        assert!(is_ours(
            &json!({ "url": format!("http://127.0.0.1:{PORT}{PATHNAME}") })
        ));
        assert!(!is_ours(&json!({ "command": "node my-own-hook.mjs" })));
        assert!(!is_ours(&json!({ "url": "https://example.invalid/hook" })));
    }

    #[test]
    fn the_subagent_events_are_installed_for_every_agent_type() {
        let start = EVENTS.iter().find(|(e, _)| *e == "SubagentStart");
        let stop = EVENTS.iter().find(|(e, _)| *e == "SubagentStop");
        assert_eq!(start.map(|(_, m)| *m), Some("*"));
        assert_eq!(stop.map(|(_, m)| *m), Some("*"));
    }

    #[test]
    fn file_observation_matchers_limit_pre_to_reads_and_report_file_results() {
        assert_eq!(EVENTS.iter().find(|(event, _)| *event == "PreToolUse").map(|(_, matcher)| *matcher), Some("Read"));
        for event in ["PostToolUse", "PostToolUseFailure"] {
            let matcher = EVENTS.iter().find(|(e, _)| *e == event).map(|(_, m)| *m);
            assert_eq!(matcher, Some("Read|Edit|Write|MultiEdit|NotebookEdit"));
        }
        let trusted = |p: &str| p.starts_with("C:/fixture/project");
        assert!(observation_paths_allowed(&json!({"hook_event_name":"PreToolUse","cwd":"C:/fixture/project","tool_input":{"file_path":"C:/fixture/project/read.ts"}}), trusted));
        assert!(observation_paths_allowed(&json!({"hook_event_name":"PostToolUse","cwd":"C:/fixture/project","observation_tool_input":{"file_path":"C:/fixture/project/write.ts"}}), trusted));
        assert!(!observation_paths_allowed(&json!({"hook_event_name":"PreToolUse","cwd":"C:/fixture/project","tool_input":{"file_path":"C:/outside/read.ts"}}), trusted));
        assert!(!observation_paths_allowed(&json!({"hook_event_name":"PostToolUse","cwd":"C:/fixture/project","tool_input":{"command":"cat secret"}}), trusted));
    }

    #[test]
    fn the_relay_script_posts_to_the_port_and_folder_of_this_app() {
        assert!(RELAY_SCRIPT.contains(&format!("const PORT = {PORT};")));
        let folder = shared_dir().file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(RELAY_SCRIPT.matches(&format!("'{folder}')")).count(), 3);
    }

    #[test]
    fn a_file_missing_one_of_our_events_is_not_current() {
        let ours = handler();
        let group = json!([{ "matcher": "*", "hooks": [ours] }]);
        let mut hooks = serde_json::Map::new();
        for (event, _) in EVENTS {
            hooks.insert(event.to_string(), group.clone());
        }
        let all_present = |h: &serde_json::Map<String, Value>| {
            EVENTS.iter().all(|(event, _)| {
                h.get(*event).and_then(|g| g.as_array()).is_some_and(|gs| {
                    gs.iter().any(|g| {
                        g.get("hooks")
                            .and_then(|x| x.as_array())
                            .is_some_and(|hs| hs.iter().any(is_ours))
                    })
                })
            })
        };
        assert!(all_present(&hooks));
        hooks.remove("SubagentStart");
        assert!(!all_present(&hooks));

        let mut older = serde_json::Map::new();
        for (event, _) in EVENTS {
            if event == "PostToolUse" {
                continue;
            }
            older.insert(event.to_string(), group.clone());
        }
        assert!(
            !all_present(&older),
            "an install without PostToolUse is out of date"
        );
        older.insert("PostToolUse".into(), group.clone());
        assert!(
            all_present(&older),
            "and topping that one entry up is all it takes"
        );
    }

    #[test]
    fn stop_runs_the_relay_and_the_overflow_hook_and_installing_twice_stacks_nothing() {
        let dir = std::env::temp_dir().join(format!("spale-stop-overflow-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        let first = write_entries_at(path.clone());
        assert_eq!(first["ok"], true, "{first}");
        assert_eq!(write_entries_at(path.clone())["ok"], true);
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        let hooks = doc["hooks"].as_object().unwrap();
        assert!(has_stop_overflow(hooks));
        assert_eq!(doc["hooks"]["Stop"], event_groups("Stop", "*"), "one relay line and one overflow line");
        assert!(overflow_handler()["command"].as_str().unwrap().ends_with("--agent claude --event StopOverflow"));
        for (event, matcher) in EVENTS.iter().filter(|(event, _)| *event != "Stop") {
            assert_eq!(doc["hooks"][*event], json!([{ "matcher": matcher, "hooks": [handler()] }]), "{event}");
        }

        let mut older = hooks.clone();
        older.insert("Stop".into(), json!([{ "matcher": "*", "hooks": [handler()] }]));
        assert!(!has_stop_overflow(&older));
        let shared = json!([{ "matcher": "*", "hooks": [overflow_handler()] }, { "matcher": "*", "hooks": [handler()] }]);
        older.insert("Stop".into(), shared);
        assert!(has_stop_overflow(&older));
    }

    #[test]
    fn a_clip_inside_a_surrogate_pair_does_not_lose_the_report() {
        let cut = r#"{"hook_event_name":"Stop","last_assistant_message":"done \ud83d"}"#;
        assert!(serde_json::from_str::<Value>(cut).is_err(), "this is why the mend exists");
        assert_eq!(parse_report(cut).unwrap()["last_assistant_message"], "done \u{fffd}");
        let low = r#"{"m":"\ude00 end"}"#;
        assert_eq!(parse_report(low).unwrap()["m"], "\u{fffd} end");
        let whole = r#"{"m":"\ud83d\ude00 C:\\ud83d \ud83d"}"#;
        assert_eq!(parse_report(whole).unwrap()["m"], "\u{1f600} C:\\ud83d \u{fffd}");
        assert!(parse_report("{").is_none(), "what is not JSON stays refused");
    }

    #[test]
    fn a_rotated_token_still_authenticates_and_a_wrong_one_still_does_not() {
        let snap = "snapshot-token-snapshot-token-32";
        let fresh = "rotated-token-rotated-token-3232";
        assert!(token_ok(Some(snap), snap, || unreachable!(
            "the file is not read when the snapshot matches"
        )));
        assert!(token_ok(Some(fresh), snap, || Some(fresh.to_string())));
        assert!(!token_ok(
            Some("wrong-token-wrong-token-wrong-32"),
            snap,
            || Some(fresh.to_string())
        ));
        assert!(!token_ok(None, snap, || unreachable!(
            "no token presented, nothing to compare"
        )));
        assert!(!token_ok(Some("short"), snap, || Some("short".to_string())));
        assert!(!token_ok(Some(""), "", || Some(String::new())));
    }

    #[test]
    fn a_request_is_read_the_way_the_relay_sends_it() {
        let raw = b"POST /spale-notify/v1 HTTP/1.1\r\nHost: 127.0.0.1\r\nx-spale-token: abc\r\nx-spale-agent: term-1\r\nContent-Length: 9\r\n\r\n{\"a\":123}";
        let text = String::from_utf8_lossy(raw).to_string();
        assert_eq!(header(&text, "x-spale-token").as_deref(), Some("abc"));
        assert_eq!(
            header(&text, "X-Spale-Agent").as_deref(),
            Some("term-1"),
            "header names are not case sensitive"
        );
        assert_eq!(content_length(raw), Some(9));
        let start = body_start(raw).unwrap();
        assert_eq!(&raw[start..], b"{\"a\":123}");
    }
}
