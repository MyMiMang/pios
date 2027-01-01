#[path = "bin/watchdog/private.rs"]
mod private;
use private::{ensure, read, write, valid, now};
use std::{env, fs, io, path::PathBuf, process::Command, sync::OnceLock};
use serde_json::{json, Value};
const KEY: &str = "PIOS_RELEASE_TRIAL_TX";
static TRIAL: OnceLock<(String, PathBuf)> = OnceLock::new();

pub fn start() -> io::Result<()> {
    let Some(raw) = env::var_os(KEY) else {
        return Ok(())
    };
    let tx = raw.to_str().filter(|t|valid(t)).ok_or(io::Error::other("invalid_trial"))?;
    let home = PathBuf::from(env::var_os("HOME").ok_or(io::Error::other("home"))?);
    let dir = home.join("Library/Application Support").join(crate::protocol::product().product_name).join("update");
    private::directory(&dir)?;
    let exe = env::current_exe()?.canonicalize()?;
    let app = exe.ancestors().nth(3).ok_or(io::Error::other("bundle"))?;
    let file = app.join("Contents/Resources/runtime/release-manifest.json");
    ensure(file.canonicalize()? == file && file.metadata()?.len() <= 8192, "manifest")?;
    let info: Value = serde_json::from_slice(&fs::read(file)?)?;
    let lease = read(&dir.join("trial-lease.json"))?;
    ensure(info["version"] == 1
        && info["schemaVersion"] == 16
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
fn rejects_invalid_trial_ids() {
    assert!(valid("abcdefgh-123_X"));
    for t in ["", "short", "../../abc", "abc12345\n", &"a".repeat(81)] {
        assert!(!valid(t));
    }
}
