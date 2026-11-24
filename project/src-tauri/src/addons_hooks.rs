use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[path = "automation_hooks_setup.rs"]
pub(crate) mod automation;

pub const REVISION: &str = "focus-hooks-2026-09-27";
const PROVIDERS: [(&str,&str,&str);8] = [
    ("claude","Claude Code","claude"),("codex","Codex","codex"),
    ("opencode","OpenCode","opencode"),("kimi","Kimi","kimi"),
    ("cursor","Cursor","cursor-agent"),("droid","Droid","droid"),
    ("copilot","Copilot","copilot"),("antigravity","Antigravity","agy"),
];
#[derive(Debug,Clone)]
pub(crate) struct Configuration { pub state: &'static str, pub error: Option<String> }
impl Configuration {
    pub fn current()->Self {Self{state:"current",error:None}}
    pub fn missing()->Self {Self{state:"missing",error:None}}
    pub fn outdated()->Self {Self{state:"outdated",error:None}}
    pub fn conflict(s:impl Into<String>)->Self {Self{state:"conflict",error:Some(s.into())}}
    pub fn error(s:impl Into<String>)->Self {Self{state:"error",error:Some(s.into())}}
    pub fn as_dependency(mut self)->Self { if self.state=="missing" {self.state="outdated";} self }
    pub fn combine(self,other:Self)->Self {
        for state in ["error","conflict","outdated"] {if self.state==state {return self;} if other.state==state{return other;}}
        if self.state=="current" && other.state=="current" {Self::current()}
        else if self.state=="missing" && other.state=="missing" {Self::missing()} else {Self::outdated()}
    }
}
pub(crate) fn read_text(path:&Path)->Result<Option<String>,String> {
    if let Some(result)=automation::read(path){return match result{Ok(text)=>Ok(Some(text)),Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(None),Err(_)=>Err("Hook checkpoint read was refused".into())};}
    use std::io::Read;
    let f=match std::fs::File::open(path) {Ok(f)=>f,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return Ok(None),Err(_)=>return Err("A hook file could not be read. Nothing was changed.".into())};
    let mut bytes=Vec::new();
    f.take(2*1024*1024+1).read_to_end(&mut bytes).map_err(|_|"A hook file could not be read.")?;
    if bytes.len()>2*1024*1024 {return Err("A hook file is too large to inspect safely.".into());}
    String::from_utf8(bytes).map(Some).map_err(|_|"A hook file is not UTF-8.".into())
}
pub(crate) fn inspect_script(path:&Path,expected:&str,marker:&str)->Configuration {
    match read_text(path) {
        Ok(None)=>Configuration::missing(),Err(e)=>Configuration::error(e),
        Ok(Some(text)) if text==expected=>Configuration::current(),
        Ok(Some(text)) if text.contains(marker)=>Configuration::outdated(),
        Ok(Some(_))=>Configuration::conflict("A bundled script path contains a custom file; it was preserved."),
    }
}
fn owned_entries(doc:&Value,ours:impl Fn(&Value)->bool)->Result<Value,Configuration> {
    let Some(root)=doc.as_object() else{return Err(Configuration::conflict("The hook configuration is not an object."));};
    if root.get("disableAllHooks").and_then(Value::as_bool)==Some(true) {return Err(Configuration::conflict("Hooks are disabled in this CLI configuration."));}
    let Some(hooks)=root.get("hooks") else{return Ok(json!({}));};
    let Some(hooks)=hooks.as_object() else{return Err(Configuration::conflict("The hook configuration has an unsupported shape."));};
    let mut selected=serde_json::Map::new();
    for (event,entries) in hooks {
        let Some(entries)=entries.as_array() else{return Err(Configuration::conflict("A hook event is not a list; configuration was preserved."));};
        let mut owned=Vec::new();
        for entry in entries {
            if !entry.is_object(){return Err(Configuration::conflict("A hook entry has an unsupported shape."));}
            if let Some(nested)=entry.get("hooks") {
                let Some(nested)=nested.as_array() else{return Err(Configuration::conflict("A hook group has an unsupported shape."));};
                if nested.iter().any(|h| !h.is_object()) {return Err(Configuration::conflict("A hook handler has an unsupported shape."));}
                let keep:Vec<_>=nested.iter().filter(|h|ours(h)).cloned().collect();
                if !keep.is_empty() {let mut group=entry.clone();group["hooks"]=json!(keep);owned.push(group);}
            } else if ours(entry) {owned.push(entry.clone());}
        }
        if !owned.is_empty() {selected.insert(event.clone(),json!(owned));}
    }
    Ok(Value::Object(selected))
}
pub(crate) fn inspect_json(path:&Path,expected:&Value,ours:impl Fn(&Value)->bool)->Configuration {
    let text=match read_text(path){Ok(Some(t))=>t,Ok(None)=>return Configuration::missing(),Err(e)=>return Configuration::error(e)};
    let doc=match serde_json::from_str::<Value>(&text){Ok(d)=>d,Err(_)=>return Configuration::conflict("The hook configuration is invalid JSON; it was preserved.")};
    compare_json(&doc,expected,ours)
}
fn compare_json(doc:&Value,expected:&Value,ours:impl Fn(&Value)->bool)->Configuration {
    let actual=match owned_entries(doc,ours){Ok(v)=>v,Err(e)=>return e};
    if actual.as_object().is_some_and(|v|v.is_empty()){Configuration::missing()}
    else if &actual==expected {Configuration::current()} else {Configuration::outdated()}
}
fn outdated_part(id:&str,state:&str)->u8 {
    if state!="outdated" {return 0;}
    if id=="claude" {crate::hooks::outdated_part()} else {9}
}
fn configuration(id:&str)->Configuration {
    if id=="claude" {crate::hooks::addon_configuration()} else {crate::agenthooks::addon_configuration(id)}
}
fn cli_available(command:&str)->bool {
    if automation::active(){crate::toolchain::locate_cli_evidence(command).is_some()}
    else{crate::toolchain::locate_cli(command).is_some()}
}
fn receipt_path()->PathBuf {crate::core::shared_dir().join("studio-hook-bundle.json")}
fn receipt()->Result<Value,String> {
    match read_text(&receipt_path())? {
        None=>Ok(json!({"schema":1,"owner":"spalestudio","bundleRevision":REVISION,"providers":{}})),
        Some(text)=> {
            let v:Value=serde_json::from_str(&text).map_err(|_|"The hook bundle receipt could not be read; it was preserved.")?;
            if v["schema"]!=1 || v["owner"]!="spalestudio" || !v["providers"].is_object() {return Err("The hook bundle receipt is not supported by this Studio build.".into());}
            let Some(rev)=v["bundleRevision"].as_str() else {return Err("The hook bundle revision is missing.".into());};
            if rev>REVISION {return Err("A newer Studio hook bundle owns this configuration. Use that Studio build to manage it.".into());}
            Ok(v)
        }
    }
}
fn write_receipt(doc:&Value)->Result<(),String> {
    let text=serde_json::to_string_pretty(doc).map_err(|_|"Could not encode the hook bundle receipt.")?;
    if !crate::hooks::write_script(&receipt_path(),&text) {return Err("Could not save the hook bundle receipt.".into());}
    Ok(())
}
fn mutation_lock()->Result<std::fs::File,String> {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::create_dir_all(crate::core::shared_dir()).map_err(|_|"Could not prepare the add-on folder.")?;
    let file=std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).share_mode(0).custom_flags(0x00200000)
        .open(crate::core::shared_dir().join("studio-hook-bundle.lock"))
        .map_err(|_|"Another Spale app is changing hooks. Wait for it to finish, then try again.")?;
    automation::validate_lock(&file)?;Ok(file)
}
pub fn status()->Value {
    let node=cli_available("node");
    let providers:Vec<Value>=PROVIDERS.iter().map(|(id,name,command)|{
        let available=cli_available(command);
        let c=configuration(id);
        json!({"id":id,"name":name,"cliAvailable":available,"configuration":c.state,
            "state":if available {c.state}else{"provider-missing"},"capabilities":[],"error":c.error,
            "canCompose":*id=="codex" && crate::agenthooks::can_compose_codex_notify(),
            "outdatedPart":outdated_part(id,c.state)})
    }).collect();
    let listening=crate::hooks::state()["listening"].as_bool().unwrap_or(false);
    json!({"schema":1,"bundleRevision":REVISION,"available":true,"nodeAvailable":node,
        "listener":{"listening":listening},"providers":providers})
}

pub(crate) fn automation_metadata()->Value {
    automation_projection(crate::toolchain::locate_cli_evidence("node").is_some(),
        crate::hooks::automation_listener_listening(), |id,command| {
            (crate::toolchain::locate_cli_evidence(command).is_some(),configuration(id))
        })
}
fn automation_projection(node:bool,listening:bool,inspect:impl Fn(&str,&str)->(bool,Configuration))->Value {
    let providers:Vec<Value>=PROVIDERS.iter().map(|(id,_,command)|{
        let (available,c)=inspect(id,command);
        let state=if matches!(c.state,"current"|"missing"|"outdated"|"conflict"|"error"){c.state}else{"error"};
        json!({"id":id,"cliPresent":available,"configuration":state,
            "state":if available {state}else{"provider-missing"}})
    }).collect();
    json!({"schema":1,"bundleRevision":REVISION,"scope":"OS-profile installed hook bundle metadata",
        "nodePresent":node,"listener":{"listening":listening},
        "providers":providers,"networkChecked":false,"processesStarted":false,"configurationChanged":false})
}
pub fn ensure_ready_for_swarm(id:&str,emit:impl Fn(&str,Value)+Send+Sync+'static)->Value {
    let emit=std::sync::Arc::new(emit);
    let mut updated:Option<bool>=None;
    let mut part:u8=0;
    let mut after:Option<&'static str>=None;
    let out=(||->Result<(),String>{
        if !crate::agenthooks::swarm_hook_supported(id) {return Err("This CLI has no verified automatic handoff adapter.".into());}
        if !cli_available("node") {return Err("Node.js is missing. Install Node.js, then enable agent hooks in Addons.".into());}
        let mut state=configuration(id);
        if state.state=="outdated" {
            part=outdated_part(id,state.state);
            let e=emit.clone();
            let result=mutation_lock().and_then(|_lock|install_locked(id,move|n,v|e(n,v)));
            updated=Some(result.is_ok());
            result.map_err(|e|format!("Agent hooks were outdated and could not be updated: {e}"))?;
            state=configuration(id);
            after=Some(state.state);
        }
        if state.state!="current" {return Err(format!("Agent hooks are {}. Enable or update this provider in Addons to use automatic handoff.",state.state));}
        let e=emit.clone();
        crate::hooks::ensure_existing_listener(move|n,v|e(n,v))
    })();
    let mut answer=json!({"cooperative":out.is_ok(),"reason":out.err()});
    if let Some(ok)=updated {answer["updated"]=json!(ok);answer["part"]=json!(part);if let Some(a)=after {answer["after"]=json!(a);}}
    answer
}
pub fn install(id:&str,emit:impl Fn(&str,Value)+Send+Sync+'static)->Value {
    let out=(||->Result<(),String>{
        let _lock=mutation_lock()?;
        install_locked(id,emit)
    })();
    json!({"ok":out.is_ok(),"error":out.err(),"snapshot":status()})
}
fn install_locked(id:&str,emit:impl Fn(&str,Value)+Send+Sync+'static)->Result<(),String> {
        let Some((_,_,command))=PROVIDERS.iter().find(|p|p.0==id) else{return Err("Unknown hook add-on.".into());};
        let mut doc=receipt()?;
        if !cli_available(command) {return Err("Install this CLI before adding its hooks.".into());}
        if !cli_available("node") {return Err("Install Node.js before adding hook relays.".into());}
        let dependencies=crate::agenthooks::addon_dependencies(id);
        if matches!(dependencies.state,"conflict"|"error") {return Err(dependencies.error.unwrap_or_else(||"A shared hook script cannot be safely changed.".into()));}
        let initial=if id=="codex" {crate::agenthooks::addon_install_configuration(id)} else {configuration(id)};
        if matches!(initial.state,"conflict"|"error") {return Err(initial.error.unwrap_or_else(||"The existing configuration could not be safely changed.".into()));}
        doc["bundleRevision"]=json!(REVISION);doc["status"]=json!("preparing");
        doc["updatedAt"]=json!(crate::core::now_iso());write_receipt(&doc)?;
        let result=if id=="antigravity" {crate::agenthooks::install(id)} else {crate::agenthooks::ensure_addon(id)};
        let configured=result["ok"]==true || result["cooperative"]==true;
        if !configured {return Err(result["error"].as_str().or_else(||result["reason"].as_str()).unwrap_or("Could not install this hook configuration.").into());}
        crate::hooks::ensure_swarm_listener(emit)?;
        let current=configuration(id);
        if current.state!="current" {return Err(current.error.unwrap_or_else(||"The installed hook files did not match this bundle.".into()));}
        doc["providers"][id]=json!({"revision":REVISION,"installedAt":crate::core::now_iso()});
        doc["status"]=json!("verified");doc["updatedAt"]=json!(crate::core::now_iso());write_receipt(&doc)?;
        Ok(())
}
pub fn uninstall(id:&str)->Value {
    let out=(||->Result<(),String>{
        let _lock=mutation_lock()?;
        uninstall_locked(id)
    })();
    json!({"ok":out.is_ok(),"error":out.err(),"snapshot":status()})
}
fn uninstall_locked(id:&str)->Result<(),String> {
        if !PROVIDERS.iter().any(|p|p.0==id){return Err("Unknown hook add-on.".into());}
        let mut doc=receipt()?;
        let before=configuration(id);
        if matches!(before.state,"conflict"|"error") {return Err(before.error.unwrap_or_else(||"This configuration cannot be removed safely.".into()));}
        let result=if id=="claude" {crate::hooks::remove_addon_entries()} else {crate::agenthooks::uninstall(id)};
        if result["ok"]!=true {return Err(result["error"].as_str().or_else(||result["message"].as_str()).unwrap_or("Could not remove hook entries.").into());}
        let removed=if id=="codex" {crate::agenthooks::codex_addon_is_removed()} else {configuration(id).state=="missing"};
        if !removed {return Err("Some hook entries remain; their removal could not be verified.".into());}
        if let Some(providers)=doc["providers"].as_object_mut(){providers.remove(id);}
        doc["updatedAt"]=json!(crate::core::now_iso());write_receipt(&doc)?;
        Ok(())
}
pub fn is_managed_bundle()->bool { receipt_path().try_exists().unwrap_or(true) }
pub fn has_managed_hooks()->bool {
    let Ok(doc)=receipt() else{return false;};
    let installed=|id:&str|matches!(configuration(id).state,"current"|"outdated");
    let explicitly_managed=doc["providers"].as_object().is_some_and(|rows|rows.keys().any(|id|PROVIDERS.iter().any(|p|p.0==id.as_str()) && installed(id)));
    explicitly_managed || (crate::hooks::is_installed() && PROVIDERS.iter().any(|p|installed(p.0)))
}
#[cfg(test)]
mod tests {
    #[test]
    fn automation_addons_projection_returns_fixed_states_without_error_or_secret_prose() {
        let value=super::automation_projection(true,false,|id,_| {
            (id!="claude",super::Configuration{state:if id=="codex"{"private-state"}else{"conflict"},error:Some("private-token-command-path".into())})
        });
        let rows=value["providers"].as_array().unwrap();
        assert_eq!(rows.len(),8);
        assert_eq!(rows[0]["state"],"provider-missing");
        assert_eq!(rows[1]["configuration"],"error");
        assert_eq!(value["listener"]["listening"],false);
        assert_eq!(value["configurationChanged"],false);
        assert!(!value.to_string().contains("private-"));
        assert!(rows.iter().all(|row| row.as_object().unwrap().len()==4));
    }
    use super::*;
    fn ours(v:&Value)->bool{v["command"].as_str().is_some_and(|s|s.starts_with("spale "))}
    fn expected()->Value{json!({"Stop":[{"matcher":"*","hooks":[{"command":"spale current","type":"command"}]}]})}
    #[test] fn exact_owned_entries_are_required_and_foreign_entries_survive_inspection(){
        let mut d=json!({"hooks":expected()});d["hooks"]["Stop"][0]["hooks"].as_array_mut().unwrap().push(json!({"command":"custom"}));
        let copy=d.clone();assert_eq!(compare_json(&d,&expected(),ours).state,"current");assert_eq!(d,copy);
        d["hooks"]["Stop"][0]["matcher"]=json!("wrong");assert_eq!(compare_json(&d,&expected(),ours).state,"outdated");
    }
    #[test] fn disabled_malformed_and_partial_are_not_current(){
        assert_eq!(compare_json(&json!({"hooks":[]}),&expected(),ours).state,"conflict");
        assert_eq!(compare_json(&json!({"disableAllHooks":true,"hooks":expected()}),&expected(),ours).state,"conflict");
        assert_eq!(compare_json(&json!({"hooks":{"Stop":[{"command":"custom"}]}}),&expected(),ours).state,"missing");
        assert_eq!(Configuration::current().combine(Configuration::missing()).state,"outdated");
        assert_eq!(Configuration::missing().combine(Configuration::missing()).state,"missing");
    }
    #[test] fn script_proof_requires_exact_bytes_and_preserves_custom_content(){
        let dir=std::env::temp_dir().join(format!("spale-addon-probe-{}",crate::core::new_uuid()));std::fs::create_dir_all(&dir).unwrap();let path=dir.join("relay.mjs");
        assert_eq!(inspect_script(&path,"spale current","spale").state,"missing");
        std::fs::write(&path,"spale old").unwrap();assert_eq!(inspect_script(&path,"spale current","spale").state,"outdated");
        std::fs::write(&path,"custom").unwrap();assert_eq!(inspect_script(&path,"spale current","spale").state,"conflict");assert_eq!(std::fs::read_to_string(&path).unwrap(),"custom");
        std::fs::write(&path,"spale current").unwrap();assert_eq!(inspect_script(&path,"spale current","spale").state,"current");std::fs::remove_dir_all(dir).unwrap();
    }
}
