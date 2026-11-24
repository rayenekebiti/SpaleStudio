use std::path::{Path, PathBuf};
use std::sync::Mutex;

const REGISTER_JS: &str = include_str!(concat!(env!("OUT_DIR"), "/spale_root_inbox_register.js"));
const PLUGIN_JSON: &str = "{ \"name\": \"spale-root-inbox\", \"version\": \"0.1.0\", \"description\": \"SpaleStudio bus messages for this tile into its main conversation via $.prompt.submit\", \"types\": \"./types/index.d.ts\" }\n";
const HOOKS_JSON: &str = "{ \"modules\": [\"./register.js\"] }\n";
const TYPES_DTS: &str = include_str!("../../claude-mod/spale-root-inbox/types/index.d.ts");

pub(crate) const FILES: [(&str, &str); 4] = [
    (".claude-plugin/plugin.json", PLUGIN_JSON),
    ("types/index.d.ts", TYPES_DTS),
    ("hooks/hooks.json", HOOKS_JSON),
    ("hooks/register.js", REGISTER_JS),
];
pub(crate) const FOLDER: [&str; 2] = ["claude-mod", "spale-root-inbox"];
pub(crate) const OPT_IN: &str = "root-inbox.on";

static PUBLISHED: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn enable() -> bool {
    enable_at(crate::core::dev_instance(), &crate::core::bridge_dir())
}

pub(crate) fn decide(dev: bool, root: &Path) -> bool {
    !dev || plain_file(&root.join(OPT_IN))
}

pub(crate) fn enable_at(dev: bool, root: &Path) -> bool {
    if !decide(dev, root) { return false; }
    if std::fs::symlink_metadata(root).is_err() && std::fs::create_dir_all(root).is_err() {
        crate::logline("[agent-bus] root inbox: stays off, its folder could not be created");
        return false;
    }
    match publish(root) {
        Ok(folder) => {
            *PUBLISHED.lock().unwrap_or_else(|e| e.into_inner()) = Some(folder);
            super::set_root_inbox(true);
            crate::logline(if dev { "[agent-bus] root inbox: on for this dev instance (opt-in present); plugin published" }
                else { "[agent-bus] root inbox: on; plugin published" });
            true
        }
        Err(why) => { crate::logline(&format!("[agent-bus] root inbox: stays off, the plugin was not published: {why}")); false }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Spawn<'a> {
    pub provider: Option<&'a str>,
    pub file: &'a str,
    pub direct: bool,
}

pub(crate) fn launch_args(spawn: &Spawn) -> Vec<String> {
    if !super::root_inbox_on() || !spawn.direct || spawn.provider != Some("claude") { return Vec::new(); }
    let Some(folder) = PUBLISHED.lock().unwrap_or_else(|e| e.into_inner()).clone() else { return Vec::new() };
    if let Err(why) = verify(&folder) {
        crate::logline(&format!("[agent-bus] root inbox: no plugin for this Claude tile, its files are not the published ones: {why}"));
        return Vec::new();
    }
    match super::socket_owner::file_sha256(spawn.file) {
        Ok(sha256) if pinned(&sha256) => vec!["--plugin-dir".into(), folder.to_string_lossy().into_owned()],
        Ok(sha256) => {
            crate::logline(&format!("[agent-bus] root inbox: no plugin for this Claude tile, its executable ({}…) is not a pinned Claude Code build", &sha256[..12]));
            Vec::new()
        }
        Err(why) => { crate::logline(&format!("[agent-bus] root inbox: no plugin for this Claude tile: {why}")); Vec::new() }
    }
}

fn pinned(sha256: &str) -> bool {
    #[cfg(test)]
    if tests::PIN.lock().unwrap_or_else(|e| e.into_inner()).as_deref() == Some(sha256) { return true; }
    super::socket_owner::PINNED_CLAUDE_CODE.iter().any(|(_, pin)| *pin == sha256)
}

pub(crate) fn publish(root: &Path) -> Result<PathBuf, String> {
    plain_dir(root)?;
    let mut folder = root.to_path_buf();
    for part in FOLDER { folder.push(part); dir_in(&folder)?; }
    for (rel, bytes) in FILES {
        let path = folder.join(rel);
        dir_in(path.parent().ok_or("no parent")?)?;
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if reparse(&meta) || !meta.is_file() => return Err(format!("{rel} is not a plain file")),
            Ok(_) if std::fs::read(&path).map_err(|e| e.to_string())? == bytes.as_bytes() => continue,
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{rel}: {e}")),
        }
        let temp = path.with_file_name(format!(".{}.{}.publishing", path.file_name().and_then(|n| n.to_str()).unwrap_or("file"), std::process::id()));
        let written = (|| -> std::io::Result<()> {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
            file.write_all(bytes.as_bytes())?;
            file.sync_all()?;
            drop(file);
            std::fs::rename(&temp, &path)
        })();
        if let Err(e) = written { let _ = std::fs::remove_file(&temp); return Err(format!("{rel}: {e}")); }
    }
    verify(&folder)?;
    let (real_root, real_folder) = (std::fs::canonicalize(root).map_err(|e| e.to_string())?, std::fs::canonicalize(&folder).map_err(|e| e.to_string())?);
    if !real_folder.starts_with(&real_root) { return Err("the plugin folder resolves outside the bridge dir".into()); }
    Ok(folder)
}

pub(crate) fn verify(folder: &Path) -> Result<(), String> {
    plain_dir(folder)?;
    let mut expected: Vec<String> = FILES.iter().map(|(rel, _)| rel.to_string()).collect();
    expected.extend([".claude-plugin".to_string(), "hooks".to_string(), "types".to_string()]);
    expected.sort();
    let mut found = Vec::new();
    walk(folder, folder, &mut found)?;
    found.sort();
    if found != expected { return Err(format!("the plugin folder holds {found:?}, not exactly {expected:?}")); }
    for (rel, bytes) in FILES {
        if std::fs::read(folder.join(rel)).map_err(|e| e.to_string())? != bytes.as_bytes() { return Err(format!("{rel} is not the embedded file")); }
    }
    Ok(())
}

fn walk(base: &Path, dir: &Path, found: &mut Vec<String>) -> Result<(), String> {
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let meta = std::fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
        let rel = entry.path().strip_prefix(base).map_err(|e| e.to_string())?.to_string_lossy().replace('\\', "/");
        if reparse(&meta) { return Err(format!("{rel} is a link")); }
        found.push(rel);
        if meta.is_dir() { walk(base, &entry.path(), found)?; }
    }
    Ok(())
}

fn plain_dir(path: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if reparse(&meta) || !meta.is_dir() { return Err(format!("{} is not a plain folder", path.display())); }
    Ok(())
}

fn dir_in(path: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => plain_dir(path),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir(path).map_err(|e| format!("{}: {e}", path.display()))?;
            plain_dir(path)
        }
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

fn plain_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file() && !reparse(&meta))
}

fn reparse(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    { use std::os::windows::fs::MetadataExt; meta.file_type().is_symlink() || meta.file_attributes() & 0x400 != 0 }
    #[cfg(not(windows))]
    { meta.file_type().is_symlink() }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) static PIN: Mutex<Option<String>> = Mutex::new(None);

    pub(crate) struct Armed { _switch: std::sync::MutexGuard<'static, ()> }
    pub(crate) fn armed(on: bool, folder: Option<PathBuf>, pin: Option<String>) -> Armed {
        let switch = super::super::tests::switch_guard();
        super::super::set_root_inbox(on);
        *PUBLISHED.lock().unwrap_or_else(|e| e.into_inner()) = folder;
        *PIN.lock().unwrap_or_else(|e| e.into_inner()) = pin;
        Armed { _switch: switch }
    }
    impl Drop for Armed {
        fn drop(&mut self) {
            super::super::set_root_inbox(false);
            *PUBLISHED.lock().unwrap_or_else(|e| e.into_inner()) = None;
            *PIN.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("spale-root-inbox-{tag}-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn sha(bytes: &[u8]) -> String { use sha2::Digest; sha2::Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect() }
    fn snapshot(dir: &Path) -> Vec<(String, String)> {
        let mut out = Vec::new();
        fn go(base: &Path, dir: &Path, out: &mut Vec<(String, String)>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                let rel = p.strip_prefix(base).unwrap().to_string_lossy().to_string();
                if p.is_dir() { out.push((rel, "<dir>".into())); go(base, &p, out); } else { out.push((rel, sha(&std::fs::read(&p).unwrap()))); }
            }
        }
        go(dir, dir, &mut out);
        out.sort();
        out
    }
    fn junction(link: &Path, target: &Path) {
        let cmd = PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into())).join("System32").join("cmd.exe");
        use std::os::windows::process::CommandExt;
        let status = std::process::Command::new(cmd).args(["/D", "/C", "mklink", "/J"]).arg(link).arg(target)
            .creation_flags(0x0800_0000).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().unwrap();
        assert!(status.success(), "making the test junction failed");
        assert!(reparse(&std::fs::symlink_metadata(link).unwrap()));
    }

    #[test]
    fn publication_writes_exactly_the_embedded_bytes_and_rewrites_nothing_unchanged() {
        let root = scratch("publish");
        let folder = publish(&root).unwrap();
        assert_eq!(folder, root.join("claude-mod").join("spale-root-inbox"));
        for (rel, bytes) in FILES { assert_eq!(std::fs::read(folder.join(rel)).unwrap(), bytes.as_bytes(), "{rel}"); }
        assert_eq!(std::fs::read(folder.join("hooks/register.js")).unwrap(), REGISTER_JS.as_bytes(), "the build's own register.js, byte for byte");
        assert!(!REGISTER_JS.contains("import("), "a module holding import() does not load");
        let written: Vec<_> = FILES.iter().map(|(rel, _)| std::fs::metadata(folder.join(rel)).unwrap().modified().unwrap()).collect();
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert_eq!(publish(&root).unwrap(), folder);
        let again: Vec<_> = FILES.iter().map(|(rel, _)| std::fs::metadata(folder.join(rel)).unwrap().modified().unwrap()).collect();
        assert_eq!(written, again, "unchanged files are not rewritten (a watched --plugin-dir folder reloads on change)");
        std::fs::write(folder.join("hooks/register.js"), b"tampered").unwrap();
        assert!(verify(&folder).is_err());
        publish(&root).unwrap();
        assert_eq!(std::fs::read(folder.join("hooks/register.js")).unwrap(), REGISTER_JS.as_bytes());
        std::fs::write(folder.join("hooks/extra.js"), b"foreign").unwrap();
        assert!(publish(&root).unwrap_err().contains("not exactly"));
        assert!(folder.join("hooks/extra.js").exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn no_link_redirects_a_write_out_of_the_bridge_dir() {
        let root = scratch("links");
        let outside = scratch("outside");
        let before = snapshot(&outside);
        junction(&root.join("claude-mod"), &outside);
        assert!(publish(&root).unwrap_err().contains("not a plain folder"));
        assert_eq!(snapshot(&outside), before, "nothing written through the junction");
        std::fs::remove_dir(root.join("claude-mod")).unwrap();
        let folder = publish(&root).unwrap();
        std::fs::remove_dir_all(folder.join("hooks")).unwrap();
        junction(&folder.join("hooks"), &outside);
        assert!(publish(&root).is_err());
        assert_eq!(snapshot(&outside), before);
        std::fs::remove_dir(folder.join("hooks")).unwrap();
        publish(&root).unwrap();
        let victim = outside.join("victim.js");
        std::fs::write(&victim, b"outside, must stay").unwrap();
        std::fs::remove_file(folder.join("hooks/register.js")).unwrap();
        std::fs::hard_link(&victim, folder.join("hooks/register.js")).unwrap();
        publish(&root).unwrap();
        assert_eq!(std::fs::read(&victim).unwrap(), b"outside, must stay");
        assert_eq!(std::fs::read(folder.join("hooks/register.js")).unwrap(), REGISTER_JS.as_bytes());
        let linked_root = scratch("linked-root-parent").join("root");
        junction(&linked_root, &outside);
        assert!(publish(&linked_root).is_err());
        std::fs::remove_dir(&linked_root).unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        std::fs::remove_dir_all(&outside).unwrap();
    }

    #[test]
    fn the_dev_opt_in_publishes_only_under_the_dev_bridge_dir_and_leaves_release_files_byte_identical() {
        assert!(crate::core::dev_instance());
        assert_eq!(crate::core::bridge_dir(), crate::core::user_data_path().join("dev-instance"));
        let release = scratch("dev-opt-in");
        let dev = release.join("dev-instance");
        std::fs::create_dir_all(release.join("claude-mod").join("spale-root-inbox").join("hooks")).unwrap();
        for (rel, text) in [("agent-connection.json", "release locator"), ("spale-bus.mjs", "release helper"), ("claude-mod/spale-root-inbox/hooks/register.js", "a release-side file")] {
            std::fs::write(release.join(rel), text).unwrap();
        }
        let _armed = armed(false, None, None);
        std::fs::create_dir_all(&dev).unwrap();
        let _ = std::fs::remove_file(dev.join(OPT_IN));
        let _ = std::fs::remove_dir_all(dev.join("claude-mod"));
        assert!(!enable_at(true, &dev), "no opt-in: nothing");
        assert!(!super::super::root_inbox_on());
        assert!(!dev.join("claude-mod").exists());
        let outside_dev = |s: Vec<(String, String)>| s.into_iter().filter(|(rel, _)| !rel.starts_with("dev-instance") && rel != "boot.log").collect::<Vec<_>>();
        let before = outside_dev(snapshot(&release));
        std::fs::write(dev.join(OPT_IN), b"").unwrap();
        assert!(enable_at(true, &dev));
        assert!(super::super::root_inbox_on());
        assert!(verify(&dev.join("claude-mod").join("spale-root-inbox")).is_ok());
        assert_eq!(outside_dev(snapshot(&release)), before, "every release-side file byte-identical, nothing new outside dev-instance");
        std::fs::remove_file(dev.join(OPT_IN)).unwrap();
        std::fs::remove_dir_all(release).unwrap();
    }

    #[test]
    fn the_release_turns_it_on_without_an_opt_in_and_a_dev_instance_only_with_one() {
        let base = scratch("decide");
        let (release, dev) = (base.join("release-bridge"), base.join("dev-bridge"));
        std::fs::create_dir_all(&dev).unwrap();
        assert!(decide(false, &release), "the release: always");
        assert!(!decide(true, &dev), "a dev instance: not without its opt-in");
        std::fs::create_dir(dev.join(OPT_IN)).unwrap();
        assert!(!decide(true, &dev), "a folder named like the opt-in is no opt-in");
        std::fs::remove_dir(dev.join(OPT_IN)).unwrap();
        std::fs::write(dev.join(OPT_IN), b"").unwrap();
        assert!(decide(true, &dev));
        {
            let _armed = armed(false, None, None);
            assert!(!release.exists());
            assert!(enable_at(false, &release));
            assert!(super::super::root_inbox_on());
            assert!(verify(&release.join("claude-mod").join("spale-root-inbox")).is_ok());
            assert!(enable_at(true, &dev));
            assert!(verify(&dev.join("claude-mod").join("spale-root-inbox")).is_ok());
        }
        {
            let _armed = armed(false, None, None);
            let bare = base.join("dev-without-opt-in");
            std::fs::create_dir_all(&bare).unwrap();
            assert!(!enable_at(true, &bare));
            assert!(!super::super::root_inbox_on());
            assert!(!bare.join("claude-mod").exists());
        }
        {
            let _armed = armed(false, None, None);
            let outside = scratch("decide-outside");
            let linked = base.join("linked-release-bridge");
            junction(&linked, &outside);
            assert!(!enable_at(false, &linked));
            assert!(!super::super::root_inbox_on());
            assert!(snapshot(&outside).is_empty(), "nothing written through the link");
            std::fs::remove_dir(&linked).unwrap();
            std::fs::remove_dir_all(&outside).unwrap();
        }
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn the_flag_is_added_only_for_a_direct_claude_spawn_of_a_pinned_build_with_the_published_files() {
        let root = scratch("decide");
        let folder = publish(&root).unwrap();
        let exe = root.join("stand-in.exe");
        std::fs::write(&exe, b"a synthetic executable, never run").unwrap();
        let pin = sha(b"a synthetic executable, never run");
        let file = exe.to_string_lossy().to_string();
        let expect = vec!["--plugin-dir".to_string(), folder.to_string_lossy().to_string()];
        let direct = Spawn { provider: Some("claude"), file: &file, direct: true };
        {
            let _a = armed(true, Some(folder.clone()), Some(pin.clone()));
            assert_eq!(launch_args(&direct), expect);
            assert!(launch_args(&Spawn { provider: Some("codex"), ..direct }).is_empty(), "not Claude");
            assert!(launch_args(&Spawn { provider: None, ..direct }).is_empty());
            assert!(launch_args(&Spawn { direct: false, ..direct }).is_empty(), "Swarm/queued/reviewed/automation/WSL/teleport/headless");
            std::fs::write(folder.join("hooks/hooks.json"), b"{}").unwrap();
            assert!(launch_args(&direct).is_empty());
            publish(&root).unwrap();
            assert_eq!(launch_args(&direct), expect);
        }
        { let _a = armed(false, Some(folder.clone()), Some(pin.clone())); assert!(launch_args(&direct).is_empty(), "rootInbox off"); }
        { let _a = armed(true, None, Some(pin.clone())); assert!(launch_args(&direct).is_empty(), "nothing published"); }
        { let _a = armed(true, Some(folder.clone()), None); assert!(launch_args(&direct).is_empty(), "not a pinned build"); }
        std::fs::remove_dir_all(&root).unwrap();
    }
}
