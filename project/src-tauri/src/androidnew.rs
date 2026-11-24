use serde_json::{json, Value};
use std::path::Path;

fn valid_project_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('-')
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ' '))
        && name.trim() == name
}

fn valid_package_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 200 {
        return false;
    }
    let parts: Vec<&str> = name.split('.').collect();
    parts.len() >= 2
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
}

fn write(root: &Path, relative: &[&str], body: &str) -> std::io::Result<()> {
    let mut p = root.to_path_buf();
    for part in relative {
        p = p.join(part);
    }
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(p, body)
}

pub(crate) fn project_files(name:&str,package:&str,min_sdk:i64,kotlin:bool)->Result<Vec<(std::path::PathBuf,String)>,String>{
    if !valid_project_name(name)||!valid_package_name(package)||!(21..=36).contains(&min_sdk){return Err("Invalid Android project template choices.".into())}
    let pkg_path: Vec<String> = package.split('.').map(String::from).collect();
    let ext = if kotlin { "kt" } else { "java" };
    let kotlin_plugin = if kotlin {
        "    id(\"org.jetbrains.kotlin.android\") version \"1.9.22\" apply false\n"
    } else {
        ""
    };
    let app_kotlin_plugin = if kotlin { "    id(\"org.jetbrains.kotlin.android\")\n" } else { "" };
    let kotlin_options = if kotlin {
        "    kotlinOptions { jvmTarget = \"17\" }\n"
    } else {
        ""
    };

    let files: Vec<(Vec<&str>, String)> = vec![
        (
            vec!["settings.gradle.kts"],
            format!(
                "pluginManagement {{\n    repositories {{\n        google()\n        mavenCentral()\n        gradlePluginPortal()\n    }}\n}}\n\
                 dependencyResolutionManagement {{\n    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)\n    repositories {{\n        google()\n        mavenCentral()\n    }}\n}}\n\
                 rootProject.name = \"{name}\"\ninclude(\":app\")\n"
            ),
        ),
        (
            vec!["build.gradle.kts"],
            format!("plugins {{\n    id(\"com.android.application\") version \"8.2.2\" apply false\n{kotlin_plugin}}}\n"),
        ),
        (
            vec!["gradle.properties"],
            "org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8\n\
             android.useAndroidX=true\n\
             android.nonTransitiveRClass=true\n\
             kotlin.code.style=official\n"
                .into(),
        ),
        (
            vec![".gitignore"],
            "*.iml\n.gradle\n/local.properties\n/.idea\n.DS_Store\n/build\n/captures\n.externalNativeBuild\n.cxx\nlocal.properties\n".into(),
        ),
        (
            vec!["app", "build.gradle.kts"],
            format!(
                "plugins {{\n    id(\"com.android.application\")\n{app_kotlin_plugin}}}\n\n\
                 android {{\n    namespace = \"{package}\"\n    compileSdk = 34\n\n\
                 \x20   defaultConfig {{\n        applicationId = \"{package}\"\n        minSdk = {min_sdk}\n        targetSdk = 34\n        versionCode = 1\n        versionName = \"1.0\"\n    }}\n\n\
                 \x20   buildTypes {{\n        release {{\n            isMinifyEnabled = false\n        }}\n    }}\n\
                 \x20   compileOptions {{\n        sourceCompatibility = JavaVersion.VERSION_17\n        targetCompatibility = JavaVersion.VERSION_17\n    }}\n{kotlin_options}}}\n\n\
                 dependencies {{\n    implementation(\"androidx.core:core-ktx:1.12.0\")\n    implementation(\"androidx.appcompat:appcompat:1.6.1\")\n    implementation(\"com.google.android.material:material:1.11.0\")\n}}\n"
            ),
        ),
        (
            vec!["app", "proguard-rules.pro"],
            "# Keep the defaults; add rules here when minification is turned on.\n".into(),
        ),
        (
            vec!["app", "src", "main", "AndroidManifest.xml"],
            format!(
                "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
                 <manifest xmlns:android=\"http://schemas.android.com/apk/res/android\">\n\n\
                 \x20   <application\n        android:allowBackup=\"true\"\n        android:label=\"{name}\"\n        android:supportsRtl=\"true\"\n        android:theme=\"@style/Theme.AppCompat.DayNight.NoActionBar\">\n\
                 \x20       <activity\n            android:name=\".MainActivity\"\n            android:exported=\"true\">\n\
                 \x20           <intent-filter>\n                <action android:name=\"android.intent.action.MAIN\" />\n                <category android:name=\"android.intent.category.LAUNCHER\" />\n            </intent-filter>\n\
                 \x20       </activity>\n    </application>\n\n</manifest>\n"
            ),
        ),
        (
            vec!["app", "src", "main", "res", "layout", "activity_main.xml"],
            format!(
                "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
                 <LinearLayout xmlns:android=\"http://schemas.android.com/apk/res/android\"\n\
                 \x20   android:layout_width=\"match_parent\"\n    android:layout_height=\"match_parent\"\n\
                 \x20   android:gravity=\"center\"\n    android:orientation=\"vertical\">\n\n\
                 \x20   <TextView\n        android:layout_width=\"wrap_content\"\n        android:layout_height=\"wrap_content\"\n        android:text=\"{name}\"\n        android:textSize=\"24sp\" />\n\n</LinearLayout>\n"
            ),
        ),
        (
            vec!["app", "src", "main", "res", "values", "strings.xml"],
            format!("<resources>\n    <string name=\"app_name\">{name}</string>\n</resources>\n"),
        ),
    ];

    let mut source: Vec<String> = vec!["app".into(), "src".into(), "main".into(), "java".into()];
    source.extend(pkg_path.clone());
    source.push(format!("MainActivity.{ext}"));
    let activity = if kotlin {
        format!(
            "package {package}\n\nimport android.os.Bundle\nimport androidx.appcompat.app.AppCompatActivity\n\n\
             class MainActivity : AppCompatActivity() {{\n    override fun onCreate(savedInstanceState: Bundle?) {{\n        super.onCreate(savedInstanceState)\n        setContentView(R.layout.activity_main)\n    }}\n}}\n"
        )
    } else {
        format!(
            "package {package};\n\nimport android.os.Bundle;\nimport androidx.appcompat.app.AppCompatActivity;\n\n\
             public class MainActivity extends AppCompatActivity {{\n    @Override\n    protected void onCreate(Bundle savedInstanceState) {{\n        super.onCreate(savedInstanceState);\n        setContentView(R.layout.activity_main);\n    }}\n}}\n"
        )
    };
    let mut owned: Vec<(std::path::PathBuf,String)> = files.into_iter().map(|(parts,body)|(parts.iter().collect(),body)).collect();
    owned.push((source.iter().collect(),activity));
    Ok(owned)
}

pub fn create_project(options: &Value) -> Value {
    let name = options.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    let package = options.get("packageName").and_then(|v| v.as_str()).unwrap_or("").trim();
    let location = options.get("saveLocation").and_then(|v| v.as_str()).unwrap_or("");
    let min_sdk = options.get("minSdk").and_then(|v| v.as_i64()).unwrap_or(24).clamp(21, 36);
    let kotlin = options.get("language").and_then(|v| v.as_str()).unwrap_or("kotlin") != "java";

    if !valid_project_name(name) {
        return json!({ "success": false, "projectPath": "", "error": "That is not a usable project name." });
    }
    if !valid_package_name(package) {
        return json!({ "success": false, "projectPath": "", "error": "A package name looks like com.example.app." });
    }
    if location.is_empty() || !Path::new(location).is_dir() {
        return json!({ "success": false, "projectPath": "", "error": "Choose a folder that exists." });
    }
    if !crate::core::is_inside_trusted(location) && !crate::trust::is_dialog_approved(location) {
        return json!({
            "success": false, "projectPath": "",
            "error": "That folder is not one you have trusted.",
        });
    }
    let root = Path::new(location).join(name);
    if root.exists() {
        return json!({ "success": false, "projectPath": "", "error": "There is already something with that name there." });
    }

    let files=match project_files(name,package,min_sdk,kotlin){Ok(files)=>files,Err(error)=>return json!({"success":false,"projectPath":"","error":error})};
    for (relative,body) in &files {
        let parts:Vec<_>=relative.iter().filter_map(|part|part.to_str()).collect();
        if let Err(e)=write(&root,&parts,body){let _=std::fs::remove_dir_all(&root);return json!({"success":false,"projectPath":"","error":e.to_string()})}
    }

    generate_wrapper(&root);

    json!({ "success": true, "projectPath": root.to_string_lossy() })
}

fn generate_wrapper(root: &Path) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let gradle = crate::androidproj::gradle_command(&root.to_string_lossy());
    let Some(exe) = gradle.strip_prefix('"').and_then(|g| g.strip_suffix('"')) else { return };
    let exe = exe.to_string();
    let dir = root.to_path_buf();
    std::thread::spawn(move || {
        let _ = std::process::Command::new(&exe)
            .args(["wrapper", "--gradle-version", "8.5"])
            .current_dir(&dir)
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    });
}

pub fn check_tool_updates() -> Value {
    let mut out = serde_json::Map::new();
    let Some(sdkmanager) = crate::androidsdk::sdkmanager_path_public() else {
        return Value::Object(out);
    };
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let listed = std::process::Command::new(&sdkmanager)
        .arg("--list")
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(listed) = listed else { return Value::Object(out) };
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&listed.stdout),
        String::from_utf8_lossy(&listed.stderr)
    );
    for (id, package) in [
        ("adb", "platform-tools"),
        ("emulator", "emulator"),
        ("android-sdk", "cmdline-tools;latest"),
    ] {
        if let Some(version) = version_for(&text, package) {
            out.insert(id.to_string(), json!(version));
        }
    }
    Value::Object(out)
}

fn version_for(text: &str, package: &str) -> Option<String> {
    for line in text.lines() {
        let mut cells = line.split('|');
        let name = cells.next()?.trim();
        if name != package {
            continue;
        }
        let version = cells.next()?.trim();
        if !version.is_empty() && version.chars().all(|c| c.is_ascii_digit() || c == '.') {
            return Some(version.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_name_becomes_a_folder_so_it_is_checked_like_one() {
        assert!(valid_project_name("My App"));
        assert!(valid_project_name("app_2"));
        assert!(!valid_project_name("../escape"));
        assert!(!valid_project_name(".hidden"));
        assert!(!valid_project_name("-flag"));
        assert!(!valid_project_name("a/b"));
        assert!(!valid_project_name(""));
    }

    #[test]
    fn a_package_name_becomes_a_folder_path_and_an_identifier() {
        assert!(valid_package_name("com.example.app"));
        assert!(valid_package_name("com.example"));
        assert!(!valid_package_name("example"), "one segment is not a package");
        assert!(!valid_package_name("com..app"));
        assert!(!valid_package_name("com.9lives.app"), "a segment cannot start with a digit");
        assert!(!valid_package_name("com.example.app/../x"));
    }

    #[test]
    fn a_version_is_read_out_of_the_sdkmanager_table() {
        let listing = "\
Installed packages:
  Path                 | Version | Description
  -------              | ------- | -------
  platform-tools       | 35.0.2  | Android SDK Platform-Tools
  emulator             | 34.2.16 | Android Emulator
";
        assert_eq!(version_for(listing, "platform-tools").as_deref(), Some("35.0.2"));
        assert_eq!(version_for(listing, "emulator").as_deref(), Some("34.2.16"));
        assert_eq!(version_for(listing, "cmdline-tools;latest"), None);
    }
}
