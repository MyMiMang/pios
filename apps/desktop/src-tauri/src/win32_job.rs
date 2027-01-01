use std::{ffi::c_void, os::windows::io::AsRawHandle, process::Child};

#[repr(C)]
#[derive(Default)]
struct BasicLimits {
    process_time: i64, job_time: i64, flags: u32,
    min_working_set: usize, max_working_set: usize, active_processes: u32,
    affinity: usize, priority: u32, scheduling: u32,
}
#[repr(C)]
#[derive(Default)]
struct ExtendedLimits {
    basic: BasicLimits,
    io_counters: [u64; 6],
    process_memory: usize, job_memory: usize, peak_process: usize, peak_job: usize,
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> isize;
    fn SetInformationJobObject(job: isize, class: i32, info: *const ExtendedLimits, size: u32) -> i32;
    fn AssignProcessToJobObject(job: isize, process: isize) -> i32;
    fn CloseHandle(handle: isize) -> i32;
}

// Owned, non-inheritable handle. isize is Send; the last close tears down the process tree.
pub struct Job(isize);
impl Drop for Job {
    fn drop(&mut self) { unsafe { CloseHandle(self.0); } }
}
impl Job {
    pub fn attach(child: &Child) -> Option<Self> {
        const EXTENDED_LIMIT_INFORMATION: i32 = 9;
        const KILL_ON_JOB_CLOSE: u32 = 0x2000;
        let limits = ExtendedLimits {
            basic: BasicLimits { flags: KILL_ON_JOB_CLOSE, ..Default::default() },
            ..Default::default()
        };
        // The process handle is borrowed for this call only. A restricted enclosing job may reject assignment.
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle == 0 { return None; }
            let job = Job(handle);
            if SetInformationJobObject(handle, EXTENDED_LIMIT_INFORMATION, &limits, std::mem::size_of::<ExtendedLimits>() as u32) == 0
                || AssignProcessToJobObject(handle, child.as_raw_handle() as isize) == 0 { return None; }
            Some(job)
        }
    }
}

pub fn configure_helper(cmd: &mut std::process::Command) {
    use std::os::windows::fs::MetadataExt;
    let Ok(exe) = std::env::current_exe() else { return; };
    let path = crate::sidecar::normalize_runtime_dir(&exe).with_file_name("pios_watchdog.exe");
    if path.symlink_metadata().is_ok_and(|m| m.is_file() && m.file_attributes() & 0x400 == 0) {
        cmd.env("PIOS_WIN_ACL_HELPER", path);
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{os::windows::process::CommandExt, process::{Command, Stdio}, thread, time::{Duration, Instant}};

    #[test]
    fn extended_limits_abi_and_kill_on_job_close() {
        assert_eq!(std::mem::size_of::<ExtendedLimits>(), if cfg!(target_pointer_width = "64") { 144 } else { 112 });
        let mut child = Command::new("cmd.exe")
            .args(["/C", "ping -n 30 127.0.0.1 >nul"])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .creation_flags(0x08000000)
            .spawn().expect("spawn sleep child");
        let job = Job::attach(&child).expect("attach child to Win32 job object");
        drop(job);
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if child.try_wait().expect("poll child").is_some() { return; }
            thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
        panic!("child survived Job drop");
    }
}
