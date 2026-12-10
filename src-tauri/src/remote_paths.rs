//! Where a path a client on another computer names really leads. The protocol's `git.*` and `files.*` keep to
//! a project folder (src/renderer/lib/remote-files.ts), and only the file system knows where a link, a junction,
//! a short 8.3 name or a second spelling of a folder goes.

use serde_json::{json, Value};
use std::path::Path;

/// One request names a folder and the known project folders; more than this is not a request this answers.
const MOST_PATHS: usize = 256;

fn linked(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

/// `real` is the path with `..` taken out the way Windows takes it out, every link and junction followed and
/// the file system's own spelling of each folder that exists; a part that does not exist yet is kept as given.
/// `exists` is true for anything with that name, a broken link included; `directory` and `file` follow links.
/// `wide` is the app's own rule that a drive, the home folder, the folder above it or a system folder is never
/// a project folder (`core::is_drive_root_or_home`).
pub fn real(path: &str) -> Value {
    if path.is_empty() || path.contains('\0') || !Path::new(path).is_absolute() {
        return json!({ "path": path, "real": null, "exists": false, "directory": false, "file": false, "link": false, "wide": false });
    }
    let named = std::fs::symlink_metadata(path).ok();
    let target = std::fs::metadata(path).ok();
    json!({
        "path": path,
        "real": crate::core::real_resolve_public(path).to_string_lossy(),
        "exists": named.is_some(),
        "directory": target.as_ref().is_some_and(|m| m.is_dir()),
        "file": target.as_ref().is_some_and(|m| m.is_file()),
        "link": named.as_ref().is_some_and(linked),
        "wide": crate::core::is_drive_root_or_home(path),
    })
}

pub fn reals(paths: &[String]) -> Value {
    Value::Array(paths.iter().take(MOST_PATHS).map(|path| real(path)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("spale-remote-paths-{name}-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        dunce::canonicalize(&dir).unwrap()
    }

    fn key(value: &Value) -> String {
        value["real"].as_str().unwrap_or("").replace('/', "\\").trim_end_matches('\\').to_lowercase()
    }

    #[test]
    fn a_folder_and_a_file_are_said_as_they_are() {
        let dir = folder("plain");
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        let root = real(&dir.to_string_lossy());
        assert_eq!(key(&root), dir.to_string_lossy().to_lowercase());
        assert_eq!([root["exists"].clone(), root["directory"].clone(), root["file"].clone(), root["link"].clone()], [json!(true), json!(true), json!(false), json!(false)]);
        let file = real(&dir.join("a.txt").to_string_lossy());
        assert_eq!([file["directory"].clone(), file["file"].clone()], [json!(false), json!(true)]);
        let missing = real(&dir.join("new").join("b.txt").to_string_lossy());
        assert_eq!(missing["exists"], false);
        assert_eq!(key(&missing), dir.join("new").join("b.txt").to_string_lossy().to_lowercase(), "a part that is not there yet is kept");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_same_folder_written_another_way_is_the_same_folder() {
        let dir = folder("spelling");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        let plain = key(&real(&dir.join("src").to_string_lossy()));
        let text = dir.to_string_lossy().to_string();
        for spelling in [
            format!("{text}\\src\\"),
            format!("{}/src", text.replace('\\', "/")),
            format!("{}\\SRC", text.to_uppercase()),
            format!("{text}\\src\\..\\src\\.\\"),
            format!("{text}\\other\\..\\src"),
        ] {
            assert_eq!(key(&real(&spelling)), plain, "{spelling}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_is_followed_to_where_it_leads() {
        let dir = folder("inside");
        let outside = folder("outside");
        std::fs::write(outside.join("secret.txt"), "s").unwrap();
        let link = dir.join("away");
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"]).arg(&link).arg(&outside)
            .output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        let through = real(&link.join("secret.txt").to_string_lossy());
        assert_eq!(key(&through), outside.join("secret.txt").to_string_lossy().to_lowercase());
        let new = real(&link.join("later").join("x.txt").to_string_lossy());
        assert_eq!(key(&new), outside.join("later").join("x.txt").to_string_lossy().to_lowercase(), "a new name under it too");
        let itself = real(&link.to_string_lossy());
        assert_eq!([itself["link"].clone(), itself["directory"].clone()], [json!(true), json!(true)]);
        let _ = std::fs::remove_dir(&link);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn what_is_not_a_full_path_resolves_to_nothing() {
        for path in ["", "relative\\a.txt", "a\0b"] {
            let said = real(path);
            assert!(said["real"].is_null(), "{path:?}");
            assert_eq!(said["exists"], false);
        }
        let many: Vec<String> = (0..MOST_PATHS + 10).map(|i| format!("C:\\x{i}")).collect();
        assert_eq!(reals(&many).as_array().unwrap().len(), MOST_PATHS);
    }

    #[test]
    fn a_drive_or_the_home_folder_is_wide_and_a_project_is_not() {
        assert_eq!(real(if cfg!(windows) { "C:\\" } else { "/" })["wide"], true);
        if let Ok(home) = std::env::var("USERPROFILE") {
            assert_eq!(real(&home)["wide"], true);
        }
        assert_eq!(real(env!("CARGO_MANIFEST_DIR"))["wide"], false);
    }
}
