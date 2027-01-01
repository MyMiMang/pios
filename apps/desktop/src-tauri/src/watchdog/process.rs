use super::private::{check, ensure};
use std::{fs::OpenOptions, io, os::{fd::AsRawFd, unix::{ffi::OsStrExt, fs::OpenOptionsExt}}, path::Path, thread, time::{Duration, Instant}};

// Darwin proc_bsdinfo, PROC_PIDTBSDINFO=3. Keep the start timestamp for every signal.
#[repr(C)]
#[derive(Default)]
struct BsdInfo { fields: [u32;12], comm: [u8;16], name: [u8;32], extra: [u32;6], sec: u64, usec: u64 }
#[repr(C)]
struct Range {
    start: i64, len: i64, pid: i32, kind: i16, whence: i16
}
unsafe extern "C" {
    fn proc_pidpath(pid: i32, out: *mut u8, len: u32) -> i32;
    fn proc_pidinfo(pid: i32, flavor: i32, arg: u64, out: *mut BsdInfo, len: i32) -> i32;
    fn kill(pid: i32, signal: i32) -> i32;
    fn fcntl(fd: i32, cmd: i32, ...) -> i32;
    fn geteuid() -> u32;
}

fn exists(pid: i32) -> io::Result<bool> {
    ensure(pid>1 && pid != std::process::id() as i32, "unsafe_pid")?;
    if unsafe {
        kill(pid, 0)
    } == 0 {
        return Ok(true)
    }
    let err = io::Error::last_os_error();
    if err.raw_os_error() == Some(3) {
        Ok(false)
    } else {
        Err(err)
    }
}

fn identity(pid: i32, path: &Path) -> io::Result<Option<u64>> {
    if !exists(pid)? {
        return Ok(None)
    }
    let mut info = BsdInfo::default();
    let size = size_of::<BsdInfo>() as i32;
    let mut buf = [0u8;4096];
    // SAFETY: both Darwin calls receive the exact writable buffer lengths, no borrowed pointers escape.
    let (n, len) = unsafe {(proc_pidinfo(pid, 3, 0, &mut info, size), proc_pidpath(pid, buf.as_mut_ptr(), 4096))
    };
    if n == size && info.fields[1] == 5 || !exists(pid)? {
        return Ok(None)
    }
    ensure(n == size && info.fields[3] == pid as u32 && info.fields[5] == unsafe {
        geteuid()
    } && len>0 && len <= 4096 && path.as_os_str().as_bytes() == &buf[..len as usize], "process_identity")?;
    Ok(Some(info.sec*1_000_000+info.usec))
}

pub fn live(pid: i32, path: &Path, since: u64) -> io::Result<bool> {
    Ok(identity(pid, path)?.is_some_and(|start|start/1000 <= since))
}

pub fn stop(pid: i32, path: &Path, since: u64, exact: Option<u64>, grace: u64) -> io::Result<()> {
    let Some(start) = identity(pid, path)? else {
        return Ok(())
    };
    ensure(start/1000 <= since && exact.is_none_or(|t|t == start/1000), "reused_pid")?;
    for (signal, seconds) in [(15, grace), (9, 4), (0, 3)] {
        let end = Instant::now()+Duration::from_secs(seconds);
        loop {
            match identity(pid, path) {
                Ok(Some(current)) if current == start => (),
                Ok(_) => return Ok(()),
                // During exit Darwin may lose proc_pidpath before the parent reaps.
                // Wait without signalling. A failed recheck never authorizes a signal.
                Err(_) if signal != 15 && Instant::now() < end => (),
                Err(error) => return Err(error),
            }
            if Instant::now() >= end {
                break
            }
            thread::sleep(Duration::from_millis(80));
        }
        if signal == 0 {
            break
        }
        // Signal only after an immediate executable, user and PID birth-time recheck.
        if identity(pid, path)? != Some(start) {
            return Ok(())
        }
        if unsafe {
            kill(pid, signal)
        } != 0 && exists(pid)? {
            return Err(io::Error::last_os_error())
        }
    }
    Err(io::Error::other("exit_timeout"))
}
// F_GETLK checks SQLite's POSIX byte-range locks; flock alone cannot see these.
pub fn writer_free(root: &Path) -> io::Result<bool> {
    let path = root.join("writer.lock");
    check(&path.symlink_metadata()?)?;
    let f = OpenOptions::new().read(true).write(true).custom_flags(0x100|4).open(path)?;
    check(&f.metadata()?)?;
    let mut range = Range {
        start: 0, len: 0, pid: 0, kind: 3, whence: 0
    };
    if unsafe {
        fcntl(f.as_raw_fd(), 7, &mut range as *mut Range)
    }<0 {
        return Err(io::Error::last_os_error())
    }
    Ok(range.kind == 2)
}

pub fn wait_writer(root: &Path) -> io::Result<()> {
    for _ in 0..80 {
        if writer_free(root)? {
            return Ok(())
        } thread::sleep(Duration::from_millis(100));
    }
    Err(io::Error::other("writer_busy"))
}

#[test]
fn verifies_child_path_and_birth_before_stop() -> io::Result<()> {
    let exe = Path::new("/bin/sleep").canonicalize()?;
    let mut child = std::process::Command::new(&exe).arg("10").spawn()?;
    let pid = child.id() as i32;
    let reaper = thread::spawn(move || child.wait());
    let result = (|| -> io::Result<()> {
        let now = super::private::now();
        assert!(stop(pid, Path::new("/wrong"), now, None, 0).is_err());
        assert!(stop(pid, &exe, now, Some(0), 0).is_err());
        assert!(live(pid, &exe, now)?);
        stop(pid, &exe, now, None, 0)
    })();
    let status = reaper.join().unwrap()?;
    assert!(!status.success(), "child should have stopped before normal exit: {result:?}");
    result
}
