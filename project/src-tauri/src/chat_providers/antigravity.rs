use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use super::{ChatItem, ChatItemKind, ChatItemStatus, ChatPermissionMode, ChatProvider,
    ChatProviderCapabilities, ChatUsage, Emit, ModelsSource, TurnContext, TurnStatus, TEXT_BYTES, TOOL_TEXT_BYTES};
use crate::chat_process::{self, ChatProcess, Line, Spawn};

const PROVIDER: &str = "antigravity";
const MAX_STEPS: usize = 4096;
const TURN_TIMEOUT: Duration = Duration::from_secs(6 * 60);
const PERMISSION_REASON: &str = "Antigravity applies edits automatically. Commands follow its CLI permission policies; actions needing approval are declined because headless mode cannot ask here. Full access explicitly approves every tool. Plan mode is an instruction, not a read-only sandbox.";

fn head(s: &str, max: usize) -> &str {
    let mut end = s.len().min(max);
    while !s.is_char_boundary(end) { end -= 1; }
    &s[..end]
}
fn token(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'/' | b':'))
}
fn session_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

fn args_for(ctx: &TurnContext) -> Result<Vec<String>, String> {
    if !matches!(ctx.thread.mode, ChatPermissionMode::AcceptEdits | ChatPermissionMode::FullAccess) {
        return Err("Antigravity headless mode cannot ask for approval or enforce read-only mode. Choose Auto-accept edits or Full access.".into());
    }
    let mut args = vec!["--input-format=stream-json".into(), "--output-format=stream-json".into(),
        "--print-timeout=5m".into(), format!("--mode={}", if ctx.thread.plan { "plan" } else { "accept-edits" })];
    if ctx.thread.mode == ChatPermissionMode::FullAccess { args.push("--dangerously-skip-permissions".into()); }
    if let Some(id) = ctx.native_id.filter(|id| session_id(id)) {
        args.push(format!("--conversation={id}"));
    }
    if let Some(model) = &ctx.thread.model {
        if !token(model, 256) { return Err("Antigravity's model ID is invalid.".into()); }
        args.push(format!("--model={model}"));
    }
    if let Some(effort) = &ctx.thread.effort {
        if !matches!(effort.as_str(), "low" | "medium" | "high") { return Err("Antigravity supports low, medium or high effort.".into()); }
        args.push(format!("--effort={effort}"));
    }
    Ok(args)
}

struct Stream {
    turn: String,
    answers: HashMap<u64, usize>,
    last_answer: Option<u64>,
    bytes: usize,
    notes: usize,
    usage_steps: HashSet<u64>,
    input_tokens: i64,
    output_tokens: i64,
    resumed: bool,
    result: Option<(TurnStatus, Option<String>)>,
}
impl Stream {
    fn new(turn: &str, resumed: bool) -> Self {
        Self { turn: turn.into(), answers: HashMap::new(), last_answer: None, bytes: 0, notes: 0,
            usage_steps: HashSet::new(), input_tokens: 0, output_tokens: 0, resumed, result: None }
    }
    fn note(&mut self, text: &str, sink: &Sender<Emit>) {
        if self.notes >= 8 { return; }
        self.notes += 1;
        let _ = sink.send(Emit::Item(ChatItem::new(format!("{}-note-{}", self.turn, self.notes), ChatItemKind::Note, head(text, 2048))));
    }
    fn native_id(&self, id: &Value, sink: &Sender<Emit>) {
        if let Some(id) = id.as_str().filter(|id| session_id(id)) { let _ = sink.send(Emit::NativeId(id.into())); }
    }
    fn line(&mut self, raw: &str, sink: &Sender<Emit>) {
        if self.result.is_some() || raw.trim().is_empty() { return; }
        let Ok(v) = serde_json::from_str::<Value>(raw) else { self.note(raw, sink); return; };
        match v["event"].as_str() {
            Some("init") => self.native_id(&v["conversation_id"], sink),
            Some("step_update") => self.step(&v["step_update"], sink),
            Some("result") => self.result(&v["result"], sink),
            _ => self.note("Antigravity sent an unrecognized stream event.", sink),
        }
    }
    fn step(&mut self, step: &Value, sink: &Sender<Emit>) {
        let Some(index) = step["step_index"].as_u64() else { return; };
        let done = step["state"] == "DONE";
        if done && step["usage"].is_object() && self.usage_steps.len() < MAX_STEPS && self.usage_steps.insert(index) {
            self.input_tokens = self.input_tokens.saturating_add(step["usage"]["input_tokens"].as_i64().unwrap_or(0).max(0));
            self.output_tokens = self.output_tokens.saturating_add(step["usage"]["output_tokens"].as_i64().unwrap_or(0).max(0));
        }
        match step["step_type"].as_str() {
            Some("agent_response") => {
                if self.answers.len() >= MAX_STEPS && !self.answers.contains_key(&index) { return; }
                let id = format!("{}-answer-{index}", self.turn);
                if !self.answers.contains_key(&index) {
                    self.answers.insert(index, 0);
                    let mut item = ChatItem::new(&id, ChatItemKind::Assistant, ""); item.streaming = true;
                    let _ = sink.send(Emit::Item(item));
                }
                self.last_answer = Some(index);
                if let Some(delta) = step["text_delta"].as_str() {
                    let text = head(delta, TEXT_BYTES.saturating_sub(self.bytes));
                    if !text.is_empty() {
                        self.bytes += text.len();
                        *self.answers.get_mut(&index).unwrap() += text.len();
                        let _ = sink.send(Emit::Delta { item_id: id, text: text.into() });
                    }
                }
            }
            Some("tool") => {
                let info = &step["tool_info"];
                let name = step["tool_name"].as_str().or_else(|| info["name"].as_str()).unwrap_or("tool");
                let command = name == "run_command";
                let output = info["output"].as_str().map(String::from).unwrap_or_else(|| if info["output"].is_null() { String::new() } else { info["output"].to_string() });
                let mut item = ChatItem::new(format!("{}-tool-{index}", self.turn), if command { ChatItemKind::Command } else { ChatItemKind::Tool }, head(&output, TOOL_TEXT_BYTES));
                item.title = Some(head(if command { info["parameters"]["CommandLine"].as_str().unwrap_or(name) } else { name }, 400).into());
                item.detail = if let Some(error) = info["error"]["message"].as_str() { Some(head(error, 2048).into()) }
                    else if !info["parameters"].is_null() { Some(head(&info["parameters"].to_string(), 2048).into()) } else { None };
                item.status = Some(if !info["error"].is_null() { ChatItemStatus::Failed } else if done { ChatItemStatus::Completed } else { ChatItemStatus::InProgress });
                item.streaming = !done;
                let _ = sink.send(Emit::Item(item));
            }
            _ => {}
        }
    }
    fn result(&mut self, result: &Value, sink: &Sender<Emit>) {
        self.native_id(&result["conversation_id"], sink);
        if let Some(response) = result["response"].as_str().filter(|s| !s.is_empty()) {
            let index = self.last_answer.unwrap_or(0);
            let _ = sink.send(Emit::Item(ChatItem::new(format!("{}-answer-{index}", self.turn), ChatItemKind::Assistant, head(response, TEXT_BYTES))));
        }
        if !self.usage_steps.is_empty() || !self.resumed {
            let usage = &result["usage"];
            let (input, output) = if self.usage_steps.is_empty() {
                (usage["input_tokens"].as_i64().unwrap_or(0).max(0), usage["output_tokens"].as_i64().unwrap_or(0).max(0))
            } else { (self.input_tokens, self.output_tokens) };
            let _ = sink.send(Emit::Usage(ChatUsage { input_tokens: input, output_tokens: output, cost_usd: None }));
        }
        let status = result["status"].as_str().unwrap_or("INVALID");
        self.result = Some(match status {
            "SUCCESS" => (TurnStatus::Completed, None),
            "CANCELED" | "INTERRUPTED" => (TurnStatus::Interrupted, None),
            _ => (TurnStatus::Failed, Some(head(result["error"].as_str().filter(|s| !s.trim().is_empty()).unwrap_or("Antigravity did not complete the turn."), 2048).into())),
        });
    }
    fn verdict(&self, code: Option<Option<i32>>, cancelled: bool, timed_out: bool, write_error: Option<&str>, stderr: &str) -> (TurnStatus, Option<String>) {
        if cancelled { return (TurnStatus::Interrupted, None); }
        if let Some(result) = &self.result {
            if result.0 != TurnStatus::Completed || code == Some(Some(0)) { return result.clone(); }
        }
        let error = if timed_out { "Antigravity did not finish within six minutes." }
            else if let Some(error) = write_error { error }
            else if let Some(line) = stderr.lines().find(|line| line.to_ascii_lowercase().contains("sign in") || line.to_ascii_lowercase().contains("not logged")) { line }
            else if let Some(line) = stderr.lines().filter(|line| !line.trim().is_empty()).next_back() { line }
            else if self.result.is_none() { "Antigravity stopped without a final result." }
            else { "Antigravity exited unsuccessfully after its response." };
        (TurnStatus::Failed, Some(head(error, 2048).into()))
    }
}

pub struct AntigravityProvider {
    exe: PathBuf,
    turn: Option<Running>,
    #[cfg(test)] fixture: Option<Vec<String>>,
}
pub fn new(exe: PathBuf) -> AntigravityProvider {
    AntigravityProvider { exe, turn: None, #[cfg(test)] fixture: None }
}
struct Running { process: Arc<ChatProcess>, cancelled: Arc<AtomicBool>, reaper: Option<JoinHandle<()>> }
impl Running {
    fn end(&mut self) {
        self.cancelled.store(true, Ordering::SeqCst); self.process.kill();
        if let Some(handle) = self.reaper.take() { let _ = handle.join(); }
    }
    fn finished(&self) -> bool { self.reaper.as_ref().is_none_or(|h| h.is_finished()) }
}
impl AntigravityProvider {
    fn launch(&self, args: &[String], ctx: &TurnContext, callback: impl FnMut(Line) + Send + 'static) -> Result<ChatProcess, String> {
        let env = vec![("AGY_CLI_DISABLE_AUTO_UPDATE".into(), "true".into())];
        #[cfg(test)] if let Some(fixture) = &self.fixture {
            return chat_process::spawn_admitted(&Spawn { exe: Path::new("cmd.exe"), args: fixture, cwd: ctx.cwd, env: &env, provider: PROVIDER, thread_id: ctx.thread_id, profile: None }, None, callback);
        }
        let profile = crate::provider_resources::adapter_context(PROVIDER, &self.exe, args, ctx.cwd, "chat");
        chat_process::spawn(&Spawn { exe: &self.exe, args, cwd: ctx.cwd, env: &env, provider: PROVIDER, thread_id: ctx.thread_id, profile: Some(profile) }, callback)
    }
}
impl ChatProvider for AntigravityProvider {
    fn capabilities(&self) -> ChatProviderCapabilities {
        let installed = self.exe.is_file();
        ChatProviderCapabilities { provider: PROVIDER.into(), label: "Antigravity".into(), installed, models_source: ModelsSource::None,
            models: vec![], modes: if installed { vec![ChatPermissionMode::AcceptEdits, ChatPermissionMode::FullAccess] } else { vec![] },
            supports_plan: installed, supports_resume: installed, checked_at: crate::core::now_ms(),
            reason: Some(if installed { PERMISSION_REASON } else { "not installed" }.into()) }
    }
    fn start_turn(&mut self, ctx: TurnContext, sink: Sender<Emit>) -> Result<(), String> {
        if let Some(previous) = self.turn.as_mut() {
            if !previous.finished() { return Err("This chat is still working.".into()); }
            previous.end(); self.turn = None;
        }
        let args = args_for(&ctx)?;
        let payload = json!({ "event": "user", "message": { "content": ctx.text } }).to_string();
        let state = Arc::new(Mutex::new(Stream::new(ctx.turn_id, ctx.native_id.is_some_and(session_id))));
        let parser = Arc::clone(&state); let line_sink = sink.clone();
        let process = Arc::new(self.launch(&args, &ctx, move |line| match line {
            Line::Text(text) => parser.lock().unwrap_or_else(|e| e.into_inner()).line(&text, &line_sink),
            Line::Dropped(text) => parser.lock().unwrap_or_else(|e| e.into_inner()).note(&text, &line_sink),
            Line::Closed => {}
        })?);
        let cancelled = Arc::new(AtomicBool::new(false));
        let write_error = Arc::new(Mutex::new(None::<String>));
        let writer = std::thread::Builder::new().name("chat-agy-input".into()).spawn({
            let process = Arc::clone(&process); let error = Arc::clone(&write_error);
            move || { if let Err(e) = process.write_line(&payload) { *error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e); } process.close_stdin(); }
        }).map_err(|e| { process.kill(); format!("Could not start Antigravity input: {e}") })?;
        let reaper = std::thread::Builder::new().name("chat-agy-turn".into()).spawn({
            let process = Arc::clone(&process); let cancelled = Arc::clone(&cancelled);
            move || {
                let start = Instant::now();
                let (code, interrupted, timed_out) = loop {
                    if cancelled.load(Ordering::SeqCst) { break (None, true, false); }
                    if let Some(code) = process.try_wait() { break (Some(code), false, false); }
                    if start.elapsed() >= TURN_TIMEOUT { break (None, false, true); }
                    if write_error.lock().unwrap_or_else(|e| e.into_inner()).is_some() { break (None, false, false); }
                    std::thread::sleep(Duration::from_millis(50));
                };
                process.kill(); let _ = writer.join();
                let error = write_error.lock().unwrap_or_else(|e| e.into_inner());
                let (status, error) = state.lock().unwrap_or_else(|e| e.into_inner()).verdict(code, interrupted, timed_out, error.as_deref(), &process.stderr_tail());
                let _ = sink.send(Emit::TurnDone { status, error });
            }
        }).map_err(|e| { process.kill(); format!("Could not start Antigravity watcher: {e}") })?;
        self.turn = Some(Running { process, cancelled, reaper: Some(reaper) }); Ok(())
    }
    fn cancel(&mut self) -> Result<(), String> {
        let run = self.turn.as_mut().ok_or("Nothing is running.")?;
        run.cancelled.store(true, Ordering::SeqCst); run.process.kill(); Ok(())
    }
    fn approve(&mut self, _: &str, _: &str) -> Result<(), String> { Err("Antigravity headless mode has no approval response channel. Tools follow the CLI's permission policies.".into()) }
    fn stop_confirmed(&mut self) -> Result<(), String> {
        if let Some(run) = self.turn.as_mut() {
            run.cancelled.store(true, Ordering::SeqCst); run.process.kill_confirmed()?;
            if !run.finished() { return Err("The chat output is still settling; retry deletion".into()); }
            if let Some(handle) = run.reaper.take() { let _ = handle.join(); }
        }
        self.turn.take(); Ok(())
    }
    fn stop(&mut self) { if let Some(mut run) = self.turn.take() { run.end(); } }
}
impl Drop for AntigravityProvider { fn drop(&mut self) { self.stop(); } }

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::ChatThreadConfig;
    use std::sync::mpsc;
    fn config() -> ChatThreadConfig { ChatThreadConfig { provider: PROVIDER.into(), cwd: String::new(), model: None, effort: None, mode: ChatPermissionMode::AcceptEdits, plan: false } }
    fn ctx<'a>(cfg: &'a ChatThreadConfig, text: &'a str) -> TurnContext<'a> { TurnContext { thread: cfg, thread_id: "thread", native_id: None, turn_id: "turn", text, recovery_text: None, attachments: &[], cwd: Path::new("") } }
    #[test]
    fn antigravity_args_keep_prompt_off_argv_and_permissions_explicit() {
        let mut cfg = config(); cfg.model = Some("gemini-custom".into()); cfg.effort = Some("high".into());
        let mut request = ctx(&cfg, "secret prompt"); request.native_id = Some("native-123");
        let args = args_for(&request).unwrap();
        assert!(args.contains(&"--conversation=native-123".into())); assert!(args.contains(&"--model=gemini-custom".into()));
        assert!(!args.iter().any(|a| a.contains("secret") || a.contains("skip-permissions")));
        cfg.mode = ChatPermissionMode::FullAccess; assert!(args_for(&ctx(&cfg,"x")).unwrap().contains(&"--dangerously-skip-permissions".into()));
        cfg.mode = ChatPermissionMode::ReadOnly; assert!(args_for(&ctx(&cfg,"x")).is_err());
        cfg.mode = ChatPermissionMode::Ask; assert!(args_for(&ctx(&cfg,"x")).is_err());
    }
    #[test]
    fn antigravity_caps_do_not_claim_approval_or_read_only() {
        let caps = new(std::env::current_exe().unwrap()).capabilities();
        assert_eq!(caps.modes, vec![ChatPermissionMode::AcceptEdits, ChatPermissionMode::FullAccess]);
        assert!(caps.supports_resume && caps.supports_plan); assert!(caps.reason.unwrap().contains("declined"));
    }
    #[test]
    fn antigravity_stream_maps_deltas_tools_resume_and_turn_usage() {
        let (tx,rx) = mpsc::channel(); let mut s = Stream::new("turn", true);
        s.line(r#"{"event":"init","conversation_id":"native-123"}"#, &tx);
        for frame in [json!({"event":"step_update","step_update":{"step_index":3,"step_type":"agent_response","state":"ACTIVE","text_delta":"Hello "}}),
            json!({"event":"step_update","step_update":{"step_index":3,"step_type":"agent_response","state":"DONE","text_delta":"world","usage":{"input_tokens":20,"output_tokens":5}}}),
            json!({"event":"step_update","step_update":{"step_index":4,"step_type":"tool","state":"DONE","tool_name":"run_command","tool_info":{"parameters":{"CommandLine":"echo hi"},"output":"hi"}}}),
            json!({"event":"result","result":{"conversation_id":"native-123","status":"SUCCESS","response":"Hello world","usage":{"input_tokens":99999,"output_tokens":9999}}})] { s.line(&frame.to_string(), &tx); }
        let emits:Vec<_> = rx.try_iter().collect();
        assert!(emits.contains(&Emit::NativeId("native-123".into())));
        assert!(emits.iter().any(|e|matches!(e,Emit::Item(i) if i.kind==ChatItemKind::Command && i.title.as_deref()==Some("echo hi") && i.text=="hi")));
        assert!(emits.iter().any(|e|matches!(e,Emit::Usage(u) if u.input_tokens==20 && u.output_tokens==5)));
        assert_eq!(s.verdict(Some(Some(0)),false,false,None,""),(TurnStatus::Completed,None));
        assert_eq!(emits.iter().filter(|e|matches!(e,Emit::Item(i) if i.kind==ChatItemKind::Assistant)).count(),2);
    }
    #[test]
    fn antigravity_missing_result_errors_cancel_and_text_are_bounded() {
        let (tx,rx)=mpsc::channel(); let mut s=Stream::new("t",false);
        assert_eq!(s.verdict(Some(Some(0)),false,false,None,"").0,TurnStatus::Failed);
        assert_eq!(s.verdict(None,true,false,None,"").0,TurnStatus::Interrupted);
        s.line(&json!({"event":"step_update","step_update":{"step_index":1,"step_type":"agent_response","state":"ACTIVE","text_delta":"x".repeat(TEXT_BYTES+100)}}).to_string(),&tx);
        assert!(rx.try_iter().any(|e|matches!(e,Emit::Delta{text,..} if text.len()==TEXT_BYTES)));
        s.line(r#"{"event":"result","result":{"status":"ERROR","error":"Please sign in"}}"#,&tx);
        assert_eq!(s.verdict(Some(Some(0)),false,false,None,"").1.as_deref(),Some("Please sign in"));
    }
    #[cfg(windows)]
    #[test]
    fn antigravity_cancel_unblocks_a_child_that_never_reads_large_stdin() {
        let mut provider = new(PathBuf::from("cmd.exe"));
        provider.fixture = Some(vec!["/d".into(), "/c".into(), "ping 127.0.0.1 -n 20 >nul".into()]);
        let (tx,rx) = mpsc::channel();
        let began=Instant::now();
        provider.start_turn(ctx(&config(), &"x".repeat(200_000)),tx).unwrap();
        assert!(began.elapsed()<Duration::from_secs(3), "stdin write blocked start_turn");
        std::thread::sleep(Duration::from_millis(100));
        provider.cancel().unwrap();
        assert!(matches!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), Emit::TurnDone {status:TurnStatus::Interrupted,..}));
        provider.stop();
        assert!(!rx.try_iter().any(|e|matches!(e,Emit::TurnDone{..})));
    }

    #[cfg(windows)]
    #[test]
    fn antigravity_real_process_reads_stdin_and_finishes_once() {
        let root = std::env::temp_dir().join(format!("spale-agy-test-{}",crate::core::new_uuid())); std::fs::create_dir_all(&root).unwrap();
        let output = root.join("events.jsonl"); std::fs::write(&output,b"{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"fixture\"}}\n").unwrap();
        let mut provider = new(PathBuf::from("cmd.exe"));
        provider.fixture = Some(vec!["/d".into(),"/c".into(),"more >nul & type events.jsonl".into()]);
        let (tx,rx) = mpsc::channel(); let cfg=config(); let text="a".repeat(200_000); let mut request=ctx(&cfg,&text); request.cwd=&root; provider.start_turn(request,tx).unwrap();
        let mut done=0; loop { match rx.recv_timeout(Duration::from_secs(10)).unwrap() { Emit::TurnDone{status,error} => {assert_eq!(status,TurnStatus::Completed,"{error:?}");done+=1;break}, _=>{} } }
        provider.stop(); assert_eq!(done,1); assert!(!rx.try_iter().any(|e|matches!(e,Emit::TurnDone{..})));
        let _=std::fs::remove_dir_all(root);
    }
}
