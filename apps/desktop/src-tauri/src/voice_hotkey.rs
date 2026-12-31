#[cfg(any(target_os = "macos", windows))]
use crate::voice_hotkey_parse::Shortcut;
use serde_json::Value;
#[cfg(any(target_os = "macos", windows))]
use serde_json::json;

#[cfg(any(target_os = "macos", windows))]
fn notify(app: &tauri::AppHandle) {
    use tauri::Manager;
    if !app.state::<HotkeyState>().record_press() { return; }
    if let Some(main) = app.get_webview_window("main") {
        let _ = app.run_on_main_thread(move || {
            if !main.is_focused().unwrap_or(false) {
                let _ = main.unminimize();
                let _ = main.show();
                let _ = main.set_focus();
            }
        });
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use crate::voice_hotkey_parse::{switch, Shortcut, UNAVAILABLE};
    use std::{cell::{Cell, RefCell}, ffi::c_void, ptr::null_mut};
    type Handle = *mut c_void;
    #[repr(C)]
    #[derive(PartialEq, Eq)]
    struct Pair(u32, u32);
    const SIGNATURE: u32 = u32::from_be_bytes(*b"PiOS");
    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn GetApplicationEventTarget() -> Handle;
        fn InstallEventHandler(target: Handle, callback: extern "C" fn(Handle, Handle, Handle) -> i32,
            count: u32, events: *const Pair, data: Handle, handler: *mut Handle) -> i32;
        fn RemoveEventHandler(handler: Handle) -> i32;
        fn RegisterEventHotKey(key: u32, modifiers: u32, id: Pair, target: Handle,
            flags: u32, hotkey: *mut Handle) -> i32;
        fn UnregisterEventHotKey(hotkey: Handle) -> i32;
        fn GetEventParameter(event: Handle, name: u32, kind: u32, actual: *mut u32,
            size: u32, used: *mut u32, value: *mut Pair) -> i32;
    }
    // Carbon dispatch and all handle access are confined to the main thread.
    type RegisteredKey = (Shortcut, (Handle, u32));
    struct Registration { active: Option<RegisteredKey>, handler: Handle, app: tauri::AppHandle }
    thread_local! {
        static ACTIVE: RefCell<Option<Registration>> = const { RefCell::new(None) };
        static SERIAL: Cell<u32> = const { Cell::new(0) };
    }
    extern "C" fn pressed(_: Handle, event: Handle, _: Handle) -> i32 {
        let mut id = Pair(0, 0);
        let status = unsafe { GetEventParameter(event, u32::from_be_bytes(*b"----"),
            u32::from_be_bytes(*b"hkid"), null_mut(), 8, null_mut(), &mut id) };
        if status != 0 || id.0 != SIGNATURE { return -9874; }
        let app = ACTIVE.with_borrow(|s| {
            let current = s.as_ref()?;
            let (_, (_, serial)) = current.active?;
            (serial == id.1).then(|| current.app.clone())
        });
        if let Some(app) = app { super::notify(&app); }
        0
    }
    #[derive(Default)]
    pub struct HotkeyState { app: std::sync::OnceLock<tauri::AppHandle> }
    extern "C" {
        fn pthread_main_np() -> i32;
    }
    impl HotkeyState {
        pub fn stop(&self) {
            let Some(app) = self.app.get() else { return; };
            if unsafe { pthread_main_np() } != 0 { let _ = Self::configure(app, None, true); }
            else {
                let cloned = app.clone();
                let _ = app.run_on_main_thread(move || { let _ = Self::configure(&cloned, None, true); });
            }
        }
        pub(super) fn set(&self, app: tauri::AppHandle, key: Option<Shortcut>) -> Result<(), &'static str> {
            self.app.get_or_init(|| app.clone());
            if unsafe { pthread_main_np() } != 0 { return Self::configure(&app, key, false); }
            let (tx, rx) = std::sync::mpsc::channel();
            app.clone().run_on_main_thread(move || {
                let _ = tx.send(Self::configure(&app, key, false));
            }).map_err(|_| "hotkey-dispatch-failed")?;
            rx.recv().map_err(|_| "hotkey-dispatch-failed")?
        }
        fn configure(app: &tauri::AppHandle, key: Option<Shortcut>, force_disarm: bool) -> Result<(), &'static str> {
            let target = unsafe { GetApplicationEventTarget() };
            ACTIVE.with_borrow_mut(|slot| {
                if slot.is_none() && key.is_some() {
                    let mut handler = null_mut();
                    let event = Pair(u32::from_be_bytes(*b"keyb"), 5);
                    if unsafe { InstallEventHandler(target, pressed, 1, &event, null_mut(), &mut handler) } != 0 {
                        return Err(UNAVAILABLE);
                    }
                    *slot = Some(Registration { active: None, handler, app: app.clone() });
                }
                let Some(current) = slot.as_mut() else { return Ok(()); };
                let previous = current.active;
                let result = switch(&mut current.active, key, |key| {
                    let (code, mask) = key.carbon();
                    let id = SERIAL.get().wrapping_add(1);
                    SERIAL.set(id);
                    let mut handle = null_mut();
                    // Carbon reports already-occupied exclusive combinations.
                    (unsafe { RegisterEventHotKey(code, mask, Pair(SIGNATURE, id), target, 1, &mut handle) } == 0)
                        .then_some((handle, id))
                }, |(handle, _)| unsafe { UnregisterEventHotKey(handle) == 0 });
                super::set_listening(app, current.active.is_some() && !force_disarm, current.active != previous);
                if current.active.is_none() && unsafe { RemoveEventHandler(current.handler) } == 0 { *slot = None; }
                result
            })
        }
    }
}

#[cfg(windows)]
mod platform {
    use crate::voice_hotkey_parse::{switch, Shortcut, UNAVAILABLE};
    use crate::win32_ffi::input::{GetCurrentThreadId, InputMessage, MsgWaitForMultipleObjects,
        PeekMessageW, PostThreadMessageW};
    use std::{sync::{mpsc, Mutex}, thread};
    const WM_QUIT: u32 = 0x12;
    const WM_HOTKEY: u32 = 0x312;
    const WM_CONFIGURE: u32 = 0x8001;
    #[link(name = "user32")]
    extern "system" {
        fn RegisterHotKey(hwnd: isize, id: i32, modifiers: u32, key: u32) -> i32;
        fn UnregisterHotKey(hwnd: isize, id: i32) -> i32;
    }
    type Reply = mpsc::Sender<(Result<(), &'static str>, bool)>;
    enum Command { Set(Option<Shortcut>, Reply), Stop }
    struct Worker { tid: u32, tx: mpsc::Sender<Command>, thread: thread::JoinHandle<()> }
    #[derive(Default)]
    pub struct HotkeyState(Mutex<Option<Worker>>);
    impl HotkeyState {
        pub fn stop(&self) {
            if let Some(worker) = self.0.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = worker.tx.send(Command::Stop);
                unsafe { PostThreadMessageW(worker.tid, WM_CONFIGURE, 0, 0); }
                let _ = worker.thread.join();
            }
        }
        pub(super) fn set(&self, app: tauri::AppHandle, key: Option<Shortcut>) -> Result<(), &'static str> {
            let mut slot = self.0.lock().map_err(|_| "hotkey-state-failed")?;
            if slot.as_ref().is_some_and(|w| w.thread.is_finished()) { *slot = None; }
            if slot.is_none() && key.is_some() {
                let (ready, tid_rx) = mpsc::channel();
                let (tx, rx) = mpsc::channel();
                let thread = thread::Builder::new().name("voice-hotkey".into())
                    .spawn(move || run(&app, &rx, ready)).map_err(|_| UNAVAILABLE)?;
                let tid = tid_rx.recv().map_err(|_| UNAVAILABLE)?;
                *slot = Some(Worker { tid, tx, thread });
            }
            let Some(worker) = slot.as_ref() else { return Ok(()); };
            let (tx, rx) = mpsc::channel();
            worker.tx.send(Command::Set(key, tx)).map_err(|_| UNAVAILABLE)?;
            unsafe { PostThreadMessageW(worker.tid, WM_CONFIGURE, 0, 0); }
            let (result, active) = rx.recv().map_err(|_| UNAVAILABLE)?;
            let idle = if !active { slot.take() } else { None };
            if let Some(worker) = idle { let _ = worker.thread.join(); }
            result
        }
    }

    fn run(app: &tauri::AppHandle, rx: &mpsc::Receiver<Command>, ready: mpsc::Sender<u32>) {
        unsafe {
            let mut msg: InputMessage = std::mem::zeroed();
            PeekMessageW(&mut msg, 0, 0, 0, 0);
            if ready.send(GetCurrentThreadId()).is_err() { return; }
            let mut active: Option<(Shortcut, i32)> = None;
            let mut serial = 0;
            'events: loop {
                loop {
                    match rx.try_recv() {
                        Ok(Command::Set(key, reply)) => {
                            let previous = active;
                            let result = switch(&mut active, key, |key| {
                                serial = (serial % 0xbfff) + 1;
                                let (code, mask) = key.win32();
                                (RegisterHotKey(0, serial, mask, code) != 0).then_some(serial)
                            }, |id| UnregisterHotKey(0, id) != 0);
                            super::set_listening(app, active.is_some(), previous != active);
                            let registered = active.is_some();
                            let _ = reply.send((result, registered));
                            if !registered { return; }
                        }
                        Ok(Command::Stop) | Err(mpsc::TryRecvError::Disconnected) => break 'events,
                        Err(mpsc::TryRecvError::Empty) => break,
                    }
                }
                if PeekMessageW(&mut msg, 0, 0, 0, 1) == 0 {
                    // A finite wait covers a failed wake post (queue quota).
                    if MsgWaitForMultipleObjects(0, std::ptr::null(), 0, 500, 0x04ff) == u32::MAX { break; }
                } else if msg.msg == WM_QUIT { break; }
                else if msg.msg == WM_HOTKEY && active.is_some_and(|(_, id)| msg.w == id as usize) {
                    super::notify(app);
                }
            }
            if let Some((_, id)) = active { UnregisterHotKey(0, id); }
            super::set_listening(app, false, true);
        }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    #[derive(Default)]
    pub struct HotkeyState { _private: () }
    impl HotkeyState { pub fn stop(&self) {} }
}

use std::{sync::{Arc, Condvar, Mutex}, time::{Duration, Instant}};

#[derive(Default)]
struct Events {
    seq: u64,
    closed: bool,
    listening: bool,
    trigger: Option<Instant>,
}

#[derive(Default)]
struct Hub {
    events: Mutex<Events>,
    changed: Condvar,
}

#[derive(Default)]
pub struct HotkeyState {
    registration: platform::HotkeyState,
    hub: Arc<Hub>,
}

const TTL: Duration = Duration::from_secs(5);
impl HotkeyState {
    pub(crate) fn arm_trigger(&self) {
        let mut e = self.hub.events.lock().unwrap_or_else(|err| err.into_inner());
        if !e.closed { e.trigger = Some(Instant::now()); }
    }
    pub(crate) fn has_trigger(&self) -> bool {
        self.hub.events.lock().is_ok_and(|e| e.trigger.is_some_and(|at| at.elapsed() < TTL))
    }
    pub(crate) fn consume_trigger(&self) -> bool {
        self.hub.events.lock().is_ok_and(|mut e| e.trigger.take().is_some_and(|at| at.elapsed() < TTL))
    }
    fn record_press(&self) -> bool {
        let mut e = self.hub.events.lock().unwrap_or_else(|err| err.into_inner());
        if e.closed || !e.listening { return false; }
        e.trigger = Some(Instant::now());
        e.seq = e.seq.saturating_add(1);
        self.hub.changed.notify_all();
        true
    }
    fn stop(&self) {
        {
            let mut e = self.hub.events.lock().unwrap_or_else(|err| err.into_inner());
            e.listening = false;
            e.trigger = None;
        }
        self.registration.stop();
    }
    pub fn shutdown(&self) {
        {
            let mut e = self.hub.events.lock().unwrap_or_else(|err| err.into_inner());
            e.closed = true;
            e.trigger = None;
            self.hub.changed.notify_all();
        }
        self.stop();
    }
}

#[cfg(any(target_os = "macos", windows))]
fn set_listening(app: &tauri::AppHandle, enabled: bool, changed: bool) {
    use tauri::Manager;
    let state = app.state::<HotkeyState>();
    let mut e = state.hub.events.lock().unwrap_or_else(|err| err.into_inner());
    if enabled { e.closed = false; }
    e.listening = enabled;
    if changed || !enabled { e.trigger = None; }
}

#[cfg(any(target_os = "macos", windows))]
impl Hub {
    fn wait(&self, baseline: u64, timeout: Duration) -> Result<Value, &'static str> {
        let guard = self.events.lock().map_err(|_| "hotkey-state-failed")?;
        let (e, _) = self.changed.wait_timeout_while(guard, timeout, |e| !e.closed && e.seq <= baseline)
            .map_err(|_| "hotkey-state-failed")?;
        Ok(json!({"seq":e.seq, "fired":e.seq > baseline, "closed":e.closed}))
    }
}

#[tauri::command]
pub async fn voice_hotkey_wait(window: tauri::WebviewWindow, after_seq: Option<u64>) -> Result<Value, &'static str> {
    crate::require_local(&window)?;
    #[cfg(any(target_os = "macos", windows))]
    {
        use tauri::Manager;
        let hub = window.state::<HotkeyState>().hub.clone();
        let baseline = match after_seq {
            Some(seq) => seq,
            None => hub.events.lock().map_err(|_| "hotkey-state-failed")?.seq,
        };
        tauri::async_runtime::spawn_blocking(move || hub.wait(baseline, Duration::from_secs(10)))
            .await.map_err(|_| "hotkey-state-failed")?
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    { let _ = after_seq; Err("unsupported") }
}

#[tauri::command]
pub fn voice_hotkey_set(window: tauri::WebviewWindow, enabled: bool, shortcut: Option<String>, state: tauri::State<'_, HotkeyState>)
    -> Result<Value, &'static str> {
    crate::require_local(&window)?;
    #[cfg(any(target_os = "macos", windows))]
    {
        use tauri::Manager;
        let windows = cfg!(windows);
        let key = shortcut.as_deref().map(Shortcut::parse).transpose()?.unwrap_or_else(|| Shortcut::default_for(windows));
        state.registration.set(window.app_handle().clone(), enabled.then_some(key))?;
        if !enabled {
            // Also clear any trigger granted by the other native voice entry.
            state.hub.events.lock().map_err(|_| "hotkey-state-failed")?.trigger = None;
        }
        Ok(json!({"enabled":enabled,"shortcut":key.canonical(windows)}))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (enabled, shortcut, state);
        Err("unsupported")
    }
}

#[cfg(all(test, any(target_os = "macos", windows)))]
mod tests {
    use super::*;
    #[test]
    fn native_trigger_expires_and_is_single_use() {
        let state = HotkeyState::default();
        state.arm_trigger();
        assert!(state.has_trigger() && state.consume_trigger());
        assert!(!state.consume_trigger());
        state.hub.events.lock().unwrap().trigger = Some(Instant::now() - TTL);
        assert!(!state.has_trigger() && !state.consume_trigger());
        state.arm_trigger();
        state.stop();
        assert!(!state.has_trigger());
        assert!(!state.hub.events.lock().unwrap().closed);
    }
    #[test]
    fn presses_wake_waiters_without_replay_and_shutdown_unblocks() {
        let state = HotkeyState::default();
        state.hub.events.lock().unwrap().listening = true;
        let wait = |seq| {
            let hub = state.hub.clone();
            std::thread::spawn(move || hub.wait(seq, Duration::from_secs(2)).unwrap())
        };
        let first = wait(0);
        assert!(state.record_press() && state.has_trigger());
        assert_eq!(first.join().unwrap(), json!({"seq":1,"fired":true,"closed":false}));
        assert_eq!(state.hub.wait(1, Duration::ZERO).unwrap()["fired"], false);
        let last = wait(1);
        state.shutdown();
        assert_eq!(last.join().unwrap(), json!({"seq":1,"fired":false,"closed":true}));
        assert!(!state.record_press() && !state.consume_trigger());
    }
}
