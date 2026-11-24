use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant};

const KEPT_AS: &str = "SpaleStudio Competition Sunshine";
const USER: &str = "spalestudio";
const BASE_PORT: u16 = 47989;
const PAIRING_WAIT: Duration = Duration::from_secs(25);
const RESTART_WAIT: Duration = Duration::from_secs(25);

fn folder() -> Option<PathBuf> {
    ["ProgramFiles", "ProgramW6432"].iter().filter_map(std::env::var_os)
        .map(|root| PathBuf::from(root).join("Sunshine")).find(|folder| folder.join("sunshine.exe").is_file())
}

fn settings(text: &str) -> Vec<(String, String)> {
    text.lines().filter_map(|line| {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') { return None; }
        let (name, value) = line.split_once('=')?;
        let name = name.trim();
        (!name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).then(|| (name.to_string(), value.trim().to_string()))
    }).collect()
}

fn setting<'a>(all: &'a [(String, String)], name: &str) -> Option<&'a str> {
    all.iter().rev().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
}

fn base_port(all: &[(String, String)]) -> u16 {
    setting(all, "port").and_then(|port| port.parse::<u16>().ok()).filter(|port| *port >= 1024 && *port < 65500).unwrap_or(BASE_PORT)
}

pub fn program() -> Option<PathBuf> { folder().map(|folder| folder.join("sunshine.exe")) }

pub fn kept_program() -> Option<PathBuf> {
    let here = here()?;
    let agent = agent(Duration::from_secs(3));
    let kept = match door(&agent, &here.web) {
        Door::Shut => kept::read(KEPT_AS).is_some(),
        Door::Unclaimed => false,
        Door::Claimed => kept::read(KEPT_AS).is_some_and(|sign_in| works(&agent, &here.web, &sign_in)),
    };
    if kept { program() } else { None }
}

struct Here { web: String, settings: Vec<(String, String)>, port: u16 }

fn here() -> Option<Here> {
    let folder = folder()?;
    let settings = settings(&std::fs::read_to_string(folder.join("config").join("sunshine.conf")).unwrap_or_default());
    let port = base_port(&settings);
    Some(Here { web: format!("https://127.0.0.1:{}", port + 1), settings, port })
}

fn agent(wait: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .https_only(true).proxy(None).max_redirects(0).max_redirects_will_error(false).http_status_as_error(false)
        .tls_config(ureq::tls::TlsConfig::builder().disable_verification(true).build())
        .timeout_global(Some(wait))
        .build().into()
}

fn basic(sign_in: &(String, String)) -> String {
    use base64::Engine;
    format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", sign_in.0, sign_in.1)))
}

#[derive(Debug, PartialEq, Clone, Copy)]
enum Door {
    Shut,
    Unclaimed,
    Claimed,
}

fn door_of(status: u16, location: &str) -> Door {
    if (300..400).contains(&status) && location.contains("welcome") { Door::Unclaimed } else { Door::Claimed }
}

fn door(agent: &ureq::Agent, web: &str) -> Door {
    match agent.get(&format!("{web}/api/config")).call() {
        Ok(answer) => door_of(answer.status().as_u16(), answer.headers().get("location").and_then(|l| l.to_str().ok()).unwrap_or("")),
        Err(_) => Door::Shut,
    }
}

fn ask(agent: &ureq::Agent, web: &str, sign_in: Option<&(String, String)>, method: &str, path: &str, body: Option<&Value>) -> Option<(u16, Value)> {
    let url = format!("{web}{path}");
    let origin = web.replace("127.0.0.1", "localhost");
    let answer = match (method, body) {
        ("GET", _) => {
            let mut request = agent.get(&url);
            if let Some(sign_in) = sign_in { request = request.header("Authorization", basic(sign_in)); }
            request.call()
        }
        (_, body) => {
            let mut request = agent.post(&url).header("Origin", &origin).header("Referer", format!("{origin}/"));
            if let Some(sign_in) = sign_in { request = request.header("Authorization", basic(sign_in)); }
            request.send_json(body.cloned().unwrap_or_else(|| json!({})))
        }
    };
    let mut answer = answer.ok()?;
    let status = answer.status().as_u16();
    let text = answer.body_mut().with_config().limit(1 << 20).read_to_string().unwrap_or_default();
    Some((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

fn works(agent: &ureq::Agent, web: &str, sign_in: &(String, String)) -> bool {
    ask(agent, web, Some(sign_in), "GET", "/api/config", None).is_some_and(|(status, _)| status == 200)
}

fn new_password() -> Option<String> {
    use base64::Engine;
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).ok()?;
    Some(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

fn page_here_only(all: &[(String, String)]) -> Value {
    let mut map = serde_json::Map::new();
    for (name, value) in all { map.insert(name.clone(), json!(value)); }
    map.insert("origin_web_ui_allowed".into(), json!("pc"));
    Value::Object(map)
}

fn wait_for(agent: &ureq::Agent, web: &str, wait: Duration) -> Door {
    let until = Instant::now() + wait;
    loop {
        let now = door(agent, web);
        if now != Door::Shut || Instant::now() > until { return now; }
        std::thread::sleep(Duration::from_millis(700));
    }
}

fn ready(here: &Here, agent: &ureq::Agent) -> Result<(String, String), String> {
    match door(agent, &here.web) {
        Door::Shut => Err("Sunshine is installed on this computer but is not running. Start it there, then try again.".into()),
        Door::Claimed => kept::read(KEPT_AS).filter(|sign_in| works(agent, &here.web, sign_in))
            .ok_or_else(|| "Sunshine on this computer has a sign-in of its own, which SpaleStudio does not hold. Pair there by hand: open Sunshine's page on that computer and type the PIN Moonlight shows.".to_string()),
        Door::Unclaimed => {
            let sign_in = (USER.to_string(), new_password().ok_or("A password could not be made.")?);
            if !kept::write(KEPT_AS, &sign_in.0, &sign_in.1) { return Err("Windows did not keep Sunshine's sign-in, so none was made.".into()); }
            let made = ask(agent, &here.web, None, "POST", "/api/password", Some(&json!({
                "newUsername": sign_in.0, "newPassword": sign_in.1, "confirmNewPassword": sign_in.1,
            })));
            if !made.is_some_and(|(status, said)| status == 200 && said["status"] == true) || !works(agent, &here.web, &sign_in) {
                if door(agent, &here.web) != Door::Claimed { kept::delete(KEPT_AS); }
                return Err("Sunshine did not take a sign-in from SpaleStudio. Open its page on that computer and make one there.".into());
            }
            if setting(&here.settings, "origin_web_ui_allowed") != Some("pc")
                && ask(agent, &here.web, Some(&sign_in), "POST", "/api/config", Some(&page_here_only(&here.settings))).is_some_and(|(status, _)| status == 200) {
                let _ = ask(agent, &here.web, Some(&sign_in), "POST", "/api/restart", None);
                std::thread::sleep(Duration::from_secs(2));
                wait_for(agent, &here.web, RESTART_WAIT);
            }
            Ok(sign_in)
        }
    }
}

pub fn status() -> Value {
    let Some(here) = here() else { return json!({ "installed": false }) };
    let agent = agent(Duration::from_secs(3));
    let state = match door(&agent, &here.web) {
        Door::Shut => "stopped",
        Door::Unclaimed => "new",
        Door::Claimed => if kept::read(KEPT_AS).is_some_and(|sign_in| works(&agent, &here.web, &sign_in)) { "ready" } else { "own" },
    };
    json!({ "installed": true, "state": state, "port": here.port, "pageHereOnly": setting(&here.settings, "origin_web_ui_allowed") == Some("pc") })
}

fn pairings(said: &Value) -> Vec<Value> {
    said["pairings"].as_array().or_else(|| said.as_array()).map(|list| list.iter()
        .map(|pairing| pairing["id"].clone()).filter(|id| id.is_string() || id.is_number()).collect()).unwrap_or_default()
}

fn waiting(agent: &ureq::Agent, here: &Here, sign_in: &(String, String)) -> Vec<Value> {
    ask(agent, &here.web, Some(sign_in), "GET", "/api/pin", None).filter(|(status, _)| *status == 200).map(|(_, said)| pairings(&said)).unwrap_or_default()
}

pub fn make_ready() -> Value {
    let Some(here) = here() else { return status() };
    let agent = agent(Duration::from_secs(8));
    let sign_in = ready(&here, &agent).ok();
    let mut said = status();
    if let Some(sign_in) = sign_in { said["waiting"] = json!(waiting(&agent, &here, &sign_in)); }
    said
}

fn new_pairing(now: &[Value], known: &[Value]) -> Option<Value> {
    now.iter().rev().find(|id| !known.contains(id)).cloned()
}

pub fn pair(pin: &str, name: &str, known: &[Value]) -> Result<Value, String> {
    if pin.len() != 4 || !pin.chars().all(|c| c.is_ascii_digit()) { return Err("The PIN is four digits.".into()); }
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(40).collect();
    let name = if name.is_empty() { "SpaleStudio".to_string() } else { name };
    let here = here().ok_or("Sunshine is not installed on this computer.")?;
    let agent = agent(Duration::from_secs(8));
    let sign_in = ready(&here, &agent)?;
    let until = Instant::now() + PAIRING_WAIT;
    loop {
        if let Some(id) = new_pairing(&waiting(&agent, &here, &sign_in), known) {
            let taken = ask(&agent, &here.web, Some(&sign_in), "POST", "/api/pin", Some(&json!({ "pairing_id": id, "pin": pin, "name": name })));
            return if taken.is_some_and(|(status, said)| status == 200 && said["status"] == true) { Ok(json!({ "ok": true, "name": name })) }
                else { Err("Sunshine on that computer did not take the PIN. Press it again: a new PIN is made each time.".into()) };
        }
        if Instant::now() > until { return Err("Moonlight did not reach Sunshine on that computer. Sunshine's ports there may be closed to this one.".into()); }
        std::thread::sleep(Duration::from_millis(700));
    }
}

#[cfg(windows)]
mod kept {
    use windows::core::{HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Security::Credentials::{CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC};

    pub fn write(target: &str, user: &str, secret: &str) -> bool {
        let (target, user) = (HSTRING::from(target), HSTRING::from(user));
        let mut blob = secret.as_bytes().to_vec();
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target.as_ptr() as *mut u16),
            UserName: PWSTR(user.as_ptr() as *mut u16),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        unsafe { CredWriteW(&credential, 0).is_ok() }
    }

    pub fn read(target: &str) -> Option<(String, String)> {
        let target = HSTRING::from(target);
        let mut found: *mut CREDENTIALW = std::ptr::null_mut();
        unsafe {
            CredReadW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None, &mut found).ok()?;
            if found.is_null() { return None; }
            let credential = &*found;
            let user = if credential.UserName.is_null() { String::new() } else { credential.UserName.to_string().unwrap_or_default() };
            let secret = if credential.CredentialBlob.is_null() { Vec::new() } else { std::slice::from_raw_parts(credential.CredentialBlob, credential.CredentialBlobSize as usize).to_vec() };
            CredFree(found as *const core::ffi::c_void);
            let secret = String::from_utf8(secret).ok()?;
            (!user.is_empty() && !secret.is_empty()).then_some((user, secret))
        }
    }

    pub fn delete(target: &str) {
        let target = HSTRING::from(target);
        unsafe { let _ = CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None); }
    }
}

#[cfg(not(windows))]
mod kept {
    pub fn write(_: &str, _: &str, _: &str) -> bool { false }
    pub fn read(_: &str) -> Option<(String, String)> { None }
    pub fn delete(_: &str) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn its_settings_file_is_read_line_by_line() {
        let all = settings("# made by Sunshine\n\nport = 48989\norigin_web_ui_allowed=lan\n  sunshine_name = Example PC \nnot a setting\nbad name = 1\n= nothing\nport = 50000\n");
        assert_eq!(all, vec![
            ("port".to_string(), "48989".to_string()), ("origin_web_ui_allowed".to_string(), "lan".to_string()),
            ("sunshine_name".to_string(), "Example PC".to_string()), ("port".to_string(), "50000".to_string()),
        ]);
        assert_eq!(base_port(&all), 50000);
        assert_eq!(setting(&all, "origin_web_ui_allowed"), Some("lan"));
        assert_eq!(base_port(&settings("")), BASE_PORT);
        assert_eq!(base_port(&settings("port = 80")), BASE_PORT);
        assert_eq!(base_port(&settings("port = many")), BASE_PORT);
    }

    #[test]
    fn its_page_is_kept_to_this_computer_without_losing_what_it_was_set_to() {
        assert_eq!(page_here_only(&settings("port = 48989\norigin_web_ui_allowed = lan\nfps = [30,60]")),
            json!({ "port": "48989", "origin_web_ui_allowed": "pc", "fps": "[30,60]" }));
        assert_eq!(page_here_only(&[]), json!({ "origin_web_ui_allowed": "pc" }));
    }

    #[test]
    fn what_its_page_answers_a_stranger_says_whether_anybody_signed_in() {
        assert_eq!(door_of(307, "/welcome"), Door::Unclaimed);
        assert_eq!(door_of(302, "https://localhost:47990/welcome"), Door::Unclaimed);
        assert_eq!(door_of(401, ""), Door::Claimed);
        assert_eq!(door_of(307, "/login"), Door::Claimed);
        assert_eq!(door_of(200, ""), Door::Claimed);
    }

    #[test]
    fn the_pin_goes_to_the_pairing_asked_for_now_never_to_one_left_over() {
        let now = pairings(&json!({ "pairings": [{ "id": "old1" }, { "id": "old2", "name": "phone" }, { "id": "new3" }, { "name": "no id" }] }));
        assert_eq!(now, vec![json!("old1"), json!("old2"), json!("new3")]);
        assert_eq!(new_pairing(&now, &[json!("old1"), json!("old2")]), Some(json!("new3")));
        assert_eq!(new_pairing(&now, &[json!("old1"), json!("old2"), json!("new3")]), None);
        assert_eq!(new_pairing(&now, &[json!("old1")]), Some(json!("new3")));
        assert_eq!(new_pairing(&pairings(&json!([{ "id": 7 }])), &[]), Some(json!(7)));
        assert_eq!(pairings(&json!({ "pairings": [] })), Vec::<Value>::new());
        assert_eq!(pairings(&json!({ "status": true })), Vec::<Value>::new());
    }

    #[test]
    fn a_pin_is_four_digits_before_sunshine_is_asked_anything() {
        for bad in ["", "123", "12345", "12a4", "１２３４", " 123"] {
            assert_eq!(pair(bad, "example-pc", &[]), Err("The PIN is four digits.".to_string()), "{bad:?}");
        }
    }

    #[test]
    fn a_password_made_here_is_long_and_never_the_same() {
        let (one, two) = (new_password().unwrap(), new_password().unwrap());
        assert_eq!(one.len(), 32);
        assert!(one.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_ne!(one, two);
    }

    #[test]
    #[ignore]
    fn live_sunshine() {
        println!("LIVE status {}", status());
        println!("LIVE program {:?}, kept {:?}", program(), kept_program());
        if std::env::var_os("SPALE_SUNSHINE_READY").is_some() {
            println!("LIVE ready {:?}", make_ready());
            if let Some(here) = here() {
                let agent = agent(Duration::from_secs(8));
                let sign_in = kept::read(KEPT_AS);
                println!("LIVE kept: {}", sign_in.is_some());
                if let Some(sign_in) = sign_in {
                    println!("LIVE pin {:?}", ask(&agent, &here.web, Some(&sign_in), "GET", "/api/pin", None));
                    let clients = ask(&agent, &here.web, Some(&sign_in), "GET", "/api/clients/list", None);
                    println!("LIVE clients {clients:?}");
                    if std::env::var_os("SPALE_SUNSHINE_FORGET_TESTS").is_some() {
                        for client in clients.map(|(_, said)| said["named_certs"].as_array().cloned().unwrap_or_default()).unwrap_or_default() {
                            if client["name"].as_str().is_some_and(|name| name.ends_with("(SpaleStudio test)")) {
                                println!("LIVE unpaired {} {:?}", client["name"], ask(&agent, &here.web, Some(&sign_in), "POST", "/api/clients/unpair", Some(&json!({ "uuid": client["uuid"] }))));
                            }
                        }
                    }
                    println!("LIVE config keys {:?}", ask(&agent, &here.web, Some(&sign_in), "GET", "/api/config", None).map(|(status, said)| (status, said.as_object().map(|map| map.keys().cloned().collect::<Vec<_>>()))));
                }
            }
        }
    }
}
