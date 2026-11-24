use serde::{
    de::{MapAccess, SeqAccess, Visitor},
    Deserialize, Deserializer,
};
use serde_json::{json, Map, Value};
use std::{
    fmt,
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
type Result<T> = std::result::Result<T, String>;
const LIMIT: u64 = 4 * 1024 * 1024;

struct Unique(Value);
impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        struct Json;
        impl<'de> Visitor<'de> for Json {
            type Value = Unique;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("unambiguous JSON")
            }
            fn visit_bool<E: serde::de::Error>(self, v: bool) -> std::result::Result<Unique, E> {
                Ok(Unique(json!(v)))
            }
            fn visit_i64<E: serde::de::Error>(self, v: i64) -> std::result::Result<Unique, E> {
                Ok(Unique(json!(v)))
            }
            fn visit_u64<E: serde::de::Error>(self, v: u64) -> std::result::Result<Unique, E> {
                Ok(Unique(json!(v)))
            }
            fn visit_f64<E: serde::de::Error>(self, v: f64) -> std::result::Result<Unique, E> {
                serde_json::Number::from_f64(v)
                    .map(|n| Unique(Value::Number(n)))
                    .ok_or_else(|| E::custom("non-finite JSON number"))
            }
            fn visit_str<E: serde::de::Error>(self, v: &str) -> std::result::Result<Unique, E> {
                Ok(Unique(json!(v)))
            }
            fn visit_string<E: serde::de::Error>(
                self,
                v: String,
            ) -> std::result::Result<Unique, E> {
                Ok(Unique(Value::String(v)))
            }
            fn visit_unit<E: serde::de::Error>(self) -> std::result::Result<Unique, E> {
                Ok(Unique(Value::Null))
            }
            fn visit_none<E: serde::de::Error>(self) -> std::result::Result<Unique, E> {
                Ok(Unique(Value::Null))
            }
            fn visit_seq<A: SeqAccess<'de>>(
                self,
                mut seq: A,
            ) -> std::result::Result<Unique, A::Error> {
                let mut values = Vec::new();
                while let Some(Unique(value)) = seq.next_element()? {
                    if values.len() >= 100000 {
                        return Err(serde::de::Error::custom("oversized settings array"));
                    }
                    values.push(value);
                }
                Ok(Unique(Value::Array(values)))
            }
            fn visit_map<A: MapAccess<'de>>(
                self,
                mut map: A,
            ) -> std::result::Result<Unique, A::Error> {
                let mut values = Map::new();
                while let Some(key) = map.next_key::<String>()? {
                    if values.len() >= 100000 || values.contains_key(&key) {
                        return Err(serde::de::Error::custom("ambiguous settings map"));
                    }
                    let Unique(value) = map.next_value()?;
                    values.insert(key, value);
                }
                Ok(Unique(Value::Object(values)))
            }
        }
        deserializer.deserialize_any(Json)
    }
}
fn document(bytes: &[u8]) -> Result<Value> {
    if bytes.len() as u64 > LIMIT {
        return Err("Settings exceed the 4 MiB reviewed persistence limit".into());
    }
    let Unique(value)=serde_json::from_slice(bytes).map_err(|_|"Current settings contain malformed, duplicate-key or unsupported JSON; recover them in Settings before changing them")?;
    if !value.is_object() {
        return Err("Current settings must be a JSON object; no defaults were substituted".into());
    }
    Ok(value)
}
fn target(dir: &Path, uid: Option<i64>) -> Result<PathBuf> {
    match uid {
        Some(id) if id > 0 => Ok(dir.join(format!("settings_{id}.json"))),
        None => Ok(dir.join("settings.json")),
        _ => Err("Invalid account settings identity".into()),
    }
}
fn identity(file: &File) -> Result<Value> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe {
        GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info)
            .map_err(|_| "Settings identity unavailable")?;
    }
    let meta = file
        .metadata()
        .map_err(|_| "Settings metadata unavailable")?;
    if !meta.is_file() || info.dwFileAttributes & 0x400 != 0 || info.nNumberOfLinks != 1 {
        return Err(
            "Linked or non-ordinary settings require their existing recovery workflow".into(),
        );
    }
    Ok(json!([
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow
    ]))
}
fn open(path: &Path, delete: bool) -> Result<Option<File>> {
    use std::os::windows::fs::OpenOptionsExt;
    let file = match OpenOptions::new()
        .access_mode(0x80000000 | if delete { 0x00010000 } else { 0 })
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err(
                "Current settings are unreadable or busy; no legacy/default fallback was used"
                    .into(),
            )
        }
    };
    identity(&file)?;
    Ok(Some(file))
}
fn bytes(file: &mut File) -> Result<Vec<u8>> {
    if file
        .metadata()
        .map_err(|_| "Settings size unavailable")?
        .len()
        > LIMIT
    {
        return Err("Settings exceed the 4 MiB reviewed persistence limit".into());
    }
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Settings could not be read")?;
    let mut bytes = Vec::new();
    Read::by_ref(file)
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Settings could not be read")?;
    if bytes.len() as u64 > LIMIT {
        return Err("Settings exceed the 4 MiB reviewed persistence limit".into());
    }
    Ok(bytes)
}
struct Source {
    target: PathBuf,
    file: Option<File>,
    original: Vec<u8>,
    value: Value,
    fallback: bool,
    _parents: Vec<File>,
}
fn capture(dir: &Path, uid: Option<i64>, mutating: bool) -> Result<Source> {
    let target = target(dir, uid)?;
    let parents = crate::automation_browser::lock_directory(dir)?;
    let current = open(&target, mutating)?;
    let (mut file, fallback) = if current.is_some() {
        (current, false)
    } else if uid.is_some() {
        (open(&dir.join("settings.json"), false)?, true)
    } else {
        (None, false)
    };
    let original=match file.as_mut(){Some(file)=>bytes(file)?,None=>return Err("Settings have not been initialized; save a preference in Settings before using reviewed privacy persistence".into())};
    let value = document(&original)?;
    Ok(Source {
        target,
        file,
        original,
        value,
        fallback,
        _parents: parents,
    })
}
pub(crate) fn strict_settings(uid: Option<i64>) -> Result<Value> {
    Ok(capture(&crate::core::user_data_path(), uid, false)?.value)
}
fn publish_at(
    mut source: Source,
    dir: &Path,
    replacement: &Value,
    label: &str,
    active: impl FnOnce() -> bool,
    interleave: impl FnOnce(&Path),
) -> Result<Value> {
    let encoded =
        serde_json::to_string_pretty(&replacement).map_err(|_| "Settings could not be encoded")?;
    if encoded.len() as u64 > LIMIT {
        return Err("Resulting settings exceed the 4 MiB persistence limit".into());
    }
    let id = crate::core::new_uuid();
    let stage_path = dir.join(format!(".spale-{label}-stage-{id}.json"));
    let recovery = dir.join(format!(".spale-{label}-recovery-{id}.json"));
    let stage = crate::addons_hooks::automation::create_stage_preserving_acl(
        &stage_path,
        &encoded,
        source.file.as_ref(),
    )?;
    if !active() {
        let _ = crate::automation_skills_local::discard_held(&stage);
        return Err("Settings account or permission changed before publication; original settings were retained".into());
    }
    if bytes(source.file.as_mut().ok_or("Settings source unavailable")?)? != source.original {
        let _ = crate::automation_skills_local::discard_held(&stage);
        return Err("Held settings content changed before publication".into());
    }
    let retained_original = !source.fallback;
    if retained_original {
        crate::automation_skills_local::rename_held(source.file.as_ref().unwrap(),recovery.file_name().unwrap()).map_err(|_|format!("Settings could not be retained for recovery; original bytes remain and staging is at {}",stage_path.display()))?;
    }
    interleave(&source.target);
    if crate::automation_skills_local::rename_held(&stage, source.target.file_name().unwrap())
        .is_err()
    {
        let restored = !retained_original
            || crate::automation_skills_local::rename_held(
                source.file.as_ref().unwrap(),
                source.target.file_name().unwrap(),
            )
            .is_ok();
        return Err(format!(
            "A concurrent settings destination was preserved. New staging remains at {}. {}",
            stage_path.display(),
            if retained_original && !restored {
                format!(
                    "Original settings recovery remains at {}",
                    recovery.display()
                )
            } else {
                "Original settings were preserved at their original location".into()
            }
        ));
    }
    Ok(
        json!({"saved":true,"usedLegacyFallback":source.fallback,"recoveryPath":if retained_original{Some(recovery)}else{None},"preservedUnknownSettings":true}),
    )
}
pub(crate) fn save_selected_fields(
    uid: Option<i64>,
    expected: &Value,
    select: fn(&Value) -> Result<Value>,
    replace: impl FnOnce(&mut Value) -> Result<()>,
    active: impl FnOnce() -> bool,
) -> Result<Value> {
    save_selected_at(&crate::core::user_data_path(), uid, expected, select, replace, active, |_| {})
}
fn save_selected_at(
    dir: &Path,
    uid: Option<i64>,
    expected: &Value,
    select: fn(&Value) -> Result<Value>,
    replace: impl FnOnce(&mut Value) -> Result<()>,
    active: impl FnOnce() -> bool,
    interleave: impl FnOnce(&Path),
) -> Result<Value> {
    let source = capture(dir, uid, true)?;
    if select(&source.value)? != *expected {
        return Err("The named settings selection changed before persistence".into());
    }
    let mut replacement = source.value.clone();
    replace(&mut replacement)?;
    let _ =
        document(&serde_json::to_vec(&replacement).map_err(|_| "Settings could not be encoded")?)?;
    publish_at(source, dir, &replacement, "named-settings", active, interleave)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::fs;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir()
                .join(format!("spale-settings-storage-{}", crate::core::new_uuid()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn path(&self) -> PathBuf {
            self.0.join("settings_7.json")
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            assert_eq!(self.0.parent(), Some(std::env::temp_dir().as_path()));
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn settings() -> Value {
        json!({"providers":{"ai":"local"},"provider":{"unknown":[1,2,"keep"]},"theme":"keep"})
    }
    fn write(f: &Fixture, v: &Value) {
        fs::write(f.path(), serde_json::to_vec(v).unwrap()).unwrap();
    }
    fn theme(value: &Value) -> Result<Value> {
        Ok(value["theme"].clone())
    }
    fn save(f: &Fixture, expected: &Value, active: impl FnOnce() -> bool, interleave: impl FnOnce(&Path)) -> Result<Value> {
        save_selected_at(&f.0, Some(7), expected, theme, |v| { v["theme"] = json!("new"); Ok(()) }, active, interleave)
    }
    #[test]
    fn malformed_current_settings_are_refused_without_a_fallback() {
        let f = Fixture::new();
        fs::write(f.0.join("settings.json"), b"{\"theme\":\"keep\"}").unwrap();
        for bad in [b"{broken".as_slice(), b"[]", b"{\"theme\":1,\"theme\":2}"] {
            fs::write(f.path(), bad).unwrap();
            assert!(capture(&f.0, Some(7), false).is_err());
            assert!(save(&f, &json!("keep"), || panic!("must not approach publication"), |_| {}).is_err());
            assert_eq!(fs::read(f.path()).unwrap(), bad);
        }
    }
    #[test]
    fn a_save_keeps_every_other_field_and_the_exact_original() {
        let f = Fixture::new();
        write(&f, &settings());
        let raw = fs::read(f.path()).unwrap();
        let outcome = save(&f, &json!("keep"), || true, |_| {}).unwrap();
        assert_eq!(outcome["usedLegacyFallback"], false);
        assert_eq!(fs::read(outcome["recoveryPath"].as_str().unwrap()).unwrap(), raw);
        let mut expected = settings();
        expected["theme"] = json!("new");
        assert_eq!(capture(&f.0, Some(7), false).unwrap().value, expected);
    }
    #[test]
    fn stale_selection_and_revoked_permission_do_not_write() {
        let f = Fixture::new();
        write(&f, &settings());
        let raw = fs::read(f.path()).unwrap();
        assert!(save(&f, &json!("other"), || panic!("stale"), |_| {}).is_err());
        assert!(save(&f, &json!("keep"), || false, |_| panic!("revoked")).is_err());
        assert_eq!(fs::read(f.path()).unwrap(), raw);
        let _busy = open(&f.path(), false).unwrap().unwrap();
        assert!(capture(&f.0, Some(7), true).is_err());
    }
    #[test]
    fn a_concurrent_destination_preserves_both_versions() {
        let f = Fixture::new();
        write(&f, &settings());
        let error = save(&f, &json!("keep"), || true, |target| fs::write(target, b"concurrent-user-work").unwrap()).unwrap_err();
        assert!(error.contains("recovery remains"));
        assert_eq!(fs::read(f.path()).unwrap(), b"concurrent-user-work");
    }
    #[test]
    fn missing_linked_and_oversized_files_are_refused() {
        let f = Fixture::new();
        assert!(capture(&f.0, Some(7), false).is_err());
        write(&f, &settings());
        fs::hard_link(f.path(), f.0.join("alias.json")).unwrap();
        assert!(capture(&f.0, Some(7), false).is_err());
        fs::remove_file(f.0.join("alias.json")).unwrap();
        let file = OpenOptions::new().write(true).open(f.path()).unwrap();
        file.set_len(LIMIT + 1).unwrap();
        assert!(capture(&f.0, Some(7), false).is_err());
    }
}
