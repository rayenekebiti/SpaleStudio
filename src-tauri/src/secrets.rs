use crate::core;
#[path = "automation_provider_keys.rs"]
pub(crate) mod automation;
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use serde_json::{json, Value};
use std::sync::Mutex;

static SECURE_WRITE_LOCK: Mutex<()> = Mutex::new(());

const KNOWN: [&str; 2] = ["anthropicApiKey", "openaiApiKey"];

const PLUGIN_PREFIX: &str = "pluginKey:";
const PLUGIN_SLUG_MAX: usize = 40;
const CLI_ACCOUNT_PREFIX: &str = "cliAccount:";
pub const AGENT_KEY_PREFIX: &str = "agentKey:";
const SSH_PASSWORD_PREFIX: &str = "sshPassword:";

fn known_plugin_key(name: &str) -> bool {
    let Some(slug) = name.strip_prefix(PLUGIN_PREFIX).or_else(|| name.strip_prefix(CLI_ACCOUNT_PREFIX)).or_else(|| name.strip_prefix(AGENT_KEY_PREFIX))
        .or_else(|| name.strip_prefix(SSH_PASSWORD_PREFIX)) else { return false };
    !slug.is_empty()
        && slug.len() <= PLUGIN_SLUG_MAX
        && slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn storage_key(name: &str) -> String {
    format!("spaleSecure:{name}")
}

fn known(name: &str) -> bool {
    KNOWN.contains(&name) || known_plugin_key(name)
}

fn write_store(map: &serde_json::Map<String, Value>) -> bool {
    let Some(key) = core::master_key_public() else { return false };
    let plain = match serde_json::to_vec(&Value::Object(map.clone())) {
        Ok(v) => v,
        Err(_) => return false,
    };
    let mut nonce = [0u8; 12];
    if getrandom::fill(&mut nonce).is_err() {
        return false;
    }
    let cipher = Aes256Gcm::new(<&Key<Aes256Gcm>>::from(&key));
    let Ok(sealed) = cipher.encrypt(<&Nonce<_>>::from(&nonce), plain.as_slice()) else {
        return false;
    };
    let mut out = Vec::with_capacity(3 + 12 + sealed.len());
    out.extend_from_slice(b"v10");
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&sealed);

    let path = core::user_data_path().join("secure.enc");
    let tmp = path.with_extension("enc.tmp");
    if std::fs::write(&tmp, &out).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    if std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    true
}

fn encryption_available() -> bool {
    core::master_key_public().is_some()
}

pub fn status(name: &str) -> Value {
    if !known(name) {
        return json!("invalid");
    }
    if !encryption_available() {
        return json!("invalid");
    }
    let store = match core::read_secure_store() {
        Some(store) => store,
        None if core::secure_store_exists() => return json!("invalid"),
        None => return json!("unset"),
    };
    let present = store.get(&storage_key(name)).and_then(Value::as_str).is_some_and(|v| !v.is_empty());
    json!(if present { "set" } else { "unset" })
}

pub fn set(name: &str, value: &str) -> Value {
    if !known(name) {
        return json!("invalid");
    }
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 16_384 || trimmed.chars().any(char::is_control) {
        return json!("invalid");
    }
    if !encryption_available() {
        return json!("invalid");
    }
    let Ok(_guard) = SECURE_WRITE_LOCK.lock() else { return json!("invalid") };
    let mut map = match core::read_secure_store() {
        Some(m) => m,
        None if core::secure_store_exists() => return json!("invalid"),
        None => serde_json::Map::new(),
    };
    map.insert(storage_key(name), json!(trimmed));
    json!(if write_store(&map) { "set" } else { "invalid" })
}

pub fn delete(name: &str) -> Value {
    if !known(name) {
        return json!("invalid");
    }
    let Ok(_guard) = SECURE_WRITE_LOCK.lock() else { return json!("invalid") };
    let Some(mut map) = core::read_secure_store() else {
        return json!(if core::secure_store_exists() { "invalid" } else { "unset" });
    };
    if map.remove(&storage_key(name)).is_none() {
        return json!("unset");
    }
    json!(if write_store(&map) { "unset" } else { "invalid" })
}

pub fn value_of(name: &str) -> Option<String> {
    if !known(name) || !encryption_available() {
        return None;
    }
    core::read_secure_store()?
        .get(&storage_key(name))?
        .as_str()
        .map(String::from)
        .filter(|v| !v.is_empty())
}

pub fn ssh_password_set(slug: &str, host: &str, user: &str, password: &str) -> Value {
    let plain = |text: &str, most: usize| text.len() <= most && !text.chars().any(|c| c.is_control() || c.is_whitespace());
    if host.is_empty() || !plain(host, 255) || !plain(user, 64)
        || password.is_empty() || password.len() > 1024 || password.chars().any(char::is_control) {
        return json!("invalid");
    }
    set(&format!("{SSH_PASSWORD_PREFIX}{slug}"), &json!({"host": host, "user": user, "password": password}).to_string())
}

pub fn ssh_password_for(slug: &str, host: Option<&str>, user: Option<&str>) -> Option<String> {
    let saved: Value = serde_json::from_str(&value_of(&format!("{SSH_PASSWORD_PREFIX}{slug}"))?).ok()?;
    let saved_host = saved["host"].as_str().filter(|h| !h.is_empty())?;
    if !host.is_some_and(|host| host.eq_ignore_ascii_case(saved_host)) { return None; }
    let saved_user = saved["user"].as_str().unwrap_or("");
    if !saved_user.is_empty() && user != Some(saved_user) { return None; }
    saved["password"].as_str().filter(|p| !p.is_empty()).map(String::from)
}

pub fn offerable() -> Vec<String> {
    let Some(store) = core::read_secure_store() else { return Vec::new() };
    let mut names: Vec<String> = store
        .iter()
        .filter(|(_, value)| value.as_str().is_some_and(|v| !v.is_empty()))
        .filter_map(|(key, _)| key.strip_prefix("spaleSecure:"))
        .filter(|name| known(name) && !name.starts_with(CLI_ACCOUNT_PREFIX) && !name.starts_with(SSH_PASSWORD_PREFIX))
        .map(String::from)
        .collect();
    names.sort();
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_keys_this_knows_about_are_accepted() {
        assert_eq!(status("madeUpKey"), json!("invalid"));
        assert_eq!(set("madeUpKey", "sk-whatever"), json!("invalid"));
        assert_eq!(delete("madeUpKey"), json!("invalid"));
    }

    #[test]
    fn an_empty_value_is_refused_rather_than_stored() {
        assert_eq!(set("anthropicApiKey", "   "), json!("invalid"));
        assert_eq!(set("anthropicApiKey", ""), json!("invalid"));
    }

    #[test]
    fn a_plugin_key_slot_is_a_namespace_and_not_a_free_for_all() {
        assert!(known_plugin_key("pluginKey:supabase"));
        assert!(known_plugin_key("pluginKey:cloudflare-docs"));
        assert!(known_plugin_key("pluginKey:c7"));
        assert!(!known_plugin_key("pluginKey:"));
        assert!(!known_plugin_key("pluginKey:Supabase"), "case must not fork the slot");
        assert!(!known_plugin_key("pluginKey:supa base"));
        assert!(!known_plugin_key("pluginKey:../session"));
        assert!(!known_plugin_key("pluginKey:a:b"));
        assert!(!known_plugin_key("plugin:supabase"));
        assert!(!known_plugin_key(&format!("pluginKey:{}", "a".repeat(41))));
        assert!(known_plugin_key("agentKey:stripe-test-key"));
        assert!(!known_plugin_key("agentKey:Stripe"));
        assert!(!known_plugin_key("agentKey:../session"));
        assert!(!known_plugin_key(&format!("agentKey:{}", "a".repeat(41))));
        assert_eq!(status("pluginKey:Supabase"), json!("invalid"));
        assert_eq!(set("pluginKey:sup abase", "x"), json!("invalid"));
    }

    #[test]
    fn a_computer_password_slot_is_named_like_the_others_and_refuses_a_bad_destination() {
        assert!(known_plugin_key("sshPassword:desk"));
        assert!(!known_plugin_key("sshPassword:Desk"));
        assert!(!known_plugin_key("sshPassword:../session"));
        assert_eq!(ssh_password_set("desk", "", "me", "secret"), json!("invalid"));
        assert_eq!(ssh_password_set("desk", "host name", "me", "secret"), json!("invalid"));
        assert_eq!(ssh_password_set("desk", "box", "me", ""), json!("invalid"));
        assert_eq!(ssh_password_set("desk", "box", "me", "line\nbreak"), json!("invalid"));
        assert_eq!(ssh_password_set("Desk", "box", "me", "secret"), json!("invalid"));
    }

    #[test]
    fn the_storage_name_is_namespaced() {
        assert_eq!(storage_key("anthropicApiKey"), "spaleSecure:anthropicApiKey");
    }
    #[test]
    fn plugin_tokens_with_control_characters_or_unbounded_length_are_rejected() {
        assert_eq!(set("pluginKey:supabase", "fixture\nsecond-line"),json!("invalid"));
        assert_eq!(set("pluginKey:github", &"x".repeat(16_385)),json!("invalid"));
    }

}
