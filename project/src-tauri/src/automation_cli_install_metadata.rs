use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug)]
pub(super) struct Provider {
    pub id: &'static str,
    pub package: &'static str,
    pub bin: &'static str,
}
pub(super) const PROVIDERS: &[Provider] = &[
    Provider {
        id: "claude",
        package: "@anthropic-ai/claude-code",
        bin: "claude",
    },
    Provider {
        id: "codex",
        package: "@openai/codex",
        bin: "codex",
    },
    Provider {
        id: "opencode",
        package: "opencode-ai",
        bin: "opencode",
    },
    Provider {
        id: "grok-build",
        package: "@vibe-kit/grok-cli",
        bin: "grok",
    },
    Provider {
        id: "gemini",
        package: "@google/gemini-cli",
        bin: "gemini",
    },
    Provider {
        id: "cline",
        package: "cline",
        bin: "cline",
    },
    Provider {
        id: "qwen-coder",
        package: "@qwen-code/qwen-code",
        bin: "qwen",
    },
    Provider {
        id: "copilot",
        package: "@github/copilot",
        bin: "copilot",
    },
];
pub(super) fn provider(id: &str) -> Result<Provider, String> {
    PROVIDERS
        .iter()
        .find(|p| p.id == id)
        .copied()
        .ok_or("Choose a supported npm-based agent; non-npm installers are not exposed".into())
}
pub(super) fn version(value: &str) -> bool {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
    {
        return false;
    }
    let (release, build) = value
        .split_once('+')
        .map_or((value, None), |(a, b)| (a, Some(b)));
    if build.is_some_and(|b| {
        b.is_empty()
            || b.split('.')
                .any(|p| p.is_empty() || !p.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'))
    }) {
        return false;
    }
    let (numeric, pre) = release
        .split_once('-')
        .map_or((release, None), |(a, b)| (a, Some(b)));
    let parts: Vec<_> = numeric.split('.').collect();
    if parts.len() != 3
        || parts.iter().any(|p| {
            p.is_empty()
                || p.len() > 10
                || p.starts_with('0') && p.len() > 1
                || !p.bytes().all(|b| b.is_ascii_digit())
        })
    {
        return false;
    }
    !pre.is_some_and(|s| {
        s.is_empty()
            || s.split('.').any(|p| {
                p.is_empty()
                    || !p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    || (p.len() > 1 && p.starts_with('0') && p.bytes().all(|b| b.is_ascii_digit()))
            })
    })
}
#[derive(Clone)]
pub(super) struct Release {
    pub provider: Provider,
    pub version: String,
    pub integrity: String,
    pub digest: Vec<u8>,
    pub tarball: String,
    pub review: Value,
}
pub(super) fn parse(provider: Provider, body: &[u8]) -> Result<Release, String> {
    if body.len() > 4 * 1024 * 1024 {
        return Err("npm release metadata exceeds 4 MiB".into());
    }
    let doc: Value =
        serde_json::from_slice(body).map_err(|_| "npm returned invalid release metadata")?;
    let v = doc["version"]
        .as_str()
        .filter(|s| version(s))
        .ok_or("npm release is not an exact supported version")?;
    if doc["name"] != provider.package {
        return Err("npm release does not belong to the selected package".into());
    }
    let integrity = doc["dist"]["integrity"]
        .as_str()
        .filter(|s| s.len() == 95 && s.starts_with("sha512-"))
        .ok_or("npm release must provide one exact SHA-512 integrity value")?;
    let digest = STANDARD
        .decode(&integrity[7..])
        .map_err(|_| "npm release integrity is invalid")?;
    if digest.len() != 64 || STANDARD.encode(&digest) != integrity[7..] {
        return Err("npm release integrity is not canonical SHA-512".into());
    }
    let tarball = doc["dist"]["tarball"]
        .as_str()
        .ok_or("npm release has no tarball")?;
    let expected = format!(
        "https://registry.npmjs.org/{}/-/{}-{}.tgz",
        provider.package,
        provider.package.rsplit('/').next().unwrap(),
        v
    );
    if tarball != expected {
        return Err("npm release tarball must be the selected exact version on the fixed HTTPS registry without redirects or credentials".into());
    }
    let scripts: Vec<_> = doc["scripts"]
        .as_object()
        .into_iter()
        .flat_map(|v| v.keys())
        .filter(|k| {
            matches!(
                k.as_str(),
                "preinstall" | "install" | "postinstall" | "prepare"
            )
        })
        .cloned()
        .collect();
    let mut dependencies = Vec::new();
    for kind in ["dependencies", "optionalDependencies"] {
        if let Some(rows) = doc[kind].as_object() {
            if rows.len() > 1024 {
                return Err("npm release dependency list exceeds its review bound".into());
            }
            for (name, range) in rows {
                let range = range
                    .as_str()
                    .filter(|s| s.len() <= 256 && !s.chars().any(char::is_control))
                    .ok_or("npm release has invalid dependency metadata")?;
                if name.len() > 214 || name.chars().any(char::is_control) {
                    return Err("npm dependency name exceeds its review bound".into());
                }
                dependencies.push(
                    json!({"name":name,"range":range,"optional":kind=="optionalDependencies"}),
                );
            }
        } else if !doc[kind].is_null() {
            return Err("npm release dependency metadata has the wrong shape".into());
        }
    }
    let license = doc["license"]
        .as_str()
        .filter(|s| s.len() <= 256 && !s.chars().any(char::is_control));
    let review = json!({"provider":provider.id,"package":provider.package,"version":v,"integrity":integrity,"tarball":tarball,"lifecycleStages":scripts,"directDependencies":dependencies,"license":license,
        "transitivePackagesPinned":false,"lifecycleExecution":"npm and dependency lifecycle code can execute with the current OS user's permissions and network access; scripts may change files beyond the staging prefix. This is not a sandbox. Only the selected top-level package archive is pinned by this review."});
    Ok(Release {
        provider,
        version: v.into(),
        integrity: integrity.into(),
        digest,
        tarball: tarball.into(),
        review,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn metadata() -> Value {
        json!({"name":"@openai/codex","version":"1.2.3","dist":{"integrity":format!("sha512-{}",STANDARD.encode([7u8;64])),"tarball":"https://registry.npmjs.org/@openai/codex/-/codex-1.2.3.tgz"},"scripts":{"postinstall":"private-command","test":"unrelated"},"dependencies":{"dep":"^1.0.0"},"_npmUser":{"email":"private@example.invalid"}})
    }
    #[test]
    fn automation_cli_install_finite_package_parity() {
        let source = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../src/shared/agent-clis.ts"
        ));
        for p in PROVIDERS {
            assert!(source.contains(&format!("id: '{}'", p.id)));
            assert!(source.contains(&format!("installCmd: 'npm i -g {}", p.package)));
        }
        for id in [
            "kimi",
            "aider",
            "antigravity",
            "cursor",
            "droid",
            "@evil/package",
        ] {
            assert!(provider(id).is_err());
        }
    }
    #[test]
    fn automation_cli_install_exact_version_integrity_and_fixed_registry() {
        let p = provider("codex").unwrap();
        let parsed = parse(p, &serde_json::to_vec(&metadata()).unwrap()).unwrap();
        assert_eq!(parsed.digest, vec![7u8; 64]);
        assert!(!parsed.review.to_string().contains("private"));
        assert_eq!(parsed.review["lifecycleStages"], json!(["postinstall"]));
        for (key, bad) in [("name", "other"), ("version", "latest")] {
            let mut v = metadata();
            v[key] = json!(bad);
            assert!(parse(p, &serde_json::to_vec(&v).unwrap()).is_err());
        }
        for tarball in [
            "http://registry.npmjs.org/@openai/codex/-/codex-1.2.3.tgz",
            "https://evil.invalid/codex.tgz",
            "https://registry.npmjs.org/@openai/codex/-/codex-1.2.3.tgz?token=private",
        ] {
            let mut v = metadata();
            v["dist"]["tarball"] = json!(tarball);
            assert!(parse(p, &serde_json::to_vec(&v).unwrap()).is_err());
        }
        let mut v = metadata();
        v["dist"]["integrity"] = json!("sha1-unaccepted");
        assert!(parse(p, &serde_json::to_vec(&v).unwrap()).is_err());
    }
    #[test]
    fn automation_cli_install_semver_is_not_an_argument_or_tag() {
        for v in ["1.2.3", "0.0.1", "12.34.56-beta.1+build-2"] {
            assert!(version(v), "{v}");
        }
        for v in [
            "latest",
            "1",
            "1.2",
            "01.2.3",
            "1.2.3-01",
            "1.2.3+",
            "1.2.3+a+b",
            "1.2.3;cmd",
            "1.2.3\n",
            "--help",
        ] {
            assert!(!version(v), "{v}");
        }
    }
}
