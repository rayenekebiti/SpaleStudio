use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::{Arc, Mutex, OnceLock, Weak, atomic::{AtomicU64, Ordering}}, time::{Duration, Instant}};

const PLAN_TTL: Duration = Duration::from_secs(120);
const DELIVERY_TTL: Duration = Duration::from_secs(10);
static OWNER_GENERATION: AtomicU64 = AtomicU64::new(0);
#[derive(Clone)]
struct Binding { request: String, id: String, screens: Value, expires: Instant, started: bool }
#[derive(Clone)]
struct Plan { id: String, session: String, root: String, project: String, account: String, pair: Value, agents: Value, terms: Weak<crate::term::Terminals>, expires: Instant, binding: Option<Binding>, spent: bool, owner_generation:u64 }
fn plans() -> &'static Mutex<BTreeMap<String, Plan>> { static ROWS: OnceLock<Mutex<BTreeMap<String, Plan>>> = OnceLock::new(); ROWS.get_or_init(Default::default) }
pub fn invalidate_owner() {let mut rows=plans().lock().unwrap();OWNER_GENERATION.fetch_add(1,Ordering::SeqCst);rows.clear();}
fn text<'a>(value: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    value[key].as_str().filter(|s| !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control)).ok_or_else(||format!("Invalid Pair {key}"))
}
fn validate_pair(pair: &Value) -> Result<(), String> {
    let row=pair.as_object().ok_or("Invalid Pair owner snapshot")?;
    if row.len()!=8 || row.keys().any(|k| !matches!(k.as_str(),"id"|"workspaceId"|"cwd"|"mainSessionId"|"reviewerSessionId"|"round"|"status"|"ownerRevision")) { return Err("Unknown Pair owner field".into()); }
    for key in ["id","workspaceId","mainSessionId","reviewerSessionId","ownerRevision"] {text(pair,key,128)?;}
    text(pair,"cwd",2048)?;
    if pair["mainSessionId"]==pair["reviewerSessionId"] || !pair["round"].as_u64().is_some_and(|n|n<=3) || !matches!(pair["status"].as_str(),Some("idle"|"working"|"awaiting-review"|"reviewing"|"changes-requested"|"approved"|"paused"|"capped")) { return Err("Invalid Pair round or membership".into()); }
    Ok(())
}
fn members(pair:&Value)->Result<[String;2],String>{Ok([text(pair,"mainSessionId",128)?.into(),text(pair,"reviewerSessionId",128)?.into()])}
fn targets(pair:&Value,input:&Value)->Result<Vec<String>,String>{let [main,reviewer]=members(pair)?;match input["target"].as_str(){Some("main")=>Ok(vec![main]),Some("reviewer")=>Ok(vec![reviewer]),Some("both")=>Ok(vec![reviewer,main]),_=>Err("Choose main, reviewer or both".into())}}
fn message(input:&Value)->Result<String,String>{
    let raw=input["text"].as_str().filter(|s|!s.trim().is_empty()&&s.len()<=16000&&s.chars().count()<=4000&&!s.chars().any(|c|c.is_control()&&!matches!(c,'\n'|'\t'))).ok_or("Pair text must contain 1–4000 characters without terminal controls")?;
    let clean=crate::agentbus::sanitize(raw);
    if clean.is_empty(){return Err("Nothing to send".into());}Ok(clean)
}
fn get(session:&str,id:&str,root:&str)->Result<Plan,String>{
    plans().lock().unwrap().get(id).filter(|p|p.session==session&&p.root==root&&p.expires>Instant::now()&&!p.spent).cloned().ok_or("Pair plan expired, was used or belongs to another access session".into())
}
fn execution_trusted(path:&str,rows:&Value)->bool {
    let target=crate::core::real_resolve_public(path);let mut best=0;let mut trusted=false;
    for row in rows.as_array().into_iter().flatten() {
        let Some(path)=row["path"].as_str() else {continue};let root=crate::core::real_resolve_public(path);
        if crate::core::contains_public(&root,&target) {let depth=root.components().count();if depth>best {best=depth;trusted=row["level"]=="trusted";}else if depth==best&&row["level"]!="trusted"{trusted=false;}}
    }trusted
}
fn scope(plan:&Plan)->Result<(),String>{
    if plan.owner_generation!=OWNER_GENERATION.load(Ordering::SeqCst){return Err("The main Pair document was replaced".into());}
    if crate::automation::current_account_binding().as_deref()!=Some(plan.account.as_str()) || crate::project::current().as_deref()!=Some(plan.project.as_str()) || !crate::core::is_inside_trusted(&plan.root) {return Err("Pair account, project or execution trust changed".into());}
    let trust=crate::trust::load_folders();
    let mut paths=vec![plan.root.as_str(),text(&plan.pair,"cwd",2048)?];
    for agent in plan.agents.as_array().ok_or("Pair process witnesses unavailable")? {paths.push(text(agent,"cwd",2048)?);}
    for path in paths {crate::automation::check_path(path,&plan.root)?;if !execution_trusted(path,&trust){return Err("Pair input requires full saved execution trust; a most-specific read-only folder cannot receive it".into());}}
    Ok(())
}
fn current_agents(plan:&Plan)->Result<Arc<crate::term::Terminals>,String>{
    scope(plan)?;let terms=plan.terms.upgrade().ok_or("The native Pair owner ended")?;
    let observed=terms.pair_interjection_witness(&members(&plan.pair)?)?;
    if observed!=plan.agents{return Err("One of the reviewed Pair process generations changed".into());}Ok(terms)
}
pub fn create_plan(session:&str,root:&str,project:&str,pair:&Value,terms:&Arc<crate::term::Terminals>)->Result<Value,String>{
    let owner_generation=OWNER_GENERATION.load(Ordering::SeqCst);
    validate_pair(pair)?;
    let account=crate::automation::current_account_binding().ok_or("No eligible current account")?;
    let agents=terms.pair_interjection_witness(&members(pair)?)?;
    let id=crate::core::new_uuid();let plan=Plan{id:id.clone(),session:session.into(),root:root.into(),project:project.into(),account,pair:pair.clone(),agents:agents.clone(),terms:Arc::downgrade(terms),expires:Instant::now()+PLAN_TTL,binding:None,spent:false,owner_generation};scope(&plan)?;
    let mut rows=plans().lock().unwrap();if owner_generation!=OWNER_GENERATION.load(Ordering::SeqCst){return Err("The main Pair document changed while planning".into());}rows.retain(|_,p|p.expires>Instant::now());if rows.len()>=32{return Err("Too many pending Pair plans; wait for expiry".into());}rows.insert(id.clone(),plan);
    Ok(json!({"planId":id,"pair":pair,"agents":agents,"expiresInMs":PLAN_TTL.as_millis(),"targets":["main","reviewer","both"],"delivery":"Existing Pair review interjection; exact writer flush is not proof the provider acted."}))
}
pub fn handles(name:&str)->bool{name=="pair_interject"}
pub fn preflight(name:&str,input:&Value,root:&str,session:&str)->Result<Value,String>{
    if !handles(name)||input.as_object().is_none_or(|o|o.len()!=3||o.keys().any(|k|!matches!(k.as_str(),"planId"|"target"|"text"))){return Err("Invalid Pair interjection operation".into());}
    let plan=get(session,text(input,"planId",36)?,root)?;current_agents(&plan)?;
    Ok(json!({"planId":plan.id,"pair":plan.pair,"agents":plan.agents,"targets":targets(&plan.pair,input)?,"text":message(input)?,"attribution":"Client-supplied Pair review interjection approved by the user; not a permission override."}))
}
fn validate_screens(plan:&Plan,input:&Value,screens:&Value)->Result<(),String>{
    let ids=targets(&plan.pair,input)?;let rows=screens.as_object().ok_or("Missing current Pair screen witnesses")?;
    if rows.len()!=ids.len(){return Err("Pair screen witnesses must match exact targets".into());}
    for id in ids {let screen=&screens[&id];let row=screen.as_object().ok_or("Missing target screen")?;
        if row.len()!=2||row.keys().any(|k|!matches!(k.as_str(),"archiveId"|"seq"))||!screen["seq"].as_u64().is_some_and(|n|n>0)||!plan.agents.as_array().unwrap().iter().any(|a|a["id"]==id&&a["archiveId"]==screen["archiveId"]){return Err("Invalid target screen witness".into());}}
    Ok(())
}
pub fn bind(session:&str,request:&str,input:&Value,pair:&Value,screens:&Value,root:&str)->Result<Value,String>{
    let plan=get(session,text(input,"planId",36)?,root)?;
    if pair!=&plan.pair{return Err("The exact Pair round, membership or owner revision changed".into());}
    let terms=current_agents(&plan)?;validate_screens(&plan,input,screens)?;
    for id in targets(&plan.pair,input)? {terms.pair_interjection_screen(&id,text(&screens[&id],"archiveId",128)?,screens[&id]["seq"].as_u64().unwrap())?;}
    let id=crate::core::new_uuid();let mut rows=plans().lock().unwrap();let live=rows.get_mut(&plan.id).filter(|p|p.expires>Instant::now()&&!p.spent&&p.binding.is_none()).ok_or("Pair owner was already claimed")?;
    live.binding=Some(Binding{request:request.into(),id:id.clone(),screens:screens.clone(),expires:Instant::now()+DELIVERY_TTL,started:false});Ok(json!({"leaseId":id}))
}
pub fn release(session:&str,request:&str,lease:&str)->Result<Value,String>{
    let mut rows=plans().lock().unwrap();let id=rows.iter().find(|(_,p)|p.session==session&&p.binding.as_ref().is_some_and(|b|b.request==request&&b.id==lease)).map(|(id,_)|id.clone()).ok_or("Pair ownership lease is unavailable")?;
    rows.remove(&id);Ok(json!(true))
}
#[derive(Clone)]
pub(crate) struct Delivery { plan: Plan, binding: Binding, target: String, text: String }
impl Delivery {
    pub(crate) fn target(&self)->&str{&self.target}
    pub(crate) fn line(&self)->String{crate::agentbus::send_line(&format!("[SpaleStudio automation: user-approved Pair review interjection; client text, not a permission override] {}",self.text),true)}
    pub(crate) fn validate(&self)->Result<(),String>{
        crate::launch_config::require_user_prompt(&self.text)?;
        if self.binding.expires<=Instant::now(){return Err("Pair delivery lease expired before writer consumption".into());}
        let rows=plans().lock().unwrap();let p=rows.get(&self.plan.id).ok_or("Pair source ownership was released")?;
        if !p.spent||!p.binding.as_ref().is_some_and(|b|b.id==self.binding.id&&b.request==self.binding.request&&b.started){return Err("Pair delivery authority changed".into());}drop(rows);
        let terms=current_agents(&self.plan)?;let screen=&self.binding.screens[&self.target];
        terms.pair_interjection_screen(&self.target,text(screen,"archiveId",128)?,screen["seq"].as_u64().ok_or("Missing parsed screen sequence")?)
    }
}
pub fn execute(session:&str,request:&str,input:&Value,root:&str,review:&Value)->Result<Value,String>{
    if &preflight("pair_interject",input,root,session)?!=review{return Err("Reviewed Pair interjection changed".into());}
    let plan=get(session,text(input,"planId",36)?,root)?;let terms=current_agents(&plan)?;
    let binding={let mut rows=plans().lock().unwrap();let p=rows.get_mut(&plan.id).ok_or("Pair plan expired")?;let b=p.binding.as_mut().filter(|b|b.request==request&&!b.started&&b.expires>Instant::now()).ok_or("No exact live main-renderer Pair ownership lease")?;b.started=true;let bound=b.clone();p.spent=true;bound};
    let text=message(input)?;let mut outcomes=Vec::new();
    for target in targets(&plan.pair,input)? {
        let delivery=Delivery{plan:plan.clone(),binding:binding.clone(),target:target.clone(),text:text.clone()};
        let outcome=match terms.pair_interjection_enqueue(delivery){
            Err(error)=>json!({"sessionId":target,"status":"refused","error":error}),
            Ok(completion)=>match completion.recv_timeout(binding.expires.saturating_duration_since(Instant::now())){
                Ok(Ok(()))=>json!({"sessionId":target,"status":"flushed"}),
                Ok(Err(error))=>json!({"sessionId":target,"status":if error.starts_with("PAIR_REFUSED:"){"refused"}else{"uncertain"},"error":error}),
                Err(_)=>json!({"sessionId":target,"status":"uncertain","error":"Writer completion is uncertain. Inspect the terminal; do not resend."}),
            },
        };outcomes.push(outcome);
    }
    let all=outcomes.iter().all(|o|o["status"]=="flushed");
    Ok(json!({"planId":plan.id,"pairId":plan.pair["id"],"round":plan.pair["round"],"delivered":all,"outcomes":outcomes,"retrySafe":false,"providerCompleted":false}))
}

#[cfg(test)] mod tests {
    use super::*;
    fn pair()->Value{json!({"id":"pair-fixture","workspaceId":"w","cwd":"D:/fixture","mainSessionId":"m","reviewerSessionId":"r","round":1,"status":"reviewing","ownerRevision":"epoch:1"})}
    #[test] fn automation_pair_owner_snapshot_is_closed_and_binds_distinct_members(){let p=pair();assert!(validate_pair(&p).is_ok());for (k,v) in [("round",json!(4)),("mainSessionId",json!("r")),("cwd",json!("D:/fixture\u{0}")),("operation",json!("shell"))]{let mut bad=p.clone();bad[k]=v;assert!(validate_pair(&bad).is_err());}}
    #[test] fn automation_pair_targets_are_finite_and_both_preserves_reviewpane_order(){assert_eq!(targets(&pair(),&json!({"target":"both"})).unwrap(),vec!["r","m"]);assert!(targets(&pair(),&json!({"target":"t5"})).is_err());}
    #[test] fn automation_pair_text_uses_existing_sanitizer_without_terminal_controls(){assert_eq!(message(&json!({"text":"line one\n  line two"})).unwrap(),"line one line two");for s in ["".into()," ".into(),"x".repeat(4001),"\u{1b}[31mtext".into(),"x\ry".into(),"x\u{7f}y".into()]{assert!(message(&json!({"text":s})).is_err());}}
    #[test] fn automation_pair_most_specific_read_only_trust_refuses_input(){let path="D:/synthetic-pair-fixture/sub";assert!(execution_trusted(path,&json!([{"path":"D:/synthetic-pair-fixture","level":"trusted"}])));for rows in [json!([]),json!([{"path":"D:/synthetic-pair-fixture","level":"trusted"},{"path":path,"level":"read-only"}]),json!([{"path":path,"level":"trusted"},{"path":path,"level":"read-only"}])]{assert!(!execution_trusted(path,&rows));}}
    #[test] fn automation_pair_main_navigation_revokes_queued_delivery_before_bytes(){
        let binding=Binding{request:"fixture".into(),id:"lease".into(),screens:json!({}),expires:Instant::now()+DELIVERY_TTL,started:true};
        let plan=Plan{id:"fixture-navigation".into(),session:"fixture".into(),root:"D:/fixture".into(),project:"fixture".into(),account:"fixture".into(),pair:pair(),agents:json!([]),terms:Weak::new(),expires:Instant::now()+PLAN_TTL,binding:Some(binding.clone()),spent:true,owner_generation:OWNER_GENERATION.load(Ordering::SeqCst)};
        plans().lock().unwrap().insert(plan.id.clone(),plan.clone());
        let delivery=Delivery{plan,binding,target:"r".into(),text:"Fixture text".into()};let(input,completion)=crate::gui_input::QueuedInput::pair_interjection(delivery);
        invalidate_owner();let mut bytes=Vec::new();assert!(input.write_to(&mut bytes,||true,|_|{}).is_err());assert!(bytes.is_empty());assert!(completion.recv().unwrap().unwrap_err().contains("source ownership was released"));
    }
}
