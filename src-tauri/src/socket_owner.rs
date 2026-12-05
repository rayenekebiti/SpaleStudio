use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Row { pub state: u32, pub local: SocketAddrV4, pub remote: SocketAddrV4, pub owner: u32 }

pub const MIB_TCP_STATE_ESTAB: u32 = 5;

fn address(raw: u32) -> Ipv4Addr { Ipv4Addr::from(raw.to_le_bytes()) }
fn port(raw: u32) -> u16 { u16::from_be((raw & 0xffff) as u16) }

pub fn client_owner(rows: &[Row], peer: SocketAddrV4, listener: SocketAddrV4) -> Result<u32, &'static str> {
    let mut m = rows.iter().filter(|r| r.state == MIB_TCP_STATE_ESTAB && r.local == peer && r.remote == listener);
    match (m.next(), m.next()) {
        (Some(row), None) => Ok(row.owner),
        (None, _) => Err("the caller's connection has no established row"),
        (Some(_), Some(_)) => Err("the caller's connection matches more than one row"),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileIdentity { pub volume: u32, pub index: u64, pub size: u64, pub written: u64 }

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessImage { pub pid: u32, pub created: u64, pub path: String, pub file: FileIdentity, pub sha256: String }

#[cfg(windows)]
mod os {
    use super::*;
    #[link(name = "iphlpapi")]
    extern "system" {
        fn GetExtendedTcpTable(table: *mut u32, size: *mut u32, order: i32, af: u32, class: u32, reserved: u32) -> u32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn CloseHandle(handle: isize) -> i32;
        fn QueryFullProcessImageNameW(process: isize, flags: u32, name: *mut u16, size: *mut u32) -> i32;
        fn GetFileInformationByHandle(file: isize, info: *mut ByHandle) -> i32;
    }
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub(super) struct FileTime { pub low: u32, pub high: u32 }
    #[repr(C)]
    #[derive(Default)]
    pub(super) struct ByHandle { pub attributes: u32, pub created: FileTime, pub accessed: FileTime, pub written: FileTime, pub volume: u32, pub size_high: u32, pub size_low: u32, pub links: u32, pub index_high: u32, pub index_low: u32 }
    const _: () = assert!(std::mem::size_of::<ByHandle>() == 52);
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    pub fn tcp_rows() -> Result<Vec<Row>, &'static str> {
        let mut size = 0u32;
        for _ in 0..4 {
            let mut words = vec![0u32; (size as usize / 4) + 1];
            let code = unsafe { GetExtendedTcpTable(words.as_mut_ptr(), &mut size, 0, 2, 4, 0) };
            if code == 122 { continue; }
            if code != 0 { return Err("the OS connection table could not be read"); }
            let count = words[0] as usize;
            return Ok((0..count).map(|i| {
                let r = &words[1 + i * 6..1 + i * 6 + 6];
                Row { state: r[0], local: SocketAddrV4::new(address(r[1]), port(r[2])), remote: SocketAddrV4::new(address(r[3]), port(r[4])), owner: r[5] }
            }).collect());
        }
        Err("the OS connection table kept growing")
    }

    pub fn image_path(pid: u32) -> Result<String, &'static str> {
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle == 0 { return Err("the caller's process cannot be opened"); }
        let mut buffer = vec![0u16; 32_768];
        let mut size = buffer.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut size) };
        unsafe { CloseHandle(handle) };
        if ok == 0 { return Err("the caller's executable cannot be named"); }
        Ok(String::from_utf16_lossy(&buffer[..size as usize]))
    }

    pub fn file_identity(file: &std::fs::File) -> Result<FileIdentity, &'static str> {
        use std::os::windows::io::AsRawHandle;
        let mut info = ByHandle::default();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle() as isize, &mut info) } == 0 { return Err("the caller's executable has no file identity"); }
        Ok(FileIdentity { volume: info.volume, index: ((info.index_high as u64) << 32) | info.index_low as u64, size: ((info.size_high as u64) << 32) | info.size_low as u64, written: ((info.written.high as u64) << 32) | info.written.low as u64 })
    }
}

pub fn caller(peer: SocketAddrV4, listener: SocketAddrV4) -> Result<(u32, u64), &'static str> {
    #[cfg(windows)]
    {
        let owner = client_owner(&os::tcp_rows()?, peer, listener)?;
        let created = crate::terminal_runtime::process_generation(owner).ok_or("the caller's process has no readable creation time")?;
        Ok((owner, created))
    }
    #[cfg(not(windows))]
    { let _ = (peer, listener); Err("caller identification is Windows-only") }
}

struct Cached { file: FileIdentity, path: String, sha256: String }
fn cache() -> &'static Mutex<HashMap<(u32, u64), Cached>> {
    static C: std::sync::OnceLock<Mutex<HashMap<(u32, u64), Cached>>> = std::sync::OnceLock::new();
    C.get_or_init(Default::default)
}
const MAX_CACHED: usize = 64;
static HASHED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
pub fn hashed_count() -> u64 { HASHED.load(std::sync::atomic::Ordering::SeqCst) }

pub fn process_image(pid: u32, created: u64) -> Result<ProcessImage, &'static str> {
    #[cfg(windows)]
    {
        if crate::terminal_runtime::process_generation(pid) != Some(created) { return Err("the caller's process is gone or was replaced"); }
        let path = os::image_path(pid)?;
        let (file, sha256) = hash_file((pid, created), &path)?;
        Ok(ProcessImage { pid, created, path, file, sha256 })
    }
    #[cfg(not(windows))]
    { let _ = (pid, created); Err("process images are Windows-only") }
}

pub(crate) fn hash_file(key: (u32, u64), path: &str) -> Result<(FileIdentity, String), &'static str> {
    #[cfg(windows)]
    {
        use sha2::{Digest, Sha256};
        use std::io::Read;
        let mut file = std::fs::File::open(path).map_err(|_| "the caller's executable cannot be opened")?;
        let before = os::file_identity(&file)?;
        if let Some(hit) = cache().lock().unwrap_or_else(|e| e.into_inner()).get(&key).filter(|c| c.file == before && c.path == path) {
            return Ok((before, hit.sha256.clone()));
        }
        let mut hasher = Sha256::new();
        let mut buffer = vec![0u8; 1 << 20];
        loop {
            let n = file.read(&mut buffer).map_err(|_| "the caller's executable cannot be read")?;
            if n == 0 { break; }
            hasher.update(&buffer[..n]);
        }
        #[cfg(test)]
        tests::pause_after_hash(path);
        let after = os::file_identity(&file)?;
        let at_path = std::fs::File::open(path).map_err(|_| "the caller's executable is gone").and_then(|f| os::file_identity(&f))?;
        if after != before || at_path != before { return Err("the caller's executable changed while it was read"); }
        let sha256: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        HASHED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
        if c.len() >= MAX_CACHED && !c.contains_key(&key) { if let Some(k) = c.keys().next().copied() { c.remove(&k); } }
        c.insert(key, Cached { file: before.clone(), path: path.to_string(), sha256: sha256.clone() });
        Ok((before, sha256))
    }
    #[cfg(not(windows))]
    { let _ = (key, path); Err("file identity is Windows-only") }
}

pub(crate) fn file_sha256(path: &str) -> Result<String, &'static str> {
    hash_file((0, 0), path).map(|(_, sha256)| sha256)
}

pub trait EngineCheck: Send + Sync {
    fn accepts(&self, image: &ProcessImage) -> Result<(), String>;
}

pub const PINNED_CLAUDE_CODE: &[(&str, &str)] = &[
    ("2.1.316", "e896a9d8da519353a49bf69ca4a695ba7e09067752687c675b3969041e632d52"),
];

pub struct PinnedClaudeEngine;
impl EngineCheck for PinnedClaudeEngine {
    fn accepts(&self, image: &ProcessImage) -> Result<(), String> {
        PINNED_CLAUDE_CODE.iter().find(|(_, sha)| *sha == image.sha256).map(|_| ())
            .ok_or_else(|| format!("{} is not a pinned Claude Code build", image.path))
    }
}

#[cfg(test)]
pub struct SyntheticEngine(pub String);
#[cfg(test)]
impl EngineCheck for SyntheticEngine {
    fn accepts(&self, image: &ProcessImage) -> Result<(), String> {
        if image.sha256 == self.0 { Ok(()) } else { Err(format!("{} is not the injected synthetic engine", image.path)) }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::RefCell;

    thread_local! { static AFTER_HASH: RefCell<Option<Box<dyn Fn(&str)>>> = const { RefCell::new(None) }; }
    pub(crate) fn pause_after_hash(path: &str) { AFTER_HASH.with(|h| if let Some(f) = h.borrow().as_ref() { f(path) }); }

    struct Owned(std::path::PathBuf);
    const PREFIX: &str = "spale-socket-owner-";
    impl Owned {
        fn new() -> Owned {
            let base = std::env::temp_dir().canonicalize().unwrap();
            let dir = base.join(format!("{PREFIX}{}", crate::core::new_uuid()));
            std::fs::create_dir_all(&dir).unwrap();
            Owned(dir)
        }
        fn file(&self, name: &str, bytes: &[u8]) -> std::path::PathBuf { let p = self.0.join(name); std::fs::write(&p, bytes).unwrap(); p }
    }
    impl Drop for Owned {
        fn drop(&mut self) {
            let (Ok(base), Ok(path)) = (std::env::temp_dir().canonicalize(), self.0.canonicalize()) else { return };
            if path.parent() == Some(base.as_path()) && path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(PREFIX)) { let _ = std::fs::remove_dir_all(&path); }
        }
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetVolumeInformationByHandleW(file: isize, name: *mut u16, name_len: u32, serial: *mut u32, max_component: *mut u32, flags: *mut u32, fs_name: *mut u16, fs_name_len: u32) -> i32;
    }

    #[test]
    fn the_file_identity_is_the_real_size_last_write_volume_and_index() {
        use std::os::windows::fs::MetadataExt;
        use std::os::windows::io::AsRawHandle;
        assert_eq!(std::mem::size_of::<os::ByHandle>(), 52, "BY_HANDLE_FILE_INFORMATION");
        let owned = Owned::new();
        let a = owned.file("a.bin", &vec![7u8; 749_568]);
        let file = std::fs::File::open(&a).unwrap();
        let id = os::file_identity(&file).unwrap();
        let meta = std::fs::metadata(&a).unwrap();
        assert_eq!(id.size, 749_568);
        assert_eq!(id.size, meta.len());
        assert_eq!(id.written, meta.last_write_time(), "last write, as std reads it");
        let mut serial = 0u32;
        let ok = unsafe { GetVolumeInformationByHandleW(file.as_raw_handle() as isize, std::ptr::null_mut(), 0, &mut serial, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), 0) };
        assert_ne!(ok, 0);
        assert_eq!(id.volume, serial, "the volume serial, as GetVolumeInformationByHandleW reads it");
        assert_ne!(id.volume, 0);
        let link = owned.0.join("a-link.bin");
        std::fs::hard_link(&a, &link).unwrap();
        assert_eq!(os::file_identity(&std::fs::File::open(&link).unwrap()).unwrap().index, id.index);
        let b = owned.file("b.bin", &vec![7u8; 749_568]);
        assert_ne!(os::file_identity(&std::fs::File::open(&b).unwrap()).unwrap().index, id.index);
    }

    #[test]
    fn the_cache_hashes_again_for_new_content_or_another_file_never_for_the_same_one() {
        let owned = Owned::new();
        let path = owned.file("engine.bin", &vec![1u8; 4096]);
        let p = path.to_string_lossy().to_string();
        let key = (u32::MAX - 7, 99);
        let count = hashed_count();
        let (_, first) = hash_file(key, &p).unwrap();
        assert_eq!(hashed_count(), count + 1);
        let (_, again) = hash_file(key, &p).unwrap();
        assert_eq!((hashed_count(), &again), (count + 1, &first), "the same file: the cache's answer");
        std::fs::write(&path, vec![2u8; 4096]).unwrap();
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(60)).unwrap();
        let (_, changed) = hash_file(key, &p).unwrap();
        assert_eq!(hashed_count(), count + 2);
        assert_ne!(changed, first);
        let other = owned.file("other.bin", &vec![2u8; 4096]);
        std::fs::rename(&other, &path).unwrap();
        let (_, replaced) = hash_file(key, &p).unwrap();
        assert_eq!(hashed_count(), count + 3);
        assert_eq!(replaced, changed, "same bytes, but it was read again");
    }

    #[test]
    fn a_file_that_changes_while_it_is_hashed_is_refused_and_not_cached() {
        let owned = Owned::new();
        let path = owned.file("moving.bin", &vec![3u8; 8192]);
        let p = path.to_string_lossy().to_string();
        let key = (u32::MAX - 8, 1);
        AFTER_HASH.with(|h| *h.borrow_mut() = Some(Box::new(|path: &str| {
            std::fs::OpenOptions::new().append(true).open(path).unwrap().write_all_at_end();
        })));
        let answer = hash_file(key, &p);
        AFTER_HASH.with(|h| *h.borrow_mut() = None);
        assert_eq!(answer, Err("the caller's executable changed while it was read"));
        let count = hashed_count();
        assert!(hash_file(key, &p).is_ok());
        assert_eq!(hashed_count(), count + 1, "the refused read was not cached");
    }

    trait WriteAtEnd { fn write_all_at_end(self); }
    impl WriteAtEnd for std::fs::File { fn write_all_at_end(mut self) { use std::io::Write; self.write_all(b"changed").unwrap(); } }

    #[test]
    fn the_client_row_is_the_reversed_tuple_and_fails_closed() {
        let peer = SocketAddrV4::new(Ipv4Addr::LOCALHOST, 50_100);
        let listener = SocketAddrV4::new(Ipv4Addr::LOCALHOST, 50_200);
        let row = |state, local, remote, owner| Row { state, local, remote, owner };
        assert_eq!(client_owner(&[row(MIB_TCP_STATE_ESTAB, peer, listener, 7), row(MIB_TCP_STATE_ESTAB, listener, peer, 9)], peer, listener), Ok(7));
        assert!(client_owner(&[row(MIB_TCP_STATE_ESTAB, listener, peer, 9)], peer, listener).is_err(), "the server's row is not the client's");
        assert!(client_owner(&[], peer, listener).is_err());
        assert!(client_owner(&[row(2, peer, listener, 7)], peer, listener).is_err());
        assert!(client_owner(&[row(MIB_TCP_STATE_ESTAB, peer, listener, 7), row(MIB_TCP_STATE_ESTAB, peer, listener, 8)], peer, listener).is_err());
        assert_eq!(port(0x0000_3412), 0x1234);
    }

    #[test]
    fn this_process_image_is_hashed_once_then_cached_for_the_same_file() {
        let me = std::process::id();
        let created = crate::terminal_runtime::process_generation(me).unwrap();
        let first = process_image(me, created).unwrap();
        let before = hashed_count();
        let again = process_image(me, created).unwrap();
        assert_eq!(hashed_count(), before, "the second look is the cache's");
        assert_eq!(first, again);
        assert_eq!(first.sha256.len(), 64);
        assert!(process_image(me, created + 1).is_err(), "another creation time is another process");
        assert!(PinnedClaudeEngine.accepts(&first).is_err(), "a test binary is no pinned Claude Code");
        assert!(SyntheticEngine(first.sha256.clone()).accepts(&first).is_ok());
    }
}
