use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::{mpsc, Mutex, OnceLock}, time::{Duration, Instant}};
use tauri::Manager;

const LEASE: Duration = Duration::from_secs(30);
#[derive(Clone)]
struct Request { identity:Value, input:Value, expires:Instant, claimed:bool, reply:mpsc::SyncSender<Result<Value,String>> }
fn pending()->&'static Mutex<BTreeMap<String,Request>> {static P:OnceLock<Mutex<BTreeMap<String,Request>>>=OnceLock::new();P.get_or_init(Default::default)}
fn supported(component:&str)->bool {matches!(component,"playlist"|"queue"|"study-timer")}
fn scope_matches(identity:&Value,scope:&Value)->bool {
    let captured=&identity["ownerScope"];
    scope["accountBinding"].as_str().is_some_and(|s|!s.is_empty()) && captured==scope
}
fn identity_matches(captured:&Value,observed:&Value,scope:&Value)->bool {captured==observed&&scope_matches(captured,scope)}
fn current(request:&Request)->Result<(),String> {
    if request.expires<=Instant::now(){return Err("This view request expired; refresh before retrying".into());}
    let id=request.identity["panelId"].as_str().ok_or("Invalid owner view")?;
    if !identity_matches(&request.identity,&crate::float::automation_identity(id)?,&crate::automation_floating::owner_scope()) {
        return Err("The detached window, account or project changed; reopen this view".into());
    }
    Ok(())
}
fn short(value:&Value,max:usize)->bool {value.as_str().is_some_and(|s|!s.is_empty()&&s.len()<=max&&!s.chars().any(char::is_control))}
fn index(value:&Value)->bool {value.as_u64().is_some_and(|n|n<10000)}
fn validate(component:&str,input:&Value)->Result<(),String> {
    let object=input.as_object().ok_or("Invalid view command")?;
    if object.len()!=3||!object.contains_key("action")||!object.contains_key("args")||!object.contains_key("expectedRevision"){return Err("Unknown view command field".into());}
    let action=input["action"].as_str().ok_or("Invalid view action")?;
    let args=input["args"].as_array().ok_or("Invalid view arguments")?;
    let valid=match (component,action,args.as_slice()) {
        (_,"snapshot",[])=>supported(component)&&input["expectedRevision"]=="",
        ("playlist","playlistCreate",[name])=>short(name,200),
        ("playlist","playlistDelete"|"playlistPin"|"playlistAddFiles",[id])=>short(id,256),
        ("playlist","playlistSelect",[id])=>id.is_null()||short(id,256),
        ("playlist","playlistRename",[id,name])=>short(id,256)&&short(name,200),
        ("playlist","playlistPlay"|"playlistRemove",[id,i])=>short(id,256)&&index(i),
        ("playlist","playlistReorder",[id,a,b])=>short(id,256)&&index(a)&&index(b),
        ("queue","queuePlay"|"queueRemove",[i])=>index(i),
        ("queue","queueClear",[])=>true,
        ("study-timer","studyFocus"|"studyPause"|"studyResume"|"studyReset"|"studySkip"|"studyStopwatchStart"|"studyStopwatchPause"|"studyStopwatchReset"|"studyLap",[])=>true,
        ("study-timer","studyBreak",[long])=>long.is_null()||long.is_boolean(),
        ("study-timer","studyConfigure",[patch])=>patch.as_object().is_some_and(|patch|!patch.is_empty()&&patch.iter().all(|(key,value)|match key.as_str(){
            "focus"=>value.as_u64().is_some_and(|v|(1..=240).contains(&v)),
            "shortBreak"=>value.as_u64().is_some_and(|v|(1..=60).contains(&v)),
            "longBreak"=>value.as_u64().is_some_and(|v|(1..=120).contains(&v)),
            "interval"=>value.as_u64().is_some_and(|v|(1..=12).contains(&v)),
            "goal"=>value.as_u64().is_some_and(|v|(1..=24).contains(&v)),
            "autoStart"|"sound"|"setupOpen"=>value.is_boolean(),
            "label"=>value.as_str().is_some_and(|s|s.len()<=240&&!s.contains('\0')),
            "presetId"=>value.as_str().is_some_and(|s|matches!(s,"pomodoro"|"deep-work"|"short-sprint"|"extended"|"custom")),
            "presetName"=>short(value,100), _=>false,
        })),
        _=>false,
    };
    if !valid || action!="snapshot"&&!short(&input["expectedRevision"],100){return Err("Unsupported or invalid owner view command".into());}
    Ok(())
}
pub fn request(app:&tauri::AppHandle,source:&str,panel:&str,input:&Value)->Result<Value,String> {
    let identity=crate::float::automation_identity(panel)?;
    if identity["label"]!=source{return Err("This request belongs to another window".into());}
    validate(identity["component"].as_str().unwrap_or(""),input)?;
    if app.get_webview_window("main").is_none(){return Err("The main owner window is unavailable".into());}
    let (reply,rx)=mpsc::sync_channel(1);let id=crate::core::new_uuid();
    let request=Request{identity,input:input.clone(),expires:Instant::now()+LEASE,claimed:false,reply};current(&request)?;
    {let mut rows=pending().lock().unwrap();rows.retain(|_,row|row.expires>Instant::now());
        if rows.len()>=16||rows.values().any(|row|row.identity["panelId"]==panel){return Err("This owner view already has a pending request".into());}
        rows.insert(id.clone(),request.clone());}
    app.state::<std::sync::Arc<crate::Events>>().emit_to("main","owner-view:request",json!({"requestId":id}));
    let result=loop {match rx.recv_timeout(Duration::from_millis(100)){
        Ok(value)=>break value,
        Err(mpsc::RecvTimeoutError::Disconnected)=>break Err("The main owner disconnected; inspect before retrying".into()),
        Err(mpsc::RecvTimeoutError::Timeout)=>if let Err(error)=current(&request){break Err(error)},
    }};
    pending().lock().unwrap().remove(&id);result
}
pub fn claim(source:&str,id:&str)->Result<Value,String> {
    if source!="main"{return Err("Only the main owner can receive view commands".into());}
    let request=pending().lock().unwrap().get(id).cloned().ok_or("View request no longer pending")?;current(&request)?;
    let mut rows=pending().lock().unwrap();let live=rows.get_mut(id).filter(|row|!row.claimed&&row.expires>Instant::now()).ok_or("View command expired or was already claimed")?;live.claimed=true;
    Ok(json!({"requestId":id,"panelId":request.identity["panelId"],"component":request.identity["component"],"generation":request.identity["generation"],"scope":request.identity["ownerScope"],"input":request.input}))
}
pub fn check(source:&str,id:&str)->Result<Value,String> {
    if source!="main"{return Err("Only the main owner can check view commands".into());}
    let request=pending().lock().unwrap().get(id).filter(|row|row.claimed).cloned().ok_or("View request not claimed")?;current(&request)?;Ok(json!(true))
}
pub fn complete(source:&str,id:&str,value:&Value)->Result<Value,String> {
    if source!="main"||value.to_string().len()>1024*1024{return Err("Invalid owner view response".into());}
    let request=pending().lock().unwrap().get(id).filter(|row|row.claimed).cloned().ok_or("View request not claimed")?;current(&request)?;
    pending().lock().unwrap().remove(id);request.reply.try_send(Ok(value.clone())).map_err(|_|"View reply already delivered")?;Ok(json!(true))
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn automation_owner_finite_component_commands_and_closed_inputs(){
        for (component,action,args) in [("playlist","playlistRename",json!(["p","Title"])),("queue","queuePlay",json!([0])),("study-timer","studyConfigure",json!([{"focus":25,"sound":false}]))]{assert!(validate(component,&json!({"action":action,"args":args,"expectedRevision":"owner:1"})).is_ok());}
        for input in [json!({"action":"shell","args":["cmd"],"expectedRevision":"a"}),json!({"action":"playlistPlay","args":["p",-1],"expectedRevision":"a"}),json!({"action":"snapshot","args":[],"expectedRevision":"","bridge":"secrets"}),json!({"action":"playlistCreate","args":["x"],"expectedRevision":""})]{assert!(validate("playlist",&input).is_err());}
        assert!(validate("queue",&json!({"action":"playlistDelete","args":["p"],"expectedRevision":"a"})).is_err());
        assert!(validate("study-timer",&json!({"action":"studyConfigure","args":[{"save":"elsewhere"}],"expectedRevision":"a"})).is_err());
    }
    #[test] fn automation_owner_identity_binds_account_epoch_and_project(){let scope=json!({"accountBinding":"a","scopeEpoch":1,"projectId":"p"});let identity=json!({"ownerScope":scope});assert!(scope_matches(&identity,&scope));for other in [json!({"accountBinding":"b","scopeEpoch":1,"projectId":"p"}),json!({"accountBinding":"a","scopeEpoch":2,"projectId":"p"}),json!({"accountBinding":"a","scopeEpoch":1,"projectId":"q"}),json!({"accountBinding":null,"scopeEpoch":1,"projectId":"p"})]{assert!(!scope_matches(&identity,&other));}}
    #[test] fn automation_owner_replacement_cannot_reuse_a_pending_view(){let scope=json!({"accountBinding":"a","scopeEpoch":1,"projectId":"p"});let identity=json!({"ownerScope":scope,"panelId":"same","label":"float-same","generation":"one","component":"queue"});assert!(identity_matches(&identity,&identity,&scope));for (field,value) in [("generation","two"),("panelId","different"),("label","main"),("component","playlist")]{let mut observed=identity.clone();observed[field]=json!(value);assert!(!identity_matches(&identity,&observed,&scope));}}
}
