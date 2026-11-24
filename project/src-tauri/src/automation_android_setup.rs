use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{fs::{self,File,OpenOptions},io::{Read,Write,Seek,SeekFrom},path::{Path,PathBuf}};
type Result<T>=std::result::Result<T,String>;
fn sha(bytes:&[u8])->String{Sha256::digest(bytes).iter().map(|b|format!("{b:02x}")).collect()}
fn revision(v:&Value)->String{sha(&serde_json::to_vec(v).unwrap())}
fn field<'a>(v:&'a Value,key:&str)->Result<&'a str>{v[key].as_str().filter(|s|!s.is_empty()).ok_or_else(||format!("Missing Android setup {key}"))}
fn check(expected:&Value,actual:&Value)->Result<()>{if expected==actual{Ok(())}else{Err("Android setup state changed; request a fresh plan or preference read.".into())}}
pub fn handles(name:&str)->bool{matches!(name,"android_emulator_preferences"|"android_emulator_preferences_save"|"android_project_scaffold_plan"|"android_project_scaffold_create"|"android_gradle_cache_plan"|"android_gradle_cache_repair")}
fn identity(file:&File)->Result<Value>{
    #[cfg(windows)]{
        use std::os::windows::io::AsRawHandle;use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};
        let mut info=BY_HANDLE_FILE_INFORMATION::default();unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info).map_err(|_|"Android setup file identity unavailable")?;}
        if info.dwFileAttributes&0x400!=0||info.nNumberOfLinks!=1{return Err("Linked Android setup files are not supported.".into())}
        return Ok(json!([info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow]));
    }
    #[cfg(not(windows))]{let _=file;Err("Android automation publication requires Windows file guards.".into())}
}
fn open_file(path:&Path,write:bool)->Result<File>{
    let mut opts=OpenOptions::new();opts.read(true).write(write);
    #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;opts.share_mode(if write{0}else{1}).custom_flags(0x00200000);}
    let file=opts.open(path).map_err(|_|"Android setup file is busy or unavailable")?;if !file.metadata().map_err(|_|"Android setup metadata unavailable")?.is_file(){return Err("Expected a regular Android setup file.".into())}identity(&file)?;Ok(file)
}
fn bounded(file:&mut File,limit:u64)->Result<Vec<u8>>{let mut bytes=Vec::new();Read::by_ref(file).take(limit+1).read_to_end(&mut bytes).map_err(|_|"Android setup file cannot be read")?;if bytes.len() as u64>limit{return Err("Android setup file exceeds its review limit.".into())}Ok(bytes)}
fn settings_path()->PathBuf{crate::core::user_data_path().join("emulator-settings.json")}
fn preferences_at(path:&Path,write:bool)->Result<(Value,Option<File>,Vec<File>,Vec<u8>)>{
    let guards=crate::automation_browser::lock_directory(path.parent().ok_or("Preference folder unavailable")?)?;
    let exists=path.try_exists().map_err(|_|"Preferences cannot be inspected")?;
    let(mut file,bytes,id)=if exists{let mut file=open_file(path,write)?;let id=identity(&file)?;let bytes=bounded(&mut file,16*1024)?;(Some(file),bytes,id)}else{(None,Vec::new(),Value::Null)};
    let raw=if exists{serde_json::from_slice::<Value>(&bytes).map_err(|_|"Saved emulator preferences are invalid; recover them in Settings first")?}else{json!({})};if !raw.is_object(){return Err("Saved emulator preferences are invalid.".into())}
    let mut out=json!({"settings":crate::androidsdk::normalize_settings(&raw),"exists":exists,"fileIdentity":id,"storedSha256":if exists{json!(sha(&bytes))}else{Value::Null},"scope":"OS-profile preferences for future emulator launches; active AVDs are unchanged"});out["revision"]=json!(revision(&out));
    Ok((out,file.take(),guards,bytes))
}
fn validate_preferences(value:&Value,hardware:&Value,adapters:&Value)->Result<Value>{
    let obj=value.as_object().ok_or("Choose an exact emulator preference object")?;let keys=["ramMb","cpuCores","gpuMode","gpuAdapter","profile"];if obj.len()!=keys.len()||obj.keys().any(|k|!keys.contains(&k.as_str())){return Err("Emulator preference fields are closed.".into())}
    let ram=value["ramMb"].as_u64().filter(|n|(512..=65536).contains(n)).ok_or("RAM must be 512–65536 MiB")?;let cores=value["cpuCores"].as_u64().filter(|n|(1..=64).contains(n)).ok_or("CPU cores must be 1–64")?;
    let total=hardware["totalRamMb"].as_u64().filter(|n|*n>0).ok_or("Host RAM is unavailable")?;let available=hardware["cpuCores"].as_u64().filter(|n|*n>0).ok_or("Host CPU capacity is unavailable")?;
    let max_ram=((total.saturating_sub(4096)/512)*512).clamp(1024,65536);if ram>max_ram||cores>available.min(64){return Err("Emulator settings exceed this host's supported capacity.".into())}
    let gpu=field(value,"gpuMode")?;if !["auto","host","software","lavapipe","swiftshader","swangle","swiftshader_indirect","angle_indirect","off"].contains(&gpu){return Err("Unsupported emulator GPU mode.".into())}
    if !["low","balanced","high","custom"].contains(&field(value,"profile")?){return Err("Unsupported emulator preference profile.".into())}
    let adapter=field(value,"gpuAdapter")?;if !crate::androidsdk::valid_adapter_name(adapter){return Err("Invalid emulator graphics adapter.".into())}
    if gpu=="host"&&adapter!="auto"{
        let matches=adapters["adapters"].as_array().ok_or("Graphics adapters unavailable")?.iter().filter(|a|a["id"].as_str()==Some(adapter)&&a["name"].as_str()==Some(adapter)).count();if matches!=1{return Err("Selected graphics adapter changed or is unavailable.".into())}
    }
    Ok(value.clone())
}
fn preference_environment(value:Option<&Value>)->(Value,Value){let hardware=crate::androidsdk::emulator_preference_hardware();let adapters=if value.is_none_or(|v|v["gpuMode"]=="host"&&v["gpuAdapter"]!="auto"){crate::androidsdk::list_emulator_gpu_adapters()}else{json!({"adapters":[]})};(hardware,adapters)}
fn save_preferences_at(path:&Path,input:&Value,hardware:&Value,adapters:&Value)->Result<Value>{
    let (before,file,_guards,bytes)=preferences_at(path,true)?;check(&input["expectedRevision"],&before["revision"])?;let settings=validate_preferences(&input["settings"],hardware,adapters)?;let next=serde_json::to_vec_pretty(&settings).map_err(|_|"Preferences cannot be encoded")?;
    let mut backup=Value::Null;
    if before["exists"]==true{let destination=path.with_file_name(format!("emulator-settings-before-{}.json",crate::core::new_uuid()));let mut recovery=crate::automation_browser::create_new_file(&destination).map_err(|_|"Preference recovery copy cannot be created")?;recovery.write_all(&bytes).and_then(|_|recovery.sync_all()).map_err(|_|"Preference recovery copy cannot be saved")?;backup=json!(destination);}
    let mut target=if let Some(file)=file{file}else{crate::automation_browser::create_new_file(path).map_err(|_|"Preferences appeared concurrently; reread them")?};
    target.seek(SeekFrom::Start(0)).and_then(|_|target.write_all(&next)).and_then(|_|target.set_len(next.len() as u64)).and_then(|_|target.sync_all()).map_err(|_|format!("Saving emulator preferences failed; recovery copy: {backup}"))?;
    Ok(json!({"saved":true,"settings":settings,"backupPath":backup,"affectsNextLaunchOnly":true,"activeEmulatorsChanged":false}))
}
fn scaffold_files(input:&Value)->Result<Vec<(PathBuf,String)>>{
    let lang=field(input,"language")?;if !["java","kotlin"].contains(&lang){return Err("Choose Java or Kotlin.".into())}let min=input["minSdk"].as_i64().filter(|n|(21..=34).contains(n)).ok_or("Choose a minimum SDK from 21 through the template compile SDK 34")?;
    crate::androidnew::project_files(field(input,"name")?,field(input,"packageName")?,min,lang=="kotlin")
}
fn scaffold_at(input:&Value)->Result<(Value,Vec<(PathBuf,String)>,Vec<File>)>{
    let parent=Path::new(field(input,"path")?);let files=scaffold_files(input)?;let guards=crate::automation_browser::lock_directory(parent)?;let id=identity(guards.last().ok_or("Project parent unavailable")?)?;let destination=parent.join(field(input,"name")?);
    if destination.try_exists().map_err(|_|"Project destination cannot be inspected")?{return Err("Project destination already exists; choose a new folder name.".into())}
    let manifest:Vec<_>=files.iter().map(|(path,body)|json!({"path":path,"bytes":body.len(),"sha256":sha(body.as_bytes())})).collect();let mut plan=json!({"destination":destination,"parentIdentity":id,"name":input["name"],"packageName":input["packageName"],"language":input["language"],"minSdk":input["minSdk"],"files":manifest,"template":"Studio Android scaffold v1","generatesWrapper":false,"runsGradle":false,"downloads":false,"opensProject":false,"failurePolicy":"Keep any new partial scaffold with its pending marker; never overwrite or remove existing work."});plan["revision"]=json!(revision(&plan));Ok((plan,files,guards))
}
fn create_scaffold_at(input:&Value)->Result<Value>{
    let (plan,files,_guards)=scaffold_at(input)?;check(&input["expectedRevision"],&plan["revision"])?;let root=PathBuf::from(plan["destination"].as_str().unwrap());fs::create_dir(&root).map_err(|_|"Project destination appeared concurrently or cannot be created")?;
    let result=(||->Result<()>{
        let mut guards=crate::automation_browser::lock_directory(&root)?;
        let marker=root.join(".spale-scaffold-manifest");let mut pending=crate::automation_browser::create_new_file(&marker).map_err(|_|"Scaffold marker cannot be created")?;pending.write_all(b"pending\n").and_then(|_|pending.write_all(plan.to_string().as_bytes())).and_then(|_|pending.sync_all()).map_err(|_|"Scaffold marker cannot be saved")?;
        let mut dirs=std::collections::BTreeSet::new();for (relative,body) in files{let parent=relative.parent().unwrap();let mut current=root.clone();for component in parent.components(){current.push(component);if dirs.insert(current.clone()){fs::create_dir(&current).map_err(|_|"Scaffold folder appeared concurrently or cannot be created")?;guards.extend(crate::automation_browser::lock_directory(&current)?);}}let mut file=crate::automation_browser::create_new_file(&root.join(relative)).map_err(|_|"Scaffold file appeared concurrently or cannot be created")?;file.write_all(body.as_bytes()).and_then(|_|file.sync_all()).map_err(|_|"Scaffold file cannot be saved")?;}
        pending.seek(SeekFrom::Start(0)).and_then(|_|pending.write_all(b"complete\n")).and_then(|_|pending.write_all(plan.to_string().as_bytes())).and_then(|_|pending.sync_all()).map_err(|_|"Scaffold completion manifest cannot be saved")?;Ok(())
    })();if let Err(error)=result{return Err(format!("{error}. New partial scaffold retained at {} for inspection; nothing was deleted.",root.display()))}
    Ok(json!({"created":true,"path":root,"files":plan["files"],"generatedWrapper":false,"startedProcess":false,"openedProject":false,"manifest":".spale-scaffold-manifest begins with complete when publication succeeded"}))
}
#[derive(Debug)]
struct CacheTree{path:PathBuf,root:File,_ancestors:Vec<File>,children:Vec<File>,entries:Vec<Value>}
fn open_dir(path:&Path,rename:bool)->Result<File>{
    let mut opts=OpenOptions::new();opts.read(true);
    #[cfg(windows)]{use std::os::windows::fs::OpenOptionsExt;opts.access_mode(0x80000000|if rename{0x00010000}else{0}).share_mode(1).custom_flags(0x02000000|0x00200000);}
    let file=opts.open(path).map_err(|_|"Cache folder is in use or unavailable")?;if !file.metadata().map_err(|_|"Cache metadata unavailable")?.is_dir(){return Err("Expected a regular cache directory.".into())}identity(&file)?;Ok(file)
}
fn cache_contents(path:&Path,exclusive:bool,total:&mut u64,count:&mut usize)->Result<(Vec<Value>,Vec<File>)>{
    let mut guards=Vec::new();let mut pending=vec![path.to_owned()];let mut rows=Vec::new();
    while let Some(dir)=pending.pop(){let mut children=Vec::new();for entry in fs::read_dir(&dir).map_err(|_|"Cache cannot be listed")?{*count+=1;if *count>500{return Err("Cache repair exceeds 500 entries; inspect/manage it explicitly in the app.".into())}children.push(entry.map_err(|_|"Cache entry unavailable")?.path());}children.sort();
        for child in children{let meta=fs::symlink_metadata(&child).map_err(|_|"Cache entry unavailable")?;let rel=child.strip_prefix(path).map_err(|_|"Cache scope changed")?;
            if meta.is_dir(){let file=open_dir(&child,false)?;rows.push(json!({"path":rel,"kind":"directory","identity":identity(&file)?}));guards.push(file);pending.push(child);}
            else{let mut file=open_file(&child,exclusive)?;let size=meta.len();if size>64*1024*1024||total.saturating_add(size)>64*1024*1024{return Err("Cache repair exceeds 64 MiB; inspect/manage it explicitly in the app.".into())}let bytes=bounded(&mut file,64*1024*1024-*total)?;*total+=bytes.len() as u64;rows.push(json!({"path":rel,"kind":"file","bytes":bytes.len(),"sha256":sha(&bytes),"identity":identity(&file)?}));guards.push(file);}
        }
    }
    rows.sort_by_key(|v|v["path"].as_str().unwrap_or("").to_owned());Ok((rows,guards))
}
fn cache_plan_at(root:&Path,rename:bool)->Result<(Value,Vec<CacheTree>,Vec<File>)>{
    let parents=crate::automation_browser::lock_directory(root)?;let mut trees=Vec::new();let mut manifest=Vec::new();let mut total=0u64;let mut entries=0usize;
    for relative in [".gradle/caches",".gradle/configuration-cache","app/build/intermediates/incremental"]{
        let path=root.join(relative);if !path.try_exists().map_err(|_|"Cache location unavailable")?{manifest.push(json!({"path":relative,"exists":false}));continue}
        let ancestors=crate::automation_browser::lock_directory(path.parent().unwrap())?;let held=open_dir(&path,rename)?;let root_id=identity(&held)?;
        let(rows,children)=cache_contents(&path,rename,&mut total,&mut entries)?;
        manifest.push(json!({"path":relative,"exists":true,"identity":root_id,"entries":rows}));trees.push(CacheTree{path,root:held,_ancestors:ancestors,children,entries:rows});
    }
    let mut plan=json!({"path":root,"rootIdentity":identity(parents.last().ok_or("Project folder unavailable")?)?,"targets":manifest,"bytes":total,"entries":entries,"operation":"Temporarily move each of these three fixed project cache roots to an adjacent unique recovery name, then recheck every reviewed identity and byte hash. No byte deletion, Gradle launch, process stop or global cache access.","precondition":"No Studio project processes or pending user work; all reviewed cache files must be exclusively available. External processes must also release their cache handles.","recovery":"Original bytes remain beside each target as <name>.spale-recovery-<UUID>. Changed contents trigger an attempted same-root rollback without replacement; an occupied original location leaves the recovery directory intact and reports a partial action. Restore manually only while builds are stopped."});plan["revision"]=json!(revision(&plan));Ok((plan,trees,parents))
}
fn rename_directory(file:&File,name:&std::ffi::OsStr)->Result<()>{
    #[cfg(windows)]{
        use std::os::windows::{ffi::OsStrExt,io::AsRawHandle};use windows::Win32::Storage::FileSystem::FILE_RENAME_INFO;
        #[repr(C)]struct IoStatusBlock{status:usize,information:usize}
        #[link(name="ntdll")]unsafe extern "system"{fn NtSetInformationFile(file:*mut std::ffi::c_void,status:*mut IoStatusBlock,information:*const std::ffi::c_void,length:u32,class:u32)->i32;}
        let filename:Vec<u16>=name.encode_wide().collect();let size=std::mem::size_of::<FILE_RENAME_INFO>()+filename.len()*2;let mut buffer=vec![0usize;size.div_ceil(std::mem::size_of::<usize>())];let mut status=IoStatusBlock{status:0,information:0};
        unsafe{let p=buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();std::ptr::write(p,FILE_RENAME_INFO::default());(*p).FileNameLength=(filename.len()*2) as u32;std::ptr::copy_nonoverlapping(filename.as_ptr(),(*p).FileName.as_mut_ptr(),filename.len());if NtSetInformationFile(file.as_raw_handle(),&mut status,p.cast(),size as u32,10)<0{return Err("Cache folder could not be moved without replacement; its bytes were retained.".into())}}
        Ok(())
    }
    #[cfg(not(windows))]{let _=(file,name);Err("Reviewed cache rename requires Windows.".into())}
}
fn finish_quarantine(tree:&mut CacheTree,destination:&Path)->Result<()>{
    let after=cache_contents(destination,true,&mut 0,&mut 0);
    let reason=match after{
        Ok((rows,guards)) if rows==tree.entries=>{tree.children=guards;return Ok(())},
        Ok((_rows,guards))=>{drop(guards);"Cache identity or content changed during quarantine".to_string()},
        Err(error)=>format!("Quarantined cache could not be verified: {error}")
    };
    let source_name=tree.path.file_name().ok_or("Original cache name unavailable")?;
    match rename_directory(&tree.root,source_name){
        Ok(())=>Err(format!("{reason}; its exact cache root was returned to {}. Request a fresh plan.",tree.path.display())),
        Err(_)=>Err(format!("{reason}; original location is busy or was recreated. No replacement was attempted; all original bytes remain at {}. Inspect before retrying.",destination.display()))
    }
}
fn repair_caches_at(root:&Path,expected:&Value)->Result<Value>{
    let(plan,trees,_parents)=cache_plan_at(root,true)?;check(expected,&plan["revision"])?;let mut moved=Vec::new();
    for mut tree in trees{let name=format!("{}.spale-recovery-{}",tree.path.file_name().unwrap().to_string_lossy(),crate::core::new_uuid());let destination=tree.path.with_file_name(&name);tree.children.clear();if let Err(error)=rename_directory(&tree.root,std::ffi::OsStr::new(&name)).and_then(|_|finish_quarantine(&mut tree,&destination)){return Err(format!("{error} Completed recovery moves: {}. No recovery bytes were deleted.",json!(moved)))}moved.push(json!({"from":tree.path,"recoveryPath":destination}));}
    Ok(json!({"repaired":true,"moved":moved,"deletedBytes":0,"stoppedProcesses":false}))
}
pub fn review(name:&str,input:&Value,root:&str)->Result<Value>{
    match name{
        "android_emulator_preferences"=>{let (mut out,_,_,_)=preferences_at(&settings_path(),false)?;let(hardware,adapters)=preference_environment(None);out["hardware"]=hardware;out["graphics"]=adapters;Ok(out)},
        "android_emulator_preferences_save"=>{let (before,_,_,_)=preferences_at(&settings_path(),false)?;check(&input["expectedRevision"],&before["revision"])?;let(hardware,adapters)=preference_environment(Some(&input["settings"]));let desired=validate_preferences(&input["settings"],&hardware,&adapters)?;Ok(json!({"before":before,"settings":desired,"hardware":hardware,"graphics":adapters,"effect":"Save OS-profile preferences for future launches only; no AVD modification/restart."}))},
        "android_project_scaffold_plan"|"android_project_scaffold_create"=>{crate::automation::check_path(field(input,"path")?,root)?;let(plan,_,_)=scaffold_at(input)?;crate::automation::check_path(plan["destination"].as_str().unwrap(),root)?;if name.ends_with("_create"){check(&input["expectedRevision"],&plan["revision"])?}Ok(plan)},
        "android_gradle_cache_plan"|"android_gradle_cache_repair"=>{crate::automation::check_path(field(input,"path")?,root)?;let(plan,_,_)=cache_plan_at(Path::new(field(input,"path")?),false)?;if name.ends_with("_repair"){check(&input["expectedRevision"],&plan["revision"])?}Ok(plan)},
        _=>Err("Unsupported Android local setup operation.".into())
    }
}
pub fn execute(name:&str,input:&Value,root:&str,terminals:&crate::term::Terminals)->Result<Value>{
    match name{
        "android_emulator_preferences_save"=>{let(hardware,adapters)=preference_environment(Some(&input["settings"]));save_preferences_at(&settings_path(),input,&hardware,&adapters)},
        "android_project_scaffold_create"=>{crate::automation::check_path(field(input,"path")?,root)?;crate::automation::check_path(&Path::new(field(input,"path")?).join(field(input,"name")?).to_string_lossy(),root)?;create_scaffold_at(input)},
        "android_gradle_cache_repair"=>{crate::automation::check_path(field(input,"path")?,root)?;crate::lifetime::with_idle_project(||{
            if !terminals.list().as_array().is_some_and(Vec::is_empty){return Err("Registered terminals still own work; close them explicitly before cache repair.".into())}
            repair_caches_at(Path::new(field(input,"path")?),&input["expectedRevision"])
        })},
        _=>review(name,input,root)
    }
}

#[cfg(all(test,windows))]
mod tests{
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture{fn new()->Self{let path=std::env::temp_dir().join(format!("spale-android-setup-{}",crate::core::new_uuid()));fs::create_dir(&path).unwrap();Self(path)}}
    impl Drop for Fixture{fn drop(&mut self){assert!(self.0.parent()==Some(std::env::temp_dir().as_path())&&self.0.file_name().unwrap().to_string_lossy().starts_with("spale-android-setup-"));let _=fs::remove_dir_all(&self.0);}}
    fn hardware()->Value{json!({"totalRamMb":16384,"cpuCores":8})}
    fn adapters()->Value{json!({"adapters":[{"id":"Fixture GPU","name":"Fixture GPU"}]})}
    fn settings()->Value{json!({"ramMb":4096,"cpuCores":4,"gpuMode":"host","gpuAdapter":"Fixture GPU","profile":"custom"})}
    fn preference_revision(path:&Path)->Value{preferences_at(path,false).unwrap().0["revision"].clone()}
    fn cache_revision(root:&Path)->Value{cache_plan_at(root,false).unwrap().0["revision"].clone()}
    #[test]fn automation_android_setup_preferences_validate_exact_adapter_capacity_and_closed_fields(){
        assert_eq!(validate_preferences(&settings(),&hardware(),&adapters()).unwrap(),settings());
        for (key,value) in [("ramMb",json!(16384)),("cpuCores",json!(9)),("cpuCores",json!(1.5)),("gpuMode",json!("arbitrary")),("profile",json!("unknown")),("gpuAdapter",json!("Missing GPU")),("shell",json!("never execute"))]{let mut changed=settings();changed[key]=value;assert!(validate_preferences(&changed,&hardware(),&adapters()).is_err(),"{key}");}
        assert!(validate_preferences(&settings(),&hardware(),&json!({"adapters":[{"id":"Fixture GPU","name":"Fixture GPU"},{"id":"Fixture GPU","name":"Fixture GPU"}]})).is_err());
        let mut software=settings();software["gpuMode"]=json!("software");assert!(validate_preferences(&software,&hardware(),&json!({"adapters":[]})).is_ok());
        assert!(validate_preferences(&settings(),&json!({"totalRamMb":0,"cpuCores":8}),&adapters()).is_err());
    }
    #[test]fn automation_android_setup_preferences_cas_keeps_recovery_and_refuses_busy_or_linked_files(){
        use std::os::windows::fs::OpenOptionsExt;
        let fixture=Fixture::new();let path=fixture.0.join("emulator-settings.json");let revision=preference_revision(&path);
        let input=json!({"settings":settings(),"expectedRevision":revision});let first=save_preferences_at(&path,&input,&hardware(),&adapters()).unwrap();assert_eq!(first["affectsNextLaunchOnly"],true);assert_eq!(first["activeEmulatorsChanged"],false);assert!(first["backupPath"].is_null());
        let original=fs::read(&path).unwrap();assert!(save_preferences_at(&path,&input,&hardware(),&adapters()).is_err());assert_eq!(fs::read(&path).unwrap(),original);
        let next=json!({"settings":settings(),"expectedRevision":preference_revision(&path)});let blocker=OpenOptions::new().read(true).share_mode(1).open(&path).unwrap();assert!(save_preferences_at(&path,&next,&hardware(),&adapters()).is_err());drop(blocker);
        let saved=save_preferences_at(&path,&next,&hardware(),&adapters()).unwrap();assert_eq!(fs::read(saved["backupPath"].as_str().unwrap()).unwrap(),original);
        fs::hard_link(&path,fixture.0.join("alias.json")).unwrap();assert!(preferences_at(&path,false).is_err());
    }
    #[test]fn automation_android_setup_scaffold_matches_templates_and_never_overwrites_or_generates_wrapper(){
        let fixture=Fixture::new();
        for language in ["java","kotlin"]{
            let mut input=json!({"path":fixture.0,"name":format!("Fixture-{language}"),"packageName":"com.example.fixture","language":language,"minSdk":24});
            let(plan,files,guards)=scaffold_at(&input).unwrap();drop(guards);input["expectedRevision"]=json!("0".repeat(64));assert!(create_scaffold_at(&input).is_err());assert!(!fixture.0.join(format!("Fixture-{language}")).exists());
            input["expectedRevision"]=plan["revision"].clone();let result=create_scaffold_at(&input).unwrap();let root=PathBuf::from(result["path"].as_str().unwrap());
            for (relative,body) in files{assert_eq!(fs::read(root.join(relative)).unwrap(),body.as_bytes());}
            assert!(!root.join("gradlew").exists());assert!(!root.join("gradle/wrapper/gradle-wrapper.jar").exists());assert_eq!(result["startedProcess"],false);assert!(fs::read_to_string(root.join(".spale-scaffold-manifest")).unwrap().starts_with("complete\n"));
            fs::write(root.join("preserved.txt"),b"concurrent user work").unwrap();assert!(create_scaffold_at(&input).is_err());assert_eq!(fs::read(root.join("preserved.txt")).unwrap(),b"concurrent user work");
        }
        for (name,package) in [("../outside","com.fixture"),("Fixture","com.bad/escape"),("Fixture","com.fixture;run")]{assert!(crate::androidnew::project_files(name,package,24,true).is_err());}
    }
    #[test]fn automation_android_setup_cache_quarantine_preserves_bytes_and_unrelated_build_outputs(){
        let fixture=Fixture::new();let root=&fixture.0;
        for (relative,body) in [(".gradle/caches/nested/one.bin",b"cache-one".as_slice()),(".gradle/configuration-cache/metadata.bin",b"cache-two".as_slice()),("app/build/intermediates/incremental/merge/state",b"cache-three".as_slice()),("app/build/outputs/keep.apk",b"keep".as_slice())]{let path=root.join(relative);fs::create_dir_all(path.parent().unwrap()).unwrap();fs::write(path,body).unwrap();}
        let revision=cache_revision(root);let result=repair_caches_at(root,&revision).unwrap();assert_eq!(result["deletedBytes"],0);assert_eq!(result["stoppedProcesses"],false);let rows=result["moved"].as_array().unwrap();assert_eq!(rows.len(),3);
        for (row,(relative,body)) in rows.iter().zip([("nested/one.bin",b"cache-one".as_slice()),("metadata.bin",b"cache-two".as_slice()),("merge/state",b"cache-three".as_slice())]){assert!(!Path::new(row["from"].as_str().unwrap()).exists());assert_eq!(fs::read(Path::new(row["recoveryPath"].as_str().unwrap()).join(relative)).unwrap(),body);}
        assert_eq!(fs::read(root.join("app/build/outputs/keep.apk")).unwrap(),b"keep");
    }
    #[test]fn automation_android_setup_cache_stale_busy_hardlink_and_bounds_fail_without_moves(){
        use std::os::windows::fs::OpenOptionsExt;
        let fixture=Fixture::new();let root=&fixture.0;let dir=root.join(".gradle/caches");fs::create_dir_all(&dir).unwrap();let file=dir.join("state.bin");fs::write(&file,b"before").unwrap();let revision=cache_revision(root);fs::write(&file,b"changed").unwrap();assert!(repair_caches_at(root,&revision).is_err());assert_eq!(fs::read(&file).unwrap(),b"changed");
        let revision=cache_revision(root);let blocker=OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();assert!(repair_caches_at(root,&revision).is_err());drop(blocker);assert!(dir.exists());
        let(_,trees,parents)=cache_plan_at(root,true).unwrap();assert!(fs::write(&file,b"not allowed").is_err());assert!(fs::rename(&dir,root.join("unreviewed-name")).is_err());drop(trees);drop(parents);
        fs::hard_link(&file,root.join("alias.bin")).unwrap();assert!(cache_plan_at(root,false).is_err());fs::remove_file(root.join("alias.bin")).unwrap();
        OpenOptions::new().write(true).open(&file).unwrap().set_len(64*1024*1024+1).unwrap();assert!(cache_plan_at(root,false).unwrap_err().contains("64 MiB"));assert!(dir.exists());
    }
    #[test]fn automation_android_setup_cache_entry_limit_applies_before_unbounded_collection(){
        let fixture=Fixture::new();let dir=fixture.0.join(".gradle/caches");fs::create_dir_all(&dir).unwrap();for i in 0..501{File::create(dir.join(format!("{i}.bin"))).unwrap();}assert!(cache_plan_at(&fixture.0,false).unwrap_err().contains("500 entries"));assert!(dir.exists());
    }
    #[test]fn automation_android_setup_cache_namespace_race_rolls_back_without_replacing_concurrent_work(){
        let fixture=Fixture::new();let root=&fixture.0;let dir=root.join(".gradle/caches");fs::create_dir_all(&dir).unwrap();fs::write(dir.join("old.bin"),b"old cache").unwrap();
        for occupied in [false,true]{
            let(_,mut trees,parents)=cache_plan_at(root,true).unwrap();let tree=trees.first_mut().unwrap();tree.children.clear();fs::write(dir.join("appeared.bin"),b"unreviewed entry").unwrap();let destination=dir.with_file_name(format!("caches.spale-recovery-{}",crate::core::new_uuid()));rename_directory(&tree.root,destination.file_name().unwrap()).unwrap();
            if occupied{fs::create_dir(&dir).unwrap();fs::write(dir.join("new-user-work"),b"keep new work").unwrap();}
            let error=finish_quarantine(tree,&destination).unwrap_err();drop(trees);drop(parents);
            if occupied{assert!(error.contains("No replacement"));assert_eq!(fs::read(dir.join("new-user-work")).unwrap(),b"keep new work");assert_eq!(fs::read(destination.join("old.bin")).unwrap(),b"old cache");assert_eq!(fs::read(destination.join("appeared.bin")).unwrap(),b"unreviewed entry");}
            else{assert!(error.contains("returned"));assert!(!destination.exists());assert_eq!(fs::read(dir.join("old.bin")).unwrap(),b"old cache");assert_eq!(fs::read(dir.join("appeared.bin")).unwrap(),b"unreviewed entry");fs::remove_file(dir.join("appeared.bin")).unwrap();}
        }
    }
}
