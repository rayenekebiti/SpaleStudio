use serde_json::{json,Value};

fn key_presence(store:Option<&serde_json::Map<String,Value>>,exists:bool)->Value{
    let status=|key:&str|if let Some(store)=store{if store.get(key).and_then(Value::as_str).is_some_and(|s|!s.is_empty()){ "set" }else{"unset"}}else if exists{"unavailable"}else{"unset"};
    json!({"scope":"app-provider-key-presence","anthropic":status("spaleSecure:anthropicApiKey"),"openai":status("spaleSecure:openaiApiKey"),"valuesReturned":false,"securityStateCreated":false})
}
pub fn provider_keys()->Value{let exists=crate::core::secure_store_exists();let store=if exists{crate::core::read_secure_store_existing()}else{None};key_presence(store.as_ref(),exists)}
#[cfg(test)]mod tests{
    use super::*;
    #[test]fn automation_metadata_projects_presence_without_values(){let store=json!({"spaleSecure:openaiApiKey":"fixture-private-value","sessionToken":"fixture-private-session"});let presence=key_presence(store.as_object(),true);assert_eq!(presence["openai"],"set");assert!(!presence.to_string().contains("private"));assert_eq!(key_presence(None,true)["openai"],"unavailable");assert_eq!(key_presence(None,false)["openai"],"unset");}
}
