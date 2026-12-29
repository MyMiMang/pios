use std::{
    ffi::OsStr,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, Arc, Mutex},
    thread::{self, JoinHandle},
    time::Duration,
};

#[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64"))))]
#[path = "sidecar_log_unix.rs"]
mod unix;

const SIGNATURES: &str = include_str!("../../../../packages/platform/src/hard-guard/signatures.json");
#[cfg(any(test, target_os = "macos", all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64"))))]
const LIMIT: usize = 1024 * 1024;
#[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64"))))]
const SLOTS: usize = 3;
const INTERVAL: Duration = Duration::from_secs(1);

#[derive(Clone, Default)]
pub struct Stop(Arc<AtomicBool>);
impl Stop {
    pub fn finish(&self) { self.0.store(true, Ordering::Release); }
    fn finished(&self) -> bool { self.0.load(Ordering::Acquire) }
}

pub fn drain(mut pipe: impl Read, mut received: impl FnMut(usize)) {
    let mut buf = [0; 8192];
    loop {
        match pipe.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => received(n),
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

#[cfg(unix)]
pub fn pipe_thread<P: Read + std::os::fd::AsRawFd + Send + 'static>(
    pipe: P, stop: Stop, run: impl FnOnce(impl_read::Pipe<P>) + Send + 'static,
) -> Result<JoinHandle<()>, &'static str> {
    let pipe = impl_read::Pipe::new(pipe, stop).map_err(|_| "unavailable")?;
    thread::Builder::new().spawn(move || run(pipe)).map_err(|_| "unavailable")
}

#[cfg(windows)]
pub fn pipe_thread<P: Read + std::os::windows::io::AsRawHandle + Send + 'static>(
    pipe: P, stop: Stop, run: impl FnOnce(impl_read::Pipe<P>) + Send + 'static,
) -> Result<JoinHandle<()>, &'static str> {
    thread::Builder::new().spawn(move || run(impl_read::Pipe::new(pipe, stop))).map_err(|_| "unavailable")
}

mod impl_read {
    use super::*;
    pub struct Pipe<P>(P, Stop);

    #[cfg(unix)]
    impl<P: std::os::fd::AsRawFd> Pipe<P> {
        pub fn new(pipe: P, stop: Stop) -> io::Result<Self> {
            unsafe extern "C" { fn fcntl(fd: i32, command: i32, ...) -> i32; }
            const GET: i32 = 3;
            const SET: i32 = 4;
            #[cfg(target_os = "macos")]
            const NONBLOCK: i32 = 4;
            #[cfg(not(target_os = "macos"))]
            const NONBLOCK: i32 = 0o4000;
            let fd = pipe.as_raw_fd();
            // SAFETY: fixed fcntl operations on our owned pipe endpoint.
            let flags = unsafe { fcntl(fd, GET) };
            if flags == -1 || unsafe { fcntl(fd, SET, flags | NONBLOCK) } == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(pipe, stop))
        }
    }

    #[cfg(unix)]
    impl<P: Read> Read for Pipe<P> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            while !self.1.finished() {
                match self.0.read(buf) {
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(10)),
                    result => return result,
                }
            }
            Ok(0)
        }
    }

    #[cfg(windows)]
    impl<P> Pipe<P> {
        pub fn new(pipe: P, stop: Stop) -> Self { Self(pipe, stop) }
    }

    #[cfg(windows)]
    impl<P: Read + std::os::windows::io::AsRawHandle> Read for Pipe<P> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            use std::{ffi::c_void, ptr::null_mut};
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn PeekNamedPipe(handle: *mut c_void, buffer: *mut c_void, size: u32,
                    read: *mut u32, available: *mut u32, remaining: *mut u32) -> i32;
            }
            while !self.1.finished() && !buf.is_empty() {
                let mut available = 0;
                // SAFETY: sole reader, owned synchronous pipe, valid out parameter.
                if unsafe { PeekNamedPipe(self.0.as_raw_handle(), null_mut(), 0, null_mut(), &mut available, null_mut()) } == 0 {
                    let err = io::Error::last_os_error();
                    return if err.raw_os_error() == Some(109) { Ok(0) } else { Err(err) };
                }
                if available != 0 {
                    let count = buf.len().min(available as usize);
                    return self.0.read(&mut buf[..count]);
                }
                thread::sleep(Duration::from_millis(10));
            }
            Ok(0)
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct LogTarget {
    root: PathBuf,
    instance: String,
}

impl LogTarget {
    pub fn production(instance: &str) -> Option<Self> {
        let product = crate::protocol::product();
        let root = if cfg!(target_os = "macos") {
            clean_base(&std::env::var_os("HOME")?)?.join("Library/Application Support").join(product.product_name)
        } else if cfg!(target_os = "linux") {
            let base = match std::env::var_os("XDG_DATA_HOME").filter(|value| !value.is_empty()) {
                Some(value) => clean_base(&value)?,
                None => clean_base(&std::env::var_os("HOME")?)?.join(".local/share"),
            };
            base.join(product.product_id)
        } else {
            return None;
        };
        Some(Self { root, instance: instance.to_owned() })
    }
}

fn foreign_component(key: &str, signatures: &[String]) -> bool {
    let component = key.trim_start_matches('.');
    signatures.iter().any(|signature| {
        let signature = signature.to_ascii_lowercase();
        // Literal signatures cover embedded names. Environment and reverse-DNS entries also
        // identify whole namespaces, including names with an unlisted suffix.
        key.contains(&signature)
            || signature.strip_suffix('_').and_then(|stem| component.strip_prefix(stem))
                .is_some_and(|rest| rest.starts_with(['-', '.']))
            || signature.rsplit_once('.').filter(|(namespace, _)| namespace.contains('.'))
                .and_then(|(namespace, _)| component.strip_prefix(namespace))
                .is_some_and(|rest| rest.starts_with('.'))
    })
}

fn clean_base(base: &OsStr) -> Option<PathBuf> {
    // Narrower than the TS hard guard: reject any path that needs Unicode folding.
    let text = base.to_str()?;
    let path = Path::new(base);
    if !path.is_absolute() || !text.is_ascii() || text.starts_with("//") { return None; }
    let signatures: Vec<String> = serde_json::from_str(SIGNATURES).ok()?;
    for part in text.split('/').filter(|s| !s.is_empty()) {
        if part.bytes().any(|b| b.is_ascii_control() || b == b'\\') { return None; }
        let key = part.trim_end().trim_end_matches('.').to_ascii_lowercase();
        if key.is_empty() || part == "." || part == ".." || foreign_component(&key, &signatures)
            || [".env.", "id_rsa", "id_ed25519", "id_ecdsa"].iter().any(|prefix| key.starts_with(prefix))
            || [".app", ".pem", ".pfx", ".p12", ".key", ".json", ".yaml", ".yml", ".toml"].iter().any(|suffix| key.ends_with(suffix))
            || matches!(key.as_str(), ".git" | ".credentials" | ".pki" | "keyrings" | ".vault-token"
                | "known_hosts" | ".bashrc" | ".bash_profile" | ".profile" | ".zshrc" | ".zprofile" | "launchagents"
                | "launchdaemons" | ".ssh" | ".gnupg" | ".aws" | ".azure" | ".kube" | ".docker" | ".npmrc"
                | ".netrc" | ".git-credentials" | ".config" | ".password-store" | "keychains" | "credentials"
                | ".codex" | ".claude" | ".gemini" | ".pi" | ".env" | ".secrets" | "login data" | "cookies") {
            return None;
        }
    }
    Some(path.to_owned())
}

#[derive(Default)]
struct Shared {
    bytes: AtomicUsize,
    target: Mutex<Option<LogTarget>>,
    stop: Stop,
}

pub struct Diagnostics(Option<Arc<Shared>>);
pub struct Sink(Option<Arc<Shared>>);

impl Diagnostics {
    pub fn start() -> Self {
        let shared = Arc::new(Shared::default());
        let worker = Arc::clone(&shared);
        if thread::Builder::new().spawn(move || run(worker)).is_ok() { Self(Some(shared)) } else { Self(None) }
    }

    #[cfg(test)]
    pub fn disabled() -> Self { Self(None) }

    pub fn sink(&self) -> Sink { Sink(self.0.clone()) }

    pub fn bind(&self, target: Option<LogTarget>) {
        if let Some(state) = &self.0 {
            if let Ok(mut current) = state.target.lock() { *current = target; }
        }
    }
}

impl Drop for Diagnostics {
    fn drop(&mut self) {
        if let Some(state) = &self.0 { state.stop.finish(); }
    }
}

impl Sink {
    pub fn record(&self, bytes: usize) {
        if let Some(state) = &self.0 {
            let _ = state.bytes.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| Some(n.saturating_add(bytes)));
        }
    }
}

fn run(state: Arc<Shared>) {
    let mut target = None;
    let mut log = None;
    while !state.stop.finished() {
        thread::sleep(INTERVAL);
        let current = state.target.lock().ok().and_then(|v| v.clone());
        if target != current {
            log = current.as_ref().and_then(Log::open);
            target = current;
        }
        if target.is_none() { continue; }
        let count = state.bytes.swap(0, Ordering::Relaxed);
        if let Some(writer) = log.as_mut() {
            if count != 0 && writer.record(count).is_err() { log = None; }
        }
    }
}

#[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64"))))]
struct Log(unix::Slots);
#[cfg(not(any(target_os = "macos", all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64")))))]
struct Log;

impl Log {
    fn open(target: &LogTarget) -> Option<Self> {
        #[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64"))))]
        { unix::Slots::open(target).ok().map(Self) }
        #[cfg(not(any(target_os = "macos", all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64")))))]
        { let _ = target; None }
    }

    fn record(&mut self, bytes: usize) -> io::Result<()> {
        #[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64"))))]
        {
            use std::time::{SystemTime, UNIX_EPOCH};
            let epoch = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
            self.0.append(format!("{epoch} stderr bytes={bytes}\n").as_bytes())
        }
        #[cfg(not(any(target_os = "macos", all(target_os = "linux", any(target_arch = "aarch64", target_arch = "x86_64")))))]
        { let _ = bytes; Ok(()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn count_only_drains_large_binary_stream_with_no_log() {
        let input = vec![0xff; 2 * LIMIT + 123];
        let mut count = 0;
        let sink = Diagnostics::disabled().sink();
        drain(input.as_slice(), |n| { sink.record(n); count += n; });
        assert_eq!(count, input.len());
    }

    #[test]
    fn unsafe_log_base_is_rejected_lexically() {
        for path in ["relative", "/safe/../tmp", "/safe/./tmp", "/safe/.ssh", "/safe/非ASCII", "/tmp/test\\name"] {
            assert!(clean_base(OsStr::new(path)).is_none(), "{path}");
        }
        let signatures: Vec<String> = serde_json::from_str(SIGNATURES).unwrap();
        for signature in signatures.iter().filter(|name| !name.contains('/')) {
            let path = format!("/safe/copy-{}-backup", signature.to_ascii_uppercase());
            assert!(clean_base(OsStr::new(&path)).is_none(), "{path}");
        }
        let stem = signatures.iter().find_map(|name| name.strip_suffix('_')).unwrap();
        let namespace = signatures.iter().filter_map(|name| name.rsplit_once('.'))
            .find(|(namespace, _)| namespace.contains('.')).unwrap().0;
        for path in [format!("/safe/.{stem}-fixture"), format!("/safe/{stem}.fixture"), format!("/safe/{namespace}.fixture")] {
            assert!(clean_base(OsStr::new(&path)).is_none(), "{path}");
        }
        #[cfg(unix)]
        assert!(clean_base(OsStr::new("/Users/test_user")).is_some());
        #[cfg(windows)]
        assert!(clean_base(OsStr::new("/Users/test_user")).is_none());
    }
}
