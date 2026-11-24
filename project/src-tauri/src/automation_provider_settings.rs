use serde_json::{json, Value};
use sha2::Sha256;
pub(crate) fn witness(bytes: &[u8]) -> Result<String, String> {
    use hmac::{Hmac, KeyInit, Mac};
    use std::sync::OnceLock;
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    if KEY.get().is_none() {
        let mut key = [0; 32];
        getrandom::fill(&mut key).map_err(|_| "Provider review unavailable")?;
        let _ = KEY.set(key);
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(KEY.get().ok_or("Provider review unavailable")?)
        .map_err(|_| "Provider review unavailable")?;
    mac.update(b"spale-provider-review-v1\0");
    mac.update(bytes);
    Ok(mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}
pub(crate) fn fields(input: &Value, keys: &[&str]) -> Result<(), String> {
    if input
        .as_object()
        .is_none_or(|o| o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())))
    {
        return Err("Unexpected or missing provider fields".into());
    }
    Ok(())
}
pub(crate) fn account() -> Result<Option<i64>, String> {
    binding()?;
    crate::data::current_user_id_existing()
}
pub(crate) fn binding() -> Result<String, String> {
    crate::automation::current_account_binding()
        .ok_or("Provider automation requires a verified Studio account".into())
}
fn validate(value: &Value) -> Result<(), String> {
    fields(value, &["ai", "localEndpoint", "localModel"])?;
    if !value["ai"].as_str().is_some_and(|s| {
        [
            "claude-code-max",
            "anthropic-api",
            "openai-api",
            "local",
            "none",
        ]
        .contains(&s)
    }) {
        return Err("Select one existing provider choice".into());
    }
    let endpoint = value["localEndpoint"]
        .as_str()
        .ok_or("Provider endpoint must be text")?;
    if endpoint.len() > 2048
        || endpoint.trim() != endpoint
        || endpoint.chars().any(char::is_control)
    {
        return Err("Provider endpoint exceeds its finite text limits".into());
    }
    if !endpoint.is_empty() {
        let u = url::Url::parse(endpoint).map_err(|_| "Invalid provider endpoint")?;
        if !["http", "https"].contains(&u.scheme())
            || u.host().is_none()
            || !u.username().is_empty()
            || u.password().is_some()
            || u.query().is_some()
            || u.fragment().is_some()
        {
            return Err("Provider endpoint must be credential-free HTTP(S), without userinfo, query or fragment".into());
        }
    }
    let model = value["localModel"]
        .as_str()
        .ok_or("Local model must be text")?;
    if model.len() > 256 || model.trim() != model || model.chars().any(char::is_control) {
        return Err("Local model exceeds its finite text limits".into());
    }
    Ok(())
}
pub(crate) fn selected(settings: &Value) -> Result<Value, String> {
    if !settings.is_object()
        || (!settings["providers"].is_null() && !settings["providers"].is_object())
    {
        return Err("Provider settings are malformed; recover them in Settings".into());
    }
    let mut value = json!({});
    for key in ["ai", "localEndpoint", "localModel"] {
        let raw = &settings["providers"][key];
        if !raw.is_null() && !raw.is_string() {
            return Err("Stored provider preference has an invalid type".into());
        }
        value[key] = raw.clone();
    }
    effective(&value)?;
    Ok(value)
}
fn effective(raw: &Value) -> Result<Value, String> {
    let value = json!({"ai":raw["ai"].as_str().unwrap_or("claude-code-max"),"localEndpoint":raw["localEndpoint"].as_str().unwrap_or(""),"localModel":raw["localModel"].as_str().unwrap_or("")});
    validate(&value)?;
    Ok(value)
}
pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "settings_provider_configuration"
            | "settings_provider_configuration_plan"
            | "settings_provider_configuration_set"
            | "settings_provider_key_plan"
            | "settings_provider_key_apply"
    )
}
fn review(
    name: &str,
    input: &Value,
    uid: Option<i64>,
    binding: &str,
    settings: &Value,
) -> Result<Value, String> {
    let keys = match name {
        "settings_provider_configuration" => vec![],
        "settings_provider_configuration_plan" => vec!["ai", "localEndpoint", "localModel"],
        "settings_provider_configuration_set" => {
            vec!["ai", "localEndpoint", "localModel", "expectedRevision"]
        }
        _ => return Err("Unsupported provider preference operation".into()),
    };
    fields(input, &keys)?;
    let raw = selected(settings)?;
    let mut value = json!({"current":effective(&raw)?,"accountId":uid,"accountBinding":binding,"scope":if uid.is_some(){"Persistent mapped local-account provider preferences across projects."}else{"Persistent shared OS-profile settings.json provider preferences across projects and Hub accounts without a local account mapping."},"requestEffect":"No request, probe, login, process or active chat is started or changed.","backendSupport":{"claude-code-max":"Uses the existing authenticated official Claude CLI on a future normal request","none":"Disables the generic app AI dispatcher","anthropic-api":"The current generic app AI dispatcher returns SUBSCRIPTION_NOT_API","openai-api":"The current generic app AI dispatcher reports provider not wired","local":"The current generic app AI dispatcher does not implement this provider"}});
    if name != "settings_provider_configuration" {
        let requested = json!({"ai":input["ai"],"localEndpoint":input["localEndpoint"],"localModel":input["localModel"]});
        validate(&requested)?;
        value["requested"] = requested;
        value["persistent"] = json!(true);
        value["effect"]=json!("Save these three preferences only, preserving all other fields. Endpoint and model are saved configuration, not proof of a working backend. They may be used by future ordinary app requests/builds that support this provider. Preserve original file access permissions; retain an adjacent recovery copy. No credential is accepted in these fields.");
    }
    value["revision"] = json!(witness(&serde_json::to_vec(&json!([raw, value])).unwrap())?);
    if name == "settings_provider_configuration_set"
        && input["expectedRevision"] != value["revision"]
    {
        return Err("Provider settings or account changed; read a new plan".into());
    }
    Ok(value)
}
pub fn preflight(name: &str, input: &Value) -> Result<Value, String> {
    if name.starts_with("settings_provider_key_") {
        return crate::secrets::automation::preflight(name, input);
    }
    let uid = account()?;
    review(
        name,
        input,
        uid,
        &binding()?,
        &crate::settings_storage::strict_settings(uid)?,
    )
}
pub fn execute(
    name: &str,
    input: &Value,
    approved: &Value,
    session: &str,
) -> Result<Value, String> {
    if name.starts_with("settings_provider_key_") {
        return crate::secrets::automation::execute(name, input, approved, session);
    }
    let uid = account()?;
    let settings = crate::settings_storage::strict_settings(uid)?;
    let current = review(name, input, uid, &binding()?, &settings)?;
    if current != *approved {
        return Err("Provider configuration changed after native review".into());
    }
    if name != "settings_provider_configuration_set" {
        return Ok(current);
    }
    let requested = current["requested"].clone();
    let stored = crate::project::automation_save_provider_configuration(
        uid,
        &selected(&settings)?,
        &requested,
        selected,
        || crate::automation::native_action_active(session),
    )?;
    Ok(
        json!({"saved":true,"applied":requested,"accountId":uid,"persistent":true,"rendererApplied":null,"partial":false,"providerExecuted":false,"activeRequestsChanged":false,"backendSupport":current["backendSupport"],"recoveryPath":stored["recoveryPath"],"usedLegacyFallback":stored["usedLegacyFallback"]}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_provider_preferences_finite_fields_and_preserved_projection() {
        let settings =
            json!({"providers":{"ai":"none","aiModels":{"x":"keep"}},"secret":"not returned"});
        let input = json!({"ai":"local","localEndpoint":"http://127.0.0.1:8080/v1","localModel":"qwen/model:latest"});
        let plan = review(
            "settings_provider_configuration_plan",
            &input,
            Some(1),
            "fixture-account",
            &settings,
        )
        .unwrap();
        assert!(!plan.to_string().contains("not returned"));
        assert_eq!(plan["current"]["ai"], "none");
        let mut apply = input.clone();
        apply["expectedRevision"] = plan["revision"].clone();
        assert_eq!(
            review(
                "settings_provider_configuration_set",
                &apply,
                Some(1),
                "fixture-account",
                &settings
            )
            .unwrap(),
            plan
        );
        assert!(review(
            "settings_provider_configuration_set",
            &apply,
            Some(2),
            "fixture-account",
            &settings
        )
        .is_err());
        apply["key"] = json!("forbidden");
        assert!(review(
            "settings_provider_configuration_set",
            &apply,
            Some(1),
            "fixture-account",
            &settings
        )
        .is_err());
    }
    #[test]
    fn automation_provider_preferences_refuse_sensitive_or_malformed_inputs() {
        for endpoint in [
            "https://user:pass@example.com",
            "https://example.com?key=secret",
            "file:///c:/x",
            "https://example.com/#secret",
            " http://localhost",
        ] {
            assert!(
                validate(&json!({"ai":"local","localEndpoint":endpoint,"localModel":""})).is_err()
            );
        }
        for settings in [
            json!([]),
            json!({"providers":true}),
            json!({"providers":{"ai":3}}),
            json!({"providers":{"localEndpoint":"https://x/?key=secret"}}),
        ] {
            assert!(selected(&settings).is_err());
        }
        assert_ne!(
            witness(b"fixture-a").unwrap(),
            witness(b"fixture-b").unwrap()
        );
    }
}
