use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

fn state_file() -> PathBuf {
    crate::core::user_data_path().join("game-mode.json")
}

fn state() -> &'static Mutex<Value> {
    static S: OnceLock<Mutex<Value>> = OnceLock::new();
    S.get_or_init(|| {
        let saved = std::fs::read_to_string(state_file())
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .unwrap_or_else(|| json!({}));
        Mutex::new(json!({
            "enabled": false,
            "active": false,
            "title": Value::Null,
            "held": 0,
            "watchlist": saved.get("watchlist").cloned().unwrap_or_else(|| json!([])),
            "exes": saved.get("exes").cloned().unwrap_or_else(|| json!([])),
        }))
    })
}

fn persist(current: &Value) {
    let body = json!({
        "enabled": current["enabled"].clone(),
        "watchlist": current["watchlist"].clone(),
        "exes": current["exes"].clone(),
    });
    if let Ok(text) = serde_json::to_string_pretty(&body) {
        let _ = std::fs::write(state_file(), text);
    }
}

pub fn get() -> Value {
    state().lock().unwrap().clone()
}

pub(crate) fn automation_owned<T>(work:impl FnOnce(&mut Value,&std::path::Path)->Result<T,String>)->Result<T,String>{
    let mut current=state().lock().unwrap();work(&mut current,&state_file())
}

pub fn changed(current: &Value, emit: &dyn Fn(&str, Value)) {
    emit("gameMode:changed", current.clone());
}

pub fn set_enabled(_on: bool) -> Value {
    let mut s = state().lock().unwrap();
    s["enabled"] = json!(false);
    s["active"] = json!(false);
    s["title"] = Value::Null;
    persist(&s);
    s.clone()
}

pub fn set_watchlist(titles: &[String]) -> Value {
    let mut seen: Vec<String> = Vec::new();
    let mut out: Vec<String> = Vec::new();
    for t in titles {
        let trimmed = t.trim();
        if trimmed.is_empty() || trimmed.len() > 200 {
            continue;
        }
        let key = trimmed.to_lowercase();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(trimmed.to_string());
        if out.len() >= 100 {
            break;
        }
    }
    let mut s = state().lock().unwrap();
    s["watchlist"] = json!(out);
    s["active"] = json!(false);
    s["title"] = Value::Null;
    persist(&s);
    s.clone()
}

pub fn set_exes(exes: &[String]) -> Value {
    let mut out: Vec<String> = Vec::new();
    for e in exes {
        let name = e.trim().to_lowercase();
        let base = name.rsplit(['\\', '/']).next().unwrap_or("").to_string();
        if base.is_empty() || !base.ends_with(".exe") || out.contains(&base) {
            continue;
        }
        out.push(base);
        if out.len() >= 100 {
            break;
        }
    }
    let mut s = state().lock().unwrap();
    s["exes"] = json!(out);
    s["active"] = json!(false);
    s["title"] = Value::Null;
    persist(&s);
    s.clone()
}

pub fn open_windows() -> Value {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let script = [
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
        "$rows = Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object {",
        "  $exe = $null; $desc = $null",
        "  try { $exe = $_.Path } catch { }",
        "  try { $desc = $_.MainModule.FileVersionInfo.FileDescription } catch { }",
        "  [pscustomobject]@{ title = $_.MainWindowTitle; name = $_.ProcessName; desc = $desc; exe = $exe; pid = $_.Id }",
        "}",
        "ConvertTo-Json -Compress -Depth 3 -InputObject @($rows)",
    ]
    .join("\n");
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(out) = out else { return json!([]) };
    let text = String::from_utf8_lossy(&out.stdout);
    let parsed: Value = serde_json::from_str(text.trim()).unwrap_or_else(|_| json!([]));
    let rows = match parsed {
        Value::Array(a) => a,
        Value::Object(_) => vec![parsed],
        _ => Vec::new(),
    };
    let mine: Vec<String> = vec!["spale-shell".into(), "SpaleStudio".into(), "SpaleStudioCompetition".into()];
    let filtered: Vec<Value> = rows
        .into_iter()
        .filter(|r| {
            let name = r.get("name").and_then(|v| v.as_str()).unwrap_or("");
            !mine.iter().any(|m| m.eq_ignore_ascii_case(name))
        })
        .collect();
    json!(filtered)
}

pub fn icon_for(_key: &str) -> Value {
    Value::Null
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_watchlist_is_cleaned_and_deduplicated() {
        let out = set_watchlist(&[
            "  Elden Ring  ".into(),
            "elden ring".into(),
            "".into(),
            "Cyberpunk 2077".into(),
        ]);
        let list: Vec<&str> = out["watchlist"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(list, vec!["Elden Ring", "Cyberpunk 2077"]);
        let _ = std::fs::remove_file(state_file());
    }

    #[test]
    fn an_executable_is_matched_by_its_name_not_its_path() {
        let out = set_exes(&[
            r"D:\Games\eldenring.exe".into(),
            r"C:\Other\EldenRing.EXE".into(),
            "notagame".into(),
        ]);
        let list: Vec<&str> = out["exes"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(list, vec!["eldenring.exe"]);
        let _ = std::fs::remove_file(state_file());
    }
}
