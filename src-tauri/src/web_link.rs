//! SpaleStudio in a browser: the web link. A small HTTP/1.1 listener on loopback serves the page from the renderer
//! build, and each page that proves itself on `/link` (a WebSocket) is joined to the app's own terminal host as one
//! more control client. The page then speaks exactly the protocol other computers speak, and that protocol keeps a
//! single implementation: lines go to the terminal host, frames come back to the page.

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

const PORTS: std::ops::RangeInclusive<u16> = 47657..=47677;
const MAX_LINE: usize = 2048;
const MAX_HEAD: usize = 8 * 1024;
const MAX_HEADERS: usize = 48;
const MAX_OPEN: usize = 32;
const MAX_PAGES: usize = 8;
/// What a page may send before it has proven itself: the key and nothing more.
const MAX_HELLO: usize = 4 * 1024;
/// One protocol message, either way, whole or in fragments, and one line to the terminal host
/// (`MAX_CONTROL_LINE` there). Files and Git carry up to 2 MiB of text, which JSON escaping makes larger.
const MAX_MESSAGE: usize = 4 << 20;
/// What may wait for a page that reads slowly before the page is dropped.
const MAX_BEHIND: usize = 32 << 20;
const WRONG_TRIES: usize = 5;
const WRONG_WINDOW: Duration = Duration::from_secs(60);
const LOCKED_FOR: Duration = Duration::from_secs(60);
/// The longest one HTTP answer may take to leave, however slowly the other side reads.
const ANSWER_WAIT: Duration = Duration::from_secs(60);
/// The longest a page's reader waits before it looks whether the page was dropped.
const TICK: Duration = Duration::from_millis(250);
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const UNAUTHORIZED: u16 = 4401;
const CSP: &str = "default-src 'self'; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'none'";

const NOT_HERE: &str = "This address is not SpaleStudio's web link.";
const NOT_OUR_PAGE: &str = "Only SpaleStudio's own page can use this link.";
const NOTHING: &str = "Nothing is here.";
const NO_PAGE: &str = "This build of SpaleStudio has no web page.";
const ONLY_GET: &str = "Only GET is answered here.";
const UNREADABLE: &str = "That request could not be read.";
const SLOW: &str = "The request did not come in time.";
const LONG_LINE: &str = "That address is too long.";
const BIG_HEAD: &str = "That request's headers are too large.";
const TAKES_WEBSOCKET: &str = "This address takes a WebSocket.";
const BUSY: &str = "SpaleStudio's web link is busy. Try again in a moment.";
const WRONG_KEY: &str = "This link's key is not right. Copy the link again from Settings in SpaleStudio.";
const LATE_KEY: &str = "The link's key did not come in time.";
const LOCKED: &str = "Too many wrong keys were tried, so the web link is closed for a minute.";
const TOO_MANY: &str = "Too many pages are open on this SpaleStudio. Close one and try again.";
const TURNED_OFF: &str = "Web access was turned off in SpaleStudio.";
const REPLACED: &str = "This link was replaced by a new one in SpaleStudio's Settings.";
const APP_GONE: &str = "SpaleStudio closed the link.";
const SILENT: &str = "The page stopped answering.";
const TOO_LARGE: &str = "That message is too large for SpaleStudio.";

#[derive(Clone, Copy)]
struct Timing {
    /// The whole request head must arrive within this.
    head: Duration,
    /// After the upgrade, the key must arrive within this.
    token: Duration,
    ping: Duration,
    silent: Duration,
    /// Each 64 KiB a page or a request is sent must leave within this.
    write: Duration,
}

const LIVE: Timing = Timing {
    head: Duration::from_secs(10),
    token: Duration::from_secs(10),
    ping: Duration::from_secs(25),
    silent: Duration::from_secs(60),
    write: Duration::from_secs(15),
};

/// A file of the renderer build by its name relative to the build's folder (`web.html`, `assets/x.js`).
type Files = Arc<dyn Fn(&str) -> Option<Vec<u8>> + Send + Sync>;
/// A control connection to the app, already greeted.
type Control = Arc<dyn Fn() -> Result<TcpStream, String> + Send + Sync>;

fn lock<T>(held: &Mutex<T>) -> MutexGuard<'_, T> { held.lock().unwrap_or_else(|e| e.into_inner()) }

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn new_token() -> Result<String, String> {
    let mut secret = [0u8; 32];
    getrandom::fill(&mut secret).map_err(|_| "No randomness for the web link's key.".to_string())?;
    Ok(secret.iter().map(|b| format!("{b:02x}")).collect())
}

#[derive(Default)]
struct Guard {
    wrong: VecDeque<Instant>,
    until: Option<Instant>,
}

impl Guard {
    fn locked(&mut self, now: Instant) -> bool {
        match self.until {
            Some(until) if now < until => true,
            Some(_) => { self.until = None; false }
            None => false,
        }
    }

    fn wrong(&mut self, now: Instant) {
        self.wrong.retain(|at| now.duration_since(*at) < WRONG_WINDOW);
        self.wrong.push_back(now);
        if self.wrong.len() >= WRONG_TRIES {
            self.wrong.clear();
            self.until = Some(now + LOCKED_FOR);
        }
    }
}

enum Out {
    Text(String),
    Ping,
    Pong(Vec<u8>),
    Close(u16, String),
}

struct Page {
    out: Sender<Out>,
    socket: TcpStream,
}

struct Shared {
    port: u16,
    token: Mutex<String>,
    hello: Value,
    files: Files,
    control: Control,
    timing: Timing,
    stop: AtomicBool,
    open: AtomicUsize,
    pages: Mutex<HashMap<u64, Page>>,
    guard: Mutex<Guard>,
}

static NEXT_PAGE: AtomicU64 = AtomicU64::new(1);

struct Server {
    shared: Arc<Shared>,
}

fn listen(ports: &[u16]) -> Result<TcpListener, String> {
    ports.iter().find_map(|port| TcpListener::bind(("127.0.0.1", *port)).ok())
        .ok_or_else(|| format!("Ports {} to {} are all taken on this computer, so web access could not start.", PORTS.start(), PORTS.end()))
}

impl Server {
    fn start(ports: &[u16], token: &str, hello: Value, files: Files, control: Control, timing: Timing) -> Result<Server, String> {
        let listener = listen(ports)?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let shared = Arc::new(Shared {
            port, token: Mutex::new(token.to_string()), hello, files, control, timing,
            stop: AtomicBool::new(false), open: AtomicUsize::new(0), pages: Mutex::new(HashMap::new()), guard: Mutex::new(Guard::default()),
        });
        let accepting = shared.clone();
        std::thread::Builder::new().name("web-link".into()).spawn(move || accept(listener, accepting)).map_err(|e| e.to_string())?;
        Ok(Server { shared })
    }

    fn port(&self) -> u16 { self.shared.port }

    fn pages(&self) -> usize { lock(&self.shared.pages).len() }

    fn token(&self) -> String { lock(&self.shared.token).clone() }

    /// The token is swapped while the pages are dropped, so no page can prove itself with the old key in between.
    fn rekey(&self, token: &str) {
        let mut held = lock(&self.shared.token);
        *held = token.to_string();
        drop_pages(&self.shared, UNAUTHORIZED, REPLACED);
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], self.shared.port)), Duration::from_secs(1));
        drop_pages(&self.shared, 1001, TURNED_OFF);
    }
}

fn drop_pages(shared: &Shared, code: u16, why: &str) {
    let pages: Vec<Page> = lock(&shared.pages).drain().map(|(_, page)| page).collect();
    if pages.is_empty() { return; }
    for page in &pages { let _ = page.out.send(Out::Close(code, why.to_string())); }
    // A page whose writer is stuck behind a slow reader is cut off after a moment instead of waiting for it.
    let _ = std::thread::Builder::new().name("web-link-drop".into()).spawn(move || {
        std::thread::sleep(Duration::from_secs(1));
        for page in pages { let _ = page.socket.shutdown(Shutdown::Both); }
    });
}

struct Counted(Arc<Shared>);

impl Drop for Counted {
    fn drop(&mut self) { self.0.open.fetch_sub(1, Ordering::SeqCst); }
}

fn accept(listener: TcpListener, shared: Arc<Shared>) {
    loop {
        let accepted = listener.accept();
        if shared.stop.load(Ordering::SeqCst) { break; }
        let Ok((mut socket, peer)) = accepted else { std::thread::sleep(Duration::from_millis(50)); continue };
        if !peer.ip().is_loopback() { continue; }
        if shared.open.fetch_add(1, Ordering::SeqCst) >= MAX_OPEN {
            shared.open.fetch_sub(1, Ordering::SeqCst);
            let _ = socket.set_write_timeout(Some(Duration::from_secs(1)));
            let _ = socket.write_all(plain("503 Service Unavailable", BUSY, "").as_bytes());
            continue;
        }
        let serving = shared.clone();
        let spawned = std::thread::Builder::new().name("web-link-request".into()).spawn(move || {
            let counted = Counted(serving);
            serve(socket, &counted.0);
        });
        if spawned.is_err() { shared.open.fetch_sub(1, Ordering::SeqCst); }
    }
}

const SAFE: &str = "X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n";

fn plain(status: &str, why: &str, extra: &str) -> String {
    format!("HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\n{SAFE}Content-Security-Policy: {CSP}\r\nCache-Control: no-store\r\n{extra}Connection: close\r\n\r\n{why}", why.len())
}

/// Writes in pieces of 64 KiB, each within `wait`, and all of it before `until`, so a reader that takes a byte
/// now and then cannot keep a thread.
fn send(socket: &mut TcpStream, bytes: &[u8], wait: Duration, until: Option<Instant>) -> std::io::Result<()> {
    for mut part in bytes.chunks(64 * 1024) {
        let mut by = Instant::now() + wait;
        if let Some(until) = until { by = by.min(until); }
        while !part.is_empty() {
            let left = by.saturating_duration_since(Instant::now());
            if left.is_zero() { return Err(std::io::ErrorKind::TimedOut.into()); }
            socket.set_write_timeout(Some(left))?;
            match socket.write(part) {
                Ok(0) => return Err(std::io::ErrorKind::WriteZero.into()),
                Ok(n) => part = &part[n..],
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
            }
        }
    }
    Ok(())
}

/// Reads and drops what the other side still sends, for a moment, so the last answer is not lost to a reset when
/// the connection closes with bytes unread. That is enough for the rest of a message refused as too large.
fn drain(socket: &mut TcpStream, wait: Duration) {
    let until = Instant::now() + wait;
    let (mut sink, mut taken) = ([0u8; 64 * 1024], 0usize);
    while taken < 2 * MAX_MESSAGE {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() || socket.set_read_timeout(Some(left)).is_err() { break; }
        match socket.read(&mut sink) { Ok(0) | Err(_) => break, Ok(n) => taken += n }
    }
}

fn answer(socket: &mut TcpStream, status: &str, why: &str, extra: &str) {
    if send(socket, plain(status, why, extra).as_bytes(), Duration::from_secs(5), None).is_ok() {
        let _ = socket.shutdown(Shutdown::Write);
        drain(socket, Duration::from_secs(1));
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> { haystack.windows(needle.len()).position(|w| w == needle) }

/// The request head (without the blank line) and whatever came after it. Err(Some) is the answer to give,
/// Err(None) a connection that went away.
fn read_head(socket: &mut TcpStream, wait: Duration) -> Result<(Vec<u8>, Vec<u8>), Option<(&'static str, &'static str)>> {
    let until = Instant::now() + wait;
    let mut got = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let line = find(&got, b"\r\n").unwrap_or(got.len());
        if line > MAX_LINE { return Err(Some(("414 URI Too Long", LONG_LINE))); }
        if let Some(end) = find(&got, b"\r\n\r\n") {
            if end > MAX_HEAD { return Err(Some(("431 Request Header Fields Too Large", BIG_HEAD))); }
            let rest = got.split_off(end + 4);
            got.truncate(end);
            return Ok((got, rest));
        }
        if got.len() > MAX_HEAD { return Err(Some(("431 Request Header Fields Too Large", BIG_HEAD))); }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() { return Err(Some(("408 Request Timeout", SLOW))); }
        if socket.set_read_timeout(Some(left)).is_err() { return Err(None); }
        match socket.read(&mut chunk) {
            Ok(0) => return Err(None),
            Ok(n) => got.extend_from_slice(&chunk[..n]),
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut | std::io::ErrorKind::Interrupted) => {}
            Err(_) => return Err(None),
        }
    }
}

struct Request<'a> {
    method: &'a str,
    target: &'a str,
    version: &'a str,
    headers: Vec<(&'a str, &'a str)>,
}

impl<'a> Request<'a> {
    fn all(&self, name: &'a str) -> impl Iterator<Item = &'a str> + '_ {
        self.headers.iter().filter(move |(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| *value)
    }

    /// The header given exactly once; None when it is missing or repeated.
    fn one(&self, name: &'a str) -> Option<&'a str> {
        let mut found = self.all(name);
        let first = found.next();
        if found.next().is_some() { None } else { first }
    }

    fn lists(&self, name: &'a str, word: &str) -> bool {
        self.all(name).flat_map(|value| value.split(',')).any(|item| item.trim().eq_ignore_ascii_case(word))
    }
}

fn parse(head: &str) -> Result<Request<'_>, (&'static str, &'static str)> {
    const BAD: (&str, &str) = ("400 Bad Request", UNREADABLE);
    let mut lines = head.split("\r\n");
    let mut words = lines.next().unwrap_or("").split(' ');
    let (method, target, version) = (words.next().unwrap_or(""), words.next().unwrap_or(""), words.next().unwrap_or(""));
    if words.next().is_some() || method.is_empty() || !target.starts_with('/') || !matches!(version, "HTTP/1.1" | "HTTP/1.0") { return Err(BAD); }
    let mut headers = Vec::new();
    for line in lines {
        if headers.len() >= MAX_HEADERS { return Err(("431 Request Header Fields Too Large", BIG_HEAD)); }
        let (name, value) = line.split_once(':').ok_or(BAD)?;
        let token = |b: u8| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b);
        if name.is_empty() || !name.bytes().all(token) || value.chars().any(|c| c.is_control() && c != '\t') { return Err(BAD); }
        headers.push((name, value.trim_matches([' ', '\t'])));
    }
    Ok(Request { method, target, version, headers })
}

fn host_is_mine(host: &str, port: u16) -> bool {
    let host = host.to_ascii_lowercase();
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

fn percent_decoded(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let (mut out, mut at) = (Vec::with_capacity(bytes.len()), 0);
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let pair = std::str::from_utf8(bytes.get(at + 1..at + 3)?).ok()?;
            out.push(u8::from_str_radix(pair, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The build's file a path names, or None for anything that is not plainly a file of the build: no `..`, no
/// hidden names, no drive letters or backslashes, no Windows device names, no trailing dot or `~` short name that
/// Windows would read as another file, and no other page of the app.
fn asset_name(path: &str) -> Option<String> {
    if path == "/" { return Some("web.html".into()); }
    let decoded = percent_decoded(path.strip_prefix('/')?)?;
    let parts: Vec<&str> = decoded.split('/').collect();
    if parts.len() > 6 { return None; }
    for part in &parts {
        let stem = part.split('.').next().unwrap_or("").to_ascii_lowercase();
        let device = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
            || (stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.as_bytes()[3].is_ascii_digit());
        if part.is_empty() || part.len() > 128 || part.starts_with('.') || part.ends_with('.') || device
            || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.@+".contains(&b)) { return None; }
    }
    let name = parts.join("/");
    if name.ends_with(".html") && name != "web.html" { return None; }
    Some(name)
}

fn kind(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).as_deref().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "webmanifest" => "application/manifest+json",
        "txt" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}

fn serve(mut socket: TcpStream, shared: &Arc<Shared>) {
    let _ = socket.set_nodelay(true);
    let (head, rest) = match read_head(&mut socket, shared.timing.head) {
        Ok(found) => found,
        Err(Some((status, why))) => return answer(&mut socket, status, why, ""),
        Err(None) => return,
    };
    let Ok(head) = std::str::from_utf8(&head) else { return answer(&mut socket, "400 Bad Request", UNREADABLE, "") };
    let request = match parse(head) {
        Ok(request) => request,
        Err((status, why)) => return answer(&mut socket, status, why, ""),
    };
    if request.method != "GET" { return answer(&mut socket, "405 Method Not Allowed", ONLY_GET, "Allow: GET\r\n"); }
    let Some(host) = request.one("host").filter(|host| host_is_mine(host, shared.port)) else {
        return answer(&mut socket, "403 Forbidden", NOT_HERE, "");
    };
    if request.all("transfer-encoding").next().is_some() || request.all("content-length").any(|length| length != "0") {
        return answer(&mut socket, "400 Bad Request", UNREADABLE, "");
    }
    let path = request.target.split('?').next().unwrap_or("");
    if path == "/link" { return upgrade(socket, &request, host, rest, shared); }
    let Some(name) = asset_name(path) else { return answer(&mut socket, "404 Not Found", NOTHING, "") };
    let Some(bytes) = (shared.files)(&name) else {
        return answer(&mut socket, "404 Not Found", if name == "web.html" { NO_PAGE } else { NOTHING }, "");
    };
    let cache = if name == "web.html" { "no-store" } else if name.starts_with("assets/") { "max-age=31536000, immutable" } else { "no-cache" };
    let mut reply = format!("HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\n{SAFE}Content-Security-Policy: {CSP}\r\nCache-Control: {cache}\r\nConnection: close\r\n\r\n", kind(&name), bytes.len()).into_bytes();
    reply.extend_from_slice(&bytes);
    if send(&mut socket, &reply, shared.timing.write, Some(Instant::now() + ANSWER_WAIT)).is_ok() {
        let _ = socket.shutdown(Shutdown::Write);
        drain(&mut socket, Duration::from_secs(1));
    }
}

fn accept_key(key: &str) -> String {
    use base64::Engine;
    use sha1::{Digest, Sha1};
    let mut hash = Sha1::new();
    hash.update(key.as_bytes());
    hash.update(WS_GUID.as_bytes());
    base64::engine::general_purpose::STANDARD.encode(hash.finalize())
}

fn upgrade(mut socket: TcpStream, request: &Request, host: &str, rest: Vec<u8>, shared: &Arc<Shared>) {
    use base64::Engine;
    // The page's own origin, and nothing else: a page on any other site in the same browser is refused here
    // before it can try a key.
    if !request.one("origin").is_some_and(|origin| origin.eq_ignore_ascii_case(&format!("http://{host}"))) {
        return answer(&mut socket, "403 Forbidden", NOT_OUR_PAGE, "");
    }
    if request.version != "HTTP/1.1" || !request.lists("upgrade", "websocket") || !request.lists("connection", "upgrade") {
        return answer(&mut socket, "426 Upgrade Required", TAKES_WEBSOCKET, "Upgrade: websocket\r\n");
    }
    if request.one("sec-websocket-version") != Some("13") {
        return answer(&mut socket, "426 Upgrade Required", TAKES_WEBSOCKET, "Sec-WebSocket-Version: 13\r\n");
    }
    let Some(key) = request.one("sec-websocket-key")
        .filter(|key| base64::engine::general_purpose::STANDARD.decode(key).is_ok_and(|nonce| nonce.len() == 16)) else {
        return answer(&mut socket, "400 Bad Request", UNREADABLE, "");
    };
    let reply = format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n", accept_key(key));
    if send(&mut socket, reply.as_bytes(), shared.timing.write, None).is_err() { return; }
    link(socket, rest, shared);
}

fn frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 10);
    out.push(0x80 | opcode);
    match payload.len() {
        n if n < 126 => out.push(n as u8),
        n if n < 65536 => { out.push(126); out.extend_from_slice(&(n as u16).to_be_bytes()); }
        n => { out.push(127); out.extend_from_slice(&(n as u64).to_be_bytes()); }
    }
    out.extend_from_slice(payload);
    out
}

fn close_frame(code: u16, why: &str) -> Vec<u8> {
    let mut cut = why.len().min(123);
    while !why.is_char_boundary(cut) { cut -= 1; }
    let mut payload = code.to_be_bytes().to_vec();
    payload.extend_from_slice(&why.as_bytes()[..cut]);
    frame(8, &payload)
}

enum Frame {
    Text(String),
    Ping(Vec<u8>),
    Pong,
    Close,
}

/// RFC 6455 frames from a page, read from what has arrived so far.
struct Frames {
    buf: Vec<u8>,
    limit: usize,
    message: Option<Vec<u8>>,
}

impl Frames {
    /// The next whole frame, or None when more must be read. An Err is the close code for what the page broke:
    /// 1002 a frame RFC 6455 does not allow, 1003 binary data, 1007 text that is not UTF-8, 1009 too large. The
    /// size is refused from the frame's header, before its payload is waited for or held.
    fn next(&mut self) -> Result<Option<Frame>, u16> {
        loop {
            let buf = &self.buf;
            if buf.len() < 2 { return Ok(None); }
            let (fin, opcode, short) = (buf[0] & 0x80 != 0, buf[0] & 0x0f, (buf[1] & 0x7f) as usize);
            if buf[0] & 0x70 != 0 || buf[1] & 0x80 == 0 || !matches!(opcode, 0 | 1 | 2 | 8 | 9 | 10) { return Err(1002); }
            if opcode >= 8 && (!fin || short > 125) { return Err(1002); }
            if opcode == 2 { return Err(1003); }
            if (opcode == 0) != self.message.is_some() && opcode < 8 { return Err(1002); }
            let (len, at) = match short {
                126 if buf.len() < 4 => return Ok(None),
                126 => (u16::from_be_bytes([buf[2], buf[3]]) as u64, 4),
                127 if buf.len() < 10 => return Ok(None),
                127 if buf[2] & 0x80 != 0 => return Err(1002),
                127 => (u64::from_be_bytes([buf[2], buf[3], buf[4], buf[5], buf[6], buf[7], buf[8], buf[9]]), 10),
                n => (n as u64, 2),
            };
            let held = self.message.as_ref().map_or(0, Vec::len) as u64;
            if opcode < 8 && len.saturating_add(held) > self.limit as u64 { return Err(1009); }
            let len = len as usize;
            if buf.len() < at + 4 + len { return Ok(None); }
            let mask = [buf[at], buf[at + 1], buf[at + 2], buf[at + 3]];
            let mut payload: Vec<u8> = buf[at + 4..at + 4 + len].iter().enumerate().map(|(i, b)| b ^ mask[i % 4]).collect();
            self.buf.drain(..at + 4 + len);
            match opcode {
                8 if payload.len() == 1 => return Err(1002),
                8 => return Ok(Some(Frame::Close)),
                9 => return Ok(Some(Frame::Ping(payload))),
                10 => return Ok(Some(Frame::Pong)),
                _ => {
                    let mut message = self.message.take().unwrap_or_default();
                    message.append(&mut payload);
                    if !fin { self.message = Some(message); continue; }
                    return String::from_utf8(message).map(|text| Some(Frame::Text(text))).map_err(|_| 1007);
                }
            }
        }
    }
}

/// Reads what has arrived into `frames`, waiting at most `wait`: Ok(false) when nothing came in that time, Err
/// when the page is gone.
fn read_more(socket: &mut TcpStream, frames: &mut Frames, wait: Duration) -> std::io::Result<bool> {
    socket.set_read_timeout(Some(wait.max(Duration::from_millis(1))))?;
    let mut chunk = [0u8; 16 * 1024];
    match socket.read(&mut chunk) {
        Ok(0) => Err(std::io::ErrorKind::UnexpectedEof.into()),
        Ok(n) => { frames.buf.extend_from_slice(&chunk[..n]); Ok(true) }
        Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut | std::io::ErrorKind::Interrupted) => Ok(false),
        Err(e) => Err(e),
    }
}

fn close_now(socket: &mut TcpStream, code: u16, timing: &Timing) {
    if send(socket, &close_frame(code, ""), timing.write, None).is_ok() {
        let _ = socket.shutdown(Shutdown::Write);
        drain(socket, Duration::from_secs(2));
    }
}

/// Tells a page it is not let in, in the answer the page reads, then closes with 4401.
fn refuse(socket: &mut TcpStream, why: &str, timing: &Timing) {
    let mut bytes = frame(1, json!({ "ok": false, "error": why }).to_string().as_bytes());
    bytes.extend_from_slice(&close_frame(UNAUTHORIZED, why));
    if send(socket, &bytes, timing.write, None).is_ok() {
        let _ = socket.shutdown(Shutdown::Write);
        drain(socket, Duration::from_secs(2));
    }
}

fn admit(shared: &Shared, said: &str, id: u64, out: &Sender<Out>, socket: &TcpStream) -> Result<(), &'static str> {
    let now = Instant::now();
    let mut guard = lock(&shared.guard);
    if guard.locked(now) { return Err(LOCKED); }
    let token = lock(&shared.token);
    if said.is_empty() || !same(said, &token) {
        guard.wrong(now);
        return Err(WRONG_KEY);
    }
    if shared.stop.load(Ordering::SeqCst) { return Err(TURNED_OFF); }
    let mut pages = lock(&shared.pages);
    if pages.len() >= MAX_PAGES { return Err(TOO_MANY); }
    let socket = socket.try_clone().map_err(|_| APP_GONE)?;
    pages.insert(id, Page { out: out.clone(), socket });
    Ok(())
}

fn queue(out: &Sender<Out>, behind: &AtomicUsize, text: String) -> bool {
    behind.fetch_add(text.len(), Ordering::SeqCst);
    out.send(Out::Text(text)).is_ok()
}

/// One protocol message from a page, as the line the terminal host reads: an object with an `id` and a
/// `method`, written on one line. Anything else is left out, as the control channel leaves it out; the terminal
/// host's own browser relay is not the page's to use. Err is the answer for a message too large to pass on.
fn to_app_line(text: &str) -> Result<Option<String>, Value> {
    let Ok(Value::Object(message)) = serde_json::from_str::<Value>(text) else { return Ok(None) };
    let id = message.get("id").cloned().unwrap_or(Value::Null);
    if id.is_null() || !message.get("method").is_some_and(Value::is_string) || message.contains_key("browser") { return Ok(None); }
    let mut line = Value::Object(message).to_string();
    line.push('\n');
    if line.len() > MAX_MESSAGE { return Err(json!({ "id": id, "error": TOO_LARGE })); }
    Ok(Some(line))
}

enum End {
    Gone,
    Dropped,
    Close(u16, String),
}

fn link(mut socket: TcpStream, rest: Vec<u8>, shared: &Arc<Shared>) {
    let timing = shared.timing;
    let mut frames = Frames { buf: rest, limit: MAX_HELLO, message: None };
    if lock(&shared.guard).locked(Instant::now()) { return refuse(&mut socket, LOCKED, &timing); }
    let until = Instant::now() + timing.token;
    let said = loop {
        match frames.next() {
            Ok(Some(Frame::Text(text))) => break text,
            Ok(Some(Frame::Ping(payload))) => { if send(&mut socket, &frame(10, &payload), timing.write, None).is_err() { return; } }
            Ok(Some(Frame::Pong)) => {}
            Ok(Some(Frame::Close)) => return close_now(&mut socket, 1000, &timing),
            Err(code) => return close_now(&mut socket, code, &timing),
            Ok(None) => {
                let left = until.saturating_duration_since(Instant::now());
                if left.is_zero() { return refuse(&mut socket, LATE_KEY, &timing); }
                if read_more(&mut socket, &mut frames, left).is_err() { return; }
            }
        }
    };
    let token = serde_json::from_str::<Value>(&said).ok().and_then(|v| v["token"].as_str().map(str::to_string)).unwrap_or_default();
    let (out, outbox) = channel::<Out>();
    let id = NEXT_PAGE.fetch_add(1, Ordering::SeqCst);
    if let Err(why) = admit(shared, &token, id, &out, &socket) { return refuse(&mut socket, why, &timing); }
    let joined = (shared.control)().and_then(|control| {
        let reader = control.try_clone().map_err(|e| e.to_string())?;
        let (writer, cutter) = (socket.try_clone().map_err(|e| e.to_string())?, socket.try_clone().map_err(|e| e.to_string())?);
        Ok((control, reader, writer, cutter))
    });
    let (mut to_app, from, writer, cutter) = match joined {
        Ok(joined) => joined,
        Err(why) => { lock(&shared.pages).remove(&id); return refuse(&mut socket, &why, &timing); }
    };
    let _ = to_app.set_write_timeout(Some(timing.write));
    frames.limit = MAX_MESSAGE;
    let behind = Arc::new(AtomicUsize::new(0));
    let mut hello = shared.hello.clone();
    hello["ok"] = json!(true);
    queue(&out, &behind, hello.to_string());
    {
        let behind = behind.clone();
        let _ = std::thread::Builder::new().name("web-link-out".into()).spawn(move || to_page(writer, outbox, &behind, timing.write));
    }
    {
        let (out, behind, shared) = (out.clone(), behind.clone(), shared.clone());
        let _ = std::thread::Builder::new().name("web-link-in".into()).spawn(move || from_app(from, &out, &behind, &cutter, &shared, id));
    }
    let mut heard = Instant::now();
    let mut next_ping = heard + timing.ping;
    let end = loop {
        match frames.next() {
            Ok(Some(Frame::Text(text))) => {
                if !lock(&shared.pages).contains_key(&id) { break End::Dropped; }
                match to_app_line(&text) {
                    Ok(Some(line)) => { if to_app.write_all(line.as_bytes()).is_err() { break End::Close(1011, APP_GONE.into()); } }
                    Ok(None) => {}
                    Err(reply) => { queue(&out, &behind, reply.to_string()); }
                }
                // Passing a large message on takes time of its own, which is not the page's silence.
                heard = Instant::now();
            }
            Ok(Some(Frame::Ping(payload))) => { heard = Instant::now(); let _ = out.send(Out::Pong(payload)); }
            Ok(Some(Frame::Pong)) => { heard = Instant::now(); }
            Ok(Some(Frame::Close)) => break End::Close(1000, String::new()),
            Err(code) => break End::Close(code, String::new()),
            Ok(None) => {
                // A page is dropped by taking it out of the list; a socket shut from another thread does not wake a
                // blocked read on every system, so the list is looked at between short waits.
                if !lock(&shared.pages).contains_key(&id) { break End::Dropped; }
                let now = Instant::now();
                if now >= heard + timing.silent { break End::Close(1001, SILENT.into()); }
                if now >= next_ping { let _ = out.send(Out::Ping); next_ping = now + timing.ping; }
                let wait = (heard + timing.silent).min(next_ping).saturating_duration_since(now).min(TICK);
                match read_more(&mut socket, &mut frames, wait) {
                    Ok(true) => heard = Instant::now(),
                    Ok(false) => {}
                    Err(_) => break End::Gone,
                }
            }
        }
    };
    lock(&shared.pages).remove(&id);
    // The page's own close goes into the queue before the app side is shut, so it is the one the page reads.
    if let End::Close(code, why) = &end { let _ = out.send(Out::Close(*code, why.clone())); }
    drop(out);
    let _ = to_app.shutdown(Shutdown::Both);
    if !matches!(end, End::Gone) { drain(&mut socket, Duration::from_secs(2)); }
}

fn to_page(mut socket: TcpStream, outbox: Receiver<Out>, behind: &AtomicUsize, wait: Duration) {
    for out in outbox {
        let (bytes, counted, last) = match out {
            Out::Text(text) => (frame(1, text.as_bytes()), text.len(), false),
            Out::Ping => (frame(9, &[]), 0, false),
            Out::Pong(payload) => (frame(10, &payload), 0, false),
            Out::Close(code, why) => (close_frame(code, &why), 0, true),
        };
        let sent = send(&mut socket, &bytes, wait, None);
        behind.fetch_sub(counted, Ordering::SeqCst);
        if sent.is_err() { let _ = socket.shutdown(Shutdown::Both); return; }
        if last { let _ = socket.shutdown(Shutdown::Write); return; }
    }
}

fn skip_line(reader: &mut BufReader<TcpStream>) -> bool {
    loop {
        let (done, used) = match reader.fill_buf() {
            Ok([]) | Err(_) => return false,
            Ok(buf) => match buf.iter().position(|b| *b == b'\n') { Some(at) => (true, at + 1), None => (false, buf.len()) },
        };
        reader.consume(used);
        if done { return true; }
    }
}

/// The id a reply starts with, read from its first bytes only. Replies are written with the id first.
fn reply_id(start: &[u8]) -> Option<Value> {
    let rest = start.strip_prefix(b"{\"id\":")?;
    serde_json::Deserializer::from_slice(rest).into_iter::<Value>().next()?.ok().filter(|id| id.is_number() || id.is_string())
}

fn from_app(control: TcpStream, out: &Sender<Out>, behind: &AtomicUsize, page: &TcpStream, shared: &Shared, id: u64) {
    let mut reader = BufReader::with_capacity(64 * 1024, control);
    loop {
        let mut line = Vec::new();
        match reader.by_ref().take(MAX_MESSAGE as u64 + 1).read_until(b'\n', &mut line) { Ok(0) | Err(_) => break, Ok(_) => {} }
        let text = if line.last() == Some(&b'\n') {
            line.pop();
            // The terminal host offers each control client the browsers of agents in its ssh terminals; that relay
            // is for SpaleStudio on another computer, not for a page.
            if line.is_empty() || line.starts_with(b"{\"browser\":") { continue; }
            let Ok(text) = String::from_utf8(line) else { continue };
            text
        } else {
            // Longer than a message may be: the rest is passed over, and a reply is answered with why, so the page
            // is not left waiting for it. An event that large is left out.
            if line.len() <= MAX_MESSAGE || !skip_line(&mut reader) { break; }
            let Some(asked) = reply_id(&line[..line.len().min(256)]) else { continue };
            json!({ "id": asked, "error": TOO_LARGE }).to_string()
        };
        if behind.load(Ordering::SeqCst) + text.len() > MAX_BEHIND {
            lock(&shared.pages).remove(&id);
            let _ = page.shutdown(Shutdown::Both);
            return;
        }
        if !queue(out, behind, text) { return; }
    }
    let _ = out.send(Out::Close(1001, APP_GONE.into()));
}

// What is kept: web access on or off, and the key. It is the key to everything SpaleStudio can do, so the file is
// made for this account alone and the key is never written to a log.

struct Saved {
    on: bool,
    token: String,
}

fn settings_file() -> PathBuf { crate::core::user_data_path().join("web-link.json") }

fn read_saved(file: &Path) -> Saved {
    let text = std::fs::metadata(file).ok().filter(|meta| meta.len() <= 64 * 1024).and_then(|_| std::fs::read_to_string(file).ok());
    let value = text.and_then(|text| serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')).ok()).unwrap_or(Value::Null);
    let token = value["token"].as_str().filter(|t| t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit())).unwrap_or("").to_ascii_lowercase();
    Saved { on: value["on"].as_bool().unwrap_or(false), token }
}

fn save(file: &Path, saved: &Saved) -> Result<(), String> {
    if let Some(dir) = file.parent() { let _ = std::fs::create_dir_all(dir); }
    private::write(file, json!({ "on": saved.on, "token": saved.token }).to_string().as_bytes())
        .map_err(|e| format!("The setting could not be saved: {e}"))
}

#[cfg(windows)]
mod private {
    use std::io::{self, Write};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::FromRawHandle;
    use std::path::Path;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, LocalFree, GENERIC_WRITE, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
    use windows::Win32::Security::{GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER};
    use windows::Win32::Storage::FileSystem::{CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    fn os_error(_: windows::core::Error) -> io::Error { io::Error::last_os_error() }

    pub fn user_sid() -> io::Result<String> {
        let mut token = HANDLE::default();
        unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }.map_err(os_error)?;
        let mut needed = 0;
        let _ = unsafe { GetTokenInformation(token, TokenUser, None, 0, &mut needed) };
        let mut buffer = vec![0u64; (needed as usize).div_ceil(8).max(1)];
        let read = unsafe { GetTokenInformation(token, TokenUser, Some(buffer.as_mut_ptr().cast()), needed, &mut needed) };
        let _ = unsafe { CloseHandle(token) };
        read.map_err(os_error)?;
        let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
        let mut text = PWSTR::null();
        unsafe { ConvertSidToStringSidW(user.User.Sid, &mut text) }.map_err(os_error)?;
        let sid = unsafe { text.to_string() }.map_err(|_| io::Error::other("unreadable account id"));
        let _ = unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
        sid
    }

    /// Writes the file as the agent secrets are kept: made new with one entry, this account's, in a protected
    /// list, then moved over the old one so the file is whole at every moment.
    pub fn write(file: &Path, bytes: &[u8]) -> io::Result<()> {
        let sid = user_sid()?;
        let sddl: Vec<u16> = format!("O:{sid}D:P(A;;FA;;;{sid})").encode_utf16().chain(Some(0)).collect();
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(PCWSTR(sddl.as_ptr()), SDDL_REVISION_1, &mut descriptor, None) }.map_err(os_error)?;
        let attributes = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: descriptor.0, bInheritHandle: false.into() };
        let temporary = file.with_extension(format!("{}.tmp", std::process::id()));
        let _ = std::fs::remove_file(&temporary);
        let name: Vec<u16> = temporary.as_os_str().encode_wide().chain(Some(0)).collect();
        let made = unsafe { CreateFileW(PCWSTR(name.as_ptr()), GENERIC_WRITE.0, FILE_SHARE_NONE, Some(&attributes), CREATE_NEW, FILE_ATTRIBUTE_NORMAL, None) };
        let _ = unsafe { LocalFree(Some(HLOCAL(descriptor.0))) };
        let mut out = unsafe { std::fs::File::from_raw_handle(made.map_err(os_error)?.0) };
        let written = out.write_all(bytes).and_then(|()| out.sync_all());
        drop(out);
        let done = written.and_then(|()| std::fs::rename(&temporary, file));
        if done.is_err() { let _ = std::fs::remove_file(&temporary); }
        done
    }
}

#[cfg(not(windows))]
mod private {
    use std::io::{self, Write};
    use std::os::unix::fs::OpenOptionsExt;
    use std::path::Path;

    pub fn write(file: &Path, bytes: &[u8]) -> io::Result<()> {
        let temporary = file.with_extension(format!("{}.tmp", std::process::id()));
        let _ = std::fs::remove_file(&temporary);
        let mut out = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temporary)?;
        let done = out.write_all(bytes).and_then(|()| std::fs::rename(&temporary, file));
        if done.is_err() { let _ = std::fs::remove_file(&temporary); }
        done
    }
}

struct Access {
    file: PathBuf,
    ports: Vec<u16>,
    files: Files,
    control: Control,
    hello: Value,
    timing: Timing,
    server: Option<Server>,
    error: Option<String>,
}

impl Access {
    fn status(&self) -> Value {
        let on = read_saved(&self.file).on;
        let server = self.server.as_ref();
        json!({
            "on": on,
            "running": server.is_some(),
            "port": server.map(Server::port),
            "link": server.map(|server| format!("http://127.0.0.1:{}/#k={}", server.port(), server.token())),
            "pages": server.map_or(0, Server::pages),
            "error": if on && server.is_none() { self.error.clone() } else { None },
        })
    }

    fn open(&mut self, token: &str) -> Result<(), String> {
        if self.server.is_some() { return Ok(()); }
        let server = Server::start(&self.ports, token, self.hello.clone(), self.files.clone(), self.control.clone(), self.timing)
            .inspect_err(|why| self.error = Some(why.clone()))?;
        crate::logline(&format!("[web-link] listening on 127.0.0.1:{}", server.port()));
        self.server = Some(server);
        self.error = None;
        Ok(())
    }

    fn close(&mut self) {
        if self.server.take().is_some() { crate::logline("[web-link] stopped"); }
    }

    fn set(&mut self, on: bool) -> Result<Value, String> {
        let mut saved = read_saved(&self.file);
        if !on {
            self.close();
            saved.on = false;
            save(&self.file, &saved)?;
            return Ok(self.status());
        }
        if saved.token.is_empty() { saved.token = new_token()?; }
        self.open(&saved.token)?;
        saved.on = true;
        if let Err(why) = save(&self.file, &saved) { self.close(); return Err(why); }
        Ok(self.status())
    }

    fn new_key(&mut self) -> Result<Value, String> {
        let mut saved = read_saved(&self.file);
        saved.token = new_token()?;
        save(&self.file, &saved)?;
        if let Some(server) = &self.server { server.rekey(&saved.token); }
        Ok(self.status())
    }

    fn resume(&mut self) {
        let mut saved = read_saved(&self.file);
        if !saved.on { return; }
        if saved.token.is_empty() {
            let made = new_token().and_then(|token| { saved.token = token; save(&self.file, &saved) });
            if let Err(why) = made { self.error = Some(why); return; }
        }
        if let Err(why) = self.open(&saved.token) { crate::logline(&format!("[web-link] {why}")); }
    }
}

static ACCESS: Mutex<Option<Access>> = Mutex::new(None);

/// A built app holds its pages inside the program, and Tauri answers a name it does not hold with `index.html`;
/// so a name is served only when the build holds exactly that file. A development build holds none and reads the
/// renderer build's folder instead, where a missing file is simply missing.
fn app_files(app: &tauri::AppHandle) -> Files {
    let resolver = app.asset_resolver();
    let held: HashSet<String> = resolver.iter().map(|(name, _)| name.trim_start_matches('/').to_string()).collect();
    Arc::new(move |name: &str| {
        if !held.is_empty() && !held.contains(name) { return None; }
        resolver.get(name.to_string()).map(|asset| asset.bytes)
    })
}

fn hello() -> Value {
    let info = crate::terminal_host::control_info();
    json!({ "computer": info["computer"].as_str().unwrap_or(""), "user": info["user"].as_str().unwrap_or(""), "version": env!("CARGO_PKG_VERSION") })
}

/// Called once the app is set up: the listener starts here when web access was left on, with or without a
/// window shown.
pub fn start_with_app(app: &tauri::AppHandle) {
    let mut access = Access {
        file: settings_file(), ports: PORTS.collect(), files: app_files(app), control: Arc::new(crate::terminal_host::control_link),
        hello: hello(), timing: LIVE, server: None, error: None,
    };
    access.resume();
    *lock(&ACCESS) = Some(access);
}

pub fn status() -> Value {
    lock(&ACCESS).as_ref().map_or_else(|| json!({ "on": false, "running": false, "port": null, "link": null, "pages": 0, "error": null }), Access::status)
}

pub fn set(on: bool) -> Result<Value, String> {
    lock(&ACCESS).as_mut().ok_or("SpaleStudio is still starting.")?.set(on)
}

pub fn new_key() -> Result<Value, String> {
    lock(&ACCESS).as_mut().ok_or("SpaleStudio is still starting.")?.new_key()
}

pub fn stop() {
    if let Some(access) = lock(&ACCESS).as_mut() { access.close(); }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const QUICK: Timing = Timing {
        head: Duration::from_millis(600),
        token: Duration::from_millis(600),
        ping: Duration::from_millis(200),
        silent: Duration::from_millis(900),
        write: Duration::from_secs(3),
    };
    /// For tests whose pages sit still for a while without answering pings.
    const PATIENT: Timing = Timing { head: Duration::from_secs(5), ping: Duration::from_secs(25), silent: Duration::from_secs(60), ..QUICK };

    fn build(with_page: bool) -> Files {
        let mut held: HashMap<&'static str, &'static [u8]> = HashMap::new();
        if with_page { held.insert("web.html", b"<!doctype html><title>SpaleStudio</title>"); }
        held.insert("assets/web-1a2b.js", b"export const page = 1;");
        held.insert("assets/web-1a2b.css", b"body{margin:0}");
        held.insert("icon-192.png", b"\x89PNG\r\n");
        held.insert("index.html", b"<!doctype html><title>the desktop app</title>");
        Arc::new(move |name: &str| held.get(name).map(|bytes| bytes.to_vec()))
    }

    fn me() -> Value { json!({ "computer": "lab-pc", "user": "me", "version": "1.2.3" }) }

    /// The app's side as the terminal host gives it to a control client: lines in, lines out. It answers every
    /// request with its params, pushes on `push` and floods on `flood`, and offers a browser relay on the way, as
    /// the host offers one to every control client.
    fn stand_in() -> (Control, Arc<Mutex<Vec<Value>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let heard = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let heard = heard.clone();
                std::thread::spawn(move || {
                    let mut out = stream.try_clone().unwrap();
                    for line in BufReader::new(stream).lines() {
                        let Ok(line) = line else { break };
                        let request: Value = serde_json::from_str(&line).unwrap();
                        heard.lock().unwrap().push(request.clone());
                        let mut said = String::new();
                        if request["method"] == "push" {
                            said += &format!("{}\n", json!({ "browser": { "conn": 7, "open": true, "head": "GET /devtools/browser/x HTTP/1.1\r\n\r\n" } }));
                            said += &format!("{}\n", json!({ "event": { "kind": "pushed" } }));
                        }
                        if request["method"] == "huge" {
                            said += &format!("{}\n", json!({ "event": { "kind": "huge", "data": "x".repeat(MAX_MESSAGE) } }));
                            said += &format!("{}\n", json!({ "id": request["id"], "result": "x".repeat(MAX_MESSAGE) }));
                            if out.write_all(said.as_bytes()).is_err() { break; }
                            continue;
                        }
                        if request["method"] == "flood" {
                            let event = format!("{}\n", json!({ "event": { "kind": "screen", "jpeg": "x".repeat(1 << 20) } }));
                            for _ in 0..48 { if out.write_all(event.as_bytes()).is_err() { return; } }
                        }
                        said += &format!("{}\n", json!({ "id": request["id"], "result": { "echo": request["params"] } }));
                        if out.write_all(said.as_bytes()).is_err() { break; }
                    }
                });
            }
        });
        (Arc::new(move || TcpStream::connect(("127.0.0.1", port)).map_err(|e| e.to_string())), seen)
    }

    fn serve_with(files: Files, timing: Timing) -> (Server, Arc<Mutex<Vec<Value>>>) {
        let (control, seen) = stand_in();
        (Server::start(&[0], KEY, me(), files, control, timing).unwrap(), seen)
    }

    fn ask(port: u16, request: &str) -> String {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let _ = socket.write_all(request.as_bytes());
        let mut said = Vec::new();
        let _ = socket.read_to_end(&mut said);
        String::from_utf8_lossy(&said).into_owned()
    }

    fn fetch(port: u16, path: &str) -> String { ask(port, &format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n")) }

    fn wait_for(what: &str, done: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(5);
        while !done() {
            assert!(Instant::now() < until, "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// A page's end of the link, written the way RFC 6455 has a browser write it.
    struct Tab {
        socket: TcpStream,
    }

    fn upgrade_to(port: u16, path: &str, host: &str, origin: Option<&str>) -> (String, Option<Tab>) {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let origin = origin.map(|origin| format!("Origin: {origin}\r\n")).unwrap_or_default();
        socket.write_all(format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n{origin}Upgrade: websocket\r\nConnection: keep-alive, Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\n\r\n").as_bytes()).unwrap();
        let (mut head, mut byte) = (Vec::new(), [0u8; 1]);
        while !head.ends_with(b"\r\n\r\n") {
            match socket.read(&mut byte) { Ok(1) => head.push(byte[0]), _ => break }
        }
        let head = String::from_utf8_lossy(&head).into_owned();
        let tab = head.starts_with("HTTP/1.1 101 ").then_some(Tab { socket });
        (head, tab)
    }

    fn open_tab(port: u16) -> Tab {
        let host = format!("127.0.0.1:{port}");
        upgrade_to(port, "/link", &host, Some(&format!("http://{host}"))).1.expect("the page is let in")
    }

    impl Tab {
        fn send(&mut self, first: u8, payload: &[u8]) {
            let mut bytes = vec![first];
            match payload.len() {
                n if n < 126 => bytes.push(0x80 | n as u8),
                n if n < 65536 => { bytes.push(0x80 | 126); bytes.extend_from_slice(&(n as u16).to_be_bytes()); }
                n => { bytes.push(0x80 | 127); bytes.extend_from_slice(&(n as u64).to_be_bytes()); }
            }
            let mask = [0x37, 0xfa, 0x21, 0x3d];
            bytes.extend_from_slice(&mask);
            bytes.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
            let _ = self.socket.write_all(&bytes);
        }

        fn say(&mut self, message: &Value) { self.send(0x81, message.to_string().as_bytes()); }

        fn frame(&mut self) -> Option<(u8, Vec<u8>)> {
            let mut head = [0u8; 2];
            self.socket.read_exact(&mut head).ok()?;
            assert_eq!(head[1] & 0x80, 0, "frames to a page are never masked");
            let len = match head[1] & 0x7f {
                126 => { let mut n = [0u8; 2]; self.socket.read_exact(&mut n).ok()?; u16::from_be_bytes(n) as usize }
                127 => { let mut n = [0u8; 8]; self.socket.read_exact(&mut n).ok()?; u64::from_be_bytes(n) as usize }
                n => n as usize,
            };
            let mut payload = vec![0u8; len];
            self.socket.read_exact(&mut payload).ok()?;
            Some((head[0], payload))
        }

        /// The next message, answering pings on the way as a browser does.
        fn message(&mut self) -> Value {
            loop {
                match self.frame() {
                    Some((0x81, payload)) => return serde_json::from_slice(&payload).unwrap(),
                    Some((0x89, payload)) => self.send(0x8a, &payload),
                    Some((first, payload)) => panic!("not a message: {first:#x} {}", String::from_utf8_lossy(&payload)),
                    None => panic!("the link closed"),
                }
            }
        }

        /// The close code the link ends with and the messages that came before it.
        fn ending(&mut self) -> (Option<u16>, Vec<Value>) {
            let mut said = Vec::new();
            loop {
                match self.frame() {
                    Some((0x81, payload)) => said.push(serde_json::from_slice(&payload).unwrap()),
                    Some((0x89, payload)) => self.send(0x8a, &payload),
                    Some((0x88, payload)) => {
                        self.send(0x88, &payload[..payload.len().min(2)]);
                        return (payload.get(..2).map(|code| u16::from_be_bytes([code[0], code[1]])), said);
                    }
                    Some(_) => {}
                    None => return (None, said),
                }
            }
        }

        fn prove(&mut self, key: &str) -> Value {
            self.say(&json!({ "token": key }));
            self.message()
        }
    }

    #[test]
    fn the_handshake_answers_with_the_rfc_example() {
        assert_eq!(accept_key("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
        let (server, _) = serve_with(build(true), QUICK);
        let host = format!("127.0.0.1:{}", server.port());
        let (head, tab) = upgrade_to(server.port(), "/link", &host, Some(&format!("http://{host}")));
        assert!(head.starts_with("HTTP/1.1 101 Switching Protocols\r\n"), "{head}");
        assert!(head.contains("\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n"), "{head}");
        assert!(head.contains("\r\nUpgrade: websocket\r\n") && head.contains("\r\nConnection: Upgrade\r\n"), "{head}");
        assert!(!head.contains("Sec-WebSocket-Extensions"), "no extension is taken, so no compressed frames come: {head}");
        assert!(tab.is_some());
        let bad_key = ask(server.port(), &format!("GET /link HTTP/1.1\r\nHost: {host}\r\nOrigin: http://{host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: c2hvcnQ=\r\nSec-WebSocket-Version: 13\r\n\r\n"));
        assert!(bad_key.starts_with("HTTP/1.1 400 "), "a key that is not 16 bytes: {bad_key}");
        let old = ask(server.port(), &format!("GET /link HTTP/1.1\r\nHost: {host}\r\nOrigin: http://{host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 8\r\n\r\n"));
        assert!(old.starts_with("HTTP/1.1 426 ") && old.contains("\r\nSec-WebSocket-Version: 13\r\n"), "{old}");
        let plain = ask(server.port(), &format!("GET /link HTTP/1.1\r\nHost: {host}\r\nOrigin: http://{host}\r\n\r\n"));
        assert!(plain.starts_with("HTTP/1.1 426 ") && plain.ends_with(TAKES_WEBSOCKET), "{plain}");
    }

    #[test]
    fn a_page_proves_itself_and_talks_to_the_app_both_ways() {
        let (server, seen) = serve_with(build(true), QUICK);
        let mut tab = open_tab(server.port());
        assert_eq!(tab.prove(KEY), json!({ "ok": true, "computer": "lab-pc", "user": "me", "version": "1.2.3" }));
        tab.say(&json!({ "id": 1, "method": "swarm.read", "params": { "id": "s1" } }));
        assert_eq!(tab.message(), json!({ "id": 1, "result": { "echo": { "id": "s1" } } }));
        tab.say(&json!({ "id": 2, "method": "push", "params": {} }));
        assert_eq!(tab.message(), json!({ "event": { "kind": "pushed" } }), "a push comes through, and the host's browser relay does not");
        assert_eq!(tab.message()["id"], 2);

        for left_out in [json!({ "method": "no-id" }), json!({ "id": 3, "params": {} }), json!({ "id": 4, "method": "relay", "browser": { "conn": 7, "accept": true } }), json!(["not", "an", "object"])] {
            tab.say(&left_out);
        }
        tab.send(0x81, b"not json");

        let whole = json!({ "id": 5, "method": "files.read", "params": { "path": "a\u{e9}\u{1F600}.txt" } }).to_string();
        let cut = whole.find('\u{1F600}').unwrap();
        tab.send(0x01, &whole.as_bytes()[..cut + 2]);
        tab.send(0x89, b"are you there");
        tab.send(0x00, &whole.as_bytes()[cut + 2..cut + 3]);
        tab.send(0x80, &whole.as_bytes()[cut + 3..]);
        assert_eq!(tab.frame(), Some((0x8a, b"are you there".to_vec())), "a ping between fragments is answered at once");
        assert_eq!(tab.message(), json!({ "id": 5, "result": { "echo": { "path": "a\u{e9}\u{1F600}.txt" } } }), "fragments cut inside a character make one message");

        tab.say(&json!({ "id": 6, "method": "huge", "params": {} }));
        assert_eq!(tab.message(), json!({ "id": 6, "error": TOO_LARGE }), "an event over the limit is left out, and a reply over it is answered");
        tab.say(&json!({ "id": 7, "method": "after", "params": {} }));
        assert_eq!(tab.message(), json!({ "id": 7, "result": { "echo": {} } }));

        let numbers = vec!["1e5"; 600_000].join(",");
        tab.send(0x81, format!("{{\"id\":10,\"method\":\"echo\",\"params\":[{numbers}]}}").as_bytes());
        assert_eq!(tab.message(), json!({ "id": 10, "error": TOO_LARGE }), "a message that grows past the host's line is answered, not cut");

        let methods: Vec<Value> = seen.lock().unwrap().iter().map(|request| request["method"].clone()).collect();
        assert_eq!(methods, vec![json!("swarm.read"), json!("push"), json!("files.read"), json!("huge"), json!("after")]);
        tab.send(0x88, &1000u16.to_be_bytes());
        assert_eq!(tab.ending().0, Some(1000), "a close is answered with a close");
        wait_for("the page is let go", || server.pages() == 0);
    }

    #[test]
    fn a_wrong_host_or_origin_is_refused_before_any_key() {
        let (server, _) = serve_with(build(true), QUICK);
        let port = server.port();
        let mine = format!("127.0.0.1:{port}");
        let other = format!("127.0.0.1:{}", port.wrapping_add(1));
        let refused: Vec<(String, Option<String>)> = vec![
            (format!("evil.example:{port}"), Some(format!("http://evil.example:{port}"))),
            (other.clone(), Some(format!("http://{other}"))),
            (mine.clone(), Some("http://evil.example".into())),
            (mine.clone(), None),
            (mine.clone(), Some(format!("http://localhost:{port}"))),
            (mine.clone(), Some(format!("https://{mine}"))),
            (mine.clone(), Some("null".into())),
        ];
        for (host, origin) in refused {
            let (head, tab) = upgrade_to(port, "/link", &host, origin.as_deref());
            assert!(head.starts_with("HTTP/1.1 403 Forbidden\r\n") && tab.is_none(), "{host} {origin:?}: {head}");
        }
        let (head, tab) = upgrade_to(port, "/link", &format!("localhost:{port}"), Some(&format!("http://localhost:{port}")));
        assert!(head.starts_with("HTTP/1.1 101 "), "{head}");
        assert_eq!(tab.unwrap().prove(KEY)["ok"], true, "none of those counted as a wrong key");
        assert!(ask(port, &format!("GET / HTTP/1.1\r\nHost: evil.example:{port}\r\n\r\n")).starts_with("HTTP/1.1 403 "));
        assert!(ask(port, "GET / HTTP/1.1\r\n\r\n").starts_with("HTTP/1.1 403 "), "no Host");
        assert!(ask(port, &format!("GET / HTTP/1.1\r\nHost: {mine}\r\nHost: evil.example\r\n\r\n")).starts_with("HTTP/1.1 403 "), "two");
    }

    #[test]
    fn wrong_keys_are_refused_and_five_close_the_link_for_a_minute() {
        assert!(same(KEY, KEY) && !same(KEY, &KEY.replace('0', "1")) && !same(KEY, &KEY[1..]) && !same("", KEY));
        let (server, _) = serve_with(build(true), QUICK);
        for wrong in [json!({ "token": "f".repeat(64) }), json!({ "token": "" }), json!({ "token": KEY.to_uppercase() }), json!({ "key": KEY }), json!("hello")] {
            let mut tab = open_tab(server.port());
            tab.say(&wrong);
            assert_eq!(tab.ending(), (Some(UNAUTHORIZED), vec![json!({ "ok": false, "error": WRONG_KEY })]), "{wrong}");
        }
        let mut tab = open_tab(server.port());
        tab.say(&json!({ "token": KEY }));
        assert_eq!(tab.ending(), (Some(UNAUTHORIZED), vec![json!({ "ok": false, "error": LOCKED })]), "the right key waits out the minute too");
        assert_eq!(server.pages(), 0);
    }

    #[test]
    fn the_lock_counts_one_minute_back_and_lasts_one_minute() {
        let start = Instant::now();
        let at = |seconds: u64| start + Duration::from_secs(seconds);
        let mut guard = Guard::default();
        for second in [0, 30, 50, 59] {
            guard.wrong(at(second));
            assert!(!guard.locked(at(second)));
        }
        guard.wrong(at(59));
        assert!(guard.locked(at(59)) && guard.locked(at(118)));
        assert!(!guard.locked(at(119)), "a minute after the fifth");
        let mut spread = Guard::default();
        for second in [0, 20, 40, 60, 61] { spread.wrong(at(second)); }
        assert!(!spread.locked(at(61)), "the first was more than a minute old by the fifth");
    }

    #[test]
    fn a_key_that_does_not_come_in_time_is_refused() {
        let (server, _) = serve_with(build(true), QUICK);
        let mut tab = open_tab(server.port());
        let started = Instant::now();
        tab.send(0x89, b"before the key");
        assert_eq!(tab.frame(), Some((0x8a, b"before the key".to_vec())));
        assert_eq!(tab.ending(), (Some(UNAUTHORIZED), vec![json!({ "ok": false, "error": LATE_KEY })]));
        assert!(started.elapsed() >= QUICK.token - Duration::from_millis(50), "{:?}", started.elapsed());
        assert_eq!((LIVE.head, LIVE.token, LIVE.ping, LIVE.silent), (Duration::from_secs(10), Duration::from_secs(10), Duration::from_secs(25), Duration::from_secs(60)));
    }

    #[test]
    fn frames_too_large_are_refused_from_their_header() {
        let (server, _) = serve_with(build(true), QUICK);
        let port = server.port();
        let mut tab = open_tab(port);
        tab.send(0x81, &vec![b' '; MAX_HELLO + 1]);
        assert_eq!(tab.ending().0, Some(1009), "before the key, only a little is read");

        let mut tab = open_tab(port);
        tab.prove(KEY);
        tab.socket.write_all(&[0x81, 0x80 | 127, 0, 0, 0, 0, 0, 0x50, 0, 0, 1, 2, 3, 4]).unwrap();
        let started = Instant::now();
        assert_eq!(tab.ending().0, Some(1009), "a frame that says it holds 5 MiB is refused before any of it is sent");
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());

        let mut tab = open_tab(port);
        tab.prove(KEY);
        tab.send(0x01, &vec![b' '; 3 << 20]);
        tab.send(0x80, &vec![b' '; (1 << 20) + 1]);
        assert_eq!(tab.ending().0, Some(1009), "fragments that add up to more than 4 MiB");

        let mut tab = open_tab(port);
        tab.prove(KEY);
        let empty = json!({ "id": 9, "method": "echo", "params": { "pad": "" } }).to_string();
        let message = json!({ "id": 9, "method": "echo", "params": { "pad": " ".repeat(MAX_MESSAGE - 1 - empty.len()) } }).to_string();
        assert_eq!(message.len(), MAX_MESSAGE - 1);
        tab.send(0x81, message.as_bytes());
        assert_eq!(tab.message()["id"], 9, "the largest message that fits the host's line goes through");
    }

    #[test]
    fn two_mib_of_a_files_text_goes_to_the_app_and_comes_back() {
        let (server, seen) = serve_with(build(true), QUICK);
        let mut tab = open_tab(server.port());
        assert_eq!(tab.prove(KEY)["ok"], true);
        let text = "a \"b\"\n\t".repeat((2 << 20) / 7);
        let request = json!({ "id": 1, "method": "files.write", "params": { "path": "notes.txt", "text": text } }).to_string();
        assert!(request.len() > 3 << 20 && request.len() <= MAX_MESSAGE, "JSON makes it {} bytes", request.len());
        tab.send(0x81, request.as_bytes());
        let reply = tab.message();
        assert!(reply["id"] == 1 && reply["result"]["echo"]["text"] == text.as_str(), "the reply of the same size comes back");

        let again = request.replacen("{\"id\":1,", "{\"id\":2,", 1);
        let third = again.len() / 3;
        tab.send(0x01, &again.as_bytes()[..third]);
        tab.send(0x00, &again.as_bytes()[third..2 * third]);
        tab.send(0x80, &again.as_bytes()[2 * third..]);
        let reply = tab.message();
        assert!(reply["id"] == 2 && reply["result"]["echo"]["text"] == text.as_str(), "and in fragments");
        assert_eq!(seen.lock().unwrap().iter().filter(|asked| asked["params"]["text"] == text.as_str()).count(), 2);

        let over = format!("{{\"id\":3,\"method\":\"files.write\",\"params\":{{\"text\":\"{}\"}}}}", "x".repeat(MAX_MESSAGE));
        tab.send(0x81, over.as_bytes());
        let started = Instant::now();
        assert_eq!(tab.ending().0, Some(1009), "a message over 4 MiB is refused with a close");
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        assert_eq!(seen.lock().unwrap().len(), 2, "and never reaches the app");
    }

    #[test]
    fn a_reply_too_large_is_known_by_its_first_bytes() {
        assert_eq!(reply_id(br#"{"id":7,"result":"xxxx"#), Some(json!(7)));
        assert_eq!(reply_id(br#"{"id":"r-1","result":{"text":"#), Some(json!("r-1")));
        assert_eq!(reply_id(br#"{"event":{"kind":"screen","jpeg":"#), None);
        assert_eq!(reply_id(br#"{"id":null,"result":1"#), None);
        assert_eq!(reply_id(br#"{"id":{"nested":1},"result":1"#), None);
    }

    #[test]
    fn frames_rfc_6455_does_not_allow_close_the_link() {
        let (server, _) = serve_with(build(true), QUICK);
        let cases: Vec<(&str, Box<dyn Fn(&mut Tab)>, u16)> = vec![
            ("unmasked", Box::new(|tab: &mut Tab| tab.socket.write_all(&[0x81, 2, b'h', b'i']).unwrap()), 1002),
            ("binary", Box::new(|tab: &mut Tab| tab.send(0x82, b"\x00\x01")), 1003),
            ("not UTF-8", Box::new(|tab: &mut Tab| tab.send(0x81, &[0x7b, 0xff, 0xfe, 0x7d])), 1007),
            ("a continuation with nothing begun", Box::new(|tab: &mut Tab| tab.send(0x80, b"{}")), 1002),
            ("a new message inside another", Box::new(|tab: &mut Tab| { tab.send(0x01, b"{"); tab.send(0x81, b"{}"); }), 1002),
            ("reserved bits", Box::new(|tab: &mut Tab| tab.send(0xc1, b"{}")), 1002),
            ("a fragmented ping", Box::new(|tab: &mut Tab| tab.send(0x09, b"")), 1002),
            ("a long ping", Box::new(|tab: &mut Tab| tab.send(0x89, &[0; 126])), 1002),
            ("an unknown opcode", Box::new(|tab: &mut Tab| tab.send(0x83, b"")), 1002),
        ];
        for (what, step, code) in cases {
            let mut tab = open_tab(server.port());
            assert_eq!(tab.prove(KEY)["ok"], true);
            step(&mut tab);
            assert_eq!(tab.ending().0, Some(code), "{what}");
        }
        wait_for("every page is let go", || server.pages() == 0);
    }

    #[test]
    fn more_pages_or_connections_than_allowed_are_refused() {
        let (server, _) = serve_with(build(true), PATIENT);
        let port = server.port();
        let mut pages: Vec<Tab> = (0..MAX_PAGES).map(|_| { let mut tab = open_tab(port); assert_eq!(tab.prove(KEY)["ok"], true); tab }).collect();
        assert_eq!(server.pages(), MAX_PAGES);
        let mut extra = open_tab(port);
        extra.say(&json!({ "token": KEY }));
        assert_eq!(extra.ending(), (Some(UNAUTHORIZED), vec![json!({ "ok": false, "error": TOO_MANY })]));
        drop(pages.pop());
        wait_for("a page that leaves frees its place", || server.pages() == MAX_PAGES - 1);
        let mut again = open_tab(port);
        assert_eq!(again.prove(KEY)["ok"], true);

        let idle: Vec<TcpStream> = (0..MAX_OPEN).map(|_| TcpStream::connect(("127.0.0.1", port)).unwrap()).collect();
        wait_for("idle connections take every place", || server.shared.open.load(Ordering::SeqCst) == MAX_OPEN);
        let mut late = TcpStream::connect(("127.0.0.1", port)).unwrap();
        late.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut said = String::new();
        let _ = late.read_to_string(&mut said);
        assert!(said.starts_with("HTTP/1.1 503 ") && said.ends_with(BUSY), "{said}");
        drop(idle);
    }

    #[test]
    fn the_page_and_its_files_come_from_the_build_and_nothing_else_does() {
        let (server, _) = serve_with(build(true), QUICK);
        let port = server.port();
        let page = fetch(port, "/");
        assert!(page.starts_with("HTTP/1.1 200 OK\r\n"), "{page}");
        for header in ["Content-Type: text/html; charset=utf-8", &format!("Content-Security-Policy: {CSP}"), "X-Content-Type-Options: nosniff", "Referrer-Policy: no-referrer", "Cache-Control: no-store"] {
            assert!(page.contains(&format!("\r\n{header}\r\n")), "{header} in {page}");
        }
        assert!(page.ends_with("\r\n\r\n<!doctype html><title>SpaleStudio</title>"), "{page}");
        assert!(fetch(port, "/web.html").ends_with("<title>SpaleStudio</title>"));
        assert!(fetch(port, "/?from=elsewhere").ends_with("<title>SpaleStudio</title>"));
        let script = fetch(port, "/assets/web-1a2b.js");
        assert!(script.starts_with("HTTP/1.1 200 OK\r\n") && script.contains("\r\nContent-Type: text/javascript; charset=utf-8\r\n") && script.ends_with("export const page = 1;"), "{script}");
        assert!(script.contains("\r\nX-Content-Type-Options: nosniff\r\n"));
        assert!(fetch(port, "/assets/web-1a2b.css").contains("\r\nContent-Type: text/css; charset=utf-8\r\n"));
        assert!(fetch(port, "/icon-192.png").contains("\r\nContent-Type: image/png\r\n"));
        for path in ["/index.html", "/../index.html", "/assets/../index.html", "/%2e%2e/secret.txt", "/assets/%2e%2e%2findex.html", "/assets%5c..%5cindex.html",
            "/assets/..\\index.html", "/C:/Windows/win.ini", "/C%3a/Windows/win.ini", "//etc/passwd", "/.git/config", "/assets/web-1a2b.js%00.png", "/web.html.",
            "/INDEX~1.HTM", "/con", "/assets/nul.js", "/missing.js", "/%zz"] {
            let said = fetch(port, path);
            assert!(said.starts_with("HTTP/1.1 404 Not Found\r\n") && said.ends_with(NOTHING), "{path}: {said}");
        }
        let posted = ask(port, &format!("POST / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 2\r\n\r\nhi"));
        assert!(posted.starts_with("HTTP/1.1 405 ") && posted.contains("\r\nAllow: GET\r\n"), "{posted}");
        assert!(ask(port, &format!("GET http://127.0.0.1:{port}/ HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n")).starts_with("HTTP/1.1 400 "));
        assert!(ask(port, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nTransfer-Encoding: chunked\r\n\r\n")).starts_with("HTTP/1.1 400 "));
        let (bare, _) = serve_with(build(false), QUICK);
        let said = fetch(bare.port(), "/");
        assert!(said.starts_with("HTTP/1.1 404 Not Found\r\n") && said.ends_with(NO_PAGE), "a build without the page says so: {said}");
    }

    #[test]
    fn only_plain_names_of_the_build_are_files() {
        for (path, name) in [("/", "web.html"), ("/web.html", "web.html"), ("/assets/web-1a2b.js", "assets/web-1a2b.js"), ("/brand/acid-32.png", "brand/acid-32.png"),
            ("/manifest.webmanifest", "manifest.webmanifest"), ("/assets/a%40b.js", "assets/a@b.js"), ("/console.js", "console.js"), ("/com.js", "com.js")] {
            assert_eq!(asset_name(path).as_deref(), Some(name), "{path}");
        }
        for path in ["", "web.html", "/index.html", "/dialog.html", "/assets/../web.html", "/assets/./web.html", "/a//b.js", "/assets/", "/%2e%2e", "/a%2fb%2f..%2f..%2fc",
            "/a\\b", "/C:", "/x:y", "/nul", "/COM1.txt", "/lpt9", "/aux.js", "/web.html.", "/a~1.js", "/a b.js", "/%e9.js", "/%", "/%4", "/a/b/c/d/e/f/g.js"] {
            assert_eq!(asset_name(path), None, "{path}");
        }
        assert_eq!(kind("assets/x.mjs"), "text/javascript; charset=utf-8");
        assert_eq!(kind("assets/x.WOFF2"), "font/woff2");
        assert_eq!(kind("brand/x.svg"), "image/svg+xml");
        assert_eq!(kind("LICENSE"), "application/octet-stream");
    }

    #[test]
    fn a_client_that_goes_silent_is_let_go() {
        let (server, _) = serve_with(build(true), QUICK);
        let port = server.port();
        let started = Instant::now();
        assert!(ask(port, "").starts_with("HTTP/1.1 408 "), "nothing at all");
        assert!(started.elapsed() < Duration::from_secs(3));
        assert!(ask(port, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n")).starts_with("HTTP/1.1 408 "), "half a head");
        let mut slow = TcpStream::connect(("127.0.0.1", port)).unwrap();
        slow.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        for byte in format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n").bytes() {
            if slow.write_all(&[byte]).is_err() { break; }
            std::thread::sleep(Duration::from_millis(30));
        }
        let mut said = String::new();
        let _ = slow.read_to_string(&mut said);
        assert!(said.starts_with("HTTP/1.1 408 "), "a head that trickles in still has to arrive in time: {said}");
        assert!(ask(port, &format!("GET /{} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n", "a".repeat(MAX_LINE))).starts_with("HTTP/1.1 414 "));
        assert!(ask(port, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Pad: {}\r\n\r\n", "a".repeat(MAX_HEAD))).starts_with("HTTP/1.1 431 "));
        let many: String = (0..=MAX_HEADERS).map(|i| format!("X-{i}: 1\r\n")).collect();
        assert!(ask(port, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{many}\r\n")).starts_with("HTTP/1.1 431 "));

        let mut quiet = open_tab(port);
        quiet.prove(KEY);
        let started = Instant::now();
        let mut pings = 0;
        let code = loop {
            match quiet.frame() {
                Some((0x89, _)) => pings += 1,
                Some((0x88, payload)) => break u16::from_be_bytes([payload[0], payload[1]]),
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(code, 1001, "a page that does not answer pings is closed");
        assert!(pings >= 2 && started.elapsed() >= QUICK.silent - Duration::from_millis(50), "{pings} pings in {:?}", started.elapsed());

        let mut awake = open_tab(port);
        awake.prove(KEY);
        let until = Instant::now() + QUICK.silent * 3;
        while Instant::now() < until {
            match awake.frame() {
                Some((0x89, payload)) => awake.send(0x8a, &payload),
                other => panic!("{other:?}"),
            }
        }
        awake.say(&json!({ "id": 1, "method": "still", "params": {} }));
        assert_eq!(awake.message()["id"], 1, "one that answers stays");
    }

    #[test]
    fn a_page_that_does_not_read_is_cut_off_instead_of_held() {
        let (server, _) = serve_with(build(true), Timing { write: Duration::from_secs(30), ..PATIENT });
        let mut tab = open_tab(server.port());
        tab.prove(KEY);
        tab.say(&json!({ "id": 1, "method": "flood", "params": {} }));
        let started = Instant::now();
        wait_for("the page is dropped once too much waits for it", || server.pages() == 0);
        assert!(started.elapsed() < Duration::from_secs(5), "long before a write would time out");
        let mut taken = 0;
        while let Some((_, payload)) = tab.frame() { taken += payload.len(); }
        assert!(taken < 48 << 20, "{taken}");
    }

    #[test]
    fn a_taken_port_moves_the_link_to_the_next_free_one() {
        let held = TcpListener::bind("127.0.0.1:0").unwrap();
        let taken = held.local_addr().unwrap().port();
        let free = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let listener = listen(&[taken, free]).unwrap();
        let address = listener.local_addr().unwrap();
        assert_eq!(address.port(), free);
        assert!(address.ip().is_loopback(), "never any address but loopback");
        drop(listener);
        assert!(listen(&[taken]).unwrap_err().contains("47657 to 47677"));
        assert_eq!((*PORTS.start(), *PORTS.end()), (47657, 47677));
    }

    #[cfg(windows)]
    fn sddl(path: &Path) -> String {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::{PCWSTR, PWSTR};
        use windows::Win32::Foundation::{LocalFree, HLOCAL};
        use windows::Win32::Security::Authorization::{ConvertSecurityDescriptorToStringSecurityDescriptorW, GetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT};
        use windows::Win32::Security::{DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        let name: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let what = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        let status = unsafe { GetNamedSecurityInfoW(PCWSTR(name.as_ptr()), SE_FILE_OBJECT, what, None, None, None, None, &mut descriptor) };
        assert!(status.is_ok());
        let mut text = PWSTR::null();
        unsafe { ConvertSecurityDescriptorToStringSecurityDescriptorW(descriptor, SDDL_REVISION_1, what, &mut text, None) }.unwrap();
        let out = unsafe { text.to_string() }.unwrap();
        unsafe {
            let _ = LocalFree(Some(HLOCAL(text.0.cast())));
            let _ = LocalFree(Some(HLOCAL(descriptor.0)));
        }
        out
    }

    fn scratch(tag: &str) -> PathBuf { std::env::temp_dir().join(format!("spale-web-link-{tag}-{}", crate::core::new_uuid())) }

    #[test]
    fn the_saved_key_is_for_this_account_alone_and_a_bad_one_is_no_key() {
        let dir = scratch("saved");
        let file = dir.join("web-link.json");
        save(&file, &Saved { on: true, token: KEY.into() }).unwrap();
        save(&file, &Saved { on: false, token: KEY.into() }).unwrap();
        let saved = read_saved(&file);
        assert!(!saved.on && saved.token == KEY, "the second write replaced the first");
        #[cfg(windows)]
        {
            let sid = private::user_sid().unwrap();
            assert_eq!(sddl(&file), format!("O:{sid}D:P(A;;FA;;;{sid})"), "one entry, this account's");
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no temporary file is left");
        for text in [r#"{"on":true,"token":"short"}"#, &format!(r#"{{"on":true,"token":"{}"}}"#, "z".repeat(64)), "not json", ""] {
            std::fs::write(&file, text).unwrap();
            assert_eq!(read_saved(&file).token, "", "{text}");
        }
        assert!(!read_saved(&dir.join("missing.json")).on);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn web_access_is_off_until_turned_on_and_a_new_link_drops_every_page() {
        let dir = scratch("access");
        let file = dir.join("web-link.json");
        let (control, seen) = stand_in();
        let made = |file: &Path| Access {
            file: file.to_path_buf(), ports: vec![0], files: build(true), control: control.clone(), hello: me(), timing: PATIENT, server: None, error: None,
        };
        let mut access = made(&file);
        access.resume();
        assert_eq!(access.status(), json!({ "on": false, "running": false, "port": null, "link": null, "pages": 0, "error": null }));
        assert!(!file.exists(), "nothing is written and nothing listens until it is turned on");

        let on = access.set(true).unwrap();
        let port = u16::try_from(on["port"].as_u64().unwrap()).unwrap();
        let link = on["link"].as_str().unwrap().to_string();
        let key = link.strip_prefix(&format!("http://127.0.0.1:{port}/#k=")).expect("the link holds the key in its fragment").to_string();
        assert!(key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()), "{link}");
        assert!(read_saved(&file).on && read_saved(&file).token == key);
        let mut first = open_tab(port);
        assert_eq!(first.prove(&key)["ok"], true);
        assert_eq!(access.status()["pages"], 1);

        let renewed = access.new_key().unwrap();
        let fresh = renewed["link"].as_str().unwrap().rsplit("#k=").next().unwrap().to_string();
        assert!(fresh != key && renewed["port"] == port, "a new key on the same port");
        assert_eq!(first.ending().0, Some(UNAUTHORIZED), "the page that was in is dropped");
        let mut old = open_tab(port);
        assert_eq!(old.prove(&key), json!({ "ok": false, "error": WRONG_KEY }));
        let mut second = open_tab(port);
        assert_eq!(second.prove(&fresh)["ok"], true);
        second.say(&json!({ "id": 1, "method": "after", "params": {} }));
        assert_eq!(second.message()["id"], 1);
        assert_eq!(read_saved(&file).token, fresh);

        let off = access.set(false).unwrap();
        assert_eq!(off, json!({ "on": false, "running": false, "port": null, "link": null, "pages": 0, "error": null }));
        assert_eq!(second.ending().0, Some(1001), "the page is told");
        wait_for("the port is closed", || TcpStream::connect(("127.0.0.1", port)).is_err());
        assert!(!read_saved(&file).on && read_saved(&file).token == fresh, "off, and the key kept for next time");

        access.set(true).unwrap();
        drop(access);
        let mut again = made(&file);
        again.resume();
        let back = again.status();
        assert_eq!(back["running"], true, "left on, it starts with the app");
        assert!(back["link"].as_str().unwrap().ends_with(&format!("#k={fresh}")));
        assert!(seen.lock().unwrap().iter().all(|request| request["method"] == "after"));
        drop(again);
        let _ = std::fs::remove_dir_all(&dir);
    }

    const PROBE: &str = r#"
const key = new URLSearchParams(location.hash.slice(1)).get('k');
history.replaceState(null, '', location.pathname);
const steps = [];
const ws = new WebSocket(`ws://${location.host}/link`);
ws.onopen = () => ws.send(JSON.stringify({ token: key }));
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.ok === true && message.computer === 'lab-pc') {
    steps.push('in');
    ws.send(JSON.stringify({ id: 1, method: 'push', params: { big: 'x'.repeat(200000) } }));
  } else if (message.event && message.event.kind === 'pushed') {
    steps.push('push');
  } else if (message.id === 1 && message.result.echo.big.length === 200000) {
    steps.push('reply');
    setTimeout(() => ws.send(JSON.stringify({ id: 2, method: 'again', params: {} })), 2500);
  } else if (message.id === 2) {
    steps.push('kept');
    fetch(`/assets/done-${steps.join('-')}.txt`);
  }
};
ws.onclose = (event) => fetch(`/assets/closed-${event.code}-${steps.join('-')}.txt`);
"#;

    /// The page and the link in a real browser: the page loads under its CSP, proves itself with the key from the
    /// fragment, sends and gets messages larger than 64 KiB, and answers the pings by itself, so it is still in
    /// after being quiet for longer than a page may be silent.
    #[cfg(windows)]
    #[test]
    fn a_real_browser_opens_the_page_and_talks_through_the_link() {
        let browser = std::env::var_os("CHROME_PATH").map(PathBuf::from).into_iter()
            .chain(["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].map(PathBuf::from))
            .find(|path| path.is_file());
        let Some(browser) = browser else { return };
        let asked = Arc::new(Mutex::new(Vec::<String>::new()));
        let noted = asked.clone();
        let files: Files = Arc::new(move |name: &str| {
            noted.lock().unwrap().push(name.to_string());
            match name {
                "web.html" => Some(b"<!doctype html><meta charset=utf-8><title>probe</title><script type=module src=./assets/probe.js></script>".to_vec()),
                "assets/probe.js" => Some(PROBE.as_bytes().to_vec()),
                _ => None,
            }
        });
        let (control, seen) = stand_in();
        let server = Server::start(&[0], KEY, me(), files, control, QUICK).unwrap();
        let profile = scratch("browser");
        std::fs::create_dir_all(&profile).unwrap();
        let mut child = std::process::Command::new(&browser)
            .args(["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking", "--disable-sync", "--remote-debugging-port=0"])
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(format!("http://127.0.0.1:{}/#k={KEY}", server.port()))
            .spawn().unwrap();
        let until = Instant::now() + Duration::from_secs(45);
        let done = loop {
            let found = asked.lock().unwrap().iter().find(|name| name.starts_with("assets/done-") || name.starts_with("assets/closed-")).cloned();
            if found.is_some() || Instant::now() > until { break found; }
            std::thread::sleep(Duration::from_millis(100));
        };
        let devtools = std::fs::read_to_string(profile.join("DevToolsActivePort")).unwrap_or_default();
        let mut lines = devtools.lines();
        if let (Some(port), Some(path)) = (lines.next().and_then(|port| port.trim().parse::<u16>().ok()), lines.next()) {
            if let (_, Some(mut cdp)) = upgrade_to(port, path.trim(), &format!("127.0.0.1:{port}"), None) {
                cdp.say(&json!({ "id": 1, "method": "Browser.close" }));
            }
        }
        let closing = Instant::now() + Duration::from_secs(10);
        while child.try_wait().ok().flatten().is_none() && Instant::now() < closing { std::thread::sleep(Duration::from_millis(100)); }
        if child.try_wait().ok().flatten().is_none() { let _ = child.kill(); let _ = child.wait(); }
        for _ in 0..20 {
            if std::fs::remove_dir_all(&profile).is_ok() || !profile.exists() { break; }
            std::thread::sleep(Duration::from_millis(250));
        }
        assert_eq!(done.as_deref(), Some("assets/done-in-push-reply-kept.txt"), "asked for: {:?}", asked.lock().unwrap());
        let methods: Vec<Value> = seen.lock().unwrap().iter().map(|request| request["method"].clone()).collect();
        assert_eq!(methods, vec![json!("push"), json!("again")]);
    }
}
