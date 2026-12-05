use serde_json::Value;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, UNIX_EPOCH};
const RECORD_BYTES: usize = 128 * 1024;
static STARTED: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);
#[derive(Debug)]
struct Legacy {
    archive: String,
    session: String,
    name: String,
    created_at: i64,
}
#[derive(Default, Debug)]
struct Counts {
    visited: usize,
    imported: usize,
    skipped: usize,
    failed: usize,
}

pub fn is_running() -> bool {
    RUNNING.load(Ordering::Acquire)
}
pub fn start() {
    if STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    RUNNING.store(true, Ordering::Release);
    if std::thread::Builder::new()
        .name("history-catalogue-migration".into())
        .spawn(|| {
            struct Done;
            impl Drop for Done {
                fn drop(&mut self) {
                    RUNNING.store(false, Ordering::Release);
                }
            }
            let _done = Done;
            #[cfg(windows)]
            {
                use windows::Win32::System::Threading::{
                    GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN,
                };
                unsafe {
                    let _ = SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN);
                }
            }
            let root = crate::core::user_data_path().join("terminal-history");
            let mut checkpoint = || {
                while !crate::resource::background_allowed() {
                    std::thread::sleep(Duration::from_secs(5));
                }
                std::thread::sleep(Duration::from_millis(20));
            };
            let _ = scan(&root, &mut checkpoint, &mut |entry: &Legacy| {
                crate::session_history::import_legacy(
                    &entry.archive,
                    &entry.session,
                    &entry.name,
                    entry.created_at,
                )
            });
        })
        .is_err()
    {
        RUNNING.store(false, Ordering::Release);
        STARTED.store(false, Ordering::Release);
    }
}
fn reparse(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_type().is_symlink() || meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}
fn open_record(root: &Path, path: &Path) -> Result<File, String> {
    let meta = std::fs::symlink_metadata(path).map_err(|_| "Archive metadata is unavailable")?;
    if reparse(&meta) || !meta.is_file() {
        return Err("Only regular archives are indexed".into());
    }
    let expected = dunce::canonicalize(path).map_err(|_| "Archive path is unavailable")?;
    if expected.parent() != Some(root) {
        return Err("Archive is outside the history directory".into());
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1 | 2);
    }
    let file = options
        .open(&expected)
        .map_err(|_| "Archive could not be opened")?;
    #[cfg(windows)]
    {
        use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{GetFinalPathNameByHandleW, FILE_NAME_NORMALIZED},
        };
        let mut buf = vec![0u16; 32768];
        let size = unsafe {
            GetFinalPathNameByHandleW(HANDLE(file.as_raw_handle()), &mut buf, FILE_NAME_NORMALIZED)
        } as usize;
        if size == 0 || size >= buf.len() {
            return Err("Archive identity unavailable".into());
        }
        let actual =
            dunce::canonicalize(PathBuf::from(std::ffi::OsString::from_wide(&buf[..size])))
                .map_err(|_| "Archive identity unavailable")?;
        if actual != expected {
            return Err("Archive changed while opening".into());
        }
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::fd::AsRawFd;
        let actual = dunce::canonicalize(format!("/proc/self/fd/{}", file.as_raw_fd()))
            .map_err(|_| "Archive identity unavailable")?;
        if actual != expected {
            return Err("Archive changed while opening".into());
        }
    }
    Ok(file)
}
fn legacy(root: &Path, path: &Path) -> Result<Option<Legacy>, String> {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return Ok(None);
    };
    let Some(archive) = name
        .strip_suffix(".jsonl")
        .filter(|id| crate::session_history::valid_id(id))
    else {
        return Ok(None);
    };
    let file = open_record(root, path)?;
    let metadata = file
        .metadata()
        .map_err(|_| "Archive metadata unavailable")?;
    let created_at = metadata
        .created()
        .or_else(|_| metadata.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|t| t.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0);
    let mut line = Vec::new();
    BufReader::with_capacity(8192, file)
        .take((RECORD_BYTES + 1) as u64)
        .read_until(b'\n', &mut line)
        .map_err(|_| "Archive header could not be read")?;
    if line.len() > RECORD_BYTES || !line.ends_with(b"\n") {
        return Ok(None);
    }
    let Ok(row) = serde_json::from_slice::<Value>(&line) else {
        return Ok(None);
    };
    if row["kind"] != "start" || row["version"] != 1 || row["seq"] != 1 {
        return Ok(None);
    }
    let Some(session) = row["sessionId"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control))
    else {
        return Ok(None);
    };
    let name = row["name"]
        .as_str()
        .unwrap_or("Terminal session")
        .chars()
        .filter(|c| !c.is_control())
        .take(512)
        .collect();
    Ok(Some(Legacy {
        archive: archive.to_string(),
        session: session.to_string(),
        name,
        created_at,
    }))
}
fn scan(
    root: &Path,
    checkpoint: &mut impl FnMut(),
    import: &mut impl FnMut(&Legacy) -> Result<(), String>,
) -> Result<Counts, String> {
    if !root.exists() {
        return Ok(Counts::default());
    }
    let metadata = std::fs::symlink_metadata(root).map_err(|_| "History directory unavailable")?;
    if reparse(&metadata) || !metadata.is_dir() {
        return Err("History directory is linked or invalid".into());
    }
    let root = dunce::canonicalize(root).map_err(|_| "History directory unavailable")?;
    let entries = std::fs::read_dir(&root).map_err(|_| "History directory unavailable")?;
    let mut counts = Counts::default();
    for item in entries {
        if counts.visited % 8 == 0 {
            checkpoint();
        }
        counts.visited += 1;
        let Ok(entry) = item else {
            counts.failed += 1;
            continue;
        };
        match legacy(&root, &entry.path()) {
            Ok(Some(row)) => match import(&row) {
                Ok(()) => counts.imported += 1,
                Err(_) => counts.failed += 1,
            },
            Ok(None) => counts.skipped += 1,
            Err(_) => counts.failed += 1,
        }
    }
    Ok(counts)
}
#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!(
                "spale-history-migration-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn root(&self) -> PathBuf {
            dunce::canonicalize(&self.0).unwrap()
        }
        fn row(&self, id: &str, body: &str) -> PathBuf {
            let p = self.0.join(format!("{id}.jsonl"));
            std::fs::write(&p, body).unwrap();
            p
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            if let (Ok(path), Ok(temp)) =
                (self.0.canonicalize(), std::env::temp_dir().canonicalize())
            {
                if path.starts_with(temp)
                    && path
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("spale-history-migration-")
                {
                    let _ = std::fs::remove_dir_all(path);
                }
            }
        }
    }
    fn header() -> String {
        format!(
            "{}\n",
            serde_json::json!({"kind":"start","version":1,"seq":1,"sessionId":"t7","name":"My older chat"})
        )
    }
    #[test]
    fn only_first_bounded_start_record_is_read() {
        let f = Fixture::new();
        let p = f.row(
            "abc-123",
            &(header() + &"not JSON old output\n".repeat(50000)),
        );
        let record = legacy(&f.root(), &p).unwrap().unwrap();
        assert_eq!(record.archive, "abc-123");
        assert_eq!(record.session, "t7");
        assert_eq!(record.name, "My older chat");
        assert!(record.created_at > 0);
    }
    #[test]
    fn partial_oversized_and_wrong_kind_headers_remain_untouched() {
        let f = Fixture::new();
        let partial = f.row("partial", "{\"kind\":\"start\"");
        assert!(legacy(&f.root(), &partial).unwrap().is_none());
        let large = f.row("large", &("x".repeat(RECORD_BYTES + 1) + "\n"));
        assert!(legacy(&f.root(), &large).unwrap().is_none());
        let wrong = f.row("wrong", "{\"kind\":\"output\",\"seq\":1,\"version\":1}\n");
        assert!(legacy(&f.root(), &wrong).unwrap().is_none());
        assert_eq!(
            std::fs::read_to_string(&partial).unwrap(),
            "{\"kind\":\"start\""
        );
        assert!(large.exists() && wrong.exists());
    }
    #[test]
    fn streaming_scan_yields_and_failed_inserts_are_retryable() {
        let f = Fixture::new();
        for n in 0..17 {
            f.row(&format!("archive-{n}"), &header());
        }
        let mut checkpoints = 0;
        let mut inserted = 0;
        let counts = scan(&f.0, &mut || checkpoints += 1, &mut |_| {
            inserted += 1;
            if inserted == 1 {
                Err("fixture disk failure".into())
            } else {
                Ok(())
            }
        })
        .unwrap();
        assert_eq!(counts.visited, 17);
        assert_eq!(counts.failed, 1);
        assert_eq!(counts.imported, 16);
        assert_eq!(checkpoints, 3);
        let again = scan(&f.0, &mut || {}, &mut |_| Ok(())).unwrap();
        assert_eq!(again.imported, 17);
    }
    #[test]
    fn links_and_outside_files_are_not_imported() {
        let f = Fixture::new();
        let outside = Fixture::new();
        let p = outside.row("outside", &header());
        assert!(legacy(&f.root(), &p).is_err());
        let linked = f.0.join("linked.jsonl");
        #[cfg(windows)]
        let result = std::os::windows::fs::symlink_file(&p, &linked);
        #[cfg(unix)]
        let result = std::os::unix::fs::symlink(&p, &linked);
        if result.is_ok() {
            assert!(legacy(&f.root(), &linked).is_err());
        } else {
            eprintln!("SKIPPED fixture symlink creation: OS denied symlink privilege; canonical confinement still verified");
        }
    }
    #[test]
    fn a_native_provider_or_working_directory_is_never_guessed_from_a_name() {
        let f = Fixture::new();
        let p = f.row(
            "safe-name",
            &header().replace("My older chat", "Claude Codex Gemini D:/project"),
        );
        let row = legacy(&f.root(), &p).unwrap().unwrap();
        assert_eq!(row.name, "Claude Codex Gemini D:/project");
        assert_eq!(row.session, "t7");
        assert_eq!(row.archive, "safe-name");
    }
}
