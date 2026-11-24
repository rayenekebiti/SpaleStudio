use serde_json::{json,Value};
fn schema()-> &'static Value {static SCHEMA:std::sync::OnceLock<Value>=std::sync::OnceLock::new();SCHEMA.get_or_init(||serde_json::from_str(include_str!("diagnostic-schema.json")).expect("compiled diagnostic schema"))}
fn word(v:&Value,field:&str,fallback:&str)->Value{
    let allowed=&schema()[field];
    let okay=v.as_str().is_some_and(|s|if field=="errors" {allowed.get(s).is_some()} else {allowed.as_array().is_some_and(|items|items.iter().any(|x|x==v))});
    if okay {v.clone()}else{json!(fallback)}
}
fn lifecycle_schema()-> &'static Value {static SCHEMA:std::sync::OnceLock<Value>=std::sync::OnceLock::new();SCHEMA.get_or_init(||serde_json::from_str(include_str!("lifecycle-schema.json")).expect("compiled lifecycle schema"))}
fn lifecycle_integer(v:&Value)->Option<u64>{v.as_u64().filter(|n|*n<=1_000_000_000_000)}
fn lifecycle_word(v:&Value,field:&str)->bool{lifecycle_schema()[field].as_array().is_some_and(|items|items.iter().any(|item|item==v))}
fn lifecycle(v:&Value)->Option<Value>{
    if v["schema"]!=1{return None}let elapsed=lifecycle_integer(&v["elapsedMs"])?;let total=lifecycle_integer(&v["total"])?;let input=v["events"].as_array()?;let mut events=Vec::new();let mut previous=0;
    for item in input.iter().skip(input.len().saturating_sub(64)){
        let (Some(seq),Some(at),Some(reference))=(lifecycle_integer(&item["seq"]),lifecycle_integer(&item["atMs"]),lifecycle_integer(&item["ref"]))else{continue};
        if seq==0||seq<=previous||seq>total||at>elapsed||!lifecycle_word(&item["entity"],"entities")||!lifecycle_word(&item["action"],"actions"){continue}
        let mut event=json!({"seq":seq,"atMs":at,"ref":reference,"entity":item["entity"],"action":item["action"]});
        if let Some(owner)=lifecycle_integer(&item["owner"]){event["owner"]=json!(owner)}
        if lifecycle_word(&item["kind"],"kinds"){event["kind"]=item["kind"].clone()}
        if lifecycle_word(&item["phase"],"phases"){event["phase"]=item["phase"].clone()}
        events.push(event);previous=seq;
    }
    Some(json!({"schema":1,"elapsedMs":elapsed,"total":total,"omitted":total.saturating_sub(events.len()as u64),"events":events}))
}
fn safe_file<'a>(file: &'a Value, module: &str) -> Option<&'a str> {
    let file=file.as_str()?;
    let (stem,ext)=file.rsplit_once('.')?;
    if !["ts","tsx","js","rs"].contains(&ext) || !stem.bytes().all(|b|b.is_ascii_alphanumeric() || b==b'_' || b==b'-') {return None}
    let valid=|base:&str|base==module || module=="app" && ["index","main"].contains(&base);
    if valid(stem) {return Some(file)}
    for base in [module,if module=="app" {"index"} else {module},if module=="app" {"main"} else {module}] {
        if stem.strip_prefix(base).and_then(|suffix|suffix.strip_prefix('-')).is_some_and(|hash|(6..=16).contains(&hash.len())) {return Some(file)}
    }
    None
}
pub fn sanitize(v:&Value)->Value{
    let mut facts=serde_json::Map::new();
    for field in schema()["facts"].as_array().unwrap(){let key=field.as_str().unwrap();if let Some(n)=v["facts"][key].as_u64().filter(|n|*n<=10_000_000_000_000){facts.insert(key.into(),json!(n));}}
    let mut stack=Vec::new();
    for frame in v["stack"].as_array().into_iter().flatten().take(24){
        let module=word(&frame["module"],"modules","");
        if module==""{continue}
        if let Some(line)=frame["line"].as_u64().filter(|n|*n<=10_000_000){let mut item=json!({"module":module,"line":line});if let Some(column)=frame["column"].as_u64().filter(|n|*n<=10_000_000){item["column"]=json!(column)}if let Some(file)=safe_file(&frame["file"],module.as_str().unwrap_or("")){item["file"]=json!(file)}stack.push(item);}
    }
    let mut safe=json!({"schema":1,"component":word(&v["component"],"components","application"),"operation":word(&v["operation"],"operations","unknown"),"errorType":word(&v["errorType"],"types","Unknown"),"errorCode":word(&v["errorCode"],"errors","unknown"),"stack":stack,"facts":facts});
    if let Some(timeline)=lifecycle(&v["lifecycle"]){safe["lifecycle"]=timeline;}
    if let Some(machine)=crate::machine_profile::sanitize(&v["machine"]){safe["machine"]=machine;}safe
}
#[cfg(test)] mod tests {
 use super::*;
 #[test] fn safe_file_preserves_only_approved_application_basenames() {
  let safe=sanitize(&json!({"stack":[{"module":"App","line":1,"file":"App-Abcdef12.js"},{"module":"draft-timing","line":3,"file":"draft-timing-Abcdef12.js"},{"module":"App","line":4,"file":"C:/private/App.js"},{"module":"App","line":5,"file":"private.js"}]}));
  assert_eq!(safe["stack"][0]["file"],"App-Abcdef12.js");assert_eq!(safe["stack"][1]["file"],"draft-timing-Abcdef12.js");
  assert!(safe["stack"][2]["file"].is_null());assert!(safe["stack"][3]["file"].is_null());
 }
 #[test] fn lifecycle_rebuilds_fixed_words_numbers_and_caps_latest_history(){
  let events:Vec<Value>=(1..=400).map(|seq|json!({"seq":seq,"atMs":seq,"entity":"terminal","action":"state","ref":2,"owner":1,"phase":"queued","path":"C:/private","message":"sk-secret"})).collect();
  let out=sanitize(&json!({"lifecycle":{"schema":1,"elapsedMs":500,"total":400,"omitted":0,"events":events,"secret":"raw"}}));
  assert_eq!(out["lifecycle"]["events"].as_array().unwrap().len(),64);assert_eq!(out["lifecycle"]["omitted"],336);assert_eq!(out["lifecycle"]["events"][0]["seq"],337);
  assert!(!out.to_string().contains("private"));assert!(!out.to_string().contains("secret"));
 }
 #[test] fn lifecycle_rejects_arbitrary_words_and_invalid_identities(){
  let out=sanitize(&json!({"lifecycle":{"schema":1,"elapsedMs":5,"total":5,"events":[
   {"seq":1,"atMs":1,"entity":"C:/private","action":"added","ref":1},
   {"seq":2,"atMs":1,"entity":"terminal","action":"sk-secret","ref":1},
   {"seq":3,"atMs":1,"entity":"terminal","action":"state","ref":"private"},
   {"seq":4,"atMs":1,"entity":"terminal","action":"state","ref":1,"phase":"private","kind":"private"},
   {"seq":4,"atMs":1,"entity":"terminal","action":"state","ref":1}]}}));
  let events=out["lifecycle"]["events"].as_array().unwrap();assert_eq!(events.len(),1);assert!(events[0]["phase"].is_null());assert!(events[0]["kind"].is_null());assert!(!out.to_string().contains("private"));
 }
 #[test] fn arbitrary_error_text_and_nested_secrets_never_cross_the_native_boundary(){
  let out=sanitize(&json!({"component":"terminal","operation":"replay-history","errorType":"TypeError","errorCode":"archive-writer-active","message":"secret prompt C:/Users/private/key","token":"sk-secret","stack":[{"module":"TerminalPanel","line":123,"path":"C:/private","function":"userName"},{"module":"private-name","line":1}],"facts":{"archiveCount":2,"accountId":42,"exitCode":-1}}));
  assert_eq!(out["stack"].as_array().unwrap().len(),1);assert_eq!(out["facts"]["archiveCount"],2);assert!(!out.to_string().contains("private"));assert!(!out.to_string().contains("secret"));assert!(out["facts"]["accountId"].is_null());
 }
 #[test] fn a_stop_that_left_processes_running_keeps_its_code_operation_and_counts(){
  let facts=json!({"stopSurvivors":2,"stopEscaped":1,"stopRemaining":0,"stopRecorded":9,"stopTerminals":3,"stopSurvivedTerminals":1,"stopWaitedMs":2600,"stopMode":1,"stopCliKind":3,"stopReason":1});
  let mut raw=facts.clone();raw["commandLine"]=json!("C:/private/opencode.exe serve");
  let out=sanitize(&json!({"component":"terminal","operation":"stop-agent","errorType":"Error","errorCode":"process-survived-stop","facts":raw}));
  assert_eq!(out["errorCode"],"process-survived-stop");assert_eq!(out["operation"],"stop-agent");assert_eq!(out["facts"],facts);
  assert!(!out.to_string().contains("private"));
 }
}
