//! Native status and pointer surfaces. Only the message thread owns GDI and HWND lifetimes.
use crate::win32_ffi::{overlay::*, to_wide};
use std::ptr::{null, null_mut};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

const REFRESH: u32 = 0x8001;
const WIDTH: i32 = 468;
const HEIGHT: i32 = 44;
const CYAN: u32 = 0xff35daff;
const LIFE: Duration = Duration::from_millis(3400);
const RING: Duration = Duration::from_millis(360);

#[derive(Clone, Copy)]
struct Cursor { x: i32, y: i32, start: Instant, ripple: bool }

#[derive(Default)]
struct State {
    main: isize,
    windows: [isize; 2],
    running: bool,
    revision: u64,
    displayed: Option<u64>,
    phase: i32,
    text: String,
    cursor: Option<Cursor>,
    bar_dirty: bool,
    cursor_dirty: bool,
}

fn state() -> MutexGuard<'static, State> {
    static STATE: std::sync::OnceLock<Mutex<State>> = std::sync::OnceLock::new();
    STATE.get_or_init(Mutex::default).lock().unwrap_or_else(|e| e.into_inner())
}

pub fn register_main_hwnd(hwnd: isize) { state().main = hwnd; }
pub fn overlay_hwnds() -> [isize; 2] { state().windows }

pub fn apply(revision: u64, phase: i32, text: &str) {
    let mut s = state();
    if revision < s.revision { return; }
    s.revision = revision;
    s.phase = phase;
    s.text = text.chars().take(40).collect();
    s.bar_dirty = true;
    if matches!(phase, 0 | 4) {
        s.cursor = None;
        s.cursor_dirty = true;
    }
    notify(s);
}

pub fn cursor_show(x: i32, y: i32, ripple: bool) {
    let mut s = state();
    s.cursor = Some(Cursor { x, y, start: Instant::now(), ripple });
    s.cursor_dirty = true;
    notify(s);
}

pub fn cursor_hide() {
    let mut s = state();
    s.cursor = None;
    s.cursor_dirty = true;
    notify(s);
}

fn notify(mut s: MutexGuard<'_, State>) {
    if cfg!(test) { return; }
    if s.running {
        let bar = s.windows[0];
        drop(s);
        if bar != 0 { unsafe { PostMessageW(bar, REFRESH, 0, 0); } }
    } else if s.phase != 0 || s.cursor.is_some() {
        s.running = true;
        if std::thread::Builder::new().name("win-overlay".into()).spawn(|| {
            unsafe { run(); }
            let mut s = state();
            s.running = false;
            s.displayed = None;
            s.windows = [0; 2];
        }).is_err() { s.running = false; }
    }
}

unsafe fn run() {
    let input = StartupInput { version: 1, callback: 0, no_thread: 0, no_codecs: 0 };
    let mut token = 0;
    if GdiplusStartup(&mut token, &input, null_mut()) != 0 { return; }
    let name = to_wide("PiOS.NativeOverlay");
    let instance = GetModuleHandleW(null());
    let class = WindowClass {
        style: 0, proc: window_proc, class_extra: 0, window_extra: 0, instance,
        icon: 0, cursor: LoadCursorW(0, 32512usize as *const u16), background: 0,
        menu: null(), name: name.as_ptr(),
    };
    if RegisterClassW(&class) != 0 {
        // TOPMOST | TOOLWINDOW | NOACTIVATE | LAYERED; only the cursor is TRANSPARENT.
        let windows = [0, 0x20].map(|extra| {
            let hwnd = CreateWindowExW(0x08080088 | extra, name.as_ptr(), null(), 0x80000000,
                0, 0, 1, 1, 0, 0, instance, null_mut());
            if hwnd != 0 && SetWindowDisplayAffinity(hwnd, 0x11) == 0 {
                SetWindowDisplayAffinity(hwnd, 1);
            }
            hwnd
        });
        if !windows.contains(&0) {
            {
                let mut s = state();
                s.windows = windows;
                s.bar_dirty = true;
                s.cursor_dirty = true;
            }
            refresh();
            let mut msg = Msg::default();
            while GetMessageW(&mut msg, 0, 0, 0) > 0 { DispatchMessageW(&msg); }
        }
        for hwnd in windows { if hwnd != 0 { DestroyWindow(hwnd); } }
        UnregisterClassW(name.as_ptr(), instance);
    }
    GdiplusShutdown(token);
}

unsafe extern "system" fn window_proc(hwnd: isize, msg: u32, w: usize, l: isize) -> isize {
    match msg {
        0x21 => return 3, // WM_MOUSEACTIVATE -> MA_NOACTIVATE
        0x10 => return 0, // WM_CLOSE: lifetime belongs to the message thread
        REFRESH => refresh(),
        0x113 if w == 1 => { // WM_TIMER
            state().cursor_dirty = true;
            refresh();
        }
        0x202 => { // WM_LBUTTONUP
            let s = state();
            if s.windows[0] != hwnd || s.displayed != Some(s.revision) { return 0; }
            let (phase, main) = (s.phase, s.main);
            drop(s);
            let x = l as i16 as i32;
            let y = (l >> 16) as i16 as i32;
            if !(6..38).contains(&y) { return 0; }
            if (398..458).contains(&x) {
                crate::host_native::stop_from_native(2);
            } else if phase == 5 && (282..354).contains(&x) && main != 0 {
                ShowWindow(main, 9); // SW_RESTORE
                SetForegroundWindow(main);
            }
        }
        _ => return DefWindowProcW(hwnd, msg, w, l),
    }
    0
}

unsafe fn refresh() {
    let mut s = state();
    let [bar, pointer] = s.windows;
    let status = s.bar_dirty.then(|| (s.revision, s.phase, s.text.clone()));
    let cursor = s.cursor_dirty.then_some(s.cursor);
    s.bar_dirty = false;
    s.cursor_dirty = false;
    drop(s);
    if let Some((revision, phase, text)) = status {
        let mut area = Rect::default();
        let ok = phase != 0 && SystemParametersInfoW(0x30, 0, (&mut area as *mut Rect).cast(), 0) != 0
            && paint(bar, Point { x: area.left + (area.right - area.left - WIDTH) / 2, y: area.top + 12 },
                WIDTH, HEIGHT, |g| draw_bar(g, phase, &text));
        state().displayed = ok.then_some(revision);
        ShowWindow(bar, if ok { 4 } else { 0 }); // SW_SHOWNOACTIVATE / SW_HIDE
    }
    if let Some(request) = cursor {
        KillTimer(pointer, 1);
        if let Some(c) = request.filter(|c| c.start.elapsed() < LIFE) {
            let age = c.start.elapsed();
            let ring = c.ripple && age < RING;
            let delay = if ring { 24 } else { LIFE.saturating_sub(age).as_millis() as u32 + 1 };
            let pos = Point { x: c.x.saturating_sub(26), y: c.y.saturating_sub(26) };
            if paint(pointer, pos, 88, 78, |g| draw_pointer(g, ring, age))
                && SetTimer(pointer, 1, delay, None) != 0 {
                ShowWindow(pointer, 4);
                return;
            }
        }
        ShowWindow(pointer, 0);
    }
}

// GDI+ writes premultiplied ARGB directly into a top-down DIB for ULW_ALPHA.
unsafe fn paint(hwnd: isize, pos: Point, w: i32, h: i32, draw: impl FnOnce(isize)) -> bool {
    let dc = CreateCompatibleDC(0);
    if dc == 0 { return false; }
    let info = BitmapInfo { size: 40, width: w, height: -h, planes: 1, bits: 32, ..Default::default() };
    let mut bits = null_mut();
    let dib = CreateDIBSection(dc, &info, 0, &mut bits, 0, 0);
    let mut ok = false;
    if dib != 0 && !bits.is_null() {
        let data = bits.cast::<u8>();
        data.write_bytes(0, (w * h * 4) as usize);
        let mut image = 0;
        if GdipCreateBitmapFromScan0(w, h, w * 4, 0x000e200b, data, &mut image) == 0 {
            let mut g = 0;
            if GdipGetImageGraphicsContext(image, &mut g) == 0 {
                GdipSetSmoothingMode(g, 4);
                GdipSetTextRenderingHint(g, 4);
                draw(g);
                GdipDeleteGraphics(g);
                ok = true;
            }
            GdipDisposeImage(image);
        }
        if ok {
            let old = SelectObject(dc, dib);
            ok = old != 0 && UpdateLayeredWindow(hwnd, 0, &pos, &Point { x: w, y: h }, dc,
                &Point::default(), 0, &[0, 0, 255, 1], 2) != 0;
            if old != 0 { SelectObject(dc, old); }
        }
    }
    DeleteDC(dc);
    if dib != 0 { DeleteObject(dib); }
    ok
}

unsafe fn fill(color: u32, f: impl FnOnce(isize)) {
    let mut brush = 0;
    if GdipCreateSolidFill(color, &mut brush) == 0 {
        f(brush);
        GdipDeleteBrush(brush);
    }
}

unsafe fn pill(g: isize, x: i32, y: i32, w: i32, h: i32, color: u32) {
    let r = (h - 1) as f32 / 2.0;
    let mut points = [Point::default(); 34];
    for (i, p) in points.iter_mut().enumerate() {
        let angle = ((i % 17) as f32 / 16.0 + if i < 17 { -0.5 } else { 0.5 }) * std::f32::consts::PI;
        let cx = if i < 17 { (x + w - 1) as f32 - r } else { x as f32 + r };
        p.x = (cx + r * angle.cos()).round() as i32;
        p.y = (y as f32 + r + r * angle.sin()).round() as i32;
    }
    fill(color, |b| { GdipFillPolygonI(g, b, points.as_ptr(), points.len() as i32, 0); });
}

unsafe fn label(g: isize, text: &str, x: i32, y: i32, width: i32, color: u32) {
    let mut family = 0;
    for face in ["Microsoft YaHei UI", "Segoe UI"] {
        if GdipCreateFontFamilyFromName(to_wide(face).as_ptr(), 0, &mut family) == 0 { break; }
    }
    if family == 0 { return; }
    let mut font = 0;
    if GdipCreateFont(family, 15.0, 0, 2, &mut font) == 0 {
        let rect = [x as f32, y as f32, width as f32, 23.0];
        fill(color, |b| { GdipDrawString(g, to_wide(text).as_ptr(), -1, font, &rect, 0, b); });
        GdipDeleteFont(font);
    }
    GdipDeleteFontFamily(family);
}

unsafe fn draw_bar(g: isize, phase: i32, text: &str) {
    pill(g, 0, 0, WIDTH, HEIGHT, 0xed151922);
    let dot = match phase { 4 | 5 => 0xffffa445, 3 => 0xff469fff, _ => 0xff46d98a };
    fill(dot, |b| { GdipFillEllipseI(g, b, 16, 17, 10, 10); });
    label(g, text, 34, 11, if phase == 5 { 242 } else { 316 }, 0xfff7f9fc);
    if phase == 5 {
        pill(g, 282, 6, 72, 32, 0xff275fae);
        label(g, "去确认", 293, 11, 56, 0xffffffff);
    }
    label(g, "Esc", 360, 11, 36, 0xffb4bece);
    pill(g, 398, 6, 60, 32, 0xff673438);
    label(g, "停手", 410, 11, 44, 0xffffeeee);
}

unsafe fn draw_pointer(g: isize, ring: bool, age: Duration) {
    if ring {
        let r = 7 + (17 * age.as_millis() / RING.as_millis()) as i32;
        let mut pen = 0;
        if GdipCreatePen1(CYAN, 2.0, 2, &mut pen) == 0 {
            GdipDrawEllipseI(g, pen, 26 - r, 26 - r, 2 * r, 2 * r);
            GdipDeletePen(pen);
        }
    }
    let arrow = [(26,26), (50,40), (39,42), (45,53), (39,56), (33,45), (27,53)]
        .map(|(x,y)| Point { x, y });
    fill(CYAN, |b| { GdipFillPolygonI(g, b, arrow.as_ptr(), arrow.len() as i32, 0); });
    pill(g, 47, 48, 37, 26, 0xff095e9c);
    label(g, "AI", 55, 49, 28, 0xffffffff);
}
