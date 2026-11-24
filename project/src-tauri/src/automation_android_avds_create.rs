use super::*;
use std::{
    collections::BTreeSet,
    process::Command,
    time::{Duration, Instant},
};
#[path = "automation_android_avds_create_metadata.rs"]
mod metadata;
const MAX_IMAGE: u64 = 16 * 1024 * 1024 * 1024;
const MAX_LIBRARY: u64 = 768 * 1024 * 1024;
const MAX_JDK: u64 = 2 * 1024 * 1024 * 1024;
const PHASE_SECONDS: u64 = 180;
const PROFILE_RESOURCES: [&str; 7] = [
    "devices",
    "nexus",
    "wear",
    "tv",
    "automotive",
    "desktop",
    "xr",
];

fn budget(start: Instant) -> Result<()> {
    if start.elapsed() > Duration::from_secs(PHASE_SECONDS) {
        Err("AVD snapshot/copy exceeded its 180-second phase limit; existing state was kept".into())
    } else {
        Ok(())
    }
}
fn image_parts(id: &str) -> Result<Vec<&str>> {
    let parts: Vec<_> = id.split(';').collect();
    if parts.len() != 4
        || parts[0] != "system-images"
        || !parts[1].starts_with("android-")
        || parts[1].len() <= 8
        || parts.iter().any(|p| {
            p.is_empty()
                || p.len() > 128
                || *p == "."
                || *p == ".."
                || !p
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return Err("Choose an exact installed system-image package ID".into());
    }
    Ok(parts)
}
fn hash_file(file: &mut File, limit: u64, start: Instant) -> Result<(u64, String)> {
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot seek reviewed file")?;
    let mut hash = Sha256::new();
    let mut count = 0u64;
    let mut buf = [0u8; 65536];
    loop {
        budget(start)?;
        let n = file
            .read(&mut buf)
            .map_err(|_| "Cannot read reviewed file")?;
        if n == 0 {
            break;
        }
        count = count.checked_add(n as u64).ok_or("AVD size overflow")?;
        if count > limit {
            return Err("AVD input exceeds its byte bound".into());
        }
        hash.update(&buf[..n]);
    }
    Ok((
        count,
        hash.finalize().iter().map(|b| format!("{b:02x}")).collect(),
    ))
}
struct Entry {
    relative: PathBuf,
    directory: bool,
    file: File,
    view: Value,
}
struct Tree {
    path: PathBuf,
    entries: Vec<Entry>,
    _parents: Vec<File>,
    view: Value,
}
impl Tree {
    fn read(path: &Path, max_entries: usize, max_bytes: u64, start: Instant) -> Result<Self> {
        local_absolute(path)?;
        let parents = crate::automation_browser::lock_directory(path)?;
        let root_identity = identity(parents.last().ok_or("Missing tree guard")?)?;
        let mut pending = vec![path.to_owned()];
        let mut entries = Vec::new();
        let mut count = 0u64;
        while let Some(dir) = pending.pop() {
            budget(start)?;
            let mut names = Vec::new();
            for item in fs::read_dir(&dir).map_err(|_| "Installed SDK/JDK directory unavailable")? {
                if entries.len() + names.len() >= max_entries {
                    return Err("Installed SDK/JDK input exceeds its entry bound".into());
                }
                names.push(
                    item.map_err(|_| "Installed SDK/JDK entry unavailable")?
                        .path(),
                );
            }
            names.sort();
            for item in names {
                let relative = item
                    .strip_prefix(path)
                    .map_err(|_| "SDK scope changed")?
                    .to_owned();
                let directory = fs::symlink_metadata(&item)
                    .map_err(|_| "SDK entry unavailable")?
                    .is_dir();
                let mut file = open(&item, directory, false, false, false)?;
                let mut view =
                    json!({"path":relative,"directory":directory,"identity":identity(&file)?});
                if directory {
                    pending.push(item)
                } else {
                    let (size, hash) =
                        hash_file(&mut file, max_bytes.saturating_sub(count), start)?;
                    count += size;
                    view["bytes"] = json!(size);
                    view["sha256"] = json!(hash);
                }
                entries.push(Entry {
                    relative,
                    directory,
                    file,
                    view,
                });
            }
        }
        entries.sort_by(|a, b| a.relative.cmp(&b.relative));
        let manifest: Vec<_> = entries.iter().map(|e| &e.view).collect();
        let view = json!({"path":path,"identity":root_identity,"entries":entries.len(),"bytes":count,"manifestSha256":revision(&json!(manifest))});
        Ok(Self {
            path: path.into(),
            entries,
            _parents: parents,
            view,
        })
    }
    fn entry(&mut self, relative: &str) -> Result<&mut Entry> {
        self.entries
            .iter_mut()
            .find(|e| e.relative == Path::new(relative) && !e.directory)
            .ok_or_else(|| format!("Installed SDK/JDK lacks required {relative}"))
    }
    fn content(&mut self, relative: &str, limit: u64) -> Result<Vec<u8>> {
        let file = &mut self.entry(relative)?.file;
        file.seek(SeekFrom::Start(0))
            .map_err(|_| "Cannot seek metadata")?;
        bytes(file, limit)
    }
}
fn safe_classpath(jar: &Path, entry: &str, library: &Path) -> Result<PathBuf> {
    let mut result = jar.parent().ok_or("JAR parent unavailable")?.to_owned();
    for part in entry.split('/') {
        match part {
            "." | "" => {}
            ".." => {
                if same_path(&result, library) || !result.pop() {
                    return Err("JAR classpath leaves the sealed SDK library".into());
                }
            }
            p => result.push(p),
        }
    }
    if !result.starts_with(library)
        || result
            .extension()
            .is_none_or(|e| e.to_string_lossy().to_ascii_lowercase() != "jar")
    {
        return Err("JAR classpath must reference a sealed library JAR".into());
    }
    Ok(result)
}
fn jar_metadata(tree: &mut Tree) -> Result<Vec<Value>> {
    let known: BTreeSet<_> = tree
        .entries
        .iter()
        .filter(|e| !e.directory)
        .map(|e| e.relative.clone())
        .collect();
    let mut profiles = BTreeMap::<String, Value>::new();
    let library = tree.path.clone();
    for entry in &mut tree.entries {
        if entry.directory
            || entry
                .relative
                .extension()
                .is_none_or(|s| s.to_string_lossy().to_ascii_lowercase() != "jar")
        {
            continue;
        }
        entry
            .file
            .seek(SeekFrom::Start(0))
            .map_err(|_| "Cannot seek SDK JAR")?;
        let mut archive =
            zip::ZipArchive::new(&mut entry.file).map_err(|_| "Installed SDK JAR is invalid")?;
        if archive.len() > 20000 {
            return Err("SDK JAR exceeds its entry bound".into());
        }
        let mut names = BTreeSet::new();
        for i in 0..archive.len() {
            let f = archive
                .by_index(i)
                .map_err(|_| "SDK JAR entry unavailable")?;
            if !names.insert(f.name().to_owned()) {
                return Err("SDK JAR has duplicate entries".into());
            }
        }
        if let Ok(mut manifest) = archive.by_name("META-INF/MANIFEST.MF") {
            if manifest.size() > 65536 {
                return Err("SDK JAR manifest exceeds 64 KiB".into());
            }
            let mut data = Vec::new();
            Read::by_ref(&mut manifest)
                .take(65537)
                .read_to_end(&mut data)
                .map_err(|_| "JAR manifest unavailable")?;
            for item in metadata::class_path(&data)? {
                let resolved = safe_classpath(&library.join(&entry.relative), &item, &library)?;
                if !known.contains(
                    resolved
                        .strip_prefix(&library)
                        .map_err(|_| "JAR dependency escaped library")?,
                ) {
                    return Err("JAR dependency is not present in the sealed SDK library".into());
                }
            }
        }
        for base in PROFILE_RESOURCES {
            let resource = format!("com/android/sdklib/devices/{base}.xml");
            if let Ok(mut file) = archive.by_name(&resource) {
                if file.size() > 2 * 1024 * 1024 {
                    return Err("SDK device profiles exceed 2 MiB".into());
                }
                let mut data = Vec::new();
                Read::by_ref(&mut file)
                    .take(2 * 1024 * 1024 + 1)
                    .read_to_end(&mut data)
                    .map_err(|_| "SDK profiles unavailable")?;
                merge_profiles(&mut profiles, metadata::profiles(&data)?)?;
            }
        }
    }
    Ok(profiles.into_values().collect())
}
fn merge_profiles(into: &mut BTreeMap<String, Value>, rows: Vec<Value>) -> Result<()> {
    for row in rows {
        let id = field(&row, "id")?.to_owned();
        if into.insert(id, row).is_some() {
            return Err("Installed device profile ID is ambiguous across SDK resources".into());
        }
    }
    if into.len() > 2048 {
        return Err("SDK profiles exceed their bounded catalogue".into());
    }
    Ok(())
}
fn profiles_from(library: &mut Tree, image: Option<&mut Tree>) -> Result<Vec<Value>> {
    let mut profiles = BTreeMap::new();
    merge_profiles(&mut profiles, jar_metadata(library)?)?;
    if let Some(image) = image {
        if image
            .entries
            .iter()
            .any(|e| e.relative == Path::new("devices.xml"))
        {
            merge_profiles(
                &mut profiles,
                metadata::profiles(&image.content("devices.xml", 2 * 1024 * 1024)?)?,
            )?;
        }
    }
    Ok(profiles.into_values().collect())
}

struct Home {
    path: PathBuf,
    roots: Vec<PathBuf>,
    missing: Vec<PathBuf>,
    _parents: Vec<File>,
    view: Value,
}
fn home(roots: &[PathBuf], name: Option<&str>) -> Result<Home> {
    let path = roots
        .first()
        .ok_or("No Android AVD home is configured")?
        .clone();
    local_absolute(&path)?;
    let mut missing = Vec::new();
    let mut existing = path.clone();
    while !existing
        .try_exists()
        .map_err(|_| "AVD home cannot be inspected")?
    {
        if missing.len() >= 8 {
            return Err("AVD home requires too many missing ancestors".into());
        }
        missing.push(existing.clone());
        existing = existing
            .parent()
            .ok_or("AVD home has no existing ancestor")?
            .to_owned();
    }
    missing.reverse();
    let parents = crate::automation_browser::lock_directory(&existing)?;
    let mut seen = BTreeSet::new();
    let mut locations = Vec::new();
    for root in roots {
        local_absolute(root)?;
        if !seen.insert(path_key(root)) {
            continue;
        }
        if let Some(name) = name {
            for suffix in ["ini", "avd"] {
                if root
                    .join(format!("{name}.{suffix}"))
                    .try_exists()
                    .map_err(|_| "AVD destination cannot be inspected")?
                {
                    return Err("An AVD registration or directory with this name already exists; choose another name".into());
                }
            }
        }
        locations.push(root.clone());
    }
    let view = json!({"path":path,"existingAncestor":existing,"ancestorIdentity":identity(parents.last().ok_or("AVD home guard unavailable")?)?,"missingDirectories":missing,"checkedHomes":locations});
    Ok(Home {
        path,
        roots: roots.to_vec(),
        missing,
        _parents: parents,
        view,
    })
}
fn installed_images(sdk: &Path) -> Result<Vec<Value>> {
    let base = sdk.join("system-images");
    if !base
        .try_exists()
        .map_err(|_| "Installed image directory unavailable")?
    {
        return Ok(Vec::new());
    }
    let _parents = crate::automation_browser::lock_directory(&base)?;
    let mut pending = vec![(base.clone(), 0)];
    let mut count = 0;
    let mut rows = Vec::new();
    while let Some((dir, depth)) = pending.pop() {
        for item in fs::read_dir(&dir).map_err(|_| "Installed images cannot be listed")? {
            count += 1;
            if count > 2048 {
                return Err("Installed image catalogue exceeds 2048 entries".into());
            }
            let item = item
                .map_err(|_| "Installed image entry unavailable")?
                .path();
            let _guard = open(&item, true, false, false, false)?;
            if depth < 2 {
                pending.push((item, depth + 1));
                continue;
            }
            let relative = item.strip_prefix(sdk).map_err(|_| "Image scope changed")?;
            let id = relative
                .iter()
                .map(|s| s.to_string_lossy())
                .collect::<Vec<_>>()
                .join(";");
            if image_parts(&id).is_err() {
                continue;
            }
            let _parents = crate::automation_browser::lock_directory(&item)?;
            let mut package = open(&item.join("package.xml"), false, false, false, false)?;
            if metadata::package_id(&bytes(&mut package, 1024 * 1024)?)? != id {
                return Err(
                    "Installed system-image package metadata disagrees with its location".into(),
                );
            }
            let parts=image_parts(&id)?;
            rows.push(json!({"id":id,"installed":true,"path":item,"apiLevel":parts[1].trim_start_matches("android-"),"tag":parts[2],"variant":parts[2],"abi":parts[3],"arch":parts[3]}));
        }
    }
    rows.sort_by_key(|row| row["id"].as_str().unwrap().to_owned());
    Ok(rows)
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
        .ok_or("Install or select a JDK through the normal Toolchain workflow first".into())
}
struct Inputs {
    sdk: PathBuf,
    jdk: PathBuf,
    library: Tree,
    image: Tree,
    runtime: Vec<Tree>,
    home: Home,
    profiles: Vec<Value>,
    view: Value,
}
fn inputs_at(
    input: &Value,
    sdk: &Path,
    jdk: &Path,
    roots: &[PathBuf],
    account: Option<i64>,
    generation: u64,
) -> Result<Inputs> {
    let start = Instant::now();
    let name = field(input, "name")?;
    if !name_ok(name) {
        return Err("Choose a valid new AVD name".into());
    }
    let package = field(input, "systemImage")?;
    let parts = image_parts(package)?;
    let profile = field(input, "deviceProfile")?;
    local_absolute(sdk)?;
    local_absolute(jdk)?;
    let mut library = Tree::read(
        &sdk.join("cmdline-tools/latest/lib"),
        4096,
        MAX_LIBRARY,
        start,
    )?;
    library.entry("avdmanager-classpath.jar")?;
    let image_path = parts.iter().fold(sdk.to_owned(), |p, c| p.join(c));
    let mut image = Tree::read(&image_path, 1024, MAX_IMAGE, start)?;
    let package_xml = image.content("package.xml", 1024 * 1024)?;
    if metadata::package_id(&package_xml)? != package {
        return Err("Installed image identity does not match the selected package".into());
    }
    let properties = String::from_utf8(image.content("source.properties", 65536)?)
        .map_err(|_| "Image properties must be UTF-8")?;
    let properties = ini(&properties)?;
    if properties
        .get("SystemImage.Abi")
        .is_none_or(|abi| abi != parts[3])
        || !image
            .entries
            .iter()
            .any(|e| e.relative == Path::new("system.img") && !e.directory)
    {
        return Err(
            "Selected image is incomplete or its ABI disagrees with the installed package".into(),
        );
    }
    let profiles = profiles_from(&mut library, Some(&mut image))?;
    let selected=profiles.iter().find(|row|row["id"]==profile).cloned().ok_or("Choose an exact nonnumeric profile ID bundled in the reviewed tools or selected image; host extras/user profiles are not imported")?;
    let mut runtime = Vec::new();
    for part in ["bin", "lib", "conf"] {
        let path = jdk.join(part);
        if part == "conf" && !path.exists() {
            continue;
        }
        runtime.push(Tree::read(&path, 8192, MAX_JDK, start)?);
    }
    runtime
        .first_mut()
        .ok_or("JDK bin unavailable")?
        .entry("java.exe")?;
    let home = home(roots, Some(name))?;
    let runtime_view: Vec<_> = runtime.iter().map(|t| &t.view).collect();
    let copied = library.view["bytes"].as_u64().unwrap() + image.view["bytes"].as_u64().unwrap();
    let mut view = json!({"name":name,"systemImage":package,"deviceProfile":selected,"sdk":sdk,"jdk":jdk,"home":home.view,"library":library.view,"image":image.view,"runtime":runtime_view,"account":account,"projectGeneration":generation,"temporaryCopyBytes":copied,"limits":{"imageBytes":MAX_IMAGE,"libraryBytes":MAX_LIBRARY,"phaseSeconds":PHASE_SECONDS,"sdkProcessSeconds":120},"effect":"Copy only the reviewed installed SDK library and selected image into a private staging SDK; run its fixed AvdManagerCli create operation with no force, download, shell, SD-card creation or emulator launch. Validate and publish a new AVD with no replacement. Failed staging is retained by name; successful staging copies are removed only by exact owned file identity.","scope":"OS-profile AVD registration shared by projects; SDK extras and personal device profiles are not imported","startsProcess":"Only the exact reviewed local Java/AvdManagerCli recipe"});
    view["revision"] = json!(revision(&view));
    Ok(Inputs {
        sdk: sdk.into(),
        jdk: jdk.into(),
        library,
        image,
        runtime,
        home,
        profiles,
        view,
    })
}
pub(super) fn preflight(name: &str, input: &Value) -> Result<Value> {
    let sdk = crate::androidsdk::sdk_root();
    if name=="android_system_images"{return Ok(json!(installed_images(&sdk)?))}
    if matches!(name,"android_avd_creation_options"|"android_device_profiles") {
        let start = Instant::now();
        let mut library = Tree::read(
            &sdk.join("cmdline-tools/latest/lib"),
            4096,
            MAX_LIBRARY,
            start,
        )?;
        let profiles = profiles_from(&mut library, None)?;
        if name=="android_device_profiles"{return Ok(json!(profiles))}
        return Ok(
            json!({"sdk":sdk,"installedImages":installed_images(&sdk)?,"deviceProfiles":profiles,"startsProcess":false,"downloads":false,"note":"Bundled tool profiles are shown; a selected image may additionally define exact profiles. User and SDK extras profiles are intentionally not imported."}),
        );
    }
    let snapshot = inputs_at(
        input,
        &sdk,
        &jdk_home()?,
        &crate::androidsdk::automation_avd_roots(),
        crate::data::current_user_id_existing()?,
        crate::lifetime::project_generation()?,
    )?;
    if name == "android_avd_create" && input["expectedRevision"] != snapshot.view["revision"] {
        return Err(
            "AVD creation inputs, destination, account or project changed; request a fresh plan"
                .into(),
        );
    }
    Ok(snapshot.view)
}

struct Owned {
    path: PathBuf,
    identity: Value,
    directory: bool,
    hash: Option<String>,
}
struct Stage {
    root: PathBuf,
    output: PathBuf,
    registry: PathBuf,
    owned: Vec<Owned>,
    guards: Vec<File>,
    progress: File,
}
fn new_owned_file(path: &Path) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .share_mode(1)
        .open(path)
        .map_err(|_| "A staging file already exists or cannot be created".into())
}
fn owned_dir(path: &Path, owned: &mut Vec<Owned>, guards: &mut Vec<File>) -> Result<()> {
    fs::create_dir(path).map_err(|_| "A staging directory appeared or could not be created")?;
    let guard = open(path, true, false, false, false)?;
    owned.push(Owned {
        path: path.into(),
        identity: identity(&guard)?,
        directory: true,
        hash: None,
    });
    guards.push(guard);
    Ok(())
}
impl Stage {
    fn new(home: &Home, name: &str, review: &Value) -> Result<Self> {
        let mut owned = Vec::new();
        let mut guards = Vec::new();
        for path in &home.missing {
            owned_dir(path, &mut Vec::new(), &mut guards)?;
        }
        let id = crate::core::new_uuid();
        let root = home.path.join(format!(".spale-avd-stage-{id}"));
        owned_dir(&root, &mut owned, &mut guards)?;
        for path in [
            "sdk",
            "sdk/cmdline-tools",
            "sdk/cmdline-tools/latest",
            "sdk/cmdline-tools/latest/lib",
            "user",
            "user/.android",
            "registry",
            "tmp",
        ] {
            owned_dir(&root.join(path), &mut owned, &mut guards)?;
        }
        let registry = root.join("registry");
        let output = home.path.join(format!("{name}.spale-pending-{id}.avd"));
        if output
            .try_exists()
            .map_err(|_| "Staging destination unavailable")?
        {
            return Err("Generated staging destination already exists".into());
        }
        let path = root.join("creation-progress.json");
        let mut progress = new_owned_file(&path)?;
        let body=serde_json::to_vec(&json!({"phase":"copy","copiedBytes":0,"reviewRevision":review["revision"],"pendingAvd":output})).unwrap();
        progress
            .write_all(&body)
            .and_then(|_| progress.sync_all())
            .map_err(|_| "Cannot save staging receipt")?;
        owned.push(Owned {
            path,
            identity: identity(&progress)?,
            directory: false,
            hash: None,
        });
        Ok(Self {
            root,
            output,
            registry,
            owned,
            guards,
            progress,
        })
    }
    fn status(&mut self, phase: &str, copied: u64) -> Result<()> {
        let body = serde_json::to_vec(
            &json!({"phase":phase,"copiedBytes":copied,"pendingAvd":self.output}),
        )
        .unwrap();
        self.progress
            .seek(SeekFrom::Start(0))
            .and_then(|_| self.progress.write_all(&body))
            .and_then(|_| self.progress.set_len(body.len() as u64))
            .and_then(|_| self.progress.sync_all())
            .map_err(|_| "Cannot update AVD staging progress".into())
    }
    fn copy(
        &mut self,
        tree: &mut Tree,
        destination: &Path,
        start: Instant,
        copied: &mut u64,
    ) -> Result<()> {
        for entry in &mut tree.entries {
            budget(start)?;
            let target = destination.join(&entry.relative);
            if entry.directory {
                owned_dir(&target, &mut self.owned, &mut self.guards)?;
                continue;
            }
            let mut output = new_owned_file(&target)?;
            let id = identity(&output)?;
            entry
                .file
                .seek(SeekFrom::Start(0))
                .map_err(|_| "Cannot seek reviewed input")?;
            let mut hash = Sha256::new();
            let mut count = 0u64;
            let mut buf = [0u8; 65536];
            loop {
                budget(start)?;
                let n = entry
                    .file
                    .read(&mut buf)
                    .map_err(|_| "Cannot read reviewed input")?;
                if n == 0 {
                    break;
                }
                count += n as u64;
                if count > entry.view["bytes"].as_u64().unwrap() {
                    return Err("Reviewed input grew during copying".into());
                }
                output
                    .write_all(&buf[..n])
                    .map_err(|_| "Staging copy could not be written; check free disk space")?;
                hash.update(&buf[..n]);
            }
            output.sync_all().map_err(|_| "Cannot sync staged input")?;
            let hash: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
            if json!(count) != entry.view["bytes"] || json!(&hash) != entry.view["sha256"] {
                return Err("Reviewed input changed during copying".into());
            }
            *copied += count;
            self.owned.push(Owned {
                path: target,
                identity: id,
                directory: false,
                hash: Some(hash),
            });
            self.guards.push(output);
            self.status("copy", *copied)?;
        }
        Ok(())
    }
}
fn windows_directory() -> Result<PathBuf> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetWindowsDirectoryW(buffer: *mut u16, size: u32) -> u32;
    }
    let mut buf = [0u16; 32768];
    let n = unsafe { GetWindowsDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    if n == 0 || n >= buf.len() {
        return Err("Windows directory cannot be resolved".into());
    }
    let path = PathBuf::from(
        String::from_utf16(&buf[..n]).map_err(|_| "Windows directory is not Unicode")?,
    );
    local_absolute(&path)?;
    Ok(path)
}
fn command(jdk: &Path, stage: &Stage, args: &[String], windows: &Path) -> Result<Command> {
    use std::os::windows::process::CommandExt;
    let sdk = stage.root.join("sdk");
    let user = stage.root.join("user");
    let android = user.join(".android");
    let temp = stage.root.join("tmp");
    let tools = sdk.join("cmdline-tools/latest");
    let mut cmd = Command::new(jdk.join("bin/java.exe"));
    cmd.env_clear()
        .current_dir(&stage.root)
        .creation_flags(0x08000000);
    for (key, value) in [
        ("JAVA_HOME", jdk.to_owned()),
        ("SystemRoot", windows.to_owned()),
        ("WINDIR", windows.to_owned()),
        ("USERPROFILE", user.clone()),
        ("HOME", user.clone()),
        ("ANDROID_SDK_HOME", user.clone()),
        ("ANDROID_USER_HOME", android.clone()),
        ("ANDROID_EMULATOR_HOME", android),
        ("ANDROID_AVD_HOME", stage.registry.clone()),
        ("ANDROID_HOME", sdk.clone()),
        ("ANDROID_SDK_ROOT", sdk),
        ("TEMP", temp.clone()),
        ("TMP", temp.clone()),
    ] {
        cmd.env(key, value);
    }
    cmd.env(
        "PATH",
        std::env::join_paths([jdk.join("bin"), windows.join("System32")])
            .map_err(|_| "Invalid fixed Java path")?,
    )
    .env("NoDefaultCurrentDirectoryInExePath", "1");
    cmd.args([
        format!("-Dcom.android.sdkmanager.toolsdir={}", tools.display()),
        format!("-Duser.home={}", user.display()),
        format!("-Djava.io.tmpdir={}", temp.display()),
        "-Dfile.encoding=UTF-8".into(),
        "-Djavax.xml.accessExternalDTD=".into(),
        "-Djavax.xml.accessExternalSchema=".into(),
        "-cp".into(),
        tools
            .join("lib/avdmanager-classpath.jar")
            .to_string_lossy()
            .into_owned(),
        "com.android.sdklib.tool.AvdManagerCli".into(),
    ])
    .args(args);
    Ok(cmd)
}
fn create_args(input: &Value, stage: &Stage) -> Result<Vec<String>> {
    Ok(vec![
        "create".into(),
        "avd".into(),
        "-n".into(),
        field(input, "name")?.into(),
        "-k".into(),
        field(input, "systemImage")?.into(),
        "--device".into(),
        field(input, "deviceProfile")?.into(),
        "-p".into(),
        stage.output.to_string_lossy().into_owned(),
    ])
}
fn run_sdk(cmd: Command, generation: u64) -> Result<String> {
    let output = crate::managed_process::run_for_project(
        cmd,
        Some("no\n"),
        None,
        Duration::from_secs(120),
        1024 * 1024,
        generation,
    )?;
    if output.code != Some(0) {
        return Err(format!(
            "The reviewed SDK command failed: {}",
            String::from_utf8_lossy(&output.stderr)
                .chars()
                .take(600)
                .collect::<String>()
        ));
    }
    String::from_utf8(output.stdout).map_err(|_| "SDK response is not UTF-8".into())
}
fn verify_staged_sdk(stage: &Stage) -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let start = Instant::now();
    let sdk = stage.root.join("sdk");
    let expected: BTreeMap<_, _> = stage
        .owned
        .iter()
        .filter(|o| o.path.starts_with(&sdk) && o.path != sdk)
        .map(|o| (o.path.clone(), o))
        .collect();
    let mut seen = BTreeSet::new();
    let mut pending = vec![sdk];
    while let Some(dir) = pending.pop() {
        for item in fs::read_dir(&dir).map_err(|_| "Staged SDK namespace unavailable")? {
            budget(start)?;
            let path = item.map_err(|_| "Staged SDK entry unavailable")?.path();
            let entry = expected
                .get(&path)
                .ok_or("An unreviewed input appeared in the isolated SDK")?;
            if !seen.insert(path.clone()) {
                return Err("Staged SDK namespace is ambiguous".into());
            }
            let mut file = OpenOptions::new()
                .read(true)
                .share_mode(3)
                .custom_flags(0x00200000 | if entry.directory { 0x02000000 } else { 0 })
                .open(&path)
                .map_err(|_| "Staged SDK is busy or unavailable")?;
            if identity(&file)? != entry.identity {
                return Err("Staged SDK identity changed".into());
            }
            if entry.directory {
                pending.push(path)
            } else if entry.hash.as_ref() != Some(&hash_file(&mut file, MAX_IMAGE, start)?.1) {
                return Err("Staged SDK bytes changed before publication".into());
            }
        }
    }
    if seen.len() != expected.len() {
        return Err("Staged SDK lost a reviewed input".into());
    }
    Ok(())
}

const TEXT_KEYS: &[&str] = &[
    "AvdId",
    "avd.id",
    "avd.name",
    "avd.ini.displayname",
    "avd.ini.encoding",
    "abi.type",
    "tag.id",
    "tag.display",
    "tag.ids",
    "tag.displaynames",
    "hw.device.name",
    "hw.device.manufacturer",
    "hw.device.hash2",
    "hw.cpu.arch",
    "hw.cpu.model",
    "hw.gpu.mode",
    "hw.keyboard.charmap",
    "hw.initialOrientation",
    "hw.camera.front",
    "hw.camera.back",
    "skin.name",
    "runtime.network.latency",
    "runtime.network.speed",
    "disk.dataPartition.size",
    "disk.cachePartition.size",
    "sdcard.size",
    "vm.heapSize",
];
const BOOL_KEYS: &[&str] = &[
    "PlayStore.enabled",
    "showDeviceFrame",
    "skin.dynamic",
    "fastboot.forceChosenSnapshotBoot",
    "fastboot.forceColdBoot",
    "fastboot.forceFastBoot",
    "firstboot.bootFromDownloadableSnapshot",
    "firstboot.bootFromLocalSnapshot",
    "firstboot.saveToLocalSnapshot",
    "test.delayAdbTillBootComplete",
    "test.monitorAdb",
    "test.quitAfterBootTime",
];
const PATH_KEYS: &[&str] = &[
    "kernel.path",
    "disk.ramdisk.path",
    "disk.systemPartition.path",
    "disk.systemPartition.initPath",
    "disk.vendorPartition.path",
    "disk.vendorPartition.initPath",
    "disk.dataPartition.path",
    "disk.dataPartition.initPath",
    "disk.cachePartition.path",
    "disk.encryptionKeyPartition.path",
    "disk.snapStorage.path",
    "hw.sdCard.path",
    "hw.logcatOutput.path",
    "firstboot.downloaded.path",
    "firstboot.local.path",
    "sdcard.path",
    "skin.path",
    "skin.path.backup",
    "fastboot.chosenSnapshotFile",
    "display.settings.xml",
];
fn safe_scalar(value: &str) -> bool {
    matches!(
        value,
        "yes" | "no" | "true" | "false" | "on" | "off" | "auto" | "none" | ""
    ) || (!value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || b"., -+KMGkmg".contains(&b)))
}
fn relative_under(path: &Path, base: &Path) -> Option<PathBuf> {
    path.strip_prefix(base)
        .ok()
        .filter(|r| {
            !r.components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        })
        .map(Path::to_owned)
}
fn checked_config(
    body: &str,
    input: &Value,
    stage: &Stage,
    source_image: &Path,
    final_avd: &Path,
) -> Result<String> {
    let mut config = ini(body)?;
    let name = field(input, "name")?;
    let parts = image_parts(field(input, "systemImage")?)?;
    let profile = field(input, "deviceProfile")?;
    if config
        .get("AvdId")
        .or_else(|| config.get("avd.id"))
        .map(String::as_str)
        != Some(name)
        || config.get("abi.type").map(String::as_str) != Some(parts[3])
        || config.get("hw.device.name").map(String::as_str) != Some(profile)
    {
        return Err("Generated AVD does not match the reviewed name, ABI and exact profile".into());
    }
    let stage_sdk = stage.root.join("sdk");
    let stage_image = parts.iter().fold(stage_sdk.clone(), |p, c| p.join(c));
    let image_value = config
        .get("image.sysdir.1")
        .ok_or("Generated AVD has no selected image")?;
    let image_path = PathBuf::from(image_value);
    let resolved = if image_path.is_absolute() {
        image_path
    } else {
        stage_sdk.join(image_path)
    };
    if !same_path(&resolved, &stage_image) {
        return Err("SDK selected an unreviewed system-image path".into());
    }
    config.insert(
        "image.sysdir.1".into(),
        format!("{}{}", source_image.display(), std::path::MAIN_SEPARATOR),
    );
    for (key, value) in &mut config {
        if key == "image.sysdir.1" {
            continue;
        }
        if PATH_KEYS.contains(&key.as_str()) {
            if value.is_empty() || matches!(value.as_str(), "_no_skin" | "<temp>" | "<init>") {
                continue;
            }
            let path = PathBuf::from(&*value);
            if path
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
                || value.starts_with(r"\\")
                || value.contains("://")
            {
                return Err(format!(
                    "Generated {key} contains an unsupported external path"
                ));
            }
            let absolute = if path.is_absolute() {
                path
            } else {
                stage.output.join(path)
            };
            let (old, new) = if let Some(rel) = relative_under(&absolute, &stage.output) {
                (absolute.clone(), final_avd.join(rel))
            } else if let Some(rel) = relative_under(&absolute, &stage_image) {
                (absolute.clone(), source_image.join(rel))
            } else {
                return Err(format!(
                    "Generated {key} leaves the staged AVD or selected image"
                ));
            };
            let meta = fs::symlink_metadata(&old)
                .map_err(|_| format!("Generated {key} names a missing staged asset"))?;
            use std::os::windows::fs::OpenOptionsExt;
            let guard = OpenOptions::new()
                .read(true)
                .share_mode(3)
                .custom_flags(0x00200000 | if meta.is_dir() { 0x02000000 } else { 0 })
                .open(&old)
                .map_err(|_| "Generated path asset is busy")?;
            identity(&guard)?;
            *value = new.to_string_lossy().into_owned();
            continue;
        }
        if value.contains(['\\', '/', '\0']) || value.contains("://") {
            return Err(format!(
                "Generated AVD field {key} contains an unreviewed path"
            ));
        }
        if TEXT_KEYS.contains(&key.as_str()) {
            if value.len() > 512 || value.chars().any(char::is_control) {
                return Err("Generated AVD text field exceeds its bound".into());
            }
            if matches!(key.as_str(), "hw.camera.front" | "hw.camera.back")
                && !matches!(value.as_str(), "none" | "emulated" | "virtualscene")
            {
                return Err("Generated AVD requested host camera input; use an explicitly reviewed device configuration workflow".into());
            }
            continue;
        }
        if BOOL_KEYS.contains(&key.as_str())
            || (key.starts_with("hw.")
                && !key.to_ascii_lowercase().contains("path")
                && !key.to_ascii_lowercase().contains("file")
                && !key.to_ascii_lowercase().contains("command")
                && !key.to_ascii_lowercase().contains("shell"))
        {
            if safe_scalar(value) {
                continue;
            }
        }
        return Err(format!("Generated AVD field {key} has no supported typed configuration contract; staging was retained"));
    }
    Ok(config
        .into_iter()
        .map(|(k, v)| format!("{k}={v}\n"))
        .collect())
}
fn stage_output(
    stage: &Stage,
    input: &Value,
    image: &Path,
    home: &Path,
) -> Result<(File, Value, String)> {
    let name = field(input, "name")?;
    let root = open(&stage.output, true, false, false, true)?;
    let (entries, guards) = inventory(
        &stage.output,
        false,
        true,
        128,
        MAX_IMAGE + 16 * 1024 * 1024,
    )?;
    drop(guards);
    if entries.iter().any(|e| {
        e["kind"] != "file"
            || !matches!(
                e["path"].as_str(),
                Some("config.ini" | "userdata.img" | "userdata-qemu.img" | "encryptionkey.img")
            )
    }) {
        return Err("SDK generated an unexpected file or folder; staged AVD was retained".into());
    }
    let mut registration = open(
        &stage.registry.join(format!("{name}.ini")),
        false,
        false,
        false,
        false,
    )?;
    let map = ini(&text(&mut registration, 65536)?)?;
    if map.keys().any(|k| {
        !matches!(
            k.as_str(),
            "avd.ini.encoding" | "path" | "path.rel" | "target"
        )
    }) || !map
        .get("path")
        .is_some_and(|p| same_path(Path::new(p), &stage.output))
    {
        return Err("SDK registration points outside the exact staging AVD".into());
    }
    let target = image_parts(field(input, "systemImage")?)?[1];
    if map.get("target").map(String::as_str) != Some(target) {
        return Err("SDK registration target differs from the reviewed installed image".into());
    }
    let config_path = stage.output.join("config.ini");
    let mut config = open(&config_path, false, true, true, false)?;
    let old = text(&mut config, 1024 * 1024)?;
    let updated = checked_config(&old, input, stage, image, &home.join(format!("{name}.avd")))?;
    config
        .seek(SeekFrom::Start(0))
        .and_then(|_| config.write_all(updated.as_bytes()))
        .and_then(|_| config.set_len(updated.len() as u64))
        .and_then(|_| config.sync_all())
        .map_err(|_| "Could not finalize staged AVD config")?;
    drop(config);
    let (entries, guards) = inventory(
        &stage.output,
        false,
        true,
        128,
        MAX_IMAGE + 16 * 1024 * 1024,
    )?;
    drop(guards);
    Ok((
        root,
        json!(entries),
        format!(
            "avd.ini.encoding=UTF-8\npath={}\ntarget={target}\n",
            home.join(format!("{name}.avd")).display()
        ),
    ))
}
fn publish(
    stage: &Stage,
    input: &Value,
    home: &Path,
    root: &File,
    manifest: &Value,
    index_text: &str,
) -> Result<Value> {
    use std::os::windows::fs::OpenOptionsExt;
    let name = field(input, "name")?;
    let destination = home.join(format!("{name}.avd"));
    let registration = home.join(format!("{name}.ini"));
    let pending = home.join(format!(
        "{name}.spale-pending-{}.ini",
        crate::core::new_uuid()
    ));
    let mut index = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .access_mode(0xc0010000)
        .share_mode(0)
        .open(&pending)
        .map_err(|_| "Cannot create private AVD registration")?;
    index
        .write_all(index_text.as_bytes())
        .and_then(|_| index.sync_all())
        .map_err(|_| "Cannot save private AVD registration")?;
    if let Err(error) = rename_held(root, destination.file_name().unwrap()) {
        return Err(format!(
            "{error}; pending registration retained at {}",
            pending.display()
        ));
    }
    let verified = inventory(&destination, false, true, 128, MAX_IMAGE + 16 * 1024 * 1024)
        .and_then(|(entries, guards)| {
            drop(guards);
            if json!(entries) == *manifest {
                Ok(())
            } else {
                Err("Staged AVD changed during publication".into())
            }
        })
        .and_then(|_| rename_held(&index, registration.file_name().unwrap()));
    if let Err(error) = verified {
        let rolled_back = rename_held(root, stage.output.file_name().unwrap()).is_ok();
        return Err(format!("{error}; {}. Pending registration retained at {}. Existing destinations were never replaced",if rolled_back{format!("AVD returned to {}",stage.output.display())}else{format!("AVD directory retained at {}",destination.display())},pending.display()));
    }
    Ok(
        json!({"created":true,"name":name,"path":destination,"registration":registration,"startedEmulator":false,"downloadedSoftware":false,"replacedExisting":false}),
    )
}
fn cleanup_owned(mut stage: Stage) -> bool {
    let progress_id = identity(&stage.progress).ok();
    if let Ok((_, hash)) = hash_file(&mut stage.progress, 1024 * 1024, Instant::now()) {
        if let Some(item) = stage
            .owned
            .iter_mut()
            .find(|o| Some(&o.identity) == progress_id.as_ref())
        {
            item.hash = Some(hash);
        }
    }
    let Stage {
        owned,
        guards,
        progress,
        ..
    } = stage;
    drop(progress);
    drop(guards);
    let mut all_removed = true;
    for entry in owned.iter().rev() {
        let attempt = (|| {
            let _parents = crate::automation_browser::lock_directory(
                entry
                    .path
                    .parent()
                    .ok_or("Owned staging parent unavailable")?,
            )?;
            let mut file = open(&entry.path, entry.directory, true, false, true)?;
            if identity(&file)? != entry.identity {
                return Err("Staging ownership changed".into());
            }
            if !entry.directory {
                if entry.hash.as_ref() != Some(&hash_file(&mut file, MAX_IMAGE, Instant::now())?.1)
                {
                    return Err("Staging bytes changed; preserve concurrent work".into());
                }
            }
            use std::os::windows::io::AsRawHandle;
            use windows::Win32::{
                Foundation::HANDLE,
                Storage::FileSystem::{
                    FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
                },
            };
            let disposition = FILE_DISPOSITION_INFO {
                DeleteFile: true.into(),
            };
            unsafe {
                SetFileInformationByHandle(
                    HANDLE(file.as_raw_handle()),
                    FileDispositionInfo,
                    &disposition as *const _ as *const std::ffi::c_void,
                    std::mem::size_of_val(&disposition) as u32,
                )
            }
            .map_err(|_| "Staging item retained because it is in use or not empty")?;
            Ok::<_, String>(())
        })();
        all_removed &= attempt.is_ok();
    }
    all_removed
}
fn build_staged(
    mut snapshot: Inputs,
    input: &Value,
    mut run: impl FnMut(Command) -> Result<String>,
    windows: &Path,
    mut finish: impl FnMut(&Stage, &File, &Value, &str) -> Result<Value>,
) -> Result<Value> {
    let start = Instant::now();
    let mut stage = Stage::new(&snapshot.home, field(input, "name")?, &snapshot.view)?;
    let stage_path = stage.root.clone();
    let result: Result<Value> = (|| {
        let mut copied = 0;
        let library = stage.root.join("sdk/cmdline-tools/latest/lib");
        stage.copy(&mut snapshot.library, &library, start, &mut copied)?;
        let image_relative = snapshot
            .image
            .path
            .strip_prefix(&snapshot.sdk)
            .map_err(|_| "Image is outside selected SDK")?;
        let mut destination = stage.root.join("sdk");
        for part in image_relative.components() {
            destination.push(part);
            owned_dir(&destination, &mut stage.owned, &mut stage.guards)?;
        }
        stage.copy(&mut snapshot.image, &destination, start, &mut copied)?;
        stage.status("sdk-create", copied)?;
        run(command(
            &snapshot.jdk,
            &stage,
            &create_args(input, &stage)?,
            windows,
        )?)?;
        stage.status("validate", copied)?;
        verify_staged_sdk(&stage)?;
        let (root, manifest, index) =
            stage_output(&stage, input, &snapshot.image.path, &snapshot.home.path)?;
        let mut result = finish(&stage, &root, &manifest, &index)?;
        drop(root);
        result["temporaryCopyBytes"] = json!(copied);
        Ok(result)
    })();
    match result{Ok(mut value)=>{let cleaned=cleanup_owned(stage);value["stagingRemoved"]=json!(cleaned);if !cleaned{value["stagingRetainedAt"]=json!(stage_path)}Ok(value)},Err(error)=>Err(format!("{error}. Creation staging retained at {}; pending AVD at {}. No existing AVD was replaced",stage.root.display(),stage.output.display()))}
}

#[cfg(all(test, windows))]
#[path = "automation_android_avds_create_tests.rs"]
mod tests;
pub(super) fn execute(
    input: &Value,
    review: &Value,
    terminals: &crate::term::Terminals,
) -> Result<Value> {
    let account = crate::data::current_user_id_existing()?;
    let generation = crate::lifetime::project_generation()?;
    let snapshot = inputs_at(
        input,
        &crate::androidsdk::sdk_root(),
        &jdk_home()?,
        &crate::androidsdk::automation_avd_roots(),
        account,
        generation,
    )?;
    if snapshot.view != *review || input["expectedRevision"] != snapshot.view["revision"] {
        return Err("Reviewed AVD creation inputs changed before execution".into());
    }
    crate::lifetime::with_idle_project_at(generation, || {
        if !terminals.list().as_array().is_some_and(Vec::is_empty) {
            return Err(
                "Retained terminals still own work; close them explicitly before AVD creation"
                    .into(),
            );
        }
        no_live_emulators()
    })?;
    let home_path = snapshot.home.path.clone();
    let roots = snapshot.home.roots.clone();
    let name = field(input, "name")?.to_owned();
    let windows = windows_directory()?;
    build_staged(
        snapshot,
        input,
        |cmd| run_sdk(cmd, generation),
        &windows,
        |stage, root, manifest, index| {
            crate::lifetime::with_idle_project_at(generation, || {
                if crate::data::current_user_id_existing()? != account {
                    return Err("App account changed during AVD staging".into());
                }
                if !terminals.list().as_array().is_some_and(Vec::is_empty) {
                    return Err(
                        "New terminal work appeared during AVD staging; publication was refused"
                            .into(),
                    );
                }
                no_live_emulators()?;
                let _current = home(&roots, Some(&name))?;
                publish(stage, input, &home_path, root, manifest, index)
            })
        },
    )
}
