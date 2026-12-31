use super::{bytes, product, Bootstrap, Client, Policy, Product, Read, Result, MISMATCH, UNAVAILABLE};
use ring::{digest, hmac};
use serde_json::Value;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub(crate) const WITNESS_BIND: &str = "internal.host_witness.bind";

const DEFAULT_INPUT_LIMIT: usize = 2_097_152;
// Keep the existing signed-response ceiling; it covers read chunks (at most 6 MiB of JSON)
// and bounded video frame replies without permitting an unbounded read.
const RESULT_LIMIT: u64 = 32 * 1024 * 1024;

pub(crate) fn is_voice_mode(kind: &str) -> bool {
    matches!(kind, "voice.mode.start" | "voice.mode.keepalive" | "voice.mode.capture"
        | "voice.mode.transcribe" | "voice.mode.submit" | "voice.mode.stop" | "voice.mode.status")
}

fn requires_verification(kind: &str) -> bool {
    is_voice_mode(kind)
        || kind.starts_with("desktop.")
        || kind.starts_with("permissions.")
        || kind.starts_with("chat.approval.") || kind == "decision.respond"
        || kind.starts_with("memory.hindsight.")
        || kind.starts_with("remote.")
        || kind.starts_with("peer.")
        || matches!(kind,
            "account.put" | "channel.update" | "channel.models.discover" | "channel.test" | "runtime.quota.refresh"
            | "channel.failover.set" | "account.cooldown.clear"
            | "mcp.put" | "mcp.test" | "import.put"
            | "import.upload.begin" | "import.upload.chunk" | "import.upload.commit"
            | "import.batch_normalize" | "import.video_frames"
            | "skills.import.bundle" | "skills.import.zip" | "skills.remove"
            | "workspace.dir.set" | "department.workspace.set" | "department.update" | "mcp.stdio.put" | "mcp.stdio.remove"
            | "task.owner.retry" | "incident.owner.resolve"
            | "routine.put" | "routine.remove" | "routine.run_now"
            | "voice.tts.status" | "voice.tts.install" | "voice.tts.cancel" | "voice.tts.uninstall"
            | "voice.kws.status" | "voice.kws.install" | "voice.kws.cancel" | "voice.kws.uninstall"
            | "voice.asr.status" | "voice.asr.install" | "voice.asr.cancel" | "voice.asr.uninstall"
            | "voice.config.set" | "voice.speak" | "voice.stop" | "voice.transcribe"
            | "ext.channels.put" | "ext.channels.remove" | "ext.channels.test" | "ext.channels.send"
            | "ext.channels.weixin.qr_start" | "ext.channels.weixin.qr_poll"
            | "evolution.reflect"
            | "host.driver.status" | "host.driver.install" | "host.driver.cancel"
            | "host.driver.uninstall" | WITNESS_BIND)
}

fn input_limit(kind: &str) -> usize {
    match kind {
        // JSON/Base64 wire envelopes, not business limits. The 50 MB attachment limit
        // lives in @pios/contracts: 50 MiB encodes to 69,905,068 bytes before JSON framing.
        "import.put" => 70 * 1024 * 1024,
        "import.upload.chunk" => 8 * 1024 * 1024, // 4 MiB chunk plus Base64 and JSON overhead.
        "desktop.files.push" => 18 * 1024 * 1024,
        "voice.transcribe" => 18 * 1024 * 1024,
        "voice.mode.transcribe" => 6 * 1024 * 1024,
        "skills.import.bundle" | "skills.import.zip" => 16 * 1024 * 1024,
        _ => DEFAULT_INPUT_LIMIT,
    }
}

fn command_timeout(kind: &str) -> Duration {
    if is_voice_mode(kind) {
        return if kind == "voice.mode.transcribe" { Duration::from_secs(15) }
            else { Duration::from_millis(2_000) };
    }
    let limit = match kind {
        "import.put" | "import.upload.commit" | "import.batch_normalize" | "import.video_frames" => 120,
        "peer.ask" => 130,
        "peer.connect" | "remote.tailscale.status" | "remote.tailscale.install"
        | "remote.tailscale.cancel" | "remote.tailscale.login" => 35,
        "peer.ping" | "remote.configure" | "remote.pair.create" | "peer.pair.create" => 20,
        "import.upload.begin" | "import.upload.chunk" | "import.read_chunk" => 45,
        "account.select" => 310,
        "desktop.runtime.status" | "desktop.runtime.install" | "desktop.runtime.cancel" | "desktop.runtime.open" => 30,
        "desktop.control" => 65,
        "desktop.view" => 15,
        "desktop.files.list" | "desktop.files.push" | "desktop.files.pull" | "desktop.files.remove" => 45,
        "desktop.status" | "desktop.start" | "desktop.stop" | "desktop.reset" | "desktop.remove" | "desktop.cancel" => 180,
        "memory.hindsight.start" => 240,
        "memory.hindsight.install" | "memory.hindsight.status" => 30,
        "memory.hindsight.stop" | "memory.hindsight.configure"
        | "memory.hindsight.cancel" | "memory.hindsight.rebuild" | "memory.hindsight.consolidate" => 180,
        "runtime.quota.refresh" => 90,
        "channel.models.discover" | "channel.test" | "cli.probe" | "cli.logout" => 40,
        "mcp.test" | "host.driver.cancel" | "host.driver.uninstall" => 20,
        "voice.asr.install" | "voice.asr.uninstall" | "voice.tts.install" | "voice.tts.uninstall"
        | "voice.kws.install" | "voice.kws.uninstall" => 30,
        "voice.speak" => 185,
        "ext.channels.weixin.qr_poll" => 45,
        "skills.import.bundle" | "skills.import.zip" | "mcp.stdio.test"
        | "routine.put" | "routine.remove" | "routine.run_now"
        | "voice.config.set" | "voice.transcribe"
        | "ext.channels.put" | "ext.channels.remove" | "ext.channels.test" | "ext.channels.send"
        | "ext.channels.weixin.qr_start"
        | "evolution.reflect" => 30,
        // Takeover can drain a 30s page operation before the 30s handoff. Neither waits on the user.
        "browser.takeover" => 65,
        "browser.release" => 35,
        "events.after" | "stream.after" => 30,
        "voice.stop" | "segment.rename" | "segment.remove" => 10,
        WITNESS_BIND => 5,
        _ => 10,
    };
    Duration::from_secs(limit)
}

// Requests and replies are authenticated over their actual wire bytes, not reserialized JSON.
struct Exchange<'a> {
    boot: &'a Bootstrap,
    product: &'a Product,
    origin: &'a str,
    nonce: String,
    stamp: String,
}

impl Exchange<'_> {
    fn frame(&self, side: &str, status: u16, bytes: &[u8]) -> String {
        let prefix = self.boot.frame(side, self.origin, "POST");
        let hash = hex::encode(digest::digest(&digest::SHA256, bytes).as_ref());
        format!("{}\n{}\n{}\n{}\n{}\n{}", prefix, self.product.command_path,
                self.nonce, self.stamp, status, hash)
    }

    fn auth(&self, body: &[u8]) -> Result<String> {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &bytes(&self.boot.session_token)?);
        let frame = self.frame("command", 0, body);
        Ok(hex::encode(hmac::sign(&key, frame.as_bytes()).as_ref()))
    }

    fn accept(&self, kind: &str, body: &[u8], proof: &str) -> Result<Value> {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &bytes(&self.boot.challenge_secret)?);
        let frame = self.frame("result", 200, body);
        hmac::verify(&key, frame.as_bytes(), &bytes(proof)?).map_err(|_| MISMATCH)?;
        let reply: Value = serde_json::from_slice(body).map_err(|_| MISMATCH)?;
        match reply.get("ok").and_then(Value::as_bool) {
            Some(true) if reply.get("value").is_some() ||
                (kind == WITNESS_BIND && reply.as_object().is_some_and(|fields| fields.len() == 1)) => Ok(reply),
            Some(false) if reply.get("code").and_then(Value::as_str).is_some() => Ok(reply),
            _ => Err(MISMATCH),
        }
    }
}

pub(crate) struct CommandFailure {
    pub code: &'static str,
    pub unsent: bool,
}

impl Bootstrap {
    pub(crate) fn dispatch(
        &self, command: &Value, alive: impl Fn() -> bool,
    ) -> std::result::Result<Value, CommandFailure> {
        self.dispatch_until(command, alive, None)
    }

    pub(crate) fn dispatch_until(
        &self, command: &Value, alive: impl Fn() -> bool, deadline: Option<Instant>,
    ) -> std::result::Result<Value, CommandFailure> {
        let mut unsent = true;
        self.exchange(command, deadline, || {
            if !alive() { return Err(UNAVAILABLE); }
            // Once handed to HTTP, even a timeout or invalid reply is ambiguous.
            unsent = false;
            Ok(())
        }).map_err(|code| CommandFailure { code, unsent: unsent && code == UNAVAILABLE })
    }

    #[cfg(test)]
    pub fn command(&self, command: Value) -> Result<Value> {
        self.exchange(&command, None, || Ok(()))
    }

    fn exchange(&self, command: &Value, deadline: Option<Instant>, before_send: impl FnOnce() -> Result<()>) -> Result<Value> {
        let kind = command.get("kind").and_then(Value::as_str).ok_or("bad_request")?;
        let deadline = if is_voice_mode(kind) {
            let at = Instant::now() + command_timeout(kind);
            Some(deadline.map_or(at, |earlier| earlier.min(at)))
        } else { deadline };
        let within = |max: Duration| {
            let timeout = deadline.map_or(max, |at| max.min(at.saturating_duration_since(Instant::now())));
            if timeout.is_zero() { Err(UNAVAILABLE) } else { Ok(timeout) }
        };
        let p = product();
        self.validate(&p)?;
        let body = serde_json::to_vec(command).map_err(|_| "bad_request")?;
        if body.len() > input_limit(kind) { return Err("bad_request"); }
        if requires_verification(kind) {
            self.verify_with_timeout(within(Duration::from_secs(3))?)?;
        }
        let origin = if cfg!(windows) { &p.windows_origin } else { &p.desktop_origin };
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| UNAVAILABLE)?.as_millis().to_string();
        let (_, nonce) = p.hello()?;
        let exchange = Exchange { boot: self, product: &p, origin, nonce, stamp };
        let url = format!("http://{}:{}{}", p.host, self.port, p.command_path);
        let client = Client::builder()
            .connect_timeout(within(Duration::from_secs(3))?).no_proxy().redirect(Policy::none())
            .retry(reqwest::retry::never())
            .build().map_err(|_| UNAVAILABLE)?;
        let mut request = client.post(url);
        if body.len() > DEFAULT_INPUT_LIMIT {
            let envelope = format!("import.put:{}", body.len());
            request = request.header("X-Pios-Import-Proof", exchange.auth(envelope.as_bytes())?);
        }
        let res = request
            .header("Content-Type", "application/json")
            .header("Origin", origin.as_str())
            .header("Authorization", format!("Pios-HMAC {}", exchange.auth(&body)?))
            .header("X-Pios-Challenge", exchange.nonce.as_str())
            .header("X-Pios-Time", exchange.stamp.as_str())
            .timeout(within(command_timeout(kind))?).body(body).build().map_err(|_| UNAVAILABLE)?;
        before_send()?;
        let res = client.execute(res).map_err(|_| UNAVAILABLE)?;
        if res.status().as_u16() != 200 ||
            res.headers().get("content-type").and_then(|v| v.to_str().ok()) != Some("application/json") ||
            res.headers().get_all("x-pios-proof").iter().count() != 1 {
            return Err(MISMATCH);
        }
        let proof = res.headers().get("x-pios-proof").and_then(|v| v.to_str().ok()).ok_or(MISMATCH)?.to_owned();
        let mut data = Vec::new();
        res.take(RESULT_LIMIT + 1).read_to_end(&mut data).map_err(|_| UNAVAILABLE)?;
        if data.len() as u64 > RESULT_LIMIT { return Err(MISMATCH); }
        let reply = exchange.accept(kind, &data, &proof)?;
        if is_voice_mode(kind) && deadline.is_some_and(|at| Instant::now() >= at) { return Err(UNAVAILABLE); }
        Ok(reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hindsight_commands_require_verification_and_allow_cold_start() {
        assert!(requires_verification("chat.approval.grants.clear"));
        for (action, seconds) in [("start", 240), ("install", 30), ("status", 30), ("stop", 180),
            ("configure", 180), ("cancel", 180), ("rebuild", 180), ("consolidate", 180)] {
            let kind = format!("memory.hindsight.{action}");
            assert!(requires_verification(&kind), "{kind}");
            assert_eq!(command_timeout(&kind), Duration::from_secs(seconds), "{kind}");
        }
    }

    #[test]
    fn attachment_commands_keep_their_transport_policy() {
        let mib = 1024 * 1024;
        for (kind, envelope_mib, timeout_secs, verify) in [
            ("import.put", 70, 120, true),
            ("import.upload.begin", 2, 45, true),
            ("import.upload.chunk", 8, 45, true),
            ("import.upload.commit", 2, 120, true),
            ("import.batch_normalize", 2, 120, true),
            ("import.video_frames", 2, 120, true),
            ("import.read_chunk", 2, 45, false),
            ("runtime.view", 2, 10, false),
        ] {
            assert_eq!(input_limit(kind), envelope_mib * mib, "{kind}");
            assert_eq!(command_timeout(kind), Duration::from_secs(timeout_secs), "{kind}");
            assert_eq!(requires_verification(kind), verify, "{kind}");
        }
    }

    #[test]
    fn only_mode_transcribe_gets_the_larger_bounded_envelope_and_deadline() {
        let boot = super::super::tests::sample();
        assert!(command_timeout("voice.speak").as_secs() >= 45);
        for kind in ["voice.tts.install", "voice.tts.uninstall", "voice.tts.status", "voice.tts.cancel",
                     "voice.kws.install", "voice.kws.uninstall", "voice.kws.status", "voice.kws.cancel",
                     "voice.asr.install", "voice.asr.uninstall", "voice.asr.status", "voice.asr.cancel"] {
            assert!(requires_verification(kind));
            if kind.ends_with("install") { assert_eq!(command_timeout(kind).as_secs(), 30); }
        }
        for kind in ["voice.mode.start", "voice.mode.keepalive", "voice.mode.capture",
                     "voice.mode.transcribe", "voice.mode.submit", "voice.mode.stop", "voice.mode.status"] {
            let transcribe = kind == "voice.mode.transcribe";
            let size = if transcribe { 6 * 1024 * 1024 } else { DEFAULT_INPUT_LIMIT };
            assert_eq!(input_limit(kind), size);
            assert_eq!(command_timeout(kind).as_millis(), if transcribe { 15_000 } else { 2_000 });
            assert!(requires_verification(kind));
            let mut command = serde_json::json!({"kind":kind,"padding":""});
            let overhead = serde_json::to_vec(&command).unwrap().len();
            // Expired by construction: exactly the limit passes size validation but
            // cannot reach verification or HTTP; one extra byte fails size validation.
            for (length, expected) in [(size, UNAVAILABLE), (size + 1, "bad_request")] {
                command["padding"] = "A".repeat(length - overhead).into();
                assert_eq!(boot.exchange(&command, Some(Instant::now()), || panic!("offline")), Err(expected));
            }
        }
        assert_eq!(input_limit("voice.mode.transcribe.extra"), DEFAULT_INPUT_LIMIT);
        assert_eq!(input_limit("voice.transcribe"), 18 * 1024 * 1024);
    }

    #[test]
    fn base64_attachment_payloads_fit_with_json_overhead() {
        // Test wire byte counts, not decoded attachment limits (owned by @pios/contracts).
        let import_put_base64 = 69_905_068;
        let chunk_base64 = (4_usize * 1024 * 1024).div_ceil(3) * 4;
        let json_overhead = 4096;
        assert!(import_put_base64 + json_overhead <= input_limit("import.put"));
        assert!(chunk_base64 + json_overhead <= input_limit("import.upload.chunk"));
        assert!(chunk_base64 + json_overhead > input_limit("import.upload.begin"));
    }

    #[test]
    fn dispatch_only_reports_unsent_before_the_http_handoff() {
        use std::{io::Write, net::TcpListener, sync::atomic::{AtomicBool, Ordering}};

        let mut boot = super::super::tests::sample();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        boot.port = listener.local_addr().unwrap().port();
        let command = serde_json::json!({"kind": "runtime.view"});
        match boot.dispatch(&command, || false) {
            Err(failure) => assert!(failure.unsent),
            Ok(_) => panic!("command sent to an offline generation"),
        }
        listener.set_nonblocking(true).unwrap();
        assert_eq!(listener.accept().err().unwrap().kind(), std::io::ErrorKind::WouldBlock);

        let received = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let deadline = std::time::Instant::now() + Duration::from_secs(3);
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(err) if err.kind() == std::io::ErrorKind::WouldBlock
                            && std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(5)),
                        Err(err) => panic!("test server failed to accept: {err}"),
                    }
                };
                stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut header = [0; 5];
                stream.read_exact(&mut header).unwrap();
                assert_eq!(&header, b"POST ");
                received.store(true, Ordering::Relaxed);
                let _ = stream.write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            });
            match boot.dispatch(&command, || true) {
                Err(failure) => assert!(!failure.unsent),
                Ok(_) => panic!("unsigned result accepted"),
            }
        });
        assert!(received.load(Ordering::Relaxed));
    }

    #[test]
    fn business_vectors_match_node() {
        let p = product();
        let boot = super::super::tests::sample();
        let x = Exchange { boot: &boot, product: &p, origin: &p.desktop_origin,
            nonce: "55".repeat(32), stamp: "1800000000000".into() };
        let mac = x.auth(br#"{"kind":"runtime.view"}"#).unwrap();
        assert_eq!(mac, "0f206143260217a437e4958a304f758b231ca1572e279e35fe03aee9003524e6");
        let proof = "d8441a93a65fd38c1c4c40a003ae4983355c8723cdfef5771d8e5364ec60a3f0";
        assert!(x.accept("runtime.view", br#"{"ok":true,"value":{}}"#, proof).is_ok());
        assert!(x.accept("runtime.view", br#"{"ok":true,"value":[]}"#, proof).is_err());
    }

    #[test]
    fn only_internal_bind_accepts_a_signed_bare_ack() {
        let p = product();
        let boot = super::super::tests::sample();
        let x = Exchange { boot: &boot, product: &p, origin: &p.desktop_origin,
            nonce: "55".repeat(32), stamp: "1800000000000".into() };
        let body = br#"{"ok":true}"#;
        let key = hmac::Key::new(hmac::HMAC_SHA256, &bytes(&boot.challenge_secret).unwrap());
        let proof = hex::encode(hmac::sign(&key, x.frame("result", 200, body).as_bytes()).as_ref());
        assert!(x.accept(WITNESS_BIND, body, &proof).is_ok());
        assert!(x.accept("runtime.view", body, &proof).is_err());
        assert!(x.accept(WITNESS_BIND, body, &"00".repeat(32)).is_err());
        assert!(requires_verification(WITNESS_BIND));
        assert_eq!(command_timeout(WITNESS_BIND), Duration::from_secs(5));
    }

    #[test]
    fn remote_and_peer_commands_keep_verification_and_timeouts() {
        for (kind, secs) in [
            ("peer.ask", 130),
            ("peer.connect", 35),
            ("peer.ping", 20),
            ("peer.pair.create", 20),
            ("peer.list", 10),
            ("remote.configure", 20),
            ("remote.pair.create", 20),
            ("remote.status", 10),
            ("remote.tailscale.status", 35),
            ("remote.tailscale.install", 35),
            ("remote.tailscale.cancel", 35),
            ("remote.tailscale.login", 35),
        ] {
            assert!(requires_verification(kind), "{kind}");
            assert_eq!(command_timeout(kind), Duration::from_secs(secs), "{kind}");
        }
    }
}
