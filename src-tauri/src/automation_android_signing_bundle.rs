use super::*;
const HELPER_AAB: &str = include_str!("automation_android_signing_aab_helper.java");
const MARKER: &str = "SPALE_AAB_CERT_SHA256:";

pub(super) fn handles(name: &str) -> bool {
    matches!(name, "android_aab_sign_plan" | "android_aab_sign")
}
fn exact(name: &str, input: &Value) -> Result<()> {
    let mut keys = vec![
        "path",
        "destination",
        "keystorePath",
        "keyAlias",
        "storeType",
    ];
    if name == "android_aab_sign" {
        keys.push("expectedRevision");
    }
    if !handles(name)
        || input
            .as_object()
            .is_none_or(|o| o.len() != keys.len() || o.keys().any(|k| !keys.contains(&k.as_str())))
    {
        return Err("AAB signing accepts only exact artifact, new destination, local keystore, alias, type and reviewed revision; no secrets, command, Gradle configuration or runtime override".into());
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
        return Err("Only local JKS or PKCS12 keystores are supported".into());
    }
    for key in ["path", "destination"] {
        let value = field(input, key)?;
        if value.len() > 4096
            || Path::new(value)
                .extension()
                .is_none_or(|s| !s.eq_ignore_ascii_case("aab"))
        {
            return Err("This operation accepts bounded .aab artifact paths only".into());
        }
    }
    if field(input, "keystorePath")?.len() > 4096 {
        return Err("Keystore path exceeds its bound".into());
    }
    if name == "android_aab_sign" {
        let r = field(input, "expectedRevision")?;
        if r.len() != 64 || !r.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Read the exact AAB signing plan before signing".into());
        }
    }
    Ok(())
}
fn staging_trusted(root: &str, rows: &Value) -> Result<()> {
    if !crate::automation_teleport::execution_trusted(
        &Path::new(root).join(".spale/aab-signing").to_string_lossy(),
        rows,
    ) {
        return Err(
            "The fixed AAB signing staging directory requires full saved execution trust".into(),
        );
    }
    Ok(())
}
fn scope(input: &Value, root: &str) -> Result<()> {
    crate::automation_teleport::provider_execution_scope(root, root)?;
    for name in ["path", "destination"] {
        crate::automation::check_path(field(input, name)?, root)?;
    }
    let parent = Path::new(field(input, "destination")?)
        .parent()
        .ok_or("AAB destination has no parent")?;
    crate::automation_teleport::provider_execution_scope(&parent.to_string_lossy(), root)?;
    staging_trusted(root, &crate::trust::load_folders())?;
    key_scope(Path::new(field(input, "keystorePath")?), root)
}
struct Jdk {
    path: PathBuf,
    review: Value,
    _files: Vec<File>,
    _held: Vec<Held>,
    _parents: Vec<File>,
}
fn runtime_at(jdk: &Path) -> Result<Jdk> {
    local_absolute(jdk)?;
    let parents = crate::automation_browser::lock_directory(jdk)?;
    let mut release = held(&jdk.join("release"), 65536)?;
    release
        .file
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot read held JDK release metadata")?;
    let release_text = String::from_utf8(crate::automation_android_avds::bytes(
        &mut release.file,
        65536,
    )?)
    .map_err(|_| "JDK release metadata must be UTF-8")?;
    let properties = crate::automation_android_avds::ini(&release_text)?;
    let version = properties
        .get("JAVA_VERSION")
        .map(|s| s.trim_matches('"'))
        .ok_or("JDK release lacks a version")?;
    let major = version
        .split('.')
        .next()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    if major < 17 {
        return Err("AAB signing requires an already installed JDK 17 or newer".into());
    }
    let modules = properties
        .get("MODULES")
        .map(|s| s.trim_matches('"'))
        .unwrap_or("");
    if !["jdk.jartool", "jdk.compiler", "jdk.unsupported"]
        .iter()
        .all(|required| modules.split_whitespace().any(|v| v == *required))
    {
        return Err(
            "The installed JDK must include the fixed JarSigner and source compiler modules".into(),
        );
    }
    let mut files = Vec::new();
    let mut views = Vec::new();
    let mut bytes = 0u64;
    let mut entries = 0usize;
    for name in ["bin", "lib", "conf"] {
        let path = jdk.join(name);
        let (rows, mut guards) = inventory(
            &path,
            false,
            true,
            8192usize.saturating_sub(entries),
            2u64 * 1024 * 1024 * 1024 - bytes,
        )?;
        entries += rows.len();
        bytes += rows.iter().filter_map(|r| r["bytes"].as_u64()).sum::<u64>();
        views.push(json!({"path":path,"privateWitness":private_witness(&json!(rows))?,"entries":rows.len()}));
        files.append(&mut guards);
    }
    let mut java = held(&jdk.join("bin/java.exe"), 64 * 1024 * 1024)?;
    java.file
        .seek(SeekFrom::Start(0))
        .map_err(|_| "Cannot inspect Java launcher")?;
    let mut magic = [0; 2];
    java.file
        .read_exact(&mut magic)
        .map_err(|_| "Cannot inspect Java launcher")?;
    if magic != *b"MZ" {
        return Err("AAB signing requires the selected native Windows Java executable".into());
    }
    let review = json!({"jdk":jdk,"javaVersion":version,"java":java.review,"runtime":views,"runtimeBytes":bytes,
        "releaseWitness":private_witness(&release.review)?,"helperSha256":digest(HELPER_AAB),
        "authority":"Fixed embedded JDK JarSigner API and independent JarFile verifier only; no Gradle, project code, custom provider, classpath, shell, inherited JVM options or timestamp/network service. The reviewed installed JDK retains ordinary OS-user process authority."});
    Ok(Jdk {
        path: jdk.into(),
        review,
        _files: files,
        _held: vec![release, java],
        _parents: parents,
    })
}
struct Bundle {
    input: Value,
    root: String,
    account: String,
    generation: u64,
    payload: Value,
    review: Value,
    runtime: Jdk,
    _source: Held,
    _key: Held,
    _destination: Vec<File>,
}
fn prepare_at(
    input: &Value,
    root: &str,
    account: String,
    generation: u64,
    jdk: &Path,
) -> Result<Bundle> {
    let destination = Path::new(field(input, "destination")?);
    let parents = crate::automation_browser::lock_directory(
        destination
            .parent()
            .ok_or("AAB destination has no parent")?,
    )?;
    if destination
        .try_exists()
        .map_err(|_| "Cannot inspect AAB destination")?
    {
        return Err(
            "Choose a new AAB destination; existing artifacts are never overwritten".into(),
        );
    }
    let mut source = held(Path::new(field(input, "path")?), MAX_APK)?;
    let key = held(Path::new(field(input, "keystorePath")?), MAX_KEYSTORE)?;
    if source.review["identity"] == key.review["identity"] {
        return Err("AAB and keystore must be different files".into());
    }
    let payload = aab::inspect(&mut source.file)?;
    let runtime = runtime_at(jdk)?;
    let review = json!({"root":root,"account":account,"projectGeneration":generation,"source":source.review,"aab":payload,
        "destination":destination,"destinationParentIdentity":identity(parents.last().ok_or("Missing destination guard")?)?,
        "keystore":{"path":input["keystorePath"],"bytes":key.review["bytes"],"identity":key.review["identity"],"privateWitness":private_witness(&key.review)?},
        "keyAlias":input["keyAlias"],"storeType":input["storeType"],"runtime":runtime.review,
        "effect":"Sign this existing non-debuggable Android App Bundle with the selected local RSA/EC private key, independently verify every payload entry and certificate, then create one NEW AAB. Existing source/key stay unchanged. No Gradle override, key creation, upload, device install, timestamp service or APK output.",
        "secretHandling":"Two one-use native masked prompts; passwords go only to the fixed reviewed JDK receiver over private stdin. No password in MCP, renderer, arguments, environment, terminal, audit, config or returned diagnostics. Available adapter/helper buffers are wiped; JDK internal ephemeral copies cannot be guaranteed erased.",
        "limits":{"aabBytes":MAX_APK,"keystoreBytes":MAX_KEYSTORE,"jdkBytes":2u64*1024*1024*1024,"jvmHeapMiB":1024,"processSeconds":180},
        "staging":"A new protected .spale/aab-signing/<random> recovery folder retains fixed helper/config, a bounded unsigned artifact copy and staged signed AAB only; no passwords or keystore copies. No recursive cleanup."});
    Ok(Bundle {
        input: input.clone(),
        root: root.into(),
        account,
        generation,
        payload,
        review,
        runtime,
        _source: source,
        _key: key,
        _destination: parents,
    })
}
fn prepare(input: &Value, root: &str) -> Result<Bundle> {
    scope(input, root)?;
    prepare_at(
        input,
        root,
        crate::automation::current_account_binding().ok_or("Verified Studio account required")?,
        crate::lifetime::project_generation()?,
        &jdk_home()?,
    )
}
fn active(session: &str, p: &Bundle) -> bool {
    crate::automation::native_action_active(session)
        && crate::automation::current_account_binding().as_deref() == Some(p.account.as_str())
        && crate::lifetime::project_generation().ok() == Some(p.generation)
        && scope(&p.input, &p.root).is_ok()
}
fn command(
    p: &Bundle,
    stage: &Stage,
    verify: bool,
    windows: &Path,
) -> Result<std::process::Command> {
    use std::os::windows::process::CommandExt;
    let mut cmd = std::process::Command::new(p.runtime.path.join("bin/java.exe"));
    cmd.env_clear()
        .current_dir(&stage.path)
        .creation_flags(0x08000000);
    for (key, value) in [
        ("JAVA_HOME", p.runtime.path.clone()),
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
        std::env::join_paths([p.runtime.path.join("bin"), windows.join("System32")])
            .map_err(|_| "Invalid fixed JDK path")?,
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
    .args([
        "--add-modules",
        "jdk.jartool,jdk.unsupported",
        "--source",
        "17",
    ])
    .arg(stage.path.join("SpaleAabSigner.java"));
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
pub(super) fn preflight(name: &str, input: &Value, root: &str) -> Result<Value> {
    exact(name, input)?;
    let p = prepare(input, root)?;
    if name == "android_aab_sign" && input["expectedRevision"] != revision(&p.review) {
        return Err("AAB inputs, keystore or JDK changed; request a fresh plan".into());
    }
    Ok(p.review)
}
pub(super) fn execute(
    session: &str,
    name: &str,
    input: &Value,
    root: &str,
    review: &Value,
) -> Result<Value> {
    exact(name, input)?;
    let p = prepare(input, root)?;
    if &p.review != review {
        return Err(
            "AAB source, keystore, runtime, account or project changed before execution".into(),
        );
    }
    if name == "android_aab_sign_plan" {
        return Ok(json!({"revision":revision(review),"review":review}));
    }
    if input["expectedRevision"] != revision(review) {
        return Err("AAB plan revision changed".into());
    }
    let Some(passwords) = collect_passwords(
        || active(session, &p),
        |key| prompt_for(&p.input, &p.payload, "AAB", "JarSigner/JDK", key),
    )?
    else {
        return Ok(json!({"outcome":"cancelled","signed":false,"startedProcess":false}));
    };
    let stage = staging_for(
        Path::new(root),
        "aab-signing",
        "signed.aab",
        "SpaleAabSigner.java",
        HELPER_AAB,
    )?;
    let result = (|| {
        if !active(session, &p) {
            return Err("AAB signing grant ended before the private secret handoff".into());
        }
        let windows = windows_directory()?;
        let certificate = run_for(
            command(&p, &stage, false, &windows)?,
            Some(&passwords),
            p.generation,
            MARKER,
        )?;
        drop(passwords);
        let mut signed = open(&stage.output, false, false, false, false)?;
        if identity(&signed)? != identity(&stage.output_guard)? {
            return Err("AAB output identity changed; nothing was published".into());
        }
        if aab::inspect(&mut signed)? != p.payload {
            return Err(
                "AAB package, debuggability or nonsignature payload changed; nothing was published"
                    .into(),
            );
        }
        if run_for(
            command(&p, &stage, true, &windows)?,
            None,
            p.generation,
            MARKER,
        )? != certificate
        {
            return Err("AAB certificate differs from the exact selected keystore alias; nothing was published".into());
        }
        let (bytes, sha256) = hash_file(&mut signed, MAX_APK)?;
        let output = publish(
            &mut signed,
            Path::new(field(input, "destination")?),
            &json!({"bytes":bytes,"sha256":sha256}),
            || {
                if active(session, &p) {
                    Ok(())
                } else {
                    Err("AAB grant ended before publication; staged artifact retained".into())
                }
            },
        )?;
        Ok(
            json!({"signed":true,"output":output,"packageName":p.payload["packageName"],"signerCertificateSha256":certificate,"payloadUnchanged":true,"cryptographicSignatureVerified":true,"sourceKept":true,"installed":false,"uploaded":false,"retainedStaging":stage.path}),
        )
    })();
    result.map_err(|error:String|format!("{error}. AAB staging retained at {}; no existing artifact or keystore was overwritten.",stage.path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        root: PathBuf,
        jdk: PathBuf,
        input: Value,
    }
    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("spale-aab-owner-{}", crate::core::new_uuid()));
            let jdk = root.join("jdk");
            for path in [
                jdk.join("bin"),
                jdk.join("lib"),
                jdk.join("conf"),
                root.join("out"),
            ] {
                fs::create_dir_all(path).unwrap();
            }
            fs::write(jdk.join("bin/java.exe"), b"MZ fixture, never executed").unwrap();
            fs::write(jdk.join("lib/modules"), b"fixture module bytes").unwrap();
            fs::write(jdk.join("conf/java.security"), b"fixture private config").unwrap();
            fs::write(jdk.join("release"),b"JAVA_VERSION=\"17.0.14\"\nMODULES=\"java.base jdk.compiler jdk.jartool jdk.unsupported\"\n").unwrap();
            let source = root.join("source.aab");
            aab::tests::aab(&source, false, b"fixture dex");
            let key = root.join("fixture.keystore");
            fs::write(&key, b"fixture private key").unwrap();
            let input = json!({"path":source,"destination":root.join("out/new.aab"),"keystorePath":key,"keyAlias":"fixture","storeType":"JKS"});
            Self { root, jdk, input }
        }
        fn prepared(&self) -> Bundle {
            prepare_at(
                &self.input,
                &self.root.to_string_lossy(),
                "fixture-account".into(),
                7,
                &self.jdk,
            )
            .unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            assert!(self.root.starts_with(std::env::temp_dir()));
            assert!(self
                .root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("spale-aab-owner-"));
            fs::remove_dir_all(&self.root).unwrap();
        }
    }
    #[test]
    fn automation_android_signing_aab_owner_closed_inputs() {
        let f = Fixture::new();
        exact("android_aab_sign_plan", &f.input).unwrap();
        for key in [
            "password",
            "storePassword",
            "keyPassword",
            "javaHome",
            "buildToolsVersion",
            "environment",
            "command",
        ] {
            let mut input = f.input.clone();
            input[key] = json!("refuse");
            assert!(exact("android_aab_sign_plan", &input).is_err());
        }
        for (key, value) in [
            ("path", "x.apk"),
            ("destination", "x.jar"),
            ("keyAlias", "-argument"),
            ("storeType", "custom.Provider"),
        ] {
            let mut input = f.input.clone();
            input[key] = json!(value);
            assert!(exact("android_aab_sign_plan", &input).is_err());
        }
        let mut input = f.input.clone();
        input["expectedRevision"] = json!("a".repeat(64));
        exact("android_aab_sign", &input).unwrap();
        input["expectedRevision"] = json!("x".repeat(64));
        assert!(exact("android_aab_sign", &input).is_err());
    }
    #[test]
    fn automation_android_signing_aab_owner_held_private_witnesses() {
        let f = Fixture::new();
        let p = f.prepared();
        let review = p.review.clone();
        assert!(!review.to_string().contains(&digest(b"fixture private key")));
        assert!(!review
            .to_string()
            .contains(&digest(b"fixture private config")));
        assert!(OpenOptions::new()
            .write(true)
            .open(field(&f.input, "path").unwrap())
            .is_err());
        assert!(OpenOptions::new()
            .write(true)
            .open(field(&f.input, "keystorePath").unwrap())
            .is_err());
        assert!(fs::rename(&f.jdk, f.root.join("moved-jdk")).is_err());
        drop(p);
        assert_eq!(review, f.prepared().review);
        fs::write(f.jdk.join("conf/java.security"), b"changed fixture config").unwrap();
        assert_ne!(review, f.prepared().review);
    }
    #[test]
    fn automation_android_signing_aab_owner_runtime_validation() {
        let f = Fixture::new();
        fs::write(
            f.jdk.join("release"),
            b"JAVA_VERSION=\"17.0.14\"\nMODULES=\"java.base\"\n",
        )
        .unwrap();
        assert!(runtime_at(&f.jdk).is_err());
        fs::write(f.jdk.join("release"),b"JAVA_VERSION=\"11.0.14\"\nMODULES=\"java.base jdk.compiler jdk.jartool jdk.unsupported\"\n").unwrap();
        assert!(runtime_at(&f.jdk).is_err());
        fs::write(f.jdk.join("release"),b"JAVA_VERSION=\"17.0.14\"\nMODULES=\"java.base jdk.compiler jdk.jartool jdk.unsupported\"\n").unwrap();
        fs::write(f.jdk.join("bin/java.exe"), b"not native").unwrap();
        assert!(runtime_at(&f.jdk).is_err());
    }
    #[test]
    fn automation_android_signing_aab_owner_fixed_receiver_and_staging() {
        let f = Fixture::new();
        let p = f.prepared();
        let stage = staging_for(
            &f.root,
            "aab-signing",
            "signed.aab",
            "SpaleAabSigner.java",
            HELPER_AAB,
        )
        .unwrap();
        let cmd = command(&p, &stage, false, Path::new(r"C:\Windows")).unwrap();
        assert_eq!(cmd.get_program(), f.jdk.join("bin/java.exe").as_os_str());
        let args: Vec<_> = cmd
            .get_args()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        assert!(args
            .windows(2)
            .any(|s| s == ["--add-modules", "jdk.jartool,jdk.unsupported"]));
        assert!(!args
            .iter()
            .any(|s| s.contains("password") || s.contains("--class-path") || s.contains("gradle")));
        let env: Vec<_> = cmd
            .get_envs()
            .map(|(k, _)| k.to_string_lossy().into_owned())
            .collect();
        assert_eq!(env.len(), 9);
        for key in [
            "JAVA_TOOL_OPTIONS",
            "JDK_JAVA_OPTIONS",
            "_JAVA_OPTIONS",
            "CLASSPATH",
        ] {
            assert!(!env.iter().any(|s| s == key));
        }
        assert!(OpenOptions::new()
            .write(true)
            .open(stage.path.join("SpaleAabSigner.java"))
            .is_err());
        assert!(fs::rename(&stage.output, stage.path.join("swap.aab")).is_err());
        assert!(certificate_for(b"SPALE_APK_CERT_SHA256:abc", MARKER).is_err());
        assert_eq!(
            certificate_for(format!("{MARKER}{}\n", "a".repeat(64)).as_bytes(), MARKER).unwrap(),
            "a".repeat(64)
        );
    }
    #[test]
    fn automation_android_signing_aab_owner_revocation_and_create_only_publish() {
        let f = Fixture::new();
        let mut asks = 0;
        let mut checks = 0;
        assert!(collect_passwords(
            || {
                checks += 1;
                checks < 2
            },
            |_| {
                asks += 1;
                Ok(Some(SecretText("fixture".into())))
            }
        )
        .is_err());
        assert_eq!(asks, 1);
        let rows = json!([{"path":f.root,"level":"trusted"},{"path":f.root.join(".spale"),"level":"read-only"}]);
        assert!(staging_trusted(&f.root.to_string_lossy(), &rows).is_ok(), "a saved read-only row limits nothing now");
        let mut source = open(
            Path::new(field(&f.input, "path").unwrap()),
            false,
            false,
            false,
            false,
        )
        .unwrap();
        let (bytes, sha256) = hash_file(&mut source, MAX_APK).unwrap();
        let expected = json!({"bytes":bytes,"sha256":sha256});
        let destination = Path::new(field(&f.input, "destination").unwrap());
        assert!(publish(
            &mut source,
            destination,
            &expected,
            || Err("revoked".into())
        )
        .is_err());
        assert!(!destination.exists());
        publish(&mut source, destination, &expected, || Ok(())).unwrap();
        let saved = fs::read(destination).unwrap();
        assert!(publish(&mut source, destination, &expected, || Ok(())).is_err());
        assert_eq!(fs::read(destination).unwrap(), saved);
    }
}
