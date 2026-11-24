use crate::automation_android_avds::{identity, inventory, local_absolute, open};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::OnceLock,
    time::{Duration, Instant},
};
#[path = "automation_android_signing_apk.rs"]
mod apk;
#[path = "automation_android_signing_bundle.rs"]
mod bundle;
#[path = "automation_android_signing_aab.rs"]
mod aab;
const HELPER: &str = include_str!("automation_android_signing_helper.java");
const MAX_APK: u64 = 512 * 1024 * 1024;
const MAX_KEYSTORE: u64 = 16 * 1024 * 1024;
const MAX_JAR: u64 = 128 * 1024 * 1024;
type Result<T> = std::result::Result<T, String>;
fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}
fn digest(bytes: impl AsRef<[u8]>) -> String {
    hex(Sha256::digest(bytes.as_ref()))
}
fn revision(value: &Value) -> String {
    digest(value.to_string())
}
fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .ok_or_else(|| format!("Missing APK signing {key}"))
}
fn exact(name: &str, input: &Value) -> Result<()> {
    let mut keys = vec![
        "path",
        "destination",
        "keystorePath",
        "keyAlias",
        "storeType",
        "buildToolsVersion",
    ];
    if name == "android_apk_sign" {
        keys.push("expectedRevision");
    }
    if !matches!(name, "android_apk_sign_plan" | "android_apk_sign")
        || input
            .as_object()
            .is_none_or(|o| o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())))
    {
        return Err("APK signing accepts only its exact nonsecret artifact, keystore, alias, installed tool version and revision; no password, command or environment".into());
    }
    let alias = field(input, "keyAlias")?;
    if alias.is_empty()
        || alias.len() > 128
        || alias.starts_with('-')
        || !alias
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._- ".contains(&b))
    {
        return Err("Choose an exact simple existing keystore alias".into());
    }
    if !matches!(field(input, "storeType")?, "JKS" | "PKCS12") {
        return Err("Only a local JKS or PKCS12 keystore is supported".into());
    }
    let version = field(input, "buildToolsVersion")?;
    let parts: Vec<_> = version.split('.').collect();
    if parts.len() != 3
        || parts
            .iter()
            .any(|s| s.is_empty() || s.len() > 5 || !s.bytes().all(|b| b.is_ascii_digit()))
        || parts[0].parse::<u32>().unwrap_or(0) < 30
    {
        return Err("Select one installed stable Build Tools version 30.0.0 or newer".into());
    }
    for key in ["path", "destination"] {
        if Path::new(field(input, key)?)
            .extension()
            .is_none_or(|e| !e.eq_ignore_ascii_case("apk"))
        {
            return Err(
                "This finite signing workflow accepts APK artifacts only; AAB is separate".into(),
            );
        }
    }
    if name == "android_apk_sign" {
        let r = field(input, "expectedRevision")?;
        if r.len() != 64 || !r.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Read the exact APK signing plan before signing".into());
        }
    }
    Ok(())
}
pub fn handles(name: &str) -> bool {
    matches!(name, "android_apk_sign_plan" | "android_apk_sign") || bundle::handles(name)
}
fn key_scope(path: &Path, root: &str) -> Result<()> {
    local_absolute(path)?;
    let parent = path.parent().ok_or("Keystore has no parent")?;
    crate::automation::check_path(&parent.to_string_lossy(), root)?;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Invalid keystore filename")?;
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    let device = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" | "CLOCK$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix)
            .is_some_and(|n| n.len() == 1 && n.bytes().all(|b| b.is_ascii_digit()))
    });
    if name.is_empty()
        || name.len() > 255
        || name.starts_with('.')
        || name.ends_with([' ', '.'])
        || name
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || device
        || !path.extension().and_then(|e| e.to_str()).is_some_and(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "jks" | "keystore" | "p12" | "pfx"
            )
        })
    {
        return Err("Choose one ordinary .jks/.keystore/.p12/.pfx file inside the approved project; no arbitrary protected path authority is granted".into());
    }
    Ok(())
}
fn scope(input: &Value, root: &str) -> Result<()> {
    crate::automation_teleport::provider_execution_scope(root, root)
        .map_err(|_| "APK signing requires full saved execution trust for the approved project")?;
    crate::automation::check_path(field(input, "path")?, root)?;
    crate::automation::check_path(field(input, "destination")?, root)?;
    let parent = Path::new(field(input, "destination")?)
        .parent()
        .ok_or("APK destination parent missing")?;
    crate::automation_teleport::provider_execution_scope(&parent.to_string_lossy(),root).map_err(|_|"APK output requires full saved trust for its exact parent; nested read-only folders cannot receive signed artifacts")?;
    staging_trusted(root, &crate::trust::load_folders())?;
    key_scope(Path::new(field(input, "keystorePath")?), root)?;
    Ok(())
}
fn staging_trusted(root: &str, rows: &Value) -> Result<()> {
    let path = Path::new(root).join(".spalecontest/apk-signing");
    if !crate::automation_teleport::execution_trusted(&path.to_string_lossy(), rows) {
        return Err(
            "The fixed project APK signing recovery folder has read-only or missing saved trust"
                .into(),
        );
    }
    Ok(())
}
fn hash_file(file: &mut File, max: u64) -> Result<(u64, String)> {
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot seek reviewed signing input")?;
    let start = Instant::now();
    let mut bytes = 0u64;
    let mut sha = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        if start.elapsed() > Duration::from_secs(180) {
            return Err("APK signing input verification exceeded 180 seconds".into());
        }
        let n = file
            .read(&mut buffer)
            .map_err(|_| "Cannot read held signing input")?;
        if n == 0 {
            break;
        }
        bytes = bytes
            .checked_add(n as u64)
            .ok_or("Signing input size overflow")?;
        if bytes > max {
            return Err("Signing input exceeds its size bound".into());
        }
        sha.update(&buffer[..n]);
    }
    Ok((bytes, hex(sha.finalize())))
}
struct Held {
    file: File,
    review: Value,
    _parents: Vec<File>,
}
fn held(path: &Path, max: u64) -> Result<Held> {
    local_absolute(path)?;
    let parents = crate::automation_browser::lock_directory(
        path.parent().ok_or("Signing input has no parent")?,
    )?;
    let mut file = open(path, false, false, false, false)?;
    let id = identity(&file)?;
    let (bytes, sha256) = hash_file(&mut file, max)?;
    if bytes == 0 {
        return Err("A signing input is empty".into());
    }
    Ok(Held {
        file,
        review: json!({"path":path,"identity":id,"bytes":bytes,"sha256":sha256}),
        _parents: parents,
    })
}
fn private_witness(value: &Value) -> Result<String> {
    use hmac::digest::KeyInit;
    use hmac::{Hmac, Mac};
    static KEY: OnceLock<std::result::Result<[u8; 32], String>> = OnceLock::new();
    let key = KEY
        .get_or_init(|| {
            let mut bytes = [0u8; 32];
            getrandom::fill(&mut bytes)
                .map_err(|_| "Cannot establish private signing witness".to_string())?;
            Ok(bytes)
        })
        .as_ref()
        .map_err(Clone::clone)?;
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(key)
        .map_err(|_| "Cannot bind private signing input")?;
    mac.update(value.to_string().as_bytes());
    Ok(hex(mac.finalize().into_bytes()))
}
fn jdk_home() -> Result<PathBuf> {
    std::env::var_os("JAVA_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(crate::toolinstall::installed_jdk_home)
        .or_else(|| {
            crate::toolchain::locate_cli_evidence("java")
                .and_then(|p| p.parent().and_then(Path::parent).map(Path::to_owned))
        })
        .ok_or("Select an installed JDK through Toolchain first".into())
}
struct Runtime {
    jdk: PathBuf,
    jar: PathBuf,
    review: Value,
    _files: Vec<File>,
    _held: Vec<Held>,
    _parents: Vec<File>,
}
fn runtime_at(sdk: &Path, jdk: &Path, version: &str) -> Result<Runtime> {
    local_absolute(sdk)?;
    local_absolute(jdk)?;
    let build = sdk.join("build-tools").join(version);
    let jar = build.join("lib/apksigner.jar");
    let mut jar_file = held(&jar, MAX_JAR)?;
    let mut properties = held(&build.join("source.properties"), 65536)?;
    properties
        .file
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot inspect Build Tools metadata")?;
    let properties_text = String::from_utf8(crate::automation_android_avds::bytes(
        &mut properties.file,
        65536,
    )?)
    .map_err(|_| "Build Tools properties are not UTF-8")?;
    if crate::automation_android_avds::ini(&properties_text)?
        .get("Pkg.Revision")
        .map(String::as_str)
        != Some(version)
    {
        return Err("Installed Build Tools revision differs from its selected directory".into());
    }
    let jar_count = apk::zip_bound(&mut jar_file.file, MAX_JAR)?;
    jar_file
        .file
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot inspect signer JAR")?;
    let mut zip = zip::ZipArchive::new(&mut jar_file.file)
        .map_err(|_| "Installed apksigner.jar is invalid")?;
    if zip.len() != jar_count {
        return Err("Signer JAR parser hid duplicate entries".into());
    }
    let mut manifest = zip
        .by_name("META-INF/MANIFEST.MF")
        .map_err(|_| "Signer JAR manifest is unavailable")?;
    if manifest.size() > 65536 {
        return Err("Signer manifest exceeds 64 KiB".into());
    }
    let mut text = String::new();
    Read::by_ref(&mut manifest)
        .take(65537)
        .read_to_string(&mut text)
        .map_err(|_| "Signer manifest must be UTF-8")?;
    if text
        .lines()
        .any(|l| l.to_ascii_lowercase().starts_with("class-path:"))
    {
        return Err("Signer JAR with external manifest classpath needs a separately reviewed dependency workflow".into());
    }
    drop(manifest);
    drop(zip);
    let mut release = held(&jdk.join("release"), 65536)?;
    release
        .file
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot inspect JDK release")?;
    let release_text = String::from_utf8(crate::automation_android_avds::bytes(
        &mut release.file,
        65536,
    )?)
    .map_err(|_| "JDK release is not UTF-8")?;
    let java_version = release_text
        .lines()
        .find_map(|line| line.strip_prefix("JAVA_VERSION="))
        .map(|s| s.trim_matches('"'))
        .ok_or("JDK release has no Java version")?;
    let major = java_version
        .split('.')
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    if major < 17 {
        return Err("Post-build signing requires an already installed JDK 17 or newer".into());
    }
    let parents = crate::automation_browser::lock_directory(jdk)?;
    let mut files = Vec::new();
    let mut views = Vec::new();
    let mut total = 0u64;
    let mut entries = 0usize;
    for name in ["bin", "lib", "conf"] {
        let path = jdk.join(name);
        let (mut rows, mut guards) = inventory(
            &path,
            false,
            true,
            8192usize.saturating_sub(entries),
            2u64 * 1024 * 1024 * 1024 - total,
        )?;
        entries += rows.len();
        total += rows.iter().filter_map(|r| r["bytes"].as_u64()).sum::<u64>();
        views.push(
            json!({"path":path,"manifestSha256":revision(&json!(rows)),"entries":rows.len()}),
        );
        files.append(&mut guards);
        rows.clear();
    }
    let mut java = held(&jdk.join("bin/java.exe"), 64 * 1024 * 1024)?;
    java.file
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot inspect fixed Java executable")?;
    let mut magic = [0u8; 2];
    java.file
        .read_exact(&mut magic)
        .map_err(|_| "Cannot inspect fixed Java executable")?;
    if &magic != b"MZ" {
        return Err("Selected JDK Java launcher must be a native Windows executable".into());
    }
    let review = json!({"jdk":jdk,"javaVersion":java_version,"runtime":views,"runtimeBytes":total,"java":java.review,"signer":jar_file.review,"buildToolsMetadata":properties.review,"jdkRelease":release.review,"helperSha256":digest(HELPER),"authority":"Exact installed JDK and Android apksig bytes; no Gradle/project code, external manifest classpath, shell or inherited JVM options. Runtime code retains ordinary process authority; APK signing is local and requests no network service."});
    Ok(Runtime {
        jdk: jdk.into(),
        jar,
        review,
        _files: files,
        _held: vec![jar_file, properties, release, java],
        _parents: parents,
    })
}
struct Prepared {
    input: Value,
    root: String,
    account: String,
    generation: u64,
    _source: Held,
    _key: Held,
    runtime: Runtime,
    payload: Value,
    review: Value,
    _destination: Vec<File>,
}
fn prepare_at(
    input: &Value,
    root: &str,
    account: String,
    generation: u64,
    sdk: &Path,
    jdk: &Path,
) -> Result<Prepared> {
    let destination = Path::new(field(input, "destination")?);
    let destination_parents = crate::automation_browser::lock_directory(
        destination
            .parent()
            .ok_or("APK destination parent is unavailable")?,
    )?;
    if destination
        .try_exists()
        .map_err(|_| "Cannot inspect APK destination")?
    {
        return Err(
            "Choose a new APK output path; existing artifacts are never overwritten".into(),
        );
    }
    let mut source = held(Path::new(field(input, "path")?), MAX_APK)?;
    let key = held(Path::new(field(input, "keystorePath")?), MAX_KEYSTORE)?;
    if source.review["identity"] == key.review["identity"] {
        return Err("APK and keystore must be different files".into());
    }
    let payload = apk::inspect(&mut source.file)?;
    let runtime = runtime_at(sdk, jdk, field(input, "buildToolsVersion")?)?;
    let review = json!({"root":root,"account":account,"projectGeneration":generation,"source":source.review,"apk":payload,
        "destination":destination,"destinationParentIdentity":identity(destination_parents.last().ok_or("Missing destination guard")?)?,
        "keystore":{"path":input["keystorePath"],"bytes":key.review["bytes"],"identity":key.review["identity"],"privateWitness":private_witness(&key.review)?},
        "keyAlias":input["keyAlias"],"storeType":input["storeType"],"runtime":runtime.review,
        "effect":"Sign this existing non-debuggable APK with one selected local keystore alias and create a NEW APK after independent certificate, namespace and payload verification. Build separately through the normal reviewed runner. No Gradle password override, install, upload, timestamp service, key creation, key rotation, AAB or .idsig output.",
        "secretHandling":"Two native masked prompts collect store/key passwords only for this invocation. No password enters MCP, renderer state, command arguments, terminal, audit/result, script or saved configuration. Signer diagnostics stay private and are never returned; buffers available to this adapter are wiped. Runtime/JDK internal temporary copies cannot be guaranteed erased. Only a public certificate fingerprint is returned. Cancel sends no secret to a process.",
        "limits":{"apkBytes":MAX_APK,"keystoreBytes":MAX_KEYSTORE,"jdkBytes":2u64*1024*1024*1024,"jvmHeapMiB":1024,"processSeconds":180},
        "staging":"New protected .spalecontest/apk-signing/<random> folder under this project retains only helper/config files and signed APK for recovery; passwords and keystore bytes are never staged. No recursive cleanup."});
    Ok(Prepared {
        input: input.clone(),
        root: root.into(),
        account,
        generation,
        _source: source,
        _key: key,
        runtime,
        payload,
        review,
        _destination: destination_parents,
    })
}
fn prepare(input: &Value, root: &str) -> Result<Prepared> {
    scope(input, root)?;
    let account =
        crate::automation::current_account_binding().ok_or("Verified Studio account required")?;
    prepare_at(
        input,
        root,
        account,
        crate::lifetime::project_generation()?,
        &crate::androidsdk::sdk_root(),
        &jdk_home()?,
    )
}
fn active(session: &str, p: &Prepared) -> bool {
    crate::automation::native_action_active(session)
        && crate::automation::current_account_binding().as_deref() == Some(p.account.as_str())
        && crate::lifetime::project_generation().ok() == Some(p.generation)
        && scope(&p.input, &p.root).is_ok()
}
fn zero<T: Default + Copy>(data: &mut [T]) {
    for item in data {
        unsafe { std::ptr::write_volatile(item, T::default()) }
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}
struct SecretWords(Vec<u16>);
impl Drop for SecretWords {
    fn drop(&mut self) {
        zero(&mut self.0)
    }
}
struct SecretText(String);
impl Drop for SecretText {
    fn drop(&mut self) {
        unsafe { zero(self.0.as_bytes_mut()) }
    }
}
fn secret(words: &[u16]) -> Result<SecretText> {
    let end = words.iter().position(|v| *v == 0).unwrap_or(words.len());
    if end == 0 || end > 512 || words[..end].iter().any(|v| *v == 10 || *v == 13) {
        return Err(
            "Signing password must be a nonempty single line of at most 512 characters".into(),
        );
    }
    String::from_utf16(&words[..end])
        .map(SecretText)
        .map_err(|_| "Signing password is not valid Unicode".into())
}
fn prompt(p: &Prepared, key: bool) -> Result<Option<SecretText>> {
    prompt_for(&p.input, &p.payload, "APK", "apksig/JDK", key)
}
fn prompt_for(input: &Value, payload: &Value, format: &str, receiver: &str, key: bool) -> Result<Option<SecretText>> {
    #[repr(C)]
    struct Info {
        size: u32,
        parent: *mut std::ffi::c_void,
        message: *const u16,
        caption: *const u16,
        banner: *mut std::ffi::c_void,
    }
    #[link(name = "Credui")]
    unsafe extern "system" {
        fn CredUIPromptForCredentialsW(
            info: *const Info,
            target: *const u16,
            reserved: *mut std::ffi::c_void,
            error: u32,
            user: *mut u16,
            user_len: u32,
            password: *mut u16,
            password_len: u32,
            save: *mut i32,
            flags: u32,
        ) -> u32;
    }
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let caption = wide(&if key {
        format!("SpaleStudio: {format} private-key password")
    } else {
        format!("SpaleStudio: {format} keystore password")
    });
    let target = wide(&format!(
        "SpaleStudio one-use {format} signing {}",
        crate::core::new_uuid()
    ));
    let message=wide(&format!("{format} package: {}\nKeystore: {}\nAlias: {}\n{}\nOnly the reviewed local {receiver} receiver receives this password. It is not saved. Cancel to sign nothing.",payload["packageName"].as_str().unwrap_or(""),field(input,"keystorePath")?,field(input,"keyAlias")?,if key{"Enter the private-key password (repeat the store password if they are the same)."}else{"Enter the keystore password."}));
    let info = Info {
        size: std::mem::size_of::<Info>() as u32,
        parent: std::ptr::null_mut(),
        message: message.as_ptr(),
        caption: caption.as_ptr(),
        banner: std::ptr::null_mut(),
    };
    let mut user = SecretWords(vec![0; 256]);
    let label = wide(field(input, "keyAlias")?);
    user.0[..label.len()].copy_from_slice(&label);
    let mut password = SecretWords(vec![0; 513]);
    let mut save = 0i32;
    let code = unsafe {
        CredUIPromptForCredentialsW(
            &info,
            target.as_ptr(),
            std::ptr::null_mut(),
            0,
            user.0.as_mut_ptr(),
            256,
            password.0.as_mut_ptr(),
            513,
            &mut save,
            0x2 | 0x8 | 0x80 | 0x40000 | 0x100000,
        )
    };
    match code {
        0 => secret(&password.0).map(Some),
        1223 => Ok(None),
        _ => Err(
            "Native signing password prompt is unavailable; no signer process was started".into(),
        ),
    }
}
fn collect(
    p: &Prepared,
    active: impl FnMut() -> bool,
    mut ask: impl FnMut(&Prepared, bool) -> Result<Option<SecretText>>,
) -> Result<Option<SecretText>> {
    collect_passwords(active, |key| ask(p, key))
}
fn collect_passwords(
    mut active: impl FnMut() -> bool,
    mut ask: impl FnMut(bool) -> Result<Option<SecretText>>,
) -> Result<Option<SecretText>> {
    if !active() {
        return Err("Signing grant/account/project ended before password entry".into());
    }
    let Some(store) = ask(false)? else {
        return Ok(None);
    };
    if !active() {
        return Err(
            "Signing grant/account/project ended during password entry; nothing was signed".into(),
        );
    }
    let Some(key) = ask(true)? else {
        return Ok(None);
    };
    if !active() {
        return Err(
            "Signing grant/account/project ended during password entry; nothing was signed".into(),
        );
    }
    Ok(Some(SecretText(format!("{}\n{}\n", store.0, key.0))))
}
struct Stage {
    path: PathBuf,
    output: PathBuf,
    _dirs: Vec<File>,
    _files: Vec<File>,
    output_guard: File,
}
fn new_dir(path: &Path, guards: &mut Vec<File>) -> Result<()> {
    fs::create_dir(path)
        .map_err(|_| "Signing staging directory already exists or cannot be created")?;
    let mut pins = crate::automation_browser::lock_directory(path)?;
    guards.push(pins.pop().ok_or("Missing signing directory guard")?);
    Ok(())
}
fn write_held(path: &Path, bytes: &[u8]) -> Result<File> {
    let mut file = crate::automation_browser::create_new_file(path)
        .map_err(|_| "Signing helper already exists or cannot be created")?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "Cannot write fixed signing helper")?;
    let id = identity(&file)?;
    drop(file);
    let mut file = open(path, false, false, false, false)?;
    if identity(&file)? != id
        || hash_file(&mut file, bytes.len() as u64)? != (bytes.len() as u64, digest(bytes))
    {
        return Err("Fixed signing helper changed before retention".into());
    }
    Ok(file)
}
fn staging(root: &Path) -> Result<Stage> {
    staging_for(root, "apk-signing", "signed.apk", "SpaleApkSigner.java", HELPER)
}
fn staging_for(root: &Path, folder: &str, output_name: &str, helper_name: &str, helper: &str) -> Result<Stage> {
    let mut dirs = crate::automation_browser::lock_directory(root)?;
    let mut path = root.to_owned();
    for component in [".spalecontest", folder] {
        path.push(component);
        if !path
            .try_exists()
            .map_err(|_| "Cannot inspect protected signing staging")?
        {
            fs::create_dir(&path).map_err(|_| "Signing staging parent appeared concurrently")?
        }
        let mut pins = crate::automation_browser::lock_directory(&path)?;
        dirs.push(pins.pop().ok_or("Cannot retain signing staging parent")?);
    }
    path.push(crate::core::new_uuid());
    new_dir(&path, &mut dirs)?;
    new_dir(&path.join("user"), &mut dirs)?;
    new_dir(&path.join("tmp"), &mut dirs)?;
    let files = vec![
        write_held(&path.join(helper_name), helper.as_bytes())?,
        write_held(&path.join("logging.properties"), b"handlers=\n.level=OFF\n")?,
    ];
    use std::os::windows::fs::OpenOptionsExt;
    let output = path.join(output_name);
    let original = crate::automation_browser::create_new_file(&output)
        .map_err(|_| "Cannot reserve signing output")?;
    let id = identity(&original)?;
    drop(original);
    let output_guard = OpenOptions::new()
        .read(true)
        .share_mode(3)
        .custom_flags(0x00200000)
        .open(&output)
        .map_err(|_| "Cannot retain exact signing output")?;
    if identity(&output_guard)? != id {
        return Err("Signing output identity changed before use".into());
    }
    Ok(Stage {
        path,
        output,
        _dirs: dirs,
        _files: files,
        output_guard,
    })
}
fn windows_directory() -> Result<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    let mut data = [0u16; 32768];
    let n =
        unsafe { windows::Win32::System::SystemInformation::GetWindowsDirectoryW(Some(&mut data)) }
            as usize;
    if n == 0 || n >= data.len() {
        return Err("Windows directory is unavailable".into());
    }
    Ok(PathBuf::from(std::ffi::OsString::from_wide(&data[..n])))
}
fn command(
    p: &Prepared,
    stage: &Stage,
    verify: bool,
    windows: &Path,
) -> Result<std::process::Command> {
    use std::os::windows::process::CommandExt;
    let mut cmd = std::process::Command::new(p.runtime.jdk.join("bin/java.exe"));
    cmd.env_clear()
        .current_dir(&stage.path)
        .creation_flags(0x08000000);
    for (key, value) in [
        ("JAVA_HOME", p.runtime.jdk.clone()),
        ("SystemRoot", windows.into()),
        ("WINDIR", windows.into()),
        ("USERPROFILE", stage.path.join("user")),
        ("HOME", stage.path.join("user")),
        ("TMP", stage.path.join("tmp")),
        ("TEMP", stage.path.join("tmp")),
    ] {
        cmd.env(key, value);
    }
    cmd.env(
        "PATH",
        std::env::join_paths([p.runtime.jdk.join("bin"), windows.join("System32")])
            .map_err(|_| "Invalid fixed signing runtime path")?,
    )
    .env("NoDefaultCurrentDirectoryInExePath", "1");
    cmd.args([
        "-Xmx1024m",
        "-XX:-UsePerfData",
        "-XX:-HeapDumpOnOutOfMemoryError",
        "-XX:-CreateCoredumpOnCrash",
        "-XX:ErrorFile=NUL",
        "-Djava.awt.headless=true",
        "-Dfile.encoding=UTF-8",
    ])
    .arg(format!("-Duser.home={}", stage.path.join("user").display()))
    .arg(format!(
        "-Djava.io.tmpdir={}",
        stage.path.join("tmp").display()
    ))
    .arg(format!(
        "-Djava.util.logging.config.file={}",
        stage.path.join("logging.properties").display()
    ))
    .args(["--class-path"])
    .arg(&p.runtime.jar)
    .args(["--source", "17"])
    .arg(stage.path.join("SpaleApkSigner.java"));
    if verify {
        cmd.arg("verify").arg(&stage.output);
    } else {
        cmd.arg("sign")
            .arg(field(&p.input, "path")?)
            .arg(&stage.output)
            .arg(field(&p.input, "keystorePath")?)
            .arg(field(&p.input, "keyAlias")?)
            .arg(field(&p.input, "storeType")?);
    }
    Ok(cmd)
}
fn certificate(bytes: &[u8]) -> Result<String> {
    certificate_for(bytes, "SPALE_APK_CERT_SHA256:")
}
fn certificate_for(bytes: &[u8], marker: &str) -> Result<String> {
    let text =
        std::str::from_utf8(bytes).map_err(|_| "Signer returned an invalid private response")?;
    let mut lines = text.lines();
    let value = lines
        .next()
        .and_then(|s| s.strip_prefix(marker))
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("Signer did not return its fixed certificate response")?;
    if lines.next().is_some() {
        return Err("Signer returned unexpected diagnostics; private output was suppressed".into());
    }
    Ok(value.to_ascii_lowercase())
}
fn run(cmd: std::process::Command, input: Option<&SecretText>, generation: u64) -> Result<String> {
    run_for(cmd, input, generation, "SPALE_APK_CERT_SHA256:")
}
fn run_for(cmd: std::process::Command, input: Option<&SecretText>, generation: u64, marker: &str) -> Result<String> {
    let mut output=crate::managed_process::run_for_project(cmd,input.map(|v|v.0.as_str()),None,Duration::from_secs(180),65536,generation).map_err(|_|"The reviewed signer failed, exceeded its resource/time bound or was stopped; private diagnostics were not returned")?;
    let result = if output.code == Some(0) {
        certificate_for(&output.stdout, marker)
    } else {
        Err("Signing/verification failed; check the alias, passwords, keystore type and non-debuggable artifact in the app. No private diagnostics were returned".into())
    };
    zero(&mut output.stdout);
    zero(&mut output.stderr);
    result
}
fn publish(
    file: &mut File,
    target: &Path,
    expected: &Value,
    recheck: impl FnOnce() -> Result<()>,
) -> Result<Value> {
    let _parents = crate::automation_browser::lock_directory(
        target.parent().ok_or("Signed artifact parent missing")?,
    )?;
    let (bytes, sha256) = hash_file(file, MAX_APK)?;
    if expected["bytes"] != bytes || expected["sha256"] != sha256 {
        return Err("Verified signed artifact changed before publication".into());
    }
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot read verified signed artifact")?;
    recheck()?;
    let mut out = crate::automation_browser::create_new_file(target).map_err(|_| {
        "Signed artifact destination exists or cannot be created; existing files were kept"
    })?;
    let count = std::io::copy(file, &mut out)
        .and_then(|n| {
            out.sync_all()?;
            Ok(n)
        })
        .map_err(|_| {
            "Signed artifact copy failed; inspect the named partial NEW destination before retrying"
        })?;
    if count != bytes {
        return Err("Signed artifact publication was incomplete; inspect the named new file".into());
    }
    Ok(json!({"path":target,"bytes":bytes,"sha256":sha256}))
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value> {
    if bundle::handles(name) { return bundle::preflight(name, input, root); }
    exact(name, input)?;
    let prepared = prepare(input, root)?;
    if name == "android_apk_sign" && input["expectedRevision"] != revision(&prepared.review) {
        return Err("APK signing inputs/runtime changed; request a fresh plan".into());
    }
    Ok(prepared.review)
}
pub fn execute(
    session: &str,
    name: &str,
    input: &Value,
    root: &str,
    review: &Value,
) -> Result<Value> {
    if bundle::handles(name) { return bundle::execute(session, name, input, root, review); }
    exact(name, input)?;
    let prepared = prepare(input, root)?;
    if &prepared.review != review {
        return Err(
            "APK signing source, keystore, runtime, account or project changed before execution"
                .into(),
        );
    }
    if name == "android_apk_sign_plan" {
        return Ok(json!({"revision":revision(review),"review":review}));
    }
    if input["expectedRevision"] != revision(review) {
        return Err("APK signing plan revision changed".into());
    }
    let Some(passwords) = collect(&prepared, || active(session, &prepared), prompt)? else {
        return Ok(json!({"outcome":"cancelled","signed":false,"startedProcess":false}));
    };
    let stage = staging(Path::new(root))?;
    let result = (|| {
        if !active(session, &prepared) {
            return Err("APK signing grant ended before the secret handoff".into());
        }
        let windows = windows_directory()?;
        let expected_certificate = run(
            command(&prepared, &stage, false, &windows)?,
            Some(&passwords),
            prepared.generation,
        )?;
        drop(passwords);
        let mut signed = open(&stage.output, false, false, false, false)?;
        if identity(&signed)? != identity(&stage.output_guard)? {
            return Err("Signer output identity changed; nothing was published".into());
        }
        let signed_payload = apk::inspect(&mut signed)?;
        if signed_payload != prepared.payload {
            return Err("Signed APK namespace or nonsignature payload differs from the reviewed source; nothing was published".into());
        }
        if run(
            command(&prepared, &stage, true, &windows)?,
            None,
            prepared.generation,
        )? != expected_certificate
        {
            return Err("Signed APK certificate differs from the exact selected keystore alias; nothing was published".into());
        }
        let (bytes, sha256) = hash_file(&mut signed, MAX_APK)?;
        let output = publish(
            &mut signed,
            Path::new(field(input, "destination")?),
            &json!({"bytes":bytes,"sha256":sha256}),
            || {
                if active(session, &prepared) {
                    Ok(())
                } else {
                    Err(
                        "Signing grant ended before output publication; staged signed APK retained"
                            .into(),
                    )
                }
            },
        )?;
        Ok(
            json!({"signed":true,"output":output,"packageName":prepared.payload["packageName"],"signerCertificateSha256":expected_certificate,"payloadUnchanged":true,"cryptographicSignatureVerified":true,"sourceKept":true,"installed":false,"uploaded":false,"retainedStaging":stage.path}),
        )
    })();
    result.map_err(|error: String| {
        format!(
            "{error}. Staging retained at {}; no existing artifact or keystore was overwritten.",
            stage.path.display()
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        root: PathBuf,
        sdk: PathBuf,
        jdk: PathBuf,
        input: Value,
    }
    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("spale-apk-signing-{}", crate::core::new_uuid()));
            let sdk = root.join("sdk");
            let jdk = root.join("jdk");
            for path in [
                sdk.join("build-tools/35.0.0/lib"),
                jdk.join("bin"),
                jdk.join("lib"),
                jdk.join("conf"),
                root.join("out"),
            ] {
                fs::create_dir_all(path).unwrap();
            }
            fs::write(
                jdk.join("bin/java.exe"),
                b"MZ synthetic fixture only; never executed",
            )
            .unwrap();
            fs::write(jdk.join("lib/modules"), b"synthetic JDK modules").unwrap();
            fs::write(jdk.join("conf/java.security"), b"synthetic config").unwrap();
            fs::write(jdk.join("release"), b"JAVA_VERSION=\"17.0.14\"\n").unwrap();
            fs::write(
                sdk.join("build-tools/35.0.0/source.properties"),
                b"Pkg.Revision=35.0.0\n",
            )
            .unwrap();
            let source = root.join("source.apk");
            apk::tests::apk(&source, false, b"synthetic dex");
            let key = root.join("fixture.keystore");
            fs::write(&key, b"synthetic private fixture bytes").unwrap();
            let input = json!({"path":source,"destination":root.join("out/new.apk"),"keystorePath":key,"keyAlias":"fixture-key","storeType":"JKS","buildToolsVersion":"35.0.0"});
            let fixture = Self {
                root,
                sdk,
                jdk,
                input,
            };
            fixture.jar("Manifest-Version: 1.0\n\n");
            fixture
        }
        fn jar(&self, manifest: &str) {
            let file = File::create(self.sdk.join("build-tools/35.0.0/lib/apksigner.jar")).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            zip.start_file(
                "META-INF/MANIFEST.MF",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
            zip.write_all(manifest.as_bytes()).unwrap();
            zip.finish().unwrap();
        }
        fn prepared(&self) -> Prepared {
            prepare_at(
                &self.input,
                &self.root.to_string_lossy(),
                "synthetic-account".into(),
                7,
                &self.sdk,
                &self.jdk,
            )
            .unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.root)
                .expect("remove exact disposable signing fixture after guards drop");
        }
    }
    #[test]
    fn automation_android_signing_exact_schema_never_accepts_secrets_or_commands() {
        let f = Fixture::new();
        exact("android_apk_sign_plan", &f.input).unwrap();
        for key in [
            "password",
            "storePassword",
            "keyPassword",
            "command",
            "environment",
            "javaHome",
        ] {
            let mut input = f.input.clone();
            input[key] = json!("never accepted");
            assert!(exact("android_apk_sign_plan", &input).is_err());
        }
        for (key, value) in [
            ("keyAlias", "-argument"),
            ("keyAlias", "line\nvalue"),
            ("storeType", "provider.Custom"),
            ("buildToolsVersion", "../35.0.0"),
            ("buildToolsVersion", "29.0.3"),
            ("path", "fixture.aab"),
        ] {
            let mut input = f.input.clone();
            input[key] = json!(value);
            assert!(exact("android_apk_sign_plan", &input).is_err());
        }
        let mut action = f.input.clone();
        action["expectedRevision"] = json!("a".repeat(64));
        exact("android_apk_sign", &action).unwrap();
        action["expectedRevision"] = json!("x".repeat(64));
        assert!(exact("android_apk_sign", &action).is_err());
    }
    #[test]
    fn automation_android_signing_review_pins_inputs_and_keeps_key_hash_private() {
        let f = Fixture::new();
        let prepared = f.prepared();
        let key_sha = digest(b"synthetic private fixture bytes");
        assert!(!prepared.review.to_string().contains(&key_sha));
        assert!(prepared.review["keystore"].get("sha256").is_none());
        assert_eq!(prepared.review["apk"]["packageName"], "example.app");
        assert!(OpenOptions::new()
            .write(true)
            .open(field(&f.input, "keystorePath").unwrap())
            .is_err());
        assert!(fs::rename(&f.jdk, f.root.join("moved-jdk")).is_err());
        let witness = prepared.review["keystore"]["privateWitness"].clone();
        let plan = prepared.review.clone();
        drop(prepared);
        assert_eq!(plan, f.prepared().review);
        fs::write(
            field(&f.input, "keystorePath").unwrap(),
            b"changed synthetic fixture bytes",
        )
        .unwrap();
        assert_ne!(witness, f.prepared().review["keystore"]["privateWitness"]);
    }
    #[test]
    fn automation_android_signing_runtime_rejects_classpath_and_malformed_jar_before_prompt() {
        let f = Fixture::new();
        f.jar("Manifest-Version: 1.0\nClass-Path: external.jar\n\n");
        assert!(runtime_at(&f.sdk, &f.jdk, "35.0.0").is_err());
        f.jar("Manifest-Version: 1.0\n\n");
        let path = f.sdk.join("build-tools/35.0.0/lib/apksigner.jar");
        let mut bytes = fs::read(&path).unwrap();
        let at = bytes.len() - 22;
        bytes[at + 8..at + 12].copy_from_slice(&[0xfe, 0xff, 0xfe, 0xff]);
        fs::write(path, bytes).unwrap();
        assert!(runtime_at(&f.sdk, &f.jdk, "35.0.0").is_err());
        f.jar("Manifest-Version: 1.0\n\n");
        fs::write(f.jdk.join("bin/java.exe"), b"not native").unwrap();
        assert!(runtime_at(&f.sdk, &f.jdk, "35.0.0").is_err());
    }
    #[test]
    fn automation_android_signing_cancel_and_revocation_never_yield_secret_input() {
        let f = Fixture::new();
        let p = f.prepared();
        assert!(collect(&p, || true, |_, _| Ok(None)).unwrap().is_none());
        assert!(collect(&p, || false, |_, _| panic!("revoked before prompt")).is_err());
        let mut checks = 0;
        let mut asked = 0;
        assert!(collect(
            &p,
            || {
                checks += 1;
                checks == 1
            },
            |_, _| {
                asked += 1;
                Ok(Some(SecretText("fixture-secret".into())))
            }
        )
        .is_err());
        assert_eq!(asked, 1);
        assert!(collect(
            &p,
            || true,
            |_, key| if key {
                Ok(None)
            } else {
                Ok(Some(SecretText("fixture-secret".into())))
            }
        )
        .unwrap()
        .is_none());
        let wire = collect(
            &p,
            || true,
            |_, key| {
                Ok(Some(SecretText(
                    if key { "key-fixture" } else { "store-fixture" }.into(),
                )))
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(wire.0, "store-fixture\nkey-fixture\n");
        assert!(secret(&[b'a' as u16, 10]).is_err());
        assert!(secret(&[0]).is_err());
        let mut data = [1u16, 2, 3];
        zero(&mut data);
        assert_eq!(data, [0, 0, 0]);
    }
    #[test]
    fn automation_android_signing_fixed_receiver_has_no_secret_or_inherited_environment() {
        let f = Fixture::new();
        let p = f.prepared();
        let stage = staging(&f.root).unwrap();
        let cmd = command(&p, &stage, false, Path::new(r"C:\Windows")).unwrap();
        assert_eq!(cmd.get_program(), f.jdk.join("bin/java.exe").as_os_str());
        let args: Vec<_> = cmd
            .get_args()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        assert!(args.windows(2).any(|a| a == ["--source", "17"]));
        assert!(args.contains(&"sign".to_string()));
        assert!(!args.iter().any(|s| s.contains("fixture-secret")
            || s.contains("-Pandroid")
            || s.contains("password")));
        let env: std::collections::BTreeMap<_, _> = cmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|s| s.to_string_lossy().into_owned()),
                )
            })
            .collect();
        for key in [
            "JAVA_TOOL_OPTIONS",
            "JDK_JAVA_OPTIONS",
            "_JAVA_OPTIONS",
            "CLASSPATH",
            "NODE_OPTIONS",
            "SPALE_AUTOMATION_TOKEN",
        ] {
            assert!(!env.contains_key(key));
        }
        assert_eq!(env.len(), 9);
        assert_eq!(env["JAVA_HOME"].as_deref(), f.jdk.to_str());
        assert!(OpenOptions::new()
            .write(true)
            .open(stage.path.join("SpaleApkSigner.java"))
            .is_err());
        assert!(fs::rename(&stage.output, stage.path.join("swapped.apk")).is_err());
        assert!(certificate(b"private error with secret").is_err());
        assert!(
            certificate(format!("SPALE_APK_CERT_SHA256:{}\nextra", "a".repeat(64)).as_bytes())
                .is_err()
        );
        assert_eq!(
            certificate(format!("SPALE_APK_CERT_SHA256:{}\n", "a".repeat(64)).as_bytes()).unwrap(),
            "a".repeat(64)
        );
    }
    #[test]
    fn automation_android_signing_nested_read_only_and_publication_denial_preserve_files() {
        let f = Fixture::new();
        let rows = json!([{"path":f.root,"level":"trusted"},{"path":f.root.join("out"),"level":"read-only"}]);
        assert!(crate::automation_teleport::execution_trusted(
            &f.root.to_string_lossy(),
            &rows
        ));
        assert!(!crate::automation_teleport::execution_trusted(
            &f.root.join("out").to_string_lossy(),
            &rows
        ));
        assert!(staging_trusted(&f.root.to_string_lossy(), &rows).is_ok());
        let staging_rows = json!([{"path":f.root,"level":"trusted"},{"path":f.root.join(".spalecontest"),"level":"read-only"}]);
        assert!(staging_trusted(&f.root.to_string_lossy(), &staging_rows).is_err());
        let source = f.root.join("verified.bin");
        fs::write(&source, b"verified fixture").unwrap();
        let mut file = open(&source, false, false, false, false).unwrap();
        let expected = json!({"bytes":16,"sha256":digest(b"verified fixture")});
        let dest = f.root.join("out/new.apk");
        let mut called = false;
        assert!(publish(&mut file, &dest, &expected, || {
            called = true;
            Err("revoked/nested read-only".into())
        })
        .is_err());
        assert!(called);
        assert!(!dest.exists());
        let wrong = json!({"bytes":16,"sha256":"0".repeat(64)});
        assert!(publish(&mut file, &dest, &wrong, || panic!(
            "hash mismatch must precede authorization"
        ))
        .is_err());
        assert!(!dest.exists());
        let output = publish(&mut file, &dest, &expected, || Ok(())).unwrap();
        assert_eq!(output["sha256"], expected["sha256"]);
        assert_eq!(fs::read(&dest).unwrap(), b"verified fixture");
        assert!(publish(&mut file, &dest, &expected, || Ok(())).is_err());
        assert_eq!(fs::read(&dest).unwrap(), b"verified fixture");
    }
}
