use std::{
    io::{Read, Write},
    process::{Command, Stdio},
    sync::Arc,
    time::{Duration, Instant},
};

pub struct Output {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub code: Option<i32>,
}

fn drain(mut pipe: impl Read, limit: usize) -> (Vec<u8>, bool) {
    let mut result = Vec::new();
    let mut bytes = [0u8; 16 * 1024];
    let mut overflow = false;
    loop {
        let n = match pipe.read(&mut bytes) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let keep = n.min(limit.saturating_sub(result.len()));
        result.extend_from_slice(&bytes[..keep]);
        overflow |= keep != n;
    }
    (result, overflow)
}

struct OwnedProcess {
    child: std::process::Child,
    tree: Arc<crate::lifetime::ProcessTree>,
    lease: Option<crate::resource::Lease>,
    probe_guard: Option<crate::automation_cli_install::ProbeGuard>,
}
impl OwnedProcess {
    fn stop(&mut self) {
        self.tree.terminate();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Drop for OwnedProcess {
    fn drop(&mut self) {
        self.stop();
        if self.tree.wait_empty(Duration::from_secs(2)) {
            drop(self.lease.take());
        } else {
            if let Some(lease) = self.lease.take() {lease.defer_until_empty();}
            if let Some(guard)=self.probe_guard.take(){std::mem::forget(guard);}
        }
    }
}

struct StopBeforeJoins<'a>(&'a mut OwnedProcess);
impl Drop for StopBeforeJoins<'_> {
    fn drop(&mut self) {
        self.0.stop();
    }
}

#[derive(Default)]
struct ProcessThreads {
    #[cfg(test)]
    fail_at: Option<usize>,
    #[cfg(test)]
    attempts: usize,
}
impl ProcessThreads {
    fn before_spawn(&mut self) -> std::io::Result<()> {
        #[cfg(test)]
        {
            let current = self.attempts;
            self.attempts += 1;
            if self.fail_at == Some(current) {
                return Err(std::io::Error::other("simulated thread creation failure"));
            }
        }
        Ok(())
    }

    fn scoped<'scope, 'env, F, T>(
        &mut self,
        scope: &'scope std::thread::Scope<'scope, 'env>,
        name: &str,
        action: F,
    ) -> std::io::Result<std::thread::ScopedJoinHandle<'scope, T>>
    where
        F: FnOnce() -> T + Send + 'scope,
        T: Send + 'scope,
    {
        self.before_spawn()?;
        std::thread::Builder::new()
            .name(name.into())
            .stack_size(256 * 1024)
            .spawn_scoped(scope, action)
    }

    fn supervisor(
        &mut self,
        action: impl FnOnce() + Send + 'static,
    ) -> std::io::Result<std::thread::JoinHandle<()>> {
        self.before_spawn()?;
        std::thread::Builder::new()
            .name("resource-child".into())
            .stack_size(256 * 1024)
            .spawn(action)
    }
}

pub fn run(
    command: Command,
    input: Option<&str>,
    lease: Option<crate::resource::Lease>,
    timeout: Duration,
    stdout_limit: usize,
) -> Result<Output, String> {
    run_scoped(command, input, lease, timeout, stdout_limit, None, None)
}

pub fn run_provider_probe(command:Command,input:Option<&str>,timeout:Duration,stdout_limit:usize,provider:&str)->Result<Output,String>{
    let guard=crate::automation_cli_install::probe_guard(provider)?;
    run_scoped(command,input,None,timeout,stdout_limit,None,Some(guard))
}

pub fn run_for_project(
    command: Command,
    input: Option<&str>,
    lease: Option<crate::resource::Lease>,
    timeout: Duration,
    stdout_limit: usize,
    generation: u64,
) -> Result<Output, String> {
    run_scoped(command, input, lease, timeout, stdout_limit, Some(generation), None)
}

fn run_scoped(
    mut command: Command,
    input: Option<&str>,
    lease: Option<crate::resource::Lease>,
    timeout: Duration,
    stdout_limit: usize,
    generation: Option<u64>,
    mut probe_guard: Option<crate::automation_cli_install::ProbeGuard>,
) -> Result<Output, String> {
    if let Some(lease) = &lease {
        lease.check_start()?;
    } else {
        crate::resource::check_light_spawn()?;
    }
    command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut project = generation.map(crate::lifetime::project_spawn_guard).transpose()?;
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let owned = match project.as_mut() {
        Some(project) => project.assign_tree(child.id()),
        None => crate::lifetime::ProcessTree::assign(child.id()),
    };
    let tree = match owned {
        Ok(tree) => Arc::new(tree),
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(guard)=probe_guard.take(){std::mem::forget(guard);}
            return Err(format!("Could not own the CLI process tree: {error}"));
        }
    };
    if let Some(lease) = &lease {
        lease.bind_tree(tree.clone(), child.id());
    }
    drop(project);
    run_owned(
        OwnedProcess { child, tree, lease, probe_guard },
        input,
        timeout,
        stdout_limit,
        &mut ProcessThreads::default(),
    )
}

fn run_owned(
    mut process: OwnedProcess,
    input: Option<&str>,
    timeout: Duration,
    stdout_limit: usize,
    threads: &mut ProcessThreads,
) -> Result<Output, String> {
    std::thread::scope(|scope| {
        let cleanup = StopBeforeJoins(&mut process);
        let writer = match cleanup.0.child.stdin.take().zip(input) {
            Some((mut pipe, text)) => Some(
                threads
                    .scoped(scope, "resource-stdin", move || {
                        pipe.write_all(text.as_bytes())
                    })
                    .map_err(|e| format!("Could not start CLI input worker: {e}"))?,
            ),
            None => None,
        };
        let out = match cleanup.0.child.stdout.take() {
            Some(pipe) => Some(
                threads
                    .scoped(scope, "resource-stdout", move || drain(pipe, stdout_limit))
                    .map_err(|e| format!("Could not start CLI output worker: {e}"))?,
            ),
            None => None,
        };
        let err = match cleanup.0.child.stderr.take() {
            Some(pipe) => Some(
                threads
                    .scoped(scope, "resource-stderr", move || drain(pipe, 64 * 1024))
                    .map_err(|e| format!("Could not start CLI error worker: {e}"))?,
            ),
            None => None,
        };
        let deadline = Instant::now() + timeout;
        let status = loop {
            match cleanup.0.child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(100))
                }
                Ok(None) => break Err("The CLI took too long to answer.".to_string()),
                Err(e) => break Err(e.to_string()),
            }
        };
        cleanup.0.stop();
        if let Some(writer) = writer {
            let _ = writer.join();
        }
        let (stdout, overflow) = out.and_then(|h| h.join().ok()).unwrap_or_default();
        let (stderr, _) = err.and_then(|h| h.join().ok()).unwrap_or_default();
        let status = status?;
        if overflow {
            return Err(format!(
                "The CLI answer exceeded the {} KiB response limit; no partial answer was applied.",
                stdout_limit / 1024
            ));
        }
        Ok(Output {
            stdout,
            stderr,
            code: status.code(),
        })
    })
}

pub fn supervise(
    child: std::process::Child,
    tree: Arc<crate::lifetime::ProcessTree>,
    lease: crate::resource::Lease,
) -> Result<(), String> {
    supervise_owned(
        OwnedProcess {
            child,
            tree,
            lease: Some(lease),
            probe_guard: None,
        },
        &mut ProcessThreads::default(),
    )
}

pub fn supervise_with_exit(
    child:std::process::Child,tree:Arc<crate::lifetime::ProcessTree>,lease:crate::resource::Lease,
    on_exit:impl FnOnce(Option<i32>)+Send+'static,
)->Result<(),String>{
    supervise_observed(OwnedProcess{child,tree,lease:Some(lease),probe_guard:None},&mut ProcessThreads::default(),Some(Box::new(on_exit)))
}
fn supervise_owned(process: OwnedProcess, threads: &mut ProcessThreads) -> Result<(), String> {
    supervise_observed(process,threads,None)
}
fn supervise_observed(process:OwnedProcess,threads:&mut ProcessThreads,on_exit:Option<Box<dyn FnOnce(Option<i32>)+Send>>)->Result<(),String>{
    let (tx, rx) = std::sync::mpsc::sync_channel::<OwnedProcess>(1);
    threads
        .supervisor(move || {
            if let Ok(mut process) = rx.recv() {
                let code = process.child.wait().ok().and_then(|status|status.code());
                while !process.tree.wait_empty(Duration::ZERO) {
                    std::thread::sleep(Duration::from_secs(2));
                }
                if let Some(notify)=on_exit{notify(code);}
                drop(process);
            }
        })
        .map_err(|e| format!("Could not start process supervisor: {e}"))?;
    tx.send(process).map_err(|error| {
        drop(error.0);
        "Process supervisor stopped before accepting its child.".to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exit_observer_receives_the_code_after_the_tree_ends() {
        use std::os::windows::process::CommandExt;
        let mut child=Command::new("cmd.exe").args(["/d","/q"]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(0x08000000).spawn().unwrap();
        let tree=Arc::new(crate::lifetime::ProcessTree::assign(child.id()).unwrap());
        child.stdin.take().unwrap().write_all(b"exit 7\n").unwrap();
        let (tx,rx)=std::sync::mpsc::sync_channel(1);
        supervise_observed(OwnedProcess{child,tree,lease:None,probe_guard:None},&mut ProcessThreads::default(),Some(Box::new(move|code|{let _=tx.send(code);}))).unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(),Some(7));
    }
    #[test]
    fn huge_output_is_drained_but_never_retained_or_reported_as_complete() {
        let input = vec![b'x'; 1024 * 1024];
        let (data, overflow) = drain(std::io::Cursor::new(input), 4096);
        assert_eq!(data.len(), 4096);
        assert!(overflow);
        assert_eq!(
            drain(std::io::Cursor::new(b"ok"), 4096),
            (b"ok".to_vec(), false)
        );
    }

    #[cfg(windows)]
    fn fixture(command: &str) -> (OwnedProcess, Arc<crate::lifetime::ProcessTree>) {
        use std::os::windows::process::CommandExt;
        let mut child = Command::new("cmd.exe")
            .args(["/d", "/c", command])
            .creation_flags(0x0800_0000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("test command");
        let tree = match crate::lifetime::ProcessTree::assign(child.id()) {
            Ok(tree) => Arc::new(tree),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                panic!("could not own test process: {error}");
            }
        };
        assert!(
            child.try_wait().unwrap().is_none(),
            "fixture must stay alive until cleanup"
        );
        (
            OwnedProcess {
                child,
                tree: tree.clone(),
                lease: None,
                probe_guard: None,
            },
            tree,
        )
    }

    #[cfg(windows)]
    #[test]
    fn each_io_thread_creation_failure_stops_tree_before_joining_blocked_pipes() {
        for failed_thread in 0..3 {
            let (process, tree) = fixture("ping.exe -n 30 127.0.0.1 >nul");
            let input = "x".repeat(256 * 1024);
            let started = Instant::now();
            let mut threads = ProcessThreads {
                fail_at: Some(failed_thread),
                attempts: 0,
            };
            let result = run_owned(
                process,
                Some(&input),
                Duration::from_secs(20),
                4096,
                &mut threads,
            );
            assert!(result
                .err()
                .unwrap()
                .contains("simulated thread creation failure"));
            assert!(
                started.elapsed() < Duration::from_secs(5),
                "thread failure waited for the child instead of terminating it"
            );
            assert!(
                tree.wait_empty(Duration::from_secs(1)),
                "thread failure left descendants alive"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn supervisor_creation_failure_keeps_cleanup_in_the_caller() {
        let (process, tree) = fixture("ping.exe -n 30 127.0.0.1 >nul");
        let started = Instant::now();
        let mut threads = ProcessThreads {
            fail_at: Some(0),
            attempts: 0,
        };
        let result = supervise_owned(process, &mut threads);
        assert!(result
            .unwrap_err()
            .contains("simulated thread creation failure"));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(
            tree.wait_empty(Duration::from_secs(1)),
            "supervisor failure lost its child ownership"
        );
    }

    #[cfg(windows)]
    #[test]
    fn owned_run_preserves_timeout_and_successful_bounded_output() {
        let (process, tree) = fixture("ping.exe -n 30 127.0.0.1 >nul");
        let result = run_owned(
            process,
            None,
            Duration::from_millis(100),
            4096,
            &mut ProcessThreads::default(),
        );
        assert_eq!(result.err().unwrap(), "The CLI took too long to answer.");
        assert!(tree.wait_empty(Duration::from_secs(1)));

        let (process, tree) = fixture("ping.exe -n 2 127.0.0.1 >nul & echo ready");
        let result = run_owned(
            process,
            None,
            Duration::from_secs(5),
            4096,
            &mut ProcessThreads::default(),
        )
        .unwrap();
        assert_eq!(result.code, Some(0));
        assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), "ready");
        assert!(tree.wait_empty(Duration::from_secs(1)));
    }
}
