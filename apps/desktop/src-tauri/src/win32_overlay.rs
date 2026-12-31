//! Native status and pointer surfaces. Only the message thread owns GDI and HWND lifetimes.
use crate::host_overlay::{windows_origin, WindowsPlacement};
use crate::win32_ffi::{capture::{GetWindowRect, Rect as WindowRect}, input::{GetCursorPos, GetSystemMetrics, InputPoint}, overlay::*, to_wide};
use std::cell::Cell;
use std::ptr::{null, null_mut};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

const REFRESH: u32 = 0x8001;
const WIDTH: i32 = 468;
const HEIGHT: i32 = 44;
const CYAN: u32 = 0xff35daff;
const LIFE: Duration = Duration::from_millis(3400);
const RING: Duration = Duration::from_millis(360);

const DRAG_TIMER: usize = 2;
#[link(name = "user32")]
extern "system" {
    fn SetCapture(hwnd: isize) -> isize;
    fn ReleaseCapture() -> i32;
    fn GetCapture() -> isize;
    fn GetAsyncKeyState(key: i32) -> i16;
    fn MonitorFromPoint(point: Point, flags: u32) -> isize;
    fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, w: i32, h: i32, flags: u32) -> i32;
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BarButton { Stop, Approval }

#[derive(Clone, Copy)]
struct Drag { offset: Point, last: Point, physical_button: i32 }

#[derive(Clone, Copy)]
struct Placement { origin: Point, monitor: isize, id: u32 }

// These are accessed only by the HWND owner, with no borrowed state across Win32 calls.
thread_local! {
    static PLACEMENT: Cell<Option<Placement>> = const { Cell::new(None) };
    static DRAG: Cell<Option<Drag>> = const { Cell::new(None) };
    static BUTTON: Cell<Option<BarButton>> = const { Cell::new(None) };
}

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

fn button_at(l: isize, phase: i32) -> Option<BarButton> {
    let x = i32::from(l as i16);
    let y = i32::from((l >> 16) as i16);
    if !(6..38).contains(&y) { return None; }
    if (398..458).contains(&x) { Some(BarButton::Stop) }
    else if phase == 5 && (282..354).contains(&x) { Some(BarButton::Approval) }
    else { None }
}

fn bar_origin() -> Option<Point> {
    use crate::win32_capture::monitor_work_area;
    let mut area = Rect::default();
    if unsafe { SystemParametersInfoW(0x30, 0, (&mut area as *mut Rect).cast(), 0) } == 0 { return None; }
    let primary = [area.left, area.top, area.right, area.bottom];
    let saved = PLACEMENT.get();
    let custom: Option<WindowsPlacement> = saved.and_then(|p| {
        let (current, area) = monitor_work_area(p.monitor)?;
        (p.id == current).then_some(([p.origin.x, p.origin.y], area))
    });
    let [x, y] = windows_origin([WIDTH, HEIGHT], primary, custom);
    let origin = Point { x, y };
    PLACEMENT.set(saved.filter(|_| custom.is_some()).map(|p| Placement { origin, ..p }));
    Some(origin)
}

unsafe fn start_drag(hwnd: isize) {
    let mut start = InputPoint::default();
    let mut frame = WindowRect::default();
    if GetCursorPos(&mut start) == 0 || GetWindowRect(hwnd, &mut frame) == 0 { return; }
    let offset = Point { x: start.x.saturating_sub(frame.left), y: start.y.saturating_sub(frame.top) };
    SetCapture(hwnd);
    // Background mouse capture alone can lose moves over another process's window.
    // A short timer samples the physical left button and cursor only during this drag.
    if SetTimer(hwnd, DRAG_TIMER, 16, None) == 0 {
        if GetCapture() == hwnd { ReleaseCapture(); }
        return;
    }
    // GetAsyncKeyState reports the physical button, unlike WM_LBUTTONDOWN.
    let physical_button = if GetSystemMetrics(23) != 0 { 2 } else { 1 }; // SM_SWAPBUTTON
    DRAG.set(Some(Drag { offset, last: Point { x: start.x, y: start.y }, physical_button }));
}

unsafe fn end_drag(hwnd: isize) {
    DRAG.set(None);
    KillTimer(hwnd, DRAG_TIMER);
    if GetCapture() == hwnd { ReleaseCapture(); }
}

unsafe fn move_drag(hwnd: isize) {
    let Some(drag) = DRAG.get() else { return; };
    if GetAsyncKeyState(drag.physical_button) >= 0 { end_drag(hwnd); return; }
    let mut cursor = InputPoint::default();
    if GetCursorPos(&mut cursor) == 0 || (cursor.x == drag.last.x && cursor.y == drag.last.y) { return; }
    let last = Point { x: cursor.x, y: cursor.y };
    DRAG.set(Some(Drag { last, ..drag }));
    let monitor = MonitorFromPoint(last, 2); // MONITOR_DEFAULTTONEAREST
    if let Some((id, _)) = crate::win32_capture::monitor_work_area(monitor) {
        let pos = Point { x: cursor.x.saturating_sub(drag.offset.x), y: cursor.y.saturating_sub(drag.offset.y) };
        let previous = PLACEMENT.replace(Some(Placement { origin: pos, monitor, id }));
        if bar_origin().is_none_or(|p| SetWindowPos(hwnd, 0, p.x, p.y, 0, 0, 0x0015) == 0) {
            PLACEMENT.set(previous);
        }
    }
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
        0x007e | 0x001a if state().windows[0] == hwnd => { // WM_DISPLAYCHANGE / WM_SETTINGCHANGE
            state().bar_dirty = true;
            refresh();
        }
        0x0201 => { // WM_LBUTTONDOWN
            let s = state();
            if s.windows[0] != hwnd || s.displayed != Some(s.revision) { return 0; }
            let button = button_at(l, s.phase);
            drop(s);
            BUTTON.set(button);
            if button.is_none() { start_drag(hwnd); }
        }
        0x0200 if state().windows[0] == hwnd => move_drag(hwnd), // WM_MOUSEMOVE
        0x0113 if w == DRAG_TIMER => move_drag(hwnd),
        0x0215 if state().windows[0] == hwnd => { // WM_CAPTURECHANGED
            DRAG.set(None);
            KillTimer(hwnd, DRAG_TIMER);
        }
        0x001f if state().windows[0] == hwnd => { // WM_CANCELMODE
            BUTTON.set(None);
            end_drag(hwnd);
        }
        0x0202 => { // WM_LBUTTONUP
            let s = state();
            if s.windows[0] != hwnd { return 0; }
            let (phase, main, current) = (s.phase, s.main, s.displayed == Some(s.revision));
            drop(s);
            end_drag(hwnd);
            let pressed = BUTTON.take();
            if !current || pressed != button_at(l, phase) { return 0; }
            match pressed {
                Some(BarButton::Stop) => crate::host_native::stop_from_native(2),
                Some(BarButton::Approval) if main != 0 => {
                    ShowWindow(main, 9); // SW_RESTORE
                    SetForegroundWindow(main);
                }
                _ => {}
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
        let origin = bar_origin();
        let ok = phase != 0 && origin.is_some_and(|pos| paint(bar, pos,
            WIDTH, HEIGHT, |g| draw_bar(g, phase, &text)));
        if !ok { BUTTON.set(None); end_drag(bar); }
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
