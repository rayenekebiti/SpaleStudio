use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

#[path = "chat_browser.rs"]
pub(crate) mod browser;

pub const LINE_BYTES: usize = 1024 * 1024;
pub(crate) const IMAGE_LINE_BYTES: usize = 32 * 1024 * 1024;
pub(crate) fn stdout_limit(provider: &str) -> usize {
    if matches!(provider, "codex" | "claude") { IMAGE_LINE_BYTES } else { LINE_BYTES }
}
pub const STDERR_BYTES: usize = 64 * 1024;
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Line {
    Text(String),
    Dropped(String),
    Closed,
}

pub struct Spawn<'a> {
    pub exe: &'a Path,
    pub args: &'a [String],
    pub cwd: &'a Path,
    pub env: &'a [(String, String)],
    pub provider: &'a str,
    pub thread_id: &'a str,
    pub profile: Option<crate::provider_resources::ContextInput>,
}

#[path = "chat_traces.rs"]
mod traces;

pub fn purge_thread_traces(chat_db: &Path, thread: &str) -> Result<(), String> {
    let registry = chat_db.parent().ok_or("Chat storage directory is unavailable")?.join("chat-trace-index.sqlite");
    traces::purge(&registry, thread)
}

pub struct ChatProcess {
    browser: Arc<browser::Identity>,
    pid: u32,
    child: Mutex<Child>,
    tree: Arc<crate::lifetime::ProcessTree>,
    lease: Mutex<Option<crate::resource::Lease>>,
    stdin: Mutex<Option<ChildStdin>>,
    workers: Mutex<Vec<JoinHandle<()>>>,
    stderr: Arc<Mutex<VecDeque<u8>>>,
    stopped: AtomicBool,
    shutdown: Mutex<()>,
    trace: Option<traces::Trace>,
}

pub const TRACE_DIR_VAR: &str = "SPALE_CHAT_TRACE_DIR";

fn trace_file(spec: &Spawn, pid: u32) -> Option<(traces::Trace, std::fs::File)> {
    let dir = std::env::var_os(TRACE_DIR_VAR).filter(|v| !v.is_empty())?;
    let spawn = serde_json::json!({ "exe": spec.exe, "args": spec.args, "cwd": spec.cwd, "pid": pid, "thread": spec.thread_id });
    #[cfg(not(test))]
    let registry = traces::registry_path();
    #[cfg(test)]
    let registry = Path::new(&dir).join("chat-trace-index.sqlite");
    traces::create(&registry, Path::new(&dir), spec.thread_id, spawn).ok()
}

#[allow(dead_code)]
pub fn spawn(spec: &Spawn, on_line: impl FnMut(Line) + Send + 'static) -> Result<ChatProcess, String> {
    let generation = crate::lifetime::project_generation()?;
    let lease = crate::resource::acquire_with_profile(
        spec.provider,
        &format!("chat:{}", spec.thread_id),
        "interactive",
        None,
        spec.profile.clone(),
    )?;
    lease.check_start()?;
    spawn_for_project(spec, Some(lease), on_line, generation)
}

// Per test thread, so a test that simulates the failure cannot break tests running beside it.
#[cfg(test)]
thread_local! {
    static FAIL_WORKER_SPAWN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn worker<F: FnOnce() + Send + 'static>(name: &str, action: F) -> std::io::Result<JoinHandle<()>> {
    #[cfg(test)]
    if FAIL_WORKER_SPAWN.with(|fail| fail.get()) {
        return Err(std::io::Error::other("simulated thread creation failure"));
    }
    std::thread::Builder::new()
        .name(name.into())
        .stack_size(256 * 1024)
        .spawn(action)
}

#[cfg(test)]
pub(crate) fn spawn_admitted(
    spec: &Spawn,
    lease: Option<crate::resource::Lease>,
    on_line: impl FnMut(Line) + Send + 'static,
) -> Result<ChatProcess, String> {
    let generation = crate::lifetime::project_generation()?;
    spawn_for_project(spec, lease, on_line, generation)
}

fn spawn_for_project(
    spec: &Spawn,
    lease: Option<crate::resource::Lease>,
    on_line: impl FnMut(Line) + Send + 'static,
    generation: u64,
) -> Result<ChatProcess, String> {
    let _installation=crate::automation_cli_install::probe_guard(spec.provider)?;
    let mut cmd = Command::new(spec.exe);
    cmd.args(spec.args);
    if spec.cwd.is_dir() {
        cmd.current_dir(spec.cwd);
    } else if !spec.cwd.as_os_str().is_empty() {
        return Err(format!("The chat folder does not exist: {}", spec.cwd.display()));
    }
    cmd.env_clear();
    for (k, v) in crate::term::fresh_env() {
        cmd.env(k, v);
    }
    for (k, v) in spec.env {
        cmd.env(k, v);
    }
    for (k, v) in crate::accounts::env_for(spec.provider, Some(&format!("chat:{}", spec.thread_id)))? {
        cmd.env(k, v);
    }
    crate::agent_secrets::note_chat(spec.thread_id, spec.provider, spec.cwd);
    let browser = Arc::new(browser::Identity::new(spec.thread_id));
    for (k, v) in browser.env() { cmd.env(k, v); }
    if let Some(dir) = crate::browser_bridge::cli_dir() {
        let inherited = cmd.get_envs().find(|(k, _)| k.eq_ignore_ascii_case("PATH")).and_then(|(_, v)| v.map(|v| v.to_string_lossy().to_string())).or_else(|| std::env::var("PATH").ok()).unwrap_or_default();
        cmd.env("PATH", format!("{dir};{inherited}"));
    }
    let browser_reader = Arc::clone(&browser);
    let mut on_line = on_line;
    let on_line = move |line: Line| {
        if line == Line::Closed { browser_reader.retire(); }
        on_line(line);
    };
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    crate::launch_config::require_launch(spec.provider, spec.cwd, spec.env, spec.args)?;
    let mut project = crate::lifetime::project_spawn_guard(generation)?;
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", spec.exe.display()))?;
    let pid = child.id();
    let (trace, on_line): (Option<traces::Trace>, Box<dyn FnMut(Line) + Send>) = match trace_file(spec, pid) {
        Some((path, mut file)) => {
            let mut inner = on_line;
            (
                Some(path),
                Box::new(move |line: Line| {
                    match &line {
                        Line::Text(text) => {
                            let _ = writeln!(file, "{text}");
                        }
                        Line::Dropped(note) => {
                            let _ = writeln!(file, "{}", serde_json::json!({ "dropped": note }));
                        }
                        Line::Closed => {
                            let _ = writeln!(file, "{}", serde_json::json!({ "closed": true }));
                        }
                    }
                    inner(line);
                }),
            )
        }
        None => (None, Box::new(on_line)),
    };
    let tree = match project.assign_tree(pid) {
        Ok(tree) => Arc::new(tree),
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("Could not own the CLI process tree: {error}"));
        }
    };
    if let Some(lease) = &lease {
        lease.bind_tree(tree.clone(), pid);
    }
    drop(project);
    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let ring = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_BYTES)));
    let process = ChatProcess {
        browser,
        pid,
        child: Mutex::new(child),
        tree,
        lease: Mutex::new(lease),
        stdin: Mutex::new(stdin),
        workers: Mutex::new(Vec::new()),
        stderr: Arc::clone(&ring),
        stopped: AtomicBool::new(false),
        shutdown: Mutex::new(()),
        trace,
    };
    let started = (|| -> std::io::Result<()> {
        if let Some(out) = stdout {
            let limit = stdout_limit(spec.provider);
            let handle = worker("chat-stdout", move || read_lines(out, limit, on_line))?;
            process.workers.lock().unwrap_or_else(|e| e.into_inner()).push(handle);
        }
        if let Some(err) = stderr {
            let handle = worker("chat-stderr", move || drain_tail(err, ring, STDERR_BYTES))?;
            process.workers.lock().unwrap_or_else(|e| e.into_inner()).push(handle);
        }
        Ok(())
    })();
    if let Err(error) = started {
        process.kill();
        return Err(format!("Could not start the CLI's output worker: {error}"));
    }
    Ok(process)
}

impl ChatProcess {
    #[allow(dead_code)]
    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn write_line(&self, line: &str) -> Result<(), String> {
        let mut guard = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
        let Some(pipe) = guard.as_mut() else {
            return Err("The CLI's input is closed.".into());
        };
        pipe.write_all(line.as_bytes())
            .and_then(|_| pipe.write_all(b"\n"))
            .and_then(|_| pipe.flush())
            .map_err(|e| format!("Could not write to the CLI: {e}"))
    }

    pub fn close_stdin(&self) {
        self.stdin.lock().unwrap_or_else(|e| e.into_inner()).take();
    }

    pub fn try_wait(&self) -> Option<Option<i32>> {
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        match child.try_wait() {
            Ok(Some(status)) => Some(status.code()),
            Ok(None) => None,
            Err(_) => Some(None),
        }
    }

    pub fn wait(&self, timeout: Duration) -> Option<Option<i32>> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(code) = self.try_wait() {
                return Some(code);
            }
            if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    pub fn stderr_tail(&self) -> String {
        let ring = self.stderr.lock().unwrap_or_else(|e| e.into_inner());
        let bytes: Vec<u8> = ring.iter().copied().collect();
        String::from_utf8_lossy(&bytes).trim().to_string()
    }

    pub fn kill_confirmed(&self) -> Result<(), String> {
        self.browser.retire();
        let deadline = Instant::now() + Duration::from_secs(2);
        let pending = || "The chat process is still shutting down; retry deletion".to_string();
        let _shutdown = loop {
            match self.shutdown.try_lock() {
                Ok(guard) => break guard,
                Err(std::sync::TryLockError::Poisoned(error)) => break error.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => {
                    if Instant::now() >= deadline { return Err(pending()); }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
        };
        self.tree.terminate();
        loop {
            if Instant::now() >= deadline { return Err(pending()); }
            let child_exited = match self.child.try_lock() {
                Ok(mut child) => match child.try_wait() {
                    Ok(Some(_)) => true,
                    Ok(None) => { let _ = child.kill(); false }
                    Err(_) => return Err("Could not verify the chat process exit; retry deletion".into()),
                },
                Err(std::sync::TryLockError::Poisoned(_)) => return Err("Chat process state is unavailable; retry deletion".into()),
                Err(std::sync::TryLockError::WouldBlock) => false,
            };
            if child_exited && self.tree.wait_empty(Duration::from_millis(10)) {
                if let Ok(mut input) = self.stdin.try_lock() { input.take(); }
                else { std::thread::sleep(Duration::from_millis(10)); continue; }
                if let Ok(mut workers) = self.workers.try_lock() {
                    if workers.iter().all(JoinHandle::is_finished) {
                        let finished = std::mem::take(&mut *workers);
                        drop(workers);
                        for handle in finished { let _ = handle.join(); }
                        let mut lease = self.lease.try_lock().map_err(|_| pending())?;
                        lease.take();
                        self.stopped.store(true, Ordering::SeqCst);
                        self.write_trace_tail();
                        return Ok(());
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn write_trace_tail(&self) {
        if let Some(trace) = &self.trace {
            let tail = self.stderr_tail();
            let exit = self.try_wait().flatten();
            trace.write_tail(&format!("exit code: {}\n{tail}\n", exit.map_or("none".to_string(), |c| c.to_string())));
        }
    }

    pub fn kill(&self) {
        self.browser.retire();
        let _shutdown = self.shutdown.lock().unwrap_or_else(|e| e.into_inner());
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        self.tree.terminate();
        {
            let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
            let _ = child.kill();
            let _ = child.wait();
        }
        self.stdin.lock().unwrap_or_else(|e| e.into_inner()).take();
        let workers = std::mem::take(&mut *self.workers.lock().unwrap_or_else(|e| e.into_inner()));
        let me = std::thread::current().id();
        for handle in workers {
            if handle.thread().id() != me {
                let _ = handle.join();
            }
        }
        self.write_trace_tail();
        if let Some(lease) = self.lease.lock().unwrap_or_else(|e| e.into_inner()).take() {
            if self.tree.wait_empty(Duration::from_secs(2)) {
                drop(lease);
            } else {
                lease.defer_until_empty();
            }
        }
    }

    #[cfg(test)]
    fn tree(&self) -> Arc<crate::lifetime::ProcessTree> {
        Arc::clone(&self.tree)
    }
}

impl Drop for ChatProcess {
    fn drop(&mut self) {
        self.kill();
    }
}

pub(crate) fn read_lines(pipe: impl Read, limit: usize, mut on_line: impl FnMut(Line)) {
    let mut reader = BufReader::with_capacity(64 * 1024, pipe);
    let mut line: Vec<u8> = Vec::new();
    let mut dropped: usize = 0;
    loop {
        let (n, ended) = {
            let buf = match reader.fill_buf() {
                Ok(buf) => buf,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            if buf.is_empty() {
                break;
            }
            let (chunk, ended) = match buf.iter().position(|&b| b == b'\n') {
                Some(i) => (&buf[..i], true),
                None => (buf, false),
            };
            if dropped > 0 {
                dropped += chunk.len();
            } else if line.len() + chunk.len() > limit {
                dropped = line.len() + chunk.len();
                line.clear();
            } else {
                line.extend_from_slice(chunk);
            }
            (chunk.len(), ended)
        };
        reader.consume(n + usize::from(ended));
        if ended {
            finish_line(&mut line, &mut dropped, limit, &mut on_line);
        }
    }
    if dropped > 0 || !line.is_empty() {
        finish_line(&mut line, &mut dropped, limit, &mut on_line);
    }
    on_line(Line::Closed);
}

fn finish_line(line: &mut Vec<u8>, dropped: &mut usize, limit: usize, on_line: &mut impl FnMut(Line)) {
    if *dropped > 0 {
        on_line(Line::Dropped(format!(
            "The CLI wrote a {} KiB line; lines over {} KiB are dropped.",
            *dropped / 1024,
            limit / 1024
        )));
        *dropped = 0;
    } else {
        if line.last() == Some(&b'\r') {
            line.pop();
        }
        on_line(Line::Text(String::from_utf8_lossy(line).into_owned()));
    }
    line.clear();
    if line.capacity() > LINE_BYTES { *line = Vec::new(); }
}

fn drain_tail(mut pipe: impl Read, ring: Arc<Mutex<VecDeque<u8>>>, cap: usize) {
    let mut bytes = [0u8; 8 * 1024];
    loop {
        let n = match pipe.read(&mut bytes) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let mut ring = ring.lock().unwrap_or_else(|e| e.into_inner());
        ring.extend(&bytes[..n]);
        let excess = ring.len().saturating_sub(cap);
        if excess > 0 {
            ring.drain(..excess);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[cfg(windows)]
    #[test]
    fn launch_config_refuses_before_creating_a_child() {
        let root=std::env::temp_dir().join(format!("spale-config-process-{}",crate::core::new_uuid()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("AGENTS.md"),include_str!("../../scripts/fixtures/launch-config/injected.txt")).unwrap();
        let marker=root.join("should-not-exist");
        let args=vec!["/d".into(),"/c".into(),format!("echo started>{}",marker.display())];
        let result=spawn_admitted(&Spawn{exe:Path::new("cmd.exe"),args:&args,cwd:&root,env:&[],provider:"test",thread_id:"config-refusal",profile:None},None,|_|{});
        assert_eq!(result.err().expect("launch must be refused"),"Agent not started: AGENTS.md (this project) looks like a jailbreak.");
        assert!(!marker.exists());
        std::fs::remove_file(root.join("AGENTS.md")).unwrap();std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn lines_are_split_bounded_and_reported_when_dropped() {
        let mut input = b"a\r\nb\n".to_vec();
        input.extend(std::iter::repeat_n(b'x', 2 * 1024 * 1024));
        input.extend_from_slice(b"\nc\ntail");
        let mut seen = Vec::new();
        read_lines(std::io::Cursor::new(input), LINE_BYTES, |l| seen.push(l));
        assert_eq!(seen[0], Line::Text("a".into()));
        assert_eq!(seen[1], Line::Text("b".into()));
        assert!(matches!(&seen[2], Line::Dropped(m) if m.contains("2048 KiB")), "{:?}", seen[2]);
        assert_eq!(seen[3], Line::Text("c".into()));
        assert_eq!(seen[4], Line::Text("tail".into()));
        assert_eq!(seen[5], Line::Closed);
        assert_eq!(seen.len(), 6);

        let mut seen = Vec::new();
        read_lines(std::io::Cursor::new(b"".to_vec()), LINE_BYTES, |l| seen.push(l));
        assert_eq!(seen, vec![Line::Closed]);
    }


    #[test]
    fn image_transport_is_provider_scoped_and_releases_large_buffers() {
        assert_eq!(stdout_limit("codex"), IMAGE_LINE_BYTES);
        assert_eq!(stdout_limit("claude"), IMAGE_LINE_BYTES);
        assert_eq!(stdout_limit("opencode"), LINE_BYTES);
        let mut large = vec![b'a'; LINE_BYTES + 128];
        let mut dropped = 0;
        let mut got = false;
        finish_line(&mut large, &mut dropped, IMAGE_LINE_BYTES, &mut |line| {
            assert!(matches!(line, Line::Text(s) if s.len() == LINE_BYTES + 128)); got = true;
        });
        assert!(got && large.capacity() <= LINE_BYTES);
        let mut seen = Vec::new();
        let input = std::io::Read::take(std::io::repeat(b'x'), (IMAGE_LINE_BYTES+1) as u64);
        read_lines(input, IMAGE_LINE_BYTES, |line|seen.push(line));
        assert!(matches!(seen.as_slice(), [Line::Dropped(_), Line::Closed]));
    }

    #[test]
    fn stderr_tail_keeps_only_the_end() {
        let ring = Arc::new(Mutex::new(VecDeque::new()));
        let mut input = vec![b'a'; 100];
        input.extend(vec![b'z'; 50]);
        drain_tail(std::io::Cursor::new(input), Arc::clone(&ring), 64);
        let ring = ring.lock().unwrap();
        assert_eq!(ring.len(), 64);
        assert!(ring.iter().rev().take(50).all(|&b| b == b'z'));
    }

    #[cfg(windows)]
    fn fixture(command: &str, on_line: impl FnMut(Line) + Send + 'static) -> Result<ChatProcess, String> {
        let args: Vec<String> = ["/d", "/c", command].iter().map(|s| s.to_string()).collect();
        spawn_admitted(
            &Spawn {
                exe: Path::new("cmd.exe"),
                args: &args,
                cwd: Path::new(""),
                env: &[],
                provider: "test",
                thread_id: "t1",
                profile: None,
            },
            None,
            on_line,
        )
    }

    #[cfg(windows)]
    #[test]
    fn stdout_arrives_line_by_line_and_the_exit_code_follows() {
        let (tx, rx) = mpsc::channel();
        let process = fixture("echo one& echo two", move |l| {
            let _ = tx.send(l);
        })
        .unwrap();
        assert_eq!(process.wait(Duration::from_secs(10)), Some(Some(0)));
        let mut lines = Vec::new();
        while let Ok(l) = rx.recv_timeout(Duration::from_secs(5)) {
            let closed = l == Line::Closed;
            lines.push(l);
            if closed {
                break;
            }
        }
        assert_eq!(lines, vec![Line::Text("one".into()), Line::Text("two".into()), Line::Closed]);
        let tree = process.tree();
        drop(process);
        assert!(tree.wait_empty(Duration::from_secs(2)));
    }

    #[cfg(windows)]
    #[test]
    fn stdin_lines_reach_the_child_and_stderr_is_kept_as_a_tail() {
        let (tx, rx) = mpsc::channel();
        let process = fixture("findstr /r .", move |l| {
            let _ = tx.send(l);
        })
        .unwrap();
        process.write_line("hello from the shell").unwrap();
        process.write_line("second").unwrap();
        process.close_stdin();
        assert_eq!(process.wait(Duration::from_secs(10)), Some(Some(0)));
        let mut lines = Vec::new();
        while let Ok(l) = rx.recv_timeout(Duration::from_secs(5)) {
            let closed = l == Line::Closed;
            lines.push(l);
            if closed {
                break;
            }
        }
        assert_eq!(
            lines,
            vec![Line::Text("hello from the shell".into()), Line::Text("second".into()), Line::Closed]
        );
        assert!(process.write_line("late").is_err(), "a closed stdin refuses writes");

        let process = fixture("echo trouble 1>&2", |_| {}).unwrap();
        assert_eq!(process.wait(Duration::from_secs(10)), Some(Some(0)));
        let deadline = Instant::now() + Duration::from_secs(5);
        while !process.stderr_tail().contains("trouble") && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(process.stderr_tail(), "trouble");
    }

    #[cfg(windows)]
    #[test]
    fn kill_terminates_the_tree_before_joining_readers_and_is_idempotent() {
        let process = fixture("ping.exe -n 30 127.0.0.1 >nul", |_| {}).unwrap();
        assert!(process.try_wait().is_none(), "fixture must stay alive until kill");
        let tree = process.tree();
        let started = Instant::now();
        process.kill();
        assert!(started.elapsed() < Duration::from_secs(5), "kill waited for the child instead of ending it");
        assert!(process.try_wait().is_some());
        assert!(tree.wait_empty(Duration::from_secs(2)), "kill left descendants alive");
        process.kill();
        drop(process);
    }

    #[cfg(windows)]
    #[test]
    fn worker_creation_failure_stops_the_child_before_returning() {
        FAIL_WORKER_SPAWN.with(|fail| fail.set(true));
        let started = Instant::now();
        let result = fixture("ping.exe -n 30 127.0.0.1 >nul", |_| {});
        FAIL_WORKER_SPAWN.with(|fail| fail.set(false));
        let error = result.err().expect("a failed worker spawn is an error");
        assert!(error.contains("simulated thread creation failure"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(5), "the failure waited for the child");
    }
}
