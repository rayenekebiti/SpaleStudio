use super::*;
static CLI_GATE_TESTS: Mutex<()> = Mutex::new(());

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!(
            "spale-cli-install-fixture-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
    fn file(&self, relative: &str, bytes: &[u8]) -> PathBuf {
        let p = self.0.join(relative);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, bytes).unwrap();
        p
    }
    fn runtime(&self) -> (PathBuf, PathBuf) {
        let node = self.file("runtime/node.exe", b"MZ-fixture-not-an-executable");
        let npm = self.0.join("runtime/node_modules/npm");
        self.file(
            "runtime/node_modules/npm/package.json",
            br#"{"name":"npm","version":"10.2.3","bin":{"npm":"bin/npm-cli.js"}}"#,
        );
        self.file(
            "runtime/node_modules/npm/bin/npm-cli.js",
            b"// fixture, never executed",
        );
        self.file("runtime/node_modules/npm/npmrc", b"prefix=${APPDATA}/npm\n");
        self.file(
            "runtime/node_modules/npm/node_modules/example/index.js",
            b"// dependency, never executed",
        );
        (node, npm)
    }
    fn package(&self) -> PathBuf {
        let prefix = self.0.join("prefix");
        self.file(
            "prefix/node_modules/@openai/codex/package.json",
            br#"{"name":"@openai/codex","version":"1.2.3","bin":{"codex":"bin/codex.js"}}"#,
        );
        self.file(
            "prefix/node_modules/@openai/codex/bin/codex.js",
            b"// fixture",
        );
        for suffix in ["", ".cmd", ".ps1"] {
            self.file(
                &format!("prefix/codex{suffix}"),
                b"node node_modules/@openai/codex/bin/codex.js",
            );
        }
        prefix
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        assert!(self.0.starts_with(std::env::temp_dir()));
        assert!(self
            .0
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("spale-cli-install-fixture-"));
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn automation_cli_install_closed_recipe_inputs() {
    let id = "00000000-0000-4000-8000-000000000001";
    for (name, v) in [
        ("cli_install_plan", json!({"provider":"codex"})),
        (
            "cli_install_start",
            json!({"provider":"codex","planId":id,"expectedRevision":"a".repeat(64)}),
        ),
        ("cli_install_status", json!({"provider":"codex","jobId":id})),
        (
            "cli_install_publish_plan",
            json!({"provider":"codex","jobId":id}),
        ),
        (
            "cli_install_publish",
            json!({"provider":"codex","jobId":id,"expectedRevision":"b".repeat(64)}),
        ),
    ] {
        assert!(handles(name));
        assert_eq!(input(name, &v).unwrap().id, "codex");
        for field in [
            "command", "package", "prefix", "registry", "env", "reviewed",
        ] {
            let mut bad = v.clone();
            bad[field] = json!("unaccepted");
            assert!(input(name, &bad).is_err());
        }
    }
    for provider in [
        "kimi",
        "aider",
        "antigravity",
        "cursor",
        "droid",
        "shell",
        "npm",
    ] {
        assert!(input("cli_install_plan", &json!({"provider":provider})).is_err());
    }
    assert!(input(
        "cli_install_start",
        &json!({"provider":"codex","planId":id,"expectedRevision":"latest"})
    )
    .is_err());
    assert!(!handles("terminalWrite"));
}

#[test]
fn automation_cli_install_fixed_argv_not_user_prefix_or_environment() {
    let f = Fixture::new();
    let (node, npm) = f.runtime();
    let runtime = runtime_at(&node, &npm).unwrap();
    let stage = f.0.join("stage with spaces");
    let archive = stage.join("package.tgz");
    let argv = recipe(&runtime, &stage, &archive);
    assert_eq!(argv[0], npm.join("bin/npm-cli.js").to_string_lossy());
    assert_eq!(&argv[1..4], &["install", "--global", "--prefix"]);
    assert_eq!(argv[4], stage.join("prefix").to_string_lossy());
    assert_eq!(argv[5], archive.to_string_lossy());
    assert!(argv.contains(&"--registry=https://registry.npmjs.org".into()));
    assert!(argv.contains(&"--ignore-scripts=false".into()));
    assert!(argv.contains(&"--include=optional".into()));
    for k in ["--cache", "--userconfig", "--globalconfig"] {
        let n = argv.iter().position(|v| v == k).unwrap();
        assert!(Path::new(&argv[n + 1]).starts_with(&stage));
    }
    for bad in [
        "cmd.exe",
        "powershell.exe",
        "-EncodedCommand",
        "npm.cmd",
        "--force",
    ] {
        assert!(!argv.iter().any(|v| v == bad));
    }
    assert!(EFFECT.contains("NOT an OS sandbox"));
    assert!(EFFECT.contains("transitive dependencies dynamically"));
}

#[test]
fn automation_cli_install_runtime_witness_pins_complete_tree_without_execution() {
    let f = Fixture::new();
    let (node, npm) = f.runtime();
    let runtime = runtime_at(&node, &npm).unwrap();
    let review = runtime.review.clone();
    let child = npm.join("node_modules/example/index.js");
    assert!(fs::write(&node, b"replacement").is_err());
    assert!(fs::write(&child, b"replacement").is_err());
    assert!(fs::rename(&npm, f.0.join("replaced-runtime")).is_err());
    assert!(review["runtimeFiles"].as_u64().unwrap() >= 3);
    assert!(!review.to_string().contains("dependency, never executed"));
    drop(runtime);
    fs::write(&child, b"// reviewed bytes changed").unwrap();
    let next = runtime_at(&node, &npm).unwrap();
    assert_ne!(review["npmTreeWitness"], next.review["npmTreeWitness"]);
}

#[test]
fn automation_cli_install_runtime_rejects_wrong_kind_metadata_and_hardlinks() {
    let f = Fixture::new();
    let (node, npm) = f.runtime();
    fs::write(&node, b"not PE").unwrap();
    assert!(runtime_at(&node, &npm).is_err());
    fs::write(&node, b"MZ-fixture").unwrap();
    fs::write(
        npm.join("package.json"),
        br#"{"name":"unrelated","version":"1.2.3","bin":{"npm":"bin/npm-cli.js"}}"#,
    )
    .unwrap();
    assert!(runtime_at(&node, &npm).is_err());
    fs::write(
        npm.join("package.json"),
        br#"{"name":"npm","version":"1.2.3","bin":{"npm":"bin/npm-cli.js"}}"#,
    )
    .unwrap();
    fs::hard_link(npm.join("bin/npm-cli.js"), f.0.join("outside-alias.js")).unwrap();
    assert!(runtime_at(&node, &npm).is_err());
}

#[test]
fn automation_cli_install_exact_package_and_three_launchers_exclude_foreign_files() {
    let f = Fixture::new();
    let prefix = f.package();
    let p = metadata::provider("codex").unwrap();
    f.file("prefix/unrelated.cmd", b"preserve me");
    let held = owner_targets(&prefix, p, false).unwrap();
    assert_eq!(held.len(), 4);
    assert!(held.iter().all(|t| t.root.is_some()));
    assert!(!target_view(&held).to_string().contains("preserve me"));
    assert!(fs::write(prefix.join("codex.cmd"), b"replacement").is_err());
    drop(held);
    fs::write(prefix.join("codex.cmd"), b"unrelated launcher").unwrap();
    assert!(owner_targets(&prefix, p, false).is_err());
    assert_eq!(
        fs::read(prefix.join("unrelated.cmd")).unwrap(),
        b"preserve me"
    );
}

#[test]
fn automation_cli_install_orphan_launcher_and_traversal_bin_are_refused() {
    let f = Fixture::new();
    let p = metadata::provider("codex").unwrap();
    f.file("orphan/codex.cmd", b"unowned");
    assert!(owner_targets(&f.0.join("orphan"), p, false).is_err());
    for path in [
        "../other.js",
        "a/../other.js",
        "/absolute.js",
        "C:/x.js",
        "a\\x.js",
        "a//x",
        "./x",
        "a\n.js",
    ] {
        assert!(!relative_bin(path), "{path:?}");
    }
    assert!(relative_bin("bin/codex.js"));
    let prefix = f.package();
    fs::write(
        prefix.join("node_modules/@openai/codex/package.json"),
        br#"{"name":"@openai/codex","version":"1.2.3","bin":{"codex":"../other.js"}}"#,
    )
    .unwrap();
    assert!(owner_targets(&prefix, p, false).is_err());
}

#[test]
fn automation_cli_install_held_move_is_exact_and_never_replaces_appeared_target() {
    let f = Fixture::new();
    let source = f.file("source.bin", b"approved bytes");
    let destination = f.file("destination.bin", b"other owner");
    let held = open(&source, false, false, false, true).unwrap();
    let parent = open(&f.0, true, false, false, false).unwrap();
    assert!(move_to(&held, &parent, destination.file_name().unwrap()).is_err());
    assert_eq!(fs::read(&destination).unwrap(), b"other owner");
    move_to(&held, &parent, std::ffi::OsStr::new("adopted.bin")).unwrap();
    assert!(!source.exists());
    assert_eq!(
        fs::read(f.0.join("adopted.bin")).unwrap(),
        b"approved bytes"
    );
    assert!(fs::write(f.0.join("adopted.bin"), b"changed").is_err());
}

#[test]
fn automation_cli_install_private_bytes_use_keyed_not_guessable_public_witnesses() {
    let bytes = b"low-entropy-secret-choice";
    let a = witness(bytes).unwrap();
    let b = witness(bytes).unwrap();
    assert_eq!(a, b);
    assert_eq!(a.len(), 64);
    let ordinary: String = Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_ne!(a, ordinary);
    assert_ne!(a, witness(b"different").unwrap());
}

#[test]
fn automation_cli_install_builtin_npm_config_cannot_restore_credentials_or_execution_overrides() {
    for value in [
        "",
        "# bundled comment\n; comment\n",
        "prefix=${APPDATA}/npm\n",
    ] {
        assert!(safe_builtin_config(value), "{value:?}");
    }
    for value in [
        "//registry.npmjs.org/:_authToken=private",
        "proxy=https://private.invalid",
        "script-shell=unexpected.exe",
        "registry=https://unreviewed.invalid",
        "node-options=--require other.js",
        "userconfig=C:/private/.npmrc",
    ] {
        assert!(!safe_builtin_config(value), "{value:?}");
    }
}

#[test]
fn automation_cli_install_probe_and_publication_admission_share_exact_provider_gate() {
    let _serial = CLI_GATE_TESTS.lock().unwrap();
    let provider = metadata::provider("grok-build").unwrap();
    let read = probe_guard("grok").unwrap();
    assert!(Busy::claim(provider).is_err());
    assert!(!provider_busy("grok"));
    drop(read);
    let busy = Busy::claim(provider).unwrap();
    assert!(provider_busy("grok"));
    assert!(probe_guard("grok-build").is_err());
    assert!(probe_guard("npm").is_ok());
    assert!(probe_guard("unrelated").is_ok());
    drop(busy);
    assert!(!provider_busy("grok-build"));
    assert!(probe_guard("grok").is_ok());
}

#[test]
fn automation_cli_install_unknown_descendants_keep_selected_provider_blocked() {
    let _serial = CLI_GATE_TESTS.lock().unwrap();
    let provider = metadata::provider("grok-build").unwrap();
    let index = metadata::PROVIDERS
        .iter()
        .position(|p| p.id == provider.id)
        .unwrap();
    struct Reset(usize);
    impl Drop for Reset {
        fn drop(&mut self) {
            BLOCKED.fetch_and(!(1 << self.0), std::sync::atomic::Ordering::SeqCst);
        }
    }
    let _reset = Reset(index);
    assert!(!retain_uncertain_installer(provider, true));
    let busy = Busy::claim(provider).unwrap();
    assert!(retain_uncertain_installer(provider, false));
    drop(busy);
    assert!(provider_busy("grok"));
    assert!(probe_guard("grok").is_err());
    assert!(Busy::claim(provider).is_err());
    assert!(!provider_busy("npm"));
}

#[test]
fn automation_cli_install_absent_builtin_config_cannot_arrive_after_runtime_review() {
    let f = Fixture::new();
    let (node, npm) = f.runtime();
    fs::remove_file(npm.join("npmrc")).unwrap();
    assert!(runtime_at(&node, &npm).is_err());
    fs::write(npm.join("npmrc"), b"script-shell=unreviewed.exe\n").unwrap();
    assert!(runtime_at(&node, &npm).is_err());
    fs::write(npm.join("npmrc"), b"# exact fixture config\n").unwrap();
    let held = runtime_at(&node, &npm).unwrap();
    assert!(fs::write(npm.join("npmrc"), b"proxy=https://private.invalid").is_err());
    drop(held);
}

fn release_fixture() -> Release {
    Release {
        provider: metadata::provider("codex").unwrap(),
        version: "1.2.3".into(),
        integrity: "fixture-never-downloaded".into(),
        digest: vec![0; 64],
        tarball: "https://example.invalid/never-fetched".into(),
        review: json!({"fixture":true}),
    }
}
fn publication_review(stage: &Path, destination: &Path, release: &Release) -> Value {
    let source = staged(stage, release, false).unwrap().1;
    let destinations = target_view(&owner_targets(destination, release.provider, false).unwrap());
    json!({"source":source,"destinations":destinations})
}

#[test]
fn automation_cli_install_real_four_target_publication_creates_only_reviewed_parents() {
    let source = Fixture::new();
    source.package();
    let destination = Fixture::new();
    let prefix = destination.0.join("new-user-prefix/npm");
    let release = release_fixture();
    let expected = publication_review(&source.0, &prefix, &release);
    let result = publish_files(&source.0, &prefix, &release, &expected, || Ok(())).unwrap();
    assert_eq!(result["complete"], true, "{result}");
    assert_eq!(result["outcomes"].as_array().unwrap().len(), 4);
    assert!(result["createdParents"].as_array().unwrap().len() >= 3);
    assert_eq!(result["providerExecuted"], false);
    assert_eq!(result["userPathChanged"], false);
    assert_eq!(
        fs::read(prefix.join("node_modules/@openai/codex/bin/codex.js")).unwrap(),
        b"// fixture"
    );
    assert!(owner_targets(&prefix, release.provider, false)
        .unwrap()
        .iter()
        .all(|t| t.root.is_some()));
}

#[test]
fn automation_cli_install_real_upgrade_retains_exact_recovery_and_unrelated_package() {
    let source = Fixture::new();
    source.package();
    let destination = Fixture::new();
    let prefix = destination.package();
    let release = release_fixture();
    fs::write(
        prefix.join("node_modules/@openai/codex/bin/codex.js"),
        b"// old provider bytes",
    )
    .unwrap();
    destination.file("prefix/unrelated.cmd", b"unrelated user choice");
    let expected = publication_review(&source.0, &prefix, &release);
    let result = publish_files(&source.0, &prefix, &release, &expected, || Ok(())).unwrap();
    assert_eq!(result["complete"], true, "{result}");
    for row in result["outcomes"].as_array().unwrap() {
        let recovery = Path::new(row["recovery"].as_str().unwrap());
        assert!(recovery.exists());
        assert_eq!(row["oldBytesDeleted"], false);
    }
    let recovery = Path::new(result["outcomes"][0]["recovery"].as_str().unwrap());
    assert_eq!(
        fs::read(recovery.join("bin/codex.js")).unwrap(),
        b"// old provider bytes"
    );
    assert_eq!(
        fs::read(prefix.join("unrelated.cmd")).unwrap(),
        b"unrelated user choice"
    );
}

#[test]
fn automation_cli_install_stale_staged_bytes_refuse_before_any_publication() {
    let source = Fixture::new();
    let source_prefix = source.package();
    let destination = Fixture::new();
    let prefix = destination.package();
    let release = release_fixture();
    let expected = publication_review(&source.0, &prefix, &release);
    fs::write(
        source_prefix.join("node_modules/@openai/codex/bin/codex.js"),
        b"unreviewed change",
    )
    .unwrap();
    assert!(publish_files(&source.0, &prefix, &release, &expected, || Ok(())).is_err());
    assert_eq!(
        fs::read(prefix.join("node_modules/@openai/codex/bin/codex.js")).unwrap(),
        b"// fixture"
    );
    assert_eq!(
        fs::read_dir(prefix.join("node_modules/@openai"))
            .unwrap()
            .count(),
        1
    );
}

#[test]
fn automation_cli_install_authority_loss_after_first_move_reports_partial_recovery() {
    let source = Fixture::new();
    source.package();
    let destination = Fixture::new();
    let prefix = destination.package();
    fs::write(
        prefix.join("node_modules/@openai/codex/bin/codex.js"),
        b"// old fixture provider",
    )
    .unwrap();
    let release = release_fixture();
    let expected = publication_review(&source.0, &prefix, &release);
    let result = publish_files(&source.0, &prefix, &release, &expected, || {
        if fs::read(prefix.join("node_modules/@openai/codex/bin/codex.js"))
            .ok()
            .as_deref()
            == Some(b"// fixture")
        {
            Err("fixture authority revoked".into())
        } else {
            Ok(())
        }
    })
    .unwrap();
    assert_eq!(result["complete"], false);
    assert_eq!(result["outcomes"].as_array().unwrap().len(), 2);
    assert_eq!(result["outcomes"][0]["published"], true);
    assert_eq!(result["outcomes"][1]["published"], false);
    assert!(Path::new(result["outcomes"][0]["recovery"].as_str().unwrap()).exists());
    assert!(source.0.join("prefix/codex.cmd").exists());
    assert_eq!(result["retrySafe"], false);
    assert_eq!(result["providerExecuted"], false);
}

#[test]
fn automation_cli_install_racing_absent_target_is_preserved_without_overwrite() {
    let source = Fixture::new();
    source.package();
    let destination = Fixture::new();
    let prefix = destination.0.join("empty-prefix");
    fs::create_dir_all(prefix.join("node_modules/@openai")).unwrap();
    let release = release_fixture();
    let expected = publication_review(&source.0, &prefix, &release);
    let target = prefix.join("node_modules/@openai/codex");
    let mut checks = 0;
    let result = publish_files(&source.0, &prefix, &release, &expected, || {
        checks += 1;
        if checks == 2 {
            fs::create_dir(&target).unwrap();
            fs::write(target.join("foreign.txt"), b"appeared owner").unwrap();
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(result["complete"], false);
    assert_eq!(result["outcomes"][0]["published"], false);
    assert_eq!(
        fs::read(target.join("foreign.txt")).unwrap(),
        b"appeared owner"
    );
    assert!(source.0.join("prefix/node_modules/@openai/codex").exists());
}
