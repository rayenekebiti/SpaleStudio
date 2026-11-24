use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn find_file(dir: &Path, names: &[&str]) -> Option<PathBuf> {
    names.iter().map(|n| dir.join(n)).find(|p| p.is_file())
}

fn number_after(text: &str, key: &str) -> Option<i64> {
    let mut from = 0;
    while let Some(idx) = text[from..].find(key) {
        let at = from + idx;
        let left_ok = at == 0
            || !text[..at]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        if left_ok {
            let rest = &text[at + key.len()..];
            let digits: String = rest
                .trim_start_matches(|c: char| c.is_whitespace() || c == '=' || c == ':')
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if let Ok(n) = digits.parse::<i64>() {
                return Some(n);
            }
        }
        from = at + key.len();
    }
    None
}

fn quoted_after(text: &str, key: &str) -> Option<String> {
    let at = text.find(key)?;
    let rest = &text[at + key.len()..];
    let open = rest.find('"')?;
    if rest[..open].chars().any(|c| c == '\n') {
        return None;
    }
    let after = &rest[open + 1..];
    let close = after.find('"')?;
    Some(after[..close].to_string())
}

fn files_with_extension(dir: &Path, ext: &str, out: &mut Vec<String>, depth: usize) {
    if depth > 12 || out.len() > 5000 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            files_with_extension(&p, ext, out, depth + 1);
        } else if p.extension().and_then(|x| x.to_str()) == Some(ext) {
            out.push(p.to_string_lossy().to_string());
        }
    }
}

pub fn detect_project(root: &str) -> Value {
    let dir = Path::new(root);
    let mut info = json!({
        "isAndroidProject": false,
        "projectRoot": root,
        "appModulePath": Value::Null,
        "packageName": Value::Null,
        "minSdk": Value::Null,
        "targetSdk": Value::Null,
        "compileSdk": Value::Null,
        "buildGradlePath": Value::Null,
        "settingsGradlePath": Value::Null,
        "manifestPath": Value::Null,
        "mainActivityPath": Value::Null,
        "layoutFiles": [],
        "kotlinFiles": [],
        "javaFiles": [],
        "resourceDirs": [],
        "useGradleWrapper": false,
        "language": "kotlin",
    });
    let o = info.as_object_mut().unwrap();

    let build_gradle = find_file(dir, &["build.gradle.kts", "build.gradle"]);
    let settings_gradle = find_file(dir, &["settings.gradle.kts", "settings.gradle"]);
    if build_gradle.is_none() && settings_gradle.is_none() {
        return info;
    }
    if let Some(p) = &build_gradle {
        o.insert("buildGradlePath".into(), json!(p.to_string_lossy()));
    }
    if let Some(p) = &settings_gradle {
        o.insert("settingsGradlePath".into(), json!(p.to_string_lossy()));
    }
    o.insert("useGradleWrapper".into(), json!(dir.join("gradlew.bat").is_file()));

    let app_dir = dir.join("app");
    if app_dir.is_dir() {
        o.insert("appModulePath".into(), json!(app_dir.to_string_lossy()));

        let manifest = app_dir.join("src").join("main").join("AndroidManifest.xml");
        if manifest.is_file() {
            o.insert("isAndroidProject".into(), json!(true));
            o.insert("manifestPath".into(), json!(manifest.to_string_lossy()));
            if let Ok(text) = std::fs::read_to_string(&manifest) {
                if let Some(pkg) = quoted_after(&text, "package=") {
                    o.insert("packageName".into(), json!(pkg));
                }
            }
        }

        if let Some(app_gradle) = find_file(&app_dir, &["build.gradle.kts", "build.gradle"]) {
            if let Ok(text) = std::fs::read_to_string(&app_gradle) {
                if text.contains("android {") || text.contains("com.android.application") {
                    o.insert("isAndroidProject".into(), json!(true));
                }
                for (key, field) in
                    [("minSdk", "minSdk"), ("targetSdk", "targetSdk"), ("compileSdk", "compileSdk")]
                {
                    if let Some(n) = number_after(&text, key) {
                        o.insert(field.into(), json!(n));
                    }
                }
                if o.get("packageName").is_some_and(|v| v.is_null()) {
                    let name = quoted_after(&text, "namespace")
                        .or_else(|| quoted_after(&text, "applicationId"));
                    if let Some(n) = name {
                        o.insert("packageName".into(), json!(n));
                    }
                }
            }
        }

        let res = app_dir.join("src").join("main").join("res");
        if res.is_dir() {
            o.insert("resourceDirs".into(), json!([res.to_string_lossy()]));
            let layout = res.join("layout");
            if layout.is_dir() {
                let mut xml: Vec<String> = std::fs::read_dir(&layout)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("xml"))
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                xml.sort();
                o.insert("layoutFiles".into(), json!(xml));
            }
        }

        let java_dir = app_dir.join("src").join("main").join("java");
        let kotlin_dir = app_dir.join("src").join("main").join("kotlin");
        let mut kt: Vec<String> = Vec::new();
        files_with_extension(if kotlin_dir.is_dir() { &kotlin_dir } else { &java_dir }, "kt", &mut kt, 0);
        let mut java: Vec<String> = Vec::new();
        files_with_extension(&java_dir, "java", &mut java, 0);

        o.insert(
            "language".into(),
            json!(match (kt.is_empty(), java.is_empty()) {
                (false, false) => "mixed",
                (true, false) => "java",
                _ => "kotlin",
            }),
        );
        let main = kt
            .iter()
            .find(|f| f.contains("MainActivity"))
            .or_else(|| java.iter().find(|f| f.contains("MainActivity")))
            .cloned();
        if let Some(m) = main {
            o.insert("mainActivityPath".into(), json!(m));
        }
        o.insert("kotlinFiles".into(), json!(kt));
        o.insert("javaFiles".into(), json!(java));
    }

    if o.get("isAndroidProject") == Some(&json!(false)) {
        if let Some(p) = &build_gradle {
            if let Ok(text) = std::fs::read_to_string(p) {
                if text.contains("com.android") || text.contains("android {") {
                    o.insert("isAndroidProject".into(), json!(true));
                }
            }
        }
    }
    info
}


pub fn gradle_command(root: &str) -> String {
    let wrapper = Path::new(root).join("gradlew.bat");
    if wrapper.is_file() {
        return format!("\"{}\"", wrapper.to_string_lossy());
    }
    if let Some(bin) = installed_gradle() {
        return format!("\"{}\"", bin.to_string_lossy());
    }
    "gradle".to_string()
}

fn installed_gradle() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").ok()?;
    let root = Path::new(&local).join("Programs").join("gradle");
    let entries = std::fs::read_dir(&root).ok()?;
    for e in entries.flatten() {
        let bin = e.path().join("bin").join("gradle.bat");
        if bin.is_file() {
            return Some(bin);
        }
    }
    None
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

fn safe_variant(variant: &str) -> String {
    let cleaned: String = variant.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    if cleaned.is_empty() { "debug".into() } else { cleaned }
}

pub fn build_command(root: &str, variant: &str) -> Value {
    json!(format!("{} assemble{}", gradle_command(root), capitalize(&safe_variant(variant))))
}

pub fn clean_command(root: &str) -> Value {
    json!(format!("{} clean", gradle_command(root)))
}

pub fn apk_path(root: &str, variant: &str) -> PathBuf {
    let v = safe_variant(variant);
    Path::new(root)
        .join("app")
        .join("build")
        .join("outputs")
        .join("apk")
        .join(&v)
        .join(format!("app-{v}.apk"))
}

pub fn find_apk(root: &str) -> Value {
    for v in ["debug", "release"] {
        let p = apk_path(root, v);
        if p.is_file() {
            return json!(p.to_string_lossy());
        }
    }
    Value::Null
}

pub fn run_command(root: &str, device_id: &str, package: &str, activity: &str) -> Value {
    if !crate::android::valid_device_id(device_id) || !crate::android::valid_package(package) {
        return Value::Null;
    }
    let adb = crate::procs::find_adb()
        .map(|p| format!("\"{}\"", p.to_string_lossy()))
        .unwrap_or_else(|| "adb".into());
    let build = build_command(root, "debug").as_str().unwrap_or("").to_string();
    let apk = apk_path(root, "debug");
    let launch = if activity.is_empty() {
        format!("{adb} -s {device_id} shell monkey -p \"{package}\" -c android.intent.category.LAUNCHER 1")
    } else {
        let component = if let Some(rest) = activity.strip_prefix('.') {
            format!("{package}.{rest}")
        } else {
            activity.to_string()
        };
        if !crate::android::valid_package(&component) {
            return Value::Null;
        }
        format!("{adb} -s {device_id} shell am start -n \"{package}/{component}\"")
    };
    json!([
        build,
        "echo \"Installing APK...\"".to_string(),
        format!("{adb} -s {device_id} install -r \"{}\"", apk.to_string_lossy()),
        "echo \"Launching app...\"".to_string(),
        launch,
    ]
    .join(" && "))
}


fn walk_outputs(dir: &Path, out: &mut Vec<Value>, depth: usize) {
    if depth > 8 || out.len() > 500 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            walk_outputs(&p, out, depth + 1);
            continue;
        }
        let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
        if ext != "apk" && ext != "aab" {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        let variant = p
            .parent()
            .and_then(|d| d.file_name())
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        out.push(json!({
            "path": p.to_string_lossy(),
            "name": name,
            "variant": variant,
            "type": ext,
            "size": meta.len(),
            "modified": meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0),
        }));
    }
}

pub fn list_build_outputs(root: &str) -> Value {
    let outputs = Path::new(root).join("app").join("build").join("outputs");
    let mut out: Vec<Value> = Vec::new();
    if outputs.is_dir() {
        walk_outputs(&outputs, &mut out, 0);
    }
    out.sort_by(|a, b| b["modified"].as_i64().unwrap_or(0).cmp(&a["modified"].as_i64().unwrap_or(0)));
    json!(out)
}

pub fn delete_build_output(path: &str) -> Value {
    let p = Path::new(path);
    let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
    if ext != "apk" && ext != "aab" {
        return json!({ "success": false, "error": "That is not a build output." });
    }
    let normalized = path.replace('\\', "/").to_lowercase();
    if !normalized.contains("/build/outputs/") {
        return json!({ "success": false, "error": "That is not inside a build folder." });
    }
    if !crate::core::is_inside_trusted(path) {
        return json!({ "success": false, "error": "That folder is not one you have trusted." });
    }
    match std::fs::remove_file(p) {
        Ok(()) => json!({ "success": true }),
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}

pub fn copy_configured_build_output(from:&str,directory:&str,template:Option<&str>,config:&Value)->Value {
    let source=Path::new(from);let parent=Path::new(directory);
    if !crate::core::is_inside_trusted(from)||(!crate::core::is_inside_trusted(directory)&&!crate::trust::is_dialog_approved(directory))||!parent.is_dir(){return json!({"success":false,"error":"Choose an existing approved output folder and trusted build artifact."});}
    let result=(||->Result<Value,String>{let name=crate::automation_artifacts::output_name(source,template,config,&crate::core::now_iso(),crate::core::now_ms()/1000)?;crate::automation_artifacts::copy_checked(source,&parent.join(name),None,||{if !crate::core::is_inside_trusted(from)||(!crate::core::is_inside_trusted(directory)&&!crate::trust::is_dialog_approved(directory)){return Err("Output folder permission changed; nothing copied.".into());}Ok(())})})();
    result.unwrap_or_else(|error|json!({"success":false,"error":error}))
}

pub fn copy_build_output(from: &str, to: &str) -> Value {
    let ext = Path::new(from).extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
    if ext != "apk" && ext != "aab" {
        return json!({ "success": false, "error": "That is not a build output." });
    }
    if !Path::new(from).is_file() {
        return json!({ "success": false, "error": "That file is not there." });
    }
    if !crate::core::is_inside_trusted(to) && !crate::trust::is_dialog_approved(to) {
        return json!({ "success": false, "error": "That folder is not one you have trusted." });
    }
    if let Some(parent) = Path::new(to).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match std::fs::copy(from, to) {
        Ok(_) => json!({ "success": true, "path": to }),
        Err(e) => json!({ "success": false, "error": e.to_string() }),
    }
}


pub fn detect_modules(root: &str) -> Value {
    let dir = Path::new(root);
    let Some(settings) = find_file(dir, &["settings.gradle.kts", "settings.gradle"]) else {
        return json!([]);
    };
    let Ok(text) = std::fs::read_to_string(&settings) else { return json!([]) };
    let mut out: Vec<Value> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with("include") {
            continue;
        }
        for quote in ['"', '\''] {
            let mut rest = trimmed;
            while let Some(open) = rest.find(quote) {
                let after = &rest[open + 1..];
                let Some(close) = after.find(quote) else { break };
                let raw = &after[..close];
                let name = raw.trim_start_matches(':').replace(':', "/");
                if !name.is_empty() && !seen.contains(&name) {
                    let path = dir.join(&name);
                    seen.push(name.clone());
                    out.push(json!({
                        "name": name,
                        "path": path.to_string_lossy(),
                        "exists": path.is_dir(),
                        "isApplication": find_file(&path, &["build.gradle.kts", "build.gradle"])
                            .and_then(|p| std::fs::read_to_string(p).ok())
                            .is_some_and(|t| t.contains("com.android.application")),
                    }));
                }
                rest = &after[close + 1..];
            }
        }
    }
    json!(out)
}

pub fn detect_variants(root: &str, module: &str) -> Value {
    let module = if module.is_empty() { "app" } else { module };
    let dir = Path::new(root).join(module);
    let Some(gradle) = find_file(&dir, &["build.gradle.kts", "build.gradle"]) else {
        return json!([]);
    };
    let Ok(text) = std::fs::read_to_string(&gradle) else { return json!([]) };

    let mut build_types: Vec<String> = vec!["debug".into(), "release".into()];
    if let Some(block) = block_after(&text, "buildTypes") {
        for name in declared_names(&block) {
            if !build_types.contains(&name) {
                build_types.push(name);
            }
        }
    }
    let flavours: Vec<String> = block_after(&text, "productFlavors")
        .map(|b| declared_names(&b))
        .unwrap_or_default();

    let mut out: Vec<Value> = Vec::new();
    if flavours.is_empty() {
        for t in &build_types {
            out.push(json!({ "name": t, "buildType": t, "flavor": Value::Null }));
        }
    } else {
        for f in &flavours {
            for t in &build_types {
                out.push(json!({
                    "name": format!("{f}{}", capitalize(t)),
                    "buildType": t,
                    "flavor": f,
                }));
            }
        }
    }
    json!(out)
}

fn block_after(text: &str, name: &str) -> Option<String> {
    let at = text.find(name)?;
    let rest = &text[at + name.len()..];
    let open = rest.find('{')?;
    let mut depth = 0;
    for (i, c) in rest[open..].char_indices() {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(rest[open + 1..open + i].to_string());
                }
            }
            _ => {}
        }
    }
    None
}

fn name_before_block(word: &str) -> Option<String> {
    let text = word.trim();
    if text.is_empty() {
        return None;
    }
    if let Some(open) = text.rfind(['"', '\'']) {
        let quote = text.as_bytes()[open] as char;
        let before = &text[..open];
        if let Some(start) = before.rfind(quote) {
            let inner = &before[start + 1..];
            let cleaned: String =
                inner.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            if !cleaned.is_empty() {
                return Some(cleaned);
            }
        }
    }
    let last = text.rsplit(|c: char| c.is_whitespace()).next().unwrap_or("");
    let cleaned: String = last
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    if cleaned.is_empty() || last.contains('(') {
        return None;
    }
    Some(cleaned)
}

fn declared_names(block: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut depth = 0;
    let mut word = String::new();
    let mut chars = block.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        match c {
            '{' => {
                if depth == 0 {
                    if let Some(name) = name_before_block(&word) {
                        if !out.contains(&name) {
                            out.push(name);
                        }
                    }
                }
                depth += 1;
                word.clear();
            }
            '}' => {
                depth -= 1;
                word.clear();
            }
            _ => {
                if depth == 0 {
                    word.push(c);
                    if word.len() > 200 {
                        word.clear();
                    }
                }
            }
        }
        let _ = i;
    }
    out
}


pub fn list_layout_files(root: &str) -> Value {
    let dir = Path::new(root).join("app").join("src").join("main").join("res").join("layout");
    let mut out: Vec<String> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("xml"))
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    out.sort();
    json!(out)
}

pub fn read_layout_xml(path: &str) -> Value {
    let p = Path::new(path);
    if p.extension().and_then(|x| x.to_str()) != Some("xml") {
        return Value::Null;
    }
    let normalized = path.replace('\\', "/").to_lowercase();
    if !normalized.contains("/res/layout") {
        return Value::Null;
    }
    if !crate::core::is_inside_trusted(path) {
        return Value::Null;
    }
    match std::fs::read_to_string(p) {
        Ok(text) if text.len() <= 2 * 1024 * 1024 => json!(text),
        _ => Value::Null,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sdk_levels_are_read_out_of_a_gradle_file() {
        let kts = r#"
android {
    namespace = "com.example.myapp"
    compileSdk = 34
    defaultConfig {
        applicationId = "com.example.myapp"
        minSdk = 24
        targetSdk = 34
    }
}
"#;
        assert_eq!(number_after(kts, "minSdk"), Some(24));
        assert_eq!(number_after(kts, "targetSdk"), Some(34));
        assert_eq!(number_after(kts, "compileSdk"), Some(34));
        assert_eq!(quoted_after(kts, "namespace"), Some("com.example.myapp".into()));
        let groovy = "android {\n  compileSdk 33\n  defaultConfig { minSdk 21 }\n}";
        assert_eq!(number_after(groovy, "compileSdk"), Some(33));
        assert_eq!(number_after(groovy, "minSdk"), Some(21));
    }

    #[test]
    fn a_variant_name_cannot_become_another_gradle_task() {
        assert_eq!(safe_variant("debug"), "debug");
        assert_eq!(safe_variant("release && calc.exe"), "releasecalcexe");
        assert_eq!(safe_variant(""), "debug");
        assert!(build_command("D:\\p", "debug && whoami")
            .as_str()
            .unwrap()
            .ends_with("assembleDebugwhoami"));
    }

    #[test]
    fn modules_are_read_out_of_settings_gradle() {
        let dir = std::env::temp_dir().join(format!("spale-mod-{}", std::process::id()));
        let _ = std::fs::create_dir_all(dir.join("app"));
        std::fs::write(
            dir.join("settings.gradle.kts"),
            "rootProject.name = \"x\"\ninclude(\":app\")\ninclude(\":core:data\")\n",
        )
        .unwrap();
        let mods = detect_modules(&dir.to_string_lossy());
        let names: Vec<&str> = mods.as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["app", "core/data"]);
        assert_eq!(mods[0]["exists"], json!(true));
        assert_eq!(mods[1]["exists"], json!(false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_types_and_flavours_become_variants() {
        let dir = std::env::temp_dir().join(format!("spale-var-{}", std::process::id()));
        let app = dir.join("app");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(
            app.join("build.gradle.kts"),
            r#"
android {
    buildTypes {
        release { isMinifyEnabled = true }
        create("staging") { }
    }
    productFlavors {
        free { }
        paid { }
    }
}
"#,
        )
        .unwrap();
        let variants = detect_variants(&dir.to_string_lossy(), "app");
        let names: Vec<&str> =
            variants.as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap()).collect();
        assert!(names.contains(&"freeDebug"), "{names:?}");
        assert!(names.contains(&"paidRelease"), "{names:?}");
        assert!(names.contains(&"freeStaging"), "{names:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_layout_read_is_not_a_read_any_file_command() {
        assert_eq!(read_layout_xml(r"D:\p\app\src\main\res\layout\main.txt"), Value::Null);
        assert_eq!(read_layout_xml(r"C:\Windows\win.ini"), Value::Null);
        assert_eq!(read_layout_xml(r"D:\p\secrets\keys.xml"), Value::Null);
    }

    #[test]
    fn deleting_a_build_output_is_not_deleting_a_file() {
        assert_eq!(
            delete_build_output(r"D:\p\app\build\outputs\apk\debug\notes.txt")["success"],
            json!(false)
        );
        assert_eq!(delete_build_output(r"D:\p\src\Main.apk")["success"], json!(false));
    }
}


fn safe_module(module: &str) -> String {
    let cleaned: String = module
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .collect();
    if cleaned.is_empty() { "app".into() } else { cleaned }
}

pub fn advanced_build_command(config: &Value) -> Value {
    let root = config.get("projectRoot").and_then(|v| v.as_str()).unwrap_or("");
    if root.is_empty() {
        return Value::Null;
    }
    let module = safe_module(config.get("module").and_then(|v| v.as_str()).unwrap_or("app"));
    let variant = safe_variant(config.get("buildVariant").and_then(|v| v.as_str()).unwrap_or("debug"));
    let gradle = gradle_command(root);
    let module_dir = Path::new(root).join(&module);
    let build_dir = module_dir.join("build");
    let clean_before = config.get("cleanBefore").and_then(|v| v.as_bool()).unwrap_or(false);

    let mut parts: Vec<String> = Vec::new();
    if clean_before && build_dir.is_dir() {
        parts.push(format!("rmdir /s /q \"{}\" 2>nul", build_dir.to_string_lossy()));
    } else if build_dir.is_dir() {
        let incremental = build_dir.join("intermediates").join("incremental");
        if incremental.is_dir() {
            parts.push(format!("rmdir /s /q \"{}\" 2>nul", incremental.to_string_lossy()));
        }
    }
    if clean_before {
        parts.push(format!("{gradle} clean"));
    }

    let aab = config.get("outputType").and_then(|v| v.as_str()) == Some("aab");
    let task = if aab {
        format!("bundle{}", capitalize(&variant))
    } else {
        format!("assemble{}", capitalize(&variant))
    };
    let mut build = format!("{gradle} :{module}:{task}");

    let mut flags: Vec<String> = Vec::new();
    let flag = |k: &str| config.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
    if !config.get("useGradleDaemon").and_then(|v| v.as_bool()).unwrap_or(true) {
        flags.push("--no-daemon".into());
    }
    if flag("parallelBuild") {
        flags.push("--parallel".into());
    }
    if flag("verboseLogs") {
        flags.push("--info".into());
    }
    if flag("rebuildFromScratch") {
        flags.push("--rerun-tasks".into());
    }

    if config.get("signingMode").and_then(|v| v.as_str()) == Some("release") {
        let store = config.get("keystorePath").and_then(|v| v.as_str()).unwrap_or("");
        if !store.is_empty() {
            if store.contains('"') {
                return Value::Null;
            }
            flags.push(format!("-Pandroid.injected.signing.store.file=\"{store}\""));
            for (key, prop) in [
                ("keystoreAlias", "store.alias"),
                ("keystorePassword", "store.password"),
                ("keyPassword", "key.password"),
            ] {
                if let Some(v) = config.get(key).and_then(|v| v.as_str()).filter(|v| !v.is_empty()) {
                    if v.contains('"') || v.contains('\n') || v.contains('\r') {
                        return Value::Null;
                    }
                    flags.push(format!("-Pandroid.injected.signing.{prop}=\"{v}\""));
                }
            }
        }
    }
    if !flags.is_empty() {
        build.push(' ');
        build.push_str(&flags.join(" "));
    }
    parts.push(build);

    if parts.len() > 1 {
        let main = parts.pop().unwrap();
        json!(format!("{} & {}", parts.join(" & "), main))
    } else {
        json!(parts.remove(0))
    }
}

pub fn expected_output(config: &Value) -> PathBuf {
    let root = config.get("projectRoot").and_then(|v| v.as_str()).unwrap_or("");
    let module = safe_module(config.get("module").and_then(|v| v.as_str()).unwrap_or("app"));
    let variant = safe_variant(config.get("buildVariant").and_then(|v| v.as_str()).unwrap_or("debug"));
    let aab = config.get("outputType").and_then(|v| v.as_str()) == Some("aab");
    let (kind, ext) = if aab { ("bundle", "aab") } else { ("apk", "apk") };
    Path::new(root)
        .join(&module)
        .join("build")
        .join("outputs")
        .join(kind)
        .join(&variant)
        .join(format!("{module}-{variant}.{ext}"))
}

pub fn find_build_output(config: &Value) -> Value {
    let expected = expected_output(config);
    if expected.is_file() {
        return json!(expected.to_string_lossy());
    }
    let aab = config.get("outputType").and_then(|v| v.as_str()) == Some("aab");
    let ext = if aab { "aab" } else { "apk" };
    let Some(variant_dir) = expected.parent() else { return Value::Null };
    let parent = variant_dir.parent().map(|p| p.to_path_buf());
    for dir in [Some(variant_dir.to_path_buf()), parent].into_iter().flatten() {
        if !dir.is_dir() {
            continue;
        }
        let mut found: Vec<Value> = Vec::new();
        walk_outputs(&dir, &mut found, 0);
        if let Some(hit) = found.iter().find(|f| f["type"].as_str() == Some(ext)) {
            return hit["path"].clone();
        }
    }
    Value::Null
}

pub fn validate_build_config(config: &Value) -> Value {
    let mut errors: Vec<String> = Vec::new();
    let root = config.get("projectRoot").and_then(|v| v.as_str()).unwrap_or("");
    if root.is_empty() || !Path::new(root).is_dir() {
        return json!({ "valid": false, "errors": ["Project path does not exist"] });
    }
    let mut effective = PathBuf::from(root);
    if !effective.join("gradlew.bat").is_file() {
        let nested = effective.join("android");
        if nested.join("gradlew.bat").is_file() {
            effective = nested;
        } else if crate::toolchain::detect_one("gradle")["installed"] != json!(true) {
            errors.push("Gradle wrapper not found and Gradle not installed".into());
        }
    }
    let module = config.get("module").and_then(|v| v.as_str()).unwrap_or("app");
    if !effective.join(module).is_dir() {
        errors.push(format!("Module \"{module}\" does not exist"));
    }
    if config.get("signingMode").and_then(|v| v.as_str()) == Some("release") {
        if let Some(store) =
            config.get("keystorePath").and_then(|v| v.as_str()).filter(|s| !s.is_empty())
        {
            if !Path::new(store).is_file() {
                errors.push("Keystore file not found".into());
            }
            if config.get("keystoreAlias").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
                errors.push("Keystore alias is required for release signing".into());
            }
            if config.get("keystorePassword").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
                errors.push("Keystore password is required for release signing".into());
            }
        }
    }
    if let Some(out) = config.get("outputDir").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        if !Path::new(out).is_dir() {
            errors.push("Output directory does not exist; select an existing folder".into());
        }
    }
    json!({ "valid": errors.is_empty(), "errors": errors })
}

pub fn fix_gradle_cache(root: &str) -> Value {
    let cleaned: Vec<String> = Vec::new();
    if !Path::new(root).is_dir() {
        return json!({ "success": false, "cleaned": cleaned, "error": "That project is not there." });
    }
    if !crate::core::is_inside_trusted(root) {
        return json!({
            "success": false, "cleaned": cleaned,
            "error": "That folder is not one you have trusted.",
        });
    }
    let mut cleaned = cleaned;
    for relative in [
        [".gradle", "caches"].as_slice(),
        [".gradle", "configuration-cache"].as_slice(),
        ["app", "build", "intermediates", "incremental"].as_slice(),
    ] {
        let mut p = PathBuf::from(root);
        for part in relative {
            p = p.join(part);
        }
        if p.is_dir() && std::fs::remove_dir_all(&p).is_ok() {
            cleaned.push(p.to_string_lossy().to_string());
        }
    }
    json!({ "success": true, "cleaned": cleaned })
}

#[cfg(test)]
mod advanced_tests {
    use super::*;

    #[test]
    fn a_signing_password_that_could_end_the_argument_is_refused() {
        let config = json!({
            "projectRoot": "D:\\p",
            "module": "app",
            "buildVariant": "release",
            "signingMode": "release",
            "keystorePath": "D:\\k.jks",
            "keystoreAlias": "key0",
            "keystorePassword": "hunter2\" & calc.exe & \"",
        });
        assert_eq!(advanced_build_command(&config), Value::Null);

        let newline = json!({
            "projectRoot": "D:\\p", "module": "app", "buildVariant": "release",
            "signingMode": "release", "keystorePath": "D:\\k.jks",
            "keystoreAlias": "key0", "keystorePassword": "a\nwhoami",
        });
        assert_eq!(advanced_build_command(&newline), Value::Null);
    }

    #[test]
    fn a_module_name_cannot_become_another_gradle_task() {
        let config = json!({
            "projectRoot": "D:\\p",
            "module": "app && calc.exe",
            "buildVariant": "debug",
        });
        let line = advanced_build_command(&config);
        let text = line.as_str().unwrap();
        assert!(text.contains(":appcalcexe:assembleDebug"), "{text}");
        assert!(!text.contains("&& calc"), "{text}");
    }

    #[test]
    fn a_bundle_build_asks_for_a_bundle() {
        let config = json!({
            "projectRoot": "D:\\p", "module": "app",
            "buildVariant": "release", "outputType": "aab",
        });
        let text = advanced_build_command(&config).as_str().unwrap().to_string();
        assert!(text.contains(":app:bundleRelease"), "{text}");
        assert!(expected_output(&config).to_string_lossy().ends_with("app-release.aab"));
    }

    #[test]
    fn validation_reports_everything_at_once() {
        let missing = validate_build_config(&json!({ "projectRoot": "D:\\definitely-not-here" }));
        assert_eq!(missing["valid"], json!(false));
        assert_eq!(missing["errors"][0], json!("Project path does not exist"));
    }
}
