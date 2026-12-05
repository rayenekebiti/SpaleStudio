use serde_json::Value;

const PREFIX: &str = "chat-browser:";

pub struct Identity {
    id: String,
    generation: String,
}

impl Identity {
    pub fn new(thread: &str) -> Self {
        let id = format!("{PREFIX}{thread}");
        let generation = crate::core::new_uuid();
        crate::agentbus::begin_generation(&id, &generation);
        Self { id, generation }
    }
    pub fn env(&self) -> Vec<(String, String)> {
        let mut env = crate::agentbus::env_for_tile(&self.id);
        env.extend(crate::browser_bridge::env_for(&self.id));
        env
    }
    pub fn retire(&self) {
        crate::agentbus::unregister_generation(&self.id, &self.generation);
    }
}
impl Drop for Identity {
    fn drop(&mut self) { self.retire(); }
}

pub fn thread_for(id: &str) -> Option<&str> {
    id.strip_prefix(PREFIX).filter(|id| !id.is_empty() && id.len() <= 128
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')))
}

pub fn current(thread: &str, generation: &str) -> bool {
    !generation.is_empty() && crate::agentbus::generation_is_current(&format!("{PREFIX}{thread}"), generation)
}

pub fn allows(method: &str, path: &str, payload: &Value) -> bool {
    method == "POST" && path == "/workspace" && (payload["action"] == "browser"
        || (payload["action"] == "permissions" && matches!(payload["operation"].as_str(), Some("list" | "status"))))
}

pub const GUIDANCE: &str = "[SpaleStudio Chat integration]\n\
To open a web page in this conversation's Browser sidebar, use the local Node helper: \
PowerShell: node $env:SPALE_BUS_HELPER browser 'https://example.com'; \
POSIX: node \"$SPALE_BUS_HELPER\" browser 'https://example.com'. Pass the helper path, browser, and the HTTP(S) URL as separate arguments. \
This is separate from cua_repl: an empty cua browser list does not mean the SpaleStudio Browser is unavailable. \
The helper opens only this chat's Browser, including when this chat is in the background. \
Keep environment credentials private. If approval is pending, report it and use permissions status <request-id>; pending is not approval. \
Do not bypass a refusal or launch an external browser. Acceptance is not evidence the page loaded; this helper only opens a page. \
To read or click one, run agent-browser snapshot -i, then agent-browser click @e2: it drives this Browser. \
For local previews serve only the needed directory over loopback HTTP, then open that URL. \
When you need a password, API key or token, never ask for it in this chat: run the same helper with secret request --label <what> --reason <why>, then follow what it prints. \
When the person asks to change the language of SpaleStudio itself, run the same helper with language to see the list and language <code> to change it.\n\n";

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn browser_identity_is_private_to_one_process_generation() {
        let thread = crate::core::new_uuid();
        let first = Identity::new(&thread);
        let first_stamp = crate::agentbus::stamp(&first.id);
        assert!(!first_stamp.is_empty());
        assert!(current(&thread, &first.generation));
        assert!(!crate::agentbus::agents().to_string().contains(&first.id));
        let replacement = Identity::new(&thread);
        assert!(!current(&thread, &first.generation));
        assert!(crate::agentbus::identify(&first_stamp).is_empty());
        drop(first);
        assert!(current(&thread, &replacement.generation));
        let generation = replacement.generation.clone();
        replacement.retire();
        assert!(!current(&thread, &generation));
    }

    #[test]
    fn chat_capability_cannot_message_agents_change_permissions_or_choose_a_workspace() {
        assert!(allows("POST", "/workspace", &json!({"action":"browser"})));
        assert!(allows("POST", "/workspace", &json!({"action":"permissions","operation":"status"})));
        for action in ["spawn", "close", "layout", "trust", "open", "roles"] {
            assert!(!allows("POST", "/workspace", &json!({"action":action})));
        }
        for operation in ["request", "approve", "decide", "update"] {
            assert!(!allows("POST", "/workspace", &json!({"action":"permissions","operation":operation})));
        }
        for path in ["/agents", "/send", "/broadcast", "/inbox", "/settings"] {
            assert!(!allows("POST", path, &json!({"action":"browser"})));
        }
        assert!(!allows("GET", "/workspace", &json!({"action":"browser"})));
    }
}
