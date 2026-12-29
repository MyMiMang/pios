use crate::{sherpa_assets::Assets, sherpa_ffi::{KeywordSpotter, OfflineRecognizer}, voice_local::native::SpeechText};
use serde_json::{json, Value};
use std::{sync::{Arc, Mutex, mpsc}, time::{Duration, Instant}};
use tauri::{Manager, WebviewWindow};

type Result<T> = std::result::Result<T, &'static str>;
const FAILED: &str = "stt_failed";
const KWS: &str = "kws-zh-en-3m";
const LIMIT: usize = 960_000;
const GAP: Duration = Duration::from_millis(280);
const FINAL: Duration = Duration::from_secs(6);

fn phrase(id: &str) -> Result<&'static str> {
    match id {
        "nihao_paisi" => Ok("n ǐ h ǎo p ài s ī @你好派司\n"),
        "hai_paisi" => Ok("h āi p ài s ī @嗨派司\nh ái p ài s ī @嗨派司\nh ǎi p ài s ī @嗨派司\nh ài p ài s ī @嗨派司\nh ēi p ài s ī @嗨派司\n"),
        _ => Err("bad_request"),
    }
}

fn samples(pcm: &[u8]) -> impl Iterator<Item = f32> + '_ {
    pcm.as_chunks::<2>().0.iter().map(|v| f32::from(i16::from_le_bytes(*v)) / 32768.0)
}

fn clean(mut input: &str) -> String {
    let mut out = String::new();
    while let Some((pre, rest)) = input.split_once("<|") {
        let Some((_, after)) = rest.split_once("|>") else { break; };
        out.push_str(pre);
        input = after;
    }
    out.push_str(input);
    out.trim().to_owned()
}

struct Resident { assets: Assets, recognizer: OfflineRecognizer }
static CACHE: Mutex<Option<Resident>> = Mutex::new(None);

pub fn probe(model: &str) -> Result<()> { Assets::locate(model).map(|_| ()) }

// Only the worker accesses the resident model. A capture owns at most one partial
// in flight and a final snapshot, never a queue of stale audio frames.
struct Job { audio: Vec<f32>, final_frame: bool }
pub struct SherpaStreamTask {
    audio: Vec<f32>,
    tx: mpsc::SyncSender<Job>,
    results: mpsc::Receiver<Result<SpeechText>>,
    last: Option<Instant>,
    busy: bool,
    cancelled: Arc<std::sync::atomic::AtomicBool>,
}

impl Drop for SherpaStreamTask {
    fn drop(&mut self) { self.cancelled.store(true, std::sync::atomic::Ordering::Release); }
}

impl SherpaStreamTask {
    pub fn begin(model: &str) -> Result<Self> {
        let assets = Assets::locate(model)?;
        let model = model.to_owned();
        Self::worker(move || {
            let mut cache = CACHE.lock().map_err(|_| FAILED)?;
            if !cache.as_ref().is_some_and(|c| c.assets == assets) {
                *cache = None;
                assets.verify()?;
                let recognizer = OfflineRecognizer::new(&assets.lib, &assets.dir, &model).map_err(|_| FAILED)?;
                *cache = Some(Resident { assets, recognizer });
            }
            Ok(move |wave: &[f32]| cache.as_mut().ok_or(FAILED)?.recognizer.decode(wave).map_err(|_| FAILED))
        })
    }

    fn worker<F: FnMut(&[f32]) -> Result<String> + 'static>(init: impl FnOnce() -> Result<F> + Send + 'static) -> Result<Self> {
        let (tx, rx) = mpsc::sync_channel::<Job>(2);
        let (output, results) = mpsc::channel();
        let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop = cancelled.clone();
        std::thread::Builder::new().name("local-asr".into()).spawn(move || {
            let mut decode = match init() { Ok(f) => f, Err(e) => { let _ = output.send(Err(e)); return; } };
            while let Ok(job) = rx.recv() {
                if stop.load(std::sync::atomic::Ordering::Acquire) { break; }
                let text = decode(&job.audio).map(|s| if job.final_frame { SpeechText::Final(clean(&s)) }
                    else { SpeechText::Partial(clean(&s)) });
                if output.send(text).is_err() || job.final_frame { break; }
            }
        }).map_err(|_| FAILED)?;
        Ok(Self { audio: vec![], tx, results, last: None, busy: false, cancelled })
    }

    pub fn push(&mut self, pcm: &[u8], finalize: bool) -> Result<SpeechText> {
        if !pcm.len().is_multiple_of(2) || self.audio.len() + pcm.len()/2 > LIMIT { return Err("bad_request"); }
        self.audio.extend(samples(pcm));
        let reply = match self.results.try_recv() {
            Ok(r) => { self.busy = false; r? }
            Err(mpsc::TryRecvError::Empty) => SpeechText::None,
            Err(_) => return Err(FAILED),
        };
        if finalize || (!self.busy && self.audio.len() >= 5120 && self.last.is_none_or(|t| t.elapsed() >= GAP)) {
            let audio = if finalize { std::mem::take(&mut self.audio) } else { self.audio.clone() };
            self.tx.try_send(Job { audio, final_frame: finalize }).map_err(|_| FAILED)?;
            self.last = Some(Instant::now());
            self.busy = true;
        }
        Ok(reply)
    }

    pub fn take_final(&mut self) -> FinalWait {
        FinalWait(std::mem::replace(&mut self.results, mpsc::channel().1), Instant::now())
    }
}

pub struct FinalWait(mpsc::Receiver<Result<SpeechText>>, Instant);
impl FinalWait {
    pub fn finish(self) -> Result<SpeechText> {
        loop {
            let left = FINAL.checked_sub(self.1.elapsed()).ok_or(FAILED)?;
            let text = self.0.recv_timeout(left).map_err(|_| FAILED)??;
            if matches!(text, SpeechText::Final(_)) { return Ok(text); }
        }
    }
}

struct Wake { assets: Assets, spotter: KeywordSpotter, phrase: String, active: bool }
#[derive(Default)]
pub struct WakeState(Mutex<Option<Wake>>);
impl WakeState {
    pub fn stop(&self) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(wake) = guard.as_mut() { wake.active = false; wake.spotter.stop(); }
        }
    }
    fn start(&self, id: String) -> Result<()> {
        let keywords = phrase(&id)?;
        let mut slot = self.0.lock().map_err(|_| FAILED)?;
        if let Some(old) = slot.as_mut() { old.active = false; old.spotter.stop(); }
        let assets = Assets::locate(KWS)?;
        if !slot.as_ref().is_some_and(|w| w.assets == assets && w.phrase == id) {
            *slot = None;
            assets.verify()?;
            let spotter = KeywordSpotter::new(&assets.lib, &assets.dir, keywords).map_err(|_| FAILED)?;
            *slot = Some(Wake { assets, spotter, phrase: id, active: false });
        }
        let wake = slot.as_mut().ok_or(FAILED)?;
        wake.spotter.start().map_err(|_| FAILED)?;
        wake.active = true;
        Ok(())
    }
}

#[tauri::command]
pub fn voice_wake_probe(window: WebviewWindow) -> Result<Value> {
    crate::require_local(&window)?;
    let reason = probe(KWS).err();
    Ok(json!({"available":reason.is_none(),"reason":reason}))
}
#[tauri::command]
pub async fn voice_wake_start(window: WebviewWindow, phrase: String) -> Result<Value> {
    crate::require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::require_local(&window)?;
        window.state::<WakeState>().start(phrase)?;
        Ok(json!({"ok":true}))
    }).await.map_err(|_| FAILED)?
}
fn wake_pcm(data: &str) -> Result<Vec<f32>> {
    if data.len() > 5464 || data.bytes().any(|b| b.is_ascii_whitespace()) { return Err("bad_request"); }
    let pcm = crate::native_ui::decode_base64(data, 4096)?;
    if pcm.is_empty() || !pcm.len().is_multiple_of(2) { return Err("bad_request"); }
    Ok(samples(&pcm).collect())
}
#[tauri::command]
pub fn voice_wake_push(window: WebviewWindow, pcm_base64: String) -> Result<Value> {
    crate::require_local(&window)?;
    let audio = wake_pcm(&pcm_base64)?;
    let state = window.state::<WakeState>();
    let mut guard = state.0.lock().map_err(|_| FAILED)?;
    let wake = guard.as_mut().filter(|w| w.active).ok_or("invalid_capture")?;
    let detected = wake.spotter.push(&audio).map_err(|_| FAILED)?;
    if detected { window.state::<crate::voice_hotkey::HotkeyState>().arm_trigger(); }
    Ok(json!({"detected":detected,"phrase":detected.then_some(&wake.phrase)}))
}
#[tauri::command]
pub fn voice_wake_stop(window: WebviewWindow) -> Result<Value> {
    crate::require_local(&window)?;
    window.state::<WakeState>().stop();
    Ok(json!({"ok":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wake_inputs_are_bounded_and_whitelisted() {
        let variants = ["āi", "ái", "ǎi", "ài", "ēi"].map(|tone| format!("h {tone} p ài s ī @嗨派司\n"));
        assert_eq!(phrase("hai_paisi").unwrap(), variants.concat());
        assert!(phrase("nihao_paisi").unwrap().contains("@你好派司"));
        assert!(phrase("../arbitrary").is_err());
        for data in ["", "AA==", "A AA=", &"A".repeat(5468)] { assert!(wake_pcm(data).is_err()); }
        assert_eq!(wake_pcm("AIA=").unwrap(), [-1.0]);
    }
    #[test]
    fn final_waits_for_partial_then_decodes_complete_wave() {
        let mut task = SherpaStreamTask::worker(|| Ok(|a: &[f32]| Ok(format!("<|zh|><|NEUTRAL|> {} ", a.len())))).unwrap();
        task.push(&[0;10238], false).unwrap();
        assert!(!task.busy);
        task.push(&[0,0], false).unwrap();
        assert!(task.busy);
        task.push(&[0,0], false).unwrap();
        task.push(&[], true).unwrap();
        assert!(matches!(task.take_final().finish(), Ok(SpeechText::Final(s)) if s == "5121"));
        assert!(task.push(&vec![0; LIMIT*2], false).is_err());
    }
}
