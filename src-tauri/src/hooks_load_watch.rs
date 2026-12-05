use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

const NEEDLE: &str = "hooks module did not load";
const OURS: [(&str, u64); 1] = [("spale-root-inbox", 1)];
const SCAN_LIMIT: usize = 8 * 1024 * 1024;
const WINDOW: usize = 1024;
const CAUSE_CHARS: usize = 160;
const CLI_CLAUDE: u64 = 1;

pub(crate) const REASON_EVENT_NOT_LITERAL: u64 = 1;
pub(crate) const REASON_CALL_SHAPE: u64 = 2;
pub(crate) const REASON_SYNTAX: u64 = 3;
pub(crate) const REASON_NOT_FOUND: u64 = 4;
pub(crate) const REASON_TIMEOUT: u64 = 5;
pub(crate) const REASON_OTHER: u64 = 9;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Esc { Text, Esc, Csi, Osc, OscEsc }

pub struct Watch {
    window: String,
    esc: Esc,
    scanned: usize,
    pending: Option<u64>,
    done: bool,
}

impl Default for Watch { fn default() -> Self { Self::new() } }

impl Watch {
    pub fn new() -> Self { Self { window: String::new(), esc: Esc::Text, scanned: 0, pending: None, done: false } }

    pub fn observe(&mut self, text: &str) -> Option<(u64, u64)> {
        let found = self.scan(text);
        if let Some((plugin, reason)) = found { file_report(plugin, reason); }
        found
    }

    fn scan(&mut self, text: &str) -> Option<(u64, u64)> {
        if self.done { return None; }
        self.scanned = self.scanned.saturating_add(text.len());
        self.push_plain(text);
        let mut found = None;
        if let Some(plugin) = self.pending.take() {
            found = Some((plugin, classify(&self.window)));
            self.window.clear();
        } else if let Some(at) = self.window.find(NEEDLE) {
            let plugin = plugin_before(&self.window[..at]);
            let after = self.window[at + NEEDLE.len()..].to_string();
            match plugin {
                Some(plugin) if after.chars().count() >= CAUSE_CHARS => { found = Some((plugin, classify(&after))); self.window.clear(); }
                Some(plugin) => { self.pending = Some(plugin); self.window = after; }
                None => self.window = after,
            }
        }
        if found.is_some() || self.scanned >= SCAN_LIMIT { self.done = found.is_some() || self.pending.is_none(); }
        if self.window.len() > WINDOW {
            let mut cut = self.window.len() - WINDOW;
            while !self.window.is_char_boundary(cut) { cut += 1; }
            self.window.drain(..cut);
        }
        found
    }

    fn push_plain(&mut self, text: &str) {
        for c in text.chars() {
            self.esc = match (self.esc, c) {
                (Esc::Text, '\u{1b}') => Esc::Esc,
                (Esc::Text, c) => {
                    if c.is_whitespace() || c.is_control() {
                        if !self.window.ends_with(' ') { self.window.push(' '); }
                    } else { self.window.push(c); }
                    Esc::Text
                }
                (Esc::Esc, '[') => Esc::Csi,
                (Esc::Esc, ']') => Esc::Osc,
                (Esc::Esc, _) => Esc::Text,
                (Esc::Csi, c) if ('\u{40}'..='\u{7e}').contains(&c) => Esc::Text,
                (Esc::Csi, _) => Esc::Csi,
                (Esc::Osc, '\u{07}') => Esc::Text,
                (Esc::Osc, '\u{1b}') => Esc::OscEsc,
                (Esc::Osc, _) => Esc::Osc,
                (Esc::OscEsc, '\\') => Esc::Text,
                (Esc::OscEsc, _) => Esc::Osc,
            };
        }
    }
}

fn plugin_before(text: &str) -> Option<u64> {
    let name = text.trim_end().trim_end_matches(':').trim_end();
    let name = name.rsplit(|c: char| c.is_whitespace()).next().unwrap_or("");
    OURS.iter().find(|(ours, _)| name.ends_with(ours) && name[..name.len() - ours.len()].chars().all(|c| !c.is_alphanumeric() && c != '-' && c != '_')).map(|(_, code)| *code)
}

pub(crate) fn classify(after: &str) -> u64 {
    let s = after.to_ascii_lowercase();
    if s.contains("not a string literal") { REASON_EVENT_NOT_LITERAL }
    else if s.contains("is always spelled") || s.contains("is always on(") || s.contains("always next.to") { REASON_CALL_SHAPE }
    else if s.contains("syntaxerror") || s.contains("unexpected token") || s.contains("cannot use import") || s.contains("unexpected identifier") { REASON_SYNTAX }
    else if s.contains("cannot find module") || s.contains("enoent") || s.contains("no such file") || s.contains("not found") { REASON_NOT_FOUND }
    else if s.contains("timed out") || s.contains("timeout") { REASON_TIMEOUT }
    else { REASON_OTHER }
}

fn reported() -> &'static Mutex<HashSet<(u64, u64)>> {
    static SEEN: OnceLock<Mutex<HashSet<(u64, u64)>>> = OnceLock::new();
    SEEN.get_or_init(|| Mutex::new(HashSet::new()))
}

fn file_report(plugin: u64, reason: u64) {
    if !reported().lock().unwrap_or_else(|e| e.into_inner()).insert((plugin, reason)) { return; }
    crate::logline(&format!("[hooks] a SpaleStudio hooks module did not load (plugin {plugin}, cause {reason})"));
    crate::diagnostic_report::native_error(serde_json::json!({
        "component": "terminal", "operation": "load-hooks", "errorType": "Error", "errorCode": "hooks-not-loaded",
        "facts": { "hooksPlugin": plugin, "hooksReason": reason, "hooksCli": CLI_CLAUDE },
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINE: &str = "\u{1b}[2m●\u{1b}[22m spale-root-inbox: hooks module did not load: C:\\Users\\alex\\AppData\\Roaming\\spalestudio\\claude-mod\\spale-root-inbox\\hooks\\register.js:1: the event name passed to H() is not a string literal; $ is always spelled $.noun.event(...) at the call site, on is always on(\"<event>\", hook), and next.to always next.to(e, \"<tier>\")\r\n";

    #[test]
    fn the_refusal_line_is_found_with_its_cause_and_nothing_else_is_kept() {
        let mut w = Watch::new();
        assert_eq!(w.scan(LINE), Some((1, REASON_EVENT_NOT_LITERAL)));
        assert_eq!(w.scan(LINE), None);
    }

    #[test]
    fn a_line_wrapped_and_coloured_across_chunks_is_still_found() {
        let mut w = Watch::new();
        let wrapped = LINE.replace("hooks module ", "hooks\u{1b}[39m\r\n  module ").replace("did not load", "did not\u{1b}[0m load");
        let (a, b) = wrapped.split_at(wrapped.find("module").unwrap() + 3);
        assert_eq!(w.scan(a), None);
        assert_eq!(w.scan(b), Some((1, REASON_EVENT_NOT_LITERAL)));
    }

    #[test]
    fn a_cause_that_arrives_in_the_next_chunk_is_waited_for() {
        let mut w = Watch::new();
        assert_eq!(w.scan("spale-root-inbox: hooks module did not load: C:\\x\\register.js:1:"), None);
        assert_eq!(w.scan(" SyntaxError: Unexpected token 'export'\r\n"), Some((1, REASON_SYNTAX)));
    }

    #[test]
    fn another_plugins_refusal_and_ordinary_output_report_nothing() {
        let mut w = Watch::new();
        assert_eq!(w.scan(&LINE.replace("spale-root-inbox:", "my-own-plugin:")), None);
        assert_eq!(w.scan(&LINE.replace("spale-root-inbox:", "not-spale-root-inbox:")), None);
        assert_eq!(w.scan("hello world, the hooks module did not load test is just text\r\n"), None);
        assert_eq!(w.scan(LINE), Some((1, REASON_EVENT_NOT_LITERAL)));
    }

    #[test]
    fn watching_stops_after_the_scan_limit() {
        let mut w = Watch::new();
        let filler = "x".repeat(64 * 1024);
        for _ in 0..(SCAN_LIMIT / filler.len() + 1) { assert_eq!(w.scan(&filler), None); }
        assert_eq!(w.scan(LINE), None);
        assert!(w.window.len() <= WINDOW + 4);
    }

    #[test]
    fn causes_are_fixed_categories() {
        assert_eq!(classify(": x.js:1: the event name passed to H() is not a string literal"), REASON_EVENT_NOT_LITERAL);
        assert_eq!(classify(": $ is always spelled $.noun.event(...)"), REASON_CALL_SHAPE);
        assert_eq!(classify(": Cannot find module './register.js'"), REASON_NOT_FOUND);
        assert_eq!(classify(": loading timed out"), REASON_TIMEOUT);
        assert_eq!(classify(": something new"), REASON_OTHER);
    }
}
