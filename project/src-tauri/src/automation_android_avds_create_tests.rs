use super::*;
use std::cell::{Cell, RefCell};

const IMAGE_ID: &str = "system-images;android-35;google_apis;x86_64";
const PROFILE_ID: &str = "pixel_fixture";
const PROFILES: &[u8] = b"<d:devices xmlns:d='http://schemas.android.com/sdk/devices/4'><d:device><d:id>pixel_fixture</d:id><d:name>Fixture Pixel</d:name><d:manufacturer>Fixture OEM</d:manufacturer><d:hardware><d:screen/></d:hardware></d:device></d:devices>";
const USER_BYTES: &[u8] = b"existing user disk bytes must survive";
const CREATED_BYTES: &[u8] = b"new synthetic SDK userdata";

struct Fixture {
    root: PathBuf,
    sdk: PathBuf,
    jdk: PathBuf,
    image: PathBuf,
    home: PathBuf,
}

fn write_jar(path: &Path, manifest: &[u8], profiles: bool) {
    let mut jar = zip::ZipWriter::new(File::create(path).unwrap());
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    jar.start_file("META-INF/MANIFEST.MF", options).unwrap();
    jar.write_all(manifest).unwrap();
    if profiles {
        jar.start_file("com/android/sdklib/devices/devices.xml", options)
            .unwrap();
        jar.write_all(PROFILES).unwrap();
    }
    jar.finish().unwrap();
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "spale-avd-create-fixture-{}",
            crate::core::new_uuid()
        ));
        fs::create_dir(&root).unwrap();
        let sdk = root.join("sdk");
        let jdk = root.join("jdk");
        let image = sdk.join("system-images/android-35/google_apis/x86_64");
        let home = root.join("avd-home");
        for path in [
            sdk.join("cmdline-tools/latest/lib/deps"),
            sdk.join("extras/not-reviewed"),
            image.clone(),
            jdk.join("bin"),
            jdk.join("lib"),
            jdk.join("conf/security"),
            home.join("Existing.avd"),
            root.join("windows/System32"),
        ] {
            fs::create_dir_all(path).unwrap();
        }
        write_jar(
            &sdk.join("cmdline-tools/latest/lib/avdmanager-classpath.jar"),
            b"Manifest-Version: 1.0\r\nClass-Path: deps/runtime.jar\r\n\r\n",
            true,
        );
        write_jar(
            &sdk.join("cmdline-tools/latest/lib/deps/runtime.jar"),
            b"Manifest-Version: 1.0\r\n\r\n",
            false,
        );
        fs::write(
            image.join("package.xml"),
            format!("<r:repository xmlns:r='http://schemas.android.com/repository/android/common/02'><localPackage path='{IMAGE_ID}'/></r:repository>"),
        ).unwrap();
        fs::write(image.join("source.properties"), "SystemImage.Abi=x86_64\n").unwrap();
        fs::write(image.join("system.img"), b"reviewed system image").unwrap();
        fs::write(image.join("userdata.img"), b"reviewed initial userdata").unwrap();
        fs::write(jdk.join("bin/java.exe"), b"not an executable").unwrap();
        fs::write(jdk.join("lib/modules"), b"fixture JDK modules").unwrap();
        fs::write(jdk.join("conf/security/java.security"), b"fixture policy").unwrap();
        fs::write(sdk.join("extras/not-reviewed/sentinel"), USER_BYTES).unwrap();
        fs::write(home.join("Existing.ini"), USER_BYTES).unwrap();
        fs::write(home.join("Existing.avd/userdata.img"), USER_BYTES).unwrap();
        Self {
            root,
            sdk,
            jdk,
            image,
            home,
        }
    }

    fn input(&self) -> Value {
        json!({"name":"Fixture", "systemImage":IMAGE_ID, "deviceProfile":PROFILE_ID})
    }

    fn snapshot(&self, input: &Value) -> Result<Inputs> {
        inputs_at(
            input,
            &self.sdk,
            &self.jdk,
            &[self.home.clone()],
            Some(7),
            41,
        )
    }

    fn windows(&self) -> PathBuf {
        self.root.join("windows")
    }

    fn assert_user_bytes(&self) {
        assert_eq!(
            fs::read(self.home.join("Existing.ini")).unwrap(),
            USER_BYTES
        );
        assert_eq!(
            fs::read(self.home.join("Existing.avd/userdata.img")).unwrap(),
            USER_BYTES
        );
        assert_eq!(
            fs::read(self.sdk.join("extras/not-reviewed/sentinel")).unwrap(),
            USER_BYTES
        );
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        assert_eq!(self.root.parent(), Some(std::env::temp_dir().as_path()));
        assert!(self
            .root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("spale-avd-create-fixture-"));
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn argument(command: &Command, flag: &str) -> String {
    let args: Vec<_> = command.get_args().map(|s| s.to_str().unwrap()).collect();
    let index = args.iter().position(|s| *s == flag).unwrap();
    args[index + 1].to_owned()
}

fn environment(command: &Command) -> BTreeMap<String, String> {
    command
        .get_envs()
        .map(|(key, value)| {
            (
                key.to_str().unwrap().to_owned(),
                value.unwrap().to_str().unwrap().to_owned(),
            )
        })
        .collect()
}

struct Generated {
    output: PathBuf,
    registration: PathBuf,
    stage: PathBuf,
}

fn simulate_sdk(command: &Command) -> Generated {
    let env = environment(command);
    let output = PathBuf::from(argument(command, "-p"));
    let name = argument(command, "-n");
    let sdk = PathBuf::from(&env["ANDROID_SDK_ROOT"]);
    let image = sdk.join("system-images/android-35/google_apis/x86_64");
    assert_eq!(argument(command, "-k"), IMAGE_ID);
    assert_eq!(argument(command, "--device"), PROFILE_ID);
    assert!(!output.exists(), "SDK must receive an absent AVD directory");
    assert!(!sdk.join("extras").exists());
    assert_eq!(
        fs::read(image.join("system.img")).unwrap(),
        b"reviewed system image"
    );
    assert!(sdk
        .join("cmdline-tools/latest/lib/deps/runtime.jar")
        .is_file());
    fs::create_dir(&output).unwrap();
    fs::write(output.join("userdata.img"), CREATED_BYTES).unwrap();
    fs::write(output.join("config.ini"), format!(
        "AvdId={name}\nabi.type=x86_64\nhw.device.name={PROFILE_ID}\nimage.sysdir.1=system-images/android-35/google_apis/x86_64/\ndisk.dataPartition.initPath={}\ndisk.dataPartition.path={}\nhw.ramSize=2048\n",
        image.join("userdata.img").display(), output.join("userdata.img").display()
    )).unwrap();
    let registration = PathBuf::from(&env["ANDROID_AVD_HOME"]).join(format!("{name}.ini"));
    fs::write(
        &registration,
        format!(
            "avd.ini.encoding=UTF-8\npath={}\ntarget=android-35\n",
            output.display()
        ),
    )
    .unwrap();
    Generated {
        output,
        registration,
        stage: command.get_current_dir().unwrap().to_owned(),
    }
}

#[test]
fn automation_android_avd_create_review_binds_inputs_identity_and_context_without_running_tools() {
    let fixture = Fixture::new();
    let input = fixture.input();
    let snapshot = fixture.snapshot(&input).unwrap();
    assert_eq!(
        snapshot.profiles,
        json!([{"id":PROFILE_ID,"name":"Fixture Pixel","manufacturer":"Fixture OEM"}])
            .as_array()
            .unwrap()
            .clone()
    );
    let initial = snapshot.view.clone();
    assert_eq!(initial["deviceProfile"]["id"], PROFILE_ID);
    assert_eq!(initial["account"], 7);
    assert_eq!(initial["projectGeneration"], 41);
    assert!(initial["temporaryCopyBytes"].as_u64().unwrap() > 0);
    drop(snapshot);
    assert_eq!(
        fixture.snapshot(&input).unwrap().view["revision"],
        initial["revision"]
    );
    for (account, generation) in [(Some(8), 41), (Some(7), 42), (None, 41)] {
        let changed = inputs_at(
            &input,
            &fixture.sdk,
            &fixture.jdk,
            &[fixture.home.clone()],
            account,
            generation,
        )
        .unwrap();
        assert_ne!(changed.view["revision"], initial["revision"]);
    }
    fs::write(fixture.image.join("system.img"), b"changed selected image").unwrap();
    let image_revision = fixture.snapshot(&input).unwrap().view["revision"].clone();
    assert_ne!(image_revision, initial["revision"]);
    fs::write(
        fixture.jdk.join("conf/security/java.security"),
        b"changed JDK policy",
    )
    .unwrap();
    assert_ne!(
        fixture.snapshot(&input).unwrap().view["revision"],
        image_revision
    );
    assert_eq!(fs::read_dir(&fixture.home).unwrap().count(), 2);
    fixture.assert_user_bytes();
}

#[test]
fn automation_android_avd_create_refuses_unreviewed_profiles_images_classpaths_and_home_collisions()
{
    for case in [
        "numeric-profile",
        "missing-profile",
        "package",
        "abi",
        "classpath",
        "duplicate-profile",
        "collision",
    ] {
        let fixture = Fixture::new();
        let mut input = fixture.input();
        match case {
            "numeric-profile" => input["deviceProfile"] = json!("0"),
            "missing-profile" => input["deviceProfile"] = json!("not-installed"),
            "package" => {
                fs::write(fixture.image.join("package.xml"), "<repository><localPackage path='system-images;android-34;google_apis;x86_64'/></repository>").unwrap();
            }
            "abi" => {
                fs::write(
                    fixture.image.join("source.properties"),
                    "SystemImage.Abi=arm64-v8a\n",
                )
                .unwrap();
            }
            "classpath" => write_jar(
                &fixture
                    .sdk
                    .join("cmdline-tools/latest/lib/avdmanager-classpath.jar"),
                b"Class-Path: ../outside.jar\n",
                true,
            ),
            "duplicate-profile" => {
                fs::write(fixture.image.join("devices.xml"), PROFILES).unwrap();
            }
            "collision" => {
                fs::write(fixture.home.join("Fixture.ini"), USER_BYTES).unwrap();
            }
            _ => unreachable!(),
        }
        assert!(fixture.snapshot(&input).is_err(), "accepted {case}");
        if case == "collision" {
            assert_eq!(
                fs::read(fixture.home.join("Fixture.ini")).unwrap(),
                USER_BYTES
            );
        }
        fixture.assert_user_bytes();
    }
    let fixture = Fixture::new();
    let alternate = fixture.root.join("alternate-avd-home");
    fs::create_dir(&alternate).unwrap();
    fs::create_dir(alternate.join("Fixture.avd")).unwrap();
    assert!(inputs_at(
        &fixture.input(),
        &fixture.sdk,
        &fixture.jdk,
        &[fixture.home.clone(), alternate],
        Some(7),
        41
    )
    .is_err());
}

#[test]
fn automation_android_avd_create_command_has_fixed_argv_and_private_environment() {
    let fixture = Fixture::new();
    let input = fixture.input();
    let snapshot = fixture.snapshot(&input).unwrap();
    let stage = Stage::new(&snapshot.home, "Fixture", &snapshot.view).unwrap();
    let args = create_args(&input, &stage).unwrap();
    let cmd = command(&fixture.jdk, &stage, &args, &fixture.windows()).unwrap();
    assert_eq!(
        cmd.get_program(),
        fixture.jdk.join("bin/java.exe").as_os_str()
    );
    assert_eq!(cmd.get_current_dir(), Some(stage.root.as_path()));
    let argv: Vec<_> = cmd
        .get_args()
        .map(|s| s.to_str().unwrap().to_owned())
        .collect();
    assert_eq!(&argv[9..], args.as_slice());
    assert_eq!(
        argv[0],
        format!(
            "-Dcom.android.sdkmanager.toolsdir={}",
            stage
                .root
                .join("sdk")
                .join("cmdline-tools/latest")
                .display()
        )
    );
    assert_eq!(
        argv[1],
        format!("-Duser.home={}", stage.root.join("user").display())
    );
    assert_eq!(
        argv[2],
        format!("-Djava.io.tmpdir={}", stage.root.join("tmp").display())
    );
    assert_eq!(
        &argv[3..7],
        [
            "-Dfile.encoding=UTF-8",
            "-Djavax.xml.accessExternalDTD=",
            "-Djavax.xml.accessExternalSchema=",
            "-cp"
        ]
    );
    assert_eq!(
        argv[7],
        stage
            .root
            .join("sdk")
            .join("cmdline-tools/latest")
            .join("lib/avdmanager-classpath.jar")
            .to_string_lossy()
    );
    assert_eq!(argv[8], "com.android.sdklib.tool.AvdManagerCli");
    assert_eq!(
        &args[..9],
        ["create", "avd", "-n", "Fixture", "-k", IMAGE_ID, "--device", PROFILE_ID, "-p"]
    );
    assert_eq!(args[9], stage.output.to_string_lossy());
    let env = environment(&cmd);
    let keys: BTreeSet<_> = env.keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        BTreeSet::from([
            "JAVA_HOME",
            "SystemRoot",
            "WINDIR",
            "USERPROFILE",
            "HOME",
            "ANDROID_SDK_HOME",
            "ANDROID_USER_HOME",
            "ANDROID_EMULATOR_HOME",
            "ANDROID_AVD_HOME",
            "ANDROID_HOME",
            "ANDROID_SDK_ROOT",
            "TEMP",
            "TMP",
            "PATH",
            "NoDefaultCurrentDirectoryInExePath"
        ])
    );
    assert_eq!(env["JAVA_HOME"], fixture.jdk.to_string_lossy());
    assert_eq!(env["ANDROID_AVD_HOME"], stage.registry.to_string_lossy());
    assert_eq!(
        env["ANDROID_SDK_ROOT"],
        stage.root.join("sdk").to_string_lossy()
    );
    assert_eq!(
        env["USERPROFILE"],
        stage.root.join("user").to_string_lossy()
    );
    assert_eq!(
        Path::new(&env["ANDROID_USER_HOME"]),
        stage.root.join("user/.android").as_path()
    );
    assert_eq!(
        std::env::split_paths(&env["PATH"]).collect::<Vec<_>>(),
        vec![fixture.jdk.join("bin"), fixture.windows().join("System32")]
    );
    assert!(!stage.output.exists());
    fixture.assert_user_bytes();
}

#[test]
fn automation_android_avd_create_stages_validates_and_publishes_only_new_avd() {
    let fixture = Fixture::new();
    let input = fixture.input();
    let calls = Cell::new(0);
    let generated = RefCell::new(None);
    let result = build_staged(
        fixture.snapshot(&input).unwrap(),
        &input,
        |cmd| {
            calls.set(calls.get() + 1);
            *generated.borrow_mut() = Some(simulate_sdk(&cmd));
            Ok(String::new())
        },
        &fixture.windows(),
        |stage, root, manifest, index| publish(stage, &input, &fixture.home, root, manifest, index),
    )
    .unwrap();
    assert_eq!(calls.get(), 1);
    assert_eq!(result["created"], true);
    assert_eq!(result["replacedExisting"], false);
    assert_eq!(result["startedEmulator"], false);
    assert_eq!(result["downloadedSoftware"], false);
    let final_avd = fixture.home.join("Fixture.avd");
    assert_eq!(
        fs::read(final_avd.join("userdata.img")).unwrap(),
        CREATED_BYTES
    );
    let config = ini(&fs::read_to_string(final_avd.join("config.ini")).unwrap()).unwrap();
    assert!(same_path(
        Path::new(&config["image.sysdir.1"]),
        &fixture.image
    ));
    assert!(same_path(
        Path::new(&config["disk.dataPartition.initPath"]),
        &fixture.image.join("userdata.img")
    ));
    assert!(same_path(
        Path::new(&config["disk.dataPartition.path"]),
        &final_avd.join("userdata.img")
    ));
    let registration = ini(&fs::read_to_string(fixture.home.join("Fixture.ini")).unwrap()).unwrap();
    assert_eq!(registration["target"], "android-35");
    assert!(same_path(Path::new(&registration["path"]), &final_avd));
    let generated = generated.into_inner().unwrap();
    assert!(!generated.output.exists());
    if result["stagingRemoved"] == false {
        assert_eq!(result["stagingRetainedAt"], json!(generated.stage));
        assert!(generated.stage.exists());
    } else {
        assert!(!generated.stage.exists());
    }
    fixture.assert_user_bytes();
}

#[test]
fn automation_android_avd_create_rejects_generated_paths_before_publication() {
    for case in ["image", "asset", "traversal", "registration"] {
        let fixture = Fixture::new();
        fs::write(fixture.root.join("private-kernel.img"), USER_BYTES).unwrap();
        let input = fixture.input();
        let finished = Cell::new(false);
        let generated = RefCell::new(None);
        let result = build_staged(
            fixture.snapshot(&input).unwrap(),
            &input,
            |cmd| {
                let output = simulate_sdk(&cmd);
                if case == "registration" {
                    fs::write(
                        &output.registration,
                        format!(
                            "path={}\ntarget=android-35\n",
                            fixture.home.join("Existing.avd").display()
                        ),
                    )
                    .unwrap();
                } else {
                    let path = output.output.join("config.ini");
                    let mut config = fs::read_to_string(&path).unwrap();
                    if case == "image" {
                        config = config.replace(
                            "image.sysdir.1=system-images/android-35/google_apis/x86_64/",
                            &format!("image.sysdir.1={}", fixture.image.display()),
                        );
                    } else if case == "asset" {
                        config.push_str(&format!(
                            "kernel.path={}\n",
                            fixture.root.join("private-kernel.img").display()
                        ));
                    } else {
                        config.push_str("kernel.path=../private-kernel.img\n");
                    }
                    fs::write(path, config).unwrap();
                }
                *generated.borrow_mut() = Some(output);
                Ok(String::new())
            },
            &fixture.windows(),
            |_, _, _, _| {
                finished.set(true);
                Ok(json!({}))
            },
        );
        assert!(result.is_err(), "accepted generated {case} path");
        assert!(!finished.get());
        assert!(!fixture.home.join("Fixture.avd").exists());
        assert!(!fixture.home.join("Fixture.ini").exists());
        let generated = generated.into_inner().unwrap();
        assert_eq!(
            fs::read(generated.output.join("userdata.img")).unwrap(),
            CREATED_BYTES
        );
        assert!(generated.stage.exists());
        assert_eq!(
            fs::read(fixture.root.join("private-kernel.img")).unwrap(),
            USER_BYTES
        );
        fixture.assert_user_bytes();
    }
}

#[test]
fn automation_android_avd_create_late_collisions_preserve_destinations_and_rollback() {
    for collision in ["directory", "registration"] {
        let fixture = Fixture::new();
        let input = fixture.input();
        let pending = RefCell::new(None);
        let result = build_staged(
            fixture.snapshot(&input).unwrap(),
            &input,
            |cmd| {
                simulate_sdk(&cmd);
                Ok(String::new())
            },
            &fixture.windows(),
            |stage, root, manifest, index| {
                *pending.borrow_mut() = Some(stage.output.clone());
                if collision == "directory" {
                    fs::create_dir(fixture.home.join("Fixture.avd")).unwrap();
                    fs::write(fixture.home.join("Fixture.avd/userdata.img"), USER_BYTES).unwrap();
                } else {
                    fs::write(fixture.home.join("Fixture.ini"), USER_BYTES).unwrap();
                }
                publish(stage, &input, &fixture.home, root, manifest, index)
            },
        );
        assert!(result.is_err(), "overwrote late {collision} collision");
        let pending = pending.into_inner().unwrap();
        assert_eq!(
            fs::read(pending.join("userdata.img")).unwrap(),
            CREATED_BYTES
        );
        if collision == "directory" {
            assert_eq!(
                fs::read(fixture.home.join("Fixture.avd/userdata.img")).unwrap(),
                USER_BYTES
            );
            assert!(!fixture.home.join("Fixture.ini").exists());
        } else {
            assert_eq!(
                fs::read(fixture.home.join("Fixture.ini")).unwrap(),
                USER_BYTES
            );
            assert!(!fixture.home.join("Fixture.avd").exists());
            assert!(result.unwrap_err().contains("returned to"));
        }
        fixture.assert_user_bytes();
    }
}
