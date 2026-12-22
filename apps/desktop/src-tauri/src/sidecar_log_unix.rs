use super::{LogTarget, LIMIT, SLOTS};
use crate::protocol;
use std::{
    ffi::{c_char, c_int, CString, OsStr},
    fs::{File, Metadata},
    io::{self, Read, Seek, SeekFrom, Write},
    os::{fd::{AsRawFd, FromRawFd}, unix::{ffi::OsStrExt, fs::MetadataExt}},
    path::Component,
};

#[cfg(target_os = "macos")]
const FLAGS: c_int = 0x01000104; // O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const FLAGS: c_int = 0x80000 | 0x20000 | 0x800; // O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK
#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
const FLAGS: c_int = 0x80000 | 0x8000 | 0x800;
#[cfg(target_os = "macos")]
const DIRECTORY: c_int = 0x00100000;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const DIRECTORY: c_int = 0x10000;
#[cfg(all(target_os = "linux", target_arch = "aarch64"))]
const DIRECTORY: c_int = 0x4000;
#[cfg(target_os = "macos")]
const CREATE_EXCLUSIVE: c_int = 0x0a00;
#[cfg(target_os = "linux")]
const CREATE_EXCLUSIVE: c_int = 0o300;
const WRITE: c_int = 1;
const READ_WRITE: c_int = 2;
const NAMES: [&str; SLOTS] = ["sidecar-stderr.0.log", "sidecar-stderr.1.log", "sidecar-stderr.2.log"];

unsafe extern "C" {
    fn getuid() -> u32;
    fn openat(dirfd: c_int, name: *const c_char, flags: c_int, ...) -> c_int;
    fn mkdirat(dirfd: c_int, name: *const c_char, mode: u32) -> c_int;
    fn flock(fd: c_int, op: c_int) -> c_int;
}

fn unsafe_path() -> io::Error { io::Error::from(io::ErrorKind::PermissionDenied) }

fn name(part: &OsStr) -> io::Result<CString> {
    CString::new(part.as_bytes()).map_err(|_| unsafe_path())
}

fn open(dir: &File, part: &OsStr, mode: c_int) -> io::Result<File> {
    let name = name(part)?;
    // SAFETY: descriptor and NUL-terminated basename are valid; an exclusive create uses 0600.
    let fd = unsafe { openat(dir.as_raw_fd(), name.as_ptr(), FLAGS | mode, 0o600 as c_int) };
    if fd < 0 { return Err(io::Error::last_os_error()); }
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn directory(dir: &File, part: &OsStr, create: bool) -> io::Result<File> {
    match open(dir, part, DIRECTORY) {
        Err(err) if create && err.kind() == io::ErrorKind::NotFound => {
            let basename = name(part)?;
            // SAFETY: creation is relative to the checked parent, using a fixed private mode.
            if unsafe { mkdirat(dir.as_raw_fd(), basename.as_ptr(), 0o700) } == -1 {
                let err = io::Error::last_os_error();
                if err.kind() != io::ErrorKind::AlreadyExists { return Err(err); }
            }
            open(dir, part, DIRECTORY)
        }
        result => result,
    }
}

// No path-based chmod, truncation, rename, or unlink. Every opened descriptor is
// tied to its checked inode; reopening a name is used only to confirm its identity.
fn same(left: &Metadata, right: &Metadata) -> bool {
    left.dev() == right.dev() && left.ino() == right.ino()
}

fn check(file: &File, class: Class) -> io::Result<Metadata> {
    let st = file.metadata()?;
    let uid = unsafe { getuid() };
    let owner = st.uid() == uid;
    let valid = match class {
        Class::Ancestor => st.is_dir() && (owner || st.uid() == 0) &&
            (st.mode() & 0o022 == 0 || st.uid() == 0 && st.mode() & 0o1000 != 0),
        Class::Parent => st.is_dir() && owner && st.mode() & 0o022 == 0,
        Class::PrivateDir => st.is_dir() && owner && st.mode() & 0o077 == 0,
        Class::File => st.is_file() && owner && st.nlink() == 1 && st.mode() & 0o077 == 0,
    };
    if !valid { return Err(unsafe_path()); }
    check_acl(file, matches!(class, Class::PrivateDir | Class::File))?;
    Ok(st)
}

#[derive(Clone, Copy)]
enum Class { Ancestor, Parent, PrivateDir, File }

#[cfg(target_os = "macos")]
fn check_acl(file: &File, private: bool) -> io::Result<()> {
    use std::{ffi::c_void, ptr::null_mut};
    unsafe extern "C" {
        fn acl_get_fd_np(fd: c_int, ty: c_int) -> *mut c_void;
        fn acl_get_entry(acl: *mut c_void, id: c_int, out: *mut *mut c_void) -> c_int;
        fn acl_get_tag_type(entry: *mut c_void, out: *mut c_int) -> c_int;
        fn acl_get_permset(entry: *mut c_void, out: *mut *mut c_void) -> c_int;
        fn acl_get_perm_np(set: *mut c_void, perm: u32) -> c_int;
        fn acl_free(acl: *mut c_void) -> c_int;
    }
    struct Acl(*mut c_void);
    impl Drop for Acl { fn drop(&mut self) { unsafe { acl_free(self.0); } } }
    // SAFETY: extended ACL is read from the held descriptor; all ACL-owned pointers stay in scope.
    unsafe {
        let acl = acl_get_fd_np(file.as_raw_fd(), 0x100);
        if acl.is_null() {
            let error = io::Error::last_os_error();
            // Darwin reports ENOENT when no ACL is present.
            return if error.raw_os_error() == Some(2) { Ok(()) } else { Err(error) };
        }
        let acl = Acl(acl);
        let mut id = 0; // ACL_FIRST_ENTRY
        loop {
            let mut entry = null_mut();
            match acl_get_entry(acl.0, id, &mut entry) {
                0 => (),
                -1 if io::Error::last_os_error().raw_os_error() == Some(22) => return Ok(()),
                _ => return Err(unsafe_path()),
            }
            id = -1; // ACL_NEXT_ENTRY
            let mut tag = 0;
            if acl_get_tag_type(entry, &mut tag) != 0 { return Err(unsafe_path()); }
            match tag {
                2 => continue, // ACL_EXTENDED_DENY
                1 if !private => {
                    let mut permissions = null_mut();
                    if acl_get_permset(entry, &mut permissions) != 0 { return Err(unsafe_path()); }
                    // No extended grants that can modify an ancestor or replace its children.
                    for bit in [4, 16, 32, 64, 256, 1024, 4096, 8192] {
                        if acl_get_perm_np(permissions, bit) != 0 { return Err(unsafe_path()); }
                    }
                }
                _ => return Err(unsafe_path()),
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn check_acl(_file: &File, _private: bool) -> io::Result<()> {
    // Linux POSIX ACL effective grants to named users/groups are bounded by the
    // ACL mask reported as the group mode bits in fstat (checked above).
    Ok(())
}

struct Dir {
    root: File,
    dir: File,
    target: LogTarget,
}

fn trusted_root(target: &LogTarget) -> io::Result<File> {
    let mut components = target.root.components().peekable();
    if components.next() != Some(Component::RootDir) { return Err(unsafe_path()); }
    let mut dir = File::open("/")?;
    check(&dir, Class::Ancestor)?;
    if components.peek().is_none() { return Err(unsafe_path()); }
    while let Some(component) = components.next() {
        let Component::Normal(part) = component else { return Err(unsafe_path()); };
        let next = directory(&dir, part, false)?;
        if components.peek().is_none() {
            check(&dir, Class::Parent)?;
            check(&next, Class::PrivateDir)?;
        } else {
            check(&next, Class::Ancestor)?;
        }
        dir = next;
    }
    let mut marker = open(&dir, OsStr::new("instance.json"), 0)?;
    let marker_stat = check(&marker, Class::File)?;
    let mut bytes = Vec::new();
    (&mut marker).take(513).read_to_end(&mut bytes)?;
    if bytes.len() > 512 { return Err(unsafe_path()); }
    let value: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| unsafe_path())?;
    if value.get("productId").and_then(|x| x.as_str()) != Some(protocol::product().product_id.as_str())
        || value.get("instanceId").and_then(|x| x.as_str()) != Some(target.instance.as_str())
        || !same(&marker_stat, &check(&open(&dir, OsStr::new("instance.json"), 0)?, Class::File)?) {
        return Err(unsafe_path());
    }
    Ok(dir)
}

pub(super) struct Slots {
    dir: Dir,
    _lock: File,
    files: [File; SLOTS],
    active: usize,
}

impl Slots {
    pub(super) fn open(target: &LogTarget) -> io::Result<Self> {
        let root = trusted_root(target)?;
        let dir = directory(&root, OsStr::new("shell-logs"), true)?;
        check(&dir, Class::PrivateDir)?;
        let dir = Dir { root, dir, target: target.clone() };
        let lock = private_file(&dir.dir, "sidecar-stderr.lock", READ_WRITE)?;
        // SAFETY: lock our own exclusive, checked regular file without waiting.
        if unsafe { flock(lock.as_raw_fd(), 2 | 4) } != 0 { return Err(io::Error::last_os_error()); }
        registered(&dir.dir, "sidecar-stderr.lock", &lock, 0)?;
        let mut candidate = None;
        let mut files = Vec::with_capacity(SLOTS);
        for (index, name) in NAMES.iter().enumerate() {
            let file = private_file(&dir.dir, name, WRITE)?;
            let st = registered(&dir.dir, name, &file, LIMIT)?;
            let time = (st.mtime(), st.mtime_nsec());
            if st.len() != 0 && candidate.is_none_or(|(_, last)| time > last) {
                candidate = Some((index, time));
            }
            files.push(file);
        }
        let active = candidate.map_or(0, |(index, _)| index);
        let files = files.try_into().map_err(|_| unsafe_path())?;
        Ok(Self { dir, _lock: lock, files, active })
    }

    pub(super) fn append(&mut self, record: &[u8]) -> io::Result<()> {
        if record.len() > LIMIT { return Err(unsafe_path()); }
        let root = trusted_root(&self.dir.target)?;
        if !same(&check(&root, Class::PrivateDir)?, &check(&self.dir.root, Class::PrivateDir)?) {
            return Err(unsafe_path());
        }
        let logs = directory(&root, OsStr::new("shell-logs"), false)?;
        if !same(&check(&logs, Class::PrivateDir)?, &check(&self.dir.dir, Class::PrivateDir)?) {
            return Err(unsafe_path());
        }
        registered(&self.dir.dir, "sidecar-stderr.lock", &self._lock, 0)?;
        let mut lengths = [0; SLOTS];
        for (index, file) in self.files.iter().enumerate() {
            lengths[index] = registered(&self.dir.dir, NAMES[index], file, LIMIT)?.len();
        }
        if lengths[self.active] + record.len() as u64 > LIMIT as u64 {
            let next = (self.active + 1) % SLOTS;
            self.files[next].set_len(0)?;
            self.active = next;
        }
        let file = &mut self.files[self.active];
        file.seek(SeekFrom::End(0))?;
        file.write_all(record)
    }
}

fn private_file(dir: &File, part: &str, access: c_int) -> io::Result<File> {
    let part = OsStr::new(part);
    let file = match open(dir, part, access | CREATE_EXCLUSIVE) {
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => open(dir, part, access),
        result => result,
    }?;
    check(&file, Class::File)?;
    Ok(file)
}

fn registered(dir: &File, part: &str, file: &File, limit: usize) -> io::Result<Metadata> {
    let held = check(file, Class::File)?;
    let current = check(&open(dir, OsStr::new(part), 0)?, Class::File)?;
    if !same(&held, &current) || held.len() > limit as u64 { return Err(unsafe_path()); }
    Ok(held)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::{SecureRandom, SystemRandom};
    use std::{fs, os::unix::fs::{DirBuilderExt, OpenOptionsExt}, path::PathBuf};

    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let mut nonce = [0; 16];
            SystemRandom::new().fill(&mut nonce).unwrap();
            let path = std::path::Path::new("/tmp").canonicalize().unwrap()
                .join(format!("pios-shell-log-{}", hex::encode(nonce)));
            fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
            Self(path)
        }
        fn target(&self) -> LogTarget {
            let root = self.0.join("data");
            fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
            let instance = "12".repeat(32);
            let marker = serde_json::json!({"productId": protocol::product().product_id, "instanceId": instance});
            let mut file = fs::OpenOptions::new().write(true).create_new(true).mode(0o600)
                .open(root.join("instance.json")).unwrap();
            file.write_all(marker.to_string().as_bytes()).unwrap();
            LogTarget { root, instance }
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }

    #[test]
    fn log_rotates_with_three_private_bounded_slots() {
        let scratch = Scratch::new();
        let target = scratch.target();
        let mut slots = Slots::open(&target).unwrap();
        assert!(Slots::open(&target).is_err());
        for byte in b"12345" {
            slots.append(&vec![*byte; LIMIT]).unwrap();
        }
        let logs = target.root.join("shell-logs");
        assert_eq!(fs::read_dir(&logs).unwrap().count(), SLOTS + 1);
        for (index, byte) in b"453".iter().enumerate() {
            let path = logs.join(NAMES[index]);
            let meta = fs::metadata(&path).unwrap();
            assert_eq!(meta.len(), LIMIT as u64);
            assert_eq!(meta.mode() & 0o077, 0);
            assert_eq!(fs::read(&path).unwrap(), vec![*byte; LIMIT]);
        }
    }

    #[test]
    fn does_not_truncate_a_replaced_rotation_slot() {
        let scratch = Scratch::new();
        let target = scratch.target();
        let mut slots = Slots::open(&target).unwrap();
        slots.append(&vec![b'x'; LIMIT]).unwrap();
        let path = target.root.join("shell-logs").join(NAMES[1]);
        fs::rename(&path, scratch.0.join("saved-slot")).unwrap();
        fs::OpenOptions::new().create_new(true).write(true).mode(0o600)
            .open(&path).unwrap().write_all(b"untouched").unwrap();
        assert!(slots.append(b"must not rotate").is_err());
        assert_eq!(fs::read(path).unwrap(), b"untouched");
    }

    #[test]
    fn replacement_hardlink_symlink_and_wrong_instance_fail_closed() {
        let scratch = Scratch::new();
        let target = scratch.target();
        assert!(Slots::open(&LogTarget { instance: "wrong".into(), ..target.clone() }).is_err());
        let mut slots = Slots::open(&target).unwrap();
        slots.append(b"1 stderr bytes=123\n").unwrap();
        let logs = target.root.join("shell-logs");
        let path = logs.join(NAMES[0]);
        let saved = scratch.0.join("original");
        fs::rename(&path, &saved).unwrap();
        let substitute = fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&path).unwrap();
        assert!(slots.append(b"must not append").is_err());
        assert_eq!(substitute.metadata().unwrap().len(), 0);
        drop(substitute);
        fs::remove_file(&path).unwrap();
        drop(slots);
        fs::hard_link(&saved, &path).unwrap();
        assert!(Slots::open(&target).is_err());
        fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(&saved, &path).unwrap();
        assert!(Slots::open(&target).is_err());
        assert_eq!(fs::read(&saved).unwrap(), b"1 stderr bytes=123\n");
    }
}
