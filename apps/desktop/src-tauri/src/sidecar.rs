use crate::{
    ipc_transport::IpcTransport, protocol::{self, CommandFailure, Identity, WITNESS_BIND},
    sidecar_log::{self, Diagnostics, LogTarget},
    witness_bridge::WitnessBridge,
};
use std::{
    env,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
const FAILED: &str = "unavailable";
const GRACEFUL: Duration = Duration::from_secs(8);
pub(crate) fn normalize_runtime_dir(dir: &Path) -> PathBuf {
    #[cfg(windows)]
    if let Some(drive) = dir.to_str().and_then(|s| s.strip_prefix(r"\\?\"))
        .filter(|s| matches!(s.as_bytes(), [b'A'..=b'Z' | b'a'..=b'z', b':', b'\\', ..]))
    { return drive.into(); }
    dir.to_owned()
}
pub struct Sidecar {
    child: Mutex<Option<OwnedChild>>,
    transport: std::sync::Arc<IpcTransport>,
}
struct OwnedChild {
    child: Child,
    #[cfg(windows)]
    job: Option<crate::win32_job::Job>,
    drains: Vec<JoinHandle<()>>,
    stop: sidecar_log::Stop,
    bridge: Option<WitnessBridge>,
    ready: bool,
}
impl Sidecar {
    pub fn start(
        dir: &Path, diagnostics: &Diagnostics, deadline: Instant, previous: Option<&Identity>,
    ) -> Result<(std::sync::Arc<Self>, Identity), &'static str> {
        Self::start_at(dir, None, diagnostics, deadline, previous)
    }
    pub(super) fn start_at(
        dir: &Path, home: Option<&Path>, diagnostics: &Diagnostics, deadline: Instant,
        previous: Option<&Identity>,
    ) -> Result<(std::sync::Arc<Self>, Identity), &'static str> {
        let mut child = Self::spawn(dir, home, diagnostics, deadline)?;
        let identity = child.verify_before(deadline)?;
        if previous.is_some_and(|old| !identity.replaces(old)) {
            return Err("identity_mismatch");
        }
        let bridge = child.bind_witness(deadline);
        if !child.is_alive() { return Err(FAILED); }
        remaining(deadline, Duration::from_secs(1))?;
        let owned = child.child.get_mut().map_err(|_| FAILED)?.as_mut().ok_or(FAILED)?;
        owned.bridge = bridge;
        owned.ready = true;
        if home.is_none() {
            diagnostics.bind(LogTarget::production(identity.instance_id()));
        }
        Ok((std::sync::Arc::new(child), identity))
    }
    fn bind_witness(&self, deadline: Instant) -> Option<WitnessBridge> {
        let bridge = WitnessBridge::start(self.transport.boot.witness_auth().ok()?, deadline).ok()?;
        let command = serde_json::json!({"kind": WITNESS_BIND, "port": bridge.port()});
        let reply = self.transport.dispatch_until(&command, || self.is_alive(), Some(deadline));
        // Do not retry a bind whose outcome may be ambiguous, or break verified chat.
        match reply {
            Ok(ack) if ack["ok"] == true && Instant::now() < deadline => Some(bridge),
            _ => None,
        }
    }
    #[cfg(test)]
    fn launch_with_home(dir: &Path, home_override: Option<&Path>) -> Result<Self, &'static str> {
        let mut sidecar = Self::spawn(dir, home_override, &Diagnostics::disabled(), Instant::now() + Duration::from_secs(if cfg!(windows) { 35 } else { 10 }))?;
        sidecar.child.get_mut().map_err(|_| FAILED)?.as_mut().ok_or(FAILED)?.ready = true;
        Ok(sidecar)
    }
    fn spawn(dir: &Path, home_override: Option<&Path>, diagnostics: &Diagnostics, deadline: Instant) -> Result<Self, &'static str> {
        let dir = normalize_runtime_dir(dir);
        let node = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
        let mut cmd = Command::new(node);
        cmd.arg(dir.join("apps").join("desktop").join("sidecar.ts"))
            .current_dir(dir).env_clear()
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(target_os = "macos")]
        if home_override.is_none() { crate::release_trial::forward(&mut cmd)?; }
        let p = protocol::product();
        let offline = p.offline_key();
        if home_override.is_some() || env::var(&offline).as_deref() == Ok("1") {
            cmd.env(&offline, "1");
        }
        #[cfg(target_os = "linux")]
        if home_override.is_none() {
            // Only the host's credential helper needs the user session bus, never the managed Python process.
            for key in ["DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"] {
                if let Some(value) = env::var_os(key) { cmd.env(key, value); }
            }
        }
        for key in ["HOME", "USERPROFILE", "LOCALAPPDATA", "XDG_DATA_HOME"] {
            if let Some(home) = home_override { cmd.env(key, home); }
            else if let Some(v) = env::var_os(key) { cmd.env(key, v); }
        }
        if let Some(home) = home_override {
            for key in ["TMPDIR", "TMP", "TEMP", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME"] { cmd.env(key, home); }
        }
        if let Some(v) = env::var_os("SystemRoot") { cmd.env("SystemRoot", v); }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // CLR and PowerShell need profile metadata, not inherited search paths or credentials.
            for key in ["WINDIR", "SystemDrive", "OS", "HOMEDRIVE", "HOMEPATH", "ProgramData",
                "ProgramFiles", "ProgramW6432", "ProgramFiles(x86)", "CommonProgramFiles", "ALLUSERSPROFILE", "USERNAME",
                "USERDOMAIN", "COMPUTERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"] {
                if let Some(value) = env::var_os(key) { cmd.env(key, value); }
            }
            for key in ["APPDATA", "TEMP", "TMP"] {
                if let Some(home) = home_override { cmd.env(key, home); }
                else if let Some(value) = env::var_os(key) { cmd.env(key, value); }
            }
            crate::win32_job::configure_helper(&mut cmd);
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let (hello, nonce) = p.hello()?;
        let handshake = Duration::from_secs(if cfg!(windows) { 35 } else { 15 });
        remaining(deadline, handshake)?;
        let child = cmd.spawn().map_err(|_| FAILED)?;
        let mut owned = OwnedChild {
            #[cfg(windows)]
            job: crate::win32_job::Job::attach(&child),
            child, drains: Vec::new(),
            stop: sidecar_log::Stop::default(), bridge: None, ready: false,
        };
        let stdout = owned.child.stdout.take().ok_or(FAILED)?;
        let stderr = owned.child.stderr.take().ok_or(FAILED)?;
        let (tx, rx) = mpsc::sync_channel(1);
        let stop = owned.stop.clone();
        owned.drains.push(sidecar_log::pipe_thread(stdout, stop, move |stdout| read_parent(stdout, tx))?);
        let diagnostics = diagnostics.sink();
        owned.drains.push(sidecar_log::pipe_thread(stderr, owned.stop.clone(), move |stderr| {
            sidecar_log::drain(stderr, |count| diagnostics.record(count));
        })?);
        // Newly created empty stdin pipe, only one short write is ever made to it.
        owned.child.stdin.as_mut().ok_or(FAILED)?.write_all(hello.as_bytes()).map_err(|_| FAILED)?;
        let frame = rx.recv_timeout(remaining(deadline, handshake)?).map_err(|err|
            if err == mpsc::RecvTimeoutError::Timeout { crate::ipc_policy::IPC_TIMEOUT } else { FAILED })??;
        let boot = frame.verify(&p, &nonce)?;
        Ok(Self { child: Mutex::new(Some(owned)), transport: std::sync::Arc::new(IpcTransport::new(boot)?) })
    }

    pub fn is_alive(&self) -> bool {
        self.child.lock().ok().and_then(|mut owned| {
            owned.as_mut()?.child.try_wait().ok().map(|exit| exit.is_none())
        }).unwrap_or(false)
    }

    pub fn close(&self, exited: bool) {
        let owned = self.child.lock().ok().and_then(|mut child| child.take());
        if let Some(mut owned) = owned {
            owned.ready &= !exited;
        }
    }

    #[cfg(test)]
    fn connection(&mut self) -> Result<&IpcTransport, &'static str> {
        if !self.is_alive() { return Err(FAILED); }
        Ok(&self.transport)
    }

    pub fn verify(&self) -> Result<Identity, &'static str> { self.verify_before(Instant::now() + Duration::from_secs(3)) }

    fn verify_before(&self, deadline: Instant) -> Result<Identity, &'static str> {
        if !self.is_alive() { return Err(FAILED); }
        let identity = self.transport.verify(remaining(deadline, Duration::from_secs(3))?)?;
        if !self.is_alive() { return Err(FAILED); }
        if Instant::now() >= deadline { return Err(crate::ipc_policy::IPC_TIMEOUT); }
        Ok(identity)
    }

    pub fn command(&self, command: &serde_json::Value) -> Result<serde_json::Value, CommandFailure> {
        if !self.is_alive() { return Err(CommandFailure { code: FAILED, unsent: true }); }
        self.transport.dispatch_until(command, || self.is_alive(), None)
    }
}

fn remaining(deadline: Instant, maximum: Duration) -> Result<Duration, &'static str> {
    let left = deadline.saturating_duration_since(Instant::now()).min(maximum);
    if left.is_zero() { Err(crate::ipc_policy::IPC_TIMEOUT) } else { Ok(left) }
}

fn read_parent(stdout: impl Read, tx: mpsc::SyncSender<Result<protocol::ParentFrame, &'static str>>) {
    let mut stdout = BufReader::new(stdout);
    let mut frame = Vec::new();
    let parsed = match (&mut stdout).take(4097).read_until(b'\n', &mut frame) {
        Ok(_) if frame.len() <= 4096 && frame.last() == Some(&b'\n') => {
            serde_json::from_slice::<protocol::ParentFrame>(&frame).map_err(|_| match serde_json::from_slice::<serde_json::Value>(&frame) {
                Ok(v) if v == serde_json::json!({"bootError":"busy"}) => "busy",
                Ok(v) if v == serde_json::json!({"bootError":"denied"}) => "denied",
                _ => "identity_mismatch",
            })
        }
        Ok(0) | Err(_) => Err(FAILED),
        _ => Err("identity_mismatch"),
    };
    let _ = tx.send(parsed);
    drop(frame);
    // The bootstrap is the only interpreted stdout frame; nothing else goes to a log.
    sidecar_log::drain(stdout, |_| {});
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        drop(self.bridge.take());
        // Keep drains running as EOF releases the ledger and managed processes.
        drop(self.child.stdin.take());
        let deadline = Instant::now() + if self.ready { GRACEFUL } else { Duration::ZERO };
        loop {
            if matches!(self.child.try_wait(), Ok(Some(_))) { break; }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                let _ = self.child.kill();
                let _ = self.child.wait();
                break;
            }
            thread::sleep(left.min(Duration::from_millis(25)));
        }
        #[cfg(windows)]
        drop(self.job.take());
        self.stop.finish();
        for drain in self.drains.drain(..) { let _ = drain.join(); }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::{Diagnostics, Instant, Sidecar};
    use ring::rand::{SecureRandom, SystemRandom};
    use serde_json::{json, Value};
    use std::{
        fs,
        io::Read,
        path::{Path, PathBuf},
    };

    #[test]
    fn elapsed_start_budget_is_timeout() {
        assert_eq!(super::remaining(Instant::now(), std::time::Duration::from_secs(1)), Err(crate::ipc_policy::IPC_TIMEOUT));
    }
    #[test]
    fn runtime_drive_prefix_only() {
        let plain = Path::new(r"C:\PiOS\runtime"); let verbatim = Path::new(r"\\?\C:\PiOS\runtime");
        for path in [plain, Path::new(r"\\?\UNC\server\share")] { assert_eq!(super::normalize_runtime_dir(path), path); }
        assert_eq!(super::normalize_runtime_dir(verbatim), if cfg!(windows) { plain } else { verbatim });
    }
    pub(crate) struct TestHome(PathBuf);

    impl TestHome {
        pub(crate) fn new() -> Self {
            // A repository-relative TMPDIR can itself be inside a protected product tree.
            // Use a new, exclusive directory under the canonical OS scratch root.
            #[cfg(unix)]
            let tmp = Path::new("/tmp").canonicalize().unwrap();
            #[cfg(windows)]
            let tmp = std::env::temp_dir().canonicalize().unwrap();
            let mut nonce = [0; 16];
            SystemRandom::new().fill(&mut nonce).unwrap();
            let path = tmp.join(format!("pios-sidecar-{}", hex::encode(nonce)));
            #[cfg_attr(not(unix), allow(unused_mut))]
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(&path).expect("create fresh sidecar home");
            // Install the cleanup guard only after exclusive creation, before any assertions.
            let home = Self(path);
            assert_eq!(home.0.canonicalize().unwrap(), home.0);
            home
        }

        pub(crate) fn path(&self) -> &Path {
            // The Node path guard expects an ordinary drive path, not a Windows device prefix.
            #[cfg(windows)]
            if let Some(drive_path) = self.0.to_str().unwrap().strip_prefix(r"\\?\") {
                return Path::new(drive_path);
            }
            &self.0
        }
    }

    impl Drop for TestHome {
        fn drop(&mut self) {
            let result = fs::remove_dir_all(&self.0);
            if !std::thread::panicking() {
                result.expect("remove isolated sidecar home");
            }
        }
    }

    pub(crate) fn terminate(sidecar: &Sidecar) {
        let mut child = sidecar.child.lock().unwrap();
        let child = &mut child.as_mut().unwrap().child;
        child.kill().unwrap();
        assert!(!child.wait().unwrap().success());
    }

    pub(crate) fn runtime() -> PathBuf {
        option_env!("PIOS_TEST_RUNTIME").map(PathBuf::from).unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("runtime"))
    }
    fn launch(home: &TestHome) -> Result<Sidecar, &'static str> {
        let runtime = crate::sidecar::tests::runtime().canonicalize().unwrap();
        Sidecar::launch_with_home(&runtime, Some(home.path()))
    }

    fn identity(sidecar: &mut Sidecar) -> Value {
        serde_json::to_value(sidecar.verify().expect("verify staged Node")).unwrap()
    }

    fn command(sidecar: &mut Sidecar, request: Value) -> Value {
        let reply = sidecar.connection().unwrap().command(request)
            .expect("signed response");
        assert_eq!(reply["ok"], true, "command failed: {}", reply["code"]);
        reply["value"].clone()
    }

    #[test]
    fn staged_node_witness_bind_preserves_verified_chat_and_follows_sidecar_drop() {
        use std::{net::{Ipv4Addr, TcpListener, TcpStream}, time::Duration};

        let home = TestHome::new();
        let runtime = crate::sidecar::tests::runtime().canonicalize().unwrap();
        let (sidecar, _) = Sidecar::start_at(&runtime, Some(home.path()), &Diagnostics::disabled(),
            Instant::now() + Duration::from_secs(if cfg!(windows) { 35 } else { 10 }), None).expect("verified startup");
        let port = sidecar.child.lock().unwrap().as_ref().unwrap().bridge.as_ref().map(|bridge| bridge.port());
        assert_eq!(sidecar.command(&json!({"kind":"runtime.view"})).ok().unwrap()["ok"], true);
        let (bind_port, expected) = if let Some(port) = port {
            assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_ok());
            (port, "conflict")
        } else {
            // Old staged Node rejects the command itself, not the startup or chat session.
            let reserved = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            (reserved.local_addr().unwrap().port(), "bad_request")
        };
        let reply = sidecar.command(&json!({"kind":super::WITNESS_BIND,"port":bind_port})).ok().unwrap();
        assert_eq!(reply["ok"], false);
        assert_eq!(reply["code"], expected);
        drop(sidecar);
        if let Some(port) = port { assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err()); }
    }

    #[test]
    fn staged_node_reports_all_managed_releases_without_an_account() {
        let home = TestHome::new();
        let mut sidecar = launch(&home).expect("stage the desktop runtime first");
        let kinds = ["antigravity", "codex", "claude-code", "opencode", "muse"];
        let status = command(&mut sidecar, json!({"kind": "cli.status"}));
        assert_eq!(status.as_object().unwrap().len(), kinds.len());
        for kind in kinds {
            let item = &status[kind];
            assert_eq!(item["installed"], false);
            assert!(item["operation"].is_null());
            assert_eq!(item["accounts"], json!({}));
            if cfg!(all(any(target_os = "macos", target_os = "linux", windows),
                        any(target_arch = "aarch64", target_arch = "x86_64"))) {
                assert!(item["availableVersion"].as_str().is_some_and(|s| !s.is_empty()));
            }
        }
        let invalid = sidecar.connection().unwrap().command(
            json!({"kind": "cli.login.start", "channel": "unknown", "accountId": "none"})
        ).expect("signed rejection");
        assert_eq!(invalid, json!({"ok": false, "code": "not_found"}));
    }

    #[test]
    fn staged_memory_service_is_opt_in_and_signed() {
        let home = TestHome::new();
        let mut sidecar = launch(&home).unwrap();
        let status = command(&mut sidecar, json!({"kind":"memory.hindsight.status"}));
        assert_eq!(status["version"], "1.3.0");
        assert_eq!(status["config"]["enabled"], false);
        assert_eq!(status["installed"], false);
        assert!(status["operation"].is_null());
        for invalid in [
            json!({"kind":"memory.hindsight.install","url":"invalid"}),
            json!({"kind":"memory.hindsight.configure","patch":{"command":"invalid"}}),
            json!({"kind":"memory.hindsight.exec"}),
            json!({"kind":"host.driver.install","mirror":"http://127.0.0.1:1/"})
        ] {
            let res = sidecar.connection().unwrap().command(invalid).expect("signed rejection");
            assert_eq!(res, json!({"ok":false,"code":"bad_request"}));
        }
    }

    #[test]
    fn staged_host_driver_is_opt_in_and_owner_commands_are_signed() {
        let home = TestHome::new();
        let mut sidecar = launch(&home).expect("stage the desktop runtime first");
        let status = command(&mut sidecar, json!({"kind":"host.driver.status"}));
        assert_eq!(status["installed"], false);
        assert_eq!(status["daemonRunning"], false);
        assert!(status["operation"].is_null() && status["progress"].is_null());
        assert!(status["permissionsGuide"].as_str().is_some_and(|text| !text.is_empty()));
        if cfg!(all(any(target_os = "macos", target_os = "linux", windows),
                    any(target_arch = "aarch64", target_arch = "x86_64"))) {
            assert_eq!(status["availableVersion"], "0.76.3");
        }
        for (invalid, code) in [
            (json!({"kind":"host.driver.install","url":"invalid"}), "bad_request"),
            (json!({"kind":"host.driver.cancel"}), "conflict"),
        ] {
            let reply = sidecar.connection().unwrap().command(invalid).expect("signed rejection");
            assert_eq!(reply, json!({"ok":false,"code":code}));
        }
        assert_eq!(command(&mut sidecar, json!({"kind":"host.driver.uninstall"})), status);
    }

    #[test]
    fn staged_node_authenticates_large_imports_without_lifting_other_limits() {
        let home = TestHome::new();
        let mut sidecar = launch(&home).expect("stage the desktop runtime first");
        let caps = command(&mut sidecar, json!({"kind": "tools.capabilities"}));
        assert!(caps["builtinBrowser"]["available"].is_boolean());
        assert_eq!(caps["assistantDesktop"]["available"], false);
        assert!(matches!(caps["assistantDesktop"]["reason"].as_str(),
            Some("desktop_runtime_missing" | "desktop_image_not_configured" | "desktop_unchecked")));
        assert_eq!(caps["hostControl"]["reason"], "host_driver_not_installed");
        // This crosses the normal 2 MiB IPC ceiling and exercises both HMACs on the actual wire.
        let content = "测".repeat(800_000);
        let file = command(&mut sidecar, json!({
            "kind": "import.put", "name": "资料.txt", "mediaType": "text/plain",
            "encoding": "utf8", "data": content
        }));
        assert_eq!(file["sizeBytes"], content.len());
        assert_eq!(file["isText"], true);
        let preview = command(&mut sidecar, json!({"kind": "import.read", "id": file["id"]}));
        assert_eq!(preview["sha256"], file["sha256"]);
        assert_eq!(preview["truncated"], true);
        assert_eq!(preview["content"].as_str().unwrap().len(), 262_143);
        let other = sidecar.connection().unwrap().command(json!({
            "kind": "skills.publish", "id": "oversized", "expectedVersion": 0, "body": content
        }));
        assert_eq!(other.unwrap_err(), "bad_request");
        let removed = command(&mut sidecar, json!({"kind": "import.remove", "id": file["id"]}));
        assert_eq!(removed["removed"], true);
        assert_eq!(command(&mut sidecar, json!({"kind": "import.list"})), json!([]));
    }

    fn initialize(sidecar: &mut Sidecar) -> Value {
        let platform = match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            other => other,
        };
        // Register only local metadata. No credential, model request, or provider is needed.
        command(
            sidecar,
            json!({
                "kind": "channel.put", "expectedRevision": 0,
                "channel": {
                    "id": "offline", "kind": "openai-compatible", "endpoint": "http://127.0.0.1:1",
                    "models": [{"id": "test", "platform": platform, "capabilities": {
                        "supportsTools": true, "supportsStreaming": false, "supportsAbort": true,
                        "nativeExecution": false, "supportsFast": false, "requiresIsolatedHome": false,
                        "supportsImageInput": false, "history": "ephemeral", "exactThinkingLevels": []
                    }}]
                }
            }),
        );
        command(
            sidecar,
            json!({
                "kind": "account.put", "expectedRevision": 1,
                "account": {"channel": "offline", "id": "local", "auth": "anonymous", "proxyId": null}
            }),
        );
        command(
            sidecar,
            json!({
                "kind": "company.initialize", "setup": {
                    "allowedModels": [{"provider": "offline", "model": "test"}],
                    "executive": {
                        "title": "总经理", "persona": "核对事实", "responsibilities": ["验收"],
                        "modelRoute": {"provider": "offline", "model": "test", "thinking": null, "fast": false},
                        "skillRefs": [], "toolCaps": [], "workspaceTemplate": "private", "hireReason": "测试"
                    }
                }
            }),
        )
    }

    #[test]
    fn staged_node_authenticates_commands_and_reopens_the_same_ledger() {
        let manifest: Value = serde_json::from_str(include_str!(
            "../../../../packages/contracts/src/product.json"
        ))
        .unwrap();
        let home = TestHome::new();
        let mut first = launch(&home).expect("run npm run stage:desktop before cargo test");
        let initial = identity(&mut first);
        assert_eq!(initial["productId"], "pios");
        assert_eq!(initial["protocolVersion"], 1);
        for key in ["productId", "protocolVersion", "buildId"] {
            assert_eq!(initial[key], manifest[key]);
        }
        let view = command(&mut first, json!({"kind": "runtime.view"}));
        assert_eq!(
            view,
            json!({"revision": 0, "channels": [], "accounts": [], "proxies": [], "failover": {}})
        );
        let snapshot = json!({"kind": "console.snapshot"});
        assert_eq!(
            first
                .connection()
                .unwrap()
                .command(snapshot.clone())
                .unwrap(),
            json!({"ok": false, "code": "not_found"})
        );
        let company = initialize(&mut first);
        let updated = command(&mut first, json!({
            "kind": "channel.failover.set", "expectedRevision": 2, "channel": "offline",
            "autoFailover": false, "order": ["local"]
        }));
        assert_eq!(updated["revision"], 3);
        assert_eq!(updated["failover"]["offline"], false);
        assert_eq!(updated["accounts"][0].get("cooldownUntil"), Some(&Value::Null));
        assert_eq!(updated["accounts"][0].get("cooldownReason"), Some(&Value::Null));
        let cleared = command(&mut first, json!({
            "kind": "account.cooldown.clear", "channel": "offline", "accountId": "local"
        }));
        assert_eq!(cleared, updated);
        let mut channel = cleared["channels"][0].clone();
        channel["endpoint"] = json!("http://127.0.0.1:1/@team/v1/responses");
        channel["kind"] = json!("openai-responses");
        let edited = command(&mut first, json!({
            "kind": "channel.update", "channelId": "offline", "expectedRevision": 3, "channel": channel,
            "accountUpdates": [{"id":"local","auth":"api_key","proxyId":null,"secret":"fixture-key"}]
        }));
        assert_eq!(edited["revision"], 4);
        assert_eq!(edited["accounts"][0]["profileRef"], cleared["accounts"][0]["profileRef"]);
        assert_eq!(edited["accounts"][0]["auth"], "api_key");
        assert!(!edited.to_string().contains("fixture-key"));
        channel["endpoint"] = json!("http://127.0.0.1:1/@other/v1/responses");
        let mut change = json!({
            "kind":"channel.update", "channelId":"offline", "expectedRevision":4, "channel":channel
        });
        let denied = first.connection().unwrap().command(change.clone()).expect("signed rejection");
        assert_eq!(denied, json!({"ok":false, "code":"conflict"}));
        change["confirmEndpointChange"] = json!(true);
        let updated = command(&mut first, change);
        assert_eq!(updated["revision"], 5);
        assert_eq!(updated["channels"][0], channel);
        assert_eq!(updated["failover"]["offline"], false);
        let console = command(&mut first, snapshot.clone());
        assert!(company["id"].is_string());
        assert!(company["executiveRoleId"].is_string());
        assert_eq!(console["company"], company);
        assert_eq!(console["executive"]["kind"], "executive");
        assert_eq!(console["executive"]["id"], company["executiveRoleId"]);
        assert_eq!(console["messages"], json!([]));
        assert_eq!(console["missions"], json!([]));
        assert_eq!(console["snapshotSeq"], console["cursor"]);
        assert!(console["cursor"].as_u64().unwrap() > 0);
        drop(first);

        let name = manifest["productName"].as_str().unwrap();
        let data = match std::env::consts::OS {
            "macos" => home.path().join("Library/Application Support").join(name),
            "windows" => home.path().join(format!("{name}-Data")),
            _ => home.path().join(manifest["productId"].as_str().unwrap()),
        };
        let db = data.join(manifest["dbFileName"].as_str().unwrap());
        let mut header = [0; 16];
        fs::File::open(db).unwrap().read_exact(&mut header).unwrap();
        assert_eq!(&header, b"SQLite format 3\0");
        let mut second = launch(&home).expect("writer lock must be released on drop");
        let reopened = identity(&mut second);
        assert_eq!(command(&mut second, json!({"kind":"runtime.view"})), updated);
        assert_eq!(reopened["instanceId"], initial["instanceId"]);
        assert_ne!(reopened["bootId"], initial["bootId"]);
        assert_eq!(command(&mut second, snapshot), console);
        drop(second);
    }

    #[test]
    fn staged_node_refuses_a_second_writer_but_not_an_independent_home() {
        let home = TestHome::new();
        let other = TestHome::new();
        let mut first = launch(&home).unwrap();
        let initial = identity(&mut first);
        assert!(launch(&home).is_err(), "concurrent writer admitted");
        let mut second = launch(&other).unwrap();
        assert_ne!(identity(&mut second)["instanceId"], initial["instanceId"]);
        assert_eq!(identity(&mut first), initial);
    }
}
