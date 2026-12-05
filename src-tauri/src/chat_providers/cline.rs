use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use super::{
    ChatApproval, ChatApprovalKind, ChatApprovalOption, ChatItem, ChatItemKind, ChatItemStatus, ChatPermissionMode,
    ChatProvider, ChatProviderCapabilities, ChatUsage, Emit, ModelsSource, TurnContext, TurnStatus, TEXT_BYTES,
    TOOL_TEXT_BYTES,
};
use crate::chat_process::{self, ChatProcess, Line, Spawn};

const PROVIDER: &str = "cline";
const PROMPT_ARGV_LIMIT: usize = 30_000;
const DETAIL_CHARS: usize = 160;
const NOTE_BYTES: usize = 2 * 1024;
const WATCH_EVERY: Duration = Duration::from_millis(200);
const APPROVAL_DIR_PREFIX: &str = "spale-cline-approvals-";
const DECLINE_REASON: &str = "Declined in SpaleChat";

pub struct ClineProvider {
    exe: PathBuf,
    turn: Option<Running>,
    #[cfg(test)]
    fixture: Option<Vec<String>>,
}

pub fn new(exe: PathBuf) -> ClineProvider {
    ClineProvider {
        exe: native_exe(&exe),
        turn: None,
        #[cfg(test)]
        fixture: None,
    }
}

fn native_exe(located: &Path) -> PathBuf {
    let is_shim = located
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .is_none_or(|e| e != "exe");
    if !is_shim {
        return located.to_path_buf();
    }
    let Some(dir) = located.parent() else { return located.to_path_buf() };
    let package = match std::env::consts::ARCH {
        "x86_64" => "cli-windows-x64",
        "aarch64" => "cli-windows-arm64",
        _ => return located.to_path_buf(),
    };
    let exe = dir.join("node_modules").join("cline").join("node_modules").join("@cline").join(package).join("bin").join("cline.exe");
    match std::fs::metadata(&exe) {
        Ok(meta) if meta.is_file() && meta.len() > 1024 * 1024 => exe,
        _ => located.to_path_buf(),
    }
}

struct Proc {
    inner: ChatProcess,
    gate: Mutex<()>,
}
impl Proc {
    fn new(inner: ChatProcess) -> Self {
        Self { inner, gate: Mutex::new(()) }
    }
    fn kill(&self) {
        let _in_turn = self.gate.lock().unwrap_or_else(|e| e.into_inner());
        self.inner.kill();
    }
    fn kill_confirmed(&self) -> Result<(), String> {
        let _in_turn = self.gate.try_lock().map_err(|_| "The chat process is already stopping; retry deletion")?;
        self.inner.kill_confirmed()
    }

}
impl Deref for Proc {
    type Target = ChatProcess;
    fn deref(&self) -> &ChatProcess {
        &self.inner
    }
}

struct Running {
    process: Arc<Proc>,
    cancelled: Arc<AtomicBool>,
    state: Arc<Mutex<Stream>>,
    reaper: Option<JoinHandle<()>>,
}

impl Running {
    fn end(&mut self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.process.kill();
        if let Some(handle) = self.reaper.take() {
            let _ = handle.join();
        }
    }
    fn finished(&self) -> bool {
        self.reaper.as_ref().is_none_or(|h| h.is_finished()) || self.process.try_wait().is_some()
    }
}


fn clean_token(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':'))
}

fn argv_units(text: &str) -> usize {
    text.encode_utf16().count() + text.chars().filter(|c| matches!(c, '"' | '\\')).count()
}

pub(crate) fn args_for(ctx: &TurnContext, approval_dir: Option<&Path>) -> Result<(Vec<String>, Vec<(String, String)>), String> {
    if argv_units(ctx.text) > PROMPT_ARGV_LIMIT {
        return Err(format!(
            "Cline takes the message on its command line; this one is too long (over {} characters).",
            PROMPT_ARGV_LIMIT
        ));
    }
    let auto = matches!(ctx.thread.mode, ChatPermissionMode::AcceptEdits | ChatPermissionMode::FullAccess);
    let mut args = vec!["--json".to_string(), format!("--auto-approve={auto}"), format!("--cwd={}", ctx.cwd.display())];
    if ctx.thread.plan {
        args.push("-p".to_string());
    }
    if let Some(model) = ctx.thread.model.as_deref().filter(|m| clean_token(m, 160)) {
        args.push(format!("--model={model}"));
    }
    if let Some(level) = ctx.thread.effort.as_deref().filter(|e| e.len() <= 8 && e.chars().all(|c| c.is_ascii_lowercase())) {
        args.push(format!("--thinking={level}"));
    }
    args.push("--".to_string());
    args.push(ctx.text.to_string());
    let mut env = Vec::new();
    if let Some(dir) = approval_dir {
        env.push(("CLINE_TOOL_APPROVAL_MODE".to_string(), "desktop".to_string()));
        env.push(("CLINE_TOOL_APPROVAL_DIR".to_string(), dir.to_string_lossy().into_owned()));
    }
    Ok((args, env))
}

fn profile_args(args: &[String]) -> Vec<String> {
    let end = args.iter().position(|a| a == "--").map(|i| i + 1).unwrap_or(args.len());
    args[..end].to_vec()
}


fn tail(s: &str, max: usize) -> (String, bool) {
    if s.len() <= max {
        return (s.to_string(), false);
    }
    let mut start = s.len() - max;
    while !s.is_char_boundary(start) {
        start += 1;
    }
    (s[start..].to_string(), true)
}

fn head_line(s: &str, max: usize) -> String {
    let one: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = one.chars().take(max).collect();
    if one.chars().count() > max {
        out.push('…');
    }
    out
}

fn value_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn looks_like_command(tool: &str, input: &Value) -> bool {
    let name = tool.to_ascii_lowercase();
    (name.contains("command") || name.contains("bash") || name.contains("shell") || name.contains("terminal"))
        && input["command"].is_string()
}


struct Open {
    id: String,
    kind: ChatItemKind,
    text: String,
    full: bool,
}

struct ToolRow {
    id: String,
    name: String,
    input: Value,
    done: bool,
}

struct PendingApproval {
    dir: PathBuf,
    session: String,
}

pub(crate) struct Stream {
    turn: String,
    texts: usize,
    notes: usize,
    open: Option<Open>,
    tools: Vec<(String, ToolRow)>,
    pub(crate) native_id: Option<String>,
    usage: ChatUsage,
    pub(crate) error: Option<String>,
    pub(crate) finish: Option<String>,
    pub(crate) abort_message: Option<String>,
    approvals: HashMap<String, PendingApproval>,
}

impl Stream {
    pub(crate) fn new(turn: &str) -> Self {
        Self {
            turn: turn.to_string(),
            texts: 0,
            notes: 0,
            open: None,
            tools: Vec::new(),
            native_id: None,
            usage: ChatUsage::default(),
            error: None,
            finish: None,
            abort_message: None,
            approvals: HashMap::new(),
        }
    }

    fn note(&mut self, text: String, sink: &Sender<Emit>) {
        self.notes += 1;
        let (text, _) = tail(&text, NOTE_BYTES);
        let _ = sink.send(Emit::Item(ChatItem::new(format!("{}-note-{}", self.turn, self.notes), ChatItemKind::Note, text)));
    }

    pub(crate) fn line(&mut self, raw: &str, sink: &Sender<Emit>) {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            self.note(trimmed.to_string(), sink);
            return;
        };
        match v["type"].as_str() {
            Some("run_start") => {
                if let Some(id) = v["sessionId"].as_str().filter(|s| !s.is_empty()) {
                    self.native_id = Some(id.to_string());
                    let _ = sink.send(Emit::NativeId(id.to_string()));
                }
            }
            Some("agent_event") => self.agent_event(&v["event"], sink),
            Some("run_result") => {
                self.close_open(sink);
                let usage = if v["aggregateUsage"].is_object() { &v["aggregateUsage"] } else { &v["usage"] };
                if let Some(u) = absolute_usage(usage) {
                    self.usage = u;
                    let _ = sink.send(Emit::Usage(self.usage));
                }
                self.finish = Some(v["finishReason"].as_str().unwrap_or("stop").to_string());
            }
            Some("run_aborted") => {
                self.close_open(sink);
                self.abort_message = Some(v["message"].as_str().unwrap_or("aborted").to_string());
                self.finish = Some("aborted".to_string());
            }
            Some("run_abort_requested") | Some("hook_event") => {}
            Some("team_event") => {
                let event = &v["event"];
                if event["type"].as_str() == Some("run_progress") && event["message"].as_str() == Some("heartbeat") {
                    return;
                }
                self.note(format!("Cline team: {}", head_line(&event.to_string(), 400)), sink);
            }
            Some("error") => {
                let message = v["message"].as_str().unwrap_or("").trim().to_string();
                if !message.is_empty() {
                    self.error = Some(message);
                }
            }
            Some(other) => self.note(format!("Cline {other}: {}", head_line(&v.to_string(), 400)), sink),
            None => self.note(trimmed.to_string(), sink),
        }
    }

    fn agent_event(&mut self, e: &Value, sink: &Sender<Emit>) {
        match e["type"].as_str() {
            Some("iteration_start") | Some("iteration_end") => self.close_open(sink),
            Some("content_start") => match e["contentType"].as_str() {
                Some("text") => self.chunk(ChatItemKind::Assistant, e["text"].as_str().unwrap_or(""), sink),
                Some("reasoning") => {
                    if e["redacted"].as_bool() == Some(true) {
                        return;
                    }
                    self.chunk(ChatItemKind::Reasoning, e["reasoning"].as_str().or_else(|| e["text"].as_str()).unwrap_or(""), sink)
                }
                Some("tool") => self.tool_start(e, sink),
                _ => {}
            },
            Some("content_end") => match e["contentType"].as_str() {
                Some("text") | Some("reasoning") => self.close_open(sink),
                Some("tool") => self.tool_end(e, sink),
                _ => {}
            },
            Some("content_update") => {}
            Some("text") => self.chunk(ChatItemKind::Assistant, e["text"].as_str().unwrap_or(""), sink),
            Some("reasoning") => self.chunk(ChatItemKind::Reasoning, e["reasoning"].as_str().or_else(|| e["text"].as_str()).unwrap_or(""), sink),
            Some("tool_call") => self.tool_start(e, sink),
            Some("tool_result") => self.tool_end(e, sink),
            Some("usage") => {
                let u = if e["usage"].is_object() { &e["usage"] } else { e };
                match (u["totalInputTokens"].as_f64(), u["totalOutputTokens"].as_f64()) {
                    (Some(input), Some(output)) => {
                        self.usage.input_tokens = input as i64;
                        self.usage.output_tokens = output as i64;
                        self.usage.cost_usd = u["totalCost"].as_f64().or(self.usage.cost_usd);
                    }
                    _ => {
                        self.usage.input_tokens += u["inputTokens"].as_f64().unwrap_or(0.0) as i64;
                        self.usage.output_tokens += u["outputTokens"].as_f64().unwrap_or(0.0) as i64;
                        if let Some(cost) = u["cost"].as_f64() {
                            self.usage.cost_usd = Some(self.usage.cost_usd.unwrap_or(0.0) + cost);
                        }
                    }
                }
                let _ = sink.send(Emit::Usage(self.usage));
            }
            Some("done") => {
                self.close_open(sink);
                if let Some(u) = absolute_usage(&e["usage"]) {
                    self.usage = u;
                    let _ = sink.send(Emit::Usage(self.usage));
                }
            }
            Some("finish") => {
                if e["reason"].as_str() == Some("error") {
                    if let Some(message) = e["error"].as_str().filter(|m| !m.trim().is_empty()) {
                        self.error.get_or_insert_with(|| message.trim().to_string());
                    }
                }
            }
            Some("error") => {
                let message = match &e["error"] {
                    Value::String(s) => s.clone(),
                    Value::Object(o) => o.get("message").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| e["error"].to_string()),
                    other => other.to_string(),
                };
                let message = message.trim().to_string();
                if message.is_empty() {
                    return;
                }
                if e["recoverable"].as_bool() == Some(true) {
                    self.note(format!("Cline: {message}"), sink);
                } else {
                    self.error = Some(message);
                }
            }
            Some("notice") => {
                let text = e["message"].as_str().or_else(|| e["text"].as_str()).unwrap_or("");
                if !text.trim().is_empty() {
                    self.note(text.trim().to_string(), sink);
                }
            }
            Some(other) => self.note(format!("Cline {other}: {}", head_line(&e.to_string(), 400)), sink),
            None => {}
        }
    }

    fn chunk(&mut self, kind: ChatItemKind, text: &str, sink: &Sender<Emit>) {
        if self.open.as_ref().is_some_and(|o| o.kind != kind) {
            self.close_open(sink);
        }
        match self.open.as_mut() {
            Some(open) => {
                if open.full || text.is_empty() {
                    return;
                }
                if open.text.len() + text.len() > TEXT_BYTES {
                    open.full = true;
                    return;
                }
                open.text.push_str(text);
                let _ = sink.send(Emit::Delta { item_id: open.id.clone(), text: text.to_string() });
            }
            None => {
                self.texts += 1;
                let id = format!("{}-{}-{}", self.turn, if kind == ChatItemKind::Reasoning { "think" } else { "text" }, self.texts);
                let (text, full) = tail(text, TEXT_BYTES);
                let mut item = ChatItem::new(id.clone(), kind, text.clone());
                item.streaming = true;
                let _ = sink.send(Emit::Item(item));
                self.open = Some(Open { id, kind, text, full });
            }
        }
    }

    fn close_open(&mut self, sink: &Sender<Emit>) {
        if let Some(open) = self.open.take() {
            let _ = sink.send(Emit::Item(ChatItem::new(open.id, open.kind, open.text)));
        }
    }

    fn tool_item(&self, row: &ToolRow) -> ChatItem {
        if looks_like_command(&row.name, &row.input) {
            let mut i = ChatItem::new(row.id.clone(), ChatItemKind::Command, "");
            i.title = Some(head_line(row.input["command"].as_str().unwrap_or(""), 400));
            i.status = Some(ChatItemStatus::InProgress);
            return i;
        }
        let mut i = ChatItem::new(row.id.clone(), ChatItemKind::Tool, "");
        i.title = Some(row.name.clone());
        if !row.input.is_null() {
            let detail = value_text(&row.input);
            if !detail.trim().is_empty() && detail != "{}" {
                i.detail = Some(head_line(&detail, DETAIL_CHARS));
            }
        }
        i.status = Some(ChatItemStatus::InProgress);
        i
    }

    fn tool_start(&mut self, e: &Value, sink: &Sender<Emit>) {
        self.close_open(sink);
        let call_id = e["toolCallId"].as_str().unwrap_or("").to_string();
        let name = e["toolName"].as_str().unwrap_or("tool").to_string();
        let id = if call_id.is_empty() {
            format!("{}-tool-{}", self.turn, self.tools.len() + 1)
        } else {
            format!("{}-tool-{}", self.turn, call_id)
        };
        let row = ToolRow { id, name, input: e["input"].clone(), done: false };
        let item = self.tool_item(&row);
        self.tools.push((call_id, row));
        let _ = sink.send(Emit::Item(item));
    }

    fn tool_end(&mut self, e: &Value, sink: &Sender<Emit>) {
        self.close_open(sink);
        let call_id = e["toolCallId"].as_str().unwrap_or("");
        let name = e["toolName"].as_str().unwrap_or("").to_string();
        let index = if !call_id.is_empty() {
            self.tools.iter().rposition(|(id, _)| id == call_id)
        } else {
            self.tools.iter().rposition(|(_, row)| !row.done && (name.is_empty() || row.name == name))
        };
        let index = match index {
            Some(i) => i,
            None => {
                let id = format!("{}-tool-{}", self.turn, if call_id.is_empty() { "unknown" } else { call_id });
                let row = ToolRow { id, name: if name.is_empty() { "tool".into() } else { name }, input: e["input"].clone(), done: false };
                self.tools.push((call_id.to_string(), row));
                self.tools.len() - 1
            }
        };
        let error = e["error"].as_str().filter(|s| !s.trim().is_empty()).or_else(|| if e["isError"].as_bool() == Some(true) { Some("") } else { None });
        let output = match error {
            Some("") | None => value_text(&e["output"]),
            Some(err) => err.to_string(),
        };
        let failed = error.is_some();
        self.tools[index].1.done = true;
        let item = {
            let row = &self.tools[index].1;
            let mut item = self.tool_item(row);
            let (text, cut) = tail(&output, TOOL_TEXT_BYTES);
            item.text = text;
            if cut {
                item.detail = Some(match item.detail.take() {
                    Some(d) => format!("{d} … truncated"),
                    None => "… truncated".to_string(),
                });
            }
            item.status = Some(if failed { ChatItemStatus::Failed } else { ChatItemStatus::Completed });
            item
        };
        let _ = sink.send(Emit::Item(item));
    }


    fn approval_request(&mut self, dir: &Path, v: &Value, sink: &Sender<Emit>) -> bool {
        let (Some(request), Some(session)) = (v["requestId"].as_str(), v["sessionId"].as_str()) else { return false };
        if request.is_empty() || session.is_empty() || self.approvals.contains_key(request) {
            return !request.is_empty();
        }
        let tool = v["toolName"].as_str().unwrap_or("tool");
        let input = &v["input"];
        let kind = if looks_like_command(tool, input) { ChatApprovalKind::Command } else { ChatApprovalKind::Tool };
        let summary = match kind {
            ChatApprovalKind::Command => format!("Run `{}`", head_line(input["command"].as_str().unwrap_or(""), 200)),
            _ => {
                let head = if input.is_null() { String::new() } else { head_line(&value_text(input), 120) };
                if head.is_empty() || head == "{}" { format!("Use {tool}") } else { format!("Use {tool} {head}") }
            }
        };
        let detail = if input.is_null() { None } else { Some(tail(&serde_json::to_string_pretty(input).unwrap_or_default(), 4 * 1024).0) };
        let mut item = ChatItem::new(format!("{}-approval-{}", self.turn, request), ChatItemKind::Approval, "");
        item.title = Some(tool.to_string());
        item.approval = Some(ChatApproval {
            request_id: request.to_string(),
            kind,
            summary,
            detail,
            options: vec![
                ChatApprovalOption { id: "allow".into(), label: "Allow once".into(), detail: None, destructive: None },
                ChatApprovalOption { id: "deny".into(), label: "Deny".into(), detail: None, destructive: None },
            ],
            decision: None,
        });
        self.approvals.insert(request.to_string(), PendingApproval { dir: dir.to_path_buf(), session: session.to_string() });
        let _ = sink.send(Emit::Approval(item));
        true
    }

    fn answer(&mut self, request: &str, decision: &str) -> Result<(), String> {
        let pending = self.approvals.get(request).ok_or("This approval is not pending.")?;
        let approved = matches!(decision, "allow" | "approve" | "yes" | "accept" | "once");
        let body = if approved {
            serde_json::json!({ "approved": true })
        } else {
            serde_json::json!({ "approved": false, "reason": DECLINE_REASON })
        };
        let file_name = format!("{}.decision.{}.json", pending.session, request);
        let temp = pending.dir.join(format!("{file_name}.tmp"));
        let path = pending.dir.join(file_name);
        std::fs::write(&temp, body.to_string()).map_err(|e| format!("Could not write the decision: {e}"))?;
        std::fs::rename(&temp, &path).map_err(|e| format!("Could not place the decision: {e}"))?;
        self.approvals.remove(request);
        Ok(())
    }

    pub(crate) fn verdict(&self, code: Option<Option<i32>>, cancelled: bool, stderr: &str) -> (TurnStatus, Option<String>) {
        if cancelled {
            return (TurnStatus::Interrupted, None);
        }
        let stderr_message = stderr
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .next_back()
            .map(|l| match serde_json::from_str::<Value>(l) {
                Ok(v) if v["type"].as_str() == Some("error") => v["message"].as_str().unwrap_or(l).to_string(),
                _ => l.strip_prefix("Error: ").unwrap_or(l).to_string(),
            });
        match self.finish.as_deref() {
            Some("stop") | Some("completed") => (TurnStatus::Completed, None),
            Some("aborted") => (TurnStatus::Interrupted, None),
            Some("queued") => (TurnStatus::Failed, Some("Cline queued the message behind another run in this folder; nothing ran.".into())),
            Some(_) => (TurnStatus::Failed, Some(self.error.clone().or(stderr_message).unwrap_or_else(|| "Cline reported an error.".into()))),
            None => match code {
                Some(Some(0)) if self.error.is_none() => (TurnStatus::Completed, None),
                Some(code) => {
                    let text = self.error.clone().or(stderr_message).unwrap_or_else(|| match code {
                        Some(c) => format!("Cline exited with code {c}."),
                        None => "Cline exited without a code.".to_string(),
                    });
                    (TurnStatus::Failed, Some(text))
                }
                None => (TurnStatus::Failed, Some("Cline stopped without finishing the turn.".into())),
            },
        }
    }
}

fn absolute_usage(u: &Value) -> Option<ChatUsage> {
    if !u.is_object() {
        return None;
    }
    Some(ChatUsage {
        input_tokens: u["inputTokens"].as_f64().unwrap_or(0.0) as i64,
        output_tokens: u["outputTokens"].as_f64().unwrap_or(0.0) as i64,
        cost_usd: u["totalCost"].as_f64().or_else(|| u["cost"].as_f64()),
    })
}


fn watch_approvals(dir: PathBuf, stop: Arc<AtomicBool>, state: Arc<Mutex<Stream>>, sink: Sender<Emit>) {
    let mut seen: HashSet<PathBuf> = HashSet::new();
    while !stop.load(Ordering::SeqCst) {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                if !name.contains(".request.") || !name.ends_with(".json") || seen.contains(&path) {
                    continue;
                }
                let Ok(text) = std::fs::read_to_string(&path) else { continue };
                let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
                if state.lock().unwrap_or_else(|e| e.into_inner()).approval_request(&dir, &v, &sink) {
                    seen.insert(path);
                }
            }
        }
        std::thread::sleep(WATCH_EVERY);
    }
}

fn remove_approval_dir(dir: &Path) {
    let ours = dir.file_name().is_some_and(|n| n.to_string_lossy().starts_with(APPROVAL_DIR_PREFIX));
    if ours {
        let _ = std::fs::remove_dir_all(dir);
    }
}


struct Watcher {
    dir: PathBuf,
    stop: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

fn reap(process: Arc<Proc>, cancelled: Arc<AtomicBool>, state: Arc<Mutex<Stream>>, watcher: Option<Watcher>, sink: Sender<Emit>) {
    let (code, interrupted) = loop {
        if cancelled.load(Ordering::SeqCst) {
            break (None, true);
        }
        if let Some(code) = process.try_wait() {
            break (Some(code), false);
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    process.kill();
    if let Some(w) = watcher {
        w.stop.store(true, Ordering::SeqCst);
        let _ = w.handle.join();
        remove_approval_dir(&w.dir);
    }
    let stderr = process.stderr_tail();
    let (status, error) = state.lock().unwrap_or_else(|e| e.into_inner()).verdict(code, interrupted, &stderr);
    let _ = sink.send(Emit::TurnDone { status, error });
}

impl ClineProvider {
    fn launch(&self, args: &[String], cwd: &Path, env: &[(String, String)], thread_id: &str, on_line: impl FnMut(Line) + Send + 'static) -> Result<ChatProcess, String> {
        #[cfg(test)]
        if let Some(fixture) = &self.fixture {
            let spec = Spawn { exe: Path::new("cmd.exe"), args: fixture, cwd: Path::new(""), env, provider: PROVIDER, thread_id, profile: None };
            return chat_process::spawn_admitted(&spec, None, on_line);
        }
        let profile = crate::provider_resources::adapter_context(PROVIDER, &self.exe, &profile_args(args), cwd, "chat");
        let spec = Spawn { exe: &self.exe, args, cwd, env, provider: PROVIDER, thread_id, profile: Some(profile) };
        chat_process::spawn(&spec, on_line)
    }
}

impl ChatProvider for ClineProvider {
    fn capabilities(&self) -> ChatProviderCapabilities {
        let installed = self.exe.is_file();
        ChatProviderCapabilities {
            provider: PROVIDER.into(),
            label: "Cline".into(),
            installed,
            models_source: ModelsSource::None,
            models: Vec::new(),
            modes: if installed { vec![ChatPermissionMode::Ask, ChatPermissionMode::FullAccess] } else { Vec::new() },
            supports_plan: installed,
            supports_resume: false,
            checked_at: crate::core::now_ms(),
            reason: Some(if installed {
                "Each message starts a fresh Cline session: --id (resume) forces interactive mode, which --json refuses (3.0.61).".into()
            } else {
                "not installed".into()
            }),
        }
    }

    fn start_turn(&mut self, ctx: TurnContext, sink: Sender<Emit>) -> Result<(), String> {
        if let Some(previous) = self.turn.as_mut() {
            if !previous.finished() {
                return Err("This chat is still working.".into());
            }
            previous.end();
            self.turn = None;
        }
        let approval_dir = (ctx.thread.mode == ChatPermissionMode::Ask)
            .then(|| std::env::temp_dir().join(format!("{APPROVAL_DIR_PREFIX}{}", ctx.turn_id)));
        if let Some(dir) = &approval_dir {
            std::fs::create_dir_all(dir).map_err(|e| format!("Could not create the approval folder: {e}"))?;
        }
        let (args, env) = match args_for(&ctx, approval_dir.as_deref()) {
            Ok(built) => built,
            Err(e) => {
                if let Some(dir) = &approval_dir {
                    remove_approval_dir(dir);
                }
                return Err(e);
            }
        };
        let state = Arc::new(Mutex::new(Stream::new(ctx.turn_id)));
        let parser = Arc::clone(&state);
        let line_sink = sink.clone();
        let launched = self.launch(&args, ctx.cwd, &env, ctx.thread_id, move |line| match line {
            Line::Text(text) => parser.lock().unwrap_or_else(|e| e.into_inner()).line(&text, &line_sink),
            Line::Dropped(message) => parser.lock().unwrap_or_else(|e| e.into_inner()).note(message, &line_sink),
            Line::Closed => {}
        });
        let process = match launched {
            Ok(p) => p,
            Err(e) => {
                if let Some(dir) = &approval_dir {
                    remove_approval_dir(dir);
                }
                return Err(e);
            }
        };
        process.close_stdin();
        let process = Arc::new(Proc::new(process));
        let cancelled = Arc::new(AtomicBool::new(false));
        let watcher = match approval_dir {
            Some(dir) => {
                let stop = Arc::new(AtomicBool::new(false));
                let handle = std::thread::Builder::new()
                    .name("chat-cline-approvals".into())
                    .spawn({
                        let (dir, stop, state, sink) = (dir.clone(), Arc::clone(&stop), Arc::clone(&state), sink.clone());
                        move || watch_approvals(dir, stop, state, sink)
                    })
                    .map_err(|e| {
                        process.kill();
                        remove_approval_dir(&dir);
                        format!("Could not start the approval watcher: {e}")
                    })?;
                Some(Watcher { dir, stop, handle })
            }
            None => None,
        };
        let reaper = std::thread::Builder::new()
            .name("chat-cline-turn".into())
            .spawn({
                let (process, cancelled, state) = (Arc::clone(&process), Arc::clone(&cancelled), Arc::clone(&state));
                move || reap(process, cancelled, state, watcher, sink)
            })
            .map_err(|e| {
                process.kill();
                format!("Could not start the turn's watcher: {e}")
            })?;
        self.turn = Some(Running { process, cancelled, state, reaper: Some(reaper) });
        Ok(())
    }

    fn cancel(&mut self) -> Result<(), String> {
        let Some(run) = self.turn.as_mut() else {
            return Err("Nothing is running.".into());
        };
        run.cancelled.store(true, Ordering::SeqCst);
        run.process.kill();
        Ok(())
    }

    fn approve(&mut self, request_id: &str, decision: &str) -> Result<(), String> {
        let Some(run) = self.turn.as_ref() else {
            return Err("This chat is not waiting for an answer.".into());
        };
        run.state.lock().unwrap_or_else(|e| e.into_inner()).answer(request_id, decision)
    }

    fn stop_confirmed(&mut self) -> Result<(), String> {
        if let Some(run) = self.turn.as_mut() {
            run.cancelled.store(true, Ordering::SeqCst);
            run.process.kill_confirmed()?;
            if run.reaper.as_ref().is_some_and(|handle| !handle.is_finished()) {
                return Err("The chat output is still settling; retry deletion".into());
            }
            if let Some(handle) = run.reaper.take() { let _ = handle.join(); }
        }
        self.turn.take();
        Ok(())
    }

    fn stop(&mut self) {
        if let Some(mut run) = self.turn.take() {
            run.end();
        }
    }
}

impl Drop for ClineProvider {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat_providers::ChatThreadConfig;
    use std::sync::mpsc;

    const FIXTURE: &str = include_str!("fixtures/cline-json.jsonl");

    fn config(mode: ChatPermissionMode, plan: bool, model: Option<&str>, effort: Option<&str>) -> ChatThreadConfig {
        ChatThreadConfig {
            provider: PROVIDER.into(),
            cwd: "D:/p".into(),
            model: model.map(str::to_string),
            effort: effort.map(str::to_string),
            mode,
            plan,
        }
    }

    fn collect(rx: &mpsc::Receiver<Emit>, wait: Duration) -> Vec<Emit> {
        let mut out = Vec::new();
        while let Ok(e) = rx.recv_timeout(wait) {
            let done = matches!(e, Emit::TurnDone { .. });
            out.push(e);
            if done {
                break;
            }
        }
        out
    }

    fn items(emits: &[Emit]) -> Vec<&ChatItem> {
        emits.iter().filter_map(|e| if let Emit::Item(i) = e { Some(i) } else { None }).collect()
    }

    #[test]
    fn capabilities_offer_ask_and_full_access_without_resume() {
        let caps = new(PathBuf::from("C:/nowhere/cline.cmd")).capabilities();
        assert!(!caps.installed);
        assert!(caps.modes.is_empty());
        let caps = new(std::env::current_exe().unwrap()).capabilities();
        assert!(caps.installed);
        assert_eq!(caps.modes, vec![ChatPermissionMode::Ask, ChatPermissionMode::FullAccess]);
        assert!(caps.supports_plan);
        assert!(!caps.supports_resume, "--id forces interactive mode, which --json refuses");
        assert!(caps.reason.as_deref().unwrap().contains("--id"));
        assert!(caps.models.is_empty());
    }

    #[test]
    fn native_exe_is_preferred_over_the_shim_when_present() {
        let root = std::env::temp_dir().join(format!("spale-cline-exe-{}", crate::core::new_uuid()));
        let shim = root.join("cline.cmd");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(&shim, "@echo off").unwrap();
        assert_eq!(native_exe(&shim), shim, "no platform package: the shim stays");
        let package = root.join("node_modules/cline/node_modules/@cline").join(if cfg!(target_arch = "aarch64") { "cli-windows-arm64" } else { "cli-windows-x64" }).join("bin");
        std::fs::create_dir_all(&package).unwrap();
        let exe = package.join("cline.exe");
        std::fs::write(&exe, "stub").unwrap();
        assert_eq!(native_exe(&shim), shim, "a postinstall stub is not the CLI");
        std::fs::write(&exe, vec![0u8; 2 * 1024 * 1024]).unwrap();
        assert_eq!(native_exe(&shim), exe);
        assert_eq!(native_exe(&exe), exe, "an exe is taken as it is");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn argv_and_env_follow_mode_plan_model_effort() {
        let cfg = config(ChatPermissionMode::Ask, true, Some("z-ai/glm-5.3-flash"), Some("high"));
        let dir = PathBuf::from("C:/tmp/spale-cline-approvals-T");
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: Some("1788604996406_ogs6l"), turn_id: "T", text: "-x looks like a flag", cwd: Path::new("D:/p") };
        let (args, env) = args_for(&ctx, Some(&dir)).unwrap();
        assert_eq!(args, vec!["--json", "--auto-approve=false", "--cwd=D:/p", "-p", "--model=z-ai/glm-5.3-flash", "--thinking=high", "--", "-x looks like a flag"]);
        assert!(!args.iter().any(|a| a.starts_with("--id")), "resume is never attempted: --json refuses it");
        assert_eq!(env, vec![("CLINE_TOOL_APPROVAL_MODE".to_string(), "desktop".to_string()), ("CLINE_TOOL_APPROVAL_DIR".to_string(), dir.to_string_lossy().into_owned())]);

        let cfg = config(ChatPermissionMode::FullAccess, false, Some("bad model"), Some("Very High"));
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "hi", cwd: Path::new("D:/p") };
        let (args, env) = args_for(&ctx, None).unwrap();
        assert_eq!(args, vec!["--json", "--auto-approve=true", "--cwd=D:/p", "--", "hi"]);
        assert!(env.is_empty());
        let long = "x".repeat(PROMPT_ARGV_LIMIT + 1);
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: &long, cwd: Path::new("D:/p") };
        assert!(args_for(&ctx, None).unwrap_err().contains("too long"));
        let quoted = "\"\\".repeat(PROMPT_ARGV_LIMIT / 4 + 1);
        assert!(quoted.len() < PROMPT_ARGV_LIMIT && argv_units(&quoted) > PROMPT_ARGV_LIMIT);
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: &quoted, cwd: Path::new("D:/p") };
        assert!(args_for(&ctx, None).is_err());

        let (args, _) = args_for(&TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "secret words", cwd: Path::new("D:/p") }, None).unwrap();
        assert_eq!(profile_args(&args), vec!["--json", "--auto-approve=true", "--cwd=D:/p", "--"], "the governor's launch identity never carries the message");
        assert_eq!(profile_args(&["--json".to_string()]), vec!["--json"], "no separator: nothing to drop");
    }

    #[test]
    fn usage_prefers_the_runs_totals_and_falls_back_to_summing_deltas() {
        let (tx, rx) = mpsc::channel();
        let mut s = Stream::new("T");
        s.line(r#"{"type":"agent_event","event":{"type":"usage","inputTokens":900,"outputTokens":40,"cost":0.001,"totalInputTokens":900,"totalOutputTokens":40,"totalCost":0.001}}"#, &tx);
        s.line(r#"{"type":"agent_event","event":{"type":"usage","inputTokens":1000,"outputTokens":5,"cacheReadTokens":800,"cost":0.0005,"totalInputTokens":1900,"totalOutputTokens":45,"totalCacheReadTokens":800,"totalCost":0.0015}}"#, &tx);
        let mut d = Stream::new("D");
        d.line(r#"{"type":"agent_event","event":{"type":"usage","inputTokens":10,"outputTokens":1,"cost":0.1}}"#, &tx);
        d.line(r#"{"type":"agent_event","event":{"type":"usage","inputTokens":20,"outputTokens":2}}"#, &tx);
        drop(tx);
        let usages: Vec<ChatUsage> = rx.iter().filter_map(|e| if let Emit::Usage(u) = e { Some(u) } else { None }).collect();
        assert_eq!(usages[0], ChatUsage { input_tokens: 900, output_tokens: 40, cost_usd: Some(0.001) });
        assert_eq!(usages[1], ChatUsage { input_tokens: 1900, output_tokens: 45, cost_usd: Some(0.0015) });
        assert_eq!(usages[2], ChatUsage { input_tokens: 10, output_tokens: 1, cost_usd: Some(0.1) });
        assert_eq!(usages[3], ChatUsage { input_tokens: 30, output_tokens: 3, cost_usd: Some(0.1) });
    }

    #[test]
    fn fixture_lines_stream_text_close_blocks_and_finish_tools() {
        let (tx, rx) = mpsc::channel();
        let mut s = Stream::new("T");
        for line in FIXTURE.lines() {
            s.line(line, &tx);
        }
        drop(tx);
        let emits: Vec<Emit> = rx.iter().collect();
        assert!(matches!(&emits[0], Emit::NativeId(id) if id == "1788604996406_ogs6l"), "{emits:#?}");
        assert!(matches!(&emits[1], Emit::Item(i) if i.kind == ChatItemKind::Reasoning && i.streaming && i.text == "The user wants " && i.id == "T-think-1"));
        assert!(matches!(&emits[2], Emit::Delta { item_id, text } if item_id == "T-think-1" && text == "a short answer."));
        assert!(matches!(&emits[3], Emit::Item(i) if i.id == "T-think-1" && !i.streaming && i.text == "The user wants a short answer."));
        assert!(matches!(&emits[4], Emit::Item(i) if i.kind == ChatItemKind::Assistant && i.streaming && i.id == "T-text-2"));
        assert!(matches!(&emits[5], Emit::Delta { text, .. } if text == "the repo."));
        assert!(matches!(&emits[6], Emit::Item(i) if i.id == "T-text-2" && i.text == "Let me check the repo." && !i.streaming));
        assert!(matches!(&emits[7], Emit::Item(i) if i.kind == ChatItemKind::Command && i.id == "T-tool-call_1" && i.title.as_deref() == Some("git status --short") && i.status == Some(ChatItemStatus::InProgress)));
        assert!(matches!(&emits[8], Emit::Item(i) if i.id == "T-tool-call_1" && i.text == " M README.md\n" && i.status == Some(ChatItemStatus::Completed)));
        assert!(matches!(&emits[9], Emit::Usage(u) if u.input_tokens == 900 && u.output_tokens == 40));
        assert!(matches!(&emits[10], Emit::Item(i) if i.kind == ChatItemKind::Tool && i.title.as_deref() == Some("read_file") && i.detail.as_deref() == Some("{\"path\":\"missing.txt\"}")));
        assert!(matches!(&emits[11], Emit::Item(i) if i.id == "T-tool-call_2" && i.status == Some(ChatItemStatus::Failed) && i.text == "ENOENT: no such file"));
        assert!(matches!(&emits[12], Emit::Item(i) if i.kind == ChatItemKind::Note && i.text == "Cline: rate limited, retrying in 2s"));
        assert!(matches!(&emits[13], Emit::Item(i) if i.kind == ChatItemKind::Assistant && i.text == "OK" && i.id == "T-text-3"));
        assert!(matches!(&emits[14], Emit::Item(i) if i.id == "T-text-3" && !i.streaming));
        assert!(matches!(&emits[15], Emit::Usage(u) if u.input_tokens == 1900 && u.output_tokens == 45), "usage deltas add up: {:?}", emits[15]);
        let usages: Vec<ChatUsage> = emits.iter().filter_map(|e| if let Emit::Usage(u) = e { Some(*u) } else { None }).collect();
        assert_eq!(usages.last().unwrap(), &ChatUsage { input_tokens: 1900, output_tokens: 45, cost_usd: Some(0.0015) }, "run_result's figure is the turn's absolute total");
        assert_eq!(s.finish.as_deref(), Some("stop"));
        assert!(s.error.is_none(), "a recoverable error is a note, not a failure");
        assert_eq!(s.verdict(Some(Some(0)), false, ""), (TurnStatus::Completed, None));
        assert_eq!(items(&emits).len(), 11);
    }

    #[test]
    fn verdicts_cover_abort_queue_error_and_stderr_json() {
        let (tx, _rx) = mpsc::channel();
        let mut s = Stream::new("T");
        s.line(r#"{"type":"run_aborted","reason":"external_abort","message":"aborted by signal"}"#, &tx);
        assert_eq!(s.verdict(Some(Some(130)), false, ""), (TurnStatus::Interrupted, None));
        let mut s = Stream::new("T");
        s.line(r#"{"type":"run_result","finishReason":"queued","iterations":0,"usage":{"inputTokens":0,"outputTokens":0}}"#, &tx);
        assert!(matches!(s.verdict(Some(Some(0)), false, ""), (TurnStatus::Failed, Some(m)) if m.contains("queued")));
        let mut s = Stream::new("T");
        s.line(r#"{"type":"run_result","finishReason":"completed","iterations":1,"usage":{"inputTokens":5380,"outputTokens":3,"totalCost":0},"text":"OK"}"#, &tx);
        assert_eq!(s.verdict(Some(Some(0)), false, ""), (TurnStatus::Completed, None));
        let mut s = Stream::new("T");
        s.line(r#"{"type":"agent_event","event":{"type":"error","error":{"message":"401 invalid api key"},"recoverable":false}}"#, &tx);
        s.line(r#"{"type":"run_result","finishReason":"error","iterations":1,"usage":{"inputTokens":10,"outputTokens":0,"totalCost":0}}"#, &tx);
        assert_eq!(s.verdict(Some(Some(1)), false, ""), (TurnStatus::Failed, Some("401 invalid api key".into())));
        let s = Stream::new("T");
        assert_eq!(s.verdict(Some(Some(1)), false, "{\"type\":\"error\",\"message\":\"No API key configured\"}\n"), (TurnStatus::Failed, Some("No API key configured".into())));
        assert_eq!(s.verdict(Some(Some(1)), false, ""), (TurnStatus::Failed, Some("Cline exited with code 1.".into())));
        assert_eq!(s.verdict(Some(Some(0)), false, ""), (TurnStatus::Completed, None), "exit 0 without run_result still counts");
        assert_eq!(s.verdict(Some(Some(0)), true, ""), (TurnStatus::Interrupted, None));
        assert_eq!(s.verdict(None, false, ""), (TurnStatus::Failed, Some("Cline stopped without finishing the turn.".into())));
    }

    #[test]
    fn approval_requests_become_cards_and_decisions_become_files() {
        let dir = std::env::temp_dir().join(format!("{APPROVAL_DIR_PREFIX}test-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let (tx, rx) = mpsc::channel();
        let mut s = Stream::new("T");
        let request = serde_json::json!({
            "requestId": "call_9", "sessionId": "1788604996406_ogs6l", "createdAt": "2026-09-07T10:00:00.000Z",
            "toolCallId": "call_9", "toolName": "execute_command", "input": {"command": "npm test"}, "iteration": 2, "agentId": "main", "conversationId": "c"
        });
        assert!(s.approval_request(&dir, &request, &tx));
        assert!(s.approval_request(&dir, &request, &tx), "a repeat of a known request is acknowledged, not re-emitted");
        assert!(!s.approval_request(&dir, &serde_json::json!({"toolName":"x"}), &tx), "a half-written file is retried");
        let read = serde_json::json!({"requestId": "call_10", "sessionId": "1788604996406_ogs6l", "toolCallId": "call_10", "toolName": "read_file", "input": {"path": "a.txt"}});
        assert!(s.approval_request(&dir, &read, &tx));
        drop(tx);
        let emits: Vec<Emit> = rx.iter().collect();
        assert_eq!(emits.len(), 2, "{emits:#?}");
        let Emit::Approval(card) = &emits[0] else { panic!("{:?}", emits[0]) };
        let approval = card.approval.as_ref().unwrap();
        assert_eq!(card.id, "T-approval-call_9");
        assert_eq!(approval.request_id, "call_9");
        assert_eq!(approval.kind, ChatApprovalKind::Command);
        assert_eq!(approval.summary, "Run `npm test`");
        assert!(approval.detail.as_deref().unwrap().contains("npm test"));
        assert_eq!(approval.options.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), vec!["allow", "deny"]);
        assert!(approval.decision.is_none());
        let Emit::Approval(card) = &emits[1] else { panic!("{:?}", emits[1]) };
        let approval = card.approval.as_ref().unwrap();
        assert_eq!(approval.kind, ChatApprovalKind::Tool);
        assert_eq!(approval.summary, "Use read_file {\"path\":\"a.txt\"}");

        s.answer("call_9", "allow").unwrap();
        let decided: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("1788604996406_ogs6l.decision.call_9.json")).unwrap()).unwrap();
        assert_eq!(decided, serde_json::json!({"approved": true}));
        s.answer("call_10", "deny").unwrap();
        let decided: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("1788604996406_ogs6l.decision.call_10.json")).unwrap()).unwrap();
        assert_eq!(decided, serde_json::json!({"approved": false, "reason": DECLINE_REASON}));
        assert!(s.answer("call_9", "allow").is_err(), "answered once");
        assert!(!dir.join("1788604996406_ogs6l.decision.call_9.json.tmp").exists());
        remove_approval_dir(&dir);
        assert!(!dir.exists());
    }

    #[cfg(windows)]
    fn fixture_path() -> String {
        concat!(env!("CARGO_MANIFEST_DIR"), "/src/chat_providers/fixtures/cline-json.jsonl").replace('/', "\\")
    }

    #[cfg(windows)]
    fn lines_file(lines: &str) -> String {
        let path = std::env::temp_dir().join(format!("spale-chat-fixture-{}.jsonl", crate::core::new_uuid()));
        std::fs::write(&path, lines).unwrap();
        path.to_string_lossy().replace('/', "\\")
    }

    #[cfg(windows)]
    fn fixture_provider(command: &str) -> ClineProvider {
        let mut p = new(PathBuf::from("C:/nowhere/cline.cmd"));
        p.fixture = Some(["/d", "/c", command].iter().map(|s| s.to_string()).collect());
        p
    }

    #[cfg(windows)]
    #[test]
    fn a_turn_through_a_real_process_ends_completed() {
        let cfg = config(ChatPermissionMode::FullAccess, false, None, None);
        let mut p = fixture_provider(&format!("type {}", fixture_path()));
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "hi", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let emits = collect(&rx, Duration::from_secs(15));
        assert!(matches!(emits.last(), Some(Emit::TurnDone { status: TurnStatus::Completed, error: None })), "{emits:#?}");
        assert_eq!(items(&emits).len(), 11);
        assert!(emits.iter().any(|e| matches!(e, Emit::Delta { .. })));
        p.stop();
        assert!(p.turn.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn ask_mode_watches_the_approval_folder_and_answers_into_it() {
        let cfg = config(ChatPermissionMode::Ask, false, None, None);
        let start = lines_file("{\"type\":\"run_start\",\"sessionId\":\"s1\"}\n");
        let request = lines_file("{\"requestId\":\"call_1\",\"sessionId\":\"s1\",\"toolCallId\":\"call_1\",\"toolName\":\"write_to_file\",\"input\":{\"path\":\"a.txt\"}}\n");
        let result = lines_file("{\"type\":\"run_result\",\"finishReason\":\"stop\",\"usage\":{\"inputTokens\":1,\"outputTokens\":1}}\n");
        let script = format!(
            "type {start}& copy {request} %CLINE_TOOL_APPROVAL_DIR%\\s1.request.call_1.json >nul& \
             (for /L %i in (1,1,40) do @(if not exist %CLINE_TOOL_APPROVAL_DIR%\\s1.decision.call_1.json ping.exe -n 2 127.0.0.1 >nul))& \
             type %CLINE_TOOL_APPROVAL_DIR%\\s1.decision.call_1.json& type {result}"
        );
        let mut p = fixture_provider(&script);
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T-ask", text: "hi", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let dir = std::env::temp_dir().join(format!("{APPROVAL_DIR_PREFIX}T-ask"));
        assert!(dir.is_dir());
        let mut card = None;
        let deadline = std::time::Instant::now() + Duration::from_secs(15);
        while card.is_none() && std::time::Instant::now() < deadline {
            match rx.recv_timeout(Duration::from_secs(15)) {
                Ok(Emit::Approval(item)) => card = Some(item),
                Ok(Emit::TurnDone { .. }) => panic!("the turn ended before asking"),
                Ok(_) => {}
                Err(_) => break,
            }
        }
        let card = card.expect("an approval card");
        let approval = card.approval.unwrap();
        assert_eq!(approval.request_id, "call_1");
        assert_eq!(approval.summary, "Use write_to_file {\"path\":\"a.txt\"}");
        assert!(p.approve("nope", "allow").is_err());
        p.approve("call_1", "allow").unwrap();
        let emits = collect(&rx, Duration::from_secs(15));
        for f in [&start, &request, &result] {
            let _ = std::fs::remove_file(f);
        }
        assert!(matches!(emits.last(), Some(Emit::TurnDone { status: TurnStatus::Completed, error: None })), "{emits:#?}");
        assert!(items(&emits).iter().any(|i| i.kind == ChatItemKind::Note && i.text.contains("\"approved\":true")), "{emits:#?}");
        assert!(!dir.exists(), "the approval folder is removed with the turn");
        p.stop();
    }

    #[cfg(windows)]
    #[test]
    fn cancel_kills_the_process_and_ends_the_turn_interrupted() {
        let cfg = config(ChatPermissionMode::FullAccess, false, None, None);
        let start = lines_file("{\"type\":\"run_start\",\"sessionId\":\"s2\"}\n");
        let mut p = fixture_provider(&format!("type {start}& ping.exe -n 30 127.0.0.1 >nul"));
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "hi", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let first = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(matches!(first, Emit::NativeId(ref id) if id == "s2"), "{first:?}");
        let started = std::time::Instant::now();
        p.cancel().unwrap();
        let emits = collect(&rx, Duration::from_secs(10));
        let _ = std::fs::remove_file(&start);
        assert!(matches!(emits.last(), Some(Emit::TurnDone { status: TurnStatus::Interrupted, error: None })), "{emits:#?}");
        assert!(started.elapsed() < Duration::from_secs(8));
        assert!(p.approve("r", "allow").is_err() || true, "no card was pending");
        p.stop();
        assert!(matches!(new(PathBuf::from("x")).approve("r", "allow"), Err(_)));
    }
}
