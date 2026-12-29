//! Local Speech resource ownership only. This mirror is not a host-action permit.
use crate::{native_ui::decode_base64, session::Session};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{ffi::CStr, time::{Duration, Instant}};
use tauri::{Manager, WebviewWindow};

#[path = "voice_local_native.rs"]
pub(crate) mod native;
#[cfg(test)]
#[path = "voice_local_tests.rs"]
mod tests;

const LEASE: Duration = Duration::from_secs(3);
const MODE_LIMIT: Duration = Duration::from_secs(600);
const FINAL_LIMIT: Duration = Duration::from_millis(800);
const PCM_LIMIT: usize = 2560;
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
const INVALID: &str = "invalid_scope";

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scope {
    mode_id: String,
    generation: u64,
}

impl Scope {
    fn read(value: &Value) -> Option<Self> {
        let scope = Self {
            mode_id: value.get("modeId")?.as_str()?.to_owned(),
            generation: value.get("generation")?.as_u64()?,
        };
        (uuid(&scope.mode_id) && (1..=MAX_SAFE_INTEGER).contains(&scope.generation)).then_some(scope)
    }
}

struct Mode<T> {
    scope: Scope,
    boot_id: String,
    segment_id: String,
    window_label: String,
    local_stt: Option<&'static str>,
    started_at: Instant,
    last_keepalive_at: Instant,
    capture: Option<Capture<T>>,
    ended_capture: Option<String>,
}

struct Capture<T> {
    id: String,
    last_seq: u64,
    finalized_at: Option<Instant>,
    task: T,
}

pub(crate) struct Mirror<T = native::NativeTask> {
    epoch: u64,
    boot_id: Option<String>,
    active: Option<Mode<T>>,
}

impl<T> Default for Mirror<T> {
    fn default() -> Self { Self { epoch: 0, boot_id: None, active: None } }
}

pub(crate) struct StartTicket(u64);

impl<T> Mirror<T> {
    pub fn connected(&mut self, boot_id: &str) {
        self.invalidate();
        self.boot_id = Some(boot_id.to_owned());
    }

    pub fn disconnected(&mut self) {
        self.invalidate();
        self.boot_id = None;
    }

    pub fn invalidate(&mut self) {
        self.epoch = self.epoch.wrapping_add(1);
        self.active = None;
    }

    pub fn invalidate_connection(&mut self, boot_id: &str) {
        if self.boot_id.as_deref() == Some(boot_id) { self.invalidate(); }
    }

    pub fn boot_id(&self) -> Option<&str> { self.boot_id.as_deref() }

    pub fn ticket(&self) -> StartTicket { StartTicket(self.epoch) }

    pub fn accepts(&self, ticket: &StartTicket) -> bool { self.epoch == ticket.0 }

    pub fn register(&mut self, ticket: StartTicket, window: &str, focused: bool,
                    command: &Value, reply: &Value, now: Instant) -> Result<()> {
        if !focused || !self.accepts(&ticket) { return Err(INVALID); }
        let value = success(reply).ok_or(INVALID)?;
        let scope = Scope::read(value).ok_or(INVALID)?;
        let boot_id = value["bootId"].as_str().ok_or(INVALID)?;
        if self.boot_id.as_deref() != Some(boot_id) || value["leaseMs"] != LEASE.as_millis() as u64 {
            return Err(INVALID);
        }
        let segment_id = command["segmentId"].as_str().filter(|id| !id.is_empty()).ok_or(INVALID)?;
        let local_stt = match command["stt"].as_str() {
            Some("local_streaming") => Some("local_streaming"),
            Some("local_onnx") => Some("local_onnx"),
            Some("openai_compat") => None,
            _ => return Err(INVALID),
        };
        self.invalidate();
        self.active = Some(Mode {
            scope, boot_id: boot_id.to_owned(), segment_id: segment_id.to_owned(),
            window_label: window.to_owned(), local_stt, started_at: now, last_keepalive_at: now,
            capture: None, ended_capture: None,
        });
        Ok(())
    }

    pub fn keepalive(&mut self, window: &str, command: &Value, reply: &Value, now: Instant) {
        self.expire(now);
        let Some(scope) = Scope::read(command) else { return; };
        if success(reply).is_some_and(|value| value["ok"] == true) {
            if let Some(mode) = self.active.as_mut().filter(|mode| mode.matches(window, &scope)) {
                mode.last_keepalive_at = now;
            }
        }
    }

    pub fn stop(&mut self, window: &str, command: &Value) {
        if let (Some(mode), Some(scope)) = (&self.active, Scope::read(command)) {
            if mode.matches(window, &scope) { self.invalidate(); }
        }
    }

    pub fn matches_live(&mut self, window: &str, command: &Value, now: Instant) -> bool {
        self.expire(now);
        let Some(scope) = Scope::read(command) else { return false; };
        self.active.as_ref().is_some_and(|mode| mode.matches(window, &scope))
    }

    pub fn expire(&mut self, now: Instant) {
        if let Some(mode) = self.active.as_mut() {
            if now >= mode.deadline() {
                self.invalidate();
            } else if mode.capture.as_ref().and_then(|capture| capture.finalized_at)
                .is_some_and(|at| now >= at + mode.final_limit()) {
                mode.end_capture();
            }
        }
    }

    pub fn next_expiry(&self) -> Option<Instant> {
        let mode = self.active.as_ref()?;
        Some(mode.capture.as_ref().and_then(|capture| capture.finalized_at)
            .map_or(mode.deadline(), |at| mode.deadline().min(at + mode.final_limit())))
    }

    fn local_mode(&mut self, window: &str, scope: &Scope, now: Instant) -> Result<&mut Mode<T>> {
        self.expire(now);
        self.active.as_mut().filter(|mode| {
            mode.matches(window, scope) && mode.local_stt.is_some() && !mode.segment_id.is_empty()
                && self.boot_id.as_deref() == Some(mode.boot_id.as_str())
        }).ok_or(INVALID)
    }
}

fn success(reply: &Value) -> Option<&Value> {
    (reply["ok"] == true).then(|| reply.get("value")).flatten()
}

impl<T> Mode<T> {
    fn matches(&self, window: &str, scope: &Scope) -> bool {
        self.window_label == window && &self.scope == scope
    }

    fn final_limit(&self) -> Duration {
        if self.local_stt == Some("local_onnx") { Duration::from_secs(6) } else { FINAL_LIMIT }
    }

    fn engine(&self, engine: Option<&str>, model: Option<&str>) -> Result<Option<&'static str>> {
        let id = match model.unwrap_or("sensevoice-small") {
            "sensevoice-small" => "sensevoice-small",
            "paraformer-zh" => "paraformer-zh",
            _ => return Err("bad_request"),
        };
        let name = engine.unwrap_or("local_streaming");
        if self.local_stt != Some(name) { return Err(INVALID); }
        Ok((name == "local_onnx").then_some(id))
    }

    fn deadline(&self) -> Instant {
        (self.started_at + MODE_LIMIT).min(self.last_keepalive_at + LEASE)
    }

    fn begin(&mut self, callback: impl FnOnce() -> Result<T>) -> Result<CaptureReply> {
        if self.capture.is_some() { return Err("capture_busy"); }
        let id = new_uuid()?;
        let task = callback()?;
        self.capture = Some(Capture { id: id.clone(), last_seq: 0, finalized_at: None, task });
        self.ended_capture = None;
        Ok(CaptureReply { capture_id: id })
    }

    fn push(&mut self, id: &str, seq: u64, base64: &str, finalize: bool, now: Instant,
            send: impl FnOnce(&mut T, &[u8], bool) -> Result<native::SpeechText>) -> Result<PushReply> {
        let capture = self.capture.as_mut().filter(|capture| capture.id == id).ok_or("invalid_capture")?;
        if seq > MAX_SAFE_INTEGER || seq != capture.last_seq + 1 ||
            ((finalize || capture.finalized_at.is_some()) && !base64.is_empty()) ||
            (finalize && capture.finalized_at.is_some()) ||
            base64.len() > PCM_LIMIT.div_ceil(3) * 4 || base64.bytes().any(|byte| byte.is_ascii_whitespace()) {
            return Err("bad_request");
        }
        let pcm = decode_base64(base64, PCM_LIMIT).map_err(|_| "bad_request")?;
        if pcm.len() % 2 != 0 { return Err("bad_request"); }
        let result = send(&mut capture.task, &pcm, finalize).and_then(native::parts);
        let (partial, final_text) = match result {
            Ok(parts) => parts,
            Err(error) => { self.end_capture(); return Err(error); }
        };
        capture.last_seq = seq;
        if finalize { capture.finalized_at = Some(now); }
        // A server-initiated final before the user's segment ends must not submit a truncated sentence.
        if final_text.is_some() && capture.finalized_at.is_none() {
            self.end_capture();
            return Err("stt_failed");
        }
        let done = final_text.is_some();
        if done { self.end_capture(); }
        Ok(PushReply { acked_seq: seq, partial, final_text, done })
    }

    fn end_capture(&mut self) {
        if let Some(capture) = self.capture.take() { self.ended_capture = Some(capture.id); }
    }

    fn end(&mut self, id: &str) -> Result<Ack> {
        if self.capture.as_ref().is_some_and(|capture| capture.id == id) {
            self.end_capture();
        } else if self.ended_capture.as_deref() != Some(id) {
            return Err("invalid_capture");
        }
        Ok(Ack { ok: true })
    }
}

fn locale(value: &str) -> Result<&'static CStr> {
    match value {
        "zh-CN" => Ok(c"zh-CN"),
        "en-US" => Ok(c"en-US"),
        _ => Err("bad_request"),
    }
}

fn uuid(value: &str) -> bool {
    value.len() == 36 && value.bytes().enumerate().all(|(i, byte)| {
        if matches!(i, 8 | 13 | 18 | 23) { byte == b'-' }
        else { matches!(byte, b'0'..=b'9' | b'a'..=b'f') }
    })
}

fn new_uuid() -> Result<String> {
    let mut bytes = [0; 16];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "unavailable")?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = hex::encode(bytes);
    Ok(format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]))
}

#[derive(Debug, Serialize)]
pub struct ProbeReply { available: bool, reason: Option<&'static str> }

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureReply { capture_id: String }

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushReply {
    acked_seq: u64,
    partial: Option<String>,
    #[serde(rename = "final")]
    final_text: Option<String>,
    done: bool,
}

#[derive(Debug, Serialize)]
pub struct Ack { ok: bool }

fn probe(language: &CStr) -> ProbeReply {
    let reason = native::probe(language).err();
    ProbeReply { available: reason.is_none(), reason }
}

fn with_mode<R>(window: &WebviewWindow, scope: &Scope,
                op: impl FnOnce(&mut Mode<native::NativeTask>, Instant) -> Result<R>) -> Result<R> {
    crate::require_local(window)?;
    let session = window.state::<Session>();
    // Registration requires a focused local window; subsequent audio follows
    // its live scope and boot, not its z-order. require_local still gates IPC.
    session.with_voice(|mirror| {
        let now = Instant::now();
        op(mirror.local_mode(window.label(), scope, now)?, now)
    })
}

#[tauri::command]
pub fn voice_local_probe(window: WebviewWindow, scope: Scope, locale: String,
                         engine: Option<String>, model: Option<String>) -> Result<ProbeReply> {
    with_mode(&window, &scope, |mode, _| {
        let lang = self::locale(&locale)?;
        let Some(id) = mode.engine(engine.as_deref(), model.as_deref())? else { return Ok(probe(lang)); };
        let reason = crate::sherpa_voice::probe(id).err();
        Ok(ProbeReply { available: reason.is_none(), reason })
    })
}

#[tauri::command]
pub fn voice_local_begin(window: WebviewWindow, scope: Scope, locale: String,
                         engine: Option<String>, model: Option<String>) -> Result<CaptureReply> {
    with_mode(&window, &scope, |mode, _| {
        let id = mode.engine(engine.as_deref(), model.as_deref())?;
        mode.begin(|| native::NativeTask::begin(self::locale(&locale)?, id))
    })
}

#[tauri::command]
pub async fn voice_local_push(window: WebviewWindow, scope: Scope, capture_id: String,
                       seq: u64, pcm_base64: String, finalize: bool) -> Result<PushReply> {
    let (reply, wait) = with_mode(&window, &scope, |mode, now| {
        if mode.local_stt == Some("local_onnx") && mode.capture.as_ref().is_some_and(|c| c.finalized_at.is_some()) {
            return Err("capture_busy");
        }
        let reply = mode.push(&capture_id, seq, &pcm_base64, finalize, now, native::NativeTask::push)?;
        let wait = if finalize { mode.capture.as_mut().and_then(|c| c.task.final_wait()) } else { None };
        Ok((reply, wait))
    })?;
    let Some(wait) = wait else { return Ok(reply); };
    // Never hold the session/mirror locks while waiting for native inference.
    let result = tauri::async_runtime::spawn_blocking(move || wait.finish()).await.unwrap_or(Err("stt_failed"));
    with_mode(&window, &scope, |mode, _| {
        if !mode.capture.as_ref().is_some_and(|c| c.id == capture_id && c.last_seq == seq) { return Err("invalid_capture"); }
        mode.end_capture();
        let (_, final_text) = native::parts(result?)?;
        Ok(PushReply { acked_seq: seq, partial: None, final_text, done: true })
    })
}

#[tauri::command]
pub fn voice_local_end(window: WebviewWindow, scope: Scope, capture_id: String) -> Result<Ack> {
    with_mode(&window, &scope, |mode, _| mode.end(&capture_id))
}
