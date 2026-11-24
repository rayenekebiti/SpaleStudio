use serde_json::{json, Value};
use sha2::Sha256;
use std::{cell::RefCell, collections::BTreeSet, fs::{File, OpenOptions}, io::{Read, Write}, path::{Component, Path, PathBuf}};

const LIMIT: usize = 2 * 1024 * 1024;
fn witness(bytes:&[u8])->Result<String,String>{
    use hmac::{Hmac,KeyInit,Mac};use std::sync::OnceLock;
    static KEY:OnceLock<[u8;32]>=OnceLock::new();
    if KEY.get().is_none(){let mut key=[0u8;32];getrandom::fill(&mut key).map_err(|_|"Cannot bind private hook review")?;let _=KEY.set(key);}
    let mut mac=Hmac::<Sha256>::new_from_slice(KEY.get().ok_or("Hook review witness unavailable")?).map_err(|_|"Cannot bind hook review")?;
    mac.update(b"spale-reviewed-hooks-v1\0");mac.update(bytes);Ok(mac.finalize().into_bytes().iter().map(|b|format!("{b:02x}")).collect())
}
fn key(path:&Path)->String {path.to_string_lossy().replace('\\',"/").to_ascii_lowercase()}
fn local(path:&Path)->Result<(),String> {
    let s=path.to_string_lossy().replace('\\',"/");
    if !path.is_absolute() || s.len()>2048 || s.starts_with("//") || s.get(2..).is_none_or(|s|s.contains(':')) || s.chars().any(char::is_control)
        || path.components().any(|c|matches!(c,Component::ParentDir|Component::CurDir)) {return Err("Hooks require fixed absolute local profile paths without traversal or alternate streams".into());} Ok(())
}
fn identity(file:&File,path:&Path,dir:bool)->Result<Value,String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};
    let meta=file.metadata().map_err(|_|"Cannot inspect held hook configuration")?;
    let mut info=BY_HANDLE_FILE_INFORMATION::default();
    unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info)}.map_err(|_|"Cannot identify held hook configuration")?;
    if meta.is_dir()!=dir || (!dir&&!meta.is_file()) || info.dwFileAttributes&0x400!=0 || (!dir&&info.nNumberOfLinks!=1) {return Err("Linked, junction or hard-linked hook configuration must be managed manually".into());}
    Ok(json!({"path":path,"identity":[info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow],"bytes":if dir{0}else{meta.len()}}))
}
pub(crate) fn validate_lock(file:&File)->Result<(),String>{identity(file,&crate::core::shared_dir().join("studio-hook-bundle.lock"),false).map(|_|())}
struct Target {path:PathBuf,writable:bool,_parents:Vec<File>,file:Option<File>,bytes:Vec<u8>,metadata:Value,missing:Vec<PathBuf>}
fn target(path:PathBuf,writable:bool,write:bool)->Result<Target,String> {
    use std::os::windows::fs::OpenOptionsExt;
    local(&path)?;
    let parent=path.parent().ok_or("Hook configuration parent unavailable")?;
    let mut nearest=parent.to_owned();let mut missing=Vec::new();
    loop {match std::fs::symlink_metadata(&nearest) {
        Ok(_)=>break,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{missing.push(nearest.clone());nearest=nearest.parent().ok_or("Hook volume unavailable")?.to_owned();},
        Err(_)=>return Err("Cannot inspect hook profile directories".into()),
    }}
    missing.reverse();
    let parents=crate::automation_browser::lock_directory(&nearest)?;
    let ancestor=identity(parents.last().ok_or("Hook ancestor unavailable")?,&nearest,true)?;
    let mut options=OpenOptions::new();options.read(true).share_mode(1).custom_flags(0x00200000);
    if write&&writable {options.access_mode(0x80000000|0x00010000);}
    let file=if !missing.is_empty(){None}else{match options.open(&path){Ok(f)=>Some(f),Err(e) if e.kind()==std::io::ErrorKind::NotFound=>None,Err(_)=>return Err("Hook configuration is busy or cannot be read".into())}};
    let mut bytes=Vec::new();
    let metadata=if let Some(file)=&file {
        let id=identity(file,&path,false)?;
        if id["bytes"].as_u64().unwrap_or(u64::MAX)>LIMIT as u64{return Err("Hook configuration exceeds 2 MiB".into());}
        file.take(LIMIT as u64+1).read_to_end(&mut bytes).map_err(|_|"Cannot read held hook configuration")?;
        if bytes.len()>LIMIT||std::str::from_utf8(&bytes).is_err(){return Err("Hook configuration must be bounded UTF-8".into());}
        json!({"path":path,"exists":true,"file":id,"witness":witness(&bytes)?,"ancestor":ancestor,"missingDirectories":missing,"mayWrite":writable})
    }else{json!({"path":path,"exists":false,"ancestor":ancestor,"missingDirectories":missing,"mayWrite":writable})};
    Ok(Target{path,writable,_parents:parents,file,bytes,metadata,missing})
}
fn inputs<'a>(name:&str,input:&'a Value)->Result<(&'a str,&'a str),String> {
    if !handles(name){return Err("Unknown hook setup operation".into());}
    let object=input.as_object().ok_or("Hook setup arguments must be an object")?;
    let keys=if name=="agent_hooks_plan"{vec!["provider","action"]}else{vec!["provider","action","expectedRevision"]};
    if object.len()!=keys.len()||object.keys().any(|k|!keys.contains(&k.as_str())){return Err("Unexpected or missing hook setup arguments".into());}
    let id=input["provider"].as_str().filter(|id|super::PROVIDERS.iter().any(|p|p.0==*id)).ok_or("Unsupported hook provider")?;
    let action=input["action"].as_str().filter(|s|matches!(*s,"install"|"update"|"uninstall"|"enable_listener")).ok_or("Unsupported hook action")?;
    if name=="agent_hooks_apply"&&!input["expectedRevision"].as_str().is_some_and(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_hexdigit())){return Err("Use the exact revision from agent_hooks_plan".into());}
    Ok((id,action))
}
pub fn handles(name:&str)->bool {matches!(name,"agent_hooks_plan"|"agent_hooks_apply")}
fn footprint(id:&str,action:&str)->Result<Vec<(PathBuf,bool)>,String> {
    let install=matches!(action,"install"|"update");let remove=action=="uninstall";
    let shared=crate::core::shared_dir();
    let mut paths=vec![(shared.join("notify.json"),install),(shared.join("spalecontest-agent.mjs"),install),(shared.join("spalecontest-agent-hook.mjs"),install),(super::receipt_path(),install||remove)];
    for p in crate::agenthooks::automation_configuration_paths(id)?{paths.push((p,install||remove));}
    if id=="codex"{paths.push((shared.join("spalecontest-codex-notify-chain.mjs"),install));}
    let mut seen=BTreeSet::new();for(p,_)in &paths{if !seen.insert(key(p)){return Err("Hook configuration paths alias each other".into());}}
    paths.sort_by_key(|(p,_)|key(p));Ok(paths)
}
struct Capture {targets:Vec<Target>,plan:Value,account:String}
fn capture(name:&str,input:&Value,root:&str,write:bool)->Result<Capture,String> {
    let (id,action)=inputs(name,input)?;
    let account=crate::automation::current_account_binding().ok_or("A verified Studio account is required for hook setup")?;
    let mut targets:Vec<Target>=footprint(id,action)?.into_iter().map(|(p,w)|target(p,w,write)).collect::<Result<_,_>>()?;
    if !targets.iter().any(|t|t.path==super::receipt_path()&&t.missing.is_empty()){return Err("Initialize the Studio shared profile before configuring hooks".into());}
    if id=="codex" {
        let config=targets.iter().find(|t|t.path.file_name().is_some_and(|p|p=="config.toml")).ok_or("Codex checkpoint unavailable")?;
        for path in crate::agenthooks::automation_notify_metadata_paths(std::str::from_utf8(&config.bytes).map_err(|_|"Invalid Codex checkpoint")?)? {
            if !targets.iter().any(|t|key(&t.path)==key(&path)){targets.push(target(path,false,false)?);}
        }
    }
    let notify=targets.iter().find(|t|t.path.file_name().is_some_and(|n|n=="notify.json")).ok_or("Hook token checkpoint missing")?;
    if notify.file.is_some()&&!serde_json::from_slice::<Value>(&notify.bytes).is_ok_and(|v|v.is_object()){return Err("The existing hook token/preferences document is invalid; it was preserved".into());}
    let guard=start(Context{targets,account:Some(account.clone()),error:None,changes:vec![],directories:vec![],retained:vec![],writes:0,effects:false})?;
    let configuration=if id=="codex"&&matches!(action,"install"|"update"){crate::agenthooks::addon_install_configuration(id)}else{super::configuration(id)};
    checkpoint()?;
    let targets=IO.with(|c|c.borrow_mut().take()).ok_or("Hook inspection ended unexpectedly")?.targets;
    drop(guard);
    if matches!(configuration.state,"conflict"|"error"){return Err("The provider configuration conflicts with this bundle or cannot be inspected; use the existing Hooks settings to review it".into());}
    if action=="update"&&configuration.state!="outdated"{return Err("Update requires this provider's currently outdated hook bundle".into());}
    if action=="uninstall"&&!matches!(configuration.state,"current"|"outdated"){return Err("Uninstall requires installed or outdated owned hook entries".into());}
    if action=="enable_listener"&&configuration.state!="current"{return Err("Enable listener requires the exact current installed hook bundle and existing token".into());}
    let command=super::PROVIDERS.iter().find(|p|p.0==id).unwrap().2;
    let node=crate::toolchain::locate_cli_evidence("node").is_some();let cli=crate::toolchain::locate_cli_evidence(command).is_some();
    if action!="uninstall"&&(!node||!cli){return Err("Install the selected CLI and Node.js before enabling hooks".into());}
    let mut plan=json!({"provider":id,"action":action,"bundleRevision":super::REVISION,"accountBinding":account,"projectGrantRoot":root,
        "scope":"persistent OS-profile hook configuration across projects","configuration":configuration.state,"nodePresent":node,"cliPresent":cli,
        "listenerWasRunning":crate::hooks::automation_listener_listening(),"listenerWasRequired":crate::hooks::automation_listener_required(),"targets":targets.iter().map(|t|t.metadata.clone()).collect::<Vec<_>>(),
        "effects":{"persistentConfiguration":matches!(action,"install"|"update"|"uninstall"),"mayCreateCredential":matches!(action,"install"|"update"),
            "listener":if action=="uninstall"{Value::Null}else{json!({"address":"127.0.0.1","port":47655,"path":"/spale-notify/v1","authentication":"existing or newly created OS-profile token; never returned","lifetime":"app operational hook listener; may remain needed by other running tasks"})},
            "futureExecution":"The selected provider runs Studio's bundled Node.js hooks on its lifecycle events; existing unrelated hooks and Codex notify composition are preserved",
            "uninstall":"Removes only owned entries; shared scripts, token and listener remain available to other providers/tasks",
            "recovery":"Changed original files are retained at unique sibling .spale-hook-recovery-* paths; partial results enumerate every retained/published file",
            "directories":"Missing reviewed provider directories may be created after the bundle lock is acquired",
            "canonicalLock":crate::core::shared_dir().join("studio-hook-bundle.lock"),
            "existingSessions":"Restart existing provider sessions manually to load configuration changes; no provider is started, stopped or restarted here"}});
    let revision=witness(plan.to_string().as_bytes())?;plan["revision"]=json!(revision);
    if name=="agent_hooks_apply"&&input["expectedRevision"]!=plan["revision"]{return Err("Hook files, account or listener changed; review a fresh agent_hooks_plan".into());}
    Ok(Capture{targets,plan,account})
}

struct Context {targets:Vec<Target>,account:Option<String>,error:Option<String>,changes:Vec<Value>,directories:Vec<PathBuf>,retained:Vec<File>,writes:usize,effects:bool}
thread_local! {static IO:RefCell<Option<Context>>=const{RefCell::new(None)};}
pub(crate) fn active()->bool {IO.with(|c|c.borrow().is_some())}
pub(crate) fn checkpoint()->Result<(),String> {IO.with(|c|match c.borrow().as_ref(){Some(c)=>c.check(),None=>Ok(())})}
pub(crate) fn read(path:&Path)->Option<std::io::Result<String>>{
    IO.with(|c|{let mut borrowed=c.borrow_mut();let context=borrowed.as_mut()?;
        if let Err(e)=context.check(){return Some(Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,e)));}
        let Some(target)=context.targets.iter().find(|t|key(&t.path)==key(path)) else{
            let message="Hook setup requested an unreviewed read dependency";
            context.error=Some(message.into());return Some(Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied,message)));
        };
        Some(if target.file.is_none(){Err(std::io::Error::from(std::io::ErrorKind::NotFound))}else{String::from_utf8(target.bytes.clone()).map_err(|_|std::io::Error::from(std::io::ErrorKind::InvalidData))})
    })
}
impl Context {
    fn check(&self)->Result<(),String>{
        if let Some(error)=&self.error{return Err(error.clone());}
        if self.account.as_ref().is_some_and(|a|crate::automation::current_account_binding().as_ref()!=Some(a)){return Err("Hook setup account changed before the next effect".into());}Ok(())
    }
    fn prepare(&mut self)->Result<(),String>{
        let mut made=BTreeSet::new();
        for target in &mut self.targets {if !target.writable{continue;}for path in &target.missing {
            if made.contains(&key(path)){continue;}
            if self.account.as_ref().is_some_and(|a|crate::automation::current_account_binding().as_ref()!=Some(a)){return Err("Hook account changed before preparing a directory".into());}
            std::fs::create_dir(path).map_err(|_|"A reviewed missing hook directory changed or could not be created")?;
            self.directories.push(path.clone());
            let held=crate::automation_browser::lock_directory(path)?;
            identity(held.last().ok_or("New hook directory identity unavailable")?,path,true)?;
            target._parents.extend(held);made.insert(key(path));
        }}Ok(())
    }
    fn change(&mut self,path:&Path,text:Option<&str>,expected:Option<&str>)->Result<(),String>{
        self.check()?;if !self.effects{return Err("Hook inspection cannot create persistent effects".into());}self.writes+=1;if self.writes>32{return Err("Hook setup exceeded its bounded write budget".into());}
        let index=self.targets.iter().position(|t|key(&t.path)==key(path)&&t.writable).ok_or("The hook installer requested an unreviewed path; no write was allowed")?;
        let target=&mut self.targets[index];
        if text.is_some_and(|s|s.len()>LIMIT){return Err("New hook configuration exceeds 2 MiB".into());}
        if let Some(expected)=expected{if target.file.is_none(){return Ok(());}if target.bytes!=expected.as_bytes(){return Err("The OpenCode plugin is not the exact bundled file; it was preserved".into());}}
        if text.is_some_and(|s|target.file.is_some()&&target.bytes==s.as_bytes()){return Ok(());}
        let parent=target.path.parent().ok_or("Hook target parent unavailable")?;
        let stage=if let Some(text)=text{Some(create_stage_preserving_acl(&parent.join(format!(".spale-hook-stage-{}",crate::core::new_uuid())),text,target.file.as_ref())?)}else{None};
        let recovery=parent.join(format!(".spale-hook-recovery-{}",crate::core::new_uuid()));
        if let Some(file)=target.file.as_ref(){
            if crate::automation_skills_local::rename_held(file,recovery.file_name().unwrap()).is_err(){if let Some(stage)=&stage{let _=crate::automation_skills_local::discard_held(stage);}return Err("The exact reviewed hook file could not be retained; it was preserved".into());}
            self.changes.push(json!({"path":target.path,"status":"retained","recoveryPath":recovery,"witness":witness(&target.bytes)?}));
        }
        if let Some(stage)=stage{
            if crate::automation_skills_local::rename_held(&stage,target.path.file_name().unwrap()).is_err(){
                let restored=target.file.as_ref().is_some_and(|f|crate::automation_skills_local::rename_held(f,target.path.file_name().unwrap()).is_ok());
                self.changes.push(json!({"path":target.path,"status":if restored{"restored"}else{"publication-refused"},"recoveryPath":if target.file.is_some()&&!restored{json!(recovery)}else{Value::Null}}));
                let _=crate::automation_skills_local::discard_held(&stage);return Err("A concurrent hook target was preserved; inspect the reported recovery outcome".into());
            }
            if let Some(old)=target.file.take(){self.retained.push(old);}target.file=Some(stage);target.bytes=text.unwrap().as_bytes().to_vec();
            self.changes.push(json!({"path":target.path,"status":"published","witness":witness(&target.bytes)?}));
        }else{
            if let Some(old)=target.file.take(){self.retained.push(old);}target.bytes.clear();self.changes.push(json!({"path":target.path,"status":"removed-owned-file","recoveryPath":recovery}));
        }Ok(())
    }
}
struct Security(windows::Win32::Security::PSECURITY_DESCRIPTOR);
impl Drop for Security {fn drop(&mut self){unsafe{let _=windows::Win32::Foundation::LocalFree(Some(windows::Win32::Foundation::HLOCAL(self.0.0)));}}}
fn security(file:&File)->Result<(Security,*mut windows::Win32::Security::ACL,u16),String>{
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{Foundation::HANDLE,Security::{Authorization::{GetSecurityInfo,SE_FILE_OBJECT},DACL_SECURITY_INFORMATION,PSECURITY_DESCRIPTOR,GetSecurityDescriptorControl}};
    let mut descriptor=PSECURITY_DESCRIPTOR::default();let mut dacl=std::ptr::null_mut();
    let error=unsafe{GetSecurityInfo(HANDLE(file.as_raw_handle()),SE_FILE_OBJECT,DACL_SECURITY_INFORMATION,None,None,Some(&mut dacl),None,Some(&mut descriptor))};
    if error.0!=0{return Err("Cannot preserve reviewed configuration access permissions".into());}
    let descriptor=Security(descriptor);let mut control=0;let mut revision=0;
    unsafe{GetSecurityDescriptorControl(descriptor.0,&mut control,&mut revision)}.map_err(|_|"Cannot inspect reviewed configuration access permissions")?;
    Ok((descriptor,dacl,control))
}
pub(crate) fn create_stage_preserving_acl(path:&Path,text:&str,source:Option<&File>)->Result<File,String>{
    create_stage_preserving_acl_bytes(path,text.as_bytes(),source)
}
pub(crate) fn create_stage_preserving_acl_bytes(path:&Path,bytes:&[u8],source:Option<&File>)->Result<File,String>{
    use std::os::windows::{ffi::OsStrExt,io::FromRawHandle};
    use windows::{core::PCWSTR,Win32::{Security::SECURITY_ATTRIBUTES,Storage::FileSystem::{CreateFileW,CREATE_NEW,FILE_SHARE_READ,FILE_FLAG_OPEN_REPARSE_POINT}}};
    let security=source.map(security).transpose()?.map(|v|v.0);
    let attributes=SECURITY_ATTRIBUTES{nLength:std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,lpSecurityDescriptor:security.as_ref().map_or(std::ptr::null_mut(),|s|s.0.0),bInheritHandle:false.into()};
    let path:Vec<u16>=path.as_os_str().encode_wide().chain(Some(0)).collect();
    let handle=unsafe{CreateFileW(PCWSTR(path.as_ptr()),0x80000000|0x40000000|0x00010000,FILE_SHARE_READ,security.as_ref().map(|_|&attributes as *const _),CREATE_NEW,FILE_FLAG_OPEN_REPARSE_POINT,None)}.map_err(|_|"Cannot reserve reviewed staging file with its original access permissions")?;
    let mut file=unsafe{File::from_raw_handle(handle.0)};
    if file.write_all(bytes).and_then(|_|file.sync_all()).is_err(){let _=crate::automation_skills_local::discard_held(&file);return Err("Cannot save reviewed staging bytes; existing files were preserved".into());}Ok(file)
}
pub(crate) fn write(path:&Path,text:&str)->Option<Result<(),String>>{io_change(path,Some(text),None)}
pub(crate) fn remove(path:&Path,expected:&str)->Option<Result<(),String>>{io_change(path,None,Some(expected))}
fn io_change(path:&Path,text:Option<&str>,expected:Option<&str>)->Option<Result<(),String>> {
    IO.with(|cell|{let mut borrowed=cell.borrow_mut();let context=borrowed.as_mut()?;let result=context.change(path,text,expected);if let Err(e)=&result{context.error=Some(e.clone());}Some(result)})
}
struct Guard;
impl Drop for Guard {fn drop(&mut self){IO.with(|c|{c.borrow_mut().take();});}}
fn start(context:Context)->Result<Guard,String>{IO.with(|c|{let mut c=c.borrow_mut();if c.is_some(){return Err("Nested hook setup is not supported".into());}*c=Some(context);Ok(Guard)})}
pub fn preflight(name:&str,input:&Value,root:&str)->Result<Value,String>{Ok(capture(name,input,root,false)?.plan)}
pub fn execute(name:&str,input:&Value,root:&str,review:&Value,emit:impl Fn(&str,Value)+Send+Sync+'static)->Result<Value,String>{
    let captured=capture(name,input,root,name=="agent_hooks_apply")?;
    if name=="agent_hooks_plan"{return Ok(captured.plan);}
    if captured.plan!=*review{return Err("Hook setup changed after native review".into());}
    let (id,action)=inputs(name,input)?;
    let mut context=Context{targets:captured.targets,account:Some(captured.account),error:None,changes:vec![],directories:vec![],retained:vec![],writes:0,effects:true};
    let _lock=super::mutation_lock()?;
    let preparation=context.prepare();
    let _guard=start(context)?;
    let result=(||->Result<(),String>{
        preparation?;checkpoint()?;
        match action {
            "install"|"update"=>super::install_locked(id,emit),
            "uninstall"=>super::uninstall_locked(id),
            "enable_listener"=>crate::hooks::ensure_existing_listener(emit),
            _=>unreachable!(),
        }?;checkpoint()
    })();
    let context=IO.with(|c|c.borrow_mut().take()).ok_or("Hook setup context ended unexpectedly")?;
    let changed=context.changes.iter().any(|c|matches!(c["status"].as_str(),Some("published"|"removed-owned-file"|"retained")));
    let listener=crate::hooks::automation_listener_listening();
    let required=crate::hooks::automation_listener_required();
    Ok(json!({"ok":result.is_ok(),"partial":result.is_err()&&(changed||!context.directories.is_empty()||listener!=review["listenerWasRunning"].as_bool().unwrap_or(false)||required!=review["listenerWasRequired"].as_bool().unwrap_or(false)),
        "error":result.err().map(|_|context.error.unwrap_or_else(||"The reviewed hook action did not complete; inspect file outcomes and refresh hook status before retrying".into())),
        "provider":id,"action":action,"changes":context.changes,"createdDirectories":context.directories,"listener":{"listening":listener,"operationalRequired":required,"address":"127.0.0.1","port":47655},
        "credentialsReturned":false,"providerProcessesStarted":false,"existingSessionsRestarted":false,"persistentEffectsSurviveGrantRevocation":true}))
}

#[cfg(test)]
pub(crate) fn fixture_io<T>(paths:Vec<PathBuf>,run:impl FnOnce()->Result<T,String>)->Result<(T,Vec<Value>),String>{
    let targets=paths.into_iter().map(|p|target(p,true,true)).collect::<Result<_,_>>()?;
    let mut context=Context{targets,account:None,error:None,changes:vec![],directories:vec![],retained:vec![],writes:0,effects:true};context.prepare()?;
    let _guard=start(context)?;let value=run()?;checkpoint()?;
    let changes=IO.with(|c|c.borrow().as_ref().unwrap().changes.clone());Ok((value,changes))
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture{fn new()->Self{let path=std::env::temp_dir().join(format!("spale-hooks-fixture-{}",crate::core::new_uuid()));std::fs::create_dir(&path).unwrap();Self(path)}}
    impl Drop for Fixture{fn drop(&mut self){let _=std::fs::remove_dir_all(&self.0);}}
    fn context(paths:Vec<(PathBuf,bool)>)->Context{Context{targets:paths.into_iter().map(|(p,w)|target(p,w,true).unwrap()).collect(),account:None,error:None,changes:vec![],directories:vec![],retained:vec![],writes:0,effects:true}}
    #[test]fn automation_hooks_closed_finite_inputs(){
        assert!(inputs("agent_hooks_plan",&json!({"provider":"codex","action":"update"})).is_ok());
        for input in [json!({"provider":"unknown","action":"install"}),json!({"provider":"codex","action":"shell"}),json!({"provider":"codex","action":"install","path":"C:/other"})]{assert!(inputs("agent_hooks_plan",&input).is_err());}
        assert!(inputs("agent_hooks_apply",&json!({"provider":"codex","action":"install","expectedRevision":"short"})).is_err());
    }
    #[test]fn automation_hooks_snapshot_no_creation_and_sensitive_metadata_redacted(){
        let f=Fixture::new();let path=f.0.join("new-profile/config.json");let captured=target(path.clone(),true,false).unwrap();assert!(!path.parent().unwrap().exists());assert_eq!(captured.missing.len(),1);
        let secret=f.0.join("notify.json");std::fs::write(&secret,"{\"token\":\"private-fixture-secret\"}").unwrap();let row=target(secret,false,false).unwrap();assert!(!row.metadata.to_string().contains("private-fixture"));assert!(row.metadata["witness"].as_str().is_some());
    }
    #[test]fn automation_hooks_repeated_canonical_writes_readable_and_recovery_exact(){
        let f=Fixture::new();let path=f.0.join("settings.json");std::fs::write(&path,"original").unwrap();let guard=start(context(vec![(path.clone(),true)])).unwrap();
        write(&path,"first").unwrap().unwrap();assert_eq!(std::fs::read_to_string(&path).unwrap(),"first");
        write(&path,"second").unwrap().unwrap();assert_eq!(std::fs::read_to_string(&path).unwrap(),"second");
        IO.with(|c|{let c=c.borrow();let c=c.as_ref().unwrap();let recovery=PathBuf::from(c.changes[0]["recoveryPath"].as_str().unwrap());assert_eq!(std::fs::read_to_string(recovery).unwrap(),"original");assert_eq!(c.changes.iter().filter(|c|c["status"]=="published").count(),2);});drop(guard);
    }
    #[test]fn automation_hooks_unreviewed_or_readonly_write_poisoned_before_effect(){
        let f=Fixture::new();let path=f.0.join("readonly.json");std::fs::write(&path,"keep").unwrap();let guard=start(context(vec![(path.clone(),false)])).unwrap();
        assert!(write(&path,"bad").unwrap().is_err());assert!(checkpoint().is_err());assert_eq!(std::fs::read_to_string(&path).unwrap(),"keep");drop(guard);
        assert!(write(&path,"normal-ui-path").is_none());
    }
    #[test]fn automation_hooks_absent_leaf_race_preserved_and_partial_metadata_truthful(){
        let f=Fixture::new();let path=f.0.join("race.json");let guard=start(context(vec![(path.clone(),true)])).unwrap();std::fs::write(&path,"concurrent").unwrap();
        assert_eq!(read(&path).unwrap().unwrap_err().kind(),std::io::ErrorKind::NotFound);
        assert!(write(&path,"ours").unwrap().is_err());assert_eq!(std::fs::read_to_string(&path).unwrap(),"concurrent");assert!(checkpoint().is_err());
        IO.with(|c|assert!(c.borrow().as_ref().unwrap().changes.iter().any(|v|v["status"]=="publication-refused")));drop(guard);
    }
    #[test]fn automation_hooks_exact_plugin_remove_and_link_refusal(){
        let f=Fixture::new();let path=f.0.join("plugin.js");std::fs::write(&path,"bundled").unwrap();let alias=f.0.join("alias.js");std::fs::hard_link(&path,&alias).unwrap();assert!(target(path.clone(),true,true).is_err());std::fs::remove_file(alias).unwrap();
        let guard=start(context(vec![(path.clone(),true)])).unwrap();remove(&path,"bundled").unwrap().unwrap();assert!(!path.exists());IO.with(|c|assert_eq!(c.borrow().as_ref().unwrap().changes[1]["status"],"removed-owned-file"));drop(guard);
    }
    #[test]fn automation_hooks_missing_directory_race_refuses_and_ordinary_writers_blocked(){
        let f=Fixture::new();let path=f.0.join("new/config.json");let mut c=context(vec![(path.clone(),true)]);std::fs::create_dir(path.parent().unwrap()).unwrap();assert!(c.prepare().is_err());
        let present=f.0.join("held.json");std::fs::write(&present,"original").unwrap();let c=context(vec![(present.clone(),true)]);assert!(std::fs::write(&present,"raced").is_err());drop(c);assert_eq!(std::fs::read_to_string(present).unwrap(),"original");
    }
    #[test]fn automation_hooks_readonly_checkpoint_and_opaque_witness(){
        use sha2::Digest;
        let f=Fixture::new();let path=f.0.join("config.json");std::fs::write(&path,"fixture private").unwrap();let mut c=context(vec![(path.clone(),true)]);c.effects=false;let guard=start(c).unwrap();
        assert_eq!(read(&path).unwrap().unwrap(),"fixture private");assert!(write(&path,"changed").unwrap().is_err());assert_eq!(std::fs::read_to_string(path).unwrap(),"fixture private");drop(guard);
        let a=witness(b"low entropy secret").unwrap();let plain:String=Sha256::digest(b"low entropy secret").iter().map(|b|format!("{b:02x}")).collect();assert_eq!(a.len(),64);assert_ne!(a,plain);assert_eq!(a,witness(b"low entropy secret").unwrap());assert_ne!(a,witness(b"different").unwrap());
    }
    #[test]fn automation_hooks_stage_preserves_protected_dacl_before_private_bytes(){
        use std::os::windows::{fs::OpenOptionsExt,io::AsRawHandle};
        use windows::Win32::{Foundation::HANDLE,Security::{Authorization::{SetSecurityInfo,SE_FILE_OBJECT},DACL_SECURITY_INFORMATION,PROTECTED_DACL_SECURITY_INFORMATION,SE_DACL_PROTECTED}};
        let f=Fixture::new();let original=OpenOptions::new().read(true).write(true).access_mode(0x80000000|0x40000000|0x00040000).create_new(true).open(f.0.join("original")).unwrap();
        let (_descriptor,dacl,_)=security(&original).unwrap();assert_eq!(unsafe{SetSecurityInfo(HANDLE(original.as_raw_handle()),SE_FILE_OBJECT,DACL_SECURITY_INFORMATION|PROTECTED_DACL_SECURITY_INFORMATION,None,None,Some(dacl),None)}.0,0);
        let stage=create_stage_preserving_acl(&f.0.join("stage"),"fixture-private",Some(&original)).unwrap();
        let (_sd,_acl,control)=security(&stage).unwrap();assert_ne!(control&SE_DACL_PROTECTED.0,0);assert_eq!(std::fs::read_to_string(f.0.join("stage")).unwrap(),"fixture-private");
    }
}
