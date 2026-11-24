use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

pub fn handles(name: &str) -> bool {
    matches!(name, "runner_saved_targets" | "runner_saved_target_add" | "runner_saved_target_remove"
        | "runner_restart_plan" | "runner_restart" | "resource_queue_read" | "resource_queue_start")
}
pub(crate) fn revision(value: &Value) -> String {
    Sha256::digest(value.to_string().as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}
fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    value[key].as_str().filter(|s| !s.is_empty()).ok_or_else(|| format!("Missing {key}."))
}
fn require_revision(input: &Value, actual: &str) -> Result<(), String> {
    if input["expectedRevision"].as_str() == Some(actual) { Ok(()) }
    else { Err("Reviewed target changed; read it again before requesting approval.".into()) }
}
fn saved() -> Result<(Option<i64>,Value), String> {
    let (uid,rows) = crate::project::saved_run_targets();
    if !rows.as_array().is_some_and(|a| a.len() <= 1000) || rows.to_string().len() > 1024 * 1024 {
        return Err("Saved run targets exceed the bounded review limit.".into());
    }
    Ok((uid,rows))
}
fn saved_revision(uid:Option<i64>,rows:&Value)->String {revision(&json!({"account":uid,"targets":rows}))}
fn scoped(row: &Value, root: &str) -> bool {
    row["type"] == "run" && row["id"].as_str().is_some_and(|s| !s.is_empty() && s.len() <= 128)
        && row["filePath"].as_str().is_some_and(|p| crate::automation::check_path(p, root).is_ok())
        && row["cwd"].as_str().is_some_and(|p| crate::automation::check_path(p, root).is_ok())
}
fn public_target(row: &Value) -> Value {
    json!({"id":row["id"],"name":row["name"].as_str().unwrap_or("").chars().take(256).collect::<String>(),
        "filePath":row["filePath"],"cwd":row["cwd"],"language":row["language"].as_str().map(|s|s.chars().take(128).collect::<String>()),
        "hasCustomExecution":row.get("env").is_some()||row.get("preBuildCommand").is_some(),
        "target":{"kind":"file","filePath":row["filePath"],"action":"run"}})
}
pub fn restart_plan(input: &Value, root: &str) -> Result<Value, String> {
    let path = text(input, "path")?;
    crate::automation::check_path(path, root)?;
    if let Some(file) = input["target"]["filePath"].as_str() { crate::automation::check_path(file, root)?; }
    for marker in crate::automation_runner::MARKERS {
        crate::automation::check_path(&Path::new(path).join(marker).to_string_lossy(), root)?;
    }
    crate::automation::check_path(&Path::new(path).join(".spale_build").to_string_lossy(), root)?;
    if input["target"]["kind"] == "android" {
        let module = Path::new(path).join(text(&input["target"], "module")?);
        crate::automation::check_path(&module.to_string_lossy(), root)?;
        for marker in ["build.gradle", "build.gradle.kts"] {
            crate::automation::check_path(&module.join(marker).to_string_lossy(), root)?;
        }
        let build = module.join("build");
        crate::automation::check_path(&build.to_string_lossy(), root)?;
        if build.exists() { crate::automation::check_tree(&build.to_string_lossy(), root)?; }
    }
    let plan = crate::automation_runner::plan(input)?;
    for path in plan["outputDirectories"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        crate::automation::check_path(path, root)?;
    }
    Ok(plan)
}
fn file_plan(input: &Value, root: &str) -> Result<Value, String> {
    let file = text(input, "filePath")?;
    crate::automation::check_path(file, root)?;
    let parent = Path::new(file).parent().and_then(Path::to_str).ok_or("File has no parent directory.")?;
    restart_plan(&json!({"path":parent,"target":{"kind":"file","filePath":file,"action":"run"}}), root)
}
pub fn preflight(name: &str, input: &Value, root: &str) -> Result<Value, String> {
    match name {
        "runner_saved_targets" => {
            let (uid,rows) = saved()?;
            Ok(json!({"revision":saved_revision(uid,&rows),"targets":rows.as_array().unwrap().iter().filter(|row| scoped(row,root)).map(public_target).collect::<Vec<_>>(),
                "scope":"Saved file targets inside the approved project; unrelated and custom command targets are preserved and omitted."}))
        }
        "runner_saved_target_add" | "runner_saved_target_remove" => {
            let (uid,rows) = saved()?; require_revision(input, &saved_revision(uid,&rows))?;
            if name == "runner_saved_target_add" {
                let plan = file_plan(input, root)?;
                if rows.as_array().unwrap().iter().any(|r| r["filePath"].as_str().is_some_and(|p| p.replace('\\',"/").eq_ignore_ascii_case(&text(input,"filePath").unwrap().replace('\\',"/")))) {
                    return Err("This file already has a saved target.".into());
                }
                if rows.as_array().unwrap().len() >= 1000 { return Err("Saved target limit reached.".into()); }
                Ok(json!({"revision":saved_revision(uid,&rows),"plan":plan,"effect":"Save one file target without launching it."}))
            } else {
                let matches = rows.as_array().unwrap().iter().filter(|r| r["id"] == input["id"]).collect::<Vec<_>>();
                if matches.len()!=1 || !scoped(matches[0],root) { return Err("No unique saved file target in this project.".into()); }
                Ok(json!({"revision":saved_revision(uid,&rows),"target":public_target(matches[0]),"effect":"Remove only this saved target; running tasks remain open."}))
            }
        }
        "runner_restart_plan" | "runner_restart" => {
            let plan = restart_plan(input, root)?;
            if name == "runner_restart" { require_revision(input, text(&plan,"revision")?)?; }
            Ok(plan)
        }
        "resource_queue_read" | "resource_queue_start" => {
            let review = crate::resource::automation_queue_review(text(input,"id")?, root)?;
            if name == "resource_queue_start" { require_revision(input, text(&review,"revision")?)?; }
            Ok(review)
        }
        _ => Err("Unsupported runner control.".into()),
    }
}
pub fn execute(name: &str, input: &Value, root: &str, reviewed: &Value) -> Result<Value, String> {
    let current = preflight(name,input,root)?;
    if &current != reviewed { return Err("Runner review changed before execution.".into()); }
    match name {
        "runner_saved_targets" | "runner_restart_plan" | "resource_queue_read" => Ok(current),
        "resource_queue_start" => crate::resource::automation_queue_start(text(input,"id")?,text(input,"expectedRevision")?,root),
        "runner_saved_target_add" | "runner_saved_target_remove" => {
            let (uid,rows) = saved()?; require_revision(input,&saved_revision(uid,&rows))?;
            let mut next = rows.as_array().unwrap().clone();
            let result = if name == "runner_saved_target_add" {
                let plan=&current["plan"]; let file=text(input,"filePath")?;
                let target=json!({"id":format!("target_{}",crate::core::new_uuid()),"name":Path::new(file).file_name().unwrap().to_string_lossy(),
                    "type":"run","command":plan["command"],"cwd":plan["cwd"],"filePath":file});
                next.push(target.clone()); json!({"saved":true,"launched":false,"target":target})
            } else {
                next.retain(|r|r["id"]!=input["id"]); json!({"removed":input["id"],"stoppedTasks":false})
            };
            crate::project::compare_save_run_targets(uid,&rows,&json!(next))?;
            Ok(result)
        }
        "runner_restart" => Err("Restart requires the exact task's renderer guard and the native Runner launch port.".into()),
        _ => Err("Unsupported runner control.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_saved_target_revision_binds_account_and_projects_only_named_fields() {
        let rows=json!([{"id":"target","name":"File","filePath":"D:/fixture/app.py","cwd":"D:/fixture","type":"run",
            "command":"private command","env":{"KEY":"private value"},"language":{"unexpected":"private metadata"}}]);
        assert_ne!(saved_revision(Some(1),&rows),saved_revision(Some(2),&rows));
        let out=public_target(&rows[0]);
        assert_eq!(out["hasCustomExecution"],true);assert!(out["language"].is_null());
        assert!(!out.to_string().contains("private"));
    }
}
