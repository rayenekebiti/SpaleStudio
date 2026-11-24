use serde_json::Value;
use std::collections::HashSet;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use super::{
    ChatItem, ChatItemKind, ChatItemStatus, ChatPermissionMode, ChatProvider, ChatProviderCapabilities, ChatUsage, Emit,
    ModelsSource, TurnContext, TurnStatus, TEXT_BYTES, TOOL_TEXT_BYTES,
};
use crate::chat_process::{self, ChatProcess, Line, Spawn};

const PROVIDER: &str = "opencode";
pub(crate) const READ_ONLY_PERMISSION: &str =
    r#"{"*":"deny","read":"allow","glob":"allow","grep":"allow","list":"allow","todowrite":"allow","todoread":"allow"}"#;
const DETAIL_CHARS: usize = 160;
const NOTE_BYTES: usize = 2 * 1024;

pub struct OpencodeProvider {
    exe: PathBuf,
    turn: Option<Running>,
    #[cfg(test)]
    fixture: Option<Vec<String>>,
}

pub fn new(exe: PathBuf) -> OpencodeProvider {
    OpencodeProvider {
        exe,
        turn: None,
        #[cfg(test)]
        fixture: None,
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
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '~'))
}

pub(crate) fn args_for(ctx: &TurnContext) -> (Vec<String>, Vec<(String, String)>) {
    let mut args = vec![
        "run".to_string(),
        "--format=json".to_string(),
        "--thinking".to_string(),
        format!("--dir={}", ctx.cwd.display()),
    ];
    if let Some(id) = ctx.native_id.filter(|id| clean_token(id, 128)) {
        args.push(format!("--session={id}"));
    }
    if let Some(model) = ctx.thread.model.as_deref().filter(|m| clean_token(m, 160) && m.contains('/')) {
        args.push(format!("--model={model}"));
    }
    if let Some(variant) = ctx.thread.effort.as_deref().filter(|e| clean_token(e, 32)) {
        args.push(format!("--variant={variant}"));
    }
    if ctx.thread.plan {
        args.push("--agent=plan".to_string());
    }
    let mut env = Vec::new();
    match ctx.thread.mode {
        ChatPermissionMode::ReadOnly => env.push(("OPENCODE_PERMISSION".to_string(), READ_ONLY_PERMISSION.to_string())),
        ChatPermissionMode::FullAccess => args.push("--auto".to_string()),
        ChatPermissionMode::AcceptEdits | ChatPermissionMode::Ask => {}
    }
    (args, env)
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


pub(crate) struct Stream {
    turn: String,
    prompt: String,
    assistant_messages: HashSet<String>,
    notes: usize,
    pub(crate) native_id: Option<String>,
    usage: ChatUsage,
    pub(crate) error: Option<String>,
}

impl Stream {
    pub(crate) fn new(turn: &str, prompt: &str) -> Self {
        Self {
            turn: turn.to_string(),
            prompt: prompt.trim().to_string(),
            assistant_messages: HashSet::new(),
            notes: 0,
            native_id: None,
            usage: ChatUsage::default(),
            error: None,
        }
    }

    fn mark_assistant(&mut self, part: &Value) {
        if let Some(message) = part["messageID"].as_str().filter(|m| !m.is_empty()) {
            self.assistant_messages.insert(message.to_string());
        }
    }

    fn is_echo(&self, part: &Value, text: &str) -> bool {
        text.trim() == self.prompt && !part["messageID"].as_str().is_some_and(|m| self.assistant_messages.contains(m))
    }

    fn note(&mut self, text: String, sink: &Sender<Emit>) {
        self.notes += 1;
        let (text, _) = tail(&text, NOTE_BYTES);
        let _ = sink.send(Emit::Item(ChatItem::new(format!("{}-note-{}", self.turn, self.notes), ChatItemKind::Note, text)));
    }

    fn item_id(&self, part: &Value, fallback: &str) -> String {
        match part["id"].as_str().filter(|s| !s.is_empty()) {
            Some(id) => format!("oc-{id}"),
            None => format!("{}-{}", self.turn, fallback),
        }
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
        if self.native_id.is_none() {
            if let Some(id) = v["sessionID"].as_str().filter(|s| !s.is_empty()) {
                self.native_id = Some(id.to_string());
                let _ = sink.send(Emit::NativeId(id.to_string()));
            }
        }
        let part = &v["part"];
        match v["type"].as_str() {
            Some("text") => {
                if part["ignored"].as_bool() == Some(true) {
                    return;
                }
                let text = part["text"].as_str().unwrap_or("");
                if text.trim().is_empty() || self.is_echo(part, text) {
                    return;
                }
                let (text, _) = tail(text, TEXT_BYTES);
                let _ = sink.send(Emit::Item(ChatItem::new(self.item_id(part, "text"), ChatItemKind::Assistant, text)));
            }
            Some("reasoning") => {
                self.mark_assistant(part);
                let text = part["text"].as_str().unwrap_or("");
                if text.trim().is_empty() {
                    return;
                }
                let (text, _) = tail(text, TEXT_BYTES);
                let _ = sink.send(Emit::Item(ChatItem::new(self.item_id(part, "reasoning"), ChatItemKind::Reasoning, text)));
            }
            Some("tool_use") => {
                self.mark_assistant(part);
                self.tool(part, sink)
            }
            Some("step_start") => self.mark_assistant(part),
            Some("step_finish") => {
                self.mark_assistant(part);
                let tokens = &part["tokens"];
                self.usage.input_tokens += tokens["input"].as_f64().unwrap_or(0.0) as i64;
                self.usage.output_tokens += tokens["output"].as_f64().unwrap_or(0.0) as i64;
                if let Some(cost) = part["cost"].as_f64() {
                    self.usage.cost_usd = Some(self.usage.cost_usd.unwrap_or(0.0) + cost);
                }
                let _ = sink.send(Emit::Usage(self.usage));
            }
            Some("error") => {
                let e = &v["error"];
                let message = e["data"]["message"]
                    .as_str()
                    .or_else(|| e["message"].as_str())
                    .or_else(|| e["name"].as_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| if e.is_string() { e.as_str().unwrap_or("").to_string() } else { e.to_string() });
                let (message, _) = tail(message.trim(), NOTE_BYTES);
                if !message.is_empty() {
                    self.error = Some(message);
                }
            }
            Some(other) => self.note(format!("OpenCode {other}: {}", head_line(&v.to_string(), 400)), sink),
            None => self.note(trimmed.to_string(), sink),
        }
    }

    fn tool(&mut self, part: &Value, sink: &Sender<Emit>) {
        let tool = part["tool"].as_str().unwrap_or("tool");
        let state = &part["state"];
        let input = &state["input"];
        let failed = state["status"].as_str() == Some("error");
        let output = if failed { state["error"].as_str().unwrap_or("") } else { state["output"].as_str().unwrap_or("") };
        let id = self.item_id(part, &format!("tool-{}", part["callID"].as_str().unwrap_or("?")));
        let command = (tool == "bash").then(|| input["command"].as_str()).flatten();
        let mut item = match command {
            Some(cmd) => {
                let mut i = ChatItem::new(id, ChatItemKind::Command, "");
                i.title = Some(head_line(cmd, 400));
                if let Some(description) = input["description"].as_str().filter(|d| !d.trim().is_empty()) {
                    i.detail = Some(head_line(description, DETAIL_CHARS));
                }
                i.exit_code = state["metadata"]["exit"].as_i64().map(|c| c as i32);
                i
            }
            None => {
                let mut i = ChatItem::new(id, ChatItemKind::Tool, "");
                i.title = Some(tool.to_string());
                let detail = match state["title"].as_str().filter(|t| !t.trim().is_empty()) {
                    Some(title) => title.to_string(),
                    None if input.is_object() && !input.as_object().is_some_and(|o| o.is_empty()) => input.to_string(),
                    None => String::new(),
                };
                if !detail.is_empty() {
                    i.detail = Some(head_line(&detail, DETAIL_CHARS));
                }
                i
            }
        };
        let (text, cut) = tail(output, TOOL_TEXT_BYTES);
        item.text = text;
        if cut {
            item.detail = Some(match item.detail.take() {
                Some(d) => format!("{d} … truncated"),
                None => "… truncated".to_string(),
            });
        }
        item.status = Some(if failed { ChatItemStatus::Failed } else { ChatItemStatus::Completed });
        let _ = sink.send(Emit::Item(item));
    }

    pub(crate) fn verdict(&self, code: Option<Option<i32>>, cancelled: bool, stderr: &str) -> (TurnStatus, Option<String>) {
        if cancelled {
            return (TurnStatus::Interrupted, None);
        }
        if let Some(error) = &self.error {
            return (TurnStatus::Failed, Some(error.clone()));
        }
        match code {
            Some(Some(0)) => (TurnStatus::Completed, None),
            Some(code) => {
                let last = stderr
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .next_back()
                    .map(|l| l.strip_prefix("Error: ").unwrap_or(l).to_string());
                let text = match (last, code) {
                    (Some(l), _) => l,
                    (None, Some(c)) => format!("OpenCode exited with code {c}."),
                    (None, None) => "OpenCode exited without a code.".to_string(),
                };
                (TurnStatus::Failed, Some(text))
            }
            None => (TurnStatus::Failed, Some("OpenCode stopped without finishing the turn.".to_string())),
        }
    }
}


fn reap(process: Arc<Proc>, cancelled: Arc<AtomicBool>, state: Arc<Mutex<Stream>>, sink: Sender<Emit>, message: String) {
    let _ = process.write_line(&message);
    process.close_stdin();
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
    let stderr = process.stderr_tail();
    let (status, error) = state.lock().unwrap_or_else(|e| e.into_inner()).verdict(code, interrupted, &stderr);
    let _ = sink.send(Emit::TurnDone { status, error });
}

impl OpencodeProvider {
    fn launch(&self, args: &[String], cwd: &Path, env: &[(String, String)], thread_id: &str, on_line: impl FnMut(Line) + Send + 'static) -> Result<ChatProcess, String> {
        #[cfg(test)]
        if let Some(fixture) = &self.fixture {
            let spec = Spawn { exe: Path::new("cmd.exe"), args: fixture, cwd: Path::new(""), env, provider: PROVIDER, thread_id, profile: None };
            return chat_process::spawn_admitted(&spec, None, on_line);
        }
        let profile = crate::provider_resources::adapter_context(PROVIDER, &self.exe, args, cwd, "chat");
        let spec = Spawn { exe: &self.exe, args, cwd, env, provider: PROVIDER, thread_id, profile: Some(profile) };
        chat_process::spawn(&spec, on_line)
    }
}

impl ChatProvider for OpencodeProvider {
    fn capabilities(&self) -> ChatProviderCapabilities {
        let installed = self.exe.is_file();
        ChatProviderCapabilities {
            provider: PROVIDER.into(),
            label: "OpenCode".into(),
            installed,
            models_source: ModelsSource::None,
            models: Vec::new(),
            modes: if installed { vec![ChatPermissionMode::FullAccess, ChatPermissionMode::ReadOnly] } else { Vec::new() },
            supports_plan: installed,
            supports_resume: installed,
            checked_at: crate::core::now_ms(),
            reason: if installed {
                Some("OpenCode's run mode cannot ask: a permission it would ask for is refused unless --auto approves everything.".into())
            } else {
                Some("not installed".into())
            },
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
        let (args, env) = args_for(&ctx);
        let state = Arc::new(Mutex::new(Stream::new(ctx.turn_id, ctx.text)));
        let parser = Arc::clone(&state);
        let line_sink = sink.clone();
        let process = self.launch(&args, ctx.cwd, &env, ctx.thread_id, move |line| match line {
            Line::Text(text) => parser.lock().unwrap_or_else(|e| e.into_inner()).line(&text, &line_sink),
            Line::Dropped(message) => parser.lock().unwrap_or_else(|e| e.into_inner()).note(message, &line_sink),
            Line::Closed => {}
        })?;
        let process = Arc::new(Proc::new(process));
        let cancelled = Arc::new(AtomicBool::new(false));
        let message = ctx.text.to_string();
        let reaper = std::thread::Builder::new()
            .name("chat-opencode-turn".into())
            .spawn({
                let (process, cancelled, state) = (Arc::clone(&process), Arc::clone(&cancelled), Arc::clone(&state));
                move || reap(process, cancelled, state, sink, message)
            })
            .map_err(|e| {
                process.kill();
                format!("Could not start the turn's watcher: {e}")
            })?;
        self.turn = Some(Running { process, cancelled, reaper: Some(reaper) });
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

    fn approve(&mut self, _request_id: &str, _decision: &str) -> Result<(), String> {
        Err("OpenCode's run mode does not ask; there is nothing to answer.".into())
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

impl Drop for OpencodeProvider {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat_providers::ChatThreadConfig;
    use std::sync::mpsc;

    const FIXTURE: &str = include_str!("fixtures/opencode-run.jsonl");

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
    fn capabilities_offer_only_what_run_mode_honours() {
        let caps = new(PathBuf::from("C:/nowhere/opencode.exe")).capabilities();
        assert!(!caps.installed);
        assert!(caps.modes.is_empty());
        assert!(!caps.supports_plan);
        let caps = new(std::env::current_exe().unwrap()).capabilities();
        assert!(caps.installed);
        assert_eq!(caps.modes, vec![ChatPermissionMode::FullAccess, ChatPermissionMode::ReadOnly]);
        assert!(caps.supports_plan);
        assert!(caps.supports_resume);
        assert!(caps.models.is_empty(), "clicaps supplies the catalogue");
    }

    #[test]
    fn argv_and_env_follow_mode_plan_model_effort_and_resume() {
        let cfg = config(ChatPermissionMode::FullAccess, true, Some("kimi-for-coding/k3"), Some("high"));
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: Some("ses_fb63e79dcffelmgMDExOWhq37S"), turn_id: "T", text: "hi", cwd: Path::new("D:/p") };
        let (args, env) = args_for(&ctx);
        assert_eq!(
            args,
            vec!["run", "--format=json", "--thinking", "--dir=D:/p", "--session=ses_fb63e79dcffelmgMDExOWhq37S", "--model=kimi-for-coding/k3", "--variant=high", "--agent=plan", "--auto"]
        );
        assert!(env.is_empty());
        assert!(!args.iter().any(|a| a == "hi" || a.ends_with("=hi")), "the message travels on stdin, never on the command line");

        let cfg = config(ChatPermissionMode::ReadOnly, false, Some("no-slash"), None);
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "hi", cwd: Path::new("D:/p") };
        let (args, env) = args_for(&ctx);
        assert_eq!(args, vec!["run", "--format=json", "--thinking", "--dir=D:/p"], "a model without provider/ is not passed");
        assert_eq!(env, vec![("OPENCODE_PERMISSION".to_string(), READ_ONLY_PERMISSION.to_string())]);
        let rules: Value = serde_json::from_str(READ_ONLY_PERMISSION).unwrap();
        assert_eq!(rules["*"], "deny");
        assert_eq!(rules["read"], "allow");
        assert!(rules.get("edit").is_none() && rules.get("bash").is_none());
    }

    #[test]
    fn fixture_events_become_items_usage_and_native_id() {
        let (tx, rx) = mpsc::channel();
        let mut s = Stream::new("T", "list the readme");
        for line in FIXTURE.lines() {
            s.line(line, &tx);
        }
        drop(tx);
        let emits: Vec<Emit> = rx.iter().collect();
        assert!(matches!(&emits[0], Emit::NativeId(id) if id == "ses_fb63e79dcffelmgMDExOWhq37S"), "{emits:#?}");
        let got = items(&emits);
        assert_eq!(got.len(), 5, "{emits:#?}");
        assert_eq!(got[0].kind, ChatItemKind::Reasoning);
        assert_eq!(got[0].id, "oc-prt_a2");
        assert_eq!(got[0].text, "The user wants the file listed first.");
        assert_eq!(got[1].kind, ChatItemKind::Tool);
        assert_eq!(got[1].title.as_deref(), Some("read"));
        assert_eq!(got[1].detail.as_deref(), Some("README.md"));
        assert_eq!(got[1].text, "<file>\n# SpaleStudio\n</file>");
        assert_eq!(got[1].status, Some(ChatItemStatus::Completed));
        assert_eq!(got[2].kind, ChatItemKind::Command);
        assert_eq!(got[2].title.as_deref(), Some("git status --short"));
        assert_eq!(got[2].detail.as_deref(), Some("Show changed files"));
        assert_eq!(got[2].exit_code, Some(0));
        assert_eq!(got[2].text, " M README.md\n");
        assert_eq!(got[3].kind, ChatItemKind::Tool);
        assert_eq!(got[3].title.as_deref(), Some("edit"));
        assert_eq!(got[3].status, Some(ChatItemStatus::Failed));
        assert_eq!(got[3].text, "The user rejected permission to use this specific tool call.");
        assert!(got[3].detail.as_deref().unwrap().contains(".env"), "no title on an error state: the input stands in");
        assert_eq!(got[4].kind, ChatItemKind::Assistant);
        assert_eq!(got[4].text, "OK");
        assert_eq!(got[4].id, "oc-prt_a8");
        let usages: Vec<ChatUsage> = emits.iter().filter_map(|e| if let Emit::Usage(u) = e { Some(*u) } else { None }).collect();
        assert_eq!(usages.len(), 2);
        assert_eq!(usages[0], ChatUsage { input_tokens: 1200, output_tokens: 50, cost_usd: Some(0.0012) });
        assert_eq!(usages[1].input_tokens, 2500, "usage is the running total of the turn");
        assert_eq!(usages[1].output_tokens, 60);
        assert!((usages[1].cost_usd.unwrap() - 0.002).abs() < 1e-9);
        assert!(s.error.is_none());
        assert_eq!(s.verdict(Some(Some(0)), false, ""), (TurnStatus::Completed, None));
    }

    #[test]
    fn errors_echoes_and_unknown_events_are_handled() {
        let (tx, rx) = mpsc::channel();
        let mut s = Stream::new("T", "  say OK  ");
        s.line(r#"{"type":"text","timestamp":1,"sessionID":"ses_1","part":{"id":"prt_u","type":"text","text":"say OK","time":{"start":1,"end":2}}}"#, &tx);
        s.line(r#"{"type":"text","timestamp":1,"sessionID":"ses_1","part":{"id":"prt_i","type":"text","text":"hidden","ignored":true,"time":{"start":1,"end":2}}}"#, &tx);
        s.line(r#"{"type":"todo_updated","timestamp":1,"sessionID":"ses_1","todos":[]}"#, &tx);
        s.line("garbage", &tx);
        s.line(r#"{"type":"error","timestamp":1,"sessionID":"ses_1","error":{"name":"ProviderAuthError","data":{"providerID":"openai","message":"Provider openai is not authenticated"}}}"#, &tx);
        let big = "x".repeat(TOOL_TEXT_BYTES + 5);
        s.line(&serde_json::json!({"type":"tool_use","sessionID":"ses_1","part":{"id":"prt_t","type":"tool","callID":"c","tool":"grep","state":{"status":"completed","input":{"pattern":"a"},"output":big,"title":"a","metadata":{},"time":{"start":1,"end":2}}}}).to_string(), &tx);
        drop(tx);
        let emits: Vec<Emit> = rx.iter().collect();
        let got = items(&emits);
        assert_eq!(got.len(), 3, "{emits:#?}");
        assert_eq!(got[0].kind, ChatItemKind::Note);
        assert!(got[0].text.starts_with("OpenCode todo_updated:"));
        assert_eq!(got[1].text, "garbage");
        assert_eq!(got[2].text.len(), TOOL_TEXT_BYTES);
        assert_eq!(got[2].detail.as_deref(), Some("a … truncated"));
        assert!(!got.iter().any(|i| i.kind == ChatItemKind::Assistant), "the echoed prompt and the ignored part are not the answer");
        let (tx, rx) = mpsc::channel();
        s.line(r#"{"type":"step_start","sessionID":"ses_1","part":{"id":"prt_s","messageID":"msg_asst","type":"step-start"}}"#, &tx);
        s.line(r#"{"type":"text","sessionID":"ses_1","part":{"id":"prt_ok","messageID":"msg_asst","type":"text","text":"say OK","time":{"start":1,"end":2}}}"#, &tx);
        s.line(r#"{"type":"text","sessionID":"ses_1","part":{"id":"prt_u2","messageID":"msg_user","type":"text","text":"say OK","time":{"start":1,"end":2}}}"#, &tx);
        drop(tx);
        let answers: Vec<Emit> = rx.iter().collect();
        assert_eq!(answers.len(), 1, "{answers:#?}");
        assert!(matches!(&answers[0], Emit::Item(i) if i.kind == ChatItemKind::Assistant && i.id == "oc-prt_ok" && i.text == "say OK"));
        assert_eq!(s.error.as_deref(), Some("Provider openai is not authenticated"));
        assert_eq!(s.verdict(Some(Some(1)), false, ""), (TurnStatus::Failed, Some("Provider openai is not authenticated".into())));
        assert_eq!(s.verdict(Some(Some(1)), true, ""), (TurnStatus::Interrupted, None));
        let plain = Stream::new("T", "");
        assert_eq!(plain.verdict(Some(Some(2)), false, "Error: You must provide a message or a command\n"), (TurnStatus::Failed, Some("You must provide a message or a command".into())));
        assert_eq!(plain.verdict(Some(None), false, ""), (TurnStatus::Failed, Some("OpenCode exited without a code.".into())));
    }

    #[cfg(windows)]
    fn fixture_path() -> String {
        concat!(env!("CARGO_MANIFEST_DIR"), "/src/chat_providers/fixtures/opencode-run.jsonl").replace('/', "\\")
    }

    #[cfg(windows)]
    fn lines_file(lines: &str) -> String {
        let path = std::env::temp_dir().join(format!("spale-chat-fixture-{}.jsonl", crate::core::new_uuid()));
        std::fs::write(&path, lines).unwrap();
        path.to_string_lossy().replace('/', "\\")
    }

    #[cfg(windows)]
    fn fixture_provider(command: &str) -> OpencodeProvider {
        let mut p = new(PathBuf::from("C:/nowhere/opencode.exe"));
        p.fixture = Some(["/d", "/c", command].iter().map(|s| s.to_string()).collect());
        p
    }

    #[cfg(windows)]
    #[test]
    fn a_turn_through_a_real_process_reads_stdin_and_ends_completed() {
        let cfg = config(ChatPermissionMode::FullAccess, false, None, None);
        let mut p = fixture_provider(&format!("findstr /r . & type {}", fixture_path()));
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "list the readme", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let emits = collect(&rx, Duration::from_secs(15));
        assert!(matches!(emits.last(), Some(Emit::TurnDone { status: TurnStatus::Completed, error: None })), "{emits:#?}");
        let got = items(&emits);
        assert_eq!(got[0].kind, ChatItemKind::Note);
        assert_eq!(got[0].text, "list the readme");
        assert_eq!(got.len(), 6, "{emits:#?}");
        assert!(emits.iter().any(|e| matches!(e, Emit::NativeId(_))));
        p.stop();
        assert!(p.turn.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn a_json_error_event_fails_the_turn_and_cancel_interrupts_it() {
        let cfg = config(ChatPermissionMode::ReadOnly, false, None, None);
        let failing = lines_file("{\"type\":\"error\",\"sessionID\":\"ses_1\",\"error\":{\"name\":\"UnknownError\",\"data\":{\"message\":\"boom\"}}}\n");
        let mut p = fixture_provider(&format!("type {failing}& exit 1"));
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "hi", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let emits = collect(&rx, Duration::from_secs(15));
        let _ = std::fs::remove_file(&failing);
        assert!(matches!(emits.last(), Some(Emit::TurnDone { status: TurnStatus::Failed, error: Some(e) }) if e == "boom"), "{emits:#?}");

        let started_line = lines_file("{\"type\":\"step_start\",\"sessionID\":\"ses_2\",\"part\":{\"id\":\"prt_1\",\"type\":\"step-start\"}}\n");
        let mut p = fixture_provider(&format!("type {started_line}& ping.exe -n 30 127.0.0.1 >nul"));
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T2", text: "hi", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let first = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(matches!(first, Emit::NativeId(ref id) if id == "ses_2"), "{first:?}");
        let started = std::time::Instant::now();
        p.cancel().unwrap();
        let emits = collect(&rx, Duration::from_secs(10));
        let _ = std::fs::remove_file(&started_line);
        assert!(matches!(emits.last(), Some(Emit::TurnDone { status: TurnStatus::Interrupted, error: None })), "{emits:#?}");
        assert!(started.elapsed() < Duration::from_secs(8));
        assert!(matches!(new(PathBuf::from("x")).approve("r", "allow"), Err(_)));
    }
}
