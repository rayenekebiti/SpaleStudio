use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

pub const MARKERS: &[&str] = &["package.json", "package-lock.json", "Cargo.toml", "Cargo.lock", "gradlew.bat", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "Makefile", "CMakeLists.txt", "go.mod", "pom.xml"];
fn script_name(value: &str) -> bool {
    !value.is_empty() && value.len() <= 96 && !value.starts_with('-') && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"_:-.".contains(&b))
}
pub fn targets(path: &str) -> Result<Value, String> {
    let root = Path::new(path);
    if !root.is_dir() { return Err("Choose an existing project directory".into()); }
    let mut rows = Vec::new();
    let package = root.join("package.json");
    if package.is_file() {
        if std::fs::metadata(&package).map_err(|e|e.to_string())?.len() > 1024*1024 { return Err("package.json exceeds the 1 MiB review limit".into()); }
        let data: Value = serde_json::from_slice(&std::fs::read(package).map_err(|e|e.to_string())?).map_err(|_|"Invalid package.json")?;
        for name in data["scripts"].as_object().into_iter().flat_map(|v|v.keys()).filter(|name|script_name(name)) {
            if !data["scripts"][name].is_string() { continue; }
            rows.push(json!({"id":format!("npm:{name}"),"name":format!("npm run {name}"),"command":format!("npm run \"{name}\""),"projectScripts":{"pre":data["scripts"][format!("pre{name}")],"main":data["scripts"][name],"post":data["scripts"][format!("post{name}")]}}));
        }
    }
    for (marker, id, name, command) in [
        ("Cargo.toml","cargo:run","Cargo run","cargo run"),
        ("Cargo.toml","cargo:build","Cargo build","cargo build"),
        ("Cargo.toml","cargo:test","Cargo test","cargo test"),
        ("gradlew.bat","gradle:build","Gradle build",".\\gradlew.bat build"),
        ("Makefile","make:default","Make","make"),
        ("CMakeLists.txt","cmake:build","CMake build","cmake --build build"),
        ("go.mod","go:build","Go build","go build ./..."),
        ("go.mod","go:test","Go test","go test ./..."),
        ("pom.xml","maven:package","Maven package","mvn package"),
    ] { if root.join(marker).is_file() { rows.push(json!({"id":id,"name":name,"command":command})); } }
    if rows.len()>200 { return Err("Project has more than 200 run targets".into()); }
    Ok(Value::Array(rows))
}

pub fn plan(input: &Value) -> Result<Value, String> {
    let path=input["path"].as_str().ok_or("Missing project path")?;
    if path.contains(['%', '!', '"', '\r', '\n']) { return Err("This folder requires manual Run because cmd would expand it".into()); }
    if !Path::new(path).is_dir() { return Err("Project directory no longer exists".into()); }
    let target=&input["target"];
    let mut files=MARKERS.iter().map(|m|Path::new(path).join(m)).collect::<Vec<_>>();
    let (name, command, output_dirs, owner) = match target["kind"].as_str() {
        Some("file") => {
            let file=target["filePath"].as_str().ok_or("Missing file path")?;
            if !Path::new(file).is_file() { return Err("Run file no longer exists".into()); }
            if file.contains(['%', '!', '"', '\r', '\n']) || path.contains(['%', '!', '"', '\r', '\n']) { return Err("This path requires manual Run because cmd would expand it".into()); }
            if file.to_lowercase().ends_with(".java") && !Path::new(file).file_stem().and_then(|n|n.to_str()).is_some_and(|n|n.bytes().all(|b|b.is_ascii_alphanumeric()||b"_$".contains(&b))) { return Err("Unsupported Java class name".into()); }
            let resolved=crate::runner::preview(file,path,target["action"].as_str().ok_or("Missing action")?)?;
            files.push(Path::new(file).to_path_buf());
            let name=format!("{}: {}",target["action"].as_str().unwrap(),Path::new(file).file_name().unwrap().to_string_lossy());
            (name,resolved["command"].as_str().ok_or("This file has no supported action")?.to_owned(),resolved["outputDirectories"].clone(),json!(file))
        }
        Some("project") => {
            let rows=targets(path)?;
            let row=rows.as_array().unwrap().iter().find(|r|r["id"]==target["id"]).ok_or("Run target changed; request runner_targets again")?;
            (row["name"].as_str().unwrap().to_owned(),row["command"].as_str().unwrap().to_owned(),json!([]),Value::Null)
        }
        Some("android") => {
            let module=target["module"].as_str().ok_or("Choose an Android module")?;
            let variant=target["buildVariant"].as_str().ok_or("Choose an Android build variant")?;
            if module.is_empty()||!module.bytes().all(|b|b.is_ascii_alphanumeric()||b"_-".contains(&b))||variant.is_empty()||!variant.bytes().all(|b|b.is_ascii_alphanumeric()) { return Err("This module or variant needs the Android panel; its name cannot be represented exactly by the existing builder".into()); }
            let modules=crate::androidproj::detect_modules(path);
            if !modules.as_array().is_some_and(|rows|rows.iter().any(|r|r["name"]==module&&r["exists"]==true)) { return Err("Android module changed; request android_modules again".into()); }
            let variants=crate::androidproj::detect_variants(path,module);
            if !variants.as_array().is_some_and(|rows|rows.iter().any(|r|r["name"]==variant)) { return Err("Android variant changed; request android_variants again".into()); }
            let mut config=target.clone();config["projectRoot"]=json!(path);config["signingMode"]=json!("debug");
            for name in ["build.gradle","build.gradle.kts"] {files.push(Path::new(path).join(module).join(name));}
            let command=crate::androidproj::advanced_build_command(&config).as_str().ok_or("Android build configuration was refused")?.to_owned();
            (format!("Android {module} {variant} {}",target["outputType"].as_str().unwrap_or("apk")),command,json!([]),Value::Null)
        }
        _=>return Err("Unknown run target kind".into()),
    };
    let mut hash=Sha256::new();
    let mut review=json!({"name":name,"command":command,"cwd":path,"ownerPath":owner,"outputDirectories":output_dirs,"target":target});
    if target["kind"]=="android" {
        let mut config=target.clone();config["projectRoot"]=json!(path);
        review["expectedOutput"]=json!(crate::androidproj::expected_output(&config));
        review["cleanupRoot"]=json!(Path::new(path).join(target["module"].as_str().unwrap()).join("build"));
        review["signing"]=json!("Existing project Gradle configuration only. No keystore or password is accepted by Agent Access.");
    }
    if target["kind"]=="project" {
        let rows=targets(path)?;
        if let Some(row)=rows.as_array().unwrap().iter().find(|r|r["id"]==target["id"]) { if row["projectScripts"].is_object() { review["projectScripts"]=row["projectScripts"].clone(); } }
    }
    hash.update(review.to_string().as_bytes());
    let mut bytes=0;
    for file in files {
        hash.update(file.to_string_lossy().as_bytes());
        if !file.exists() { hash.update(b"missing"); continue; }
        let meta=std::fs::symlink_metadata(&file).map_err(|_|"Run input is unavailable")?;
        if meta.file_type().is_symlink() || !meta.is_file() { return Err("Linked run configuration requires manual review".into()); }
        #[cfg(windows)] { use std::os::windows::fs::MetadataExt; if meta.file_attributes()&0x400!=0 { return Err("Linked run configuration requires manual review".into()); } }
        bytes+=meta.len(); if bytes>16*1024*1024 { return Err("Run inputs exceed the 16 MiB review limit".into()); }
        let contents=std::fs::read(file).map_err(|_|"Run input is unavailable")?;
        hash.update((contents.len() as u64).to_le_bytes());hash.update(contents);
    }
    review["revision"]=json!(hash.finalize().iter().map(|b|format!("{b:02x}")).collect::<String>());
    Ok(review)
}

pub fn prepare(plan: &Value) -> Result<Value,String> {
    for directory in plan["outputDirectories"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        std::fs::create_dir_all(directory).map_err(|e|format!("Build folder could not be created: {e}"))?;
    }
    let directory=std::env::temp_dir().join(".spalecontest").join("automation-runs");
    std::fs::create_dir_all(&directory).map_err(|_|"Cannot create reviewed run script directory")?;
    let script=directory.join(format!("automation-{}.cmd",crate::core::new_uuid()));
    use std::io::Write;
    let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(&script).map_err(|_|"Cannot create reviewed run script")?;
    file.write_all(format!("@echo off\r\n{}\r\n",plan["command"].as_str().ok_or("Missing reviewed command")?).as_bytes()).map_err(|_|"Cannot write reviewed run script")?;
    file.sync_all().map_err(|_|"Cannot persist reviewed run script")?;
    Ok(json!({"file":"cmd.exe","args":["/d","/c",script.to_string_lossy()]}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture()->std::path::PathBuf { let p=std::env::temp_dir().join(format!("spale-automation-runner-{}",crate::core::new_uuid()));std::fs::create_dir(&p).unwrap();p }
    #[test]
    fn automation_runner_preview_is_read_only_and_binds_changed_inputs() {
        let root=fixture();let file=root.join("app.c");std::fs::write(&file,"int main(){return 0;}").unwrap();
        let input=json!({"path":root,"target":{"kind":"file","filePath":file,"action":"run"}});
        let first=plan(&input).unwrap();assert!(!root.join(".spale_build").exists());
        std::fs::write(&file,"int main(){return 1;}").unwrap();assert_ne!(first["revision"],plan(&input).unwrap()["revision"]);
        assert!(!root.join(".spale_build").exists());
        let one=prepare(&first).unwrap();let two=prepare(&first).unwrap();assert_ne!(one["args"][2],two["args"][2]);
        assert!(std::fs::read_to_string(one["args"][2].as_str().unwrap()).unwrap().contains(first["command"].as_str().unwrap()));
        assert!(!Path::new(one["args"][2].as_str().unwrap()).starts_with(&root));
        std::fs::remove_file(one["args"][2].as_str().unwrap()).unwrap();std::fs::remove_file(two["args"][2].as_str().unwrap()).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_runner_project_targets_are_discovered_and_reviewed_not_raw_commands() {
        let root=fixture();let package=root.join("package.json");
        std::fs::write(&package,r#"{"scripts":{"dev":"node app.js","predev":"node prepare.js","bad & cmd":"no","--unsafe":"no"}}"#).unwrap();
        let list=targets(root.to_str().unwrap()).unwrap();assert_eq!(list.as_array().unwrap().len(),2);
        let input=json!({"path":root,"target":{"kind":"project","id":"npm:dev"}});
        let first=plan(&input).unwrap();assert_eq!(first["command"],"npm run \"dev\"");assert_eq!(first["projectScripts"]["pre"],"node prepare.js");
        assert!(plan(&json!({"path":root,"target":{"kind":"project","id":"cmd /c arbitrary"}})).is_err());
        std::fs::write(&package,r#"{"scripts":{"dev":"node changed.js"}}"#).unwrap();assert_ne!(first["revision"],plan(&input).unwrap()["revision"]);
        assert!(!root.join(".spale_build").exists());std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn automation_runner_android_plan_binds_module_variant_and_cleanup_without_execution() {
        let root=fixture();std::fs::create_dir(root.join("app")).unwrap();
        std::fs::write(root.join("settings.gradle.kts"),"include(\":app\")").unwrap();
        let gradle=root.join("app/build.gradle.kts");std::fs::write(&gradle,"plugins { id(\"com.android.application\") }").unwrap();
        let input=json!({"path":root,"target":{"kind":"android","module":"app","buildVariant":"debug","outputType":"apk","cleanBefore":false}});
        let first=plan(&input).unwrap();assert!(first["command"].as_str().unwrap().contains(":app:assembleDebug"));
        assert!(!root.join("app/build").exists());assert!(!root.join(".spale_build").exists());
        std::fs::write(&gradle,"plugins { id(\"com.android.application\") } // changed").unwrap();assert_ne!(first["revision"],plan(&input).unwrap()["revision"]);
        let mut bad=input.clone();bad["target"]["module"]=json!("app&calc");assert!(plan(&bad).is_err());
        bad=input.clone();bad["target"]["buildVariant"]=json!("unknown");assert!(plan(&bad).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
