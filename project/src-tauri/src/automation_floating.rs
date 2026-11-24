use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::{mpsc, Mutex, OnceLock}, time::{Duration, Instant}};
use tauri::Manager;

const LIMIT: usize = 1024 * 1024;
const LEASE: Duration = Duration::from_secs(30);
#[derive(Default)]
struct OwnerScope { account: Option<String>, epoch: u64 }
fn owner() -> &'static Mutex<OwnerScope> { static OWNER: OnceLock<Mutex<OwnerScope>> = OnceLock::new(); OWNER.get_or_init(Default::default) }
fn observe(account: Option<String>) -> Value {
    let mut state=owner().lock().unwrap();
    let changed=state.account!=account;
    if changed {state.epoch=state.epoch.wrapping_add(1);state.account=account;}
    let scope=json!({"accountBinding":state.account,"scopeEpoch":state.epoch,"projectId":crate::project::current()});
    drop(state);
    if changed {crate::automation_projects::views::clear_account_views();}
    scope
}
pub fn owner_scope() -> Value { observe(crate::automation::current_account_binding()) }

#[derive(Clone)]
struct Pending { id:String, panel:String, identity:Value, job:Value, expires:Instant, sender:mpsc::SyncSender<Result<Value,String>>, claimed:bool, saved:bool, note_snapshot:Option<Value> }
fn pending() -> &'static Mutex<BTreeMap<String,Pending>> {static PENDING:OnceLock<Mutex<BTreeMap<String,Pending>>>=OnceLock::new();PENDING.get_or_init(Default::default)}
pub fn revoke_session(session:&str){
    let mut entries=pending().lock().unwrap();
    entries.retain(|_,entry|{if entry.job["sessionId"]==session {let _=entry.sender.try_send(Err("Automation session revoked".into()));false}else{true}});
}
fn text<'a>(value:&'a Value,key:&str)->Result<&'a str,String>{value[key].as_str().filter(|s|!s.is_empty()).ok_or_else(||format!("Missing detached operation {key}"))}
pub fn supported(operation:&str)->bool {matches!(operation,
    "note_read"|"note_editor_read"|"note_editor_select"|"note_editor_format"|"note_editor_edit"|"note_editor_view"|"note_editor_save"|"note_editor_template"|
    "memory_editor_read"|"memory_editor_edit"|"memory_editor_save"|"memory_editor_view"|"memory_editor_copy_link"|"panel_dock")}
fn valid_owner(identity:&Value,scope:&Value)->bool {
    let old=&identity["ownerScope"];
    scope["accountBinding"].as_str().is_some_and(|s|!s.is_empty())&&old["accountBinding"]==scope["accountBinding"]&&old["scopeEpoch"]==scope["scopeEpoch"]
}
fn validate_target(identity:&Value,job:&Value,scope:&Value)->Result<(),String>{
    if !valid_owner(identity,scope){return Err("Detached content belongs to an earlier account session; reopen it in the current account".into());}
    let op=text(job,"operation")?;let component=text(identity,"component")?;let input=&job["input"];
    if !supported(op)||!matches!(component,"note-editor"|"spalecontest-memory"){return Err("No supported detached content operation".into());}
    if let Some(panel)=input["panelId"].as_str(){if identity["panelId"]!=panel{return Err("The selected detached owner changed".into());}}
    if op=="panel_dock" {
        if input["id"]!=identity["panelId"]||input["expectedDraftRevision"].as_str().is_none_or(str::is_empty){return Err("Read the exact detached draft and provide its revision before docking".into());}
    }else if component=="note-editor" {
        if !op.starts_with("note_")||input["id"]!=identity["config"]["noteId"]{return Err("This detached window does not own the requested note".into());}
    }else if !op.starts_with("memory_editor_"){return Err("This detached window does not own the requested Memory action".into());}
    Ok(())
}
fn lookup(id:&str,source:&str,allow_claimed:bool)->Result<Pending,String>{
    let entry=pending().lock().unwrap().get(id).cloned().ok_or("Detached request is no longer pending")?;
    if entry.expires<=Instant::now()||entry.identity["label"]!=source||(!allow_claimed&&entry.claimed){return Err("Detached request expired, was consumed or belongs to another window".into());}
    Ok(entry)
}
fn current(entry:&Pending)->Result<(),String>{
    let job=crate::automation::floating_job(text(&entry.job,"sessionId")?,text(&entry.job,"requestId")?,false)?;
    if job!=entry.job {return Err("The approved detached receipt changed".into());}
    let identity=crate::float::automation_identity(&entry.panel)?;
    if identity!=entry.identity{return Err("The detached window was replaced".into());}
    validate_target(&identity,&job,&owner_scope())
}
pub fn execute(app:&tauri::AppHandle,session:&str,request:&str,panel:&str)->Result<Value,String>{
    if panel.is_empty()||panel.len()>256{return Err("Invalid detached panel".into());}
    let job=crate::automation::floating_job(session,request,false)?;
    let identity=crate::float::automation_identity(panel)?;
    validate_target(&identity,&job,&owner_scope())?;
    let label=text(&identity,"label")?.to_owned();
    if app.get_webview_window(&label).is_none(){return Err("Detached content window is unavailable".into());}
    let (sender,receiver)=mpsc::sync_channel(1);let id=crate::core::new_uuid();
    if pending().lock().unwrap().len()>=8{return Err("Too many detached content operations".into());}
    let claimed=crate::automation::floating_job(session,request,true)?;
    if claimed!=job{return Err("The approved detached receipt changed".into());}
    let note_snapshot=if job["operation"]=="note_editor_save"{Some(crate::notes::automation::snapshot(job["input"]["id"].as_i64().ok_or("Invalid note id")?)?)}else{None};
    let entry=Pending{id:id.clone(),panel:panel.into(),identity:identity.clone(),job:job.clone(),expires:Instant::now()+LEASE,sender,claimed:false,saved:false,note_snapshot};
    {let mut entries=pending().lock().unwrap();if entries.len()>=8{return Err("Detached content queue filled before dispatch".into());}entries.insert(id.clone(),entry.clone());}
    let result=(||{
        current(&entry)?;
        app.state::<std::sync::Arc<crate::Events>>().emit_to(&label,"automation:floating-request",json!({"transferId":id,"panelId":panel,"component":identity["component"],"job":job,"expiresInMs":LEASE.as_millis()}));
        loop {
            match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(result)=>return result,
                Err(mpsc::RecvTimeoutError::Disconnected)=>return Err("Detached request owner disconnected; inspect before retrying".into()),
                Err(mpsc::RecvTimeoutError::Timeout)=>{
                    if entry.expires<=Instant::now(){return Err("Detached request timed out; source draft was kept. Inspect before retrying".into());}
                    if !pending().lock().unwrap().get(&id).is_some_and(|p|p.claimed){current(&entry)?;}
                }
            }
        }
    })();
    pending().lock().unwrap().remove(&id);
    app.state::<std::sync::Arc<crate::Events>>().emit_to(&label,"automation:floating-release",json!({"transferId":id}));
    crate::automation::floating_outcome(&job,result.is_ok()).map_err(|_|"Detached action finished but its outcome audit could not be written; inspect before retrying")?;
    result
}
pub fn check(source:&str,id:&str,paths:&Value)->Result<Value,String>{
    let entry=lookup(id,source,false)?;current(&entry)?;
    crate::automation::check_job_paths(text(&entry.job,"sessionId")?,text(&entry.job,"requestId")?,paths)
}
fn claim(source:&str,id:&str)->Result<Pending,String>{
    let entry=lookup(id,source,false)?;current(&entry)?;
    let mut entries=pending().lock().unwrap();let live=entries.get_mut(id).filter(|p|!p.claimed&&p.expires>Instant::now()).ok_or("Detached request was already consumed")?;
    live.claimed=true;Ok(entry)
}
pub fn complete(source:&str,id:&str,result:&Value,error:Option<&str>)->Result<Value,String>{
    if result.to_string().len()>LIMIT{return Err("Detached result exceeds one MiB".into());}
    let entry=lookup(id,source,false)?;
    if entry.job["operation"]=="panel_dock"&&error.is_none(){return Err("Detached docking must complete through acknowledged native adoption".into());}
    let entry=claim(source,id)?;
    entry.sender.try_send(match error.filter(|s|!s.is_empty()){Some(e)=>Err(e.chars().take(2000).collect()),None=>Ok(result.clone())}).map_err(|_|"Detached result was already delivered")?;
    Ok(json!(true))
}
pub fn save_note(source:&str,id:&str,draft:&Value,loaded:&Value)->Result<Value,String>{
    let entry=lookup(id,source,false)?;current(&entry)?;
    if entry.job["operation"]!="note_editor_save"||entry.identity["component"]!="note-editor"{return Err("This receipt does not authorize a detached note save".into());}
    let captured=entry.note_snapshot.as_ref().ok_or("Stored note snapshot unavailable")?;
    {let mut entries=pending().lock().unwrap();let live=entries.get_mut(id).filter(|p|!p.claimed&&!p.saved&&p.expires>Instant::now()).ok_or("Detached save was already accepted")?;live.saved=true;}
    let note=crate::notes::automation::save(captured,draft,loaded)?;
    Ok(json!({"ok":true,"note":note}))
}
fn collect_paths(value:&Value,paths:&mut Vec<String>,depth:usize)->Result<(),String>{
    if depth>20||paths.len()>100{return Err("Detached state exceeds scope-check bounds".into());}
    match value {
        Value::Object(object)=>for(key,value)in object{
            if matches!(key.as_str(),"path"|"filePath"|"hub"|"hubPath"|"rootPath"|"cwd"|"selectedHub")||key.ends_with("Path") {
                if let Some(path)=value.as_str().filter(|p|!p.is_empty()){paths.push(path.into());}
            }
            collect_paths(value,paths,depth+1)?;
        },
        Value::Array(items)=>{if items.len()>1000{return Err("Detached state has too many entries".into());}for value in items{collect_paths(value,paths,depth+1)?;}},
        _=>{}
    }
    Ok(())
}
pub fn save_memory(source:&str,id:&str,draft:&Value,loaded:&Value)->Result<Value,String>{
    let entry=lookup(id,source,false)?;current(&entry)?;
    if entry.job["operation"]!="memory_editor_save"||entry.identity["component"]!="spalecontest-memory"||loaded.is_null(){return Err("This receipt does not authorize a detached Memory save".into());}
    let path=text(&entry.job["input"],"path")?;
    {let mut entries=pending().lock().unwrap();let live=entries.get_mut(id).filter(|p|!p.claimed&&!p.saved&&p.expires>Instant::now()).ok_or("Detached save was already accepted")?;live.saved=true;}
    crate::memvault::automation_save::save(text(&entry.job,"rootPath")?,path,draft,Some(loaded))
}
fn validate_dock(entry:&Pending,component:&str,config:&Value)->Result<Vec<String>,String>{
    if entry.job["operation"]!="panel_dock"||entry.identity["component"]!=component||config.to_string().len()>LIMIT{return Err("Detached dock payload does not match its receipt".into());}
    let transfer=&config["automationDraftTransfer"];
    if transfer["transferId"]!=entry.id||transfer["component"]!=component||transfer["state"]["revision"]!=entry.job["input"]["expectedDraftRevision"]{return Err("Detached draft changed before docking".into());}
    if component=="note-editor"&&(config["noteId"]!=entry.identity["config"]["noteId"]||transfer["state"]["id"]!=config["noteId"]){return Err("Detached note identity changed".into());}
    let mut paths=Vec::new();
    if component=="spalecontest-memory" {
        collect_paths(config,&mut paths,0)?;
        if let Some(view)=config.get("toolWindowState") {
            if view["version"]!=1||view["kind"]!="memory"||view.as_object().is_none_or(|o|o.len()!=4){return Err("Unsupported detached Memory view".into());}
            let tabs=view["tabs"].as_array().filter(|a|a.len()<=64).ok_or("Unsupported detached Memory tabs")?;
            for tab in tabs.iter().chain((!view["active"].is_null()).then_some(&view["active"])) {
                let object=tab.as_object().ok_or("Invalid detached Memory tab")?;
                match tab["kind"].as_str(){Some("note") if object.len()==2=>paths.push(text(tab,"id")?.into()),Some("hub") if object.len()==2=>paths.push(text(tab,"path")?.into()),Some("graph") if object.len()==1=>{},_=>return Err("Invalid detached Memory tab".into())}
            }
            if !view["active"].is_null()&&!tabs.contains(&view["active"]){return Err("Detached Memory selection is outside its tabs".into());}
        }
    }
    if component=="spalecontest-memory"&&transfer["state"]["path"].as_str().is_none_or(str::is_empty){return Err("Detached Memory needs an exact selected note path".into());}
    Ok(paths)
}
pub fn dock(app:&tauri::AppHandle,source:&str,id:&str,component:&str,config:&Value)->Result<Value,String>{
    let entry=lookup(id,source,false)?;current(&entry)?;
    let paths=validate_dock(&entry,component,config)?;
    if component=="note-editor" {let transfer=&config["automationDraftTransfer"];crate::notes::automation::verify_adoption(config["noteId"].as_i64().ok_or("Invalid detached Note identity")?,&transfer["expectedStored"],&transfer["state"])?;}
    crate::automation::check_job_paths(text(&entry.job,"sessionId")?,text(&entry.job,"requestId")?,&json!(paths))?;
    let entry=claim(source,id)?;
    let result=crate::float::automation_dock_back(app,source,&entry.panel,component,config,text(&entry.identity,"generation")?);
    let response=result.as_ref().map(|_|json!({"docked":true,"panelId":entry.panel,"savedImplicitly":false})).map_err(Clone::clone);
    let _=entry.sender.try_send(response);
    result
}

#[cfg(test)] mod tests {
    use super::*;
    fn scope()->Value{json!({"accountBinding":"a","scopeEpoch":2,"projectId":"project"})}
    fn identity()->Value{json!({"panelId":"note-7","label":"float-note_7","component":"note-editor","generation":"g1","config":{"noteId":7},"ownerScope":scope()})}
    fn job()->Value{json!({"sessionId":"session","requestId":"once","operation":"note_editor_read","input":{"id":7,"panelId":"note-7"},"projectId":"project","rootPath":"D:/fixture"})}
    #[test]fn automation_floating_requires_exact_owner_account_and_note(){
        let id=identity();let j=job();assert!(validate_target(&id,&j,&scope()).is_ok());
        for changed in [json!({"accountBinding":"b","scopeEpoch":2}),json!({"accountBinding":"a","scopeEpoch":3}),Value::Null]{assert!(validate_target(&id,&j,&changed).is_err());}
        let mut other=j.clone();other["input"]["id"]=json!(8);assert!(validate_target(&id,&other,&scope()).is_err());
        other=j.clone();other["operation"]=json!("terminal_write");assert!(validate_target(&id,&other,&scope()).is_err());
        other=j;other["input"]["panelId"]=json!("another");assert!(validate_target(&id,&other,&scope()).is_err());
    }
    #[test]fn automation_floating_dock_binds_transfer_revision_and_paths(){
        let(sender,_)=mpsc::sync_channel(1);let mut j=job();j["operation"]=json!("panel_dock");j["input"]=json!({"id":"note-7","expectedDraftRevision":"r1"});
        let entry=Pending{id:"transfer".into(),panel:"note-7".into(),identity:identity(),job:j,expires:Instant::now()+LEASE,sender,claimed:false,saved:false,note_snapshot:None};
        let config=json!({"noteId":7,"automationDraftTransfer":{"transferId":"transfer","component":"note-editor","state":{"id":7,"revision":"r1","content":"private draft"}}});
        assert!(validate_dock(&entry,"note-editor",&config).is_ok());
        let mut changed=config.clone();changed["automationDraftTransfer"]["state"]["revision"]=json!("r2");assert!(validate_dock(&entry,"note-editor",&changed).is_err());
        changed=config;changed["automationDraftTransfer"]["state"]["id"]=json!(8);assert!(validate_dock(&entry,"note-editor",&changed).is_err());
        let mut paths=vec![];collect_paths(&json!({"toolWindowState":{"tabs":[{"hub":"D:/one","path":"D:/one/n.md"}]}}),&mut paths,0).unwrap();assert_eq!(paths,vec!["D:/one","D:/one/n.md"]);
    }
    #[test]fn automation_floating_pending_is_source_bound_and_revoke_is_terminal(){
        let(sender,receiver)=mpsc::sync_channel(1);let id=crate::core::new_uuid();let entry=Pending{id:id.clone(),panel:"note-7".into(),identity:identity(),job:job(),expires:Instant::now()+LEASE,sender,claimed:false,saved:false,note_snapshot:None};pending().lock().unwrap().insert(id.clone(),entry);
        assert!(lookup(&id,"main",false).is_err());assert!(lookup(&id,"float-note_7",false).is_ok());revoke_session("session");assert!(receiver.recv().unwrap().is_err());assert!(lookup(&id,"float-note_7",false).is_err());
    }
}
