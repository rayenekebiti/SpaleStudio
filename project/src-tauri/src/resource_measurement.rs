use serde::Deserialize;
use std::path::Path;

const PROVIDERS: &[&str] = &["claude", "codex", "opencode", "kimi", "cline"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fixture {
    providers: Vec<ProviderFixture>,
    #[serde(default = "default_seconds")]
    sample_seconds: u64,
}
fn default_seconds() -> u64 {
    30
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProviderFixture {
    provider: String,
    file: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    config_files: Vec<String>,
    version: Option<String>,
    #[serde(default)]
    config_json_pointers: std::collections::BTreeMap<String, Vec<String>>,
}

fn valid_provider(provider: &str) -> bool {
    PROVIDERS.contains(&provider)
}
fn startup_args_allowed(args: &[String]) -> bool {
    if args.len() > 16
        || args
            .iter()
            .any(|a| a.len() > 8192 || a.chars().any(char::is_control))
    {
        return false;
    }
    if args.len() == 4
        && args[..3]
            .iter()
            .zip(["/d", "/s", "/c"])
            .all(|(a, expected)| a.eq_ignore_ascii_case(expected))
    {
        let shim = Path::new(&args[3]);
        return shim.is_absolute()
            && shim.is_file()
            && shim
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd"))
            && !args[3].chars().any(|c| "&|<>^%!\"".contains(c));
    }
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--no-warnings" | "--no-deprecation" => {}
            "--permission-mode" => {
                i += 1;
                if !args
                    .get(i)
                    .is_some_and(|a| ["manual", "default", "plan"].contains(&a.as_str()))
                {
                    return false;
                }
            }
            "--ask-for-approval" => {
                i += 1;
                if !args
                    .get(i)
                    .is_some_and(|a| ["untrusted", "on-request"].contains(&a.as_str()))
                {
                    return false;
                }
            }
            "--sandbox" => {
                i += 1;
                if !args.get(i).is_some_and(|a| a == "read-only") {
                    return false;
                }
            }
            arg => {
                let path = Path::new(arg);
                if !path.is_absolute()
                    || !path.is_file()
                    || !path.extension().is_some_and(|ext| {
                        ["js", "cjs", "mjs", "py"]
                            .iter()
                            .any(|e| ext.eq_ignore_ascii_case(e))
                    })
                {
                    return false;
                }
            }
        }
        i += 1;
    }
    true
}

#[cfg(windows)]
mod windows {
    use super::*;
    use serde_json::{json, Value};
    use std::io::Read;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    const WINDOW: &str = "resource-startup-measurement";
    #[derive(Default)]
    struct OutputSignals {
        bytes: u64,
        tail: String,
        login_marker: bool,
        trust_marker: bool,
        payment_marker: bool,
    }
    impl OutputSignals {
        fn observe(&mut self, text: &str) {
            self.bytes = self.bytes.saturating_add(text.len() as u64);
            self.tail.push_str(text);
            let start = self.tail.len().saturating_sub(4096);
            let start = (start..=self.tail.len())
                .find(|i| self.tail.is_char_boundary(*i))
                .unwrap();
            self.tail.drain(..start);
            let lower = self.tail.to_ascii_lowercase();
            self.login_marker |= [
                "sign in",
                "log in",
                "login",
                "authenticate",
                "authentication",
            ]
            .iter()
            .any(|s| lower.contains(s));
            self.trust_marker |= [
                "trust this",
                "trust the",
                "do you trust",
                "permission",
                "approve",
                "allow this",
            ]
            .iter()
            .any(|s| lower.contains(s));
            self.payment_marker |= ["subscription", "payment", "billing", "purchase"]
                .iter()
                .any(|s| lower.contains(s));
        }
        fn report(&self) -> Value {
            json!({"outputBytes":self.bytes,"loginMarkerObserved":self.login_marker,
                "trustOrPermissionMarkerObserved":self.trust_marker,"paymentMarkerObserved":self.payment_marker,
                "uiReadiness":"unverified; markers are hints only","activeWorkloadMeasured":false})
        }
    }
    struct CloseTerminal(Arc<crate::term::Terminals>, String);
    impl Drop for CloseTerminal {
        fn drop(&mut self) {
            self.0.close(&self.1);
        }
    }
    struct CancelRequest(String);
    impl Drop for CancelRequest {
        fn drop(&mut self) {
            crate::resource::cancel(&json!({"id":self.0}), WINDOW);
        }
    }
    fn sample() -> Value {
        let snapshot = crate::resource::snapshot();
        let mut out = serde_json::Map::new();
        for field in [
            "system",
            "pressure",
            "behavior",
            "budgets",
            "agents",
            "queue",
            "providerProfiles",
            "shellPrivateBytes",
            "rendererPrivateBytes",
            "processTreePrivateBytes",
            "monitorCostMs",
        ] {
            out.insert(field.into(), snapshot[field].clone());
        }
        Value::Object(out)
    }
    fn run_provider(f: &ProviderFixture, root: &Path, seconds: u64) -> Value {
        let owner = format!("startup-measurement-{}", f.provider);
        let id = format!("{owner}-{}", crate::core::new_uuid());
        let _cancel = CancelRequest(id.clone());
        let cwd = root.join("cwd").join(&f.provider);
        std::fs::create_dir_all(&cwd).expect("create isolated empty provider cwd");
        assert!(
            std::fs::read_dir(&cwd).unwrap().next().is_none(),
            "measurement cwd must be empty"
        );
        let profile = json!({"executable":f.file,"args":f.args,"cwd":cwd,"version":f.version,
            "configFiles":f.config_files,"configJsonPointers":f.config_json_pointers,"variant":"startup-only-no-prompts"});
        let request = json!({"id":id,"owner":owner,"provider":f.provider,"priority":"interactive","profile":profile});
        let baseline = sample();
        let admission = crate::resource::request(&request, WINDOW);
        let Some(ticket) = admission["ticket"].as_str().map(str::to_string) else {
            return json!({"provider":f.provider,"phase":"not-started","admission":admission,"baseline":baseline,"activeWorkloadMeasured":false});
        };
        let terminals = Arc::new(crate::term::Terminals::default());
        let signals = Arc::new(Mutex::new(OutputSignals::default()));
        let sink = Arc::clone(&signals);
        terminals.subscribe_window(
            WINDOW.into(),
            tauri::ipc::Channel::<Value>::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                    if let Ok(payload) = serde_json::from_str::<Value>(&text) {
                        if let Some(data) = payload["data"].as_str() {
                            sink.lock().unwrap().observe(data);
                        }
                    }
                }
                Ok(())
            }),
        );
        let options = json!({"name":format!("{} startup measurement",f.provider),"cwd":cwd,"cliId":f.provider,
            "launch":{"file":f.file,"args":f.args},"background":true,
            "resourceProvider":f.provider,"resourceOwner":owner,"resourceTicket":ticket,
            "resourceProfile":profile,"_resourceWindow":WINDOW});
        let descriptor = match terminals.create(&options) {
            Ok(value) => value,
            Err(error) => {
                return json!({"provider":f.provider,"phase":"create-refused","reason":error,"baseline":baseline,"activeWorkloadMeasured":false})
            }
        };
        let session = descriptor["id"].as_str().expect("terminal id").to_string();
        let cleanup = CloseTerminal(Arc::clone(&terminals), session.clone());
        if let Err(error) = terminals.start(&session, 120, 40) {
            return json!({"provider":f.provider,"phase":"start-refused","reason":error,"baseline":baseline,"activeWorkloadMeasured":false});
        }
        let tree = crate::resource::measurement_job(&ticket);
        let mut samples = vec![sample()];
        let started = Instant::now();
        let mut exited_early = false;
        while started.elapsed() < Duration::from_secs(seconds) {
            std::thread::sleep(Duration::from_secs(3));
            samples.push(sample());
            let live = terminals.list().as_array().is_some_and(|rows| {
                rows.iter()
                    .any(|r| r["id"] == session && r["isActive"] == true)
            });
            if !live {
                exited_early = true;
                break;
            }
        }
        drop(cleanup);
        let job_empty = tree.as_ref().is_some_and(|job| {
            job.wait_empty(Duration::from_secs(10)) && job.usage().process_count == 0
        });
        let deadline = Instant::now() + Duration::from_secs(10);
        let final_snapshot = loop {
            let value = sample();
            if value["agents"]
                .as_array()
                .is_none_or(|rows| rows.iter().all(|a| a["id"] != id))
                || Instant::now() >= deadline
            {
                break value;
            }
            std::thread::sleep(Duration::from_millis(200));
        };
        let lease_released = final_snapshot["agents"]
            .as_array()
            .is_none_or(|rows| rows.iter().all(|a| a["id"] != id));
        json!({"provider":f.provider,"phase":"startup-only","headless":true,"exitedEarly":exited_early,
            "activeWorkloadMeasured":false,"baseline":baseline,"samples":samples,
            "signals":signals.lock().unwrap().report(),"jobObserved":tree.is_some(),"jobEmpty":job_empty,
            "leaseReleased":lease_released,"afterClose":final_snapshot})
    }

    #[test]
    #[ignore = "MANUAL: explicit reviewed fixtures; real installed provider startup, no prompts or purchases"]
    fn live_provider_startup() {
        assert_eq!(
            std::env::var("SPALE_RESOURCE_MEASURE").as_deref(),
            Ok("STARTUP_ONLY_NO_PROMPTS")
        );
        let args: Vec<_> = std::env::args().collect();
        assert!(
            args.iter().any(|a| a == "--exact") && args.iter().any(|a| a == "--test-threads=1"),
            "run this exact ignored test alone"
        );
        let root = dunce::canonicalize(
            std::env::var_os("SPALE_RESOURCE_MEASURE_ROOT").expect("explicit measurement root"),
        )
        .expect("existing measurement root");
        assert!(
            root.parent().is_some() && !root.to_string_lossy().starts_with("\\\\"),
            "use a local test directory"
        );
        let appdata = dunce::canonicalize(std::env::var_os("APPDATA").expect("isolated APPDATA"))
            .expect("existing appdata directory");
        assert_eq!(
            appdata,
            root.join("appdata"),
            "APPDATA must be isolated beneath the explicit measurement root"
        );
        let home = dunce::canonicalize(
            std::env::var_os("USERPROFILE").expect("preserve existing USERPROFILE"),
        )
        .unwrap();
        assert!(
            !home.starts_with(&root),
            "do not replace or copy the user's CLI authentication profile"
        );
        let fixture_path = dunce::canonicalize(
            std::env::var_os("SPALE_RESOURCE_MEASURE_FIXTURE")
                .expect("explicit reviewed fixture JSON"),
        )
        .unwrap();
        assert!(
            fixture_path.starts_with(&root),
            "fixture must be inside the measurement root"
        );
        let mut text = Vec::new();
        std::fs::File::open(fixture_path)
            .unwrap()
            .take(65537)
            .read_to_end(&mut text)
            .unwrap();
        assert!(text.len() <= 65536, "fixture is bounded");
        let fixture: Fixture = serde_json::from_slice(&text).expect("valid reviewed fixture");
        assert!(
            (1..=5).contains(&fixture.providers.len())
                && (30..=120).contains(&fixture.sample_seconds)
        );
        let mut ids = std::collections::HashSet::new();
        for provider in &fixture.providers {
            assert!(
                valid_provider(&provider.provider) && ids.insert(&provider.provider),
                "only the five approved distinct providers"
            );
            let file = PathBuf::from(&provider.file);
            assert!(
                file.is_absolute() && file.is_file(),
                "fixture must resolve an installed executable"
            );
            assert!(
                startup_args_allowed(&provider.args),
                "fixture must contain only safe startup arguments, no workload or approval bypass"
            );
            let context = crate::provider_resources::ContextInput {
                executable: Some(provider.file.clone()),
                args: provider.args.clone(),
                config_files: provider.config_files.clone(),
                config_json_pointers: provider.config_json_pointers.clone(),
                version: provider.version.clone(),
                ..Default::default()
            };
            assert!(context.validate(), "bounded profile descriptor");
        }
        crate::resource::start(|_, _| {});
        let mut report = json!({"kind":"native-provider-startup-only","activeWorkloadMeasured":false,
            "limitations":["No renderer or xterm is mounted", "Normal native headless ConPTY handshake only", "No prompts, terminal input or permission acceptance", "Login and trust markers are hints, not authenticated-ready proof", "Isolated APPDATA may change providers that store configuration there"],"runs":[]});
        let report_path = root.join("startup-results.json");
        for provider in &fixture.providers {
            println!("Startup-only measurement: {}", provider.provider);
            let run = run_provider(provider, &root, fixture.sample_seconds);
            let clean = run["phase"] != "startup-only"
                || (run["jobEmpty"] == true && run["leaseReleased"] == true);
            report["runs"].as_array_mut().unwrap().push(run);
            std::fs::write(&report_path, serde_json::to_vec_pretty(&report).unwrap()).unwrap();
            assert!(
                clean,
                "test-owned Job or lease did not clear; inspect the bounded result artifact"
            );
        }
        println!(
            "Startup-only report written; active workload and UI responsiveness were not measured."
        );
    }
}

#[test]
fn startup_fixture_rejects_workloads_and_automatic_approval() {
    assert!(PROVIDERS.iter().all(|id| valid_provider(id)));
    assert!(!valid_provider("unapproved") && !valid_provider("CLAUDE"));
    assert!(startup_args_allowed(&[]));
    assert!(startup_args_allowed(&[
        "--permission-mode".into(),
        "manual".into()
    ]));
    for args in [
        vec!["--prompt", "task"],
        vec!["run", "task"],
        vec!["exec", "task"],
        vec!["--yolo"],
        vec!["--permission-mode", "bypassPermissions"],
        vec!["--ask-for-approval", "never"],
        vec!["--resume"],
        vec!["a freeform prompt"],
    ] {
        assert!(!startup_args_allowed(
            &args.iter().map(|x| x.to_string()).collect::<Vec<_>>()
        ));
    }
}

#[test]
fn startup_fixture_allows_only_a_fixed_existing_cmd_shim() {
    let file = std::env::temp_dir().join(format!(
        "spale-startup-shim-{}.cmd",
        crate::core::new_uuid()
    ));
    std::fs::write(&file, b"@echo off\r\nexit /b 0\r\n").unwrap();
    let mut args = vec![
        "/d".into(),
        "/s".into(),
        "/c".into(),
        file.to_string_lossy().into_owned(),
    ];
    assert!(startup_args_allowed(&args));
    args.push("--prompt=do work".into());
    assert!(!startup_args_allowed(&args));
    args.pop();
    args[3].push_str(" & echo forbidden");
    assert!(!startup_args_allowed(&args));
    std::fs::remove_file(&file).unwrap();
    assert!(!startup_args_allowed(&[
        "/d".into(),
        "/s".into(),
        "/c".into(),
        file.to_string_lossy().into_owned()
    ]));
}
