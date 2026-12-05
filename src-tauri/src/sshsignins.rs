use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;

const NEWEST: usize = 5000;
const SAME_CONNECTION_SECONDS: i64 = 600;
const MOST_ADDRESSES: usize = 60;

#[derive(Debug, PartialEq)]
enum Heard {
    SignIn { address: IpAddr, port: u16, user: String, accepted: bool, ends: bool },
    Unlisted(IpAddr),
}

fn heard(line: &str) -> Option<Heard> {
    let words: Vec<&str> = line.split_whitespace().collect();
    let words = if words.first() == Some(&"error:") { &words[1..] } else { &words[..] };
    if words.first() == Some(&"User") && line.contains(" not allowed because ") {
        let from = words.iter().position(|word| *word == "from")?;
        return words.get(from + 1)?.parse().ok().map(Heard::Unlisted);
    }
    let accepted = words.first() == Some(&"Accepted");
    let named = accepted
        || words.first() == Some(&"Failed")
        || words.starts_with(&["Invalid", "user"])
        || words.starts_with(&["maximum", "authentication", "attempts"])
        || words.windows(2).any(|pair| (pair[0] == "authenticating" || pair[0] == "invalid") && pair[1] == "user");
    if !named { return None; }
    let port_at = words.iter().rposition(|word| *word == "port").filter(|at| *at >= 2)?;
    let port: u16 = words.get(port_at + 1)?.trim_end_matches(':').parse().ok()?;
    let address: IpAddr = words[port_at - 1].parse().ok()?;
    let before = words[port_at - 2];
    let user = if before == "from" { port_at.checked_sub(3).map_or("", |at| words[at]) } else { before };
    let user = if ["user", "for", "from", "by"].contains(&user) { "" } else { user };
    let ends = accepted || ["Connection", "Disconnected", "Disconnecting"].contains(&words[0]);
    Some(Heard::SignIn { address, port, user: user.chars().filter(|c| !c.is_control()).take(64).collect(), accepted, ends })
}

fn seconds(when: &str) -> Option<i64> {
    let number = |from: usize, to: usize| when.get(from..to)?.parse::<i64>().ok();
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) { return None; }
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let of_era = year.rem_euclid(400);
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468;
    Some(days * 86_400 + hour * 3600 + minute * 60 + second)
}

fn unescaped(text: &str) -> String {
    text.replace("&lt;", "<").replace("&gt;", ">").replace("&apos;", "'").replace("&quot;", "\"").replace("&amp;", "&")
}

fn events(xml: &str) -> Vec<(String, String)> {
    xml.split("<Event ").filter_map(|event| {
        let when = event.split_once("SystemTime=")?.1;
        let quote = when.chars().next().filter(|c| *c == '\'' || *c == '"')?;
        let when = when[1..].split(quote).next()?;
        let line = event.split_once("Name='payload'>").or_else(|| event.split_once("Name=\"payload\">"))?.1.split("</Data>").next()?;
        Some((when.to_string(), unescaped(line)))
    }).collect()
}

struct Attempt { address: IpAddr, at: i64, when: String, user: String, accepted: bool, unlisted: bool }

fn moment(when: &str) -> String {
    format!("{}Z", when.get(..19).unwrap_or(when))
}

fn counted(lines: &[(String, String)]) -> Vec<Value> {
    let mut attempts: Vec<Attempt> = Vec::new();
    let mut open: HashMap<(IpAddr, u16), usize> = HashMap::new();
    let mut unlisted: HashSet<IpAddr> = HashSet::new();
    for (when, line) in lines {
        let Some(at) = seconds(when) else { continue };
        match heard(line) {
            Some(Heard::Unlisted(address)) => { unlisted.insert(address); }
            Some(Heard::SignIn { address, port, user, accepted, ends }) => {
                let said_unlisted = unlisted.remove(&address);
                let same = open.get(&(address, port)).copied().filter(|&index| at - attempts[index].at <= SAME_CONNECTION_SECONDS);
                let index = same.unwrap_or_else(|| {
                    open.insert((address, port), attempts.len());
                    attempts.push(Attempt { address, at, when: String::new(), user: String::new(), accepted: false, unlisted: false });
                    attempts.len() - 1
                });
                let attempt = &mut attempts[index];
                attempt.at = at;
                attempt.when = moment(when);
                attempt.accepted |= accepted;
                attempt.unlisted |= said_unlisted;
                if !user.is_empty() { attempt.user = user; }
                if ends { open.remove(&(address, port)); }
            }
            None => {}
        }
    }
    let mut order: Vec<IpAddr> = Vec::new();
    let mut rows: HashMap<IpAddr, Value> = HashMap::new();
    for attempt in attempts.iter().rev() {
        let row = rows.entry(attempt.address).or_insert_with(|| {
            order.push(attempt.address);
            json!({ "address": attempt.address.to_string(), "user": attempt.user, "accepted": 0, "refused": 0 })
        });
        let (count, last) = if attempt.accepted { ("accepted", "lastAccepted") } else { ("refused", "lastRefused") };
        row[count] = json!(row[count].as_u64().unwrap_or(0) + 1);
        if row[last].is_null() {
            row[last] = json!(attempt.when);
            if !attempt.accepted && attempt.unlisted { row["unlisted"] = json!(true); }
        }
    }
    order.iter().take(MOST_ADDRESSES).filter_map(|address| rows.remove(address)).collect()
}

fn from_log(xml: &str) -> Value {
    let mut lines = events(xml);
    lines.reverse();
    let mut said = json!({ "readable": true, "from": counted(&lines) });
    if let Some((when, _)) = lines.first() { said["since"] = json!(moment(when)); }
    said
}

pub fn read() -> Value {
    let newest = format!("/c:{NEWEST}");
    let out = crate::sshhost::hidden("wevtutil.exe").args(["qe", "OpenSSH/Operational", "/rd:true", &newest, "/f:xml"]).output();
    match out {
        Ok(out) if out.status.success() => from_log(&String::from_utf8_lossy(&out.stdout)),
        _ => json!({ "readable": false }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(address: &str, port: u16, user: &str, accepted: bool, ends: bool) -> Option<Heard> {
        Some(Heard::SignIn { address: address.parse().unwrap(), port, user: user.into(), accepted, ends })
    }
    fn sign_in(address: &str, port: u16, user: &str, accepted: bool) -> Option<Heard> { said(address, port, user, accepted, true) }
    fn more(address: &str, port: u16, user: &str) -> Option<Heard> { said(address, port, user, false, false) }

    #[test]
    fn a_line_about_a_sign_in_says_who_from_where_and_how_it_went() {
        assert_eq!(heard("Accepted publickey for alex from 100.64.10.16 port 64470 ssh2: ED25519 SHA256:abc"), sign_in("100.64.10.16", 64470, "alex", true));
        assert_eq!(heard("Accepted password for me from fd7a:115c:a1e0::10:16 port 50001 ssh2"), sign_in("fd7a:115c:a1e0::10:16", 50001, "me", true));
        assert_eq!(heard("Failed password for alex from 192.0.2.9 port 51000 ssh2"), more("192.0.2.9", 51000, "alex"));
        assert_eq!(heard("Failed password for invalid user admin from 203.0.113.7 port 4000 ssh2"), more("203.0.113.7", 4000, "admin"));
        assert_eq!(heard("Invalid user admin from 203.0.113.7 port 4000"), more("203.0.113.7", 4000, "admin"));
        assert_eq!(heard("Connection reset by authenticating user alex 100.64.10.30 port 52151 [preauth]"), sign_in("100.64.10.30", 52151, "alex", false));
        assert_eq!(heard("Connection closed by invalid user alex 100.64.10.34 port 53422 [preauth]"), sign_in("100.64.10.34", 53422, "alex", false));
        assert_eq!(heard("Disconnected from authenticating user root 203.0.113.7 port 4001 [preauth]"), sign_in("203.0.113.7", 4001, "root", false));
        assert_eq!(heard("error: maximum authentication attempts exceeded for alex from 203.0.113.7 port 4002 ssh2 [preauth]"), more("203.0.113.7", 4002, "alex"));
        assert_eq!(heard("Disconnecting authenticating user alex 203.0.113.7 port 4003: Too many authentication failures [preauth]"), sign_in("203.0.113.7", 4003, "alex", false));
        assert_eq!(heard("Invalid user  from 203.0.113.7 port 4000"), more("203.0.113.7", 4000, ""));
        assert_eq!(heard("Connection closed by invalid user  203.0.113.7 port 4000 [preauth]"), sign_in("203.0.113.7", 4000, "", false));
        assert_eq!(heard("User alex from 100.64.10.34 not allowed because not listed in AllowUsers"), Some(Heard::Unlisted("100.64.10.34".parse().unwrap())));
    }

    #[test]
    fn a_connection_that_named_no_user_is_nobody_signing_in() {
        for line in [
            "Connection closed by 127.0.0.1 port 57035 [preauth]",
            "banner exchange: Connection from 127.0.0.1 port 57037: Connection aborted",
            "Postponed publickey for alex from 100.64.10.16 port 64470 ssh2 [preauth]",
            "Received disconnect from 100.64.10.16 port 64470:11: disconnected by user",
            "Disconnected from 100.64.10.16 port 64470",
            "Disconnected from user alex 100.64.10.16 port 64470",
            "Connection reset by 100.64.10.30 port 52100",
            "Server listening on 0.0.0.0 port 22.",
            "Server listening on :: port 22.",
            "Accepted publickey for alex from somewhere port 22 ssh2",
            "",
        ] {
            assert_eq!(heard(line), None, "{line}");
        }
    }

    #[test]
    fn a_moment_is_counted_in_seconds() {
        assert_eq!(seconds("1970-01-01T00:00:00.0000000Z"), Some(0));
        assert_eq!(seconds("2000-03-01T00:00:00Z"), Some(951_868_800));
        assert_eq!(seconds("2026-11-22T08:48:57.2246999Z"), Some(1_795_337_337));
        assert_eq!(seconds("2026-11-22T08:58:57Z").unwrap() - seconds("2026-11-22T08:48:57Z").unwrap(), 600);
        assert_eq!(seconds("yesterday"), None);
        assert_eq!(seconds("2026-13-01T00:00:00Z"), None);
    }

    fn event(when: &str, line: &str) -> String {
        format!("<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><Provider Name='OpenSSH'/><EventID>4</EventID>\
<TimeCreated SystemTime='{when}'/><Channel>OpenSSH/Operational</Channel></System>\
<EventData><Data Name='process'>sshd</Data><Data Name='payload'>{line}</Data></EventData></Event>")
    }

    #[test]
    fn sign_ins_are_counted_by_connection_and_told_by_address() {
        let log = [
            event("2026-11-22T08:48:57.2246999Z", "Connection reset by authenticating user alex 100.64.10.30 port 52151 [preauth]"),
            event("2026-11-21T15:03:02.0000000Z", "Connection closed by 127.0.0.1 port 57035 [preauth]"),
            event("2026-11-18T14:12:38.0000000Z", "Accepted publickey for alex from 100.64.10.16 port 64470 ssh2: ED25519 SHA256:abc"),
            event("2026-11-18T14:12:37.0000000Z", "Failed publickey for alex from 100.64.10.16 port 64470 ssh2: RSA SHA256:def"),
            event("2026-11-18T14:11:00.0000000Z", "Accepted publickey for alex from 100.64.10.16 port 61666 ssh2: ED25519 SHA256:abc"),
            event("2026-11-15T10:05:01.0000000Z", "Connection reset by invalid user alex 100.64.10.34 port 53422 [preauth]"),
            event("2026-11-15T10:05:00.0000000Z", "User alex from 100.64.10.34 not allowed because not listed in AllowUsers"),
            event("2026-11-15T09:00:00.0000000Z", "Failed password for invalid user o&apos;hara from 203.0.113.7 port 4000 ssh2"),
            event("2026-11-15T08:59:58.0000000Z", "Invalid user o&apos;hara from 203.0.113.7 port 4000"),
            event("2026-11-15T08:00:00.0000000Z", "Server listening on :: port 22."),
        ].concat();
        assert_eq!(from_log(&log), json!({
            "readable": true,
            "since": "2026-11-15T08:00:00Z",
            "from": [
                { "address": "100.64.10.30", "user": "alex", "accepted": 0, "refused": 1, "lastRefused": "2026-11-22T08:48:57Z" },
                { "address": "100.64.10.16", "user": "alex", "accepted": 2, "refused": 0, "lastAccepted": "2026-11-18T14:12:38Z" },
                { "address": "100.64.10.34", "user": "alex", "accepted": 0, "refused": 1, "lastRefused": "2026-11-15T10:05:01Z", "unlisted": true },
                { "address": "203.0.113.7", "user": "o'hara", "accepted": 0, "refused": 1, "lastRefused": "2026-11-15T09:00:00Z" },
            ],
        }));
    }

    #[test]
    fn the_same_port_again_is_another_connection_and_an_empty_log_is_readable() {
        let log = [
            event("2026-11-20T10:00:09.0000000Z", "Accepted publickey for me from 192.0.2.9 port 50001 ssh2: ED25519 SHA256:abc"),
            event("2026-11-20T10:00:03.0000000Z", "Accepted publickey for me from 192.0.2.9 port 50001 ssh2: ED25519 SHA256:abc"),
            event("2026-11-20T10:00:01.0000000Z", "Connection closed by authenticating user me 192.0.2.9 port 50000 [preauth]"),
            event("2026-11-20T10:00:00.0000000Z", "Connection closed by authenticating user me 192.0.2.9 port 50000 [preauth]"),
            event("2026-11-19T10:00:00.0000000Z", "Failed password for me from 192.0.2.9 port 50000 ssh2"),
        ].concat();
        assert_eq!(from_log(&log)["from"], json!([
            { "address": "192.0.2.9", "user": "me", "accepted": 2, "refused": 3, "lastAccepted": "2026-11-20T10:00:09Z", "lastRefused": "2026-11-20T10:00:01Z" },
        ]));
        assert_eq!(from_log(""), json!({ "readable": true, "from": [] }));
    }

    #[test]
    #[ignore]
    fn live_sign_ins() {
        println!("LIVE {}", read());
    }
}
