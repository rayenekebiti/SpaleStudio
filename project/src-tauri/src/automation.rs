use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, io::Write, sync::{Arc, Mutex, OnceLock}, time::Duration};
use tauri::Manager;

const MAX_FRAME: usize = 128 * 1024;
const MAX_RESULT: usize = 1024 * 1024;
const LEASE_MS: u64 = 60 * 60 * 1000;
const WAIT_MS: u64 = 2 * 60 * 1000;
type Dispatcher = Arc<dyn Fn(&Value) -> Option<Value> + Send + Sync>;
pub const CATALOG: &str = include_str!("../../src/shared/automation-catalog.json");

fn catalog() -> &'static Value {
    static C: OnceLock<Value> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(CATALOG).expect("automation catalogue"))
}
fn operation(name: &str) -> Option<&'static Value> {
    catalog()["operations"].as_array()?.iter().find(|o| o["name"] == name)
}
fn now() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64 }
fn random() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "Secure randomness unavailable")?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
fn same(a: &str, b: &str) -> bool {
    !a.is_empty() && a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (a,b)| d | (a ^ b)) == 0
}
fn digest(value: &Value) -> String { Sha256::digest(value.to_string().as_bytes()).iter().map(|b|format!("{b:02x}")).collect() }

#[cfg_attr(test, derive(Clone))]
struct Job {
    operation: String, input: Value, hash: String, state: String,
    at: u64, result: Value, native_started: bool, native_review_hash: Option<String>, project_accepted: bool,
}
#[derive(Clone)]
struct InternalTarget { history_key:String, cli:String, label:String, attached_terminal:Option<String> }
struct Session {
    id: String, token: String, pipe: String, name: String, root: String, project: String,
    account_binding: String,
    domains: Vec<String>, mutations: Vec<String>, expires: u64,
    jobs: BTreeMap<String, Job>, recent: Vec<Value>, rate_at: u64, rate: usize,
    connections: usize, stop: tokio::sync::watch::Sender<bool>,
    internal: Option<InternalTarget>,
}
#[derive(Default)]
struct State { session: Option<Session>, enabling: bool, epoch: u64, last_error: Option<String> }
fn state() -> &'static Mutex<State> {
    static S: OnceLock<Mutex<State>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(State::default()))
}
#[derive(Clone)]
struct ProjectAction {session:String,request:String,operation:String,hash:String,at:u64}
fn project_actions()->&'static Mutex<BTreeMap<String,ProjectAction>>{
    static ACTIONS:OnceLock<Mutex<BTreeMap<String,ProjectAction>>>=OnceLock::new();
    ACTIONS.get_or_init(||Mutex::new(BTreeMap::new()))
}
pub fn project_accept(session:&str,request:&str)->Result<Value,String>{
    let mut guard=state().lock().unwrap();prune(&mut guard);
    let s=guard.session.as_mut().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
    let job=s.jobs.get(request).filter(|j|j.state=="running"&&j.operation=="project_restore"&&j.native_started&&!j.project_accepted).ok_or("No unused reviewed project switch receipt")?;
    let review=native_review(&job.operation,&job.input,&s.root,&s.id)?;
    if job.native_review_hash.as_deref()!=Some(digest(&review).as_str()){return Err("Project restore changed after review".into());}
    let action=ProjectAction{session:session.into(),request:request.into(),operation:job.operation.clone(),hash:job.hash.clone(),at:now()};
    let mut actions=project_actions().lock().unwrap();actions.retain(|_,a|now().saturating_sub(a.at)<24*LEASE_MS);
    if actions.len()>=8{return Err("Too many project switches await an audit outcome".into());}
    let id=random()?;record(s,request,&action.operation,&action.hash,"project_switch_accepted")?;
    s.jobs.get_mut(request).unwrap().project_accepted=true;actions.insert(id.clone(),action);
    Ok(json!({"actionId":id,"accepted":true,"revokesOldGrant":true}))
}
pub fn project_finish(action_id:&str,success:bool)->Result<Value,String>{
    let mut actions=project_actions().lock().unwrap();let action=actions.get(action_id).ok_or("Unknown project audit action")?;
    audit(&action.session,&action.request,&action.operation,&action.hash,if success{"project_switch_completed"}else{"project_switch_failed"})?;
    actions.remove(action_id);Ok(json!({"recorded":true,"success":success}))
}

fn audit(session: &str, id: &str, op: &str, hash: &str, status: &str) -> Result<Value, String> {
    let event = json!({"at":now(),"session":session,"requestId":id,"operation":op,"inputHash":hash,"status":status});
    write_audit(event)
}
fn write_audit(event:Value)->Result<Value,String>{
    let root = crate::core::user_data_path();
    std::fs::create_dir_all(&root).map_err(|_| "Automation audit directory unavailable")?;
    append_audit(&root.join("automation-audit.jsonl"),&event)?;
    Ok(event)
}
fn append_audit(path:&std::path::Path,event:&Value)->Result<(),String>{
    static WRITER:Mutex<()>=Mutex::new(());
    let _guard=WRITER.lock().map_err(|_|"Automation audit writer unavailable")?;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)
        .map_err(|_| "Automation audit unavailable; operation refused")?;
    writeln!(file, "{event}").and_then(|_| file.sync_data()).map_err(|_| "Automation audit write failed")?;
    Ok(())
}
fn record(s: &mut Session, id: &str, op: &str, hash: &str, status: &str) -> Result<(), String> {
    let e = audit(&s.id, id, op, hash, status)?;
    s.recent.push(e);
    if s.recent.len() > 50 { s.recent.remove(0); }
    Ok(())
}
fn detach(s: &mut State) -> Option<Session> {
    let session = s.session.take();
    if let Some(session) = &session { let _ = session.stop.send(true); crate::automation_import::revoke_session(&session.id); crate::automation_os::revoke_session(&session.id); crate::automation_floating::revoke_session(&session.id); crate::automation_teleport::revoke_session(&session.id); }
    s.epoch += 1;
    s.enabling = false;
    session
}
fn log_revocation(session: Option<Session>) {
    if let Some(session) = session { let _ = audit(&session.id, "session", "session", "", "revoked"); }
}
fn end(s: &mut State) { log_revocation(detach(s)); }
fn prune(s: &mut State) {
    if s.session.as_ref().is_some_and(|session|!account_matches(&session.account_binding,current_account_binding().as_deref())) {end(s);}
    prune_time(s);
}
fn revoke_expired(s:&mut State,at:u64)->Option<Session>{
    if s.session.as_ref().is_some_and(|v|at>=v.expires){detach(s)}else{None}
}
fn prune_time(s: &mut State) {
    crate::automation_import::prune(now()); crate::automation_os::prune(now());
    crate::automation_teleport::prune();
    log_revocation(revoke_expired(s,now()));
    if let Some(session) = &mut s.session {
        let expired: Vec<_> = session.jobs.iter().filter(|(_,j)| matches!(j.state.as_str(), "queued" | "approval") && now().saturating_sub(j.at) > WAIT_MS).map(|(id,_)| id.clone()).collect();
        for id in expired {
            let j = session.jobs.get_mut(&id).unwrap();
            j.state = "expired".into(); j.input = Value::Null;
            let (op, hash) = (j.operation.clone(), j.hash.clone());
            let _ = record(session, &id, &op, &hash, "expired");
        }
    }
}
pub fn status() -> Value {
    let mut s = state().lock().unwrap(); prune(&mut s);
    let eligibility = json!({"eligible":true,"reason":Value::Null});
    match &s.session {
        None => json!({"enabled":false,"enabling":s.enabling,"error":s.last_error,"eligibility":eligibility}),
        Some(c) => json!({"enabled":true,"sessionId":c.id,"name":c.name,"rootPath":c.root,"projectId":c.project,
            "internalTarget":c.internal.as_ref().map(|t|json!({"historyKey":t.history_key,"cli":t.cli,"label":t.label})),
            "domains":c.domains,"mutations":c.mutations,"expiresAt":c.expires,"connections":c.connections,
            "recent":c.recent,"eligibility":eligibility}),
    }
}
pub fn disable() -> Value { end(&mut state().lock().unwrap()); json!({"enabled":false}) }

fn confirmation(app: &tauri::AppHandle, title: &str, text: &str) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    let p = crate::dialogs::palette();
    let body = format!("<style>p{{white-space:pre-wrap;overflow:auto;max-height:390px;font-size:13px}}</style>{}",
        crate::dialogs::confirm_body(p, title, text, if title=="Automation: android_install_licences_accept"{"Accept these licences"}else{"Allow"}));
    let label = crate::dialogs::show_labeled(app, crate::dialogs::document(p, &body), 640.0, 550.0, "cancel".into(), move |v| { let _ = tx.send(v == "ok"); });
    let answer = rx.recv_timeout(Duration::from_millis(WAIT_MS)).unwrap_or(false);
    if let Some(w) = app.get_webview_window(&label) { let _ = w.close(); }
    answer
}
fn selected(v: &Value, key: &str) -> Result<Vec<String>, String> {
    let values = v[key].as_array().ok_or(format!("{key} must be an array"))?;
    if values.len() > 512 { return Err("Too many grants".into()); }
    values.iter().map(|v| v.as_str().map(String::from).ok_or("Invalid grant".into())).collect()
}
fn lease_minutes(input:&Value)->Result<u64,String>{
    match input.get("durationMinutes") {None=>Ok(60),Some(value)=>match value.as_u64(){Some(minutes @ (5|15|60))=>Ok(minutes),_=>Err("Choose a 5, 15 or 60 minute automation grant".into())}}
}
pub fn enable(app: tauri::AppHandle, input: &Value) -> Result<Value, String> {
    let duration_minutes=lease_minutes(input)?;
    let account_binding=current_account_binding().ok_or("The local profile is unavailable")?;
    let name = input["name"].as_str().filter(|s| !s.trim().is_empty() && s.len() <= 80 && !s.chars().any(char::is_control)).ok_or("Name the approved client")?.to_string();
    let root_input = input["rootPath"].as_str().ok_or("Choose a trusted project root")?;
    if !std::path::Path::new(root_input).is_dir() || !crate::core::is_inside_trusted(root_input) || crate::trust::is_drive_root_or_home(root_input) {
        return Err("Open and trust a specific project folder in SpaleStudio first".into());
    }
    let root = crate::core::real_resolve_public(root_input).to_string_lossy().into_owned();
    let project = input["projectId"].as_str().filter(|s| !s.is_empty() && s.len() <= 128).ok_or("Open a project first")?.to_string();
    if crate::project::current().as_deref() != Some(project.as_str()) {
        return Err("The project changed; reopen Agent Access".into());
    }
    let domains = selected(input, "domains")?;
    let mutations = selected(input, "mutations")?;
    let internal = match input.get("internalHistoryKey").and_then(Value::as_str).filter(|v|!v.is_empty()) {
        None => None,
        Some(key) => {
            let h=crate::terminal_continuity::automation_target(key)?;
            let cli=h["provider"].as_str().filter(|c|matches!(*c,"claude"|"codex")).ok_or("Select an existing Claude or Codex agent history")?;
            check_path(h["cwd"].as_str().ok_or("Agent history has no working folder")?, &root)?;
            if h["latestArchiveId"].as_str().is_none() || h["historyBindingValid"] == false { return Err("Agent history identity cannot be verified".into()); }
            Some(InternalTarget{history_key:key.into(),cli:cli.into(),label:h["title"].as_str().unwrap_or(cli).into(),attached_terminal:None})
        }
    };
    if domains.is_empty() || domains.iter().any(|d| !catalog()["domains"].as_array().unwrap().iter().any(|x| x == d)) { return Err("Select supported feature areas".into()); }
    for name in &mutations {
        let o = operation(name).ok_or("Unknown operation grant")?;
        if o["effect"] != "mutate" || !domains.iter().any(|d| o["domain"] == *d) { return Err("Mutation is outside the selected feature areas".into()); }
        if internal.is_some() && !internal_allowed(o) { return Err("This operation is not supported for an internal Agent Access grant".into()); }
    }
    let epoch = {
        let mut s = state().lock().unwrap(); prune(&mut s);
        if s.session.is_some() || s.enabling { return Err("Stop the current automation session first".into()); }
        s.enabling = true; s.epoch += 1; s.epoch
    };
    let message = format!("Client label (not a verified identity): {name}\nProject folder: {root}\nExpires in {duration_minutes} minutes or when stopped / project or signed-in account changes / account access expires / Studio exits.\n\nRead access to: {}. Selected areas can include app-wide or account-wide Notes, snippets, boards, notifications, Study, history, media, skills, integrations, settings and resource data. Assist includes its retained thread and context. Reports includes cached account inbox and feedback bodies, technical history and pending crash logs, which can contain private text. Account metadata includes identity, trusted folder names and provider-key presence, never key values. Layout reads include workspace owners. Separately approved reads can include private queued commands and fixed installed skill content. These areas are not limited to files in the project folder.\n\nApproved changes: {}\n\nSelected changes marked Allowed for this session run without further prompts. Reads and changes marked Approval every time still ask for each action. Feedback refresh and marking are not exposed by this grant. Automation Swarm launches use normal provider permissions, resolve installed CLIs without installing hooks or MCP configuration, and may execute agent tools, contact providers and incur costs. They do not create folder trust. Approved Assist requests can send retained context and the new prompt to the selected provider and incur costs.\n\nA local Windows named pipe and a temporary bearer token will be created. No network port, persistent credential, or client configuration is created. Any local process holding this token has these permissions. Stop revokes access; work already started is not undone.", domains.join(", "), if mutations.is_empty() { "None (read only)".into() } else { mutations.join(", ") });
    let message=if internal.is_some(){message.replace("Selected changes marked Allowed for this session run without further prompts. Reads and changes marked Approval every time still ask for each action.","Every internal-agent change requires native action confirmation and its individual grant. Reads marked Approval every time also ask before running.")}else{message};
    let message = format!("{message}{}",internal.as_ref().map(|t|format!("\n\nInternal agent: {} ({})\nExact history: {}\nThis grant attaches to one launch attempt of this history in the approved folder. A restart or another attachment requires a new grant, including after a failed launch. The current process is not restarted. Credentials stay in the selected process environment, not prompts or saved configuration, and other app-created agents do not inherit them. Every internal-agent change requires a separate native action confirmation, including changes otherwise marked Allowed for this session. The grant must also select that operation individually. Launches and sends retain the app's existing provider permissions and may incur costs.",t.label,t.cli,t.history_key)).unwrap_or_default());
    if !confirmation(&app, "Enable SpaleStudio automation?", &message) {
        let mut s = state().lock().unwrap(); if s.epoch == epoch { s.enabling = false; }
        return Err("Automation was not enabled".into());
    }
    let result = (|| {
        let id = random()?; let token = random()?;
        let pipe = format!(r"\\.\pipe\spalestudio-automation-{}", id);
        let (stop, _) = tokio::sync::watch::channel(false);
        if internal.is_some() { ensure_helper()?; }
        let session = Session { id: id.clone(), token, pipe: pipe.clone(), name, root, project, domains, mutations, internal, account_binding,
            expires: now() + duration_minutes*60_000, jobs: BTreeMap::new(), recent: Vec::new(), rate_at: now(), rate: 0, connections: 0, stop };
        let mut s = state().lock().unwrap();
        if s.epoch != epoch || !s.enabling { return Err("Enable request was cancelled".into()); }
        if !account_matches(&session.account_binding,current_account_binding().as_deref()) {return Err("The local profile changed during approval; reopen Agent Access".into());}
        if crate::project::current().as_deref() != Some(session.project.as_str()) || !crate::core::is_inside_trusted(&session.root) {
            return Err("The project or folder trust changed during approval".into());
        }
        let _guard = tauri::async_runtime::handle();
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let cancel = session.stop.subscribe(); let expires=session.expires;
        let host = app.clone(); let session_id = id.clone(); let rpc_session = id.clone();
        let dispatch: Dispatcher = Arc::new(move |request| rpc(&host, &rpc_session, request));
        tauri::async_runtime::spawn(async move { serve(dispatch, session_id, pipe, cancel, ready_tx, expires).await; });
        ready_rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "Named pipe did not start")??;
        audit(&id, "session", "session", &digest(input), "enabled")?;
        s.session = Some(session); s.enabling = false; s.last_error = None;
        Ok(json!({"enabled":true}))
    })();
    if result.is_err() { let mut s = state().lock().unwrap(); if s.epoch == epoch { end(&mut s); } }
    result
}
pub fn connection_config() -> Result<Value, String> {
    let mut s = state().lock().unwrap(); prune(&mut s);
    let c = s.session.as_ref().ok_or("Automation is disabled")?;
    if c.internal.is_some() { return Err("Internal access is attached at the selected agent's next launch; its credential cannot be copied".into()); }
    let helper = ensure_helper()?;
    Ok(json!({"command":"node","args":[helper,"mcp"],"env":{"SPALE_AUTOMATION_PIPE":c.pipe,"SPALE_AUTOMATION_TOKEN":c.token}}))
}
fn ensure_helper() -> Result<std::path::PathBuf,String> {
    let root=crate::core::user_data_path(); std::fs::create_dir_all(&root).map_err(|_|"Client directory unavailable")?;
    let helper=root.join("spalestudio-automation.mjs");
    std::fs::write(&helper,include_str!(concat!(env!("OUT_DIR"), "/automation_client.mjs"))).map_err(|_|"Could not write supported client helper")?;
    let config=json!({"mcpServers":{"spalestudio_session":{"command":"node","args":[helper,"mcp"],"env":{"SPALE_AUTOMATION_PIPE":"${SPALE_AUTOMATION_PIPE}","SPALE_AUTOMATION_TOKEN":"${SPALE_AUTOMATION_TOKEN}"}}}});
    std::fs::write(root.join("spalestudio-session-mcp.json"),config.to_string()).map_err(|_|"Could not write client template")?;
    Ok(helper)
}
fn launch_args(cli:&str, helper:&std::path::Path) -> Result<Vec<String>,String> {
    if cli=="claude" { return Ok(vec!["--mcp-config".into(),helper.with_file_name("spalestudio-session-mcp.json").to_string_lossy().into_owned()]); }
    let path=helper.to_string_lossy().replace('\\',"/");
    if cli!="codex" || path.contains(['\'','\r','\n']) { return Err("This agent or helper path does not support per-launch MCP; use an external client".into()); }
    Ok(vec!["-c".into(),"mcp_servers.spalestudio_session.command='node'".into(),"-c".into(),format!("mcp_servers.spalestudio_session.args=['{path}','mcp']"),"-c".into(),"mcp_servers.spalestudio_session.env_vars=['SPALE_AUTOMATION_PIPE','SPALE_AUTOMATION_TOKEN']".into()])
}
fn matches_internal(s:&Session, key:&str, cli:&str) -> bool { s.internal.as_ref().is_some_and(|t|t.history_key==key && t.cli==cli) }
fn unused_internal_attachment(target:&InternalTarget)->Result<(),String>{
    if target.attached_terminal.is_some(){Err("This internal grant has already attached to one launch attempt. Stop it and approve a new grant before restarting or attaching another process".into())}else{Ok(())}
}
fn claim_internal_attachment(target:&mut InternalTarget,terminal:&str)->Result<(),String>{
    unused_internal_attachment(target)?;
    if terminal.is_empty()||terminal.len()>128||terminal.chars().any(char::is_control){return Err("Invalid internal attachment identity".into());}
    target.attached_terminal=Some(terminal.into());Ok(())
}
fn internal_witness(s:&Session)->Result<Value,String>{
    let target=s.internal.as_ref().ok_or("Not an internal grant")?;
    Ok(json!({"grant":{"sessionId":s.id,"historyKey":target.history_key,"cli":target.cli,"rootPath":s.root,"expiresAt":s.expires,"domains":s.domains,"mutations":s.mutations,"attached":target.attached_terminal.is_some()},"args":launch_args(&target.cli,&crate::core::user_data_path().join("spalestudio-automation.mjs"))?}))
}
fn check_attachment_witness(expected:Option<&Value>,current:&Value)->Result<(),String>{
    if expected.is_some_and(|value|value!=current){Err("Internal Agent Access changed after this launch was reviewed; review the launch again".into())}else{Ok(())}
}
pub fn internal_launch_witness(key:&str,cli:&str,cwd:&str)->Result<Value,String>{
    let mut guard=state().lock().unwrap();prune(&mut guard);
    let Some(s)=guard.session.as_ref().filter(|s|matches_internal(s,key,cli))else{return Ok(json!({"grant":null,"args":[]}));};
    if !scope_active(s,&s.project){return Err("Internal Agent Access is no longer permitted".into());}
    check_path(cwd,&s.root)?;internal_witness(s)
}
pub fn internal_launch_args(key:&str, cli:&str) -> Result<Value,String> {
    let mut g=state().lock().unwrap();prune(&mut g);
    let Some(s)=g.session.as_ref().filter(|s|matches_internal(s,key,cli)) else { return Ok(json!([])); };
    if !scope_active(s,&s.project) { return Err("Internal Agent Access has expired or lost permission".into()); }
    unused_internal_attachment(s.internal.as_ref().unwrap())?;
    Ok(json!(launch_args(cli,&crate::core::user_data_path().join("spalestudio-automation.mjs"))?))
}
pub fn internal_spawn(key:&str, cli:&str, cwd:&str, terminal:&str,expected:Option<&Value>) -> Result<(Vec<(String,String)>,Vec<String>),String> {
    let mut g=state().lock().unwrap();prune(&mut g);
    let current=match g.session.as_ref().filter(|s|matches_internal(s,key,cli)){Some(s)=>internal_witness(s)?,None=>json!({"grant":null,"args":[]})};
    check_attachment_witness(expected,&current)?;
    let Some(s)=g.session.as_mut().filter(|s|matches_internal(s,key,cli)) else { return Ok((vec![],vec![])); };
    if !scope_active(s,&s.project) { return Err("Internal Agent Access is no longer permitted".into()); }
    unused_internal_attachment(s.internal.as_ref().unwrap())?;
    check_path(cwd,&s.root)?;
    let helper=ensure_helper()?;let args=launch_args(cli,&helper)?;
    record(s,terminal,"internal_attach",&digest(&json!({"historyKey":key,"cli":cli})),"attached")?;
    claim_internal_attachment(s.internal.as_mut().unwrap(),terminal)?;
    Ok((vec![("SPALE_AUTOMATION_PIPE".into(),s.pipe.clone()),("SPALE_AUTOMATION_TOKEN".into(),s.token.clone()),("SPALE_AUTOMATION_CLIENT".into(),helper.to_string_lossy().into_owned())],args))
}
fn internal_allowed(op:&Value)->bool {
    matches!(op["effect"].as_str(),Some("read"|"mutate"))
}
fn action_confirmation(s:&Session,op:&Value)->bool{op["confirmation"]=="always"||(s.internal.is_some()&&op["effect"]=="mutate")}

pub(crate) fn protected(path: &str) -> bool {
    path.replace('\\', "/").split('/').any(|part| {
        let p = part.trim_end_matches([' ', '.']).to_lowercase();
        [".git", ".ssh", ".gnupg", ".aws", ".azure", ".codex", ".claude", ".agents", ".spalecontest", ".spalecontestswarm", "node_modules"].contains(&p.as_str())
            || p == ".spalecontest-memory-publication.pending"
            || crate::fsgit::path_risk(&p) == "high"
            || p.starts_with(".env") || p.ends_with(".pem") || p.ends_with(".key") || p.ends_with(".pfx")
            || p.contains("credentials") || p == "secure.enc" || p == "mcp.json" || p == ".mcp.json"
    })
}
fn invalid_windows_component(part: &str) -> bool {
    if part.is_empty() || matches!(part, "." | "..") { return false; }
    if part.ends_with([' ', '.']) || part.chars().any(|c| c.is_control() || "<>\"|?*".contains(c)) { return true; }
    let stem = part.split('.').next().unwrap_or("").trim_end_matches(' ').to_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$")
        || ["COM", "LPT"].iter().any(|prefix| stem.strip_prefix(*prefix).is_some_and(|n| matches!(n, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")))
}
pub(crate) fn check_path(path: &str, root: &str) -> Result<(), String> {
    let normalized=path.replace('\\', "/");
    if !std::path::Path::new(path).is_absolute() || path.contains('\0') || normalized.starts_with("//")
        || path.get(2..).is_some_and(|s| s.contains(':')) || normalized.split('/').any(invalid_windows_component)
        || protected(path) { return Err("Protected or invalid project path".into()); }
    let resolved = crate::core::real_resolve_public(path);
    if protected(&resolved.to_string_lossy()) || !crate::core::contains_public(std::path::Path::new(root), &resolved) || !crate::core::is_inside_trusted(path) {
        return Err("Path is outside the approved trusted project".into());
    }
    Ok(())
}
pub(crate) fn check_tree(path: &str, root: &str) -> Result<(), String> {
    check_path(path, root)?;
    if crate::core::real_resolve_public(path) == crate::core::real_resolve_public(root) { return Err("Cannot move, copy or delete the approved root".into()); }
    let mut pending = vec![std::path::PathBuf::from(path)]; let mut seen = 0;
    while let Some(p) = pending.pop() {
        seen += 1; if seen > 5000 { return Err("Tree exceeds the 5000-entry automation limit".into()); }
        check_path(&p.to_string_lossy(), root)?;
        let m = std::fs::symlink_metadata(&p).map_err(|_| "File is unavailable")?;
        #[cfg(windows)] { use std::os::windows::fs::MetadataExt; if m.file_attributes() & 0x400 != 0 { return Err("Linked files and junctions require manual file operations".into()); } }
        if m.file_type().is_symlink() { return Err("Linked files require manual file operations".into()); }
        if m.is_dir() { for entry in std::fs::read_dir(p).map_err(|_| "Cannot inspect folder")? { pending.push(entry.map_err(|_| "Cannot inspect entry")?.path()); } }
    }
    Ok(())
}
fn validate(schema: &Value, value: &Value, root: &str, field: &str) -> Result<(), String> {
    let bad = || format!("Invalid input: {field}");
    if let Some(choices) = schema["oneOf"].as_array() {
        return if choices.iter().filter(|s| validate(s,value,root,field).is_ok()).count() == 1 { Ok(()) } else { Err(bad()) };
    }
    if let Some(values) = schema["enum"].as_array() { if !values.contains(value) { return Err(bad()); } }
    match schema["type"].as_str() {
        Some("object") => {
            let o = value.as_object().ok_or_else(bad)?;
            let props = schema["properties"].as_object().ok_or_else(bad)?;
            if o.keys().any(|k| !props.contains_key(k)) { return Err(format!("Unknown input property in {field}")); }
            for key in schema["required"].as_array().into_iter().flatten() { if !o.contains_key(key.as_str().unwrap_or("")) { return Err(format!("Missing input in {field}: {key}")); } }
            for (key, v) in o { validate(&props[key], v, root, &format!("{field}.{key}"))?; }
        }
        Some("array") => {
            let a = value.as_array().ok_or_else(bad)?;
            if a.len() < schema["minItems"].as_u64().unwrap_or(0) as usize || a.len() > schema["maxItems"].as_u64().unwrap_or(100) as usize { return Err(bad()); }
            if schema["uniqueItems"]==true && a.iter().enumerate().any(|(i,v)|a[..i].contains(v)){return Err(bad());}
            for v in a { validate(&schema["items"], v, root, field)?; }
        }
        Some("string") => {
            let t = value.as_str().ok_or_else(bad)?;
            if t.chars().count() < schema["minLength"].as_u64().unwrap_or(0) as usize || t.len() > schema["maxLength"].as_u64().unwrap_or(64000) as usize
                || t.chars().any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t') { return Err(bad()); }
            if let Some(pattern)=schema["pattern"].as_str(){
                let expression=regex::Regex::new(pattern).map_err(|_|"Invalid supported input pattern")?;
                if !expression.is_match(t){return Err(bad());}
            }
            if schema["x-project-path"] == true { check_path(t, root)?; }
            if schema["x-android-device"] == true && (!crate::android::valid_device_id(t) || t.starts_with('-')) { return Err("Invalid exact Android device identity".into()); }
            if schema["x-android-package"] == true && (!crate::android::valid_package(t) || t.contains('/')) { return Err("Select an exact Android package ID".into()); }
            if schema["x-android-remote"] == true || schema["x-android-write"] == true { crate::automation_android::remote_path(t,schema["x-android-write"] == true)?; if protected(t) { return Err("Protected device path".into()); } }
            if schema["x-android-text"] == true && (t.chars().any(char::is_control) || t.contains("%s")) { return Err("ADB text input requires a single line without its reserved %s escape; use key events for control keys".into()); }
            if schema["x-tree-path"] == true { check_tree(t, root)?; }
            if schema["x-git-path"] == true && t.contains(['*','?','[',']']) { return Err("Git paths must be literal filenames".into()); }
            if schema["x-git-ref"] == true && (t.starts_with('-') || t.starts_with('/') || t.ends_with('/') || t.contains("..") || t.contains("@{") || t.ends_with(".lock") || !t.chars().all(|c| c.is_ascii_alphanumeric() || "._/-".contains(c))) { return Err("Invalid Git reference".into()); }
            if schema["x-web-url"] == true { let u=url::Url::parse(t).map_err(|_| "Invalid URL")?; if !matches!(u.scheme(),"http"|"https") || !u.username().is_empty() || u.password().is_some() { return Err("Only HTTP(S) URLs without credentials are allowed".into()); } }
            if schema["x-file-name"] == true && (protected(t) || t.contains(['/', '\\', ':']) || t == "." || t == ".." || invalid_windows_component(t)) { return Err("Protected or invalid file name".into()); }
        }
        Some("integer") => { let n = value.as_i64().ok_or_else(bad)?; if n < schema["minimum"].as_i64().unwrap_or(0) || n > schema["maximum"].as_i64().unwrap_or(i64::MAX) { return Err(bad()); } }
        Some("boolean") => { if !value.is_boolean() { return Err(bad()); } }
        Some("null") => { if !value.is_null() { return Err(bad()); } }
        _ => return Err("Unsupported schema (fail closed)".into()),
    }
    Ok(())
}
fn validate_operation(op: &Value, input: &Value, root: &str, _session: &str) -> Result<(), String> {
    validate(&op["inputSchema"], input, root, "arguments")?;
    if op["name"]=="swarm_create" { wsl_swarm_review(input,root)?; }
    if op["name"]=="space_open" { crate::automation_projects::space_review(input,root,&crate::project::current().ok_or("Open a project first")?)?; }
    if op["name"]=="android_build_config_update" {if let Some(path)=input["changes"]["outputDir"].as_str().filter(|p|!p.is_empty()){check_path(path,root)?;}}
    if crate::automation_import::handles(op["name"].as_str().unwrap_or("")) { crate::automation_import::validate(op["name"].as_str().unwrap(),input,root)?; }
    if op["domain"]=="android" && op["effect"]=="mutate" && input["device"].is_string() && !native_handles(op["name"].as_str().unwrap()) {
        let snapshot=crate::automation_android::device_snapshot(input["device"].as_str().unwrap())?;
        if input["expectedDeviceRevision"]!=snapshot["revision"] { return Err("Android device changed; request android_device_snapshot again".into()); }
    }
    if matches!(op["name"].as_str(),Some("runner_targets"|"runner_plan"|"runner_start")) {
        let path=input["path"].as_str().ok_or("Run folder required")?;
        if input["target"]["kind"]=="android" {
            let module=input["target"]["module"].as_str().ok_or("Missing Android module")?;
            let directory=std::path::Path::new(path).join(module);
            check_path(&directory.to_string_lossy(),root)?;
            for name in ["build.gradle","build.gradle.kts"] {check_path(&directory.join(name).to_string_lossy(),root)?;}
            let build=directory.join("build");check_path(&build.to_string_lossy(),root)?;
            if build.exists(){check_tree(&build.to_string_lossy(),root)?;}
        }
        for marker in crate::automation_runner::MARKERS { check_path(&std::path::Path::new(path).join(marker).to_string_lossy(),root)?; }
        check_path(&std::path::Path::new(path).join(".spale_build").to_string_lossy(),root)?;
        if op["name"]!="runner_targets" {
            let plan=crate::automation_runner::plan(input)?;
            for dir in plan["outputDirectories"].as_array().into_iter().flatten().filter_map(Value::as_str) { check_path(dir,root)?; }
            if op["name"]=="runner_start" && input["expectedRevision"]!=plan["revision"] { return Err("Run target or inputs changed; request runner_plan and review it again".into()); }
        }
    }
    if matches!(op["name"].as_str(),Some("memory_keep"|"memory_recall")) {
        let hub=crate::memjournal::resolve_hub(input["path"].as_str().unwrap()).ok_or("No project memory hub")?;
        check_path(&hub,root)?;
    }
    if op["domain"] == "routines" && op["effect"] == "mutate" {
        let list=crate::routines::list();
        if input["expectedRevision"] != list["revision"] { return Err("Routines changed; read the current list".into()); }
        if matches!(op["name"].as_str(),Some("routine_enabled"|"routine_run")) {
            let row=list["routines"].as_array().and_then(|rows|rows.iter().find(|r|r["id"]==input["id"])).ok_or("Routine no longer exists")?;
            let definition=json!({"name":row["name"],"prompt":row["prompt"],"cadence":row["cadence"],"target":row["target"]});
            if input["routine"] != definition { return Err("Routine definition changed; review the exact saved definition".into()); }
        }
    }
    if op["domain"] == "git" && !matches!(op["name"].as_str(),Some("git_init"|"git_clone"|"git_repository_candidates")) && !crate::automation_files_git::owns_review(op["name"].as_str().unwrap_or("")) {
        let path=input["path"].as_str().ok_or("Repository path is required")?;
        let info=crate::fsgit::discover_repository(path);
        let actual=info["repoRoot"].as_str().ok_or("Not a Git repository")?;
        check_path(actual,root)?;
        for path in input["files"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if !crate::core::contains_public(std::path::Path::new(actual), &crate::core::real_resolve_public(path)) { return Err("File is outside this repository".into()); }
        }
        if let Some(expected)=input["expectedRevision"].as_str() {
            if crate::fsgit::automation_state(path)?["revision"] != expected { return Err("Repository changed; request git_snapshot and review it again".into()); }
        }
    }
    Ok(())
}
fn wsl_swarm_review(input:&Value,root:&str)->Result<Value,String>{
    let mut plans=Vec::new();
    for agent in input["agents"].as_array().into_iter().flatten(){
        if let Some(id)=agent["wslPlanId"].as_str(){
            if agent["launchMode"].as_str().is_some_and(|mode|mode!="normal"){
                return Err("WSL automation supports only normal launch mode; provider plan mode is not silently substituted".into());
            }
            if agent["serviceTier"].as_str().is_some_and(|tier|!tier.is_empty()){
                return Err("WSL automation has no reviewed service-tier override; omit serviceTier".into());
            }
            let plan=crate::automation_wsl::read_plan(id)?;
            let path=plan["path"].as_str().ok_or("WSL plan has no project path")?;
            check_path(path,root)?;
            let requested=input["rootPath"].as_str().ok_or("Swarm project path required")?;
            if crate::core::real_resolve_public(path)!=crate::core::real_resolve_public(requested)||plan["provider"]!=agent["agentType"]{
                return Err("WSL plan must match this exact Swarm project and provider".into());
            }
            plans.push(json!({"agent":agent,"plan":plan}));
        }
    }
    Ok(json!({"wslLaunches":plans}))
}
fn account_binding_for(user:Option<i64>)->String{
    digest(&json!({"localUser":user}))
}
pub(crate) fn current_account_binding()->Option<String>{
    Some(account_binding_for(crate::data::current_user_id_existing().ok()?))
}
fn account_matches(expected:&str,current:Option<&str>)->bool{!expected.is_empty()&&current.is_some_and(|current|current==expected)}
fn receipt(id: &str, j: &Job) -> Value { json!({"requestId":id,"operation":j.operation,"status":j.state,"result":j.result}) }
fn permitted(s: &Session, op: &Value) -> bool {
    (s.internal.is_none() || internal_allowed(op)) && s.domains.iter().any(|d| op["domain"] == *d) && (op["effect"] == "read" || s.mutations.iter().any(|n| op["name"] == *n))
}
fn retry_receipt(s: &Session, id: &str, hash: &str) -> Result<Option<Value>,String> {
    match s.jobs.get(id) { Some(job) if job.hash == hash => Ok(Some(receipt(id,job))), Some(_) => Err("requestId already belongs to different input".into()), None => Ok(None) }
}
fn tools_for(s: &Session) -> Value {
    let mut tools: Vec<Value> = catalog()["operations"].as_array().unwrap().iter()
        .filter(|o| permitted(s,o))
        .map(|o| {
            let mut schema = o["inputSchema"].clone();
            schema["properties"]["requestId"] = json!({"type":"string","minLength":1,"maxLength":80,"description":"Unique retry key. Reuse with identical input to recover a receipt without executing twice."});
            schema["required"].as_array_mut().unwrap().push(json!("requestId"));
            json!({"name":o["name"],"description":format!("{} Returns a job receipt; poll automation_result until complete. {}",o["description"].as_str().unwrap(), if action_confirmation(s,o) {"Requires native action confirmation."} else {""}),"inputSchema":schema,
                "annotations":{"readOnlyHint":o["effect"] == "read","destructiveHint":o["effect"] == "mutate","idempotentHint":true,"openWorldHint":true}})
        }).collect();
    tools.push(json!({"name":"automation_result","description":"Get a job receipt by retry key. Does not repeat the operation.","inputSchema":{"type":"object","properties":{"requestId":{"type":"string","maxLength":80}},"required":["requestId"],"additionalProperties":false},"annotations":{"readOnlyHint":true,"openWorldHint":false}}));
    json!({"tools":tools})
}

fn receipt_capacity(session:&Session,name:&str)->bool {
    let chunk=name=="file_import_chunk";
    session.jobs.values().filter(|j|(j.operation=="file_import_chunk")==chunk).count()<if chunk{4096}else{256}
        && session.jobs.values().filter(|j|matches!(j.state.as_str(),"queued"|"approval"|"running")).count()<8
}
fn submit(app: &tauri::AppHandle, session_id: &str, name: &str, args: &Value) -> Result<Value, String> {
    let op = operation(name).ok_or("Unsupported operation")?;
    let mut input = args.as_object().ok_or("Arguments must be an object")?.clone();
    let id = input.remove("requestId").and_then(|v| v.as_str().map(String::from)).ok_or("requestId is required")?;
    if id.is_empty() || id.len() > 80 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || b"_-.:".contains(&c)) { return Err("Invalid requestId".into()); }
    let input = Value::Object(input); let hash = digest(&json!({"operation":name,"input":input}));
    let (confirm,root,project)={
        let mut guard = state().lock().unwrap(); prune(&mut guard);
        let s = guard.session.as_ref().filter(|s| s.id == session_id&&scope_active(s,&s.project)).ok_or("Session revoked")?;
        if !permitted(s,op) { return Err("Operation not granted for this session".into()); }
        if let Some(receipt) = retry_receipt(s,&id,&hash)? { return Ok(receipt); }
        (action_confirmation(s,op),s.root.clone(),s.project.clone())
    };
    let mut review=Value::Null;
    validate_operation(op, &input, &root, session_id)?;
        if confirm && op["domain"]=="git" && !matches!(name,"git_init"|"git_clone"|"git_repository_candidates") && !crate::automation_files_git::owns_review(name) { review=crate::fsgit::automation_state(input["path"].as_str().unwrap())?; }
        if name=="runner_start" { review=crate::automation_runner::plan(&input)?; }
        if name=="space_open" { review=crate::automation_projects::space_review(&input,&root,&project)?; }
        if name=="swarm_create" { review=wsl_swarm_review(&input,&root)?; }
        if op["domain"]=="android" && input["device"].is_string() { review=crate::automation_android::device_snapshot(input["device"].as_str().unwrap())?; }
        let native_review_hash=if native_handles(name)&&(op["effect"]=="mutate"||confirm) {review=native_review(name,&input,&root,session_id)?;Some(digest(&review))}else{None};
        if name == "browser_navigate" { let url = url::Url::parse(input["url"].as_str().unwrap()).map_err(|_| "Invalid URL")?; if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() { return Err("Only HTTP(S) without URL credentials is supported".into()); } }
    {
        let mut guard=state().lock().unwrap();prune(&mut guard);
        let s=guard.session.as_mut().filter(|s|s.id==session_id&&s.root==root&&s.project==project&&scope_active(s,&project)).ok_or("Session or project changed during operation review")?;
        if !permitted(s,op)||action_confirmation(s,op)!=confirm{return Err("Operation permission changed during review".into());}
        if let Some(receipt)=retry_receipt(s,&id,&hash)?{return Ok(receipt);}
        if !receipt_capacity(s,name) { return Err("Session queue or receipt limit reached; stop and reconnect".into()); }
        if confirm && s.jobs.values().any(|j| j.state == "approval") { return Err("Another action is awaiting confirmation".into()); }
        record(s, &id, name, &hash, if confirm { "approval" } else { "queued" })?;
        s.jobs.insert(id.clone(), Job { operation:name.into(), input:input.clone(), hash, state:if confirm { "approval" } else { "queued" }.into(), at:now(), result:Value::Null, native_started:false,native_review_hash,project_accepted:false });
    }
    if confirm {
        let app = app.clone(); let sid = session_id.to_string(); let key = id.clone(); let name = name.to_string();
        std::thread::spawn(move || {
            let approved = confirmation(&app, &format!("Automation: {name}"), &format!("{}\n\nExact arguments:\n{}\n\nCurrent reviewed state:\n{}",operation(&name).unwrap()["description"].as_str().unwrap(),serde_json::to_string_pretty(&input).unwrap(),serde_json::to_string_pretty(&review).unwrap()));
            let mut guard = state().lock().unwrap(); prune(&mut guard);
            if let Some(s) = guard.session.as_mut().filter(|s| s.id == sid) {
                let Some(j) = s.jobs.get(&key).filter(|j| j.state == "approval") else { return; };
                let hash = j.hash.clone();
                let next = if approved { "queued" } else { "denied" };
                let recorded = record(s, &key, &name, &hash, next).is_ok();
                let j = s.jobs.get_mut(&key).unwrap(); j.state = if recorded { next } else { "failed" }.into();
                if !approved || !recorded { j.input = Value::Null; }
            }
        });
    }
    let guard = state().lock().unwrap();
    let s = guard.session.as_ref().filter(|s| s.id == session_id).ok_or("Session revoked")?;
    Ok(receipt(&id, &s.jobs[&id]))
}

pub fn take(project: &str) -> Result<Value, String> {
    let mut guard = state().lock().unwrap(); prune(&mut guard);
    if guard.session.as_ref().is_some_and(|s| !scope_active(s, project)) { end(&mut guard); return Ok(Value::Null); }
    let Some(s) = guard.session.as_mut() else { return Ok(Value::Null); };
    let Some(id) = s.jobs.iter().find(|(_,j)| j.state == "queued").map(|(id,_)| id.clone()) else { return Ok(Value::Null); };
    let j = &s.jobs[&id]; let op = operation(&j.operation).ok_or("Unknown operation")?;
    let auth = validate_operation(op, &j.input, &s.root, &s.id);
    let (name, hash) = (j.operation.clone(), j.hash.clone());
    if let Err(error) = auth {
        record(s, &id, &name, &hash, "denied")?;
        let j = s.jobs.get_mut(&id).unwrap(); j.state = "denied".into(); j.input = Value::Null; j.result = json!({"error":error});
        return Ok(Value::Null);
    }
    record(s, &id, &name, &hash, "running")?;
    let j = s.jobs.get_mut(&id).unwrap(); j.state = "running".into();
    Ok(json!({"sessionId":s.id,"requestId":id,"operation":name,"input":j.input,"projectId":s.project,"rootPath":s.root}))
}
pub fn still_active(session: &str, project: &str) -> bool {
    let mut guard = state().lock().unwrap(); prune(&mut guard);
    if guard.session.as_ref().is_some_and(|s| !scope_active(s, project)) { end(&mut guard); }
    guard.session.as_ref().is_some_and(|s| s.id == session && s.project == project)
}
pub fn check_job_paths(session:&str,request:&str,paths:&Value)->Result<Value,String> {
    let mut guard=state().lock().unwrap();prune(&mut guard);
    let s=guard.session.as_ref().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
    if !s.jobs.get(request).is_some_and(|j|j.state=="running"){return Err("No active scope-check receipt".into());}
    let paths=paths.as_array().filter(|p|p.len()<=100).ok_or("Scope check requires at most 100 paths")?;
    for path in paths {check_path(path.as_str().ok_or("Invalid scope-check path")?,&s.root)?;}
    Ok(json!(true))
}
pub(crate) fn floating_job(session:&str,request:&str,claim:bool)->Result<Value,String>{
    let mut guard=state().lock().unwrap();prune(&mut guard);
    let s=guard.session.as_mut().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
    let j=s.jobs.get(request).filter(|j|j.state=="running"&&crate::automation_floating::supported(&j.operation)).ok_or("No running detached content receipt")?;
    if !permitted(s,operation(&j.operation).ok_or("Unknown detached operation")?){return Err("Detached operation is outside this grant".into());}
    if claim&&j.native_started{return Err("This detached receipt was already dispatched; inspect its result instead of replaying it".into());}
    let result=json!({"sessionId":s.id,"requestId":request,"operation":j.operation,"input":j.input,"projectId":s.project,"rootPath":s.root});
    if claim{let operation=j.operation.clone();let hash=j.hash.clone();record(s,request,&operation,&hash,"detached_accepted")?;s.jobs.get_mut(request).unwrap().native_started=true;}
    Ok(result)
}
pub(crate) fn floating_owner_scope()->Value {crate::automation_floating::owner_scope()}
pub fn note_editor_save(session:&str,request:&str,id:i64,draft:&Value,loaded:&Value)->Result<Value,String>{
    let hash={
        let mut guard=state().lock().unwrap();prune(&mut guard);
        let s=guard.session.as_mut().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
        let j=s.jobs.get(request).filter(|j|j.state=="running"&&!j.native_started&&j.operation=="note_editor_save"&&j.input["id"]==id).ok_or("No unused Note save receipt for this exact note")?;
        validate_operation(operation(&j.operation).ok_or("Unknown Note save operation")?,&j.input,&s.root,&s.id)?;
        let hash=j.hash.clone();record(s,request,"note_editor_save",&hash,"note_save_accepted")?;s.jobs.get_mut(request).unwrap().native_started=true;hash
    };
    let result=(||{let captured=crate::notes::automation::snapshot(id)?;let note=crate::notes::automation::save(&captured,draft,loaded)?;Ok(json!({"ok":true,"note":note}))})();
    audit(session,request,"note_editor_save",&hash,if result.is_ok(){"note_save_completed"}else{"note_save_failed"}).map_err(|_|"Note action finished but its outcome audit failed; inspect before retrying")?;
    result
}
pub fn memory_editor_save(session:&str,request:&str,path:&str,draft:&Value,loaded:&Value)->Result<Value,String>{
    let (root,name,hash)={
        let mut guard=state().lock().unwrap();prune(&mut guard);
        let s=guard.session.as_mut().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
        let j=s.jobs.get(request).filter(|j|j.state=="running"&&!j.native_started&&matches!(j.operation.as_str(),"memory_save"|"memory_editor_save")).ok_or("No unused Memory save receipt")?;
        validate_operation(operation(&j.operation).ok_or("Unknown Memory save operation")?,&j.input,&s.root,&s.id)?;
        if j.input["path"]!=path{return Err("The Memory save path differs from its receipt".into());}
        if j.operation=="memory_save" && *draft!=json!({"title":j.input["title"],"body":j.input["content"]}){return Err("The Memory save draft differs from its receipt".into());}
        if j.operation=="memory_editor_save"&&loaded.is_null(){return Err("The editor must provide its loaded Memory baseline".into());}
        let(root,name,hash)=(s.root.clone(),j.operation.clone(),j.hash.clone());
        record(s,request,&name,&hash,"memory_save_accepted")?;s.jobs.get_mut(request).unwrap().native_started=true;
        (root,name,hash)
    };
    let result=crate::memvault::automation_save::save(&root,path,draft,(!loaded.is_null()).then_some(loaded));
    audit(session,request,&name,&hash,if result.as_ref().is_ok_and(|v|v["ok"]==true){"memory_save_completed"}else{"memory_save_failed"}).map_err(|_|"Memory action finished but its outcome audit failed; inspect before retrying")?;
    result
}
pub(crate) fn floating_outcome(job:&Value,success:bool)->Result<(),String>{
    let field=|key:&str|job[key].as_str().ok_or("Missing detached audit identity");
    audit(field("sessionId")?,field("requestId")?,field("operation")?,&digest(&json!({"operation":job["operation"],"input":job["input"]})),if success{"detached_completed"}else{"detached_failed"})?;
    Ok(())
}
pub fn restore_views_prepare(session:&str,request:&str,browser:&Value)->Result<Value,String>{
    let mut guard=state().lock().unwrap();prune(&mut guard);
    let s=guard.session.as_ref().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
    let job=s.jobs.get(request).filter(|j|j.state=="running"&&j.native_started&&matches!(j.operation.as_str(),"space_restore_plan"|"project_restore_plan")).ok_or("No consumed restore-plan receipt")?;
    crate::automation_projects::views::prepare(&job.operation,&job.input,&s.root,browser)
}
pub fn pair_interjection_plan(session:&str,request:&str,pair:&Value,terms:&Arc<crate::term::Terminals>)->Result<Value,String>{
    let mut guard=state().lock().unwrap();prune(&mut guard);
    let s=guard.session.as_ref().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
    let job=s.jobs.get(request).filter(|j|j.state=="running"&&!j.native_started&&j.operation=="pair_interjection_plan").ok_or("No unused Pair plan receipt")?;
    validate_operation(operation(&job.operation).ok_or("Unknown Pair operation")?,&job.input,&s.root,&s.id)?;
    if job.input["workspaceId"]!=pair["workspaceId"]{return Err("Pair owner differs from the requested workspace".into());}
    crate::automation_pair_interjection::create_plan(session,&s.root,&s.project,pair,terms)
}
pub fn pair_interjection_bind(session:&str,request:&str,pair:&Value,screens:&Value)->Result<Value,String>{
    let mut guard=state().lock().unwrap();prune(&mut guard);
    let s=guard.session.as_ref().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
    let job=s.jobs.get(request).filter(|j|j.operation=="pair_interject").ok_or("No Pair interjection receipt")?;
    validate_operation(operation(&job.operation).ok_or("Unknown Pair operation")?,&job.input,&s.root,&s.id)?;
    let review=native_review(&job.operation,&job.input,&s.root,&s.id)?;check_native_receipt(job,Some(&review))?;
    crate::automation_pair_interjection::bind(session,request,&job.input,pair,screens,&s.root)
}
pub fn terminal_transfer_source(session:&str,request:&str,terms:&Arc<crate::term::Terminals>)->Result<Value,String>{
    let mut guard=state().lock().unwrap();prune(&mut guard);
    let s=guard.session.as_ref().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
    let job=s.jobs.get(request).filter(|j|j.operation=="terminal_transfer_apply").ok_or("No terminal transfer receipt")?;
    validate_operation(operation(&job.operation).ok_or("Unknown terminal transfer operation")?,&job.input,&s.root,&s.id)?;
    let review=native_review(&job.operation,&job.input,&s.root,&s.id)?;check_native_receipt(job,Some(&review))?;
    crate::automation_terminal_transfer::source(&job.input,&s.root,terms)
}
pub fn terminal_insert_plan(session:&str,request:&str,terms:&Arc<crate::term::Terminals>)->Result<Value,String>{
    let(name,input,root,project,hash)={
        let mut guard=state().lock().unwrap();prune(&mut guard);
        let s=guard.session.as_ref().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
        let job=s.jobs.get(request).filter(|j|matches!(j.operation.as_str(),"browser_capture_insert_plan"|"skill_paste_plan")).ok_or("No selected-source paste plan receipt")?;
        check_native_receipt(job,None)?;
        (job.operation.clone(),job.input.clone(),s.root.clone(),s.project.clone(),job.hash.clone())
    };
    validate_operation(operation(&name).ok_or("Unknown paste plan")?,&input,&root,session)?;
    let review=native_review(&name,&input,&root,session)?;
    {
        let mut guard=state().lock().unwrap();prune(&mut guard);
        let s=guard.session.as_mut().filter(|s|s.id==session&&s.root==root&&s.project==project&&scope_active(s,&project)).ok_or("Paste plan session changed")?;
        let job=s.jobs.get(request).filter(|j|j.operation==name&&j.hash==hash).ok_or("Paste plan receipt changed")?;
        check_native_receipt(job,Some(&review))?;
        record(s,request,&name,&hash,"native_accepted")?;s.jobs.get_mut(request).unwrap().native_started=true;
    }
    crate::automation_terminal_insert::create_plan(&name,&input,session,&root,&project,terms,&review)
}
pub fn terminal_insert_bind(session:&str,request:&str,screen:&Value)->Result<Value,String>{
    let(name,input,root,hash)={
        let mut guard=state().lock().unwrap();prune(&mut guard);
        let s=guard.session.as_ref().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
        let job=s.jobs.get(request).filter(|j|matches!(j.operation.as_str(),"browser_capture_insert"|"skill_paste")).ok_or("No selected-source paste receipt")?;
        check_native_receipt(job,None)?;
        (job.operation.clone(),job.input.clone(),s.root.clone(),job.hash.clone())
    };
    validate_operation(operation(&name).ok_or("Unknown paste action")?,&input,&root,session)?;
    let review=native_review(&name,&input,&root,session)?;
    {
        let mut guard=state().lock().unwrap();prune(&mut guard);
        let s=guard.session.as_ref().filter(|s|s.id==session&&s.root==root&&scope_active(s,&s.project)).ok_or("Paste session changed")?;
        let job=s.jobs.get(request).filter(|j|j.operation==name&&j.hash==hash).ok_or("Paste receipt changed")?;
        check_native_receipt(job,Some(&review))?;
    }
    crate::automation_terminal_insert::bind(session,request,&input,screen,&root)
}
fn native_handles(name:&str)->bool {
    crate::automation_android::handles(name)
    || crate::automation_files_git::handles(name)
    || crate::automation_browser::handles(name)
    || crate::automation_history::handles(name)
    || crate::automation_content::handles(name)
    || crate::automation_import::handles(name)
    || crate::automation_artifacts::handles(name)
    || crate::automation_runner_controls::handles(name)
    || crate::automation_projects::handles(name)
    || crate::automation_os::handles(name)
    || crate::automation_global_settings::handles(name)
    || crate::automation_android_setup::handles(name)
    || crate::automation_wsl::handles(name)
    || crate::automation_game_mode::handles(name)
    || crate::automation_ai_model::handles(name)
    || crate::automation_setup_metadata::handles(name)
    || crate::automation_explorer::handles(name)
    || crate::automation_skills_local::handles(name)
    || crate::automation_android_disconnect::handles(name)
    || crate::automation_android_avds::handles(name)
    || crate::automation_pair_interjection::handles(name)
    || crate::automation_terminal_transfer::handles(name)
    || crate::automation_teleport::handles(name)
    || crate::mcp::automation::handles(name)
    || crate::mcp::automation::probe::handles(name)
    || crate::automation_host_settings::handles(name)
    || crate::automation_android_install::handles(name)
    || crate::automation_chat_folder::handles(name)
    || crate::automation_setup_path::handles(name)
    || crate::automation_provider_settings::handles(name)
    || crate::automation_cli_install::handles(name)
    || crate::automation_android_signing::handles(name)
    || crate::automation_admin_console::handles(name)
    || crate::automation_profile_logs::handles(name)
    || crate::automation_terminal_insert::handles(name)
    || crate::automation_adb::wifi::handles(name)
    || crate::addons_hooks::automation::handles(name)
}
fn native_review(name:&str,input:&Value,root:&str,session:&str)->Result<Value,String> {
    if crate::automation_android::handles(name){crate::automation_android::preflight(name,input,root)}
    else if crate::automation_files_git::handles(name){crate::automation_files_git::preflight(name,input,root)}
    else if crate::automation_browser::handles(name){crate::automation_browser::preflight(name,input,root)}
    else if crate::automation_history::handles(name){crate::automation_history::preflight(name,input,root)}
    else if crate::automation_content::handles(name){crate::automation_content::preflight(name,input,root)}
    else if crate::automation_import::handles(name){crate::automation_import::preflight(session,name,input,root)}
    else if crate::automation_os::handles(name){crate::automation_os::preflight(session,name,input,root)}
    else if crate::automation_artifacts::handles(name){crate::automation_artifacts::preflight(name,input,root)}
    else if crate::automation_runner_controls::handles(name){crate::automation_runner_controls::preflight(name,input,root)}
    else if crate::automation_projects::handles(name){crate::automation_projects::preflight(name,input,root)}
    else if crate::automation_global_settings::handles(name){crate::automation_global_settings::preflight(name,input)}
    else if crate::automation_android_setup::handles(name){crate::automation_android_setup::review(name,input,root)}
    else if crate::automation_wsl::handles(name){crate::automation_wsl::preflight(name,input,root)}
    else if crate::automation_game_mode::handles(name){crate::automation_game_mode::preflight(name,input)}
    else if crate::automation_ai_model::handles(name){crate::automation_ai_model::preflight(name,input)}
    else if crate::automation_setup_metadata::handles(name){crate::automation_setup_metadata::preflight(name,input)}
    else if crate::automation_explorer::handles(name){crate::automation_explorer::preflight(name,input,root)}
    else if crate::automation_skills_local::handles(name){crate::automation_skills_local::preflight(name,input,root)}
    else if crate::automation_android_disconnect::handles(name){crate::automation_android_disconnect::preflight(name,input,root)}
    else if crate::automation_android_avds::handles(name){crate::automation_android_avds::preflight(name,input)}
    else if crate::automation_pair_interjection::handles(name){crate::automation_pair_interjection::preflight(name,input,root,session)}
    else if crate::automation_terminal_transfer::handles(name){crate::automation_terminal_transfer::preflight(name,input,root)}
    else if crate::automation_teleport::handles(name){crate::automation_teleport::preflight(name,input,root)}
    else if crate::mcp::automation::handles(name){crate::mcp::automation::preflight(name,input,root)}
    else if crate::mcp::automation::probe::handles(name){crate::mcp::automation::probe::preflight(name,input,root)}
    else if crate::automation_host_settings::handles(name){crate::automation_host_settings::preflight(name,input,root)}
    else if crate::automation_android_install::handles(name){crate::automation_android_install::preflight(name,input,root)}
    else if crate::automation_chat_folder::handles(name){crate::automation_chat_folder::preflight(name,input,root)}
    else if crate::automation_setup_path::handles(name){crate::automation_setup_path::preflight(name,input,root,session)}
    else if crate::automation_provider_settings::handles(name){crate::automation_provider_settings::preflight(name,input)}
    else if crate::automation_cli_install::handles(name){crate::automation_cli_install::preflight(name,input,root,session)}
    else if crate::automation_android_signing::handles(name){crate::automation_android_signing::preflight(name,input,root)}
    else if crate::automation_admin_console::handles(name){crate::automation_admin_console::preflight(name,input,root)}
    else if crate::automation_profile_logs::handles(name){crate::automation_profile_logs::preflight(name,input)}
    else if crate::automation_terminal_insert::handles(name){crate::automation_terminal_insert::preflight(name,input,root,session)}
    else if crate::automation_adb::wifi::handles(name){crate::automation_adb::wifi::preflight(name,input,root)}
    else if crate::addons_hooks::automation::handles(name){crate::addons_hooks::automation::preflight(name,input,root)}
    else {Err("Operation has no native automation adapter".into())}
}
fn check_native_receipt(job:&Job,review:Option<&Value>)->Result<(),String> {
    if job.state!="running" || job.native_started || !native_handles(&job.operation) {
        return Err("No unused native operation receipt".into());
    }
    let op=operation(&job.operation).ok_or("Unknown native operation")?;
    if (op["effect"]=="mutate" || op["confirmation"]=="always") && job.native_review_hash.is_none() {
        return Err("Native mutation has no reviewed-state receipt; request fresh approval".into());
    }
    if let (Some(expected),Some(review))=(&job.native_review_hash,review) {
        if *expected!=digest(review) {return Err("The reviewed native target changed; inspect it and request fresh approval".into());}
    }
    Ok(())
}
pub fn native_execute(app:&tauri::AppHandle,session:&str,request:&str)->Result<Value,String> {
    let (name,input,root,accepted_hash)={
        let mut guard=state().lock().unwrap();prune(&mut guard);
        let s=guard.session.as_ref().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
        let j=s.jobs.get(request).ok_or("No unused native operation receipt")?;
        check_native_receipt(j,None)?;
        (j.operation.clone(),j.input.clone(),s.root.clone(),j.hash.clone())
    };
    validate_operation(operation(&name).unwrap(),&input,&root,session)?;
    let review=native_review(&name,&input,&root,session)?;
    {
        let mut guard=state().lock().unwrap();prune(&mut guard);
        let s=guard.session.as_mut().filter(|s|s.id==session&&s.root==root&&scope_active(s,&s.project)).ok_or("Session revoked during native review")?;
        let j=s.jobs.get(request).ok_or("No unused native operation receipt")?;
        if j.operation!=name||j.hash!=accepted_hash{return Err("Native receipt identity changed during review".into());}
        check_native_receipt(j,Some(&review))?;
        record(s,request,&name,&accepted_hash,"native_accepted")?;s.jobs.get_mut(request).unwrap().native_started=true;
    }
    let result=if crate::automation_android::handles(&name){crate::automation_android::execute(&name,&input,&root,&review)}
    else if crate::automation_browser::handles(&name){crate::automation_browser::execute(&name,&input,&root)}
    else if crate::automation_history::handles(&name){crate::automation_history::execute(&name,&input,&root)}
    else if crate::automation_content::handles(&name){crate::automation_content::execute(&name,&input,&root,&review)}
    else if crate::automation_import::handles(&name){crate::automation_import::execute(session,&name,&input,&root)}
    else if crate::automation_os::handles(&name){crate::automation_os::execute(session,&name,&input,&root,&review)}
    else if crate::automation_artifacts::handles(&name){crate::automation_artifacts::execute(&name,&input,&root)}
    else if crate::automation_runner_controls::handles(&name){crate::automation_runner_controls::execute(&name,&input,&root,&review)}
    else if crate::automation_projects::handles(&name){crate::automation_projects::execute(&name,&input,&root)}
    else if crate::automation_global_settings::handles(&name){crate::automation_global_settings::execute(app,&name,&input,&review)}
    else if crate::automation_android_setup::handles(&name){crate::automation_android_setup::execute(&name,&input,&root,app.state::<Arc<crate::term::Terminals>>().inner())}
    else if crate::automation_wsl::handles(&name){crate::automation_wsl::execute(&name,&input,&root,&review)}
    else if crate::automation_game_mode::handles(&name){crate::automation_game_mode::execute(app,&name,&input,&review)}
    else if crate::automation_ai_model::handles(&name){crate::automation_ai_model::execute(&name,&input,&review)}
    else if crate::automation_setup_metadata::handles(&name){crate::automation_setup_metadata::execute(&name,&input,&review)}
    else if crate::automation_explorer::handles(&name){crate::automation_explorer::execute(&name,&input,&root)}
    else if crate::automation_skills_local::handles(&name){crate::automation_skills_local::execute(&name,&input,&root,&review)}
    else if crate::automation_android_disconnect::handles(&name){crate::automation_android_disconnect::execute(&name,&input,&root,&review)}
    else if crate::automation_android_avds::handles(&name){
        let result=crate::automation_android_avds::execute(&name,&input,&review,app.state::<Arc<crate::term::Terminals>>().inner());
        if name=="android_avd_create" {
            audit(session,request,&name,&accepted_hash,if result.is_ok(){"avd_creation_completed"}else{"avd_creation_failed"})
                .map_err(|_|"AVD creation attempt finished but its outcome audit failed; creation may have completed. Inspect before another request")?;
        }
        result
    }
    else if crate::automation_pair_interjection::handles(&name){
        let result=crate::automation_pair_interjection::execute(session,request,&input,&root,&review);
        let outcome=match &result {
            Ok(value) if value["delivered"]==true=>"pair_interjection_flushed",
            Ok(value) if value["outcomes"].as_array().is_some_and(|rows|rows.iter().any(|r|r["status"]=="uncertain"))=>"pair_interjection_uncertain",
            Ok(value) if value["outcomes"].as_array().is_some_and(|rows|rows.iter().any(|r|r["status"]=="flushed"))=>"pair_interjection_partial",
            _=>"pair_interjection_refused",
        };
        audit(session,request,&name,&accepted_hash,outcome).map_err(|_|"Pair attempt finished but its outcome audit failed; inspect both agents before any new request")?;
        result
    }
    else if crate::automation_terminal_transfer::handles(&name){crate::automation_terminal_transfer::execute(&name,&input,&root,&review,app.state::<Arc<crate::term::Terminals>>().inner())}
    else if crate::automation_teleport::handles(&name){crate::automation_teleport::execute(session,&name,&input,&root,&review)}
    else if crate::mcp::automation::handles(&name){crate::mcp::automation::execute(&name,&input,&root,&review)}
    else if crate::mcp::automation::probe::handles(&name){
        let result=crate::mcp::automation::probe::execute(&name,&input,&root,&review,session);
        if name=="mcp_connection_check" {
            let outcome=match &result{Ok(v)=>match v["outcome"].as_str(){Some("answered")=>"mcp_probe_answered",Some("uncertain")=>"mcp_probe_uncertain",_=>"mcp_probe_not_sent"},Err(_)=>"mcp_probe_refused"};
            audit(session,request,&name,&accepted_hash,outcome).map_err(|_|"MCP check finished but its outcome audit failed; inspect before another attempt")?;
        }
        result
    }
    else if crate::automation_host_settings::handles(&name){crate::automation_host_settings::execute(&name,&input,&root,&review)}
    else if crate::automation_chat_folder::handles(&name){crate::automation_chat_folder::execute(&name,&input,&root,&review)}
    else if crate::automation_setup_path::handles(&name){crate::automation_setup_path::execute(&name,&input,&root,session,&review)}
    else if crate::automation_provider_settings::handles(&name){crate::automation_provider_settings::execute(&name,&input,&review,session)}
    else if crate::automation_cli_install::handles(&name){
        let (accepted_session,accepted_request,accepted_operation,hash)=(session.to_owned(),request.to_owned(),name.clone(),accepted_hash.clone());
        let callback:crate::automation_cli_install::Audit=Arc::new(move |job,phase|{
            let generated_id=job.len()==36&&job.bytes().enumerate().all(|(i,b)|if matches!(i,8|13|18|23){b==b'-'}else{b.is_ascii_hexdigit()});
            if !generated_id||!matches!(phase,"preparing"|"downloading"|"installing"|"ready"|"publishing"|"published"|"failed"|"partial"){return Err("Invalid CLI installation audit identity".into());}
            write_audit(json!({"at":now(),"session":accepted_session,"requestId":accepted_request,"operation":accepted_operation,"inputHash":hash,"status":"cli_install_phase","jobId":job,"phase":phase})).map(|_|())
        });
        crate::automation_cli_install::execute(&name,&input,&root,session,&review,app.state::<Arc<crate::term::Terminals>>().inner(),callback)
    }
    else if crate::automation_android_signing::handles(&name){
        let result=crate::automation_android_signing::execute(session,&name,&input,&root,&review);
        if matches!(name.as_str(),"android_apk_sign"|"android_aab_sign") {
            let outcome=match (&*name,&result) {
                ("android_aab_sign",Ok(v)) if v["signed"]==true=>"aab_signing_verified",
                ("android_aab_sign",Ok(v)) if v["outcome"]=="cancelled"=>"aab_signing_cancelled",
                ("android_aab_sign",_)=>"aab_signing_refused_or_failed",
                (_,Ok(v)) if v["signed"]==true=>"apk_signing_verified",
                (_,Ok(v)) if v["outcome"]=="cancelled"=>"apk_signing_cancelled",
                _=>"apk_signing_refused_or_failed"};
            audit(session,request,&name,&accepted_hash,outcome).map_err(|_|"Android signing attempt finished but its outcome audit failed; inspect the destination before another request")?;
        }
        result
    }
    else if crate::automation_admin_console::handles(&name){
        let result=crate::automation_admin_console::execute(session,&name,&input,&root,&review);
        if name=="terminal_admin_console_open" {
            let outcome=match &result{Ok(v)=>match v["outcome"].as_str(){Some("requested")=>"admin_console_requested",Some("cancelled")=>"admin_console_cancelled",_=>"admin_console_unconfirmed"},Err(_)=>"admin_console_refused"};
            audit(session,request,&name,&accepted_hash,outcome).map_err(|_|"Administrator-console request finished but its audit failed; inspect Windows before another request")?;
        }
        result
    }
    else if crate::automation_terminal_insert::handles(&name){
        let result=crate::automation_terminal_insert::execute(&name,&input,&root,session,request,&review);
        if matches!(name.as_str(),"browser_capture_insert"|"skill_paste") {
            let outcome=match &result{Ok(v)=>match v["status"].as_str(){Some("flushed")=>"selected_paste_flushed",Some("uncertain")=>"selected_paste_uncertain",_=>"selected_paste_refused"},Err(_)=>"selected_paste_refused"};
            audit(session,request,&name,&accepted_hash,outcome).map_err(|_|"Selected paste attempt finished but its audit failed; inspect the terminal before another request")?;
        }
        result
    }
    else if crate::automation_profile_logs::handles(&name){
        let result=crate::automation_profile_logs::execute(&name,&input,&review,session,app.state::<Arc<crate::term::Terminals>>().inner());
        if name=="agent_logs_profile_purge" {
            let outcome=match &result{Ok(v) if v["complete"]==true=>"profile_logs_recovered",Ok(v) if v["partial"]==true=>"profile_logs_partial",_=>"profile_logs_refused"};
            audit(session,request,&name,&accepted_hash,outcome).map_err(|_|"Log cleanup finished but its audit failed; inspect recovery files before another request")?;
        }
        result
    }
    else if crate::automation_adb::wifi::handles(&name){
        let result=crate::automation_adb::wifi::execute(session,&name,&input,&root,&review);
        if operation(&name).is_some_and(|op|op["effect"]=="mutate"){
            let outcome=match &result{Ok(v)=>match v["outcome"].as_str(){Some("paired")=>"adb_paired",Some("connected")=>"adb_connected",Some("restarted")=>"adb_restarted",Some("stopped")=>"adb_stopped",Some("cancelled")=>"adb_cancelled",_=>"adb_unconfirmed"},Err(_)=>"adb_refused_or_failed"};
            audit(session,request,&name,&accepted_hash,outcome).map_err(|_|"ADB action finished but its outcome audit failed; inspect device and server state before any new action")?;
        }
        result
    }
    else if crate::automation_android_install::handles(&name){
        let result=crate::automation_android_install::execute(&name,&input,&root,&review,app.state::<Arc<crate::term::Terminals>>().inner());
        let outcome=match name.as_str(){
            "android_install_catalogue_refresh"=>Some(if result.is_ok(){"sdk_catalogue_fetched"}else{"sdk_catalogue_failed"}),
            "android_install_licences_accept"=>Some(if result.is_ok(){"sdk_licences_accepted"}else{"sdk_licences_failed"}),
            "android_install_stage"=>Some(if result.is_ok(){"sdk_archive_staged"}else{"sdk_staging_failed"}),
            "android_install_publish"=>Some(match &result{Ok(v) if v["complete"]==true=>"sdk_publication_completed",Ok(_)=>"sdk_publication_partial",Err(_)=>"sdk_publication_failed"}),
            _=>None,
        };
        if let Some(outcome)=outcome {audit(session,request,&name,&accepted_hash,outcome).map_err(|_|"SDK operation finished but its outcome audit failed; inspect staged and published state before any new request")?;}
        result
    }
    else if crate::addons_hooks::automation::handles(&name){
        let events=app.state::<Arc<crate::Events>>().inner().clone();let handle=app.clone();
        crate::addons_hooks::automation::execute(&name,&input,&root,&review,move |name,payload|crate::emit_agent_hook(&events,&handle,name,payload))
    }
    else {crate::automation_files_git::execute(&name,&input,&root)};
    if operation(&name).is_some_and(|op|op["effect"]=="mutate"){
        audit(session,request,&name,&accepted_hash,if result.is_ok(){"native_returned"}else{"native_failed"})
            .map_err(|_|"Accepted native action finished but its outcome audit failed; effects may have occurred. Inspect state before another request")?;
    }
    result
}
pub fn runner_read(session: &str, request: &str) -> Result<Value,String> {
    let mut g=state().lock().unwrap(); prune(&mut g);
    let s=g.session.as_ref().filter(|s|s.id==session && scope_active(s,&s.project)).ok_or("Session revoked")?;
    let j=s.jobs.get(request).filter(|j|j.state=="running" && matches!(j.operation.as_str(),"runner_targets"|"runner_plan")).ok_or("No matching read receipt")?;
    validate_operation(operation(&j.operation).unwrap(),&j.input,&s.root,&s.id)?;
    if j.operation=="runner_targets" { crate::automation_runner::targets(j.input["path"].as_str().unwrap()) } else { crate::automation_runner::plan(&j.input) }
}
pub fn runner_start(session: &str, request: &str, terminals: &Arc<crate::term::Terminals>) -> Result<Value,String> {
    let generation=crate::lifetime::project_generation()?;
    let (name,input,root,project,hash)={
        let mut g=state().lock().unwrap();prune(&mut g);
        let s=g.session.as_ref().filter(|s|s.id==session&&scope_active(s,&s.project)).ok_or("Session revoked")?;
        let j=s.jobs.get(request).filter(|j|j.state=="running"&&matches!(j.operation.as_str(),"runner_start"|"runner_restart")&&!j.native_started).ok_or("This run has no unused approved receipt")?;
        (j.operation.clone(),j.input.clone(),s.root.clone(),s.project.clone(),j.hash.clone())
    };
    validate_operation(operation(&name).unwrap(),&input,&root,session)?;
    let plan=if name=="runner_restart"{crate::automation_runner_controls::preflight(&name,&input,&root)?}else{crate::automation_runner::plan(&input)?};
    {
        let mut g=state().lock().unwrap();prune(&mut g);
        let s=g.session.as_mut().filter(|s|s.id==session&&s.root==root&&s.project==project&&scope_active(s,&project)).ok_or("Session revoked during run preparation")?;
        let j=s.jobs.get(request).filter(|j|j.state=="running"&&!j.native_started&&j.operation==name&&j.hash==hash).ok_or("This run receipt changed or was consumed")?;
        if name=="runner_restart"{check_native_receipt(j,Some(&plan))?;}
        record(s,request,&name,&hash,"launch_accepted")?;
        s.jobs.get_mut(request).unwrap().native_started=true;
    }
    if !native_action_active(session){return Err("Session revoked before preparing the run".into());}
    let launch=crate::automation_runner::prepare(&plan)?;
    if !native_action_active(session){return Err("Session revoked before creating the run terminal".into());}
    let terminal=terminals.create_for_project(&json!({"cwd":plan["cwd"],"name":plan["name"],"launch":launch,"oneShot":true,"requireExistingCwd":true}),generation)?;
    Ok(json!({"plan":plan,"session":terminal}))
}
pub(crate) fn native_action_active(session:&str)->bool {
    let mut guard=state().lock().unwrap();prune(&mut guard);
    guard.session.as_ref().is_some_and(|s|s.id==session&&scope_active(s,&s.project))
}
fn scope_active(s: &Session, project: &str) -> bool {
    s.project == project && account_matches(&s.account_binding,current_account_binding().as_deref()) && crate::project::current().as_deref() == Some(project) && crate::core::is_inside_trusted(&s.root)
}
pub fn project_changed(project: &str) {
    let mut guard = state().lock().unwrap();
    if guard.session.as_ref().is_some_and(|s| s.project != project) || guard.enabling { end(&mut guard); }
}
pub(crate) fn redact(v: &mut Value) {
    match v {
        Value::Object(o) => {
            o.retain(|key,_| !["secret","token","password","credential","authorization","cookie","env","apikey"].iter().any(|p| key.to_lowercase().contains(p)));
            for child in o.values_mut() { redact(child); }
        }
        Value::Array(a) => for child in a { redact(child); },
        _ => (),
    }
}
pub fn complete(session: &str, id: &str, ok: bool, mut result: Value) -> Result<Value, String> {
    let mut guard = state().lock().unwrap(); prune(&mut guard);
    let s = guard.session.as_mut().filter(|s| s.id == session).ok_or("Session revoked")?;
    let j = s.jobs.get(id).filter(|j| j.state == "running").ok_or("No running request")?;
    let (op, hash) = (j.operation.clone(), j.hash.clone());
    let oversized = result.to_string().len() > MAX_RESULT;
    if oversized { result = json!({"error":"Result exceeded 1 MiB; narrow the request. Operation may have completed."}); }
    redact(&mut result);
    let status = if ok && !oversized { "completed" } else { "failed" };
    record(s, id, &op, &hash, status)?;
    let j = s.jobs.get_mut(id).unwrap(); j.state = status.into(); j.input = Value::Null; j.result = result;
    Ok(json!(true))
}

fn rpc(app: &tauri::AppHandle, session: &str, req: &Value) -> Option<Value> {
    let id = req.get("id")?.clone();
    let fail = |code, message: String| json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}});
    if req["jsonrpc"] != "2.0" || !(id.is_number() || id.is_string()) { return Some(fail(-32600,"Invalid request".into())); }
    {let mut g=state().lock().unwrap();prune(&mut g);if !g.session.as_ref().is_some_and(|s|s.id==session){return Some(fail(-32000,"Session revoked".into()));}}
    let result: Result<Value, String> = match req["method"].as_str().unwrap_or("") {
        "initialize" => Ok(json!({"protocolVersion":"2025-11-25","capabilities":{"tools":{}},"serverInfo":{"name":"spalestudio","version":"1.0.0"},"instructions":"Only explicitly approved feature areas and mutations are available. Operations return receipts. Poll automation_result; never retry an uncertain mutation with a new requestId."})),
        "ping" => Ok(json!({})),
        "tools/list" => { let g = state().lock().unwrap(); g.session.as_ref().filter(|s| s.id == session).map(tools_for).ok_or("Session revoked".into()) },
        "tools/call" => {
            let name = req["params"]["name"].as_str().unwrap_or("");
            let args = &req["params"]["arguments"];
            let out = if name == "automation_result" {
                let mut g = state().lock().unwrap(); prune(&mut g);
                let key = args["requestId"].as_str().unwrap_or("");
                g.session.as_ref().filter(|s| s.id == session).and_then(|s| s.jobs.get(key)).map(|j| receipt(key,j)).ok_or("Unknown receipt or revoked session".into())
            } else { submit(app,session,name,args) };
            let (value, error) = match out { Ok(v) => (v,false), Err(e) => (json!({"error":e}),true) };
            Ok(json!({"content":[{"type":"text","text":value.to_string()}],"structuredContent":value,"isError":error}))
        }
        _ => return Some(fail(-32601,"Method not found".into())),
    };
    Some(match result { Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}), Err(e) => fail(-32000,e) })
}

#[cfg(windows)]
async fn serve(dispatch: Dispatcher, session: String, pipe: String, mut stop: tokio::sync::watch::Receiver<bool>, ready: std::sync::mpsc::Sender<Result<(),String>>, expires:u64) {
    use tokio::net::windows::named_pipe::ServerOptions;
    let first = ServerOptions::new().first_pipe_instance(true).reject_remote_clients(true).max_instances(5).create(&pipe);
    let mut server = match first { Ok(s) => { let _ = ready.send(Ok(())); s }, Err(_) => { let _ = ready.send(Err("Local named pipe unavailable".into())); return; } };
    let slots = Arc::new(tokio::sync::Semaphore::new(4));
    let deadline = tokio::time::Instant::now() + Duration::from_millis(expires.saturating_sub(now()).min(LEASE_MS));
    let mut housekeeping=tokio::time::interval(Duration::from_secs(30));
    loop {
        tokio::select! {
            _ = stop.changed() => break,
            _ = tokio::time::sleep_until(deadline) => break,
            _ = housekeeping.tick() => {crate::automation_import::prune(now()); crate::automation_os::prune(now());continue;},
            connected = server.connect() => { if connected.is_err() { break; } }
        }
        let next = match ServerOptions::new().reject_remote_clients(true).max_instances(5).create(&pipe) { Ok(n) => n, Err(_) => break };
        let client = std::mem::replace(&mut server, next);
        let Ok(permit) = slots.clone().try_acquire_owned() else { drop(client); continue; };
        let dispatch = dispatch.clone(); let session = session.clone(); let cancel = stop.clone();
        tauri::async_runtime::spawn(async move { let _permit = permit; connection(dispatch,session,client,cancel).await; });
    }
    let mut guard=state().lock().unwrap();
    if guard.session.as_ref().is_some_and(|s|s.id==session){end(&mut guard);}else{crate::automation_import::revoke_session(&session);crate::automation_os::revoke_session(&session);}
}
#[cfg(windows)]
async fn connection(dispatch: Dispatcher, session: String, pipe: tokio::net::windows::named_pipe::NamedPipeServer, mut stop: tokio::sync::watch::Receiver<bool>) {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    let (read, mut write) = tokio::io::split(pipe); let mut reader = BufReader::new(read); let mut counted = false;
    loop {
        let mut bytes = Vec::new();
        let mut bounded = (&mut reader).take((MAX_FRAME + 1) as u64);
        let idle = if counted { Duration::from_millis(LEASE_MS) } else { Duration::from_secs(10) };
        let read = tokio::select! { _ = stop.changed() => break, n = tokio::time::timeout(idle, bounded.read_until(b'\n', &mut bytes)) => n };
        if !matches!(read, Ok(Ok(n)) if n > 0 && n <= MAX_FRAME) || !bytes.ends_with(b"\n") { break; }
        let Ok(frame) = serde_json::from_slice::<Value>(&bytes) else { break; };
        let allowed = {
            let mut g = state().lock().unwrap(); prune_time(&mut g);
            if let Some(s) = g.session.as_mut().filter(|s| s.id == session && same(frame["token"].as_str().unwrap_or(""), &s.token)) {
                if now().saturating_sub(s.rate_at) > 60_000 { s.rate_at = now(); s.rate = 0; }
                s.rate += 1;
                if !counted { s.connections += 1; counted = true; }
                s.rate <= 240
            } else { false }
        };
        if !allowed { break; }
        if let Some(response) = dispatch(&frame["request"]) {
            let data = format!("{response}\n");
            let sent = tokio::select! { _ = stop.changed() => break, v = tokio::time::timeout(Duration::from_secs(10),write.write_all(data.as_bytes())) => v };
            if !matches!(sent,Ok(Ok(()))) { break; }
        }
    }
    if counted { if let Some(s) = state().lock().unwrap().session.as_mut().filter(|s| s.id == session) { s.connections = s.connections.saturating_sub(1); } }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn concurrent_audit_appends_remain_complete_distinct_json_records() {
        let root=std::env::temp_dir().join(format!("spale-audit-fixture-{}",crate::core::new_uuid()));
        std::fs::create_dir(&root).unwrap();
        let path=root.join("audit.jsonl");
        let threads:Vec<_>=(0..4).map(|worker|{
            let path=path.clone();
            std::thread::spawn(move||for index in 0..10{
                append_audit(&path,&json!({"id":format!("{worker}:{index}"),"payload":"bounded-fixture".repeat(512)})).unwrap();
            })
        }).collect();
        for thread in threads{thread.join().unwrap();}
        let records=std::fs::read_to_string(&path).unwrap();
        let ids:std::collections::HashSet<_>=records.lines().map(|line|{
            let value:Value=serde_json::from_str(line).unwrap();
            assert_eq!(value["payload"].as_str().unwrap().len(),15*512);
            value["id"].as_str().unwrap().to_owned()
        }).collect();
        assert_eq!(records.lines().count(),40);assert_eq!(ids.len(),40);
        std::fs::remove_file(path).unwrap();std::fs::remove_dir(root).unwrap();
    }
    fn fixture_session() -> Session {
        let id = random().unwrap(); let (stop,_) = tokio::sync::watch::channel(false);
        Session { pipe:format!(r"\\.\pipe\spalestudio-automation-{id}"), id, token:random().unwrap(), name:"Fixture".into(), root:"D:\\fixture".into(), project:"fixture".into(), account_binding:"fixture-account".into(), domains:vec!["swarm".into()], mutations:vec![], expires:now()+60_000, jobs:BTreeMap::new(),recent:vec![],rate_at:now(),rate:0,connections:0,stop,internal:None }
    }
    #[test] fn catalogue_is_closed_and_never_exports_generic_execution() {
        let mut names = std::collections::HashSet::new();
        for o in catalog()["operations"].as_array().unwrap() {
            assert!(names.insert(o["name"].as_str().unwrap()));
            assert_eq!(o["inputSchema"]["additionalProperties"],false);
            assert!(o.get("handler").is_some() ^ o.get("method").is_some());
            assert!(!["terminalWrite","terminalCreate","saveSettings","swarmPermissionsSet","mcpSaveSource","trustSaveFolder","spaleSettingsSetKey","clipboardSnapshot"].contains(&o["method"].as_str().unwrap_or("")));
            if o["effect"] == "mutate" { assert!(matches!(o["confirmation"].as_str(),Some("always" | "session-grant"))); }
        }
        assert!(names.len() > 70);
    }
    #[test] fn strict_validation_rejects_wrong_types_extra_fields_and_bounds() {
        let schema = &operation("board_task_create").unwrap()["inputSchema"];
        assert!(validate(schema,&json!({"projectId":"a","title":"task","status":"done"}),"","args").is_ok());
        for v in [json!({"projectId":"a","title":"task","status":"bogus"}),json!({"projectId":12,"title":"task","status":"done"}),json!({"projectId":"a","title":"task","status":"done","shell":"x"}),json!({"projectId":"a","title":"","status":"done"})] { assert!(validate(schema,&v,"","args").is_err()); }
    }
    #[test] fn protected_paths_and_secret_results() {
        let mut data_handle=json!({"viewsId":"immutable-view-data","viewsToken":"do-not-export","nested":{"token":"secret"}});
        redact(&mut data_handle);assert_eq!(data_handle["viewsId"],"immutable-view-data");assert!(data_handle.get("viewsToken").is_none());assert!(data_handle["nested"].get("token").is_none());
        for p in [r"D:\repo\.git\config",r"D:\repo\.env.local",r"D:\repo\.spalecontestswarm\mail",r"D:\repo\key.pem",r"D:\repo\.codex\auth.json"] { assert!(protected(p)); }
        let mut v = json!({"mailSecret":"private","agents":[{"label":"Builder","env":{"x":"private"},"token":"private"}]});
        redact(&mut v); assert!(!v.to_string().contains("private")); assert_eq!(v["agents"][0]["label"],"Builder");
    }
    #[test] fn protected_credential_stores_and_runner_staging_fail_before_trust_checks() {
        for name in [".npmrc", ".netrc", "_netrc", ".htpasswd", ".pypirc", ".git-credentials", "id_rsa", "id_ed25519.backup", "id_ecdsa", "id_dsa", "service-account-prod.json", "client.p12", "client.jks", "client.keystore", "client.ppk", ".flaskenv", "prod.env", ".gnupg/keyring", ".Git /config", ".npmrc.", ".spalecontest/automation-runs/approved.cmd"] {
            let path = format!("D:/fixture/{name}");
            assert!(protected(&path), "{name}");
            assert_eq!(check_path(&path, "D:/fixture").unwrap_err(), "Protected or invalid project path", "{name}");
        }
        for name in ["package.json", "src/tokenizer.ts", "monkey.rs", "public-key.txt"] { assert!(!protected(name), "{name}"); }
    }
    #[test] fn project_paths_and_file_names_reject_windows_device_aliases() {
        assert!(protected("D:/fixture/.spalecontest-memory-publication.pending"));
        let schema = json!({"type":"string", "x-file-name":true});
        for name in ["NUL", "nul.txt", "CON", "con .txt", "PRN", "AUX", "COM1", "lpt9.log", "COM¹", "LPT².txt", "CONIN$", "CONOUT$", "file.", "file ", "wild*.txt", "line\nbreak"] {
            assert!(invalid_windows_component(name), "{name}");
            assert!(validate(&schema, &json!(name), "", "filename").is_err(), "{name}");
            assert_eq!(check_path(&format!("D:/fixture/{name}"), "D:/fixture").unwrap_err(), "Protected or invalid project path", "{name}");
        }
        for name in ["console.txt", "auxiliary.rs", "COM10.txt", "report.md"] { assert!(!invalid_windows_component(name), "{name}"); }
        for path in [r"\\fixture.invalid\share\file", "//fixture.invalid/share/file", r"/\fixture.invalid/share/file", r"\/fixture.invalid/share/file", r"\\?\C:\fixture\file", "//?/C:/fixture/file", "D:/fixture/file:stream"] {
            assert_eq!(check_path(path,"D:/fixture").unwrap_err(),"Protected or invalid project path","{path}");
        }
    }
    #[test] fn native_receipts_require_one_running_claim_and_exact_mutation_review() {
        let review=json!({"transportId":"42","path":"/sdcard/Download/reviewed.txt","bytes":8});
        let mut job=Job{operation:"android_files_delete".into(),input:json!({}),hash:"input".into(),state:"running".into(),at:now(),result:Value::Null,native_started:false,native_review_hash:None,project_accepted:false};
        assert!(check_native_receipt(&job,None).is_err());
        assert!(check_native_receipt(&job,Some(&review)).is_err());
        job.native_review_hash=Some(digest(&review));
        assert!(check_native_receipt(&job,None).is_ok());
        assert!(check_native_receipt(&job,Some(&review)).is_ok());
        for changed in [json!({"transportId":"43","path":"/sdcard/Download/reviewed.txt","bytes":8}),json!({"transportId":"42","path":"/sdcard/Download/other.txt","bytes":8}),Value::Null] {
            assert!(check_native_receipt(&job,Some(&changed)).is_err());
        }
        job.native_started=true;assert!(check_native_receipt(&job,Some(&review)).is_err());job.native_started=false;
        for state in ["approval","queued","denied","expired","complete"] {job.state=state.into();assert!(check_native_receipt(&job,Some(&review)).is_err());}
        job.state="running".into();job.operation="android_device_snapshot".into();job.native_review_hash=None;
        assert!(check_native_receipt(&job,Some(&review)).is_ok());
        job.operation="swarm_create".into();assert!(check_native_receipt(&job,None).is_err());
        job.operation="unknown".into();assert!(check_native_receipt(&job,None).is_err());
    }
    #[test] fn approved_reads_bind_review_and_chunk_receipts_have_separate_finite_capacity() {
        let review=json!({"source":"fixed","sha256":"exact"});
        let mut job=Job{operation:"skill_source_read".into(),input:json!({}),hash:"input".into(),state:"running".into(),at:now(),result:Value::Null,native_started:false,native_review_hash:None,project_accepted:false};
        assert!(check_native_receipt(&job,Some(&review)).is_err());
        job.native_review_hash=Some(digest(&review));
        assert!(check_native_receipt(&job,Some(&review)).is_ok());
        assert!(check_native_receipt(&job,Some(&json!({"source":"other"}))).is_err());
        let mut session=fixture_session();job.state="complete".into();
        for index in 0..256 {session.jobs.insert(format!("ordinary-{index}"),job.clone());}
        assert!(!receipt_capacity(&session,"file_read"));assert!(receipt_capacity(&session,"file_import_chunk"));
        job.operation="file_import_chunk".into();
        for index in 0..4096 {session.jobs.insert(format!("chunk-{index}"),job.clone());}
        assert!(!receipt_capacity(&session,"file_import_chunk"));
        session.jobs.clear();job.state="running".into();
        for index in 0..8 {session.jobs.insert(format!("active-{index}"),job.clone());}
        assert!(!receipt_capacity(&session,"file_read"));assert!(!receipt_capacity(&session,"file_import_chunk"));
    }
    #[test]fn session_account_binding_rejects_profile_changes(){
        let original=account_binding_for(None);
        assert!(account_matches(&original,Some(&account_binding_for(None))));
        let other=account_binding_for(Some(7));
        assert!(!account_matches(&original,Some(&other)));assert!(!account_matches(&other,Some(&original)));
        assert!(!account_matches(&original,None));assert!(!account_matches("",Some("")));
    }
    #[test] fn bearer_comparison_and_default_off() {
        assert!(!same("","")); assert!(!same("abc","ab")); assert!(!same("abc","abd")); assert!(same("abc","abc"));
        assert!(State::default().session.is_none());
    }
    #[test] fn automation_lease_durations_are_finite_and_expiry_revokes_the_selected_grant(){
        assert_eq!(lease_minutes(&json!({})).unwrap(),60);
        for minutes in [5,15,60]{assert_eq!(lease_minutes(&json!({"durationMinutes":minutes})).unwrap(),minutes);}
        for value in [json!(0),json!(1),json!(61),json!(-5),json!(5.5),json!("5"),Value::Null]{assert!(lease_minutes(&json!({"durationMinutes":value})).is_err());}
        let mut session=fixture_session();session.expires=100;let stop=session.stop.subscribe();let mut state=State{session:Some(session),..Default::default()};assert!(revoke_expired(&mut state,99).is_none());assert!(state.session.is_some());assert!(revoke_expired(&mut state,100).is_some());assert!(state.session.is_none());assert!(*stop.borrow());
    }
    #[test] fn internal_grants_match_one_history_and_require_selected_actions_and_native_approval() {
        let mut s=fixture_session();s.internal=Some(InternalTarget{history_key:"selected".into(),cli:"codex".into(),label:"Fixture".into(),attached_terminal:None});
        s.mutations=vec!["swarm_create".into(),"swarm_send".into(),"swarm_resume".into()];
        assert!(matches_internal(&s,"selected","codex"));assert!(!matches_internal(&s,"other","codex"));assert!(!matches_internal(&s,"selected","claude"));
        assert!(permitted(&s,operation("swarm_list").unwrap()));
        for op in catalog()["operations"].as_array().unwrap(){assert!(internal_allowed(op));if op["effect"]=="mutate"{assert!(action_confirmation(&s,op));}}
        assert!(permitted(&s,operation("swarm_send").unwrap()));assert!(!permitted(&s,operation("swarm_delete").unwrap()));assert!(!permitted(&s,operation("note_create").unwrap()));
        assert!(!action_confirmation(&s,operation("swarm_list").unwrap()));
        let advertised=tools_for(&s);assert!(advertised["tools"].as_array().unwrap().iter().find(|t|t["name"]=="swarm_send").unwrap()["description"].as_str().unwrap().contains("Requires native action confirmation"));
        assert!(!internal_allowed(&json!({"effect":"execute"})));
        for cli in ["claude","codex"] {let args=launch_args(cli,std::path::Path::new(r"C:\fixture\helper.mjs")).unwrap();assert!(!args.join(" ").contains(&s.token));assert!(!args.join(" ").contains(&s.pipe));}
        assert!(launch_args("unknown",std::path::Path::new("helper.mjs")).is_err());
        let stop=s.stop.subscribe();let mut state=State{session:Some(s),..Default::default()};detach(&mut state);assert!(*stop.borrow());assert!(state.session.is_none());
    }
    #[test] fn internal_attachment_is_single_use_even_for_same_terminal_and_external_policy_stays_unchanged(){
        let mut target=InternalTarget{history_key:"selected".into(),cli:"codex".into(),label:"Fixture".into(),attached_terminal:None};
        assert!(claim_internal_attachment(&mut target,"").is_err());assert!(target.attached_terminal.is_none());
        claim_internal_attachment(&mut target,"terminal-one").unwrap();
        assert!(claim_internal_attachment(&mut target,"terminal-one").is_err());assert!(claim_internal_attachment(&mut target,"terminal-two").is_err());assert_eq!(target.attached_terminal.as_deref(),Some("terminal-one"));
        let external=fixture_session();assert!(!action_confirmation(&external,operation("swarm_send").unwrap()));assert!(action_confirmation(&external,operation("swarm_stop").unwrap()));
        let mut attached=fixture_session();attached.internal=Some(target);let stop=attached.stop.subscribe();let mut state=State{session:Some(attached),..Default::default()};let revoked=detach(&mut state);assert!(revoked.is_some());assert!(state.session.is_none());assert!(*stop.borrow());
    }
    #[test] fn internal_queue_witness_blocks_late_grants_and_changed_scope_without_disclosing_token(){
        let empty=json!({"grant":null,"args":[]});let mut s=fixture_session();s.internal=Some(InternalTarget{history_key:"selected".into(),cli:"codex".into(),label:"Fixture".into(),attached_terminal:None});
        let value=internal_witness(&s).unwrap();assert!(!value.to_string().contains(&s.token));assert!(!value.to_string().contains(&s.pipe));assert!(check_attachment_witness(Some(&empty),&value).is_err());assert!(check_attachment_witness(Some(&value),&value).is_ok());
        s.mutations.push("swarm_send".into());assert!(check_attachment_witness(Some(&value),&internal_witness(&s).unwrap()).is_err());s.mutations.clear();claim_internal_attachment(s.internal.as_mut().unwrap(),"one").unwrap();assert!(check_attachment_witness(Some(&value),&internal_witness(&s).unwrap()).is_err());assert!(check_attachment_witness(Some(&value),&empty).is_err());
    }
    #[test] fn routine_definitions_are_closed_and_revision_is_a_string() {
        let input=json!({"expectedRevision":"revision-fixture","draft":{"name":"Routine","prompt":"Review progress","target":{"kind":"swarm","workspaceId":"one","label":"Team"},"cadence":{"kind":"clock","hour":8,"minute":0,"second":0,"weekdays":null,"startDate":null}}});
        let schema=&operation("routine_create").unwrap()["inputSchema"];
        assert!(validate(schema,&input,"","input").is_ok());
        let mut bad=input.clone();bad["draft"]["enabled"]=json!(true);assert!(validate(schema,&bad,"","input").is_err());
        bad=input.clone();bad["expectedRevision"]=json!(1);assert!(validate(schema,&bad,"","input").is_err());
        bad=input;bad["draft"]["cadence"]=json!({"kind":"interval","seconds":1});assert!(validate(schema,&bad,"","input").is_err());
    }
    #[test] fn automation_native_schema_enforces_patterns_and_unique_items() {
        let schema=json!({"type":"string","pattern":"^[a-f0-9]{64}$"});
        assert!(validate(&schema,&json!("a".repeat(64)),"","hash").is_ok());
        for value in ["z".repeat(64),"a".repeat(63),format!("{}\n","a".repeat(64))]{assert!(validate(&schema,&json!(value),"","hash").is_err());}
        let ids=json!({"type":"array","items":{"type":"string"},"uniqueItems":true});
        assert!(validate(&ids,&json!(["a","b"]),"","ids").is_ok());
        assert!(validate(&ids,&json!(["a","a"]),"","ids").is_err());
        fn patterns(value:&Value){match value{Value::Object(map)=>{if let Some(p)=map.get("pattern"){regex::Regex::new(p.as_str().unwrap()).unwrap();}for child in map.values(){patterns(child);}},Value::Array(rows)=>for child in rows{patterns(child);},_=>{}}}
        patterns(catalog());
    }
    #[test] fn literal_git_references_and_web_urls_fail_closed() {
        let refs=json!({"type":"string","minLength":1,"maxLength":128,"x-git-ref":true});
        for v in ["-bad","a..b","a@{1}","refs/foo.lock","a b"] {assert!(validate(&refs,&json!(v),"","ref").is_err());}
        assert!(validate(&refs,&json!("feature/approved"),"","ref").is_ok());
        let urls=json!({"type":"string","x-web-url":true});
        for v in ["javascript:alert(1)","file:///C:/secret","https://user:pass@example.invalid"] {assert!(validate(&urls,&json!(v),"","url").is_err());}
        assert!(validate(&urls,&json!("https://example.invalid/path"),"","url").is_ok());
    }
    #[test] fn detaching_stops_the_session_and_cancels_a_pending_enable() {
            let session = fixture_session(); let stop = session.stop.subscribe();
            let mut s = State { session:Some(session), enabling:true, ..State::default() };
            assert!(detach(&mut s).is_some());
            assert!(*stop.borrow());assert!(s.session.is_none());assert!(!s.enabling);
            let mut pending = State { enabling:true, ..State::default() };
            assert!(detach(&mut pending).is_none());
            assert!(!pending.enabling);assert_eq!(pending.epoch,1);
    }
    #[test] fn exact_grants_and_retry_receipts_fail_closed() {
        let mut s=fixture_session();
        assert!(permitted(&s,operation("swarm_list").unwrap()));
        assert!(!permitted(&s,operation("swarm_create").unwrap()));
        assert!(!permitted(&s,operation("notes_list").unwrap()));
        s.mutations.push("swarm_create".into());
        assert!(permitted(&s,operation("swarm_create").unwrap()));
        assert!(!permitted(&s,operation("swarm_stop").unwrap()));
        s.jobs.insert("once".into(),Job{operation:"swarm_create".into(),input:json!({}),hash:"original".into(),state:"running".into(),at:now(),result:Value::Null,native_started:false,native_review_hash:None,project_accepted:false});
        assert_eq!(retry_receipt(&s,"once","original").unwrap().unwrap()["status"],"running");
        assert!(retry_receipt(&s,"once","changed").is_err());
        assert!(retry_receipt(&s,"new","original").unwrap().is_none());
        let names:Vec<_>=tools_for(&s)["tools"].as_array().unwrap().iter().map(|t|t["name"].as_str().unwrap().to_owned()).collect();
        assert!(names.contains(&"swarm_create".into())); assert!(!names.contains(&"swarm_stop".into()));
    }
    #[test] fn local_pipe_authentication_and_revocation_round_trip() {
        use tokio::{io::{AsyncBufReadExt,AsyncReadExt,AsyncWriteExt,BufReader},net::windows::named_pipe::ClientOptions};
        let s=fixture_session();let pipe=s.pipe.clone();let id=s.id.clone();let token=s.token.clone();let cancel=s.stop.subscribe();let revoke=s.stop.clone();
        *state().lock().unwrap()=State{session:Some(s),..State::default()};
        let count=Arc::new(std::sync::atomic::AtomicUsize::new(0));let c=count.clone();
        let dispatch:Dispatcher=Arc::new(move |r|{c.fetch_add(1,std::sync::atomic::Ordering::Relaxed);Some(json!({"jsonrpc":"2.0","id":r["id"],"result":{"ok":true}}))});
        let (tx,rx)=std::sync::mpsc::channel();
        tauri::async_runtime::spawn(serve(dispatch,id,pipe.clone(),cancel,tx,now()+LEASE_MS));
        rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        tauri::async_runtime::block_on(async {
            let mut wrong=ClientOptions::new().open(&pipe).unwrap();
            wrong.write_all(b"{\"token\":\"wrong\",\"request\":{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}}\n").await.unwrap();
            let mut b=[0u8;16];let n=tokio::time::timeout(Duration::from_secs(5),wrong.read(&mut b)).await.unwrap();
            assert!(matches!(n,Ok(0)|Err(_)));assert_eq!(count.load(std::sync::atomic::Ordering::Relaxed),0);
            let mut client=ClientOptions::new().open(&pipe).unwrap();
            client.write_all(format!("{}\n",json!({"token":token,"request":{"jsonrpc":"2.0","id":2,"method":"ping"}})).as_bytes()).await.unwrap();
            let mut reader=BufReader::new(client);let mut line=String::new();
            tokio::time::timeout(Duration::from_secs(5),reader.read_line(&mut line)).await.unwrap().unwrap();
            assert_eq!(serde_json::from_str::<Value>(&line).unwrap()["id"],2);assert_eq!(count.load(std::sync::atomic::Ordering::Relaxed),1);
            revoke.send(true).unwrap();
            let n=tokio::time::timeout(Duration::from_secs(5),reader.read(&mut b)).await.unwrap();assert!(matches!(n,Ok(0)|Err(_)));
        });
        state().lock().unwrap().session=None;
    }
}
