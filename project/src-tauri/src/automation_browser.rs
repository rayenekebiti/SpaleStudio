use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};

pub fn handles(name: &str) -> bool {
    matches!(name, "browser_page_snapshot" | "browser_capture")
}
fn field<'a>(input: &'a Value, name: &str) -> Result<&'a str, String> {
    input[name]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Missing browser {name}"))
}
fn destination(path: &Path) -> Result<(), String> {
    if path
        .extension()
        .and_then(|s| s.to_str())
        .is_none_or(|s| !s.eq_ignore_ascii_case("png"))
    {
        return Err("Choose an exact new .png destination".into());
    }
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(meta) => {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 {
                        return Err("Screenshot paths cannot contain junctions or links".into());
                    }
                }
                if meta.file_type().is_symlink() {
                    return Err("Screenshot paths cannot contain links".into());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("Cannot inspect screenshot destination".into()),
        }
    }
    if fs::symlink_metadata(path).is_ok() {
        return Err("Screenshot destination already exists; choose a new filename".into());
    }
    if !path.parent().is_some_and(Path::is_dir) {
        return Err("Screenshot parent directory must already exist".into());
    }
    Ok(())
}
fn png(data: &[u8]) -> Result<(u32, u32), String> {
    if data.len() < 24
        || data.len() > 32 * 1024 * 1024
        || &data[..8] != b"\x89PNG\r\n\x1a\n"
        || &data[12..16] != b"IHDR"
    {
        return Err("Capture did not return a PNG within the 32 MiB limit".into());
    }
    let width = u32::from_be_bytes(data[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(data[20..24].try_into().unwrap());
    if width == 0
        || height == 0
        || width > 16384
        || height > 16384
        || u64::from(width) * u64::from(height) > 64 * 1024 * 1024
    {
        return Err("Screenshot dimensions exceed the supported limit".into());
    }
    Ok((width, height))
}
fn lock_parents(path: &Path) -> Result<Vec<fs::File>, String> {
    let parent = path
        .parent()
        .filter(|p| p.is_dir())
        .ok_or("Screenshot parent directory is unavailable")?;
    lock_directory(parent)
}
pub(crate) fn lock_directory(parent: &Path) -> Result<Vec<fs::File>, String> {
    let mut guards = Vec::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        let ancestors: Vec<_> = parent.ancestors().collect();
        for dir in ancestors.iter().rev() {
            let file = fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .custom_flags(0x02000000 | 0x00200000)
                .open(dir)
                .map_err(|_| "Automation folder is busy or unavailable")?;
            let meta = file
                .metadata()
                .map_err(|_| "Cannot inspect pinned automation folder")?;
            if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
                return Err("Linked automation folders require manual operations".into());
            }
            guards.push(file);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = parent;
        return Err("Secure automation folder guards are supported on Windows only".into());
    }
    Ok(guards)
}
pub(crate) fn create_new_file(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0);
    }
    options.open(path)
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    if !handles(name) {
        return Err("Unsupported browser native operation".into());
    }
    let scope = field(input, "scope")?;
    let page = crate::browser::automation_page_snapshot(scope)?;
    if name == "browser_page_snapshot" {
        return Ok(json!({"scope":scope}));
    }
    let path = field(input, "path")?;
    crate::automation::check_path(path, root)?;
    destination(Path::new(path))?;
    if page["pageRevision"] != field(input, "expectedPageRevision")?
        || page["mounted"] != true
        || page["visible"] != true
        || page["isLoading"] != false
    {
        return Err("The reviewed page changed, is loading or is not visible; read browser_page_snapshot again".into());
    }
    Ok(
        json!({"scope":scope,"path":path,"pageRevision":page["pageRevision"],"url":page["url"],"title":page["title"],"instanceId":page["instanceId"],"bounds":page["bounds"],"includesSignedInPageContent":true}),
    )
}
fn write_new(
    path: &Path,
    data: &[u8],
    recheck: impl FnOnce() -> Result<(), String>,
) -> Result<Value, String> {
    let (width, height) = png(data)?;
    destination(path)?;
    let _parents = lock_parents(path)?;
    destination(path)?;
    recheck()?;
    let mut file = create_new_file(path).map_err(|_| "Cannot reserve a new screenshot file")?;
    file.write_all(data)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Screenshot write failed; inspect the named partial file before retrying")?;
    use sha2::{Digest, Sha256};
    let sha256: String = Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(json!({"path":path,"bytes":data.len(),"width":width,"height":height,"sha256":sha256}))
}
pub fn execute(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    preflight(name, input, root)?;
    let scope = field(input, "scope")?;
    if name == "browser_page_snapshot" {
        return crate::browser::automation_page_snapshot(scope);
    }
    let image = crate::browser::automation_capture(scope, field(input, "expectedPageRevision")?)?;
    let path = field(input, "path")?;
    crate::automation::check_path(path, root)?;
    let mut result = write_new(Path::new(path), &image, || {
        crate::automation::check_path(path, root)
    })?;
    result["scope"] = json!(scope);
    result["pageRevision"] = input["expectedPageRevision"].clone();
    if let Ok(id) = crate::automation_terminal_insert::register_capture(path, &image, scope) {
        result["captureId"] = json!(id);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_browser_capture_is_create_only_and_validates_png() {
        let dir = std::env::temp_dir().join(format!(
            "spale-automation-browser-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("capture.png");
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 1, 1);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&[1, 2, 3]).unwrap();
        }
        let save = |path: &Path, data: &[u8]| write_new(path, data, || Ok(()));
        assert!(save(&dir.join("bad.png"), b"not png").is_err());
        assert!(!dir.join("bad.png").exists());
        assert_eq!(save(&path, &bytes).unwrap()["width"], 1);
        let original = fs::read(&path).unwrap();
        assert!(save(&path, &bytes).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        assert!(save(&dir.join("capture.txt"), &bytes).is_err());
        assert!(save(&dir.join("missing/file.png"), &bytes).is_err());
        let refused = dir.join("revoked.png");
        assert!(write_new(&refused, &bytes, || Err("permission changed".into())).is_err());
        assert!(!refused.exists());
        fs::remove_dir_all(dir).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn automation_browser_pins_destination_ancestors_until_publication_finishes() {
        let dir = std::env::temp_dir().join(format!(
            "spale-automation-browser-pin-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&dir).unwrap();
        let parent = dir.join("parent");
        fs::create_dir(&parent).unwrap();
        let other = dir.join("replacement");
        let guards = lock_parents(&parent.join("capture.png")).unwrap();
        assert!(fs::rename(&parent, &other).is_err());
        use std::os::windows::fs::OpenOptionsExt;
        let writable = || {
            fs::OpenOptions::new()
                .write(true)
                .custom_flags(0x02000000 | 0x00200000)
                .open(&parent)
        };
        assert!(writable().is_err());
        fs::write(
            parent.join("child.txt"),
            b"child creation remains supported",
        )
        .unwrap();
        let leaf_path = parent.join("new-leaf.txt");
        let leaf = create_new_file(&leaf_path).unwrap();
        drop(guards);
        drop(writable().expect("The same directory can be opened for write after guards drop"));
        assert!(fs::OpenOptions::new().write(true).open(&leaf_path).is_err());
        let renamed_leaf = parent.join("renamed-leaf.txt");
        assert!(fs::rename(&leaf_path, &renamed_leaf).is_err());
        drop(leaf);
        fs::rename(&leaf_path, &renamed_leaf).unwrap();
        fs::rename(&parent, &other).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_browser_png_size_and_dimensions_are_bounded() {
        let mut bytes = vec![0u8; 24];
        bytes[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        bytes[12..16].copy_from_slice(b"IHDR");
        bytes[16..20].copy_from_slice(&16385u32.to_be_bytes());
        bytes[20..24].copy_from_slice(&1u32.to_be_bytes());
        assert!(png(&bytes).is_err());
        bytes.resize(32 * 1024 * 1024 + 1, 0);
        assert!(png(&bytes).is_err());
    }
}
