use super::{json, Value};
use std::{
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream},
    path::Path,
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, String>;
const DEADLINE: Duration = Duration::from_secs(5);
const STATUS_LIMIT: usize = 512;

#[derive(Clone, Debug, PartialEq)]
struct Endpoint {
    url: String,
    address: SocketAddr,
    host: String,
    path: String,
}
fn endpoint(entry: &Value) -> Result<Endpoint> {
    let raw = entry["url"].as_str().ok_or(
        "Connection checks support configured HTTP endpoints only; no stdio process is started",
    )?;
    if raw.len() > 2048 {
        return Err("Configured MCP endpoint exceeds 2048 bytes".into());
    }
    let u = url::Url::parse(raw).map_err(|_| "The selected MCP endpoint is invalid")?;
    if u.scheme() != "http"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err("This finite check requires credential-free HTTP loopback without userinfo, query or fragment; TLS needs a separate supported receiver".into());
    }
    let (ip,host)=match u.host(){
        Some(url::Host::Ipv4(ip)) if ip==Ipv4Addr::LOCALHOST=>(IpAddr::V4(ip),ip.to_string()),
        Some(url::Host::Ipv6(ip)) if ip==Ipv6Addr::LOCALHOST=>(IpAddr::V6(ip),format!("[{ip}]")),
        Some(url::Host::Domain("localhost"))=>(IpAddr::V4(Ipv4Addr::LOCALHOST),"localhost".into()),
        _=>return Err("Only the configured 127.0.0.1, ::1 or localhost endpoint can be checked; no DNS or remote connection".into()),
    };
    let port = u
        .port_or_known_default()
        .filter(|p| *p != 0)
        .ok_or("Invalid loopback MCP port")?;
    Ok(Endpoint {
        url: u.to_string(),
        address: SocketAddr::new(ip, port),
        host,
        path: u.path().to_owned(),
    })
}
pub fn handles(name: &str) -> bool {
    matches!(name, "mcp_connection_plan" | "mcp_connection_check")
}
fn input(name: &str, v: &Value) -> Result<()> {
    if !handles(name) {
        return Err("Unsupported MCP connection operation".into());
    }
    let keys = if name == "mcp_connection_plan" {
        vec!["name"]
    } else {
        vec!["name", "expectedRevision"]
    };
    if v.as_object()
        .is_none_or(|o| o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())))
        || !v["name"].as_str().is_some_and(super::valid_name)
    {
        return Err("Select exactly one existing MCP server name and its review revision".into());
    }
    if keys.len() == 2
        && !v["expectedRevision"]
            .as_str()
            .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Use the exact MCP connection-plan revision".into());
    }
    Ok(())
}
struct Capture {
    _source: super::Snapshot,
    target: Endpoint,
    account: String,
    review: Value,
}
fn capture_at(name: &str, v: &Value, path: &Path, account: &str, root: &str) -> Result<Capture> {
    input(name, v)?;
    let source = super::snapshot(path, false)?;
    if source.file.is_none() {
        return Err("The canonical MCP source does not exist".into());
    }
    let servers = super::servers(&super::document(&source.text)?, "mcpServers")?;
    let selected = v["name"].as_str().unwrap();
    let entry = servers
        .get(selected)
        .ok_or("The selected MCP server is absent from the canonical source")?;
    super::validate_entry(selected, entry)?;
    let target = endpoint(entry)?;
    let mut review = json!({"operation":"mcp_connection_check","name":selected,"accountBinding":account,"grantRoot":root,"source":source.metadata,
        "entryWitness":super::private_revision(entry)?,"reviewedEndpoint":target.url,"endpointWitness":super::private_witness(target.url.as_bytes())?,
        "request":{"method":"POST","rpcMethod":"initialize","protocolVersion":"2025-06-18","credentials":false},
        "limits":{"totalMilliseconds":5000,"statusLineBytes":STATUS_LIMIT},
        "effect":"Send exactly one fixed initialize request to this loopback server. It can log the request or allocate initialization state. No server launch, tool listing/call, credentials, DNS, proxy, redirect, configuration write or retry. Only the HTTP status is inspected; a 2xx status does not verify MCP capabilities/readiness. Partial transmission or timeout can be uncertain."});
    review["revision"] = json!(super::private_revision(&review)?);
    if name == "mcp_connection_check" && v["expectedRevision"] != review["revision"] {
        return Err(
            "MCP source, endpoint, account or root changed; read a new connection plan".into(),
        );
    }
    Ok(Capture {
        _source: source,
        target,
        account: account.into(),
        review,
    })
}
fn capture(name: &str, v: &Value, root: &str) -> Result<Capture> {
    capture_at(
        name,
        v,
        &super::super::canonical_path(),
        &super::account()?,
        root,
    )
}
fn public_review(mut review: Value) -> Value {
    review.as_object_mut().unwrap().remove("reviewedEndpoint");
    review
}
pub fn preflight(name: &str, v: &Value, root: &str) -> Result<Value> {
    let _guard = super::super::CONFIG_WRITE_LOCK
        .lock()
        .map_err(|_| "MCP configuration is busy")?;
    Ok(capture(name, v, root)?.review)
}
fn status(line: &[u8]) -> Result<u16> {
    if line.len() > STATUS_LIMIT || !line.ends_with(b"\r\n") {
        return Err("The server did not return a bounded HTTP status line".into());
    }
    let head = std::str::from_utf8(&line[..line.len() - 2])
        .map_err(|_| "The server returned an invalid HTTP status line")?;
    if head.bytes().any(|b| b < 32 || b == 127) {
        return Err("The server returned an invalid HTTP status line".into());
    }
    let mut parts = head.splitn(3, ' ');
    if !matches!(parts.next(), Some("HTTP/1.0" | "HTTP/1.1")) {
        return Err("The server did not answer HTTP/1.x".into());
    }
    let code = parts
        .next()
        .filter(|s| s.len() == 3 && s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|v| (100..=599).contains(v))
        .ok_or("The server returned an invalid HTTP status code")?;
    Ok(code)
}
trait ProbeIo: Read + Write {
    fn limits(&self, remaining: Duration) -> std::io::Result<()>;
}
impl ProbeIo for TcpStream {
    fn limits(&self, remaining: Duration) -> std::io::Result<()> {
        self.set_read_timeout(Some(remaining))?;
        self.set_write_timeout(Some(remaining))
    }
}
fn remaining(deadline: Instant) -> Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or("The connection check reached its total deadline".into())
}
fn exchange(
    stream: &mut impl ProbeIo,
    request: &[u8],
    deadline: Instant,
    active: impl Fn() -> bool,
) -> (usize, Option<u16>, Option<String>) {
    let mut written = 0;
    let result = (|| -> Result<u16> {
        while written < request.len() {
            if !active() {
                return Err("Account or grant ended before further request bytes were sent".into());
            }
            stream
                .limits(remaining(deadline)?)
                .map_err(|_| "Cannot bound the connection check")?;
            let n = stream.write(&request[written..]).map_err(|_| {
                "The server did not accept the complete request within the deadline"
            })?;
            if n == 0 {
                return Err("The server closed while the request was being written".into());
            }
            written += n;
        }
        let mut line = Vec::new();
        loop {
            if line.len() >= STATUS_LIMIT {
                return Err("The HTTP status line exceeded its bound".into());
            }
            stream
                .limits(remaining(deadline)?)
                .map_err(|_| "Cannot bound the response read")?;
            let mut b = [0u8];
            let n = stream
                .read(&mut b)
                .map_err(|_| "The server did not return a status within the deadline")?;
            if n == 0 {
                return Err("The server closed without a complete status line".into());
            }
            line.push(b[0]);
            if b[0] == b'\n' {
                return status(&line);
            }
        }
    })();
    match result {
        Ok(code) => (written, Some(code), None),
        Err(reason) => (written, None, Some(reason)),
    }
}
fn outcome(
    written: usize,
    request_len: usize,
    code: Option<u16>,
    reason: Option<String>,
    connected: bool,
    active: bool,
) -> Value {
    json!({"ok":true,"connected":connected,"requestBytesWritten":written,"requestFullyWritten":written==request_len,"httpStatus":code,
        "initializationHttpAccepted":code.is_some_and(|s|(200..300).contains(&s)),"mcpReadyVerified":false,"toolsExecuted":false,"configurationChanged":false,
        "outcome":if code.is_some(){"answered"}else if written>0{"uncertain"}else{"not-sent"},"detail":reason,"authorizationEnded":!active,"automaticRetry":false})
}
fn attempt(target: &Endpoint, active: impl Fn() -> bool) -> Value {
    let request =
        super::super::initialize_request(&target.host, target.address.port(), &target.path, None);
    let deadline = Instant::now() + DEADLINE;
    if !active() {
        return outcome(
            0,
            request.len(),
            None,
            Some("Account or grant ended before connection".into()),
            false,
            false,
        );
    }
    let mut stream = match TcpStream::connect_timeout(&target.address, Duration::from_secs(2)) {
        Ok(stream) => stream,
        Err(_) => {
            return outcome(
                0,
                request.len(),
                None,
                Some(
                    "The selected loopback server could not be reached in one bounded attempt"
                        .into(),
                ),
                false,
                active(),
            )
        }
    };
    let (written, code, reason) = exchange(&mut stream, request.as_bytes(), deadline, &active);
    outcome(written, request.len(), code, reason, true, active())
}
pub fn execute(name: &str, v: &Value, root: &str, review: &Value, session: &str) -> Result<Value> {
    let _guard = super::super::CONFIG_WRITE_LOCK
        .lock()
        .map_err(|_| "MCP configuration is busy")?;
    let c = capture(name, v, root)?;
    if c.review != *review {
        return Err("The reviewed MCP connection source or authority changed".into());
    }
    let active = || {
        crate::automation::native_action_active(session)
            && super::account().ok().as_deref() == Some(c.account.as_str())
    };
    if !active() {
        return Err("MCP connection permission or account ended".into());
    }
    if name == "mcp_connection_plan" {
        return Ok(public_review(c.review));
    }
    let mut result = attempt(&c.target, active);
    result["name"] = v["name"].clone();
    result["revision"] = c.review["revision"].clone();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fake {
        reply: std::io::Cursor<Vec<u8>>,
        writes: Vec<u8>,
        write_cap: usize,
        fail_after: Option<usize>,
    }
    impl Read for Fake {
        fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
            self.reply.read(b)
        }
    }
    impl Write for Fake {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            if self.fail_after.is_some_and(|n| self.writes.len() >= n) {
                return Err(std::io::Error::other("fixture"));
            }
            let n = b.len().min(self.write_cap);
            self.writes.extend_from_slice(&b[..n]);
            Ok(n)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl ProbeIo for Fake {
        fn limits(&self, _: Duration) -> std::io::Result<()> {
            Ok(())
        }
    }
    fn fake(reply: &str) -> Fake {
        Fake {
            reply: std::io::Cursor::new(reply.as_bytes().to_vec()),
            writes: vec![],
            write_cap: 10000,
            fail_after: None,
        }
    }
    #[test]
    fn automation_mcp_probe_accepts_only_fixed_loopback_http_identity() {
        for value in [
            "http://127.0.0.1:8765/mcp",
            "http://localhost/mcp",
            "http://[::1]:9000/mcp",
        ] {
            assert!(endpoint(&json!({"url":value})).is_ok());
        }
        for value in [
            "https://127.0.0.1/mcp",
            "http://127.0.0.2/mcp",
            "http://example.invalid/mcp",
            "http://localhost:0/mcp",
            "http://u@localhost/mcp",
            "http://localhost/mcp?token=x",
            "http://localhost/mcp#fragment",
        ] {
            assert!(endpoint(&json!({"url":value})).is_err());
        }
        assert!(endpoint(&json!({"command":"fixture.exe"})).is_err());
    }
    #[test]
    fn automation_mcp_probe_fixed_request_and_status_only() {
        let req = super::super::super::initialize_request("localhost", 9876, "/mcp", None);
        assert!(req.contains("POST /mcp HTTP/1.1\r\n"));
        assert!(!req.contains("Authorization"));
        assert!(!req.contains("tools/"));
        let mut io = fake("HTTP/1.1 200 OK\r\nsecret-header: withheld\r\n\r\nprivate-body");
        let (written, code, error) =
            exchange(&mut io, req.as_bytes(), Instant::now() + DEADLINE, || true);
        assert_eq!(written, req.len());
        assert_eq!(code, Some(200));
        assert!(error.is_none());
        assert_eq!(io.reply.position(), 17);
        assert!(!outcome(written, req.len(), code, error, true, true)
            .to_string()
            .contains("private-body"));
    }
    #[test]
    fn automation_mcp_probe_refuses_malformed_and_bounded_status() {
        for raw in [
            "HTTP/2 200 OK\r\n",
            "HTTP/1.1 20 OK\r\n",
            "HTTP/1.1 600 Nope\r\n",
            "HTTP/1.1 200 OK\n",
            "HTTP/1.1 200\tbad\r\n",
        ] {
            assert!(status(raw.as_bytes()).is_err());
        }
        let mut io = fake(&"x".repeat(600));
        let (_, code, error) = exchange(&mut io, b"fixed", Instant::now() + DEADLINE, || true);
        assert!(code.is_none());
        assert!(error.is_some());
        assert_eq!(io.reply.position(), 512);
    }
    #[test]
    fn automation_mcp_probe_partial_and_revoked_results_are_honest() {
        let mut io = fake("");
        io.write_cap = 2;
        io.fail_after = Some(2);
        let (n, code, error) = exchange(&mut io, b"fixed", Instant::now() + DEADLINE, || true);
        assert_eq!(n, 2);
        assert_eq!(
            outcome(n, 5, code, error, true, true)["outcome"],
            "uncertain"
        );
        let mut io = fake("");
        let (n, _, _) = exchange(&mut io, b"fixed", Instant::now() + DEADLINE, || false);
        assert_eq!(n, 0);
        assert!(io.writes.is_empty());
        let mut io = fake("");
        let (n, _, _) = exchange(
            &mut io,
            b"fixed",
            Instant::now() - Duration::from_millis(1),
            || true,
        );
        assert_eq!(n, 0);
    }
    #[test]
    fn automation_mcp_probe_plan_holds_source_and_hides_exact_endpoint() {
        let dir = std::env::temp_dir().join(format!("spale-mcp-probe-{}", crate::core::new_uuid()));
        std::fs::create_dir(&dir).unwrap();
        let source = dir.join("source.json");
        let raw=json!({"private":"fixture-secret","mcpServers":{"selected":{"type":"http","url":"http://localhost:8765/private-path","enabled":false}}}).to_string();
        std::fs::write(&source, &raw).unwrap();
        {
            let c = capture_at(
                "mcp_connection_plan",
                &json!({"name":"selected"}),
                &source,
                "fixture-account",
                "D:/fixture-root",
            )
            .unwrap();
            let public = public_review(c.review.clone()).to_string();
            assert!(!public.contains("fixture-secret"));
            assert!(!public.contains("private-path"));
            assert!(!public.contains(&super::super::hash(raw.as_bytes())));
            let args = json!({"name":"selected","expectedRevision":c.review["revision"]});
            assert!(capture_at(
                "mcp_connection_check",
                &args,
                &source,
                "changed-account",
                "D:/fixture-root"
            )
            .is_err());
            assert!(std::fs::write(&source, b"changed").is_err());
        }
        std::fs::remove_file(source).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
