use std::{sync::{Mutex,Condvar},time::Duration};
pub(crate) const WITNESS_BIND: &str = "internal.host_witness.bind";

pub(crate) const DEFAULT_INPUT_LIMIT: usize = 2_097_152;
pub(crate) fn is_voice_mode(kind: &str) -> bool {
    matches!(kind, "voice.mode.start" | "voice.mode.keepalive" | "voice.mode.capture"
        | "voice.mode.transcribe" | "voice.mode.submit" | "voice.mode.stop" | "voice.mode.status")
}

pub(crate) fn requires_verification(kind: &str) -> bool {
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

pub(crate) fn input_limit(kind: &str) -> usize {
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

pub(crate) fn command_timeout(kind: &str) -> Duration {
    if is_voice_mode(kind) {
        return if kind == "voice.mode.transcribe" { Duration::from_secs(15) }
            else { Duration::from_millis(2_000) };
    }
    let limit = match kind {
        "import.put" | "import.upload.commit" | "import.batch_normalize" | "import.video_frames" => 120,
        "message.submit" | "run.steer" | "run.follow_up" => 30,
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

pub const IPC_BUSY: &str = "ipc_busy";
pub const IPC_RESTARTING: &str = "ipc_restarting";
pub const IPC_TIMEOUT: &str = "ipc_timeout";

#[derive(Clone, Copy)]
pub enum Lane { Verify, Control, Heavy, Poll, Transfer, MediaRead }

pub fn lane(kind: &str) -> Lane {
    match kind {
        "events.after" | "stream.after" | "ext.channels.weixin.qr_poll" => Lane::Poll,
        "import.put" | "import.upload.begin" | "import.upload.chunk" | "import.upload.commit"
        | "import.batch_normalize" | "import.video_frames" => Lane::Transfer,
        "import.read_chunk" | "import.list" => Lane::MediaRead,
        k if k.starts_with("import.") => Lane::Heavy,
        k if k.ends_with(".cancel") || k.ends_with(".stop") => Lane::Control,
        "state.view" | "voice.transcribe" | "voice.mode.transcribe" | "channel.models.discover"
        | "channel.test" | "runtime.quota.refresh" | "account.select" | "peer.ask"
        | "mcp.test" | "mcp.stdio.test" => Lane::Heavy,
        k if ["skills.import.", "memory.hindsight.", "desktop."]
            .iter().any(|p| k.starts_with(p)) => Lane::Heavy,
        _ => Lane::Control,
    }
}

#[derive(Default)]
pub struct Admission([Gate; Lane::MediaRead as usize + 1]);
#[derive(Default)]
struct Counts { active: usize, waiting: usize }
#[derive(Default)]
struct Gate { counts: Mutex<Counts>, changed: Condvar }
pub struct Permit<'a>(&'a Gate);

impl Admission {
    pub fn enter(&self, lane: Lane) -> Result<Permit<'_>, &'static str> {
        let (limit, ms) = match lane {
            Lane::Verify => (1, 50), Lane::Control => (8, 150),
            Lane::Heavy => (4, 200), Lane::Poll => (8, 50),
            Lane::Transfer => (4, 1500), Lane::MediaRead => (6, 800),
        };
        let gate = &self.0[lane as usize];
        let mut counts = gate.counts.lock().map_err(|_| IPC_BUSY)?;
        if counts.active >= limit {
            if counts.waiting >= limit { return Err(IPC_BUSY); }
            counts.waiting += 1;
            let (mut next, wait) = gate.changed.wait_timeout_while(counts, Duration::from_millis(ms),
                |c| c.active >= limit).map_err(|_| IPC_BUSY)?;
            next.waiting -= 1;
            if wait.timed_out() { return Err(IPC_BUSY); }
            counts = next;
        }
        counts.active += 1;
        Ok(Permit(gate))
    }
}

impl Drop for Permit<'_> {
    fn drop(&mut self) {
        if let Ok(mut counts) = self.0.counts.lock() {
            counts.active -= 1;
            self.0.changed.notify_one();
        }
    }
}

#[test]
fn reserved_verification_survives_saturation() {
    let pool = Admission::default();
    let mut active = Vec::new();
    for (kind, n) in [
        ("state.view", 4), ("events.after", 8), ("desktop.cancel", 8),
        ("import.upload.chunk", 4), ("import.read_chunk", 6),
    ] {
        active.extend((0..n).map(|_| pool.enter(lane(kind)).unwrap()));
        assert!(matches!(pool.enter(lane(kind)), Err(IPC_BUSY)));
    }
    let _verify = pool.enter(Lane::Verify).unwrap();
    drop(active);
    for kind in ["state.view", "events.after", "desktop.cancel", "import.put", "import.list"] {
        assert!(pool.enter(lane(kind)).is_ok());
    }
}

#[test]
fn uploads_survive_heavy_and_media_read_saturation() {
    let pool = Admission::default();
    let _heavy: Vec<_> = (0..4).map(|_| pool.enter(lane("state.view")).unwrap()).collect();
    let _reads: Vec<_> = (0..6).map(|_| pool.enter(lane("import.read_chunk")).unwrap()).collect();
    for kind in ["import.read_chunk", "import.list"] {
        assert!(matches!(lane(kind), Lane::MediaRead));
        assert!(!requires_verification(kind));
    }
    for kind in [
        "import.put", "import.upload.begin", "import.upload.chunk", "import.upload.commit",
        "import.batch_normalize", "import.video_frames",
    ] {
        assert!(matches!(lane(kind), Lane::Transfer));
        assert!(requires_verification(kind));
    }
    let _put = pool.enter(lane("import.put")).unwrap();
    let _chunk = pool.enter(lane("import.upload.chunk")).unwrap();
    assert!(matches!(lane("import.unknown"), Lane::Heavy));
}

#[test]
fn chat_writes_keep_control_lane_with_extended_timeout() {
    for kind in ["message.submit", "run.steer", "run.follow_up"] {
        assert!(matches!(lane(kind), Lane::Control));
        assert_eq!(command_timeout(kind), Duration::from_secs(30));
    }
}
