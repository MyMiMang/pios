use super::digest::checked_dir;
use std::{
    ffi::{c_char, c_int, c_uint, CString},
    fs::OpenOptions,
    io,
    os::unix::{ffi::OsStrExt, fs::{MetadataExt, OpenOptionsExt}},
    path::Path,
};

const AT_FDCWD: c_int = -2;
const RENAME_SWAP: c_uint = 2;
const O_DIRECTORY: i32 = 0x00100000;
const O_NOFOLLOW: i32 = 0x100;

unsafe extern "C" {
    fn renameatx_np(
        from_fd: c_int,
        from: *const c_char,
        to_fd: c_int,
        to: *const c_char,
        flags: c_uint,
    ) -> c_int;
}

fn c_path(path: &Path) -> io::Result<CString> {
    CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "NUL in bundle path"))
}

pub fn swap_bundles(target: &Path, stage: &Path) -> io::Result<()> {
    let parent = target.parent().ok_or_else(|| io::Error::other("missing parent"))?;
    if stage.parent() != Some(parent) || target == stage {
        return Err(io::Error::other("expected distinct sibling bundles"));
    }
    let expected = checked_dir(parent)?;
    let handle = OpenOptions::new()
        .read(true)
        .custom_flags(O_DIRECTORY | O_NOFOLLOW)
        .open(parent)?;
    let actual = handle.metadata()?;
    let old = checked_dir(target)?;
    let new = checked_dir(stage)?;
    if actual.dev() != expected.dev()
        || actual.ino() != expected.ino()
        || old.dev() != actual.dev()
        || new.dev() != actual.dev()
        || old.ino() == new.ino()
    {
        return Err(io::Error::other("invalid swap directories"));
    }
    let from = c_path(target)?;
    let to = c_path(stage)?;
    // SAFETY: both absolute, NUL-terminated paths live through this synchronous call.
    let rc = unsafe {
        renameatx_np(AT_FDCWD, from.as_ptr(), AT_FDCWD, to.as_ptr(), RENAME_SWAP)
    };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    // A sync failure occurs after the exchange: never retry the swap blindly.
    handle.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::digest::{digest, fixture};
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn exchange_and_rollback() -> io::Result<()> {
        fixture(|dir| {
            let target = dir.join("target.app");
            let stage = dir.join("stage.app");
            fs::create_dir(&target)?;
            fs::create_dir(&stage)?;
            fs::write(target.join("old"), "before")?;
            fs::write(stage.join("new"), vec![42; 128 * 1024 + 1])?;
            let before = digest(&target)?;
            let after = digest(&stage)?;
            assert_ne!(before, after);
            swap_bundles(&target, &stage)?;
            assert_eq!(digest(&target)?, after);
            assert_eq!(digest(&stage)?, before);
            swap_bundles(&target, &stage)?;
            assert_eq!(digest(&target)?, before);
            assert_eq!(digest(&stage)?, after);
            Ok(())
        })
    }

    #[test]
    fn rejects_links_identical_and_non_siblings() -> io::Result<()> {
        fixture(|dir| {
            let target = dir.join("target.app");
            let stage = dir.join("other/stage.app");
            let alias = dir.join("alias.app");
            fs::create_dir(&target)?;
            fs::create_dir_all(&stage)?;
            symlink(&stage, &alias)?;
            assert!(swap_bundles(&target, &alias).is_err());
            assert!(swap_bundles(&alias, &target).is_err());
            assert!(swap_bundles(&target, &target).is_err());
            assert!(swap_bundles(&target, &stage).is_err());
            assert!(alias.is_symlink());
            Ok(())
        })
    }
}
