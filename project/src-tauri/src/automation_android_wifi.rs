use super::{host_body, host_query, rows, Server, MAX_HOST};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Action {
    Connect,
    Pair,
}
fn endpoint(value: &str) -> Result<&str, String> {
    let address = value.parse::<std::net::SocketAddrV4>().map_err(|_| {
        "Use an exact canonical IPv4:port endpoint from the device's Wireless debugging screen"
    })?;
    if address.port() == 0
        || address.ip().is_unspecified()
        || address.ip().is_multicast()
        || address.ip().is_broadcast()
        || address.ip().is_loopback()
        || address.to_string() != value
    {
        return Err("Use an exact non-loopback IPv4:port device endpoint; names, service strings and default ports are unsupported".into());
    }
    Ok(value)
}
fn arguments<'a>(name: &str, input: &'a Value) -> Result<(Action, bool, &'a str), String> {
    let (action, plan) = match name {
        "android_wifi_connect_plan" => (Action::Connect, true),
        "android_wifi_connect" => (Action::Connect, false),
        "android_wifi_pair_plan" => (Action::Pair, true),
        "android_wifi_pair" => (Action::Pair, false),
        _ => return Err("Unsupported Wi-Fi action".into()),
    };
    let fields = input.as_object().ok_or("Wi-Fi input must be an object")?;
    if fields.len() != if plan { 1 } else { 2 }
        || fields
            .keys()
            .any(|key| key != "endpoint" && (plan || key != "expectedRevision"))
    {
        return Err("Supply only the exact endpoint and, for an action, its reviewed revision. Pairing codes never enter automation arguments".into());
    }
    if !plan
        && !input["expectedRevision"].as_str().is_some_and(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
    {
        return Err("A fresh exact Wi-Fi plan revision is required".into());
    }
    Ok((
        action,
        plan,
        endpoint(
            input["endpoint"]
                .as_str()
                .ok_or("Missing exact device endpoint")?,
        )?,
    ))
}
fn digest(value: &Value) -> String {
    Sha256::digest(serde_json::to_vec(value).unwrap())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn review(action: Action, endpoint: &str, server: &Value, devices: Value) -> Value {
    let mut value = json!({"endpoint":endpoint,"adbServer":server,"devices":devices,
        "action":if action==Action::Pair {"pair"}else{"connect"},
        "effect":if action==Action::Pair {
            "Create persistent Wireless debugging pairing with exactly this device endpoint using the existing ADB server and its current identity/key authority. The device receives this host's public key. The server updates its configured adb_known_hosts.pb trust store (its existing code may delete a corrupt store before replacement), and requests an immediate secure connection as well as future reconnection. The store location follows the already-running server's configuration; Studio does not infer that private configuration. A masked native prompt asks for the six-digit code; cancellation sends no pairing request. The code is never accepted from or returned to the automation client. Existing server logging remains server authority and may receive the pairing service request. No new daemon or host key is created by Studio."
        }else{
            "Ask the existing local ADB server to connect once to exactly this device endpoint over the network, using its existing host identity and authorization. This can initiate a device authorization prompt and a retained connection. No pairing, daemon startup, host key creation, forwarding, listener, shell or automatic retry is requested."
        },
        "admission":"App device work, persistent shells, previews and project processes must be idle. External ADB clients are outside Studio admission."});
    value["revision"] = json!(digest(&value));
    value
}
fn capture(action: Action, endpoint: &str) -> Result<(Server, Value), String> {
    let server = Server::capture()?;
    let devices = rows(&host_query(&server, "host:devices-l")?, &server.review)?;
    let current = review(action, endpoint, &server.review, devices);
    Ok((server, current))
}
fn verify(input: &Value, current: &Value, approved: Option<&Value>) -> Result<(), String> {
    if input
        .get("expectedRevision")
        .is_some_and(|v| v != &current["revision"])
        || approved.is_some_and(|v| v != current)
    {
        return Err("The reviewed Wi-Fi endpoint, server or device set changed; request a fresh plan and approval".into());
    }
    Ok(())
}
fn zero<T: Default>(items: &mut [T]) {
    for item in items {
        unsafe {
            std::ptr::write_volatile(item, T::default());
        }
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}
struct PairCode([u8; 6]);
impl Drop for PairCode {
    fn drop(&mut self) {
        zero(&mut self.0);
    }
}
struct SecretWords(Vec<u16>);
impl Drop for SecretWords {
    fn drop(&mut self) {
        zero(&mut self.0);
    }
}
struct SecretBytes(Vec<u8>);
impl Drop for SecretBytes {
    fn drop(&mut self) {
        zero(&mut self.0);
    }
}
fn code(words: &[u16]) -> Result<PairCode, String> {
    let end = words.iter().position(|v| *v == 0).unwrap_or(words.len());
    if end != 6
        || !words[..end]
            .iter()
            .all(|v| (b'0' as u16..=b'9' as u16).contains(v))
    {
        return Err("Pairing cancelled: enter exactly six digits in the native code prompt; no request was sent".into());
    }
    let mut out = [0u8; 6];
    for (i, v) in words[..6].iter().enumerate() {
        out[i] = *v as u8;
    }
    Ok(PairCode(out))
}
fn prompt(endpoint: &str) -> Result<Option<PairCode>, String> {
    #[repr(C)]
    struct Info {
        size: u32,
        parent: *mut std::ffi::c_void,
        message: *const u16,
        caption: *const u16,
        banner: *mut std::ffi::c_void,
    }
    #[link(name = "Credui")]
    unsafe extern "system" {
        fn CredUIPromptForCredentialsW(
            info: *const Info,
            target: *const u16,
            reserved: *mut std::ffi::c_void,
            error: u32,
            user: *mut u16,
            user_len: u32,
            password: *mut u16,
            password_len: u32,
            save: *mut i32,
            flags: u32,
        ) -> u32;
    }
    let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let target = wide(&format!(
        "SpaleStudio Wireless pairing {} {}",
        endpoint,
        crate::core::new_uuid()
    ));
    let caption = wide("SpaleStudio: approve Wireless debugging pairing");
    let message=wide(&format!("Exact recipient: {endpoint}\nEnter the six-digit pairing code shown on this device. This creates persistent ADB pairing. The code is not saved or exposed to automation. Cancel to send nothing."));
    let info = Info {
        size: std::mem::size_of::<Info>() as u32,
        parent: std::ptr::null_mut(),
        message: message.as_ptr(),
        caption: caption.as_ptr(),
        banner: std::ptr::null_mut(),
    };
    let mut user = SecretWords(vec![0; 128]);
    let label = wide("Device pairing code");
    user.0[..label.len()].copy_from_slice(&label);
    let mut password = SecretWords(vec![0; 128]);
    let mut save = 0i32;
    const FLAGS: u32 = 0x2 | 0x8 | 0x80 | 0x40000 | 0x100000;
    let result = unsafe {
        CredUIPromptForCredentialsW(
            &info,
            target.as_ptr(),
            std::ptr::null_mut(),
            0,
            user.0.as_mut_ptr(),
            user.0.len() as u32,
            password.0.as_mut_ptr(),
            password.0.len() as u32,
            &mut save,
            FLAGS,
        )
    };
    match result {
        0 => code(&password.0).map(Some),
        1223 => Ok(None),
        _ => Err("Native pairing prompt was unavailable; no pairing request was sent".into()),
    }
}
fn service(action: Action, target: &str, code: Option<&PairCode>) -> Result<SecretBytes, String> {
    endpoint(target)?;
    let mut bytes = Vec::new();
    match (action, code) {
        (Action::Connect, None) => bytes.extend_from_slice(b"host:connect:"),
        (Action::Pair, Some(code)) => {
            bytes.extend_from_slice(b"host:pair:");
            bytes.extend_from_slice(&code.0);
            bytes.push(b':');
        }
        _ => return Err("Invalid private pairing state; no request was sent".into()),
    }
    bytes.extend_from_slice(target.as_bytes());
    Ok(SecretBytes(bytes))
}
fn private_request(
    stream: &mut (impl std::io::Read + std::io::Write),
    bytes: &[u8],
) -> Result<(), String> {
    if bytes.is_empty() || bytes.len() > MAX_HOST {
        return Err("Invalid private Wi-Fi request".into());
    }
    stream
        .write_all(format!("{:04x}", bytes.len()).as_bytes())
        .and_then(|_| stream.write_all(bytes))
        .map_err(|_| "Wi-Fi request was not confirmed")?;
    let mut status = [0u8; 4];
    stream
        .read_exact(&mut status)
        .map_err(|_| "Wi-Fi request was not confirmed")?;
    match &status {
        b"OKAY" => Ok(()),
        b"FAIL" => {
            let _discard = SecretBytes(host_body(stream, 4096)?);
            Err("Existing ADB server refused the Wi-Fi request".into())
        }
        _ => Err("Existing ADB server returned an invalid status".into()),
    }
}
fn attempt(
    server: &Server,
    action: Action,
    target: &str,
    code: Option<&PairCode>,
) -> Result<bool, String> {
    let service = service(action, target, code)?;
    let mut stream = server.connect(Instant::now() + Duration::from_secs(30))?;
    private_request(&mut stream, &service.0)?;
    let reply = SecretBytes(host_body(&mut stream, MAX_HOST)?);
    server.alive()?;
    let reply = std::str::from_utf8(&reply.0)
        .map_err(|_| "ADB returned an unsupported Wi-Fi response")?
        .trim();
    Ok(if action == Action::Connect {
        reply == format!("connected to {target}")
            || reply == format!("already connected to {target}")
    } else {
        reply == format!("Successfully paired to {target}")
            || reply
                .strip_prefix(&format!("Successfully paired to {target} [guid="))
                .is_some_and(|tail| tail.ends_with(']') && !tail.contains(['\r', '\n']))
    })
}
fn outcome(
    action: Action,
    target: &str,
    accepted: Result<bool, String>,
    online: Option<bool>,
) -> Value {
    let confirmed = accepted.unwrap_or(false);
    json!({"endpoint":target,"outcome":if confirmed&&action==Action::Pair{"paired"}else if confirmed&&online==Some(true){"connected"}else{"unconfirmed"},"retrySafe":false,
        "persistentPairingRequested":action==Action::Pair,"deviceOnline":online,"hostTrustSavedVerified":false,
        "detail":if confirmed&&action==Action::Pair{"The server confirmed the pairing exchange and requested a secure connection. This does not verify that its host trust-store write or automatic connection succeeded; inspect the device and android_devices."}else if confirmed&&online==Some(true){"The server confirmed the endpoint and it is online in the fresh device list."}else{"This single attempt was not fully confirmed. It may have changed connection or pairing state. Inspect the device and current ADB state before any fresh request; no retry was attempted."}})
}
fn cached_rows(bytes: &[u8], server: &Value) -> Result<Value, String> {
    if bytes.len() > MAX_HOST {
        return Err("Cached mDNS reply exceeds its bound".into());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "Cached mDNS reply is not UTF-8")?;
    let mut services = Vec::new();
    let mut invalid = 0usize;
    let mut omitted = 0usize;
    let mut seen = std::collections::HashSet::new();
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        if services.len() >= 256 {
            omitted += 1;
            continue;
        }
        let fields = line.split_whitespace().collect::<Vec<_>>();
        if fields.len() != 3
            || fields[0].is_empty()
            || fields[0].len() > 255
            || !fields[0]
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            invalid += 1;
            continue;
        }
        let kind = fields[1].strip_suffix('.').unwrap_or(fields[1]);
        if !matches!(
            kind,
            "_adb._tcp" | "_adb-tls-pairing._tcp" | "_adb-tls-connect._tcp"
        ) || endpoint(fields[2]).is_err()
        {
            invalid += 1;
            continue;
        }
        if !seen.insert((fields[0], kind, fields[2])) {
            continue;
        }
        services.push(json!({"instance":fields[0],"service":kind,"endpoint":fields[2],"source":"existing-adb-mdns-cache"}));
    }
    services.sort_by_key(Value::to_string);
    Ok(
        json!({"services":services,"adbServer":server,"partial":invalid!=0||omitted!=0,"invalidRows":invalid,"omittedRows":omitted,"completeDiscovery":false,"reachabilityVerified":false,"pairingEligibilityVerified":false,
        "detail":"Existing server cache only: an empty list may mean discovery is disabled, not ready or has no cached rows. No TTL, exhaustive discovery, trust or live device reachability is established; no refresh or setup was requested."}),
    )
}
fn validate_cached(input: &Value) -> Result<(), String> {
    if input.as_object().is_some_and(|v| v.is_empty()) {
        Ok(())
    } else {
        Err("Cached mDNS list accepts no arguments".into())
    }
}
pub fn handles(name: &str) -> bool {
    super::restart::handles(name)
        || matches!(
            name,
            "android_wifi_connect_plan"
                | "android_wifi_mdns_cached"
                | "android_wifi_connect"
                | "android_wifi_pair_plan"
                | "android_wifi_pair"
        )
}
fn with_code(
    action: Action,
    target: &str,
    mut active: impl FnMut() -> bool,
    collect: impl FnOnce(&str) -> Result<Option<PairCode>, String>,
    run: impl FnOnce(Option<&PairCode>) -> Result<Value, String>,
) -> Result<Value, String> {
    if !active() {
        return Err("Automation grant ended before Wi-Fi action".into());
    }
    let code = if action == Action::Pair {
        match collect(target)? {
            Some(v) => Some(v),
            None => {
                return Ok(
                    json!({"endpoint":target,"outcome":"cancelled","requestSent":false,"retrySafe":false}),
                )
            }
        }
    } else {
        None
    };
    if !active() {
        return Err(
            "Automation grant ended while awaiting the native pairing prompt; no request was sent"
                .into(),
        );
    }
    run(code.as_ref())
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if super::restart::handles(name) {
        return super::restart::preflight(name, input, root);
    }
    if name == "android_wifi_mdns_cached" {
        validate_cached(input)?;
        crate::automation::check_path(root, root)?;
        return Ok(
            json!({"effect":"Read already-cached mDNS rows from the existing identified local ADB server only; no refresh/setup."}),
        );
    }
    let (action, _, target) = arguments(name, input)?;
    crate::automation::check_path(root, root)?;
    let _admission = crate::automation_android_disconnect::admit_transport_change()?;
    crate::lifetime::with_idle_project(|| {
        let _preview = crate::stream::idle_disconnect_guard()?;
        let (_, current) = capture(action, target)?;
        verify(input, &current, None)?;
        Ok(current)
    })
}
pub fn execute(
    session: &str,
    name: &str,
    input: &Value,
    root: &str,
    approved: &Value,
) -> Result<Value, String> {
    if super::restart::handles(name) {
        return super::restart::execute(session, name, input, root, approved);
    }
    if name == "android_wifi_mdns_cached" {
        preflight(name, input, root)?;
        let _work = crate::automation_android_disconnect::admit_work()?;
        let server = Server::capture()?;
        return cached_rows(&host_query(&server, "host:mdns:services")?, &server.review);
    }
    let (action, plan, target) = arguments(name, input)?;
    crate::automation::check_path(root, root)?;
    if plan {
        return preflight(name, input, root);
    }
    with_code(
        action,
        target,
        || crate::automation::native_action_active(session),
        prompt,
        |code| {
            let _admission = crate::automation_android_disconnect::admit_transport_change()?;
            crate::lifetime::with_idle_project(|| {
                let _preview = crate::stream::idle_disconnect_guard()?;
                let (server, current) = capture(action, target)?;
                verify(input, &current, Some(approved))?;
                let accepted = attempt(&server, action, target, code);
                let online = if action == Action::Connect {
                    host_query(&server, "host:devices-l")
                        .ok()
                        .and_then(|v| rows(&v, &server.review).ok())
                        .and_then(|v| {
                            v.as_array().map(|rows| {
                                rows.iter()
                                    .any(|row| row["id"] == target && row["status"] == "online")
                            })
                        })
                } else {
                    None
                };
                Ok(outcome(action, target, accepted, online))
            })
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_wifi_mdns_cache_is_bounded_and_not_exhaustive() {
        let input=b"adb-fixture\t_adb-tls-pairing._tcp.\t192.168.1.8:5555\nother\t_unknown._tcp\t192.168.1.8:5556\ninvalid\t_adb._tcp\thost.local:5555\n";
        let output = cached_rows(input, &json!({"pid":1})).unwrap();
        assert_eq!(output["services"].as_array().unwrap().len(), 1);
        assert_eq!(output["services"][0]["service"], "_adb-tls-pairing._tcp");
        assert_eq!(output["invalidRows"], 2);
        assert_eq!(output["partial"], true);
        assert_eq!(output["completeDiscovery"], false);
        let empty = cached_rows(b"", &json!({})).unwrap();
        assert_eq!(empty["services"], json!([]));
        assert_eq!(empty["completeDiscovery"], false);
        assert!(validate_cached(&json!({"refresh":true})).is_err());
        assert!(cached_rows(&[255], &json!({})).is_err());
        let rows = (0..300)
            .map(|n| format!("device-{n}\t_adb._tcp\t192.168.1.8:5555\n"))
            .collect::<String>();
        let bounded = cached_rows(rows.as_bytes(), &json!({})).unwrap();
        assert_eq!(bounded["services"].as_array().unwrap().len(), 256);
        assert_eq!(bounded["omittedRows"], 44);
    }
    #[test]
    fn automation_wifi_inputs_are_closed_and_codes_stay_native() {
        let valid = json!({"endpoint":"192.168.1.8:37123"});
        assert!(arguments("android_wifi_pair_plan", &valid).is_ok());
        for target in [
            "localhost:5037",
            "127.0.0.1:5037",
            "0.0.0.0:5555",
            "255.255.255.255:5555",
            "224.0.0.1:5555",
            "192.168.1.8",
            "192.168.1.8:0",
            "192.168.1.8:05555",
            "[::1]:5555",
            "192.168.1.8:5555;kill",
        ] {
            assert!(endpoint(target).is_err(), "{target}");
        }
        for key in ["code", "password", "service", "command", "server", "env"] {
            let mut value = valid.clone();
            value[key] = json!("123456");
            assert!(arguments("android_wifi_pair_plan", &value).is_err());
        }
        assert!(arguments("android_wifi_pair", &valid).is_err());
        assert!(code(&[49, 50, 51, 52, 53, 54, 0]).is_ok());
        for digits in [
            &[49, 50, 51, 0][..],
            &[49, 50, 51, 52, 53, 54, 55, 0][..],
            &[49, 50, 51, 52, 53, 58, 0][..],
        ] {
            assert!(code(digits).is_err());
        }
    }
    #[test]
    fn automation_wifi_exact_review_binds_endpoint_server_and_devices() {
        let original = review(
            Action::Pair,
            "192.168.1.8:5555",
            &json!({"pid":5}),
            json!([]),
        );
        let input = json!({"expectedRevision":original["revision"]});
        verify(&input, &original, Some(&original)).unwrap();
        for changed in [
            review(
                Action::Connect,
                "192.168.1.8:5555",
                &json!({"pid":5}),
                json!([]),
            ),
            review(
                Action::Pair,
                "192.168.1.9:5555",
                &json!({"pid":5}),
                json!([]),
            ),
            review(
                Action::Pair,
                "192.168.1.8:5555",
                &json!({"pid":6}),
                json!([]),
            ),
            review(
                Action::Pair,
                "192.168.1.8:5555",
                &json!({"pid":5}),
                json!([{"id":"other"}]),
            ),
        ] {
            assert!(verify(&input, &changed, Some(&original)).is_err());
        }
    }
    #[test]
    fn automation_wifi_private_wire_and_sanitized_outcomes() {
        let code = PairCode(*b"123456");
        assert_eq!(
            service(Action::Pair, "192.168.1.8:5555", Some(&code))
                .unwrap()
                .0,
            b"host:pair:123456:192.168.1.8:5555"
        );
        assert_eq!(
            service(Action::Connect, "192.168.1.8:5555", None)
                .unwrap()
                .0,
            b"host:connect:192.168.1.8:5555"
        );
        assert!(service(Action::Connect, "192.168.1.8:5555", Some(&code)).is_err());
        let value = outcome(
            Action::Pair,
            "192.168.1.8:5555",
            Err("private raw reply 123456".into()),
            None,
        );
        assert_eq!(value["outcome"], "unconfirmed");
        assert!(!value.to_string().contains("123456"));
        assert_eq!(value["retrySafe"], false);
        assert_eq!(
            outcome(Action::Connect, "192.168.1.8:5555", Ok(true), Some(false))["outcome"],
            "unconfirmed"
        );
        assert_eq!(
            outcome(Action::Connect, "192.168.1.8:5555", Ok(true), Some(true))["outcome"],
            "connected"
        );
        let mut digits = [1u16, 2, 3];
        zero(&mut digits);
        assert_eq!(digits, [0, 0, 0]);
    }
    #[test]
    fn automation_wifi_cancellation_and_revocation_never_send() {
        let result = with_code(
            Action::Pair,
            "192.168.1.8:5555",
            || true,
            |_| Ok(None),
            |_| panic!("cancelled prompt must not send"),
        )
        .unwrap();
        assert_eq!(result["outcome"], "cancelled");
        assert_eq!(result["requestSent"], false);
        assert!(with_code(
            Action::Pair,
            "192.168.1.8:5555",
            || false,
            |_| panic!("revoked must not prompt"),
            |_| panic!("revoked must not send")
        )
        .is_err());
        let mut checks = 0;
        assert!(with_code(
            Action::Pair,
            "192.168.1.8:5555",
            || {
                checks += 1;
                checks == 1
            },
            |_| Ok(Some(PairCode(*b"123456"))),
            |_| panic!("revoked after prompt must not send")
        )
        .is_err());
        let mut attempts = 0;
        assert!(with_code(
            Action::Pair,
            "192.168.1.8:5555",
            || true,
            |_| Ok(Some(PairCode(*b"123456"))),
            |code| {
                attempts += 1;
                assert_eq!(code.unwrap().0, *b"123456");
                Err("uncertain one attempt".into())
            }
        )
        .is_err());
        assert_eq!(attempts, 1);
    }
    #[test]
    fn automation_wifi_scripted_private_wire_never_echoes_reply() {
        struct Wire {
            read: std::io::Cursor<Vec<u8>>,
            written: Vec<u8>,
        }
        impl std::io::Read for Wire {
            fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
                self.read.read(b)
            }
        }
        impl std::io::Write for Wire {
            fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
                self.written.extend_from_slice(b);
                Ok(b.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut wire = Wire {
            read: std::io::Cursor::new(b"FAIL0006123456".to_vec()),
            written: vec![],
        };
        let request = service(
            Action::Pair,
            "192.168.1.8:5555",
            Some(&PairCode(*b"123456")),
        )
        .unwrap();
        let error = private_request(&mut wire, &request.0).unwrap_err();
        assert!(!error.contains("123456"));
        assert_eq!(&wire.written[4..], &request.0);
        assert_eq!(wire.written.len(), request.0.len() + 4);
    }
}
