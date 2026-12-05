use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

const KEY_FILE: &str = "id_ed25519";
const FOUND_BY_SSH: &[&str] = &["id_rsa", "id_ecdsa", "id_ecdsa_sk", "id_ed25519", "id_ed25519_sk", "id_xmss", "id_dsa"];

fn key_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() { return Ok(KEY_FILE.into()); }
    let plain = name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
    if !plain || name.starts_with('.') || name.to_ascii_lowercase().ends_with(".pub") {
        return Err("Name the key with letters, digits, dots, dashes and underscores (not ending in .pub).".into());
    }
    Ok(name.into())
}

fn own_folder() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(|home| PathBuf::from(home).join(".ssh"))
}

pub fn default_folder() -> Value {
    json!(own_folder().map(|folder| folder.to_string_lossy().into_owned()))
}

fn keygen() -> Command {
    let system = std::env::var_os("SystemRoot").map(|root| PathBuf::from(root).join("System32").join("OpenSSH").join("ssh-keygen.exe"));
    let mut command = match system.filter(|path| path.is_file()) {
        Some(path) => Command::new(path),
        None => Command::new("ssh-keygen"),
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).replace("\r\n", "\n").trim().to_string()
}

pub fn create(folder: &str, name: &str) -> Result<Value, String> {
    let name = key_name(name)?;
    let folder = folder.trim();
    let dir = if folder.is_empty() { own_folder().ok_or("This account has no home folder to keep a key in.")? } else { PathBuf::from(folder) };
    if !dir.is_absolute() { return Err("Choose the folder by its full path.".into()); }
    std::fs::create_dir_all(&dir).map_err(|error| format!("That folder could not be made: {error}"))?;
    let private = dir.join(&name);
    let public = dir.join(format!("{name}.pub"));
    let mut report = String::new();
    let created = !private.exists() && !public.exists();
    if created {
        let comment = format!("{}@{}",
            std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_else(|_| "me".into()),
            std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_else(|_| "this-computer".into()));
        let output = keygen().args(["-t", "ed25519", "-N", "", "-C", &comment, "-f"]).arg(&private).output()
            .map_err(|_| "OpenSSH is not on this computer, so a key could not be made. Add the OpenSSH Client in Windows optional features.")?;
        if !output.status.success() || !public.is_file() {
            return Err(format!("ssh-keygen could not make the key. {}", text(&output.stderr)));
        }
        report = text(&output.stdout);
    } else if !public.is_file() {
        return Err("That folder has a private key without its public half, and it was left as it is. Choose another folder.".into());
    }
    let public_key = std::fs::read_to_string(&public).map_err(|error| format!("The public key could not be read: {error}"))?;
    Ok(json!({
        "created": created,
        "folder": dir.to_string_lossy(),
        "privateKeyFile": private.to_string_lossy(),
        "publicKeyFile": public.to_string_lossy(),
        "publicKey": public_key.trim(),
        "fingerprint": describe(&public, &["-l", "-f"]),
        "picture": describe(&public, &["-l", "-v", "-f"]),
        "report": report,
        "name": name,
        "found": FOUND_BY_SSH.contains(&name.as_str()) && own_folder().is_some_and(|own| same_folder(&own, &dir)),
    }))
}

fn describe(public: &Path, how: &[&str]) -> String {
    keygen().args(how).arg(public).output().ok().filter(|output| output.status.success())
        .map(|output| text(&output.stdout)).unwrap_or_default()
}

pub fn private_key(folder: &str, name: &str) -> Result<Value, String> {
    let dir = PathBuf::from(folder.trim());
    if !dir.is_absolute() { return Err("Choose the folder by its full path.".into()); }
    let file = dir.join(key_name(name)?);
    let size = std::fs::metadata(&file).map_err(|_| "There is no private key in that folder.")?.len();
    if size > 16 * 1024 { return Err("That file is not a key made here.".into()); }
    let text = std::fs::read_to_string(&file).map_err(|error| format!("The private key could not be read: {error}"))?;
    if !text.starts_with("-----BEGIN OPENSSH PRIVATE KEY-----") { return Err("That file is not a key made here.".into()); }
    Ok(json!(text.replace("\r\n", "\n").trim_end()))
}

pub fn rename(folder: &str, from: &str, to: &str) -> Result<Value, String> {
    let dir = PathBuf::from(folder.trim());
    if !dir.is_absolute() { return Err("Choose the folder by its full path.".into()); }
    let (from, to) = (key_name(from)?, key_name(to)?);
    if from == to { return create(folder, &to); }
    let (private, public) = (dir.join(&from), dir.join(format!("{from}.pub")));
    let (new_private, new_public) = (dir.join(&to), dir.join(format!("{to}.pub")));
    if !private.is_file() || !public.is_file() { return Err(format!("There is no key named {from} in that folder.")); }
    if new_private.exists() || new_public.exists() { return Err(format!("{to} is already in that folder. Choose another name.")); }
    std::fs::rename(&private, &new_private).map_err(|error| format!("The key could not be renamed: {error}"))?;
    if let Err(error) = std::fs::rename(&public, &new_public) {
        let _ = std::fs::rename(&new_private, &private);
        return Err(format!("The key could not be renamed: {error}"));
    }
    create(folder, &to)
}

pub(crate) fn openssh(name: &str) -> Command {
    let system = std::env::var_os("SystemRoot").map(|root| PathBuf::from(root).join("System32").join("OpenSSH").join(format!("{name}.exe")));
    let mut command = match system.filter(|path| path.is_file()) {
        Some(path) => Command::new(path),
        None => Command::new(name),
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
}

pub fn passphrase_needed(file: &str) -> Value {
    let path = if file.trim().is_empty() {
        own_folder().and_then(|dir| FOUND_BY_SSH.iter().map(|name| dir.join(name)).find(|path| path.is_file()))
    } else { Some(PathBuf::from(file.trim())) };
    let Some(path) = path.filter(|path| path.is_absolute() && path.is_file()) else { return json!(null) };
    let Ok(opened) = keygen().args(["-y", "-P", ""]).arg("-f").arg(&path).output() else { return json!(null) };
    let protected = !opened.status.success();
    let public = PathBuf::from(format!("{}.pub", path.to_string_lossy()));
    let fingerprint = describe(&public, &["-l", "-f"]).split_whitespace().nth(1).map(str::to_string);
    let unlocked = protected && fingerprint.is_some_and(|fingerprint| openssh("ssh-add").arg("-l").output().ok()
        .filter(|listed| listed.status.success()).is_some_and(|listed| text(&listed.stdout).contains(&fingerprint)));
    json!({
        "name": path.file_name().map(|name| name.to_string_lossy().into_owned()),
        "protected": protected,
        "unlocked": unlocked,
    })
}

fn same_folder(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_made_once_and_never_written_over() {
        let dir = std::env::temp_dir().join(format!("spale-sshkey-{}", crate::core::new_uuid()));
        let made = match create(&dir.to_string_lossy(), "") {
            Ok(made) => made,
            Err(error) if error.starts_with("OpenSSH is not on this computer") => return,
            Err(error) => panic!("{error}"),
        };
        assert_eq!(made["created"], true);
        assert!(made["report"].as_str().unwrap().contains("has been saved"), "what ssh-keygen said while making it is part of the answer");
        assert_eq!(made["found"], false, "a folder that is not the person's own has to be named to ssh");
        let public = made["publicKey"].as_str().unwrap().to_string();
        assert!(public.starts_with("ssh-ed25519 "), "{public}");
        assert!(made["fingerprint"].as_str().unwrap().contains("SHA256:"));
        assert!(made["picture"].as_str().unwrap().contains("+--"));
        assert!(dir.join("id_ed25519").is_file());
        let private = std::fs::read_to_string(dir.join("id_ed25519")).unwrap();
        let body = private.lines().nth(1).unwrap();
        assert!(!made.to_string().contains(body));

        assert_eq!(private_key(&dir.to_string_lossy(), "").unwrap().as_str().unwrap(), private.replace("\r\n", "\n").trim_end());
        std::fs::write(dir.join("other"), "x").unwrap();
        assert!(private_key("relative", "").is_err());
        assert!(private_key(&dir.to_string_lossy(), "../id_ed25519").is_err(), "a name is one file in the folder");

        let again = create(&dir.to_string_lossy(), "").unwrap();
        assert_eq!(again["created"], false);
        assert_eq!(again["publicKey"].as_str().unwrap(), public, "the key that was there is the one shown");
        assert_eq!(std::fs::read_to_string(dir.join("id_ed25519")).unwrap(), private);

        std::fs::write(dir.join("id_ed25519.bak"), "not a key").unwrap();
        std::fs::remove_file(dir.join("id_ed25519.pub")).unwrap();
        assert!(create(&dir.to_string_lossy(), "").unwrap_err().contains("without its public half"));
        assert_eq!(std::fs::read_to_string(dir.join("id_ed25519")).unwrap(), private);
        assert!(create("relative\\folder", "").is_err());

        let named = create(&dir.to_string_lossy(), "work-laptop").unwrap();
        assert_eq!(named["created"], true);
        assert_eq!(named["name"], "work-laptop");
        assert_eq!(named["found"], false);
        assert!(dir.join("work-laptop").is_file() && dir.join("work-laptop.pub").is_file());
        assert!(private_key(&dir.to_string_lossy(), "work-laptop").is_ok());
        for bad in ["a/b", "..\\x", ".hidden", "key.pub", "has space"] { assert!(create(&dir.to_string_lossy(), bad).is_err(), "{bad}"); }

        let named_public = named["publicKey"].as_str().unwrap().to_string();
        let renamed = rename(&dir.to_string_lossy(), "work-laptop", "home").unwrap();
        assert_eq!(renamed["name"], "home");
        assert_eq!(renamed["publicKey"].as_str().unwrap(), named_public, "the key itself does not change");
        assert!(!dir.join("work-laptop").exists() && !dir.join("work-laptop.pub").exists());
        assert!(dir.join("home").is_file() && dir.join("home.pub").is_file());
        assert!(rename(&dir.to_string_lossy(), "home", "id_ed25519").unwrap_err().contains("already in that folder"));
        assert!(rename(&dir.to_string_lossy(), "missing", "other").unwrap_err().contains("no key named missing"));
        assert!(rename(&dir.to_string_lossy(), "home", "../escape").is_err());

        let home = dir.join("home");
        let needed = passphrase_needed(&home.to_string_lossy());
        assert_eq!(needed["name"], "home");
        assert_eq!(needed["protected"], false);
        assert_eq!(passphrase_needed(&dir.join("nothing-here").to_string_lossy()), json!(null));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
