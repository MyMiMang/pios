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
    use std::{cell::RefCell, ffi::c_void, ptr::null_mut};
    type Handle = *mut c_void;
    pub const SHORTCUT: &str = "Option+Space";
    #[repr(C)]
    #[derive(PartialEq, Eq)]
    struct Pair(u32, u32);
    const ID: Pair = Pair(u32::from_be_bytes(*b"PiOS"), 1);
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
    thread_local! {
        static ACTIVE: RefCell<Option<(Handle, Handle, tauri::AppHandle)>> = const { RefCell::new(None) };
    }
    extern "C" fn pressed(_: Handle, event: Handle, _: Handle) -> i32 {
        let mut id = Pair(0, 0);
        let status = unsafe { GetEventParameter(event, u32::from_be_bytes(*b"----"),
            u32::from_be_bytes(*b"hkid"), null_mut(), 8, null_mut(), &mut id) };
        if status != 0 || id != ID {
            return -9874;
        }
        if let Some(app) = ACTIVE.with_borrow(|s| s.as_ref().map(|v| v.2.clone())) {
            super::notify(&app);
        }
        0
    }
    #[derive(Default)]
    pub struct HotkeyState { app: std::sync::OnceLock<tauri::AppHandle> }
    extern "C" {
        fn pthread_main_np() -> i32;
    }
    impl HotkeyState {
        pub fn stop(&self) {
            if unsafe { pthread_main_np() } != 0 {
                Self::remove();
            } else if let Some(app) = self.app.get() {
                let _ = app.run_on_main_thread(Self::remove);
            }
        }
        fn remove() {
            if let Some((key, handler, _)) = ACTIVE.take() {
                unsafe {
                    UnregisterEventHotKey(key);
                    RemoveEventHandler(handler);
                }
            }
        }
        pub(super) fn start(&self, app: tauri::AppHandle) -> Result<(), &'static str> {
            self.app.get_or_init(|| app.clone());
            if unsafe { pthread_main_np() } != 0 { return Self::install(app); }
            let (tx, rx) = std::sync::mpsc::channel();
            app.clone().run_on_main_thread(move || {
                let _ = tx.send(Self::install(app));
            }).map_err(|_| "hotkey-dispatch-failed")?;
            rx.recv().map_err(|_| "hotkey-dispatch-failed")?
        }
        fn install(app: tauri::AppHandle) -> Result<(), &'static str> {
            if ACTIVE.with_borrow(Option::is_some) {
                return Ok(());
            }
            let (mut key, mut handler) = (null_mut(), null_mut());
            let event = Pair(u32::from_be_bytes(*b"keyb"), 5);
            unsafe {
                let target = GetApplicationEventTarget();
                if InstallEventHandler(target, pressed, 1, &event, null_mut(), &mut handler) != 0 {
                    return Err("hotkey-handler-failed");
                }
                if RegisterEventHotKey(49, 0x0800, ID, target, 0, &mut key) != 0 {
                    RemoveEventHandler(handler);
                    return Err("hotkey-unavailable");
                }
            }
            ACTIVE.set(Some((key, handler, app)));
            Ok(())
        }
    }
}

#[cfg(windows)]
mod platform {
    use crate::win32_ffi::input::{GetCurrentThreadId, InputMessage, MsgWaitForMultipleObjects,
        PeekMessageW, PostThreadMessageW};
    use std::{sync::{atomic::{AtomicBool, Ordering}, mpsc, Arc, Mutex}, thread, time::Duration};
    pub const SHORTCUT: &str = "Ctrl+Shift+Space";
    const WM_QUIT: u32 = 0x12;
    const WM_HOTKEY: u32 = 0x312;
    #[link(name = "user32")]
    extern "system" {
        fn RegisterHotKey(hwnd: isize, id: i32, modifiers: u32, key: u32) -> i32;
        fn UnregisterHotKey(hwnd: isize, id: i32) -> i32;
    }
    struct Worker {
        tid: u32,
        running: Arc<AtomicBool>,
        thread: thread::JoinHandle<()>,
    }
    #[derive(Default)]
    pub struct HotkeyState(Mutex<Option<Worker>>);
    impl HotkeyState {
        pub fn stop(&self) {
            if let Some(worker) = self.0.lock().unwrap_or_else(|e| e.into_inner()).take() {
                worker.running.store(false, Ordering::Release);
                if !worker.thread.is_finished() {
                    unsafe { PostThreadMessageW(worker.tid, WM_QUIT, 0, 0); }
                }
            }
        }
        pub(super) fn start(&self, app: tauri::AppHandle) -> Result<(), &'static str> {
            let mut slot = self.0.lock().map_err(|_| "hotkey-state-failed")?;
            if slot.as_ref().is_some_and(|w| !w.thread.is_finished()) { return Ok(()); }
            let (ready, rx) = mpsc::channel();
            let running = Arc::new(AtomicBool::new(true));
            let active = running.clone();
            let thread = thread::Builder::new().name("voice-hotkey".into()).spawn(move || unsafe {
                let mut msg: InputMessage = std::mem::zeroed();
                PeekMessageW(&mut msg, 0, 0, 0, 0);
                if RegisterHotKey(0, 1, 0x4006, 0x20) == 0 { return; }
                if ready.send(GetCurrentThreadId()).is_ok() {
                    while active.load(Ordering::Acquire) {
                        if PeekMessageW(&mut msg, 0, 0, 0, 1) == 0 {
                            // A finite wait also covers a failed quit post (queue quota).
                            if MsgWaitForMultipleObjects(0, std::ptr::null(), 0, 500, 0x04ff) == u32::MAX { break; }
                        } else if msg.msg == WM_QUIT { break; }
                        else if msg.msg == WM_HOTKEY && msg.w == 1 { super::notify(&app); }
                    }
                }
                UnregisterHotKey(0, 1);
            }).map_err(|_| "hotkey-thread-failed")?;
            let tid = rx.recv_timeout(Duration::from_millis(500)).map_err(|_| {
                running.store(false, Ordering::Release);
                "hotkey-unavailable"
            })?;
            *slot = Some(Worker { tid, running, thread });
            Ok(())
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
    #[cfg(any(target_os = "macos", windows))]
    fn start(&self, app: tauri::AppHandle) -> Result<(), &'static str> {
        self.registration.start(app)?;
        let mut e = self.hub.events.lock().map_err(|_| "hotkey-state-failed")?;
        e.closed = false;
        e.listening = true;
        Ok(())
    }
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
pub fn voice_hotkey_set(window: tauri::WebviewWindow, enabled: bool, state: tauri::State<'_, HotkeyState>)
    -> Result<Value, &'static str> {
    crate::require_local(&window)?;
    #[cfg(any(target_os = "macos", windows))]
    {
        use tauri::Manager;
        if enabled { state.start(window.app_handle().clone())?; } else { state.stop(); }
        Ok(json!({"enabled":enabled,"shortcut":platform::SHORTCUT}))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (enabled, state);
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
