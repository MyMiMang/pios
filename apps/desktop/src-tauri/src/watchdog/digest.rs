use ring::digest::{Context, SHA256};
use std::{
    fs::{self, Metadata, OpenOptions},
    io::{self, Read},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

const MAX_DEPTH: usize = 64;
const MAX_ENTRIES: usize = 100_000;
const O_NONBLOCK: i32 = 4;
const O_NOFOLLOW: i32 = 0x100;

fn invalid(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, reason)
}

pub(super) fn checked_dir(path: &Path) -> io::Result<Metadata> {
    let stamp = path.symlink_metadata()?;
    if !stamp.is_dir() || !path.is_absolute() || path.canonicalize()? != path {
        return Err(invalid("unsafe bundle directory"));
    }
    Ok(stamp)
}

struct Entry {
    key: String,
    stamp: Metadata,
}

fn validate(key: &str) -> io::Result<()> {
    let bytes = key.as_bytes();
    if key.contains(['\\', '\0'])
        || (bytes.get(1) == Some(&b':') && bytes[0].is_ascii_alphabetic())
        || key.split('/').count() > MAX_DEPTH
        || key.split('/').any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(invalid("invalid bundle path"));
    }
    Ok(())
}

fn collect(dir: &Path, prefix: &str, count: &mut usize, files: &mut Vec<Entry>) -> io::Result<()> {
    checked_dir(dir)?;
    for child in fs::read_dir(dir)? {
        let child = child?;
        *count += 1;
        if *count > MAX_ENTRIES {
            return Err(invalid("too many bundle entries"));
        }
        let name = child.file_name().into_string().map_err(|_| invalid("non-UTF8 path"))?;
        let key = format!("{prefix}{name}");
        validate(&key)?;
        let path = child.path();
        let stamp = path.symlink_metadata()?;
        if stamp.is_dir() {
            collect(&path, &format!("{key}/"), count, files)?;
        } else if stamp.is_file() && stamp.nlink() == 1 {
            files.push(Entry { key, stamp });
        } else {
            return Err(invalid("unsafe bundle entry"));
        }
    }
    Ok(())
}

fn unchanged(actual: Metadata, expected: &Metadata) -> io::Result<()> {
    if !actual.is_file()
        || actual.nlink() != 1
        || actual.dev() != expected.dev()
        || actual.ino() != expected.ino()
        || actual.len() != expected.len()
        || actual.ctime() != expected.ctime()
        || actual.ctime_nsec() != expected.ctime_nsec()
        || actual.mtime() != expected.mtime()
        || actual.mtime_nsec() != expected.mtime_nsec()
    {
        return Err(invalid("bundle file changed"));
    }
    Ok(())
}

fn order(files: &mut [Entry]) -> io::Result<()> {
    files.sort_unstable_by(|a, b| a.key.as_bytes().cmp(b.key.as_bytes()));
    if files.windows(2).any(|pair| pair[0].key == pair[1].key) {
        return Err(invalid("duplicate bundle path"));
    }
    Ok(())
}

pub fn digest(path: &Path) -> io::Result<String> {
    let mut files = Vec::new();
    let mut count = 0;
    collect(path, "", &mut count, &mut files)?;
    order(&mut files)?;
    let mut hash = Context::new(&SHA256);
    let mut chunk = vec![0; 128 * 1024];
    for Entry { key, stamp } in files {
        let file_path = path.join(&key);
        if file_path.canonicalize()? != file_path {
            return Err(invalid("noncanonical bundle file"));
        }
        unchanged(file_path.symlink_metadata()?, &stamp)?;
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(O_NOFOLLOW | O_NONBLOCK)
            .open(file_path)?;
        unchanged(file.metadata()?, &stamp)?;
        hash.update(&(key.len() as u64).to_be_bytes());
        hash.update(key.as_bytes());
        hash.update(&stamp.len().to_be_bytes());
        let mut remaining = stamp.len();
        while remaining > 0 {
            let n = remaining.min(chunk.len() as u64) as usize;
            file.read_exact(&mut chunk[..n])?;
            hash.update(&chunk[..n]);
            remaining -= n as u64;
        }
        unchanged(file.metadata()?, &stamp)?;
    }
    Ok(hex::encode(hash.finish().as_ref()))
}

#[cfg(test)]
pub(super) fn fixture(run: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
    use ring::rand::{SecureRandom, SystemRandom};
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../.local");
    fs::create_dir_all(&base)?;
    let mut nonce = [0; 16];
    SystemRandom::new().fill(&mut nonce).map_err(|_| io::Error::other("entropy"))?;
    let dir = base.canonicalize()?.join(format!("watchdog-test-{}", hex::encode(nonce)));
    fs::create_dir(&dir)?;
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let cleanup = Cleanup(dir);
    run(&cleanup.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn golden_vector() -> io::Result<()> {
        fixture(|dir| {
            fs::write(dir.join("🚀"), "v4")?;
            fs::create_dir(dir.join("资料"))?;
            fs::write(dir.join("资料/说明.txt"), "派司🌊\n")?;
            fs::write(dir.join("a"), "")?;
            assert_eq!(digest(dir)?, "c8930f66a8bf38fbb64a8385c3b54e44eadf2599d8d2e6f364ca654689aa8027");
            Ok(())
        })
    }

    #[test]
    fn rejects_unsafe_entries() -> io::Result<()> {
        fixture(|dir| {
            let file = dir.join("a");
            let alias = dir.join("b");
            fs::write(&file, "x")?;
            symlink(&file, &alias)?;
            assert!(digest(dir).is_err());
            fs::remove_file(&alias)?;
            fs::hard_link(&file, &alias)?;
            assert!(digest(dir).is_err());
            fs::remove_file(&alias)?;
            assert!(digest(dir).is_ok());
            Ok(())
        })
    }

    #[test]
    fn rejects_duplicates_and_bad_keys() -> io::Result<()> {
        for key in ["", "/a", "a//b", "a/.", "a/../b", "a\\b", "a\0b", "C:x"] {
            assert!(validate(key).is_err());
        }
        assert!(validate(&["a"; 64].join("/")).is_ok());
        assert!(validate(&["a"; 65].join("/")).is_err());
        fixture(|dir| {
            let file = dir.join("a");
            fs::write(&file, "x")?;
            let stamp = file.metadata()?;
            let mut files = ["a", "b", "a"].map(|key| Entry {
                key: key.into(),
                stamp: stamp.clone(),
            });
            assert!(order(&mut files).is_err());
            Ok(())
        })
    }
}
