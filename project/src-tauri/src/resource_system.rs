use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SystemSample {
    pub physical_total_bytes: u64,
    pub physical_available_bytes: u64,
    pub commit_used_bytes: u64,
    pub commit_limit_bytes: u64,
    pub commit_headroom_bytes: u64,
    pub cpu_percent: Option<f64>,
    pub logical_cpus: usize,
    pub valid: bool,
    pub sampled_at: i64,
}

#[derive(Default)]
pub struct Sampler {
    previous_cpu: Option<(u64, u64)>,
    cpu_at: i64,
    cpu_percent: Option<f64>,
}

impl Sampler {
    pub fn sample(&mut self) -> SystemSample {
        let mut sample = SystemSample {
            sampled_at: crate::core::now_ms(),
            logical_cpus: std::thread::available_parallelism()
                .map(usize::from)
                .unwrap_or(1),
            ..Default::default()
        };
        #[cfg(windows)]
        unsafe {
            use windows::Win32::Foundation::FILETIME;
            use windows::Win32::System::ProcessStatus::{
                GetPerformanceInfo, PERFORMANCE_INFORMATION,
            };
            use windows::Win32::System::Threading::GetSystemTimes;
            let mut info = PERFORMANCE_INFORMATION::default();
            info.cb = std::mem::size_of_val(&info) as u32;
            if GetPerformanceInfo(
                &mut info,
                std::mem::size_of::<PERFORMANCE_INFORMATION>() as u32,
            )
            .is_ok()
            {
                let bytes = |pages: usize| (pages as u64).saturating_mul(info.PageSize as u64);
                sample.physical_total_bytes = bytes(info.PhysicalTotal);
                sample.physical_available_bytes = bytes(info.PhysicalAvailable);
                sample.commit_used_bytes = bytes(info.CommitTotal);
                sample.commit_limit_bytes = bytes(info.CommitLimit);
                sample.commit_headroom_bytes = sample
                    .commit_limit_bytes
                    .saturating_sub(sample.commit_used_bytes);
                sample.valid = info.PageSize > 0 && info.CommitLimit > 0 && info.PhysicalTotal > 0;
            }
            let (mut idle, mut kernel, mut user) = (
                FILETIME::default(),
                FILETIME::default(),
                FILETIME::default(),
            );
            if sample.sampled_at.saturating_sub(self.cpu_at) >= 500
                && GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).is_ok()
            {
                let ticks =
                    |f: FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
                let total = ticks(kernel).saturating_add(ticks(user));
                let idle = ticks(idle);
                if let Some((old_idle, old_total)) = self.previous_cpu {
                    let elapsed = total.saturating_sub(old_total);
                    if elapsed > 0 {
                        sample.cpu_percent = Some(
                            (100.0 * (1.0 - idle.saturating_sub(old_idle) as f64 / elapsed as f64))
                                .clamp(0.0, 100.0),
                        );
                    }
                }
                self.previous_cpu = Some((idle, total));
                self.cpu_at = sample.sampled_at;
                if sample.cpu_percent.is_some() {
                    self.cpu_percent = sample.cpu_percent;
                }
            }
        }
        #[cfg(target_os = "linux")]
        {
            if let Ok(text) = std::fs::read_to_string("/proc/meminfo") {
                let get = |key: &str| {
                    text.lines()
                        .find_map(|line| {
                            let (name, rest) = line.split_once(':')?;
                            if name != key {
                                return None;
                            }
                            rest.split_whitespace()
                                .next()?
                                .parse::<u64>()
                                .ok()
                                .map(|n| n.saturating_mul(1024))
                        })
                        .unwrap_or(0)
                };
                sample.physical_total_bytes = get("MemTotal");
                sample.physical_available_bytes = get("MemAvailable");
                sample.commit_limit_bytes = get("CommitLimit");
                sample.commit_used_bytes = get("Committed_AS");
                sample.commit_headroom_bytes = sample
                    .commit_limit_bytes
                    .saturating_sub(sample.commit_used_bytes)
                    .min(
                        sample
                            .physical_available_bytes
                            .saturating_add(get("SwapFree")),
                    );
                sample.valid = sample.physical_total_bytes > 0 && sample.commit_limit_bytes > 0;
            }
        }
        if sample.cpu_percent.is_none() {
            sample.cpu_percent = self.cpu_percent;
        }
        sample
    }
}

pub fn process_memory(pid: u32) -> Option<(u64, u64)> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::ProcessStatus::{
            GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
        };
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut mem = PROCESS_MEMORY_COUNTERS_EX::default();
        mem.cb = std::mem::size_of_val(&mem) as u32;
        let result = GetProcessMemoryInfo(
            handle,
            &mut mem as *mut _ as *mut PROCESS_MEMORY_COUNTERS,
            mem.cb,
        );
        let _ = CloseHandle(handle);
        result.ok()?;
        return Some((mem.PrivateUsage as u64, mem.WorkingSetSize as u64));
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        None
    }
}

pub fn app_memory() -> (Option<u64>, Option<u64>, Option<u64>) {
    let shell = process_memory(std::process::id()).map(|m| m.0);
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return (shell, None, None);
        };
        let mut entry = PROCESSENTRY32W::default();
        entry.dwSize = std::mem::size_of_val(&entry) as u32;
        let mut rows = Vec::new();
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more && rows.len() < 32768 {
            let end = entry
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(entry.szExeFile.len());
            let webview = String::from_utf16_lossy(&entry.szExeFile[..end])
                .eq_ignore_ascii_case("msedgewebview2.exe");
            rows.push((entry.th32ProcessID, entry.th32ParentProcessID, webview));
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        let mut members = std::collections::HashSet::from([std::process::id()]);
        loop {
            let before = members.len();
            for (pid, parent, _) in &rows {
                if members.contains(parent) {
                    members.insert(*pid);
                }
            }
            if before == members.len() {
                break;
            }
        }
        let mut total = 0u64;
        let mut renderer = 0u64;
        let mut complete = true;
        for (pid, _, webview) in rows {
            if !members.contains(&pid) {
                continue;
            }
            if let Some((private, _)) = process_memory(pid) {
                total = total.saturating_add(private);
                if webview {
                    renderer = renderer.saturating_add(private);
                }
            } else {
                complete = false;
            }
        }
        let job = crate::lifetime::app_tree_usage();
        return (
            shell,
            Some(renderer),
            if job.complete {
                Some(job.private_bytes)
            } else {
                complete.then_some(total)
            },
        );
    }
    #[cfg(not(windows))]
    {
        (shell, None, None)
    }
}

pub fn storage_snapshot() -> serde_json::Value {
    use serde_json::json;
    static CACHE: std::sync::Mutex<Option<(std::time::Instant, serde_json::Value)>> =
        std::sync::Mutex::new(None);
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, value)) = cache.as_ref().filter(|(at, _)| at.elapsed().as_secs() < 30) {
        let _ = at;
        return value.clone();
    }
    let mut available = 0u64;
    let mut total = 0u64;
    #[cfg(windows)]
    unsafe {
        use std::os::windows::ffi::OsStrExt;
        let mut path = crate::core::user_data_path();
        while !path.exists() && path.pop() {}
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let _ = windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            windows::core::PCWSTR(wide.as_ptr()),
            Some(&mut available),
            Some(&mut total),
            None,
        );
    }
    let low = (total / 100 * 2).clamp(1024 * 1024 * 1024, 8 * 1024 * 1024 * 1024);
    let level = if total == 0 {
        "unknown"
    } else if available < 256 * 1024 * 1024 {
        "critical"
    } else if available < low {
        "low"
    } else {
        "normal"
    };
    let value = json!({"availableBytes":available,"totalBytes":total,"level":level,"pathLabel":"App data drive","sampledAt":crate::core::now_ms()});
    *cache = Some((std::time::Instant::now(), value.clone()));
    value
}

#[cfg(all(test, windows))]
mod live_tests {
    #[test]
    fn live_windows_commit_sample_and_idle_sampling_cost() {
        let mut sampler = super::Sampler::default();
        let start = std::time::Instant::now();
        let mut last = super::SystemSample::default();
        for _ in 0..10 {
            last = sampler.sample();
            assert!(last.valid);
            assert!(last.physical_available_bytes <= last.physical_total_bytes);
            assert_eq!(
                last.commit_headroom_bytes,
                last.commit_limit_bytes
                    .saturating_sub(last.commit_used_bytes)
            );
        }
        println!("Windows sample: physical={} MiB available={} MiB commit={}/{} MiB; ten samples {:.3} ms",last.physical_total_bytes/1048576,last.physical_available_bytes/1048576,last.commit_used_bytes/1048576,last.commit_limit_bytes/1048576,start.elapsed().as_secs_f64()*1000.0);
        let storage = super::storage_snapshot();
        assert!(storage["totalBytes"].as_u64().unwrap() > 0);
    }
}
