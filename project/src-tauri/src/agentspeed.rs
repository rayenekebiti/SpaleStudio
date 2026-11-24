use crate::agentusage::{iso_ms, Place, Session};
use serde_json::{json, Value};
use std::path::Path;

const TAIL_BYTES: u64 = 8 * 1024 * 1024;
const WINDOW: usize = 30;
const MIN_TOKENS: u64 = 20;
const MIN_MS: i64 = 200;
const MAX_MS: i64 = 15 * 60 * 1000;
const OPENCODE_PARTS: i64 = 1500;

#[derive(Debug, Clone, PartialEq)]
pub struct Sample {
    pub model: String,
    pub tokens: u64,
    pub ms: i64,
    pub at: i64,
}

impl Sample {
    fn rate(&self) -> f64 { self.tokens as f64 * 1000.0 / self.ms as f64 }
    fn usable(&self, since: i64) -> bool {
        self.tokens >= MIN_TOKENS && self.ms >= MIN_MS && self.ms <= MAX_MS && self.at >= since
    }
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.total_cmp(b));
    let n = v.len();
    if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 }
}

fn recent(rates: &[f64]) -> Vec<f64> { rates[rates.len().saturating_sub(WINDOW)..].to_vec() }

pub fn summarize(samples: &[Sample], since: i64, exact: bool) -> Option<Value> {
    let usable: Vec<&Sample> = samples.iter().filter(|s| s.usable(since)).collect();
    let rates: Vec<f64> = usable.iter().map(|s| s.rate()).collect();
    let last = *rates.last()?;
    let mut names: Vec<(String, Vec<f64>)> = Vec::new();
    for s in &usable {
        match names.iter_mut().find(|(n, _)| *n == s.model) {
            Some((_, r)) => r.push(s.rate()),
            None => names.push((s.model.clone(), vec![s.rate()])),
        }
    }
    names.sort_by_key(|(_, r)| std::cmp::Reverse(r.len()));
    let models: Vec<Value> = names.into_iter().map(|(model, r)| json!({
        "model": model, "tokensPerSec": median(recent(&r)).round(), "samples": r.len(),
    })).collect();
    Some(json!({
        "tokensPerSec": median(recent(&rates)).round(), "last": last.round(),
        "samples": rates.len(), "exact": exact, "models": models,
    }))
}

fn read_tail(p: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(p).ok()?;
    let len = f.metadata().ok()?.len();
    let cut = len > TAIL_BYTES;
    if cut { f.seek(SeekFrom::Start(len - TAIL_BYTES)).ok()?; }
    let mut buf = Vec::with_capacity(len.min(TAIL_BYTES) as usize);
    f.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf).into_owned();
    Some(if cut { text.split_once('\n').map_or(String::new(), |(_, rest)| rest.to_string()) } else { text })
}

fn stamp(v: &Value) -> i64 {
    v.get("timestamp").and_then(Value::as_str).map(iso_ms).unwrap_or(0)
}

pub fn claude_samples(text: &str) -> Vec<Sample> {
    struct Call { id: String, sample: Sample, start: i64 }
    let mut calls: Vec<Call> = Vec::new();
    let mut asked = 0i64;
    for line in text.lines() {
        let user = line.contains("\"type\":\"user\"");
        if !user && !line.contains("\"usage\"") { continue; }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v.get("isSidechain").and_then(Value::as_bool) == Some(true) { continue; }
        let at = stamp(&v);
        if at <= 0 { continue; }
        match v.get("type").and_then(Value::as_str) {
            Some("user") => asked = at,
            Some("assistant") => {
                let Some(m) = v.get("message") else { continue };
                let (Some(id), Some(u)) = (m.get("id").and_then(Value::as_str), m.get("usage")) else { continue };
                let tokens = u.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
                if let Some(c) = calls.iter_mut().rev().find(|c| c.id == id) {
                    c.sample.at = at;
                    c.sample.ms = at - c.start;
                    c.sample.tokens = c.sample.tokens.max(tokens);
                    continue;
                }
                let model = m.get("model").and_then(Value::as_str).unwrap_or("").to_string();
                if model.starts_with('<') { continue; }
                let start = calls.last().map_or(asked, |c| c.sample.at.max(asked));
                if start <= 0 { continue; }
                calls.push(Call { id: id.to_string(), start, sample: Sample { model, tokens, ms: at - start, at } });
            }
            _ => {}
        }
    }
    calls.into_iter().map(|c| c.sample).collect()
}

pub fn codex_samples(text: &str) -> Vec<Sample> {
    let mut out = Vec::new();
    let mut model = String::new();
    let mut asked = 0i64;
    let mut call: Option<(i64, i64)> = None;
    for line in text.lines() {
        let item = line.contains("\"response_item\"");
        let count = line.contains("\"token_count\"");
        if !item && !count && !line.contains("\"turn_context\"") { continue; }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let at = stamp(&v);
        match v.get("type").and_then(Value::as_str) {
            Some("turn_context") => {
                if let Some(m) = v.pointer("/payload/model").and_then(Value::as_str) { model = m.to_string(); }
            }
            Some("response_item") => {
                let kind = v.pointer("/payload/type").and_then(Value::as_str).unwrap_or("");
                let role = v.pointer("/payload/role").and_then(Value::as_str).unwrap_or("");
                let fed = kind.ends_with("_output") || (kind == "message" && role == "user");
                let wrote = (kind == "message" && role == "assistant") || kind == "reasoning" || kind.ends_with("_call");
                if fed { asked = at; }
                else if wrote && asked > 0 {
                    call = Some((call.map_or(asked, |(start, _)| start), at));
                }
            }
            Some("event_msg") if v.pointer("/payload/type").and_then(Value::as_str) == Some("token_count") => {
                let tokens = v.pointer("/payload/info/last_token_usage/output_tokens").and_then(Value::as_u64);
                if let (Some(tokens), Some((start, end))) = (tokens, call) {
                    call = None;
                    out.push(Sample { model: model.clone(), tokens, ms: end - start, at: end });
                }
            }
            _ => {}
        }
    }
    out
}

pub fn opencode_samples(db: &Path, session: &str) -> (Vec<Sample>, bool) {
    let mut out = Vec::new();
    let mut exact = true;
    if !db.is_file() { return (out, exact); }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let Ok(conn) = rusqlite::Connection::open_with_flags(db, flags) else { return (out, exact) };
    let _ = conn.busy_timeout(std::time::Duration::from_millis(400));
    let _ = conn.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
    let Ok(mut stmt) = conn.prepare(
        "select json_extract(p.data,'$.type'), p.time_created, json_extract(p.data,'$.time.start'), \
         json_extract(p.data,'$.time.end'), json_extract(p.data,'$.state.time.start'), \
         json_extract(p.data,'$.tokens.output'), json_extract(p.data,'$.tokens.reasoning'), \
         json_extract(m.data,'$.modelID') \
         from part p join message m on m.id = p.message_id where p.session_id = ?1 order by p.id desc limit ?2",
    ) else { return (out, exact) };
    type Row = (Option<String>, i64, Option<i64>, Option<i64>, Option<i64>, Option<i64>, Option<i64>, Option<String>);
    let Ok(rows) = stmt.query_map(rusqlite::params![session, OPENCODE_PARTS], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))
    }) else { return (out, exact) };
    let mut rows: Vec<Row> = rows.flatten().collect();
    rows.reverse();
    let mut step_start: Option<i64> = None;
    let (mut first, mut last): (Option<i64>, Option<i64>) = (None, None);
    let mut streamed_thinking = false;
    for (kind, created, start, end, tool_start, output, reasoning, model) in rows {
        match kind.as_deref() {
            Some("step-start") => {
                step_start = Some(created);
                (first, last) = (None, None);
                streamed_thinking = false;
            }
            Some("text") | Some("reasoning") => {
                if kind.as_deref() == Some("reasoning") { streamed_thinking = true; }
                if let Some(s) = start { first = Some(first.map_or(s, |f| f.min(s))); }
                if let Some(e) = end.or(start) { last = Some(last.map_or(e, |l| l.max(e))); }
            }
            Some("tool") => {
                first = Some(first.map_or(created, |f| f.min(created)));
                if let Some(s) = tool_start { last = Some(last.map_or(s, |l| l.max(s))); }
            }
            Some("step-finish") => {
                let (hidden, tokens) = (reasoning.unwrap_or(0).max(0), output.unwrap_or(0).max(0));
                let open = if hidden > 0 && !streamed_thinking { exact = false; step_start } else { first };
                if let (Some(a), Some(b)) = (open, last) {
                    out.push(Sample { model: model.unwrap_or_default(), tokens: (tokens + hidden) as u64, ms: b - a, at: b });
                }
                (first, last, step_start) = (None, None, None);
            }
            _ => {}
        }
    }
    (out, exact)
}

pub fn read(s: &Session, opencode_db: &Path, since: i64) -> Option<Value> {
    match &s.place {
        Place::File(p) => {
            let text = read_tail(p)?;
            let rollout = p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("rollout-"));
            summarize(&if rollout { codex_samples(&text) } else { claude_samples(&text) }, since, false)
        }
        Place::OpencodeRow => {
            let (samples, exact) = opencode_samples(opencode_db, &s.id);
            summarize(&samples, since, exact)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ts(sec: u32) -> String { format!("2026-11-04T10:00:{sec:02}.000Z") }
    fn at(sec: u32) -> i64 { iso_ms(&ts(sec)) }

    #[test]
    fn a_claude_call_runs_from_the_ask_to_its_last_line_and_keeps_the_full_count() {
        let log = [
            format!(r#"{{"type":"user","timestamp":"{}","message":{{}}}}"#, ts(0)),
            format!(r#"{{"type":"assistant","timestamp":"{}","message":{{"id":"m1","model":"claude-opus-5-5","usage":{{"output_tokens":4}}}}}}"#, ts(3)),
            format!(r#"{{"type":"assistant","timestamp":"{}","message":{{"id":"m1","model":"claude-opus-5-5","usage":{{"output_tokens":500}}}}}}"#, ts(10)),
        ].join("\n");
        assert_eq!(claude_samples(&log), vec![Sample { model: "claude-opus-5-5".into(), tokens: 500, ms: 10_000, at: at(10) }]);
    }

    #[test]
    fn claude_side_conversations_and_synthetic_messages_are_not_calls() {
        let log = [
            format!(r#"{{"type":"user","timestamp":"{}","message":{{}}}}"#, ts(0)),
            format!(r#"{{"type":"user","isSidechain":true,"timestamp":"{}","message":{{}}}}"#, ts(5)),
            format!(r#"{{"type":"assistant","isSidechain":true,"timestamp":"{}","message":{{"id":"s","model":"x","usage":{{"output_tokens":90}}}}}}"#, ts(6)),
            format!(r#"{{"type":"assistant","timestamp":"{}","message":{{"id":"y","model":"<synthetic>","usage":{{"output_tokens":90}}}}}}"#, ts(7)),
            format!(r#"{{"type":"assistant","timestamp":"{}","message":{{"id":"m","model":"claude-opus-5-5","usage":{{"output_tokens":90}}}}}}"#, ts(9)),
        ].join("\n");
        let got = claude_samples(&log);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].model.as_str(), got[0].ms), ("claude-opus-5-5", 9_000));
    }

    #[test]
    fn a_codex_call_ends_at_its_last_model_item_not_after_the_tool() {
        let item = |sec: u32, body: &str| format!(r#"{{"timestamp":"{}","type":"response_item","payload":{body}}}"#, ts(sec));
        let log = [
            format!(r#"{{"timestamp":"{}","type":"turn_context","payload":{{"model":"gpt-5.5"}}}}"#, ts(0)),
            item(1, r#"{"type":"message","role":"user"}"#),
            item(5, r#"{"type":"reasoning"}"#),
            item(7, r#"{"type":"custom_tool_call"}"#),
            item(37, r#"{"type":"custom_tool_call_output"}"#),
            format!(r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":{{"last_token_usage":{{"output_tokens":300}}}}}}}}"#, ts(38)),
            item(45, r#"{"type":"message","role":"assistant"}"#),
            format!(r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":{{"last_token_usage":{{"output_tokens":80}}}}}}}}"#, ts(46)),
        ].join("\n");
        assert_eq!(codex_samples(&log), vec![
            Sample { model: "gpt-5.5".into(), tokens: 300, ms: 6_000, at: at(7) },
            Sample { model: "gpt-5.5".into(), tokens: 80, ms: 8_000, at: at(45) },
        ]);
    }

    #[test]
    fn a_rate_limit_count_with_no_usage_does_not_end_a_codex_call() {
        let log = [
            format!(r#"{{"timestamp":"{}","type":"response_item","payload":{{"type":"message","role":"user"}}}}"#, ts(1)),
            format!(r#"{{"timestamp":"{}","type":"response_item","payload":{{"type":"reasoning"}}}}"#, ts(2)),
            format!(r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":null}}}}"#, ts(3)),
            format!(r#"{{"timestamp":"{}","type":"response_item","payload":{{"type":"message","role":"assistant"}}}}"#, ts(6)),
            format!(r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":{{"last_token_usage":{{"output_tokens":100}}}}}}}}"#, ts(7)),
        ].join("\n");
        assert_eq!(codex_samples(&log), vec![Sample { model: String::new(), tokens: 100, ms: 5_000, at: at(6) }]);
    }

    struct Db { dir: std::path::PathBuf, conn: rusqlite::Connection, seq: i64 }
    impl Db {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("spale-speed-{}", crate::core::new_uuid()));
            std::fs::create_dir_all(&dir).unwrap();
            let conn = rusqlite::Connection::open(dir.join("opencode.db")).unwrap();
            conn.execute_batch("create table message(id text primary key, session_id text, time_created integer, time_updated integer, data text);
                create table part(id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
                insert into message values('msg_1','ses_1',0,0,'{\"role\":\"assistant\",\"modelID\":\"kimi-k3\"}');").unwrap();
            Db { dir, conn, seq: 0 }
        }
        fn part(&mut self, created: i64, data: &str) {
            self.seq += 1;
            self.conn.execute("insert into part values(?1,'msg_1','ses_1',?2,?2,?3)", rusqlite::params![format!("prt_{:04}", self.seq), created, data]).unwrap();
        }
        fn read(&self) -> (Vec<Sample>, bool) { opencode_samples(&self.dir.join("opencode.db"), "ses_1") }
    }
    impl Drop for Db { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); } }

    #[test]
    fn an_opencode_step_times_generation_alone() {
        let mut db = Db::new();
        db.part(1_000, r#"{"type":"step-start"}"#);
        db.part(5_000, r#"{"type":"reasoning","time":{"start":5000,"end":7000}}"#);
        db.part(7_000, r#"{"type":"text","time":{"start":7000,"end":9000}}"#);
        db.part(9_000, r#"{"type":"tool","state":{"status":"completed","time":{"start":10000,"end":70000}}}"#);
        db.part(70_000, r#"{"type":"step-finish","tokens":{"output":400,"reasoning":100}}"#);
        let (samples, exact) = db.read();
        assert!(exact);
        assert_eq!(samples, vec![Sample { model: "kimi-k3".into(), tokens: 500, ms: 5_000, at: 10_000 }]);
    }

    #[test]
    fn opencode_thinking_that_was_never_streamed_is_timed_from_the_step() {
        let mut db = Db::new();
        db.part(1_000, r#"{"type":"step-start"}"#);
        db.part(9_000, r#"{"type":"text","time":{"start":9000,"end":11000}}"#);
        db.part(11_000, r#"{"type":"step-finish","tokens":{"output":100,"reasoning":300}}"#);
        let (samples, exact) = db.read();
        assert!(!exact);
        assert_eq!((samples[0].tokens, samples[0].ms), (400, 10_000));
    }

    #[test]
    fn calls_too_short_to_time_are_dropped_and_the_median_ignores_a_stall() {
        let s = |tokens, ms, at| Sample { model: "m".into(), tokens, ms, at };
        let got = summarize(&[s(100, 1000, 1), s(1000, 5, 2), s(5, 1000, 3), s(120, 1000, 4), s(10_000, 200_000, 5), s(90, 1000, 6)], 0, true).unwrap();
        assert_eq!(got["tokensPerSec"], 95.0);
        assert_eq!(got["last"], 90.0);
        assert_eq!(got["samples"], 4);
        assert_eq!(got["models"][0]["model"], "m");
        assert!(summarize(&[s(1000, 5, 2)], 0, true).is_none());
    }

    #[test]
    fn a_swarm_counts_only_calls_since_it_was_made_and_models_stay_apart() {
        let s = |m: &str, tokens, at| Sample { model: m.into(), tokens, ms: 1000, at };
        let got = summarize(&[s("old", 50, 1), s("opus", 90, 10), s("opus", 70, 11), s("sonnet", 200, 12)], 5, false).unwrap();
        assert_eq!(got["samples"], 3);
        assert_eq!(got["models"][0]["model"], "opus");
        assert_eq!(got["models"][0]["tokensPerSec"], 80.0);
        assert_eq!(got["models"][1]["tokensPerSec"], 200.0);
    }
}
