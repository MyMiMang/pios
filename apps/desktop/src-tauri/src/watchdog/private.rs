use ring::rand::{SecureRandom, SystemRandom};
use serde_json::Value;
use std::{fs::{self, File, OpenOptions}, io::{self, Read, Write}, os::unix::fs::{MetadataExt, OpenOptionsExt}, path::Path};
unsafe extern "C" {
    fn geteuid() -> u32;
}

pub fn ensure(ok: bool, reason: &'static str) -> io::Result<()> {
    if ok {
        Ok(())
    } else {
        Err(io::Error::other(reason))
    }
}

pub fn valid(tx: &str) -> bool {(8..=80).contains(&tx.len())
    && tx.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b, b'-'|b'_'))
}

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub fn random() -> io::Result<String> {
    let mut buf = [0;32];
    SystemRandom::new().fill(&mut buf).map_err(|_|io::Error::other("entropy"))?;
    Ok(hex::encode(buf))
}

pub fn directory(path: &Path) -> io::Result<()> {
    let m = path.symlink_metadata()?;
    ensure(m.is_dir() && m.uid() == unsafe {
        geteuid()
    } && m.mode()&0o077 == 0 && path.is_absolute() && path.canonicalize()? == path, "unsafe_directory")
}

pub fn check(m: &fs::Metadata) -> io::Result<()> {
    ensure(m.is_file() && m.uid() == unsafe {
        geteuid()
    } && m.mode()&0o7777 == 0o600 && m.nlink() == 1, "unsafe_file")
}

pub fn read(path: &Path) -> io::Result<Value> {
    directory(path.parent().ok_or(io::Error::other("path"))?)?;
    check(&path.symlink_metadata()?)?;
    let file = OpenOptions::new().read(true).custom_flags(0x100|4).open(path)?;
    let st = file.metadata()?;
    check(&st)?;
    ensure(st.len() <= 1_048_576, "too_large")?;
    let mut bytes = Vec::new();
    file.take(st.len()+1).read_to_end(&mut bytes)?;
    ensure(bytes.len() as u64 == st.len(), "short_read")?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn write(path: &Path, value: &Value) -> io::Result<()> {
    let parent = path.parent().ok_or(io::Error::other("path"))?;
    directory(parent)?;
    if path.try_exists()? {
        check(&path.symlink_metadata()?)?;
    }
    let tmp = parent.join(format!(".{}.tmp", random()?));
    let mut f = OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(0x100).open(&tmp)?;
    let result = (|| {
        check(&f.metadata()?)?;
        f.write_all(&serde_json::to_vec(value)?)?;
        f.sync_all()?;
        fs::rename(&tmp, path)?;
        File::open(parent)?.sync_all()
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
