//! Resolve only installer-owned slots. No IPC field is ever interpreted as a path.
use ring::digest::{Context, SHA256};
use serde::Deserialize;
use serde_json::Value;
use std::{fs, io::Read, path::{Path, PathBuf}, time::SystemTime};

const MISSING: &str = "not_installed";
const VERSION: &str = "2.0.4";
const KWS: &str = "kws-zh-en-3m";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Pointer { version: String, sha256: String, tree: String }

#[derive(PartialEq, Eq)]
pub struct Assets {
    pub lib: PathBuf,
    pub dir: PathBuf,
    runtime: Pointer,
    model: Pointer,
    stamps: [SystemTime; 2],
}

fn checked(path: &Path, dir: bool) -> Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path).map_err(|_| MISSING)?;
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 { return Err(MISSING); }
    #[cfg(unix)]
    if !dir && std::os::unix::fs::MetadataExt::nlink(&meta) != 1 { return Err(MISSING); }
    if meta.is_dir() != dir || (!dir && (!meta.is_file() || meta.len() == 0)) { return Err(MISSING); }
    Ok(meta)
}

fn pointer(slot: &Path, pin: &Value) -> Result<(Pointer, SystemTime)> {
    for parent in slot.ancestors() {
        if parent.parent().is_some() { checked(parent, true)?; }
    }
    let path = slot.join("current.json");
    let meta = checked(&path, false)?;
    if meta.len() > 1024 { return Err(MISSING); }
    let p: Pointer = serde_json::from_reader(fs::File::open(path).map_err(|_| MISSING)?).map_err(|_| MISSING)?;
    if p.version != VERSION || pin["sha256"] != p.sha256 || p.tree.len() != 64 ||
        !p.tree.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) { return Err(MISSING); }
    Ok((p, meta.modified().map_err(|_| MISSING)?))
}

// Identical ordering and length framing to voiceFingerprint in local-asr-install.ts.
fn fingerprint(root: &Path, runtime: bool) -> Result<String> {
    let mut hash = Context::new(&SHA256);
    let mut buffer = vec![0; 256 * 1024];
    let mut remaining = 512_u64 * 1024 * 1024;
    for prefix in if runtime { &["bin/", "lib/"][..] } else { &[""][..] } {
        let dir = root.join(prefix);
        checked(&dir, true)?;
        let mut files = fs::read_dir(dir).map_err(|_| MISSING)?.map(|e| e.map(|e| e.file_name()))
            .collect::<std::io::Result<Vec<_>>>().map_err(|_| MISSING)?;
        files.sort();
        for name in files {
            let name = name.to_str().ok_or(MISSING)?;
            if !runtime && name == "current.json" { continue; }
            if !name.is_ascii() { return Err(MISSING); }
            let key = format!("{prefix}{name}");
            let path = root.join(&key);
            let len = checked(&path, false)?.len();
            remaining = remaining.checked_sub(len).ok_or(MISSING)?;
            hash.update(serde_json::json!([key, len]).to_string().as_bytes());
            let mut file = fs::File::open(path).map_err(|_| MISSING)?.take(len + 1);
            loop {
                let n = file.read(&mut buffer).map_err(|_| MISSING)?;
                if n == 0 { break; }
                hash.update(&buffer[..n]);
            }
            if file.limit() != 1 { return Err(MISSING); }
        }
    }
    Ok(hex::encode(hash.finish()))
}

impl Assets {
    pub fn locate(id: &str) -> Result<Self> {
        let (base, arch) = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("macos", cpu) => (PathBuf::from(std::env::var_os("HOME").ok_or(MISSING)?).join("Library/Application Support"),
                if cpu == "aarch64" { "darwin-arm64" } else { "darwin-x64" }),
            ("windows", "x86_64") => (PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(MISSING)?), "win32-x64"),
            _ => return Err("unsupported_platform"),
        };
        if !base.is_absolute() || base.components().any(|c| c == std::path::Component::ParentDir) { return Err(MISSING); }
        #[cfg(windows)]
        if !matches!(base.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))) { return Err(MISSING); }
        let name = crate::protocol::product().product_name;
        let root = base.join(if cfg!(windows) { format!("{name}-Data") } else { name }).join("managed");
        Self::resolve(&root, arch, id)
    }

    fn resolve(root: &Path, arch: &str, id: &str) -> Result<Self> {
        let pins: Value = serde_json::from_str(include_str!("../../../../packages/platform/src/local-asr-releases.json")).map_err(|_| MISSING)?;
        let kws: Value = serde_json::from_str(include_str!("../../../../packages/platform/src/local-tts-releases.json")).map_err(|_| MISSING)?;
        let (folder, pin) = match id {
            KWS => ("local-kws", &kws["kwsModels"][id]),
            "sensevoice-small" | "paraformer-zh" => ("local-asr", &pins["models"][id]),
            _ => return Err("bad_request"),
        };
        let slot = root.join("local-asr/runtime");
        let dir = root.join(folder).join("models").join(id);
        let (runtime, r) = pointer(&slot, &pins["runtimes"][arch])?;
        let (model, m) = pointer(&dir, pin)?;
        let rt = slot.join(VERSION);
        checked(&rt, true)?;
        checked(&rt.join("lib"), true)?;
        let lib = rt.join(if cfg!(windows) { "lib/sherpa-onnx-c-api.dll" } else { "lib/libsherpa-onnx-c-api.dylib" });
        checked(&lib, false)?;
        if id == KWS {
            for file in pin["files"].as_array().ok_or(MISSING)? { checked(&dir.join(file.as_str().ok_or(MISSING)?), false)?; }
        } else {
            for file in ["model.int8.onnx", "tokens.txt"] { checked(&dir.join(file), false)?; }
        }
        Ok(Self { lib, dir, runtime, model, stamps: [r, m] })
    }

    pub fn verify(&self) -> Result<()> {
        let rt = self.lib.parent().and_then(Path::parent).ok_or(MISSING)?;
        if fingerprint(rt, true)? != self.runtime.tree || fingerprint(&self.dir, false)? != self.model.tree { return Err(MISSING); }
        Ok(())
    }
}
