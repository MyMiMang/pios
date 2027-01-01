#[path = "watchdog/private.rs"]
mod private;
use private::{ensure, read, write, valid, now};
use std::{env, fs, io, path::PathBuf, process::Command, sync::OnceLock};
use serde_json::{json, Value};
const KEY: &str = "PIOS_RELEASE_TRIAL_TX";
static TRIAL: OnceLock<(String, PathBuf)> = OnceLock::new();

fn pending(j: &Value) -> io::Result<bool> {
    ensure(j["version"] == 1 && j["txId"].as_str().is_some_and(valid), "invalid_journal")?;
    match j["phase"].as_str() {
        Some("Resumed" | "RolledBack" | "Aborted") => Ok(false),
        Some("Preflight" | "Draining" | "Sealed" | "Exited" | "Swapped" | "Probing"
            | "Prepared" | "Committed" | "RollbackIntent") => Ok(true),
        _ => Err(io::Error::other("invalid_phase")),
    }
}

fn recover(dir: &std::path::Path) -> io::Result<()> {
    use std::time::{Duration, Instant};
    let journal = dir.join("journal.json");
    for path in [dir, journal.as_path()] {
        match path.symlink_metadata() {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            result => { ensure(!result?.is_symlink(), "unsafe_update")?; }
        }
    }
    private::directory(dir.parent().ok_or(io::Error::other("root"))?)?;
    let j = read(&journal)?;
    if !pending(&j)? { return Ok(()); }
    let exe = env::current_exe()?.canonicalize()?;
    let app = exe.ancestors().nth(3).ok_or(io::Error::other("bundle"))?;
    let helper = app.join("Contents/MacOS/pios_watchdog");
    ensure(app.extension().is_some_and(|v| v == "app")
        && exe == app.join("Contents/MacOS/pios-desktop") && j["targetApp"] == json!(app)
        && helper.symlink_metadata()?.is_file() && helper.canonicalize()? == helper, "invalid_bundle")?;
    let mut child = Command::new(helper).arg("--recover").arg(dir)
        .env("PIOS_STARTUP_RECOVERY_TX", j["txId"].as_str().unwrap())
        .spawn()?;
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        match child.try_wait() {
            // Recovery owns the launch (or found a live instance). Never open a second shell.
            Ok(Some(status)) if status.code() == Some(21) => std::process::exit(0),
            Ok(Some(status)) if status.success() || status.code() == Some(20) => {
                let done = read(&journal)?;
                ensure(done["txId"] == j["txId"] && done["targetApp"] == j["targetApp"]
                    && !pending(&done)?, "incomplete_recovery")?;
                // Both restored and committed launches belong exclusively to the helper.
                std::process::exit(0);
            }
            Ok(Some(_)) => return Err(io::Error::other("recovery_failed")),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            result => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = result?;
                return Err(io::Error::new(io::ErrorKind::TimedOut, "recovery_timeout"));
            }
        }
    }
}

pub fn start() -> io::Result<()> {
    let home = PathBuf::from(env::var_os("HOME").ok_or(io::Error::other("home"))?);
    let dir = home.join("Library/Application Support").join(crate::protocol::product().product_name).join("update");
    let Some(raw) = env::var_os(KEY) else { return recover(&dir); };
    let tx = raw.to_str().filter(|t|valid(t)).ok_or(io::Error::other("invalid_trial"))?;
    private::directory(&dir)?;
    let exe = env::current_exe()?.canonicalize()?;
    let app = exe.ancestors().nth(3).ok_or(io::Error::other("bundle"))?;
    let file = app.join("Contents/Resources/runtime/release-manifest.json");
    ensure(file.canonicalize()? == file && file.metadata()?.len() <= 8192, "manifest")?;
    let info: Value = serde_json::from_slice(&fs::read(file)?)?;
    let lease = read(&dir.join("trial-lease.json"))?;
    ensure(info["version"] == 1
        && lease["expectedSchemaVersion"].as_u64().is_some_and(|n| n > 0 && info["schemaVersion"].as_u64() == Some(n))
        && lease["txId"] == tx
        && lease["deadline"].as_u64().is_some_and(|v|v>now())
        && info["fingerprint"].is_string()
        && info["fingerprint"] == lease["expectedFingerprint"]
        && info["buildId"].is_string()
        && info["buildId"] == lease["expectedBuild"], "invalid_lease")?;
    write(&dir.join(format!("candidate-shell-{tx}.json")), &json!( {
        "version": 1, "txId": tx, "pid": std::process::id(), "startedAt": now(), "buildId": info["buildId"], "buildFingerprint": info["fingerprint"], "bundlePath": app
    }))?;
    let decision = dir.join(format!("decision-{tx}.json"));
    if decision.try_exists()? && read(&decision)?["outcome"] == "rollback" {
        std::process::exit(0);
    }
    TRIAL.set((tx.into(), decision)).map_err(|_|io::Error::other("duplicate_trial"))
}
// A replacement sidecar after commit must start normally, not re-enter the expired lease.
pub fn forward(cmd: &mut Command) -> Result<(), &'static str> {
    if let Some((tx, path)) = TRIAL.get() {
        if path.try_exists().map_err(|_|"unavailable")? {
            let d = read(path).map_err(|_|"unavailable")?;
            if d["outcome"] == "rollback" {
                return Err("unavailable");
            }
            if d["outcome"] == "committed"
                && d["txId"] == *tx
                && d["decidedBy"] == "watchdog"
                && !path.parent().unwrap().join("trial-lease.json").exists() {
                return Ok(());
            }
        }
        cmd.env(KEY, tx);
    }
    Ok(())
}
#[test]
fn startup_journal_phases() {
    let check = |phase: &str| pending(&json!({"version":1,"txId":"12345678","phase":phase}));
    for phase in ["Resumed", "RolledBack", "Aborted"] { assert!(!check(phase).unwrap()); }
    for phase in ["Preflight", "Draining", "Sealed", "Exited", "Swapped", "Probing",
        "Prepared", "Committed", "RollbackIntent"] { assert!(check(phase).unwrap()); }
    assert!(check("unknown").is_err());
    assert!(pending(&Value::Null).is_err());
}

#[test]
fn rejects_invalid_trial_ids() {
    assert!(valid("abcdefgh-123_X"));
    for t in ["", "short", "../../abc", "abc12345\n", &"a".repeat(81)] {
        assert!(!valid(t));
    }
}
