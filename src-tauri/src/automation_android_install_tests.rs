use super::*;
use std::io::Cursor;
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!(
            "spale-install-pipeline-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
    fn scope(&self) -> Scope {
        Scope {
            account: Some(31),
            generation: 77,
            root: path_key(&self.0),
            sdk: self.0.join("sdk"),
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        assert_eq!(self.0.parent(), Some(std::env::temp_dir().as_path()));
        assert!(self
            .0
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("spale-install-pipeline-"));
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn xml(id: &str, release: &str) -> String {
    let parts: Vec<_> = release.split('.').collect();
    format!("<r:repository xmlns:r='http://schemas.android.com/repository/android/common/02'><localPackage path='{id}'><revision><major>{}</major><minor>{}</minor><micro>{}</micro></revision></localPackage></r:repository>",parts[0],parts[1],parts[2])
}
fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, body) in entries {
        zip.start_file(
            *name,
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored),
        )
        .unwrap();
        zip.write_all(body).unwrap();
    }
    zip.finish().unwrap().into_inner()
}
fn sample() -> Vec<u8> {
    zip(&[
        (
            "platform-tools/source.properties",
            b"Pkg.Revision=35.0.1\nPkg.Path=platform-tools\n",
        ),
        (
            "platform-tools/adb.exe",
            b"synthetic non-executable fixture bytes",
        ),
        ("platform-tools/fastboot.exe", b"fixture"),
    ])
}
fn fixture_row(id: &str, release: &str, body: &[u8]) -> Value {
    let terms = "Exact fixture licence.\nA second line which must reach native review unchanged.";
    json!({"key":format!("{id}@{release}"),"id":id,"revision":release,"label":"Synthetic SDK package","archive":{"url":"https://dl.google.com/android/repository/fixture.zip","size":body.len(),"checksum":{"algorithm":"sha256","value":sha(body)}},"dependencies":[],"licence":{"id":"fixture-licence","text":terms,"sha256":sha(terms.as_bytes())},"localPackageXml":xml(id,release)})
}
fn plan(fixture: &Fixture, rows: &[Value], key: &str) -> Plan {
    let scope = fixture.scope();
    let (packages, installed, targets) = resolve_packages(&scope, rows, key).unwrap();
    Plan {
        scope,
        id: "fixture-immutable-plan".into(),
        at: now(),
        packages,
        installed,
        targets,
        accepted: false,
        staged: None,
        published: None,
    }
}
fn stage(plan: &mut Plan, body: &[u8]) {
    plan.staged = Some(
        stage_with(plan, |recipe, path| {
            archive::stage_with_reader(recipe, path, Cursor::new(body))
        })
        .unwrap(),
    );
}

#[test]
fn automation_android_install_workflow_separate_legal_consent_and_create_only_publication() {
    let f = Fixture::new();
    let body = sample();
    let row = fixture_row("platform-tools", "35.0.1", &body);
    let mut p = plan(&f, &[row.clone()], row["key"].as_str().unwrap());
    let before = plan_view(&p, false).unwrap();
    assert!(before.get("completeLicenceTexts").is_none());
    let legal = plan_view(&p, true).unwrap();
    assert_eq!(
        legal["completeLicenceTexts"][0]["text"],
        row["licence"]["text"]
    );
    assert_eq!(legal["revision"], before["revision"]);
    assert!(stage_with(&p, |_, _| panic!(
        "no download before separate native consent"
    ))
    .is_err());
    p.accepted = true;
    assert_ne!(
        plan_view(&p, false).unwrap()["revision"],
        before["revision"]
    );
    stage(&mut p, &body);
    let staged = p.staged.as_ref().unwrap().packages[0].path.clone();
    assert!(fs::write(staged.join("adb.exe"), b"tamper").is_err());
    let result = publish_with(&mut p, |_, _| Ok(())).unwrap();
    assert_eq!(result["complete"], true, "{result}");
    assert_eq!(result["published"].as_array().unwrap().len(), 1);
    let target = f.scope().sdk.join("platform-tools");
    assert_eq!(
        fs::read(target.join("adb.exe")).unwrap(),
        b"synthetic non-executable fixture bytes"
    );
    let receipt: Value =
        serde_json::from_slice(&fs::read(target.join(".spale-install-receipt.json")).unwrap())
            .unwrap();
    assert_eq!(receipt["licence"]["sha256"], row["licence"]["sha256"]);
    assert_eq!(receipt["sdkManagerLicenceFilesWritten"], false);
    assert!(!f.scope().sdk.join("licenses").exists());
    assert_eq!(
        metadata::installed(&fs::read(target.join("package.xml")).unwrap()).unwrap()["id"],
        "platform-tools"
    );
    assert_eq!(result["startedExecutables"], false);
    assert!(resolve_packages(&f.scope(), &[row.clone()], row["key"].as_str().unwrap()).is_err());
}
#[test]
fn automation_android_install_workflow_dependencies_are_exact_and_existing_metadata_is_bound() {
    let f = Fixture::new();
    let body = sample();
    let dep = fixture_row("platform-tools", "35.0.1", &body);
    let mut chosen = fixture_row("emulator", "35.1.0", &body);
    chosen["dependencies"] = json!([{"id":"platform-tools","minRevision":"35.0.0"}]);
    assert!(resolve_packages(
        &f.scope(),
        &[chosen.clone()],
        chosen["key"].as_str().unwrap()
    )
    .is_err());
    let rows = [chosen.clone(), dep];
    let (packages, _, _) =
        resolve_packages(&f.scope(), &rows, chosen["key"].as_str().unwrap()).unwrap();
    assert_eq!(packages.len(), 2);
    let installed = f.scope().sdk.join("platform-tools");
    fs::create_dir_all(&installed).unwrap();
    fs::write(
        installed.join("package.xml"),
        xml("platform-tools", "35.0.1"),
    )
    .unwrap();
    let p = plan(&f, &rows, chosen["key"].as_str().unwrap());
    assert_eq!(p.packages.len(), 1);
    assert_eq!(p.installed.len(), 1);
    unchanged_destinations(&p).unwrap();
    fs::write(
        installed.join("package.xml"),
        xml("platform-tools", "35.0.2"),
    )
    .unwrap();
    assert!(unchanged_destinations(&p).is_err());
}
#[test]
fn automation_android_install_workflow_collision_preserves_concurrent_content_and_stage() {
    let f = Fixture::new();
    let body = sample();
    let row = fixture_row("platform-tools", "35.0.1", &body);
    let mut p = plan(&f, &[row.clone()], row["key"].as_str().unwrap());
    p.accepted = true;
    stage(&mut p, &body);
    let result = publish_with(&mut p, |_, target| {
        fs::create_dir(target).unwrap();
        fs::write(target.join("user-work"), b"preserve").unwrap();
        Ok(())
    })
    .unwrap();
    assert_eq!(result["complete"], false);
    assert_eq!(
        fs::read(f.scope().sdk.join("platform-tools/user-work")).unwrap(),
        b"preserve"
    );
    assert!(p.staged.as_ref().unwrap().packages[0]
        .path
        .join("adb.exe")
        .exists());
    assert!(p.published.is_some());
}
#[test]
fn automation_android_install_workflow_namespace_or_source_metadata_drift_is_refused() {
    let f = Fixture::new();
    let body = sample();
    let row = fixture_row("platform-tools", "35.0.1", &body);
    let mut p = plan(&f, &[row.clone()], row["key"].as_str().unwrap());
    p.accepted = true;
    stage(&mut p, &body);
    let path = p.staged.as_ref().unwrap().packages[0].path.clone();
    fs::write(path.join("late-child"), b"concurrent").unwrap();
    let result = publish_with(&mut p, |_, _| Ok(())).unwrap();
    assert_eq!(result["complete"], false);
    assert!(!f.scope().sdk.join("platform-tools").exists());
    assert_eq!(fs::read(path.join("late-child")).unwrap(), b"concurrent");
    let wrong = zip(&[
        ("source.properties", b"Pkg.Revision=99.0.0"),
        ("adb.exe", b"fake"),
        ("fastboot.exe", b"fake"),
    ]);
    let row = fixture_row("platform-tools", "35.0.1", &wrong);
    let mut p = plan(&f, &[row.clone()], row["key"].as_str().unwrap());
    p.accepted = true;
    assert!(stage_with(&p, |recipe, path| archive::stage_with_reader(
        recipe,
        path,
        Cursor::new(&wrong)
    ))
    .err()
    .unwrap()
    .contains("revision differs"));
}
#[test]
fn automation_android_install_workflow_scope_expiry_and_revision_bind_exact_state() {
    let f = Fixture::new();
    let body = sample();
    let row = fixture_row("platform-tools", "35.0.1", &body);
    let p = plan(&f, &[row.clone()], row["key"].as_str().unwrap());
    let scope = p.scope.clone();
    let id = p.id.clone();
    let p = Arc::new(Mutex::new(p));
    let mut c = Cache::default();
    c.plans.insert(id.clone(), p.clone());
    let lock = p.lock().unwrap();
    prune(&mut c, &scope);
    assert!(
        c.plans.contains_key(&id),
        "a busy action must retain its state"
    );
    drop(lock);
    p.lock().unwrap().scope.account = Some(32);
    prune(&mut c, &scope);
    assert!(c.plans.is_empty());
    let mut p = plan(&f, &[row.clone()], row["key"].as_str().unwrap());
    let first = plan_view(&p, false).unwrap()["revision"].clone();
    p.scope.generation += 1;
    assert_ne!(plan_view(&p, false).unwrap()["revision"], first);
    p.packages[0]["licence"]["text"] = json!("changed legal text");
    assert!(plan_view(&p, true).is_err());
    for id in [
        "../escape",
        "platform-tools;../../escape",
        "cmdline-tools;..",
        "system-images;android-35;google_apis;x86_64;extra",
    ] {
        assert!(destination(&scope.sdk, id).is_err());
    }
    assert!(sources("https://caller.invalid").is_err());
}

#[test]
fn automation_android_install_workflow_late_scope_refusal_keeps_metadata_inactive() {
    let f = Fixture::new();
    let body = sample();
    let row = fixture_row("platform-tools", "35.0.1", &body);
    let mut p = plan(&f, &[row.clone()], row["key"].as_str().unwrap());
    p.accepted = true;
    stage(&mut p, &body);
    let mut checks = 0;
    let result = publish_with(&mut p, |_, _| {
        checks += 1;
        if checks == 2 {
            Err("fixture account changed after copy".into())
        } else {
            Ok(())
        }
    })
    .unwrap();
    assert_eq!(checks, 2);
    assert_eq!(result["complete"], false);
    assert!(!f.scope().sdk.join("platform-tools").exists());
    let retained: Vec<_> = fs::read_dir(&f.scope().sdk)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(".spale-pending-install-")
        })
        .collect();
    assert_eq!(retained.len(), 1);
    assert!(!retained[0].join("package.xml").exists());
    assert!(!retained[0].join("source.properties").exists());
    assert!(retained[0].join(".spale-pending-package.xml").exists());
    assert!(retained[0]
        .join(".spale-pending-source.properties")
        .exists());
    assert!(p.staged.as_ref().unwrap().packages[0]
        .path
        .join("adb.exe")
        .exists());
}
