use serde_json::{json,Value};
use sha2::{Digest,Sha256};
type Result<T>=std::result::Result<T,String>;
fn revision(value:&Value)->String{Sha256::digest(serde_json::to_vec(value).unwrap()).iter().map(|b|format!("{b:02x}")).collect()}
pub fn handles(name:&str)->bool{matches!(name,"settings_code_assist_models"|"settings_code_assist_model_set")}
fn model_name(value:&str)->bool{value.len()<=128&&value.trim()==value&&crate::ai::valid_model_name(value)}
fn catalogue(caps:Option<&Value>)->Result<Value>{
    let Some(caps)=caps.filter(|v|v["installed"]==true&&v["incomplete"]!=true)else{return Ok(json!({"available":false,"models":[],"source":"none","checkedAt":null}))};
    let mut models=std::collections::BTreeSet::new();let mut count=0;
    for rows in [caps["model"]["choices"].as_array(),caps["model"]["suggestions"].as_array(),caps["chat"]["models"].as_array()].into_iter().flatten(){
        count+=rows.len();if count>512{return Err("Cached Assist model catalogue exceeds 512 entries".into())}
        for row in rows{if let Some(id)=row.as_str().or_else(||row["id"].as_str()).filter(|id|!id.is_empty()&&model_name(id)){models.insert(id.to_owned());}}
    }
    Ok(json!({"available":true,"models":models,"source":"Existing complete installed Claude capability cache","checkedAt":caps["checkedAt"].as_i64()}))
}
fn view_from(uid:Option<i64>,settings:&Value,caps:Option<&Value>)->Result<Value>{
    if !settings.is_object()||(!settings["providers"].is_null()&&!settings["providers"].is_object())||(!settings["aiModels"].is_null()&&!settings["aiModels"].is_object())||(!settings["providers"]["ai"].is_null()&&!settings["providers"]["ai"].is_string())||(!settings["aiModels"]["claude-code-max"].is_null()&&!settings["aiModels"]["claude-code-max"].is_string()){return Err("Stored Assist model settings are malformed; recover them in Settings first".into())}
    let provider=settings["providers"]["ai"].as_str().filter(|s|!s.is_empty()).unwrap_or("claude-code-max");if provider.len()>64{return Err("Stored Assist provider is invalid".into())}
    let model=settings["aiModels"]["claude-code-max"].as_str().unwrap_or("").trim();if !model_name(model){return Err("Stored Assist model is invalid; correct it in Settings".into())}
    let catalog=catalogue(caps)?;let revision=revision(&json!([uid,settings["providers"]["ai"],settings["aiModels"]["claude-code-max"],catalog]));
    Ok(json!({"provider":provider,"current":model,"catalogue":catalog,"defaultModel":"","revision":revision,"scope":"Current app account; future Claude-backed Assist, CodeAssist and terminal-summary requests","refreshesCapabilities":false,"startsProcess":false,"note":"Only complete already cached installed capabilities are shown. An explicit existing space_models or agent capability refresh can populate the cache. Empty model keeps the CLI default; no provider request is made here."}))
}
fn review_from(name:&str,input:&Value,uid:Option<i64>,settings:&Value,caps:Option<&Value>)->Result<Value>{
    if !handles(name){return Err("Unsupported Assist model operation".into())}
    let mut view=view_from(uid,settings,caps)?;
    if name=="settings_code_assist_model_set"{
        let model=input["model"].as_str().filter(|id|model_name(id)).ok_or("Choose an exact model identifier or empty default")?;
        if view["provider"]!="claude-code-max"{return Err("The current Assist provider does not use this Claude model selector".into())}
        if input["expectedRevision"]!=view["revision"]{return Err("Assist provider, account, model or cached catalogue changed; read models again".into())}
        if !model.is_empty()&&!view["catalogue"]["models"].as_array().is_some_and(|rows|rows.iter().any(|row|row.as_str()==Some(model))){return Err("That model is not in the complete installed capability cache; explicitly refresh capabilities first".into())}
        view["requestedModel"]=json!(model);view["effect"]=json!("Store one future-request model choice only; no active request, provider, credential, permission or CLI setting is changed");
    }Ok(view)
}
pub fn preflight(name:&str,input:&Value)->Result<Value>{
    let uid=crate::data::current_user_id_existing()?;let settings=crate::core::read_settings(uid);let caps=crate::clicaps::cached("claude","claude");review_from(name,input,uid,&settings,caps.as_ref())
}
pub fn execute(name:&str,input:&Value,review:&Value)->Result<Value>{
    let uid=crate::data::current_user_id_existing()?;let settings=crate::core::read_settings(uid);let caps=crate::clicaps::cached("claude","claude");let current=review_from(name,input,uid,&settings,caps.as_ref())?;
    if &current!=review{return Err("The reviewed Assist model state changed before execution".into())}
    if name=="settings_code_assist_models"{return Ok(current)}
    let model=input["model"].as_str().unwrap();crate::project::automation_save_ai_model(uid,&settings["providers"]["ai"],&settings["aiModels"]["claude-code-max"],model)?;
    Ok(json!({"saved":true,"model":model,"affectsFutureRequestsOnly":true,"startedProcess":false,"providerChanged":false}))
}
#[cfg(test)]mod tests{
    use super::*;
    fn settings()->Value{json!({"providers":{"ai":"claude-code-max"},"aiModels":{"claude-code-max":"old"}})}
    fn caps()->Value{json!({"installed":true,"checkedAt":42,"model":{"choices":["opus","--unsafe","a/b"],"suggestions":["opus","sonnet"]},"chat":{"models":[{"id":"claude-fixture"}]}})}
    #[test]fn automation_ai_model_cached_projection_is_finite_and_default_works_without_probe(){
        let view=view_from(Some(7),&settings(),Some(&caps())).unwrap();assert_eq!(view["catalogue"]["models"],json!(["claude-fixture","opus","sonnet"]));assert_eq!(view["startsProcess"],false);
        let empty=view_from(Some(7),&settings(),None).unwrap();assert_eq!(empty["catalogue"]["available"],false);assert!(review_from("settings_code_assist_model_set",&json!({"expectedRevision":empty["revision"],"model":""}),Some(7),&settings(),None).is_ok());
        assert!(review_from("settings_code_assist_model_set",&json!({"expectedRevision":empty["revision"],"model":"opus"}),Some(7),&settings(),None).is_err());
    }
    #[test]fn automation_ai_model_review_binds_account_provider_selection_and_catalogue(){
        let s=settings();let c=caps();let view=view_from(Some(7),&s,Some(&c)).unwrap();let input=json!({"expectedRevision":view["revision"],"model":"opus"});assert!(review_from("settings_code_assist_model_set",&input,Some(7),&s,Some(&c)).is_ok());
        assert!(review_from("settings_code_assist_model_set",&input,Some(8),&s,Some(&c)).is_err());let mut changed=s.clone();changed["aiModels"]["claude-code-max"]=json!("changed");assert!(review_from("settings_code_assist_model_set",&input,Some(7),&changed,Some(&c)).is_err());changed=s.clone();changed["providers"]["ai"]=json!("none");assert!(review_from("settings_code_assist_model_set",&input,Some(7),&changed,Some(&c)).is_err());let mut changed=c.clone();changed["checkedAt"]=json!(43);assert!(review_from("settings_code_assist_model_set",&input,Some(7),&s,Some(&changed)).is_err());
    }
    #[test]fn automation_ai_model_refuses_injected_arguments_unknown_models_and_oversize_catalogues(){
        let s=settings();let c=caps();let view=view_from(None,&s,Some(&c)).unwrap();for model in ["--dangerously-skip-permissions","model; calc.exe","arbitrary"," model"]{assert!(review_from("settings_code_assist_model_set",&json!({"expectedRevision":view["revision"],"model":model}),None,&s,Some(&c)).is_err());}
        let mut huge=c.clone();huge["model"]["choices"]=json!(vec!["same";513]);assert!(view_from(None,&s,Some(&huge)).is_err());
    }
}
