use crate::automation_android_avds::{
    bytes, field, identity, ini, inventory, local_absolute, no_live_emulators, open, path_key,
    revision, sha,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
#[path = "automation_android_install_archive.rs"]
mod archive;
#[path = "automation_android_install_metadata.rs"]
mod metadata;
type Result<T> = std::result::Result<T, String>;
const TTL: i64 = 30 * 60 * 1000;
const MAX_PACKAGES: usize = 16;
#[derive(Clone, PartialEq)]
struct Scope {
    account: Option<i64>,
    generation: u64,
    root: String,
    sdk: PathBuf,
}
impl Scope {
    fn current(root: &str) -> Result<Self> {
        let sdk = crate::androidsdk::sdk_root();
        local_absolute(&sdk)?;
        Ok(Self {
            account: crate::data::current_user_id_existing()?,
            generation: crate::lifetime::project_generation()?,
            root: path_key(Path::new(root)),
            sdk,
        })
    }
    fn value(&self) -> Value {
        json!({"account":self.account,"projectGeneration":self.generation,"projectRoot":self.root,"sdk":self.sdk})
    }
}
struct Catalogue {
    id: String,
    scope: Scope,
    source: String,
    at: i64,
    rows: Vec<Value>,
    digest: String,
}
struct Staged {
    root: PathBuf,
    packages: Vec<StagedPackage>,
    _parents: Vec<File>,
    _root: File,
}
struct StagedPackage {
    row: Value,
    path: PathBuf,
    source_identity: Value,
    manifest: Value,
    _archive: archive::StagedArchive,
    _metadata_guards: Vec<File>,
}
struct Plan {
    scope: Scope,
    id: String,
    at: i64,
    packages: Vec<Value>,
    installed: Vec<Value>,
    targets: Value,
    accepted: bool,
    staged: Option<Staged>,
    published: Option<Value>,
}
#[derive(Default)]
struct Cache {
    catalogues: BTreeMap<String, Arc<Catalogue>>,
    plans: BTreeMap<String, Arc<Mutex<Plan>>>,
}
fn cache() -> &'static Mutex<Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    CACHE.get_or_init(Mutex::default)
}
fn now() -> i64 {
    crate::core::now_ms()
}
fn prune(cache: &mut Cache, scope: &Scope) {
    let cutoff = now() - TTL;
    cache
        .catalogues
        .retain(|_, v| v.scope == *scope && v.at >= cutoff);
    cache.plans.retain(|_, p| match p.try_lock() {
        Ok(p) => p.scope == *scope && p.at >= cutoff,
        Err(std::sync::TryLockError::WouldBlock) => true,
        Err(_) => false,
    });
}
fn sources(source: &str) -> Result<Vec<String>> {
    let base = match source {
        "sdk" => "https://dl.google.com/android/repository/".to_owned(),
        "google_apis" | "google_apis_playstore" | "android" => {
            format!("https://dl.google.com/android/repository/sys-img/{source}/")
        }
        _ => return Err("Choose a fixed Android vendor catalogue source".into()),
    };
    let prefix = if source == "sdk" {
        "repository2"
    } else {
        "sys-img2"
    };
    Ok((1..=4)
        .rev()
        .map(|version| format!("{base}{prefix}-{version}.xml"))
        .collect())
}
fn catalogue_view(c: &Catalogue) -> Value {
    let rows:Vec<_>=c.rows.iter().map(|r|json!({"key":r["key"],"id":r["id"],"revision":r["revision"],"label":r["label"],"archive":r["archive"],"dependencies":r["dependencies"],"licence":{"id":r["licence"]["id"],"sha256":r["licence"]["sha256"]}})).collect();
    json!({"catalogueId":c.id,"source":c.source,"metadataSha256":c.digest,"packages":rows,"expiresAfterMinutes":30,"startsProcess":false})
}
fn fetch_catalogue(scope: &Scope, source: &str) -> Result<Value> {
    let urls = sources(source)?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(30)))
        .build()
        .into();
    let mut found = None;
    for url in urls {
        let mut response = match agent.get(&url).call() {
            Ok(r) => r,
            Err(ureq::Error::StatusCode(404)) => continue,
            Err(error) => {
                return Err(format!(
                    "The fixed Android metadata request failed: {error}"
                ))
            }
        };
        if response.status() != 200 {
            return Err("Android metadata endpoint returned an unexpected status".into());
        }
        let mut body = Vec::new();
        response
            .body_mut()
            .as_reader()
            .take(4 * 1024 * 1024 + 1)
            .read_to_end(&mut body)
            .map_err(|_| "Android metadata could not be read")?;
        if body.len() > 4 * 1024 * 1024 {
            return Err("Android metadata exceeds 4 MiB".into());
        }
        let rows = metadata::parse(&body, source)?;
        if serde_json::to_vec(&rows)
            .map_err(|_| "Cannot measure parsed metadata")?
            .len()
            > 16 * 1024 * 1024
        {
            return Err("Parsed Android metadata exceeds its memory bound".into());
        }
        let digest = sha(&body);
        let id = revision(&json!([scope.value(), source, digest]));
        found = Some(Catalogue {
            id,
            scope: scope.clone(),
            source: source.into(),
            at: now(),
            rows,
            digest,
        });
        break;
    }
    let catalogue = Arc::new(found.ok_or("No supported Android repository schema was available")?);
    let view = catalogue_view(&catalogue);
    let mut cache = cache().lock().unwrap();
    prune(&mut cache, scope);
    if cache.catalogues.len() >= 4 && !cache.catalogues.contains_key(&catalogue.id) {
        let key = cache
            .catalogues
            .iter()
            .min_by_key(|(_, v)| v.at)
            .map(|(k, _)| k.clone())
            .unwrap();
        cache.catalogues.remove(&key);
    }
    cache.catalogues.insert(catalogue.id.clone(), catalogue);
    Ok(view)
}
fn version(value: &str) -> Result<Vec<u64>> {
    let out: Option<Vec<_>> = value
        .split('.')
        .map(|n| {
            if n.is_empty() || n.len() > 10 {
                None
            } else {
                n.parse::<u64>().ok()
            }
        })
        .collect();
    let mut out = out
        .filter(|v| !v.is_empty() && v.len() <= 4)
        .ok_or("Unsupported exact Android package revision")?;
    out.resize(4, 0);
    Ok(out)
}
fn destination(sdk: &Path, id: &str) -> Result<PathBuf> {
    let parts: Vec<_> = id.split(';').collect();
    if parts.is_empty()
        || parts.iter().any(|p| {
            p.is_empty()
                || matches!(*p, "." | "..")
                || p.ends_with('.')
                || !p
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return Err("Unsupported Android package ID".into());
    }
    let path = match parts.as_slice() {
        ["cmdline-tools", _] => sdk.join("cmdline-tools/latest"),
        ["platform-tools"] => sdk.join("platform-tools"),
        ["emulator"] => sdk.join("emulator"),
        ["build-tools", v] => sdk.join("build-tools").join(v),
        ["platforms", v] if v.starts_with("android-") => sdk.join("platforms").join(v),
        ["extras", "google", "usb_driver"] => sdk.join("extras/google/usb_driver"),
        ["system-images", api, tag, abi] if api.starts_with("android-") => {
            sdk.join("system-images").join(api).join(tag).join(abi)
        }
        _ => return Err("Package has no closed installation layout".into()),
    };
    local_absolute(&path)?;
    Ok(path)
}
fn target_view(path: &Path) -> Result<Value> {
    let mut existing = path.to_owned();
    let mut missing = Vec::new();
    while !existing
        .try_exists()
        .map_err(|_| "Package destination cannot be inspected")?
    {
        if missing.len() >= 12 {
            return Err("Package destination has too many missing ancestors".into());
        }
        missing.push(existing.clone());
        existing = existing
            .parent()
            .ok_or("Package destination has no ancestor")?
            .to_owned();
    }
    let guards = crate::automation_browser::lock_directory(&existing)?;
    missing.reverse();
    Ok(
        json!({"path":path,"exists":path==existing,"ancestor":existing,"ancestorIdentity":identity(guards.last().ok_or("Package ancestor unavailable")?)?,"missingDirectories":missing}),
    )
}
fn installed_at(path: &Path) -> Result<Value> {
    let _parents = crate::automation_browser::lock_directory(path)?;
    let mut file = open(&path.join("package.xml"), false, false, false, false)?;
    let body = bytes(&mut file, 1024 * 1024)?;
    let info = metadata::installed(&body)?;
    Ok(
        json!({"path":path,"id":info["id"],"revision":info["revision"],"metadataSha256":sha(&body),"metadataIdentity":identity(&file)?}),
    )
}
fn resolve_packages(
    scope: &Scope,
    rows: &[Value],
    key: &str,
) -> Result<(Vec<Value>, Vec<Value>, Value)> {
    let selected = rows
        .iter()
        .find(|r| r["key"] == key)
        .ok_or("Package is not in these exact cached catalogues")?
        .clone();
    let mut pending = vec![selected];
    let mut chosen = BTreeMap::<String, Value>::new();
    let mut installed = BTreeMap::<String, Value>::new();
    while let Some(row) = pending.pop() {
        let id = field(&row, "id")?.to_owned();
        if chosen
            .get(&id)
            .is_some_and(|r| r["revision"] != row["revision"])
        {
            return Err("Dependency closure requires conflicting package revisions".into());
        }
        if chosen.contains_key(&id) {
            continue;
        }
        if chosen.len() + installed.len() >= MAX_PACKAGES {
            return Err("Android dependency closure exceeds 16 packages".into());
        }
        let path = destination(&scope.sdk, &id)?;
        if path.exists() {
            return Err(format!("{id} already has a destination. This create-only installer never replaces an existing package; use an explicit reviewed upgrade workflow."));
        }
        for dep in row["dependencies"]
            .as_array()
            .ok_or("Package dependency metadata is missing")?
        {
            let id = field(dep, "id")?;
            let minimum = version(field(dep, "minRevision")?)?;
            let path = destination(&scope.sdk, id)?;
            if path.exists() {
                let existing = installed_at(&path)?;
                if existing["id"] != id || version(field(&existing, "revision")?)? < minimum {
                    return Err(format!("Installed dependency {id} does not meet the exact reviewed minimum revision"));
                }
                installed.insert(id.into(), existing);
                continue;
            }
            let mut candidates = Vec::new();
            for r in rows.iter().filter(|r| r["id"] == id) {
                if version(field(r, "revision")?)? >= minimum {
                    candidates.push(r.clone());
                }
            }
            candidates.sort_by_key(|r| version(r["revision"].as_str().unwrap()).unwrap());
            pending.push(candidates.pop().ok_or_else(||format!("Dependency {id} is absent from the selected trusted catalogues; refresh its fixed source first"))?);
        }
        chosen.insert(id, row);
    }
    let packages: Vec<_> = chosen.into_values().collect();
    let compressed = packages.iter().try_fold(0u64, |total, row| {
        total
            .checked_add(
                row["archive"]["size"]
                    .as_u64()
                    .ok_or("Missing archive byte count")?,
            )
            .ok_or("Package archive size overflow")
    })?;
    if compressed > 16 * 1024 * 1024 * 1024 {
        return Err("The complete dependency plan exceeds 16 GiB of compressed downloads".into());
    }
    let mut paths = BTreeSet::new();
    let mut targets = Vec::new();
    for row in &packages {
        let path = destination(&scope.sdk, field(row, "id")?)?;
        if !paths.insert(path_key(&path)) {
            return Err("Two reviewed packages map to one SDK destination".into());
        }
        targets.push(target_view(&path)?);
    }
    Ok((packages, installed.into_values().collect(), json!(targets)))
}
fn plan_from(scope: &Scope, input: &Value) -> Result<Arc<Mutex<Plan>>> {
    let ids = input["catalogueIds"]
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 4)
        .ok_or("Choose one to four cached catalogue IDs")?;
    let mut catalogue_cache = cache().lock().unwrap();
    prune(&mut catalogue_cache, scope);
    let mut rows = Vec::new();
    let mut identities = Vec::new();
    for id in ids {
        let id = id.as_str().ok_or("Invalid catalogue ID")?;
        let c = catalogue_cache
            .catalogues
            .get(id)
            .ok_or("Catalogue expired or belongs to another account/project")?;
        identities.push(c.id.clone());
        rows.extend(c.rows.clone());
    }
    drop(catalogue_cache);
    let (packages, installed, targets) =
        resolve_packages(scope, &rows, field(input, "packageKey")?)?;
    identities.sort();
    let id = revision(&json!([
        scope.value(),
        identities,
        packages,
        installed,
        targets
    ]));
    let mut cache = cache().lock().unwrap();
    prune(&mut cache, scope);
    if let Some(plan) = cache.plans.get(&id) {
        return Ok(plan.clone());
    }
    if cache.plans.len() >= 8 {
        return Err(
            "Eight install plans are retained; finish them or wait for expiry before planning more"
                .into(),
        );
    }
    let plan = Arc::new(Mutex::new(Plan {
        scope: scope.clone(),
        id: id.clone(),
        at: now(),
        packages,
        installed,
        targets,
        accepted: false,
        staged: None,
        published: None,
    }));
    cache.plans.insert(id, plan.clone());
    Ok(plan)
}
fn plan_by_id(scope: &Scope, id: &str) -> Result<Arc<Mutex<Plan>>> {
    let mut cache = cache().lock().unwrap();
    prune(&mut cache, scope);
    cache
        .plans
        .get(id)
        .cloned()
        .ok_or("Install plan expired or belongs to another account/project".into())
}
fn licences(plan: &Plan) -> Result<Vec<Value>> {
    let mut out = BTreeMap::<String, Value>::new();
    for row in &plan.packages {
        let value = &row["licence"];
        let digest = field(value, "sha256")?.to_owned();
        if sha(field(value, "text")?.as_bytes()) != digest {
            return Err("Cached licence text no longer matches its bound digest".into());
        }
        out.insert(digest, value.clone());
    }
    if out
        .values()
        .map(|v| v["text"].as_str().unwrap().len())
        .sum::<usize>()
        > 1024 * 1024
    {
        return Err("The complete licence review exceeds its 1 MiB display bound; choose a smaller dependency plan".into());
    }
    Ok(out.into_values().collect())
}

#[cfg(all(test, windows))]
#[path = "automation_android_install_tests.rs"]
mod tests;
fn plan_view(plan: &Plan, legal: bool) -> Result<Value> {
    let terms = licences(plan)?;
    let summaries: Vec<_> = terms
        .iter()
        .map(|t| json!({"id":t["id"],"sha256":t["sha256"]}))
        .collect();
    let packages:Vec<_>=plan.packages.iter().map(|p|json!({"id":p["id"],"revision":p["revision"],"archive":p["archive"],"dependencies":p["dependencies"],"packageXmlSha256":sha(p["localPackageXml"].as_str().unwrap_or("").as_bytes())})).collect();
    let staged=plan.staged.as_ref().map(|s|json!({"root":s.root,"packages":s.packages.iter().map(|p|json!({"id":p.row["id"],"revision":p.row["revision"],"payload":p.path,"directoryIdentity":p.source_identity,"manifestSha256":revision(&p.manifest),"entries":p.manifest.as_array().map(Vec::len),"bytes":p.manifest.as_array().unwrap().iter().filter_map(|row|row["bytes"].as_u64()).sum::<u64>()})).collect::<Vec<_>>()}));
    let mut view = json!({"planId":plan.id,"scope":plan.scope.value(),"packages":packages,"installedDependencies":plan.installed,"destinations":plan.targets,"licences":summaries,"licencesAcceptedForThisPlan":plan.accepted,"staging":staged,"publication":plan.published,"startsExecutable":false,"changesEnvironment":false,"installsDriver":false,"effect":"Create only exact new package directories. Preserve existing packages and named staging on failure. No SDK manager, bootstrap, host configuration or device action.","publicationProtocol":"Copy exact staged bytes into a unique inactive sibling while keeping SDK metadata under private names; verify all bytes, perform a same-parent no-replacement rename, then activate only the two reviewed metadata files. Copy and validation each have 180-second bounds. Original staging and archives remain for recovery.","licenceEvidence":"Human acceptance applies only to these complete licence texts and this plan. The app records that decision; it does not fabricate SDK-manager licence hash files."});
    view["revision"] = json!(revision(&view));
    if legal {
        view["completeLicenceTexts"] = json!(terms);
        view["humanDecision"]=json!("Accept the full licence texts displayed here for these exact packages. This is a separate legal-acceptance action; permitting a download or enabling automation is not acceptance.");
    }
    Ok(view)
}
pub fn handles(name: &str) -> bool {
    matches!(
        name,
        "android_install_catalogue"
            | "android_install_catalogue_refresh"
            | "android_install_plan"
            | "android_install_status"
            | "android_install_licences_accept"
            | "android_install_stage"
            | "android_install_publish"
    )
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value> {
    let scope = Scope::current(root)?;
    match name {
        "android_install_catalogue" => {
            let mut cache = cache().lock().unwrap();
            prune(&mut cache, &scope);
            Ok(
                json!({"catalogues":cache.catalogues.values().map(|c|catalogue_view(c)).collect::<Vec<_>>(),"networkRequest":false}),
            )
        }
        "android_install_catalogue_refresh" => Ok(
            json!({"scope":scope.value(),"source":field(input,"source")?,"fixedMetadataUrls":sources(field(input,"source")?)?,"effect":"Fetch only bounded public vendor repository XML into a 30-minute in-memory catalogue; no credentials, proxy, redirects, downloads of software or process execution"}),
        ),
        "android_install_plan" => {
            let p = plan_from(&scope, input)?;
            let p = p.try_lock().map_err(|_| "This install plan is busy")?;
            plan_view(&p, false)
        }
        "android_install_status" => {
            let p = plan_by_id(&scope, field(input, "planId")?)?;
            let p = p.try_lock().map_err(|_| "This install plan is busy")?;
            plan_view(&p, false)
        }
        "android_install_licences_accept" | "android_install_stage" | "android_install_publish" => {
            let p = plan_by_id(&scope, field(input, "planId")?)?;
            let p = p.try_lock().map_err(|_| "This install plan is busy")?;
            let view = plan_view(&p, name == "android_install_licences_accept")?;
            if input["expectedRevision"] != view["revision"] {
                return Err(
                    "Install plan changed; read it again before requesting approval".into(),
                );
            }
            if p.published.is_some() {
                return Err("This installation already has a publication outcome; inspect it and make a fresh plan instead of replaying".into());
            }
            if name != "android_install_licences_accept" && !p.accepted {
                return Err(
                    "Exact licence text requires a separate native human acceptance action".into(),
                );
            }
            if name == "android_install_stage" && p.staged.is_some() {
                return Err(
                    "This plan already has staged software; inspect it before publishing".into(),
                );
            }
            if name == "android_install_publish" && p.staged.is_none() {
                return Err("Download and validate this exact plan before publication".into());
            }
            Ok(view)
        }
        _ => Err("Unsupported reviewed Android installation operation".into()),
    }
}

fn unchanged_destinations(plan: &Plan) -> Result<()> {
    let current: Result<Vec<_>> = plan
        .packages
        .iter()
        .map(|row| target_view(&destination(&plan.scope.sdk, field(row, "id")?)?))
        .collect();
    if json!(current?) != plan.targets {
        return Err("SDK destination or its existing ancestor changed since review".into());
    }
    for expected in &plan.installed {
        if installed_at(Path::new(field(expected, "path")?))? != *expected {
            return Err("Installed SDK dependency metadata changed since review".into());
        }
    }
    Ok(())
}
fn metadata_file(path: &Path, content: &[u8]) -> Result<File> {
    let mut created = crate::automation_browser::create_new_file(path)
        .map_err(|_| "Staged metadata path already exists or cannot be created")?;
    created
        .write_all(content)
        .and_then(|_| created.sync_all())
        .map_err(|_| "Staged metadata could not be saved")?;
    let expected = identity(&created)?;
    drop(created);
    let mut pinned = open(path, false, false, false, false)?;
    if identity(&pinned)? != expected || bytes(&mut pinned, 2 * 1024 * 1024)? != content {
        return Err("New staged metadata changed during the read-only handle exchange".into());
    }
    Ok(pinned)
}
fn package_payload(payload: &Path) -> Result<PathBuf> {
    let mut path = payload.to_owned();
    for _ in 0..5 {
        let _guards = crate::automation_browser::lock_directory(&path)?;
        if path
            .join("source.properties")
            .try_exists()
            .map_err(|_| "Staged package metadata unavailable")?
        {
            return Ok(path);
        }
        let mut entries = fs::read_dir(&path).map_err(|_| "Staged archive layout unavailable")?;
        let first = entries
            .next()
            .ok_or("Archive has no SDK package payload")?
            .map_err(|_| "Staged archive layout unavailable")?;
        if entries.next().is_some() {
            return Err("Archive has ambiguous package roots; only a single wrapped SDK package is supported".into());
        }
        let next = first.path();
        let _directory = open(&next, true, false, false, false)?;
        path = next;
    }
    Err("SDK archive exceeds four wrapper directories".into())
}
fn validate_payload(path: &Path, row: &Value) -> Result<()> {
    let mut properties = open(&path.join("source.properties"), false, false, false, false)?;
    let content = String::from_utf8(bytes(&mut properties, 1024 * 1024)?)
        .map_err(|_| "SDK source.properties is not UTF-8")?;
    let properties = ini(&content)?;
    if version(
        properties
            .get("Pkg.Revision")
            .ok_or("SDK source.properties has no revision")?,
    )? != version(field(row, "revision")?)?
    {
        return Err("Archive source.properties revision differs from vendor metadata".into());
    }
    if properties
        .get("Pkg.Path")
        .is_some_and(|id| row["id"] != *id)
    {
        return Err("Archive source.properties identifies a different package".into());
    }
    let id = field(row, "id")?;
    let parts: Vec<_> = id.split(';').collect();
    let required: &[&str] = match parts.as_slice() {
        ["cmdline-tools", _] => &[
            "bin/avdmanager.bat",
            "bin/sdkmanager.bat",
            "lib/avdmanager-classpath.jar",
        ],
        ["platform-tools"] => &["adb.exe", "fastboot.exe"],
        ["emulator"] => &["emulator.exe"],
        ["build-tools", _] => &["aapt2.exe", "apksigner.bat", "zipalign.exe"],
        ["platforms", api] => {
            if properties
                .get("AndroidVersion.ApiLevel")
                .map(String::as_str)
                != api.strip_prefix("android-")
            {
                return Err("Platform API differs from selected package".into());
            }
            &["android.jar"]
        }
        ["extras", "google", "usb_driver"] => &["android_winusb.inf"],
        ["system-images", api, tag, abi] => {
            if properties.get("SystemImage.Abi").map(String::as_str) != Some(*abi)
                || properties.get("SystemImage.TagId").map(String::as_str) != Some(*tag)
                || properties
                    .get("AndroidVersion.ApiLevel")
                    .map(String::as_str)
                    != api.strip_prefix("android-")
            {
                return Err("System image API, tag or ABI differs from selected package".into());
            }
            &["system.img"]
        }
        _ => return Err("Unsupported SDK package payload".into()),
    };
    for name in required {
        let _file = open(&path.join(name), false, false, false, false)?;
    }
    if path.join("package.xml").exists() {
        let mut file = open(&path.join("package.xml"), false, false, false, false)?;
        let actual = metadata::installed(&bytes(&mut file, 1024 * 1024)?)?;
        if actual["id"] != row["id"]
            || version(field(&actual, "revision")?)? != version(field(row, "revision")?)?
        {
            return Err("Archive package.xml differs from exact reviewed package".into());
        }
    }
    Ok(())
}
fn stage_with<F>(plan: &Plan, mut download: F) -> Result<Staged>
where
    F: FnMut(&Value, &Path) -> Result<archive::StagedArchive>,
{
    if !plan.accepted {
        return Err(
            "A native human licence acceptance is required before software download".into(),
        );
    }
    unchanged_destinations(plan)?;
    let mut ancestor = plan.scope.sdk.clone();
    while !ancestor.exists() {
        ancestor = ancestor
            .parent()
            .ok_or("SDK has no existing local ancestor")?
            .to_owned();
    }
    let parents = crate::automation_browser::lock_directory(&ancestor)?;
    let root = ancestor.join(format!(
        ".spale-android-install-{}",
        crate::core::new_uuid()
    ));
    fs::create_dir(&root).map_err(|_| "Cannot reserve a create-only SDK staging folder")?;
    let root_guard = open(&root, true, false, false, false)?;
    let result = (|| {
        let mut packages = Vec::new();
        for (index, row) in plan.packages.iter().enumerate() {
            let package_stage = root.join(format!("package-{index}"));
            fs::create_dir(&package_stage)
                .map_err(|_| "Package staging directory appeared concurrently")?;
            let _package_root = open(&package_stage, true, false, false, false)?;
            let archive = download(&row["archive"], &package_stage)?;
            let payload = package_payload(Path::new(field(&archive.manifest, "payloadPath")?))?;
            validate_payload(&payload, row)?;
            let mut metadata_guards = Vec::new();
            if !payload.join("package.xml").exists() {
                metadata_guards.push(metadata_file(
                    &payload.join("package.xml"),
                    field(row, "localPackageXml")?.as_bytes(),
                )?);
            }
            let receipt = json!({"version":1,"planId":plan.id,"scope":plan.scope.value(),"package":{"id":row["id"],"revision":row["revision"]},"vendorArchive":row["archive"],"archiveSha256":archive.manifest["archiveSha256"],"licence":{"id":row["licence"]["id"],"sha256":row["licence"]["sha256"],"acceptedByNativeHumanDecisionForThisPlan":true},"sdkManagerLicenceFilesWritten":false});
            metadata_guards.push(metadata_file(
                &payload.join(".spale-install-receipt.json"),
                &serde_json::to_vec_pretty(&receipt)
                    .map_err(|_| "Cannot serialize installation receipt")?,
            )?);
            let source = open(&payload, true, false, false, false)?;
            let source_identity = identity(&source)?;
            let (manifest, guards) =
                inventory(&payload, false, true, 20_000, 32 * 1024 * 1024 * 1024)?;
            metadata_guards.extend(guards);
            metadata_guards.push(source);
            packages.push(StagedPackage {
                row: row.clone(),
                path: payload,
                source_identity,
                manifest: json!(manifest),
                _archive: archive,
                _metadata_guards: metadata_guards,
            });
        }
        Ok(Staged {
            root: root.clone(),
            packages,
            _parents: parents,
            _root: root_guard,
        })
    })();
    result.map_err(|error: String| {
        format!(
            "{error}. Named staging retained at {}; no SDK package was replaced",
            root.display()
        )
    })
}
fn publication_parents(plan: &Plan, created: &mut Vec<PathBuf>) -> Result<Vec<File>> {
    let mut guards = Vec::new();
    let mut missing = BTreeMap::<String, PathBuf>::new();
    for target in plan
        .targets
        .as_array()
        .ok_or("Missing reviewed destinations")?
    {
        let ancestor = Path::new(field(target, "ancestor")?);
        let current = crate::automation_browser::lock_directory(ancestor)?;
        if identity(
            current
                .last()
                .ok_or("Destination ancestor handle missing")?,
        )? != target["ancestorIdentity"]
        {
            return Err("Reviewed SDK ancestor changed before publication".into());
        }
        guards.extend(current);
        for directory in target["missingDirectories"]
            .as_array()
            .ok_or("Missing reviewed directory list")?
        {
            let path = PathBuf::from(directory.as_str().ok_or("Invalid directory list")?);
            if path_key(&path) != path_key(Path::new(field(target, "path")?)) {
                missing.insert(path_key(&path), path);
            }
        }
    }
    let mut missing: Vec<_> = missing.into_values().collect();
    missing.sort_by_key(|path| path.components().count());
    for directory in missing {
        fs::create_dir(&directory).map_err(|_| {
            "A reviewed missing SDK parent appeared concurrently; it was not adopted"
        })?;
        guards.push(open(&directory, true, false, false, false)?);
        created.push(directory);
    }
    for expected in &plan.installed {
        let path = Path::new(field(expected, "path")?);
        guards.extend(crate::automation_browser::lock_directory(path)?);
        let mut file = open(&path.join("package.xml"), false, false, false, false)?;
        let body = bytes(&mut file, 1024 * 1024)?;
        if identity(&file)? != expected["metadataIdentity"]
            || sha(&body) != field(expected, "metadataSha256")?
        {
            return Err(
                "Installed dependency changed while its publication guard was acquired".into(),
            );
        }
        guards.push(file);
    }
    Ok(guards)
}
fn content_view(rows: &Value) -> Value {
    let mut values:Vec<_>=rows.as_array().unwrap().iter().map(|row|json!({"path":row["path"],"kind":row["kind"],"bytes":row["bytes"],"sha256":row["sha256"]})).collect();
    values.sort_by_key(|row| row["path"].as_str().unwrap_or("").to_owned());
    json!(values)
}
fn pending_metadata(path: &str) -> &str {
    match path {
        "package.xml" => ".spale-pending-package.xml",
        "source.properties" => ".spale-pending-source.properties",
        _ => path,
    }
}
fn remap_metadata(rows: &Value, pending: bool) -> Value {
    let mut rows = rows.as_array().unwrap().clone();
    for row in &mut rows {
        let path = row["path"].as_str().unwrap_or("").to_owned();
        row["path"] = json!(if pending {
            pending_metadata(&path)
        } else {
            match path.as_str() {
                ".spale-pending-package.xml" => "package.xml",
                ".spale-pending-source.properties" => "source.properties",
                _ => &path,
            }
        });
    }
    rows.sort_by_key(|row| row["path"].as_str().unwrap_or("").to_owned());
    json!(rows)
}
fn reviewed_inventory(
    path: &Path,
    expected: &Value,
    exclusive: bool,
) -> Result<(Value, Vec<File>)> {
    let rows = expected.as_array().ok_or("Missing staged namespace")?;
    let expected: BTreeMap<_, _> = rows
        .iter()
        .map(|r| (r["path"].as_str().unwrap_or("").to_owned(), r))
        .collect();
    let mut guards = Vec::new();
    let mut found = Vec::new();
    let mut dirs = vec![path.to_owned()];
    let start = std::time::Instant::now();
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(&dir).map_err(|_| "Reviewed package directory unavailable")? {
            let item = entry
                .map_err(|_| "Reviewed package entry unavailable")?
                .path();
            let relative = item
                .strip_prefix(path)
                .map_err(|_| "Reviewed package scope changed")?
                .to_string_lossy()
                .into_owned();
            let row = expected
                .get(&relative)
                .ok_or("Unexpected package namespace entry; new subtrees were not traversed")?;
            let directory = row["kind"] == "directory";
            let mut file = open(&item, directory, exclusive && !directory, false, false)?;
            let meta = file
                .metadata()
                .map_err(|_| "Package metadata unavailable")?;
            let mut actual =
                json!({"path":relative,"kind":row["kind"],"identity":identity(&file)?});
            if directory {
                dirs.push(item)
            } else {
                let length = row["bytes"]
                    .as_u64()
                    .ok_or("Missing reviewed package size")?;
                if meta.len() != length {
                    return Err("Reviewed package file size changed".into());
                }
                actual["bytes"] = json!(length);
                actual["modified"] = json!(meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| [d.as_secs(), u64::from(d.subsec_nanos())]));
                use sha2::{Digest, Sha256};
                let mut digest = Sha256::new();
                let mut count = 0u64;
                let mut buffer = [0u8; 65536];
                loop {
                    if start.elapsed() > Duration::from_secs(180) {
                        return Err("Reviewed package validation exceeded 180 seconds".into());
                    }
                    let n = file
                        .read(&mut buffer)
                        .map_err(|_| "Reviewed package read failed")?;
                    if n == 0 {
                        break;
                    }
                    count += n as u64;
                    if count > length {
                        return Err("Reviewed package grew during validation".into());
                    }
                    digest.update(&buffer[..n]);
                }
                if count != length {
                    return Err("Reviewed package changed during validation".into());
                }
                actual["sha256"] = json!(digest
                    .finalize()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>());
            }
            found.push(actual);
            guards.push(file);
        }
    }
    if found.len() != expected.len() {
        return Err("Reviewed package namespace is incomplete".into());
    }
    found.sort_by_key(|row| row["path"].as_str().unwrap_or("").to_owned());
    Ok((json!(found), guards))
}
fn copy_pending(package: &StagedPackage, pending: &Path) -> Result<Value> {
    let (original, _source_guards) = reviewed_inventory(&package.path, &package.manifest, false)?;
    if original != package.manifest {
        return Err("Guarded staging changed before publication copy".into());
    }
    let mut rows = package.manifest.as_array().unwrap().clone();
    rows.sort_by_key(|row| {
        if row["kind"] == "directory" {
            (
                0,
                Path::new(row["path"].as_str().unwrap())
                    .components()
                    .count(),
            )
        } else {
            (1, 0)
        }
    });
    let start = std::time::Instant::now();
    let mut guards = Vec::new();
    for row in rows {
        let relative = field(&row, "path")?;
        if relative.starts_with(".spale-pending-") {
            return Err("Vendor package conflicts with private metadata staging names".into());
        }
        let target = pending.join(pending_metadata(relative));
        if row["kind"] == "directory" {
            fs::create_dir(&target).map_err(|_| "Pending directory appeared concurrently")?;
            guards.push(open(&target, true, false, false, false)?);
            continue;
        }
        let mut source = open(&package.path.join(relative), false, false, false, false)?;
        if identity(&source)? != row["identity"] {
            return Err("Staged source identity changed".into());
        }
        let mut target_file = crate::automation_browser::create_new_file(&target)
            .map_err(|_| "Pending file appeared concurrently")?;
        let target_identity = identity(&target_file)?;
        let mut count = 0u64;
        let length = row["bytes"].as_u64().ok_or("Missing staged byte count")?;
        let mut buffer = [0u8; 65536];
        loop {
            if start.elapsed() > Duration::from_secs(180) {
                return Err("Package publication copy exceeded its 180-second phase bound".into());
            }
            let n = source
                .read(&mut buffer)
                .map_err(|_| "Staged package read failed")?;
            if n == 0 {
                break;
            }
            count += n as u64;
            if count > length {
                return Err("Staged package changed during copy".into());
            }
            target_file
                .write_all(&buffer[..n])
                .map_err(|_| "Pending package write failed")?;
        }
        if count != length {
            return Err("Staged package size changed during copy".into());
        }
        target_file
            .sync_all()
            .map_err(|_| "Pending package could not be synced")?;
        drop(target_file);
        let file = open(&target, false, false, false, false)?;
        if identity(&file)? != target_identity {
            return Err("Pending file identity changed during its guard exchange".into());
        }
        guards.push(file);
    }
    let expected = remap_metadata(&package.manifest, true);
    let (copied, _verified) = reviewed_inventory(pending, &expected, false)?;
    if content_view(&copied) != content_view(&expected) {
        return Err("Pending copy differs from exact reviewed bytes".into());
    }
    let (source, _) = reviewed_inventory(&package.path, &package.manifest, false)?;
    if source != package.manifest {
        return Err("Staged namespace changed during publication copy".into());
    }
    Ok(copied)
}
fn activate_metadata(path: &Path, copied: &Value) -> Result<()> {
    for canonical in ["source.properties", "package.xml"] {
        let hidden = pending_metadata(canonical);
        let row = copied
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["path"] == hidden)
            .ok_or("Pending SDK metadata missing")?;
        let mut file = open(&path.join(hidden), false, false, false, true)?;
        if identity(&file)? != row["identity"]
            || sha(&bytes(&mut file, 2 * 1024 * 1024)?) != field(row, "sha256")?
        {
            return Err("Pending SDK metadata changed before activation".into());
        }
        crate::automation_android_avds::rename_held(&file, std::ffi::OsStr::new(canonical))?;
    }
    Ok(())
}
fn hide_owned_metadata(path: &Path, copied: &Value) -> bool {
    for canonical in ["source.properties", "package.xml"] {
        let hidden = pending_metadata(canonical);
        if !path.join(canonical).exists() {
            continue;
        }
        let Some(row) = copied
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["path"] == hidden)
        else {
            return false;
        };
        let checked = (|| {
            let mut file = open(&path.join(canonical), false, false, false, true)?;
            if identity(&file)? != row["identity"]
                || sha(&bytes(&mut file, 2 * 1024 * 1024)?) != field(row, "sha256")?
            {
                return Err("Unowned metadata appeared".to_owned());
            }
            crate::automation_android_avds::rename_held(&file, std::ffi::OsStr::new(hidden))
        })();
        if checked.is_err() {
            return false;
        }
    }
    true
}
fn publish_one<F>(package: &mut StagedPackage, target: &Path, mut current: F) -> Result<Value>
where
    F: FnMut() -> Result<()>,
{
    let pending = target.with_file_name(format!(
        ".spale-pending-install-{}",
        crate::core::new_uuid()
    ));
    fs::create_dir(&pending).map_err(|_| "Pending publication path appeared concurrently")?;
    let root = open(&pending, true, false, false, true)?;
    let root_identity = identity(&root)?;
    let result = (|| {
        let copied = copy_pending(package, &pending)?;
        let (before, leaves) = reviewed_inventory(&pending, &copied, true)?;
        if before != copied {
            return Err("Pending copy changed before publication".to_owned());
        }
        drop(leaves);
        current()?;
        crate::automation_android_avds::rename_held(
            &root,
            target.file_name().ok_or("Missing target name")?,
        )?;
        let checked = (|| {
            let (after, guards) = reviewed_inventory(target, &copied, true)?;
            if after != copied {
                return Err("Pending copy changed during publication".to_owned());
            }
            drop(guards);
            current()?;
            activate_metadata(target, &copied)?;
            let expected = remap_metadata(&copied, false);
            let (final_state, _guards) = reviewed_inventory(target, &expected, true)?;
            if final_state != expected {
                return Err("Published package changed during metadata activation".into());
            }
            Ok(final_state)
        })();
        match checked {
            Ok(manifest) => {
                Ok(json!({"directoryIdentity":root_identity,"manifestSha256":revision(&manifest)}))
            }
            Err(error) => {
                let hidden = hide_owned_metadata(target, &copied);
                let returned = crate::automation_android_avds::rename_held(
                    &root,
                    pending.file_name().unwrap(),
                )
                .is_ok();
                Err(format!(
                    "{error}. Owned metadata hidden: {hidden}; {}",
                    if returned {
                        format!("Recovery retained at {}", pending.display())
                    } else {
                        format!(
                            "Recovery remains at {}; concurrent pending name was not replaced",
                            target.display()
                        )
                    }
                ))
            }
        }
    })();
    result.map_err(|error: String| {
        format!(
            "{error}. Original staging retained at {}; pending/recovery location {}",
            package.path.display(),
            pending.display()
        )
    })
}
fn publish_with<F>(plan: &mut Plan, mut before_each: F) -> Result<Value>
where
    F: FnMut(usize, &Path) -> Result<()>,
{
    if !plan.accepted {
        return Err("Native human licence acceptance is required".into());
    }
    unchanged_destinations(plan)?;
    let mut created = Vec::new();
    let _parents = publication_parents(plan, &mut created).map_err(|error| {
        format!(
            "{error}. Created empty parents retained: {}",
            serde_json::to_string(&created).unwrap()
        )
    })?;
    let mut staged = plan.staged.take().ok_or("No validated staged packages")?;
    let mut published = Vec::new();
    let mut failure = None;
    for (index, package) in staged.packages.iter_mut().enumerate() {
        let destination = destination(&plan.scope.sdk, field(&package.row, "id")?)?;
        let result = publish_one(package, &destination, || before_each(index, &destination));
        match result{Ok(installed)=>published.push(json!({"id":package.row["id"],"revision":package.row["revision"],"path":destination,"directoryIdentity":installed["directoryIdentity"],"manifestSha256":installed["manifestSha256"]})),Err(error)=>{failure=Some(error);break}}
    }
    let outcome = json!({"complete":failure.is_none(),"published":published,"failure":failure,"retainedStaging":staged.root,"createdParentDirectories":created,"replacedExistingPackages":false,"startedExecutables":false,"changedHostEnvironment":false,"deletedBytes":0,"recovery":"Publication is per package, not a multi-package transaction. Successful new packages and any named recovery remain; no concurrent destination is overwritten and no bytes are deleted."});
    plan.published = Some(outcome.clone());
    plan.staged = Some(staged);
    plan.at = now();
    Ok(outcome)
}
pub fn execute(
    name: &str,
    input: &Value,
    root: &str,
    review: &Value,
    terminals: &crate::term::Terminals,
) -> Result<Value> {
    if &preflight(name, input, root)? != review {
        return Err("Android installation review changed before execution".into());
    }
    let scope = Scope::current(root)?;
    if name == "android_install_catalogue_refresh" {
        return fetch_catalogue(&scope, field(input, "source")?);
    }
    if !matches!(
        name,
        "android_install_licences_accept" | "android_install_stage" | "android_install_publish"
    ) {
        return Ok(review.clone());
    }
    let plan = plan_by_id(&scope, field(input, "planId")?)?;
    let mut plan = plan.try_lock().map_err(|_| "This install plan is busy")?;
    if plan_view(&plan, name == "android_install_licences_accept")? != *review {
        return Err("Install plan changed while acquiring its exclusive action state".into());
    }
    match name {
        "android_install_licences_accept" => {
            let _full_text = licences(&plan)?;
            plan.accepted = true;
            plan.at = now();
            plan_view(&plan, false)
        }
        "android_install_stage" => {
            let staged = stage_with(&plan, |archive, path| archive::stage(archive, path))?;
            if Scope::current(root)? != scope {
                return Err(format!("Account or project changed during staging; SDK is unchanged and named bytes remain at {}",staged.root.display()));
            }
            plan.staged = Some(staged);
            plan.at = now();
            plan_view(&plan, false)
        }
        "android_install_publish" => {
            let _maintenance = crate::androidsdk::avd_maintenance_guard()?;
            crate::lifetime::with_idle_project_at(scope.generation, || {
                if !terminals.list().as_array().is_some_and(Vec::is_empty) {
                    return Err("Close retained terminals explicitly before SDK publication".into());
                }
                no_live_emulators()?;
                if crate::data::current_user_id_existing()? != scope.account
                    || path_key(&crate::androidsdk::sdk_root()) != path_key(&scope.sdk)
                {
                    return Err("Account or SDK location changed before publication".into());
                }
                publish_with(&mut plan, |_, _| {
                    if crate::data::current_user_id_existing()? != scope.account
                        || path_key(&crate::androidsdk::sdk_root()) != path_key(&scope.sdk)
                    {
                        return Err(
                            "Account or SDK location changed before package activation".into()
                        );
                    }
                    Ok(())
                })
            })
        }
        _ => unreachable!(),
    }
}
