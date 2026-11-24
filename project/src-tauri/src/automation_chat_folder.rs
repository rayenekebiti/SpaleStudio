use serde_json::{json,Value};
use std::{fs::File,path::Path};

pub fn handles(name:&str)->bool{name=="chat_default_folder_set"}
fn validate(input:&Value)->Result<&str,String>{
    if input.as_object().is_none_or(|o|o.len()!=2||o.keys().any(|k|!matches!(k.as_str(),"path"|"expectedRevision"))){return Err("Chat folder arguments must contain only path and expectedRevision".into());}
    if !input["expectedRevision"].as_str().is_some_and(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_hexdigit())){return Err("Read the current Chat folder revision first".into());}
    input["path"].as_str().filter(|s|!s.is_empty()&&s.len()<=2048&&!s.chars().any(char::is_control)).ok_or("Invalid Chat folder".into())
}
fn fully_trusted(path:&Path,rows:&Value)->bool {
    let mut best=0;let mut trusted=false;
    for row in rows.as_array().into_iter().flatten(){let Some(root)=row["path"].as_str()else{continue};let root=crate::core::real_resolve_public(root);if crate::core::contains_public(&root,path){let depth=root.components().count();if depth>best{best=depth;trusted=row["level"]=="trusted";}else if depth==best&&row["level"]!="trusted"{trusted=false;}}}trusted
}
fn directory_identity(file:&File)->Result<Value,String>{
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{Foundation::HANDLE,Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION}};
    let mut info=BY_HANDLE_FILE_INFORMATION::default();unsafe{GetFileInformationByHandle(HANDLE(file.as_raw_handle()),&mut info)}.map_err(|_|"Cannot identify the Chat folder")?;
    if info.dwFileAttributes&0x400!=0||info.dwFileAttributes&0x10==0{return Err("Chat default requires an existing regular local directory".into());}
    Ok(json!([info.dwVolumeSerialNumber,info.nFileIndexHigh,info.nFileIndexLow]))
}
fn capture(input:&Value,root:&str)->Result<(Value,Vec<File>),String>{
    let path=validate(input)?;
    let account=crate::automation::current_account_binding().ok_or("Verified account required")?;
    let project=crate::project::current().ok_or("Open the approved project first")?;
    crate::automation::check_path(path,root)?;
    let held=crate::automation_browser::lock_directory(Path::new(path))?;
    let resolved=crate::core::real_resolve_public(path);
    if !fully_trusted(&resolved,&crate::trust::load_folders()){return Err("This folder needs existing full saved trust; read-only roots cannot authorize future Chat execution. Trust it explicitly in the app first".into());}
    let identity=directory_identity(held.last().ok_or("Chat folder owner unavailable")?)?;
    if crate::automation::current_account_binding().as_ref()!=Some(&account)||crate::project::current().as_ref()!=Some(&project){return Err("Chat account or project changed during review".into());}
    Ok((json!({"path":path,"folderIdentity":identity,"accountBinding":account,"projectId":project,"root":root,"preferenceRevision":input["expectedRevision"],"effect":"Remember this existing fully trusted folder for future chats in this account; existing threads and all trust/permission grants remain unchanged"}),held))
}
pub fn preflight(name:&str,input:&Value,root:&str)->Result<Value,String>{if !handles(name){return Err("Unknown Chat folder action".into());}Ok(capture(input,root)?.0)}
pub fn execute(name:&str,input:&Value,root:&str,review:&Value)->Result<Value,String>{
    if !handles(name){return Err("Unknown Chat folder action".into());}
    let (current,_held)=capture(input,root)?;if current!=*review{return Err("The reviewed folder, full trust, account or project changed".into());}
    Ok(json!({"approved":true,"path":current["path"],"trustGranted":false}))
}
#[cfg(test)]mod tests{
    use super::*;
    #[test]fn automation_chat_folder_closed_input_and_most_specific_trust(){
        assert!(validate(&json!({"path":"D:/fixture","expectedRevision":"a".repeat(64)})).is_ok());
        assert!(validate(&json!({"path":"D:/fixture","expectedRevision":"a".repeat(64),"trust":true})).is_err());
        let root=std::env::temp_dir().join("spale-chat-folder-trust-fixture");let child=root.join("restricted");
        assert!(fully_trusted(&root.join("normal"),&json!([{"path":root,"level":"trusted"}])));
        assert!(!fully_trusted(&child.join("nested"),&json!([{"path":root,"level":"trusted"},{"path":child,"level":"read-only"}])));
        assert!(!fully_trusted(&root,&json!([{"path":root,"level":"trusted"},{"path":root,"level":"read-only"}])));
    }
    #[test]fn automation_chat_folder_held_identity_rejects_files_and_pins_folder(){
        let root=std::env::temp_dir().join(format!("spale-chat-folder-{}",crate::core::new_uuid()));std::fs::create_dir(&root).unwrap();
        {let held=crate::automation_browser::lock_directory(&root).unwrap();assert_eq!(directory_identity(held.last().unwrap()).unwrap().as_array().unwrap().len(),3);assert!(std::fs::rename(&root,root.with_extension("moved")).is_err());}
        let path=root.join("file");std::fs::write(&path,"fixture").unwrap();let file=File::open(&path).unwrap();assert!(directory_identity(&file).is_err());drop(file);std::fs::remove_dir_all(root).unwrap();
    }
}
