use crate::{protocol::Identity, sidecar::Sidecar, sidecar_log::Diagnostics};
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
pub struct Session(Mutex<Lifecycle>);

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
}

struct State {
    slot: Slot,
    stopping: bool,
}

enum Slot {
    Starting,
    Recovering,
    Online(Arc<Sidecar>),
    Failed(&'static str),
}

impl Session {
    pub fn command(&self, command: Value) -> Result<Value> {
        let (shared, worker) = {
            let owner = self.0.lock().map_err(|_| UNAVAILABLE)?;
            let Lifecycle::Running(owner) = &*owner else { return Err(UNAVAILABLE); };
            (Arc::clone(&owner.shared), owner.worker.thread().clone())
        };
        let deadline = Instant::now() + WINDOW;
        let first = shared.command_target(deadline)?;
        match first.command(&command) {
            Ok(value) => Ok(value),
            Err(failure) if failure.unsent && !first.is_alive() => {
                worker.unpark();
                let replacement = shared.replacement(&first, deadline)?;
                replacement.command(&command).map_err(|err| err.code)
            }
            Err(failure) => Err(failure.code),
        }
    }

    pub fn verify(&self, dir: &Path) -> Result<Identity> {
        // One worker owns all launches. Don't make concurrent IPC wait on its startup I/O.
        let sidecar = {
            let mut supervisor = self.0.try_lock().map_err(|_| UNAVAILABLE)?;
            match &*supervisor {
                Lifecycle::Running(owner) => owner.shared.online()?,
                Lifecycle::Closed => return Err(UNAVAILABLE),
                Lifecycle::Idle => {
                    let (owner, initial) = Supervisor::start(dir.to_owned())?;
                    *supervisor = Lifecycle::Running(owner);
                    drop(supervisor);
                    return initial.recv().map_err(|_| UNAVAILABLE)?;
                }
            }
        };
        sidecar.verify()
    }

    pub fn shutdown(&self) {
        let owner = self.0.lock().ok().map(|mut slot| std::mem::replace(&mut *slot, Lifecycle::Closed));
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
    fn online(&self) -> Result<Arc<Sidecar>> {
        let state = self.state.lock().map_err(|_| UNAVAILABLE)?;
        match &state.slot {
            Slot::Online(sidecar) if !state.stopping => Ok(Arc::clone(sidecar)),
            Slot::Failed(code) => Err(code),
            _ => Err(UNAVAILABLE),
        }
    }

    fn command_target(&self, deadline: Instant) -> Result<Arc<Sidecar>> {
        let state = self.state.lock().map_err(|_| UNAVAILABLE)?;
        let time_left = deadline.saturating_duration_since(Instant::now());
        let (state, _) = self.changed.wait_timeout_while(state, time_left, |state| {
            !state.stopping && matches!(state.slot, Slot::Recovering)
        }).map_err(|_| UNAVAILABLE)?;
        match &state.slot {
            Slot::Online(current) if !state.stopping => Ok(Arc::clone(current)),
            Slot::Failed(code) => Err(code),
            _ => Err(UNAVAILABLE),
        }
    }

    fn replacement(&self, first: &Arc<Sidecar>, deadline: Instant) -> Result<Arc<Sidecar>> {
        let state = self.state.lock().map_err(|_| UNAVAILABLE)?;
        let time_left = deadline.saturating_duration_since(Instant::now());
        let (state, _) = self.changed.wait_timeout_while(state, time_left, |state| {
            !state.stopping && match &state.slot {
                Slot::Online(current) => Arc::ptr_eq(first, current),
                Slot::Recovering => true,
                Slot::Starting | Slot::Failed(_) => false,
            }
        }).map_err(|_| UNAVAILABLE)?;
        match &state.slot {
            Slot::Online(current) if !state.stopping && !Arc::ptr_eq(first, current)
                && Instant::now() < deadline => Ok(Arc::clone(current)),
            Slot::Failed(code) => Err(code),
            _ => Err(UNAVAILABLE),
        }
    }
}

impl Supervisor {
    fn start(dir: PathBuf) -> Result<(Self, std::sync::mpsc::Receiver<Result<Identity>>)> {
        let shared = Arc::new(Shared {
            state: Mutex::new(State { slot: Slot::Starting, stopping: false }),
            changed: Condvar::new(),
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
                    guard.slot = Slot::Online(Arc::clone(&sidecar));
                } else { return; }
                shared.changed.notify_all();
                if let Some(tx) = initial.take() { let _ = tx.send(Ok(identity.clone())); }
                previous = Some(identity);
                while sidecar.is_alive() && !stopping(state) {
                    thread::park_timeout(POLL);
                }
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
        });
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let state = Arc::clone(&shared);
        let home = Arc::new(home);
        let worker_home = Arc::clone(&home);
        let worker = thread::spawn(move || supervise_with(&state, tx, |diag, deadline, prev| {
            Sidecar::start_at(&runtime, Some(worker_home.path()), diag, deadline, prev)
        }));
        let session = Session(Mutex::new(Lifecycle::Running(Supervisor { shared: Arc::clone(&shared), worker })));
        let identity = rx.recv_timeout(Duration::from_secs(12)).unwrap().unwrap();
        let old = shared.online().unwrap();
        let view = json!({"kind": "runtime.view"});
        let snapshot = session.command(view.clone()).unwrap();
        assert_eq!(snapshot["ok"], true);
        terminate(&old);
        let new = shared.replacement(&old, Instant::now() + WINDOW).unwrap();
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
        };
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let mut attempts = 0;
        supervise_with(&shared, tx, |_, deadline, previous| {
            attempts += 1;
            assert!(previous.is_none());
            assert!(deadline > Instant::now());
            assert!(matches!(shared.online(), Err(UNAVAILABLE)));
            Err(UNAVAILABLE)
        });
        assert_eq!(attempts, 1 + RETRIES);
        assert!(matches!(rx.recv().unwrap(), Err(UNAVAILABLE)));
        assert!(matches!(shared.online(), Err(UNAVAILABLE)));
    }

    #[test]
    fn supervisor_does_not_retry_identity_rejection() {
        let shared = Shared {
            state: Mutex::new(State { slot: Slot::Starting, stopping: false }),
            changed: Condvar::new(),
        };
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let mut attempts = 0;
        supervise_with(&shared, tx, |_, _, _| {
            attempts += 1;
            Err("identity_mismatch")
        });
        assert_eq!(attempts, 1);
        assert!(matches!(rx.recv().unwrap(), Err("identity_mismatch")));
        assert!(matches!(shared.online(), Err("identity_mismatch")));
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
