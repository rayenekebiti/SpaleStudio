use serde_json::Value;
pub(super) const PATH: &str = "/spale-addons/v1/status";
const MAX_BODY: usize = 64 * 1024;
fn answer(status: &str, body: &str) -> Vec<u8> {
    format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).into_bytes()
}
pub(super) fn response(raw: &[u8], authenticated: bool, inspect: impl FnOnce() -> Value) -> Option<Vec<u8>> {
    let text = std::str::from_utf8(raw).ok()?;
    let mut first = text.split("\r\n").next()?.split_whitespace();
    let method = first.next()?;
    let path = first.next()?;
    if path != PATH { return None; }
    if method != "GET" { return Some(answer("405 Method Not Allowed", "{}")); }
    if !matches!(first.next(), Some("HTTP/1.0" | "HTTP/1.1")) || first.next().is_some() {
        return Some(answer("400 Bad Request", "{}"));
    }
    let Some((headers, body)) = text.split_once("\r\n\r\n") else { return Some(answer("400 Bad Request", "{}")); };
    let mut tokens = 0;
    for line in headers.split("\r\n").skip(1) {
        let Some((key,value)) = line.split_once(':') else { return Some(answer("400 Bad Request", "{}")); };
        if key.eq_ignore_ascii_case("origin") || key.eq_ignore_ascii_case("sec-fetch-site") {
            return Some(answer("403 Forbidden", "{}"));
        }
        if key.eq_ignore_ascii_case("x-spale-token") { tokens += 1; }
        if key.eq_ignore_ascii_case("transfer-encoding") || (key.eq_ignore_ascii_case("content-length") && value.trim() != "0") {
            return Some(answer("400 Bad Request", "{}"));
        }
    }
    if raw.len() > 16 * 1024 || !body.is_empty() { return Some(answer("400 Bad Request", "{}")); }
    if !authenticated || tokens != 1 { return Some(answer("403 Forbidden", "{}")); }
    let body = inspect().to_string();
    if body.len() > MAX_BODY { return Some(answer("503 Service Unavailable", "{}")); }
    Some(answer("200 OK", &body))
}

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::time::{Duration, Instant};
pub(super) const ENDPOINT_NAME: &str = "studio-hook-status-endpoint.json";

pub(super) fn start(root: PathBuf, version: &str, inspect: fn() -> Value) -> Result<(), String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| "Could not bind addon status service.")?;
    listener.set_nonblocking(true).map_err(|_| "Could not configure addon status service.")?;
    let port = listener.local_addr().map_err(|_| "Could not read addon status endpoint.")?.port();
    let mut random = [0u8; 32];
    getrandom::fill(&mut random).map_err(|_| "Could not secure addon status service.")?;
    let token: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let descriptor = serde_json::json!({"schema":1,"owner":"spalestudio","host":"127.0.0.1",
        "port":port,"token":token,"pid":std::process::id(),"version":version});
    std::fs::create_dir_all(&root).map_err(|_| "Could not open addon status folder.")?;
    let tag = token[..16].to_string();
    let (ready, begin) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new().name("spale-addon-status".into()).spawn(move || {
        if begin.recv().is_err() { return; }
        serve(listener, &token, inspect, || true);
    }).map_err(|_| "Could not start addon status service.")?;
    publish_descriptor(&root, &descriptor, &tag).map_err(|_| "Could not publish addon status endpoint.")?;
    ready.send(()).map_err(|_| "Addon status service stopped.".into())
}

pub(super) fn publish_descriptor(root: &std::path::Path, descriptor: &Value, tag: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(root)?;
    let endpoint = root.join(ENDPOINT_NAME);
    let temporary = root.join(format!(".{ENDPOINT_NAME}.{}-{tag}.tmp", std::process::id()));
    let result = std::fs::write(&temporary, descriptor.to_string()).and_then(|()| std::fs::rename(&temporary, &endpoint));
    if result.is_err() { let _ = std::fs::remove_file(&temporary); }
    result
}


pub(super) fn serve(listener: TcpListener, token: &str, inspect: impl Fn() -> Value, running: impl Fn() -> bool) {
    while running() {
        match listener.accept() {
            Ok((stream, peer)) if peer.ip().is_loopback() => handle_stream(stream, token, &inspect),
            Ok(_) => {},
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(25)),
            Err(_) => return,
        }
    }
}
fn handle_stream(mut stream: TcpStream, token: &str, inspect: impl FnOnce() -> Value) {
    if stream.set_nonblocking(false).is_err() { return; }
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut raw = Vec::new();
    let mut buffer = [0u8; 2048];
    while raw.len() <= 16 * 1024 && !raw.windows(4).any(|part| part == b"\r\n\r\n") {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() { break; }
        let _ = stream.set_read_timeout(Some(remaining));
        match stream.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(count) => raw.extend_from_slice(&buffer[..count]),
        }
    }
    let authenticated = std::str::from_utf8(&raw).ok().and_then(|text| {
        text.split("\r\n").skip(1).find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("x-spale-token").then(|| value.trim())
        })
    }) == Some(token);
    let reply = response(&raw, authenticated, inspect).unwrap_or_else(|| answer("404 Not Found", "{}"));
    let _ = stream.write_all(&reply);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn request(method: &str, path: &str, extra: &str) -> Vec<u8> {
        format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nx-spale-token: fixture\r\nContent-Length: 0\r\n{extra}\r\n").into_bytes()
    }
    fn read_reply(address: std::net::SocketAddr, token: &str, delayed: bool) -> String {
        let mut stream = TcpStream::connect(address).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(4))).unwrap();
        if delayed { std::thread::sleep(Duration::from_millis(75)); }
        write!(stream,"GET {PATH} HTTP/1.1\r\nHost: localhost\r\nx-spale-token: {token}\r\nContent-Length: 0\r\n\r\n").unwrap();
        let mut reply = String::new();stream.read_to_string(&mut reply).unwrap();reply
    }
    #[test] fn fresh_start_only_publishes_readonly_endpoint_and_serves_without_hooks() {
        let root = std::env::temp_dir().join(format!("spale-readonly-status-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fn inspect() -> Value { json!({"fixture":"missing-hooks"}) }
        start(root.clone(),"fixture-version",inspect).unwrap();
        let descriptor: Value = serde_json::from_slice(&std::fs::read(root.join(ENDPOINT_NAME)).unwrap()).unwrap();
        assert_eq!(descriptor["owner"],"spalestudio");
        assert_eq!(descriptor["version"],"fixture-version");
        assert_eq!(descriptor["token"].as_str().unwrap().len(),64);
        let address = std::net::SocketAddr::from(([127,0,0,1],descriptor["port"].as_u64().unwrap() as u16));
        let reply = read_reply(address,descriptor["token"].as_str().unwrap(),true);
        assert!(reply.starts_with("HTTP/1.1 200 OK"));
        assert!(reply.contains("missing-hooks"));
        assert_eq!(std::fs::read_dir(&root).unwrap().count(),1,"no notification or provider config may be created");
        std::fs::remove_file(root.join(ENDPOINT_NAME)).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
    #[test] fn inspection_worker_is_single_flight_and_authenticated_before_inspection() {
        use std::sync::{Arc,atomic::{AtomicBool,AtomicUsize,Ordering}};
        let listener=TcpListener::bind(("127.0.0.1",0)).unwrap();listener.set_nonblocking(true).unwrap();
        let address=listener.local_addr().unwrap();let running=Arc::new(AtomicBool::new(true));let live=running.clone();
        let calls=Arc::new(AtomicUsize::new(0));let inspected=calls.clone();
        let (started,ready)=std::sync::mpsc::channel();let (release,wait)=std::sync::mpsc::channel();
        let token="fixture-service-token-long-enough";
        let worker=std::thread::spawn(move||serve(listener,token,||{
            let index=inspected.fetch_add(1,Ordering::SeqCst);
            if index==0 { started.send(()).unwrap();wait.recv_timeout(Duration::from_secs(4)).unwrap(); }
            json!({"fixture":index})
        },||live.load(Ordering::SeqCst)));
        assert!(read_reply(address,"wrong-token",false).starts_with("HTTP/1.1 403"));
        assert_eq!(calls.load(Ordering::SeqCst),0);
        let first=std::thread::spawn(move||read_reply(address,token,false));
        ready.recv_timeout(Duration::from_secs(2)).unwrap();
        let second=std::thread::spawn(move||read_reply(address,token,false));
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(calls.load(Ordering::SeqCst),1,"second request must not spawn another inspector");
        release.send(()).unwrap();
        assert!(first.join().unwrap().starts_with("HTTP/1.1 200"));
        assert!(second.join().unwrap().starts_with("HTTP/1.1 200"));
        running.store(false,Ordering::SeqCst);worker.join().unwrap();
        assert_eq!(calls.load(Ordering::SeqCst),2);
    }
    #[test] fn exact_authenticated_read_returns_fresh_status_without_agent_stamp() {
        let raw = request("GET", PATH, "");
        for state in ["current", "outdated", "missing", "conflict"] {
            let out=response(&raw,true,||json!({"schema":1,"providers":[{"id":"kimi","configuration":state}]})).unwrap();
            let text=String::from_utf8(out).unwrap();
            assert!(text.starts_with("HTTP/1.1 200 OK"));
            assert!(text.contains("Cache-Control: no-store"));
            assert_eq!(serde_json::from_str::<Value>(text.split_once("\r\n\r\n").unwrap().1).unwrap()["providers"][0]["configuration"],state);
        }
    }
    #[test] fn only_authenticated_non_browser_reads_may_inspect() {
        for (method,extra,authenticated,code) in [
            ("GET","",false,"403"),("POST","",true,"405"),
            ("GET","Origin: https://untrusted.invalid\r\n",true,"403"),
            ("GET","Sec-Fetch-Site: same-origin\r\n",true,"403"),
            ("GET","x-spale-token: duplicate\r\n",true,"403"),
            ("GET","Transfer-Encoding: chunked\r\n",true,"400"),
        ] {
            let out=response(&request(method,PATH,extra),authenticated,||panic!("denied request inspected local config")).unwrap();
            assert!(String::from_utf8(out).unwrap().starts_with(&format!("HTTP/1.1 {code}")));
        }
    }
    #[test] fn no_arbitrary_paths_and_bounded_output() {
        for path in ["/settings","/spale-addons/v1/status?install=codex","/spale-notify/v1"] {
            assert!(response(&request("GET",path,""),true,||panic!()).is_none());
        }
        assert!(String::from_utf8(response(&request("GET",PATH,""),true,||json!({"large":"x".repeat(MAX_BODY)})).unwrap()).unwrap().starts_with("HTTP/1.1 503"));
    }
}
