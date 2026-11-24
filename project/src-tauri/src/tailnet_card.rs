use crate::sshhost::CardNet;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::time::Duration;

pub const PORT: u16 = 47656;
pub const RULE: &str = "SpaleStudio Competition card";

pub fn card_rule(network: &str) -> String { format!("{RULE} {network}") }

pub(crate) fn card_asker_ok(net: &CardNet, peer: Ipv4Addr) -> bool {
    peer != net.address && net.holds(peer)
        && net.list.as_ref().map_or(true, |list| list.devices.iter().any(|device| device.address == peer))
}
const ASK_WAIT: Duration = Duration::from_millis(2500);

pub fn user_ok(user: &str) -> bool {
    !user.is_empty() && user.len() <= 64
        && user.chars().next().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
        && user.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

pub fn same_owner(status: &Value, whois: &Value) -> bool {
    let me = status["Self"]["UserID"].as_i64();
    let them = whois["UserProfile"]["ID"].as_i64();
    matches!((me, them), (Some(a), Some(b)) if a == b && a != 0)
}

fn card(user: &str, computer: &str) -> String {
    format!("{}\n", json!({ "v": 1, "user": user, "computer": computer, "studio": env!("CARGO_PKG_VERSION") }))
}

pub fn read_card(text: &str) -> Option<(String, String, String)> {
    let v: Value = serde_json::from_str(text.trim()).ok()?;
    if v["v"] != 1 { return None; }
    let user = v["user"].as_str().filter(|u| user_ok(u))?.to_string();
    let computer = v["computer"].as_str().unwrap_or("").chars().take(64).collect();
    let studio = v["studio"].as_str().unwrap_or("").chars().take(32).collect();
    Some((user, computer, studio))
}

pub fn ask(ip: Ipv4Addr) -> Option<(String, String, String)> {
    ask_at(SocketAddr::from((ip, PORT)))
}

fn ask_at(at: SocketAddr) -> Option<(String, String, String)> {
    let stream = TcpStream::connect_timeout(&at, ASK_WAIT).ok()?;
    stream.set_read_timeout(Some(ASK_WAIT)).ok()?;
    let mut line = String::new();
    BufReader::new(stream).take(4096).read_line(&mut line).ok()?;
    read_card(&line)
}

#[cfg(windows)]
fn hidden(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    use std::os::windows::process::CommandExt;
    let mut command = std::process::Command::new(program);
    command.creation_flags(0x0800_0000);
    command
}

#[cfg(windows)]
fn tailscale_json(args: &[&str]) -> Option<Value> {
    let exe = crate::sshhost::tailscale_exe()?;
    let out = hidden(exe).args(args).output().ok()?;
    serde_json::from_slice(&out.stdout).ok()
}

#[cfg(windows)]
fn own_address(status: &Value) -> Option<Ipv4Addr> {
    if status["BackendState"].as_str() != Some("Running") { return None; }
    status["Self"]["TailscaleIPs"].as_array()?.iter().filter_map(|v| v.as_str()?.parse().ok()).next()
}

#[cfg(windows)]
fn rules_present() -> Vec<String> {
    hidden("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command",
            &format!("Get-NetFirewallRule -DisplayName '{RULE}*' -ErrorAction SilentlyContinue | ForEach-Object {{ [string]$_.DisplayName }}")])
        .output().map(|out| String::from_utf8_lossy(&out.stdout).lines().map(|line| line.trim().to_string()).filter(|line| !line.is_empty()).collect())
        .unwrap_or_default()
}

#[cfg(windows)]
fn own_card() -> Option<String> {
    let user = std::env::var("USERNAME").unwrap_or_default();
    user_ok(&user).then(|| card(&user, &std::env::var("COMPUTERNAME").unwrap_or_default()))
}

#[cfg(windows)]
fn serve(mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let Ok(peer) = stream.peer_addr() else { return };
    let IpAddr::V4(peer) = peer.ip() else { return };
    let (Some(status), Some(whois)) = (tailscale_json(&["status", "--json"]), tailscale_json(&["whois", "--json", &peer.to_string()])) else { return };
    if !same_owner(&status, &whois) { return; }
    if let Some(line) = own_card() { let _ = stream.write_all(line.as_bytes()); }
}

#[cfg(windows)]
fn serve_on_card(mut stream: TcpStream, kind: &'static crate::sshhost::CardKind, net: &CardNet) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let Ok(SocketAddr::V4(peer)) = stream.peer_addr() else { return };
    let mut net = net.clone();
    if net.list.is_some() {
        if let Some(list) = crate::sshhost::listed_now(kind, &net) { net.list = Some(list); }
    }
    if !card_asker_ok(&net, *peer.ip()) { return; }
    if let Some(line) = own_card() { let _ = stream.write_all(line.as_bytes()); }
}

#[cfg(windows)]
fn listen_on_card(listener: TcpListener, kind: &'static crate::sshhost::CardKind, net: CardNet) {
    if listener.set_nonblocking(true).is_err() { return; }
    let mut looked = std::time::Instant::now();
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                let net = net.clone();
                let _ = std::thread::Builder::new().name("card-network-ask".into()).spawn(move || serve_on_card(stream, kind, &net));
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if looked.elapsed() > Duration::from_secs(30) {
                    looked = std::time::Instant::now();
                    if std::net::UdpSocket::bind((net.address, 0)).is_err() { return; }
                }
                std::thread::sleep(Duration::from_millis(250));
            }
            Err(_) => return,
        }
    }
}

#[cfg(windows)]
fn serve_card_networks() {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    let mut up: Vec<(&'static str, Ipv4Addr, Arc<AtomicBool>)> = Vec::new();
    loop {
        up.retain(|(_, _, alive)| alive.load(Ordering::SeqCst));
        if crate::sshhost::CARDS.iter().any(|kind| kind.maybe_here()) {
            let on: Vec<_> = crate::sshhost::cards().into_iter().filter_map(|one| Some((one.kind, one.net?))).collect();
            let rules = if on.is_empty() { Vec::new() } else { rules_present() };
            for (kind, net) in on {
                if !rules.contains(&card_rule(kind.name)) || up.iter().any(|(id, address, _)| *id == kind.id && *address == net.address) { continue; }
                let Ok(listener) = TcpListener::bind((net.address, PORT)) else { continue };
                let alive = Arc::new(AtomicBool::new(true));
                up.push((kind.id, net.address, alive.clone()));
                let _ = std::thread::Builder::new().name("card-network-card".into()).spawn(move || {
                    listen_on_card(listener, kind, net);
                    alive.store(false, Ordering::SeqCst);
                });
            }
        }
        std::thread::sleep(Duration::from_secs(60));
    }
}

pub fn start() {
    #[cfg(windows)]
    {
        use std::sync::atomic::{AtomicBool, Ordering};
        static STARTED: AtomicBool = AtomicBool::new(false);
        if STARTED.swap(true, Ordering::SeqCst) { return; }
        let _ = std::thread::Builder::new().name("card-networks".into()).spawn(serve_card_networks);
        let _ = std::thread::Builder::new().name("tailnet-card".into()).spawn(|| loop {
            let listener = tailscale_json(&["status", "--json"]).as_ref().and_then(own_address)
                .filter(|_| rules_present().iter().any(|rule| rule == RULE))
                .and_then(|ip| TcpListener::bind((ip, PORT)).ok());
            if let Some(listener) = listener {
                for stream in listener.incoming() {
                    match stream {
                        Ok(stream) => { let _ = std::thread::Builder::new().name("tailnet-card-ask".into()).spawn(move || serve(stream)); }
                        Err(_) => break,
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(60));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_same_tailscale_user_is_answered() {
        let status = json!({ "Self": { "UserID": 7 } });
        assert!(same_owner(&status, &json!({ "UserProfile": { "ID": 7 } })));
        assert!(!same_owner(&status, &json!({ "UserProfile": { "ID": 8 } })), "another user on the tailnet");
        assert!(!same_owner(&status, &json!({})), "no answer from whois");
        assert!(!same_owner(&json!({ "Self": { "UserID": 0 } }), &json!({ "UserProfile": { "ID": 0 } })), "no user at all");
    }

    #[test]
    fn asking_reads_the_answer_or_nothing() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut first, _) = listener.accept().unwrap();
            first.write_all(card("alex", "EXAMPLE-PC").as_bytes()).unwrap();
            drop(first);
            let (silent, _) = listener.accept().unwrap();
            drop(silent);
        });
        assert_eq!(ask_at(at), Some(("alex".into(), "EXAMPLE-PC".into(), env!("CARGO_PKG_VERSION").into())));
        assert_eq!(ask_at(at), None);
    }

    #[test]
    fn on_a_card_network_only_one_of_its_own_devices_is_answered() {
        use crate::sshhost::{CardDevice, CardList};
        let ip = |last: u8| Ipv4Addr::new(192, 168, 50, last);
        let device = |last: u8, online: bool| CardDevice { name: format!("pc{last}"), address: ip(last), os: "windows".into(), online };
        let mut net = CardNet { alias: "StarVPN".into(), address: ip(3), prefix: 24, near: Vec::new(), list: None };
        assert!(card_asker_ok(&net, ip(2)) && card_asker_ok(&net, ip(200)));
        assert!(!card_asker_ok(&net, ip(3)), "this computer asking itself");
        assert!(!card_asker_ok(&net, Ipv4Addr::new(192, 168, 51, 2)) && !card_asker_ok(&net, Ipv4Addr::new(100, 64, 10, 30)));
        net.list = Some(CardList { me: "Example".into(), devices: vec![device(2, true), device(1, false)] });
        assert!(card_asker_ok(&net, ip(2)) && card_asker_ok(&net, ip(1)));
        assert!(!card_asker_ok(&net, ip(200)), "on the network's addresses, but not one of its devices");
        net.list = Some(CardList::default());
        assert!(!card_asker_ok(&net, ip(2)), "a list with nobody on it lets nobody ask");
        assert_eq!(card_rule("StarVPN"), "SpaleStudio Competition card StarVPN");
    }

    #[test]
    fn a_card_round_trips_and_only_a_usable_account_name_counts() {
        let line = card("alex", "EXAMPLE-PC");
        assert_eq!(read_card(&line).map(|c| c.0), Some("alex".into()));
        assert_eq!(read_card(&line).map(|c| c.1), Some("EXAMPLE-PC".into()));
        for bad in ["", "a b", "ana;rm", "\"x\"", "-x", "é"] {
            assert!(!user_ok(bad), "{bad}");
            assert!(read_card(&card(bad, "PC")).is_none(), "{bad}");
        }
        assert!(user_ok("alex") && user_ok("first.last") && user_ok("user_1"));
        assert!(read_card("not json").is_none());
        assert!(read_card(r#"{"v":2,"user":"x"}"#).is_none(), "another version");
    }
}
