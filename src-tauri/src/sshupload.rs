use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

pub const ASKPASS_FLAG: &str = "SPALE_SSH_ASKPASS";
pub(crate) const ASKPASS_SECRET: &str = "SPALE_SSH_ASKPASS_SECRET";
/// What a person typed to their own ssh's questions (`sshtyped`), for a computer with no saved password.
pub(crate) const ASKPASS_ANSWERS: &str = "SPALE_SSH_ASKPASS_ANSWERS";
const MAX_FILES: usize = 20;
const MAX_BYTES: u64 = 50 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(90);
const FOLDER: &str = ".spale-uploads";

/// Said on the way out when the other computer asked something nobody had typed an answer to.
pub(crate) const NOBODY_ANSWERED: &str = "SpaleStudio: nobody answered this question";

/// Ends the ssh that asked. Left alone it would send an empty answer, which the other computer counts as a
/// failed sign-in; ended here it leaves before it has tried anything.
#[cfg(windows)]
fn end_the_ssh_that_asked() {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    let mut processes: std::collections::HashMap<u32, (u32, String)> = Default::default();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return };
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let end = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
                processes.insert(entry.th32ProcessID, (entry.th32ParentProcessID, String::from_utf16_lossy(&entry.szExeFile[..end]).to_ascii_lowercase()));
                if Process32NextW(snapshot, &mut entry).is_err() { break; }
            }
        }
        let _ = CloseHandle(snapshot);
        // ssh starts this program itself, or through one shell.
        let mut at = std::process::id();
        for _ in 0..2 {
            let Some((parent, _)) = processes.get(&at) else { return };
            at = *parent;
            match processes.get(&at) {
                Some((_, name)) if name == "ssh.exe" => {
                    if let Ok(handle) = OpenProcess(PROCESS_TERMINATE, false, at) { let _ = TerminateProcess(handle, 1); let _ = CloseHandle(handle); }
                    return;
                }
                Some((_, name)) if name == "cmd.exe" => {}
                _ => return,
            }
        }
    }
}
#[cfg(not(windows))]
fn end_the_ssh_that_asked() {}

pub fn answer_askpass() -> i32 {
    let asked = std::env::args().nth(1).unwrap_or_default();
    let question = asked.to_ascii_lowercase();
    let secret = match std::env::var(ASKPASS_ANSWERS) {
        // An answer a person typed goes only to the question it was typed to, spelled the same.
        Ok(typed) => match crate::sshtyped::answer_to(&typed, &asked) {
            Some(answer) => answer,
            // A passphrase nobody typed only leaves that key unused. Anything else is the other computer asking.
            None if question.trim_start().starts_with("enter passphrase for ") => String::new(),
            None => {
                eprintln!("{NOBODY_ANSWERED}");
                end_the_ssh_that_asked();
                String::new()
            }
        },
        Err(_) if question.contains("password") || question.contains("passphrase") => std::env::var(ASKPASS_SECRET).unwrap_or_default(),
        Err(_) => String::new(),
    };
    if secret.is_empty() { return 1; }
    let mut out = std::io::stdout();
    if writeln!(out, "{secret}").and_then(|()| out.flush()).is_err() { return 1; }
    0
}

pub fn safe_name(local: &Path, prefix: &str) -> String {
    let own = local.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let mut cleaned: String = own.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '-' }).collect();
    cleaned = cleaned.trim_matches(|c| c == '-' || c == '.').to_string();
    if cleaned.len() > 60 { cleaned = cleaned[cleaned.len() - 60..].trim_start_matches(['-', '.']).to_string(); }
    if cleaned.is_empty() { cleaned = "file".into(); }
    format!("{prefix}-{cleaned}")
}

pub fn sftp_script(files: &[(PathBuf, String)]) -> String {
    let mut script = format!("-mkdir {FOLDER}\n-chmod 700 {FOLDER}\npwd\n");
    for (local, name) in files {
        script.push_str(&format!("put \"{}\" \"{FOLDER}/{name}\"\n-chmod 600 \"{FOLDER}/{name}\"\n", local.to_string_lossy().replace('\\', "/")));
    }
    for (_, name) in files { script.push_str(&format!("ls -1 \"{FOLDER}/{name}\"\n")); }
    script.push_str("bye\n");
    script
}

pub fn remote_home(stdout: &str) -> Option<String> {
    stdout.lines().find_map(|line| line.trim().strip_prefix("Remote working directory: ").map(|home| home.trim().to_string()))
        .filter(|home| !home.is_empty())
}

pub fn remote_path(home: &str, name: &str) -> String {
    let windows = home.len() >= 3 && home.starts_with('/') && home.as_bytes()[2] == b':' && home.as_bytes()[1].is_ascii_alphabetic();
    if windows {
        let base = home[1..].trim_end_matches('/').replace('/', "\\");
        format!("{base}\\{FOLDER}\\{name}")
    } else {
        format!("{}/{FOLDER}/{name}", home.trim_end_matches('/'))
    }
}

/// Sends files from this computer to the one a terminal's ssh is on, into a folder of their own there. The visit
/// goes the way `computer` says (`sshremote::Destination`), and answers ssh as that says too.
pub fn upload(computer: &crate::sshremote::Destination, paths: &[String]) -> Result<Value, String> {
    if paths.is_empty() { return Err("Nothing to send.".into()); }
    if paths.len() > MAX_FILES { return Err(format!("Send at most {MAX_FILES} files at a time.")); }
    let prefix = crate::core::new_uuid().replace('-', "");
    let prefix = &prefix[..8.min(prefix.len())];
    let mut files = Vec::new();
    for raw in paths {
        let local = PathBuf::from(raw.trim().trim_matches('"'));
        let meta = std::fs::metadata(&local).map_err(|_| format!("{} is not a file on this computer.", local.display()))?;
        if !meta.is_file() { return Err(format!("{} is a folder; only files can be sent.", local.display())); }
        if meta.len() > MAX_BYTES { return Err(format!("{} is larger than 50 MB.", local.display())); }
        if local.to_string_lossy().contains('"') { return Err("A file name with a quote in it cannot be sent.".into()); }
        let name = safe_name(&local, &format!("{prefix}{}", files.len()));
        files.push((local, name));
    }
    let mut command = computer.sftp()?;
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|_| "sftp is not on this computer. Add the OpenSSH Client in Windows optional features.".to_string())?;
    if let Some(mut stdin) = child.stdin.take() { let _ = stdin.write_all(sftp_script(&files).as_bytes()); }
    let read = |pipe: Option<Box<dyn Read + Send>>| std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut pipe) = pipe { let _ = pipe.read_to_string(&mut text); }
        text
    });
    let out = read(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = read(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? { break status; }
        if started.elapsed() > TIMEOUT { let _ = child.kill(); let _ = child.wait(); return Err("Sending took too long and was stopped.".into()); }
        std::thread::sleep(Duration::from_millis(100));
    };
    let (stdout, stderr) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    let home = remote_home(&stdout);
    let listed = |name: &str| stdout.lines().any(|line| line.trim_end().ends_with(name));
    if let Some(home) = home.filter(|_| files.iter().all(|(_, name)| listed(name))) {
        return Ok(json!({ "paths": files.iter().map(|(_, name)| remote_path(&home, name)).collect::<Vec<_>>() }));
    }
    Err(why_not_sent(&stderr, status))
}

/// Why sftp sent nothing, from what it said on its way out.
fn why_not_sent(stderr: &str, status: impl std::fmt::Display) -> String {
    // A question nobody typed an answer to was not tried at all.
    if stderr.contains(NOBODY_ANSWERED) { return crate::sshremote::last_said(stderr); }
    // sftp ends on "Connection closed" whatever turned it away: the reason is on a line before that one.
    let said = stderr.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with("**") && *line != "Connection closed")
        .last().unwrap_or("").to_string();
    if said.contains("Permission denied") || stderr.lines().any(|line| line.contains("Permission denied (")) {
        return "That computer did not let SpaleStudio in for the file: its key needs a passphrase, or the computer a password, that is not saved with it. Save it with the computer, or add the key to ssh-agent.".into();
    }
    if stderr.contains("Host key verification failed") {
        return "That computer's host key is not known yet. Connect to it once with ssh in a terminal and accept it.".into();
    }
    if said.is_empty() { format!("The file could not be sent (sftp ended with {status}).") } else { format!("The file could not be sent: {said}") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_paths_and_the_script_mean_themselves_there() {
        assert_eq!(safe_name(Path::new("C:/tmp/Screenshot 2026-11-15 at 10.00.png"), "ab12cd340"), "ab12cd340-Screenshot-2026-11-15-at-10.00.png");
        assert_eq!(safe_name(Path::new("C:/tmp/čaša.jpg"), "p"), "p-a-a.jpg");
        assert_eq!(safe_name(Path::new("C:/tmp/..."), "p"), "p-file");
        assert_eq!(remote_home("sftp> pwd\nRemote working directory: /C:/Users/alex\n"), Some("/C:/Users/alex".into()));
        assert_eq!(remote_home("Remote working directory: /home/me\n"), Some("/home/me".into()));
        assert_eq!(remote_home("nothing"), None);
        assert_eq!(remote_path("/C:/Users/alex", "x.png"), "C:\\Users\\alex\\.spale-uploads\\x.png");
        assert_eq!(remote_path("/home/me/", "x.png"), "/home/me/.spale-uploads/x.png");
        let script = sftp_script(&[(PathBuf::from("C:\\Temp\\a b.png"), "p0-a-b.png".into())]);
        assert_eq!(script, "-mkdir .spale-uploads\n-chmod 700 .spale-uploads\npwd\nput \"C:/Temp/a b.png\" \".spale-uploads/p0-a-b.png\"\n-chmod 600 \".spale-uploads/p0-a-b.png\"\nls -1 \".spale-uploads/p0-a-b.png\"\nbye\n");
    }

    #[test]
    fn nothing_that_is_not_a_file_is_sent() {
        let lab = crate::sshremote::Destination::from(&json!({"host": "lab-pc", "user": "me"})).unwrap();
        assert!(upload(&lab, &[]).unwrap_err().contains("Nothing"));
        assert!(upload(&lab, &["C:/definitely/missing.png".into()]).unwrap_err().contains("not a file"));
        let dir = std::env::temp_dir();
        assert!(upload(&lab, &[dir.to_string_lossy().into_owned()]).unwrap_err().contains("folder"));
    }

    #[test]
    fn what_sftp_said_last_is_not_taken_for_why() {
        assert!(crate::sshremote::refused(&why_not_sent("me@lab-pc: Permission denied (publickey,password).\r\nConnection closed\r\n", "1")));
        assert!(crate::sshremote::refused(&why_not_sent(&format!("{}\r\nConnection closed\r\n", NOBODY_ANSWERED), "1")));
        assert!(why_not_sent("Host key verification failed.\r\nConnection closed\r\n", "1").contains("host key is not known"));
        assert!(!crate::sshremote::refused(&why_not_sent("ssh: Could not resolve hostname lab-pc: No such host is known.\r\nConnection closed\r\n", "1")));
    }
}
