use std::path::{Path, PathBuf};

const SCRIPTS: [&str; 14] = [
    "agent_bus.js",
    "agent_hook.js",
    "automation_client.mjs",
    "browser_cursor.js",
    "browser_init.js",
    "codex_notify_chain.mjs",
    "codex_update.mjs",
    "dialog_answer.js",
    "dialog_bootstrap.js",
    "dialog_close.js",
    "external_agent_helper.mjs",
    "ipc-windows.js",
    "opencode_notify.js",
    "window_init.js",
];

fn main() {
    copy_dialog();
    write_locales();
    copy_scripts();
    emit_root_inbox();
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "bridge", "jslog", "call_summary", "terminal_subscribe", "events_subscribe",
            "frames_subscribe", "frames_unsubscribe", "frames_ack",
        ]),
    )).expect("native command permissions could not be generated")
}

fn out_dir() -> PathBuf {
    PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"))
}

fn copy_dialog() {
    let src = Path::new("static/dialog.html");
    let dst = Path::new("../dist/renderer/dialog.html");
    println!("cargo:rerun-if-changed=static/dialog.html");
    println!("cargo:rerun-if-changed=../dist/renderer/dialog.html");
    if let Some(parent) = dst.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let unchanged = matches!((std::fs::read(src), std::fs::read(dst)), (Ok(a), Ok(b)) if a == b);
    if !unchanged {
        if let Err(e) = std::fs::copy(src, dst) {
            println!("cargo:warning=dist/dialog.html not written: {e}");
        }
    }
}

fn write_locales() {
    let folder = Path::new("locales");
    println!("cargo:rerun-if-changed=locales");
    let mut codes: Vec<String> = std::fs::read_dir(folder)
        .expect("src-tauri/locales must exist")
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok()?.strip_suffix(".json").map(str::to_string))
        .collect();
    codes.sort();
    let rows: Vec<String> = codes
        .iter()
        .map(|code| {
            let file = folder.join(format!("{code}.json"));
            println!("cargo:rerun-if-changed={}", file.display());
            let text = std::fs::read_to_string(&file).expect("a locale file could not be read");
            format!("    ({code:?}, {text:?}),\n")
        })
        .collect();
    std::fs::write(
        out_dir().join("locales.rs"),
        format!("static LOCALE_FILES: &[(&str, &str)] = &[\n{}];\n", rows.concat()),
    )
    .expect("locales could not be written to OUT_DIR");
}

fn copy_scripts() {
    let out = out_dir();
    for name in SCRIPTS {
        let source = Path::new("src").join(name);
        println!("cargo:rerun-if-changed={}", source.display());
        let text = std::fs::read_to_string(&source)
            .unwrap_or_else(|e| panic!("{} could not be read: {e}", source.display()));
        std::fs::write(out.join(name), text.replace("\r\n", "\n"))
            .expect("an embedded script could not be written to OUT_DIR");
    }
}

fn emit_root_inbox() {
    let source = Path::new("../claude-mod/spale-root-inbox/hooks/register.ts");
    let script = Path::new("../scripts/emit-root-inbox.mjs");
    println!("cargo:rerun-if-changed={}", source.display());
    println!("cargo:rerun-if-changed={}", script.display());
    let mut command = std::process::Command::new("node");
    command.arg(script).arg(source).arg(out_dir().join("spale_root_inbox_register.js"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let done = command.status().expect("node could not be started; put Node.js on PATH");
    assert!(done.success(), "the root inbox module could not be written");
}
