use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const RUNNABLE: [&str; 14] = [
    ".js", ".mjs", ".ts", ".tsx", ".py", ".c", ".cpp", ".cc", ".cxx", ".java", ".go", ".rs",
    ".cs", ".php",
];

pub fn runnable_extensions() -> Value {
    json!(RUNNABLE)
}

fn single_file(file: &Path, project_root: &str) -> bool {
    let dir = if project_root.is_empty() {
        file.parent().map(Path::to_path_buf).unwrap_or_default()
    } else {
        PathBuf::from(project_root)
    };
    let markers = [
        "package.json", "Cargo.toml", "go.mod", "Makefile", "CMakeLists.txt", "pom.xml",
        "build.gradle", "build.gradle.kts", "requirements.txt", "pyproject.toml",
    ];
    if markers.iter().any(|m| dir.join(m).exists()) {
        return false;
    }
    let has_dotnet = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .any(|e| {
            let n = e.file_name().to_string_lossy().to_lowercase();
            n.ends_with(".csproj") || n.ends_with(".sln")
        });
    !has_dotnet
}

fn build_output_dir(file: &Path, create: bool) -> PathBuf {
    let dir = file.parent().map(Path::to_path_buf).unwrap_or_default().join(".spale_build");
    if create { let _ = std::fs::create_dir_all(&dir); }
    dir
}

fn forward(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn extension(file: &str) -> String {
    Path::new(file)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_lowercase()))
        .unwrap_or_default()
}

fn quotable(path: &str) -> bool {
    !path.is_empty() && !path.contains('"') && !path.contains('\n') && !path.contains('\r')
}

pub fn preview(file: &str, root: &str, action: &str) -> Result<Value,String> {
    let mut resolved=match action {
        "run"=>resolve_run_inner(file,root,false),
        "build"=>resolve_build_inner(file,root,false),
        _=>return Err("Unsupported runner action".into()),
    };
    if resolved.is_null() { return Err("No supported command for this file/action".into()); }
    resolved["outputDirectories"]=if single_file(Path::new(file),root) { json!([build_output_dir(Path::new(file),false)]) } else { json!([]) };
    Ok(resolved)
}

pub fn resolve_run(file_path: &str, project_root: &str) -> Value {
    resolve_run_inner(file_path, project_root, true)
}
fn resolve_run_inner(file_path: &str, project_root: &str, create: bool) -> Value {
    if !quotable(file_path) {
        return Value::Null;
    }
    let file = Path::new(file_path);
    let ext = extension(file_path);
    let cwd = if project_root.is_empty() {
        file.parent().map(Path::to_path_buf).unwrap_or_default()
    } else {
        PathBuf::from(project_root)
    };
    let dir = file.parent().map(Path::to_path_buf).unwrap_or_default();
    let base = file.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let alone = single_file(file, project_root);
    let out_dir = if alone { build_output_dir(file, create) } else { dir.clone() };
    let output = format!("{}/{}.exe", forward(&out_dir), base);
    let f = forward(file);
    let d = forward(&dir);

    let win_libs = " -lcomdlg32 -lshell32 -lgdi32 -lole32";

    let (command, language) = match ext.as_str() {
        ".js" | ".mjs" => (format!("node \"{f}\""), "javascript"),
        ".ts" | ".tsx" => (format!("npx tsx \"{f}\""), "typescript"),
        ".py" => (format!("python \"{f}\""), "python"),
        ".c" => (format!("gcc -o \"{output}\" \"{f}\"{win_libs} && \"{output}\""), "c"),
        ".cpp" | ".cc" | ".cxx" => {
            (format!("g++ -o \"{output}\" \"{f}\"{win_libs} && \"{output}\""), "cpp")
        }
        ".java" => (format!("javac \"{f}\" && java -cp \"{d}\" {base}"), "java"),
        ".go" => (format!("go run \"{f}\""), "go"),
        ".rs" => (format!("rustc \"{f}\" -o \"{output}\" && \"{output}\""), "rust"),
        ".cs" => ("dotnet run".to_string(), "csharp"),
        ".php" => (format!("php \"{f}\""), "php"),
        _ => return Value::Null,
    };
    json!({ "command": command, "language": language, "cwd": cwd.to_string_lossy() })
}

pub fn resolve_build(file_path: &str, project_root: &str) -> Value {
    resolve_build_inner(file_path, project_root, true)
}
fn resolve_build_inner(file_path: &str, project_root: &str, create: bool) -> Value {
    if !quotable(file_path) {
        return Value::Null;
    }
    let file = Path::new(file_path);
    let ext = extension(file_path);
    let cwd = if project_root.is_empty() {
        file.parent().map(Path::to_path_buf).unwrap_or_default()
    } else {
        PathBuf::from(project_root)
    };
    let base = file.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let alone = single_file(file, project_root);
    let out_dir = if alone {
        build_output_dir(file, create)
    } else {
        file.parent().map(Path::to_path_buf).unwrap_or_default()
    };
    let output = format!("{}/{}.exe", forward(&out_dir), base);
    let f = forward(file);
    let win_libs = " -lcomdlg32 -lshell32 -lgdi32 -lole32";

    let (command, language) = match ext.as_str() {
        ".c" => (format!("gcc -o \"{output}\" \"{f}\"{win_libs}"), "c"),
        ".cpp" | ".cc" | ".cxx" => (format!("g++ -o \"{output}\" \"{f}\"{win_libs}"), "cpp"),
        ".java" => (format!("javac \"{f}\""), "java"),
        ".ts" | ".tsx" => (format!("npx tsc \"{f}\""), "typescript"),
        ".rs" => (format!("rustc \"{f}\""), "rust"),
        ".cs" => ("dotnet build".to_string(), "csharp"),
        _ => return Value::Null,
    };
    json!({ "command": command, "language": language, "cwd": cwd.to_string_lossy() })
}

pub fn prepare_launch(command: &str, cwd: &str) -> Value {
    if command.is_empty() {
        return Value::Null;
    }
    if !crate::core::is_inside_trusted(cwd) && !crate::trust::is_dialog_approved(cwd) {
        return json!({
            "file": "cmd.exe",
            "args": ["/d", "/s", "/c", command],
            "note": "not trusted for a script file",
        });
    }
    let dir = Path::new(cwd).join(".spale_build");
    if std::fs::create_dir_all(&dir).is_err() {
        return json!({ "file": "cmd.exe", "args": ["/d", "/s", "/c", command] });
    }
    let script = dir.join("spale-run.cmd");
    let body = format!("@echo off\r\n@prompt $$G \r\n{command}\r\n");
    if std::fs::write(&script, body).is_err() {
        return json!({ "file": "cmd.exe", "args": ["/d", "/s", "/c", command] });
    }
    json!({ "file": "cmd.exe", "args": ["/d", "/c", script.to_string_lossy()] })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_runnable_list_matches_what_can_actually_be_resolved() {
        let dir = std::env::temp_dir().join(format!("spale-run-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for ext in RUNNABLE {
            let file = dir.join(format!("probe{ext}"));
            std::fs::write(&file, "").unwrap();
            let resolved = resolve_run(&file.to_string_lossy(), "");
            assert!(!resolved.is_null(), "{ext} is listed as runnable but resolves to nothing");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_filename_that_would_break_out_of_its_quotes_is_refused() {
        assert_eq!(resolve_run("D:\\a\" & calc.exe & \"b.c", ""), Value::Null);
        assert_eq!(resolve_build("D:\\a\" & calc.exe & \"b.c", ""), Value::Null);
        assert_eq!(resolve_run("D:\\a\nwhoami.py", ""), Value::Null);
    }

    #[test]
    fn an_interpreted_language_has_nothing_to_build() {
        let dir = std::env::temp_dir().join(format!("spale-bld-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let py = dir.join("x.py");
        std::fs::write(&py, "").unwrap();
        assert!(!resolve_run(&py.to_string_lossy(), "").is_null());
        assert_eq!(resolve_build(&py.to_string_lossy(), ""), Value::Null);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_lone_file_builds_into_its_own_folder_and_a_project_does_not() {
        let base = std::env::temp_dir().join(format!("spale-mode-{}", std::process::id()));
        let alone_dir = base.join("alone");
        let proj_dir = base.join("proj");
        std::fs::create_dir_all(&alone_dir).unwrap();
        std::fs::create_dir_all(&proj_dir).unwrap();
        std::fs::write(alone_dir.join("main.c"), "").unwrap();
        std::fs::write(proj_dir.join("main.c"), "").unwrap();
        std::fs::write(proj_dir.join("Makefile"), "").unwrap();

        let alone = resolve_run(&alone_dir.join("main.c").to_string_lossy(), "");
        assert!(alone["command"].as_str().unwrap().contains(".spale_build"), "{alone}");
        let proj = resolve_run(&proj_dir.join("main.c").to_string_lossy(), "");
        assert!(!proj["command"].as_str().unwrap().contains(".spale_build"), "{proj}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn the_launch_goes_through_a_script_rather_than_a_quoted_string() {
        let home = std::env::var("USERPROFILE").unwrap();
        let dir = std::path::Path::new(&home)
            .join("Documents")
            .join(format!("__probe_launch_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        crate::trust::note_dialog_approved(&dir.to_string_lossy());
        let launch = prepare_launch("gcc -o \"a b.exe\" \"c d.c\"", &dir.to_string_lossy());
        assert_eq!(launch["file"], json!("cmd.exe"));
        let args: Vec<&str> =
            launch["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
        assert_eq!(args[0], "/d", "AutoRun scripts must not print into the output");
        assert!(args[2].ends_with("spale-run.cmd"), "{args:?}");
        let written = std::fs::read_to_string(args[2]).unwrap();
        assert!(written.contains("gcc -o \"a b.exe\""), "{written}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_ungranted_folder_gets_no_script_written_into_it() {
        let dir = std::env::temp_dir().join(format!("spale-nolaunch-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let launch = prepare_launch("echo hello", &dir.to_string_lossy());
        let args: Vec<&str> =
            launch["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
        assert_eq!(args, vec!["/d", "/s", "/c", "echo hello"]);
        assert!(!dir.join(".spale_build").exists(), "nothing may be written there");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
