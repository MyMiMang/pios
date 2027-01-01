#![cfg(target_os = "macos")]

use super::{digest::digest, execute, private, swap::swap_bundles, Launcher};
use serde_json::{json, Value};
use std::fs::{self, DirBuilder, OpenOptions, Permissions};
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const TX: &str = "123456789abc";
const OLD: &str = "1.0.0-m1.0";
const NEW: &str = "1.0.0-m1.1";
static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64
}

fn bundle(app: &Path, build: &str, fingerprint: &str) {
    let runtime = app.join("Contents/Resources/runtime");
    fs::create_dir_all(&runtime).unwrap();
    fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
    fs::write(app.join("Contents/MacOS/pios-desktop"), build).unwrap();
    let manifest = json!({
        "version": 1, "schemaVersion": 16, "buildId": build, "fingerprint": fingerprint
    });
    fs::write(runtime.join("release-manifest.json"), manifest.to_string()).unwrap();
}

struct Root(PathBuf);
impl Drop for Root {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

struct Fixture {
    root: Root,
    app: PathBuf,
    stage: PathBuf,
    update: PathBuf,
    seal: Value,
}

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = Path::new("/tmp").canonicalize().unwrap();
        let dir = base.join(format!("pios-wd-{}-{nonce:x}", std::process::id()));
        DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let root = Root(dir);
        let update = root.0.join("update");
        for path in [&update, &root.0.join("ctl")] {
            DirBuilder::new().mode(0o700).create(path).unwrap();
        }
        OpenOptions::new().create_new(true).write(true).mode(0o600)
            .open(root.0.join("writer.lock")).unwrap();
        let app = root.0.join("PiOS.app");
        let stage = root.0.join(format!(".PiOS.app.pios-stage-{TX}"));
        bundle(&app, OLD, &"a".repeat(64));
        bundle(&stage, NEW, &"b".repeat(64));
        let seal = json!({
            "version": 1, "txId": TX, "createdAt": now(), "reason": "test_update",
            "swapBundle": true, "targetApp": app, "stageApp": stage, "rollbackSlot": stage,
            "bundleDigestFormat": "pios-bundle-sha256-v1",
            "oldBundleDigest": digest(&app).unwrap(), "newBundleDigest": digest(&stage).unwrap(),
            "oldBuild": OLD, "newBuild": NEW, "oldFingerprint": "a".repeat(64),
            "newFingerprint": "b".repeat(64), "oldAppPid": null, "oldSidecarPid": null,
            "previousBootId": "c".repeat(64), "expectedInstanceId": "d".repeat(64),
            "expectedCheckpointCount": 0, "sealedManifestHash": "e".repeat(64)
        });
        private::write(&update.join(format!("sealed-{TX}.json")), &seal).unwrap();
        Self { root, app, stage, update, seal }
    }

    fn check_pair(&self, swapped: bool) {
        let (old, new) = if swapped { (&self.stage, &self.app) } else { (&self.app, &self.stage) };
        assert_eq!(self.seal["oldBundleDigest"], digest(old).unwrap());
        assert_eq!(self.seal["newBundleDigest"], digest(new).unwrap());
    }

    fn check_final(&self, committed: bool) {
        assert!(!self.stage.exists());
        assert_eq!(self.seal[if committed { "newBundleDigest" } else { "oldBundleDigest" }], digest(&self.app).unwrap());
        let journal = private::read(&self.update.join("journal.json")).unwrap();
        assert_eq!(journal["txId"], TX);
        assert_eq!(journal["phase"], if committed { "Resumed" } else { "RolledBack" });
        assert_eq!(journal["failureReason"].is_null(), committed);
        assert!(!self.update.join("trial-lease.json").exists());
    }

    fn check_handback(&self) {
        let record = private::read(&self.update.join(format!("handback-{TX}.json"))).unwrap();
        assert_eq!(record["txId"], TX);
        assert_eq!(record["outcome"], "rolled_back");
        assert_eq!(record["authorizedBuild"], OLD);
        assert_eq!(record["authorizedFingerprint"], self.seal["oldFingerprint"]);
        assert_eq!(record["failedBuild"], NEW);
        assert_eq!(record["failedFingerprint"], self.seal["newFingerprint"]);
    }
}

fn decision(update: &Path, outcome: &str) {
    let record = private::read(&update.join(format!("decision-{TX}.json"))).unwrap();
    assert_eq!(record["txId"], TX);
    assert_eq!(record["decidedBy"], "watchdog");
    assert_eq!(record["outcome"], outcome);
    if outcome == "committed" {
        assert_eq!(record["bootId"], "f".repeat(64));
        assert_eq!(record["buildId"], NEW);
        assert_eq!(record["buildFingerprint"], "b".repeat(64));
    }
}

fn response(kind: &str, lease: &Value) -> Value {
    let boot = "f".repeat(64);
    let value = match kind {
        "probe" => json!({
            "ok": true, "txId": TX, "challengeEcho": lease["challenge"], "trialMode": true,
            "sideEffectsBlocked": true, "productId": "pios", "instanceId": "d".repeat(64),
            "bootId": boot, "previousBootId": "c".repeat(64), "buildId": NEW,
            "buildFingerprint": "b".repeat(64), "version": NEW, "schemaVersion": lease["expectedSchemaVersion"],
            "ledgerCompatible": true, "ipcHealthy": true, "toolBridgeReady": true,
            "toolBridgeDetail": "offline", "sealedManifestHash": "e".repeat(64),
            "expectedCheckpointCount": 0, "recoveryPlan": []
        }),
        "prepare" => json!({
            "ok": true, "txId": TX, "bootId": boot, "readyForCommit": true,
            "writerAcquired": true, "sideEffectsBlocked": true,
            "expectedCheckpointCount": 0, "sealedManifestHash": "e".repeat(64)
        }),
        "commit" => json!({
            "ok": true, "txId": TX, "bootId": boot, "resumedMissions": 0,
            "preservedApprovals": 0, "replayedInputs": 0
        }),
        "abort" => json!({"ok": true, "txId": TX, "aborted": true}),
        _ => panic!("unexpected release command {kind}"),
    };
    json!({"ok": true, "value": value})
}

fn serve(listener: UnixListener, stop: Receiver<()>, update: PathBuf, fail: &'static str) -> Vec<String> {
    let lease = private::read(&update.join("trial-lease.json")).unwrap();
    let mut calls = Vec::new();
    loop {
        let (mut stream, _) = match listener.accept() {
            Ok(pair) => pair,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                match stop.recv_timeout(Duration::from_millis(5)) {
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    _ => break,
                }
            }
            Err(e) => panic!("accept: {e}"),
        };
        stream.set_nonblocking(false).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let mut line = String::new();
        BufReader::new(&stream).read_line(&mut line).unwrap();
        let request: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(request["token"], "1".repeat(64));
        let command = &request["command"];
        assert_eq!(command["txId"], TX);
        assert_eq!(command["challenge"], lease["challenge"]);
        let kind = command["kind"].as_str().unwrap().strip_prefix("internal.release.").unwrap();
        calls.push(kind.to_owned());
        match kind {
            "commit" => decision(&update, "committed"),
            "abort" => decision(&update, "rollback"),
            _ => assert!(!update.join(format!("decision-{TX}.json")).exists()),
        }
        if kind == "commit" && fail == kind { break; }
        let reply = if kind == fail {
            json!({"ok": false, "code": "denied"})
        } else {
            response(kind, &lease)
        };
        writeln!(stream, "{reply}").unwrap();
        if matches!(kind, "abort" | "commit") {
            break;
        }
    }
    calls
}

struct Fake<'a> {
    fixture: &'a Fixture,
    fail: &'static str,
    server: Option<(Sender<()>, JoinHandle<Vec<String>>)>,
    launches: Vec<Option<String>>,
}

impl<'a> Fake<'a> {
    fn new(fixture: &'a Fixture, fail: &'static str) -> Self {
        Self { fixture, fail, server: None, launches: Vec::new() }
    }

    fn finish(&mut self) -> Vec<String> {
        let (stop, worker) = self.server.take().expect("trial not launched");
        drop(stop);
        worker.join().unwrap()
    }
}

impl Drop for Fake<'_> {
    fn drop(&mut self) {
        if let Some((stop, worker)) = self.server.take() {
            drop(stop);
            let _ = worker.join();
        }
    }
}

impl Launcher for Fake<'_> {
    fn launch(&mut self, app: &Path, tx: Option<&str>) -> io::Result<Option<super::ExitSignal>> {
        let f = self.fixture;
        assert_eq!(app, f.app);
        self.launches.push(tx.map(str::to_owned));
        if tx.is_none() {
            let journal = private::read(&f.update.join("journal.json"))?;
            if journal["phase"] == "Resumed" {
                decision(&f.update, "committed");
                f.check_final(true);
            } else {
                assert_eq!(journal["phase"], "RolledBack");
                decision(&f.update, "rollback");
                f.check_final(false);
                f.check_handback();
            }
            return Ok(None);
        }
        f.check_pair(true);
        assert_eq!(tx, Some(TX));
        let lease = private::read(&f.update.join("trial-lease.json"))?;
        assert_eq!(lease["txId"], TX);
        assert_eq!(lease["expectedBuild"], NEW);
        assert_eq!(lease["expectedFingerprint"], f.seal["newFingerprint"]);
        assert!(lease["deadline"].as_u64().unwrap() > now());
        assert!(!lease["challenge"].as_str().unwrap().is_empty());
        let ctl = f.root.0.join("ctl");
        let socket = ctl.join("ctl.sock");
        let listener = UnixListener::bind(&socket)?;
        fs::set_permissions(&socket, Permissions::from_mode(0o600))?;
        listener.set_nonblocking(true)?;
        private::write(&ctl.join("ctl.json"), &json!({
            "version": 1, "socket": socket, "token": "1".repeat(64), "pid": 2000000000,
            "instanceId": f.seal["expectedInstanceId"], "bootId": "f".repeat(64),
            "trialMode": true, "txId": TX, "startedAt": now(),
            "execPath": app.join("Contents/Resources/runtime/node")
        }))?;
        let (stop, rx) = mpsc::channel();
        let update = f.update.clone();
        let fail = self.fail;
        self.server = Some((stop, thread::spawn(move || serve(listener, rx, update, fail))));
        Ok(None)
    }
}

fn sealed(fail: &'static str, expected: &[&str]) {
    let _guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let f = Fixture::new();
    let mut fake = Fake::new(&f, fail);
    let result = execute("--sealed", &f.update.join(format!("sealed-{TX}.json")), &mut fake);
    assert_eq!(fake.finish(), expected, "execute: {result:?}");
    if fail.is_empty() {
        result.unwrap();
        assert_eq!(fake.launches, [Some(TX.to_owned())]);
        decision(&f.update, "committed");
        f.check_final(true);
        assert!(!f.update.join(format!("handback-{TX}.json")).exists());
    } else {
        assert_eq!(fake.launches, [Some(TX.to_owned()), None]);
        decision(&f.update, "rollback");
        f.check_final(false);
        f.check_handback();
    }
}

#[test]
fn sealed_commits_after_prepare() {
    sealed("", &["probe", "prepare", "commit"]);
}

#[test]
fn probe_denied_aborts_and_restarts_old() {
    sealed("probe", &["probe", "abort"]);
}

#[test]
fn prepare_denied_aborts_and_restarts_old() {
    sealed("prepare", &["probe", "prepare", "abort"]);
}

fn recover(phase: &str) {
    let _guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let f = Fixture::new();
    swap_bundles(&f.app, &f.stage).unwrap();
    f.check_pair(true);
    let mut journal = f.seal.clone();
    journal["phase"] = json!(phase);
    journal["updatedAt"] = json!(now());
    journal["failureReason"] = Value::Null;
    let path = f.update.join("journal.json");
    private::write(&path, &journal).unwrap();
    let committed = phase == "Committed";
    if committed {
        private::write(&f.update.join(format!("decision-{TX}.json")), &json!({
            "version": 1, "txId": TX, "outcome": "committed", "decidedBy": "watchdog",
            "buildId": NEW, "buildFingerprint": f.seal["newFingerprint"],
            "bootId": "f".repeat(64), "reason": "prepared", "decidedAt": now()
        })).unwrap();
    }
    let mut fake = Fake::new(&f, "");
    let exe = f.app.join("Contents/MacOS/pios_watchdog");
    let startup = Some((TX, exe.as_path()));
    let held = super::lock(&f.update).unwrap();
    assert_eq!(super::run("--recover", &f.update, &mut fake, startup).unwrap(), super::BUSY);
    drop(held);
    assert!(fake.launches.is_empty());
    assert_eq!(super::run("--recover", &f.update, &mut fake, startup).unwrap(), super::HANDLED);
    assert_eq!(super::run("--recover", &f.update, &mut fake, startup).unwrap(), super::BUSY);
    f.check_final(committed);
    assert_eq!(fake.launches, [None]);
    execute("--recover", &f.update, &mut fake).unwrap();
    f.check_final(committed);
    if committed {
        decision(&f.update, "committed");
        assert!(!f.update.join(format!("handback-{TX}.json")).exists());
    } else {
        decision(&f.update, "rollback");
        f.check_handback();
    }
}

#[test]
fn recover_swapped() {
    recover("Swapped");
}

#[test]
fn recover_probing() {
    recover("Probing");
}

#[test]
fn recover_prepared() {
    recover("Prepared");
}

#[test]
fn recover_committed_never_reverses_swap() {
    recover("Committed");
}

#[test]
fn lock_and_seal_are_private_and_exclusive() {
    let f = Fixture::new();
    let path = f.update.join(format!("sealed-{TX}.json"));
    let mut fake = Fake::new(&f, "");
    let held = super::lock(&f.update).unwrap();
    assert!(execute("--sealed", &path, &mut fake).is_err());
    drop(held);
    assert!(execute("--other", &path, &mut fake).is_err());
    fs::set_permissions(&path, Permissions::from_mode(0o644)).unwrap();
    assert!(execute("--sealed", &path, &mut fake).is_err());
    assert!(fake.launches.is_empty());
    assert!(!f.update.join("journal.json").exists());
}

#[test]
fn lost_commit_ack_cannot_reverse_the_decision() {
    let _guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let f = Fixture::new();
    let mut fake = Fake::new(&f, "commit");
    assert!(execute("--sealed", &f.update.join(format!("sealed-{TX}.json")), &mut fake).is_err());
    assert_eq!(fake.finish(), ["probe", "prepare", "commit"]);
    let path = f.update.join(format!("decision-{TX}.json"));
    let original = fs::read(&path).unwrap();
    execute("--recover", &f.update, &mut fake).unwrap();
    f.check_final(true);
    assert_eq!(fs::read(&path).unwrap(), original);
    assert!(!f.update.join(format!("handback-{TX}.json")).exists());
}

#[test]
fn exited_candidate_without_control_metadata_fails_fast() {
    let f = Fixture::new();
    let seal = serde_json::from_value(f.seal.clone()).unwrap();
    let exited = super::ExitSignal::new(true.into());
    let error = super::uds::wait(&f.root.0, &seal, now() + 2_000, Some(&exited)).unwrap_err();
    assert_eq!(error.to_string(), "candidate_exited");
}

#[test]
fn schema_and_slot_contract() {
    let f = Fixture::new();
    let mut s: super::Seal = serde_json::from_value(f.seal.clone()).unwrap();
    s.validate(false).unwrap();
    assert_eq!(s.schema_version, Some(16));
    s.schema_version = Some(17);
    assert!(s.validate(false).is_err());
    for app in [&f.app, &f.stage] {
        let file = app.join("Contents/Resources/runtime/release-manifest.json");
        let mut m: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        m["schemaVersion"] = json!(17);
        fs::write(file, m.to_string()).unwrap();
        assert_eq!(s.validate(false).is_ok(), app == &f.stage);
    }
    fs::remove_dir_all(&f.stage).unwrap();
    assert!(s.validate(false).is_err());
    std::os::unix::fs::symlink(&f.app, &f.stage).unwrap();
    assert!(s.validate(true).is_err());
    s.stage_app = Some(f.app.clone());
    s.rollback_slot = Some(f.app.clone());
    assert!(s.validate(true).is_err());
    assert!(f.app.is_dir());
}
