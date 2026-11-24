use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use super::{
    ChatApproval, ChatApprovalKind, ChatApprovalOption, ChatEffortChoice, ChatItem, ChatItemKind,
    ChatItemStatus, ChatModelChoice, ChatPermissionMode, ChatProvider, ChatProviderCapabilities,
    ChatUsage, Emit, ModelsSource, TurnContext, TurnStatus, TEXT_BYTES, TOOL_TEXT_BYTES,
};
use crate::chat_process::{self, ChatProcess, Line, Spawn};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(180);
const INTERRUPT_GRACE: Duration = Duration::from_secs(5);
const SUMMARY_CHARS: usize = 160;
const DETAIL_BYTES: usize = 4 * 1024;
const MODEL_PAGES: usize = 5;
const CLIENT_NAME: &str = "SpaleStudio";
const LOGGED_MALFORMED: usize = 3;


struct LiveModels {
    models: Vec<ChatModelChoice>,
    checked_at: i64,
}

static LIVE_MODELS: Mutex<Option<LiveModels>> = Mutex::new(None);

pub fn live_models() -> Option<(Vec<ChatModelChoice>, i64)> {
    LIVE_MODELS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|m| (m.models.clone(), m.checked_at))
}

fn publish_models(models: Vec<ChatModelChoice>) {
    if models.is_empty() {
        return;
    }
    *LIVE_MODELS.lock().unwrap_or_else(|e| e.into_inner()) =
        Some(LiveModels { models, checked_at: crate::core::now_ms() });
}

pub fn models_from_list(data: &Value) -> Vec<ChatModelChoice> {
    let Some(rows) = data.as_array() else { return Vec::new() };
    rows.iter()
        .filter(|m| !m["hidden"].as_bool().unwrap_or(false))
        .filter_map(|m| {
            let id = m["model"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| m["id"].as_str().filter(|s| !s.is_empty()))?;
            let default_effort = m["defaultReasoningEffort"].as_str().unwrap_or("");
            let efforts = m["supportedReasoningEfforts"]
                .as_array()
                .map(|list| {
                    list.iter()
                        .filter_map(|e| {
                            let effort = e["reasoningEffort"].as_str().filter(|s| !s.is_empty())?;
                            Some(ChatEffortChoice {
                                id: effort.to_string(),
                                label: effort.to_string(),
                                detail: e["description"].as_str().filter(|s| !s.is_empty()).map(String::from),
                                is_default: (effort == default_effort).then_some(true),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some(ChatModelChoice {
                id: id.to_string(),
                label: m["displayName"].as_str().filter(|s| !s.is_empty()).unwrap_or(id).to_string(),
                detail: m["description"].as_str().filter(|s| !s.is_empty()).map(String::from),
                is_default: m["isDefault"].as_bool().filter(|d| *d),
                efforts,
            })
        })
        .collect()
}


#[derive(Clone, Debug, PartialEq, Eq)]
struct Install {
    exe: PathBuf,
    package_root: Option<PathBuf>,
}

fn resolve_install(found: &Path) -> Option<Install> {
    let ext = found.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if ext == "exe" {
        return found.is_file().then(|| Install { exe: found.to_path_buf(), package_root: None });
    }
    let dir = found.parent()?;
    let (package, triple) = platform_package()?;
    let mut roots = vec![dir.join("node_modules")];
    if let Ok(entries) = std::fs::read_dir(dir.join("global")) {
        for entry in entries.flatten() {
            roots.push(entry.path().join("node_modules"));
        }
    }
    for nm in roots {
        let codex = nm.join("@openai").join("codex");
        let candidates = [
            codex.join("node_modules").join("@openai").join(package).join("vendor").join(triple).join("bin").join("codex.exe"),
            nm.join("@openai").join(package).join("vendor").join(triple).join("bin").join("codex.exe"),
            codex.join("vendor").join(triple).join("bin").join("codex.exe"),
        ];
        if let Some(exe) = candidates.into_iter().find(|p| p.is_file()) {
            return Some(Install { exe, package_root: Some(codex) });
        }
    }
    None
}

fn platform_package() -> Option<(&'static str, &'static str)> {
    match std::env::consts::ARCH {
        "x86_64" => Some(("codex-win32-x64", "x86_64-pc-windows-msvc")),
        "aarch64" => Some(("codex-win32-arm64", "aarch64-pc-windows-msvc")),
        _ => None,
    }
}


pub struct CodexProvider {
    found: PathBuf,
    install: Option<Install>,
    session: Option<Arc<Session>>,
    native_id: Option<String>,
}

pub(crate) fn real_exe(found: &Path) -> PathBuf {
    resolve_install(found).map_or_else(|| found.to_path_buf(), |install| install.exe)
}

pub fn new(exe: PathBuf) -> CodexProvider {
    let install = resolve_install(&exe);
    CodexProvider { found: exe, install, session: None, native_id: None }
}

impl CodexProvider {
    fn not_installed(&self) -> String {
        if self.found.is_file() {
            format!("Codex's shim at {} has no codex.exe behind it; reinstall @openai/codex.", self.found.display())
        } else {
            "Codex is not installed on this computer.".to_string()
        }
    }

    fn end_session(&mut self) {
        if let Some(session) = self.session.take() {
            {
                let mut p = session.proto.lock().unwrap_or_else(|e| e.into_inner());
                p.finish_turn(TurnStatus::Interrupted, None);
            }
            session.process.kill();
        }
    }
}

impl ChatProvider for CodexProvider {
    fn capabilities(&self) -> ChatProviderCapabilities {
        let live = live_models();
        let checked_at = live.as_ref().map(|(_, at)| *at).unwrap_or_else(crate::core::now_ms);
        ChatProviderCapabilities {
            provider: "codex".into(),
            label: "Codex".into(),
            installed: self.install.is_some(),
            models_source: if live.is_some() { ModelsSource::Catalogue } else { ModelsSource::None },
            models: live.map(|(m, _)| m).unwrap_or_default(),
            modes: vec![
                ChatPermissionMode::Ask,
                ChatPermissionMode::AcceptEdits,
                ChatPermissionMode::FullAccess,
                ChatPermissionMode::ReadOnly,
            ],
            supports_plan: false,
            supports_resume: true,
            checked_at,
            reason: self.install.is_none().then(|| self.not_installed()),
        }
    }

    fn start_turn(&mut self, ctx: TurnContext, sink: Sender<Emit>) -> Result<(), String> {
        let install = self.install.clone().ok_or_else(|| self.not_installed())?;
        if let Some(id) = ctx.native_id.filter(|s| !s.is_empty()) {
            self.native_id = Some(id.to_string());
        }
        if self.session.as_ref().is_some_and(|s| s.process.try_wait().is_some()) {
            self.session = None;
        }
        let session = match &self.session {
            Some(s) => Arc::clone(s),
            None => {
                let s = spawn_session(&install, &ctx)?;
                self.session = Some(Arc::clone(&s));
                s
            }
        };
        let request = TurnRequest {
            turn_id: ctx.turn_id.to_string(),
            text: ctx.text.to_string(),
            recovery_text: ctx.recovery_text.map(str::to_string),
            images: ctx.attachments.iter().filter(|a| crate::chat_files::vision_image(a)).map(|a|a.path.clone()).collect(),
            model: ctx.thread.model.clone().filter(|m| !m.is_empty()),
            effort: ctx.thread.effort.clone().filter(|e| !e.is_empty()),
            mode: ctx.thread.mode,
            cwd: ctx.cwd.to_string_lossy().into_owned(),
            native_id: self.native_id.clone(),
        };
        let (out, handshake) = {
            let mut p = session.proto.lock().unwrap_or_else(|e| e.into_inner());
            let out = p.begin_turn(request, sink);
            (out, !p.ready())
        };
        if let Err(error) = session.write_all(out) {
            session.proto.lock().unwrap_or_else(|e| e.into_inner()).abandon_turn();
            self.session = None;
            session.process.kill();
            return Err(error);
        }
        if handshake {
            session.arm_handshake_watchdog(ctx.turn_id.to_string());
        }
        Ok(())
    }

    fn cancel(&mut self) -> Result<(), String> {
        let Some(session) = self.session.clone() else {
            return Err("Nothing is running.".into());
        };
        let interrupt = session.proto.lock().unwrap_or_else(|e| e.into_inner()).interrupt();
        match interrupt {
            Interrupt::NoTurn => Err("Nothing is running.".into()),
            Interrupt::KillNow => {
                self.end_session();
                Ok(())
            }
            Interrupt::Sent { turn_id, lines } => {
                if let Err(error) = session.write_all(lines) {
                    crate::logline(&format!("[chat codex] interrupt not written: {error}"));
                    self.end_session();
                    return Ok(());
                }
                session.arm_interrupt_watchdog(turn_id);
                Ok(())
            }
        }
    }

    fn approve(&mut self, request_id: &str, decision: &str) -> Result<(), String> {
        let session = self.session.as_ref().ok_or("This chat is not waiting for an answer.")?;
        let lines = session.proto.lock().unwrap_or_else(|e| e.into_inner()).answer(request_id, decision)?;
        session.write_all(lines)
    }

    fn stop_confirmed(&mut self) -> Result<(), String> {
        if let Some(session) = self.session.as_ref() {
            session.proto.try_lock().map_err(|_| "The chat output is busy; retry deletion")?.finish_turn(TurnStatus::Interrupted, None);
            session.process.kill_confirmed()?;
        }
        self.session.take();
        Ok(())
    }

    fn stop(&mut self) {
        self.end_session();
    }
}


struct Session {
    process: Arc<ChatProcess>,
    proto: Mutex<Protocol>,
}

struct EarlyLines {
    session: Option<Weak<Session>>,
    held: Vec<Line>,
}

fn spawn_session(install: &Install, ctx: &TurnContext) -> Result<Arc<Session>, String> {
    let args: Vec<String> = ["app-server", "--listen", "stdio://"].iter().map(|s| s.to_string()).collect();
    let mut env: Vec<(String, String)> = vec![("NO_COLOR".into(), "1".into())];
    if let Some(root) = &install.package_root {
        env.push(("CODEX_MANAGED_BY_NPM".into(), "1".into()));
        env.push(("CODEX_MANAGED_PACKAGE_ROOT".into(), root.to_string_lossy().into_owned()));
    }
    let profile = crate::provider_resources::adapter_context("codex", &install.exe, &args, ctx.cwd, "chat");
    let early = Arc::new(Mutex::new(EarlyLines { session: None, held: Vec::new() }));
    let reader_early = Arc::clone(&early);
    let process = chat_process::spawn(
        &Spawn {
            exe: &install.exe,
            args: &args,
            cwd: ctx.cwd,
            env: &env,
            provider: "codex",
            thread_id: ctx.thread_id,
            profile: Some(profile),
        },
        move |line| {
            let session = {
                let mut early = reader_early.lock().unwrap_or_else(|e| e.into_inner());
                match early.session.as_ref().and_then(Weak::upgrade) {
                    Some(s) => s,
                    None => {
                        early.held.push(line);
                        return;
                    }
                }
            };
            session.on_line(line);
        },
    )?;
    let session = Arc::new(Session {
        process: Arc::new(process),
        proto: Mutex::new(Protocol::new(crate::core::new_uuid()[..8].to_string())),
    });
    let held = {
        let mut early = early.lock().unwrap_or_else(|e| e.into_inner());
        early.session = Some(Arc::downgrade(&session));
        std::mem::take(&mut early.held)
    };
    for line in held {
        session.on_line(line);
    }
    Ok(session)
}

impl Session {
    fn on_line(&self, line: Line) {
        let (out, kill) = {
            let mut p = self.proto.lock().unwrap_or_else(|e| e.into_inner());
            let out = match line {
                Line::Text(text) => p.handle_line(&text),
                Line::Dropped(message) => {
                    p.oversize(&message);
                    Vec::new()
                }
                Line::Closed => {
                    p.process_closed(self.process.try_wait(), &self.process.stderr_tail());
                    Vec::new()
                }
            };
            (out, p.take_kill())
        };
        if let Err(error) = self.write_all(out) {
            crate::logline(&format!("[chat codex] answer not written: {error}"));
        }
        if kill {
            let process = Arc::clone(&self.process);
            let spawned = std::thread::Builder::new().name("codex-end".into()).spawn(move || process.kill());
            if spawned.is_err() {
                crate::logline("[chat codex] could not end a broken process");
            }
        }
    }

    fn write_all(&self, lines: Vec<Value>) -> Result<(), String> {
        for line in lines {
            let text = serde_json::to_string(&line).map_err(|e| e.to_string())?;
            self.process.write_line(&text)?;
        }
        Ok(())
    }

    fn arm_handshake_watchdog(self: &Arc<Self>, turn_id: String) {
        let weak = Arc::downgrade(self);
        let spawned = std::thread::Builder::new().name("codex-handshake".into()).spawn(move || {
            std::thread::sleep(HANDSHAKE_TIMEOUT);
            let Some(session) = weak.upgrade() else { return };
            let expired = session
                .proto
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .expire_unacknowledged(&turn_id);
            if expired {
                session.process.kill();
            }
        });
        if spawned.is_err() {
            crate::logline("[chat codex] no handshake watchdog; a silent CLI would hold the turn");
        }
    }

    fn arm_interrupt_watchdog(self: &Arc<Self>, turn_id: String) {
        let weak = Arc::downgrade(self);
        let watched = turn_id.clone();
        let spawned = std::thread::Builder::new().name("codex-interrupt".into()).spawn(move || {
            std::thread::sleep(INTERRUPT_GRACE);
            let Some(session) = weak.upgrade() else { return };
            let expired = session
                .proto
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .expire_interrupting(&watched);
            if expired {
                session.process.kill();
            }
        });
        if spawned.is_err() {
            crate::logline("[chat codex] no interrupt watchdog; ending the process now");
            let expired = self.proto.lock().unwrap_or_else(|e| e.into_inner()).expire_interrupting(&turn_id);
            if expired {
                self.process.kill();
            }
        }
    }
}


#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Fresh,
    Initializing,
    ThreadStarting,
    Ready,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Awaiting {
    Initialize,
    ThreadStart,
    ThreadResume,
    TurnStart,
    TurnInterrupt,
    ModelList,
}

#[derive(Clone, Debug)]
pub(crate) struct TurnRequest {
    pub turn_id: String,
    pub text: String,
    pub recovery_text: Option<String>,
    pub images: Vec<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub mode: ChatPermissionMode,
    pub cwd: String,
    pub native_id: Option<String>,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
struct Totals {
    input: i64,
    output: i64,
}

struct ActiveTurn {
    id: String,
    codex_id: Option<String>,
    acknowledged: bool,
    interrupting: bool,
    base: Totals,
}

struct ItemMeta {
    kind: ChatItemKind,
    title: Option<String>,
    detail: Option<String>,
    text_head: String,
    bytes: usize,
    truncated: bool,
}

enum ApprovalRpc {
    Command { amendment: Option<Vec<String>> },
    FileChange,
    Permissions { requested: Value },
    Question { question_ids: Vec<String>, labels: Vec<String> },
    LegacyReview,
}

struct PendingApproval {
    rpc_id: Value,
    rpc: ApprovalRpc,
    card: ChatItem,
}

pub(crate) enum Interrupt {
    NoTurn,
    KillNow,
    Sent { turn_id: String, lines: Vec<Value> },
}

pub(crate) struct Protocol {
    nonce: String,
    next_id: i64,
    pending: HashMap<i64, Awaiting>,
    phase: Phase,
    kill: bool,
    thread_id: Option<String>,
    config: Option<TurnRequest>,
    turn: Option<ActiveTurn>,
    sink: Option<Sender<Emit>>,
    approvals: HashMap<String, PendingApproval>,
    answered: HashSet<String>,
    items: HashMap<String, ItemMeta>,
    usage_total: Totals,
    models_asked: bool,
    model_pages: usize,
    model_rows: Vec<ChatModelChoice>,
    malformed: usize,
    image_budget: super::images::ImageBudget,
    // Holding the turn for late images follows T3 Code (apps/server/src/orchestration-v2/Adapters/
    // CodexAdapterV2.ts), Copyright (c) 2026 T3 Tools Inc., MIT licence. See THIRD-PARTY-NOTICES.md.
    images_running: HashSet<String>,
    held_end: Option<(TurnStatus, Option<String>)>,
    notices_seen: HashSet<String>,
}

fn policy(mode: ChatPermissionMode) -> (&'static str, &'static str, &'static str) {
    match mode {
        ChatPermissionMode::Ask => ("on-request", "workspace-write", "workspaceWrite"),
        ChatPermissionMode::AcceptEdits => ("never", "workspace-write", "workspaceWrite"),
        ChatPermissionMode::FullAccess => ("never", "danger-full-access", "dangerFullAccess"),
        ChatPermissionMode::ReadOnly => ("never", "read-only", "readOnly"),
    }
}

fn head(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &s[..end])
}

fn tail(s: &str, max: usize) -> (String, bool) {
    if s.len() <= max {
        return (s.to_string(), false);
    }
    let mut start = s.len() - max;
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    (s[start..].to_string(), true)
}

fn compact(v: &Value, max: usize) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => head(s, max),
        other => head(&serde_json::to_string(other).unwrap_or_default(), max),
    }
}

fn status_of(s: &str) -> Option<ChatItemStatus> {
    match s {
        "inProgress" => Some(ChatItemStatus::InProgress),
        "completed" => Some(ChatItemStatus::Completed),
        "failed" | "declined" | "interrupted" => Some(ChatItemStatus::Failed),
        _ => None,
    }
}

fn rpc_id_key(id: &Value) -> String {
    match id {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn safe_id(s: &str) -> String {
    s.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':') { c } else { '-' }).collect()
}

fn option(id: &str, label: &str) -> ChatApprovalOption {
    ChatApprovalOption { id: id.into(), label: label.into(), detail: None, destructive: None }
}

fn destructive(id: &str, label: &str) -> ChatApprovalOption {
    ChatApprovalOption { id: id.into(), label: label.into(), detail: None, destructive: Some(true) }
}

fn texts_of(blocks: &Value) -> String {
    blocks
        .as_array()
        .map(|b| b.iter().filter_map(|x| x["text"].as_str()).collect::<Vec<_>>().join("\n"))
        .unwrap_or_default()
}

fn describe_permissions(p: &Value) -> String {
    let mut lines = Vec::new();
    let fs = &p["fileSystem"];
    if let Some(entries) = fs["entries"].as_array() {
        for e in entries {
            let access = e["access"].as_str().unwrap_or("?");
            let path = &e["path"];
            let target = match path["type"].as_str() {
                Some("path") => path["path"].as_str().unwrap_or("").to_string(),
                Some("glob_pattern") => path["pattern"].as_str().unwrap_or("").to_string(),
                Some("special") => path["value"]["kind"].as_str().unwrap_or("").to_string(),
                _ => compact(path, 120),
            };
            lines.push(format!("{access} {target}"));
        }
    }
    for key in ["read", "write"] {
        if let Some(list) = fs[key].as_array() {
            for p in list.iter().filter_map(Value::as_str) {
                lines.push(format!("{key} {p}"));
            }
        }
    }
    if p["network"]["enabled"].as_bool().unwrap_or(false) {
        lines.push("network access".into());
    }
    if lines.is_empty() {
        compact(p, 400)
    } else {
        lines.join("\n")
    }
}

impl Protocol {
    pub(crate) fn new(nonce: String) -> Self {
        Self {
            nonce,
            next_id: 1,
            pending: HashMap::new(),
            phase: Phase::Fresh,
            kill: false,
            thread_id: None,
            config: None,
            turn: None,
            sink: None,
            approvals: HashMap::new(),
            answered: HashSet::new(),
            items: HashMap::new(),
            usage_total: Totals::default(),
            models_asked: false,
            notices_seen: HashSet::new(),
            model_pages: 0,
            model_rows: Vec::new(),
            malformed: 0,
            image_budget: super::images::ImageBudget::default(),
            images_running: HashSet::new(),
            held_end: None,
        }
    }

    pub(crate) fn ready(&self) -> bool {
        self.phase == Phase::Ready
    }

    fn take_kill(&mut self) -> bool {
        std::mem::take(&mut self.kill)
    }

    fn emit(&self, mut e: Emit) {
        if let Some(sink) = &self.sink {
            let notice = if let Emit::Item(item) = &mut e {
                self.image_budget.retain(&mut item.received_images)
            } else { false };
            let _ = sink.send(e);
            if notice {
                let turn = self.turn.as_ref().map(|t| t.id.as_str()).unwrap_or("unknown");
                let _ = sink.send(Emit::Item(ChatItem::new(format!("image-limit-{turn}"),
                    ChatItemKind::Note, super::images::BUDGET_NOTE)));
            }
        }
    }

    fn request(&mut self, method: &str, params: Value, awaiting: Awaiting) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        self.pending.insert(id, awaiting);
        json!({ "id": id, "method": method, "params": params })
    }


    pub(crate) fn begin_turn(&mut self, request: TurnRequest, sink: Sender<Emit>) -> Vec<Value> {
        self.sink = Some(sink);
        self.image_budget.reset();
        self.items.clear();
        self.turn = Some(ActiveTurn {
            id: request.turn_id.clone(),
            codex_id: None,
            acknowledged: false,
            interrupting: false,
            base: self.usage_total,
        });
        self.config = Some(request);
        match self.phase {
            Phase::Fresh => {
                self.phase = Phase::Initializing;
                let params = json!({
                    "clientInfo": { "name": CLIENT_NAME, "title": CLIENT_NAME, "version": env!("CARGO_PKG_VERSION") },
                    "capabilities": { "experimentalApi": true }
                });
                vec![self.request("initialize", params, Awaiting::Initialize)]
            }
            Phase::Ready => vec![self.turn_start()],
            Phase::Initializing | Phase::ThreadStarting => Vec::new(),
        }
    }

    pub(crate) fn abandon_turn(&mut self) {
        self.turn = None;
        self.sink = None;
    }

    fn thread_open(&mut self) -> Value {
        let cfg = self.config.clone();
        let mode = cfg.as_ref().map(|c| c.mode).unwrap_or(ChatPermissionMode::Ask);
        let (approval, sandbox, _) = policy(mode);
        let mut params = json!({ "approvalPolicy": approval, "sandbox": sandbox });
        if let Some(c) = &cfg {
            params["cwd"] = json!(c.cwd);
            if let Some(m) = &c.model {
                params["model"] = json!(m);
            }
        }
        if mode == ChatPermissionMode::Ask {
            params["approvalsReviewer"] = json!("user");
        }
        match cfg.and_then(|c| c.native_id) {
            Some(thread) => {
                params["threadId"] = json!(thread);
                params["excludeTurns"] = json!(true);
                self.request("thread/resume", params, Awaiting::ThreadResume)
            }
            None => self.request("thread/start", params, Awaiting::ThreadStart),
        }
    }

    fn turn_start(&mut self) -> Value {
        let cfg = self.config.clone().expect("a turn has its request");
        let (approval, _, sandbox_type) = policy(cfg.mode);
        let mut params = json!({
            "threadId": self.thread_id,
            "input": [{ "type": "text", "text": cfg.text }],
            "cwd": cfg.cwd,
            "approvalPolicy": approval,
            "sandboxPolicy": { "type": sandbox_type },
        });
        for path in &cfg.images {
            params["input"].as_array_mut().unwrap().push(json!({"type":"localImage","path":path}));
        }
        if cfg.mode == ChatPermissionMode::Ask {
            params["approvalsReviewer"] = json!("user");
        }
        if let Some(m) = &cfg.model {
            params["model"] = json!(m);
        }
        if let Some(e) = &cfg.effort {
            params["effort"] = json!(e);
        }
        self.request("turn/start", params, Awaiting::TurnStart)
    }

    fn finish_turn(&mut self, status: TurnStatus, error: Option<String>) {
        if self.turn.take().is_none() {
            return;
        }
        self.approvals.clear();
        self.answered.clear();
        self.images_running.clear();
        self.held_end = None;
        self.emit(Emit::TurnDone { status, error });
        self.sink = None;
    }

    pub(crate) fn interrupt(&mut self) -> Interrupt {
        let Some(turn) = &mut self.turn else { return Interrupt::NoTurn };
        let (Some(thread), Some(codex_turn)) = (self.thread_id.clone(), turn.codex_id.clone()) else {
            return Interrupt::KillNow;
        };
        turn.interrupting = true;
        let turn_id = turn.id.clone();
        let line = self.request(
            "turn/interrupt",
            json!({ "threadId": thread, "turnId": codex_turn }),
            Awaiting::TurnInterrupt,
        );
        Interrupt::Sent { turn_id, lines: vec![line] }
    }

    pub(crate) fn expire_unacknowledged(&mut self, turn_id: &str) -> bool {
        let stuck = self.turn.as_ref().is_some_and(|t| t.id == turn_id && !t.acknowledged);
        if stuck {
            self.finish_turn(TurnStatus::Failed, Some("Codex did not start the turn within 3 minutes.".into()));
        }
        stuck
    }

    pub(crate) fn expire_interrupting(&mut self, turn_id: &str) -> bool {
        let stuck = self.turn.as_ref().is_some_and(|t| t.id == turn_id && t.interrupting);
        if stuck {
            self.finish_turn(TurnStatus::Interrupted, None);
        }
        stuck
    }

    pub(crate) fn process_closed(&mut self, exit: Option<Option<i32>>, stderr: &str) {
        self.phase = Phase::Fresh;
        self.pending.clear();
        if let Some((status, error)) = self.held_end.take() {
            self.finish_turn(status, error);
            return;
        }
        let Some(turn) = &self.turn else { return };
        if turn.interrupting {
            self.finish_turn(TurnStatus::Interrupted, None);
            return;
        }
        let code = match exit {
            Some(Some(c)) => format!(" (exit code {c})"),
            _ => String::new(),
        };
        let (last, _) = tail(stderr, 400);
        let last = last.trim().to_string();
        let message = if last.is_empty() {
            format!("Codex exited before finishing the turn{code}.")
        } else {
            format!("Codex exited before finishing the turn{code}: {last}")
        };
        self.finish_turn(TurnStatus::Failed, Some(message));
    }

    pub(crate) fn oversize(&mut self, message: &str) {
        self.note(message);
    }


    pub(crate) fn handle_line(&mut self, line: &str) -> Vec<Value> {
        self.image_budget.next_frame();
        let line = line.trim();
        if line.is_empty() {
            return Vec::new();
        }
        let msg: Value = match serde_json::from_str::<Value>(line) {
            Ok(v) if v.is_object() => v,
            _ => {
                self.malformed(line);
                return Vec::new();
            }
        };
        let method = msg.get("method").and_then(Value::as_str).map(String::from);
        let has_id = msg.get("id").is_some_and(|i| !i.is_null());
        match (method, has_id) {
            (Some(m), true) => self.server_request(&m, msg["id"].clone(), &msg["params"]),
            (Some(m), false) => {
                self.notification(&m, &msg["params"]);
                Vec::new()
            }
            (None, true) => self.response(&msg),
            (None, false) => {
                self.malformed(line);
                Vec::new()
            }
        }
    }

    fn malformed(&mut self, line: &str) {
        self.malformed += 1;
        if self.malformed <= LOGGED_MALFORMED {
            crate::logline(&format!("[chat codex] unreadable line: {}", head(line, 200)));
        }
    }


    fn response(&mut self, msg: &Value) -> Vec<Value> {
        let Some(id) = msg["id"].as_i64() else { return Vec::new() };
        let Some(awaiting) = self.pending.remove(&id) else { return Vec::new() };
        if let Some(error) = msg.get("error") {
            return self.request_failed(awaiting, error);
        }
        let result = &msg["result"];
        match awaiting {
            Awaiting::Initialize => {
                self.phase = Phase::ThreadStarting;
                let open = self.thread_open();
                vec![json!({ "method": "initialized" }), open]
            }
            Awaiting::ThreadStart | Awaiting::ThreadResume => {
                let Some(thread) = result["thread"]["id"].as_str().filter(|s| !s.is_empty()) else {
                    self.kill = true;
                    self.finish_turn(TurnStatus::Failed, Some("Codex opened a thread without an id.".into()));
                    return Vec::new();
                };
                let thread = thread.to_string();
                self.thread_id = Some(thread.clone());
                if let Some(cfg) = &mut self.config {
                    cfg.native_id = Some(thread.clone());
                }
                self.phase = Phase::Ready;
                self.emit(Emit::NativeId(thread));
                let mut out = Vec::new();
                if !self.models_asked {
                    self.models_asked = true;
                    out.push(self.request("model/list", json!({}), Awaiting::ModelList));
                }
                if self.turn.is_some() {
                    out.push(self.turn_start());
                }
                out
            }
            Awaiting::TurnStart => {
                if let Some(turn) = &mut self.turn {
                    turn.acknowledged = true;
                    if let Some(id) = result["turn"]["id"].as_str() {
                        turn.codex_id = Some(id.to_string());
                    }
                }
                Vec::new()
            }
            Awaiting::TurnInterrupt => Vec::new(),
            Awaiting::ModelList => self.models(result),
        }
    }

    fn request_failed(&mut self, awaiting: Awaiting, error: &Value) -> Vec<Value> {
        let message = error["message"].as_str().unwrap_or("unknown error").to_string();
        match awaiting {
            Awaiting::ThreadResume => {
                let recovered = self.config.as_ref().is_some_and(|cfg| cfg.recovery_text.is_some());
                self.note(&format!("Codex could not resume the previous conversation ({message}); starting a new one{}.",
                    if recovered { " with saved conversation excerpts" } else { "" }));
                if let Some(cfg) = &mut self.config {
                    cfg.native_id = None;
                    if let Some(recovery) = cfg.recovery_text.take() { cfg.text = recovery; }
                }
                self.thread_id = None;
                vec![self.thread_open()]
            }
            Awaiting::Initialize | Awaiting::ThreadStart => {
                self.kill = true;
                self.finish_turn(TurnStatus::Failed, Some(format!("Codex refused to start: {message}")));
                Vec::new()
            }
            Awaiting::TurnStart => {
                self.finish_turn(TurnStatus::Failed, Some(format!("Codex refused the turn: {message}")));
                Vec::new()
            }
            Awaiting::TurnInterrupt | Awaiting::ModelList => Vec::new(),
        }
    }

    fn models(&mut self, result: &Value) -> Vec<Value> {
        self.model_rows.extend(models_from_list(&result["data"]));
        match result["nextCursor"].as_str().filter(|c| !c.is_empty()) {
            Some(cursor) if self.model_pages + 1 < MODEL_PAGES => {
                self.model_pages += 1;
                vec![self.request("model/list", json!({ "cursor": cursor }), Awaiting::ModelList)]
            }
            _ => {
                publish_models(std::mem::take(&mut self.model_rows));
                Vec::new()
            }
        }
    }


    fn notification(&mut self, method: &str, params: &Value) {
        match method {
            "thread/started" => {
                if self.thread_id.is_none() {
                    if let Some(id) = params["thread"]["id"].as_str() {
                        self.thread_id = Some(id.to_string());
                    }
                }
            }
            "turn/started" => {
                if let (Some(turn), Some(id)) = (&mut self.turn, params["turn"]["id"].as_str()) {
                    turn.codex_id = Some(id.to_string());
                }
            }
            "turn/completed" => {
                let turn = &params["turn"];
                let error = turn["error"]["message"].as_str().map(String::from);
                match turn["status"].as_str() {
                    Some("completed") if !self.images_running.is_empty() => {
                        self.held_end = Some((TurnStatus::Completed, None));
                    }
                    Some("completed") => self.finish_turn(TurnStatus::Completed, None),
                    Some("interrupted") => self.finish_turn(TurnStatus::Interrupted, None),
                    Some("failed") => {
                        let message = error.unwrap_or_else(|| "Codex turn failed.".into());
                        self.finish_turn(TurnStatus::Failed, Some(message));
                    }
                    _ => {}
                }
            }
            "item/started" => self.item_event(&params["item"], false),
            "item/completed" => self.item_event(&params["item"], true),
            "item/agentMessage/delta" => self.delta(params, ChatItemKind::Assistant),
            "item/reasoning/textDelta" | "item/reasoning/summaryTextDelta" => self.delta(params, ChatItemKind::Reasoning),
            "item/reasoning/summaryPartAdded" => {
                if params["summaryIndex"].as_i64().unwrap_or(0) > 0 {
                    if let Some(id) = params["itemId"].as_str() {
                        self.push_delta(id, "\n\n", ChatItemKind::Reasoning, TEXT_BYTES);
                    }
                }
            }
            "item/plan/delta" => self.delta(params, ChatItemKind::Note),
            "item/commandExecution/outputDelta" => self.tool_delta(params, ChatItemKind::Command),
            "item/fileChange/outputDelta" => self.tool_delta(params, ChatItemKind::Tool),
            "item/mcpToolCall/progress" => self.progress(params),
            "thread/tokenUsage/updated" => self.usage(params),
            "error" => self.error_item(params),
            "warning" | "guardianWarning" | "windows/worldWritableWarning" => {
                let text = params["message"].as_str().map(String::from).unwrap_or_else(|| compact(params, 500));
                self.notice_once(text);
            }
            "configWarning" | "deprecationNotice" => {
                let summary = params["summary"].as_str().unwrap_or("");
                let details = params["details"].as_str().unwrap_or("");
                let text = if details.is_empty() { summary.to_string() } else { format!("{summary}: {details}") };
                self.notice_once(text);
            }
            "model/rerouted" => {
                let text = format!(
                    "Model rerouted from {} to {} ({})",
                    params["fromModel"].as_str().unwrap_or("?"),
                    params["toModel"].as_str().unwrap_or("?"),
                    params["reason"].as_str().unwrap_or("no reason given")
                );
                self.note(&text);
            }
            "thread/compacted" => self.note("Context compacted"),
            "serverRequest/resolved" => self.resolved(&params["requestId"]),
            _ => {}
        }
    }

    fn notice_once(&mut self, text: String) {
        if self.turn.is_some() && self.notices_seen.insert(text.clone()) {
            self.note(&text);
        }
    }

    fn note(&mut self, text: &str) {
        if self.turn.is_none() || text.trim().is_empty() {
            return;
        }
        self.emit(Emit::Item(ChatItem::new(crate::core::new_uuid(), ChatItemKind::Note, head(text, 4096))));
    }

    fn error_item(&mut self, params: &Value) {
        let error = &params["error"];
        let mut text = error["message"].as_str().unwrap_or("Codex reported an error.").to_string();
        if let Some(details) = error["additionalDetails"].as_str().filter(|d| !d.trim().is_empty()) {
            text.push('\n');
            text.push_str(details);
        }
        let mut item = ChatItem::new(crate::core::new_uuid(), ChatItemKind::Error, head(&text, 8192));
        item.status = Some(ChatItemStatus::Failed);
        if params["willRetry"].as_bool().unwrap_or(false) {
            item.detail = Some("Codex is retrying".into());
        }
        self.emit(Emit::Item(item));
    }

    fn usage(&mut self, params: &Value) {
        let Some(thread) = self.thread_id.as_deref() else { return };
        if params["threadId"].as_str() != Some(thread) {
            return;
        }
        let total = &params["tokenUsage"]["total"];
        let (Some(input), Some(output)) = (total["inputTokens"].as_i64(), total["outputTokens"].as_i64()) else {
            return;
        };
        if input < 0 || output < 0 {
            return;
        }
        let now = Totals { input, output };
        self.usage_total = now;
        let base = match &mut self.turn {
            Some(turn) if !turn.acknowledged => {
                turn.base = now;
                return;
            }
            Some(turn) => turn.base,
            None => return,
        };
        self.emit(Emit::Usage(ChatUsage {
            input_tokens: (now.input - base.input).max(0),
            output_tokens: (now.output - base.output).max(0),
            cost_usd: None,
        }));
    }

    fn delta(&mut self, params: &Value, kind: ChatItemKind) {
        let (Some(id), Some(text)) = (params["itemId"].as_str(), params["delta"].as_str()) else { return };
        self.push_delta(id, text, kind, TEXT_BYTES);
    }

    fn tool_delta(&mut self, params: &Value, kind: ChatItemKind) {
        let (Some(id), Some(text)) = (params["itemId"].as_str(), params["delta"].as_str()) else { return };
        let first = self
            .items
            .get(id)
            .is_some_and(|m| m.bytes == 0 && m.kind == ChatItemKind::Tool && !m.text_head.is_empty());
        if first {
            self.push_delta(id, "\n\n", kind, TOOL_TEXT_BYTES);
        }
        self.push_delta(id, text, kind, TOOL_TEXT_BYTES);
    }

    fn push_delta(&mut self, id: &str, text: &str, kind: ChatItemKind, bound: usize) {
        if text.is_empty() || self.turn.is_none() {
            return;
        }
        if !self.items.contains_key(id) {
            let mut item = ChatItem::new(id, kind, "");
            item.streaming = true;
            if kind == ChatItemKind::Command || kind == ChatItemKind::Tool {
                item.status = Some(ChatItemStatus::InProgress);
            }
            self.items.insert(
                id.to_string(),
                ItemMeta { kind, title: None, detail: None, text_head: String::new(), bytes: 0, truncated: false },
            );
            self.emit(Emit::Item(item));
        }
        let meta = self.items.get_mut(id).expect("inserted above");
        if meta.truncated {
            return;
        }
        if meta.bytes + text.len() > bound {
            meta.truncated = true;
            return;
        }
        meta.bytes += text.len();
        self.emit(Emit::Delta { item_id: id.to_string(), text: text.to_string() });
    }

    fn progress(&mut self, params: &Value) {
        let (Some(id), Some(message)) = (params["itemId"].as_str(), params["message"].as_str()) else { return };
        let Some(meta) = self.items.get_mut(id) else { return };
        if meta.kind != ChatItemKind::Tool {
            return;
        }
        meta.detail = Some(head(message, 200));
        let mut item = ChatItem::new(id, ChatItemKind::Tool, meta.text_head.clone());
        item.title = meta.title.clone();
        item.detail = meta.detail.clone();
        item.status = Some(ChatItemStatus::InProgress);
        self.emit(Emit::Item(item));
    }

    fn item_event(&mut self, item: &Value, completed: bool) {
        if self.turn.is_none() {
            return;
        }
        let Some(id) = item["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 200) else { return };
        if item["type"] == "imageGeneration" {
            if completed { self.images_running.remove(id); }
            else if !self.turn.as_ref().is_some_and(|t| t.interrupting) { self.images_running.insert(id.to_string()); }
        }
        let Some(mut chat) = map_item(id, item, completed) else { return };
        let truncated_stream = self.items.get(id).is_some_and(|m| m.truncated);
        if completed && truncated_stream && chat.detail.is_none() {
            chat.detail = Some("… truncated".into());
        }
        self.items.insert(
            id.to_string(),
            ItemMeta {
                kind: chat.kind,
                title: chat.title.clone(),
                detail: chat.detail.clone(),
                text_head: head(&chat.text, 4096),
                bytes: if completed { chat.text.len() } else { 0 },
                truncated: completed && truncated_stream,
            },
        );
        self.emit(Emit::Item(chat));
        if completed && self.images_running.is_empty() {
            if let Some((status, error)) = self.held_end.take() {
                self.finish_turn(status, error);
            }
        }
    }


    fn server_request(&mut self, method: &str, id: Value, params: &Value) -> Vec<Value> {
        if self.turn.is_none() {
            let refusal = match method {
                "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => json!({ "decision": "decline" }),
                "item/permissions/requestApproval" => json!({ "permissions": {} }),
                "item/tool/requestUserInput" => json!({ "answers": {} }),
                "execCommandApproval" | "applyPatchApproval" => {
                    json!({ "decision": { "denied": { "rejection": "Declined in SpaleChat" } } })
                }
                "mcpServer/elicitation/request" => json!({ "action": "decline" }),
                _ => return vec![method_error(id, method)],
            };
            return vec![json!({ "id": id, "result": refusal })];
        }
        match method {
            "item/commandExecution/requestApproval" => self.command_card(id, params),
            "item/fileChange/requestApproval" => self.file_change_card(id, params),
            "item/permissions/requestApproval" => self.permissions_card(id, params),
            "item/tool/requestUserInput" => self.question_card(id, params),
            "execCommandApproval" | "applyPatchApproval" => self.legacy_card(id, method, params),
            "mcpServer/elicitation/request" => {
                let server = params["serverName"].as_str().unwrap_or("an MCP server");
                self.note(&format!("{server} asked for input SpaleChat cannot show; declined."));
                vec![json!({ "id": id, "result": { "action": "decline" } })]
            }
            _ => vec![method_error(id, method)],
        }
    }

    fn command_card(&mut self, id: Value, params: &Value) -> Vec<Value> {
        let command = params["command"].as_str().unwrap_or("");
        let network = params["networkApprovalContext"]["host"].as_str();
        let summary = if params["kind"].as_str() == Some("writeStdin") {
            "Send input to a running command".to_string()
        } else if let Some(host) = network {
            format!("Allow network access to {host}")
        } else {
            format!("Run `{}`", head(command, SUMMARY_CHARS))
        };
        let mut detail = Vec::new();
        if !command.is_empty() {
            detail.push(command.to_string());
        }
        if let Some(cwd) = params["cwd"].as_str().filter(|c| !c.is_empty()) {
            detail.push(format!("in {cwd}"));
        }
        if let Some(reason) = params["reason"].as_str().filter(|r| !r.is_empty()) {
            detail.push(reason.to_string());
        }
        let amendment: Option<Vec<String>> = params["proposedExecpolicyAmendment"]
            .as_array()
            .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect::<Vec<_>>())
            .filter(|a| !a.is_empty());
        let mut options = vec![option("accept", "Allow once"), option("acceptForSession", "Allow for this session")];
        if amendment.is_some() {
            options.push(option("acceptAlways", "Always allow similar commands"));
        }
        options.push(option("decline", "Deny"));
        options.push(destructive("cancel", "Deny and stop"));
        self.card(id, ChatApprovalKind::Command, summary, detail.join("\n"), options, ApprovalRpc::Command { amendment })
    }

    fn file_change_card(&mut self, id: Value, params: &Value) -> Vec<Value> {
        let known = params["itemId"].as_str().and_then(|i| self.items.get(i));
        let files = known.and_then(|m| m.detail.clone()).unwrap_or_else(|| "files".into());
        let mut detail = Vec::new();
        if let Some(list) = known.map(|m| m.text_head.clone()).filter(|t| !t.is_empty()) {
            detail.push(list);
        }
        if let Some(reason) = params["reason"].as_str().filter(|r| !r.is_empty()) {
            detail.push(reason.to_string());
        }
        if let Some(root) = params["grantRoot"].as_str().filter(|r| !r.is_empty()) {
            detail.push(format!("Asks to write under {root} for the rest of the session"));
        }
        let options = vec![
            option("accept", "Allow once"),
            option("acceptForSession", "Allow for this session"),
            option("decline", "Deny"),
            destructive("cancel", "Deny and stop"),
        ];
        self.card(id, ChatApprovalKind::FileChange, format!("Edit {files}"), detail.join("\n"), options, ApprovalRpc::FileChange)
    }

    fn permissions_card(&mut self, id: Value, params: &Value) -> Vec<Value> {
        let requested = params["permissions"].clone();
        let mut detail = describe_permissions(&requested);
        if let Some(reason) = params["reason"].as_str().filter(|r| !r.is_empty()) {
            detail.push('\n');
            detail.push_str(reason);
        }
        let options = vec![
            option("allow", "Allow for this turn"),
            option("allowSession", "Allow for this session"),
            option("deny", "Deny"),
        ];
        self.card(
            id,
            ChatApprovalKind::Permission,
            "Grant additional permissions".into(),
            detail,
            options,
            ApprovalRpc::Permissions { requested },
        )
    }

    fn question_card(&mut self, id: Value, params: &Value) -> Vec<Value> {
        let questions = params["questions"].as_array().cloned().unwrap_or_default();
        let first = questions.first().cloned().unwrap_or(Value::Null);
        let ask = |q: &Value| -> String {
            let question = q["question"].as_str().unwrap_or("");
            let header = q["header"].as_str().unwrap_or("");
            if question.is_empty() {
                header.to_string()
            } else if header.is_empty() {
                question.to_string()
            } else {
                format!("{header}: {question}")
            }
        };
        let summary = head(&ask(&first), SUMMARY_CHARS);
        let summary = if summary.is_empty() { "Codex has a question".to_string() } else { summary };
        let detail = questions.iter().map(ask).collect::<Vec<_>>().join("\n");
        let labels: Vec<String> = first["options"]
            .as_array()
            .map(|o| o.iter().filter_map(|x| x["label"].as_str()).map(String::from).collect())
            .unwrap_or_default();
        let mut options: Vec<ChatApprovalOption> = labels
            .iter()
            .enumerate()
            .map(|(i, label)| ChatApprovalOption {
                id: format!("opt{}", i + 1),
                label: head(label, 80),
                detail: first["options"][i]["description"].as_str().filter(|d| !d.is_empty()).map(|d| head(d, 200)),
                destructive: None,
            })
            .collect();
        options.push(option("skip", "Continue without answering"));
        let question_ids = questions.iter().filter_map(|q| q["id"].as_str().map(String::from)).collect();
        self.card(id, ChatApprovalKind::Question, summary, detail, options, ApprovalRpc::Question { question_ids, labels })
    }

    fn legacy_card(&mut self, id: Value, method: &str, params: &Value) -> Vec<Value> {
        let (kind, summary, mut detail) = if method == "execCommandApproval" {
            let command = params["command"]
                .as_array()
                .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
                .unwrap_or_default();
            let mut detail = vec![command.clone()];
            if let Some(cwd) = params["cwd"].as_str().filter(|c| !c.is_empty()) {
                detail.push(format!("in {cwd}"));
            }
            (ChatApprovalKind::Command, format!("Run `{}`", head(&command, SUMMARY_CHARS)), detail)
        } else {
            let files: Vec<String> = params["fileChanges"].as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default();
            let summary = match files.len() {
                1 => format!("Edit {}", files[0]),
                n => format!("Edit {n} files"),
            };
            (ChatApprovalKind::FileChange, summary, files)
        };
        if let Some(reason) = params["reason"].as_str().filter(|r| !r.is_empty()) {
            detail.push(reason.to_string());
        }
        let options = vec![
            option("accept", "Allow once"),
            option("acceptForSession", "Allow for this session"),
            option("decline", "Deny"),
            destructive("cancel", "Deny and stop"),
        ];
        self.card(id, kind, summary, detail.join("\n"), options, ApprovalRpc::LegacyReview)
    }

    fn card(
        &mut self,
        rpc_id: Value,
        kind: ChatApprovalKind,
        summary: String,
        detail: String,
        options: Vec<ChatApprovalOption>,
        rpc: ApprovalRpc,
    ) -> Vec<Value> {
        let request_id = safe_id(&format!("{}-{}", self.nonce, rpc_id_key(&rpc_id)));
        let mut item = ChatItem::new(format!("approval-{request_id}"), ChatItemKind::Approval, "");
        item.approval = Some(ChatApproval {
            request_id: request_id.clone(),
            kind,
            summary: head(&summary, SUMMARY_CHARS * 2),
            detail: Some(head(&detail, DETAIL_BYTES)).filter(|d| !d.is_empty()),
            options,
            decision: None,
        });
        self.approvals.insert(request_id, PendingApproval { rpc_id, rpc, card: item.clone() });
        self.emit(Emit::Approval(item));
        Vec::new()
    }

    pub(crate) fn answer(&mut self, request_id: &str, decision: &str) -> Result<Vec<Value>, String> {
        let pending = self.approvals.get(request_id).ok_or("That request is no longer waiting for an answer.")?;
        let result = match &pending.rpc {
            ApprovalRpc::Command { amendment } => match decision {
                "accept" | "acceptForSession" | "decline" | "cancel" => json!({ "decision": decision }),
                "acceptAlways" => match amendment {
                    Some(rules) => json!({ "decision": { "acceptWithExecpolicyAmendment": { "execpolicy_amendment": rules } } }),
                    None => return Err("Codex proposed no rule to always allow this command.".into()),
                },
                _ => return Err(format!("Codex does not take {decision:?} for a command.")),
            },
            ApprovalRpc::FileChange => match decision {
                "accept" | "acceptForSession" | "decline" | "cancel" => json!({ "decision": decision }),
                _ => return Err(format!("Codex does not take {decision:?} for a file change.")),
            },
            ApprovalRpc::Permissions { requested } => match decision {
                "allow" => json!({ "permissions": requested, "scope": "turn" }),
                "allowSession" => json!({ "permissions": requested, "scope": "session" }),
                "deny" => json!({ "permissions": {} }),
                _ => return Err(format!("Codex does not take {decision:?} for a permission request.")),
            },
            ApprovalRpc::Question { question_ids, labels } => {
                let chosen: Vec<String> = if decision == "skip" {
                    Vec::new()
                } else {
                    let index = decision
                        .strip_prefix("opt")
                        .and_then(|n| n.parse::<usize>().ok())
                        .filter(|n| *n >= 1 && *n <= labels.len())
                        .ok_or_else(|| format!("{decision:?} is not one of the offered answers."))?;
                    vec![labels[index - 1].clone()]
                };
                let mut answers = serde_json::Map::new();
                for (i, qid) in question_ids.iter().enumerate() {
                    let list = if i == 0 { chosen.clone() } else { Vec::new() };
                    answers.insert(qid.clone(), json!({ "answers": list }));
                }
                json!({ "answers": answers })
            }
            ApprovalRpc::LegacyReview => match decision {
                "accept" => json!({ "decision": "approved" }),
                "acceptForSession" => json!({ "decision": "approved_for_session" }),
                "decline" => json!({ "decision": { "denied": { "rejection": "Declined in SpaleChat" } } }),
                "cancel" => json!({ "decision": "abort" }),
                _ => return Err(format!("Codex does not take {decision:?} for a review.")),
            },
        };
        let pending = self.approvals.remove(request_id).expect("checked above");
        self.answered.insert(rpc_id_key(&pending.rpc_id));
        Ok(vec![json!({ "id": pending.rpc_id, "result": result })])
    }

    fn resolved(&mut self, rpc_id: &Value) {
        let key = rpc_id_key(rpc_id);
        if self.answered.remove(&key) {
            return;
        }
        let found = self.approvals.iter().find(|(_, p)| rpc_id_key(&p.rpc_id) == key).map(|(k, _)| k.clone());
        let Some(request_id) = found else { return };
        let Some(pending) = self.approvals.remove(&request_id) else { return };
        let mut card = pending.card;
        if let Some(a) = &mut card.approval {
            a.decision = Some("resolved".into());
        }
        self.emit(Emit::Item(card));
    }
}

fn method_error(id: Value, method: &str) -> Value {
    json!({ "id": id, "error": { "code": -32601, "message": format!("SpaleChat does not handle {method}") } })
}

fn map_item(id: &str, item: &Value, completed: bool) -> Option<ChatItem> {
    let kind = item["type"].as_str().unwrap_or("");
    let status_str = item["status"].as_str().unwrap_or("");
    let default_status = status_of(status_str).or(Some(if completed { ChatItemStatus::Completed } else { ChatItemStatus::InProgress }));
    let mut chat = match kind {
        "userMessage" => return None,
        "agentMessage" => {
            let mut c = ChatItem::new(id, ChatItemKind::Assistant, head(item["text"].as_str().unwrap_or(""), TEXT_BYTES));
            c.streaming = !completed;
            c
        }
        "reasoning" => {
            let strings = |key: &str| -> Vec<String> {
                item[key]
                    .as_array()
                    .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
                    .unwrap_or_default()
            };
            let mut parts = strings("summary");
            parts.extend(strings("content"));
            let mut c = ChatItem::new(id, ChatItemKind::Reasoning, head(&parts.join("\n\n"), TEXT_BYTES));
            c.streaming = !completed;
            c
        }
        "plan" => {
            let mut c = ChatItem::new(id, ChatItemKind::Note, head(item["text"].as_str().unwrap_or(""), TEXT_BYTES));
            c.streaming = !completed;
            c
        }
        "commandExecution" => {
            let (text, cut) = tail(item["aggregatedOutput"].as_str().unwrap_or(""), TOOL_TEXT_BYTES);
            let mut c = ChatItem::new(id, ChatItemKind::Command, text);
            c.title = Some(head(item["command"].as_str().unwrap_or(""), 512));
            c.status = status_of(status_str).or(Some(ChatItemStatus::InProgress));
            c.exit_code = item["exitCode"].as_i64().map(|code| code as i32);
            c.streaming = !completed;
            if cut {
                c.detail = Some("… truncated".into());
            } else if status_str == "declined" {
                c.detail = Some("Declined".into());
            }
            c
        }
        "fileChange" => {
            let changes = item["changes"].as_array().cloned().unwrap_or_default();
            let mut lines: Vec<String> = changes
                .iter()
                .map(|c| {
                    let word = match c["kind"]["type"].as_str() {
                        Some("add") => "add",
                        Some("delete") => "delete",
                        _ => "update",
                    };
                    format!("{word} {}", c["path"].as_str().unwrap_or(""))
                })
                .collect();
            let files = match changes.len() {
                0 => None,
                1 => changes[0]["path"].as_str().map(String::from),
                n => Some(format!("{n} files")),
            };
            if completed {
                for c in &changes {
                    if let Some(diff) = c["diff"].as_str().filter(|d| !d.is_empty()) {
                        lines.push(format!("\n--- {}\n{}", c["path"].as_str().unwrap_or(""), diff));
                    }
                }
            }
            let text = lines.join("\n");
            let cut = text.len() > TOOL_TEXT_BYTES;
            let mut c = ChatItem::new(id, ChatItemKind::Tool, head(&text, TOOL_TEXT_BYTES));
            c.title = Some("Edit".into());
            c.detail = if cut {
                Some("… truncated".into())
            } else if status_str == "declined" {
                Some("Declined".into())
            } else {
                files
            };
            c.status = status_of(status_str).or(Some(ChatItemStatus::InProgress));
            c.streaming = !completed;
            c
        }
        "mcpToolCall" => {
            let text = match item["error"]["message"].as_str() {
                Some(message) => message.to_string(),
                None => texts_of(&item["result"]["content"]),
            };
            let mut c = ChatItem::new(id, ChatItemKind::Tool, head(&text, TOOL_TEXT_BYTES));
            c.title = Some(format!("{}/{}", item["server"].as_str().unwrap_or("mcp"), item["tool"].as_str().unwrap_or("tool")));
            if completed { c.received_images = super::images::mcp_blocks(&item["result"]["content"]); }
            c.detail = Some(compact(&item["arguments"], 200)).filter(|d| !d.is_empty());
            c.status = status_of(status_str).or(Some(ChatItemStatus::InProgress));
            c
        }
        "dynamicToolCall" => {
            let mut c = ChatItem::new(id, ChatItemKind::Tool, head(&texts_of(&item["contentItems"]), TOOL_TEXT_BYTES));
            if completed { c.received_images = super::images::dynamic_blocks(&item["contentItems"]); }
            c.title = Some(item["tool"].as_str().unwrap_or("tool").to_string());
            c.detail = Some(compact(&item["arguments"], 200)).filter(|d| !d.is_empty());
            c.status = if item["success"].as_bool() == Some(false) {
                Some(ChatItemStatus::Failed)
            } else {
                status_of(status_str).or(Some(ChatItemStatus::InProgress))
            };
            c
        }
        "webSearch" => {
            let mut c = ChatItem::new(id, ChatItemKind::Tool, "");
            c.title = Some("Web search".into());
            c.detail = Some(head(item["query"].as_str().unwrap_or(""), 200));
            c.status = default_status;
            c
        }
        "collabAgentToolCall" => {
            let mut c = ChatItem::new(id, ChatItemKind::Tool, "");
            c.title = Some(item["tool"].as_str().unwrap_or("agent").to_string());
            c.detail = item["prompt"].as_str().map(|p| head(p, 200));
            c.status = status_of(status_str).or(Some(ChatItemStatus::InProgress));
            c
        }
        "functionCallOutput" => {
            let text = match &item["output"] {
                Value::String(s) => s.clone(),
                other @ Value::Array(_) => texts_of(other),
                other => compact(other, TOOL_TEXT_BYTES),
            };
            let mut c = ChatItem::new(id, ChatItemKind::Tool, head(&text, TOOL_TEXT_BYTES));
            c.title = Some(item["name"].as_str().unwrap_or("tool").to_string());
            c.received_images = super::images::function_blocks(&item["output"]);
            c.status = Some(ChatItemStatus::Completed);
            c
        }
        "imageView" => {
            let mut c = ChatItem::new(id, ChatItemKind::Tool, "");
            c.title = Some("View image".into());
            c.detail = item["path"].as_str().map(|p| head(p, 200));
            c.status = default_status;
            c
        }
        "imageGeneration" => {
            let mut c = ChatItem::new(id, ChatItemKind::Tool, "");
            c.title = Some("Generate image".into());
            c.detail = item["savedPath"].as_str().filter(|p| !p.is_empty() && p.len()<=4096).map(String::from);
            let failure = (!item["failure"].is_null()).then(|| item["failure"]["type"].as_str().unwrap_or("Image generation failed"));
            if let Some(reason) = failure {
                c.detail = Some(head(reason, 200));
                c.status = Some(ChatItemStatus::Failed);
                return Some(c);
            }
            if completed && default_status == Some(ChatItemStatus::Completed) {
                if let Some(path) = &c.detail { c.received_images.push(super::images::ReceivedImage::SavedPath(path.clone())); }
                else if let Some(image) = super::images::generated_result(item["result"].as_str().unwrap_or("")) { c.received_images.push(image); }
            }
            c.status = default_status;
            c
        }
        "subAgentActivity" => {
            let text = format!("Sub-agent {}: {}", item["kind"].as_str().unwrap_or("activity"), item["agentPath"].as_str().unwrap_or(""));
            ChatItem::new(id, ChatItemKind::Note, text)
        }
        "hookPrompt" => ChatItem::new(id, ChatItemKind::Note, head(&texts_of(&item["fragments"]), 4096)),
        "sleep" => ChatItem::new(id, ChatItemKind::Note, format!("Waited {} ms", item["durationMs"].as_i64().unwrap_or(0))),
        "enteredReviewMode" | "exitedReviewMode" => {
            ChatItem::new(id, ChatItemKind::Note, head(item["review"].as_str().unwrap_or(""), 4096))
        }
        "contextCompaction" => ChatItem::new(id, ChatItemKind::Note, "Context compacted"),
        other => ChatItem::new(id, ChatItemKind::Note, format!("{other}: {}", compact(item, 300))),
    };
    if completed {
        chat.streaming = false;
    }
    Some(chat)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{self, Receiver};

    const CWD: &str = "D:/projects/demo";

    fn request(mode: ChatPermissionMode, native: Option<&str>) -> TurnRequest {
        TurnRequest {
            images: Vec::new(),
            turn_id: "turn-A".into(),
            text: "Reply with the single word OK".into(),
            recovery_text: None,
            model: Some("gpt-5.5".into()),
            effort: Some("high".into()),
            mode,
            cwd: CWD.into(),
            native_id: native.map(String::from),
        }
    }

    fn drain(rx: &Receiver<Emit>) -> Vec<Emit> {
        let mut out = Vec::new();
        while let Ok(e) = rx.try_recv() {
            out.push(e);
        }
        out
    }

    fn feed(p: &mut Protocol, lines: &str) -> Vec<Value> {
        let mut out = Vec::new();
        for line in lines.lines() {
            out.extend(p.handle_line(line));
        }
        out
    }


    #[test]
    fn a_late_image_holds_the_turn_open_until_it_lands() {
        let (tx,rx)=mpsc::channel();
        let mut p=Protocol::new("late-image".into());
        ready(&mut p,&tx,ChatPermissionMode::ReadOnly,None);
        drain(&rx);
        let event=|phase:&str,id:&str,extra:Value| {
            let mut item=json!({"type":"imageGeneration","id":id,"status":if phase=="started" {"inProgress"} else {"completed"}});
            for (k,v) in extra.as_object().unwrap() {item[k]=v.clone();}
            json!({"method":format!("item/{phase}"),"params":{"threadId":"thr_1","turnId":"ct_1","item":item}}).to_string()
        };
        feed(&mut p,&event("started","first",json!({})));
        feed(&mut p,&event("started","second",json!({})));
        feed(&mut p,r#"{"method":"turn/completed","params":{"threadId":"thr_1","turn":{"id":"ct_1","items":[],"status":"completed"}}}"#);
        assert!(!drain(&rx).iter().any(|e|matches!(e,Emit::TurnDone{..})),"a running image keeps the turn open");
        feed(&mut p,&event("completed","first",json!({"savedPath":"first.png"})));
        let out=drain(&rx);
        assert!(out.iter().any(|e|matches!(e,Emit::Item(i) if i.received_images.len()==1)),"the late image is not dropped");
        assert!(!out.iter().any(|e|matches!(e,Emit::TurnDone{..})),"the second image is still generating");
        feed(&mut p,&event("completed","second",json!({"savedPath":"second.png"})));
        let out=drain(&rx);
        assert!(out.iter().any(|e|matches!(e,Emit::Item(i) if i.received_images.len()==1)));
        assert_eq!(out.last(),Some(&Emit::TurnDone{status:TurnStatus::Completed,error:None}));
    }

    #[test]
    fn stop_ends_a_turn_held_for_an_image() {
        let (tx,rx)=mpsc::channel();
        let mut p=Protocol::new("held-stop".into());
        ready(&mut p,&tx,ChatPermissionMode::ReadOnly,None);
        drain(&rx);
        feed(&mut p,r#"{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","item":{"type":"imageGeneration","id":"held","status":"inProgress"}}}"#);
        feed(&mut p,r#"{"method":"turn/completed","params":{"threadId":"thr_1","turn":{"id":"ct_1","items":[],"status":"completed"}}}"#);
        assert!(matches!(p.interrupt(),Interrupt::Sent{..}),"a held turn can still be stopped");
        let turn=p.turn.as_ref().unwrap().id.clone();
        assert!(p.expire_interrupting(&turn));
        assert_eq!(drain(&rx).last(),Some(&Emit::TurnDone{status:TurnStatus::Interrupted,error:None}));
    }

    #[test]
    fn a_process_exit_releases_a_turn_held_for_an_image() {
        let (tx,rx)=mpsc::channel();
        let mut p=Protocol::new("held-exit".into());
        ready(&mut p,&tx,ChatPermissionMode::ReadOnly,None);
        drain(&rx);
        feed(&mut p,r#"{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","item":{"type":"imageGeneration","id":"held","status":"inProgress"}}}"#);
        feed(&mut p,r#"{"method":"turn/completed","params":{"threadId":"thr_1","turn":{"id":"ct_1","items":[],"status":"completed"}}}"#);
        p.process_closed(Some(Some(0)),"");
        assert_eq!(drain(&rx).last(),Some(&Emit::TurnDone{status:TurnStatus::Completed,error:None}));
    }

    #[test]
    fn a_generation_failure_is_never_shown_as_an_image() {
        let item=json!({"type":"imageGeneration","id":"limited","status":"completed","savedPath":"limited.png",
            "failure":{"type":"usageLimitExceeded","limitId":"image-generation"}});
        let chat=map_item("limited",&item,true).unwrap();
        assert!(chat.received_images.is_empty());
        assert_eq!(chat.status,Some(ChatItemStatus::Failed));
        assert_eq!(chat.detail.as_deref(),Some("usageLimitExceeded"));
        let ok=map_item("fine",&json!({"type":"imageGeneration","id":"fine","status":"completed","savedPath":"fine.png","failure":null}),true).unwrap();
        assert_eq!(ok.received_images.len(),1,"a null failure is success");
    }

    #[test]
    fn received_large_image_frames_reach_saved_path_and_inline_fallback() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let (tx,rx)=mpsc::channel();
        let mut p=Protocol::new("large-image".into());
        ready(&mut p,&tx,ChatPermissionMode::ReadOnly,None);
        drain(&rx);
        let mut bytes=b"\x89PNG\r\n\x1a\n".to_vec(); bytes.resize(2*1024*1024,0);
        let encoded=STANDARD.encode(&bytes);
        for path in [Some("generated.png"),None] {
            let mut entry=json!({"type":"imageGeneration","id":"large-image","status":"completed","result":encoded});
            if let Some(path)=path {entry["savedPath"]=json!(path);}
            let frame=json!({"method":"item/completed","params":{"threadId":"thr_1","turnId":"ct_1","item":entry}}).to_string();
            assert!(frame.len()>crate::chat_process::LINE_BYTES);
            crate::chat_process::read_lines(std::io::Cursor::new(frame),crate::chat_process::stdout_limit("codex"),|line| {
                match line { Line::Text(text)=>{p.handle_line(&text);},Line::Closed=>{},Line::Dropped(e)=>panic!("{e}") }
            });
            let out=drain(&rx);
            let images=&out.iter().find_map(|e|if let Emit::Item(i)=e {Some(i)}else{None}).unwrap().received_images;
            assert_eq!(images.len(),1);
            match (&images[0],path) {
                (super::super::images::ReceivedImage::SavedPath(got),Some(want))=>assert_eq!(got,want),
                (super::super::images::ReceivedImage::Inline{bytes:got,..},None)=>assert_eq!(got,&bytes),
                _=>panic!("wrong image form"),
            }
        }
    }

    #[test]
    fn received_images_follow_codex_content_shapes_without_serializing_bytes() {
        let data = "iVBORw0KGgpmaXh0dXJl";
        for event in [
            json!({"type":"mcpToolCall","status":"completed","result":{"content":[{"type":"image","mimeType":"image/png","data":data}]}}),
            json!({"type":"dynamicToolCall","status":"completed","contentItems":[{"type":"inputImage","imageUrl":format!("data:image/png;base64,{data}") }]}),
            json!({"type":"functionCallOutput","output":[{"type":"input_image","image_url":format!("data:image/png;base64,{data}")}]}),
            json!({"type":"imageGeneration","status":"completed","savedPath":"generated.png","result":""}),
            json!({"type":"imageGeneration","status":"completed","result":data}),
        ] {
            let item = map_item("stable-tool", &event, true).unwrap();
            assert_eq!(item.received_images.len(), 1, "{event}");
            let wire = serde_json::to_string(&item).unwrap();
            assert!(!wire.contains(data) && !wire.contains("receivedImages"));
        }
        let running = map_item("x", &json!({"type":"mcpToolCall","result":{"content":[{"type":"image","mimeType":"image/png","data":data}]}}), false).unwrap();
        assert!(running.received_images.is_empty());
        let remote = map_item("x", &json!({"type":"dynamicToolCall","status":"completed","contentItems":[{"type":"inputImage","imageUrl":"https://example.invalid/image.png"}]}),true).unwrap();
        assert!(remote.received_images.is_empty());
    }

    fn item(e: &Emit) -> &ChatItem {
        match e {
            Emit::Item(i) | Emit::Approval(i) => i,
            other => panic!("not an item: {other:?}"),
        }
    }

    fn approval(e: &Emit) -> ChatApproval {
        match e {
            Emit::Approval(i) => i.approval.clone().expect("a card carries its request"),
            other => panic!("not an approval: {other:?}"),
        }
    }

    fn ready(p: &mut Protocol, tx: &Sender<Emit>, mode: ChatPermissionMode, native: Option<&str>) {
        let out = p.begin_turn(request(mode, native), tx.clone());
        assert_eq!(out[0]["method"], "initialize");
        let out = feed(p, r#"{"id":1,"result":{"codexHome":"x","platformFamily":"windows","platformOs":"windows","userAgent":"codex"}}"#);
        let open_id = out[1]["id"].as_i64().unwrap();
        let out = feed(p, &format!(r#"{{"id":{open_id},"result":{{"thread":{{"id":"thr_1"}},"model":"gpt-5.5"}}}}"#));
        let turn = out.iter().find(|o| o["method"] == "turn/start").expect("turn/start follows the thread");
        let id = turn["id"].as_i64().unwrap();
        let _ = feed(p, &format!(r#"{{"id":{id},"result":{{"turn":{{"id":"ct_1","items":[],"status":"inProgress"}}}}}}"#));
    }

    #[test]
    fn handshake_starts_the_thread_then_the_turn_and_correlates_by_request_id() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n1".into());
        let out = p.begin_turn(request(ChatPermissionMode::Ask, None), tx.clone());
        assert_eq!(out.len(), 1);
        let init = &out[0];
        assert_eq!(init["id"], 1);
        assert_eq!(init["method"], "initialize");
        assert_eq!(init["params"]["clientInfo"]["name"], "SpaleStudio");
        assert_eq!(init["params"]["clientInfo"]["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(init["params"]["capabilities"]["experimentalApi"], true);
        assert!(init.get("jsonrpc").is_none(), "the app-server envelope has no jsonrpc key");
        assert!(!p.ready());

        assert!(feed(&mut p, r#"{"id":99,"result":{}}"#).is_empty());
        assert!(drain(&rx).is_empty());

        let out = feed(&mut p, r#"{"id":1,"result":{"codexHome":"x","platformFamily":"windows","platformOs":"windows","userAgent":"codex"}}"#);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0], json!({ "method": "initialized" }));
        let start = &out[1];
        assert_eq!(start["id"], 2);
        assert_eq!(start["method"], "thread/start");
        assert_eq!(start["params"]["cwd"], CWD);
        assert_eq!(start["params"]["model"], "gpt-5.5");
        assert_eq!(start["params"]["approvalPolicy"], "on-request");
        assert_eq!(start["params"]["sandbox"], "workspace-write");
        assert_eq!(start["params"]["approvalsReviewer"], "user", "ask mode keeps the auto reviewer out of the loop");
        assert!(start["params"].get("threadId").is_none());

        let out = feed(&mut p, r#"{"id":2,"result":{"thread":{"id":"thr_1"},"model":"gpt-5.5"}}"#);
        assert!(p.ready());
        assert_eq!(drain(&rx), vec![Emit::NativeId("thr_1".into())]);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0]["method"], "model/list");
        assert_eq!(out[0]["id"], 3);
        let turn = &out[1];
        assert_eq!(turn["id"], 4);
        assert_eq!(turn["method"], "turn/start");
        assert_eq!(turn["params"]["threadId"], "thr_1");
        assert_eq!(turn["params"]["input"], json!([{ "type": "text", "text": "Reply with the single word OK" }]));
        assert_eq!(turn["params"]["model"], "gpt-5.5");
        assert_eq!(turn["params"]["effort"], "high");
        assert_eq!(turn["params"]["cwd"], CWD);
        assert_eq!(turn["params"]["approvalPolicy"], "on-request");
        assert_eq!(turn["params"]["sandboxPolicy"], json!({ "type": "workspaceWrite" }));

        assert!(feed(&mut p, r#"{"id":4,"result":{"turn":{"id":"ct_1","items":[],"status":"inProgress"}}}"#).is_empty());
        assert!(feed(&mut p, r#"{"method":"turn/started","params":{"threadId":"thr_1","turn":{"id":"ct_1","items":[],"status":"inProgress"}}}"#).is_empty());
        assert!(drain(&rx).is_empty());
        match p.interrupt() {
            Interrupt::Sent { turn_id, lines } => {
                assert_eq!(turn_id, "turn-A");
                assert_eq!(lines[0]["method"], "turn/interrupt");
                assert_eq!(lines[0]["params"], json!({ "threadId": "thr_1", "turnId": "ct_1" }));
            }
            _ => panic!("an acknowledged turn is interrupted by request"),
        }

        let _ = feed(&mut p, r#"{"method":"turn/completed","params":{"threadId":"thr_1","turn":{"id":"ct_1","items":[],"status":"interrupted"}}}"#);
        assert_eq!(drain(&rx).last(), Some(&Emit::TurnDone { status: TurnStatus::Interrupted, error: None }));
        let mut second = request(ChatPermissionMode::ReadOnly, Some("thr_1"));
        second.turn_id = "turn-B".into();
        second.model = None;
        second.effort = None;
        second.images = vec!["D:/project/a photo.png".into()];
        let out = p.begin_turn(second, tx);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0]["method"], "turn/start");
        assert_eq!(out[0]["params"]["approvalPolicy"], "never");
        assert_eq!(out[0]["params"]["sandboxPolicy"], json!({ "type": "readOnly" }));
        assert!(out[0]["params"].get("model").is_none());
        assert!(out[0]["params"].get("effort").is_none());
        assert_eq!(out[0]["params"]["input"][1],json!({"type":"localImage","path":"D:/project/a photo.png"}));
        assert!(out[0]["params"].get("approvalsReviewer").is_none());
    }

    #[test]
    fn the_mode_map_matches_the_design() {
        for (mode, approval, sandbox, policy_type, reviewer) in [
            (ChatPermissionMode::Ask, "on-request", "workspace-write", "workspaceWrite", true),
            (ChatPermissionMode::AcceptEdits, "never", "workspace-write", "workspaceWrite", false),
            (ChatPermissionMode::FullAccess, "never", "danger-full-access", "dangerFullAccess", false),
            (ChatPermissionMode::ReadOnly, "never", "read-only", "readOnly", false),
        ] {
            let (tx, _rx) = mpsc::channel();
            let mut p = Protocol::new("n".into());
            let _ = p.begin_turn(request(mode, None), tx);
            let out = feed(&mut p, r#"{"id":1,"result":{}}"#);
            assert_eq!(out[1]["params"]["approvalPolicy"], approval, "{mode:?}");
            assert_eq!(out[1]["params"]["sandbox"], sandbox, "{mode:?}");
            assert_eq!(out[1]["params"].get("approvalsReviewer").is_some(), reviewer, "{mode:?}");
            let out = feed(&mut p, r#"{"id":2,"result":{"thread":{"id":"t"}}}"#);
            assert_eq!(out[1]["params"]["sandboxPolicy"]["type"], policy_type, "{mode:?}");
        }
    }

    #[test]
    fn a_turns_notifications_become_items_deltas_usage_and_the_turn_end() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let _ = drain(&rx);
        let transcript = r#"{"method":"thread/tokenUsage/updated","params":{"threadId":"thr_1","turnId":"ct_1","tokenUsage":{"last":{"cachedInputTokens":0,"inputTokens":0,"outputTokens":0,"reasoningOutputTokens":0,"totalTokens":0},"total":{"cachedInputTokens":0,"inputTokens":0,"outputTokens":0,"reasoningOutputTokens":0,"totalTokens":0}}}}
{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":1,"item":{"type":"reasoning","id":"rs_1","summary":[],"content":[]}}}
{"method":"item/reasoning/summaryPartAdded","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"rs_1","summaryIndex":0}}
{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"rs_1","summaryIndex":0,"delta":"**Answering**"}}
{"method":"item/reasoning/summaryPartAdded","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"rs_1","summaryIndex":1}}
{"method":"item/reasoning/summaryTextDelta","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"rs_1","summaryIndex":1,"delta":"One word."}}
{"method":"item/completed","params":{"threadId":"thr_1","turnId":"ct_1","completedAtMs":2,"item":{"type":"reasoning","id":"rs_1","summary":["**Answering**","One word."],"content":[]}}}
{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":3,"item":{"type":"commandExecution","id":"cmd_1","command":"git status --short","cwd":"D:/projects/demo","commandActions":[{"type":"unknown","command":"git status --short"}],"status":"inProgress"}}}
{"method":"item/commandExecution/outputDelta","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"cmd_1","delta":" M src/a.ts\n"}}
{"method":"item/commandExecution/outputDelta","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"cmd_1","delta":"?? b.md\n"}}
{"method":"item/completed","params":{"threadId":"thr_1","turnId":"ct_1","completedAtMs":4,"item":{"type":"commandExecution","id":"cmd_1","command":"git status --short","cwd":"D:/projects/demo","commandActions":[],"status":"completed","exitCode":0,"aggregatedOutput":" M src/a.ts\n?? b.md\n","durationMs":40}}}
{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":5,"item":{"type":"fileChange","id":"fc_1","status":"inProgress","changes":[{"path":"src/a.ts","kind":{"type":"update","move_path":null},"diff":""},{"path":"b.md","kind":{"type":"add"},"diff":""}]}}}
{"method":"item/fileChange/outputDelta","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"fc_1","delta":"Success. Updated the following files:"}}
{"method":"item/completed","params":{"threadId":"thr_1","turnId":"ct_1","completedAtMs":6,"item":{"type":"fileChange","id":"fc_1","status":"completed","changes":[{"path":"src/a.ts","kind":{"type":"update","move_path":null},"diff":"@@ -1 +1 @@\n-a\n+b"},{"path":"b.md","kind":{"type":"add"},"diff":"+hello"}]}}}
{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":7,"item":{"type":"mcpToolCall","id":"mcp_1","server":"spalecontest-memory","tool":"recall","arguments":{"query":"tests"},"status":"inProgress"}}}
{"method":"item/mcpToolCall/progress","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"mcp_1","message":"searching"}}
{"method":"item/completed","params":{"threadId":"thr_1","turnId":"ct_1","completedAtMs":8,"item":{"type":"mcpToolCall","id":"mcp_1","server":"spalecontest-memory","tool":"recall","arguments":{"query":"tests"},"status":"completed","result":{"content":[{"type":"text","text":"nothing saved"}]}}}}
{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":9,"item":{"type":"webSearch","id":"ws_1","query":"codex app-server"}}}
{"method":"item/completed","params":{"threadId":"thr_1","turnId":"ct_1","completedAtMs":10,"item":{"type":"webSearch","id":"ws_1","query":"codex app-server"}}}
{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":11,"item":{"type":"plan","id":"plan_1","text":""}}}
{"method":"item/plan/delta","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"plan_1","delta":"1. Look"}}
{"method":"item/completed","params":{"threadId":"thr_1","turnId":"ct_1","completedAtMs":12,"item":{"type":"plan","id":"plan_1","text":"1. Look\n2. Answer"}}}
{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":13,"item":{"type":"agentMessage","id":"msg_1","text":""}}}
{"method":"item/agentMessage/delta","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"msg_1","delta":"O"}}
{"method":"item/agentMessage/delta","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"msg_1","delta":"K"}}
{"method":"item/completed","params":{"threadId":"thr_1","turnId":"ct_1","completedAtMs":14,"item":{"type":"agentMessage","id":"msg_1","text":"OK","phase":"final_answer"}}}
{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":15,"item":{"type":"userMessage","id":"um_1","content":[{"type":"text","text":"echo"}]}}}
{"method":"thread/tokenUsage/updated","params":{"threadId":"thr_1","turnId":"ct_1","tokenUsage":{"last":{"cachedInputTokens":100,"inputTokens":900,"outputTokens":30,"reasoningOutputTokens":10,"totalTokens":930},"total":{"cachedInputTokens":100,"inputTokens":1200,"outputTokens":45,"reasoningOutputTokens":12,"totalTokens":1245},"modelContextWindow":272000}}}
{"method":"turn/completed","params":{"threadId":"thr_1","turn":{"id":"ct_1","items":[],"status":"completed"}}}"#;
        assert!(feed(&mut p, transcript).is_empty(), "notifications write nothing back");
        let emits = drain(&rx);
        let mut it = emits.iter();
        assert_eq!(it.next(), Some(&Emit::Usage(ChatUsage { input_tokens: 0, output_tokens: 0, cost_usd: None })));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.kind, i.streaming), ("rs_1", ChatItemKind::Reasoning, true));
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "rs_1".into(), text: "**Answering**".into() }));
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "rs_1".into(), text: "\n\n".into() }), "a second summary part is separated");
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "rs_1".into(), text: "One word.".into() }));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.kind, i.streaming), ("rs_1", ChatItemKind::Reasoning, false));
        assert_eq!(i.text, "**Answering**\n\nOne word.");
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.kind), ("cmd_1", ChatItemKind::Command));
        assert_eq!(i.title.as_deref(), Some("git status --short"));
        assert_eq!(i.status, Some(ChatItemStatus::InProgress));
        assert!(i.streaming);
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "cmd_1".into(), text: " M src/a.ts\n".into() }));
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "cmd_1".into(), text: "?? b.md\n".into() }));
        let i = item(it.next().unwrap());
        assert_eq!(i.id, "cmd_1");
        assert_eq!(i.text, " M src/a.ts\n?? b.md\n");
        assert_eq!(i.exit_code, Some(0));
        assert_eq!(i.status, Some(ChatItemStatus::Completed));
        assert!(!i.streaming);
        assert_eq!(i.detail, None);
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.kind), ("fc_1", ChatItemKind::Tool));
        assert_eq!(i.title.as_deref(), Some("Edit"));
        assert_eq!(i.detail.as_deref(), Some("2 files"));
        assert_eq!(i.text, "update src/a.ts\nadd b.md");
        assert_eq!(i.status, Some(ChatItemStatus::InProgress));
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "fc_1".into(), text: "\n\n".into() }), "output follows the file list after a blank line");
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "fc_1".into(), text: "Success. Updated the following files:".into() }));
        let i = item(it.next().unwrap());
        assert_eq!(i.id, "fc_1");
        assert_eq!(i.text, "update src/a.ts\nadd b.md\n\n--- src/a.ts\n@@ -1 +1 @@\n-a\n+b\n\n--- b.md\n+hello");
        assert_eq!(i.status, Some(ChatItemStatus::Completed));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.kind), ("mcp_1", ChatItemKind::Tool));
        assert_eq!(i.title.as_deref(), Some("spalecontest-memory/recall"));
        assert_eq!(i.detail.as_deref(), Some(r#"{"query":"tests"}"#));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.detail.as_deref()), ("mcp_1", Some("searching")));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.text.as_str(), i.status), ("mcp_1", "nothing saved", Some(ChatItemStatus::Completed)));
        let i = item(it.next().unwrap());
        assert_eq!((i.title.as_deref(), i.detail.as_deref(), i.status), (Some("Web search"), Some("codex app-server"), Some(ChatItemStatus::InProgress)));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.status), ("ws_1", Some(ChatItemStatus::Completed)));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.kind, i.streaming), ("plan_1", ChatItemKind::Note, true));
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "plan_1".into(), text: "1. Look".into() }));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.text.as_str(), i.streaming), ("plan_1", "1. Look\n2. Answer", false));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.kind, i.streaming), ("msg_1", ChatItemKind::Assistant, true));
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "msg_1".into(), text: "O".into() }));
        assert_eq!(it.next(), Some(&Emit::Delta { item_id: "msg_1".into(), text: "K".into() }));
        let i = item(it.next().unwrap());
        assert_eq!((i.id.as_str(), i.text.as_str(), i.streaming), ("msg_1", "OK", false));
        assert_eq!(it.next(), Some(&Emit::Usage(ChatUsage { input_tokens: 1200, output_tokens: 45, cost_usd: None })));
        assert_eq!(it.next(), Some(&Emit::TurnDone { status: TurnStatus::Completed, error: None }));
        assert_eq!(it.next(), None);

        let mut second = request(ChatPermissionMode::Ask, Some("thr_1"));
        second.turn_id = "turn-B".into();
        let out = p.begin_turn(second, tx);
        let _ = feed(&mut p, &format!(r#"{{"id":{},"result":{{"turn":{{"id":"ct_2","items":[],"status":"inProgress"}}}}}}"#, out[0]["id"]));
        let _ = feed(&mut p, r#"{"method":"thread/tokenUsage/updated","params":{"threadId":"thr_1","turnId":"ct_2","tokenUsage":{"last":{"cachedInputTokens":0,"inputTokens":50,"outputTokens":5,"reasoningOutputTokens":0,"totalTokens":55},"total":{"cachedInputTokens":100,"inputTokens":1250,"outputTokens":50,"reasoningOutputTokens":12,"totalTokens":1300}}}}"#);
        assert_eq!(drain(&rx), vec![Emit::Usage(ChatUsage { input_tokens: 50, output_tokens: 5, cost_usd: None })]);
    }

    #[test]
    fn resume_uses_the_stored_thread_id_and_a_refused_resume_starts_a_new_thread() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        let mut recovering = request(ChatPermissionMode::AcceptEdits, Some("thr_old"));
        recovering.recovery_text = Some("Saved previous user and assistant messages\nCurrent request once".into());
        let _ = p.begin_turn(recovering, tx);
        let out = feed(&mut p, r#"{"id":1,"result":{}}"#);
        assert_eq!(out[1]["method"], "thread/resume");
        assert_eq!(out[1]["params"]["threadId"], "thr_old");
        assert_eq!(out[1]["params"]["approvalPolicy"], "never");
        assert_eq!(out[1]["params"]["excludeTurns"], true, "the chat never reads a resumed history");
        let out = feed(&mut p, r#"{"id":2,"error":{"code":-32600,"message":"thread not found: thr_old"}}"#);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0]["method"], "thread/start");
        assert_eq!(out[0]["id"], 3);
        assert!(out[0]["params"].get("threadId").is_none());
        assert!(out[0]["params"].get("excludeTurns").is_none(), "thread/start takes no such field");
        let emits = drain(&rx);
        assert_eq!(emits.len(), 1);
        let note = item(&emits[0]);
        assert_eq!(note.kind, ChatItemKind::Note);
        assert!(note.text.contains("thread not found: thr_old"), "{}", note.text);
        let out = feed(&mut p, r#"{"id":3,"result":{"thread":{"id":"thr_new"}}}"#);
        assert_eq!(drain(&rx), vec![Emit::NativeId("thr_new".into())]);
        assert_eq!(out[1]["method"], "turn/start");
        assert_eq!(out[1]["params"]["threadId"], "thr_new");
        assert_eq!(out[1]["params"]["input"][0]["text"], "Saved previous user and assistant messages\nCurrent request once");
        assert!(feed(&mut p, r#"{"id":2,"error":{"message":"duplicate resume error"}}"#).is_empty());
        let _ = feed(&mut p, r#"{"method":"thread/tokenUsage/updated","params":{"threadId":"thr_new","turnId":"","tokenUsage":{"last":{"cachedInputTokens":0,"inputTokens":0,"outputTokens":0,"reasoningOutputTokens":0,"totalTokens":0},"total":{"cachedInputTokens":0,"inputTokens":500,"outputTokens":40,"reasoningOutputTokens":0,"totalTokens":540}}}}"#);
        assert!(drain(&rx).is_empty(), "no usage before the turn is acknowledged");
        let _ = feed(&mut p, &format!(r#"{{"id":{},"result":{{"turn":{{"id":"ct_9","items":[],"status":"inProgress"}}}}}}"#, out[1]["id"]));
        let _ = feed(&mut p, r#"{"method":"thread/tokenUsage/updated","params":{"threadId":"thr_new","turnId":"ct_9","tokenUsage":{"last":{"cachedInputTokens":0,"inputTokens":20,"outputTokens":3,"reasoningOutputTokens":0,"totalTokens":23},"total":{"cachedInputTokens":0,"inputTokens":520,"outputTokens":43,"reasoningOutputTokens":0,"totalTokens":563}}}}"#);
        assert_eq!(drain(&rx), vec![Emit::Usage(ChatUsage { input_tokens: 20, output_tokens: 3, cost_usd: None })]);
    }

    #[test]
    fn successful_resume_and_model_change_never_replay_the_recovery_transcript() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("continuity".into());
        let mut first = request(ChatPermissionMode::Ask, Some("existing-thread"));
        first.recovery_text = Some("Historical text that must not be duplicated".into());
        p.begin_turn(first, tx.clone());
        let out = feed(&mut p, r#"{"id":1,"result":{}}"#);
        assert_eq!(out[1]["method"], "thread/resume");
        let out = feed(&mut p, r#"{"id":2,"result":{"thread":{"id":"existing-thread"}}}"#);
        let turn = out.iter().find(|v|v["method"]=="turn/start").unwrap();
        assert_eq!(turn["params"]["input"][0]["text"], "Reply with the single word OK");
        feed(&mut p, r#"{"method":"turn/completed","params":{"turn":{"status":"completed"}}}"#);
        drain(&rx);
        let mut next = request(ChatPermissionMode::FullAccess, Some("existing-thread"));
        next.model = Some("different-model".into());
        next.text = "Follow-up once".into();
        next.recovery_text = Some("Historical text that must not be duplicated".into());
        let out = p.begin_turn(next, tx);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0]["method"], "turn/start");
        assert_eq!(out[0]["params"]["threadId"], "existing-thread");
        assert_eq!(out[0]["params"]["model"], "different-model");
        assert_eq!(out[0]["params"]["input"][0]["text"], "Follow-up once");
    }

    #[test]
    fn a_command_approval_is_a_card_and_the_answer_goes_back_under_the_rpc_id() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("abc".into());
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let _ = drain(&rx);
        let ask = r#"{"id":7,"method":"item/commandExecution/requestApproval","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"cmd_9","startedAtMs":1,"command":"npm test","cwd":"D:/projects/demo","reason":"Runs the suite","kind":"command","proposedExecpolicyAmendment":["prefix_rule(pattern=[\"npm\",\"test\"], decision=\"allow\")"]}}"#;
        assert!(feed(&mut p, ask).is_empty(), "the card waits; nothing is written until the person answers");
        let emits = drain(&rx);
        assert_eq!(emits.len(), 1);
        assert_eq!(item(&emits[0]).id, "approval-abc-7");
        let card = approval(&emits[0]);
        assert_eq!(card.request_id, "abc-7");
        assert_eq!(card.kind, ChatApprovalKind::Command);
        assert_eq!(card.summary, "Run `npm test`");
        assert_eq!(card.detail.as_deref(), Some("npm test\nin D:/projects/demo\nRuns the suite"));
        let ids: Vec<&str> = card.options.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(ids, ["accept", "acceptForSession", "acceptAlways", "decline", "cancel"]);
        assert_eq!(card.options[0].label, "Allow once");
        assert_eq!(card.options[1].label, "Allow for this session");
        assert_eq!(card.options[3].label, "Deny");
        assert_eq!(card.options[4].destructive, Some(true));
        assert!(card.decision.is_none());

        assert!(p.answer("abc-99", "accept").is_err(), "an unknown request has no answer");
        assert!(p.answer("abc-7", "yes").is_err(), "a decision Codex does not take is refused");
        let out = p.answer("abc-7", "acceptForSession").unwrap();
        assert_eq!(out, vec![json!({ "id": 7, "result": { "decision": "acceptForSession" } })]);
        assert!(p.answer("abc-7", "accept").is_err(), "answered once");
        assert!(feed(&mut p, r#"{"method":"serverRequest/resolved","params":{"threadId":"thr_1","requestId":7}}"#).is_empty());
        assert!(drain(&rx).is_empty());

        let _ = feed(&mut p, r#"{"id":"req-x","method":"item/commandExecution/requestApproval","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"cmd_10","startedAtMs":1,"command":"rm -rf build","cwd":null,"proposedExecpolicyAmendment":["rule"]}}"#);
        let _ = drain(&rx);
        let out = p.answer("abc-req-x", "acceptAlways").unwrap();
        assert_eq!(out[0]["id"], "req-x");
        assert_eq!(out[0]["result"], json!({ "decision": { "acceptWithExecpolicyAmendment": { "execpolicy_amendment": ["rule"] } } }));
        let _ = feed(&mut p, r#"{"id":8,"method":"item/commandExecution/requestApproval","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"cmd_11","startedAtMs":1,"command":"curl https://x","networkApprovalContext":{"host":"x","protocol":"https"}}}"#);
        assert_eq!(approval(drain(&rx).last().unwrap()).summary, "Allow network access to x");
        let _ = feed(&mut p, r#"{"method":"serverRequest/resolved","params":{"threadId":"thr_1","requestId":8}}"#);
        let emits = drain(&rx);
        let closed = item(emits.last().unwrap());
        assert_eq!(closed.id, "approval-abc-8");
        assert_eq!(closed.approval.as_ref().unwrap().decision.as_deref(), Some("resolved"));
        assert!(p.answer("abc-8", "accept").is_err(), "a resolved card is closed");
    }

    #[test]
    fn file_change_permission_question_and_legacy_requests_answer_in_their_own_shapes() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let _ = feed(&mut p, r#"{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":1,"item":{"type":"fileChange","id":"fc_2","status":"inProgress","changes":[{"path":"src/app.ts","kind":{"type":"update","move_path":null},"diff":""}]}}}"#);
        let _ = drain(&rx);

        let _ = feed(&mut p, r#"{"id":11,"method":"item/fileChange/requestApproval","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"fc_2","startedAtMs":1,"reason":"outside the sandbox","grantRoot":"D:/projects"}}"#);
        let card = approval(drain(&rx).last().unwrap());
        assert_eq!(card.kind, ChatApprovalKind::FileChange);
        assert_eq!(card.summary, "Edit src/app.ts");
        assert_eq!(card.detail.as_deref(), Some("update src/app.ts\noutside the sandbox\nAsks to write under D:/projects for the rest of the session"));
        assert_eq!(card.options.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), ["accept", "acceptForSession", "decline", "cancel"]);
        assert_eq!(p.answer("n-11", "cancel").unwrap()[0]["result"], json!({ "decision": "cancel" }));

        let _ = feed(&mut p, r#"{"id":12,"method":"item/permissions/requestApproval","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"cmd_3","startedAtMs":1,"cwd":"D:/projects/demo","reason":"needs the network","permissions":{"fileSystem":{"entries":[{"access":"write","path":{"type":"path","path":"D:/out"}}]},"network":{"enabled":true}}}}"#);
        let card = approval(drain(&rx).last().unwrap());
        assert_eq!(card.kind, ChatApprovalKind::Permission);
        assert_eq!(card.summary, "Grant additional permissions");
        assert_eq!(card.detail.as_deref(), Some("write D:/out\nnetwork access\nneeds the network"));
        assert_eq!(card.options.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), ["allow", "allowSession", "deny"]);
        let granted = p.answer("n-12", "allowSession").unwrap();
        assert_eq!(granted[0]["id"], 12);
        assert_eq!(granted[0]["result"]["scope"], "session");
        assert_eq!(granted[0]["result"]["permissions"]["network"]["enabled"], true);
        let _ = feed(&mut p, r#"{"id":13,"method":"item/permissions/requestApproval","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"cmd_4","startedAtMs":1,"cwd":"D:/x","permissions":{}}}"#);
        let _ = drain(&rx);
        assert_eq!(p.answer("n-13", "deny").unwrap()[0]["result"], json!({ "permissions": {} }));

        let _ = feed(&mut p, r#"{"id":14,"method":"item/tool/requestUserInput","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"tool_1","isBlocking":true,"questions":[{"id":"q1","header":"Framework","question":"Which test runner?","options":[{"label":"vitest","description":"fast"},{"label":"jest","description":"classic"}]},{"id":"q2","header":"Scope","question":"Only changed files?","options":null}]}}"#);
        let card = approval(drain(&rx).last().unwrap());
        assert_eq!(card.kind, ChatApprovalKind::Question);
        assert_eq!(card.summary, "Framework: Which test runner?");
        assert_eq!(card.detail.as_deref(), Some("Framework: Which test runner?\nScope: Only changed files?"));
        assert_eq!(
            card.options.iter().map(|o| (o.id.as_str(), o.label.as_str())).collect::<Vec<_>>(),
            [("opt1", "vitest"), ("opt2", "jest"), ("skip", "Continue without answering")]
        );
        assert_eq!(card.options[0].detail.as_deref(), Some("fast"));
        assert!(p.answer("n-14", "opt3").is_err());
        let answered = p.answer("n-14", "opt2").unwrap();
        assert_eq!(answered[0]["result"], json!({ "answers": { "q1": { "answers": ["jest"] }, "q2": { "answers": [] } } }));
        let _ = feed(&mut p, r#"{"id":15,"method":"item/tool/requestUserInput","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"tool_2","isBlocking":true,"questions":[{"id":"q9","header":"","question":"Proceed?","options":null}]}}"#);
        let _ = drain(&rx);
        assert_eq!(p.answer("n-15", "skip").unwrap()[0]["result"], json!({ "answers": { "q9": { "answers": [] } } }));

        let _ = feed(&mut p, r#"{"id":16,"method":"execCommandApproval","params":{"callId":"c","command":["git","push"],"conversationId":"thr_1","cwd":"D:/projects/demo","parsedCmd":[]}}"#);
        assert_eq!(approval(drain(&rx).last().unwrap()).summary, "Run `git push`");
        assert_eq!(p.answer("n-16", "decline").unwrap()[0]["result"], json!({ "decision": { "denied": { "rejection": "Declined in SpaleChat" } } }));
        let _ = feed(&mut p, r#"{"id":17,"method":"applyPatchApproval","params":{"callId":"c","conversationId":"thr_1","fileChanges":{"a.ts":{"type":"update","unified_diff":"x"},"b.ts":{"type":"add","content":"y"}}}}"#);
        assert_eq!(approval(drain(&rx).last().unwrap()).summary, "Edit 2 files");
        assert_eq!(p.answer("n-17", "acceptForSession").unwrap()[0]["result"], json!({ "decision": "approved_for_session" }));
    }

    #[test]
    fn unknown_server_requests_get_an_error_elicitations_are_declined_and_nothing_is_approved_without_a_turn() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let _ = drain(&rx);
        let out = feed(&mut p, r#"{"id":21,"method":"item/tool/call","params":{"callId":"x","threadId":"thr_1","turnId":"ct_1","tool":"spale","arguments":{}}}"#);
        assert_eq!(out, vec![json!({ "id": 21, "error": { "code": -32601, "message": "SpaleChat does not handle item/tool/call" } })]);
        let out = feed(&mut p, r#"{"id":22,"method":"mcpServer/elicitation/request","params":{"serverName":"blender","threadId":"thr_1","mode":"form","message":"Pick","requestedSchema":{"type":"object","properties":{}}}}"#);
        assert_eq!(out, vec![json!({ "id": 22, "result": { "action": "decline" } })]);
        let emits = drain(&rx);
        let note = item(emits.last().unwrap());
        assert_eq!(note.kind, ChatItemKind::Note);
        assert!(note.text.starts_with("blender asked for input"), "{}", note.text);

        let _ = feed(&mut p, r#"{"method":"turn/completed","params":{"threadId":"thr_1","turn":{"id":"ct_1","items":[],"status":"completed"}}}"#);
        let _ = drain(&rx);
        let out = feed(&mut p, r#"{"id":23,"method":"item/commandExecution/requestApproval","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"c","startedAtMs":1,"command":"x"}}"#);
        assert_eq!(out, vec![json!({ "id": 23, "result": { "decision": "decline" } })]);
        let out = feed(&mut p, r#"{"id":24,"method":"item/permissions/requestApproval","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"c","startedAtMs":1,"cwd":"D:/x","permissions":{}}}"#);
        assert_eq!(out, vec![json!({ "id": 24, "result": { "permissions": {} } })]);
        let out = feed(&mut p, r#"{"id":25,"method":"item/tool/requestUserInput","params":{"threadId":"thr_1","turnId":"ct_1","itemId":"c","isBlocking":true,"questions":[]}}"#);
        assert_eq!(out, vec![json!({ "id": 25, "result": { "answers": {} } })]);
        assert!(drain(&rx).is_empty(), "no card without a turn");
    }

    #[test]
    fn malformed_lines_and_unknown_notifications_are_tolerated() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let _ = drain(&rx);
        let noise = r#"this is not json
[1,2,3]
"a string"
{"foo":1}
{"method":"thread/realtime/started","params":{}}
{"method":"account/rateLimits/updated","params":{"rateLimits":{}}}
{"method":"item/agentMessage/delta","params":{"threadId":"thr_1"}}
{"method":"item/started","params":{"item":{"type":"agentMessage"}}}
{"method":"item/completed","params":{}}
{"method":"turn/completed","params":{"threadId":"thr_1","turn":{"id":"ct_1","status":"inProgress"}}}
{"method":"thread/tokenUsage/updated","params":{}}
{"id":"not-ours","result":{}}
{"id":null,"method":"warning","params":{"message":"disk almost full"}}
{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":1,"item":{"type":"somethingNew","id":"new_1","payload":{"a":1}}}}

"#;
        assert!(feed(&mut p, noise).is_empty());
        let emits = drain(&rx);
        assert_eq!(emits.len(), 2, "{emits:?}");
        assert_eq!((item(&emits[0]).kind, item(&emits[0]).text.as_str()), (ChatItemKind::Note, "disk almost full"));
        let unknown = item(&emits[1]);
        assert_eq!((unknown.id.as_str(), unknown.kind), ("new_1", ChatItemKind::Note));
        assert!(unknown.text.starts_with("somethingNew: {"), "{}", unknown.text);
        assert!(p.turn.is_some(), "the turn survived the noise");
    }

    #[test]
    fn invalid_usage_does_not_erase_the_next_turns_baseline() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("usage".into());
        p.usage(&json!({"tokenUsage":{"total":{"inputTokens":500,"outputTokens":20}}}));
        assert_eq!(p.usage_total, Totals::default(), "usage requires an opened thread");
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let _ = drain(&rx);
        p.usage(&json!({"threadId":"thr_1", "tokenUsage":{"total":{"inputTokens":1200,"outputTokens":45}}}));
        assert_eq!(drain(&rx), vec![Emit::Usage(ChatUsage { input_tokens: 1200, output_tokens: 45, cost_usd: None })]);
        for params in [
            json!({}),
            json!({"threadId":"thr_1", "tokenUsage":{"total":{"inputTokens":0}}}),
            json!({"threadId":"thr_1", "tokenUsage":{"total":{"inputTokens":-1,"outputTokens":45}}}),
            json!({"threadId":"thr_1", "tokenUsage":{"total":{"inputTokens":1200,"outputTokens":-1}}}),
            json!({"threadId":"thr_other", "tokenUsage":{"total":{"inputTokens":999999,"outputTokens":500}}}),
        ] {
            p.usage(&params);
        }
        assert!(drain(&rx).is_empty());
        assert_eq!(p.usage_total, Totals { input: 1200, output: 45 });
        p.finish_turn(TurnStatus::Completed, None);
        let _ = drain(&rx);
        let out = p.begin_turn(request(ChatPermissionMode::Ask, Some("thr_1")), tx);
        let _ = feed(&mut p, &json!({"id":out[0]["id"],"result":{"turn":{"id":"ct_2"}}}).to_string());
        p.usage(&json!({"threadId":"thr_1", "tokenUsage":{"total":{"inputTokens":1250,"outputTokens":50}}}));
        assert_eq!(drain(&rx), vec![Emit::Usage(ChatUsage { input_tokens: 50, output_tokens: 5, cost_usd: None })]);
    }

    #[test]
    fn cold_resume_replay_and_repeated_updates_do_not_charge_history() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("resume-usage".into());
        let _ = p.begin_turn(request(ChatPermissionMode::Ask, Some("thr_1")), tx);
        let _ = feed(&mut p, r#"{"id":1,"result":{}}"#);
        let out = feed(&mut p, r#"{"id":2,"result":{"thread":{"id":"thr_1"}}}"#);
        let _ = drain(&rx);
        p.usage(&json!({"threadId":"thr_1", "turnId":"ct_old", "tokenUsage":{"total":{"inputTokens":69000,"outputTokens":4000}}}));
        assert!(drain(&rx).is_empty(), "restored history is a baseline, not new usage");
        let start = out.iter().find(|line| line["method"] == "turn/start").unwrap();
        let _ = feed(&mut p, &json!({"id":start["id"],"result":{"turn":{"id":"ct_1"}}}).to_string());
        let update = json!({"threadId":"thr_1", "turnId":"ct_1", "tokenUsage":{"total":{"inputTokens":69500,"outputTokens":4030}}});
        p.usage(&update);
        p.usage(&update);
        let used = Emit::Usage(ChatUsage { input_tokens: 500, output_tokens: 30, cost_usd: None });
        assert_eq!(drain(&rx), vec![used.clone(), used], "updates replace the turn total rather than increment it");
    }

    #[test]
    fn command_output_is_bounded_to_the_tool_limit_and_marked() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        ready(&mut p, &tx, ChatPermissionMode::FullAccess, None);
        let _ = feed(&mut p, r#"{"method":"item/started","params":{"threadId":"thr_1","turnId":"ct_1","startedAtMs":1,"item":{"type":"commandExecution","id":"big","command":"cat huge","cwd":"D:/x","commandActions":[],"status":"inProgress"}}}"#);
        let _ = drain(&rx);
        let chunk = "x".repeat(1024);
        for _ in 0..100 {
            let line = json!({ "method": "item/commandExecution/outputDelta", "params": { "threadId": "thr_1", "turnId": "ct_1", "itemId": "big", "delta": chunk } });
            let _ = feed(&mut p, &line.to_string());
        }
        let streamed: usize = drain(&rx).iter().map(|e| match e { Emit::Delta { text, .. } => text.len(), _ => 0 }).sum();
        assert_eq!(streamed, TOOL_TEXT_BYTES);
        let output = format!("{}END", "y".repeat(100 * 1024));
        let line = json!({ "method": "item/completed", "params": { "threadId": "thr_1", "turnId": "ct_1", "completedAtMs": 2, "item": { "type": "commandExecution", "id": "big", "command": "cat huge", "cwd": "D:/x", "commandActions": [], "status": "completed", "exitCode": 0, "aggregatedOutput": output } } });
        let _ = feed(&mut p, &line.to_string());
        let emits = drain(&rx);
        let final_item = item(emits.last().unwrap());
        assert_eq!(final_item.text.len(), TOOL_TEXT_BYTES);
        assert!(final_item.text.ends_with("END"), "the tail is kept");
        assert_eq!(final_item.detail.as_deref(), Some("… truncated"));
        assert_eq!(final_item.exit_code, Some(0));
        let long = "é".repeat(TEXT_BYTES);
        let line = json!({ "method": "item/completed", "params": { "threadId": "thr_1", "turnId": "ct_1", "completedAtMs": 3, "item": { "type": "agentMessage", "id": "m", "text": long } } });
        let _ = feed(&mut p, &line.to_string());
        let emits = drain(&rx);
        let cut = item(emits.last().unwrap());
        assert!(cut.text.len() <= TEXT_BYTES + 3);
        assert!(cut.text.ends_with('…'));
    }

    #[test]
    fn a_repeated_warning_is_shown_once() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let _ = drain(&rx);
        let lines = r#"{"method":"deprecationNotice","params":{"summary":"old flag"}}
{"id":null,"method":"warning","params":{"message":"disk almost full"}}
{"method":"deprecationNotice","params":{"summary":"old flag"}}
{"id":null,"method":"warning","params":{"message":"disk almost full"}}
{"id":null,"method":"warning","params":{"message":"a different one"}}"#;
        let _ = feed(&mut p, lines);
        let notes: Vec<String> = drain(&rx)
            .iter()
            .filter_map(|e| match e { Emit::Item(i) if i.kind == ChatItemKind::Note => Some(i.text.clone()), _ => None })
            .collect();
        assert_eq!(notes, vec!["old flag", "disk almost full", "a different one"]);
    }

    #[test]
    fn errors_warnings_and_a_failed_turn_are_reported_as_the_cli_said_them() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let _ = drain(&rx);
        let lines = r#"{"method":"error","params":{"threadId":"thr_1","turnId":"ct_1","willRetry":true,"error":{"message":"stream disconnected","codexErrorInfo":{"responseStreamDisconnected":{"httpStatusCode":null}},"additionalDetails":"retrying in 2s"}}}
{"method":"configWarning","params":{"summary":"unknown key","details":"features.foo","path":"config.toml"}}
{"method":"deprecationNotice","params":{"summary":"old flag"}}
{"method":"model/rerouted","params":{"threadId":"thr_1","turnId":"ct_1","fromModel":"gpt-5.5","toModel":"gpt-5.4-mini","reason":"highRiskCyberActivity"}}
{"method":"thread/compacted","params":{"threadId":"thr_1","turnId":"ct_1"}}
{"method":"turn/completed","params":{"threadId":"thr_1","turn":{"id":"ct_1","items":[],"status":"failed","error":{"message":"usage limit reached","codexErrorInfo":"usageLimitExceeded"}}}}"#;
        let _ = feed(&mut p, lines);
        let emits = drain(&rx);
        let texts: Vec<(ChatItemKind, String, Option<String>)> = emits
            .iter()
            .filter_map(|e| match e { Emit::Item(i) => Some((i.kind, i.text.clone(), i.detail.clone())), _ => None })
            .collect();
        assert_eq!(texts[0], (ChatItemKind::Error, "stream disconnected\nretrying in 2s".into(), Some("Codex is retrying".into())));
        assert_eq!(texts[1], (ChatItemKind::Note, "unknown key: features.foo".into(), None));
        assert_eq!(texts[2], (ChatItemKind::Note, "old flag".into(), None));
        assert_eq!(texts[3], (ChatItemKind::Note, "Model rerouted from gpt-5.5 to gpt-5.4-mini (highRiskCyberActivity)".into(), None));
        assert_eq!(texts[4], (ChatItemKind::Note, "Context compacted".into(), None));
        assert_eq!(emits.last(), Some(&Emit::TurnDone { status: TurnStatus::Failed, error: Some("usage limit reached".into()) }));
        assert!(p.turn.is_none());
        assert!(p.ready(), "the process is still good for the next turn");

        let mut second = request(ChatPermissionMode::Ask, Some("thr_1"));
        second.turn_id = "turn-B".into();
        let out = p.begin_turn(second, tx);
        let _ = feed(&mut p, &format!(r#"{{"id":{},"error":{{"code":-32000,"message":"thread is busy"}}}}"#, out[0]["id"]));
        assert_eq!(drain(&rx), vec![Emit::TurnDone { status: TurnStatus::Failed, error: Some("Codex refused the turn: thread is busy".into()) }]);
        assert!(!p.take_kill());

        let (tx3, rx3) = mpsc::channel();
        let mut fresh = Protocol::new("m".into());
        let _ = fresh.begin_turn(request(ChatPermissionMode::Ask, None), tx3);
        let _ = feed(&mut fresh, r#"{"id":1,"error":{"code":-32000,"message":"not logged in"}}"#);
        assert_eq!(drain(&rx3), vec![Emit::TurnDone { status: TurnStatus::Failed, error: Some("Codex refused to start: not logged in".into()) }]);
        assert!(fresh.take_kill(), "a process that refuses the handshake is ended");
    }

    #[test]
    fn a_process_that_exits_mid_turn_fails_the_turn_with_its_stderr_tail() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let _ = drain(&rx);
        p.process_closed(Some(Some(101)), &format!("{}\nERROR: sandbox denied\n", "z".repeat(1000)));
        match drain(&rx).last() {
            Some(Emit::TurnDone { status: TurnStatus::Failed, error: Some(e) }) => {
                assert!(e.starts_with("Codex exited before finishing the turn (exit code 101): "), "{e}");
                assert!(e.ends_with("ERROR: sandbox denied"), "{e}");
                assert!(e.len() < 500);
            }
            other => panic!("{other:?}"),
        }
        assert!(!p.ready());
        p.process_closed(None, "");
        assert!(drain(&rx).is_empty(), "a second close says nothing");

        let (tx2, rx2) = mpsc::channel();
        let mut q = Protocol::new("n".into());
        ready(&mut q, &tx2, ChatPermissionMode::Ask, None);
        let _ = drain(&rx2);
        assert!(matches!(q.interrupt(), Interrupt::Sent { .. }));
        q.process_closed(None, "");
        assert_eq!(drain(&rx2), vec![Emit::TurnDone { status: TurnStatus::Interrupted, error: None }]);
    }

    #[test]
    fn interrupt_before_acknowledgement_kills_and_the_watchdogs_end_stuck_turns() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        assert!(matches!(p.interrupt(), Interrupt::NoTurn));
        let _ = p.begin_turn(request(ChatPermissionMode::Ask, None), tx);
        assert!(matches!(p.interrupt(), Interrupt::KillNow), "no Codex turn id yet: only the process can be stopped");
        assert!(!p.expire_unacknowledged("turn-Z"), "another turn's watchdog does nothing");
        assert!(p.expire_unacknowledged("turn-A"));
        assert_eq!(drain(&rx), vec![Emit::TurnDone { status: TurnStatus::Failed, error: Some("Codex did not start the turn within 3 minutes.".into()) }]);
        assert!(!p.expire_unacknowledged("turn-A"), "once");

        let (tx2, rx2) = mpsc::channel();
        let mut q = Protocol::new("n".into());
        ready(&mut q, &tx2, ChatPermissionMode::Ask, None);
        let _ = drain(&rx2);
        assert!(!q.expire_unacknowledged("turn-A"), "an acknowledged turn is not stuck");
        assert!(!q.expire_interrupting("turn-A"), "nobody asked to stop");
        assert!(matches!(q.interrupt(), Interrupt::Sent { .. }));
        assert!(q.expire_interrupting("turn-A"));
        assert_eq!(drain(&rx2), vec![Emit::TurnDone { status: TurnStatus::Interrupted, error: None }]);
        let _ = feed(&mut q, r#"{"method":"turn/completed","params":{"threadId":"thr_1","turn":{"id":"ct_1","items":[],"status":"interrupted"}}}"#);
        assert!(drain(&rx2).is_empty());
    }

    #[test]
    fn an_abandoned_turn_is_silent_and_a_turn_begun_mid_handshake_waits_for_it() {
        let (tx, rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        let _ = p.begin_turn(request(ChatPermissionMode::Ask, None), tx);
        p.abandon_turn();
        let _ = feed(&mut p, r#"{"id":1,"result":{}}"#);
        assert!(drain(&rx).is_empty(), "an abandoned turn says nothing");
        let (tx2, rx2) = mpsc::channel();
        let mut second = request(ChatPermissionMode::Ask, None);
        second.turn_id = "turn-B".into();
        assert!(p.begin_turn(second, tx2).is_empty(), "the thread is still opening; nothing to write yet");
        let out = feed(&mut p, r#"{"id":2,"result":{"thread":{"id":"thr_1"}}}"#);
        assert_eq!(out.iter().map(|o| o["method"].as_str().unwrap()).collect::<Vec<_>>(), ["model/list", "turn/start"]);
        assert_eq!(drain(&rx2), vec![Emit::NativeId("thr_1".into())]);
        assert_eq!(p.config.as_ref().unwrap().native_id.as_deref(), Some("thr_1"));
    }

    #[test]
    fn model_list_pages_are_followed_and_published_for_capabilities() {
        let (tx, _rx) = mpsc::channel();
        let mut p = Protocol::new("n".into());
        ready(&mut p, &tx, ChatPermissionMode::Ask, None);
        let page1 = r#"{"id":3,"result":{"data":[{"id":"gpt-6-astra","model":"gpt-6-astra","displayName":"GPT-6-Astra","description":"Most capable.","hidden":false,"isDefault":true,"defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"low","description":"Fast"},{"reasoningEffort":"medium","description":"Balanced"},{"reasoningEffort":"ultra","description":"Delegates"}]},{"id":"gpt-reserve","model":"gpt-reserve","displayName":"GPT-Reserve","description":"","hidden":true,"isDefault":false,"defaultReasoningEffort":"medium","supportedReasoningEfforts":[]}],"nextCursor":"p2"}}"#;
        let out = feed(&mut p, page1);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0]["method"], "model/list");
        assert_eq!(out[0]["params"], json!({ "cursor": "p2" }));
        let page2 = format!(r#"{{"id":{},"result":{{"data":[{{"id":"gpt-5.5","model":"gpt-5.5","displayName":"GPT-5.5","description":"Solid.","hidden":false,"isDefault":false,"defaultReasoningEffort":"high","supportedReasoningEfforts":[{{"reasoningEffort":"high","description":"Deep"}}]}}],"nextCursor":null}}}}"#, out[0]["id"]);
        assert!(feed(&mut p, &page2).is_empty());
        let (models, at) = live_models().expect("published");
        assert!(at > 0);
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert!(ids.contains(&"gpt-6-astra") && ids.contains(&"gpt-5.5"));
        assert!(!ids.contains(&"gpt-reserve"), "hidden models stay hidden");
        let astra = models.iter().find(|m| m.id == "gpt-6-astra").unwrap();
        assert_eq!(astra.label, "GPT-6-Astra");
        assert_eq!(astra.detail.as_deref(), Some("Most capable."));
        assert_eq!(astra.is_default, Some(true));
        assert_eq!(astra.efforts.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["low", "medium", "ultra"]);
        assert_eq!(astra.efforts[1].is_default, Some(true));
        assert_eq!(astra.efforts[1].detail.as_deref(), Some("Balanced"));
        assert_eq!(astra.efforts[0].is_default, None);
        assert_eq!(models.iter().find(|m| m.id == "gpt-5.5").unwrap().is_default, None);

        let caps = new(PathBuf::from("C:/nowhere/codex.cmd")).capabilities();
        assert_eq!(caps.models_source, ModelsSource::Catalogue);
        assert_eq!(caps.models.len(), models.len());
        assert_eq!(caps.checked_at, at);

        let mut second = request(ChatPermissionMode::Ask, Some("thr_1"));
        second.turn_id = "turn-B".into();
        let out = p.begin_turn(second, tx);
        assert!(out.iter().all(|o| o["method"] != "model/list"));
        assert!(models_from_list(&json!(null)).is_empty());
        assert!(models_from_list(&json!([{ "hidden": false }])).is_empty(), "a row without an id is no model");
    }

    #[test]
    fn the_real_executable_is_found_behind_the_npm_shim() {
        let root = std::env::temp_dir().join(format!("spale-codex-install-{}", crate::core::new_uuid()));
        let npm = root.join("npm");
        std::fs::create_dir_all(&npm).unwrap();
        let shim = npm.join("codex.cmd");
        std::fs::write(&shim, "@ECHO off\r\n").unwrap();
        assert_eq!(resolve_install(&shim), None, "a shim with nothing behind it is not an installation");
        let caps = new(shim.clone()).capabilities();
        assert!(!caps.installed);
        assert!(caps.reason.as_deref().unwrap().contains("no codex.exe behind it"), "{:?}", caps.reason);

        let (package, triple) = platform_package().expect("a Windows build");
        let pkg = npm.join("node_modules").join("@openai").join("codex");
        let bin = pkg.join("node_modules").join("@openai").join(package).join("vendor").join(triple).join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = bin.join("codex.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        let install = resolve_install(&shim).expect("the platform package's exe");
        assert_eq!(install.exe, exe);
        assert_eq!(install.package_root, Some(pkg.clone()));
        assert_eq!(resolve_install(&npm.join("codex")), Some(install.clone()), "the extensionless shim resolves the same");
        assert_eq!(resolve_install(&exe), Some(Install { exe: exe.clone(), package_root: None }), "an exe is taken as it is");
        let caps = new(shim).capabilities();
        assert!(caps.installed);
        assert_eq!(caps.modes, vec![ChatPermissionMode::Ask, ChatPermissionMode::AcceptEdits, ChatPermissionMode::FullAccess, ChatPermissionMode::ReadOnly]);
        assert!(!caps.supports_plan);
        assert!(caps.supports_resume);
        assert_eq!(caps.reason, None);

        let pnpm = root.join("pnpm");
        let pbin = pnpm.join("global").join("5").join("node_modules").join("@openai").join(package).join("vendor").join(triple).join("bin");
        std::fs::create_dir_all(&pbin).unwrap();
        std::fs::write(pbin.join("codex.exe"), b"MZ").unwrap();
        std::fs::write(pnpm.join("codex.cmd"), "x").unwrap();
        assert_eq!(resolve_install(&pnpm.join("codex.cmd")).map(|i| i.exe), Some(pbin.join("codex.exe")));

        let root = root.canonicalize().unwrap();
        assert!(root.starts_with(std::env::temp_dir().canonicalize().unwrap()));
        assert!(root.file_name().unwrap().to_string_lossy().starts_with("spale-codex-install-"));
        let _ = std::fs::remove_dir_all(root);

        let mut missing = new(PathBuf::from("C:/nowhere/at/all/codex.cmd"));
        assert_eq!(missing.capabilities().reason.as_deref(), Some("Codex is not installed on this computer."));
        let (tx, _rx) = mpsc::channel();
        let cfg = super::super::ChatThreadConfig { provider: "codex".into(), cwd: CWD.into(), model: None, effort: None, mode: ChatPermissionMode::Ask, plan: false };
        let err = missing
            .start_turn(TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t", native_id: None, turn_id: "u", text: "hi", cwd: Path::new(CWD) }, tx)
            .unwrap_err();
        assert_eq!(err, "Codex is not installed on this computer.");
        assert!(missing.cancel().is_err());
        assert!(missing.approve("x", "accept").is_err());
        missing.stop();
    }

    #[test]
    fn text_bounds_respect_char_boundaries() {
        assert_eq!(head("héllo", 2), "h…");
        assert_eq!(head("héllo", 3), "hé…");
        assert_eq!(head("abc", 3), "abc");
        assert_eq!(tail("héllo", 2), ("lo".into(), true));
        assert_eq!(tail("héllo", 4), ("llo".into(), true));
        assert_eq!(tail("abc", 5), ("abc".into(), false));
        assert_eq!(safe_id("n-req x/1"), "n-req-x-1");
        assert_eq!(rpc_id_key(&json!(7)), "7");
        assert_eq!(rpc_id_key(&json!("r")), "r");
    }
}
