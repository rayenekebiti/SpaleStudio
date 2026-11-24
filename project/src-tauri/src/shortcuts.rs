use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

pub const KNOWN_IDS: [&str; 2] = ["openClaudeTerminal", "toggleOverlay"];

fn bindings() -> &'static Mutex<HashMap<String, String>> {
    static B: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    B.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn translate(accelerator: &str) -> Option<String> {
    let accel = accelerator.trim();
    if accel.is_empty() {
        return None;
    }
    let mut modifiers: Vec<&str> = Vec::new();
    let mut key: Option<String> = None;

    let normalized = if accel == "+" {
        "Plus".to_string()
    } else if let Some(head) = accel.strip_suffix("++") {
        format!("{head}+Plus")
    } else {
        accel.to_string()
    };
    let parts: Vec<&str> = normalized.split('+').collect();
    for (i, raw) in parts.iter().enumerate() {
        let part = raw.trim();
        let _ = i;
        match part.to_ascii_lowercase().as_str() {
            "ctrl" | "control" | "cmdorctrl" | "commandorcontrol" => modifiers.push("Control"),
            "alt" | "option" => modifiers.push("Alt"),
            "shift" => modifiers.push("Shift"),
            "super" | "meta" | "cmd" | "command" | "win" => modifiers.push("Super"),
            "" => return None,
            _ => {
                if key.is_some() {
                    return None;
                }
                key = Some(key_code(part)?);
            }
        }
    }
    let key = key?;
    modifiers.push(&key);
    Some(modifiers.join("+"))
}

fn key_code(token: &str) -> Option<String> {
    let lower = token.to_ascii_lowercase();
    if token.chars().count() == 1 {
        let c = token.chars().next().unwrap();
        if c.is_ascii_alphabetic() {
            return Some(format!("Key{}", c.to_ascii_uppercase()));
        }
        if c.is_ascii_digit() {
            return Some(format!("Digit{c}"));
        }
        return match c {
            '`' => Some("Backquote".into()),
            '-' => Some("Minus".into()),
            '=' => Some("Equal".into()),
            '[' => Some("BracketLeft".into()),
            ']' => Some("BracketRight".into()),
            '\\' => Some("Backslash".into()),
            ';' => Some("Semicolon".into()),
            '\'' => Some("Quote".into()),
            ',' => Some("Comma".into()),
            '.' => Some("Period".into()),
            '/' => Some("Slash".into()),
            '+' => Some("NumpadAdd".into()),
            _ => None,
        };
    }
    if let Some(n) = lower.strip_prefix('f') {
        if let Ok(num) = n.parse::<u8>() {
            if (1..=24).contains(&num) {
                return Some(format!("F{num}"));
            }
        }
    }
    Some(
        match lower.as_str() {
            "space" => "Space",
            "tab" => "Tab",
            "esc" | "escape" => "Escape",
            "enter" | "return" => "Enter",
            "backspace" => "Backspace",
            "delete" | "del" => "Delete",
            "insert" => "Insert",
            "home" => "Home",
            "end" => "End",
            "pageup" => "PageUp",
            "pagedown" => "PageDown",
            "up" => "ArrowUp",
            "down" => "ArrowDown",
            "left" => "ArrowLeft",
            "right" => "ArrowRight",
            "plus" => "NumpadAdd",
            "capslock" => "CapsLock",
            "printscreen" => "PrintScreen",
            _ => return None,
        }
        .to_string(),
    )
}

pub fn check_conflict(app: &tauri::AppHandle, accelerator: &str) -> Value {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;

    let accel = accelerator.trim();
    if accel.is_empty() {
        return json!({ "conflict": false });
    }
    for (id, held) in bindings().lock().unwrap().iter() {
        if held == accel {
            return json!({ "conflict": true, "with": id });
        }
    }
    let Some(code) = translate(accel) else {
        return json!({ "conflict": true });
    };
    match app.global_shortcut().is_registered(code.as_str()) {
        true => json!({ "conflict": true }),
        false => json!({ "conflict": false }),
    }
}

pub fn register_all(
    app: &tauri::AppHandle,
    map: &Value,
    emit: impl Fn(&str, Value) + Send + Sync + 'static,
) -> Value {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

    let _ = app.global_shortcut().unregister_all();
    bindings().lock().unwrap().clear();

    let emit = std::sync::Arc::new(emit);
    let mut failures: Vec<Value> = Vec::new();
    let mut seen: HashMap<String, String> = HashMap::new();

    for id in KNOWN_IDS {
        let Some(accel) = map.get(id).and_then(|v| v.as_str()).map(str::trim) else { continue };
        if accel.is_empty() {
            continue;
        }
        if let Some(other) = seen.get(accel) {
            failures.push(json!({
                "id": id, "accelerator": accel, "reason": "conflict",
                "message": format!("Conflicts with \"{other}\" (same accelerator)"),
            }));
            continue;
        }
        let Some(code) = translate(accel) else {
            failures.push(json!({
                "id": id, "accelerator": accel, "reason": "rejected",
                "message": format!("\"{accel}\" is not a shortcut this can bind"),
            }));
            continue;
        };
        let owned_id = id.to_string();
        let sink = emit.clone();
        let result = app.global_shortcut().on_shortcut(code.as_str(), move |_, _, event| {
            if event.state == ShortcutState::Pressed {
                sink("shortcut:triggered", json!({ "id": owned_id }));
            }
        });
        match result {
            Ok(()) => {
                bindings().lock().unwrap().insert(id.to_string(), accel.to_string());
                seen.insert(accel.to_string(), id.to_string());
            }
            Err(e) => failures.push(json!({
                "id": id, "accelerator": accel, "reason": "conflict",
                "message": format!("\"{accel}\" could not be registered: {e}"),
            })),
        }
    }
    json!({ "failures": failures })
}

pub fn set(
    app: &tauri::AppHandle,
    id: &str,
    accelerator: &str,
    emit: impl Fn(&str, Value) + Send + Sync + 'static,
) -> Value {
    if !KNOWN_IDS.contains(&id) {
        return json!({ "ok": false, "error": "That is not a shortcut this build has." });
    }
    let conflict = check_conflict(app, accelerator);
    if conflict["conflict"] == json!(true) {
        let with = conflict.get("with").and_then(|v| v.as_str());
        if with != Some(id) {
            return json!({ "ok": false, "conflict": with.unwrap_or(accelerator) });
        }
    }

    let settings = crate::core::read_settings(crate::data::current_user_id());
    let mut map = settings
        .get("shortcutMap")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if let Some(o) = map.as_object_mut() {
        o.insert(id.to_string(), json!(accelerator));
    }
    crate::project::save_settings(&json!({ "shortcutMap": map }));

    let result = register_all(app, &map, emit);
    let failed = result["failures"]
        .as_array()
        .and_then(|f| f.iter().find(|f| f["id"] == json!(id)))
        .cloned();
    match failed {
        Some(f) if f["reason"] == json!("conflict") => {
            json!({ "ok": false, "conflict": accelerator })
        }
        Some(f) => json!({ "ok": false, "error": f["message"] }),
        None => json!({ "ok": true }),
    }
}

pub(crate) fn automation_set(app:&tauri::AppHandle,id:&str,accelerator:&str,uid:Option<i64>,expected:&Value,emit:impl Fn(&str,Value)+Send+Sync+'static)->Result<Value,String>{
    if !KNOWN_IDS.contains(&id)||(!accelerator.is_empty()&&translate(accelerator).is_none()){return Err("Invalid global shortcut".into());}
    let conflict=check_conflict(app,accelerator);
    if conflict["conflict"]==true&&conflict["with"]!=id{return Err("The global shortcut is already occupied".into());}
    let mut map=expected.as_object().cloned().ok_or("Invalid saved shortcut map")?;map.insert(id.into(),json!(accelerator));let map=Value::Object(map);
    crate::project::automation_save_shortcuts(uid,expected,&map)?;
    if crate::data::current_user_id_existing()?!=uid{return Err("Shortcut was saved for the approved account, but registration was skipped because the active account changed".into());}
    let result=register_all(app,&map,emit);
    if result["failures"].as_array().is_some_and(|rows|rows.iter().any(|row|row["id"]==id)){return Err("Shortcut was saved but OS registration failed; inspect its conflict in Settings".into());}
    Ok(json!({"saved":true,"registered":!accelerator.is_empty(),"id":id,"keys":accelerator}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn electron_accelerators_become_key_codes() {
        assert_eq!(translate("Ctrl+Shift+C").as_deref(), Some("Control+Shift+KeyC"));
        assert_eq!(translate("Alt+`").as_deref(), Some("Alt+Backquote"));
        assert_eq!(translate("CmdOrCtrl+K").as_deref(), Some("Control+KeyK"));
        assert_eq!(translate("CommandOrControl+1").as_deref(), Some("Control+Digit1"));
        assert_eq!(translate("Ctrl+Alt+Delete").as_deref(), Some("Control+Alt+Delete"));
        assert_eq!(translate("Shift+F5").as_deref(), Some("Shift+F5"));
        assert_eq!(translate("Ctrl+Up").as_deref(), Some("Control+ArrowUp"));
        assert_eq!(translate("Super+Space").as_deref(), Some("Super+Space"));
        assert_eq!(translate("Ctrl++").as_deref(), Some("Control+NumpadAdd"));
        assert_eq!(translate("ctrl+shift+c").as_deref(), Some("Control+Shift+KeyC"));
        assert_eq!(translate(" Ctrl + Shift + C ").as_deref(), Some("Control+Shift+KeyC"));
    }

    #[test]
    fn something_that_cannot_bind_is_refused_rather_than_guessed() {
        assert_eq!(translate(""), None);
        assert_eq!(translate("Ctrl"), None, "a modifier alone is not a shortcut");
        assert_eq!(translate("Ctrl+A+B"), None, "two keys is not a shortcut");
        assert_eq!(translate("Ctrl++A"), None, "an empty part in the middle");
        assert_eq!(translate("Ctrl+NoSuchKey"), None);
        assert_eq!(translate("Ctrl+F99"), None, "there is no F99");
    }
}
