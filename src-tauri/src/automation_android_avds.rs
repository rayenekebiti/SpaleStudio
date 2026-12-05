use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::BTreeMap,fs::{self,File,OpenOptions},io::{Read,Seek,SeekFrom,Write},path::{Path,PathBuf}};
#[path="automation_android_avds_create.rs"]mod create;
type Result<T>=std::result::Result<T,String>;
pub(crate) fn sha(bytes:&[u8])->String{Sha256::digest(bytes).iter().map(|b|format!("{b:02x}")).collect()}
pub(crate) fn revision(value:&Value)->String{sha(&serde_json::to_vec(value).unwrap())}
pub(crate) fn field<'a>(v:&'a Value,key:&str)->Result<&'a str>{v[key].as_str().ok_or_else(||format!("Missing AVD {key}"))}
fn name_ok(name:&str)->bool{!name.is_empty()&&name.len()<=64&&!name.starts_with(['-','.'])&&!name.ends_with('.')&&name.bytes().all(|b|b.is_ascii_alphanumeric()||b"._-".contains(&b))&&!matches!(name.to_ascii_uppercase().split('.').next(),Some("CON"|"PRN"|"AUX"|"NUL"|"COM1"|"COM2"|"COM3"|"COM4"|"COM5"|"COM6"|"COM7"|"COM8"|"COM9"|"LPT1"|"LPT2"|"LPT3"|"LPT4"|"LPT5"|"LPT6"|"LPT7"|"LPT8"|"LPT9"))}
pub(crate) fn path_key(path:&Path)->String{path.to_string_lossy().replace('/',"\\").trim_start_matches("\\\\?\\").trim_end_matches('\\').to_lowercase()}
pub(crate) fn same_path(a:&Path,b:&Path)->bool{path_key(a)==path_key(b)}
pub(crate) fn local_absolute(path:&Path)->Result<()>{if !path.is_absolute()||path.to_string_lossy().starts_with(r"\\")||path.components().any(|c|matches!(c,std::path::Component::ParentDir)){return Err("AVD storage requires a canonical local absolute path".into())}Ok(())}
pub(crate) fn identity(file:&File)->Result<Value>{
    use std::os::windows::io::AsRawHandle;use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};
    let mut info=BY_HANDLE_FILE_INFORMATION::default();unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info).map_err(|_|"AVD identity unavailable")?;}
    if info.dwFileAttributes&0x400!=0||info.nNumberOfLinks!=1{return Err("Linked AVD/SDK files require their owning management workflow".into())}
    Ok(json!([info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow]))
}
pub(crate) fn open(path:&Path,directory:bool,exclusive:bool,write:bool,delete:bool)->Result<File>{
    use std::os::windows::fs::OpenOptionsExt;
    let mut opts=OpenOptions::new();opts.access_mode(0x80000000|if write{0x40000000}else{0}|if delete{0x00010000}else{0}).share_mode(if exclusive{0}else{1}).custom_flags(0x00200000|if directory{0x02000000}else{0});
    let file=opts.open(path).map_err(|_|"AVD/SDK file is in use or unavailable")?;let meta=file.metadata().map_err(|_|"AVD metadata unavailable")?;
    if meta.is_dir()!=directory||(!directory&&!meta.is_file()){return Err("Unexpected AVD/SDK file kind".into())}identity(&file)?;Ok(file)
}
pub(crate) fn bytes(file:&mut File,limit:u64)->Result<Vec<u8>>{let mut out=Vec::new();Read::by_ref(file).take(limit+1).read_to_end(&mut out).map_err(|_|"AVD metadata could not be read")?;if out.len()as u64>limit{return Err("AVD metadata exceeds its bounded review limit".into())}Ok(out)}
pub(crate) fn text(file:&mut File,limit:u64)->Result<String>{String::from_utf8(bytes(file,limit)?).map_err(|_|"AVD metadata must be UTF-8".into())}
pub(crate) fn ini(text:&str)->Result<BTreeMap<String,String>>{
    let mut values=BTreeMap::new();for line in text.lines(){let line=line.trim();if line.is_empty()||line.starts_with(['#',';']){continue}let(key,value)=line.split_once('=').ok_or("Unsupported AVD INI syntax")?;let(key,value)=(key.trim(),value.trim());if key.is_empty()||key.len()>160||value.len()>8192||key.chars().any(char::is_control)||value.chars().any(char::is_control)||values.insert(key.into(),value.into()).is_some(){return Err("Ambiguous or oversized AVD INI fields".into())}}
    Ok(values)
}
pub(crate) fn rename_held(file:&File,name:&std::ffi::OsStr)->Result<()>{
    use std::os::windows::{ffi::OsStrExt,io::AsRawHandle};use windows::Win32::Storage::FileSystem::FILE_RENAME_INFO;
    #[repr(C)]struct IoStatus{status:usize,information:usize}
    #[link(name="ntdll")]unsafe extern "system"{fn NtSetInformationFile(file:*mut std::ffi::c_void,status:*mut IoStatus,information:*const std::ffi::c_void,length:u32,class:u32)->i32;}
    let name:Vec<_>=name.encode_wide().collect();let size=std::mem::size_of::<FILE_RENAME_INFO>()+name.len()*2;let mut buffer=vec![0usize;size.div_ceil(std::mem::size_of::<usize>())];let mut io=IoStatus{status:0,information:0};
    let status=unsafe{let p=buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();std::ptr::write(p,FILE_RENAME_INFO::default());(*p).Anonymous.ReplaceIfExists=false;(*p).FileNameLength=(name.len()*2)as u32;std::ptr::copy_nonoverlapping(name.as_ptr(),(*p).FileName.as_mut_ptr(),name.len());NtSetInformationFile(file.as_raw_handle(),&mut io,p.cast(),size as u32,10)};
    if status<0{return Err("AVD destination appeared or has open handles; no existing destination was replaced".into())}Ok(())
}
pub(crate) fn inventory(path:&Path,exclusive:bool,hash_all:bool,max_entries:usize,max_bytes:u64)->Result<(Vec<Value>,Vec<File>)>{
    let mut rows=Vec::new();let mut guards=Vec::new();let mut dirs=vec![path.to_owned()];let mut total=0u64;let started=std::time::Instant::now();
    while let Some(dir)=dirs.pop(){let mut entries=Vec::new();for entry in fs::read_dir(&dir).map_err(|_|"AVD/SDK folder cannot be listed")?{if rows.len()+entries.len()>=max_entries{return Err("AVD/SDK inventory exceeds its entry limit".into())}entries.push(entry.map_err(|_|"AVD/SDK entry unavailable")?.path());}entries.sort();
        for item in entries{let directory=fs::symlink_metadata(&item).map_err(|_|"AVD/SDK entry unavailable")?.is_dir();let mut file=open(&item,directory,exclusive&&!directory,false,false)?;let meta=file.metadata().map_err(|_|"AVD/SDK metadata unavailable")?;let relative=item.strip_prefix(path).map_err(|_|"AVD inventory scope changed")?;
            let mut row=json!({"path":relative,"kind":if directory{"directory"}else{"file"},"identity":identity(&file)?});
            if directory{dirs.push(item)}else{total=total.checked_add(meta.len()).ok_or("AVD/SDK size overflow")?;if total>max_bytes{return Err("AVD/SDK inventory exceeds its size limit".into())}row["bytes"]=json!(meta.len());row["modified"]=json!(meta.modified().ok().and_then(|t|t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d|[d.as_secs(),u64::from(d.subsec_nanos())]));
                if hash_all{let mut digest=Sha256::new();let mut read=0u64;let mut buffer=[0u8;65536];loop{if started.elapsed()>std::time::Duration::from_secs(180){return Err("AVD output validation exceeded its 180-second phase bound".into())}let count=file.read(&mut buffer).map_err(|_|"AVD output cannot be read")?;if count==0{break}read+=count as u64;if read>meta.len(){return Err("AVD output changed while hashing".into())}digest.update(&buffer[..count]);}if read!=meta.len(){return Err("AVD output changed while hashing".into())}row["sha256"]=json!(digest.finalize().iter().map(|b|format!("{b:02x}")).collect::<String>());}
                else if matches!(relative.to_str(),Some("config.ini"|"source.properties"|"package.xml")){let body=bytes(&mut file,1024*1024)?;row["sha256"]=json!(sha(&body));}
            }rows.push(row);guards.push(file);
        }
    }rows.sort_by_key(|v|v["path"].as_str().unwrap_or("").to_owned());Ok((rows,guards))
}
pub(crate) fn no_live_emulators()->Result<()>{
    use windows::Win32::{Foundation::{CloseHandle,GetLastError,ERROR_NO_MORE_FILES},System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot,Process32FirstW,Process32NextW,PROCESSENTRY32W,TH32CS_SNAPPROCESS}};
    unsafe{let handle=CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0).map_err(|_|"Host emulator state cannot be verified")?;let result=(||{let mut row=PROCESSENTRY32W{dwSize:std::mem::size_of::<PROCESSENTRY32W>()as u32,..Default::default()};Process32FirstW(handle,&mut row).map_err(|_|"Host processes could not be inspected")?;loop{let length=row.szExeFile.iter().position(|c|*c==0).unwrap_or(row.szExeFile.len());let name=String::from_utf16_lossy(&row.szExeFile[..length]).to_ascii_lowercase();if name=="emulator.exe"||name.starts_with("qemu-system-"){return Err("An Android emulator process is active; stop it explicitly before AVD maintenance".to_string())}if Process32NextW(handle,&mut row).is_err(){if GetLastError()!=ERROR_NO_MORE_FILES{return Err("Host process inspection was incomplete".into())}break}}Ok(())})();let _=CloseHandle(handle);result}
}
struct Avd{home:PathBuf,path:PathBuf,index_path:PathBuf,index:File,root:File,parents:Vec<File>,children:Vec<File>,view:Value,config:String}
fn avd_at(roots:&[PathBuf],name:&str,mutating:bool)->Result<Avd>{
    if !name_ok(name){return Err("Choose an exact valid AVD name".into())}let mut candidates=Vec::new();let mut seen=std::collections::BTreeSet::new();
    for home in roots{local_absolute(home)?;if !seen.insert(path_key(home)){continue}if home.join(format!("{name}.ini")).try_exists().map_err(|_|"AVD registration unavailable")?{candidates.push(home.clone());}}
    if candidates.len()!=1{return Err("AVD registration is missing or ambiguous across configured homes".into())}let home=candidates.pop().unwrap();let parents=crate::automation_browser::lock_directory(&home)?;let index_path=home.join(format!("{name}.ini"));let mut index=open(&index_path,false,mutating,false,mutating)?;let index_text=text(&mut index,65536)?;let registration=ini(&index_text)?;let path=PathBuf::from(registration.get("path").ok_or("AVD registration has no absolute path")?);local_absolute(&path)?;
    if !same_path(&path,&home.join(format!("{name}.avd"))){return Err("Custom external AVD locations need a separate location-ownership contract; this operation supports exact registered <name>.avd children of the configured AVD home".into())}
    let root=open(&path,true,false,false,mutating)?;let(entries,children)=inventory(&path,mutating,false,4096,256*1024*1024*1024)?;
    if entries.iter().any(|v|v["path"].as_str().is_some_and(|s|s.ends_with(".lock")||s.split(['/', '\\']).any(|p|p.ends_with(".lock")))){return Err("AVD lock entries exist; verify shutdown through its owning emulator before maintenance".into())}
    if !entries.iter().any(|v|v["path"]=="config.ini"){return Err("AVD has no config.ini".into())}
    drop(children);let config={let mut f=open(&path.join("config.ini"),false,mutating,false,false)?;text(&mut f,1024*1024)?};
    let(children_entries,children)=inventory(&path,mutating,false,4096,256*1024*1024*1024)?;if entries!=children_entries{return Err("AVD changed while its configuration was inspected".into())}
    let values=ini(&config)?;if values.get("AvdId").or_else(||values.get("avd.id")).is_some_and(|v|v!=name)||!values.contains_key("image.sysdir.1")||!values.get("abi.type").is_some_and(|v|matches!(v.as_str(),"x86"|"x86_64"|"arm64-v8a"|"armeabi-v7a")){return Err("AVD configuration does not identify the reviewed Android device".into())}
    let mut view=json!({"name":name,"home":home,"path":path,"indexIdentity":identity(&index)?,"indexSha256":sha(index_text.as_bytes()),"directoryIdentity":identity(&root)?,"entries":entries,"configSha256":sha(config.as_bytes()),"scope":"OS-profile registered AVD; unrelated projects may use this device","userdata":"Opaque disk image contents are never returned; review binds file identities, sizes and timestamps plus configuration hashes"});view["revision"]=json!(revision(&view));
    Ok(Avd{home,path,index_path,index,root,parents,children,view,config})
}
fn changed_config(original:&str,settings:&Value)->Result<String>{
    let _=ini(original)?;let normalized=crate::androidsdk::normalize_settings(settings);let fields=[("hw.ramSize",normalized["ramMb"].to_string()),("hw.cpu.ncore",normalized["cpuCores"].to_string()),("hw.gpu.enabled",if normalized["gpuMode"]=="off"{"no"}else{"yes"}.into()),("hw.gpu.mode",normalized["gpuMode"].as_str().unwrap().to_owned())];let mut lines:Vec<_>=original.lines().map(String::from).collect();
    for(key,value)in fields{if let Some(line)=lines.iter_mut().find(|line|line.split_once('=').is_some_and(|(k,_)|k.trim()==key)){*line=format!("{key}={value}")}else{lines.push(format!("{key}={value}"))}}
    Ok(lines.join("\n")+"\n")
}
fn saved_preferences(path:&Path)->Result<(Value,File,Vec<File>)>{let parents=crate::automation_browser::lock_directory(path.parent().ok_or("Preference folder unavailable")?)?;let mut file=open(path,false,false,false,false)?;let body=bytes(&mut file,16384)?;let value:Value=serde_json::from_slice(&body).map_err(|_|"Saved emulator preferences are malformed")?;if !value.is_object(){return Err("Saved emulator preferences are malformed".into())}Ok((json!({"settings":crate::androidsdk::normalize_settings(&value),"sha256":sha(&body),"identity":identity(&file)?}),file,parents))}
fn target_review(name:&str,input:&Value,roots:&[PathBuf],prefs:&Path)->Result<Value>{
    let avd=avd_at(roots,field(input,"name")?,false)?;let mut plan=avd.view.clone();plan["avdRevision"]=avd.view["revision"].clone();
    if name.starts_with("android_avd_preferences_"){let(settings,_,_)=saved_preferences(prefs)?;let next=changed_config(&avd.config,&settings["settings"])?;plan["preferences"]=settings;plan["resultConfigSha256"]=json!(sha(next.as_bytes()));plan["effect"]=json!("Apply only hw.ramSize, hw.cpu.ncore, hw.gpu.enabled and hw.gpu.mode from saved preferences to a stopped AVD; preserve an exact config backup. GPU adapter selection remains a launch preference.");}
    else{plan["effect"]=json!("Unregister this stopped AVD and move its complete directory and registration to adjacent unique recovery names. No bytes are deleted. Temporary relocation is verified; a conflict triggers non-replacing rollback or a reported retained recovery path.");}
    plan["revision"]=json!(revision(&plan));if matches!(name,"android_avd_delete"|"android_avd_preferences_apply")&&input["expectedRevision"]!=plan["revision"]{return Err("AVD or saved preferences changed; request a fresh plan".into())}Ok(plan)
}
fn apply_at(mut avd:Avd,settings:&Value,expected_sha:&str)->Result<Value>{
    avd.children.clear();let config_path=avd.path.join("config.ini");let mut config=open(&config_path,false,true,true,false)?;let body=bytes(&mut config,1024*1024)?;if sha(&body)!=expected_sha{return Err("AVD configuration changed before apply".into())}let original=String::from_utf8(body.clone()).map_err(|_|"AVD config must be UTF-8")?;let next=changed_config(&original,settings)?;
    let recovery=avd.path.join(format!("config.ini.spale-recovery-{}",crate::core::new_uuid()));let mut backup=crate::automation_browser::create_new_file(&recovery).map_err(|_|"AVD recovery config could not be created")?;backup.write_all(&body).and_then(|_|backup.sync_all()).map_err(|_|"AVD recovery config could not be saved")?;
    config.seek(SeekFrom::Start(0)).and_then(|_|config.write_all(next.as_bytes())).and_then(|_|config.set_len(next.len()as u64)).and_then(|_|config.sync_all()).map_err(|_|format!("AVD preferences did not finish saving; original config retained at {}",recovery.display()))?;
    Ok(json!({"applied":true,"name":avd.view["name"],"backupPath":recovery,"configSha256":sha(next.as_bytes()),"startedOrStoppedEmulator":false}))
}
fn quarantine_at(mut avd:Avd)->Result<Value>{
    let id=crate::core::new_uuid();let directory=avd.path.with_file_name(format!("{}.spale-recovery-{id}",avd.path.file_name().unwrap().to_string_lossy()));let index=avd.index_path.with_file_name(format!("{}.spale-recovery-{id}",avd.index_path.file_name().unwrap().to_string_lossy()));avd.children.clear();rename_held(&avd.root,directory.file_name().unwrap())?;
    let checked=inventory(&directory,true,false,4096,256*1024*1024*1024).and_then(|(entries,guards)|{drop(guards);if json!(entries)==avd.view["entries"]{Ok(())}else{Err("AVD content metadata changed during relocation".into())}}).and_then(|_|rename_held(&avd.index,index.file_name().unwrap()));
    if let Err(error)=checked{let restored=rename_held(&avd.root,avd.path.file_name().unwrap()).is_ok();return Err(format!("{error}. {} No bytes were deleted.",if restored{format!("AVD directory returned to {}",avd.path.display())}else{format!("AVD recovery retained at {}; original location was not replaced",directory.display())}))}
    Ok(json!({"unregistered":true,"name":avd.view["name"],"recoveryDirectory":directory,"recoveryRegistration":index,"deletedBytes":0,"startedOrStoppedEmulator":false}))
}
pub fn handles(name:&str)->bool{matches!(name,"android_system_images"|"android_device_profiles"|"android_avd_creation_options"|"android_avd_create_plan"|"android_avd_create"|"android_avd_delete_plan"|"android_avd_delete"|"android_avd_preferences_plan"|"android_avd_preferences_apply")}
pub fn preflight(name:&str,input:&Value)->Result<Value>{
    if !handles(name){return Err("Unsupported AVD lifecycle operation".into())}
    if matches!(name,"android_system_images"|"android_device_profiles"|"android_avd_creation_options")||name.starts_with("android_avd_create"){return create::preflight(name,input)}
    target_review(name,input,&crate::androidsdk::automation_avd_roots(),&crate::core::user_data_path().join("emulator-settings.json"))
}
pub fn execute(name:&str,input:&Value,review:&Value,terminals:&crate::term::Terminals)->Result<Value>{
    if name=="android_avd_create"{let _maintenance=crate::androidsdk::avd_maintenance_guard()?;return create::execute(input,review,terminals)}
    if !matches!(name,"android_avd_delete"|"android_avd_preferences_apply"){return preflight(name,input)}
    let _maintenance=crate::androidsdk::avd_maintenance_guard()?;
    crate::lifetime::with_idle_project(||{
        if !terminals.list().as_array().is_some_and(Vec::is_empty){return Err("Close retained terminals explicitly before AVD maintenance".into())}no_live_emulators()?;
        let roots=crate::androidsdk::automation_avd_roots();let prefs_path=crate::core::user_data_path().join("emulator-settings.json");if &target_review(name,input,&roots,&prefs_path)?!=review{return Err("AVD review changed before maintenance".into())}
        let avd=avd_at(&roots,field(input,"name")?,true)?;if avd.view["revision"]!=review["avdRevision"]{return Err("AVD changed before its exclusive maintenance snapshot was acquired".into())}no_live_emulators()?;
        if name=="android_avd_delete"{quarantine_at(avd)}else{let(settings,_file,_parents)=saved_preferences(&prefs_path)?;if settings!=review["preferences"]{return Err("Saved emulator preferences changed before apply".into())}apply_at(avd,&settings["settings"],field(review,"configSha256")?)}
    })
}

#[cfg(all(test,windows))]
mod tests{
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture{fn new()->Self{let path=std::env::temp_dir().join(format!("spale-avd-maintenance-{}",crate::core::new_uuid()));fs::create_dir(&path).unwrap();Self(path)}fn device(&self)->PathBuf{let path=self.0.join("Fixture.avd");fs::create_dir(&path).unwrap();fs::write(self.0.join("Fixture.ini"),format!("avd.ini.encoding=UTF-8\npath={}\ntarget=android-35\n",path.display())).unwrap();fs::write(path.join("config.ini"),"AvdId=Fixture\nabi.type=x86_64\nimage.sysdir.1=system-images/android-35/google_apis/x86_64/\nhw.ramSize=2048\nuntouched.fixture=preserve me\n").unwrap();fs::write(path.join("userdata-qemu.img"),b"opaque fixture disk bytes").unwrap();path}}
    impl Drop for Fixture{fn drop(&mut self){assert!(self.0.parent()==Some(std::env::temp_dir().as_path())&&self.0.file_name().unwrap().to_string_lossy().starts_with("spale-avd-maintenance-"));let _=fs::remove_dir_all(&self.0);}}
    #[test]fn automation_android_avds_closed_names_and_ini(){
        for name in ["","../escape","-flag","CON","com1.ini","fixture/escape","a:stream"]{assert!(!name_ok(name),"{name}")};assert!(name_ok("Pixel_9-API35"));assert!(ini("name=one\nname=two\n").is_err());assert!(ini("unbound raw content").is_err());assert!(ini("name=bad\0value").is_err());assert!(!handles("android_avd_arbitrary_command"));
    }
    #[test]fn automation_android_avds_snapshot_binds_config_and_refuses_busy_links_locks_and_external_locations(){
        let fixture=Fixture::new();let path=fixture.device();let roots=[fixture.0.clone()];let first=avd_at(&roots,"Fixture",false).unwrap().view;
        fs::write(path.join("config.ini"),fs::read_to_string(path.join("config.ini")).unwrap()+"hw.cpu.ncore=3\n").unwrap();assert_ne!(avd_at(&roots,"Fixture",false).unwrap().view["revision"],first["revision"]);
        let blocker=open(&path.join("userdata-qemu.img"),false,false,false,false).unwrap();assert!(avd_at(&roots,"Fixture",true).is_err());drop(blocker);
        fs::hard_link(path.join("userdata-qemu.img"),fixture.0.join("alias.img")).unwrap();assert!(avd_at(&roots,"Fixture",false).is_err());fs::remove_file(fixture.0.join("alias.img")).unwrap();
        fs::create_dir(path.join("hardware-qemu.ini.lock")).unwrap();assert!(avd_at(&roots,"Fixture",false).err().unwrap().contains("lock entries"));fs::remove_dir(path.join("hardware-qemu.ini.lock")).unwrap();
        fs::write(fixture.0.join("Fixture.ini"),format!("path={}\n",fixture.0.join("other.avd").display())).unwrap();assert!(avd_at(&roots,"Fixture",false).err().unwrap().contains("Custom external"));
    }
    #[test]fn automation_android_avds_preferences_patch_four_fields_and_keep_original_backup(){
        let fixture=Fixture::new();let path=fixture.device();let original=fs::read(path.join("config.ini")).unwrap();let avd=avd_at(&[fixture.0.clone()],"Fixture",true).unwrap();let expected=avd.view["configSha256"].as_str().unwrap().to_owned();
        let result=apply_at(avd,&json!({"ramMb":4096,"cpuCores":4,"gpuMode":"software","gpuAdapter":"ignored adapter","profile":"custom"}),&expected).unwrap();assert_eq!(fs::read(result["backupPath"].as_str().unwrap()).unwrap(),original);let changed=ini(&fs::read_to_string(path.join("config.ini")).unwrap()).unwrap();assert_eq!(changed["hw.ramSize"],"4096");assert_eq!(changed["hw.cpu.ncore"],"4");assert_eq!(changed["hw.gpu.mode"],"software");assert_eq!(changed["hw.gpu.enabled"],"yes");assert_eq!(changed["untouched.fixture"],"preserve me");assert!(!changed.contains_key("gpuAdapter"));assert_eq!(fs::read(path.join("userdata-qemu.img")).unwrap(),b"opaque fixture disk bytes");assert_eq!(result["startedOrStoppedEmulator"],false);
        let avd=avd_at(&[fixture.0.clone()],"Fixture",true).unwrap();assert!(apply_at(avd,&json!({}),"stale").is_err());
    }
    #[test]fn automation_android_avds_delete_retains_registration_and_all_bytes(){
        let fixture=Fixture::new();let path=fixture.device();let original=fs::read(fixture.0.join("Fixture.ini")).unwrap();let result=quarantine_at(avd_at(&[fixture.0.clone()],"Fixture",true).unwrap()).unwrap();assert!(!path.exists());assert!(!fixture.0.join("Fixture.ini").exists());assert_eq!(fs::read(result["recoveryRegistration"].as_str().unwrap()).unwrap(),original);assert_eq!(fs::read(Path::new(result["recoveryDirectory"].as_str().unwrap()).join("userdata-qemu.img")).unwrap(),b"opaque fixture disk bytes");assert_eq!(result["deletedBytes"],0);assert_eq!(result["startedOrStoppedEmulator"],false);
    }
    #[test]fn automation_android_avds_namespace_change_rolls_back_without_deleting_concurrent_work(){
        let fixture=Fixture::new();let path=fixture.device();let mut avd=avd_at(&[fixture.0.clone()],"Fixture",true).unwrap();avd.children.clear();fs::write(path.join("concurrent-work"),b"retain").unwrap();let error=quarantine_at(avd).unwrap_err();assert!(error.contains("returned"),"{error}");assert_eq!(fs::read(path.join("concurrent-work")).unwrap(),b"retain");assert!(fixture.0.join("Fixture.ini").exists());
    }
    #[test]fn automation_android_avds_review_rejects_stale_preferences_and_registration(){
        let fixture=Fixture::new();fixture.device();let prefs=fixture.0.join("preferences.json");fs::write(&prefs,b"{\"ramMb\":4096,\"cpuCores\":4,\"gpuMode\":\"host\"}").unwrap();let roots=[fixture.0.clone()];let mut input=json!({"name":"Fixture"});let plan=target_review("android_avd_preferences_plan",&input,&roots,&prefs).unwrap();input["expectedRevision"]=plan["revision"].clone();assert_eq!(target_review("android_avd_preferences_apply",&input,&roots,&prefs).unwrap(),plan);fs::write(&prefs,b"{\"ramMb\":8192,\"cpuCores\":4,\"gpuMode\":\"host\"}").unwrap();assert!(target_review("android_avd_preferences_apply",&input,&roots,&prefs).is_err());assert_eq!(plan["avdRevision"],avd_at(&roots,"Fixture",false).unwrap().view["revision"]);
    }
}
