use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

include!(concat!(env!("OUT_DIR"), "/locales.rs"));

pub const SOURCE: &str = "en";
pub const DEFAULT: &str = "zh-CN";
pub const SYSTEM: &str = "system";
pub const EVENT: &str = "language:changed";
pub const TOOL: &str = "studio_language";

struct Locale {
    code: String,
    name: String,
    english: String,
    danger: Vec<String>,
    messages: HashMap<String, String>,
}

type Emit = Box<dyn Fn(&str, Value) + Send + Sync>;

static EMIT: OnceLock<Emit> = OnceLock::new();
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static ACTIVE: Mutex<Option<(Option<i64>, String)>> = Mutex::new(None);

fn words(value: &Value) -> Vec<String> {
    value.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_lowercase).collect()
}

fn locales() -> &'static [Locale] {
    static ALL: OnceLock<Vec<Locale>> = OnceLock::new();
    ALL.get_or_init(|| {
        LOCALE_FILES
            .iter()
            .filter_map(|(code, text)| {
                let file: Value = serde_json::from_str(text).ok()?;
                let messages = file["messages"]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .filter_map(|(source, shown)| Some((source.clone(), shown.as_str()?.to_string())))
                    .collect();
                Some(Locale {
                    code: code.to_string(),
                    name: file["name"].as_str()?.to_string(),
                    english: file["english"].as_str()?.to_string(),
                    danger: words(&file["danger"]),
                    messages,
                })
            })
            .collect()
    })
}

fn locale(code: &str) -> Option<&'static Locale> {
    locales().iter().find(|l| l.code == code)
}

fn primary(code: &str) -> &str {
    code.split('-').next().unwrap_or(code)
}

pub fn find(wanted: &str) -> Option<String> {
    let wanted = wanted.trim().to_lowercase();
    if wanted.is_empty() || wanted.chars().count() > 64 {
        return None;
    }
    if wanted == SYSTEM {
        return Some(SYSTEM.to_string());
    }
    let all = locales();
    let exact = all.iter().find(|l| [&l.code, &l.name, &l.english].iter().any(|n| n.to_lowercase() == wanted));
    let same_language = || all.iter().find(|l| primary(&l.code).to_lowercase() == primary(&wanted));
    let named = || {
        (wanted.chars().count() >= 3)
            .then(|| all.iter().find(|l| l.english.to_lowercase().starts_with(&wanted) || l.name.to_lowercase().starts_with(&wanted)))
            .flatten()
    };
    exact.or_else(same_language).or_else(named).map(|l| l.code.clone())
}

#[cfg(windows)]
fn windows_languages() -> Vec<String> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetUserPreferredUILanguages(flags: u32, count: *mut u32, buffer: *mut u16, length: *mut u32) -> i32;
    }
    const MUI_LANGUAGE_NAME: u32 = 0x8;
    let mut count = 0u32;
    let mut buffer = [0u16; 512];
    let mut length = buffer.len() as u32;
    let read = unsafe { GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, buffer.as_mut_ptr(), &mut length) };
    if read == 0 {
        return Vec::new();
    }
    String::from_utf16_lossy(&buffer[..(length as usize).min(buffer.len())])
        .split('\0')
        .filter(|tag| !tag.is_empty())
        .map(str::to_string)
        .collect()
}

#[cfg(not(windows))]
fn windows_languages() -> Vec<String> {
    Vec::new()
}

fn system_language() -> String {
    for tag in windows_languages() {
        if let Some(found) = locales().iter().find(|l| l.code.eq_ignore_ascii_case(&tag)).or_else(|| {
            locales().iter().find(|l| primary(&l.code).eq_ignore_ascii_case(primary(&tag)))
        }) {
            return found.code.clone();
        }
    }
    SOURCE.to_string()
}

fn resolve(preference: &str) -> String {
    if preference == SYSTEM {
        return system_language();
    }
    locale(preference).map(|l| l.code.clone()).unwrap_or_else(|| SOURCE.to_string())
}

fn saved_preference(user: Option<i64>) -> String {
    let settings = crate::core::read_settings(user);
    settings["language"].as_str().filter(|code| *code == SYSTEM || locale(code).is_some()).unwrap_or(DEFAULT).to_string()
}

pub fn preference() -> String {
    if cfg!(test) {
        return SOURCE.to_string();
    }
    saved_preference(crate::data::current_user_id())
}

fn active() -> String {
    if cfg!(test) {
        return SOURCE.to_string();
    }
    let user = crate::data::current_user_id();
    let mut known = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((owner, code)) = known.as_ref() {
        if *owner == user {
            return code.clone();
        }
    }
    let code = resolve(&saved_preference(user));
    *known = Some((user, code.clone()));
    code
}

fn shown(code: &str, source: &str) -> Option<String> {
    if code == SOURCE {
        return None;
    }
    locale(code)?.messages.get(source).cloned()
}

pub fn text(source: &str) -> String {
    shown(&active(), source).unwrap_or_else(|| source.to_string())
}

fn insert(template: &str, values: &[&str]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(at) = rest.find('{') {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        let slot = tail.find('}').and_then(|end| Some((end, tail[1..end].parse::<usize>().ok()?)));
        match slot.and_then(|(end, index)| Some((end, values.get(index)?))) {
            Some((end, value)) => {
                out.push_str(value);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('{');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

pub fn fill(source: &str, values: &[&str]) -> String {
    insert(&text(source), values)
}

pub fn warns_of_loss(text: &str) -> bool {
    let text = text.to_lowercase();
    locales().iter().flat_map(|l| l.danger.iter()).any(|word| text.contains(word.as_str()))
}

fn available() -> Value {
    json!(locales().iter().map(|l| json!({ "code": l.code, "name": l.name, "english": l.english })).collect::<Vec<_>>())
}

pub fn status() -> Value {
    let preference = preference();
    json!({ "ok": true, "language": preference, "active": resolve(&preference), "available": available(), "system": SYSTEM })
}

pub fn start(app: tauri::AppHandle, emit: impl Fn(&str, Value) + Send + Sync + 'static) {
    let _ = APP.set(app);
    let _ = EMIT.set(Box::new(emit));
}

fn announce(language: &str, by: Option<&str>) {
    *ACTIVE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    if let Some(app) = APP.get() {
        crate::tray::language_changed(app);
    }
    if let Some(emit) = EMIT.get() {
        let mut change = json!({ "language": language });
        if let Some(by) = by {
            change["by"] = json!(by);
        }
        emit(EVENT, change);
    }
}

pub fn settings_saved(patch: &Value) {
    if let Some(language) = patch["language"].as_str() {
        announce(language, None);
    }
}

fn spoken(name: &str) -> String {
    let clean: String = name.chars().filter(|c| !c.is_control()).take(60).collect();
    let clean = clean.trim();
    if clean.is_empty() { "An agent".to_string() } else { clean.to_string() }
}

pub fn choose(wanted: &str, by: &str) -> Result<Value, String> {
    let Some(code) = find(wanted) else {
        return Err("That language is not available in SpaleStudio. Ask with no language to see the list.".into());
    };
    if crate::project::save_settings(&json!({ "language": code })) != json!(true) {
        return Err("The language could not be saved.".into());
    }
    announce(&code, Some(&spoken(by)));
    Ok(status())
}

pub fn bus(payload: &Value, by: &str) -> (u16, Value) {
    let object = match payload.as_object() {
        Some(object) if object.keys().all(|key| key == "language") => object,
        _ => return (400, json!({ "error": "bad_language" })),
    };
    match object.get("language") {
        None | Some(Value::Null) => (200, status()),
        Some(Value::String(wanted)) => match choose(wanted, by) {
            Ok(result) => (200, result),
            Err(message) => (400, json!({ "error": "bad_language", "message": message, "available": available() })),
        },
        Some(_) => (400, json!({ "error": "bad_language" })),
    }
}

pub fn changes(payload: &Value) -> bool {
    payload["language"].is_string()
}

fn listed() -> String {
    locales().iter().map(|l| format!("{} ({}, {})", l.code, l.name, l.english)).collect::<Vec<_>>().join(", ")
}

pub fn mcp_tool() -> Value {
    json!({
        "name": TOOL,
        "description": format!(
            "Read or change the language of SpaleStudio's own interface: menus, settings, dialogs and messages. Call it with no language to read the current one, or with one of: {}, or {SYSTEM} to follow Windows. Change it only when the person asks for it; it applies at once in every window. It does not decide which language you write in.",
            listed()
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "language": { "type": "string", "maxLength": 64, "description": "Language code from the list, or system." }
            },
            "additionalProperties": false
        }
    })
}

pub fn mcp_call(args: &Value) -> Result<Value, String> {
    let object = args.as_object().ok_or("Arguments must be an object.")?;
    if object.keys().any(|key| key != "language") {
        return Err("Only language is accepted.".into());
    }
    let answer = crate::agent_secrets::session_post("/language", args)
        .ok_or("SpaleStudio did not answer. This works from an agent started in SpaleStudio; its Node helper in SPALE_BUS_HELPER takes: language <code>.")?;
    match answer["message"].as_str() {
        Some(message) if answer["ok"] != true => Err(message.to_string()),
        _ => Ok(answer),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_embedded_locale_loads_and_english_is_one_of_them() {
        assert_eq!(locales().len(), LOCALE_FILES.len());
        assert!(locale(SOURCE).is_some());
        assert!(locales().iter().any(|l| l.code != SOURCE));
    }

    #[test]
    fn a_language_is_found_by_code_region_and_name() {
        for l in locales() {
            assert_eq!(find(&l.code).as_deref(), Some(l.code.as_str()));
            assert_eq!(find(&l.code.to_uppercase()).as_deref(), Some(l.code.as_str()));
            assert_eq!(find(&l.name).as_deref(), Some(l.code.as_str()));
            assert_eq!(find(&l.english).as_deref(), Some(l.code.as_str()));
            assert_eq!(find(primary(&l.code)).map(|c| primary(&c).to_string()), Some(primary(&l.code).to_string()));
        }
        assert_eq!(find("Chinese").as_deref(), Some("zh-CN"));
        assert_eq!(find(" System ").as_deref(), Some(SYSTEM));
        for bad in ["", "xx", "e", "klingon", "../en", &"a".repeat(80)] {
            assert_eq!(find(bad), None, "{bad}");
        }
    }

    #[test]
    fn an_unknown_preference_is_english() {
        assert_eq!(resolve("xx"), SOURCE);
        assert_eq!(resolve("zh-CN"), "zh-CN");
        assert!(locale(&resolve(SYSTEM)).is_some());
    }

    #[test]
    fn values_fill_their_own_places_once() {
        assert_eq!(insert("{1} then {0}", &["a", "b"]), "b then a");
        assert_eq!(insert("{0} {2} {x} {", &["{1}", "b"]), "{1} {2} {x} {");
    }

    #[test]
    fn every_placeholder_in_a_translation_exists_in_its_source() {
        let slots = |s: &str| (0..10).filter(|i| s.contains(&format!("{{{i}}}"))).collect::<Vec<_>>();
        for l in locales() {
            for (source, shown) in &l.messages {
                assert!(slots(shown).iter().all(|i| slots(source).contains(i)), "{}: {source}", l.code);
                assert!(!shown.trim().is_empty(), "{}: {source}", l.code);
            }
        }
    }

    #[test]
    fn a_destructive_button_is_recognised_in_every_language() {
        assert!(warns_of_loss("Delete workspace"));
        assert!(warns_of_loss("删除工作区"));
        assert!(!warns_of_loss("打开"));
        assert!(!warns_of_loss("Open"));
    }

    #[test]
    fn the_bus_route_takes_a_language_and_nothing_else() {
        assert_eq!(bus(&json!({ "language": 4 }), "Mia").0, 400);
        assert_eq!(bus(&json!({ "theme": "dark" }), "Mia").0, 400);
        assert_eq!(bus(&json!([]), "Mia").0, 400);
        assert_eq!(bus(&json!({ "language": "klingon" }), "Mia").0, 400);
        let (code, answer) = bus(&json!({}), "Mia");
        assert_eq!(code, 200);
        assert_eq!(answer["language"], SOURCE);
        assert!(answer["available"].as_array().is_some_and(|all| all.len() == locales().len()));
        assert!(changes(&json!({ "language": "en" })) && !changes(&json!({})));
    }

    #[test]
    fn an_agent_name_is_bounded_before_it_is_shown() {
        assert_eq!(spoken("Mia\n"), "Mia");
        assert_eq!(spoken("\u{0}"), "An agent");
        assert_eq!(spoken(&"a".repeat(200)).len(), 60);
    }

    #[test]
    fn the_tool_names_every_language() {
        let tool = mcp_tool();
        for l in locales() {
            assert!(tool["description"].as_str().unwrap().contains(&l.code));
        }
        assert!(mcp_call(&json!({ "theme": "x" })).is_err());
        assert!(mcp_call(&json!("en")).is_err());
    }
}
