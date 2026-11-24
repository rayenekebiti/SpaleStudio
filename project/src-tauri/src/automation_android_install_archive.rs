use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, String>;
const MAX_ARCHIVE: u64 = 16 * 1024 * 1024 * 1024;
const MAX_EXPANDED: u64 = 32 * 1024 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;
const MAX_CENTRAL: u64 = 64 * 1024 * 1024;
const MAX_NAMES: usize = 8 * 1024 * 1024;
const PHASE_SECONDS: u64 = 15 * 60;

pub(super) struct StagedArchive {
    pub(super) manifest: Value,
    _files: Vec<File>,
    _directories: Vec<File>,
}
impl StagedArchive {
    pub(super) fn release(self) -> Value {
        self.manifest
    }
}
struct Recipe<'a> {
    url: &'a str,
    size: u64,
    algorithm: &'a str,
    checksum: &'a str,
}
fn recipe(value: &Value) -> Result<Recipe<'_>> {
    if value.as_object().is_none_or(|v| {
        v.len() != 3
            || v.keys()
                .any(|k| !["url", "size", "checksum"].contains(&k.as_str()))
    }) || value["checksum"].as_object().is_none_or(|v| {
        v.len() != 2
            || v.keys()
                .any(|k| !["algorithm", "value"].contains(&k.as_str()))
    }) {
        return Err(
            "Archive recipe accepts only the reviewed URL, size and upstream checksum".into(),
        );
    }
    let url = value["url"]
        .as_str()
        .ok_or("Missing reviewed archive URL")?;
    let path = url
        .strip_prefix("https://dl.google.com/android/repository/")
        .ok_or("SDK archives require the fixed HTTPS dl.google.com/android/repository origin")?;
    if url.len() > 2048
        || path.is_empty()
        || !path.ends_with(".zip")
        || path.split('/').any(|p| {
            p.is_empty()
                || matches!(p, "." | "..")
                || p.len() > 255
                || !p
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return Err("SDK archive URL must be an exact Google repository ZIP path without credentials, ports, query, fragment, encoding or traversal".into());
    }
    let size = value["size"]
        .as_u64()
        .filter(|v| (22..=MAX_ARCHIVE).contains(v))
        .ok_or("SDK archive size must be 22 bytes through 16 GiB")?;
    let algorithm = value["checksum"]["algorithm"].as_str().unwrap_or_default();
    let checksum = value["checksum"]["value"].as_str().unwrap_or_default();
    let length = match algorithm {
        "sha1" => 40,
        "sha256" => 64,
        _ => {
            return Err(
                "SDK archive requires an explicit upstream SHA-1 or SHA-256 checksum".into(),
            )
        }
    };
    if checksum.len() != length || !checksum.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("The upstream archive checksum is incomplete or invalid".into());
    }
    Ok(Recipe {
        url,
        size,
        algorithm,
        checksum,
    })
}
fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}
fn budget(start: Instant) -> Result<()> {
    if start.elapsed() > Duration::from_secs(PHASE_SECONDS) {
        Err("SDK archive phase exceeded its 15-minute limit".into())
    } else {
        Ok(())
    }
}
fn client_config() -> ureq::config::Config {
    ureq::Agent::config_builder()
        .https_only(true)
        .proxy(None)
        .max_redirects(0)
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .root_certs(ureq::tls::RootCerts::WebPki)
                .client_cert(None)
                .disable_verification(false)
                .build(),
        )
        .timeout_global(Some(Duration::from_secs(PHASE_SECONDS)))
        .timeout_resolve(Some(Duration::from_secs(10)))
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_recv_body(Some(Duration::from_secs(PHASE_SECONDS)))
        .build()
}
pub(super) fn stage(archive: &Value, destination: &Path) -> Result<StagedArchive> {
    let recipe = recipe(archive)?;
    let agent: ureq::Agent = client_config().into();
    let mut response = agent.get(recipe.url).header("Accept-Encoding", "identity").call()
        .map_err(|_| format!("Google SDK archive download failed; no alternate origin, proxy or credentials were used. Staging: {}", destination.display()))?;
    if response.status().as_u16() != 200 {
        return Err("Google SDK archive returned a non-200 response; redirects and fallback origins are refused".into());
    }
    if response
        .headers()
        .get("content-encoding")
        .is_some_and(|v| v.to_str().ok() != Some("identity"))
    {
        return Err(
            "Encoded HTTP archive bodies are refused; exact upstream bytes are required".into(),
        );
    }
    if let Some(length) = response.headers().get("content-length") {
        if length.to_str().ok().and_then(|s| s.parse::<u64>().ok()) != Some(recipe.size) {
            return Err(
                "Google SDK archive Content-Length differs from the reviewed exact size".into(),
            );
        }
    }
    stage_with_reader(archive, destination, response.body_mut().as_reader())
}
fn file_identity(file: &File, directory: bool) -> Result<Value> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| "Cannot identify the held SDK staging file")?;
    let metadata = file
        .metadata()
        .map_err(|_| "Cannot inspect SDK staging file")?;
    if info.dwFileAttributes & 0x400 != 0
        || metadata.is_dir() != directory
        || (!directory && (!metadata.is_file() || info.nNumberOfLinks != 1))
    {
        return Err(
            "SDK staging requires ordinary files/directories without links or reparse points"
                .into(),
        );
    }
    Ok(json!([
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow
    ]))
}
fn create_file(path: &Path) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .share_mode(0)
        .custom_flags(0x00200000)
        .open(path)
        .map_err(|_| "SDK staging child already exists or cannot be created".into())
}
fn retain_readonly(
    mut original: File,
    path: &Path,
    size: u64,
    expected: &str,
    start: Instant,
) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    let identity = file_identity(&original, false)?;
    original
        .flush()
        .and_then(|_| original.sync_all())
        .map_err(|_| "Cannot flush SDK staging file")?;
    drop(original);
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(path)
        .map_err(|_| "SDK staging file changed or became busy before it could be retained")?;
    if file_identity(&file, false)? != identity {
        return Err("SDK staging file identity changed before retention".into());
    }
    let (bytes, digest) = digest_file(&mut file, size, start)?;
    if bytes != size || digest != expected {
        return Err("SDK staging bytes changed before retention".into());
    }
    Ok(file)
}
fn digest_file(file: &mut File, cap: u64, start: Instant) -> Result<(u64, String)> {
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot seek SDK staging file")?;
    let mut count = 0u64;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        budget(start)?;
        let n = file
            .read(&mut buffer)
            .map_err(|_| "Cannot verify held SDK staging bytes")?;
        if n == 0 {
            break;
        }
        count = count
            .checked_add(n as u64)
            .ok_or("SDK staging size overflow")?;
        if count > cap {
            return Err("SDK staging bytes exceed the declared bound".into());
        }
        digest.update(&buffer[..n]);
    }
    Ok((count, hex(digest.finalize())))
}
fn new_directory(path: &Path, guards: &mut Vec<File>) -> Result<()> {
    fs::create_dir(path).map_err(|_| "SDK staging directory exists or cannot be reserved")?;
    let mut pins = crate::automation_browser::lock_directory(path)?;
    let pin = pins.pop().ok_or("Missing SDK staging directory guard")?;
    file_identity(&pin, true)?;
    guards.push(pin);
    Ok(())
}
fn component(value: &str) -> Result<()> {
    let stem = value
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    if value.is_empty()
        || value.len() > 255
        || matches!(value, "." | "..")
        || value.ends_with([' ', '.'])
        || !value
            .bytes()
            .all(|b| (32..127).contains(&b) && !b"\\/:*?\"<>|~".contains(&b))
        || ["CON", "PRN", "AUX", "NUL", "CLOCK$", "CONIN$", "CONOUT$"].contains(&stem.as_str())
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
    {
        return Err(
            "SDK ZIP contains a Windows-ambiguous, reserved, encoded or unsafe path component"
                .into(),
        );
    }
    Ok(())
}
fn member(raw: &[u8]) -> Result<(String, bool)> {
    let raw =
        std::str::from_utf8(raw).map_err(|_| "SDK ZIP member names must be unambiguous ASCII")?;
    let directory = raw.ends_with('/');
    let name = raw.strip_suffix('/').unwrap_or(raw);
    if raw.len() > 2048 || name.is_empty() || name.split('/').count() > 32 {
        return Err("SDK ZIP path exceeds its length/depth bound".into());
    }
    for part in name.split('/') {
        component(part)?;
    }
    Ok((name.to_owned(), directory))
}
fn u16le(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(bytes[at..at + 2].try_into().unwrap())
}
fn u32le(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}
fn u64le(bytes: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(bytes[at..at + 8].try_into().unwrap())
}
fn read_at(file: &mut File, at: u64, size: usize) -> Result<Vec<u8>> {
    let mut bytes = vec![0u8; size];
    file.seek(SeekFrom::Start(at))
        .and_then(|_| file.read_exact(&mut bytes))
        .map_err(|_| "SDK ZIP structure is truncated or unreadable")?;
    Ok(bytes)
}
struct Directory {
    names: Vec<Vec<u8>>,
    nodes: BTreeMap<String, bool>,
    central_start: u64,
}
fn insert_node(
    nodes: &mut BTreeMap<String, (String, bool)>,
    path: &str,
    directory: bool,
) -> Result<()> {
    let key = path.to_ascii_lowercase();
    if let Some((spelling, previous_directory)) = nodes.get(&key) {
        if spelling != path || !directory || !previous_directory {
            return Err(
                "SDK ZIP contains duplicate/case-colliding files or a file/directory alias".into(),
            );
        }
    } else {
        if nodes.len() >= MAX_ENTRIES {
            return Err("SDK ZIP exceeds 20,000 explicit/implicit namespace entries".into());
        }
        nodes.insert(key, (path.into(), directory));
    }
    Ok(())
}
fn central_directory(file: &mut File, size: u64, start: Instant) -> Result<Directory> {
    let tail_size = size.min(65557) as usize;
    let tail = read_at(file, size - tail_size as u64, tail_size)?;
    let eocd = (0..tail.len().saturating_sub(21))
        .rev()
        .find(|i| {
            tail[*i..].starts_with(b"PK\x05\x06")
                && *i + 22 + u16le(&tail, *i + 20) as usize == tail.len()
        })
        .ok_or("SDK ZIP has no canonical single-volume end record")?;
    let record = &tail[eocd..];
    if u16le(record, 4) != 0 || u16le(record, 6) != 0 || u16le(record, 8) != u16le(record, 10) {
        return Err("Multi-volume SDK ZIP archives are refused".into());
    }
    let eocd_at = size - tail_size as u64 + eocd as u64;
    let mut count = u16le(record, 10) as u64;
    let mut length = u32le(record, 12) as u64;
    let mut offset = u32le(record, 16) as u64;
    let mut end = eocd_at;
    if count == 0xffff || length == 0xffffffff || offset == 0xffffffff {
        let locator_at = eocd_at.checked_sub(20).ok_or("Invalid ZIP64 locator")?;
        let locator = read_at(file, locator_at, 20)?;
        if !locator.starts_with(b"PK\x06\x07")
            || u32le(&locator, 4) != 0
            || u32le(&locator, 16) != 1
        {
            return Err("Invalid or split ZIP64 archive".into());
        }
        let at = u64le(&locator, 8);
        if at >= locator_at {
            return Err("Invalid ZIP64 end offset".into());
        }
        let record = read_at(file, at, 56)?;
        let record_size = u64le(&record, 4);
        if !record.starts_with(b"PK\x06\x06")
            || !(44..=4096).contains(&record_size)
            || at.checked_add(12 + record_size) != Some(locator_at)
            || u32le(&record, 16) != 0
            || u32le(&record, 20) != 0
            || u64le(&record, 24) != u64le(&record, 32)
        {
            return Err("Invalid or split ZIP64 end record".into());
        }
        count = u64le(&record, 32);
        length = u64le(&record, 40);
        offset = u64le(&record, 48);
        end = at;
    }
    if count == 0
        || count > MAX_ENTRIES as u64
        || length > MAX_CENTRAL
        || offset.checked_add(length) != Some(end)
        || end >= size
        || length < count * 46
    {
        return Err(
            "SDK ZIP central directory exceeds its count/size bounds or has an ambiguous layout"
                .into(),
        );
    }
    let mut cursor = offset;
    let mut names = Vec::with_capacity(count as usize);
    let mut explicit = BTreeSet::new();
    let mut nodes = BTreeMap::new();
    let mut name_bytes = 0usize;
    for _ in 0..count {
        budget(start)?;
        if cursor.checked_add(46).is_none_or(|v| v > end) {
            return Err("SDK ZIP central record exceeds its declared range".into());
        }
        let header = read_at(file, cursor, 46)?;
        if !header.starts_with(b"PK\x01\x02") || u16le(&header, 34) != 0 {
            return Err("Invalid/split SDK ZIP member header".into());
        }
        if u32le(&header, 38) & 0x400 != 0 || u16le(&header, 8) & 0x41 != 0 {
            return Err("SDK ZIP reparse-point attributes and encryption are refused".into());
        }
        let name_length = u16le(&header, 28) as usize;
        let size =
            46u64 + name_length as u64 + u16le(&header, 30) as u64 + u16le(&header, 32) as u64;
        if name_length > 2048 || cursor.checked_add(size).is_none_or(|v| v > end) {
            return Err("SDK ZIP member metadata exceeds its bound".into());
        }
        let raw = read_at(file, cursor + 46, name_length)?;
        let extra = read_at(
            file,
            cursor + 46 + name_length as u64,
            u16le(&header, 30) as usize,
        )?;
        let mut extra_offset = 0usize;
        while extra_offset < extra.len() {
            if extra_offset + 4 > extra.len() {
                return Err("Truncated SDK ZIP extra field".into());
            }
            let kind = u16le(&extra, extra_offset);
            let length = u16le(&extra, extra_offset + 2) as usize;
            if extra_offset + 4 + length > extra.len() {
                return Err("SDK ZIP extra field exceeds its record".into());
            }
            if kind == 0x756e || kind == 0x000d && length > 12 {
                return Err("SDK ZIP Unix link metadata is refused".into());
            }
            extra_offset += 4 + length;
        }
        let (name, directory) = member(&raw)?;
        name_bytes += name.len();
        if name_bytes > MAX_NAMES || !explicit.insert(name.to_ascii_lowercase()) {
            return Err(
                "SDK ZIP names exceed their budget or contain duplicate destinations".into(),
            );
        }
        let parts: Vec<_> = name.split('/').collect();
        let mut parent = String::new();
        for (index, part) in parts.iter().enumerate() {
            if !parent.is_empty() {
                parent.push('/');
            }
            parent.push_str(part);
            insert_node(&mut nodes, &parent, index + 1 != parts.len() || directory)?;
        }
        names.push(raw);
        cursor += size;
    }
    if cursor != end {
        return Err("SDK ZIP central count differs from its exact length".into());
    }
    Ok(Directory {
        names,
        nodes: nodes.into_values().collect(),
        central_start: offset,
    })
}
fn local_header(
    file: &mut File,
    at: u64,
    central_at: u64,
    raw: &[u8],
    central_start: u64,
) -> Result<()> {
    if at.checked_add(30).is_none_or(|n| n > central_start) {
        return Err("SDK ZIP local header escapes the payload range".into());
    }
    let header = read_at(file, at, 30)?;
    let central = read_at(file, central_at, 46)?;
    let n = u16le(&header, 26) as usize;
    if !header.starts_with(b"PK\x03\x04")
        || n != raw.len()
        || u16le(&header, 6) != u16le(&central, 8)
        || u16le(&header, 8) != u16le(&central, 10)
        || at
            .checked_add(30 + n as u64 + u16le(&header, 28) as u64)
            .is_none_or(|v| v > central_start)
        || read_at(file, at + 30, n)? != raw
    {
        return Err("SDK ZIP local and central member names/flags/compression disagree".into());
    }
    Ok(())
}
fn extract(
    mut archive: File,
    payload: &Path,
    start: Instant,
    directories: &mut Vec<File>,
) -> Result<(File, Vec<File>, Value)> {
    let size = archive
        .metadata()
        .map_err(|_| "Cannot inspect archive size")?
        .len();
    let directory = central_directory(&mut archive, size, start)?;
    let config = zip::read::Config {
        archive_offset: zip::read::ArchiveOffset::Known(0),
    };
    let mut zip = zip::ZipArchive::with_config(
        config,
        archive
            .try_clone()
            .map_err(|_| "Cannot retain archive reader")?,
    )
    .map_err(|_| "SDK archive is not a supported ZIP")?;
    if zip.len() != directory.names.len() {
        return Err("SDK ZIP parser and raw central directory disagree on member count".into());
    }
    let mut expanded = 0u64;
    for (i, raw) in directory.names.iter().enumerate() {
        budget(start)?;
        let entry = zip
            .by_index(i)
            .map_err(|_| "Encrypted, corrupt or unsupported SDK ZIP member")?;
        let (name, is_directory) = member(raw)?;
        let mode = entry.unix_mode().unwrap_or(0) & 0o170000;
        if entry.name_raw() != raw
            || entry.name().as_bytes() != raw
            || entry.is_dir() != is_directory
            || entry.is_symlink()
            || entry.encrypted()
            || ![0, 0o100000, 0o040000].contains(&mode)
            || mode == 0o100000 && is_directory
            || mode == 0o040000 && !is_directory
            || is_directory && entry.size() != 0
            || !matches!(
                entry.compression(),
                zip::CompressionMethod::Stored | zip::CompressionMethod::Deflated
            )
            || entry.size() > MAX_ARCHIVE
            || entry
                .data_start()
                .and_then(|v| v.checked_add(entry.compressed_size()))
                .is_none_or(|v| v > directory.central_start)
        {
            return Err(format!(
                "SDK ZIP member type/compression/range is unsafe: {name}"
            ));
        }
        expanded = expanded
            .checked_add(entry.size())
            .ok_or("SDK ZIP expanded size overflow")?;
        if expanded > MAX_EXPANDED {
            return Err("SDK ZIP exceeds 32 GiB expanded bytes".into());
        }
        let header = entry.header_start();
        let central = entry.central_header_start();
        drop(entry);
        local_header(&mut archive, header, central, raw, directory.central_start)?;
    }
    new_directory(payload, directories)?;
    let mut paths: Vec<_> = directory
        .nodes
        .iter()
        .filter(|(_, dir)| **dir)
        .map(|(p, _)| p.clone())
        .collect();
    paths.sort_by_key(|p| (p.split('/').count(), p.clone()));
    for relative in &paths {
        budget(start)?;
        new_directory(&payload.join(relative), directories)?;
    }
    let mut retained = Vec::new();
    let mut files = Vec::new();
    let mut actual_total = 0u64;
    for i in 0..zip.len() {
        budget(start)?;
        let mut entry = zip.by_index(i).map_err(|_| "Cannot open SDK ZIP member")?;
        if entry.is_dir() {
            continue;
        }
        let (name, _) = member(entry.name_raw())?;
        let path = payload.join(&name);
        let mut out = create_file(&path)?;
        let mut digest = Sha256::new();
        let mut count = 0u64;
        let mut buffer = [0u8; 65536];
        loop {
            budget(start)?;
            let n = entry
                .read(&mut buffer)
                .map_err(|_| "SDK ZIP member decompression or CRC verification failed")?;
            if n == 0 {
                break;
            }
            count = count
                .checked_add(n as u64)
                .ok_or("SDK ZIP member size overflow")?;
            actual_total = actual_total
                .checked_add(n as u64)
                .ok_or("SDK ZIP expanded size overflow")?;
            if count > entry.size() || count > MAX_ARCHIVE || actual_total > MAX_EXPANDED {
                return Err("SDK ZIP expanded bytes exceed reviewed member/total bounds".into());
            }
            out.write_all(&buffer[..n])
                .map_err(|_| "Cannot write SDK staging payload")?;
            digest.update(&buffer[..n]);
        }
        if count != entry.size() {
            return Err("SDK ZIP member size differs from its declared size".into());
        }
        let sha256 = hex(digest.finalize());
        retained.push(retain_readonly(out, &path, count, &sha256, start)?);
        files.push(json!({"path":name,"bytes":count,"sha256":sha256}));
    }
    if actual_total != expanded {
        return Err("SDK ZIP total expanded size changed during extraction".into());
    }
    verify_namespace(payload, &directory.nodes, start)?;
    let roots: BTreeSet<_> = directory
        .nodes
        .keys()
        .filter_map(|p| p.split('/').next())
        .collect();
    let single_root = (roots.len() == 1).then(|| *roots.iter().next().unwrap());
    Ok((
        archive,
        retained,
        json!({"files":files,"directories":paths,"expandedBytes":expanded,"singleRootCandidate":single_root}),
    ))
}
fn verify_namespace(root: &Path, nodes: &BTreeMap<String, bool>, start: Instant) -> Result<()> {
    let mut stack = vec![(root.to_owned(), String::new())];
    let mut found = BTreeMap::new();
    while let Some((path, prefix)) = stack.pop() {
        budget(start)?;
        for item in fs::read_dir(path).map_err(|_| "Cannot verify staged SDK namespace")? {
            budget(start)?;
            if found.len() >= MAX_ENTRIES {
                return Err("Concurrent SDK staging entries exceed the namespace limit".into());
            }
            let item = item.map_err(|_| "Cannot inspect staged SDK child")?;
            let name = item
                .file_name()
                .into_string()
                .map_err(|_| "Non-Unicode staging child appeared")?;
            component(&name)?;
            let relative = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            let metadata =
                fs::symlink_metadata(item.path()).map_err(|_| "SDK staging child changed")?;
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0
                || !metadata.is_dir() && !metadata.is_file()
                || nodes.get(&relative) != Some(&metadata.is_dir())
            {
                return Err("An unexpected, replaced or linked SDK staging child appeared".into());
            }
            found.insert(relative.clone(), metadata.is_dir());
            if metadata.is_dir() {
                stack.push((item.path(), relative));
            }
        }
    }
    if &found != nodes {
        return Err("SDK staging namespace differs from the exact extracted manifest".into());
    }
    Ok(())
}
pub(super) fn stage_with_reader(
    archive: &Value,
    destination: &Path,
    mut reader: impl Read,
) -> Result<StagedArchive> {
    let result = (|| {
        let recipe = recipe(archive)?;
        if !destination.is_absolute() || destination.to_string_lossy().starts_with(r"\\") {
            return Err("SDK staging requires a new local absolute directory".into());
        }
        let mut directories = crate::automation_browser::lock_directory(destination)?;
        file_identity(directories.last().ok_or("Missing SDK staging guard")?, true)?;
        if fs::read_dir(destination)
            .map_err(|_| "SDK staging directory unavailable")?
            .next()
            .is_some()
        {
            return Err(
                "SDK staging destination must be empty; existing children are never reused".into(),
            );
        }
        let archive_path = destination.join("archive.zip");
        let payload_path = destination.join("payload");
        let mut out = create_file(&archive_path)?;
        let mut sha256 = Sha256::new();
        let mut sha1 = sha1::Sha1::new();
        let mut buffer = [0u8; 65536];
        let mut count = 0u64;
        let start = Instant::now();
        loop {
            budget(start)?;
            let n = reader
                .read(&mut buffer)
                .map_err(|_| "SDK archive stream failed before exact size/checksum verification")?;
            if n == 0 {
                break;
            }
            count = count
                .checked_add(n as u64)
                .ok_or("SDK archive size overflow")?;
            if count > recipe.size {
                return Err("SDK archive stream exceeded its reviewed exact size".into());
            }
            out.write_all(&buffer[..n])
                .map_err(|_| "Cannot write SDK archive staging file")?;
            sha256.update(&buffer[..n]);
            sha1.update(&buffer[..n]);
        }
        let archive_sha256 = hex(sha256.finalize());
        let upstream = if recipe.algorithm == "sha1" {
            hex(sha1.finalize())
        } else {
            archive_sha256.clone()
        };
        if count != recipe.size || !upstream.eq_ignore_ascii_case(recipe.checksum) {
            return Err("SDK archive exact byte count or upstream checksum did not match; no payload was extracted".into());
        }
        let archive_file = retain_readonly(out, &archive_path, count, &archive_sha256, start)?;
        let (archive_file, mut files, mut manifest) = extract(
            archive_file,
            &payload_path,
            Instant::now(),
            &mut directories,
        )?;
        files.push(archive_file);
        manifest["archiveSha256"] = json!(archive_sha256);
        manifest["archivePath"] = json!(archive_path);
        manifest["payloadPath"] = json!(payload_path);
        manifest["archiveBytes"] = json!(count);
        manifest["upstreamChecksumVerified"] =
            json!({"algorithm":recipe.algorithm,"value":upstream});
        manifest["url"] = json!(recipe.url);
        Ok(StagedArchive {
            manifest,
            _files: files,
            _directories: directories,
        })
    })();
    result.map_err(|error: String| format!("{error}. New/partial staging is retained at {}; no existing package was changed by the archive helper.", destination.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            writer
                .start_file(
                    *name,
                    zip::write::SimpleFileOptions::default()
                        .compression_method(zip::CompressionMethod::Stored),
                )
                .unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }
    fn fixture() -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("spale-sdk-archive-{}", crate::core::new_uuid()));
        fs::create_dir(&dir).unwrap();
        dir
    }
    fn spec(data: &[u8], algorithm: &str) -> Value {
        let digest = if algorithm == "sha1" {
            hex(sha1::Sha1::digest(data))
        } else {
            hex(Sha256::digest(data))
        };
        json!({"url":"https://dl.google.com/android/repository/fixture.zip","size":data.len(),"checksum":{"algorithm":algorithm,"value":digest}})
    }
    #[test]
    fn automation_android_install_archive_fixed_origin_and_transport() {
        let bytes = zip(&[("source.properties", b"Pkg.Revision=1")]);
        let input = spec(&bytes, "sha256");
        assert!(recipe(&input).is_ok());
        for url in [
            "http://dl.google.com/android/repository/a.zip",
            "https://user@dl.google.com/android/repository/a.zip",
            "https://dl.google.com:443/android/repository/a.zip",
            "https://dl.google.com/android/repository/../a.zip",
            "https://dl.google.com/android/repository/%61.zip",
            "https://dl.google.com/android/repository/a.zip?key=x",
            "https://dl.google.com/android/repository/a.zip#x",
            "https://other.example/android/repository/a.zip",
        ] {
            let mut bad = input.clone();
            bad["url"] = json!(url);
            assert!(recipe(&bad).is_err());
        }
        let config = client_config();
        assert!(config.https_only());
        assert!(config.proxy().is_none());
        assert_eq!(config.max_redirects(), 0);
        assert!(!config.tls_config().disable_verification());
        assert!(config.tls_config().client_cert().is_none());
    }
    #[test]
    fn automation_android_install_archive_streams_verifies_and_holds_new_files() {
        let data = zip(&[
            ("wrapper/source.properties", b"Pkg.Revision=1\n"),
            ("wrapper/lib/a.bin", &[0, 1, 2, 255]),
        ]);
        for algorithm in ["sha1", "sha256"] {
            let dir = fixture();
            let staged =
                stage_with_reader(&spec(&data, algorithm), &dir, Cursor::new(&data)).unwrap();
            assert_eq!(staged.manifest["files"].as_array().unwrap().len(), 2);
            assert_eq!(staged.manifest["singleRootCandidate"], "wrapper");
            assert_eq!(staged.manifest["archiveSha256"], hex(Sha256::digest(&data)));
            let path = dir.join("payload/wrapper/lib/a.bin");
            assert_eq!(fs::read(&path).unwrap(), [0, 1, 2, 255]);
            assert!(fs::write(&path, b"changed").is_err());
            assert!(fs::rename(dir.join("payload/wrapper"), dir.join("replacement")).is_err());
            assert!(stage_with_reader(&spec(&data, algorithm), &dir, Cursor::new(&data)).is_err());
            let manifest = staged.release();
            assert_eq!(manifest["archiveBytes"], data.len());
            fs::remove_dir_all(dir).unwrap();
        }
    }
    #[test]
    fn automation_android_install_archive_checksum_and_size_fail_before_extraction() {
        let data = zip(&[("a", b"test")]);
        for mode in 0..3 {
            let dir = fixture();
            let mut input = spec(&data, "sha256");
            if mode == 0 {
                input["checksum"]["value"] = json!("0".repeat(64));
            }
            if mode == 1 {
                input["size"] = json!(data.len() + 1);
            }
            if mode == 2 {
                input["size"] = json!(data.len() - 1);
            }
            let error = stage_with_reader(&input, &dir, Cursor::new(&data))
                .err()
                .unwrap();
            assert!(error.contains("retained"));
            assert!(!dir.join("payload").exists());
            assert!(dir.join("archive.zip").exists());
            fs::remove_dir_all(dir).unwrap();
        }
    }
    #[test]
    fn automation_android_install_archive_refuses_windows_aliases_links_and_collisions() {
        for name in [
            "../escape",
            "C:/escape",
            "a\\b",
            "a:stream",
            "AUX.txt",
            "COM1",
            "LPT0.txt",
            "trail.",
            "trail ",
            "PROGRA~1/file",
            "a//b",
            "é.txt",
        ] {
            assert!(member(name.as_bytes()).is_err(), "{name}");
        }
        for entries in [
            vec![("A/file", b"a".as_slice()), ("a/other", b"b".as_slice())],
            vec![("same", b"a".as_slice()), ("same/child", b"b".as_slice())],
        ] {
            let data = zip(&entries);
            let dir = fixture();
            assert!(stage_with_reader(&spec(&data, "sha256"), &dir, Cursor::new(&data)).is_err());
            assert!(!dir.join("payload").exists());
            fs::remove_dir_all(dir).unwrap();
        }
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        writer
            .add_symlink(
                "link",
                "../outside",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        let data = writer.finish().unwrap().into_inner();
        let dir = fixture();
        assert!(stage_with_reader(&spec(&data, "sha256"), &dir, Cursor::new(&data)).is_err());
        assert!(!dir.join("payload").exists());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_android_install_archive_checks_raw_duplicate_and_metadata_bounds() {
        let original = zip(&[("first", b"a"), ("other", b"b")]);
        let mut duplicate = original.clone();
        for index in 0..duplicate.len() - 5 {
            if &duplicate[index..index + 5] == b"other" {
                duplicate[index..index + 5].copy_from_slice(b"first");
            }
        }
        let dir = fixture();
        assert!(
            stage_with_reader(&spec(&duplicate, "sha256"), &dir, Cursor::new(&duplicate))
                .err()
                .unwrap()
                .contains("duplicate")
        );
        assert!(!dir.join("payload").exists());
        fs::remove_dir_all(dir).unwrap();
        let mut bomb = original;
        let end = bomb.len() - 22;
        bomb[end + 8..end + 12].copy_from_slice(&[0xfe, 0xff, 0xfe, 0xff]);
        let dir = fixture();
        assert!(
            stage_with_reader(&spec(&bomb, "sha256"), &dir, Cursor::new(&bomb))
                .err()
                .unwrap()
                .contains("count/size")
        );
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_android_install_archive_refuses_crc_and_local_name_disagreement() {
        let original = zip(&[("file", b"unique-fixture-data")]);
        for corrupt_data in [true, false] {
            let mut bad = original.clone();
            if corrupt_data {
                let at = bad
                    .windows(19)
                    .position(|v| v == b"unique-fixture-data")
                    .unwrap();
                bad[at] ^= 1;
            } else {
                bad[30] = b'X';
            }
            let dir = fixture();
            let error = stage_with_reader(&spec(&bad, "sha256"), &dir, Cursor::new(&bad))
                .err()
                .unwrap();
            assert!(
                error.contains(if corrupt_data { "CRC" } else { "disagree" }),
                "{error}"
            );
            fs::remove_dir_all(dir).unwrap();
        }
    }
    #[test]
    fn automation_android_install_archive_supports_bounded_zip64_and_rejects_fake_ranges() {
        let original = zip(&[("source.properties", b"Pkg.Revision=1")]);
        let end = original.len() - 22;
        let old = &original[end..];
        let count = u16le(old, 10) as u64;
        let length = u32le(old, 12) as u64;
        let offset = u32le(old, 16) as u64;
        let mut data = original[..end].to_vec();
        data.extend_from_slice(b"PK\x06\x06");
        data.extend_from_slice(&44u64.to_le_bytes());
        data.extend_from_slice(&45u16.to_le_bytes());
        data.extend_from_slice(&45u16.to_le_bytes());
        data.extend_from_slice(&[0; 8]);
        data.extend_from_slice(&count.to_le_bytes());
        data.extend_from_slice(&count.to_le_bytes());
        data.extend_from_slice(&length.to_le_bytes());
        data.extend_from_slice(&offset.to_le_bytes());
        data.extend_from_slice(b"PK\x06\x07");
        data.extend_from_slice(&0u32.to_le_bytes());
        data.extend_from_slice(&(end as u64).to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        let mut final_record = old.to_vec();
        final_record[8..20].fill(255);
        data.extend_from_slice(&final_record);
        let dir = fixture();
        let staged = stage_with_reader(&spec(&data, "sha256"), &dir, Cursor::new(&data)).unwrap();
        assert_eq!(staged.manifest["files"].as_array().unwrap().len(), 1);
        drop(staged);
        fs::remove_dir_all(dir).unwrap();
        data[end + 48..end + 56].copy_from_slice(&u64::MAX.to_le_bytes());
        let dir = fixture();
        assert!(stage_with_reader(&spec(&data, "sha256"), &dir, Cursor::new(&data)).is_err());
        assert!(!dir.join("payload").exists());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn automation_android_install_archive_bounds_expansion_time_and_unexpected_children() {
        let names: Vec<_> = (0..9).map(|i| format!("entry-{i}")).collect();
        let entries: Vec<_> = names
            .iter()
            .map(|name| (name.as_str(), b"x".as_slice()))
            .collect();
        let mut data = zip(&entries);
        let end = data.len() - 22;
        let mut cursor = u32le(&data[end..], 16) as usize;
        for _ in 0..9 {
            let next = cursor
                + 46
                + u16le(&data, cursor + 28) as usize
                + u16le(&data, cursor + 30) as usize
                + u16le(&data, cursor + 32) as usize;
            data[cursor + 24..cursor + 28].copy_from_slice(&(u32::MAX - 1).to_le_bytes());
            cursor = next;
        }
        let dir = fixture();
        let error = stage_with_reader(&spec(&data, "sha256"), &dir, Cursor::new(&data))
            .err()
            .unwrap();
        assert!(error.contains("32 GiB"), "{error}");
        assert!(!dir.join("payload").exists());
        assert!(budget(Instant::now() - Duration::from_secs(PHASE_SECONDS + 1)).is_err());
        let payload = dir.join("synthetic-payload");
        fs::create_dir(&payload).unwrap();
        fs::write(payload.join("unreviewed"), b"preserve this fixture").unwrap();
        assert!(verify_namespace(&payload, &BTreeMap::new(), Instant::now()).is_err());
        assert_eq!(
            fs::read(payload.join("unreviewed")).unwrap(),
            b"preserve this fixture"
        );
        assert!(component("COM1 .txt").is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
