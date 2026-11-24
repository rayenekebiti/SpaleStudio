use serde_json::{json, Value};

pub fn handles(name: &str) -> bool {
    matches!(name, "setup_installed_metadata" | "addons_hooks_metadata")
}

pub fn preflight(name: &str, input: &Value) -> Result<Value, String> {
    if !handles(name) || !input.as_object().is_some_and(|row| row.is_empty()) {
        return Err("Choose a named installed-metadata read with no arguments".into());
    }
    Ok(json!({"operation":name,"scope":"OS-profile installation/configuration metadata beyond this project",
        "pathsReturned":false,"configurationReturned":false,"processesStarted":false,
        "networkChecked":false,"settingsChanged":false}))
}

pub fn execute(name: &str, input: &Value, review: &Value) -> Result<Value, String> {
    if &preflight(name, input)? != review {
        return Err("The installed-metadata operation does not match its receipt".into());
    }
    Ok(match name {
        "setup_installed_metadata" => crate::setup::automation_existing_metadata(),
        "addons_hooks_metadata" => crate::addons_hooks::automation_metadata(),
        _ => unreachable!(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_setup_metadata_review_is_closed_and_has_no_dynamic_authority() {
        for operation in ["setup_installed_metadata", "addons_hooks_metadata"] {
            let review = preflight(operation, &json!({})).unwrap();
            assert_eq!(review["pathsReturned"], false);
            assert_eq!(review["processesStarted"], false);
            assert_eq!(review["settingsChanged"], false);
            for input in [json!({"path":"C:/private"}),json!({"probe":true}),json!({"provider":"arbitrary"}),json!(null)] {
                assert!(preflight(operation, &input).is_err());
            }
            assert!(execute(operation, &json!({}), &json!({})).is_err());
        }
        assert!(preflight("addonsHooksInstall", &json!({})).is_err());
    }
}
