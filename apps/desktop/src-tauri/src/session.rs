use crate::{ipc_policy::IPC_RESTARTING, protocol::Identity, sidecar::Sidecar, sidecar_log::Diagnostics, voice_local::{Mirror, StartTicket}};
use serde_json::Value;
use std::{
    path::Path,
    sync::{mpsc, Arc, Condvar, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const UNAVAILABLE: &str = "unavailable";
const WINDOW: Duration = Duration::from_secs(30);
const RETRIES: usize = 3;
const POLL: Duration = Duration::from_millis(100);
#[cfg(windows)]
const START_LIMIT: Duration = Duration::from_secs(90);
#[cfg(windows)]
const START_ATTEMPT: Duration = Duration::from_secs(35);
#[cfg(not(windows))]
const START_LIMIT: Duration = Duration::from_secs(45);
#[cfg(not(windows))]
const START_ATTEMPT: Duration = Duration::from_secs(15);
const START_BACKOFF: [Duration; 6] = [
    Duration::from_millis(500), Duration::from_secs(1), Duration::from_secs(2),
    Duration::from_secs(4), Duration::from_secs(5), Duration::from_secs(6),
];

type Result<T> = std::result::Result<T, &'static str>;
type Started = Result<(Arc<Sidecar>, Identity)>;
type InitialReply = mpsc::Receiver<Result<Identity>>;

#[derive(Default)]
pub struct Session {
    lifecycle: Mutex<Lifecycle>,
    voice: Arc<Mutex<Mirror>>,
}

enum Lifecycle {
    Idle(Option<Identity>),
    Running(Supervisor),
    Closed,
}

impl Default for Lifecycle {
    fn default() -> Self { Self::Idle(None) }
}

struct Supervisor {
    shared: Arc<Shared>,
    worker: JoinHandle<()>,
}

struct Shared {
    state: Mutex<State>,
    changed: Condvar,
    voice: Arc<Mutex<Mirror>>,
}

struct State {
    slot: Slot,
    stopping: bool,
}

enum Slot {
    Starting,
    Recovering,
    Online(Arc<Sidecar>, String),
    Failed(&'static str, Option<Identity>),
}

impl Session {
    pub fn command(&self, command: Value) -> Result<Value> {
        let (shared, worker) = {
            let owner = self.lifecycle.lock().map_err(|_| UNAVAILABLE)?;
            let Lifecycle::Running(owner) = &*owner else { return Err(UNAVAILABLE); };
            (Arc::clone(&owner.shared), owner.worker.thread().clone())
        };
        let deadline = Instant::now() + WINDOW;
        let (first, boot_id) = shared.command_target(deadline)?;
        match first.command(&command) {
            Ok(value) => Ok(value),
            Err(failure) => {
                let alive = first.is_alive();
                self.invalidate_voice_transport(&boot_id, failure.code, alive);
                if !failure.unsent || alive { return Err(failure.code); }
                worker.unpark();
                let (replacement, boot_id) = shared.replacement(&first, deadline)?;
                replacement.command(&command).map_err(|err| {
                    self.invalidate_voice_transport(&boot_id, err.code, replacement.is_alive());
                    err.code
                })
            }
        }
    }

    pub fn invalidate_voice_window(&self) { if let Ok(mut voice) = self.voice.lock() { voice.invalidate(); } }
    pub fn with_voice<T>(&self, op: impl FnOnce(&mut Mirror) -> Result<T>) -> Result<T> {
        let lifecycle = self.lifecycle.lock().map_err(|_| UNAVAILABLE)?;
        let Lifecycle::Running(owner) = &*lifecycle else { return Err(UNAVAILABLE); };
        let (sidecar, boot_id) = owner.shared.voice_target()?;
        let mut voice = self.voice.lock().map_err(|_| UNAVAILABLE)?;
        if voice.boot_id() != Some(boot_id.as_str()) || !sidecar.is_alive() {
            voice.invalidate_connection(&boot_id);
            return Err(UNAVAILABLE);
        }
        let result = op(&mut voice);
        owner.worker.thread().unpark();
        result
    }

    pub fn matches_live_voice_scope(&self, window: &str, command: &Value) -> bool {
        self.with_voice(|voice| Ok(voice.matches_live(window, command, Instant::now()))).unwrap_or(false)
    }

    // Stop at IPC ingress even if the blocking pool or sidecar is unavailable.
    pub fn voice_ingress(&self, window: &str, command: &Value) -> Result<Option<StartTicket>> {
        match command["kind"].as_str() {
            Some("voice.mode.stop") => {
                self.voice.lock().map_err(|_| UNAVAILABLE)?.stop(window, command);
                Ok(None)
            }
            Some("voice.mode.start") => self.with_voice(|voice| Ok(Some(voice.ticket()))),
            _ => Ok(None),
        }
    }

    pub fn voice_command(&self, window: &str, command: Value, ticket: Option<StartTicket>,
                         still_focused: impl FnOnce() -> bool) -> Result<Value> {
        let shared = {
            let lifecycle = self.lifecycle.lock().map_err(|_| UNAVAILABLE)?;
            let Lifecycle::Running(owner) = &*lifecycle else { return Err(UNAVAILABLE); };
            Arc::clone(&owner.shared)
        };
        // Voice commands never wait on recovery or replay across boots.
        let (sidecar, boot_id) = shared.voice_target()?;
        if let Some(ticket) = &ticket {
            self.with_voice(|voice| {
                if voice.boot_id() == Some(boot_id.as_str()) && voice.accepts(ticket) { Ok(()) }
                else { Err("invalid_scope") }
            })?;
        }
        let response = sidecar.command(&command).map_err(|err| {
            self.invalidate_voice_transport(&boot_id, err.code, sidecar.is_alive());
            err.code
        })?;
        if let Some(ticket) = ticket.filter(|_| response["ok"] == true) {
            let focused = still_focused();
            self.with_voice(|voice| {
                if voice.boot_id() != Some(boot_id.as_str()) { return Err(UNAVAILABLE); }
                voice.register(ticket, window, focused, &command, &response, Instant::now())
            })?;
        } else if command["kind"] == "voice.mode.keepalive" {
            self.with_voice(|voice| {
                if voice.boot_id() != Some(boot_id.as_str()) { return Err(UNAVAILABLE); }
                voice.keepalive(window, &command, &response, Instant::now());
                Ok(())
            })?;
        }
        Ok(response)
    }

    fn invalidate_voice_transport(&self, boot_id: &str, code: &str, alive: bool) {
        if code != "identity_mismatch" && (code != UNAVAILABLE || alive) { return; }
        if let Ok(mut voice) = self.voice.lock() { voice.invalidate_connection(boot_id); }
    }

    pub fn verify(&self, dir: &Path) -> Result<Identity> {
        let dir = dir.to_owned();
        self.verify_with(move |diagnostics, deadline, previous| Sidecar::start(&dir, diagnostics, deadline, previous))
    }

    fn verify_with(&self, launch: impl FnMut(&Diagnostics, Instant, Option<&Identity>) -> Started + Send + 'static)
        -> Result<Identity> {
        // One worker owns all launches. Don't make concurrent IPC wait on startup I/O.
        let mut lifecycle = self.lifecycle.try_lock().map_err(|_| UNAVAILABLE)?;
        let previous = match &*lifecycle {
            Lifecycle::Idle(previous) => previous.clone(),
            Lifecycle::Closed => return Err(UNAVAILABLE),
            Lifecycle::Running(owner) => {
                let state = owner.shared.state.lock().map_err(|_| UNAVAILABLE)?;
                if state.stopping { return Err(UNAVAILABLE); }
                match &state.slot {
                    Slot::Failed(_, previous) => previous.clone(),
                    Slot::Starting | Slot::Recovering => return Err(IPC_RESTARTING),
                    Slot::Online(sidecar, boot_id) => {
                        let (sidecar, boot_id) = (Arc::clone(sidecar), boot_id.clone());
                        drop(state);
                        drop(lifecycle);
                        return sidecar.verify().inspect_err(|code| self.invalidate_voice_transport(&boot_id, code, sidecar.is_alive()));
                    }
                }
            }
        };
        // Failed is terminal: child cleanup has finished and the old worker cannot launch again.
        if let Lifecycle::Running(old) = std::mem::replace(&mut *lifecycle, Lifecycle::Idle(previous.clone())) {
            let _ = old.worker.join();
        }
        let (owner, initial) = Supervisor::start(Arc::clone(&self.voice), previous, launch)?;
        *lifecycle = Lifecycle::Running(owner);
        drop(lifecycle);
        initial.recv().map_err(|_| UNAVAILABLE)?
    }

    pub fn shutdown(&self) {
        if let Ok(mut voice) = self.voice.lock() { voice.disconnected(); }
        let owner = self.lifecycle.lock().ok().map(|mut slot| std::mem::replace(&mut *slot, Lifecycle::Closed));
        if let Some(Lifecycle::Running(owner)) = owner {
            if let Ok(mut state) = owner.shared.state.lock() {
                state.stopping = true;
            }
            owner.shared.changed.notify_all();
            owner.worker.thread().unpark();
            let _ = owner.worker.join();
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) { self.shutdown(); }
}

impl Shared {
    fn starting(voice: Arc<Mutex<Mirror>>) -> Self {
        Self { state: Mutex::new(State { slot: Slot::Starting, stopping: false }), changed: Condvar::new(), voice }
    }

    fn wait_backoff(&self, delay: Duration) -> bool {
        self.state.lock().ok()
            .and_then(|state| self.changed.wait_timeout_while(state, delay, |state| !state.stopping).ok())
            .is_some_and(|(state, _)| !state.stopping)
    }

    fn voice_target(&self) -> Result<(Arc<Sidecar>, String)> {
        let state = self.state.lock().map_err(|_| UNAVAILABLE)?;
        match &state.slot {
            Slot::Online(sidecar, boot_id) if !state.stopping => Ok((Arc::clone(sidecar), boot_id.clone())),
            Slot::Starting | Slot::Recovering if !state.stopping => Err(IPC_RESTARTING),
            Slot::Failed(code, _) => Err(code),
            _ => Err(UNAVAILABLE),
        }
    }

    fn command_target(&self, deadline: Instant) -> Result<(Arc<Sidecar>, String)> {
        let state = self.state.lock().map_err(|_| UNAVAILABLE)?;
        let time_left = deadline.saturating_duration_since(Instant::now());
        let (state, _) = self.changed.wait_timeout_while(state, time_left, |state| {
            !state.stopping && matches!(state.slot, Slot::Starting | Slot::Recovering)
        }).map_err(|_| UNAVAILABLE)?;
        match &state.slot {
            Slot::Online(current, boot_id) if !state.stopping => Ok((Arc::clone(current), boot_id.clone())),
            Slot::Starting | Slot::Recovering if !state.stopping => Err(IPC_RESTARTING),
            Slot::Failed(code, _) => Err(code),
            _ => Err(UNAVAILABLE),
        }
    }

    fn replacement(&self, first: &Arc<Sidecar>, deadline: Instant) -> Result<(Arc<Sidecar>, String)> {
        let state = self.state.lock().map_err(|_| UNAVAILABLE)?;
        let time_left = deadline.saturating_duration_since(Instant::now());
        let (state, _) = self.changed.wait_timeout_while(state, time_left, |state| {
            !state.stopping && match &state.slot {
                Slot::Online(current, _) => Arc::ptr_eq(first, current),
                Slot::Recovering => true,
                Slot::Starting | Slot::Failed(..) => false,
            }
        }).map_err(|_| UNAVAILABLE)?;
        match &state.slot {
            Slot::Online(current, boot_id) if !state.stopping && !Arc::ptr_eq(first, current)
                && Instant::now() < deadline => Ok((Arc::clone(current), boot_id.clone())),
            Slot::Starting | Slot::Recovering if !state.stopping => Err(IPC_RESTARTING),
            Slot::Failed(code, _) => Err(code),
            _ => Err(UNAVAILABLE),
        }
    }
}

impl Supervisor {
    fn start(
        voice: Arc<Mutex<Mirror>>, previous: Option<Identity>,
        launch: impl FnMut(&Diagnostics, Instant, Option<&Identity>) -> Started + Send + 'static,
    ) -> Result<(Self, InitialReply)> {
        let shared = Arc::new(Shared::starting(voice));
        let (tx, rx) = mpsc::sync_channel(1);
        let state = Arc::clone(&shared);
        let worker = thread::Builder::new()
            .spawn(move || supervise_with(&state, tx, previous, launch))
            .map_err(|_| UNAVAILABLE)?;
        Ok((Self { shared, worker }, rx))
    }
}

fn launch_initial<T>(mut launch: impl FnMut(Instant) -> Result<T>, mut now: impl FnMut() -> Instant,
                     mut wait: impl FnMut(Duration) -> bool) -> Result<T> {
    let end = now() + START_LIMIT;
    let mut last = UNAVAILABLE;
    let mut backoff = START_BACKOFF.into_iter();
    loop {
        let at = now();
        if at >= end { break; }
        match launch((at + START_ATTEMPT).min(end)) {
            Err(code @ ("busy" | "ipc_timeout")) => last = code,
            Err(UNAVAILABLE) => (),
            result => return result,
        }
        let Some(delay) = backoff.next() else { break; };
        let left = end.saturating_duration_since(now());
        if left.is_zero() || !wait(delay.min(left)) { break; }
    }
    Err(last)
}

fn supervise_with(
    shared: &Shared, initial: mpsc::SyncSender<Result<Identity>>, previous: Option<Identity>,
    mut launch: impl FnMut(&Diagnostics, Instant, Option<&Identity>) -> Started,
) {
    let state = &shared.state;
    let diagnostics = Diagnostics::start();
    let first = launch_initial(|deadline| {
        if stopping(state) { return Err(UNAVAILABLE); }
        launch(&diagnostics, deadline, previous.as_ref())
    }, Instant::now, |delay| shared.wait_backoff(delay));
    let mut started = match first {
        Ok(started) => started,
        Err(code) => {
            fail(shared, code, previous);
            let _ = initial.send(Err(code));
            return;
        }
    };
    let mut initial = Some(initial);
    let mut budget = RestartBudget::default();
    loop {
        let (sidecar, identity) = started;
        if let Ok(mut guard) = state.lock() {
            if guard.stopping { return; }
            if let Ok(mut voice) = shared.voice.lock() { voice.connected(identity.boot_id()); }
            guard.slot = Slot::Online(Arc::clone(&sidecar), identity.boot_id().to_owned());
        } else { return; }
        shared.changed.notify_all();
        if let Some(tx) = initial.take() { let _ = tx.send(Ok(identity.clone())); }
        while sidecar.is_alive() && !stopping(state) {
            let wait = shared.voice.lock().map_or(POLL, |mut voice| {
                let now = Instant::now();
                voice.expire(now);
                voice.next_expiry().map_or(POLL, |at| POLL.min(at.saturating_duration_since(now)))
            });
            thread::park_timeout(wait);
        }
        if let Ok(mut voice) = shared.voice.lock() { voice.disconnected(); }
        let exited = !sidecar.is_alive();
        let end = Instant::now() + WINDOW;
        if let Ok(mut guard) = state.lock() { guard.slot = Slot::Recovering; }
        sidecar.close(exited);
        if !exited { return; }
        started = loop {
            if stopping(state) { return; }
            let now = Instant::now();
            if now >= end || !budget.admit(now) {
                fail(shared, UNAVAILABLE, Some(identity));
                return;
            }
            match launch(&diagnostics, end, Some(&identity)) {
                Ok(started) => break started,
                Err(UNAVAILABLE) => thread::park_timeout(POLL),
                Err(code) => {
                    fail(shared, code, Some(identity));
                    return;
                }
            }
        };
    }
}

fn stopping(state: &Mutex<State>) -> bool {
    state.lock().map_or(true, |state| state.stopping)
}

fn fail(shared: &Shared, code: &'static str, previous: Option<Identity>) {
    if let Ok(mut state) = shared.state.lock() {
        state.slot = Slot::Failed(code, previous);
    }
    shared.changed.notify_all();
}

#[derive(Default)]
struct RestartBudget {
    attempts: [Option<Instant>; RETRIES],
}

impl RestartBudget {
    fn admit(&mut self, now: Instant) -> bool {
        for attempt in &mut self.attempts {
            if attempt.is_some_and(|at| now.saturating_duration_since(at) >= WINDOW) {
                *attempt = None;
            }
        }
        let Some(slot) = self.attempts.iter_mut().find(|at| at.is_none()) else { return false; };
        *slot = Some(now);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sidecar::tests::{terminate, TestHome};
    use serde_json::json;
    use std::cell::Cell;

    #[test]
    fn restores_the_same_instance_after_a_child_crash_without_ui_calls() {
        let home = TestHome::new();
        let runtime = crate::sidecar::tests::runtime();
        let (owner, rx) = Supervisor::start(Arc::default(), None, move |diag, deadline, prev| {
            Sidecar::start_at(&runtime, Some(home.path()), diag, deadline, prev)
        }).unwrap();
        let shared = Arc::clone(&owner.shared);
        let session = Session { lifecycle: Mutex::new(Lifecycle::Running(owner)), voice: Arc::clone(&shared.voice) };
        let identity = rx.recv_timeout(Duration::from_secs(if cfg!(windows) { 35 } else { 12 })).unwrap().unwrap();
        let (old, _) = shared.voice_target().unwrap();
        let view = json!({"kind": "runtime.view"});
        let snapshot = session.command(view.clone()).unwrap();
        assert_eq!(snapshot["ok"], true);
        // Synthetic signed-reply shape avoids depending on the parallel Node voice lane.
        let command = json!({"kind":"voice.mode.start","segmentId":"front","stt":"local_streaming"});
        let receipt = json!({"ok":true,"value":{"modeId":"12345678-abcd-43ff-a422-123456789abc",
            "generation":1,"bootId":identity.boot_id(),"leaseMs":3000}});
        session.with_voice(|voice| {
            voice.register(voice.ticket(), "main", true, &command, &receipt, Instant::now())
        }).unwrap();
        let old_ticket = session.voice_ingress("main", &command).unwrap().unwrap();
        let probe = Session::default(); // No supervisor competes to invalidate this mirror.
        probe.voice.lock().unwrap().connected(identity.boot_id());
        let ticket = probe.voice.lock().unwrap().ticket();
        probe.invalidate_voice_transport(identity.boot_id(), UNAVAILABLE, old.is_alive());
        assert!(probe.voice.lock().unwrap().accepts(&ticket));
        terminate(&old);
        probe.invalidate_voice_transport(identity.boot_id(), UNAVAILABLE, old.is_alive());
        assert!(!probe.voice.lock().unwrap().accepts(&ticket));
        let (new, boot) = shared.replacement(&old, Instant::now() + WINDOW).unwrap();
        session.with_voice(|voice| {
            assert_eq!(voice.boot_id(), Some(boot.as_str()));
            assert!(voice.next_expiry().is_none());
            assert!(!voice.accepts(&old_ticket));
            Ok(())
        }).unwrap();
        assert!(matches!(shared.replacement(&old, Instant::now()), Err(UNAVAILABLE)));
        assert!(!old.is_alive());
        assert!(new.verify().unwrap().replaces(&identity));
        assert_eq!(session.command(view).unwrap(), snapshot);
        session.shutdown();
        assert!(!new.is_alive());
    }

    #[test]
    fn shutdown_prevents_new_launches() {
        let session = Session::default();
        session.shutdown();
        assert!(matches!(session.verify(Path::new("unused")), Err(UNAVAILABLE)));
    }

    #[test]
    fn shutdown_interrupts_startup_backoff() {
        let mut session = Session::default();
        let shared = Arc::new(Shared::starting(Arc::clone(&session.voice)));
        let state = Arc::clone(&shared);
        let (tx, rx) = mpsc::channel();
        let worker = thread::spawn(move || {
            tx.send(None).unwrap();
            tx.send(Some(state.wait_backoff(Duration::from_secs(8)))).unwrap();
        });
        *session.lifecycle.get_mut().unwrap() = Lifecycle::Running(Supervisor { shared, worker });
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), None);
        let start = Instant::now();
        session.shutdown();
        assert!(start.elapsed() < Duration::from_secs(4), "shutdown waited for backoff to expire");
        assert_eq!(rx.try_recv().unwrap(), Some(false));
    }

    #[test]
    fn startup_preserves_reason() {
        for code in ["denied", "identity_mismatch", "busy", "ipc_timeout"] {
            let mut n = 0;
            let result = launch_initial::<()>(|_| { n += 1; Err(if n == 1 { code } else { UNAVAILABLE }) }, Instant::now, |_| true);
            assert_eq!(result, Err(code));
            assert_eq!(n, if matches!(code, "busy" | "ipc_timeout") { 7 } else { 1 });
        }
    }
    #[test]
    fn startup_backs_off_through_the_last_attempt_and_then_stops() {
        for succeeds in [true, false] {
            let time = Cell::new(Instant::now());
            let mut waits = Vec::new();
            let mut attempts = 0;
            let result = launch_initial(|deadline| {
                assert_eq!(deadline, time.get() + START_ATTEMPT);
                attempts += 1;
                if attempts == 7 && succeeds { Ok(()) } else { Err(UNAVAILABLE) }
            }, || time.get(), |delay| {
                waits.push(delay);
                time.set(time.get() + delay);
                true
            });
            assert_eq!(waits, [500, 1000, 2000, 4000, 5000, 6000].map(Duration::from_millis));
            assert_eq!(attempts, 7);
            assert_eq!(result, if succeeds { Ok(()) } else { Err(UNAVAILABLE) });
        }
    }

    #[test]
    fn startup_caps_attempt_and_wait_at_the_original_deadline() {
        let time = Cell::new(Instant::now());
        let end = time.get() + START_LIMIT;
        let mut waits = Vec::new();
        let result = launch_initial::<()>(|deadline| {
            assert_eq!(deadline, (time.get() + START_ATTEMPT).min(end));
            time.set(if deadline == end { end - Duration::from_millis(20) } else { deadline });
            Err(UNAVAILABLE)
        }, || time.get(), |delay| {
            waits.push(delay);
            time.set(time.get() + delay);
            true
        });
        assert_eq!(result, Err(UNAVAILABLE));
        assert_eq!(waits, [500, 1000, 20].map(Duration::from_millis));
        assert_eq!(time.get(), end);
    }

    #[test]
    fn supervisor_stops_after_three_unsuccessful_relaunches() {
        let home = Arc::new(TestHome::new());
        let runtime = crate::sidecar::tests::runtime();
        let (worker_home, worker_runtime) = (Arc::clone(&home), runtime.clone());
        let (attempted, attempts) = mpsc::channel();
        let session = Session::default();
        let identity = session.verify_with(move |diag, deadline, prev| match prev {
            None => Sidecar::start_at(&worker_runtime, Some(worker_home.path()), diag, deadline, prev),
            Some(prev) => { attempted.send((deadline, prev.clone())).unwrap(); Err(UNAVAILABLE) }
        }).unwrap();
        let shared = match &*session.lifecycle.lock().unwrap() {
            Lifecycle::Running(owner) => Arc::clone(&owner.shared),
            _ => unreachable!(),
        };
        let (old, _) = shared.voice_target().unwrap();
        terminate(&old);
        assert!(matches!(shared.replacement(&old, Instant::now() + Duration::from_secs(10)), Err(UNAVAILABLE)));
        assert!(matches!(shared.state.lock().unwrap().slot, Slot::Failed(UNAVAILABLE, _)));
        let attempts: Vec<_> = attempts.try_iter().collect();
        assert_eq!(attempts.len(), 3);
        assert!(attempts.iter().all(|(end, prev)| end == &attempts[0].0 && prev == &identity));

        let other_home = TestHome::new();
        let other_runtime = runtime.clone();
        assert!(matches!(session.verify_with(move |diag, deadline, prev| {
            Sidecar::start_at(&other_runtime, Some(other_home.path()), diag, deadline, prev)
        }), Err("identity_mismatch")));

        thread::scope(|scope| {
            let (entered, pending) = mpsc::channel();
            let (release, resume) = mpsc::channel();
            let (session, expected) = (&session, identity.clone());
            let retry = scope.spawn(move || session.verify_with(move |diag, deadline, prev| {
                assert!(prev == Some(&expected));
                entered.send(()).unwrap();
                resume.recv_timeout(Duration::from_secs(5)).unwrap();
                Sidecar::start_at(&runtime, Some(home.path()), diag, deadline, prev)
            }));
            pending.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(matches!(session.verify_with(|_, _, _| panic!("concurrent launch")), Err(IPC_RESTARTING)));
            release.send(()).unwrap();
            assert!(retry.join().unwrap().unwrap().replaces(&identity));
        });
    }

    #[test]
    fn supervisor_does_not_retry_identity_rejection() {
        let session = Session::default();
        let (attempted, attempts) = mpsc::channel();
        assert!(matches!(session.verify_with(move |_, _, previous| {
            assert!(previous.is_none());
            attempted.send(()).unwrap();
            Err("identity_mismatch")
        }), Err("identity_mismatch")));
        assert_eq!(attempts.try_iter().count(), 1);
        assert_eq!(session.with_voice(|_| Ok(())), Err("identity_mismatch"));
        // A new verify is explicit authorization for another fully verified startup, not an automatic retry.
        assert!(matches!(session.verify_with(|_, _, _| Err("bad_request")), Err("bad_request")));
    }

    #[test]
    fn reconciles_rolling_retries_after_a_stable_period() {
        let mut budget = RestartBudget::default();
        let now = Instant::now();
        assert!(budget.admit(now));
        assert!(budget.admit(now + Duration::from_secs(12)));
        assert!(budget.admit(now + Duration::from_secs(29)));
        assert!(!budget.admit(now + Duration::from_millis(29_999)));
        assert!(budget.admit(now + WINDOW));
        assert!(!budget.admit(now + WINDOW));
    }
}
