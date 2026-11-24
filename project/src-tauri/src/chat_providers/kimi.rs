use serde_json::Value;
use std::collections::HashMap;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use super::{
    ChatItem, ChatItemKind, ChatItemStatus, ChatPermissionMode, ChatProvider, ChatProviderCapabilities, Emit,
    ModelsSource, TurnContext, TurnStatus, TEXT_BYTES, TOOL_TEXT_BYTES,
};
use crate::chat_process::{self, ChatProcess, Line, Spawn};

const PROVIDER: &str = "kimi";
const PROMPT_ARGV_LIMIT: usize = 30_000;
const DETAIL_CHARS: usize = 160;
const NOTE_BYTES: usize = 2 * 1024;

pub struct KimiProvider {
    exe: PathBuf,
    turn: Option<Running>,
    #[cfg(test)]
    fixture: Option<Vec<String>>,
}

pub fn new(exe: PathBuf) -> KimiProvider {
    KimiProvider {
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
        && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':'))
}

fn argv_units(text: &str) -> usize {
    text.encode_utf16().count() + text.chars().filter(|c| matches!(c, '"' | '\\')).count()
}

pub(crate) fn args_for(ctx: &TurnContext) -> Result<(Vec<String>, Vec<(String, String)>), String> {
    if argv_units(ctx.text) > PROMPT_ARGV_LIMIT {
        return Err(format!(
            "Kimi takes the message on its command line; this one is too long (over {} characters).",
            PROMPT_ARGV_LIMIT
        ));
    }
    let mut args = vec![format!("--prompt={}", ctx.text), "--output-format=stream-json".to_string()];
    if let Some(id) = ctx.native_id.filter(|id| clean_token(id, 128)) {
        args.push(format!("--session={id}"));
    }
    if let Some(model) = ctx.thread.model.as_deref().filter(|m| clean_token(m, 96)) {
        args.push(format!("--model={model}"));
    }
    let mut env = Vec::new();
    if let Some(effort) = ctx.thread.effort.as_deref().filter(|e| clean_token(e, 16)) {
        env.push(("KIMI_MODEL_THINKING_EFFORT".to_string(), effort.to_ascii_lowercase()));
    }
    Ok((args, env))
}

fn profile_args(args: &[String]) -> Vec<String> {
    args.iter().map(|a| if a.starts_with("--prompt=") { "--prompt=…".to_string() } else { a.clone() }).collect()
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

fn looks_like_command(tool: &str, arguments: &str) -> bool {
    let name = tool.to_ascii_lowercase();
    (name.contains("shell") || name.contains("bash") || name.contains("command") || name.contains("terminal"))
        && arguments.contains("\"command\"")
}


pub(crate) struct Stream {
    turn: String,
    texts: usize,
    notes: usize,
    tools: HashMap<String, (String, String, String)>,
    pub(crate) native_id: Option<String>,
    pub(crate) finished: bool,
}

impl Stream {
    pub(crate) fn new(turn: &str) -> Self {
        Self {
            turn: turn.to_string(),
            texts: 0,
            notes: 0,
            tools: HashMap::new(),
            native_id: None,
            finished: false,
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
        match v["role"].as_str() {
            Some("assistant") => self.assistant(&v, sink),
            Some("tool") => self.tool_result(&v, sink),
            Some("meta") => self.meta(&v, sink),
            _ => self.note(trimmed.to_string(), sink),
        }
    }

    fn assistant(&mut self, v: &Value, sink: &Sender<Emit>) {
        if let Some(content) = v["content"].as_str().filter(|c| !c.trim().is_empty()) {
            self.texts += 1;
            let (text, _) = tail(content, TEXT_BYTES);
            let _ = sink.send(Emit::Item(ChatItem::new(format!("{}-text-{}", self.turn, self.texts), ChatItemKind::Assistant, text)));
        }
        let Some(calls) = v["tool_calls"].as_array() else { return };
        for call in calls {
            let id = call["id"].as_str().unwrap_or("").to_string();
            let name = call["function"]["name"].as_str().unwrap_or("tool").to_string();
            let arguments = match &call["function"]["arguments"] {
                Value::String(s) => s.clone(),
                Value::Null => String::new(),
                other => other.to_string(),
            };
            let item_id = if id.is_empty() {
                format!("{}-tool-{}", self.turn, self.tools.len() + 1)
            } else {
                format!("{}-tool-{}", self.turn, id)
            };
            let mut item = self.tool_item(&item_id, &name, &arguments);
            item.status = Some(ChatItemStatus::InProgress);
            self.tools.insert(id, (item_id, name, arguments));
            let _ = sink.send(Emit::Item(item));
        }
    }

    fn tool_item(&self, item_id: &str, name: &str, arguments: &str) -> ChatItem {
        let command = looks_like_command(name, arguments)
            .then(|| serde_json::from_str::<Value>(arguments).ok())
            .flatten()
            .and_then(|a| a["command"].as_str().map(str::to_string));
        let mut item = match command {
            Some(cmd) => {
                let mut i = ChatItem::new(item_id, ChatItemKind::Command, "");
                i.title = Some(head_line(&cmd, 400));
                i
            }
            None => {
                let mut i = ChatItem::new(item_id, ChatItemKind::Tool, "");
                i.title = Some(name.to_string());
                if !arguments.trim().is_empty() {
                    i.detail = Some(head_line(arguments, DETAIL_CHARS));
                }
                i
            }
        };
        item.status = Some(ChatItemStatus::InProgress);
        item
    }

    fn tool_result(&mut self, v: &Value, sink: &Sender<Emit>) {
        let call_id = v["tool_call_id"].as_str().unwrap_or("");
        let content = match &v["content"] {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        };
        let (item_id, name, arguments) = match self.tools.get(call_id) {
            Some(known) => known.clone(),
            None => {
                let id = format!("{}-tool-{}", self.turn, if call_id.is_empty() { "unknown" } else { call_id });
                (id, "tool".to_string(), String::new())
            }
        };
        let mut item = self.tool_item(&item_id, &name, &arguments);
        let (text, cut) = tail(&content, TOOL_TEXT_BYTES);
        item.text = text;
        if cut {
            item.detail = Some(match item.detail.take() {
                Some(d) => format!("{d} … truncated"),
                None => "… truncated".to_string(),
            });
        }
        item.status = Some(ChatItemStatus::Completed);
        let _ = sink.send(Emit::Item(item));
    }

    fn meta(&mut self, v: &Value, sink: &Sender<Emit>) {
        match v["type"].as_str() {
            Some("session.resume_hint") => {
                if let Some(id) = v["session_id"].as_str().filter(|s| !s.is_empty()) {
                    self.native_id = Some(id.to_string());
                    let _ = sink.send(Emit::NativeId(id.to_string()));
                }
                self.finished = true;
            }
            Some("system.version") => {
                let version = v["version"].as_str().unwrap_or("?");
                self.note(format!("Kimi Code {version}"), sink);
            }
            Some("turn.step.retrying") => {
                let attempt = v["failed_attempt"].as_i64().unwrap_or(0);
                let max = v["max_attempts"].as_i64().unwrap_or(0);
                let name = v["error_name"].as_str().unwrap_or("error");
                let message = v["error_message"].as_str().unwrap_or("");
                let text = if message.is_empty() {
                    format!("Retrying ({attempt}/{max}) after {name}")
                } else {
                    format!("Retrying ({attempt}/{max}) after {name}: {message}")
                };
                self.note(text, sink);
            }
            _ => self.note(v.to_string(), sink),
        }
    }

    pub(crate) fn verdict(&self, code: Option<Option<i32>>, cancelled: bool, stderr: &str) -> (TurnStatus, Option<String>) {
        if cancelled {
            return (TurnStatus::Interrupted, None);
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
                    (None, Some(c)) => format!("Kimi exited with code {c}."),
                    (None, None) => "Kimi exited without a code.".to_string(),
                };
                (TurnStatus::Failed, Some(text))
            }
            None => (TurnStatus::Failed, Some("Kimi stopped without finishing the turn.".to_string())),
        }
    }
}


fn reap(process: Arc<Proc>, cancelled: Arc<AtomicBool>, state: Arc<Mutex<Stream>>, sink: Sender<Emit>) {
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

impl KimiProvider {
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

impl ChatProvider for KimiProvider {
    fn capabilities(&self) -> ChatProviderCapabilities {
        let installed = self.exe.is_file();
        ChatProviderCapabilities {
            provider: PROVIDER.into(),
            label: "Kimi".into(),
            installed,
            models_source: ModelsSource::None,
            models: Vec::new(),
            modes: if installed { vec![ChatPermissionMode::FullAccess] } else { Vec::new() },
            supports_plan: false,
            supports_resume: installed,
            checked_at: crate::core::now_ms(),
            reason: Some(if installed {
                "Kimi's prompt mode is always fully autonomous: it approves every tool itself, cannot ask here, and refuses --plan.".into()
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
        let (args, env) = args_for(&ctx)?;
        let state = Arc::new(Mutex::new(Stream::new(ctx.turn_id)));
        let parser = Arc::clone(&state);
        let line_sink = sink.clone();
        let process = self.launch(&args, ctx.cwd, &env, ctx.thread_id, move |line| match line {
            Line::Text(text) => parser.lock().unwrap_or_else(|e| e.into_inner()).line(&text, &line_sink),
            Line::Dropped(message) => parser.lock().unwrap_or_else(|e| e.into_inner()).note(message, &line_sink),
            Line::Closed => {}
        })?;
        process.close_stdin();
        let process = Arc::new(Proc::new(process));
        let cancelled = Arc::new(AtomicBool::new(false));
        let reaper = std::thread::Builder::new()
            .name("chat-kimi-turn".into())
            .spawn({
                let (process, cancelled, state) = (Arc::clone(&process), Arc::clone(&cancelled), Arc::clone(&state));
                move || reap(process, cancelled, state, sink)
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
        Err("Kimi approves its own tool calls in prompt mode; there is nothing to answer.".into())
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

impl Drop for KimiProvider {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat_providers::ChatThreadConfig;
    use std::sync::mpsc;

    const FIXTURE: &str = include_str!("fixtures/kimi-stream-json.jsonl");

    fn config(mode: ChatPermissionMode, model: Option<&str>, effort: Option<&str>) -> ChatThreadConfig {
        ChatThreadConfig {
            provider: PROVIDER.into(),
            cwd: "D:/p".into(),
            model: model.map(str::to_string),
            effort: effort.map(str::to_string),
            mode,
            plan: false,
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
    fn capabilities_are_honest_about_prompt_mode() {
        let caps = new(PathBuf::from("C:/nowhere/kimi.exe")).capabilities();
        assert!(!caps.installed);
        assert!(caps.modes.is_empty());
        assert_eq!(caps.reason.as_deref(), Some("not installed"));

        let here = std::env::current_exe().unwrap();
        let caps = new(here).capabilities();
        assert!(caps.installed);
        assert_eq!(caps.modes, vec![ChatPermissionMode::FullAccess]);
        assert!(!caps.supports_plan);
        assert!(caps.supports_resume);
        assert!(caps.reason.as_deref().unwrap().contains("fully autonomous"));
        assert_eq!(caps.models_source, ModelsSource::None, "clicaps supplies the catalogue");
    }

    #[test]
    fn argv_uses_equals_forms_and_maps_model_effort_resume() {
        let cfg = config(ChatPermissionMode::FullAccess, Some("kimi-code/k3"), Some("max"));
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: Some("session_abc-123"), turn_id: "turn1", text: "-n starts like a flag", cwd: Path::new("D:/p") };
        let (args, env) = args_for(&ctx).unwrap();
        assert_eq!(
            args,
            vec!["--prompt=-n starts like a flag", "--output-format=stream-json", "--session=session_abc-123", "--model=kimi-code/k3"]
        );
        assert_eq!(env, vec![("KIMI_MODEL_THINKING_EFFORT".to_string(), "max".to_string())]);

        let cfg = config(ChatPermissionMode::FullAccess, Some("bad model name"), Some("hi gh"));
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: Some("with space"), turn_id: "turn1", text: "hi", cwd: Path::new("D:/p") };
        let (args, env) = args_for(&ctx).unwrap();
        assert_eq!(args, vec!["--prompt=hi", "--output-format=stream-json"], "unclean values never reach the command line");
        assert!(env.is_empty());

        let long = "x".repeat(PROMPT_ARGV_LIMIT + 1);
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "turn1", text: &long, cwd: Path::new("D:/p") };
        assert!(args_for(&ctx).unwrap_err().contains("too long"));
        let quoted = "\"\\".repeat(PROMPT_ARGV_LIMIT / 4 + 1);
        assert!(quoted.len() < PROMPT_ARGV_LIMIT && argv_units(&quoted) > PROMPT_ARGV_LIMIT);
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "turn1", text: &quoted, cwd: Path::new("D:/p") };
        assert!(args_for(&ctx).is_err());
        assert_eq!(argv_units("é\"x"), 4);

        let (args, _) = args_for(&TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "turn1", text: "secret words", cwd: Path::new("D:/p") }).unwrap();
        assert_eq!(profile_args(&args), vec!["--prompt=…", "--output-format=stream-json"], "the governor's launch identity never carries the message");
    }

    #[test]
    fn fixture_lines_become_items_native_id_and_notes() {
        let (tx, rx) = mpsc::channel();
        let mut s = Stream::new("T");
        for line in FIXTURE.lines() {
            s.line(line, &tx);
        }
        drop(tx);
        let emits: Vec<Emit> = rx.iter().collect();
        let got = items(&emits);
        assert_eq!(got.len(), 8, "{emits:#?}");
        assert_eq!(got[0].kind, ChatItemKind::Note);
        assert_eq!(got[0].text, "Kimi Code 0.29.0");
        assert_eq!(got[1].kind, ChatItemKind::Assistant);
        assert_eq!(got[1].text, "Let me look at the file first.");
        assert_eq!(got[1].id, "T-text-1");
        assert_eq!(got[2].kind, ChatItemKind::Tool);
        assert_eq!(got[2].id, "T-tool-call_01HX8K");
        assert_eq!(got[2].title.as_deref(), Some("ReadFile"));
        assert_eq!(got[2].detail.as_deref(), Some("{\"path\":\"README.md\"}"));
        assert_eq!(got[2].status, Some(ChatItemStatus::InProgress));
        assert_eq!(got[3].id, got[2].id, "the result replaces the call under one id");
        assert_eq!(got[3].status, Some(ChatItemStatus::Completed));
        assert_eq!(got[3].text, "# SpaleStudio\n\nAn agent terminal.\n");
        assert_eq!(got[4].kind, ChatItemKind::Note);
        assert_eq!(got[4].text, "Retrying (1/3) after RateLimitError: 429 Too Many Requests");
        assert_eq!(got[5].kind, ChatItemKind::Command, "a shell call is a command row");
        assert_eq!(got[5].title.as_deref(), Some("git status --short"));
        assert_eq!(got[6].text, " M README.md\n");
        assert_eq!(got[6].status, Some(ChatItemStatus::Completed));
        assert_eq!(got[7].text, "OK");
        assert_eq!(got[7].id, "T-text-2");
        assert!(emits.iter().any(|e| matches!(e, Emit::NativeId(id) if id == "session_5c1f4c1e-2b0e-4b58-9d6e-1f0a7c2d3e4f")));
        assert!(s.finished);
        assert!(!emits.iter().any(|e| matches!(e, Emit::Delta { .. })), "prompt mode has no deltas");
        assert!(!emits.iter().any(|e| matches!(e, Emit::Usage(_))), "prompt mode reports no usage");
        assert!(!got.iter().any(|i| i.kind == ChatItemKind::Reasoning), "thinking is dropped by the CLI, never invented here");
    }

    #[test]
    fn oversize_output_keeps_the_tail_and_unknown_lines_become_notes() {
        let (tx, rx) = mpsc::channel();
        let mut s = Stream::new("T");
        s.line(r#"{"role":"assistant","tool_calls":[{"type":"function","id":"c1","function":{"name":"Grep","arguments":"{}"}}]}"#, &tx);
        let big = "a".repeat(TOOL_TEXT_BYTES) + "END";
        s.line(&serde_json::json!({"role":"tool","tool_call_id":"c1","content":big}).to_string(), &tx);
        s.line("not json at all", &tx);
        s.line(r#"{"role":"meta","type":"goal.summary","status":"complete"}"#, &tx);
        s.line(r#"{"role":"tool","tool_call_id":"never-announced","content":"late"}"#, &tx);
        drop(tx);
        let emits: Vec<Emit> = rx.iter().collect();
        let got = items(&emits);
        assert_eq!(got[1].text.len(), TOOL_TEXT_BYTES);
        assert!(got[1].text.ends_with("END"));
        assert_eq!(got[1].detail.as_deref(), Some("{} … truncated"));
        assert_eq!(got[2].kind, ChatItemKind::Note);
        assert_eq!(got[2].text, "not json at all");
        assert_eq!(got[3].kind, ChatItemKind::Note);
        assert!(got[3].text.contains("goal.summary"));
        assert_eq!(got[4].kind, ChatItemKind::Tool);
        assert_eq!(got[4].id, "T-tool-never-announced");
        assert_eq!(got[4].text, "late");
    }

    #[test]
    fn verdict_follows_exit_code_stderr_and_cancel() {
        let s = Stream::new("T");
        assert_eq!(s.verdict(Some(Some(0)), false, ""), (TurnStatus::Completed, None));
        assert_eq!(s.verdict(Some(Some(1)), false, "Warning: x\nError: auth.required: run kimi login\n"), (TurnStatus::Failed, Some("auth.required: run kimi login".into())));
        assert_eq!(s.verdict(Some(Some(7)), false, ""), (TurnStatus::Failed, Some("Kimi exited with code 7.".into())));
        assert_eq!(s.verdict(Some(Some(1)), true, "x"), (TurnStatus::Interrupted, None));
        assert_eq!(s.verdict(None, false, ""), (TurnStatus::Failed, Some("Kimi stopped without finishing the turn.".into())));
    }

    #[cfg(windows)]
    fn fixture_path() -> String {
        concat!(env!("CARGO_MANIFEST_DIR"), "/src/chat_providers/fixtures/kimi-stream-json.jsonl").replace('/', "\\")
    }

    #[cfg(windows)]
    fn lines_file(lines: &str) -> String {
        let path = std::env::temp_dir().join(format!("spale-chat-fixture-{}.jsonl", crate::core::new_uuid()));
        std::fs::write(&path, lines).unwrap();
        path.to_string_lossy().replace('/', "\\")
    }

    #[cfg(windows)]
    fn fixture_provider(command: &str) -> KimiProvider {
        let mut p = new(PathBuf::from("C:/nowhere/kimi.exe"));
        p.fixture = Some(["/d", "/c", command].iter().map(|s| s.to_string()).collect());
        p
    }

    #[cfg(windows)]
    #[test]
    fn a_turn_through_a_real_process_ends_completed_after_every_line() {
        let cfg = config(ChatPermissionMode::FullAccess, None, None);
        let mut p = fixture_provider(&format!("type {}", fixture_path()));
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "hi", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let emits = collect(&rx, Duration::from_secs(15));
        assert!(matches!(emits.last(), Some(Emit::TurnDone { status: TurnStatus::Completed, error: None })), "{emits:#?}");
        assert_eq!(items(&emits).len(), 8);
        assert!(emits.iter().any(|e| matches!(e, Emit::NativeId(_))));
        assert!(p.turn.as_ref().unwrap().finished());
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: Some("session_x"), turn_id: "T2", text: "again", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let emits = collect(&rx, Duration::from_secs(15));
        assert!(matches!(emits.last(), Some(Emit::TurnDone { status: TurnStatus::Completed, .. })));
        p.stop();
        assert!(p.turn.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn a_failing_process_fails_the_turn_with_its_stderr() {
        let cfg = config(ChatPermissionMode::FullAccess, None, None);
        let partial = lines_file("{\"role\":\"assistant\",\"content\":\"partial\"}\n");
        let mut p = fixture_provider(&format!("type {partial}& echo Error: auth.required: run kimi login 1>&2& exit 3"));
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "hi", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let emits = collect(&rx, Duration::from_secs(15));
        let _ = std::fs::remove_file(&partial);
        assert_eq!(items(&emits)[0].text, "partial", "{emits:#?}");
        match emits.last() {
            Some(Emit::TurnDone { status: TurnStatus::Failed, error: Some(e) }) => assert_eq!(e, "auth.required: run kimi login"),
            other => panic!("{other:?}"),
        }
    }

    #[cfg(windows)]
    #[test]
    fn cancel_kills_the_process_and_ends_the_turn_interrupted() {
        let cfg = config(ChatPermissionMode::FullAccess, None, None);
        let working = lines_file("{\"role\":\"assistant\",\"content\":\"working\"}\n");
        let mut p = fixture_provider(&format!("type {working}& ping.exe -n 30 127.0.0.1 >nul"));
        let (tx, rx) = mpsc::channel();
        let ctx = TurnContext { recovery_text: None, attachments: &[], thread: &cfg, thread_id: "t1", native_id: None, turn_id: "T", text: "hi", cwd: Path::new("") };
        p.start_turn(ctx, tx).unwrap();
        let first = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(matches!(first, Emit::Item(ref i) if i.text == "working"), "{first:?}");
        let started = std::time::Instant::now();
        p.cancel().unwrap();
        let emits = collect(&rx, Duration::from_secs(10));
        let _ = std::fs::remove_file(&working);
        assert!(matches!(emits.last(), Some(Emit::TurnDone { status: TurnStatus::Interrupted, error: None })), "{emits:#?}");
        assert!(started.elapsed() < Duration::from_secs(8), "cancel waited for the child instead of ending it");
        assert!(p.cancel().is_ok(), "a second cancel on a dead turn is harmless");
        p.stop();
        assert!(matches!(new(PathBuf::from("x")).cancel(), Err(_)));
        assert!(matches!(new(PathBuf::from("x")).approve("r", "allow"), Err(_)));
    }
}
