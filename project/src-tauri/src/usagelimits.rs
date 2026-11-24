//! The reading of both answers follows T3 Code (claudeUsageLimits.ts and
//! codexUsageLimits.ts), Copyright (c) 2026 T3 Tools Inc., MIT licence.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

const SESSION_MINS: u64 = 5 * 60;
const WEEK_MINS: u64 = 7 * 24 * 60;
const MONTH_MINS: u64 = 30 * 24 * 60;
const FRESH: Duration = Duration::from_secs(60);
const FRESH_ASKED: Duration = Duration::from_secs(15);
const DEADLINE: Duration = Duration::from_secs(15);

fn clamp(percent: f64) -> f64 { percent.clamp(0.0, 100.0) }

fn window(id: &str, kind: &str, label: &str, used: f64, minutes: Option<u64>, resets_at: Option<i64>) -> Value {
    let mut out = json!({ "id": id, "kind": kind, "label": label, "usedPercent": clamp(used) });
    if let Some(minutes) = minutes { out["windowMinutes"] = json!(minutes); }
    if let Some(at) = resets_at.filter(|at| *at > 0) { out["resetsAt"] = json!(at); }
    out
}

fn plan_name(raw: Option<&str>) -> Value {
    let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else { return Value::Null };
    let mut letters = raw.chars();
    match letters.next() {
        Some(first) => json!(first.to_uppercase().chain(letters).collect::<String>()),
        None => Value::Null,
    }
}

fn claude_reset(entry: &Value) -> Option<i64> {
    entry["resets_at"].as_str().map(crate::agentusage::iso_ms)
}

fn percent_of(used: Option<f64>, limit: Option<f64>) -> Option<f64> {
    let (used, limit) = (used?, limit?);
    (used.is_finite() && limit.is_finite() && used >= 0.0 && limit > 0.0).then(|| clamp(used / limit * 100.0))
}

fn claude_spend(limits: &Value) -> Option<f64> {
    let spend = &limits["spend"];
    if spend["enabled"] == true
        && spend["used"]["currency"].as_str().is_some_and(|c| !c.trim().is_empty())
        && spend["used"]["currency"] == spend["limit"]["currency"]
        && spend["used"]["exponent"] == spend["limit"]["exponent"]
    {
        if let Some(percent) = percent_of(spend["used"]["amount_minor"].as_f64(), spend["limit"]["amount_minor"].as_f64()) {
            return Some(percent);
        }
    }
    let extra = &limits["extra_usage"];
    if extra["is_enabled"] != true { return None; }
    percent_of(extra["used_credits"].as_f64(), extra["monthly_limit"].as_f64())
        .or_else(|| extra["utilization"].as_f64().filter(|p| p.is_finite() && *p >= 0.0).map(clamp))
}

pub fn claude_limits(answer: &Value) -> Value {
    let limits = &answer["rate_limits"];
    if answer["rate_limits_available"] != true || !limits.is_object() {
        let plan = plan_name(answer["subscription_type"].as_str());
        return json!({ "status": if plan.is_null() { "signedOut" } else { "none" }, "plan": plan, "windows": [] });
    }
    let mut windows = Vec::new();
    for (id, kind, label, minutes) in [("five_hour", "session", "Session", SESSION_MINS), ("seven_day", "weekly", "Weekly", WEEK_MINS)] {
        if let Some(used) = limits[id]["utilization"].as_f64() {
            windows.push(window(id, kind, label, used, Some(minutes), claude_reset(&limits[id])));
        }
    }
    for entry in limits["model_scoped"].as_array().into_iter().flatten() {
        let (Some(name), Some(used)) = (entry["display_name"].as_str(), entry["utilization"].as_f64()) else { continue };
        let id = format!("seven_day_{}", name.to_lowercase().replace(|c: char| !c.is_ascii_alphanumeric(), "_"));
        windows.push(window(&id, "weekly", &format!("Weekly · {name}"), used, Some(WEEK_MINS), claude_reset(entry)));
    }
    if let Some(used) = claude_spend(limits) {
        windows.push(window("monthly_spend", "monthly", "Monthly spend", used, None, None));
    }
    json!({ "status": "ok", "plan": plan_name(answer["subscription_type"].as_str()), "windows": windows })
}

fn codex_kind(minutes: u64) -> (&'static str, &'static str) {
    if minutes >= MONTH_MINS { ("monthly", "Monthly") } else if minutes >= WEEK_MINS { ("weekly", "Weekly") } else { ("session", "Session") }
}

fn codex_seconds(value: &Value) -> Option<i64> { value.as_i64().filter(|s| *s > 0).map(|s| s * 1000) }

pub fn codex_limits(answer: &Value) -> Value {
    let by_id = &answer["rateLimitsByLimitId"]["codex"];
    let snapshot = if by_id.is_object() { by_id } else { &answer["rateLimits"] };
    let plan = snapshot["planType"].as_str();
    let mut windows = Vec::new();
    if snapshot["limitId"].as_str().is_none_or(|id| id == "codex") {
        let first = if matches!(plan, Some("free" | "go")) { MONTH_MINS } else { SESSION_MINS };
        for (id, fallback) in [("primary", first), ("secondary", WEEK_MINS)] {
            let entry = &snapshot[id];
            let Some(used) = entry["usedPercent"].as_f64().filter(|p| p.is_finite()) else { continue };
            let minutes = entry["windowDurationMins"].as_u64().unwrap_or(fallback);
            let (kind, label) = codex_kind(minutes);
            windows.push(window(id, kind, label, used, Some(minutes), codex_seconds(&entry["resetsAt"])));
        }
        let individual = &snapshot["individualLimit"];
        if let Some(left) = individual["remainingPercent"].as_f64().filter(|p| p.is_finite()) {
            windows.push(window("individual", "monthly", "Monthly credit limit", 100.0 - left, None, codex_seconds(&individual["resetsAt"])));
        }
    }
    json!({ "status": if windows.is_empty() { "none" } else { "ok" }, "plan": plan_name(plan), "windows": windows })
}

fn dialog(cli: &str, exe: &Path, args: &[String], env: &[(String, String)], lines: &[String], mut done: impl FnMut(&Value) -> bool) -> Result<(), String> {
    let _installation = crate::automation_cli_install::probe_guard(cli)?;
    crate::resource::check_light_spawn()?;
    let cwd = std::env::temp_dir();
    crate::launch_config::require_launch(cli, &cwd, env, args)?;
    let mut command = Command::new(exe);
    command.args(args).current_dir(&cwd).env_clear();
    for (key, value) in crate::term::fresh_env() { command.env(key, value); }
    for (key, value) in env { command.env(key, value); }
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(crate::chat_process::CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| format!("Could not start {cli}: {e}"))?;
    let tree = match crate::lifetime::ProcessTree::assign(child.id()) {
        Ok(tree) => tree,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    let mut stdin = child.stdin.take();
    let wrote = stdin.as_mut().map(|pipe| lines.iter().try_for_each(|line| writeln!(pipe, "{line}")));
    let stdout = child.stdout.take();
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let Some(stdout) = stdout else { return };
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if send.send(line).is_err() { break; }
        }
    });
    let deadline = Instant::now() + DEADLINE;
    let outcome = if matches!(wrote, Some(Ok(()))) {
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match receive.recv_timeout(left) {
                Ok(line) => {
                    let Ok(value) = serde_json::from_str::<Value>(&line) else { continue };
                    if done(&value) { break Ok(()); }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => break Err(format!("{cli} took too long to answer.")),
                Err(mpsc::RecvTimeoutError::Disconnected) => break Err(format!("{cli} stopped before it answered.")),
            }
        }
    } else {
        Err(format!("{cli} could not be asked."))
    };
    drop(stdin);
    tree.terminate();
    let _ = child.kill();
    let _ = child.wait();
    outcome
}

fn claude_args() -> Vec<String> {
    ["--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--settings", r#"{"disableAllHooks":true}"#]
        .map(String::from).to_vec()
}

fn probe_claude(env: &[(String, String)]) -> Result<Value, String> {
    let exe = crate::cli_update::locate_for_inspection("claude").ok_or("Claude Code is not installed.")?;
    let lines = [
        json!({ "type": "control_request", "request_id": "init", "request": { "subtype": "initialize" } }).to_string(),
        json!({ "type": "control_request", "request_id": "usage", "request": { "subtype": "get_usage", "skip_behaviors": true } }).to_string(),
    ];
    let mut answer = None;
    dialog("claude", &exe, &claude_args(), env, &lines, |value| {
        if value["type"] != "control_response" || value["response"]["request_id"] != "usage" { return false; }
        answer = Some(value["response"].clone());
        true
    })?;
    let response = answer.ok_or("Claude Code did not answer the usage request.")?;
    if response["subtype"] != "success" { return Err("Claude Code could not read usage.".into()); }
    Ok(claude_limits(&response["response"]))
}

fn probe_codex(env: &[(String, String)]) -> Result<Value, String> {
    let found = crate::cli_update::locate_for_inspection("codex").ok_or("Codex is not installed.")?;
    let exe = crate::chat_providers::codex::real_exe(&found);
    let lines = [
        json!({ "id": 1, "method": "initialize", "params": { "clientInfo": { "name": "spale_usage", "title": "SpaleStudio", "version": env!("CARGO_PKG_VERSION") } } }).to_string(),
        json!({ "method": "initialized" }).to_string(),
        json!({ "id": 2, "method": "account/read", "params": { "refreshToken": false } }).to_string(),
        json!({ "id": 3, "method": "account/rateLimits/read" }).to_string(),
    ];
    let (mut account, mut limits) = (None, None);
    dialog("codex", &exe, &["app-server".to_string()], env, &lines, |value| {
        match value["id"].as_i64() {
            Some(2) => account = Some(value["result"]["account"].clone()),
            Some(3) => limits = Some(value.clone()),
            _ => {}
        }
        account.is_some() && limits.is_some()
    })?;
    let account = account.unwrap_or(Value::Null);
    if account.is_null() { return Ok(json!({ "status": "signedOut", "plan": null, "windows": [] })); }
    if account["type"] == "apiKey" { return Ok(json!({ "status": "apiKey", "plan": null, "windows": [] })); }
    let limits = limits.unwrap_or(Value::Null);
    if !limits["error"].is_null() { return Err("Codex could not read usage.".into()); }
    Ok(codex_limits(&limits["result"]))
}

fn probe(cli: &str, account: &str) -> Value {
    let env = match crate::accounts::env_of(cli, account) {
        Ok(env) => env,
        Err(message) => return json!({ "status": "failed", "message": message, "windows": [] }),
    };
    if env.iter().any(|(key, _)| key == "ANTHROPIC_API_KEY") {
        return json!({ "status": "apiKey", "plan": null, "windows": [] });
    }
    let read = if cli == "claude" { probe_claude(&env) } else { probe_codex(&env) };
    read.unwrap_or_else(|message| json!({ "status": "failed", "message": message, "windows": [] }))
}

type Cache = HashMap<String, (Instant, Value)>;
static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
static GATES: Mutex<Option<HashMap<String, Arc<Mutex<()>>>>> = Mutex::new(None);

fn remembered(key: &str, within: Duration) -> Option<Value> {
    let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let (at, value) = cache.as_ref()?.get(key)?;
    (at.elapsed() < within).then(|| value.clone())
}

pub fn read(cli: &str, account: &str, asked: bool) -> Value {
    if cli != "claude" && cli != "codex" { return json!({ "status": "none", "windows": [] }); }
    let key = format!("{cli}:{account}");
    let within = if asked { FRESH_ASKED } else { FRESH };
    if let Some(value) = remembered(&key, within) { return value; }
    let gate = {
        let mut gates = GATES.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(gates.get_or_insert_with(HashMap::new).entry(key.clone()).or_default())
    };
    let _turn = gate.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(value) = remembered(&key, within) { return value; }
    let mut value = probe(cli, account);
    value["checkedAt"] = json!(crate::core::now_ms());
    CACHE.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(key, (Instant::now(), value.clone()));
    value
}

pub fn handle(input: &Value) -> Value {
    let cli = input["cli"].as_str().unwrap_or_default();
    let account = input["account"].as_str().unwrap_or("own");
    read(cli, account, input["force"] == true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_reports_its_windows_models_and_spend() {
        let out = claude_limits(&json!({
            "subscription_type": "max", "rate_limits_available": true,
            "rate_limits": {
                "five_hour": { "utilization": 12, "resets_at": "2030-01-02T03:04:05.753523+00:00" },
                "seven_day": { "utilization": 40.5, "resets_at": "2030-01-05T00:00:00+00:00" },
                "model_scoped": [{ "display_name": "Made Up", "utilization": 7, "resets_at": null }, { "display_name": "Skipped", "utilization": null }],
                "spend": { "enabled": true, "used": { "amount_minor": 1000, "currency": "USD", "exponent": 2 }, "limit": { "amount_minor": 4000, "currency": "USD", "exponent": 2 } }
            }
        }));
        assert_eq!(out["status"], "ok");
        assert_eq!(out["plan"], "Max");
        let w = out["windows"].as_array().unwrap();
        assert_eq!(w.len(), 4);
        assert_eq!((w[0]["id"].as_str(), w[0]["label"].as_str(), w[0]["usedPercent"].as_f64()), (Some("five_hour"), Some("Session"), Some(12.0)));
        assert_eq!(w[0]["resetsAt"], crate::agentusage::iso_ms("2030-01-02T03:04:05.753Z"));
        assert_eq!(w[1]["windowMinutes"], WEEK_MINS);
        assert_eq!((w[2]["id"].as_str(), w[2]["label"].as_str()), (Some("seven_day_made_up"), Some("Weekly · Made Up")));
        assert_eq!((w[3]["id"].as_str(), w[3]["usedPercent"].as_f64()), (Some("monthly_spend"), Some(25.0)));
    }

    #[test]
    fn claude_spend_that_is_off_shows_nothing_and_mixed_currency_falls_back() {
        let off = claude_limits(&json!({ "rate_limits_available": true, "rate_limits": {
            "spend": { "enabled": false, "used": { "amount_minor": 1, "currency": "USD", "exponent": 2 }, "limit": { "amount_minor": 2, "currency": "USD", "exponent": 2 } },
            "extra_usage": { "is_enabled": false, "used_credits": 1, "monthly_limit": 2 } } }));
        assert_eq!(off["windows"].as_array().unwrap().len(), 0);
        let mixed = claude_limits(&json!({ "rate_limits_available": true, "rate_limits": {
            "spend": { "enabled": true, "used": { "amount_minor": 1, "currency": "USD", "exponent": 2 }, "limit": { "amount_minor": 2, "currency": "EUR", "exponent": 2 } },
            "extra_usage": { "is_enabled": true, "used_credits": null, "monthly_limit": null, "utilization": 30 } } }));
        assert_eq!(mixed["windows"][0]["usedPercent"], 30.0);
    }

    #[test]
    fn claude_without_limits_says_so() {
        assert_eq!(claude_limits(&json!({ "rate_limits_available": false, "rate_limits": null }))["status"], "signedOut");
        assert_eq!(claude_limits(&json!({ "subscription_type": "team", "rate_limits_available": false }))["status"], "none");
    }

    #[test]
    fn codex_windows_follow_their_length_not_their_position() {
        let out = codex_limits(&json!({
            "accountId": "made-up-account",
            "rateLimits": { "primary": { "usedPercent": 1 } },
            "rateLimitsByLimitId": { "codex": { "limitId": "codex", "planType": "plus",
                "primary": { "usedPercent": 100, "windowDurationMins": 10080, "resetsAt": 1000 }, "secondary": null } }
        }));
        assert_eq!(out["plan"], "Plus");
        let w = out["windows"].as_array().unwrap();
        assert_eq!(w.len(), 1);
        assert_eq!((w[0]["label"].as_str(), w[0]["usedPercent"].as_f64(), w[0]["resetsAt"].as_i64()), (Some("Weekly"), Some(100.0), Some(1_000_000)));
        assert!(!out.to_string().contains("made-up-account"), "the account id stays out of the answer");
    }

    #[test]
    fn codex_plans_fill_in_a_missing_length() {
        let paid = codex_limits(&json!({ "rateLimits": { "planType": "pro", "primary": { "usedPercent": 5 }, "secondary": { "usedPercent": 9 } } }));
        assert_eq!(paid["windows"][0]["kind"], "session");
        assert_eq!(paid["windows"][1]["kind"], "weekly");
        let free = codex_limits(&json!({ "rateLimits": { "planType": "free", "primary": { "usedPercent": 5 } } }));
        assert_eq!(free["windows"][0]["kind"], "monthly");
        let model = codex_limits(&json!({ "rateLimits": { "limitId": "some_model", "primary": { "usedPercent": 5 } } }));
        assert_eq!(model["status"], "none");
        let credit = codex_limits(&json!({ "rateLimits": { "individualLimit": { "remainingPercent": 75, "resetsAt": 5 } } }));
        assert_eq!(credit["windows"][0]["usedPercent"], 25.0);
    }

    #[test]
    fn percentages_stay_between_nothing_and_everything() {
        assert_eq!(window("a", "session", "A", 140.0, None, None)["usedPercent"], 100.0);
        assert_eq!(window("a", "session", "A", -3.0, None, None)["usedPercent"], 0.0);
    }

    #[test]
    fn a_usage_check_never_runs_the_persons_hooks() {
        let args = claude_args();
        assert!(args.iter().any(|a| a.contains("disableAllHooks")));
        assert!(args.iter().any(|a| a == "--no-session-persistence"));
        assert!(args.iter().any(|a| a == "--strict-mcp-config"));
    }
}
