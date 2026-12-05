use serde_json::{json, Value};
use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const LIST_WAIT: Duration = Duration::from_secs(25);
const LIST_QUIET: Duration = Duration::from_millis(1200);
const PAIR_WAIT: Duration = Duration::from_secs(60);
const PAIR_LOOK_EVERY: Duration = Duration::from_millis(500);
const CLOSE_WAIT: Duration = Duration::from_secs(4);
const HOSTS_KEY: &str = r"HKCU\Software\Moonlight Game Streaming Project\Moonlight\hosts";
const OPENED_AFTER: Duration = Duration::from_millis(2500);

fn exe() -> Option<PathBuf> {
    ["ProgramFiles", "ProgramW6432"].iter().filter_map(std::env::var_os)
        .map(|root| PathBuf::from(root).join("Moonlight Game Streaming").join("Moonlight.exe")).find(|path| path.is_file())
}

fn host_ok(host: &str) -> bool {
    !host.is_empty() && host.len() <= 255 && !host.starts_with('-')
        && host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '[' | ']'))
}

fn log_line(line: &str) -> bool {
    let bytes = line.as_bytes();
    bytes.len() > 11 && bytes[2] == b':' && bytes[5] == b':' && line.get(8..).is_some_and(|rest| rest.starts_with(" - "))
}

fn said(output: &str) -> String {
    output.lines().map(str::trim).filter(|line| !line.is_empty() && !log_line(line)).last().unwrap_or("").chars().take(300).collect()
}

struct Running { child: Child, text: Arc<Mutex<String>>, heard: Arc<Mutex<Instant>> }

impl Running {
    fn start(words: &[&str]) -> Result<Self, String> {
        let exe = exe().ok_or("Moonlight is not installed on this computer.")?;
        let mut child = crate::sshhost::hidden(&exe).args(words).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .spawn().map_err(|_| "Moonlight could not be started.".to_string())?;
        let text = Arc::new(Mutex::new(String::new()));
        let heard = Arc::new(Mutex::new(Instant::now()));
        let pipes: [Option<Box<dyn Read + Send>>; 2] = [child.stdout.take().map(|p| Box::new(p) as _), child.stderr.take().map(|p| Box::new(p) as _)];
        for mut pipe in pipes.into_iter().flatten() {
            let (text, heard) = (text.clone(), heard.clone());
            std::thread::spawn(move || {
                let mut buffer = [0u8; 4096];
                while let Ok(n) = pipe.read(&mut buffer) {
                    if n == 0 { break; }
                    text.lock().unwrap_or_else(|e| e.into_inner()).push_str(&String::from_utf8_lossy(&buffer[..n]));
                    *heard.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
                }
            });
        }
        Ok(Self { child, text, heard })
    }
    fn text(&self) -> String { self.text.lock().unwrap_or_else(|e| e.into_inner()).clone() }
    fn quiet_for(&self) -> Duration { self.heard.lock().unwrap_or_else(|e| e.into_inner()).elapsed() }
    fn ended(&mut self) -> Option<bool> { self.child.try_wait().ok().flatten().map(|status| status.success()) }
    fn stop(mut self) { let _ = self.child.kill(); let _ = self.child.wait(); }
    fn close(mut self) {
        let _ = crate::desk::close(self.child.id());
        let until = Instant::now() + CLOSE_WAIT;
        while Instant::now() < until {
            if self.child.try_wait().ok().flatten().is_some() { return; }
            std::thread::sleep(Duration::from_millis(120));
        }
        self.stop();
    }
}

fn bare(host: &str) -> &str {
    match host.strip_prefix('[') {
        Some(rest) => rest.split(']').next().unwrap_or(host),
        None if host.matches(':').count() == 1 => host.split(':').next().unwrap_or(host),
        None => host,
    }
}

fn saved_pairing(listing: &str, host: &str) -> bool {
    let wanted = bare(host);
    let (mut at_host, mut has_certificate) = (false, false);
    let mut found = false;
    for line in listing.lines() {
        if line.starts_with("HKEY_") {
            found |= at_host && has_certificate;
            (at_host, has_certificate) = (false, false);
            continue;
        }
        let Some(rest) = line.strip_prefix("    ") else { continue };
        let mut parts = rest.splitn(3, "    ");
        let (Some(name), Some(kind), data) = (parts.next(), parts.next(), parts.next().unwrap_or("").trim()) else { continue };
        if !kind.starts_with("REG_") { continue; }
        match name {
            "manualaddress" | "localaddress" | "remoteaddress" | "ipv6address" | "hostname" => at_host |= data.eq_ignore_ascii_case(wanted),
            "srvcert" => has_certificate = !data.is_empty() && data != "@ByteArray()",
            _ => {}
        }
    }
    found || (at_host && has_certificate)
}

fn pairing_saved(host: &str) -> bool {
    crate::sshhost::hidden("reg.exe").args(["query", HOSTS_KEY, "/s"]).output().ok()
        .is_some_and(|out| saved_pairing(&String::from_utf8_lossy(&out.stdout), host))
}

static GIVE_UP: AtomicBool = AtomicBool::new(false);

pub fn give_up_pairing() -> Value {
    GIVE_UP.store(true, Ordering::SeqCst);
    json!(true)
}

pub fn status() -> Value {
    json!({ "installed": exe().is_some() })
}

fn heading(line: &str) -> bool { line.to_ascii_lowercase().starts_with("name,") }

fn apps(csv: &str) -> Vec<String> {
    csv.lines().map(str::trim).skip_while(|line| !heading(line)).skip(1).filter(|line| !line.is_empty() && !log_line(line))
        .filter_map(|line| {
            let name = if let Some(rest) = line.strip_prefix('"') { rest.split('"').next()? } else { line.split(',').next()? };
            let name = name.trim();
            (!name.is_empty()).then(|| name.to_string())
        }).collect()
}

fn desktop(apps: &[String]) -> Option<&str> {
    apps.iter().find(|name| name.eq_ignore_ascii_case("Desktop")).or_else(|| apps.first()).map(String::as_str)
}

fn listed(text: &str) -> Value {
    let offered = apps(text);
    json!({ "paired": true, "desktop": desktop(&offered), "apps": offered })
}

pub fn paired(host: &str) -> Result<Value, String> {
    if !host_ok(host) { return Err("That computer's address cannot be given to Moonlight.".into()); }
    let mut moonlight = Running::start(&["list", host, "--csv"])?;
    let until = Instant::now() + LIST_WAIT;
    loop {
        let ended = moonlight.ended();
        if ended.is_some() { std::thread::sleep(Duration::from_millis(150)); }
        let text = moonlight.text();
        let has_list = text.lines().any(|line| heading(line.trim()));
        if text.contains("has not been paired") { moonlight.stop(); return Ok(json!({ "paired": false, "apps": [] })); }
        if has_list && (ended.is_some() || moonlight.quiet_for() >= LIST_QUIET) { moonlight.stop(); return Ok(listed(&text)); }
        if ended.is_some() || Instant::now() > until {
            moonlight.stop();
            let why = said(&text);
            return Err(if why.is_empty() || ended.is_none() { "Moonlight could not reach that computer. Is Sunshine running there, and are its ports open to this computer?".into() } else { why });
        }
        std::thread::sleep(Duration::from_millis(120));
    }
}

pub fn pair(host: &str, pin: &str) -> Result<Value, String> {
    if !host_ok(host) { return Err("That computer's address cannot be given to Moonlight.".into()); }
    if pin.len() != 4 || !pin.chars().all(|c| c.is_ascii_digit()) { return Err("The PIN is four digits.".into()); }
    GIVE_UP.store(false, Ordering::SeqCst);
    let mut moonlight = Running::start(&["pair", host, "--pin", pin])?;
    let started = Instant::now();
    loop {
        if GIVE_UP.swap(false, Ordering::SeqCst) { moonlight.stop(); return Err("The pairing was given up.".into()); }
        if let Some(fine) = moonlight.ended() {
            std::thread::sleep(Duration::from_millis(150));
            let why = said(&moonlight.text());
            moonlight.stop();
            if fine || pairing_saved(host) { return Ok(json!({ "ok": true })); }
            return Err(if why.is_empty() { "Moonlight did not pair with that computer.".into() } else { why });
        }
        if pairing_saved(host) { moonlight.close(); return Ok(json!({ "ok": true })); }
        if started.elapsed() > PAIR_WAIT { moonlight.stop(); return Err("Moonlight did not pair in time. Is Sunshine running on that computer, and are its ports open to this one?".into()); }
        std::thread::sleep(PAIR_LOOK_EVERY);
    }
}

pub fn stream(host: &str, app: &str) -> Result<Value, String> {
    if !host_ok(host) { return Err("That computer's address cannot be given to Moonlight.".into()); }
    let app: String = app.trim().chars().filter(|c| !c.is_control() && *c != '"').take(120).collect();
    let app = if app.is_empty() || app.starts_with('-') { "Desktop".to_string() } else { app };
    let exe = exe().ok_or("Moonlight is not installed on this computer.")?;
    let mut child = std::process::Command::new(&exe).args(["stream", host, &app, "--display-mode", "windowed", "--absolute-mouse"])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn().map_err(|_| "Moonlight could not be started.".to_string())?;
    let until = Instant::now() + OPENED_AFTER;
    while Instant::now() < until {
        if let Ok(Some(status)) = child.try_wait() {
            return if status.success() { Ok(json!({ "ok": true, "app": app })) } else { Err("Moonlight closed as soon as it opened. Open Moonlight itself to see what it says about that computer.".into()) };
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Ok(json!({ "ok": true, "app": app }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_address_is_given_to_moonlight() {
        for good in ["100.64.10.30", "desk", "example-pc.tail0000.ts.net", "192.168.50.2:48989", "[fd7a:115c:a1e0::10:30]", "fd7a:115c:a1e0::10:30", "office_pc-2"] {
            assert!(host_ok(good), "{good}");
        }
        for bad in ["", "-h", "--pin", "desk pc", "desk;calc", "desk\"", "a|b", "desk\n", "me@desk", "c:/x", "ćen"] {
            assert!(!host_ok(bad), "{bad:?}");
        }
        assert!(!host_ok(&"a".repeat(256)));
    }

    #[test]
    fn what_moonlight_says_is_its_last_line_that_is_not_its_own_log() {
        let output = "00:00:00 - SDL Info (0): Compiled with SDL 2.32.74\n00:00:00 - Qt Info: No translation available for \"en_US\"\nComputer Example has not been paired. Please open Moonlight to pair before retrieving games list.\n00:00:01 - Qt Warning: \"Example\" has no MAC address stored\n\n";
        assert_eq!(said(output), "Computer Example has not been paired. Please open Moonlight to pair before retrieving games list.");
        assert_eq!(said("00:00:00 - SDL Info (0): Running with SDL 2.32.74\n"), "");
        assert_eq!(said(""), "");
        assert!(!log_line("Desktop") && !log_line("12:30 - lunch") && log_line("00:00:00 - Qt Debug: Current Moonlight version: \"6.2.0\""));
    }

    #[test]
    fn what_a_computer_offers_is_read_from_the_list() {
        let csv = "00:00:00 - Qt Info: Loaded unique ID from settings: \"389f\"\nName, ID, HDR Support, App Collection Game, Hidden, Direct Launch, Boxart URL\n\"Desktop\",881448767,true,false,false,false,\"qrc:/res/no_app_image.png\"\n\"Steam Big Picture\",1093255277,true,false,false,false,\"qrc:/res/no_app_image.png\"\nLow Res Desktop,303580669,true\n00:00:02 - Qt Info: something later\n";
        let found = apps(csv);
        assert_eq!(found, vec!["Desktop", "Steam Big Picture", "Low Res Desktop"]);
        assert_eq!(listed(csv), json!({ "paired": true, "desktop": "Desktop", "apps": ["Desktop", "Steam Big Picture", "Low Res Desktop"] }));
        assert_eq!(desktop(&["Steam".to_string(), "desktop".to_string()]), Some("desktop"));
        assert_eq!(desktop(&["Session".to_string()]), Some("Session"));
        assert_eq!(desktop(&[]), None);
        assert_eq!(apps("Establishing connection to PC...\nLoading app list...\n"), Vec::<String>::new());
    }

    #[test]
    fn a_pairing_is_over_when_moonlight_has_saved_that_computers_certificate() {
        let key = "HKEY_CURRENT_USER\\Software\\Moonlight Game Streaming Project\\Moonlight\\hosts";
        let listing = format!("\r\n{key}\r\n    size    REG_QWORD    0x2\r\n\r\n{key}\\1\r\n    hostname    REG_SZ    Example\r\n    localaddress    REG_SZ    192.168.50.17\r\n    manualaddress    REG_SZ    127.0.0.1\r\n    manualport    REG_DWORD    0xbb75\r\n    srvcert    REG_SZ    @ByteArray(-----BEGIN CERTIFICATE-----\r\nMIIC\r\n-----END CERTIFICATE-----\r\n)\r\n    uuid    REG_SZ    F6EB\r\n\r\n{key}\\2\r\n    hostname    REG_SZ    desk\r\n    manualaddress    REG_SZ    100.64.10.30\r\n    srvcert    REG_SZ    @ByteArray()\r\n");
        assert!(saved_pairing(&listing, "127.0.0.1"));
        assert!(saved_pairing(&listing, "127.0.0.1:47989"));
        assert!(saved_pairing(&listing, "example"));
        assert!(saved_pairing(&listing, "192.168.50.17"));
        assert!(!saved_pairing(&listing, "100.64.10.30"));
        assert!(!saved_pairing(&listing, "desk"));
        assert!(!saved_pairing(&listing, "10.0.0.9"));
        assert!(!saved_pairing("", "127.0.0.1"));
        assert!(!saved_pairing("ERROR: The system was unable to find the specified registry key or value.", "127.0.0.1"));
        assert_eq!(bare("[fd7a:115c:a1e0::10:30]:47989"), "fd7a:115c:a1e0::10:30");
        assert_eq!(bare("fd7a:115c:a1e0::10:30"), "fd7a:115c:a1e0::10:30");
        assert_eq!(bare("desk:48989"), "desk");
        assert_eq!(bare("desk"), "desk");
    }

    #[test]
    fn nothing_is_run_for_an_address_or_a_pin_that_is_not_one() {
        assert_eq!(paired("-h"), Err("That computer's address cannot be given to Moonlight.".to_string()));
        assert_eq!(pair("desk pc", "1234"), Err("That computer's address cannot be given to Moonlight.".to_string()));
        assert_eq!(pair("desk", "12345"), Err("The PIN is four digits.".to_string()));
        assert_eq!(stream("--help", "Desktop"), Err("That computer's address cannot be given to Moonlight.".to_string()));
    }

    #[test]
    #[ignore]
    fn live_moonlight() {
        let host = std::env::var("SPALE_MOONLIGHT_HOST").unwrap_or_else(|_| "127.0.0.1".into());
        let started = Instant::now();
        println!("LIVE status {} | paired: {:?} | took {:?}", status(), paired(&host), started.elapsed());
        if std::env::var_os("SPALE_MOONLIGHT_PAIR").is_some() {
            let ready = crate::sunshine::make_ready();
            println!("LIVE sunshine ready: {ready:?}");
            let known = ready["waiting"].as_array().cloned().unwrap_or_default();
            let there = host.clone();
            let started = Instant::now();
            let asking = std::thread::spawn(move || pair(&there, "4821"));
            println!("LIVE sunshine took the pin: {:?} | after {:?}", crate::sunshine::pair("4821", "Example (SpaleStudio test)", &known), started.elapsed());
            println!("LIVE moonlight paired: {:?} | took {:?}", asking.join().unwrap(), started.elapsed());
            println!("LIVE after: {:?}", paired(&host));
        }
    }
}
