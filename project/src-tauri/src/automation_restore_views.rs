use super::*;
use rusqlite::{Connection,OpenFlags,params};
use std::collections::HashMap;
use std::sync::{Mutex,LazyLock};
use std::time::{Instant,Duration};
#[derive(Clone)]
struct Views {account:String,root:String,source:String,project:String,workspace:String,browser:Value,swarms:Vec<Value>,manifest:Value,at:Instant,active:bool}
static VIEWS:LazyLock<Mutex<HashMap<String,Views>>>=LazyLock::new(||Mutex::new(HashMap::new()));
pub fn handles(name:&str)->bool{matches!(name,"browser_restored_open"|"swarm_restored_resume_plan"|"swarm_restored_resume")}
fn account()->Result<String,String>{crate::automation::current_account_binding().ok_or("A verified account is required.".into())}
fn browser(value:&Value)->Result<(Value,Value),String>{
    if value.as_object().is_none_or(|o|o.len()!=2||!o.contains_key("tabs")||!o.contains_key("activeTabId")){return Err("Invalid saved Browser tab snapshot.".into());}
    let tabs=value["tabs"].as_array().filter(|t|t.len()<=50).ok_or("Saved Browser exceeds 50 tabs.")?;
    let mut seen=std::collections::HashSet::new();let mut rows=Vec::new();let mut public=Vec::new();
    for t in tabs{
        if t.as_object().is_none_or(|o|o.keys().any(|k|!matches!(k.as_str(),"id"|"url"|"title"))){return Err("Saved Browser tabs contain unsupported fields.".into());}
        let id=t["id"].as_str().filter(|s|!s.is_empty()&&s.len()<=128).ok_or("Saved Browser tab needs an exact ID.")?;
        if !seen.insert(id){return Err("Saved Browser has duplicate tab IDs.".into());}
        let raw=t["url"].as_str().filter(|s|s.len()<=8192&&!s.chars().any(char::is_control)).ok_or("Saved Browser URL exceeds its bounds.")?;
        let url=url::Url::parse(raw).map_err(|_|"Saved Browser URL is invalid.")?;
        if !matches!(url.scheme(),"http"|"https")||!url.username().is_empty()||url.password().is_some(){return Err("Saved Browser accepts HTTP(S) destinations without embedded credentials.".into());}
        let title=t["title"].as_str().unwrap_or("").chars().take(256).collect::<String>();
        rows.push(json!({"id":id,"url":raw,"title":title}));
        public.push(json!({"id":id,"origin":url.origin().ascii_serialization(),"path":url.path(),"hasQuery":url.query().is_some(),"hasFragment":url.fragment().is_some()}));
    }
    let active=value["activeTabId"].as_str();if active.is_some_and(|id|!seen.contains(id)){return Err("Saved Browser active tab is missing.".into());}
    Ok((json!({"tabs":rows,"activeTabId":active}),json!({"tabs":public,"activeTabId":active,"navigation":"Held until browser_restored_open; no cookies, navigation or favicon requests during restore."})))
}
fn component(v:&Value,name:&str)->bool{match v{Value::Array(a)=>a.iter().any(|v|component(v,name)),Value::Object(o)=>v["component"]==name||o.values().any(|v|component(v,name)),_=>false}}
fn swarm_read_at(path:&Path,project:&str,workspace:&str,root:&str)->Result<Value,String>{
    if !no_links(path){return Err("Saved Swarm database is unavailable or linked.".into());}
    let conn=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_|"Saved Swarm database is unavailable.")?;
    conn.execute_batch("BEGIN").map_err(|e|e.to_string())?;
    let raw:String=conn.query_row("SELECT CASE WHEN length(CAST(record AS BLOB))<=8388608 THEN record ELSE NULL END FROM swarms WHERE project=?1 AND workspace=?2",params![project,workspace],|r|r.get(0)).map_err(|_|"Saved Swarm is missing or exceeds 8 MiB.")?;
    let mut record:Value=serde_json::from_str(&raw).map_err(|_|"Saved Swarm JSON is invalid.")?;
    if record["workspaceId"]!=workspace||record["projectId"]!=project{return Err("Saved Swarm identity mismatch.".into());}
    let cwd=record["rootPath"].as_str().ok_or("Saved Swarm has no root folder.")?;crate::automation::check_path(cwd,root)?;
    let agents=record["agents"].as_array().filter(|a|a.len()<=64).ok_or("Saved Swarm exceeds 64 agents.")?;
    let mut ids=std::collections::HashSet::new();
    for a in agents{
        let id=a["id"].as_str().filter(|s|!s.is_empty()&&s.len()<=128).ok_or("Saved Swarm agent ID is invalid.")?;if !ids.insert(id){return Err("Saved Swarm agent IDs are duplicated.".into());}
        if a["workspaceId"]!=workspace{return Err("Saved Swarm agent ownership mismatch.".into());}
        for (key,max) in [("agentType",64),("model",128),("effort",128),("serviceTier",64),("label",128)]{if a[key].as_str().is_some_and(|s|s.len()>max||s.chars().any(char::is_control)){return Err("Saved Swarm agent choices exceed review limits.".into());}}
        if a["label"].as_str().is_none_or(|s|s.is_empty()||matches!(s,"."|"..")||s.contains(['/', '\\'])){return Err("Saved Swarm label is not a safe mailbox identity.".into());}
        if let Some(cwd)=a["cwd"].as_str(){crate::automation::check_path(cwd,root)?;}
    }
    let (count,bytes):(i64,i64)=conn.query_row("SELECT count(*),coalesce(sum(length(CAST(payload AS BLOB))),0) FROM messages WHERE project=?1 AND workspace=?2",params![project,workspace],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
    if count>1000||bytes>4*1024*1024{return Err("Saved Swarm view exceeds 1,000 messages or 4 MiB; use its paginated history view before restoring.".into());}
    let mut stmt=conn.prepare("SELECT payload FROM messages WHERE project=?1 AND workspace=?2 ORDER BY seq").map_err(|e|e.to_string())?;
    let messages=stmt.query_map(params![project,workspace],|r|r.get::<_,String>(0)).map_err(|e|e.to_string())?.map(|r|serde_json::from_str::<Value>(&r.map_err(|e|e.to_string())?).map_err(|e|e.to_string())).collect::<Result<Vec<_>,String>>()?;
    record["messages"]=json!(messages);record["historyCold"]=json!(false);space_revision(&record)?;Ok(record)
}
fn swarm_read(project:&str,workspace:&str,root:&str)->Result<Value,String>{swarm_read_at(&crate::core::user_data_path().join("swarm-history.sqlite"),project,workspace,root)}
fn public_swarm(s:&Value)->Value{json!({"workspaceId":s["workspaceId"],"rootPath":s["rootPath"],"createdAt":s["createdAt"],"agents":s["agents"].as_array().unwrap().iter().map(|a|json!({"id":a["id"],"provider":a["agentType"],"model":a["model"],"effort":a["effort"],"serviceTier":a["serviceTier"],"hasConversation":a["nativeSessionId"].is_string()||a["historyKey"].is_string()})).collect::<Vec<_>>(),"tasks":s["tasks"].as_array().map(Vec::len),"messages":s["messages"].as_array().map(Vec::len),"behavior":"Frozen view only; no hydration, watchers, provider launch, mailbox writes, trust grants or persistent integration changes."})}
fn scope_id(workspace:&str)->String{
    let(mut h1,mut h2)=(0xdeadbeefu32,0x41c6ce57u32);for ch in workspace.encode_utf16(){h1=(h1^u32::from(ch)).wrapping_mul(2654435761);h2=(h2^u32::from(ch)).wrapping_mul(1597334677);}
    h1=(h1^(h1>>16)).wrapping_mul(2246822507)^(h2^(h2>>13)).wrapping_mul(3266489909);
    h2=(h2^(h2>>16)).wrapping_mul(2246822507)^(h1^(h1>>13)).wrapping_mul(3266489909);format!("{:06x}{:08x}",h2&2097151,h1)
}
fn locked_helpers(root:&str,workspace:&str,scope:&str)->Result<(Value,Vec<std::fs::File>),String>{
    if workspace.is_empty()||workspace.len()>128||scope.len()!=14||!scope.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase()){return Err("Invalid saved Swarm mailbox scope.".into());}
    crate::automation::check_path(root,root)?;
    let bin=Path::new(root).join(".spalecontest").join("swarms").join(scope).join("bin");
    if !no_links(&bin){return Err("Saved Swarm helper directory is missing or linked.".into());}
    let mut guards=lock_parents(&bin)?;
    let mut hashes=serde_json::Map::new();for name in ["sp-mail.cjs","sp-mail","sp-mail.cmd","sp-swarm.cjs","sp-swarm","sp-swarm.cmd","sp-notify.cjs"]{
        let path=bin.join(name);if !no_links(&path){return Err("Saved Swarm helpers are missing or linked; prepare them explicitly in the app.".into());}
        let mut options=std::fs::OpenOptions::new();options.read(true);
        #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;options.share_mode(1).custom_flags(0x00200000);}
        let mut file=options.open(path).map_err(|_|"Saved Swarm helper is unavailable")?;let mut bytes=Vec::new();Read::by_ref(&mut file).take(512*1024+1).read_to_end(&mut bytes).map_err(|_|"Saved Swarm helper cannot be read")?;if bytes.len()>512*1024{return Err("Saved Swarm helper exceeds 512 KiB.".into());}hashes.insert(name.into(),json!(digest(&bytes)));guards.push(file);
    }
    let revision=space_revision(&json!(hashes))?;Ok((json!({"root":root,"workspaceId":workspace,"scopeId":scope,"helpersRevision":revision,"hashes":hashes}),guards))
}
pub fn helper_snapshot(root:&str,workspace:&str,scope:&str)->Result<Value,String>{Ok(locked_helpers(root,workspace,scope)?.0)}
#[derive(Debug)]
pub struct ReviewedSwarmEnvironment {pub env:Vec<(String,String)>,_guards:Vec<std::fs::File>}
pub fn terminal_environment(input:&Value,cwd:&str)->Result<ReviewedSwarmEnvironment,String>{
    let root=input["root"].as_str().ok_or("Reviewed Swarm root missing")?;let workspace=input["workspaceId"].as_str().ok_or("Reviewed Swarm workspace missing")?;let scope=input["scopeId"].as_str().ok_or("Reviewed Swarm scope missing")?;crate::automation::check_path(cwd,root)?;
    let (current,guards)=locked_helpers(root,workspace,scope)?;if current["helpersRevision"]!=input["helpersRevision"]{return Err("Reviewed Swarm helpers changed before process creation.".into());}
    let bin=Path::new(root).join(".spalecontest").join("swarms").join(scope).join("bin");let mut paths=vec![bin];if let Some(path)=std::env::var_os("PATH"){paths.extend(std::env::split_paths(&path));}
    let path=std::env::join_paths(paths).map_err(|_|"Swarm helper PATH is invalid")?;
    Ok(ReviewedSwarmEnvironment{env:vec![("PATH".into(),path.to_string_lossy().into()),("SPALESTUDIO_SWARM_SCOPE_ID".into(),scope.into()),("SPALESTUDIO_FAST_SHELL".into(),"1".into())],_guards:guards})
}
pub fn prepare(name:&str,input:&Value,root:&str,browser_input:&Value)->Result<Value,String>{
    if !matches!(name,"space_restore_plan"|"project_restore_plan"){return Err("View capture requires a restore-plan receipt.".into());}
    let mut snapshot=if name=="project_restore_plan"{project_snapshot(input,root)?}else{restore_snapshot(&crate::workspace::read_reviewed(input["id"].as_str().ok_or("Missing saved Space")?)?,root,&crate::project::current().ok_or("Open a project first")?)?};
    let project=snapshot["record"]["projectId"].as_str().unwrap().to_owned();let workspace=snapshot["record"]["id"].as_str().unwrap().to_owned();
    if browser_input["workspaceId"]!=workspace||browser_input["sourceRevision"]!=snapshot["revision"]{return Err("Saved composition changed while capturing its Browser tabs.".into());}
    let (tabs,browser_manifest)=browser(&browser_input["browser"])?;
    let mut swarms=Vec::new();
    let data=&snapshot["record"];
    let active=data.pointer("/openRows/activeKey");
    let active_swarm=data.pointer("/openRows/entries").and_then(Value::as_array).and_then(|rows|rows.iter().find(|r|Some(&r["key"])==active&&r["kind"]=="swarm")).and_then(|r|r["swarmWorkspaceId"].as_str());
    if component(&data["dockLayout"],"spale-swarm")||component(&data["floatingPanels"],"spale-swarm")||active_swarm.is_some(){swarms.push(swarm_read(&project,active_swarm.unwrap_or(&workspace),root)?);}
    let who=account()?;let data_revision=space_revision(&json!({"browser":tabs,"swarms":swarms}))?;
    {let cache=VIEWS.lock().map_err(|_|"Restore view cache unavailable")?;if let Some((token,v))=cache.iter().find(|(_,v)|v.at.elapsed()<Duration::from_secs(1800)&&v.account==who&&v.root==root&&v.source==snapshot["revision"]&&v.manifest["dataRevision"]==data_revision){apply(&mut snapshot,token,v)?;return Ok(snapshot);}}
    let token=crate::core::new_uuid();
    let manifest=json!({"viewsId":token,"browser":browser_manifest,"swarms":swarms.iter().map(public_swarm).collect::<Vec<_>>(),"dataRevision":data_revision});
    let entry=Views{account:who.clone(),root:root.into(),source:snapshot["revision"].as_str().unwrap().into(),project,workspace,browser:tabs,swarms,manifest,at:Instant::now(),active:false};
    let mut cache=VIEWS.lock().map_err(|_|"Restore view cache unavailable")?;cache.retain(|_,v|v.account==who&&(v.active||v.at.elapsed()<Duration::from_secs(1800)));
    if cache.len()>=8{let current=crate::project::current();let victim=cache.iter().filter(|(_,v)|!v.active||Some(&v.project)!=current.as_ref()).min_by_key(|(_,v)|v.at).map(|(k,_)|k.clone());if let Some(victim)=victim{cache.remove(&victim);}else{return Err("Eight restored view snapshots are already active; close the app to clear its ephemeral view cache.".into());}}
    cache.insert(token.clone(),entry.clone());drop(cache);
    apply(&mut snapshot,&token,&entry)?;Ok(snapshot)
}
fn valid_lifetime(active:bool,age:Duration,expected_account:&str,current_account:&str)->bool{expected_account==current_account&&(active||age<Duration::from_secs(1800))}
fn get(token:&str,root:&str)->Result<Views,String>{let who=account()?;let mut cache=VIEWS.lock().map_err(|_|"Restore view cache unavailable")?;cache.retain(|_,v|v.account==who);let v=cache.get(token).ok_or("Restore views expired; prepare a new restore plan.")?;if !valid_lifetime(v.active,v.at.elapsed(),&v.account,&who)||v.root!=root{return Err("Restore view scope changed or expired.".into());}Ok(v.clone())}
pub fn activate(snapshot:&Value)->Result<(),String>{let token=snapshot["views"]["viewsId"].as_str().ok_or("Restore view token missing")?;let mut cache=VIEWS.lock().map_err(|_|"Restore view cache unavailable")?;cache.get_mut(token).ok_or("Restore view token expired")?.active=true;Ok(())}
pub fn clear_account_views(){if let Ok(mut cache)=VIEWS.lock(){cache.clear();}}
fn mark(node:&mut Value,token:&str){match node{Value::Array(a)=>for v in a{mark(v,token)},Value::Object(o)=>{if matches!(o.get("component").and_then(Value::as_str),Some("spale-browser"|"spale-swarm")){o.insert("config".into(),json!({"reviewedRestore":true,"restoreViewsToken":token}));}for v in o.values_mut(){mark(v,token)}},_=>()}}
fn apply(snapshot:&mut Value,token:&str,v:&Views)->Result<(),String>{snapshot["manifest"]["views"]=v.manifest.clone();snapshot["revision"]=json!(space_revision(&snapshot["manifest"])?);let scopes:Vec<String>=snapshot.pointer("/record/openRows/activeKey").and_then(Value::as_str).map(|key|vec![format!("row:{key}")]).unwrap_or_default();snapshot["views"]=json!({"viewsId":token,"workspaceId":v.workspace,"projectId":v.project,"browserScopes":scopes,"browser":v.browser,"swarms":v.swarms});mark(&mut snapshot["record"]["dockLayout"],token);mark(&mut snapshot["record"]["floatingPanels"],token);Ok(())}
pub fn augment(mut snapshot:Value,input:&Value,root:&str,plan:bool)->Result<Value,String>{
    let Some(token)=input["viewsId"].as_str()else{if plan{return Ok(snapshot)}return Err("Restore requires the viewsId returned by the exact restore plan.".into())};let v=get(token,root)?;
    if snapshot["revision"]!=v.source||snapshot["record"]["projectId"]!=v.project||snapshot["record"]["id"]!=v.workspace{return Err("Saved composition changed after view capture.".into());}apply(&mut snapshot,token,&v)?;Ok(snapshot)
}
fn action(name:&str,input:&Value,root:&str)->Result<Value,String>{
    let token=input["viewsId"].as_str().ok_or("Choose an exact restored view token.")?;let v=get(token,root)?;
    if !v.active{return Err("Consume the reviewed Space or project restore before using its held views.".into());}
    if crate::project::current().as_deref()!=Some(v.project.as_str()){return Err("Approve an automation grant in the restored project first.".into());}
    if name=="browser_restored_open"{
        if input["expectedRevision"]!=v.manifest["dataRevision"]{return Err("Browser restored view revision changed.".into());}
        let tab=v.browser["tabs"].as_array().unwrap().iter().find(|t|t["id"]==input["tabId"]).ok_or("Tab is not in the reviewed restore snapshot.")?;
        return Ok(json!({"viewsId":token,"workspaceId":v.workspace,"browser":v.browser,"tab":tab,"manifest":v.manifest["browser"],"revision":v.manifest["dataRevision"]}));
    }
    let original=v.swarms.iter().find(|s|s["workspaceId"]==input["workspaceId"]).ok_or("Swarm is not in this restored snapshot.")?;
    let record=swarm_read(&v.project,original["workspaceId"].as_str().unwrap(),root)?;
    if record["createdAt"]!=original["createdAt"]||record["rootPath"]!=original["rootPath"]{return Err("Saved Swarm incarnation changed.".into());}
    let ids=input["agentIds"].as_array().filter(|a|!a.is_empty()&&a.len()<=8).ok_or("Choose 1–8 exact agents.")?;let mut seen=std::collections::HashSet::new();let mut targets=Vec::new();
    for id in ids{
        let id=id.as_str().ok_or("Invalid agent ID")?;if !seen.insert(id){return Err("Duplicate selected agent.".into());}
        let a=record["agents"].as_array().unwrap().iter().find(|a|a["id"]==id).ok_or("Agent is absent from saved Swarm.")?;
        let provider=a["agentType"].as_str().ok_or("Saved provider is missing")?;
        let mut target=if let Some(key)=a["historyKey"].as_str(){let archive=a["archiveId"].as_str().ok_or("Saved Swarm has no exact archive")?;crate::automation_history::resume_target(&json!({"source":"studio","id":archive,"historyKey":key}),root)?}else{crate::provider_history::automation::snapshot(provider,a["nativeSessionId"].as_str().ok_or("Agent has no exact native conversation; launch a new mission explicitly.")?)?};
        if target["provider"]!=provider{return Err("Agent provider differs from its saved conversation.".into());}crate::automation::check_path(target["cwd"].as_str().ok_or("Conversation cwd missing")?,root)?;
        for key in ["model","effort","serviceTier"]{target[key]=a[key].clone();}target["title"]=a["label"].clone();target["agentId"]=json!(id);target["revision"]=json!(space_revision(&target)?);targets.push(target);
    }
    let scope=record["agents"].as_array().unwrap().iter().find_map(|a|a["swarmScopeId"].as_str()).map(str::to_owned).unwrap_or_else(||scope_id(record["workspaceId"].as_str().unwrap()));
    if record["agents"].as_array().unwrap().iter().any(|a|a["swarmScopeId"].as_str().is_some_and(|s|s!=scope)){return Err("Saved agents disagree on their mailbox scope.".into());}
    let helpers=helper_snapshot(record["rootPath"].as_str().unwrap(),record["workspaceId"].as_str().unwrap(),&scope)?;
    let manifest=json!({"swarm":public_swarm(&record),"recordRevision":space_revision(&record)?,"targets":targets,"helpers":helpers,"permissions":"normal","sideEffects":"Resume only selected exact conversations. Reattach Swarm observation using existing verified app helper scripts. Automatic new process launches remain disabled; no MCP, trust grants, hook installation, mailbox regeneration or CLI updates."});
    let revision=space_revision(&manifest)?;if name=="swarm_restored_resume"&&input["expectedRevision"]!=revision{return Err("Swarm or exact conversations changed; review swarm_restored_resume_plan again.".into());}
    Ok(json!({"viewsId":token,"record":record,"manifest":manifest,"revision":revision}))
}
pub fn review(name:&str,input:&Value,root:&str)->Result<Value,String>{let a=action(name,input,root)?;Ok(json!({"manifest":a["manifest"],"revision":a["revision"]}))}
pub fn execute(name:&str,input:&Value,root:&str)->Result<Value,String>{action(name,input,root)}

#[cfg(test)]mod tests{use super::*;
 fn isolated_root(test:&str)->Option<std::path::PathBuf>{
    const MARKER:&str="SPALE_RESTORE_VIEWS_FIXTURE";
    if let Some(base)=std::env::var_os(MARKER){let base=std::path::PathBuf::from(base);assert!(base.starts_with(std::env::temp_dir())&&base.file_name().unwrap().to_string_lossy().starts_with("spale-restore-native-"));assert_eq!(crate::core::app_data_root(),base.join("profile"));return Some(base.join("project"));}
    let base=std::env::temp_dir().join(format!("spale-restore-native-{}",crate::core::new_uuid()));let root=base.join("project");let profile=base.join("profile/spalestudio-contest");std::fs::create_dir_all(&root).unwrap();std::fs::create_dir_all(&profile).unwrap();
    let conn=Connection::open(profile.join("spalestudio.db")).unwrap();conn.execute_batch("CREATE TABLE trusted_folders(folder_path TEXT,user_id INTEGER)").unwrap();conn.execute("INSERT INTO trusted_folders VALUES(?1,0)",[root.to_string_lossy().as_ref()]).unwrap();drop(conn);
    let output=std::process::Command::new(std::env::current_exe().unwrap()).args(["--exact",&format!("automation_projects::views::tests::{test}"),"--nocapture","--test-threads=1"]).env(MARKER,&base).env("APPDATA",base.join("profile")).output().unwrap();
    assert!(base.starts_with(std::env::temp_dir())&&base.file_name().unwrap().to_string_lossy().starts_with("spale-restore-native-"));std::fs::remove_dir_all(base).unwrap();assert!(output.status.success(),"isolated fixture failed: {} {}",String::from_utf8_lossy(&output.stdout),String::from_utf8_lossy(&output.stderr));None
 }
 #[test]fn automation_restore_browser_rejects_credentials_and_unknown_fields(){assert!(browser(&json!({"tabs":[{"id":"x","url":"https://user:secret@example.com/"}],"activeTabId":"x"})).is_err());assert!(browser(&json!({"tabs":[{"id":"x","url":"file:///C:/secret"}],"activeTabId":"x"})).is_err());assert!(browser(&json!({"tabs":[],"activeTabId":null,"env":{}})).is_err());}
 #[test]fn automation_restore_browser_manifest_redacts_private_query(){let(raw,public)=browser(&json!({"tabs":[{"id":"x","url":"https://example.com/path?token=secret#fragment","title":"secret title"}],"activeTabId":"x"})).unwrap();assert!(raw.to_string().contains("secret"));assert!(!public.to_string().contains("secret"));assert_eq!(public["tabs"][0]["path"],"/path");}
 #[test]fn automation_restore_browser_ids_and_active_are_exact(){let t=json!({"id":"x","url":"https://example.com/"});assert!(browser(&json!({"tabs":[t,t],"activeTabId":"x"})).is_err());assert!(browser(&json!({"tabs":[],"activeTabId":"x"})).is_err());}
 #[test]fn automation_restore_view_mark_replaces_untrusted_configuration(){let mut v=json!({"component":"spale-swarm","config":{"env":{"SECRET":"bad"},"restoreViewsToken":"forged"}});mark(&mut v,"owned");assert_eq!(v["config"],json!({"reviewedRestore":true,"restoreViewsToken":"owned"}));}
 #[test]fn automation_restore_plan_handle_survives_real_receipt_redaction(){
    let (browser,public)=browser(&json!({"tabs":[{"id":"tab","url":"https://example.com/path?token=private#private","title":"private title"}],"activeTabId":"tab"})).unwrap();
    let manifest=json!({"viewsId":"data-only-view","browser":public,"swarms":[],"dataRevision":"a".repeat(64)});
    let view=Views{account:"fixture".into(),root:"fixture".into(),source:"source".into(),project:"project".into(),workspace:"workspace".into(),browser,swarms:vec![],manifest,at:Instant::now(),active:false};
    let mut snapshot=json!({"record":{"dockLayout":{"component":"spale-browser","config":{"env":{"PRIVATE":"discarded"}}}},"manifest":{"targets":[]}});
    apply(&mut snapshot,"data-only-view",&view).unwrap();
    let mut receipt=json!({"revision":snapshot["revision"],"launchRevision":"b".repeat(64),"viewsId":snapshot["views"]["viewsId"],"manifest":snapshot["manifest"],"token":"never-export"});
    crate::automation::redact(&mut receipt);
    assert_eq!(receipt["viewsId"],"data-only-view");assert_eq!(receipt["manifest"]["views"]["viewsId"],receipt["viewsId"]);
    assert_eq!(receipt["manifest"]["views"]["browser"]["tabs"][0]["id"],"tab");assert!(receipt.get("token").is_none());assert!(!receipt.to_string().contains("private"));
    let catalog:Value=serde_json::from_str(include_str!("../../src/shared/automation-additions-projects.json")).unwrap();
    let ops=catalog.as_array().or_else(||catalog["operations"].as_array()).unwrap();
    for name in ["space_restore","project_restore","browser_restored_open","swarm_restored_resume_plan","swarm_restored_resume"]{
        let op=ops.iter().find(|op|op["name"]==name).unwrap();assert!(op["inputSchema"]["required"].as_array().unwrap().iter().any(|key|key=="viewsId"),"{name} must consume the public receipt handle");
    }
 }
 #[test]fn automation_restore_active_data_survives_plan_expiry_but_not_account_change(){let later=Duration::from_secs(3600);assert!(!valid_lifetime(false,later,"account-a","account-a"));assert!(valid_lifetime(true,later,"account-a","account-a"));assert!(!valid_lifetime(true,later,"account-a","account-b"));}
 #[test]fn automation_restore_swarm_read_is_exact_and_bounded_before_message_allocation(){
    let Some(dir)=isolated_root("automation_restore_swarm_read_is_exact_and_bounded_before_message_allocation")else{return};let path=dir.join("history.sqlite");
    let conn=crate::swarm_history::open(&path).unwrap();let record=json!({"workspaceId":"w","projectId":"p","rootPath":dir.to_string_lossy(),"agents":[],"tasks":[],"messages":[]});
    conn.execute("INSERT INTO swarms VALUES('p','w',?1,'{}')",params![record.to_string()]).unwrap();conn.execute("INSERT INTO messages(project,workspace,id,payload)VALUES('p','w','m','{\"id\":\"m\",\"content\":\"kept\"}')",[]).unwrap();
    assert_eq!(swarm_read_at(&path,"p","w",&dir.to_string_lossy()).unwrap()["messages"][0]["content"],"kept");assert!(swarm_read_at(&path,"other","w",&dir.to_string_lossy()).is_err());
    conn.execute("INSERT INTO messages(project,workspace,id,payload)VALUES('p','w','large',zeroblob(4194305))",[]).unwrap();assert!(swarm_read_at(&path,"p","w",&dir.to_string_lossy()).unwrap_err().contains("4 MiB"));drop(conn);std::fs::remove_dir_all(dir).unwrap();
 }
 #[test]fn automation_restore_swarm_helper_revision_rechecked_before_start(){
    let Some(dir)=isolated_root("automation_restore_swarm_helper_revision_rechecked_before_start")else{return};let scope=scope_id("workspace");let bin=dir.join(".spalecontest").join("swarms").join(&scope).join("bin");std::fs::create_dir_all(&bin).unwrap();for name in ["sp-mail.cjs","sp-mail","sp-mail.cmd","sp-swarm.cjs","sp-swarm","sp-swarm.cmd","sp-notify.cjs"]{std::fs::write(bin.join(name),"fixture").unwrap();}
    let bound=helper_snapshot(&dir.to_string_lossy(),"workspace",&scope).unwrap();assert!(terminal_environment(&bound,&dir.to_string_lossy()).is_ok());std::fs::write(bin.join("sp-mail.cjs"),"changed").unwrap();assert!(terminal_environment(&bound,&dir.to_string_lossy()).unwrap_err().contains("changed"));assert!(helper_snapshot(&dir.to_string_lossy(),"workspace","../../escape").is_err());std::fs::remove_dir_all(dir).unwrap();
 }
}
