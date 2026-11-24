#[path = "automation_cli_install_metadata.rs"]
mod metadata;
use crate::automation_android_avds::{identity, inventory, open};
use metadata::{Provider, Release};
use serde_json::{json, Value};
use sha2::{Digest, Sha256, Sha512};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, String>;
pub type Audit = Arc<dyn Fn(&str, &str) -> Result<()> + Send + Sync>;
const TTL: i64 = 15 * 60 * 1000;
const EFFECT:&str="Download the exact reviewed top-level npm archive from registry.npmjs.org, verify SHA-512, then run the installed held Node/npm runtime with a fixed global-install recipe into a unique staging prefix and private cache/config. npm resolves transitive dependencies dynamically. Package/dependency lifecycle code executes with the current OS user's full filesystem and network permissions and can change files beyond staging; this is NOT an OS sandbox. No credentials, npm user/global config, proxy or NODE_OPTIONS are inherited by Studio's launcher. Package code still has ordinary same-user access. No provider session, login, machine PATH, user PATH, broadcast, elevation or existing package publication occurs here. A separate reviewed publication is required. Only this new installer tree is terminated on its 30-minute timeout or app/project shutdown. Staging/cache files remain for inspection; no automatic retry.";
fn witness(bytes: &[u8]) -> Result<String> {
    use hmac::{Hmac, KeyInit, Mac};
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    if KEY.get().is_none() {
        let mut k = [0; 32];
        getrandom::fill(&mut k).map_err(|_| "Cannot bind private install review")?;
        let _ = KEY.set(k);
    }
    let mut h = Hmac::<Sha256>::new_from_slice(KEY.get().ok_or("Install review key unavailable")?)
        .map_err(|_| "Install witness unavailable")?;
    h.update(b"spale-cli-install-v1\0");
    h.update(bytes);
    Ok(h.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}
fn revision(v: &Value) -> Result<String> {
    witness(v.to_string().as_bytes())
}
fn key(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").to_lowercase()
}
fn local(p: &Path) -> Result<()> {
    let s = p.to_string_lossy();
    if !p.is_absolute()
        || s.starts_with(r"\\")
        || s.len() > 2048
        || s.get(2..).is_none_or(|s| s.contains(':'))
        || s.chars().any(char::is_control)
        || p.components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir | std::path::Component::CurDir
            )
        })
    {
        return Err("CLI setup requires ordinary local absolute profile paths".into());
    }
    Ok(())
}
fn read(file: &File, max: u64) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    file.take(max + 1)
        .read_to_end(&mut out)
        .map_err(|_| "Cannot read held CLI evidence")?;
    if out.len() as u64 > max {
        return Err("CLI evidence exceeds its read bound".into());
    }
    Ok(out)
}
fn hash_file(file: &File, max: u64) -> Result<String> {
    let mut file = file;
    let mut h = Sha256::new();
    let mut n = 0;
    let mut buf = [0; 65536];
    let at = Instant::now();
    loop {
        if at.elapsed() > Duration::from_secs(60) {
            return Err("CLI runtime hashing exceeded its phase bound".into());
        }
        let count = file
            .read(&mut buf)
            .map_err(|_| "Cannot hash held CLI runtime")?;
        if count == 0 {
            break;
        }
        n += count as u64;
        if n > max {
            return Err("CLI runtime exceeds its read bound".into());
        }
        h.update(&buf[..count]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
#[derive(Clone, PartialEq)]
struct Scope {
    session: String,
    root: String,
    account: String,
    project: String,
    generation: u64,
}
impl Scope {
    fn current(root: &str, session: &str) -> Result<Self> {
        if !crate::automation::native_action_active(session) {
            return Err("CLI installation access was revoked".into());
        }
        crate::automation::check_path(root, root)?;
        Ok(Self {
            session: session.into(),
            root: root.into(),
            account: crate::automation::current_account_binding()
                .ok_or("Verified Studio account required")?,
            project: crate::project::current().ok_or("Current project required")?,
            generation: crate::lifetime::project_generation()?,
        })
    }
    fn value(&self) -> Value {
        json!({"session":self.session,"root":self.root,"account":self.account,"project":self.project,"generation":self.generation})
    }
    fn active(&self) -> Result<()> {
        if Self::current(&self.root, &self.session)? != *self {
            return Err("CLI installation account/project changed".into());
        }
        Ok(())
    }
    fn authority_active(&self) -> Result<()> {
        if !crate::automation::native_action_active(&self.session)
            || crate::automation::current_account_binding().as_deref()
                != Some(self.account.as_str())
            || crate::project::current().as_deref() != Some(self.project.as_str())
        {
            return Err("CLI installation account/project permission changed before effect".into());
        }
        crate::automation::check_path(&self.root, &self.root)
    }
}
struct Runtime {
    node: PathBuf,
    npm: PathBuf,
    review: Value,
    _guards: Vec<File>,
}
fn runtime_at(node: &Path, npm_root: &Path) -> Result<Runtime> {
    local(node)?;
    local(npm_root)?;
    if node
        .file_name()
        .is_none_or(|s| !s.to_string_lossy().eq_ignore_ascii_case("node.exe"))
    {
        return Err("An existing native node.exe runtime is required".into());
    }
    let mut guards =
        crate::automation_browser::lock_directory(node.parent().ok_or("Node parent missing")?)?;
    guards.extend(crate::automation_browser::lock_directory(npm_root)?);
    let node_file =
        open(node, false, false, false, false).map_err(|_| "Node runtime is busy or linked")?;
    let node_id = identity(&node_file)?;
    let head = read(&node_file, 512 * 1024 * 1024)?;
    if !head.starts_with(b"MZ") {
        return Err("The selected Node runtime is not a Windows executable".into());
    }
    let node_hash: String = Sha256::digest(&head)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    drop(head);
    guards.push(node_file);
    let (rows, files) = inventory(npm_root, false, true, 20000, 512 * 1024 * 1024)
        .map_err(|_| "npm runtime must be a bounded ordinary installed tree without links")?;
    guards.extend(files);
    if !rows.iter().any(|r| r["path"] == "npmrc") {
        return Err("A standard existing bounded bundled npm configuration is required; missing configuration cannot be pinned".into());
    }
    {
        let file = open(&npm_root.join("npmrc"), false, false, false, false)?;
        let bytes = read(&file, 65536)?;
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| "Bundled npm configuration must be bounded UTF-8")?;
        if !safe_builtin_config(text) {
            return Err("Custom bundled npm configuration requires the normal installer; no configuration or credentials were inherited".into());
        }
    }
    let package = open(&npm_root.join("package.json"), false, false, false, false)?;
    let doc: Value = serde_json::from_slice(&read(&package, 1024 * 1024)?)
        .map_err(|_| "npm package metadata is invalid")?;
    if doc["name"] != "npm"
        || !doc["version"].as_str().is_some_and(metadata::version)
        || doc["bin"]["npm"] != "bin/npm-cli.js"
    {
        return Err("Only an installed standard npm runtime is supported".into());
    }
    let npm = npm_root.join("bin/npm-cli.js");
    if !rows.iter().any(|r| {
        r["path"]
            .as_str()
            .is_some_and(|p| p.replace('\\', "/") == "bin/npm-cli.js")
    }) {
        return Err("npm entry is missing from its held runtime".into());
    }
    let review = json!({"node":node,"nodeIdentity":node_id,"nodeSha256":node_hash,"npmRoot":npm_root,"npmVersion":doc["version"],"npmTreeWitness":revision(&json!(rows))?,"npmEntry":npm,"runtimeFiles":rows.len()});
    Ok(Runtime {
        node: node.into(),
        npm,
        review,
        _guards: guards,
    })
}
fn safe_builtin_config(text: &str) -> bool {
    text.lines().map(str::trim).all(|line| {
        line.is_empty()
            || line.starts_with(['#', ';'])
            || line.split_once('=').is_some_and(|(key, value)| {
                key.trim() == "prefix"
                    && value.len() <= 2048
                    && !value.chars().any(char::is_control)
            })
    })
}
fn runtime() -> Result<Runtime> {
    let node = crate::toolchain::locate_cli_evidence("node")
        .ok_or("Install Node.js with npm through normal setup first")?;
    let root = node
        .parent()
        .ok_or("Node installation directory missing")?
        .join("node_modules/npm");
    runtime_at(&node, &root)
}
fn prefix() -> Result<PathBuf> {
    let p = PathBuf::from(
        std::env::var_os("APPDATA").ok_or("Windows roaming profile location unavailable")?,
    )
    .join("npm");
    local(&p)?;
    Ok(p)
}
fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(30)))
        .build()
        .into()
}
fn fetch(p: Provider) -> Result<Release> {
    let url = format!("https://registry.npmjs.org/{}/latest", p.package);
    let mut response = agent()
        .get(&url)
        .call()
        .map_err(|_| "The fixed npm release request failed")?;
    if response.status() != 200 {
        return Err("The npm registry did not return an exact release".into());
    };
    let mut b = Vec::new();
    response
        .body_mut()
        .as_reader()
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut b)
        .map_err(|_| "Cannot read bounded npm metadata")?;
    metadata::parse(p, &b)
}
struct Target {
    path: PathBuf,
    directory: bool,
    root: Option<File>,
    parents: Vec<File>,
    children: Vec<File>,
    review: Value,
    missing: Vec<PathBuf>,
    manifest: Vec<Value>,
}
fn target(path: PathBuf, directory: bool, delete: bool) -> Result<Target> {
    target_with_sharing(path, directory, delete, false)
}
fn readback_root(path: &Path, directory: bool) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    let file = OpenOptions::new()
        .read(true)
        .share_mode(1 | 4)
        .custom_flags(0x00200000 | if directory { 0x02000000 } else { 0 })
        .open(path)
        .map_err(|_| "Cannot read back the held publication root")?;
    let meta = file
        .metadata()
        .map_err(|_| "Cannot inspect publication readback")?;
    if meta.is_dir() != directory || (!directory && !meta.is_file()) {
        return Err("Publication readback type changed".into());
    }
    identity(&file)?;
    Ok(file)
}
fn target_with_sharing(
    path: PathBuf,
    directory: bool,
    delete: bool,
    readback: bool,
) -> Result<Target> {
    local(&path)?;
    let mut parent = path.parent().ok_or("CLI target parent missing")?.to_owned();
    let mut missing = Vec::new();
    while !parent
        .try_exists()
        .map_err(|_| "CLI target ancestor unavailable")?
    {
        missing.push(parent.clone());
        parent = parent
            .parent()
            .ok_or("CLI target volume unavailable")?
            .to_owned();
    }
    missing.reverse();
    let parents = crate::automation_browser::lock_directory(&parent)?;
    let ancestor = identity(parents.last().ok_or("CLI target ancestor missing")?)?;
    let mut children = Vec::new();
    let mut manifest = Vec::new();
    let root = if missing.is_empty() {
        match fs::symlink_metadata(&path) {
            Ok(_) => Some(if readback {
                readback_root(&path, directory)?
            } else {
                open(&path, directory, false, false, delete)?
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return Err("CLI target is unavailable".into()),
        }
    } else {
        None
    };
    let item = if let Some(f) = &root {
        if directory {
            let (rows, files) = inventory(&path, false, true, 30000, 8 * 1024 * 1024 * 1024)
                .map_err(|_| {
                    "Existing CLI package has links or exceeds its bounded ownership review"
                })?;
            children = files;
            manifest = rows.clone();
            json!({"identity":identity(f)?,"treeWitness":revision(&json!(rows))?,"entries":rows.len()})
        } else {
            json!({"identity":identity(f)?,"witness":witness(&read(f,128*1024)?)?})
        }
    } else {
        Value::Null
    };
    let review = json!({"path":path,"directory":directory,"exists":root.is_some(),"item":item,"ancestor":parent,"ancestorIdentity":ancestor,"missingDirectories":missing});
    Ok(Target {
        path,
        directory,
        root,
        parents,
        children,
        review,
        missing,
        manifest,
    })
}
fn owner_targets(prefix: &Path, p: Provider, delete: bool) -> Result<Vec<Target>> {
    owner_targets_with_sharing(prefix, p, delete, false)
}
fn owner_targets_with_sharing(
    prefix: &Path,
    p: Provider,
    delete: bool,
    readback: bool,
) -> Result<Vec<Target>> {
    let package = prefix.join("node_modules").join(p.package);
    let mut targets = vec![target_with_sharing(
        package.clone(),
        true,
        delete,
        readback,
    )?];
    for suffix in ["", ".cmd", ".ps1"] {
        targets.push(target_with_sharing(
            prefix.join(format!("{}{suffix}", p.bin)),
            false,
            delete,
            readback,
        )?);
    }
    if targets[0].root.is_some() {
        let file = open(&package.join("package.json"), false, false, false, false)?;
        let doc: Value = serde_json::from_slice(&read(&file, 1024 * 1024)?)
            .map_err(|_| "Existing CLI package ownership metadata is invalid")?;
        if doc["name"] != p.package || !doc["version"].as_str().is_some_and(metadata::version) {
            return Err("An unknown package occupies the selected CLI destination".into());
        };
        let bin = if let Some(s) = doc["bin"].as_str() {
            Some(s)
        } else {
            doc["bin"][p.bin].as_str()
        };
        let bin = bin.ok_or("Existing package does not own its expected CLI launcher")?;
        if !relative_bin(bin) {
            return Err("Existing CLI has a nonstandard launcher path".into());
        };
        for t in targets.iter().skip(1) {
            if t.root.is_some() {
                let body = fs::read(&t.path).map_err(|_| "Cannot read held CLI shim")?;
                let text = String::from_utf8(body)
                    .map_err(|_| "Existing CLI shim must be a standard text launcher")?;
                let reference = format!("node_modules/{}/{bin}", p.package);
                if !text.replace('\\', "/").contains(&reference) {
                    return Err("An unrelated launcher occupies the selected CLI bin name".into());
                }
            }
        }
    } else if targets.iter().skip(1).any(|t| t.root.is_some()) {
        return Err("Existing unowned CLI launchers require manual review".into());
    }
    Ok(targets)
}
fn relative_bin(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 512
        && !s.contains(['\\', ':', '\0'])
        && !s.starts_with('/')
        && s.split('/')
            .all(|p| !p.is_empty() && !matches!(p, "." | "..") && !p.chars().any(char::is_control))
}
fn target_view(targets: &[Target]) -> Value {
    json!(targets.iter().map(|t| t.review.clone()).collect::<Vec<_>>())
}
fn idle<T>(
    scope: &Scope,
    terms: Option<&Arc<crate::term::Terminals>>,
    work: impl FnOnce() -> Result<T>,
) -> Result<T> {
    crate::lifetime::with_idle_project_at(scope.generation, || {
        if terms.is_some_and(|terms| !terms.list().as_array().is_some_and(|r| r.is_empty())) {
            return Err("Finish or close existing Studio terminals explicitly before reviewing installed CLI ownership or publishing an update".into());
        }
        work()
    })
}
struct Plan {
    id: String,
    scope: Scope,
    release: Release,
    prefix: PathBuf,
    stage: PathBuf,
    review: Value,
    at: i64,
    started: bool,
}
struct Job {
    id: String,
    scope: Scope,
    release: Release,
    prefix: PathBuf,
    stage: PathBuf,
    phase: String,
    seq: u64,
    error: Option<String>,
    staged: Option<Value>,
    outcome: Option<Value>,
    at: i64,
}
#[derive(Default)]
struct State {
    plans: BTreeMap<String, Arc<Mutex<Plan>>>,
    jobs: BTreeMap<String, Arc<Mutex<Job>>>,
}
fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(Mutex::default)
}
fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .ok_or_else(|| format!("Missing CLI installation {k}"))
}
fn input(name: &str, v: &Value) -> Result<Provider> {
    let p = metadata::provider(field(v, "provider")?)?;
    let keys: &[&str] = match name {
        "cli_install_plan" => &["provider"],
        "cli_install_start" => &["provider", "planId", "expectedRevision"],
        "cli_install_status" | "cli_install_publish_plan" => &["provider", "jobId"],
        "cli_install_publish" => &["provider", "jobId", "expectedRevision"],
        _ => return Err("Unsupported CLI installer operation".into()),
    };
    let o = v
        .as_object()
        .ok_or("CLI installer arguments must be an object")?;
    if o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())) {
        return Err(
            "CLI installer accepts only its finite provider and exact returned review/job identity"
                .into(),
        );
    }
    for id in ["planId", "jobId"] {
        if keys.contains(&id) {
            let s = field(v, id)?;
            if s.len() != 36 || !s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
                return Err("Invalid CLI installer identity".into());
            }
        }
    }
    if keys.contains(&"expectedRevision") {
        let s = field(v, "expectedRevision")?;
        if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Exact CLI installer revision required".into());
        }
    }
    Ok(p)
}
pub fn handles(n: &str) -> bool {
    matches!(
        n,
        "cli_install_plan"
            | "cli_install_start"
            | "cli_install_status"
            | "cli_install_publish_plan"
            | "cli_install_publish"
    )
}
pub fn provider_busy(provider: &str) -> bool {
    let provider = match provider {
        "grok" => "grok-build",
        "cline-hub" => "cline",
        _ => provider,
    };
    let index = ACTIVE.load(std::sync::atomic::Ordering::SeqCst);
    let blocked = BLOCKED.load(std::sync::atomic::Ordering::SeqCst);
    metadata::PROVIDERS
        .iter()
        .position(|p| p.id == provider)
        .is_some_and(|i| index == i + 1 || blocked & (1 << i) != 0)
}
fn plan(v: &Value, s: &Scope) -> Result<Arc<Mutex<Plan>>> {
    let p = state()
        .lock()
        .unwrap()
        .plans
        .get(field(v, "planId")?)
        .cloned()
        .ok_or("CLI installation plan expired")?;
    {
        let p = p.lock().unwrap();
        if p.scope != *s
            || p.release.provider.id != field(v, "provider")?
            || crate::core::now_ms() - p.at > TTL
            || p.started
        {
            return Err("CLI installation plan changed, expired or was already consumed".into());
        }
    }
    Ok(p)
}
fn job(v: &Value, s: &Scope) -> Result<Arc<Mutex<Job>>> {
    let j = state()
        .lock()
        .unwrap()
        .jobs
        .get(field(v, "jobId")?)
        .cloned()
        .ok_or("CLI installation job is unavailable")?;
    {
        let j = j.lock().unwrap();
        if j.scope != *s || j.release.provider.id != field(v, "provider")? {
            return Err("CLI installation job belongs to another owner".into());
        }
    }
    Ok(j)
}
fn job_snapshot(j: &Job) -> Value {
    json!({"jobId":j.id,"provider":j.release.provider.id,"phase":j.phase,"sequence":j.seq,"version":j.release.version,"stagedValidated":j.staged.is_some(),"published":j.phase=="published","error":j.error,"outcome":j.outcome,"stage":j.stage,"automaticRetry":false})
}
fn phase(j: &Arc<Mutex<Job>>, next: &str, error: Option<String>, audit: &Audit) {
    let id = {
        let mut j = j.lock().unwrap();
        j.phase = next.into();
        j.seq += 1;
        j.error = error;
        j.id.clone()
    };
    if audit(&id, next).is_err() {
        let mut j = j.lock().unwrap();
        j.error =
            Some("Installer outcome audit failed; inspect this job before another request".into());
    }
}
fn capture_plan(
    scope: &Scope,
    p: Provider,
    terms: &Arc<crate::term::Terminals>,
) -> Result<(Release, PathBuf, Value)> {
    let release = fetch(p)?;
    scope.active()?;
    let prefix = prefix()?;
    let review = idle(scope, Some(terms), || {
        let runtime = runtime()?;
        let targets = owner_targets(&prefix, p, false)?;
        Ok(
            json!({"release":release.review,"runtime":runtime.review,"installedOwners":target_view(&targets),"prefix":prefix,"authorityWitness":revision(&scope.value())?,"effect":EFFECT,"userPathChanged":false}),
        )
    })?;
    Ok((release, prefix, review))
}
fn start_review(p: &Plan, terms: Option<&Arc<crate::term::Terminals>>) -> Result<Value> {
    p.scope.active()?;
    idle(&p.scope, terms, || {
        let runtime = runtime()?;
        let targets = owner_targets(&p.prefix, p.release.provider, false)?;
        let view = json!({"release":p.release.review,"runtime":runtime.review,"installedOwners":target_view(&targets),"prefix":p.prefix,"authorityWitness":revision(&p.scope.value())?,"effect":EFFECT,"userPathChanged":false});
        if view != p.review {
            return Err(
                "Installer runtime or installed package changed; create a fresh plan".into(),
            );
        }
        Ok(json!({"planId":p.id,"stage":p.stage,"plan":view}))
    })
}
pub fn preflight(name: &str, v: &Value, root: &str, session: &str) -> Result<Value> {
    let provider = input(name, v)?;
    let scope = Scope::current(root, session)?;
    match name {
        "cli_install_plan" => Ok(
            json!({"provider":provider.id,"network":"One bounded metadata request to the fixed public HTTPS npm registry; no proxy, credentials, redirects or npm process","url":format!("https://registry.npmjs.org/{}/latest",provider.package)}),
        ),
        "cli_install_start" => {
            let p = plan(v, &scope)?;
            let p = p.lock().unwrap();
            let r = start_review(&p, None)?;
            if field(v, "expectedRevision")? != revision(&r)? {
                return Err("CLI install plan revision changed".into());
            }
            Ok(r)
        }
        "cli_install_status" => {
            let j = job(v, &scope)?;
            let j = j.lock().unwrap();
            Ok(json!({"jobId":j.id,"provider":provider.id}))
        }
        "cli_install_publish_plan" | "cli_install_publish" => {
            let j = job(v, &scope)?;
            let j = j.lock().unwrap();
            let r = publish_review(&j, None, &scope)?;
            if name == "cli_install_publish" && field(v, "expectedRevision")? != revision(&r)? {
                return Err("CLI publication revision changed".into());
            }
            Ok(r)
        }
        _ => unreachable!(),
    }
}
pub fn execute(
    name: &str,
    v: &Value,
    root: &str,
    session: &str,
    accepted: &Value,
    terms: &Arc<crate::term::Terminals>,
    audit: Audit,
) -> Result<Value> {
    let provider = input(name, v)?;
    let scope = Scope::current(root, session)?;
    match name {
        "cli_install_plan" => {
            if preflight(name, v, root, session)? != *accepted {
                return Err("npm metadata request differs from native review".into());
            }
            let (release, prefix, review) = capture_plan(&scope, provider, terms)?;
            let id = crate::core::new_uuid();
            let stage = prefix
                .parent()
                .ok_or("npm profile parent missing")?
                .join(format!(".spalestudio-cli-install-{id}"));
            if stage
                .try_exists()
                .map_err(|_| "Cannot inspect installer staging destination")?
            {
                return Err("Installer staging identity already exists".into());
            }
            let p = Plan {
                id: id.clone(),
                scope,
                release,
                prefix,
                stage,
                review,
                at: crate::core::now_ms(),
                started: false,
            };
            let r = start_review(&p, Some(terms))?;
            let mut state = state().lock().unwrap();
            state.plans.retain(|_, p| {
                p.try_lock()
                    .map_or(true, |p| crate::core::now_ms() - p.at < TTL)
            });
            if state.plans.len() >= 16 {
                return Err("Too many CLI install plans; let previous plans expire".into());
            }
            state.plans.insert(id.clone(), Arc::new(Mutex::new(p)));
            Ok(
                json!({"planId":id,"provider":provider.id,"revision":revision(&r)?,"review":r,"expiresAfterMinutes":15}),
            )
        }
        "cli_install_start" => {
            let p = plan(v, &scope)?;
            let mut p = p.lock().unwrap();
            let reviewed = start_review(&p, Some(terms))?;
            if reviewed != *accepted || revision(&reviewed)? != field(v, "expectedRevision")? {
                return Err("CLI install state changed before start".into());
            }
            let runtime = runtime()?;
            if runtime.review != p.review["runtime"] {
                return Err("npm runtime changed before installer admission".into());
            }
            let busy = Busy::claim(provider)?;
            let mut state = state().lock().unwrap();
            if state.jobs.len() >= 16 {
                return Err(
                    "CLI job history is full for this app session; no staged files were removed"
                        .into(),
                );
            }
            p.started = true;
            let j = Arc::new(Mutex::new(Job {
                id: p.id.clone(),
                scope: p.scope.clone(),
                release: p.release.clone(),
                prefix: p.prefix.clone(),
                stage: p.stage.clone(),
                phase: "preparing".into(),
                seq: 1,
                error: None,
                staged: None,
                outcome: None,
                at: crate::core::now_ms(),
            }));
            let out = job_snapshot(&j.lock().unwrap());
            state.jobs.insert(p.id.clone(), j.clone());
            drop(state);
            drop(p);
            let worker = j.clone();
            let audit_worker = audit.clone();
            phase(&j, "preparing", None, &audit);
            if std::thread::Builder::new()
                .name("reviewed-cli-installer".into())
                .spawn(move || {
                    let _busy = busy;
                    if let Err(e) = stage_job(&worker, runtime, &audit_worker) {
                        phase(&worker, "failed", Some(e), &audit_worker);
                    }
                })
                .is_err()
            {
                phase(
                    &j,
                    "failed",
                    Some("Installer background worker could not start".into()),
                    &audit,
                );
            }
            Ok(out)
        }
        "cli_install_status" => Ok(job_snapshot(&job(v, &scope)?.lock().unwrap())),
        "cli_install_publish_plan" => {
            let j = job(v, &scope)?;
            let j = j.lock().unwrap();
            let r = publish_review(&j, Some(terms), &scope)?;
            Ok(json!({"jobId":j.id,"provider":provider.id,"revision":revision(&r)?,"review":r}))
        }
        "cli_install_publish" => {
            let j = job(v, &scope)?;
            publish(&j, v, accepted, terms, &audit, &scope)
        }
        _ => unreachable!(),
    }
}

static ACTIVE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static BLOCKED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static PROBES: Mutex<[usize; 8]> = Mutex::new([0; 8]);
fn retain_uncertain_installer(provider: Provider, empty: bool) -> bool {
    if !empty {
        let index = metadata::PROVIDERS
            .iter()
            .position(|p| p.id == provider.id)
            .unwrap();
        BLOCKED.fetch_or(1 << index, std::sync::atomic::Ordering::SeqCst);
    }
    !empty
}
pub struct ProbeGuard {
    index: Option<usize>,
}
pub fn probe_guard(provider: &str) -> Result<ProbeGuard> {
    let provider = match provider {
        "grok" => "grok-build",
        "cline-hub" => "cline",
        _ => provider,
    };
    let index = metadata::PROVIDERS.iter().position(|p| p.id == provider);
    let mut counts = PROBES
        .lock()
        .map_err(|_| "Provider probe admission unavailable")?;
    if provider_busy(provider) {
        return Err("This provider is being installed or needs publication recovery; its probe was not started".into());
    }
    if let Some(i) = index {
        counts[i] = counts[i]
            .checked_add(1)
            .ok_or("Provider probe admission limit reached")?;
    }
    Ok(ProbeGuard { index })
}
impl Drop for ProbeGuard {
    fn drop(&mut self) {
        if let Some(i) = self.index {
            let mut counts = PROBES.lock().unwrap_or_else(|e| e.into_inner());
            counts[i] = counts[i].saturating_sub(1);
        }
    }
}
struct Busy;
impl Busy {
    fn claim(p: Provider) -> Result<Self> {
        let index = metadata::PROVIDERS
            .iter()
            .position(|x| x.id == p.id)
            .unwrap()
            + 1;
        let probes = PROBES
            .lock()
            .map_err(|_| "Provider probe admission unavailable")?;
        if probes[index - 1] > 0 {
            return Err("A provider capability/version probe is active; wait for it to finish before installation or publication".into());
        }
        if BLOCKED.load(std::sync::atomic::Ordering::SeqCst) & (1 << (index - 1)) != 0 {
            return Err("This provider has an incomplete publication; inspect its named recovery files and repair it manually before restarting Studio".into());
        }
        ACTIVE
            .compare_exchange(
                0,
                index,
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
            )
            .map_err(|_| "Another reviewed CLI installer is active")?;
        Ok(Self)
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        ACTIVE.store(0, std::sync::atomic::Ordering::SeqCst);
    }
}
pub fn snapshot() -> Value {
    let jobs: Vec<_> = state().lock().unwrap().jobs.values().cloned().collect();
    if jobs.is_empty() { return json!({"scope":null,"jobs":[]}); }
    let Some(account) = crate::automation::current_account_binding() else {
        return json!({"scope":null,"jobs":[]});
    };
    let Ok(generation) = crate::lifetime::project_generation() else {
        return json!({"scope":null,"jobs":[]});
    };
    let project = crate::project::current();
    let rows:Vec<_>=jobs.iter().filter_map(|j|{let j=j.lock().ok()?;if j.scope.account!=account||Some(&j.scope.project)!=project.as_ref()||j.scope.generation!=generation{return None}Some(json!({"jobId":j.id,"provider":j.release.provider.id,"phase":j.phase,"sequence":j.seq,"startedAt":j.at,"blocksLaunch":provider_busy(j.release.provider.id)||matches!(j.phase.as_str(),"preparing"|"downloading"|"installing"|"publishing"|"partial"),"error":j.error}))}).collect();
    json!({"scope":revision(&json!([account,project,generation])).ok(),"jobs":rows})
}
fn create_file(path: &Path, bytes: &[u8]) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut f = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(path)
        .map_err(|_| "Installer staging file appeared or is unavailable")?;
    f.write_all(bytes)
        .and_then(|_| f.sync_all())
        .map_err(|_| "Cannot persist installer staging file")?;
    Ok(f)
}
fn recipe(runtime: &Runtime, stage: &Path, archive: &Path) -> Vec<String> {
    vec![
        runtime.npm.to_string_lossy().into_owned(),
        "install".into(),
        "--global".into(),
        "--prefix".into(),
        stage.join("prefix").to_string_lossy().into_owned(),
        archive.to_string_lossy().into_owned(),
        "--registry=https://registry.npmjs.org".into(),
        "--prefer-online".into(),
        "--prefer-offline=false".into(),
        "--offline=false".into(),
        "--include=optional".into(),
        "--ignore-scripts=false".into(),
        "--foreground-scripts".into(),
        "--no-audit".into(),
        "--no-fund".into(),
        "--package-lock=false".into(),
        "--cache".into(),
        stage.join("cache").to_string_lossy().into_owned(),
        "--userconfig".into(),
        stage.join("user.npmrc").to_string_lossy().into_owned(),
        "--globalconfig".into(),
        stage.join("global.npmrc").to_string_lossy().into_owned(),
    ]
}
fn process_env(runtime: &Runtime, stage: &Path) -> Result<Vec<(String, String)>> {
    let system = windows_system_dir()?;
    let windows = system.parent().ok_or("Windows system parent missing")?;
    let node = runtime.node.parent().ok_or("Node directory missing")?;
    let path = std::env::join_paths([node, system.as_path(), windows])
        .map_err(|_| "Cannot compose fixed installer search path")?;
    let profile = stage.join("profile");
    Ok(vec![
        ("SystemRoot".into(), windows.to_string_lossy().into_owned()),
        ("WINDIR".into(), windows.to_string_lossy().into_owned()),
        (
            "ComSpec".into(),
            system.join("cmd.exe").to_string_lossy().into_owned(),
        ),
        ("PATH".into(), path.to_string_lossy().into_owned()),
        (
            "TEMP".into(),
            stage.join("temp").to_string_lossy().into_owned(),
        ),
        (
            "TMP".into(),
            stage.join("temp").to_string_lossy().into_owned(),
        ),
        ("USERPROFILE".into(), profile.to_string_lossy().into_owned()),
        ("HOME".into(), profile.to_string_lossy().into_owned()),
        (
            "APPDATA".into(),
            profile
                .join("AppData/Roaming")
                .to_string_lossy()
                .into_owned(),
        ),
        (
            "LOCALAPPDATA".into(),
            profile.join("AppData/Local").to_string_lossy().into_owned(),
        ),
        ("CI".into(), "true".into()),
    ])
}
fn windows_system_dir() -> Result<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    let mut buf = [0u16; 32768];
    let n =
        unsafe { windows::Win32::System::SystemInformation::GetSystemDirectoryW(Some(&mut buf)) }
            as usize;
    if n == 0 || n >= buf.len() {
        return Err("Windows system directory is unavailable".into());
    }
    Ok(PathBuf::from(std::ffi::OsString::from_wide(&buf[..n])))
}
fn download(release: &Release, path: &Path) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .share_mode(1)
        .open(path)
        .map_err(|_| "Installer archive destination is unavailable")?;
    let downloader: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(10 * 60)))
        .build()
        .into();
    let mut response = downloader
        .get(&release.tarball)
        .call()
        .map_err(|_| "Pinned npm archive download failed")?;
    if response.status() != 200 {
        return Err("Pinned npm archive returned an unexpected status".into());
    }
    let mut reader = response.body_mut().as_reader();
    let mut hash = Sha512::new();
    let mut total = 0u64;
    let mut buf = [0u8; 65536];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|_| "Pinned npm archive download was interrupted")?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > 1024 * 1024 * 1024 {
            return Err("Pinned npm archive exceeds 1 GiB".into());
        }
        hash.update(&buf[..n]);
        file.write_all(&buf[..n])
            .map_err(|_| "Cannot stage pinned npm archive")?;
    }
    if hash.finalize().as_slice() != release.digest {
        return Err("Pinned npm archive SHA-512 integrity verification failed".into());
    }
    file.sync_all()
        .map_err(|_| "Cannot sync pinned npm archive")?;
    Ok(file)
}
fn resume_suspended(pid: u32) -> Result<()> {
    use windows::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_NO_MORE_FILES},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD,
                THREADENTRY32,
            },
            Threading::{
                GetProcessIdOfThread, OpenThread, ResumeThread, THREAD_QUERY_LIMITED_INFORMATION,
                THREAD_SUSPEND_RESUME,
            },
        },
    };
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)
            .map_err(|_| "Cannot inspect suspended installer thread")?;
        let result = (|| {
            let mut row = THREADENTRY32 {
                dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
                ..Default::default()
            };
            Thread32First(snapshot, &mut row)
                .map_err(|_| "Cannot enumerate suspended installer thread")?;
            let mut ids = Vec::new();
            loop {
                if row.th32OwnerProcessID == pid {
                    ids.push(row.th32ThreadID)
                }
                if Thread32Next(snapshot, &mut row).is_err() {
                    if GetLastError() != ERROR_NO_MORE_FILES {
                        return Err("Installer thread enumeration was incomplete".into());
                    }
                    break;
                }
            }
            if ids.len() != 1 {
                return Err("Installer did not have one suspended startup thread".into());
            }
            let thread = OpenThread(
                THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION,
                false,
                ids[0],
            )
            .map_err(|_| "Cannot access suspended installer thread")?;
            if GetProcessIdOfThread(thread) != pid {
                let _ = CloseHandle(thread);
                return Err("Installer thread owner changed before resume".into());
            }
            let previous = ResumeThread(thread);
            let _ = CloseHandle(thread);
            if previous != 1 {
                return Err(
                    "Installer startup thread did not resume from its expected state".into(),
                );
            }
            Ok(())
        })();
        let _ = CloseHandle(snapshot);
        result
    }
}
fn run_installer(
    runtime: &Runtime,
    stage: &Path,
    archive: &Path,
    scope: &Scope,
    provider: Provider,
) -> Result<()> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    let lease = crate::resource::acquire("npm", "Reviewed CLI installer", "normal", None)?;
    lease.check_start()?;
    let env = process_env(runtime, stage)?;
    scope.active()?;
    let mut owner = crate::lifetime::project_spawn_guard(scope.generation)?;
    let mut child = Command::new(&runtime.node)
        .args(recipe(runtime, stage, archive))
        .env_clear()
        .envs(env)
        .current_dir(stage)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000 | 0x4)
        .spawn()
        .map_err(|_| "Could not create the reviewed suspended npm installer")?;
    let tree = match owner.assign_tree(child.id()) {
        Ok(t) => Arc::new(t),
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(
                "Could not contain the new installer process tree; startup was stopped".into(),
            );
        }
    };
    drop(owner);
    lease.bind_tree(tree.clone(), child.id());
    if scope
        .active()
        .and_then(|_| lease.check_start())
        .and_then(|_| resume_suspended(child.id()))
        .is_err()
    {
        tree.terminate();
        let _ = child.wait();
        if retain_uncertain_installer(provider, tree.wait_empty(Duration::from_secs(5))) {
            lease.defer_until_empty();
            return Err("Installer descendants have not exited; selected provider remains blocked for this app session".into());
        }
        return Err("Installer authority or resource admission changed before execution".into());
    }
    let at = Instant::now();
    let mut result = loop {
        match child.try_wait() {
            Ok(Some(code)) => {
                break if code.success() {
                    Ok(())
                } else {
                    Err(
                        "npm exited unsuccessfully; staging remains and no publication occurred"
                            .into(),
                    )
                }
            }
            Ok(None) => {}
            Err(_) => break Err("Cannot determine the installer exit status".into()),
        }
        if at.elapsed() > Duration::from_secs(30 * 60) {
            break Err(
                "The installer exceeded 30 minutes; only its owned process tree was stopped".into(),
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    tree.terminate();
    let _ = child.wait();
    if retain_uncertain_installer(provider, tree.wait_empty(Duration::from_secs(5))) {
        lease.defer_until_empty();
        result = Err("Installer descendants have not exited; selected provider remains blocked for this app session".into())
    }
    result
}
fn staged(stage: &Path, release: &Release, delete: bool) -> Result<(Vec<Target>, Value)> {
    let prefix = stage.join("prefix");
    let targets = owner_targets(&prefix, release.provider, delete)?;
    if targets.iter().any(|t| t.root.is_none()) {
        return Err(
            "npm did not produce the selected package and all three standard Windows launchers"
                .into(),
        );
    }
    let package = prefix.join("node_modules").join(release.provider.package);
    let f = open(&package.join("package.json"), false, false, false, false)?;
    let doc: Value = serde_json::from_slice(&read(&f, 1024 * 1024)?)
        .map_err(|_| "Staged package metadata is invalid")?;
    if doc["version"] != release.version || doc["name"] != release.provider.package {
        return Err("Staged npm package does not match the exact reviewed release".into());
    }
    let view = target_view(&targets);
    Ok((targets, view))
}
fn stage_job(job: &Arc<Mutex<Job>>, runtime: Runtime, audit: &Audit) -> Result<()> {
    let (scope, release, stage) = {
        let j = job.lock().unwrap();
        (j.scope.clone(), j.release.clone(), j.stage.clone())
    };
    scope.active()?;
    let parent = stage.parent().ok_or("Installer staging parent missing")?;
    let _parents = crate::automation_browser::lock_directory(parent)?;
    fs::create_dir(&stage)
        .map_err(|_| "Installer staging path appeared concurrently or is unavailable")?;
    let _root = open(&stage, true, false, false, false)?;
    for p in [
        "prefix",
        "cache",
        "temp",
        "profile",
        "profile/AppData",
        "profile/AppData/Roaming",
        "profile/AppData/Local",
    ] {
        fs::create_dir(stage.join(p))
            .map_err(|_| "Cannot prepare private installer directories")?;
    }
    let _user = create_file(&stage.join("user.npmrc"), b"")?;
    let _global = create_file(&stage.join("global.npmrc"), b"")?;
    scope.active()?;
    phase(job, "downloading", None, audit);
    let archive = stage.join("package.tgz");
    let _archive = download(&release, &archive)?;
    scope.active()?;
    phase(job, "installing", None, audit);
    run_installer(&runtime, &stage, &archive, &scope, release.provider)?;
    let (_held, view) = staged(&stage, &release, false)?;
    {
        job.lock().unwrap().staged = Some(view);
    }
    phase(job, "ready", None, audit);
    Ok(())
}
fn publish_review(
    j: &Job,
    terms: Option<&Arc<crate::term::Terminals>>,
    scope: &Scope,
) -> Result<Value> {
    if j.phase != "ready" {
        return Err(
            "Only a successfully staged, unpublished CLI job can be reviewed for publication"
                .into(),
        );
    }
    scope.active()?;
    idle(scope, terms, || {
        let (_held, staged) = staged(&j.stage, &j.release, false)?;
        if j.staged.as_ref() != Some(&staged) {
            return Err("Staged CLI bytes changed; publication refused".into());
        }
        let targets = owner_targets(&j.prefix, j.release.provider, false)?;
        Ok(
            json!({"jobId":j.id,"provider":j.release.provider.id,"release":j.release.review,"source":staged,"destinations":target_view(&targets),"authorityWitness":revision(&scope.value())?,"effect":"Publish only this staged package and its three fixed launchers to the normal user npm prefix. Existing selected package/launchers are renamed to unique sibling recovery paths; unknown or changed ownership refuses. Unrelated packages/configuration and User/Machine PATH are unchanged. Original staging is retained; four copies are verified in unique destination siblings before same-parent adoption. This is not one atomic multi-file transaction. Failure retains named partial results/recovery; never force-closes provider tasks, deletes old bytes, probes the installed provider or retries automatically.","userPathChanged":false}),
        )
    })
}
fn move_to(file: &File, parent: &File, name: &std::ffi::OsStr) -> Result<()> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFinalPathNameByHandleW, FILE_NAME_NORMALIZED},
    };
    fn held_path(file: &File) -> Result<PathBuf> {
        let mut buffer = vec![0u16; 32768];
        let n = unsafe {
            GetFinalPathNameByHandleW(
                HANDLE(file.as_raw_handle()),
                &mut buffer,
                FILE_NAME_NORMALIZED,
            )
        } as usize;
        if n == 0 || n >= buffer.len() {
            return Err("Publication handle path is unavailable".into());
        }
        Ok(PathBuf::from(std::ffi::OsString::from_wide(&buffer[..n])))
    }
    let source = held_path(file)?;
    let destination = held_path(parent)?;
    if source.parent().is_none_or(|p| key(p) != key(&destination))
        || name.to_string_lossy().contains(['\\', '/', ':', '\0'])
        || matches!(name.to_str(), Some("") | Some(".") | Some(".."))
    {
        return Err("Publication rename must stay within its held parent".into());
    }
    crate::automation_skills_local::rename_held(file, name).map_err(|_| {
        "Publication target appeared or is busy; no existing destination was replaced".into()
    })
}
fn content_view(rows: &[Value]) -> Value {
    json!(rows
        .iter()
        .map(|r| json!({"path":r["path"],"kind":r["kind"],"bytes":r["bytes"],"sha256":r["sha256"]}))
        .collect::<Vec<_>>())
}
fn copy_pending(source: &Target, pending: &Path) -> Result<Target> {
    let mut held = Vec::new();
    let root;
    if source.directory {
        fs::create_dir(pending).map_err(|_| "Pending CLI directory appeared concurrently")?;
        root = open(pending, true, false, false, true)?;
        let mut rows = source.manifest.clone();
        rows.sort_by_key(|r| {
            (
                if r["kind"] == "directory" { 0 } else { 1 },
                Path::new(r["path"].as_str().unwrap_or(""))
                    .components()
                    .count(),
            )
        });
        let at = Instant::now();
        for row in rows {
            if at.elapsed() > Duration::from_secs(180) {
                return Err("CLI publication copy exceeded its phase bound".into());
            }
            let relative = field(&row, "path")?;
            let target = pending.join(relative);
            if row["kind"] == "directory" {
                fs::create_dir(&target)
                    .map_err(|_| "Pending CLI directory appeared concurrently")?;
                held.push(open(&target, true, false, false, false)?);
                continue;
            }
            let mut input = open(&source.path.join(relative), false, false, false, false)?;
            if identity(&input)? != row["identity"] {
                return Err("Held CLI source identity changed".into());
            }
            let mut output = crate::automation_browser::create_new_file(&target)
                .map_err(|_| "Pending CLI file appeared concurrently")?;
            let id = identity(&output)?;
            let length = row["bytes"]
                .as_u64()
                .ok_or("Held source length unavailable")?;
            let mut total = 0u64;
            let mut buffer = [0u8; 65536];
            loop {
                if at.elapsed() > Duration::from_secs(180) {
                    return Err("CLI publication copy exceeded its phase bound".into());
                }
                let n = input
                    .read(&mut buffer)
                    .map_err(|_| "Cannot read held CLI source")?;
                if n == 0 {
                    break;
                }
                total += n as u64;
                if total > length {
                    return Err("Held CLI source size changed".into());
                }
                output
                    .write_all(&buffer[..n])
                    .map_err(|_| "Cannot write pending CLI copy")?;
            }
            if total != length {
                return Err("Held CLI source size changed".into());
            }
            output
                .sync_all()
                .map_err(|_| "Cannot sync pending CLI copy")?;
            drop(output);
            let file = open(&target, false, false, false, false)?;
            if identity(&file)? != id {
                return Err("Pending CLI identity changed during guard exchange".into());
            }
            held.push(file);
        }
    } else {
        let input = open(&source.path, false, false, false, false)?;
        if identity(&input)? != source.review["item"]["identity"] {
            return Err("Held CLI launcher identity changed".into());
        }
        let output = create_file(pending, &read(&input, 128 * 1024)?)?;
        let id = identity(&output)?;
        drop(output);
        root = open(pending, false, false, false, true)?;
        if identity(&root)? != id {
            return Err("Pending launcher changed during guard exchange".into());
        }
    }
    let mut copied = target_with_sharing(pending.to_owned(), source.directory, false, true)?;
    if source.directory {
        if content_view(&copied.manifest) != content_view(&source.manifest) {
            return Err("Pending CLI tree differs from reviewed source bytes".into());
        }
        let (after, _guards) = inventory(&source.path, false, true, 30000, 8 * 1024 * 1024 * 1024)?;
        if after != source.manifest {
            return Err("Staged CLI namespace changed during publication copy".into());
        }
    } else if copied.review["item"]["witness"] != source.review["item"]["witness"] {
        return Err("Pending CLI launcher differs from reviewed source bytes".into());
    }
    copied.root = Some(root);
    Ok(copied)
}
fn make_parents(targets: &mut [Target], created: &mut Vec<PathBuf>) -> Result<()> {
    let mut paths = std::collections::BTreeSet::new();
    for t in targets.iter() {
        for p in &t.missing {
            paths.insert(p.clone());
        }
    }
    let mut paths: Vec<_> = paths.into_iter().collect();
    paths.sort_by_key(|p| p.components().count());
    for p in paths {
        fs::create_dir(&p)
            .map_err(|_| "A missing npm parent appeared concurrently; publication stopped")?;
        created.push(p.clone());
        let held = open(&p, true, false, false, false)?;
        targets[0].parents.push(held);
    }
    Ok(())
}
fn publish(
    job: &Arc<Mutex<Job>>,
    v: &Value,
    accepted: &Value,
    terms: &Arc<crate::term::Terminals>,
    audit: &Audit,
    caller: &Scope,
) -> Result<Value> {
    let provider = { job.lock().unwrap().release.provider };
    let _busy = Busy::claim(provider)?;
    let (scope, stage, prefix, release, expected) = {
        let j = job.lock().unwrap();
        let r = publish_review(&j, Some(terms), caller)?;
        if r != *accepted || field(v, "expectedRevision")? != revision(&r)? {
            return Err("CLI publication differs from its exact native approval".into());
        }
        (
            caller.clone(),
            j.stage.clone(),
            j.prefix.clone(),
            j.release.clone(),
            r,
        )
    };
    let provider_bit = 1usize
        << metadata::PROVIDERS
            .iter()
            .position(|p| p.id == provider.id)
            .unwrap();
    BLOCKED.fetch_or(provider_bit, std::sync::atomic::Ordering::SeqCst);
    phase(job, "publishing", None, audit);
    let result = idle(&scope, Some(terms), || {
        publish_files(&stage, &prefix, &release, &expected, || {
            scope.authority_active()
        })
    });
    match result {
        Ok(outcome) => {
            let complete = outcome["complete"] == true;
            if complete {
                BLOCKED.fetch_and(!provider_bit, std::sync::atomic::Ordering::SeqCst);
            }
            job.lock().unwrap().outcome = Some(outcome);
            phase(
                job,
                if complete { "published" } else { "partial" },
                None,
                audit,
            );
            Ok(job_snapshot(&job.lock().unwrap()))
        }
        Err(e) => {
            phase(job, "partial", Some(e), audit);
            Ok(job_snapshot(&job.lock().unwrap()))
        }
    }
}

#[cfg(all(test, windows))]
#[path = "automation_cli_install_tests.rs"]
mod tests;

fn publish_files(
    stage: &Path,
    prefix: &Path,
    release: &Release,
    expected: &Value,
    mut authorize: impl FnMut() -> Result<()>,
) -> Result<Value> {
    let provider = release.provider;
    let (sources, source_view) = staged(&stage, &release, false)?;
    let mut targets = owner_targets(&prefix, provider, true)?;
    if source_view != expected["source"] || target_view(&targets) != expected["destinations"] {
        return Err("CLI source/destination changed during publication admission".into());
    }
    authorize()?;
    let mut created = Vec::new();
    if let Err(error) = make_parents(&mut targets, &mut created) {
        return Ok(
            json!({"complete":false,"outcomes":[],"failure":error,"createdParents":created,"userPathChanged":false,"providerExecuted":false,"retrySafe":false}),
        );
    }
    let mut outcomes = Vec::new();
    let mut published = Vec::new();
    let mut failure = None;
    for index in 0..targets.len() {
        let target = &mut targets[index];
        let source = &sources[index];
        let pending = target
            .path
            .with_file_name(format!(".spale-pending-cli-{}", crate::core::new_uuid()));
        let mut recovery = None;
        let mut old_restored = true;
        let mut adopted_path = None;
        let result = (|| -> Result<Value> {
            authorize()?;
            let parent_path = target.path.parent().ok_or("Publication parent missing")?;
            let parent = open(parent_path, true, false, false, false)?;
            let mut copied = copy_pending(source, &pending)?;
            let backup = target.path.with_file_name(format!(
                "{}.spale-recovery-{}",
                target.path.file_name().unwrap().to_string_lossy(),
                crate::core::new_uuid()
            ));
            authorize()?;
            {
                let before =
                    target_with_sharing(target.path.clone(), target.directory, false, true)?;
                if before.review["item"] != target.review["item"] {
                    return Err(
                        "Installed CLI namespace changed while its publication copy was prepared"
                            .into(),
                    );
                }
            }
            target.children.clear();
            if let Some(old) = &target.root {
                crate::automation_skills_local::rename_held(old, backup.file_name().unwrap())?;
                recovery = Some(backup.clone());
                old_restored = false;
                let recovered = target_with_sharing(backup, target.directory, false, true)?;
                if recovered.review["item"] != target.review["item"] {
                    return Err(
                        "Retained CLI recovery changed during relocation; publication stopped"
                            .into(),
                    );
                }
            }
            copied.children.clear();
            let adopted = authorize().and_then(|_| {
                move_to(
                    copied.root.as_ref().ok_or("Held CLI copy unavailable")?,
                    &parent,
                    target.path.file_name().unwrap(),
                )
            });
            if let Err(e) = adopted {
                old_restored = if let Some(old) = &target.root {
                    crate::automation_skills_local::rename_held(
                        old,
                        target.path.file_name().unwrap(),
                    )
                    .is_ok()
                } else {
                    true
                };
                return Ok(
                    json!({"path":target.path,"published":false,"error":e,"recovery":recovery,"oldRestored":old_restored,"pendingRetained":pending}),
                );
            }
            adopted_path = Some(target.path.clone());
            let mut after =
                target_with_sharing(target.path.clone(), target.directory, false, true)?;
            if after.review["item"] != copied.review["item"] {
                return Err(
                    "Published CLI copy changed during adoption; provider remains blocked".into(),
                );
            }
            after.root = copied.root.take();
            published.push(after);
            Ok(
                json!({"path":target.path,"published":true,"recovery":recovery,"oldBytesDeleted":false}),
            )
        })();
        match result {
            Ok(row) => {
                let ok = row["published"] == true;
                outcomes.push(row);
                if !ok {
                    failure = Some("A guarded CLI publication move failed".to_string());
                    break;
                }
            }
            Err(e) => {
                outcomes.push(
                    json!({"path":target.path,"published":false,"error":e,"oldBytesDeleted":false,"pendingPath":pending,"adoptedCopyPath":adopted_path,"recovery":recovery,"oldRestored":old_restored}),
                );
                failure = Some(e);
                break;
            }
        }
    }
    if failure.is_none() {
        match owner_targets_with_sharing(&prefix, provider, false, true) {
            Ok(after) => {
                for (index, t) in after.iter().enumerate() {
                    let expected = &published[index].review["item"];
                    if t.review["item"] != *expected {
                        failure = Some(
                            "Published bytes or identities changed during final verification"
                                .into(),
                        );
                        break;
                    }
                }
            }
            Err(_) => failure = Some("Published package verification was incomplete".into()),
        }
    }
    Ok(
        json!({"complete":failure.is_none(),"outcomes":outcomes,"failure":failure,"createdParents":created,"originalStagingRetained":true,"userPathChanged":false,"providerExecuted":false,"retrySafe":false}),
    )
}
