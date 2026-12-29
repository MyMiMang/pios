//! Lease-scoped Windows input. Hook callbacks never retain key codes or translated text.
use crate::host_native_policy::axis;
use crate::win32_witness::WindowInfo;
use crate::host_native_policy::{hotkey_policy_with_context, Action, Kind};
use crate::host_witness::{is_sensitive, GuardrailBlockReason as Reason, HostWitnessSnapshot};
use crate::win32_ffi::input::*;
use crate::win32_ffi::{to_wide, from_wide, HandleGuard};
use crate::{host_native, win32_overlay, win32_witness};
use serde_json::{json, Value};
use std::cell::Cell;
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};
use std::sync::{atomic::{AtomicU64, Ordering::SeqCst}, Mutex};
use std::time::{Duration, Instant};
use std::thread;

type Result<T> = std::result::Result<T, &'static str>;
const TAG: usize = 0x50494F53;
const WM_QUIT: u32 = 0x12;
static DESIRED: AtomicU64 = AtomicU64::new(0);
static READY: AtomicU64 = AtomicU64::new(0);
static LAST_PHYSICAL: AtomicU64 = AtomicU64::new(0);
static WORKER: Mutex<(u64, u32)> = Mutex::new((0, 0));
thread_local! {
    static OWNER: Cell<u64> = const { Cell::new(0) };
    static ANCHOR: Cell<Option<InputPoint>> = const { Cell::new(None) };
}

pub fn tap_publish(ticket: u64) { DESIRED.store(ticket, SeqCst); }
fn ready(ticket: u64) -> bool {
    ticket & 1 != 0 && READY.load(SeqCst) == ticket && DESIRED.load(SeqCst) == ticket
}
fn tick() -> u64 { unsafe { GetTickCount64() } }
pub fn idle() -> Option<u64> {
    let ticket = DESIRED.load(SeqCst);
    if !ready(ticket) { return None; }
    let ms = tick().saturating_sub(LAST_PHYSICAL.load(SeqCst));
    ready(ticket).then_some(ms)
}
fn takeover(escape: bool) {
    let ticket = OWNER.with(Cell::get);
    if !ready(ticket) { return; }
    LAST_PHYSICAL.store(tick(), SeqCst);
    host_native::tap_stop_from_native(i32::from(escape), ticket);
    win32_overlay::cursor_hide();
}
unsafe extern "system" fn keyboard(code: i32, w: usize, l: isize) -> isize {
    if code == 0 && l != 0 && matches!(w, 0x100 | 0x104) {
        let key = &*(l as *const KeyHook);
        if key.extra != TAG { takeover(key.vk == 0x1b); }
    }
    CallNextHookEx(0, code, w, l)
}
unsafe extern "system" fn mouse(code: i32, w: usize, l: isize) -> isize {
    if code == 0 && l != 0 && matches!(w, 0x200 | 0x201 | 0x204 | 0x207 | 0x20a | 0x20b | 0x20e) {
        let m = &*(l as *const MouseHook);
        let moved = ANCHOR.with(Cell::get).is_none_or(|p| {
            f64::from(p.x.abs_diff(m.pt.x)).hypot(f64::from(p.y.abs_diff(m.pt.y))) > 12.0
        });
        if m.extra == TAG || w != 0x200 || moved {
            ANCHOR.with(|a| a.set(Some(m.pt)));
            if m.extra != TAG { takeover(false); }
        }
    }
    CallNextHookEx(0, code, w, l)
}
fn cursor() -> Option<InputPoint> {
    let mut pt = InputPoint::default();
    (unsafe { GetCursorPos(&mut pt) } != 0).then_some(pt)
}
fn monitor(ticket: u64, seed: i64, until: Instant) {
    OWNER.with(|o| o.set(ticket));
    unsafe {
        let mut msg: InputMessage = zeroed();
        PeekMessageW(&mut msg, 0, 0, 0, 0); // Create the queue before publishing the thread id.
        let module = GetModuleHandleW(null());
        let k = SetWindowsHookExW(13, keyboard, module, 0);
        let m = SetWindowsHookExW(14, mouse, module, 0);
        ANCHOR.with(|a| a.set(cursor()));
        if let Ok(mut worker) = WORKER.lock() {
            if worker.0 == ticket && DESIRED.load(SeqCst) == ticket && k != 0 && m != 0 && Instant::now() < until {
                worker.1 = GetCurrentThreadId();
                LAST_PHYSICAL.store(tick().saturating_sub(seed.max(0) as u64), SeqCst);
                READY.store(ticket, SeqCst);
            }
        }
        while ready(ticket) {
            // Peek also dispatches the sent low-level hook callbacks. Timeout covers a failed quit post.
            if PeekMessageW(&mut msg, 0, 0, 0, 1) != 0 {
                if msg.msg == WM_QUIT { break; }
            } else if MsgWaitForMultipleObjects(0, null(), 0, 100, 0x04ff) == u32::MAX { break; }
        }
        let lost = READY.compare_exchange(ticket, 0, SeqCst, SeqCst).is_ok() && DESIRED.load(SeqCst) == ticket;
        if m != 0 { UnhookWindowsHookEx(m); }
        if k != 0 { UnhookWindowsHookEx(k); }
        if let Ok(mut worker) = WORKER.lock() {
            if worker.0 == ticket { *worker = (0, 0); }
        }
        if lost { host_native::tap_stop_from_native(3, ticket); }
    }
}
pub fn tap(ticket: u64, seed_idle: i64, wait_ms: u64) -> bool {
    let end = Instant::now() + Duration::from_millis(wait_ms.min(300));
    {
        let Ok(mut worker) = WORKER.lock() else { return false; };
        if DESIRED.load(SeqCst) != ticket { return false; }
        if worker.0 != ticket && worker.1 != 0 {
            unsafe { PostThreadMessageW(worker.1, WM_QUIT, 0, 0); }
        }
        if ticket & 1 == 0 { return false; }
        if ready(ticket) { return true; }
        if wait_ms == 0 { return false; }
        if worker.0 != ticket {
            *worker = (ticket, 0);
            if thread::Builder::new().name("desktop-input".into()).spawn(move || monitor(ticket, seed_idle, end)).is_err() {
                *worker = (0, 0);
                return false;
            }
        }
    }
    while Instant::now() < end && DESIRED.load(SeqCst) == ticket {
        if ready(ticket) { return true; }
        thread::sleep(Duration::from_millis(1));
    }
    ready(ticket)
}

fn witness() -> Result<HostWitnessSnapshot> {
    let s = win32_witness::probe_native(0, false);
    for (reason, code) in [
        (Reason::ScreenLocked, "screen_locked"), (Reason::SecureInput, "secure_input_active"),
        (Reason::SystemDialogActive, "system_dialog_active"), (Reason::SensitiveWindow, "blocked_target_window"),
        (Reason::FocusChanged, "focus_changed"), (Reason::HumanTakeover, "human_takeover"),
    ] {
        if s.blocked_reasons.contains(&reason) { return Err(code); }
    }
    if s.locked { return Err("screen_locked"); }
    if s.secure_input { return Err("secure_input_active"); }
    if s.sensitive || is_sensitive(&s.frontmost_app, &s.frontmost_title) { return Err("blocked_target_window"); }
    if s.human_input_active { return Err("human_takeover"); }
    if !s.supported || !s.blocked_reasons.is_empty() || s.focus_generation.is_empty()
        || s.frontmost_pid.unwrap_or(0) == 0 || s.frontmost_window_id.unwrap_or(0) == 0 { return Err("witness_unavailable"); }
    Ok(s)
}
struct Session<'a> {
    a: &'a Action, pid: u32, window: u64, op: u64, approved: bool, end: Instant, changed: bool,
}
impl Session<'_> {
    fn check(&self) -> Result<()> {
        match host_native::action_check(self.op) {
            0 => (), 2 => return Err("emergency_stopped"), 3 => return Err("human_takeover"),
            _ => return Err("lease_expired"),
        }
        if Instant::now() >= self.end { return Err("deadline_exceeded"); }
        idle().ok_or("human_input_monitor_unavailable")?;
        Ok(())
    }
    fn live(&self) -> Result<HostWitnessSnapshot> {
        self.check()?;
        let s = witness()?;
        if s.frontmost_pid != Some(self.pid) || (self.a.x.is_none() && s.frontmost_window_id != Some(self.window)) {
            return Err("focus_changed");
        }
        if !self.approved && self.a.kind != Kind::OpenUrl && terminal(&s.frontmost_app) { return Err("approval_required"); }
        self.check()?;
        Ok(s)
    }
    fn live_fast(&self) -> Result<()> {
        self.check()?;
        win32_witness::check_fast(self.window, self.pid)?;
        self.check()
    }
    fn point(&self, pt: InputPoint) -> Result<()> {
        self.live()?;
        self.hit_test(pt)
    }
    fn hit_test(&self, pt: InputPoint) -> Result<()> {
        let hit = unsafe { WindowFromPoint(pt) };
        let root = unsafe { GetAncestor(hit, 2) };
        if root == 0 { return Err("target_window_unavailable"); }
        let WindowInfo { pid, exe, title, higher_uipi: elevated, .. } = win32_witness::window_info(root).ok_or("target_window_unavailable")?;
        let mut class = [0; 128];
        if unsafe { GetClassNameW(hit, class.as_mut_ptr(), 128) } <= 0 { return Err("target_window_unavailable"); }
        if from_wide(&class).to_ascii_lowercase().contains("edit") && unsafe { GetWindowLongW(hit, -16) } & 0x20 != 0 {
            return Err("secure_input_active");
        }
        if elevated || is_sensitive(&exe, &title) { return Err("blocked_target_window"); }
        if pid != self.pid || self.a.expected_window_id.is_some_and(|id| root as usize as u64 != id)
            || self.a.expected_app_bundle_id.as_ref().is_some_and(|app| !app.eq_ignore_ascii_case(&exe)) {
            return Err("focus_changed");
        }
        self.check()
    }
    fn send(&mut self, inputs: &[Input], releases: &[Option<Input>]) -> Result<()> {
        self.check()?;
        let n = inject(inputs);
        self.changed |= n > 0;
        if n != inputs.len() {
            // Release only downs that actually reached the input queue, even after lease loss.
            let mut held = Vec::new();
            for event in releases.iter().take(n) {
                if let Some(up) = event { held.push(*up); } else { held.pop(); }
            }
            for up in held.into_iter().rev() { inject(&[up]); }
            return Err("input_dispatch_failed");
        }
        Ok(())
    }
    fn move_to(&mut self, p: InputPoint, intermediate: bool) -> Result<()> {
        if intermediate { self.live_fast()?; self.hit_test(p)?; } else { self.point(p)?; }
        let (dx, dy) = unsafe { (axis(p.x, GetSystemMetrics(76), GetSystemMetrics(78))?,
            axis(p.y, GetSystemMetrics(77), GetSystemMetrics(79))?) };
        self.send(&[mouse_input(0xc001, 0, dx, dy)], &[])?;
        if cursor().is_none_or(|c| c.x.abs_diff(p.x) > 2 || c.y.abs_diff(p.y) > 2) { return Err("focus_changed"); }
        win32_overlay::cursor_show(p.x, p.y, false);
        Ok(())
    }
    fn aim(&self, p: InputPoint) -> Result<()> {
        self.point(p)?;
        if cursor().is_none_or(|c| c.x.abs_diff(p.x) > 2 || c.y.abs_diff(p.y) > 2) { return Err("focus_changed"); }
        Ok(())
    }
    fn pointer(&mut self) -> Result<()> {
        let a = self.a;
        let start = coords(a.x, a.y)?;
        if a.kind == Kind::Drag { self.point(coords(a.to_x, a.to_y)?)?; }
        self.move_to(start, false)?;
        let (down, up) = if a.kind == Kind::RightClick { (8, 16) } else { (2, 4) };
        let press = mouse_input(down, 0, 0, 0);
        let release = mouse_input(up, 0, 0, 0);
        match a.kind {
            Kind::Drag => {
                let to = coords(a.to_x, a.to_y)?;
                self.aim(start)?;
                self.send(&[press], &[])?;
                let dragged = (|| {
                    for i in 1..=12 {
                        thread::sleep(Duration::from_millis(12));
                        self.move_to(InputPoint { x: start.x + (to.x - start.x) * i / 12,
                            y: start.y + (to.y - start.y) * i / 12 }, i < 12)?;
                    }
                    self.aim(to)
                })();
                if inject(&[release]) != 1 { return Err("input_dispatch_failed"); }
                dragged?;
            }
            Kind::Scroll => {
                for (flag, delta) in [(0x1000, a.delta_x.map(|x| -x)), (0x800, a.delta_y)] {
                    if let Some(d) = delta.filter(|d| *d != 0) {
                        self.aim(start)?;
                        let wheel = d.signum() * ((d.abs() + 60) / 120).max(1) * 120;
                        self.send(&[mouse_input(flag, wheel, 0, 0)], &[])?;
                    }
                }
            }
            _ => {
                for _ in 0..if a.kind == Kind::DoubleClick { 2 } else { 1 } {
                    self.aim(start)?;
                    self.send(&[press, release], &[Some(release), None])?;
                    win32_overlay::cursor_show(start.x, start.y, true);
                }
            }
        }
        Ok(())
    }
    fn keys(&mut self, keys: &[(u16, u16, u32)]) -> Result<()> {
        let mut batch = Vec::new();
        let mut releases = Vec::new();
        for &(vk, scan, flags) in keys {
            batch.push(key_input(vk, scan, flags));
            releases.push(Some(key_input(vk, scan, flags | 2)));
        }
        batch.extend(releases.iter().rev().flatten().copied());
        releases.resize(batch.len(), None);
        self.send(&batch, &releases)
    }
    fn type_text(&mut self) -> Result<()> {
        let text = self.a.text.as_deref().ok_or("invalid_action")?;
        let multiline = text.contains('\n');
        let mut full = true;
        for (index, ch) in text.chars().enumerate() {
            if full || index % 8 == 0 || ch == '\n' {
                let s = self.live()?;
                if multiline && !self.approved && !safe_editor(&s) { return Err("multiline_insert_unsupported"); }
            } else { self.live_fast()?; }
            full = ch == '\n';
            if ch == '\n' { self.keys(&[(13, 0, 0)])?; }
            else {
                let mut units = [0; 2];
                for &unit in ch.encode_utf16(&mut units).iter() { self.keys(&[(0, unit, 4)])?; }
            }
        }
        Ok(())
    }
    fn hotkey(&mut self) -> Result<()> {
        let keys = &self.a.keys;
        let codes = keys.iter().map(|k| vk(k)).collect::<Result<Vec<_>>>()?;
        let s = self.live()?;
        hotkey_policy_with_context(keys, self.approved, &s.frontmost_app, &s.frontmost_title)?;
        if !self.approved && terminal(&s.frontmost_app) && keys.last().is_some_and(|k| matches!(k.as_str(), "return" | "enter")) {
            return Err("approval_required_submit");
        }
        self.keys(&codes)
    }
}
fn inject(inputs: &[Input]) -> usize {
    unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<Input>() as i32) as usize }
}
fn mouse_input(flags: u32, data: i32, dx: i32, dy: i32) -> Input {
    Input { kind: 0, data: InputData { mouse: MouseInput { dx, dy, flags, data: data as u32, time: 0, extra: TAG } } }
}
fn key_input(vk: u16, scan: u16, flags: u32) -> Input {
    Input { kind: 1, data: InputData { key: KeyInput { vk, scan, flags, time: 0, extra: TAG } } }
}
fn coords(x: Option<f64>, y: Option<f64>) -> Result<InputPoint> {
    let (x, y) = x.zip(y).ok_or("invalid_action")?;
    Ok(InputPoint { x: x.floor() as i32, y: y.floor() as i32 })
}
fn vk(name: &str) -> Result<(u16, u16, u32)> {
    let key = match name {
        "return" | "enter" => 13, "tab" => 9, "space" => 32, "delete" | "backspace" => 8,
        "forwarddelete" => 46, "escape" | "esc" => 27, "home" => 36, "end" => 35,
        "pageup" | "pgup" => 33, "pagedown" | "pgdown" | "pgdn" => 34,
        "left" => 37, "up" => 38, "right" => 39, "down" => 40,
        "ctrl" => 17, "shift" => 16, "opt" | "alt" => 18, "cmd" => 91,
        s if s.len() == 1 && s.as_bytes()[0].is_ascii_alphanumeric() => u16::from(s.as_bytes()[0].to_ascii_uppercase()),
        s => 111 + s.strip_prefix('f').and_then(|n| n.parse::<u16>().ok()).filter(|n| (1..=12).contains(n)).ok_or("invalid_hotkey")?,
    };
    Ok((key, 0, u32::from(matches!(key, 33..=40 | 46 | 91))))
}

fn safe_editor(s: &HostWitnessSnapshot) -> bool {
    if let Some(role) = s.frontmost_pid.and_then(win32_witness::focused_role) {
        return crate::host_native_policy::multiline_allowed(role, true, &s.frontmost_app, false);
    }
    if !s.frontmost_app.eq_ignore_ascii_case("notepad.exe") { return false; }
    unsafe {
        let mut gui: InputGui = zeroed();
        gui.size = size_of::<InputGui>() as u32;
        if GetGUIThreadInfo(0, &mut gui) == 0 || gui.focus == 0
            || Some(GetAncestor(gui.focus, 2) as usize as u64) != s.frontmost_window_id { return false; }
        let mut name = [0; 128];
        if GetClassNameW(gui.focus, name.as_mut_ptr(), 128) <= 0 { return false; }
        let style = GetWindowLongW(gui.focus, -16);
        matches!(from_wide(&name).to_ascii_lowercase().as_str(), "edit" | "richeditd2dpt" | "richedit50w")
            && style & (0x4 | 0x20 | 0x800) == 0x4 // multiline, not password or read-only
    }
}
fn validate_url(raw: &str) -> Result<()> {
    let parsed = tauri::Url::parse(raw).map_err(|_| "invalid_action")?;
    let host = parsed.host_str().ok_or("invalid_action")?;
    let (_, rest) = raw.split_once("://").ok_or("invalid_action")?;
    if raw.len() > 2048 || !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty()
        || parsed.password().is_some() || rest.split(['/', '?', '#']).next().is_none_or(|s| s.is_empty() || s.contains('@'))
        || raw.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\') { return Err("invalid_action"); }
    let mut decoded = raw.to_owned();
    loop {
        if is_sensitive(host, &decoded) { return Err("blocked_target_window"); }
        let mut bytes = decoded.bytes();
        let mut out = Vec::new();
        while let Some(c) = bytes.next() {
            if c == b'%' {
                let mut pair = bytes.clone();
                let digit = |b: u8| (b as char).to_digit(16);
                if let (Some(a), Some(b)) = (pair.next().and_then(digit), pair.next().and_then(digit)) {
                    out.push((a * 16 + b) as u8);
                    bytes = pair;
                    continue;
                }
            }
            out.push(c);
        }
        if out.len() == decoded.len() { return Ok(()); }
        decoded = String::from_utf8(out).map_err(|_| "invalid_action")?;
        if decoded.chars().any(char::is_control) { return Err("invalid_action"); }
    }
}
fn app_name(raw: &str) -> Result<String> {
    let lower = raw.trim().to_ascii_lowercase();
    let base = match lower.strip_suffix(".exe").unwrap_or(&lower) {
        "记事本" | "記事本" | "文本编辑" | "textedit" | "com.apple.textedit" => "notepad",
        "计算器" | "計算機" | "calculator" | "com.apple.calculator" => "calc",
        "画图" | "畫圖" | "paint" => "mspaint",
        "文件资源管理器" | "资源管理器" | "文件管理器" | "file explorer" | "finder" | "com.apple.finder" => "explorer",
        "终端" | "終端機" | "terminal" | "windows terminal" | "com.apple.terminal" | "wt" => "wt",
        "命令提示符" | "command prompt" => "cmd", "windows powershell" => "powershell",
        "edge" | "microsoft edge" | "微软浏览器" | "com.microsoft.edgemac" => "msedge",
        "谷歌浏览器" | "google chrome" | "com.google.chrome" => "chrome",
        "火狐" | "火狐浏览器" | "org.mozilla.firefox" => "firefox",
        "微信" | "com.tencent.xinwechat" => "wechat", "飞书" | "lark" | "com.electron.lark" => "feishu",
        "备忘录" => "notepad", "浏览器" => "msedge", "访达" => "explorer", "钉钉" => "dingtalk",
        "企业微信" | "wecom" => "wxwork", "word" => "winword", "ppt" | "powerpoint" => "powerpnt",
        "邮件" | "outlook" => "olk", "命令行" => "cmd",
        "vscode" | "vs code" | "visual studio code" | "com.microsoft.vscode" => "code",
        other => other,
    };
    if base.is_empty() || base.starts_with('.') || base.ends_with(['.', ' ']) || base.contains("..")
        || !base.chars().all(|c| c.is_alphanumeric() || " ._-+()".contains(c)) { return Err("invalid_action"); }
    Ok(format!("{base}.exe"))
}
fn terminal(exe: &str) -> bool {
    matches!(exe.to_ascii_lowercase().as_str(), "cmd.exe" | "powershell.exe" | "powershell_ise.exe" | "pwsh.exe"
        | "windowsterminal.exe" | "wt.exe" | "conhost.exe" | "bash.exe" | "wsl.exe" | "mintty.exe" | "wezterm.exe"
        | "alacritty.exe" | "python.exe" | "cscript.exe" | "wscript.exe" | "node.exe" | "git-bash.exe")
}
fn matches_app(exe: &str, actual: &str) -> bool {
    exe.eq_ignore_ascii_case(actual) || matches!((exe, actual.to_ascii_lowercase().as_str()),
        ("wt.exe", "windowsterminal.exe") | ("feishu.exe", "lark.exe") | ("lark.exe", "feishu.exe") | ("weixin.exe", "wechat.exe") | ("calc.exe", "calculatorapp.exe" | "calculator.exe") | ("wechat.exe", "weixin.exe") | ("mspaint.exe", "paintapp.exe"))
}
unsafe extern "system" fn collect(hwnd: isize, data: isize) -> i32 {
    if IsWindowVisible(hwnd) != 0 { (*(data as *mut Vec<isize>)).push(hwnd); }
    1
}
fn find_window(exe: &str, session: &Session<'_>) -> Result<Option<(isize, u32)>> {
    let mut list: Vec<isize> = Vec::new();
    if unsafe { EnumWindows(collect, &mut list as *mut _ as isize) } == 0 { return Err("witness_unavailable"); }
    for hwnd in list {
        session.check()?;
        let Some(WindowInfo { pid, exe: name, title, higher_uipi: elevated, .. }) = win32_witness::window_info(hwnd) else { continue; };
        if !matches_app(exe, &name) { continue; }
        if elevated || is_sensitive(&name, &title) { return Err("blocked_target_window"); }
        return Ok(Some((hwnd, pid)));
    }
    Ok(None)
}
fn resolve_app(exe: &str) -> Result<String> {
    let mut buf = vec![0u16; 32768];
    let path = if matches!(exe, "notepad.exe" | "calc.exe" | "mspaint.exe" | "explorer.exe" | "cmd.exe" | "powershell.exe" | "snippingtool.exe") {
        let n = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
        if n == 0 || n >= buf.len() { return Err("app_not_found"); }
        let mut system = std::path::PathBuf::from(from_wide(&buf[..n]));
        if exe == "explorer.exe" { system.pop(); }
        let suffix = if exe == "powershell.exe" { r"WindowsPowerShell\v1.0\powershell.exe" } else { exe };
        format!("{}\\{}", system.display(), suffix)
    } else {
        for name in std::iter::once(exe).chain((exe == "wechat.exe").then_some("weixin.exe")) {
            let subkey = to_wide(&format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{name}"));
            for hive in [0x80000002u32, 0x80000001] {
                let mut bytes = (buf.len() * 2) as u32;
                if unsafe { RegGetValueW(hive as i32 as isize, subkey.as_ptr(), null(), 6, null_mut(),
                    buf.as_mut_ptr().cast(), &mut bytes) } != 0 { continue; }
                let raw = from_wide(&buf);
                let path = raw.strip_prefix('"').and_then(|p| p.strip_suffix('"')).unwrap_or(&raw);
                if valid_app(exe, path)? { return Ok(path.to_owned()); }
            }
        }
        // Fixed descendants only. Neither CWD nor PATH participates in resolution.
        let paths: &[&str] = match exe {
            "code.exe" => &[r"Microsoft VS Code\Code.exe"],
            "wechat.exe" | "weixin.exe" => &[r"Tencent\WeChat\WeChat.exe", r"Tencent\Weixin\Weixin.exe"],
            "feishu.exe" | "lark.exe" => &[r"Feishu\Feishu.exe", r"Lark\Lark.exe", r"Bytedance\Feishu\Feishu.exe"],
            "dingtalk.exe" => &[r"DingTalk\DingTalk.exe"],
            "qq.exe" => &[r"Tencent\QQNT\QQ.exe", r"Tencent\QQ\Bin\QQ.exe"],
            "chrome.exe" => &[r"Google\Chrome\Application\chrome.exe"],
            "msedge.exe" => &[r"Microsoft\Edge\Application\msedge.exe"],
            "firefox.exe" => &[r"Mozilla Firefox\firefox.exe"],
            _ => &[],
        };
        for var in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
            let Ok(base) = std::env::var(var) else { continue; };
            if var == "LOCALAPPDATA" {
                let alias = format!(r"{base}\Microsoft\WindowsApps\{exe}");
                if valid_app(exe, &alias)? { return Ok(alias); }
            }
            for path in paths {
                for prefix in [r"Programs\", ""] {
                    if !prefix.is_empty() && var != "LOCALAPPDATA" { continue; }
                    let candidate = format!(r"{base}\{prefix}{path}");
                    if valid_app(exe, &candidate)? { return Ok(candidate); }
                }
            }
        }
        return Err("app_not_found");
    };
    valid_app(exe, &path)?.then_some(path).ok_or("app_not_found")
}
fn valid_app(exe: &str, path: &str) -> Result<bool> {
    let p = std::path::Path::new(path);
    if !path.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) || path.as_bytes().get(1..3) != Some(b":\\")
        || path[3..].contains([':', '"', '/']) || path[3..].split('\\').any(|s| s.is_empty() || s.ends_with(['.', ' ']))
        || !p.file_name().and_then(|n| n.to_str()).is_some_and(|n| matches_app(exe, n)) || !p.is_file() { return Ok(false); }
    if is_sensitive(exe, path) { return Err("blocked_target_window"); }
    Ok(true)
}
fn launch(path: &str) -> Result<()> {
    let app = to_wide(path);
    let cwd = to_wide(path.rsplit_once('\\').ok_or("app_not_found")?.0);
    unsafe {
        let mut start: StartupInfo = zeroed();
        let mut proc: ProcessInfo = zeroed();
        start.cb = size_of::<StartupInfo>() as u32;
        if CreateProcessW(app.as_ptr(), null_mut(), null(), null(), 0, 0, null(), cwd.as_ptr(), &mut start, &mut proc) == 0 {
            return Err("input_dispatch_failed");
        }
        let _handles = (HandleGuard(proc.process), HandleGuard(proc.thread));
    }
    Ok(())
}
impl Session<'_> {
    fn app(&mut self) -> Result<Value> {
        let raw = self.a.app_name_or_bundle_id.as_deref().ok_or("invalid_action")?;
        let exe = app_name(raw)?;
        if is_sensitive(&exe, raw) { return Err("blocked_target_window"); }
        let current = self.live()?;
        if !self.approved && (terminal(&exe) || terminal(&current.frontmost_app)) { return Err("approval_required"); }
        if matches_app(&exe, &current.frontmost_app) {
            return Ok(json!({"ok":true,"confirmed":true,"appBundleId":current.frontmost_app}));
        }
        let running = find_window(&exe, self)?;
        if let Some((hwnd, pid)) = running {
            self.live()?;
            let WindowInfo { pid: actual, exe: name, title, higher_uipi: elevated, .. } = win32_witness::window_info(hwnd).ok_or("app_not_running")?;
            if pid != actual || !matches_app(&exe, &name) { return Err("focus_changed"); }
            if elevated || is_sensitive(&name, &title) { return Err("blocked_target_window"); }
            self.check()?;
            if unsafe { IsIconic(hwnd) } != 0 {
                self.changed = unsafe { ShowWindowAsync(hwnd, 9) } != 0;
                self.check()?;
            }
            self.changed |= unsafe { SetForegroundWindow(hwnd) } != 0;
            if !self.changed { return Err("input_dispatch_failed"); }
        } else {
            if self.a.kind == Kind::ActivateApp { return Err("app_not_running"); }
            let path = resolve_app(&exe)?;
            self.live()?;
            launch(&path)?;
            self.changed = true;
        }
        loop {
            self.check()?;
            match witness() {
                Ok(s) if matches_app(&exe, &s.frontmost_app) && running.is_none_or(|(_, pid)| s.frontmost_pid == Some(pid)) => {
                    self.check()?;
                    return Ok(json!({"ok":true,"confirmed":true,"appBundleId":s.frontmost_app}));
                }
                Ok(s) if s.frontmost_pid == Some(self.pid) => (),
                Ok(_) => return Err("focus_changed"),
                Err("witness_unavailable") => (),
                Err(e) => return Err(e),
            }
            thread::sleep(Duration::from_millis(30).min(self.end.saturating_duration_since(Instant::now())));
        }
    }
    fn run(&mut self) -> Result<Value> {
        match self.a.kind {
            Kind::Type => self.type_text()?,
            Kind::Hotkey => self.hotkey()?,
            Kind::OpenApp | Kind::ActivateApp => return self.app(),
            Kind::OpenUrl => {
                let url = self.a.url.as_deref().ok_or("invalid_action")?;
                validate_url(url)?;
                self.live()?;
                crate::win32_ui::shell_open(url)?;
                self.changed = true;
            }
            _ => self.pointer()?,
        }
        self.check()?;
        let mut result = json!({"ok":true,"confirmed":true});
        if self.a.kind == Kind::Type { result["insertMethod"] = json!("win32_unicode"); }
        Ok(result)
    }
}
pub fn execute(a: &Action, pid: u32, window: u64, op: u64, approved: bool, budget: u64) -> Result<Value> {
    let end = Instant::now().checked_add(Duration::from_millis(budget)).ok_or("deadline_exceeded")?;
    let mut session = Session { a, pid, window, op, approved, end, changed: false };
    match session.run() {
        Err(_) if session.changed => Ok(json!({"ok":false,"confirmed":false,"code":"dispatch_unconfirmed"})),
        other => other,
    }
}
