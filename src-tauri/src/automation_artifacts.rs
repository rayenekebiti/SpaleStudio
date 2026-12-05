use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{fs::{File,OpenOptions},io::{Read,Seek,SeekFrom},path::Path};
const MAX_BYTES:u64=512*1024*1024;
fn field<'a>(v:&'a Value,k:&str)->Result<&'a str,String>{v[k].as_str().ok_or_else(||format!("Missing {k}"))}
pub fn handles(name:&str)->bool{matches!(name,"android_artifact_inspect"|"android_artifact_copy"|"android_artifact_delete")}
fn extension(path:&Path)->Result<String,String>{path.extension().and_then(|v|v.to_str()).map(str::to_ascii_lowercase).filter(|v|matches!(v.as_str(),"apk"|"aab")).ok_or_else(||"Choose an .apk or .aab artifact.".into())}
fn open(path:&Path,deleting:bool)->Result<File,String>{
    extension(path)?;
    let mut options=OpenOptions::new();options.read(true);
    #[cfg(windows)] {use std::os::windows::fs::OpenOptionsExt;options.share_mode(0).custom_flags(0x00200000);if deleting{options.access_mode(0x80000000|0x00010000);}}
    let file=options.open(path).map_err(|_|"Artifact is busy or unavailable.")?;
    let metadata=file.metadata().map_err(|_|"Cannot inspect artifact.")?;
    if !metadata.is_file()||metadata.len()>MAX_BYTES{return Err("Artifact must be a regular file no larger than 512 MiB.".into());}
    #[cfg(windows)] {
        use std::os::windows::{fs::MetadataExt,io::AsRawHandle};
        use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};
        let mut info=BY_HANDLE_FILE_INFORMATION::default();
        if metadata.file_attributes()&0x400!=0||unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info)}.is_err()||info.nNumberOfLinks!=1{return Err("Linked artifacts are not supported.".into());}
    }
    #[cfg(not(windows))] {let _=deleting;return Err("Reviewed artifact operations require Windows.".into());}
    Ok(file)
}
fn fingerprint(file:&mut File)->Result<Value,String>{
    file.seek(SeekFrom::Start(0)).map_err(|_|"Cannot read artifact.")?;
    let mut hash=Sha256::new();let mut total=0u64;let mut buffer=[0u8;64*1024];
    loop {let count=file.read(&mut buffer).map_err(|_|"Cannot read artifact.")?;if count==0{break;}total+=count as u64;if total>MAX_BYTES{return Err("Artifact grew beyond 512 MiB.".into());}hash.update(&buffer[..count]);}
    Ok(json!({"bytes":total,"sha256":hash.finalize().iter().map(|v|format!("{v:02x}")).collect::<String>()}))
}
fn matches(snapshot:&Value,expected:&str)->Result<(),String>{if snapshot["sha256"]==expected{Ok(())}else{Err("Artifact changed; inspect it again before approval.".into())}}
pub fn preflight(name:&str,input:&Value,root:&str)->Result<Value,String>{
    if !handles(name){return Err("Unsupported artifact operation.".into());}
    let path=Path::new(field(input,"path")?);crate::automation::check_path(&path.to_string_lossy(),root)?;
    if name=="android_artifact_delete"&&!path.to_string_lossy().replace('\\',"/").to_lowercase().contains("/build/outputs/"){return Err("Only an exact build/outputs artifact can be deleted.".into());}
    let _parents=crate::automation_browser::lock_directory(path.parent().ok_or("Artifact parent unavailable.")?)?;
    crate::automation::check_path(&path.to_string_lossy(),root)?;
    let snapshot=fingerprint(&mut open(path,false)?)?;
    if name!="android_artifact_inspect"{matches(&snapshot,field(input,"expectedSha256")?)?;}
    if name=="android_artifact_copy"{
        let target=Path::new(field(input,"destination")?);crate::automation::check_path(&target.to_string_lossy(),root)?;
        if extension(target)?!=extension(path)?||target.try_exists().map_err(|_|"Cannot inspect output destination.")?||!target.parent().is_some_and(Path::is_dir){return Err("Choose a new same-format artifact in an existing project folder.".into());}
    }
    Ok(json!({"path":path,"artifact":snapshot,"destination":input["destination"]}))
}
pub fn copy_at(source:&Path,target:&Path,expected:Option<&str>)->Result<Value,String>{
    copy_checked(source,target,expected,||Ok(()))
}
pub fn copy_checked(source:&Path,target:&Path,expected:Option<&str>,recheck:impl FnOnce()->Result<(),String>)->Result<Value,String>{
    if extension(source)?!=extension(target)?{return Err("Output extension must match the artifact.".into());}
    let _source=crate::automation_browser::lock_directory(source.parent().ok_or("Source parent unavailable.")?)?;
    let _target=crate::automation_browser::lock_directory(target.parent().ok_or("Target parent unavailable.")?)?;
    recheck()?;
    let mut file=open(source,false)?;let snapshot=fingerprint(&mut file)?;if let Some(expected)=expected{matches(&snapshot,expected)?;}
    file.seek(SeekFrom::Start(0)).map_err(|_|"Cannot read artifact.")?;
    let mut destination=crate::automation_browser::create_new_file(target).map_err(|_|"Destination exists or cannot be created; it was kept.")?;
    let bytes=std::io::copy(&mut file,&mut destination).and_then(|count|{destination.sync_all()?;Ok(count)}).map_err(|_|"Copy failed; source was kept. Inspect the new partial destination before retrying.")?;
    if bytes!=snapshot["bytes"].as_u64().unwrap_or(0){return Err("Incomplete copy; inspect the new destination before retrying.".into());}
    Ok(json!({"success":true,"path":target,"bytes":bytes,"sha256":snapshot["sha256"],"sourceKept":true}))
}
pub fn execute(name:&str,input:&Value,root:&str)->Result<Value,String>{
    let review=preflight(name,input,root)?;let path=Path::new(field(input,"path")?);
    match name{
        "android_artifact_inspect"=>Ok(review),
        "android_artifact_copy"=>copy_checked(path,Path::new(field(input,"destination")?),Some(field(input,"expectedSha256")?),||{crate::automation::check_path(field(input,"path")?,root)?;crate::automation::check_path(field(input,"destination")?,root)}),
        "android_artifact_delete"=>{
            let _parents=crate::automation_browser::lock_directory(path.parent().ok_or("Artifact parent unavailable.")?)?;
            crate::automation::check_path(&path.to_string_lossy(),root)?;
            let mut file=open(path,true)?;matches(&fingerprint(&mut file)?,field(input,"expectedSha256")?)?;
            #[cfg(windows)] {
                use std::os::windows::io::AsRawHandle;
                use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{SetFileInformationByHandle,FileDispositionInfo,FILE_DISPOSITION_INFO}};
                let info=FILE_DISPOSITION_INFO{DeleteFile:true.into()};
                unsafe{SetFileInformationByHandle(HANDLE(file.as_raw_handle()),FileDispositionInfo,&info as *const _ as *const std::ffi::c_void,std::mem::size_of_val(&info) as u32)}.map_err(|_|"Artifact deletion refused; it was kept.")?;
                drop(file);if path.try_exists().map_err(|_|"Cannot verify artifact removal.")?{return Err("Removal could not be verified; inspect before retrying.".into());}
                Ok(json!({"deleted":true,"path":path}))
            }
            #[cfg(not(windows))] {Err("Reviewed deletion requires Windows.".into())}
        },
        _=>Err("Unsupported artifact operation.".into())
    }
}
pub fn output_name(source:&Path,template:Option<&str>,config:&Value,instant:&str,timestamp:i64)->Result<String,String>{
    let ext=extension(source)?;
    let Some(template)=template.filter(|v|!v.is_empty()) else{return source.file_name().and_then(|v|v.to_str()).map(str::to_owned).ok_or_else(||"Invalid artifact filename.".into());};
    let mut name=template.to_owned();
    for (key,value) in [("module",config["module"].as_str().unwrap_or("app").to_owned()),("variant",config["buildVariant"].as_str().unwrap_or("debug").to_owned()),("type",ext.to_owned()),("date",instant.get(..10).ok_or("Output date unavailable.")?.to_owned()),("time",instant.get(11..19).ok_or("Output time unavailable.")?.replace(':',"-")),("timestamp",timestamp.to_string())]{name=name.replace(&format!("{{{key}}}"),&value);}
    if !name.ends_with(&format!(".{ext}")){name.push('.');name.push_str(&ext);}
    if name.len()>180||name.starts_with('.')||name.ends_with([' ','.'])||!name.bytes().all(|c|c.is_ascii_alphanumeric()||b" -_.".contains(&c))||crate::automation::protected(&name){return Err("Output name contains unsupported characters or a protected name.".into());}
    let base=name.split('.').next().unwrap_or("").to_ascii_uppercase();if ["CON","PRN","AUX","NUL"].contains(&base.as_str())||base.len()==4&&(base.starts_with("COM")||base.starts_with("LPT"))&&base.as_bytes()[3].is_ascii_digit(){return Err("Reserved output filename.".into());}
    Ok(name)
}
#[cfg(test)] mod tests{
    use super::*;
    #[test]fn automation_artifacts_copy_keeps_source_and_collision_and_rejects_stale(){
        let root=std::env::temp_dir().join(format!("spale-artifact-{}",crate::core::new_uuid()));std::fs::create_dir(&root).unwrap();let source=root.join("source.apk");let target=root.join("target.apk");std::fs::write(&source,b"fixture APK bytes").unwrap();
        assert!(copy_at(&source,&target,Some(&"0".repeat(64))).is_err());assert!(!target.exists());let done=copy_at(&source,&target,None).unwrap();assert_eq!(done["bytes"],17);assert_eq!(std::fs::read(&source).unwrap(),std::fs::read(&target).unwrap());assert!(copy_at(&source,&target,None).is_err());std::fs::remove_dir_all(root).unwrap();
    }
    #[test]fn automation_artifacts_output_templates_are_finite(){let now="2026-10-02T12:30:00Z";let config=json!({"module":"app","buildVariant":"debug"});assert!(output_name(Path::new("app.apk"),Some("{module}-{variant}-{date}"),&config,now,1).unwrap().starts_with("app-debug-"));for bad in ["../outside","C:\\outside","{unknown}","CON",".env"]{assert!(output_name(Path::new("app.apk"),Some(bad),&config,now,1).is_err());}}
}
