use serde_json::{json,Value};
fn schema()-> &'static Value {static SCHEMA:std::sync::OnceLock<Value>=std::sync::OnceLock::new();SCHEMA.get_or_init(||serde_json::from_str(include_str!("diagnostic-schema.json")).expect("compiled diagnostic schema"))}
fn word(v:&Value,field:&str,fallback:&str)->Value{
    let allowed=&schema()[field];
    let okay=v.as_str().is_some_and(|s|if field=="errors" {allowed.get(s).is_some()} else {allowed.as_array().is_some_and(|items|items.iter().any(|x|x==v))});
    if okay {v.clone()}else{json!(fallback)}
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
    let safe=json!({"schema":1,"component":word(&v["component"],"components","application"),"operation":word(&v["operation"],"operations","unknown"),"errorType":word(&v["errorType"],"types","Unknown"),"errorCode":word(&v["errorCode"],"errors","unknown"),"stack":stack,"facts":facts});
    safe
}
#[cfg(test)] mod tests {
 use super::*;
 #[test] fn safe_file_preserves_only_approved_application_basenames() {
  let safe=sanitize(&json!({"stack":[{"module":"App","line":1,"file":"App-Abcdef12.js"},{"module":"draft-timing","line":3,"file":"draft-timing-Abcdef12.js"},{"module":"App","line":4,"file":"C:/private/App.js"},{"module":"App","line":5,"file":"private.js"}]}));
  assert_eq!(safe["stack"][0]["file"],"App-Abcdef12.js");assert_eq!(safe["stack"][1]["file"],"draft-timing-Abcdef12.js");
  assert!(safe["stack"][2]["file"].is_null());assert!(safe["stack"][3]["file"].is_null());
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
