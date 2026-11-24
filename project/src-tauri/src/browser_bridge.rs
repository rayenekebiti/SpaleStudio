use base64::Engine;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const PAGE: &str = "spale-page";
const SESSION: &str = "spale-session";
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CURSOR: &str = include_str!(concat!(env!("OUT_DIR"), "/browser_cursor.js"));
const WORLD: &str = "spale-agents";
const POINTED: &str = "spaleAgentAsk";
const MOST_POINTED: usize = 120;
const RELOADS_WITHIN: Duration = Duration::from_secs(4);
const HELPER_QUIET: Duration = Duration::from_secs(600);
const HELPER_ENDING: Duration = Duration::from_secs(30);
const HAND_FOR: Duration = Duration::from_secs(6);
const CLAIM_FOR: Duration = Duration::from_secs(10);
const COLOURS: [&str; 6] = ["#6C7BE0", "#2F9E7B", "#E8703A", "#B05CD6", "#C8901A", "#3B8FD0"];
const MAX_INBOUND: usize = 8 * 1024 * 1024;
const OUTBOX: usize = 4096;
const ASK_WAIT: Duration = Duration::from_secs(110);
const PAGE_WAIT: Duration = Duration::from_secs(15);
const BIND_WAIT: Duration = Duration::from_secs(5);
const WORKING_FOR: Duration = Duration::from_secs(15);
const PREPARING_FOR: Duration = Duration::from_millis(1600);

pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;

const DOMAINS: &[&str] = &["Accessibility", "CSS", "DOM", "DOMSnapshot", "Emulation", "Fetch", "Input", "Inspector", "Log", "Network", "Overlay", "Page", "Performance", "Runtime", "Security"];
const REFUSED: &[&str] = &[
    "Network.getAllCookies", "Network.getCookies", "Network.setCookie", "Network.setCookies", "Network.deleteCookies", "Network.clearBrowserCookies",
    "Page.close", "Page.crash", "Page.setDownloadBehavior", "Page.setWebLifecycleState", "Page.resetNavigationHistory",
];
const EVENTS: &[&str] = &[
    "Page.domContentEventFired", "Page.fileChooserOpened", "Page.frameAttached", "Page.frameDetached", "Page.frameNavigated", "Page.frameRequestedNavigation",
    "Page.frameStartedLoading", "Page.frameStoppedLoading", "Page.interstitialHidden", "Page.interstitialShown", "Page.javascriptDialogClosed", "Page.javascriptDialogOpening",
    "Page.lifecycleEvent", "Page.loadEventFired", "Page.navigatedWithinDocument", "Page.screencastFrame", "Page.windowOpen",
    "Runtime.bindingCalled", "Runtime.consoleAPICalled", "Runtime.exceptionThrown", "Runtime.executionContextCreated", "Runtime.executionContextDestroyed", "Runtime.executionContextsCleared",
    "Network.dataReceived", "Network.loadingFailed", "Network.loadingFinished", "Network.requestServedFromCache", "Network.requestWillBeSent", "Network.responseReceived",
    "Network.webSocketClosed", "Network.webSocketCreated", "Network.webSocketFrameReceived", "Network.webSocketFrameSent",
    "Fetch.authRequired", "Fetch.requestPaused", "DOM.documentUpdated", "Log.entryAdded", "Inspector.detached", "Inspector.targetCrashed",
];

#[derive(Clone)]
struct RemoteSeat {
    terminal: String,
    archive: String,
    computer: Value,
    name: String,
}

#[derive(Clone)]
struct Grant {
    stamp: String,
    remote: Option<RemoteSeat>,
    #[cfg(debug_assertions)]
    dev: Option<Caller>,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct Caller {
    terminal: String,
    archive: String,
}

struct Driver {
    scope: String,
    caller: Caller,
    name: String,
    stop: Arc<dyn Fn() + Send + Sync>,
    working: Option<Instant>,
    last: Instant,
    opened: Instant,
    ready: bool,
    conn: Conn,
    folder: Option<String>,
}

#[derive(Default)]
struct Bridge {
    grants: HashMap<String, Grant>,
    by_terminal: HashMap<String, String>,
    allowed: HashSet<Caller>,
    stopped: HashSet<Caller>,
    scopes: HashMap<Caller, String>,
    waiting: HashMap<String, Caller>,
    drivers: HashMap<u64, Driver>,
    asks: HashMap<String, Ask>,
    worlds: HashMap<String, World>,
    folders: HashMap<String, (Arc<AtomicBool>, usize)>,
    workers: HashMap<(String, String), Worker>,
    logs: HashMap<String, std::path::PathBuf>,
    found: HashSet<String>,
    following: HashMap<String, (Arc<AtomicBool>, std::path::PathBuf)>,
    writing: HashMap<String, std::collections::VecDeque<(u64, Instant, Vec<String>)>>,
    hands: HashMap<String, (u64, Instant)>,
    changed: HashSet<String>,
    extra: HashMap<String, Vec<String>>,
    outbox: HashMap<String, (Conn, Vec<Value>)>,
    #[cfg(debug_assertions)]
    dev_folder: Option<String>,
    remote_by_terminal: HashMap<String, String>,
    remote_conns: HashMap<u64, RemoteSeat>,
    remote_tiles: HashSet<String>,
}

struct Worker {
    key: u64,
    terminal: String,
    scope: String,
    name: String,
    colour: String,
    cli: String,
    job: String,
    doing: String,
    last: Instant,
    ending: Option<Instant>,
}

impl Worker {
    fn hand(&self) -> Value {
        json!({"id":self.key,"name":self.name,"colour":self.colour})
    }
}

#[derive(Default)]
struct World {
    context: Option<String>,
    making: bool,
    waiting: Vec<(Value, Done)>,
    loaded: Option<String>,
}
type Done = Box<dyn FnOnce() + Send>;

struct Ask {
    scope: String,
    name: String,
    cli: String,
}

fn bridge() -> &'static Mutex<Bridge> {
    static B: OnceLock<Mutex<Bridge>> = OnceLock::new();
    B.get_or_init(|| Mutex::new(Bridge::default()))
}
fn lock() -> std::sync::MutexGuard<'static, Bridge> {
    bridge().lock().unwrap_or_else(|e| e.into_inner())
}
static PORT: AtomicU16 = AtomicU16::new(0);
static NEXT: AtomicU64 = AtomicU64::new(1);
static EMIT: OnceLock<Emit> = OnceLock::new();
static CLI_DIR: OnceLock<Option<String>> = OnceLock::new();

fn emit(name: &str, payload: Value) {
    if let Some(e) = EMIT.get() {
        e(name, payload);
    }
}

fn token() -> Option<String> {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).ok()?;
    Some(raw.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn start(events: Emit, app: &tauri::AppHandle) -> u16 {
    if PORT.load(Ordering::SeqCst) != 0 {
        return PORT.load(Ordering::SeqCst);
    }
    let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)) else { return 0 };
    let Ok(port) = listener.local_addr().map(|a| a.port()) else { return 0 };
    let _ = EMIT.set(events);
    let _ = CLI_DIR.set(find_cli(app));
    PORT.store(port, Ordering::SeqCst);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || {
                let _ = serve(stream);
            });
        }
    });
    std::thread::spawn(|| for tick in 1u64.. {
        std::thread::sleep(Duration::from_millis(125));
        if tick % 16 == 0 {
            find_logs();
        }
        let sending: Vec<(Conn, Vec<Value>)> = lock().outbox.drain().map(|(_, batch)| batch).collect();
        for (conn, batch) in sending {
            to_world(&conn, json!(batch), Box::new(|| {}));
        }
        if tick % 2 == 1 {
            continue;
        }
        let mut resting: Vec<Conn> = Vec::new();
        let mut closed: Vec<Arc<dyn Fn() + Send + Sync>> = Vec::new();
        let mut done: Vec<(Conn, u64)> = Vec::new();
        let quiet: HashSet<String> = {
            let mut b = lock();
            let mut scopes = HashSet::new();
            let answered: Vec<String> = b.asks.keys().filter(|id| crate::swarm_permissions::status_of(id).as_deref() != Some("pending")).cloned().collect();
            for id in answered {
                if let Some(ask) = b.asks.remove(&id) {
                    scopes.insert(ask.scope);
                }
            }
            let logged: HashSet<String> = b.workers.keys().filter(|slot| slot.1.is_empty()).map(|slot| slot.0.clone()).collect();
            let remote_tiles = b.remote_tiles.clone();
            for driver in b.drivers.values_mut() {
                if !driver.ready && driver.opened.elapsed() > PREPARING_FOR {
                    driver.ready = true;
                    scopes.insert(driver.scope.clone());
                }
                if driver.working.is_some() && driver.last.elapsed() > WORKING_FOR {
                    driver.working = None;
                    scopes.insert(driver.scope.clone());
                    if !logged.contains(&driver.caller.terminal) {
                        resting.push(driver.conn.clone());
                    }
                }
                #[cfg(debug_assertions)]
                let stand_in = driver.caller.terminal == "dev-check";
                #[cfg(not(debug_assertions))]
                let stand_in = false;
                let remote = remote_tiles.contains(&driver.caller.terminal);
                if !stand_in && !remote && !crate::agentbus::agent_on(&driver.caller.terminal) && crate::chat_process::browser::thread_for(&driver.caller.terminal).is_none() {
                    closed.push(driver.stop.clone());
                }
            }
            let drivers: Vec<(String, Conn)> = b.drivers.values().map(|d| (d.caller.terminal.clone(), d.conn.clone())).collect();
            let quiet: Vec<(String, String)> = b.workers.iter().filter(|(slot, w)| !slot.1.is_empty() && (w.last.elapsed() > HELPER_QUIET || w.ending.is_some_and(|at| at.elapsed() > HELPER_ENDING))).map(|(k, _)| k.clone()).collect();
            for slot in quiet {
                let Some(worker) = b.workers.remove(&slot) else { continue };
                scopes.insert(worker.scope);
                if let Some((_, conn)) = drivers.iter().find(|(terminal, _)| *terminal == slot.0) {
                    done.push((conn.clone(), worker.key));
                }
            }
            scopes.extend(b.changed.drain());
            scopes
        };
        for conn in resting {
            conn.cursor(json!({"name":conn.name,"colour":conn.colour,"label":crate::browser_crew::IDLE}));
        }
        for stop in closed {
            stop();
        }
        for (conn, key) in done {
            conn.cursor(json!({"id":key,"gone":true,"quiet":true,"now":true}));
        }
        for scope in quiet {
            announce(&scope);
        }
    });
    port
}

pub fn port() -> u16 {
    PORT.load(Ordering::SeqCst)
}

pub fn remote_grant(terminal: &str, archive: &str, computer: &Value, name: &str) -> Option<String> {
    let mut b = lock();
    let grant = match b.remote_by_terminal.get(terminal) {
        Some(existing) => existing.clone(),
        None => {
            let fresh = token()?;
            b.remote_by_terminal.insert(terminal.to_string(), fresh.clone());
            fresh
        }
    };
    let seat = RemoteSeat { terminal: terminal.to_string(), archive: archive.to_string(), computer: computer.clone(), name: name.to_string() };
    b.grants.insert(grant.clone(), Grant {
        stamp: String::new(),
        remote: Some(seat),
        #[cfg(debug_assertions)]
        dev: None,
    });
    b.remote_tiles.insert(terminal.to_string());
    Some(grant)
}

pub fn remote_gone(name: &str) {
    let mut b = lock();
    let gone: Vec<String> = b.grants.iter().filter(|(_, g)| g.remote.as_ref().is_some_and(|seat| seat.name == name)).map(|(token, _)| token.clone()).collect();
    for token in gone {
        if let Some(seat) = b.grants.remove(&token).and_then(|g| g.remote) {
            b.remote_by_terminal.remove(&seat.terminal);
            b.remote_tiles.remove(&seat.terminal);
        }
    }
}

fn remote_url(seat: &RemoteSeat, url: &str) -> Option<String> {
    let mut parsed = url::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https" | "ws" | "wss") {
        return None;
    }
    let host = parsed.host_str()?.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if !matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "0.0.0.0") {
        return None;
    }
    let port = parsed.port_or_known_default()?;
    let forwarded = crate::sshremote::forward(&seat.computer, &seat.name, port).ok()?;
    let local = forwarded["localPort"].as_u64().filter(|p| *p > 0 && *p < 65536)? as u16;
    parsed.set_host(Some("127.0.0.1")).ok()?;
    parsed.set_port(Some(local)).ok()?;
    Some(parsed.to_string())
}

pub fn cli_dir() -> Option<String> {
    CLI_DIR.get().cloned().flatten()
}
fn find_cli(app: &tauri::AppHandle) -> Option<String> {
    use tauri::Manager;
    let dir = app.path().resource_dir().ok()?.join("agent-browser");
    dir.join("agent-browser.exe").is_file().then(|| dir.to_string_lossy().to_string())
}

pub fn env_for(terminal: &str) -> Vec<(String, String)> {
    let port = PORT.load(Ordering::SeqCst);
    if port == 0 {
        return Vec::new();
    }
    let stamp = crate::agentbus::stamp(terminal);
    if stamp.is_empty() {
        return Vec::new();
    }
    let mut b = lock();
    let grant = match b.by_terminal.get(terminal) {
        Some(existing) => existing.clone(),
        None => {
            let Some(fresh) = token() else { return Vec::new() };
            b.by_terminal.insert(terminal.to_string(), fresh.clone());
            fresh
        }
    };
    b.grants.insert(grant.clone(), Grant {
        stamp,
        remote: None,
        #[cfg(debug_assertions)]
        dev: None,
    });
    let mut session: String = terminal.chars().filter(char::is_ascii_alphanumeric).take(32).collect();
    session.insert_str(0, "spale-");
    vec![
        ("AGENT_BROWSER_CDP".into(), format!("ws://127.0.0.1:{port}/devtools/browser/{grant}")),
        ("AGENT_BROWSER_SESSION".into(), session),
        ("AGENT_BROWSER_NO_VERSION_CHECK".into(), "1".into()),
        ("AGENT_BROWSER_IDLE_TIMEOUT_MS".into(), "600000".into()),
    ]
}

#[cfg(debug_assertions)]
pub fn dev_grant(scope: &str) -> Value {
    let Ok(scope) = crate::browser::workspace_scope(Some(scope)) else { return json!({"ok":false}) };
    let Some(grant) = token() else { return json!({"ok":false}) };
    let caller = Caller { terminal: "dev-check".into(), archive: "dev-check".into() };
    let mut b = lock();
    b.stopped.remove(&caller);
    b.allowed.insert(caller.clone());
    b.scopes.insert(caller.clone(), scope);
    b.grants.insert(grant.clone(), Grant { stamp: String::new(), remote: None, dev: Some(caller) });
    json!({"ok":true,"url":format!("ws://127.0.0.1:{}/devtools/browser/{grant}", PORT.load(Ordering::SeqCst))})
}

#[cfg(debug_assertions)]
pub fn dev_crew(log: &str, folder: &str) -> Value {
    let mut b = lock();
    b.logs.insert("dev-check".into(), log.into());
    b.dev_folder = Some(folder.to_string());
    json!({"ok":true})
}

pub fn approved(action: &Value) {
    if action["action"] != "browserControl" {
        return;
    }
    let caller = Caller { terminal: action["from"].as_str().unwrap_or("").into(), archive: action["fromArchiveId"].as_str().unwrap_or("").into() };
    let mut b = lock();
    b.stopped.remove(&caller);
    b.allowed.insert(caller);
}

pub fn bind(nonce: &str, scope: &str) -> Value {
    let Ok(scope) = crate::browser::workspace_scope(Some(scope)) else { return json!({"ok":false}) };
    let mut b = lock();
    let Some(caller) = b.waiting.remove(nonce) else { return json!({"ok":false}) };
    b.scopes.insert(caller, scope.clone());
    json!({"ok":true,"live":crate::browser::bridge_ready(&scope)})
}

pub fn stop(scope: &str) -> Value {
    let mut stopping = Vec::new();
    {
        let mut b = lock();
        let drivers: Vec<(Caller, Arc<dyn Fn() + Send + Sync>)> = b.drivers.values().filter(|d| d.scope == scope).map(|d| (d.caller.clone(), d.stop.clone())).collect();
        for (caller, stop) in drivers {
            b.allowed.remove(&caller);
            b.stopped.insert(caller);
            stopping.push(stop);
        }
    }
    for stop in &stopping {
        stop();
    }
    json!({"ok":true,"stopped":stopping.len()})
}

pub fn status() -> Value {
    let scopes: HashSet<String> = {
        let b = lock();
        b.drivers.values().filter(|d| d.working.is_some() || !d.ready).map(|d| d.scope.clone()).chain(b.asks.values().map(|a| a.scope.clone())).chain(b.workers.values().map(|w| w.scope.clone())).collect()
    };
    Value::Array(scopes.iter().map(|scope| state_of(scope)).collect())
}

fn state_of(scope: &str) -> Value {
    let asking: Vec<Value> = lock().asks.iter().filter(|(_, a)| a.scope == scope).map(|(id, a)| json!({"id":id,"name":a.name,"cli":a.cli})).collect();
    let crew = crew_in(scope);
    let crew = if crew.iter().all(|row| row["doing"] == crate::browser_crew::IDLE) { Vec::new() } else { crew };
    let ids: serde_json::Map<String, Value> = lock().drivers.values().filter(|d| d.scope == scope).map(|d| (d.name.clone(), json!(d.caller.terminal))).collect();
    let mut started: Vec<&Value> = crew.iter().collect();
    started.sort_by_key(|row| std::cmp::Reverse(row["key"].as_u64()));
    let agents: Vec<&Value> = started.iter().map(|row| &row["name"]).collect();
    json!({"workspaceId":scope,"agents":agents,"crew":crew,"preparing":preparing_in(scope),"asking":asking,"ids":ids})
}

fn crew_in(scope: &str) -> Vec<Value> {
    let b = lock();
    let mut rows: Vec<(Instant, Value)> = b.workers.values().filter(|w| w.scope == scope).map(|w| (w.last, json!({"key":w.key,"name":w.name,"doing":w.doing,"colour":w.colour,"cli":w.cli,"job":w.job,"id":w.terminal}))).collect();
    let mut drivers: Vec<(Instant, &Driver)> = b.drivers.values().filter(|d| d.scope == scope && d.ready).map(|d| (d.working.unwrap_or(d.opened), d)).collect();
    drivers.sort_by(|a, b| b.0.cmp(&a.0));
    let mut seen = HashSet::new();
    for (since, driver) in drivers {
        let listed = b.workers.contains_key(&(driver.caller.terminal.clone(), String::new()));
        if seen.insert(driver.caller.terminal.clone()) && !listed {
            let doing = if driver.working.is_some() { "Working" } else { crate::browser_crew::IDLE };
            rows.push((since, json!({"key":driver.conn.id,"name":driver.name,"doing":doing,"colour":driver.conn.colour,"cli":driver.conn.cli,"job":"","id":driver.caller.terminal})));
        }
    }
    let idle = |row: &Value| row["doing"] == crate::browser_crew::IDLE;
    rows.sort_by(|a, b| idle(&a.1).cmp(&idle(&b.1)).then(b.0.cmp(&a.0)));
    rows.into_iter().map(|(_, row)| row).collect()
}

pub fn agent_event(payload: &Value) {
    let event = &payload["event"];
    let Some(log) = event["transcript_path"].as_str().filter(|path| path.ends_with(".jsonl")) else { return };
    let helper = |key: &str| event[key].as_str().is_some_and(|value| !value.is_empty());
    if helper("agent_id") || helper("parent_session_id") {
        return;
    }
    let terminal = crate::agentbus::identify(payload["agentId"].as_str().unwrap_or(""));
    if terminal.is_empty() {
        return;
    }
    let log = std::path::PathBuf::from(log);
    let connected = {
        let mut b = lock();
        b.found.remove(&terminal);
        if b.logs.get(&terminal) == Some(&log) {
            return;
        }
        b.logs.insert(terminal.clone(), log);
        b.drivers.values().any(|d| d.caller.terminal == terminal)
    };
    if connected {
        follow_log(&terminal);
    }
}

fn find_logs() {
    let lost: HashSet<String> = {
        let b = lock();
        b.drivers.values().filter(|d| d.conn.cli == "claude" && (!b.logs.contains_key(&d.caller.terminal) || b.found.contains(&d.caller.terminal))).map(|d| d.caller.terminal.clone()).collect()
    };
    if lost.is_empty() {
        return;
    }
    let homes = crate::browser_crew::homes();
    for terminal in lost {
        let Some(folder) = crate::agentbus::agent_folder(&terminal) else { continue };
        let Some(log) = crate::browser_crew::newest_log(&folder, &homes) else { continue };
        {
            let mut b = lock();
            b.found.insert(terminal.clone());
            b.logs.insert(terminal.clone(), log);
        }
        follow_log(&terminal);
    }
}

fn follow_log(terminal: &str) {
    let mut b = lock();
    let Some(log) = b.logs.get(terminal).cloned() else { return };
    if b.following.get(terminal).is_some_and(|(_, followed)| *followed == log) {
        return;
    }
    if let Some((ended, _)) = b.following.remove(terminal) {
        ended.store(true, Ordering::SeqCst);
    }
    let ended = Arc::new(AtomicBool::new(false));
    b.following.insert(terminal.to_string(), (ended.clone(), log.clone()));
    drop(b);
    let from = terminal.to_string();
    crate::browser_crew::follow(log, ended, move |seen| saw(&from, seen));
}

fn stop_following(terminal: &str, conn: &Conn) {
    let (keys, extra): (Vec<u64>, Vec<String>) = {
        let mut b = lock();
        if b.drivers.values().any(|d| d.caller.terminal == terminal) {
            return;
        }
        if let Some((ended, _)) = b.following.remove(terminal) {
            ended.store(true, Ordering::SeqCst);
        }
        b.hands.remove(terminal);
        let slots: Vec<(String, String)> = b.workers.keys().filter(|slot| slot.0 == terminal).cloned().collect();
        (slots.iter().filter_map(|slot| b.workers.remove(slot)).map(|w| w.key).collect(), b.extra.remove(terminal).unwrap_or_default())
    };
    for key in keys {
        conn.cursor(json!({"id":key,"gone":true}));
    }
    for folder in extra {
        leave_folder(&folder);
    }
}

fn name_for(b: &Bridge, scope: &str) -> String {
    let used: HashSet<&str> = b.workers.values().filter(|w| w.scope == scope).map(|w| w.name.as_str()).chain(b.drivers.values().filter(|d| d.scope == scope).map(|d| d.name.as_str())).collect();
    let names = crate::browser_crew::NAMES;
    let turn = b.workers.len();
    (0..names.len()).map(|i| names[(i + turn * 7) % names.len()]).find(|name| !used.contains(name)).unwrap_or(names[turn % names.len()]).to_string()
}

fn colour_for(turn: u64) -> String {
    format!("hsl({} 82% 60%)", (turn * 1375 / 10) % 360)
}

fn same_path(path: &str) -> String {
    path.replace('/', "\\").to_lowercase()
}

fn saw(terminal: &str, seen: crate::browser_crew::Seen) {
    use crate::browser_crew as crew;
    let doing = crew::words(&seen.tool, &seen.input);
    let mut b = lock();
    let Some(conn) = b.drivers.values().filter(|d| d.caller.terminal == terminal).max_by_key(|d| d.opened).map(|d| d.conn.clone()) else { return };
    let slot = (terminal.to_string(), seen.worker.clone());
    if seen.tool == crew::DONE && seen.worker.is_empty() {
        b.changed.insert(conn.scope.clone());
        let Some(worker) = b.workers.get_mut(&slot) else { return };
        worker.doing = crew::IDLE.to_string();
        let mut args = worker.hand();
        args["label"] = json!(crew::IDLE);
        let page = b.outbox.entry(conn.scope.clone()).or_insert_with(|| (conn.clone(), Vec::new()));
        page.1.retain(|said| said["id"] != args["id"]);
        page.1.push(args);
        return;
    }
    if seen.tool == crew::DONE {
        b.changed.insert(conn.scope.clone());
        let Some(worker) = b.workers.get_mut(&slot) else { return };
        worker.ending = Some(Instant::now());
        worker.doing = crew::BUILDING.to_string();
        let key = worker.key;
        drop(b);
        conn.cursor(json!({"id":key,"gone":true,"quiet":true}));
        return;
    }
    let stopped = (seen.worker.is_empty() && seen.tool == "TaskStop").then(|| seen.input["task_id"].as_str().unwrap_or("").to_string()).filter(|id| !id.starts_with('b'));
    if let Some(id) = stopped {
        let mine: Vec<(String, String)> = b.workers.keys().filter(|slot| slot.0 == terminal && !slot.1.is_empty()).cloned().collect();
        let exact: Vec<(String, String)> = mine.iter().filter(|slot| slot.1 == id).cloned().collect();
        let keys: Vec<u64> = (if exact.is_empty() { mine } else { exact }).iter().filter_map(|slot| b.workers.remove(slot)).map(|w| w.key).collect();
        b.changed.insert(conn.scope.clone());
        drop(b);
        for key in keys {
            conn.cursor(json!({"id":key,"gone":true,"quiet":true}));
        }
        return;
    }
    if !b.workers.contains_key(&slot) {
        let root = seen.worker.is_empty();
        let key = if root { conn.id } else { NEXT.fetch_add(1, Ordering::SeqCst) };
        let name = if root { conn.name.clone() } else { name_for(&b, &conn.scope) };
        let colour = if root { conn.colour.to_string() } else { colour_for(key) };
        b.workers.insert(slot.clone(), Worker { key, terminal: terminal.to_string(), scope: conn.scope.clone(), name, colour, cli: conn.cli.clone(), job: seen.job.clone(), doing: String::new(), last: Instant::now(), ending: None });
    }
    let Some(worker) = b.workers.get_mut(&slot) else { return };
    let fresh = worker.doing != doing;
    worker.doing = doing.clone();
    worker.last = Instant::now();
    worker.ending = None;
    if worker.job.is_empty() {
        worker.job = seen.job;
    }
    let key = worker.key;
    let mut args = worker.hand();
    let writing = crew::writes(&seen.tool);
    if fresh {
        b.changed.insert(conn.scope.clone());
    }
    let written = crew::file_of(&seen.input).filter(|_| writing).map(str::to_string);
    let named = crate::browser_edits::named_in(crew::code_of(&seen.input));
    if let Some(file) = &written {
        b.writing.entry(same_path(file)).or_default().push_back((key, Instant::now(), named.clone()));
    }
    if crew::in_browser(&seen.tool, &seen.input) {
        b.hands.insert(terminal.to_string(), (key, Instant::now()));
    }
    if fresh && !writing {
        args["label"] = json!(doing);
        let page = b.outbox.entry(conn.scope.clone()).or_insert_with(|| (conn.clone(), Vec::new()));
        page.1.retain(|said| said["id"] != args["id"]);
        page.1.push(args);
        return;
    }
    drop(b);
    if let Some(file) = written {
        watch_too(terminal, &file);
    }
    if writing {
        args["label"] = json!(doing);
        args["arm"] = json!(true);
        args["targets"] = json!(named);
        conn.cursor(args);
    }
}

fn claim_on(path: &str) -> Option<(Conn, Value, Vec<String>)> {
    let mut b = lock();
    let queue = b.writing.get_mut(path)?;
    let (key, named) = loop {
        let (key, at, named) = queue.pop_front()?;
        if at.elapsed() <= CLAIM_FOR {
            break (key, named);
        }
    };
    let worker = b.workers.values().find(|w| w.key == key)?;
    let hand = worker.hand();
    let conn = b.drivers.values().filter(|d| d.caller.terminal == worker.terminal).max_by_key(|d| d.opened)?.conn.clone();
    Some((conn, hand, named))
}

fn preparing_in(scope: &str) -> Vec<String> {
    let b = lock();
    let mut preparing: Vec<&Driver> = b.drivers.values().filter(|d| d.scope == scope && !d.ready).collect();
    preparing.sort_by(|a, b| b.opened.cmp(&a.opened));
    let mut seen = HashSet::new();
    preparing.into_iter().filter(|d| seen.insert(d.caller.terminal.clone())).map(|d| d.name.clone()).collect()
}

fn announce(scope: &str) {
    emit("browser-bridge:state", state_of(scope));
}

fn working(id: u64, scope: &str) {
    let started = {
        let mut b = lock();
        let Some(driver) = b.drivers.get_mut(&id) else { return };
        driver.last = Instant::now();
        let started = driver.working.is_none();
        if started {
            driver.working = Some(driver.last);
        }
        started
    };
    if started {
        announce(scope);
    }
}


fn answer(stream: &mut TcpStream, status: &str, kind: &str, body: &str) {
    let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes());
}

fn header<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.split("\r\n").skip(1).find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

fn read_head(stream: &mut TcpStream) -> Option<String> {
    let mut head = Vec::with_capacity(1024);
    let mut one = [0u8; 1];
    while head.len() < 16 * 1024 {
        if stream.read(&mut one).ok()? == 0 {
            return None;
        }
        head.push(one[0]);
        if head.ends_with(b"\r\n\r\n") {
            return String::from_utf8(head).ok();
        }
    }
    None
}

fn serve(mut stream: TcpStream) -> Result<(), String> {
    stream.set_read_timeout(Some(Duration::from_secs(10))).map_err(|e| e.to_string())?;
    stream.set_nodelay(true).ok();
    let head = read_head(&mut stream).ok_or("no request")?;
    let local = header(&head, "host").is_some_and(|h| {
        let name = h.rsplit_once(':').map_or(h, |(n, _)| n);
        matches!(name.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "[::1]")
    });
    let request = head.split("\r\n").next().unwrap_or("");
    let path = request.split(' ').nth(1).unwrap_or("");
    if !request.starts_with("GET ") || !local {
        answer(&mut stream, "404 Not Found", "text/plain", "");
        return Ok(());
    }
    if header(&head, "origin").is_some() {
        answer(&mut stream, "403 Forbidden", "text/plain", "");
        return Ok(());
    }
    let grant = path.strip_prefix("/devtools/browser/").and_then(|t| lock().grants.get(t).cloned());
    let Some(grant) = grant else {
        answer(&mut stream, "404 Not Found", "text/plain", "");
        return Ok(());
    };
    let key = header(&head, "sec-websocket-key").map(str::to_string);
    let upgrade = header(&head, "upgrade").is_some_and(|u| u.eq_ignore_ascii_case("websocket"));
    let (Some(key), true) = (key, upgrade) else {
        answer(&mut stream, "400 Bad Request", "text/plain", "");
        return Ok(());
    };
    let seat = grant.remote.clone();
    let (caller, scope) = match admit(&grant) {
        Ok(found) => found,
        Err(why) => {
            crate::logline(&format!("[browser-bridge] refused: {why}"));
            answer(&mut stream, "403 Forbidden", "text/plain", why);
            return Ok(());
        }
    };
    let Ok((webview, instance)) = crate::browser::bridge_page(&scope) else {
        answer(&mut stream, "403 Forbidden", "text/plain", "Open this workspace in SpaleStudio, so its Browser can show the page.");
        return Ok(());
    };
    let mut hash = Sha1::new();
    hash.update(key.as_bytes());
    hash.update(WS_GUID.as_bytes());
    let accept = base64::engine::general_purpose::STANDARD.encode(hash.finalize());
    stream.write_all(format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n").as_bytes()).map_err(|e| e.to_string())?;
    stream.set_read_timeout(None).ok();
    drive(stream, webview, instance, scope, caller, seat)
}

fn admit(grant: &Grant) -> Result<(Caller, String), &'static str> {
    #[cfg(debug_assertions)]
    if let Some(caller) = &grant.dev {
        let b = lock();
        if !b.allowed.contains(caller) {
            return Err("Stopped.");
        }
        return b.scopes.get(caller).filter(|s| crate::browser::bridge_ready(s)).map(|s| (caller.clone(), s.clone())).ok_or("Open a page in this Browser first.");
    }
    if let Some(seat) = &grant.remote {
        if crate::swarm_permissions::blocks("workspace.browserControl") {
            return Err("The Browser is blocked for agents in Swarm permissions.");
        }
        let caller = Caller { terminal: seat.terminal.clone(), archive: seat.archive.clone() };
        let scope = find_browser(&caller)?;
        if !lock().allowed.contains(&caller) {
            ask_person(&caller, &scope)?;
        }
        wait_for_page(&caller, &scope)?;
        return Ok((caller, scope));
    }
    let Some((terminal, archive)) = crate::agentbus::browser_caller(&grant.stamp) else {
        return Err("Only an agent running in a SpaleStudio terminal can use its Browser.");
    };
    if crate::swarm_permissions::blocks("workspace.browserControl") {
        return Err("The Browser is blocked for agents in Swarm permissions.");
    }
    let caller = Caller { terminal: terminal.clone(), archive: archive.clone() };
    let scope = find_browser(&caller)?;
    if !lock().allowed.contains(&caller) {
        ask_person(&caller, &scope)?;
    }
    wait_for_page(&caller, &scope)?;
    Ok((caller, scope))
}

fn find_browser(caller: &Caller) -> Result<String, &'static str> {
    if let Some(scope) = lock().scopes.get(caller).cloned() {
        return Ok(scope);
    }
    let nonce = token().ok_or("Try again.")?;
    lock().waiting.insert(nonce.clone(), caller.clone());
    let remote = lock().remote_tiles.contains(&caller.terminal);
    emit("agent-bus:workspace", json!({"action":"browser-bind","from":caller.terminal,"fromArchiveId":caller.archive,"nonce":nonce,"remote":remote}));
    let asked = Instant::now();
    loop {
        if let Some(scope) = lock().scopes.get(caller).cloned() {
            return Ok(scope);
        }
        if asked.elapsed() > BIND_WAIT {
            lock().waiting.remove(&nonce);
            return Err("This agent has no Browser yet: open its workspace in SpaleStudio.");
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn wait_for_page(caller: &Caller, scope: &str) -> Result<(), &'static str> {
    let live = crate::browser::bridge_ready(scope);
    emit("agent-bus:workspace", json!({"action":"browser-page","workspaceId":scope,"from":caller.terminal,"live":live}));
    if live {
        return Ok(());
    }
    let asked = Instant::now();
    while !crate::browser::bridge_ready(scope) {
        if asked.elapsed() > PAGE_WAIT {
            return Err("Open this workspace in SpaleStudio, so its Browser can show the page.");
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

fn ask_person(caller: &Caller, scope: &str) -> Result<(), &'static str> {
    let ask = json!({"action":"browserControl","from":caller.terminal,"fromArchiveId":caller.archive,"url":"The Browser of its workspace"});
    let stopped = lock().stopped.contains(caller);
    let pending = if stopped {
        Some(crate::swarm_permissions::ask_again(&caller.terminal, &caller.archive, &ask).map_err(|_| "The Browser is blocked for agents in Swarm permissions.")?)
    } else {
        crate::swarm_permissions::gate(&caller.terminal, &caller.archive, &ask).map_err(|_| "The Browser is blocked for agents in Swarm permissions.")?
    };
    let Some(pending) = pending else {
        lock().allowed.insert(caller.clone());
        return Ok(());
    };
    let id = pending["requestId"].as_str().unwrap_or("").to_string();
    let name = crate::agentbus::agent_name(&caller.terminal);
    let cli = crate::agentbus::agent_cli(&caller.terminal);
    lock().asks.insert(id.clone(), Ask { scope: scope.to_string(), name, cli });
    emit("swarm-permissions:changed", crate::swarm_permissions::snapshot());
    announce(scope);
    let asked = Instant::now();
    loop {
        if lock().allowed.contains(caller) {
            return Ok(());
        }
        match crate::swarm_permissions::status_of(&id).as_deref() {
            Some("pending") => {}
            Some("approved") => {
                let mut b = lock();
                b.stopped.remove(caller);
                b.allowed.insert(caller.clone());
                return Ok(());
            }
            _ => return Err("The owner said no to this agent using the Browser."),
        }
        if asked.elapsed() > ASK_WAIT {
            return Err("Waiting for the owner to answer in the Browser. Say so, and try again after they do.");
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn drive(stream: TcpStream, webview: tauri::Webview, instance: u64, scope: String, caller: Caller, seat: Option<RemoteSeat>) -> Result<(), String> {
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    if let Some(seat) = seat {
        lock().remote_conns.insert(id, seat);
    }
    let (send, outbox) = sync_channel::<Vec<u8>>(OUTBOX);
    let reader = stream.try_clone().map_err(|e| e.to_string())?;
    let writer = stream.try_clone().map_err(|e| e.to_string())?;
    let closer = stream;
    let ended = Arc::new(AtomicBool::new(false));
    let ending = ended.clone();
    let stop: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
        ending.store(true, Ordering::SeqCst);
        let _ = closer.shutdown(std::net::Shutdown::Both);
    });
    reader.set_read_timeout(Some(Duration::from_millis(300))).map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let mut writer = writer;
        for frame in outbox {
            if writer.write_all(&frame).is_err() {
                break;
            }
        }
    });
    let name = crate::agentbus::agent_name(&caller.terminal);
    let terminal = caller.terminal.clone();
    let cli = crate::agentbus::agent_cli(&terminal);
    let conn = Conn { cli, id, webview: webview.clone(), scope: scope.clone(), instance, send, stop: stop.clone(), scripts: Arc::new(Mutex::new(Vec::new())), attached: Arc::new(Mutex::new(false)), colour: colour_of(&name), name: name.clone(), present: Arc::new(AtomicBool::new(false)), saved: Arc::new(Mutex::new(None)) };
    let folder = crate::agentbus::agent_folder(&caller.terminal).map(|folder| project_of(&folder));
    #[cfg(debug_assertions)]
    let folder = folder.or_else(|| lock().dev_folder.clone().filter(|_| caller.terminal == "dev-check"));
    let now = Instant::now();
    lock().drivers.insert(id, Driver { scope: scope.clone(), caller, name, stop: stop.clone(), working: None, last: now, opened: now, ready: false, conn: conn.clone(), folder: folder.clone() });
    if let Some(folder) = &folder {
        watch_folder(folder);
    }
    announce(&scope);
    subscribe(&conn);
    conn.cursor(json!({"watch":true}));
    find_logs();
    follow_log(&terminal);
    let result = read_messages(reader, &conn, &ended);
    lock().remote_conns.remove(&id);
    stop();
    unsubscribe(&conn);
    clean_up(&conn);
    lock().drivers.remove(&id);
    stop_following(&terminal, &conn);
    if let Some(folder) = &folder {
        leave_folder(folder);
    }
    crate::browser::bridge_release(&scope);
    announce(&scope);
    result
}

fn project_of(folder: &str) -> String {
    let start = std::path::Path::new(folder);
    start.ancestors().find(|up| up.join(".git").exists()).unwrap_or(start).to_string_lossy().to_string()
}

fn watch_too(terminal: &str, file: &str) {
    let path = std::path::Path::new(file);
    let Some(dir) = path.parent().filter(|_| path.is_absolute()).map(|dir| dir.to_string_lossy().to_string()) else { return };
    let file = same_path(file);
    if lock().folders.keys().any(|folder| file.starts_with(&same_path(folder))) {
        return;
    }
    watch_folder(&dir);
    lock().extra.entry(terminal.to_string()).or_default().push(dir);
}

fn watch_folder(folder: &str) {
    let mut b = lock();
    if let Some((_, agents)) = b.folders.get_mut(folder) {
        *agents += 1;
        return;
    }
    let ended = Arc::new(AtomicBool::new(false));
    b.folders.insert(folder.to_string(), (ended.clone(), 1));
    drop(b);
    let (from, starting) = (folder.to_string(), folder.to_string());
    let first = move || {
        if let Some((_, conn)) = latest_in(&starting) {
            conn.saving();
        }
    };
    crate::browser_edits::watch(folder.to_string(), ended, first, move |mut edit| {
        let path = edit.as_object_mut().and_then(|e| e.remove("path")).and_then(|p| p.as_str().map(same_path)).unwrap_or_default();
        let logged = !lock().following.is_empty();
        for _ in 0..if logged { 4 } else { 1 } {
            if let Some((conn, hand, named)) = claim_on(&path) {
                if !named.is_empty() {
                    edit["targets"] = json!(named);
                }
                return conn.edited_by(hand, edit);
            }
            if logged {
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        if let Some((id, conn)) = latest_in(&from) {
            working(id, &conn.scope);
            conn.edited(edit);
        }
    });
}
fn latest_in(folder: &str) -> Option<(u64, Conn)> {
    lock().drivers.iter().filter(|(_, d)| d.folder.as_deref() == Some(folder)).max_by_key(|(_, d)| d.last).map(|(id, d)| (*id, d.conn.clone()))
}
fn leave_folder(folder: &str) {
    let mut b = lock();
    let Some((ended, agents)) = b.folders.get_mut(folder) else { return };
    *agents -= 1;
    if *agents == 0 {
        ended.store(true, Ordering::SeqCst);
        b.folders.remove(folder);
    }
}

#[derive(Clone)]
struct Conn {
    id: u64,
    webview: tauri::Webview,
    scope: String,
    instance: u64,
    send: SyncSender<Vec<u8>>,
    stop: Arc<dyn Fn() + Send + Sync>,
    scripts: Arc<Mutex<Vec<String>>>,
    attached: Arc<Mutex<bool>>,
    name: String,
    colour: &'static str,
    cli: String,
    present: Arc<AtomicBool>,
    saved: Arc<Mutex<Option<(Instant, Value)>>>,
}

fn colour_of(name: &str) -> &'static str {
    let sum = name.encode_utf16().fold(0u32, |sum, unit| (sum * 31 + unit as u32) % 8191);
    COLOURS[sum as usize % COLOURS.len()]
}

fn action(method: &str, params: &Value) -> Option<(Option<(f64, f64)>, String, bool)> {
    let at = || params["x"].as_f64().zip(params["y"].as_f64());
    Some(match method {
        "Input.dispatchMouseEvent" => match params["type"].as_str().unwrap_or("") {
            "mousePressed" => (at(), "Clicking".to_string(), true),
            "mouseWheel" => (at(), "Scrolling".to_string(), false),
            "mouseMoved" => (at(), String::new(), false),
            _ => return None,
        },
        "Input.dispatchKeyEvent" | "Input.insertText" => (None, "Typing".to_string(), false),
        "Page.navigate" => {
            let host = params["url"].as_str().and_then(|u| url::Url::parse(u).ok()).and_then(|u| u.host_str().map(str::to_string));
            (None, host.map_or("Opening a page".to_string(), |h| format!("Opening {h}")), false)
        }
        "Accessibility.getFullAXTree" | "Accessibility.queryAXTree" | "DOMSnapshot.captureSnapshot" => (None, "Reading the page".to_string(), false),
        "Page.captureScreenshot" => (None, "Looking at the page".to_string(), false),
        _ => return None,
    })
}

impl Conn {
    fn cursor(&self, args: Value) {
        self.cursor_then(args, Box::new(|| {}));
    }
    fn cursor_then(&self, mut args: Value, done: Done) {
        if args.get("id").is_none() {
            args["id"] = json!(self.id);
        }
        to_world(self, args, done);
    }
    fn who(&self) -> Value {
        let b = lock();
        let terminal = b.drivers.get(&self.id).map(|d| d.caller.terminal.clone());
        let hand = terminal.and_then(|t| b.hands.get(&t).copied()).filter(|(_, at)| at.elapsed() < HAND_FOR);
        hand.and_then(|(key, _)| b.workers.values().find(|w| w.key == key).map(Worker::hand)).unwrap_or_else(|| json!({"name":self.name,"colour":self.colour}))
    }
    fn show(&self, method: &str, params: &Value) {
        let arriving = !self.present.swap(true, Ordering::SeqCst);
        let Some((at, label, press)) = action(method, params).or(arriving.then(|| (None, "Working".to_string(), false))) else { return };
        let mut args = self.who();
        if let Some((x, y)) = at {
            args["at"] = json!([x, y]);
        }
        args["label"] = json!(label);
        args["press"] = json!(press);
        self.cursor(args);
    }
    fn saving(&self) {
        self.cursor(json!({"arm":true}));
    }
    fn edited(&self, edit: Value) {
        let hand = self.who();
        self.edited_by(hand, edit);
    }
    fn edited_by(&self, mut hand: Value, edit: Value) {
        self.present.store(true, Ordering::SeqCst);
        *self.saved.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), edit.clone()));
        hand["label"] = json!(format!("Editing {}", edit["file"].as_str().unwrap_or("a file")));
        hand["edit"] = edit;
        self.cursor(hand);
    }
    fn reloaded(&self) {
        self.present.store(false, Ordering::SeqCst);
        let save = self.saved.lock().unwrap_or_else(|e| e.into_inner()).take();
        match save.filter(|(at, _)| at.elapsed() < RELOADS_WITHIN) {
            Some((_, edit)) => self.edited(edit),
            None => self.cursor(json!({"watch":true})),
        }
        let crew: Vec<Value> = {
            let b = lock();
            let mut crew: Vec<Value> = b.workers.values().filter(|w| w.scope == self.scope).map(|w| {
                let mut hand = w.hand();
                hand["label"] = json!(w.doing);
                hand
            }).collect();
            if !b.workers.values().any(|w| w.key == self.id) {
                crew.push(json!({"name":self.name,"colour":self.colour,"label":crate::browser_crew::IDLE}));
            }
            crew
        };
        for hand in crew {
            self.cursor(hand);
        }
    }
    fn push(&self, text: String) {
        match self.send.try_send(frame(1, text.as_bytes())) {
            Ok(()) | Err(TrySendError::Disconnected(_)) => {}
            Err(TrySendError::Full(_)) => (self.stop)(),
        }
    }
    fn reply(&self, id: &Value, session: &Option<String>, result: Value) {
        let mut out = json!({"id":id,"result":result});
        if let Some(s) = session { out["sessionId"] = json!(s); }
        self.push(out.to_string());
    }
    fn refuse(&self, id: &Value, session: &Option<String>, code: i64, message: &str) {
        let mut out = json!({"id":id,"error":{"code":code,"message":message}});
        if let Some(s) = session { out["sessionId"] = json!(s); }
        self.push(out.to_string());
    }
    fn tell(&self, method: &str, params: Value) {
        self.push(json!({"method":method,"params":params}).to_string());
    }
    fn page_info(&self) -> Value {
        let (url, title) = crate::browser::bridge_page_state(&self.scope);
        json!({"targetId":PAGE,"type":"page","title":title,"url":url,"attached":true,"canAccessOpener":false,"browserContextId":"spale"})
    }
    fn attach(&self) {
        let mut attached = self.attached.lock().unwrap_or_else(|e| e.into_inner());
        if !*attached {
            *attached = true;
            self.tell("Target.attachedToTarget", json!({"sessionId":SESSION,"targetInfo":self.page_info(),"waitingForDebugger":false}));
        }
    }
}

fn frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 10);
    out.push(0x80 | opcode);
    match payload.len() {
        n if n < 126 => out.push(n as u8),
        n if n < 65536 => {
            out.push(126);
            out.extend_from_slice(&(n as u16).to_be_bytes());
        }
        n => {
            out.push(127);
            out.extend_from_slice(&(n as u64).to_be_bytes());
        }
    }
    out.extend_from_slice(payload);
    out
}

fn read_messages(mut stream: TcpStream, conn: &Conn, ended: &AtomicBool) -> Result<(), String> {
    let mut message = Vec::new();
    let fill = |stream: &mut TcpStream, n: usize| -> Result<Vec<u8>, String> {
        let mut buf = vec![0u8; n];
        let mut got = 0;
        while got < n {
            if ended.load(Ordering::SeqCst) {
                return Err("stopped".into());
            }
            match stream.read(&mut buf[got..]) {
                Ok(0) => return Err("closed".into()),
                Ok(more) => got += more,
                Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok(buf)
    };
    loop {
        let head = fill(&mut stream, 2)?;
        let (fin, opcode, masked) = (head[0] & 0x80 != 0, head[0] & 0x0f, head[1] & 0x80 != 0);
        let mut len = (head[1] & 0x7f) as u64;
        if len == 126 {
            len = u16::from_be_bytes(fill(&mut stream, 2)?.try_into().unwrap_or([0; 2])) as u64;
        } else if len == 127 {
            len = u64::from_be_bytes(fill(&mut stream, 8)?.try_into().unwrap_or([0; 8]));
        }
        if !masked || len as usize > MAX_INBOUND || message.len() + len as usize > MAX_INBOUND {
            return Err("frame refused".into());
        }
        let mask = fill(&mut stream, 4)?;
        let mut payload = fill(&mut stream, len as usize)?;
        for (i, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[i % 4];
        }
        match opcode {
            0 | 1 | 2 => {
                message.extend_from_slice(&payload);
                if fin {
                    if let Ok(mut request) = serde_json::from_slice::<Value>(&message) {
                        let seat = lock().remote_conns.get(&conn.id).cloned();
                        if let Some(seat) = seat {
                            let method = request["method"].as_str().unwrap_or("");
                            if method == "Page.navigate" || method == "Target.createTarget" {
                                if let Some(url) = request["params"]["url"].as_str().and_then(|url| remote_url(&seat, url)) {
                                    request["params"]["url"] = json!(url);
                                }
                            }
                        }
                        handle(conn, request);
                    }
                    message.clear();
                }
            }
            8 => {
                let _ = conn.send.try_send(frame(8, &payload));
                return Ok(());
            }
            9 => {
                let _ = conn.send.try_send(frame(10, &payload));
            }
            _ => {}
        }
    }
}


fn reaches_page(method: &str) -> bool {
    let domain = method.split('.').next().unwrap_or("");
    DOMAINS.contains(&domain) && !REFUSED.contains(&method)
}

fn browser_level(conn: &Conn, method: &str, params: &Value) -> Option<Result<Value, &'static str>> {
    Some(Ok(match method {
        "Target.setDiscoverTargets" => {
            if params["discover"].as_bool().unwrap_or(false) {
                conn.tell("Target.targetCreated", json!({"targetInfo":conn.page_info()}));
            }
            json!({})
        }
        "Target.setAutoAttach" => {
            conn.attach();
            json!({})
        }
        "Target.getTargets" => json!({"targetInfos":[conn.page_info()]}),
        "Target.getTargetInfo" => json!({"targetInfo":conn.page_info()}),
        "Target.attachToTarget" | "Target.attachToBrowserTarget" => {
            conn.attach();
            json!({"sessionId":SESSION})
        }
        "Target.createTarget" => {
            let url = params["url"].as_str().unwrap_or("about:blank");
            if url != "about:blank" {
                let request = json!({"url":url});
                call_page(conn, "Page.navigate".into(), request.to_string(), |_| {});
            }
            json!({"targetId":PAGE})
        }
        "Target.closeTarget" => json!({"success":false}),
        "Target.activateTarget" | "Target.detachFromTarget" | "Target.setRemoteLocations" | "Browser.grantPermissions" | "Browser.resetPermissions" | "Browser.setDownloadBehavior"
        | "Browser.setContentsSize" | "Browser.setWindowBounds" | "Target.disposeBrowserContext" | "Storage.setStorageBucketTracking" => json!({}),
        "Target.getBrowserContexts" => json!({"browserContextIds":[]}),
        "Target.createBrowserContext" => return Some(Err("SpaleStudio's Browser has one profile for each workspace.")),
        "Browser.getWindowForTarget" => json!({"windowId":1,"bounds":{"windowState":"normal"}}),
        "Browser.close" => {
            (conn.stop)();
            json!({})
        }
        _ => return None,
    }))
}

fn handle(conn: &Conn, request: Value) {
    let id = request["id"].clone();
    let method = request["method"].as_str().unwrap_or("").to_string();
    let session = request["sessionId"].as_str().map(str::to_string);
    let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
    if method == "Browser.getVersion" {
        call_page(conn, method, "{}".into(), {
            let conn = conn.clone();
            move |result| {
                let fallback = json!({"protocolVersion":"1.3","product":"Chrome/SpaleStudio","revision":"","userAgent":"","jsVersion":""});
                conn.reply(&id, &session, result.ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or(fallback));
            }
        });
        return;
    }
    if let Some(result) = browser_level(conn, &method, &params) {
        match result {
            Ok(value) => conn.reply(&id, &session, value),
            Err(why) => conn.refuse(&id, &session, -32000, why),
        }
        return;
    }
    if !reaches_page(&method) {
        conn.refuse(&id, &session, -32601, "SpaleStudio keeps this out of an agent's reach.");
        return;
    }
    working(conn.id, &conn.scope);
    conn.show(&method, &params);
    if method == "Page.captureScreenshot" {
        let (taking, shown) = (conn.clone(), conn.clone());
        conn.cursor_then(json!({"hidden":true}), Box::new(move || {
            forward(&taking, method, params, id, session, move || shown.cursor(json!({"hidden":false})));
        }));
        return;
    }
    forward(conn, method, params, id, session, || {});
}

fn forward(conn: &Conn, method: String, params: Value, id: Value, session: Option<String>, after: impl FnOnce() + Send + 'static) {
    let keeps_script = method == "Page.addScriptToEvaluateOnNewDocument";
    let body = params.to_string();
    let conn_done = conn.clone();
    call_page(conn, method, body, move |result| {
        after();
        match result {
            Ok(text) => {
                let value: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
                if keeps_script {
                    if let Some(script) = value["identifier"].as_str() {
                        conn_done.scripts.lock().unwrap_or_else(|e| e.into_inner()).push(script.to_string());
                    }
                }
                conn_done.reply(&id, &session, value);
            }
            Err(text) => {
                let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                let message = parsed["message"].as_str().map(str::to_string).unwrap_or(text);
                conn_done.refuse(&id, &session, parsed["code"].as_i64().unwrap_or(-32000), &message);
            }
        }
    });
}

fn cursor_script() -> std::borrow::Cow<'static, str> {
    #[cfg(debug_assertions)]
    if let Ok(text) = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/browser_cursor.js")) {
        return text.into();
    }
    CURSOR.into()
}

fn said(mut args: Value) -> Value {
    match &mut args {
        Value::Array(batch) => batch.iter_mut().for_each(|one| *one = said(one.take())),
        Value::Object(hand) if !hand.contains_key("idle") => {
            if let Some(label) = hand.get("label").and_then(Value::as_str).map(str::to_string) {
                hand.insert("idle".into(), json!(label == crate::browser_crew::IDLE));
                hand.insert("label".into(), json!(crate::browser_crew::shown(&label)));
            }
        }
        _ => {}
    }
    args
}
fn to_world(conn: &Conn, args: Value, done: Done) {
    let args = said(args);
    let mut b = lock();
    let world = b.worlds.entry(conn.scope.clone()).or_default();
    let Some(context) = world.context.clone() else {
        world.waiting.push((args, done));
        let first = !std::mem::replace(&mut world.making, true);
        drop(b);
        if first {
            make_world(conn.clone());
        }
        return;
    };
    let first_time = world.loaded.as_ref() != Some(&context);
    world.loaded = Some(context.clone());
    drop(b);
    let script = if first_time { format!("if(!globalThis.__spaleRun){{{}\n}}", cursor_script()) } else { String::new() };
    let expression = format!("{script}[].concat({args}).forEach(a=>globalThis.__spaleRun(a))");
    let mut body = json!({"expression":expression,"silent":true});
    match context.strip_prefix("id:").and_then(|id| id.parse::<i64>().ok()) {
        Some(id) => body["contextId"] = json!(id),
        None => body["uniqueContextId"] = json!(context),
    }
    let again = conn.clone();
    call_page(conn, "Runtime.evaluate".into(), body.to_string(), move |result| {
        if result.is_ok() {
            return done();
        }
        if let Some(world) = lock().worlds.get_mut(&again.scope) {
            if world.context.as_ref() == Some(&context) {
                world.context = None;
            }
        }
        to_world(&again, args, done);
    });
}

fn make_world(conn: Conn) {
    call_page(&conn, "Runtime.enable".into(), "{}".into(), |_| {});
    call_page(&conn, "Runtime.addBinding".into(), json!({"name":POINTED,"executionContextName":WORLD}).to_string(), |_| {});
    let making = conn.clone();
    call_page(&conn, "Page.getFrameTree".into(), "{}".into(), move |tree| {
        let frame = tree.ok().and_then(|text| serde_json::from_str::<Value>(&text).ok()).and_then(|v| v["frameTree"]["frame"]["id"].as_str().map(str::to_string));
        let Some(frame) = frame else { return world_ready(&making, None) };
        let made = making.clone();
        call_page(&making, "Page.createIsolatedWorld".into(), json!({"frameId":frame,"worldName":WORLD}).to_string(), move |world| {
            if lock().worlds.get(&made.scope).is_some_and(|w| w.making) {
                let number = world.ok().and_then(|text| serde_json::from_str::<Value>(&text).ok()).and_then(|v| v["executionContextId"].as_i64());
                world_ready(&made, number.map(|n| format!("id:{n}")));
            }
        });
    });
}

fn world_found(conn: &Conn, context: &Value) {
    if let Some(unique) = context["uniqueId"].as_str() {
        world_ready(conn, Some(unique.to_string()));
    }
}

fn world_ready(conn: &Conn, context: Option<String>) {
    let waiting = {
        let mut b = lock();
        let world = b.worlds.entry(conn.scope.clone()).or_default();
        world.making = false;
        world.context = context.clone();
        std::mem::take(&mut world.waiting)
    };
    for (args, done) in waiting {
        match context {
            Some(_) => to_world(conn, args, done),
            None => done(),
        }
    }
}

fn pointed(conn: &Conn, payload: &str) {
    let Ok(point) = serde_json::from_str::<Value>(payload) else { return };
    if let Some(key) = point["left"].as_u64() {
        let mut b = lock();
        let slot = b.workers.iter().find(|(_, w)| w.key == key && w.ending.is_some()).map(|(slot, _)| slot.clone());
        if let Some(slot) = slot {
            b.workers.remove(&slot);
            b.changed.insert(conn.scope.clone());
        }
        return;
    }
    let found = {
        let b = lock();
        if b.drivers.values().filter(|d| d.scope == conn.scope).map(|d| d.conn.id).min() != Some(conn.id) {
            return;
        }
        let key = point["who"].as_u64();
        let worker = b.workers.values().find(|w| Some(w.key) == key).map(|w| (w.terminal.clone(), w.name.clone(), w.job.clone(), w.cli.clone()));
        worker.or_else(|| b.drivers.get(&key?).map(|d| (d.caller.terminal.clone(), d.name.clone(), String::new(), d.conn.cli.clone())))
    };
    if point["closed"] == true {
        emit("browser-bridge:point", json!({"workspaceId":conn.scope,"closed":true}));
        return;
    }
    let Some((terminal, name, job, cli)) = found else { return };
    let about: String = point["sel"].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(MOST_POINTED).collect();
    emit("browser-bridge:point", json!({"workspaceId":conn.scope,"id":terminal,"name":name,"job":job,"cli":cli,"about":about}));
    #[cfg(windows)]
    {
        use tauri::Manager;
        if let Some(main) = conn.webview.app_handle().get_webview("main") {
            let _ = main.set_focus();
        }
    }
}

pub fn release(scope: &str) -> Value {
    let conn = lock().drivers.values().find(|d| d.scope == scope).map(|d| d.conn.clone());
    if let Some(conn) = conn {
        conn.cursor(json!({"release":true}));
    }
    json!({"ok":true})
}

fn clean_up(conn: &Conn) {
    conn.cursor(json!({"gone":true}));
    for script in conn.scripts.lock().unwrap_or_else(|e| e.into_inner()).drain(..) {
        call_page(conn, "Page.removeScriptToEvaluateOnNewDocument".into(), json!({"identifier":script}).to_string(), |_| {});
    }
    for method in ["Fetch.disable", "Emulation.clearDeviceMetricsOverride", "Overlay.disable", "Page.stopScreencast"] {
        call_page(conn, method.into(), "{}".into(), |_| {});
    }
}

#[cfg(windows)]
fn call_page(conn: &Conn, method: String, params: String, done: impl FnOnce(Result<String, String>) + Send + 'static) {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows061::core::HSTRING;
    if !crate::browser::bridge_current(&conn.scope, conn.instance) {
        (conn.stop)();
        return done(Err("The Browser was closed.".into()));
    }
    let done = Arc::new(Mutex::new(Some(done)));
    let finish = done.clone();
    let posted = conn.webview.with_webview(move |pw| {
        let started = (|| -> windows061::core::Result<()> {
            let core = unsafe { pw.controller().CoreWebView2() }?;
            let answer = finish.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result: windows061::core::Result<()>, json: String| {
                if let Some(done) = answer.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    done(if result.is_ok() { Ok(json) } else { Err(json) });
                }
                Ok(())
            }));
            unsafe { core.CallDevToolsProtocolMethod(&HSTRING::from(method.as_str()), &HSTRING::from(params.as_str()), &handler) }
        })();
        if let Err(e) = started {
            if let Some(done) = finish.lock().unwrap_or_else(|e| e.into_inner()).take() {
                done(Err(e.to_string()));
            }
        }
    });
    if posted.is_err() {
        if let Some(done) = done.lock().unwrap_or_else(|e| e.into_inner()).take() {
            done(Err("The Browser was closed.".into()));
        }
    }
}
#[cfg(not(windows))]
fn call_page(_: &Conn, _: String, _: String, done: impl FnOnce(Result<String, String>) + Send + 'static) {
    done(Err("unsupported".into()));
}

#[cfg(windows)]
mod events {
    use super::*;
    use std::cell::RefCell;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DevToolsProtocolEventReceiver;
    use webview2_com::{CoTaskMemPWSTR, DevToolsProtocolEventReceivedEventHandler};
    type Held = Vec<(ICoreWebView2DevToolsProtocolEventReceiver, i64)>;
    thread_local! {
        static HELD: RefCell<HashMap<u64, Held>> = RefCell::new(HashMap::new());
    }
    pub fn subscribe(conn: &Conn) {
        let (id, forward) = (conn.id, conn.clone());
        let _ = conn.webview.with_webview(move |pw| {
            let Ok(core) = (unsafe { pw.controller().CoreWebView2() }) else { return };
            let mut held = Vec::new();
            for name in EVENTS {
                let Ok(receiver) = (unsafe { core.GetDevToolsProtocolEventReceiver(&windows061::core::HSTRING::from(*name)) }) else { continue };
                let target = forward.clone();
                let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let mut raw = windows061::core::PWSTR::null();
                        unsafe { args.ParameterObjectAsJson(&mut raw) }?;
                        let text = CoTaskMemPWSTR::from(raw).to_string();
                        let params: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
                        if *name == "Runtime.bindingCalled" && params["name"] == POINTED {
                            pointed(&target, params["payload"].as_str().unwrap_or(""));
                            return Ok(());
                        }
                        if *name == "Page.domContentEventFired" {
                            target.cursor(json!({"watch":true}));
                        }
                        if *name == "Page.loadEventFired" {
                            target.reloaded();
                        }
                        if *name == "Runtime.executionContextCreated" && params["context"]["name"] == WORLD {
                            world_found(&target, &params["context"]);
                            return Ok(());
                        }
                        target.push(json!({"method":name,"params":params,"sessionId":SESSION}).to_string());
                    }
                    Ok(())
                }));
                let mut token = 0i64;
                if unsafe { receiver.add_DevToolsProtocolEventReceived(&handler, &mut token) }.is_ok() {
                    held.push((receiver, token));
                }
            }
            HELD.with(|h| h.borrow_mut().insert(id, held));
        });
    }
    pub fn unsubscribe(conn: &Conn) {
        let id = conn.id;
        let _ = conn.webview.with_webview(move |_| {
            if let Some(held) = HELD.with(|h| h.borrow_mut().remove(&id)) {
                for (receiver, token) in held {
                    let _ = unsafe { receiver.remove_DevToolsProtocolEventReceived(token) };
                }
            }
        });
    }
}
#[cfg(windows)]
use events::{subscribe, unsubscribe};
#[cfg(not(windows))]
fn subscribe(_: &Conn) {}
#[cfg(not(windows))]
fn unsubscribe(_: &Conn) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_signed_in_session_and_the_browser_itself_stay_out_of_reach() {
        for method in ["Network.getAllCookies", "Network.getCookies", "Network.setCookie", "Page.close", "Page.setDownloadBehavior", "Storage.getCookies", "Browser.setDownloadBehavior2", "SystemInfo.getInfo", "Tracing.start", "Debugger.enable", "IO.read", "ServiceWorker.enable"] {
            assert!(!reaches_page(method), "{method} must not reach the page");
        }
        for method in ["Page.navigate", "Runtime.evaluate", "Input.dispatchMouseEvent", "Accessibility.getFullAXTree", "DOM.setFileInputFiles", "Page.captureScreenshot"] {
            assert!(reaches_page(method), "{method} is what driving a page is");
        }
    }

    #[test]
    fn what_an_agent_does_is_said_in_plain_words() {
        assert_eq!(action("Input.dispatchMouseEvent", &json!({"type":"mousePressed","x":10.0,"y":20.0})), Some((Some((10.0, 20.0)), "Clicking".into(), true)));
        assert_eq!(action("Input.dispatchMouseEvent", &json!({"type":"mouseMoved","x":10.0,"y":20.0})), Some((Some((10.0, 20.0)), String::new(), false)));
        assert_eq!(action("Input.insertText", &json!({"text":"secret"})), Some((None, "Typing".into(), false)), "what it types is never shown");
        assert_eq!(action("Page.navigate", &json!({"url":"https://example.com/a?token=b"})), Some((None, "Opening example.com".into(), false)), "the host only");
        assert_eq!(action("Runtime.evaluate", &json!({})), None);
    }

    #[test]
    fn helpers_get_a_colour_each_and_paths_are_one_spelling() {
        let colours: HashSet<String> = (0..50).map(colour_for).collect();
        assert!(colours.len() > 40, "{}", colours.len());
        assert_eq!(same_path("F:/Demo/Site\\a.CSS"), same_path("f:\\demo\\site/a.css"));
    }

    #[test]
    fn a_project_is_found_from_anywhere_inside_it() {
        let root = std::env::temp_dir().join(format!("spale-project-{}", std::process::id()));
        let deep = root.join("preview/live/spale");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        assert_eq!(project_of(&deep.to_string_lossy()), root.to_string_lossy());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_cursor_has_the_colour_of_its_face() {
        assert_eq!(colour_of("Eve"), "#C8901A");
    }

    #[test]
    fn frames_carry_their_length_in_the_shape_the_protocol_asks() {
        assert_eq!(frame(1, b"hi"), vec![0x81, 2, b'h', b'i']);
        let long = frame(1, &vec![0u8; 300]);
        assert_eq!(&long[..4], &[0x81, 126, 1, 44]);
        let huge = frame(2, &vec![0u8; 70_000]);
        assert_eq!(huge[1], 127);
        assert_eq!(u64::from_be_bytes(huge[2..10].try_into().unwrap()), 70_000);
    }

    #[test]
    fn the_handshake_answer_matches_the_published_example() {
        let mut hash = Sha1::new();
        hash.update(b"dGhlIHNhbXBsZSBub25jZQ==");
        hash.update(WS_GUID.as_bytes());
        assert_eq!(base64::engine::general_purpose::STANDARD.encode(hash.finalize()), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }

    #[test]
    fn a_header_is_read_by_name_and_never_from_the_request_line() {
        let head = "GET /origin:evil HTTP/1.1\r\nHost: 127.0.0.1:9\r\nSec-WebSocket-Key: abc\r\n\r\n";
        assert_eq!(header(head, "host"), Some("127.0.0.1:9"));
        assert_eq!(header(head, "sec-websocket-key"), Some("abc"));
        assert_eq!(header(head, "origin"), None);
    }
}
