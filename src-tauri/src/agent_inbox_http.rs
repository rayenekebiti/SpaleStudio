use super::inbox::{AgentWitness, Outcome, Refused, Reported};
use super::Unbound;
use super::socket_owner::{EngineCheck, ProcessImage};
use serde_json::{json, Value};
use std::net::SocketAddrV4;

pub struct Connection { pub peer: SocketAddrV4, pub local: SocketAddrV4 }

pub struct Request<'a> { pub method: &'a str, pub path: &'a str, pub token: &'a str, pub stamp: &'a str, pub body: &'a str }

pub struct Deps<'a> {
    pub caller: &'a dyn Fn(SocketAddrV4, SocketAddrV4) -> Result<(u32, u64), &'static str>,
    pub witness_of: &'a dyn Fn(&str) -> Option<AgentWitness>,
    pub image_of: &'a dyn Fn(u32, u64) -> Result<ProcessImage, &'static str>,
    pub engine: &'a dyn EngineCheck,
    pub new_binds: &'a dyn Fn() -> bool,
}

enum Body { Poll, Heartbeat, Ack { id: String, sha256: String, outcome: Outcome } }

pub const MAX_BODY: usize = 16 * 1024;
pub const MAX_ID: usize = 256;
pub const MAX_REASON: usize = 4096;
pub const MAX_NOTE: usize = 1024;

fn parse(method: &str, path: &str, body: &str) -> Result<Option<Body>, &'static str> {
    match (method, path) {
        ("GET", "/root-inbox/poll") => Ok(Some(Body::Poll)),
        ("POST", "/root-inbox/heartbeat") => {
            let v: Value = serde_json::from_str(body).map_err(|_| "the heartbeat is not JSON")?;
            let in_flight = v.get("inFlight").ok_or("the heartbeat has no inFlight")?;
            let ok = v.is_object() && (in_flight.is_null() || in_flight.as_str().is_some_and(|s| !s.is_empty() && s.len() <= MAX_ID))
                && v.get("protocolError").is_none_or(|e| e.as_str().is_some_and(|s| s.len() <= MAX_NOTE));
            if ok { Ok(Some(Body::Heartbeat)) } else { Err("the heartbeat is not { inFlight, protocolError? }") }
        }
        ("POST", "/root-inbox/ack") => {
            let v: Value = serde_json::from_str(body).map_err(|_| "the report is not JSON")?;
            let id = v["id"].as_str().filter(|s| !s.is_empty() && s.len() <= MAX_ID).ok_or("the report has no id")?;
            let sha256 = v["sha256"].as_str().filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())).ok_or("the report has no sha256")?;
            if !(v.get("reason").is_none() || v["reason"].is_null() || v["reason"].as_str().is_some_and(|r| r.len() <= MAX_REASON)) { return Err("the report's reason is not text of at most MAX_REASON bytes"); }
            let reason = v["reason"].as_str().unwrap_or("").to_string();
            let outcome = match v["outcome"].as_str() {
                Some("submit-resolved") => Outcome::SubmitResolved,
                Some("refused") => Outcome::Refused(reason),
                Some("uncertain") => Outcome::Uncertain(reason),
                _ => return Err("the report's outcome is not submit-resolved, refused or uncertain"),
            };
            Ok(Some(Body::Ack { id: id.into(), sha256: sha256.into(), outcome }))
        }
        _ => Ok(None),
    }
}

fn refusal(r: Refused) -> (u16, Value) {
    let (status, key) = match r {
        Refused::StaleGeneration | Refused::GenerationClosed => (401, "stale_generation"),
        Refused::NotClaude | Refused::NotTheBoundRoot | Refused::AlreadyBound => (403, "not_the_bound_root"),
        Refused::UnknownMessage => (404, "unknown_message"),
        Refused::NoHeartbeat => (409, "no_heartbeat"),
        Refused::PayloadMismatch => (409, "payload_mismatch"),
        Refused::NotOffered => (409, "not_offered"),
        Refused::TypingPath => (409, "not_on_the_inbox_path"),
        Refused::TooLong | Refused::QueueFull | Refused::DuplicateId => (409, "rejected"),
    };
    (status, json!({ "error": key }))
}

pub fn handle(conn: &Connection, req: &Request, deps: &Deps) -> (u16, Value) {
    if !super::inbox_token_ok(req.token) { return (401, json!({ "error": "unknown_token" })); }
    let Some((tile, archive)) = super::stamp_generation(req.stamp) else { return (401, json!({ "error": "unknown_stamp" })) };
    if req.body.len() > MAX_BODY { return (413, json!({ "error": "too_large" })); }
    let body = match parse(req.method, req.path, req.body) {
        Ok(Some(body)) => body,
        Ok(None) => return (404, json!({ "error": "no_such_route" })),
        Err(why) => return (400, json!({ "error": "malformed", "detail": why })),
    };
    let (pid, created) = match (deps.caller)(conn.peer, conn.local) {
        Ok(caller) => caller,
        Err(why) => return (403, json!({ "error": "caller_not_identified", "detail": why })),
    };
    let Some(witness) = (deps.witness_of)(&tile) else { return (403, json!({ "error": "no_verified_claude_root" })) };
    if witness.archive != archive { return (401, json!({ "error": "stale_generation" })); }
    if witness.pid != pid || witness.created != created { return (403, json!({ "error": "not_the_root_process" })); }
    match (deps.image_of)(pid, created) {
        Ok(image) => if let Err(why) = deps.engine.accepts(&image) { return (403, json!({ "error": "engine_not_pinned", "detail": why })); },
        Err(why) => return (403, json!({ "error": "engine_unidentified", "detail": why })),
    }
    #[cfg(test)]
    tests::pause_before_lock(req.path);
    let answered = super::with_bound_root(req.stamp, &tile, &archive, &witness, deps.new_binds, |ledger, registered, now| {
        match body {
            Body::Poll => match ledger.offer(&tile, &witness, registered, now) {
                Ok(Some(o)) => (200, json!({ "message": { "id": o.id, "text": o.text, "sha256": o.sha256 } })),
                Ok(None) => (200, json!({ "message": null })),
                Err(r) => refusal(r),
            },
            Body::Heartbeat => match ledger.heartbeat(&tile, &witness, registered, now) {
                Ok(()) => (200, json!({ "ok": true })),
                Err(r) => refusal(r),
            },
            Body::Ack { id, sha256, outcome } => match ledger.report(&tile, &witness, &id, &sha256, outcome, registered, now) {
                Ok(Reported::Recorded(state)) => (200, json!({ "ok": true, "recorded": format!("{state:?}") })),
                Ok(Reported::LateNote) => (200, json!({ "ok": true, "late": true })),
                Err(r) => refusal(r),
            },
        }
    });
    match answered {
        Ok(answer) => answer,
        Err(Unbound::UnknownStamp) => (401, json!({ "error": "unknown_stamp" })),
        Err(Unbound::Stale) => (401, json!({ "error": "stale_generation" })),
        Err(Unbound::Off) => (403, json!({ "error": "inbox_off" })),
        Err(Unbound::TypingInFlight) => (409, json!({ "error": "typing_in_flight" })),
        Err(Unbound::Refused(r)) => refusal(r),
    }
}

#[cfg(all(test, windows))]
pub(crate) mod tests {
    use super::super::{begin_generation, register, stamp, unregister, with_inbox, inbox, socket_owner};
    use super::*;
    use std::cell::RefCell;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    thread_local! { static PAUSE: RefCell<Option<Box<dyn Fn()>>> = const { RefCell::new(None) }; }

    static LAST_PANIC: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
    fn reported(name: &str, body: impl FnOnce()) {
        static HOOK: std::sync::Once = std::sync::Once::new();
        HOOK.call_once(|| { let previous = std::panic::take_hook(); std::panic::set_hook(Box::new(move |info| { *LAST_PANIC.lock().unwrap_or_else(|e| e.into_inner()) = Some(info.to_string()); previous(info); })); });
        if let Err(payload) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(body)) {
            if let Ok(dir) = std::env::var("INBOX_REPORT_DIR") {
                let _ = std::fs::create_dir_all(&dir);
                let panic = LAST_PANIC.lock().unwrap_or_else(|e| e.into_inner()).take().unwrap_or_default();
                let _ = std::fs::write(std::path::Path::new(&dir).join(format!("{name}.txt")), panic);
            }
            std::panic::resume_unwind(payload);
        }
    }
    pub(crate) fn pause_before_lock(path: &str) {
        PAUSE.with(|p| if let Some(f) = p.borrow().as_ref() { f() });
        if PAUSE_PATH.lock().unwrap_or_else(|e| e.into_inner()).is_none() { return; }
        let hook = {
            let mut seen = PAUSE_SEEN.lock().unwrap_or_else(|e| e.into_inner());
            seen.push(path.to_string());
            let count = seen.iter().filter(|p| *p == path).count();
            PAUSE_PATH.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|(p, n, _)| p == path && *n == count).map(|(_, _, f)| f.clone())
        };
        if let Some(hook) = hook { hook(); }
    }
    pub(crate) static PAUSE_PATH: std::sync::Mutex<Option<(String, usize, std::sync::Arc<dyn Fn() + Send + Sync>)>> = std::sync::Mutex::new(None);
    static PAUSE_SEEN: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(attributes: *mut core::ffi::c_void, name: *const u16) -> isize;
        fn SetInformationJobObject(job: isize, class: i32, info: *mut core::ffi::c_void, length: u32) -> i32;
        fn QueryInformationJobObject(job: isize, class: i32, info: *mut core::ffi::c_void, length: u32, returned: *mut u32) -> i32;
        fn AssignProcessToJobObject(job: isize, process: isize) -> i32;
        fn TerminateJobObject(job: isize, exit_code: u32) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }
    #[repr(C)] #[derive(Default)]
    struct BasicLimit { a: i64, b: i64, flags: u32, min: usize, max: usize, active: u32, affinity: usize, priority: u32, scheduling: u32 }
    #[repr(C)] #[derive(Default)]
    struct ExtendedLimit { basic: BasicLimit, io: [u64; 6], pm: usize, jm: usize, ppm: usize, pjm: usize }
    #[repr(C)] #[derive(Default)]
    struct Accounting { t: [i64; 4], faults: u32, total: u32, active: u32, terminated: u32 }

    struct Group { job: isize, children: Vec<Child> }
    impl Group {
        fn new() -> Group {
            let job = unsafe { CreateJobObjectW(std::ptr::null_mut(), std::ptr::null()) };
            assert_ne!(job, 0);
            let mut limit = ExtendedLimit::default();
            limit.basic.flags = 0x2000;
            assert_ne!(unsafe { SetInformationJobObject(job, 9, &mut limit as *mut _ as *mut _, std::mem::size_of::<ExtendedLimit>() as u32) }, 0);
            Group { job, children: Vec::new() }
        }
        fn adopt(&mut self, mut child: Child) -> (u32, u64) {
            if unsafe { AssignProcessToJobObject(self.job, child.as_raw_handle() as isize) } == 0 { let _ = child.kill(); let _ = child.wait(); panic!("job assignment"); }
            let pid = child.id();
            let created = crate::terminal_runtime::process_generation(pid).expect("creation time");
            let mut go = child.stdin.take().expect("stdin");
            self.children.push(child);
            writeln!(go, "go").unwrap();
            (pid, created)
        }
        fn adopt_driven(&mut self, mut child: Child) -> (u32, u64, std::process::ChildStdin) {
            if unsafe { AssignProcessToJobObject(self.job, child.as_raw_handle() as isize) } == 0 { let _ = child.kill(); let _ = child.wait(); panic!("job assignment"); }
            let pid = child.id();
            let created = crate::terminal_runtime::process_generation(pid).expect("creation time");
            let mut go = child.stdin.take().expect("stdin");
            self.children.push(child);
            writeln!(go, "go").unwrap();
            go.flush().unwrap();
            (pid, created, go)
        }
        fn active(&self) -> u32 {
            let mut info = Accounting::default();
            unsafe { QueryInformationJobObject(self.job, 1, &mut info as *mut _ as *mut _, std::mem::size_of::<Accounting>() as u32, std::ptr::null_mut()) };
            info.active
        }
        fn wait_child(&mut self, pid: u32) { if let Some(c) = self.children.iter_mut().find(|c| c.id() == pid) { let _ = c.wait(); } }
        fn exited(&mut self, pid: u32) -> bool { self.children.iter_mut().find(|c| c.id() == pid).is_none_or(|c| c.try_wait().map(|s| s.is_some()).unwrap_or(true)) }
    }
    impl Drop for Group {
        fn drop(&mut self) {
            unsafe { TerminateJobObject(self.job, 1) };
            let deadline = Instant::now() + Duration::from_secs(10);
            while self.active() != 0 && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(20)); }
            for c in &mut self.children { let _ = c.wait(); }
            unsafe { CloseHandle(self.job) };
        }
    }

    fn child(role: &str, server: SocketAddrV4, token: &str, stamp: &str, script: &str) -> Command {
        let mut c = Command::new(std::env::current_exe().unwrap());
        c.args(["--exact", "agentbus::inbox_http::tests::inbox_child_entry", "--nocapture", "--test-threads=1"])
            .env("INBOX_ROLE", role).env("INBOX_SERVER", server.to_string()).env("INBOX_TOKEN", token)
            .env("INBOX_STAMP", stamp).env("INBOX_SCRIPT", script)
            .creation_flags(0x0800_0000).stdout(Stdio::null()).stderr(Stdio::null()).stdin(Stdio::piped());
        c
    }

    fn send(server: SocketAddrV4, token: &str, stamp: &str, method: &str, path: &str, body: &str, close_early: bool) {
        let mut s = TcpStream::connect(server).unwrap();
        write!(s, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nx-spale-token: {token}\r\nx-spale-agent: {stamp}\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
        if close_early { let _ = s.shutdown(std::net::Shutdown::Both); return; }
        let mut answer = String::new();
        let _ = s.read_to_string(&mut answer);
    }

    #[test]
    fn inbox_child_entry() {
        let Ok(role) = std::env::var("INBOX_ROLE") else { return };
        let mut line = String::new();
        if std::io::stdin().read_line(&mut line).unwrap_or(0) == 0 && role != "nested" { std::process::exit(0); }
        let server: SocketAddrV4 = std::env::var("INBOX_SERVER").unwrap().parse().unwrap();
        let (token, stamp) = (std::env::var("INBOX_TOKEN").unwrap(), std::env::var("INBOX_STAMP").unwrap());
        let script: Vec<(String, String, String, u64)> = serde_json::from_str(&std::env::var("INBOX_SCRIPT").unwrap()).unwrap();
        match role.as_str() {
            "script" | "nested" => for (method, path, body, delay) in script {
                std::thread::sleep(Duration::from_millis(delay));
                send(server, &token, &stamp, &method, &path, &body, false);
            },
            "close" => { let (m, p, b, _) = &script[0]; send(server, &token, &stamp, m, p, b, true); }
            "parent" => {
                let mut c = child("nested", server, &token, &stamp, &serde_json::to_string(&script).unwrap());
                c.stdin(Stdio::null());
                let _ = c.spawn().unwrap().wait();
            }
            "double" => {
                for (method, path, body, delay) in script { std::thread::sleep(Duration::from_millis(delay)); send(server, &token, &stamp, &method, &path, &body, false); }
                let a = { let (t, s) = (token.clone(), stamp.clone()); std::thread::spawn(move || send(server, &t, &s, "GET", "/root-inbox/poll", "", false)) };
                send(server, &token, &stamp, "GET", "/root-inbox/poll", "", false);
                let _ = a.join();
            }
            "repl" => {
                let mut out = std::io::stdout();
                for line in std::io::stdin().lines() {
                    let Ok(line) = line else { break };
                    let step: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                    eprintln!("[repl] step {step}");
                    let answer = if step["double"] == true {
                        let a = { let (t, s) = (token.clone(), stamp.clone()); std::thread::spawn(move || exchange(server, &t, &s, "GET", "/root-inbox/poll", "")) };
                        let b = exchange(server, &token, &stamp, "GET", "/root-inbox/poll", "");
                        json!([a.join().unwrap(), b])
                    } else {
                        exchange(server, &token, &stamp, step["m"].as_str().unwrap_or(""), step["p"].as_str().unwrap_or(""), step["b"].as_str().unwrap_or(""))
                    };
                    eprintln!("[repl] answer {answer}");
                    let _ = writeln!(out, "INBOX_ANSWER {answer}");
                    let _ = out.flush();
                }
            }
            _ => {}
        }
        std::process::exit(0);
    }

    fn exchange(server: SocketAddrV4, token: &str, stamp: &str, method: &str, path: &str, body: &str) -> Value {
        let mut s = TcpStream::connect(server).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        write!(s, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nx-spale-token: {token}\r\nx-spale-agent: {stamp}\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
        let mut answer = String::new();
        let _ = s.read_to_string(&mut answer);
        let status: u64 = answer.get(9..12).and_then(|s| s.parse().ok()).unwrap_or(0);
        let body: Value = serde_json::from_str(answer.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap_or(Value::Null);
        json!({ "status": status, "body": body })
    }

    struct Served { status: u16, answer: Value, path: String }

    fn answer(mut stream: TcpStream, deps: &Deps, before: &mut dyn FnMut()) -> Served {
        stream.set_nonblocking(false).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut head = String::new();
        loop { let mut l = String::new(); if reader.read_line(&mut l).unwrap_or(0) == 0 || l == "\r\n" { break; } head.push_str(&l); }
        let length: usize = super::super::header(&head, "content-length").parse().unwrap_or(0);
        let mut body = vec![0u8; length];
        let _ = reader.read_exact(&mut body);
        let first = head.lines().next().unwrap_or("").to_string();
        let mut parts = first.split_whitespace();
        let (method, path) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("").to_string());
        let std::net::SocketAddr::V4(peer) = stream.peer_addr().unwrap() else { panic!("IPv4 only") };
        let std::net::SocketAddr::V4(local) = stream.local_addr().unwrap() else { panic!("IPv4 only") };
        before();
        let body = String::from_utf8_lossy(&body).to_string();
        let (status, answer) = handle(&Connection { peer, local }, &Request {
            method: &method, path: &path, token: &super::super::header(&head, "x-spale-token"), stamp: &super::super::header(&head, "x-spale-agent"), body: &body,
        }, deps);
        super::super::respond(&mut stream, status, &answer);
        Served { status, answer, path }
    }

    fn serve(listener: &TcpListener, n: usize, deps: &Deps, before: &mut dyn FnMut()) -> Vec<Served> {
        let mut out = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(30);
        while out.len() < n {
            match listener.accept() {
                Ok((stream, _)) => out.push(answer(stream, deps, before)),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                Err(e) => panic!("accept: {e}"),
            }
        }
        out
    }

    fn run_mod(f: &Fixture, group: &mut Group, ticks: u32, engine_for: &dyn Fn(&socket_owner::ProcessImage) -> socket_owner::SyntheticEngine, after_first: &mut dyn FnMut()) -> (Vec<Served>, Value) {
        let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let mut cmd = Command::new("node");
        cmd.args(["--import", "tsx"]).arg(repo.join("scripts/inbox-mod-harness.ts"))
            .env("SPALE_BUS_URL", format!("http://{}", f.at)).env("SPALE_BUS_TOKEN", &f.token).env("SPALE_AGENT_ID", &f.stamp)
            .env("INBOX_TICKS", ticks.to_string()).current_dir(&repo)
            .creation_flags(0x0800_0000).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut spawned = cmd.spawn().expect("node on PATH");
        let out = spawned.stdout.take().unwrap();
        let (pid, created) = group.adopt(spawned);
        let image = socket_owner::process_image(pid, created).unwrap();
        let engine = engine_for(&image);
        let w = witness(pid, created, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &engine, new_binds: &|| true };
        let mut served = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(60);
        let mut first = true;
        loop {
            match f.listener.accept() {
                Ok((stream, _)) => {
                    served.push(answer(stream, &deps, &mut || {}));
                    if first { first = false; after_first(); }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if group.exited(pid) { break; }
                    assert!(Instant::now() < deadline, "the plugin harness did not finish");
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(e) => panic!("accept: {e}"),
            }
        }
        let mut line = String::new();
        BufReader::new(out).read_line(&mut line).unwrap();
        (served, serde_json::from_str(line.trim()).unwrap_or(Value::Null))
    }

    #[test]
    fn the_accepted_mod_delivers_through_the_handler_once_and_stops_on_a_stale_stamp() { reported("mod_delivers", || {
        let f = fixture("inbox-http-mod", "inbox-http-mod-g1");
        let mut group = Group::new();
        let engine_for = |image: &socket_owner::ProcessImage| socket_owner::SyntheticEngine(image.sha256.clone());
        let text = "for the main conversation";
        let mut id = String::new();
        let (served, report) = run_mod(&f, &mut group, 4, &engine_for, &mut || { id = enqueue(&f, text); });
        assert_eq!(report["submitted"], json!([text]), "submitted exactly once: {report} / {:?}", served.iter().map(|s| (s.status, &s.path, &s.answer)).collect::<Vec<_>>());
        assert_eq!(report["stopped"], json!(false));
        assert_eq!(super::super::inbox_entry(&f.tile, &id).unwrap().state, inbox::State::SubmitResolved);
        let odd: Vec<_> = served.iter().filter(|s| s.status != 200).map(|s| (s.status, s.path.clone(), s.answer.clone())).collect();
        assert!(odd.iter().all(|(status, path, answer)| *status == 409 && path == "/root-inbox/poll" && answer["error"] == "no_heartbeat"), "{odd:?}");
        assert!(odd.len() <= 1, "{odd:?}");
        assert!(!super::super::inbox_may_type(&f.tile, &f.archive), "bound: never typed");
        begin_generation(&f.tile, "inbox-http-mod-g2");
        let (served, report) = run_mod(&f, &mut group, 3, &engine_for, &mut || {});
        assert_eq!(report["submitted"], json!([]));
        assert_eq!(report["stopped"], json!(true));
        assert!(served.iter().all(|s| s.status == 401), "{:?}", served.iter().map(|s| (s.status, &s.answer)).collect::<Vec<_>>());
        unregister(&f.tile);
    }); }

    #[test]
    fn the_accepted_mod_under_the_production_engine_pin_is_refused_and_stops() { reported("mod_pin", || {
        let f = fixture("inbox-http-mod-pin", "inbox-http-mod-pin-g1");
        let mut group = Group::new();
        let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let mut cmd = Command::new("node");
        cmd.args(["--import", "tsx"]).arg(repo.join("scripts/inbox-mod-harness.ts"))
            .env("SPALE_BUS_URL", format!("http://{}", f.at)).env("SPALE_BUS_TOKEN", &f.token).env("SPALE_AGENT_ID", &f.stamp)
            .env("INBOX_TICKS", "2").current_dir(&repo)
            .creation_flags(0x0800_0000).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut spawned = cmd.spawn().expect("node on PATH");
        let out = spawned.stdout.take().unwrap();
        let (pid, created) = group.adopt(spawned);
        let w = witness(pid, created, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &socket_owner::PinnedClaudeEngine, new_binds: &|| true };
        let mut served = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            match f.listener.accept() {
                Ok((stream, _)) => served.push(answer(stream, &deps, &mut || {})),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => { if group.exited(pid) { break; } assert!(Instant::now() < deadline); std::thread::sleep(Duration::from_millis(10)); }
                Err(e) => panic!("{e}"),
            }
        }
        let mut line = String::new();
        BufReader::new(out).read_line(&mut line).unwrap();
        let report: Value = serde_json::from_str(line.trim()).unwrap();
        assert!(served.iter().all(|s| s.status == 403 && s.answer["error"] == "engine_not_pinned"), "{:?}", served.iter().map(|s| (s.status, &s.answer)).collect::<Vec<_>>());
        assert_eq!(report["stopped"], json!(true));
        assert!(super::super::inbox_may_type(&f.tile, &f.archive), "nothing was bound");
        unregister(&f.tile);
    }); }

    #[test]
    fn a_plugin_run_through_a_launcher_that_forks_is_refused() { reported("mod_launcher", || {
        let f = fixture("inbox-http-mod-fork", "inbox-http-mod-fork-g1");
        let mut group = Group::new();
        let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let mut cmd = Command::new("node");
        cmd.arg(repo.join("node_modules/tsx/dist/cli.mjs")).arg(repo.join("scripts/inbox-mod-harness.ts"))
            .env("SPALE_BUS_URL", format!("http://{}", f.at)).env("SPALE_BUS_TOKEN", &f.token).env("SPALE_AGENT_ID", &f.stamp)
            .env("INBOX_TICKS", "2").current_dir(&repo)
            .creation_flags(0x0800_0000).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut spawned = cmd.spawn().expect("node on PATH");
        let out = spawned.stdout.take().unwrap();
        let (pid, created) = group.adopt(spawned);
        let w = witness(pid, created, &f.archive);
        let engine = own_engine();
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &engine, new_binds: &|| true };
        let mut served = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            match f.listener.accept() {
                Ok((stream, _)) => served.push(answer(stream, &deps, &mut || {})),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => { if group.exited(pid) { break; } assert!(Instant::now() < deadline); std::thread::sleep(Duration::from_millis(10)); }
                Err(e) => panic!("{e}"),
            }
        }
        let mut line = String::new();
        BufReader::new(out).read_line(&mut line).unwrap();
        let report: Value = serde_json::from_str(line.trim()).unwrap();
        assert!(!served.is_empty());
        assert!(served.iter().all(|s| s.status == 403 && s.answer["error"] == "not_the_root_process"), "{:?}", served.iter().map(|s| (s.status, &s.answer)).collect::<Vec<_>>());
        assert_eq!(report["stopped"], json!(true));
        assert!(super::super::inbox_may_type(&f.tile, &f.archive), "nothing was bound");
        unregister(&f.tile);
    }); }

    // Holds the bus test lock: these tests share the one global bus with the real_bus and agentbus tests.
    struct Fixture { tile: String, archive: String, token: String, stamp: String, listener: TcpListener, at: SocketAddrV4, _switch: std::sync::MutexGuard<'static, ()> }
    fn fixture(tile: &str, archive: &str) -> Fixture {
        let switch = super::super::tests::switch_guard();
        begin_generation(tile, archive);
        register(tile, "Root", "claude", "");
        let token = super::super::bus().lock().unwrap().token.clone();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let std::net::SocketAddr::V4(at) = listener.local_addr().unwrap() else { panic!() };
        Fixture { tile: tile.into(), archive: archive.into(), token, stamp: stamp(tile), listener, at, _switch: switch }
    }
    fn script(steps: &[(&str, &str, &str, u64)]) -> String {
        serde_json::to_string(&steps.iter().map(|(m, p, b, d)| (m.to_string(), p.to_string(), b.to_string(), *d)).collect::<Vec<_>>()).unwrap()
    }
    fn own_engine() -> socket_owner::SyntheticEngine {
        let me = std::process::id();
        socket_owner::SyntheticEngine(socket_owner::process_image(me, crate::terminal_runtime::process_generation(me).unwrap()).unwrap().sha256)
    }
    fn witness(pid: u32, created: u64, archive: &str) -> AgentWitness { AgentWitness { provider: "claude".into(), pid, created, archive: archive.into() } }
    fn enqueue(f: &Fixture, text: &str) -> String { super::super::inbox_enqueue(&f.tile, &f.archive, "Nell", text).unwrap() }
    fn hb() -> (&'static str, &'static str, &'static str, u64) { ("POST", "/root-inbox/heartbeat", r#"{"inFlight":null}"#, 0) }

    #[test]
    fn the_parser_requires_in_flight_and_bounds_ids_reasons_and_notes() {
        let ok = |m: &str, p: &str, b: &str| matches!(parse(m, p, b), Ok(Some(_)));
        assert!(ok("POST", "/root-inbox/heartbeat", r#"{"inFlight":null}"#));
        assert!(ok("POST", "/root-inbox/heartbeat", r#"{"inFlight":"g:1","protocolError":"x"}"#));
        assert!(!ok("POST", "/root-inbox/heartbeat", "{}"), "inFlight is required");
        assert!(!ok("POST", "/root-inbox/heartbeat", r#"{"inFlight":""}"#));
        assert!(!ok("POST", "/root-inbox/heartbeat", &format!(r#"{{"inFlight":"{}"}}"#, "i".repeat(MAX_ID + 1))));
        assert!(!ok("POST", "/root-inbox/heartbeat", &format!(r#"{{"inFlight":null,"protocolError":"{}"}}"#, "e".repeat(MAX_NOTE + 1))));
        let sha = "a".repeat(64);
        assert!(ok("POST", "/root-inbox/ack", &format!(r#"{{"id":"g:1","sha256":"{sha}","outcome":"refused","reason":"r"}}"#)));
        assert!(!ok("POST", "/root-inbox/ack", &format!(r#"{{"id":"{}","sha256":"{sha}","outcome":"submit-resolved"}}"#, "i".repeat(MAX_ID + 1))));
        assert!(!ok("POST", "/root-inbox/ack", &format!(r#"{{"id":"g:1","sha256":"{sha}","outcome":"refused","reason":"{}"}}"#, "r".repeat(MAX_REASON + 1))));
        assert!(!ok("POST", "/root-inbox/ack", &format!(r#"{{"id":"g:1","sha256":"{}","outcome":"submit-resolved"}}"#, "A".repeat(64))), "lowercase hex only");
        assert!(matches!(parse("GET", "/elsewhere", ""), Ok(None)));
    }

    #[test]
    fn the_root_polls_heartbeats_and_reports_and_the_ledger_records_it() {
        let f = fixture("inbox-http-root", "inbox-http-root-g1");
        let mut group = Group::new();
        let engine = own_engine();
        let first = enqueue_after_bind_by_root(&f, &mut group, &engine);
        let _ = first;
        unregister(&f.tile);
    }

    fn enqueue_after_bind_by_root(f: &Fixture, group: &mut Group, engine: &socket_owner::SyntheticEngine) -> String {
        let text = "for the root";
        let sha = inbox::sha256_hex(text);
        let ack = format!(r#"{{"id":"{}:1","sha256":"{sha}","outcome":"submit-resolved"}}"#, f.archive);
        let mut root_cmd = child("script", f.at, &f.token, &f.stamp, &script(&[hb(), ("GET", "/root-inbox/poll", "", 200), ("POST", "/root-inbox/ack", &ack, 0), ("GET", "/root-inbox/poll", "", 0)]));
        let (pid, created) = group.adopt(root_cmd.spawn().unwrap());
        let w = witness(pid, created, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine, new_binds: &|| true };
        let first = serve(&f.listener, 1, &deps, &mut || {});
        assert_eq!(first[0].status, 200, "{:?}", first[0].answer);
        assert!(!super::super::inbox_may_type(&f.tile, &f.archive), "bound: never typed");
        let id = enqueue(f, text);
        let rest = serve(&f.listener, 3, &deps, &mut || {});
        assert_eq!((rest[0].status, rest[0].answer["message"]["id"].as_str()), (200, Some(id.as_str())));
        assert_eq!(rest[0].answer["message"]["text"], text);
        assert_eq!(rest[1].status, 200, "{:?}", rest[1].answer);
        assert_eq!(rest[1].answer["recorded"], "SubmitResolved");
        assert_eq!((rest[2].status, &rest[2].answer["message"]), (200, &Value::Null), "nothing is offered twice");
        assert_eq!(super::super::inbox_entry(&f.tile, &id).unwrap().state, inbox::State::SubmitResolved);
        id
    }

    #[test]
    fn a_nested_process_and_an_unrecorded_sibling_with_the_stamp_are_refused() {
        let f = fixture("inbox-http-nested", "inbox-http-nested-g1");
        let mut group = Group::new();
        let engine = own_engine();
        let root = group.adopt(child("script", f.at, &f.token, &f.stamp, &script(&[])).spawn().unwrap());
        let w = witness(root.0, root.1, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &engine, new_binds: &|| true };
        group.adopt(child("parent", f.at, &f.token, &f.stamp, &script(&[hb()])).spawn().unwrap());
        let nested = serve(&f.listener, 1, &deps, &mut || {});
        assert_eq!((nested[0].status, &nested[0].answer["error"]), (403, &json!("not_the_root_process")));
        group.adopt(child("script", f.at, &f.token, &f.stamp, &script(&[hb()])).spawn().unwrap());
        let sibling = serve(&f.listener, 1, &deps, &mut || {});
        assert_eq!((sibling[0].status, &sibling[0].answer["error"]), (403, &json!("not_the_root_process")));
        assert!(super::super::inbox_may_type(&f.tile, &f.archive), "nothing was bound by them");
        unregister(&f.tile);
    }

    #[test]
    fn a_stale_generation_a_wrong_token_and_a_malformed_body_are_answered_plainly() {
        let f = fixture("inbox-http-stale", "inbox-http-stale-g1");
        let mut group = Group::new();
        let engine = own_engine();
        let mut bad_token = child("script", f.at, "not-the-token", &f.stamp, &script(&[hb()]));
        group.adopt(bad_token.spawn().unwrap());
        let root = group.adopt(child("script", f.at, &f.token, &f.stamp, &script(&[("POST", "/root-inbox/heartbeat", "not json", 0), ("POST", "/root-inbox/ack", r#"{"id":"x","sha256":"short","outcome":"submit-resolved"}"#, 0), hb()])).spawn().unwrap());
        let w = witness(root.0, root.1, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &engine, new_binds: &|| true };
        let answers = serve(&f.listener, 4, &deps, &mut || {});
        let mut statuses: Vec<_> = answers.iter().map(|a| (a.status, a.answer["error"].as_str().unwrap_or("").to_string())).collect();
        statuses.sort();
        assert!(statuses.contains(&(401, "unknown_token".into())), "{statuses:?}");
        assert_eq!(statuses.iter().filter(|s| s.0 == 400).count(), 2, "{statuses:?}");
        begin_generation(&f.tile, "inbox-http-stale-g2");
        assert!(statuses.iter().any(|s| s.0 == 200), "the well-formed heartbeat went through: {statuses:?}");
        let again = group.adopt(child("script", f.at, &f.token, &f.stamp, &script(&[hb()])).spawn().unwrap());
        let _ = again;
        let stale = serve(&f.listener, 1, &deps, &mut || {});
        assert_eq!((stale[0].status, &stale[0].answer["error"]), (401, &json!("unknown_stamp")));
        unregister(&f.tile);
    }

    #[test]
    fn a_connection_closed_before_the_lookup_is_not_identified() {
        let f = fixture("inbox-http-close", "inbox-http-close-g1");
        let mut group = Group::new();
        let engine = own_engine();
        let root = group.adopt(child("close", f.at, &f.token, &f.stamp, &script(&[hb()])).spawn().unwrap());
        let w = witness(root.0, root.1, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &engine, new_binds: &|| true };
        let pid = root.0;
        let answers = serve(&f.listener, 1, &deps, &mut || { group.wait_child(pid); });
        assert_eq!(answers[0].status, 403, "{:?}", answers[0].answer);
        assert_eq!(answers[0].answer["error"], "caller_not_identified");
        unregister(&f.tile);
    }

    #[test]
    fn an_engine_that_is_not_pinned_is_refused_before_any_bind() {
        let f = fixture("inbox-http-engine", "inbox-http-engine-g1");
        let mut group = Group::new();
        let root = group.adopt(child("script", f.at, &f.token, &f.stamp, &script(&[hb()])).spawn().unwrap());
        let w = witness(root.0, root.1, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &socket_owner::PinnedClaudeEngine, new_binds: &|| true };
        let answers = serve(&f.listener, 1, &deps, &mut || {});
        assert_eq!((answers[0].status, &answers[0].answer["error"]), (403, &json!("engine_not_pinned")));
        assert!(super::super::inbox_may_type(&f.tile, &f.archive), "not bound");
        unregister(&f.tile);
    }

    #[test]
    fn a_report_after_the_lease_ran_out_is_late() {
        let f = fixture("inbox-http-late", "inbox-http-late-g1");
        let previous = with_inbox(|l, _, _| l.set_lease(300));
        let mut group = Group::new();
        let engine = own_engine();
        let text = "late";
        let sha = inbox::sha256_hex(text);
        let ack = format!(r#"{{"id":"{}:1","sha256":"{sha}","outcome":"submit-resolved"}}"#, f.archive);
        let root = group.adopt(child("script", f.at, &f.token, &f.stamp, &script(&[hb(), ("GET", "/root-inbox/poll", "", 200), ("POST", "/root-inbox/ack", &ack, 600)])).spawn().unwrap());
        let w = witness(root.0, root.1, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &engine, new_binds: &|| true };
        serve(&f.listener, 1, &deps, &mut || {});
        let id = enqueue(&f, text);
        let answers = serve(&f.listener, 2, &deps, &mut || {});
        with_inbox(|l, _, _| l.set_lease(previous));
        assert_eq!(answers[0].answer["message"]["id"], id.as_str());
        assert_eq!((answers[1].status, &answers[1].answer["late"]), (200, &json!(true)), "{:?}", answers[1].answer);
        assert!(matches!(super::super::inbox_entry(&f.tile, &id).unwrap().state, inbox::State::Uncertain(_)));
        unregister(&f.tile);
    }

    #[test]
    fn two_polls_at_once_from_the_root_get_exactly_one_offer() {
        let f = fixture("inbox-http-concurrent", "inbox-http-concurrent-g1");
        let mut group = Group::new();
        let engine = own_engine();
        let root = group.adopt(child("double", f.at, &f.token, &f.stamp, &script(&[hb()])).spawn().unwrap());
        let w = witness(root.0, root.1, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &engine, new_binds: &|| true };
        serve(&f.listener, 1, &deps, &mut || {});
        let one = enqueue(&f, "one");
        let two = enqueue(&f, "two");
        let polls = serve(&f.listener, 2, &deps, &mut || {});
        let offered: Vec<_> = polls.iter().filter_map(|p| p.answer["message"]["id"].as_str().map(str::to_string)).collect();
        assert_eq!(offered, vec![one.clone()], "one offer between the two concurrent polls: {:?}", polls.iter().map(|p| &p.answer).collect::<Vec<_>>());
        assert!(polls.iter().all(|p| p.status == 200 && p.path == "/root-inbox/poll"));
        assert_eq!(super::super::inbox_entry(&f.tile, &two).unwrap().state, inbox::State::Queued);
        unregister(&f.tile);
    }

    #[test]
    fn a_generation_replaced_between_the_checks_and_the_lock_is_refused() {
        let f = fixture("inbox-http-race", "inbox-http-race-g1");
        let mut group = Group::new();
        let engine = own_engine();
        let root = group.adopt(child("script", f.at, &f.token, &f.stamp, &script(&[hb()])).spawn().unwrap());
        let w = witness(root.0, root.1, &f.archive);
        let deps = Deps { caller: &socket_owner::caller, witness_of: &|_| Some(w.clone()), image_of: &socket_owner::process_image, engine: &engine, new_binds: &|| true };
        let tile = f.tile.clone();
        PAUSE.with(|p| *p.borrow_mut() = Some(Box::new(move || begin_generation(&tile, "inbox-http-race-g2"))));
        let answers = serve(&f.listener, 1, &deps, &mut || {});
        PAUSE.with(|p| *p.borrow_mut() = None);
        assert_eq!((answers[0].status, &answers[0].answer["error"]), (401, &json!("unknown_stamp")), "the lock-time re-check caught it");
        assert!(super::super::inbox_may_type(&f.tile, "inbox-http-race-g2"), "nothing was bound for either generation");
        unregister(&f.tile);
    }


    type Writes = std::sync::Arc<std::sync::Mutex<Vec<(String, String, String)>>>;
    type Gate = std::sync::Arc<dyn Fn(&str, &str) + Send + Sync>;
    type TermWrite = std::sync::Arc<dyn Fn(&str, &str, &str) -> Result<(), String> + Send + Sync>;

    fn no_gate() -> Gate { std::sync::Arc::new(|_, _| {}) }

    fn review_log(name: &str) -> Option<std::fs::File> {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let dir = std::env::var("INBOX_REPORT_DIR").ok()?;
        let _ = std::fs::create_dir_all(&dir);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        std::fs::File::create(std::path::Path::new(&dir).join(format!("{name}-{}-{n}.txt", std::process::id()))).ok()
    }

    fn trace(line: &str) {
        let Ok(dir) = std::env::var("INBOX_REPORT_DIR") else { return };
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(std::path::Path::new(&dir).join("server-trace.txt")) {
            let _ = writeln!(f, "{:?} {line}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis());
        }
    }

    fn recording(writes: &Writes, before: &Gate, gate: &Gate, lock_held: &std::sync::Arc<std::sync::atomic::AtomicBool>) -> TermWrite {
        let (writes, before, gate, lock_held) = (writes.clone(), before.clone(), gate.clone(), lock_held.clone());
        std::sync::Arc::new(move |id: &str, archive: &str, data: &str| {
            let free = (0..500).any(|_| {
                let free = !matches!(super::super::bus().try_lock(), Err(std::sync::TryLockError::WouldBlock));
                if !free { std::thread::sleep(Duration::from_millis(2)); }
                free
            });
            if !free { lock_held.store(true, std::sync::atomic::Ordering::SeqCst); }
            before(id, data);
            if archive.is_empty() || !super::super::generation_is_current(id, archive) { return Err(crate::term::STALE_BUS_WRITE.into()); }
            writes.lock().unwrap_or_else(|e| e.into_inner()).push((id.to_string(), archive.to_string(), data.to_string()));
            gate(id, data);
            Ok(())
        })
    }

    struct RealBus {
        at: SocketAddrV4,
        writes: Writes,
        write: TermWrite,
        lock_held: std::sync::Arc<std::sync::atomic::AtomicBool>,
        stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl RealBus {
        fn start(concurrent: bool, gate: Gate) -> RealBus { RealBus::start_with(concurrent, no_gate(), gate) }

        fn start_with(concurrent: bool, before: Gate, gate: Gate) -> RealBus {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let std::net::SocketAddr::V4(at) = listener.local_addr().unwrap() else { panic!("IPv4") };
            let writes: Writes = Default::default();
            let lock_held = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let write = recording(&writes, &before, &gate, &lock_held);
            let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let (flag, server_write) = (stop.clone(), write.clone());
            let thread = std::thread::spawn(move || {
                let mut handlers = Vec::new();
                while !flag.load(std::sync::atomic::Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, peer)) => {
                            stream.set_nonblocking(false).unwrap();
                            let w = server_write.clone();
                            let run = move || {
                                held_by_path(&stream);
                                trace(&format!("serve {peer} begin")); super::super::serve(stream, &*w, &|_: &str, _: Value| {}); trace(&format!("serve {peer} end"));
                            };
                            if concurrent { handlers.push(std::thread::spawn(run)); } else { run(); }
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(5)),
                        Err(e) => panic!("accept: {e}"),
                    }
                }
                for h in handlers { let _ = h.join(); }
            });
            RealBus { at, writes, write, lock_held, stop, thread: Some(thread) }
        }
        fn typed(&self, tile: &str) -> Vec<String> {
            self.writes.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|(id, _, _)| id == tile).map(|(_, _, d)| d.clone()).collect()
        }
        fn aimed(&self, tile: &str) -> Vec<(String, String)> {
            self.writes.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|(id, _, _)| id == tile).map(|(_, a, d)| (a.clone(), d.clone())).collect()
        }
        fn lock_was_held(&self) -> bool { self.lock_held.load(std::sync::atomic::Ordering::SeqCst) }
    }

    impl Drop for RealBus {
        fn drop(&mut self) {
            self.stop.store(true, std::sync::atomic::Ordering::SeqCst);
            if let Some(t) = self.thread.take() { let _ = t.join(); }
        }
    }

    static HOLD_PATH: std::sync::Mutex<Option<(String, usize, std::sync::Arc<dyn Fn() + Send + Sync>)>> = std::sync::Mutex::new(None);
    static HOLD_SEEN: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

    fn held_by_path(stream: &TcpStream) {
        if HOLD_PATH.lock().unwrap_or_else(|e| e.into_inner()).is_none() { return; }
        let mut buf = [0u8; 256];
        let deadline = Instant::now() + Duration::from_secs(5);
        let line = loop {
            let n = stream.peek(&mut buf).unwrap_or(0);
            let text = String::from_utf8_lossy(&buf[..n]).to_string();
            if text.contains("
") || Instant::now() >= deadline { break text; }
            std::thread::sleep(Duration::from_millis(2));
        };
        let path = line.split_whitespace().nth(1).unwrap_or("").to_string();
        let hook = {
            let mut seen = HOLD_SEEN.lock().unwrap_or_else(|e| e.into_inner());
            seen.push(path.clone());
            let count = seen.iter().filter(|p| **p == path).count();
            HOLD_PATH.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|(p, n, _)| *p == path && *n == count).map(|(_, _, f)| f.clone())
        };
        if let Some(hook) = hook { hook(); }
    }

    struct PathHolds;
    impl PathHolds {
        fn arm(serve: Option<(&str, usize, std::sync::Arc<dyn Fn() + Send + Sync>)>, lock: Option<(&str, usize, std::sync::Arc<dyn Fn() + Send + Sync>)>) -> PathHolds {
            HOLD_SEEN.lock().unwrap_or_else(|e| e.into_inner()).clear();
            *HOLD_PATH.lock().unwrap_or_else(|e| e.into_inner()) = serve.map(|(p, n, f)| (p.to_string(), n, f));
            *PAUSE_PATH.lock().unwrap_or_else(|e| e.into_inner()) = lock.map(|(p, n, f)| (p.to_string(), n, f));
            PAUSE_SEEN.lock().unwrap_or_else(|e| e.into_inner()).clear();
            PathHolds
        }
    }
    impl Drop for PathHolds {
        fn drop(&mut self) {
            *HOLD_PATH.lock().unwrap_or_else(|e| e.into_inner()) = None;
            *PAUSE_PATH.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
    }

    struct Root { pid: u32, created: u64, stdin: std::process::ChildStdin, answers: std::sync::mpsc::Receiver<Value>, steps: usize }

    impl Root {
        fn spawn(group: &mut Group, at: SocketAddrV4, stamp: &str) -> Root {
            let token = super::super::bus().lock().unwrap().token.clone();
            let mut c = child("repl", at, &token, stamp, "[]");
            c.stdout(Stdio::piped());
            if let Some(log) = review_log("root-stderr") { c.stderr(Stdio::from(log)); }
            let mut spawned = c.spawn().unwrap();
            let out = BufReader::new(spawned.stdout.take().unwrap());
            let (pid, created, stdin) = group.adopt_driven(spawned);
            let (tx, answers) = std::sync::mpsc::channel();
            std::thread::spawn(move || for line in out.lines() {
                let Ok(line) = line else { break };
                if let Some(answer) = line.find("INBOX_ANSWER ").map(|at| line[at + "INBOX_ANSWER ".len()..].trim()) { if tx.send(serde_json::from_str(answer).unwrap_or(Value::Null)).is_err() { break; } }
            });
            Root { pid, created, stdin, answers, steps: 0 }
        }
        fn step(&mut self, step: Value) -> Value {
            self.steps += 1;
            writeln!(self.stdin, "{step}").unwrap();
            self.stdin.flush().unwrap();
            match self.answers.recv_timeout(Duration::from_secs(40)) {
                Ok(answer) => answer,
                Err(e) => panic!("the root (pid {}) gave no answer to its step {} ({step}) within 40 s: {e}", self.pid, self.steps),
            }
        }
        fn call(&mut self, method: &str, path: &str, body: &str) -> (u16, Value) {
            let a = self.step(json!({ "m": method, "p": path, "b": body }));
            (a["status"].as_u64().unwrap_or(0) as u16, a["body"].clone())
        }
        fn heartbeat(&mut self) -> (u16, Value) { self.call("POST", "/root-inbox/heartbeat", r#"{"inFlight":null}"#) }
        fn poll(&mut self) -> (u16, Value) { self.call("GET", "/root-inbox/poll", "") }
        fn ack(&mut self, offered: &Value) -> (u16, Value) {
            self.call("POST", "/root-inbox/ack", &json!({ "id": offered["id"], "sha256": offered["sha256"], "outcome": "submit-resolved" }).to_string())
        }
    }

    struct Wired { witnesses: std::sync::Arc<std::sync::Mutex<std::collections::HashMap<String, AgentWitness>>>, _switch: std::sync::MutexGuard<'static, ()> }

    fn wired(root_inbox: bool) -> Wired {
        let switch = super::super::tests::switch_guard();
        super::super::ENABLED.store(true, std::sync::atomic::Ordering::SeqCst);
        super::super::set_root_inbox(root_inbox);
        let witnesses: std::sync::Arc<std::sync::Mutex<std::collections::HashMap<String, AgentWitness>>> = Default::default();
        let map = witnesses.clone();
        *super::super::root_test_deps::WITNESS.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(std::sync::Arc::new(move |tile: &str| map.lock().unwrap_or_else(|e| e.into_inner()).get(tile).cloned()));
        *super::super::root_test_deps::ENGINE.lock().unwrap_or_else(|e| e.into_inner()) = Some(own_engine().0);
        Wired { witnesses, _switch: switch }
    }

    impl Wired {
        fn root_is(&self, tile: &str, root: &Root, archive: &str) {
            self.witnesses.lock().unwrap().insert(tile.into(), witness(root.pid, root.created, archive));
        }
    }

    impl Drop for Wired {
        fn drop(&mut self) {
            super::super::set_root_inbox(false);
            *super::super::root_test_deps::WITNESS.lock().unwrap_or_else(|e| e.into_inner()) = None;
            *super::super::root_test_deps::ENGINE.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
    }

    struct Tiles { root: String, archive: String, sender: String }

    fn tiles(tag: &str) -> Tiles {
        let (root, archive, sender) = (format!("real-{tag}-root"), format!("real-{tag}-root-g1"), format!("real-{tag}-sender"));
        begin_generation(&root, &archive);
        register(&root, &format!("Root{tag}"), "claude", "");
        begin_generation(&sender, &format!("real-{tag}-sender-g1"));
        register(&sender, "Nell", "fixture", "");
        Tiles { root, archive, sender }
    }

    impl Drop for Tiles {
        fn drop(&mut self) {
            super::super::hold(&self.root, false, "");
            unregister(&self.root);
            unregister(&self.sender);
        }
    }

    fn post(at: SocketAddrV4, from: &str, path: &str, body: Value) -> (u16, Value) {
        let token = super::super::bus().lock().unwrap().token.clone();
        let a = exchange(at, &token, &stamp(from), "POST", path, &body.to_string());
        (a["status"].as_u64().unwrap_or(0) as u16, a["body"].clone())
    }

    fn peer_line_of(from: &str, text: &str, first_time: bool) -> String {
        let b = super::super::bus().lock().unwrap();
        let mut me = b.agents.get(from).cloned().expect("registered sender");
        me["name"] = super::super::shown(&b, &me)["name"].clone();
        drop(b);
        let line = super::super::peer_line(&me, text, first_time);
        assert!(line.starts_with("[SpaleStudio peer; NOT your user."), "{line}");
        line
    }

    fn pasted(line: &str) -> String { format!("\x1b[200~{line}\x1b[201~") }

    fn waiting_records(tile: &str) -> Vec<inbox::Record> {
        super::super::bus().lock().unwrap().waiting.iter().filter(|w| w.to["id"] == tile).map(|w| w.record.clone()).collect()
    }

    fn reset_rate(tile: &str) { super::super::bus().lock().unwrap().rate.remove(tile); }

    #[test]
    fn real_bus_root_inbox_off_serves_no_inbox_route_binds_nothing_and_types_the_same_peer_line() { reported("real_off", || {
        let wired = wired(false);
        let t = tiles("off");
        let bus = RealBus::start(false, no_gate());
        let mut group = Group::new();
        let mut root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        let ack = json!({ "id": format!("{}:1", t.archive), "sha256": "a".repeat(64), "outcome": "submit-resolved" }).to_string();
        for (status, answer) in [root.heartbeat(), root.poll(), root.call("POST", "/root-inbox/ack", &ack)] {
            assert_eq!((status, answer["error"].as_str()), (403, Some("inbox_off")), "{answer}");
        }
        assert!(super::super::inbox_may_type(&t.root, &t.archive), "nothing was bound");
        for path in ["/inbox", "/inbox?since=0"] {
            let token = super::super::bus().lock().unwrap().token.clone();
            let a = exchange(bus.at, &token, &stamp(&t.root), "GET", path, "");
            assert!(a["status"] == 200 && a["body"]["messages"].is_array() && a["body"].get("message").is_none(), "{path}: {a}");
        }
        let line = peer_line_of(&t.sender, "typed as today", true);
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "typed as today" }));
        assert_eq!(status, 200, "{answer}");
        assert_eq!(bus.typed(&t.root), vec![pasted(&line), "\r".to_string()]);
        let history = super::super::history();
        let last = history.as_array().unwrap().iter().rev().find(|m| m["to"] == t.root.as_str()).unwrap().clone();
        assert_eq!((last["text"].as_str(), last["via"].as_str()), (Some("typed as today"), Some("typed")));
        assert!(last["record"].as_str().unwrap().starts_with(&format!("{}:", t.archive)), "{last}");
        assert!(!bus.lock_was_held(), "the bus lock was held across a terminal write");
    }); }

    #[test]
    fn real_bus_a_bound_root_gets_direct_and_broadcast_sends_as_the_exact_peer_line_and_none_is_typed() { reported("real_bound", || {
        let wired = wired(true);
        let t = tiles("bound");
        let other = "real-bound-other";
        begin_generation(other, "real-bound-other-g1");
        register(other, "Otto", "fixture", "");
        let bus = RealBus::start(false, no_gate());
        let mut group = Group::new();
        let mut root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        assert_eq!(root.heartbeat().0, 200, "bound");
        assert!(!super::super::inbox_may_type(&t.root, &t.archive));

        let direct = peer_line_of(&t.sender, "direct one", true);
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "direct one" }));
        assert_eq!((status, &answer["inbox"]), (202, &json!(true)), "{answer}");
        let direct_id = answer["id"].as_str().unwrap().to_string();
        assert!(direct_id.starts_with(&format!("{}:", t.archive)));

        let to_root = peer_line_of(&t.sender, "to everyone", false);
        let to_other = peer_line_of(&t.sender, "to everyone", true);
        let (_, answer) = post(bus.at, &t.sender, "/broadcast", json!({ "text": "to everyone" }));
        assert_eq!(answer["inbox"], 1, "{answer}");
        assert_eq!(bus.typed(other), vec![pasted(&to_other), "\r".to_string()]);
        assert!(bus.typed(&t.root).is_empty(), "a bound root is never typed into");

        let (status, offered) = root.poll();
        assert_eq!(status, 200, "{offered}");
        let m = offered["message"].clone();
        assert_eq!((m["id"].as_str(), m["text"].as_str()), (Some(direct_id.as_str()), Some(direct.as_str())));
        assert_eq!(m["sha256"].as_str(), Some(inbox::sha256_hex(&direct).as_str()));
        assert_eq!(root.ack(&m).0, 200);
        let (_, offered) = root.poll();
        let m = offered["message"].clone();
        assert_eq!(m["text"].as_str(), Some(to_root.as_str()));
        assert_eq!(m["sha256"].as_str(), Some(inbox::sha256_hex(&to_root).as_str()));
        assert_eq!(root.ack(&m).0, 200);
        assert_eq!(root.poll().1["message"], Value::Null);
        assert_eq!(super::super::inbox_entry(&t.root, &direct_id).unwrap().state, inbox::State::SubmitResolved);
        let history = super::super::history();
        let mine: Vec<_> = history.as_array().unwrap().iter().filter(|m| m["to"] == t.root.as_str()).collect();
        assert_eq!(mine.iter().map(|m| (m["text"].as_str().unwrap(), m["via"].as_str().unwrap())).collect::<Vec<_>>(), vec![("direct one", "inbox"), ("to everyone", "inbox")]);
        assert!(bus.typed(&t.root).is_empty());
        assert!(!bus.lock_was_held());
        unregister(other);
    }); }

    #[test]
    fn real_bus_waiting_messages_move_to_the_inbox_at_bind_once_with_the_same_id_hash_and_order() { reported("real_move", || {
        let wired = wired(true);
        let t = tiles("move");
        let bus = RealBus::start(false, no_gate());
        let mut group = Group::new();
        let mut root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        super::super::hold(&t.root, true, "agent");
        let texts = ["first waiting", "second waiting", "third waiting"];
        for text in texts {
            let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": text }));
            assert_eq!((status, &answer["waiting"]), (202, &json!(true)), "{answer}");
        }
        let records = waiting_records(&t.root);
        assert_eq!(records.len(), 3);
        for (i, (record, text)) in records.iter().zip(texts).enumerate() {
            assert_eq!(record.text, peer_line_of(&t.sender, text, i == 0), "the waiting record is the prepared peer line");
            assert_eq!(record.sha256, inbox::sha256_hex(&record.text));
        }
        assert_eq!(root.heartbeat().0, 200);
        assert!(waiting_records(&t.root).is_empty(), "moved, not copied");
        for record in &records {
            let (status, offered) = root.poll();
            assert_eq!(status, 200);
            let m = offered["message"].clone();
            assert_eq!((m["id"].as_str().unwrap(), m["text"].as_str().unwrap(), m["sha256"].as_str().unwrap()),
                (record.id.as_str(), record.text.as_str(), record.sha256.as_str()), "same id, bytes and hash, in order");
            assert_eq!(root.ack(&m).0, 200);
        }
        assert_eq!(root.poll().1["message"], Value::Null);
        super::super::hold(&t.root, false, "");
        for _ in 0..20 { if !super::super::deliver_waiting(&*bus.write, &|_: &str, _: Value| {}) { break; } }
        assert!(bus.typed(&t.root).is_empty());
    }); }

    #[test]
    fn real_bus_a_bind_waits_for_a_message_being_typed_and_that_message_is_never_offered() { reported("real_ticket", || {
        let wired = wired(true);
        let t = tiles("ticket");
        let (pasted_tx, pasted_rx) = std::sync::mpsc::channel::<()>();
        let (enter_tx, enter_rx) = std::sync::mpsc::channel::<()>();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let (pasted_tx, enter_tx, release_rx) = (std::sync::Mutex::new(pasted_tx), std::sync::Mutex::new(enter_tx), std::sync::Mutex::new(release_rx));
        let root_id = t.root.clone();
        let gate: Gate = std::sync::Arc::new(move |id: &str, data: &str| {
            if id != root_id { return; }
            if data.starts_with("\x1b[200~") { let _ = pasted_tx.lock().unwrap().send(()); return; }
            let _ = enter_tx.lock().unwrap().send(());
            let _ = release_rx.lock().unwrap().recv_timeout(Duration::from_secs(30));
        });
        let bus = RealBus::start(false, gate);
        let mut group = Group::new();
        let mut root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        super::super::hold(&t.root, true, "agent");
        let (status, _) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "being typed" }));
        assert_eq!(status, 202);
        let record = waiting_records(&t.root).pop().unwrap();
        super::super::hold(&t.root, false, "");
        let write = bus.write.clone();
        let waited = record.id.clone();
        let flush = std::thread::spawn(move || {
            for _ in 0..20 {
                super::super::deliver_waiting(&*write, &|_: &str, _: Value| {});
                if !super::super::bus().lock().unwrap().waiting.iter().any(|w| w.record.id == waited) { break; }
            }
        });
        pasted_rx.recv_timeout(Duration::from_secs(30)).expect("pasted within 30 s");
        let (status, answer) = root.heartbeat();
        assert_eq!((status, answer["error"].as_str()), (409, Some("typing_in_flight")), "{answer}");
        enter_rx.recv_timeout(Duration::from_secs(30)).expect("at its Enter");
        let (status, answer) = root.heartbeat();
        assert_eq!((status, answer["error"].as_str()), (409, Some("typing_in_flight")), "{answer}");
        release_tx.send(()).unwrap();
        flush.join().unwrap();
        assert_eq!(root.heartbeat().0, 200);
        assert_eq!(root.poll().1["message"], Value::Null);
        assert!(super::super::inbox_entry(&t.root, &record.id).is_none(), "never moved to the inbox");
        assert_eq!(bus.typed(&t.root), vec![pasted(&record.text), "\r".to_string()], "typed exactly once");
        assert!(!bus.lock_was_held());
    }); }

    #[test]
    fn real_bus_a_send_and_a_bind_on_two_connections_at_once_take_exactly_one_path() { reported("real_race", || {
        let wired = wired(true);
        let t = tiles("race");
        let (enter_tx, enter_rx) = std::sync::mpsc::channel::<()>();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let (enter_tx, release_rx) = (std::sync::Mutex::new(enter_tx), std::sync::Mutex::new(release_rx));
        let root_id = t.root.clone();
        let gate: Gate = std::sync::Arc::new(move |id: &str, data: &str| {
            if id == root_id && data == "\r" {
                let _ = enter_tx.lock().unwrap().send(());
                let _ = release_rx.lock().unwrap().recv_timeout(Duration::from_secs(30));
            }
        });
        let bus = RealBus::start(true, gate);
        let mut group = Group::new();
        let root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        let (checking_tx, checking_rx) = std::sync::mpsc::channel::<()>();
        let (go_tx, go_rx) = std::sync::mpsc::channel::<()>();
        let (checking_tx, go_rx) = (std::sync::Mutex::new(checking_tx), std::sync::Mutex::new(go_rx));
        let w = witness(root.pid, root.created, &t.archive);
        let paused = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let pause = paused.clone();
        *super::super::root_test_deps::WITNESS.lock().unwrap() = Some(std::sync::Arc::new(move |_: &str| {
            if pause.swap(false, std::sync::atomic::Ordering::SeqCst) {
                let _ = checking_tx.lock().unwrap().send(());
                let _ = go_rx.lock().unwrap().recv_timeout(Duration::from_secs(30));
            }
            Some(w.clone())
        }));
        let bind = std::thread::spawn(move || { let mut root = root; let answer = root.heartbeat(); (root, answer) });
        checking_rx.recv_timeout(Duration::from_secs(30)).expect("the bind is in its checks");
        let (at, sender, to) = (bus.at, t.sender.clone(), t.root.clone());
        let send = std::thread::spawn(move || post(at, &sender, "/send", json!({ "to": to, "text": "raced" })));
        enter_rx.recv_timeout(Duration::from_secs(30)).expect("the send was routed to typing and is at its Enter");
        go_tx.send(()).unwrap();
        let (mut root, (status, answer)) = bind.join().unwrap();
        assert_eq!((status, answer["error"].as_str()), (409, Some("typing_in_flight")), "{answer}");
        release_tx.send(()).unwrap();
        let (status, answer) = send.join().unwrap();
        assert_eq!(status, 200, "{answer}");
        assert_eq!(root.heartbeat().0, 200);
        assert_eq!(root.poll().1["message"], Value::Null);
        let raced = peer_line_of(&t.sender, "raced", true);
        assert_eq!(bus.typed(&t.root), vec![pasted(&raced), "\r".to_string()]);
        let after = peer_line_of(&t.sender, "after the bind", false);
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "after the bind" }));
        assert_eq!((status, &answer["inbox"]), (202, &json!(true)), "{answer}");
        let (_, offered) = root.poll();
        assert_eq!(offered["message"]["text"].as_str(), Some(after.as_str()));
        assert_eq!(bus.typed(&t.root).len(), 2, "nothing more was typed");
        assert!(!bus.lock_was_held());
    }); }

    #[test]
    fn real_bus_a_full_inbox_refuses_the_next_send_and_loses_nothing() { reported("real_full", || {
        let wired = wired(true);
        let t = tiles("full");
        let bus = RealBus::start(false, no_gate());
        let mut group = Group::new();
        let mut root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        assert_eq!(root.heartbeat().0, 200);
        let mut ids = Vec::new();
        for i in 0..inbox::MAX_PENDING {
            reset_rate(&t.sender);
            let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": format!("queued {i}") }));
            assert_eq!(status, 202, "{answer}");
            ids.push(answer["id"].as_str().unwrap().to_string());
        }
        reset_rate(&t.sender);
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "one too many" }));
        assert_eq!((status, answer["error"].as_str()), (429, Some("inbox_full")), "{answer}");
        reset_rate(&t.sender);
        let (_, answer) = post(bus.at, &t.sender, "/broadcast", json!({ "text": "for all" }));
        assert!(answer["errors"].as_array().unwrap().iter().any(|e| e["to"] == t.root.as_str()), "the root's copy is refused: {answer}");
        assert_eq!(super::super::bus().lock().unwrap().inbox.pending(&t.root, &t.archive), inbox::MAX_PENDING, "nothing queued beyond, nothing dropped");
        assert!(ids.iter().all(|id| super::super::inbox_entry(&t.root, id).is_some_and(|e| e.state == inbox::State::Queued)));
        let (_, offered) = root.poll();
        assert_eq!(offered["message"]["id"].as_str(), Some(ids[0].as_str()));
        assert_eq!(root.ack(&offered["message"]).0, 200);
        reset_rate(&t.sender);
        assert_eq!(post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "room again" })).0, 202);
        assert!(bus.typed(&t.root).is_empty());
    }); }

    #[test]
    fn real_bus_turning_root_inbox_off_never_returns_a_bound_generation_to_typing() { reported("real_toggle", || {
        let wired = wired(true);
        let t = tiles("toggle");
        let bus = RealBus::start(false, no_gate());
        let mut group = Group::new();
        let mut root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        assert_eq!(root.heartbeat().0, 200);
        super::super::set_root_inbox(false);
        let line = peer_line_of(&t.sender, "while off", true);
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "while off" }));
        assert_eq!((status, &answer["inbox"]), (202, &json!(true)), "{answer}");
        assert_eq!(root.heartbeat().0, 200);
        let (status, offered) = root.poll();
        assert_eq!((status, offered["message"]["text"].as_str()), (200, Some(line.as_str())));
        assert_eq!(root.ack(&offered["message"]).0, 200);
        assert!(bus.typed(&t.root).is_empty());
        begin_generation(&t.root, "real-toggle-root-g2");
        let mut successor = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &successor, "real-toggle-root-g2");
        let (status, answer) = successor.heartbeat();
        assert_eq!((status, answer["error"].as_str()), (403, Some("inbox_off")), "no new bind while off: {answer}");
        assert!(super::super::inbox_may_type(&t.root, "real-toggle-root-g2"));
        let (status, answer) = root.heartbeat();
        assert_eq!((status, answer["error"].as_str()), (401, Some("unknown_stamp")), "{answer}");
        assert_eq!(root.poll().0, 401);
        let typed = peer_line_of(&t.sender, "to the successor", false);
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "to the successor" }));
        assert_eq!(status, 200, "{answer}");
        assert_eq!(bus.typed(&t.root), vec![pasted(&typed), "\r".to_string()]);
    }); }

    struct Lease(i64);
    impl Drop for Lease { fn drop(&mut self) { super::super::bus().lock().unwrap().inbox.set_lease(self.0); } }

    #[test]
    fn real_bus_one_offer_at_a_time_duplicate_reports_lapsed_leases_and_stale_stamps() { reported("real_lease", || {
        let wired = wired(true);
        let t = tiles("lease");
        let bus = RealBus::start(true, no_gate());
        let mut group = Group::new();
        let mut root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        assert_eq!(root.heartbeat().0, 200);
        for text in ["lease one", "lease two"] {
            assert_eq!(post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": text })).0, 202);
        }
        let both = root.step(json!({ "double": true }));
        let both = both.as_array().unwrap();
        assert!(both.iter().all(|a| a["status"] == 200), "{both:?}");
        let offers: Vec<&Value> = both.iter().map(|a| &a["body"]["message"]).filter(|m| !m.is_null()).collect();
        assert_eq!(offers.len(), 1, "{both:?}");
        let first = offers[0].clone();
        assert_eq!(first["text"].as_str(), Some(peer_line_of(&t.sender, "lease one", true).as_str()));
        assert_eq!(root.ack(&first).0, 200);
        let (status, answer) = root.ack(&first);
        assert_eq!((status, answer["error"].as_str()), (409, Some("not_offered")), "a duplicate report changes nothing");
        let _lease = Lease(super::super::bus().lock().unwrap().inbox.set_lease(300));
        assert_eq!(root.heartbeat().0, 200);
        let (_, offered) = root.poll();
        let second = offered["message"].clone();
        assert_eq!(second["text"].as_str(), Some(peer_line_of(&t.sender, "lease two", false).as_str()));
        std::thread::sleep(Duration::from_millis(700));
        assert_eq!(root.heartbeat().0, 200);
        assert!(matches!(super::super::inbox_entry(&t.root, second["id"].as_str().unwrap()).unwrap().state, inbox::State::Uncertain(_)));
        assert_eq!(root.poll().1["message"], Value::Null);
        let (status, answer) = root.ack(&second);
        assert_eq!((status, &answer["late"]), (200, &json!(true)), "a late report is a note: {answer}");
        assert!(bus.typed(&t.root).is_empty());
        begin_generation(&t.root, "real-lease-root-g2");
        assert_eq!(root.heartbeat().0, 401);
        assert_eq!(root.poll().0, 401);
        assert!(bus.typed(&t.root).is_empty());
    }); }


    struct TokenSwap(String);
    impl TokenSwap {
        fn rotate() -> TokenSwap {
            let mut b = super::super::bus().lock().unwrap();
            TokenSwap(std::mem::replace(&mut b.token, "rotated-token-of-a-later-studio".into()))
        }
    }
    impl Drop for TokenSwap {
        fn drop(&mut self) { super::super::bus().lock().unwrap_or_else(|e| e.into_inner()).token = std::mem::take(&mut self.0); }
    }

    fn signal() -> (std::sync::Arc<std::sync::Mutex<std::sync::mpsc::Sender<()>>>, std::sync::mpsc::Receiver<()>) {
        let (tx, rx) = std::sync::mpsc::channel();
        (std::sync::Arc::new(std::sync::Mutex::new(tx)), rx)
    }

    struct Plugin { pid: u32, out: std::process::ChildStdout }
    fn plugin(group: &mut Group, wired: &Wired, at: SocketAddrV4, tile: &str, archive: &str, stamp: &str, ticks: u32) -> Plugin {
        let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let token = super::super::bus().lock().unwrap().token.clone();
        let mut cmd = Command::new("node");
        cmd.args(["--import", "tsx"]).arg(repo.join("scripts/inbox-mod-harness.ts"))
            .env("SPALE_BUS_URL", format!("http://{at}")).env("SPALE_BUS_TOKEN", &token).env("SPALE_AGENT_ID", stamp)
            .env("INBOX_TICKS", ticks.to_string()).current_dir(&repo)
            .creation_flags(0x0800_0000).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let mut spawned = cmd.spawn().expect("node on PATH");
        let out = spawned.stdout.take().unwrap();
        if unsafe { AssignProcessToJobObject(group.job, spawned.as_raw_handle() as isize) } == 0 { let _ = spawned.kill(); let _ = spawned.wait(); panic!("job assignment"); }
        let pid = spawned.id();
        let created = crate::terminal_runtime::process_generation(pid).expect("creation time");
        let mut go = spawned.stdin.take().expect("stdin");
        group.children.push(spawned);
        wired.witnesses.lock().unwrap().insert(tile.into(), witness(pid, created, archive));
        *super::super::root_test_deps::ENGINE.lock().unwrap() = Some(socket_owner::process_image(pid, created).unwrap().sha256);
        writeln!(go, "go").unwrap();
        Plugin { pid, out }
    }
    fn plugin_report(group: &mut Group, p: Plugin) -> Value {
        let deadline = Instant::now() + Duration::from_secs(60);
        while !group.exited(p.pid) { assert!(Instant::now() < deadline, "the plugin harness did not finish"); std::thread::sleep(Duration::from_millis(20)); }
        let mut line = String::new();
        BufReader::new(p.out).read_line(&mut line).unwrap();
        serde_json::from_str(line.trim()).unwrap_or(Value::Null)
    }
    fn wait_for(what: &str, ready: &dyn Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !ready() { assert!(Instant::now() < deadline, "timed out waiting for {what}"); std::thread::sleep(Duration::from_millis(10)); }
    }
    fn bound(tile: &str, archive: &str) -> bool { super::super::bus().lock().unwrap().inbox.is_bound(tile, archive) }

    #[test]
    fn real_bus_a_waiting_write_that_panics_after_its_paste_is_never_queued_or_offered_again() { reported("real_unwind", || {
        let wired = wired(true);
        let t = tiles("unwind");
        let root_id = t.root.clone();
        let gate: Gate = std::sync::Arc::new(move |id: &str, data: &str| {
            if id == root_id && data.starts_with("\x1b[200~") { panic!("test: the terminal write failed part-way"); }
        });
        let bus = RealBus::start(false, gate);
        let mut group = Group::new();
        let mut root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        super::super::hold(&t.root, true, "agent");
        assert_eq!(post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "half written" })).0, 202);
        let record = waiting_records(&t.root).pop().unwrap();
        super::super::hold(&t.root, false, "");
        let unwound = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| super::super::deliver_waiting(&*bus.write, &|_: &str, _: Value| {})));
        assert!(unwound.is_err(), "the write panicked");
        assert!(super::super::bus().lock().is_ok(), "the panic was outside the bus lock: not poisoned");
        assert_eq!(bus.typed(&t.root), vec![pasted(&record.text)], "the paste may be in the terminal");
        assert!(waiting_records(&t.root).is_empty(), "never back in the queue a bind would move");
        let history = super::super::history();
        let entry = history.as_array().unwrap().iter().rev().find(|m| m["record"] == record.id.as_str()).unwrap().clone();
        assert_eq!(entry["status"], "uncertain", "uncertain, not 'not written': {entry}");
        assert_eq!(root.heartbeat().0, 200);
        assert_eq!(root.poll().1["message"], Value::Null);
        assert!(super::super::inbox_entry(&t.root, &record.id).is_none());
    }); }

    #[test]
    fn real_bus_a_replacement_right_before_the_paste_or_enter_fence_gets_zero_bytes_and_no_offer() { reported("real_fence", || {
        let wired = wired(true);
        let t = tiles("fence");
        let root_id = t.root.clone();
        let phase = std::sync::Arc::new(std::sync::atomic::AtomicU8::new(0));
        let next = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let (p, n) = (phase.clone(), next.clone());
        let before: Gate = std::sync::Arc::new(move |id: &str, data: &str| {
            let at_paste = data.starts_with("\x1b[200~");
            let hit = id == root_id && match p.load(std::sync::atomic::Ordering::SeqCst) { 1 => at_paste, 2 => data == "\r", _ => false };
            if !hit { return; }
            p.store(0, std::sync::atomic::Ordering::SeqCst);
            let replacement = n.lock().unwrap().clone();
            begin_generation(id, &replacement);
            super::super::inbox_bind(id, witness(1, 1, &replacement)).unwrap();
        });
        let bus = RealBus::start_with(false, before, no_gate());
        phase.store(1, std::sync::atomic::Ordering::SeqCst);
        *next.lock().unwrap() = "real-fence-root-g2".into();
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "for g1, pasted into g2?" }));
        assert_eq!(status, 503, "{answer}");
        assert!(bus.aimed(&t.root).is_empty(), "zero bytes reached the replacement");
        assert_eq!(super::super::bus().lock().unwrap().inbox.pending(&t.root, "real-fence-root-g2"), 0, "and nothing for g1 is in g2's inbox");
        begin_generation(&t.root, "real-fence-root-g3");
        phase.store(2, std::sync::atomic::Ordering::SeqCst);
        *next.lock().unwrap() = "real-fence-root-g4".into();
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "for g3, its Enter into g4?" }));
        assert_eq!(status, 503, "{answer}");
        let aimed = bus.aimed(&t.root);
        assert_eq!(aimed.len(), 1, "the paste into g3 only, no Enter anywhere: {aimed:?}");
        assert_eq!(aimed[0].0, "real-fence-root-g3");
        assert!(aimed[0].1.starts_with("\x1b[200~"));
        assert_eq!(super::super::bus().lock().unwrap().inbox.pending(&t.root, "real-fence-root-g4"), 0);
        drop(wired);
    }); }

    #[test]
    fn real_bus_turning_root_inbox_off_while_a_bind_is_validated_admits_no_new_bind() { reported("real_off_late", || {
        let wired = wired(true);
        let t = tiles("offlate");
        let bus = RealBus::start(false, no_gate());
        let mut group = Group::new();
        let root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        let w = witness(root.pid, root.created, &t.archive);
        let (checking, checking_rx) = signal();
        let (go, go_rx) = std::sync::mpsc::channel::<()>();
        let go_rx = std::sync::Mutex::new(go_rx);
        let first = std::sync::atomic::AtomicBool::new(true);
        *super::super::root_test_deps::WITNESS.lock().unwrap() = Some(std::sync::Arc::new(move |_: &str| {
            if first.swap(false, std::sync::atomic::Ordering::SeqCst) {
                let _ = checking.lock().unwrap().send(());
                let _ = go_rx.lock().unwrap().recv_timeout(Duration::from_secs(30));
            }
            Some(w.clone())
        }));
        let bind = std::thread::spawn(move || { let mut root = root; let answer = root.heartbeat(); (root, answer) });
        checking_rx.recv_timeout(Duration::from_secs(30)).expect("the bind is in its checks");
        super::super::set_root_inbox(false);
        go.send(()).unwrap();
        let (_root, (status, answer)) = bind.join().unwrap();
        assert_eq!((status, answer["error"].as_str()), (403, Some("inbox_off")), "{answer}");
        assert!(!bound(&t.root, &t.archive), "no binding was established after OFF");
        assert!(super::super::inbox_may_type(&t.root, &t.archive));
        drop(wired);
    }); }

    #[test]
    fn real_bus_the_real_plugin_stops_for_good_on_a_stale_generation_while_off_and_on_a_rotated_token() { reported("real_plugin_stop", || {
        let wired = wired(true);
        let t = tiles("pstop");
        let bus = RealBus::start(true, no_gate());
        let mut group = Group::new();
        let first = plugin(&mut group, &wired, bus.at, &t.root, &t.archive, &stamp(&t.root), 8);
        wait_for("the plugin's bind", &|| bound(&t.root, &t.archive));
        let line = peer_line_of(&t.sender, "before the stop", true);
        assert_eq!(post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "before the stop" })).0, 202);
        let report = plugin_report(&mut group, first);
        assert_eq!((&report["submitted"], &report["stopped"]), (&json!([line]), &json!(false)), "{report}");
        let old = stamp(&t.root);
        super::super::set_root_inbox(false);
        begin_generation(&t.root, "real-pstop-root-g2");
        let stale = plugin(&mut group, &wired, bus.at, &t.root, &t.archive, &old, 4);
        let report = plugin_report(&mut group, stale);
        assert_eq!((&report["submitted"], &report["stopped"]), (&json!([]), &json!(true)), "{report}");
        super::super::set_root_inbox(true);
        let g2 = "real-pstop-root-g2";
        let rotated = plugin(&mut group, &wired, bus.at, &t.root, g2, &stamp(&t.root), 12);
        wait_for("the second plugin's bind", &|| bound(&t.root, g2));
        let swap = TokenSwap::rotate();
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "after the rotation" }));
        assert_eq!((status, &answer["inbox"]), (202, &json!(true)), "{answer}");
        let id = answer["id"].as_str().unwrap().to_string();
        let report = plugin_report(&mut group, rotated);
        drop(swap);
        assert_eq!((&report["submitted"], &report["stopped"]), (&json!([]), &json!(true)), "{report}");
        assert_eq!(super::super::inbox_entry(&t.root, &id).unwrap().state, inbox::State::Queued, "never offered");
        let token = super::super::bus().lock().unwrap().token.clone();
        let a = exchange(bus.at, &token, &stamp(&t.root), "GET", "/inbox?since=0", "");
        assert!(a["status"] == 200 && a["body"]["messages"].is_array(), "{a}");
        drop(wired);
    }); }

    #[test]
    fn real_bus_a_poll_reply_that_arrives_after_a_permanent_rejection_submits_nothing() { reported("real_plugin_late", || {
        let wired = wired(true);
        let t = tiles("plate");
        let (beat_held, beat_held_rx) = signal();
        let (poll_held, poll_held_rx) = signal();
        let (release_beat, release_beat_rx) = std::sync::mpsc::channel::<()>();
        let (release_poll, release_poll_rx) = std::sync::mpsc::channel::<()>();
        let (release_beat_rx, release_poll_rx) = (std::sync::Mutex::new(release_beat_rx), std::sync::Mutex::new(release_poll_rx));
        let _holds = PathHolds::arm(
            Some(("/root-inbox/heartbeat", 2, std::sync::Arc::new(move || { let _ = beat_held.lock().unwrap().send(()); let _ = release_beat_rx.lock().unwrap().recv_timeout(Duration::from_secs(30)); }))),
            Some(("/root-inbox/poll", 2, std::sync::Arc::new(move || { let _ = poll_held.lock().unwrap().send(()); let _ = release_poll_rx.lock().unwrap().recv_timeout(Duration::from_secs(30)); }))));
        let bus = RealBus::start(true, no_gate());
        let mut group = Group::new();
        let p = plugin(&mut group, &wired, bus.at, &t.root, &t.archive, &stamp(&t.root), 6);
        beat_held_rx.recv_timeout(Duration::from_secs(30)).expect("tick 2's heartbeat is held");
        poll_held_rx.recv_timeout(Duration::from_secs(30)).expect("tick 2's poll waits before its lock");
        assert!(bound(&t.root, &t.archive), "bound in tick 1");
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "offered too late" }));
        assert_eq!(status, 202, "{answer}");
        let id = answer["id"].as_str().unwrap().to_string();
        let swap = TokenSwap::rotate();
        release_beat.send(()).unwrap();
        wait_for("the held heartbeat to be answered", &|| { let seen = HOLD_SEEN.lock().unwrap(); seen.iter().filter(|p| *p == "/root-inbox/heartbeat").count() >= 2 });
        std::thread::sleep(Duration::from_millis(300));
        release_poll.send(()).unwrap();
        let report = plugin_report(&mut group, p);
        drop(swap);
        assert_eq!((&report["submitted"], &report["stopped"]), (&json!([]), &json!(true)), "{report}");
        let state = super::super::inbox_entry(&t.root, &id).unwrap().state;
        assert!(matches!(state, inbox::State::Offered { .. } | inbox::State::Uncertain(_)), "offered to a stopped plugin, never resolved: {state:?}");
        drop(wired);
    }); }

    #[test]
    fn real_bus_the_real_plugin_keeps_its_bound_generation_after_root_inbox_turns_off() { reported("real_plugin_off", || {
        let wired = wired(true);
        let t = tiles("poff");
        let bus = RealBus::start(true, no_gate());
        let mut group = Group::new();
        let p = plugin(&mut group, &wired, bus.at, &t.root, &t.archive, &stamp(&t.root), 14);
        wait_for("the plugin's bind", &|| bound(&t.root, &t.archive));
        let one = peer_line_of(&t.sender, "while on", true);
        let (_, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "while on" }));
        let first = answer["id"].as_str().unwrap().to_string();
        wait_for("the first submit", &|| super::super::inbox_entry(&t.root, &first).is_some_and(|e| e.state == inbox::State::SubmitResolved));
        super::super::set_root_inbox(false);
        let two = peer_line_of(&t.sender, "after off", false);
        let (status, answer) = post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "after off" }));
        assert_eq!((status, &answer["inbox"]), (202, &json!(true)), "{answer}");
        let report = plugin_report(&mut group, p);
        assert_eq!((&report["submitted"], &report["stopped"]), (&json!([one, two]), &json!(false)), "{report}");
        assert!(bus.typed(&t.root).is_empty());
        drop(wired);
    }); }

    #[test]
    fn real_bus_a_stale_waiting_snapshot_is_never_admitted_after_its_record_left_the_ledger() { reported("real_snapshot", || {
        let wired = wired(true);
        let t = tiles("snap");
        let bus = RealBus::start(false, no_gate());
        let mut group = Group::new();
        let mut root = Root::spawn(&mut group, bus.at, &stamp(&t.root));
        wired.root_is(&t.root, &root, &t.archive);
        super::super::hold(&t.root, true, "agent");
        assert_eq!(post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": "snapshotted" })).0, 202);
        let snapshot = super::super::bus().lock().unwrap().waiting.iter().find(|w| w.to["id"] == t.root.as_str()).cloned().unwrap();
        assert_eq!(root.heartbeat().0, 200, "bound: the waiting message moved in");
        let (_, offered) = root.poll();
        assert_eq!(offered["message"]["id"].as_str(), Some(snapshot.record.id.as_str()));
        assert_eq!(root.ack(&offered["message"]).0, 200);
        for i in 0..=inbox::MAX_FINAL {
            reset_rate(&t.sender);
            assert_eq!(post(bus.at, &t.sender, "/send", json!({ "to": t.root, "text": format!("filler {i}") })).0, 202);
            let (_, offered) = root.poll();
            assert_eq!(root.ack(&offered["message"]).0, 200);
        }
        assert!(super::super::inbox_entry(&t.root, &snapshot.record.id).is_none(), "its final record was pruned");
        super::super::hold(&t.root, false, "");
        assert!(matches!(super::super::admit_waiting(&snapshot), super::super::Admit::Gone), "a snapshot no longer queued is never admitted");
        assert!(super::super::inbox_entry(&t.root, &snapshot.record.id).is_none(), "not accepted again");
        assert_eq!(root.poll().1["message"], Value::Null, "nothing offered");
        assert!(bus.typed(&t.root).is_empty(), "nothing written");
    }); }
}
