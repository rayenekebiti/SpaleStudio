#[cfg(test)]
pub const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

#[cfg(windows)]
pub struct ProcessTree {
    job: isize,
}

#[cfg(windows)]
impl ProcessTree {
    pub fn assign(pid: u32) -> Result<Self, String> {
        Self::assign_owned(pid, None)
    }

    fn assign_owned(pid: u32, project: Option<&ProjectSpawnGuard<'_>>) -> Result<Self, String> {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        use windows::Win32::System::Threading::{
            OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
        };
        unsafe {
            let job = CreateJobObjectW(None, None).map_err(|e| e.to_string())?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if let Err(error) = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&info) as u32,
            ) {
                let _ = CloseHandle(job);
                return Err(error.to_string());
            }
            let process = match OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid) {
                Ok(process) => process,
                Err(error) => {
                    let _ = CloseHandle(job);
                    return Err(error.to_string());
                }
            };
            let assigned = AssignProcessToJobObject(job, process);
            let _ = CloseHandle(process);
            if let Err(error) = assigned {
                let _ = CloseHandle(job);
                return Err(error.to_string());
            }
            let tree = Self {
                job: job.0 as isize,
            };
            tree.adopt_early_descendants(pid, project);
            Ok(tree)
        }
    }

    pub fn terminate(&self) {
        use windows::Win32::Foundation::HANDLE;
        unsafe {
            let _ = windows::Win32::System::JobObjects::TerminateJobObject(
                HANDLE(self.job as *mut std::ffi::c_void),
                1,
            );
        }
    }
}

#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        unsafe {
            let _ = CloseHandle(HANDLE(self.job as *mut std::ffi::c_void));
        }
    }
}

#[cfg(not(windows))]
pub struct ProcessTree;
#[cfg(not(windows))]
impl ProcessTree {
    pub fn assign(_pid: u32) -> Result<Self, String> {
        Ok(Self)
    }
    pub fn terminate(&self) {}
}

#[cfg(windows)]
static APP_JOB: std::sync::OnceLock<isize> = std::sync::OnceLock::new();

#[cfg(windows)]
pub fn app_tree_usage() -> TreeUsage {
    if let Some(job) = APP_JOB.get() {
        let tree = std::mem::ManuallyDrop::new(ProcessTree { job: *job });
        tree.usage()
    } else {
        TreeUsage::default()
    }
}
#[cfg(not(windows))]
pub fn app_tree_usage() -> TreeUsage {
    TreeUsage::default()
}

#[cfg(windows)]
pub fn bind_children_to_our_lifetime() {
    if APP_JOB.get().is_some() {
        return;
    }
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::GetCurrentProcess;

    unsafe {
        let Ok(job) = CreateJobObjectW(None, None) else {
            crate::logline("[lifetime] no job object: what this process starts may outlive it");
            return;
        };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .is_err()
        {
            let _ = windows::Win32::Foundation::CloseHandle(job);
            crate::logline(
                "[lifetime] job limits refused: what this process starts may outlive it",
            );
            return;
        }
        if AssignProcessToJobObject(job, GetCurrentProcess()).is_err() {
            let _ = windows::Win32::Foundation::CloseHandle(job);
            crate::logline(
                "[lifetime] could not join the job: what this process starts may outlive it",
            );
            return;
        }
        let _ = APP_JOB.set(job.0 as isize);
        crate::logline("[lifetime] children bound: everything started here ends with this process");
    }
}

#[cfg(not(windows))]
pub fn bind_children_to_our_lifetime() {}


struct ProjectState {
    generation: u64,
    active: bool,
    closing: bool,
    job: Option<isize>,
    retiring_jobs: Vec<isize>,
}
static PROJECT: std::sync::Mutex<ProjectState> = std::sync::Mutex::new(ProjectState {
    generation: 1, active: true, closing: false, job: None, retiring_jobs: Vec::new(),
});

static PROJECT_END: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn project_generation() -> Result<u64, String> {
    let state = PROJECT.lock().unwrap_or_else(|e| e.into_inner());
    if !state.active { return Err("PROJECT_CLOSED: the project has closed".into()); }
    Ok(state.generation)
}

pub fn project_begin() -> Result<(), String> {
    let mut state = PROJECT.lock().unwrap_or_else(|e| e.into_inner());
    if state.closing || !state.retiring_jobs.is_empty() { return Err("The previous project is still stopping; retry closing it".into()); }
    if !state.active {
        state.generation = state.generation.wrapping_add(1);
        state.active = true;
    }
    Ok(())
}

pub struct ProjectSpawnGuard<'a> {
    state: std::sync::MutexGuard<'a, ProjectState>,
}

pub fn project_spawn_guard(generation: u64) -> Result<ProjectSpawnGuard<'static>, String> {
    let state = PROJECT.lock().unwrap_or_else(|e| e.into_inner());
    if !state.active || state.generation != generation {
        return Err("PROJECT_CLOSED: the project changed before this operation could start".into());
    }
    Ok(ProjectSpawnGuard { state })
}

impl ProjectSpawnGuard<'_> {
    #[cfg(windows)]
    pub fn assign(&mut self, pid: u32) -> Result<(), String> {
        if self.state.job.is_none() { self.state.job = new_project_job(); }
        let job = self.state.job.ok_or("Could not create the project's process owner")?;
        assign_project_process(job, pid)
    }
    #[cfg(not(windows))]
    pub fn assign(&mut self, _pid: u32) -> Result<(), String> { Ok(()) }

    pub fn assign_tree(&mut self, pid: u32) -> Result<ProcessTree, String> {
        self.assign(pid)?;
        #[cfg(windows)]
        { ProcessTree::assign_owned(pid, Some(self)) }
        #[cfg(not(windows))]
        { ProcessTree::assign(pid) }
    }
}

#[cfg(windows)]
fn new_project_job() -> Option<isize> {
    use windows::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    unsafe {
        let job = CreateJobObjectW(None, None).ok()?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .is_err()
        {
            let _ = windows::Win32::Foundation::CloseHandle(job);
            return None;
        }
        Some(job.0 as isize)
    }
}

#[cfg(windows)]
fn assign_project_process(job: isize, pid: u32) -> Result<(), String> {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::AssignProcessToJobObject;
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};
    unsafe {
        let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid)
            .map_err(|error| format!("Could not open project process {pid}: {error}"))?;
        let result = AssignProcessToJobObject(HANDLE(job as *mut std::ffi::c_void), process);
        let _ = CloseHandle(process);
        result.map_err(|error| format!("Could not own project process {pid}: {error}"))
    }
}

#[cfg(test)]
fn project_job_assign(pid: u32) {
    let generation = project_generation().unwrap();
    project_spawn_guard(generation).unwrap().assign(pid).unwrap();
}

pub fn project_processes_end_with<T>(detach: impl FnOnce() -> T) -> (T, Result<(), String>) {
    let _ending = PROJECT_END.lock().unwrap_or_else(|e|e.into_inner());
    let (jobs, detached) = {
        let mut state = PROJECT.lock().unwrap_or_else(|e| e.into_inner());
        state.active = false;
        state.closing = true;
        state.generation = state.generation.wrapping_add(1);
        crate::androidsdk::expect_emulator_exit();
        let mut jobs=std::mem::take(&mut state.retiring_jobs);
        if let Some(job)=state.job.take() { jobs.push(job); }
        (jobs, detach())
    };
    crate::stream::stop();
    let mut outcome = Ok(());
    #[cfg(windows)]
    {
        let deadline=std::time::Instant::now()+std::time::Duration::from_secs(2);
        for job in jobs {
            use windows::Win32::Foundation::{CloseHandle, HANDLE};
            unsafe {
                let handle = HANDLE(job as *mut std::ffi::c_void);
                let _ = windows::Win32::System::JobObjects::TerminateJobObject(handle, 1);
                let borrowed = std::mem::ManuallyDrop::new(ProcessTree { job });
                if borrowed.wait_empty(deadline.saturating_duration_since(std::time::Instant::now())) {
                    let _ = CloseHandle(handle);
                } else {
                    PROJECT.lock().unwrap_or_else(|e|e.into_inner()).retiring_jobs.push(job);
                    outcome=Err("Project processes are still stopping; retry closing the project".into());
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = jobs;
    PROJECT.lock().unwrap_or_else(|e|e.into_inner()).closing = false;
    (detached, outcome)
}

pub fn with_idle_project<T>(action:impl FnOnce()->Result<T,String>)->Result<T,String>{
    with_idle_project_generation(None,action)
}
pub fn with_idle_project_at<T>(generation:u64,action:impl FnOnce()->Result<T,String>)->Result<T,String>{
    with_idle_project_generation(Some(generation),action)
}
fn with_idle_project_generation<T>(generation:Option<u64>,action:impl FnOnce()->Result<T,String>)->Result<T,String>{
    let _ending=PROJECT_END.lock().unwrap_or_else(|e|e.into_inner());
    let state=PROJECT.lock().unwrap_or_else(|e|e.into_inner());
    if generation.is_some_and(|expected|!state.active||state.generation!=expected){return Err("PROJECT_CLOSED: the project changed before staged publication".into())}
    if state.closing||!state.retiring_jobs.is_empty(){return Err("Project process transition is in progress.".into())}
    #[cfg(windows)]{
        if let Some(job)=state.job{
            use windows::Win32::{Foundation::HANDLE,System::JobObjects::{QueryInformationJobObject,JobObjectBasicAccountingInformation,JOBOBJECT_BASIC_ACCOUNTING_INFORMATION}};
            let mut accounting=JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            unsafe{QueryInformationJobObject(Some(HANDLE(job as *mut std::ffi::c_void)),JobObjectBasicAccountingInformation,&mut accounting as *mut _ as *mut std::ffi::c_void,std::mem::size_of_val(&accounting) as u32,None).map_err(|_|"Project process ownership cannot be verified")?;}
            if accounting.ActiveProcesses!=0{return Err("Project processes are active; finish them explicitly before repairing caches.".into())}
        }
        action()
    }
    #[cfg(not(windows))]{let _=action;Err("Idle project repair requires Windows job accounting.".into())}
}

pub fn project_processes_end_if_idle(check_registry: impl FnOnce()->Result<(),String>) -> Result<(), String> {
    let _ending=PROJECT_END.lock().unwrap_or_else(|e|e.into_inner());
    let mut state=PROJECT.lock().unwrap_or_else(|e|e.into_inner());
    if state.closing||!state.retiring_jobs.is_empty(){return Err("Project shutdown is already in progress.".into());}
    check_registry()?;
    #[cfg(windows)]
    if let Some(job)=state.job{
        use windows::Win32::{Foundation::{CloseHandle,HANDLE},System::JobObjects::{QueryInformationJobObject,JobObjectBasicAccountingInformation,JOBOBJECT_BASIC_ACCOUNTING_INFORMATION}};
        let mut accounting=JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        unsafe{QueryInformationJobObject(Some(HANDLE(job as *mut std::ffi::c_void)),JobObjectBasicAccountingInformation,&mut accounting as *mut _ as *mut std::ffi::c_void,std::mem::size_of_val(&accounting) as u32,None).map_err(|_|"Project process ownership cannot be verified; close its work manually.")?;}
        if accounting.ActiveProcesses!=0{return Err("Project has active processes. Close its terminals, runs and emulators explicitly before switching.".into());}
        unsafe{CloseHandle(HANDLE(job as *mut std::ffi::c_void)).map_err(|_|"Empty project job could not be released.")?;}
        state.job=None;
    }
    #[cfg(not(windows))]
    return Err("Idle-only project switching requires native Windows job accounting.".into());
    #[cfg(windows)]
    {state.active=false;state.generation=state.generation.wrapping_add(1);Ok(())}
}

#[cfg(all(test, windows))]
mod tests {
    use std::io::{BufRead, Write};
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    struct ChildGuard(Child);
    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    fn automation_project_idle_switch_never_terminates_existing_processes(){
        let _project=super::project_test_lock::exclusive();
        super::project_begin().unwrap();let before=super::project_generation().unwrap();
        assert_eq!(super::with_idle_project(||Ok(73)).unwrap(),73);assert_eq!(super::project_generation().unwrap(),before);
        assert_eq!(super::with_idle_project_at(before,||Ok(74)).unwrap(),74);
        assert!(super::with_idle_project_at::<()>(before.wrapping_add(1),||panic!("a different project must not publish staged work")).is_err());
        assert!(super::with_idle_project::<()>(||Err("registered pending work".into())).is_err());assert_eq!(super::project_generation().unwrap(),before);
        assert!(super::project_processes_end_if_idle(||Err("registered terminal".into())).is_err());assert_eq!(super::project_generation().unwrap(),before);
        let child=Command::new("ping.exe").args(["-n","60","127.0.0.1"]).creation_flags(0x0800_0000).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();let mut child=ChildGuard(child);
        super::project_spawn_guard(before).unwrap().assign(child.0.id()).unwrap();
        assert!(super::with_idle_project::<()>(||panic!("active work must prevent mutation")).is_err());
        assert!(super::project_processes_end_if_idle(||Ok(())).is_err());assert!(child.0.try_wait().unwrap().is_none());assert_eq!(super::project_generation().unwrap(),before);
        child.0.kill().unwrap();child.0.wait().unwrap();
        let deadline=Instant::now()+Duration::from_secs(3);loop{match super::project_processes_end_if_idle(||Ok(())){Ok(())=>break,Err(_) if Instant::now()<deadline=>std::thread::sleep(Duration::from_millis(10)),Err(error)=>panic!("{error}")}}
        assert!(super::project_generation().is_err());super::project_begin().unwrap();
    }

    #[test]
    #[ignore]
    fn app_job_child() {
        if std::env::var_os("SPALE_LIFETIME_TEST_CHILD").is_none() {
            return;
        }
        super::bind_children_to_our_lifetime();
        let child = Command::new("ping.exe")
            .args(["-n", "60", "127.0.0.1"])
            .creation_flags(0x0800_0000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        println!("SPALE_LIFETIME_CHILD={}", child.id());
        std::io::stdout().flush().unwrap();
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).unwrap();
        println!("SPALE_LIFETIME_EXIT");
        std::io::stdout().flush().unwrap();
    }

    #[test]
    fn application_exit_terminates_its_background_helpers() {
        let _project = super::project_test_lock::exclusive();
        use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows::Win32::System::Threading::{
            OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
            PROCESS_TERMINATE,
        };
        let profile =
            std::env::temp_dir().join(format!("spale-lifetime-test-{}", std::process::id()));
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "lifetime::tests::app_job_child",
                "--ignored",
                "--nocapture",
            ])
            .env("SPALE_LIFETIME_TEST_CHILD", "1")
            .env("APPDATA", &profile)
            .creation_flags(0x0800_0000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut child = ChildGuard(child);
        let stdout = child.0.stdout.take().unwrap();
        let (send, recv) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(stdout)
                .lines()
                .map_while(Result::ok)
            {
                if line.starts_with("SPALE_LIFETIME_") {
                    let _ = send.send(line);
                }
            }
        });
        let line = recv
            .recv_timeout(Duration::from_secs(8))
            .expect("helper did not start");
        let pid = line
            .strip_prefix("SPALE_LIFETIME_CHILD=")
            .unwrap()
            .parse::<u32>()
            .unwrap();
        let handle =
            unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, false, pid).unwrap() };
        child.0.stdin.take().unwrap().write_all(b"exit\n").unwrap();
        assert_eq!(
            recv.recv_timeout(Duration::from_secs(8)).unwrap(),
            "SPALE_LIFETIME_EXIT"
        );
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            if child.0.try_wait().unwrap().is_some() {
                break;
            }
            assert!(Instant::now() < deadline, "test app did not exit");
            std::thread::sleep(Duration::from_millis(20));
        }
        let result = unsafe { WaitForSingleObject(handle, 4000) };
        if result != WAIT_OBJECT_0 {
            unsafe {
                let _ = TerminateProcess(handle, 1);
            }
        }
        unsafe {
            let _ = CloseHandle(handle);
        }
        assert_eq!(
            result, WAIT_OBJECT_0,
            "background helper survived application exit"
        );
        if let (Ok(path), Ok(temp)) = (profile.canonicalize(), std::env::temp_dir().canonicalize())
        {
            if path.starts_with(temp)
                && path
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("spale-lifetime-test-")
            {
                let _ = std::fs::remove_dir_all(path);
            }
        }
    }
}

#[derive(Clone, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeUsage {
    pub private_bytes: u64,
    pub working_set_bytes: u64,
    pub peak_private_bytes: u64,
    pub process_count: u32,
    pub complete: bool,
    pub cpu_time_100ns: u64,
    pub read_bytes: u64,
    pub write_bytes: u64,
    pub members: Vec<ProcessMember>,
    pub members_complete: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessMember {
    pub pid: u32,
    pub parent_pid: u32,
    pub name: String,
}

fn diagnostic_process_name(name: &str) -> String {
    name.rsplit(['\\', '/'])
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(128)
        .collect()
}

#[cfg(windows)]
pub fn process_inventory() -> std::collections::HashMap<u32, ProcessMember> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let mut members = std::collections::HashMap::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return members;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more && members.len() < 32_768 {
            let end = entry
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(entry.szExeFile.len());
            members.insert(
                entry.th32ProcessID,
                ProcessMember {
                    pid: entry.th32ProcessID,
                    parent_pid: entry.th32ParentProcessID,
                    name: diagnostic_process_name(&String::from_utf16_lossy(
                        &entry.szExeFile[..end],
                    )),
                },
            );
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    members
}

#[cfg(not(windows))]
pub fn process_inventory() -> std::collections::HashMap<u32, ProcessMember> {
    std::collections::HashMap::new()
}

fn attach_members(
    usage: &mut TreeUsage,
    ids: &[usize],
    inventory: &std::collections::HashMap<u32, ProcessMember>,
) {
    usage.members_complete = ids.len() <= 128 && ids.len() == usage.process_count as usize;
    usage.members = ids
        .iter()
        .take(128)
        .filter_map(|pid| {
            let member = inventory.get(&(*pid as u32));
            if member.is_none() {
                usage.members_complete = false;
            }
            member.cloned()
        })
        .collect();
}

#[cfg(windows)]
impl ProcessTree {
    pub fn usage(&self) -> TreeUsage {
        self.query_usage(None)
    }

    pub fn usage_with_members(
        &self,
        inventory: &std::collections::HashMap<u32, ProcessMember>,
    ) -> TreeUsage {
        self.query_usage(Some(inventory))
    }

    fn member_ids(&self) -> Option<(Vec<usize>, usize)> {
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::JobObjects::{
            JobObjectBasicProcessIdList, QueryInformationJobObject,
            JOBOBJECT_BASIC_PROCESS_ID_LIST,
        };
        let job = HANDLE(self.job as *mut std::ffi::c_void);
        let mut capacity = 64usize;
        loop {
            let bytes = std::mem::size_of::<JOBOBJECT_BASIC_PROCESS_ID_LIST>()
                + (capacity - 1) * std::mem::size_of::<usize>();
            let mut storage = vec![0usize; bytes.div_ceil(std::mem::size_of::<usize>())];
            let list = storage.as_mut_ptr() as *mut JOBOBJECT_BASIC_PROCESS_ID_LIST;
            unsafe {
                let result = QueryInformationJobObject(
                    Some(job),
                    JobObjectBasicProcessIdList,
                    list as *mut _,
                    bytes as u32,
                    None,
                );
                let assigned = (*list).NumberOfAssignedProcesses as usize;
                if result.is_err() || assigned > capacity {
                    if assigned > capacity && capacity < 16_384 {
                        capacity = assigned.next_power_of_two().min(16_384);
                        continue;
                    }
                    return None;
                }
                let count = ((*list).NumberOfProcessIdsInList as usize).min(capacity);
                let ids = std::slice::from_raw_parts(
                    std::ptr::addr_of!((*list).ProcessIdList) as *const usize,
                    count,
                )
                .to_vec();
                return Some((ids, assigned));
            }
        }
    }

    fn query_usage(
        &self,
        inventory: Option<&std::collections::HashMap<u32, ProcessMember>>,
    ) -> TreeUsage {
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        use windows::Win32::System::JobObjects::{
            JobObjectBasicAndIoAccountingInformation, JobObjectExtendedLimitInformation,
            QueryInformationJobObject, JOBOBJECT_BASIC_AND_IO_ACCOUNTING_INFORMATION,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        };
        use windows::Win32::System::ProcessStatus::{
            GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
        };
        use windows::Win32::System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
        };
        let mut usage = TreeUsage {
            complete: true,
            ..TreeUsage::default()
        };
        unsafe {
            let job = HANDLE(self.job as *mut std::ffi::c_void);
            let mut accounting = JOBOBJECT_BASIC_AND_IO_ACCOUNTING_INFORMATION::default();
            if QueryInformationJobObject(
                Some(job),
                JobObjectBasicAndIoAccountingInformation,
                &mut accounting as *mut _ as *mut _,
                std::mem::size_of_val(&accounting) as u32,
                None,
            )
            .is_ok()
            {
                usage.cpu_time_100ns = (accounting.BasicInfo.TotalUserTime.max(0) as u64)
                    .saturating_add(accounting.BasicInfo.TotalKernelTime.max(0) as u64);
                usage.read_bytes = accounting.IoInfo.ReadTransferCount;
                usage.write_bytes = accounting.IoInfo.WriteTransferCount;
                usage.process_count = accounting.BasicInfo.ActiveProcesses;
            } else {
                usage.complete = false;
            }
            let mut peak = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            if QueryInformationJobObject(
                Some(job),
                JobObjectExtendedLimitInformation,
                &mut peak as *mut _ as *mut _,
                std::mem::size_of_val(&peak) as u32,
                None,
            )
            .is_ok()
            {
                usage.peak_private_bytes = peak.PeakJobMemoryUsed as u64;
            } else {
                usage.complete = false;
            }
            let ids = match self.member_ids() {
                Some((ids, assigned)) => {
                    usage.process_count = assigned as u32;
                    if ids.len() != assigned {
                        usage.complete = false;
                    }
                    ids
                }
                None => {
                    usage.complete = false;
                    Vec::new()
                }
            };
            if let Some(inventory) = inventory {
                attach_members(&mut usage, &ids, inventory);
            }
            for pid in ids {
                let Ok(process) = OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ,
                    false,
                    pid as u32,
                ) else {
                    usage.complete = false;
                    continue;
                };
                let mut memory = PROCESS_MEMORY_COUNTERS_EX::default();
                memory.cb = std::mem::size_of_val(&memory) as u32;
                if GetProcessMemoryInfo(
                    process,
                    &mut memory as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
                    memory.cb,
                )
                .is_ok()
                {
                    usage.private_bytes = usage
                        .private_bytes
                        .saturating_add(memory.PrivateUsage as u64);
                    usage.working_set_bytes = usage
                        .working_set_bytes
                        .saturating_add(memory.WorkingSetSize as u64);
                } else {
                    usage.complete = false;
                }
                let _ = CloseHandle(process);
            }
            usage.peak_private_bytes = usage.peak_private_bytes.max(usage.private_bytes);
        }
        usage
    }

    fn adopt_early_descendants(&self, root: u32, project: Option<&ProjectSpawnGuard<'_>>) {
        use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };
        use windows::Win32::System::JobObjects::{AssignProcessToJobObject, IsProcessInJob};
        use windows::Win32::System::Threading::{
            GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
            PROCESS_TERMINATE,
        };
        unsafe fn born(process: windows::Win32::Foundation::HANDLE) -> Option<u64> {
            let (mut created, mut exit, mut kernel, mut user) = (
                FILETIME::default(),
                FILETIME::default(),
                FILETIME::default(),
                FILETIME::default(),
            );
            GetProcessTimes(process, &mut created, &mut exit, &mut kernel, &mut user).ok()?;
            Some(((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64)
        }
        unsafe {
            let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, root) else {
                return;
            };
            let root_born = born(process);
            let _ = CloseHandle(process);
            let Some(root_born) = root_born else { return };
            let mut known = std::collections::HashMap::from([(root, root_born)]);
            for _ in 0..3 {
                let captured_at = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|time| (time.as_nanos() / 100) as u64 + 116_444_736_000_000_000)
                    .unwrap_or(0);
                let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                    return;
                };
                let mut entry = PROCESSENTRY32W {
                    dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                    ..Default::default()
                };
                let mut entries = Vec::new();
                if Process32FirstW(snapshot, &mut entry).is_ok() {
                    loop {
                        entries.push((entry.th32ProcessID, entry.th32ParentProcessID));
                        if entries.len() >= 32_768 || Process32NextW(snapshot, &mut entry).is_err()
                        {
                            break;
                        }
                    }
                }
                let _ = CloseHandle(snapshot);
                let mut added_any = false;
                for _ in 0..32 {
                    let mut added = false;
                    for &(pid, parent) in &entries {
                        if known.contains_key(&pid) || known.len() >= 4096 {
                            continue;
                        }
                        let Some(parent_born) = known.get(&parent).copied() else {
                            continue;
                        };
                        let Ok(parent_process) =
                            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, parent)
                        else {
                            continue;
                        };
                        let parent_matches = born(parent_process) == Some(parent_born);
                        let _ = CloseHandle(parent_process);
                        if !parent_matches {
                            continue;
                        }
                        let Ok(process) = OpenProcess(
                            PROCESS_QUERY_LIMITED_INFORMATION
                                | PROCESS_SET_QUOTA
                                | PROCESS_TERMINATE,
                            false,
                            pid,
                        ) else {
                            continue;
                        };
                        if let Some(created) = born(process)
                            .filter(|created| *created >= parent_born && *created <= captured_at)
                        {
                            let mut member = windows::core::BOOL::default();
                            let job = HANDLE(self.job as *mut std::ffi::c_void);
                            if IsProcessInJob(process, Some(job), &mut member).is_ok()
                                && member.as_bool()
                            {
                                known.insert(pid, created);
                                added = true;
                            } else {
                                if let Some(project) = project {
                                    if let Some(parent_job) = project.state.job {
                                        let _ = assign_project_process(parent_job, pid);
                                    }
                                }
                                if AssignProcessToJobObject(job, process).is_ok() {
                                    known.insert(pid, created);
                                    added = true;
                                } else {
                                    crate::logline(&format!("[lifetime] early descendant {pid} could not join its terminal job; app job remains its shutdown owner"));
                                }
                            }
                        }
                        let _ = CloseHandle(process);
                    }
                    added_any |= added;
                    if !added {
                        break;
                    }
                }
                if !added_any {
                    break;
                }
            }
        }
    }
}

#[cfg(not(windows))]
impl ProcessTree {
    pub fn usage(&self) -> TreeUsage {
        TreeUsage::default()
    }
    pub fn usage_with_members(
        &self,
        _inventory: &std::collections::HashMap<u32, ProcessMember>,
    ) -> TreeUsage {
        TreeUsage::default()
    }
}

#[cfg(windows)]
impl ProcessTree {
    pub fn wait_empty(&self, timeout: std::time::Duration) -> bool {
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::JobObjects::{
            JobObjectBasicAccountingInformation, QueryInformationJobObject,
            JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
        };
        let deadline = std::time::Instant::now() + timeout;
        loop {
            let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            let empty = unsafe {
                QueryInformationJobObject(
                    Some(HANDLE(self.job as *mut std::ffi::c_void)),
                    JobObjectBasicAccountingInformation,
                    &mut info as *mut _ as *mut _,
                    std::mem::size_of_val(&info) as u32,
                    None,
                )
                .is_ok()
                    && info.ActiveProcesses == 0
            };
            if empty {
                return true;
            }
            if std::time::Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
}
#[cfg(not(windows))]
impl ProcessTree {
    pub fn wait_empty(&self, _timeout: std::time::Duration) -> bool {
        true
    }
}


#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopOutcome {
    pub recorded: u32,
    pub survivors: u32,
    pub escaped: u32,
    pub remaining: u32,
    pub waited_ms: u64,
}

pub struct StopRecord {
    started: std::time::Instant,
    #[cfg(windows)]
    members: Vec<(isize, bool)>,
}

const STOP_RECORD_LIMIT: usize = 4096;

#[cfg(windows)]
unsafe fn creation_time(process: windows::Win32::Foundation::HANDLE) -> Option<u64> {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::GetProcessTimes;
    let (mut created, mut exit, mut kernel, mut user) =
        (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
    GetProcessTimes(process, &mut created, &mut exit, &mut kernel, &mut user).ok()?;
    Some(((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64)
}

#[cfg(windows)]
impl ProcessTree {
    pub fn record_for_stop(&self, root: Option<u32>) -> StopRecord {
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };
        use windows::Win32::System::JobObjects::IsProcessInJob;
        use windows::Win32::System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
        };
        let mut record = StopRecord { started: std::time::Instant::now(), members: Vec::new() };
        let job = HANDLE(self.job as *mut std::ffi::c_void);
        let access = PROCESS_SYNCHRONIZE | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION;
        let in_job = |process: HANDLE| {
            let mut member = windows::core::BOOL::default();
            unsafe { IsProcessInJob(process, Some(job), &mut member).is_ok() && member.as_bool() }
        };
        let mut seen = std::collections::HashSet::new();
        for pid in self.member_ids().map(|(ids, _)| ids).unwrap_or_default() {
            let pid = pid as u32;
            if record.members.len() >= STOP_RECORD_LIMIT || !seen.insert(pid) { continue; }
            let Ok(process) = (unsafe { OpenProcess(access, false, pid) }) else { continue };
            if in_job(process) {
                record.members.push((process.0 as isize, true));
            } else {
                unsafe { let _ = CloseHandle(process); }
            }
        }
        let Some(root) = root else { return record };
        let root_born = unsafe {
            let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, root) else { return record };
            let born = creation_time(process);
            let _ = CloseHandle(process);
            born
        };
        let Some(root_born) = root_born else { return record };
        if seen.insert(root) {
            if let Ok(process) = unsafe { OpenProcess(access, false, root) } {
                if unsafe { creation_time(process) } == Some(root_born) {
                    record.members.push((process.0 as isize, in_job(process)));
                } else {
                    unsafe { let _ = CloseHandle(process); }
                }
            }
        }
        let captured_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|time| (time.as_nanos() / 100) as u64 + 116_444_736_000_000_000)
            .unwrap_or(0);
        let mut entries = Vec::new();
        unsafe {
            let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return record };
            let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            if Process32FirstW(snapshot, &mut entry).is_ok() {
                loop {
                    entries.push((entry.th32ProcessID, entry.th32ParentProcessID));
                    if entries.len() >= 32_768 || Process32NextW(snapshot, &mut entry).is_err() { break; }
                }
            }
            let _ = CloseHandle(snapshot);
        }
        let mut frontier = vec![(root, root_born)];
        let mut expanded = std::collections::HashSet::new();
        while let Some((parent, parent_born)) = frontier.pop() {
            if !expanded.insert(parent) { continue; }
            for &(pid, _) in entries.iter().filter(|(pid, p)| *p == parent && *pid != parent) {
                if record.members.len() >= STOP_RECORD_LIMIT { return record; }
                let Ok(process) = (unsafe { OpenProcess(access, false, pid) }) else { continue };
                let born = unsafe { creation_time(process) }
                    .filter(|born| *born >= parent_born && *born <= captured_at);
                if let Some(born) = born {
                    frontier.push((pid, born));
                    if seen.insert(pid) {
                        record.members.push((process.0 as isize, in_job(process)));
                        continue;
                    }
                }
                unsafe { let _ = CloseHandle(process); }
            }
        }
        record
    }
}

#[cfg(not(windows))]
impl ProcessTree {
    pub fn record_for_stop(&self, _root: Option<u32>) -> StopRecord {
        StopRecord { started: std::time::Instant::now() }
    }
}

impl StopRecord {
    #[cfg(windows)]
    pub fn settle(self, exit_wait: std::time::Duration, grace: std::time::Duration) -> StopOutcome {
        use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
        use windows::Win32::System::Threading::{TerminateProcess, WaitForSingleObject};
        let mut outcome = StopOutcome { recorded: self.members.len() as u32, ..StopOutcome::default() };
        let mut alive = Vec::new();
        let exiting = std::time::Instant::now() + exit_wait;
        for &(handle, member) in &self.members {
            let handle = HANDLE(handle as *mut std::ffi::c_void);
            let wait = if member { exiting.saturating_duration_since(std::time::Instant::now()).as_millis() as u32 } else { 0 };
            if unsafe { WaitForSingleObject(handle, wait) } == WAIT_TIMEOUT {
                outcome.survivors += 1;
                if !member { outcome.escaped += 1; }
                unsafe { let _ = TerminateProcess(handle, 1); }
                alive.push(handle);
            }
        }
        let deadline = std::time::Instant::now() + grace;
        for handle in alive {
            let left = deadline.saturating_duration_since(std::time::Instant::now()).as_millis() as u32;
            if unsafe { WaitForSingleObject(handle, left) } != WAIT_OBJECT_0 { outcome.remaining += 1; }
        }
        outcome.waited_ms = self.started.elapsed().as_millis() as u64;
        outcome
    }
    #[cfg(not(windows))]
    pub fn settle(self, _exit_wait: std::time::Duration, _grace: std::time::Duration) -> StopOutcome {
        StopOutcome { waited_ms: self.started.elapsed().as_millis() as u64, ..StopOutcome::default() }
    }
}

#[cfg(windows)]
impl Drop for StopRecord {
    fn drop(&mut self) {
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        for &(handle, _) in &self.members {
            unsafe { let _ = CloseHandle(HANDLE(handle as *mut std::ffi::c_void)); }
        }
    }
}

#[cfg(all(test, windows))]
mod accounting_tests {
    use super::*;
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};
    struct ChildGuard(Child);
    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    #[test]
    fn terminal_job_adopts_accounts_and_retires_early_children_but_not_siblings() {
        let _project = super::project_test_lock::exclusive();
        use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };
        use windows::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
        };
        let mut root = ChildGuard(
            Command::new("cmd.exe")
                .args(["/D", "/Q"])
                .creation_flags(0x0800_0000)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        );
        let sibling = ChildGuard(
            Command::new("ping.exe")
                .args(["-n", "60", "127.0.0.1"])
                .creation_flags(0x0800_0000)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        );
        project_job_assign(root.0.id());
        root.0
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"start \"\" /b ping.exe -n 60 127.0.0.1 >nul\r\n")
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let child_pid = loop {
            let mut found = None;
            unsafe {
                let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).unwrap();
                let mut entry = PROCESSENTRY32W {
                    dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                    ..Default::default()
                };
                if Process32FirstW(snapshot, &mut entry).is_ok() {
                    loop {
                        if entry.th32ParentProcessID == root.0.id() {
                            let len = entry
                                .szExeFile
                                .iter()
                                .position(|c| *c == 0)
                                .unwrap_or(entry.szExeFile.len());
                            if String::from_utf16_lossy(&entry.szExeFile[..len])
                                .eq_ignore_ascii_case("ping.exe")
                            {
                                found = Some(entry.th32ProcessID);
                                break;
                            }
                        }
                        if Process32NextW(snapshot, &mut entry).is_err() {
                            break;
                        }
                    }
                }
                let _ = CloseHandle(snapshot);
            }
            if let Some(pid) = found {
                break pid;
            }
            assert!(
                Instant::now() < deadline,
                "synthetic descendant failed to start"
            );
            std::thread::sleep(Duration::from_millis(20));
        };
        let child = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, child_pid).unwrap() };
        let tree = ProcessTree::assign(root.0.id()).unwrap();
        let usage = tree.usage_with_members(&process_inventory());
        assert!(usage.complete, "{usage:?}");
        assert!(usage.members_complete, "{usage:?}");
        assert!(usage
            .members
            .iter()
            .any(|m| m.pid == root.0.id() && m.name.eq_ignore_ascii_case("cmd.exe")));
        assert!(usage.members.iter().any(|m| m.pid == child_pid
            && m.parent_pid == root.0.id()
            && m.name.eq_ignore_ascii_case("ping.exe")));
        assert!(!usage.members.iter().any(|m| m.pid == sibling.0.id()));
        assert!(
            usage.cpu_time_100ns > 0,
            "the running shell and child must accumulate CPU time"
        );
        assert!(
            usage.read_bytes > 0,
            "the shell has consumed a command from its input pipe"
        );
        let next = tree.usage();
        assert!(next.cpu_time_100ns >= usage.cpu_time_100ns);
        assert!(next.read_bytes >= usage.read_bytes && next.write_bytes >= usage.write_bytes);
        assert!(
            usage.process_count >= 2,
            "root and early child must both be counted: {usage:?}"
        );
        assert!(usage.private_bytes > 0 && usage.working_set_bytes > 0);
        assert!(usage.peak_private_bytes >= usage.private_bytes);
        tree.terminate();
        assert!(
            tree.wait_empty(Duration::from_secs(4)),
            "job descendants still running"
        );
        assert_eq!(tree.usage().process_count, 0);
        unsafe {
            assert_eq!(WaitForSingleObject(child, 4000), WAIT_OBJECT_0);
            let _ = CloseHandle(child);
        }
        let sibling = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, sibling.0.id()).unwrap() };
        unsafe {
            assert_ne!(
                WaitForSingleObject(sibling, 0),
                WAIT_OBJECT_0,
                "another terminal's process was terminated"
            );
            let _ = CloseHandle(sibling);
        }
    }

    #[test]
    fn a_stop_record_counts_and_ends_descendants_the_job_never_held_but_spares_siblings() {
        use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
        let quiet = |exe: &str, args: &[&str]| {
            Command::new(exe).args(args).creation_flags(0x0800_0000)
                .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap()
        };
        let member = ChildGuard(quiet("ping.exe", &["-n", "60", "127.0.0.1"]));
        let tree = ProcessTree::assign(member.0.id()).unwrap();
        let mut root = ChildGuard(
            Command::new("cmd.exe").args(["/D", "/Q"]).creation_flags(0x0800_0000)
                .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap(),
        );
        let sibling = ChildGuard(quiet("ping.exe", &["-n", "60", "127.0.0.1"]));
        root.0.stdin.as_mut().unwrap().write_all(b"ping -n 60 127.0.0.1 >nul\r\n").unwrap();
        let deadline = Instant::now() + Duration::from_secs(8);
        let child_pid = loop {
            if let Some(child) = process_inventory().values()
                .find(|p| p.parent_pid == root.0.id() && p.name.eq_ignore_ascii_case("ping.exe")) { break child.pid; }
            assert!(Instant::now() < deadline, "the escaped descendant did not start");
            std::thread::sleep(Duration::from_millis(20));
        };
        let child = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, child_pid).unwrap() };
        let record = tree.record_for_stop(Some(root.0.id()));
        tree.terminate();
        assert!(tree.wait_empty(Duration::from_secs(4)), "the job's own member must end with the job");
        let outcome = record.settle(Duration::from_millis(500), Duration::from_secs(3));
        assert!(outcome.recorded >= 3, "{outcome:?}");
        assert!(outcome.survivors >= 2 && outcome.survivors == outcome.escaped, "{outcome:?}");
        assert_eq!(outcome.remaining, 0, "{outcome:?}");
        unsafe {
            assert_eq!(WaitForSingleObject(child, 4000), WAIT_OBJECT_0, "the escaped grandchild survived the stop");
            let _ = CloseHandle(child);
        }
        let deadline = Instant::now() + Duration::from_secs(4);
        while root.0.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "the escaped root survived the stop");
            std::thread::sleep(Duration::from_millis(20));
        }
        let sibling = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, sibling.0.id()).unwrap() };
        unsafe {
            assert_ne!(WaitForSingleObject(sibling, 0), WAIT_OBJECT_0, "a process outside the stopped tree was ended");
            let _ = CloseHandle(sibling);
        }
        let again = tree.record_for_stop(None).settle(Duration::ZERO, Duration::ZERO);
        assert_eq!((again.recorded, again.survivors), (0, 0));
    }
}

#[cfg(test)]
mod diagnostics_tests {
    use super::*;

    #[test]
    fn process_names_exclude_paths_controls_and_large_payloads() {
        assert_eq!(
            diagnostic_process_name("C:\\private\\node.exe\n"),
            "node.exe"
        );
        assert_eq!(diagnostic_process_name("/private/python"), "python");
        assert_eq!(diagnostic_process_name(&"x".repeat(1000)).len(), 128);
    }

    #[test]
    fn member_inventory_limit_does_not_reduce_true_job_count() {
        let inventory: std::collections::HashMap<_, _> = (1..=200)
            .map(|pid| {
                (
                    pid,
                    ProcessMember {
                        pid,
                        parent_pid: 0,
                        name: "helper.exe".into(),
                    },
                )
            })
            .collect();
        let ids: Vec<_> = (1..=200usize).collect();
        let mut usage = TreeUsage {
            process_count: 200,
            ..Default::default()
        };
        attach_members(&mut usage, &ids, &inventory);
        assert_eq!(usage.members.len(), 128);
        assert_eq!(usage.process_count, 200);
        assert!(!usage.members_complete);
        let mut usage = TreeUsage {
            process_count: 2,
            ..Default::default()
        };
        attach_members(&mut usage, &[1, 201], &inventory);
        assert_eq!(usage.members.len(), 1);
        assert!(!usage.members_complete);
    }
}

/// Tests share one process-wide project. A test that only runs terminals in it holds a shared
/// token; a test that closes or replaces the project holds the exclusive one, so it never pulls
/// the project out from under another test. The holder of the exclusive token may also take shared
/// ones on its own thread.
#[cfg(test)]
pub(crate) mod project_test_lock {
    use std::sync::{Condvar, Mutex};
    use std::thread::ThreadId;

    #[derive(Default)]
    struct State { shared: usize, exclusive: Option<ThreadId> }
    static STATE: Mutex<State> = Mutex::new(State { shared: 0, exclusive: None });
    static CHANGED: Condvar = Condvar::new();

    pub(crate) struct Shared(bool);
    pub(crate) struct Exclusive;

    pub(crate) fn shared() -> Shared {
        let me = std::thread::current().id();
        let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
        if state.exclusive == Some(me) { return Shared(false); }
        while state.exclusive.is_some() { state = CHANGED.wait(state).unwrap_or_else(|e| e.into_inner()); }
        state.shared += 1;
        Shared(true)
    }

    pub(crate) fn exclusive() -> Exclusive {
        let me = std::thread::current().id();
        let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
        while state.exclusive.is_some() || state.shared > 0 { state = CHANGED.wait(state).unwrap_or_else(|e| e.into_inner()); }
        state.exclusive = Some(me);
        Exclusive
    }

    impl Drop for Shared {
        fn drop(&mut self) {
            if !self.0 { return; }
            let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
            state.shared -= 1;
            CHANGED.notify_all();
        }
    }

    impl Drop for Exclusive {
        fn drop(&mut self) {
            let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
            state.exclusive = None;
            CHANGED.notify_all();
        }
    }
}