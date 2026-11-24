use crate::core;
use crate::trust;
use serde_json::{json, Value};

#[cfg(windows)]
fn hidden_system(meta: &std::fs::Metadata) -> (bool, bool) {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
    let a = meta.file_attributes();
    (a & FILE_ATTRIBUTE_HIDDEN != 0, a & FILE_ATTRIBUTE_SYSTEM != 0)
}

#[cfg(not(windows))]
fn hidden_system(_meta: &std::fs::Metadata) -> (bool, bool) {
    (false, false)
}

fn refuse(error: String) -> Value {
    json!({ "ok": false, "error": error })
}

fn why(e: &std::io::Error, path: &str) -> String {
    match e.kind() {
        std::io::ErrorKind::PermissionDenied => {
            format!("Windows will not let SpaleStudio read {path}.")
        }
        std::io::ErrorKind::NotFound => {
            format!("There is nothing at {path} any more — the folder or the drive is gone.")
        }
        _ => format!("{path} could not be read: {e}"),
    }
}

pub fn list_folders(dir: &str) -> Value {
    if dir.trim().is_empty() {
        return refuse("No folder was named.".into());
    }
    if dir.contains('\0') {
        return refuse("That path is not one this can read.".into());
    }

    let resolved = core::real_resolve_public(dir);
    let shown = resolved.to_string_lossy().to_string();

    let user_data = core::real_resolve_public(&core::user_data_path().to_string_lossy());
    if core::contains_public(&user_data, &resolved) {
        return refuse("That folder holds SpaleStudio's own data and is not browsable.".into());
    }
    if !resolved.is_dir() {
        return refuse(format!("{shown} is not a folder."));
    }

    let rd = match std::fs::read_dir(&resolved) {
        Ok(rd) => rd,
        Err(e) => return refuse(why(&e, &shown)),
    };

    let mut folders: Vec<Value> = Vec::new();
    for e in rd.filter_map(Result::ok) {
        let p = e.path();
        let Ok(meta) = std::fs::metadata(&p) else { continue };
        if !meta.is_dir() {
            continue;
        }
        let name = e.file_name().to_string_lossy().to_string();
        let (attr_hidden, is_system) = hidden_system(&meta);
        folders.push(json!({
            "name": name,
            "path": p.to_string_lossy(),
            "isHidden": attr_hidden || name.starts_with('.'),
            "isSystem": is_system,
        }));
    }

    folders.sort_by(|a, b| {
        a["name"]
            .as_str()
            .unwrap_or("")
            .to_lowercase()
            .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
    });

    json!({ "ok": true, "path": shown, "folders": folders })
}

pub fn note_picked(dir: &str) -> Value {
    if dir.trim().is_empty() || dir.contains('\0') {
        return json!(false);
    }
    let resolved = core::real_resolve_public(dir);
    if !resolved.is_dir() {
        return json!(false);
    }
    trust::note_dialog_approved(&resolved.to_string_lossy());
    json!(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(v: &Value) -> Vec<String> {
        assert_eq!(v["ok"], json!(true), "listing failed: {v}");
        v["folders"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["name"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn only_folders_are_listed_and_they_are_sorted() {
        let dir = std::env::temp_dir().join(format!("spale-picker-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("zeta")).unwrap();
        std::fs::create_dir_all(dir.join("Alpha")).unwrap();
        std::fs::create_dir_all(dir.join(".config")).unwrap();
        std::fs::write(dir.join("readme.txt"), "").unwrap();

        let v = list_folders(dir.to_str().unwrap());
        assert_eq!(names(&v), vec![".config".to_string(), "Alpha".into(), "zeta".into()]);
        assert!(!names(&v).iter().any(|n| n == "readme.txt"));
        assert_eq!(v["folders"][0]["isHidden"], json!(true));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_folder_that_is_not_there_says_so_rather_than_listing_nothing() {
        let missing = std::env::temp_dir().join("spale-picker-does-not-exist-xyz");
        let v = list_folders(missing.to_str().unwrap());
        assert_eq!(v["ok"], json!(false));
        assert!(v["error"].as_str().unwrap().contains("is not a folder"), "got: {v}");
        assert!(v["folders"].is_null());
    }

    #[test]
    fn a_nul_and_an_empty_path_are_refused() {
        assert_eq!(list_folders("")["ok"], json!(false));
        assert_eq!(list_folders("C:\\Users\0\\x")["ok"], json!(false));
        assert_eq!(note_picked(""), json!(false));
        assert_eq!(note_picked("C:\\Users\0"), json!(false));
    }

    #[test]
    fn our_own_data_folder_is_not_browsable() {
        let udata = core::user_data_path().to_string_lossy().to_string();
        assert_eq!(list_folders(&udata)["ok"], json!(false));
    }

    #[test]
    fn choosing_a_folder_approves_it_and_a_missing_one_approves_nothing() {
        let _serial = trust::approved_guard();
        let dir = std::env::temp_dir().join(format!("spale-picker-pick-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        assert_eq!(note_picked(dir.to_str().unwrap()), json!(true));
        assert!(trust::is_dialog_approved(dir.to_str().unwrap()));

        let gone = dir.join("never-made");
        assert_eq!(note_picked(gone.to_str().unwrap()), json!(false));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
