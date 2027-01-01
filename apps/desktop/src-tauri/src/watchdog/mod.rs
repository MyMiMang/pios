mod digest;
mod private;
mod process;
mod swap;
mod uds;
mod transaction;
#[cfg(test)]
mod tests;
use private::{ensure, read, write, now};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{io, fs::{self, File, OpenOptions}, os::{fd::AsRawFd, unix::fs::OpenOptionsExt}, path::{Path, PathBuf}};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seal {
    #[serde(default)]
    schema_version: Option<u32>,
    version: u32, tx_id: String, bundle_digest_format: String, swap_bundle: bool,
    target_app: PathBuf, stage_app: Option<PathBuf>, rollback_slot: Option<PathBuf>,
    old_build: String, new_build: String, old_fingerprint: String, new_fingerprint: String,
    old_bundle_digest: String, new_bundle_digest: Option<String>, previous_boot_id: String, expected_instance_id: String,
    expected_checkpoint_count: u64, sealed_manifest_hash: String, old_app_pid: Option<i32>, old_sidecar_pid: Option<i32>,
    old_app_start_time_ms: Option<u64>, old_sidecar_start_time_ms: Option<u64>, reason: String, created_at: u64,
}

fn hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b|b.is_ascii_digit()||matches!(b, b'a'..=b'f'))
}

impl Seal {
    fn schema(app: &Path) -> io::Result<u32> {
        let path = app.join("Contents/Resources/runtime/release-manifest.json");
        let st = path.symlink_metadata()?;
        ensure(st.is_file() && st.len() <= 8192 && path.canonicalize()? == path, "manifest")?;
        let info: Value = serde_json::from_slice(&fs::read(path)?)?;
        ensure(info["version"] == 1, "manifest_version")?;
        info["schemaVersion"].as_u64().and_then(|n| u32::try_from(n).ok())
            .filter(|n| *n > 0).ok_or(io::Error::other("schema_version"))
    }
    fn slot_present(&self, stage: &Path) -> io::Result<bool> {
        use std::os::unix::fs::MetadataExt;
        let app = &self.target_app;
        ensure(stage.is_absolute() && stage != app && stage.parent() == app.parent()
            && self.rollback_slot.as_deref() == Some(stage)
            && self.new_bundle_digest.as_deref().is_some_and(hex64), "invalid_stage")?;
        let st = match stage.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            other => other?,
        };
        let target = app.symlink_metadata()?;
        ensure(st.is_dir() && target.is_dir() && stage.canonicalize()?.as_os_str() == stage.as_os_str()
            && app.canonicalize()?.as_os_str() == app.as_os_str()
            && st.dev() == target.dev() && st.ino() != target.ino(), "unsafe_slot")?;
        Ok(true)
    }
    fn validate(&mut self, recover: bool) -> io::Result<()> {
        ensure(self.version == 1
            && self.bundle_digest_format == "pios-bundle-sha256-v1"
            && private::valid(&self.tx_id)
            && !self.old_build.is_empty()
            && !self.new_build.is_empty()
            && [&self.old_fingerprint, &self.new_fingerprint, &self.old_bundle_digest, &self.previous_boot_id, &self.expected_instance_id, &self.sealed_manifest_hash].iter().all(|s|hex64(s))
            && self.created_at <= now(), "invalid_seal")?;
        let app = &self.target_app;
        ensure(app.is_absolute()
            && app.canonicalize()? == *app
            && app.extension().is_some_and(|e|e == "app")
            && app.is_dir(), "invalid_target")?;
        let schema = Self::schema(app)?;
        ensure(self.schema_version.is_none_or(|v| v == schema), "schema_mismatch")?;
        self.schema_version = Some(schema);
        if self.swap_bundle {
            let stage = self.stage_app.as_ref().ok_or(io::Error::other("stage"))?;
            if self.slot_present(stage)? {
                ensure(Self::schema(stage)? == schema, "stage_schema")
            } else {
                // recover must validate decision and target digest before any effect.
                ensure(recover, "missing_slot")
            }
        } else {
            ensure(self.stage_app.is_none()
                && self.rollback_slot.is_none()
                && self.new_bundle_digest.is_none()
                && self.old_build == self.new_build
                && self.old_fingerprint == self.new_fingerprint, "invalid_restart")
        }
    }
    fn shell(&self) -> PathBuf {
        self.target_app.join("Contents/MacOS/pios-desktop")
    }
    fn node(&self) -> PathBuf {
        self.target_app.join("Contents/Resources/runtime/node")
    }
    fn new_digest(&self) -> &str {
        self.new_bundle_digest.as_deref().unwrap_or(&self.old_bundle_digest)
    }
}

type ExitSignal = std::sync::Arc<std::sync::atomic::AtomicBool>;

trait Launcher {
    fn launch(&mut self, app: &Path, tx: Option<&str>) -> io::Result<Option<ExitSignal>>;
}

struct Native;
impl Launcher for Native {
    fn launch(&mut self, app: &Path, tx: Option<&str>) -> io::Result<Option<ExitSignal>> {
        use std::process::{Command, Stdio};
        let exe = app.join("Contents/MacOS/pios-desktop");
        ensure(exe.canonicalize()? == exe && exe.is_file(), "invalid_executable")?;
        let mut cmd = Command::new(exe);
        cmd.env_remove("PIOS_RELEASE_TRIAL_TX").env_remove("PIOS_STARTUP_RECOVERY_TX").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        if let Some(id) = tx {
            cmd.env("PIOS_RELEASE_TRIAL_TX", id);
        }
        let mut child = cmd.spawn()?;
        let exited = tx.map(|_| ExitSignal::default());
        let signal = exited.clone();
        std::thread::spawn(move || {
            if child.wait().is_ok() {
                if let Some(flag) = signal {
                    flag.store(true, std::sync::atomic::Ordering::Release);
                }
            }
        });
        Ok(exited)
    }
}

struct Transaction<'a> {
    dir: &'a Path, root: &'a Path, s: Seal, launcher: &'a mut dyn Launcher
}

impl Transaction<'_> {
    fn file(&self, prefix: &str) -> PathBuf {
        self.dir.join(format!("{prefix}-{}.json", self.s.tx_id))
    }
    fn journal(&self, phase: &str, reason: Option<&str>) -> io::Result<()> {
        let mut j = serde_json::to_value(&self.s)?;
        if let Some(obj) = j.as_object_mut() {
            for key in ["bundleDigestFormat", "oldAppStartTimeMs", "oldSidecarStartTimeMs"] {
                obj.remove(key);
            }
        }
        j["phase"] = json!(phase);
        j["updatedAt"] = json!(now());
        j["failureReason"] = json!(reason);
        write(&self.dir.join("journal.json"), &j)
    }
    fn decide(&self, committed: bool, boot: &Value, reason: &str) -> io::Result<()> {
        let path = self.file("decision");
        ensure(!path.try_exists()?, "already_decided")?;
        let s = &self.s;
        write(&path, &json!( {
            "version": 1, "txId": s.tx_id, "outcome": if committed { "committed" } else { "rollback" },
            "decidedBy": "watchdog", "bootId": boot, "buildId": s.new_build, "buildFingerprint": s.new_fingerprint, "decidedAt": now(), "reason": reason
        }))
    }
    fn cleanup(&self) -> io::Result<()> {
        for file in [self.dir.join("trial-lease.json"), self.file("candidate-shell")] {
            if file.try_exists()? {
                ensure(read(&file)?["txId"] == self.s.tx_id, "foreign_record")?;
                fs::remove_file(file)?;
            }
        }
        File::open(self.dir)?.sync_all()
    }
}

fn lock(dir: &Path) -> io::Result<File> {
    unsafe extern "C" {
        fn flock(fd: i32, operation: i32) -> i32;
    }
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false).mode(0o600).custom_flags(0x100|4).open(dir.join("watchdog.lock"))?;
    private::check(&file.metadata()?)?;
    // LOCK_EX | LOCK_NB; held through the last launch and journal write.
    if unsafe {
        flock(file.as_raw_fd(), 6)
    } != 0 {
        return Err(io::Error::last_os_error())
    }
    Ok(file)
}

fn parent(path: &Path) -> io::Result<&Path> {
    path.parent().ok_or(io::Error::other("invalid_path"))
}

#[cfg(test)]
fn execute(flag: &str, path: &Path, launcher: &mut dyn Launcher) -> io::Result<()> {
    run(flag, path, launcher, None).map(|_| ())
}

// Only the startup caller uses these statuses. Manual --recover keeps exit 0 on success.
const HANDLED: i32 = 20;
const BUSY: i32 = 21;
fn run(flag: &str, path: &Path, launcher: &mut dyn Launcher, startup: Option<(&str, &Path)>) -> io::Result<i32> {
    let recover = flag == "--recover";
    ensure(recover||flag == "--sealed", "invalid_command")?;
    let dir = if recover {
        path
    } else {
        parent(path)?
    };
    let root = parent(dir)?;
    ensure(dir.file_name().is_some_and(|v|v == "update"), "update_path")?;
    private::directory(root)?;
    private::directory(dir)?;
    let _guard = match lock(dir) {
        Err(e) if startup.is_some() && e.kind() == io::ErrorKind::WouldBlock => return Ok(BUSY),
        result => result?,
    };
    let journal = dir.join("journal.json");
    let prior = if journal.try_exists()? {
        read(&journal)?
    } else {
        Value::Null
    };
    if let Some((tx, _)) = startup {
        ensure(recover && private::valid(tx), "invalid_startup")?;
        // Another watchdog may have finished between the shell's read and our lock.
        if prior["txId"] != tx || matches!(prior["phase"].as_str(), Some("RolledBack"|"Resumed"|"Aborted")) {
            return Ok(BUSY);
        }
    }
    let file = if recover {
        let id = prior["txId"].as_str().filter(|t|private::valid(t)).ok_or(io::Error::other("journal"))?;
        dir.join(format!("sealed-{id}.json"))
    } else {
        path.to_owned()
    };
    let raw = read(&file)?;
    for key in ["stageApp", "rollbackSlot", "newBundleDigest", "oldAppPid", "oldSidecarPid"] {
        ensure(raw.get(key).is_some(), "incomplete_seal")?;
    }
    let mut s: Seal = serde_json::from_value(raw)?;
    s.validate(recover)?;
    let mut t = Transaction {
        dir, root, s, launcher
    };
    ensure(file == t.file("sealed"), "seal_path")?;
    if recover {
        ensure(prior["version"] == 1
            && prior["txId"] == t.s.tx_id
            && prior["sealedManifestHash"] == t.s.sealed_manifest_hash, "journal_mismatch")?;
        if let Some((_, exe)) = startup {
            ensure(prior["targetApp"] == json!(t.s.target_app)
                && exe == t.s.target_app.join("Contents/MacOS/pios_watchdog"), "foreign_bundle")?;
        }
        t.recover(&prior)?;
        return Ok(if startup.is_some() { HANDLED } else { 0 })
    }
    ensure(!t.file("decision").try_exists()?
        && (prior.is_null()||matches!(prior["phase"].as_str(), Some("RolledBack"|"Resumed"|"Aborted"))), "transaction_busy")?;
    t.forward()?;
    Ok(0)
}

pub(super) fn cli() -> io::Result<i32> {
    let args = std::env::args_os().collect::<Vec<_>>();
    ensure(args.len() == 3, "usage: pios_watchdog --sealed FILE | --recover DIR")?;
    let flag = args[1].to_str().unwrap_or_default();
    let path = Path::new(&args[2]);
    if flag == "--recover" {
        if let Some(tx) = std::env::var_os("PIOS_STARTUP_RECOVERY_TX") {
            let exe = std::env::current_exe()?.canonicalize()?;
            return run(flag, path, &mut Native, Some((tx.to_str().unwrap_or_default(), &exe)));
        }
    }
    run(flag, path, &mut Native, None)
}
