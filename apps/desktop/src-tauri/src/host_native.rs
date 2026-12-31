use crate::{
    host_native_policy::{self as policy, Action, Bounds, Kind, Space},
    host_overlay::{Overlay, Phase},
    host_witness::{GuardrailBlockReason as Reason, HostWitnessSnapshot},
};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::{HashMap, HashSet}, sync::{Mutex, OnceLock}, time::{Duration, Instant}};

#[cfg(test)]
#[path = "host_native_tests.rs"]
mod tests;

const MAX_TTL: u64 = 60_000;
const MAX_APPROVALS: usize = 65_536;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Request {
    Displays,
    Capture { display_id: Option<u32>, max_edge: Option<u32>, quality: Option<f64> },
    LeaseAcquire { owner_id: String, ttl_ms: u64 },
    LeaseRelease { lease_id: String },
    Action { lease_id: String, expected_generation: String, authorization: Authorization, action: Box<Action> },
    Overlay { lease_id: Option<String>, phase: Phase, text: Option<String> },
    EmergencyStopState { stop: Option<bool> },
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Authorization { DirectSafe, Approved { approval_id: String, action_digest: String } }

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Display { display_id: u32, is_primary: bool, logical_bounds: Bounds, pixel_width: u32, pixel_height: u32 }
struct Frame { display: Display, image: [u32; 2], witness: String, captured_at: Instant }
struct Lease { id: String, expires: Instant }

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stop { Escape, Overlay, Requested, Human, Monitor }
impl Stop {
    fn name(self) -> &'static str {
        match self { Self::Escape => "escape", Self::Overlay => "overlay_stop", Self::Requested => "requested",
            Self::Human => "human_takeover", Self::Monitor => "input_monitor_lost" }
    }
    fn emergency(self) -> bool { !matches!(self, Self::Human | Self::Monitor) }
}

#[derive(Default)]
struct State {
    lease: Option<Lease>,
    stop: Option<Stop>,
    tap_ticket: u64,
    overlay: Overlay,
    listening: bool,
    frames: HashMap<String, Frame>,
    consumed: HashSet<String>,
    serial: u64,
    active: Option<(u64, Instant)>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
static ON_EMERGENCY: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

pub(crate) fn on_emergency(callback: impl Fn() + Send + Sync + 'static) {
    let _ = ON_EMERGENCY.set(Box::new(callback));
}
fn state_with_tap<T>(f: impl FnOnce(&mut State) -> Result<T>) -> Result<(T, u64)> {
    let (result, ticket, changed) = {
        let mut value = STATE.lock().map_err(|_| "witness_unavailable")?;
        let state = value.get_or_insert_with(State::default);
        let result = f(state);
        let changed = state.reconcile_tap();
        // Only an atomic publication under STATE. Never call AppKit or wait for main here.
        if changed { platform::tap_publish(state.tap_ticket); }
        (result, state.tap_ticket, changed)
    };
    // Disable is immediate for idle/event checks; main-thread resource teardown is asynchronous.
    if changed && ticket & 1 == 0 { platform::tap(ticket, -1, 0); }
    result.map(|value| (value, ticket))
}

fn with_state<T>(f: impl FnOnce(&mut State) -> Result<T>) -> Result<T> {
    state_with_tap(f).map(|(value, _)| value)
}

fn require_tap(ticket: u64, end: Instant) -> Result<()> {
    let wait_ms = end.saturating_duration_since(Instant::now()).as_millis().min(300) as u64;
    let seed = platform::sample_idle().and_then(|idle| i64::try_from(idle).ok()).unwrap_or(-1);
    if ticket & 1 != 0 && platform::tap(ticket, seed, wait_ms) { return Ok(()); }
    let _ = with_state(|state| {
        if state.tap_ticket == ticket && ticket & 1 != 0 { state.interrupt(Stop::Monitor); }
        Ok(())
    });
    Err("human_input_monitor_unavailable")
}

impl State {
    fn reconcile_tap(&mut self) -> bool {
        let wanted = self.lease.is_some() || self.listening;
        if self.tap_ticket & 1 == u64::from(wanted) { return false; }
        self.tap_ticket = self.tap_ticket.checked_add(1).expect("tap revision");
        true
    }
    fn expire(&mut self, now: Instant) {
        if self.active.is_some_and(|(_, deadline)| now >= deadline) { self.active = None; }
        if self.lease.as_ref().is_some_and(|lease| now >= lease.expires) {
            self.lease = None;
        }
    }
    fn interrupt(&mut self, stop: Stop) -> bool {
        if self.stop.is_some_and(Stop::emergency) { return false; }
        if stop == Stop::Human && self.lease.is_none() { return false; }
        self.lease = None;
        self.frames.clear();
        self.stop = Some(stop);
        if stop.emergency() || stop == Stop::Monitor { self.listening = false; }
        self.overlay.stop();
        stop.emergency()
    }
    fn acquire(&mut self, owner: &str, ttl: u64, now: Instant) -> Result<Value> {
        if !policy::token(owner) || !(1..=MAX_TTL).contains(&ttl) { return Err("bad_request"); }
        self.expire(now);
        if self.stop.is_some_and(Stop::emergency) { return Err("emergency_stopped"); }
        if self.stop == Some(Stop::Human) { return Err("human_takeover"); }
        if self.lease.is_some() || self.active.is_some() { return Err("lease_busy"); }
        let id = random_id()?;
        self.lease = Some(Lease { id: id.clone(), expires: now + Duration::from_millis(ttl) });
        self.stop = None;
        Ok(json!({"ok":true,"leaseId":id,"ownerId":owner,"ttlMs":ttl}))
    }
    fn lease(&mut self, id: &str, now: Instant) -> Result<&Lease> {
        self.expire(now);
        match self.stop {
            Some(stop) if stop.emergency() => return Err("emergency_stopped"),
            Some(Stop::Human) => return Err("human_takeover"),
            Some(Stop::Monitor) => return Err("human_input_monitor_unavailable"),
            _ => (),
        }
        self.lease.as_ref().filter(|lease| lease.id == id).ok_or("lease_expired")
    }
    fn reset_stop(&mut self, now: Instant) -> Result<()> {
        self.expire(now);
        if self.active.is_some() { return Err("lease_busy"); }
        self.stop = None;
        Ok(())
    }
    fn reset_human_takeover(&mut self, now: Instant) -> Result<()> {
        self.expire(now);
        if self.active.is_some() { return Err("lease_busy"); }
        if self.stop == Some(Stop::Human) { self.stop = None; }
        Ok(())
    }
    fn authorize(&mut self, action: &Action, generation: &str, auth: &Authorization) -> Result<bool> {
        let Authorization::Approved { approval_id, action_digest } = auth else { return Ok(false); };
        if !policy::token(approval_id) { return Err("invalid_approval"); }
        if self.consumed.contains(approval_id) { return Err("approval_replayed"); }
        if action.action_digest(generation) != *action_digest { return Err("approval_digest_mismatch"); }
        if self.consumed.len() == MAX_APPROVALS { return Err("approval_capacity"); }
        self.consumed.insert(approval_id.clone());
        Ok(true)
    }
}

fn random_id() -> Result<String> {
    let mut bytes = [0u8; 24];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "witness_unavailable")?;
    Ok(hex::encode(bytes))
}

pub(crate) use platform::idle;
use platform::call as native;
pub(crate) fn expire() { let _ = with_state(|state| { state.expire(Instant::now()); Ok(()) }); }
pub(crate) fn reset_bridge() {
    let _ = with_state(|state| {
        state.lease = None;
        state.listening = false;
        state.frames.clear();
        state.overlay.update(Phase::Hidden, "", false);
        Ok(())
    });
}

pub(crate) fn reset_emergency() -> Result<()> {
    with_state(|state| state.reset_stop(Instant::now()))
}

pub(crate) fn reset_human_takeover() -> Result<()> {
    with_state(|state| state.reset_human_takeover(Instant::now()))
}

pub(crate) fn stop_from_native(source: i32) {
    let stop = match source { 0 => Stop::Human, 1 => Stop::Escape, 2 => Stop::Overlay, _ => Stop::Monitor };
    interrupt(stop, None);
}

pub(crate) fn tap_stop_from_native(source: i32, ticket: u64) {
    let stop = match source { 0 => Stop::Human, 1 => Stop::Escape, _ => Stop::Monitor };
    interrupt(stop, Some(ticket));
}

fn interrupt(stop: Stop, tap_ticket: Option<u64>) {
    if with_state(|state| {
        state.expire(Instant::now());
        Ok(tap_ticket.is_none_or(|ticket| state.tap_ticket == ticket) && state.interrupt(stop))
    }).unwrap_or(false) {
        if let Some(notify) = ON_EMERGENCY.get() { notify(); }
    }
}

pub(crate) fn action_check(operation: u64) -> i32 {
    with_state(|state| {
        let now = Instant::now();
        state.expire(now);
        Ok(match state.stop {
            Some(stop) if stop.emergency() => 2,
            Some(Stop::Human) => 3,
            _ if state.lease.is_some() && state.active.is_some_and(|(id, end)| id == operation && now < end) => 0,
            _ => 1,
        })
    }).unwrap_or(1)
}

fn display_inventory() -> Result<(Vec<Display>, Value)> {
    let mut reply = native(0, &Value::Null, 0)?;
    let entries = reply["displays"].take();
    let parsed = serde_json::from_value(entries.clone()).map_err(|_| "display_unavailable")?;
    Ok((parsed, entries))
}

fn displays() -> Result<Vec<Display>> { display_inventory().map(|(parsed, _)| parsed) }

fn capture_display(
    list: &[Display], requested: Option<u32>, frontmost: impl FnOnce() -> Option<u32>,
) -> Result<&Display> {
    let find = |id| list.iter().find(|d| d.display_id == id);
    if let Some(id) = requested { return find(id).ok_or("display_unavailable"); }
    frontmost().and_then(find).or_else(|| list.iter().find(|d| d.is_primary)).ok_or("display_unavailable")
}

fn witness(capture: bool) -> Result<HostWitnessSnapshot> {
    validate_witness(platform::probe_witness(capture), capture)
}

fn validate_witness(snapshot: HostWitnessSnapshot, capture: bool) -> Result<HostWitnessSnapshot> {
    for (reason, code) in [
        (Reason::ScreenLocked, "screen_locked"), (Reason::SecureInput, "secure_input_active"),
        (Reason::SystemDialogActive, "system_dialog_active"),
        (Reason::SensitiveWindow, "blocked_target_window"), (Reason::FocusChanged, "focus_changed"),
        (Reason::HumanTakeover, "human_takeover"),
    ] {
        if snapshot.blocked_reasons.contains(&reason) { return Err(code); }
    }
    if !snapshot.blocked_reasons.is_empty() || snapshot.locked || snapshot.secure_input || snapshot.sensitive || snapshot.focus_generation.is_empty() {
        return Err("witness_unavailable");
    }
    if !capture && snapshot.human_input_active { return Err("human_takeover"); }
    Ok(snapshot)
}

fn millis(end: Instant) -> Result<u64> {
    let n = end.saturating_duration_since(Instant::now()).as_millis() as u64;
    if n < 100 { Err("deadline_exceeded") } else { Ok(n) }
}

fn attach_capture_metadata(reply: &mut Value, display: &Display, snap: &HostWitnessSnapshot, capture_id: &str, entries: Value) {
    let scale = if display.logical_bounds.width > 0.0 {
        f64::from(display.pixel_width) / display.logical_bounds.width
    } else { 1.0 };
    reply["displayId"] = json!(display.display_id);
    reply["displays"] = entries;
    if !cfg!(target_os = "windows") || reply["scale"].is_null() { reply["scale"] = json!(scale); }
    reply["focusGeneration"] = json!(snap.focus_generation);
    reply["captureGeneration"] = json!(capture_id);
    reply["logicalBounds"] = json!(display.logical_bounds);
    reply["frontmostApp"] = json!(snap.frontmost_app);
    reply["frontmostTitle"] = json!(snap.frontmost_title);
    reply["frontmostPid"] = json!(snap.frontmost_pid);
    reply["frontmostWindowId"] = json!(snap.frontmost_window_id);
}

fn capture(display: Option<u32>, edge: Option<u32>, quality: Option<f64>, end: Instant) -> Result<Value> {
    let edge = edge.unwrap_or(1280);
    let quality = quality.unwrap_or(0.75);
    if !(320..=1920).contains(&edge) || !(0.1..=0.95).contains(&quality) { return Err("bad_request"); }
    platform::check_permissions(false)?;
    let snap = witness(true)?;
    let inventory = displays()?;
    let before = capture_display(&inventory, display, || snap.frontmost_window_id.and_then(platform::display_for_window))?;
    let budget = millis(end)?.checked_sub(850).filter(|ms| *ms > 100).ok_or("deadline_exceeded")?;
    let mut reply = native(1, &json!({"displayId":before.display_id,"maxEdge":edge,"quality":quality}), budget)?;
    if reply["ok"] != true { return Ok(reply); }
    let after = witness(true)?;
    if snap.focus_generation != after.focus_generation { return Err("focus_changed"); }
    // Reuse the post-capture validation inventory, retaining its native scale and index.
    let (current, entries) = display_inventory()?;
    if !current.contains(before) { return Err("focus_changed"); }
    let width = reply["width"].as_u64().and_then(|x| u32::try_from(x).ok()).filter(|w| (1..=edge).contains(w)).ok_or("capture_failed")?;
    let height = reply["height"].as_u64().and_then(|x| u32::try_from(x).ok()).filter(|h| (1..=edge).contains(h)).ok_or("capture_failed")?;
    let id = random_id()?;
    attach_capture_metadata(&mut reply, before, &snap, &id, entries);
    with_state(|state| {
        let now = Instant::now();
        state.frames.retain(|_, frame| now.duration_since(frame.captured_at) < Duration::from_secs(60));
        if state.frames.len() >= 32 {
            if let Some(oldest) = state.frames.iter().min_by_key(|(_, f)| f.captured_at).map(|(id, _)| id.clone()) { state.frames.remove(&oldest); }
        }
        state.frames.insert(id, Frame { display: before.clone(), image: [width, height], witness: snap.focus_generation, captured_at: now });
        Ok(reply)
    })
}

fn action(lease: &str, expected: &str, authorization: Authorization, mut action: Action, end: Instant) -> Result<Value> {
    if !policy::token(expected) { return Err("invalid_action"); }
    action.normalize()?;
    with_state(|state| state.lease(lease, Instant::now()).map(|_| ()))?;
    platform::check_permissions(true)?;
    if idle().is_none() { return Err("human_input_monitor_unavailable"); }
    let snap = witness(false)?;
    let pid = snap.frontmost_pid.ok_or("witness_unavailable")?;
    #[cfg(target_os = "windows")]
    let window = snap.frontmost_window_id.filter(|id| *id != 0).ok_or("witness_unavailable")?;
    #[cfg(target_os = "macos")]
    let window = snap.frontmost_window_id.and_then(|id| u32::try_from(id).ok()).ok_or("witness_unavailable")?;
    let current_displays = if action.x.is_some() { displays()? } else { Vec::new() };
    let (op, approved, ending, lease_end) = with_state(|state| {
        let now = Instant::now();
        let lease_end = state.lease(lease, now)?.expires;
        let ending = end.min(lease_end);
        millis(ending)?;
        if state.active.is_some() { return Err("lease_busy"); }
        let mapped = if action.coord_space == Space::Image {
            let frame = state.frames.get(expected).filter(|f| now.duration_since(f.captured_at) < Duration::from_secs(60)
                && f.witness == snap.focus_generation && Some(f.display.display_id) == action.display_id && current_displays.contains(&f.display)).ok_or("focus_changed")?;
            let map = |x, y| policy::map_point(frame.display.logical_bounds, frame.image, [x, y], Space::Logical).ok_or("invalid_action");
            let first = map(action.x.ok_or("invalid_action")?, action.y.ok_or("invalid_action")?)?;
            let last = action.to_x.zip(action.to_y).map(|(x, y)| map(x, y)).transpose()?;
            Some((first, last))
        } else {
            if expected != snap.focus_generation { return Err("focus_changed"); }
            let contains = |x, y| current_displays.iter().any(|d| {
                let b = d.logical_bounds;
                action.display_id.is_none_or(|id| d.display_id == id) && x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height
            });
            if action.x.zip(action.y).is_some_and(|(x, y)| !contains(x, y)) || action.to_x.zip(action.to_y).is_some_and(|(x, y)| !contains(x, y)) { return Err("display_unavailable"); }
            None
        };
        let approved = state.authorize(&action, expected, &authorization)?;
        if let Some(([x, y], last)) = mapped {
            action.x = Some(x); action.y = Some(y);
            if let Some([x, y]) = last { action.to_x = Some(x); action.to_y = Some(y); }
        }
        state.serial = state.serial.checked_add(1).ok_or("witness_unavailable")?;
        state.active = Some((state.serial, ending));
        Ok((state.serial, approved, ending, lease_end))
    })?;
    let reply = (|| {
        let current = witness(false)?;
        if snap.focus_generation != current.focus_generation { return Err("focus_changed"); }
        if action.kind == Kind::Hotkey {
            policy::hotkey_policy_with_context(&action.keys, approved, &current.frontmost_app, &current.frontmost_title)?;
        }
        native(2, &json!({"action":action,"pid":pid,"window":window,"operation":op,"approved":approved}), millis(ending)?)
    })();
    let unconfirmed = matches!(&reply, Ok(value) if value["code"] == "dispatch_unconfirmed");
    with_state(|state| {
        if state.active.is_some_and(|(id, _)| id == op) {
            state.active = unconfirmed.then_some((op, lease_end));
        }
        Ok(())
    })?;
    reply
}

pub(crate) fn dispatch(bytes: &[u8], end: Instant) -> Value {
    let result = (|| {
        let request = serde_json::from_slice(bytes).map_err(|_| "bad_request")?;
        millis(end)?;
        match request {
            Request::Displays => native(0, &Value::Null, 0),
            Request::Capture { display_id, max_edge, quality } => capture(display_id, max_edge, quality, end),
            Request::Action { lease_id, expected_generation, authorization, action: input } => action(&lease_id, &expected_generation, authorization, *input, end),
            Request::EmergencyStopState { stop } => {
                if stop == Some(false) { return Err("requires_local_resume"); }
                if stop == Some(true) { interrupt(Stop::Requested, None); }
                let human_idle = platform::sample_idle();
                with_state(|state| Ok(json!({"ok":true,"emergencyStop":state.stop.is_some_and(Stop::emergency),
                    "humanTakeover":state.stop == Some(Stop::Human),"reason":state.stop.map(Stop::name),"humanIdleMs":human_idle})))
            }
            Request::LeaseAcquire { owner_id, ttl_ms } => {
                let (reply, ticket) = state_with_tap(|state| state.acquire(&owner_id, ttl_ms, Instant::now()))?;
                require_tap(ticket, end)?;
                with_state(|state| state.lease(reply["leaseId"].as_str().ok_or("witness_unavailable")?, Instant::now()).map(|_| reply))
            }
            Request::Overlay { lease_id, phase, text } => {
                let ((), ticket) = state_with_tap(|state| {
                    let now = Instant::now();
                    if matches!(phase, Phase::Looking | Phase::Acting) { state.lease(lease_id.as_deref().ok_or("lease_expired")?, now)?; }
                    state.listening = !state.stop.is_some_and(Stop::emergency) && !matches!(phase, Phase::Hidden | Phase::Stopped);
                    state.overlay.update(phase, text.as_deref().unwrap_or(""), state.stop.is_some());
                    Ok(())
                })?;
                if !matches!(phase, Phase::Hidden | Phase::Stopped) && ticket & 1 != 0 { require_tap(ticket, end)?; }
                Ok(json!({"ok":true}))
            }
            other => with_state(|state| {
                state.expire(Instant::now());
                match other {
                    Request::LeaseRelease { lease_id } => {
                        if state.lease.as_ref().is_none_or(|l| l.id != lease_id) { return Err("lease_expired"); }
                        state.lease = None;
                        Ok(json!({"ok":true}))
                    }
                    _ => Err("bad_request"),
                }
            }),
        }
    })();
    result.unwrap_or_else(|code| json!({"ok":false,"code":code}))
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::ffi::{c_char, c_void, CStr};
    pub(super) use crate::macos_witness::sample_idle;
    pub(super) fn display_for_window(id: u64) -> Option<u32> {
        let window = u32::try_from(id).ok().filter(|&id| id != 0)?;
        let reply = call(8, &json!({"window": window}), 0).ok()?;
        if reply["ok"] != true { return None; }
        u32::try_from(reply["displayId"].as_u64()?).ok().filter(|&id| id != 0)
    }
    pub fn idle() -> Option<u64> { u64::try_from(unsafe { pios_host_idle() }).ok() }
    pub fn tap_publish(ticket: u64) { unsafe { pios_host_tap_publish(ticket); } }
    pub fn tap(ticket: u64, seed: i64, ms: u64) -> bool { unsafe { pios_host_tap(ticket, seed, ms) } }
    pub fn probe_witness(capture: bool) -> HostWitnessSnapshot {
        crate::macos_witness::probe_native(if capture { 0 } else { 350 }, true)
    }
    pub fn check_permissions(input: bool) -> Result<()> {
        let permissions = crate::macos_perms::probe_permissions();
        if input && !permissions.accessibility { return Err("accessibility_permission_missing"); }
        if !permissions.screen_recording { return Err("screen_recording_permission_missing"); }
        Ok(())
    }
    extern "C" {
        fn pios_host_call(command: i32, json: *const u8, len: usize, budget: u64) -> *mut c_char;
        fn pios_host_idle() -> i64;
        fn pios_host_tap_publish(ticket: u64);
        fn pios_host_tap(ticket: u64, seed_idle: i64, wait_ms: u64) -> bool;
        fn free(ptr: *mut c_void);
    }

    unsafe fn string<'a>(ptr: *const c_char) -> Option<&'a str> {
        if ptr.is_null() { None } else { unsafe { CStr::from_ptr(ptr).to_str().ok() } }
    }

    #[no_mangle]
    extern "C" fn pios_host_sensitive(app: *const c_char, title: *const c_char) -> bool {
        match unsafe { (string(app), string(title)) } { (Some(a), Some(t)) => crate::host_witness::is_sensitive(a, t), _ => true }
    }

    #[no_mangle]
    extern "C" fn pios_host_multiline_allowed(role: *const c_char, settable: bool, bundle: *const c_char, approved: bool) -> bool {
        match unsafe { (string(role), string(bundle)) } {
            (Some(r), Some(b)) => policy::multiline_allowed(r, settable, b, approved), _ => false,
        }
    }

    #[no_mangle]
    extern "C" fn pios_host_capture_exception(sensitive: bool, overlay: bool, owner: u32, included: bool) -> i32 {
        policy::window_exception(sensitive, overlay, (owner != 0).then_some(owner), included).map(i32::from).unwrap_or(-1)
    }

    pub(super) fn call(command: i32, request: &Value, budget: u64) -> Result<Value> {
        let json = serde_json::to_vec(request).map_err(|_| "bad_request")?;
        let ptr = unsafe { pios_host_call(command, json.as_ptr(), json.len(), budget) };
        if ptr.is_null() { return Err("native_unavailable"); }
        let result = serde_json::from_slice(unsafe { CStr::from_ptr(ptr) }.to_bytes());
        unsafe { free(ptr.cast()); }
        result.map_err(|_| "native_unavailable")
    }

    #[no_mangle]
    extern "C" fn pios_host_stop(source: i32) { super::stop_from_native(source) }
    #[no_mangle]
    extern "C" fn pios_host_tap_stop(source: i32, ticket: u64) { super::tap_stop_from_native(source, ticket) }
    #[no_mangle]
    extern "C" fn pios_host_action_check(operation: u64) -> i32 { super::action_check(operation) }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use crate::{win32_capture, win32_input, win32_witness};
    pub(crate) use win32_input::{idle, tap_publish, tap};
    pub(super) use win32_capture::display_for_window;
    pub(super) use win32_witness::sample_idle;
    pub fn probe_witness(capture: bool) -> HostWitnessSnapshot {
        win32_witness::probe_native(if capture { 0 } else { 350 }, capture)
    }
    pub fn check_permissions(_: bool) -> Result<()> {
        if sample_idle().is_none() { return Err("human_input_monitor_unavailable"); }
        Ok(())
    }
    pub fn call(command: i32, r: &Value, budget: u64) -> Result<Value> {
        let number = |key: &str| r[key].as_u64().ok_or("bad_request");
        match command {
            0 => win32_capture::displays(),
            1 => win32_capture::capture(number("displayId")? as u32, number("maxEdge")? as u32,
                r["quality"].as_f64().ok_or("bad_request")?, budget),
            2 => win32_input::execute(&serde_json::from_value(r["action"].clone()).map_err(|_| "invalid_action")?,
                number("pid")? as u32, number("window")?, number("operation")?, r["approved"] == true, budget),
            3 => win32_capture::sample_jpeg(),
            _ => Err("bad_request"),
        }
    }
}
