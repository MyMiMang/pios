use crate::{protocol::Identity, sidecar::Sidecar, sidecar_log::Diagnostics, voice_local::{Mirror, StartTicket}};
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const UNAVAILABLE: &str = "unavailable";
const WINDOW: Duration = Duration::from_secs(30);
const RETRIES: usize = 3;
const POLL: Duration = Duration::from_millis(100);

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
pub struct Session {
    lifecycle: Mutex<Lifecycle>,
    voice: Arc<Mutex<Mirror>>,
}

#[derive(Default)]
enum Lifecycle {
    #[default]
    Idle,
    Running(Supervisor),
    Closed,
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
    Failed(&'static str),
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
                self.invalidate_voice_transport(&boot_id, failure.code);
                if !failure.unsent || first.is_alive() { return Err(failure.code); }
                worker.unpark();
                let (replacement, boot_id) = shared.replacement(&first, deadline)?;
                replacement.command(&command).map_err(|err| {
                    self.invalidate_voice_transport(&boot_id, err.code);
                    err.code
                })
            }
        }
    }

    pub fn invalidate_voice_window(&self) {
        if let Ok(mut voice) = self.voice.lock() { voice.invalidate(); }
    }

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
        let response = match sidecar.command(&command) {
            Ok(response) => response,
            Err(failure) => {
                self.invalidate_voice_transport(&boot_id, failure.code);
                return Err(failure.code);
            }
        };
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

    fn invalidate_voice_transport(&self, boot_id: &str, code: &str) {
        if matches!(code, "identity_mismatch" | UNAVAILABLE) {
            if let Ok(mut voice) = self.voice.lock() { voice.invalidate_connection(boot_id); }
        }
    }

    pub fn verify(&self, dir: &Path) -> Result<Identity> {
        // One worker owns all launches. Don't make concurrent IPC wait on its startup I/O.
        let sidecar = {
            let mut supervisor = self.lifecycle.try_lock().map_err(|_| UNAVAILABLE)?;
            match &*supervisor {
                Lifecycle::Running(owner) => owner.shared.voice_target()?,
                Lifecycle::Closed => return Err(UNAVAILABLE),
                Lifecycle::Idle => {
                    let (owner, initial) = Supervisor::start(dir.to_owned(), Arc::clone(&self.voice))?;
                    *supervisor = Lifecycle::Running(owner);
                    drop(supervisor);
                    return initial.recv().map_err(|_| UNAVAILABLE)?;
                }
            }
        };
        let (sidecar, boot_id) = sidecar;
        sidecar.verify().inspect_err(|code| self.invalidate_voice_transport(&boot_id, code))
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
    fn voice_target(&self) -> Result<(Arc<Sidecar>, String)> {
        let state = self.state.lock().map_err(|_| UNAVAILABLE)?;
        match &state.slot {
            Slot::Online(sidecar, boot_id) if !state.stopping => Ok((Arc::clone(sidecar), boot_id.clone())),
            Slot::Failed(code) => Err(code),
            _ => Err(UNAVAILABLE),
        }
    }

    fn command_target(&self, deadline: Instant) -> Result<(Arc<Sidecar>, String)> {
        let state = self.state.lock().map_err(|_| UNAVAILABLE)?;
        let time_left = deadline.saturating_duration_since(Instant::now());
        let (state, _) = self.changed.wait_timeout_while(state, time_left, |state| {
            !state.stopping && matches!(state.slot, Slot::Recovering)
        }).map_err(|_| UNAVAILABLE)?;
        match &state.slot {
            Slot::Online(current, boot_id) if !state.stopping => Ok((Arc::clone(current), boot_id.clone())),
            Slot::Failed(code) => Err(code),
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
                Slot::Starting | Slot::Failed(_) => false,
            }
        }).map_err(|_| UNAVAILABLE)?;
        match &state.slot {
            Slot::Online(current, boot_id) if !state.stopping && !Arc::ptr_eq(first, current)
                && Instant::now() < deadline => Ok((Arc::clone(current), boot_id.clone())),
            Slot::Failed(code) => Err(code),
            _ => Err(UNAVAILABLE),
        }
    }
}

impl Supervisor {
    fn start(dir: PathBuf, voice: Arc<Mutex<Mirror>>) -> Result<(Self, std::sync::mpsc::Receiver<Result<Identity>>)> {
        let shared = Arc::new(Shared {
            state: Mutex::new(State { slot: Slot::Starting, stopping: false }),
            changed: Condvar::new(),
            voice,
        });
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let state = Arc::clone(&shared);
        let worker = thread::Builder::new()
            .spawn(move || supervise(&dir, &state, tx))
            .map_err(|_| UNAVAILABLE)?;
        Ok((Self { shared, worker }, rx))
    }
}

fn supervise(
    dir: &Path,
    shared: &Shared,
    initial: std::sync::mpsc::SyncSender<Result<Identity>>,
) {
    supervise_with(shared, initial, |diagnostics, deadline, previous| {
        Sidecar::start(dir, diagnostics, deadline, previous)
    });
}

fn supervise_with(
    shared: &Shared,
    initial: std::sync::mpsc::SyncSender<Result<Identity>>,
    mut launch: impl FnMut(&Diagnostics, Instant, Option<&Identity>) -> Result<(Arc<Sidecar>, Identity)>,
) {
    let state = &shared.state;
    let diagnostics = Diagnostics::start();
    let mut budget = RestartBudget::default();
    let mut previous = None;
    let mut recovery_deadline = None;
    let mut initial = Some(initial);
    loop {
        if stopping(state) { return; }
        let now = Instant::now();
        let deadline = if let Some(end) = recovery_deadline {
            if now >= end || !budget.admit(now) {
                fail(shared, UNAVAILABLE, initial.take());
                return;
            }
            end
        } else {
            now + Duration::from_secs(10)
        };
        match launch(&diagnostics, deadline, previous.as_ref()) {
            Ok((sidecar, identity)) => {
                if let Ok(mut guard) = state.lock() {
                    if guard.stopping { return; }
                    if let Ok(mut voice) = shared.voice.lock() { voice.connected(identity.boot_id()); }
                    guard.slot = Slot::Online(Arc::clone(&sidecar), identity.boot_id().to_owned());
                } else { return; }
                shared.changed.notify_all();
                if let Some(tx) = initial.take() { let _ = tx.send(Ok(identity.clone())); }
                previous = Some(identity);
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
                recovery_deadline = Some(Instant::now() + WINDOW);
                if let Ok(mut guard) = state.lock() { guard.slot = Slot::Recovering; }
                sidecar.close(exited);
                if !exited { return; }
            }
            Err(code) => {
                if code != UNAVAILABLE {
                    fail(shared, code, initial.take());
                    return;
                }
                recovery_deadline.get_or_insert_with(|| Instant::now() + WINDOW);
                thread::park_timeout(POLL);
            }
        }
    }
}

fn stopping(state: &Mutex<State>) -> bool {
    state.lock().map_or(true, |state| state.stopping)
}

fn fail(shared: &Shared, code: &'static str, initial: Option<std::sync::mpsc::SyncSender<Result<Identity>>>) {
    if let Ok(mut state) = shared.state.lock() {
        state.slot = Slot::Failed(code);
    }
    shared.changed.notify_all();
    if let Some(tx) = initial { let _ = tx.send(Err(code)); }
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

    #[test]
    fn restores_the_same_instance_after_a_child_crash_without_ui_calls() {
        let home = TestHome::new();
        let runtime = Path::new(env!("CARGO_MANIFEST_DIR")).join("runtime");
        let shared = Arc::new(Shared {
            state: Mutex::new(State { slot: Slot::Starting, stopping: false }),
            changed: Condvar::new(),
            voice: Arc::default(),
        });
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let state = Arc::clone(&shared);
        let home = Arc::new(home);
        let worker_home = Arc::clone(&home);
        let worker = thread::spawn(move || supervise_with(&state, tx, |diag, deadline, prev| {
            Sidecar::start_at(&runtime, Some(worker_home.path()), diag, deadline, prev)
        }));
        let session = Session {
            lifecycle: Mutex::new(Lifecycle::Running(Supervisor { shared: Arc::clone(&shared), worker })),
            voice: Arc::clone(&shared.voice),
        };
        let identity = rx.recv_timeout(Duration::from_secs(12)).unwrap().unwrap();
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
        terminate(&old);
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
    fn supervisor_stops_after_three_unsuccessful_relaunches() {
        let shared = Shared {
            state: Mutex::new(State { slot: Slot::Starting, stopping: false }),
            changed: Condvar::new(),
            voice: Arc::default(),
        };
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let mut attempts = 0;
        supervise_with(&shared, tx, |_, deadline, previous| {
            attempts += 1;
            assert!(previous.is_none());
            assert!(deadline > Instant::now());
            assert!(matches!(shared.voice_target(), Err(UNAVAILABLE)));
            Err(UNAVAILABLE)
        });
        assert_eq!(attempts, 1 + RETRIES);
        assert!(matches!(rx.recv().unwrap(), Err(UNAVAILABLE)));
        assert!(matches!(shared.voice_target(), Err(UNAVAILABLE)));
    }

    #[test]
    fn supervisor_does_not_retry_identity_rejection() {
        let shared = Shared {
            state: Mutex::new(State { slot: Slot::Starting, stopping: false }),
            changed: Condvar::new(),
            voice: Arc::default(),
        };
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let mut attempts = 0;
        supervise_with(&shared, tx, |_, _, _| {
            attempts += 1;
            Err("identity_mismatch")
        });
        assert_eq!(attempts, 1);
        assert!(matches!(rx.recv().unwrap(), Err("identity_mismatch")));
        assert!(matches!(shared.voice_target(), Err("identity_mismatch")));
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
