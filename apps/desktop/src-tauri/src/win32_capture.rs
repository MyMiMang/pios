//! Per-monitor-aware Win32 capture. Keep the virtual desktop in physical coordinates
//! (including negative origins), just like UIA rectangles and absolute mouse input.
use crate::win32_ffi::capture::*;
use crate::{host_witness::is_sensitive, win32_ffi::to_wide, win32_overlay, win32_witness};
use serde_json::{json, Value};
use std::mem::{size_of, transmute};
use std::ptr::{null, null_mut};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

type Result<T> = std::result::Result<T, &'static str>;
const DISPLAY: &str = "display_unavailable";
const BLOCKED: &str = "capture_blocked_sensitive";
const FAILED: &str = "capture_failed";

#[derive(PartialEq, Eq)]
struct Monitor {
    id: u32,
    primary: bool,
    bounds: Rect,
    width: i32,
    height: i32,
    dpi: u32,
}

fn dpi(monitor: isize) -> u32 {
    // Limit the optional DLL search to System32. Don't retain a function pointer
    // past FreeLibrary or require shcore at executable load time.
    unsafe {
        let dll = LoadLibraryExW(to_wide("shcore.dll").as_ptr(), 0, 0x800);
        if dll == 0 { return 96; }
        let addr = GetProcAddress(dll, c"GetDpiForMonitor".as_ptr().cast());
        let (mut x, mut y) = (0, 0);
        let ok = !addr.is_null() && transmute::<*const std::ffi::c_void, DpiQuery>(addr)(monitor, 0, &mut x, &mut y) == 0;
        FreeLibrary(dll);
        if ok && (1..=960).contains(&x) { x } else { 96 }
    }
}

#[link(name = "user32")]
extern "system" {
    fn MonitorFromWindow(hwnd: isize, flags: u32) -> isize;
}

fn monitor_info(handle: isize) -> Option<MonitorInfo> {
    let mut info = MonitorInfo { size: size_of::<MonitorInfo>() as u32, ..Default::default() };
    (handle != 0 && unsafe { GetMonitorInfoW(handle, &mut info) } != 0).then_some(info)
}

fn display_id(info: &MonitorInfo) -> Option<u32> {
    // Hash the device name, not the enumeration order or the transient HMONITOR.
    let id = info.device.iter().take_while(|&&c| c != 0)
        .fold(2166136261_u32, |h, &c| (h ^ u32::from(c)).wrapping_mul(16777619));
    (info.device[0] != 0 && id != 0).then_some(id)
}

pub(super) fn monitor_work_area(handle: isize) -> Option<(u32, [i32; 4])> {
    let info = monitor_info(handle)?;
    let Rect { left, top, right, bottom } = info.work;
    Some((display_id(&info)?, [left, top, right, bottom]))
}

pub(super) fn display_for_window(hwnd: u64) -> Option<u32> {
    let hwnd = usize::try_from(hwnd).ok()? as isize;
    if hwnd == 0 || unsafe { IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 } { return None; }
    // MONITOR_DEFAULTTONULL; Win32 chooses the largest positive intersection.
    display_id(&monitor_info(unsafe { MonitorFromWindow(hwnd, 0) })?)
}

extern "system" fn add_monitor(handle: isize, _: isize, _: *mut Rect, data: isize) -> i32 {
    // EnumDisplayMonitors calls this synchronously on the enumerating thread.
    let monitors = unsafe { &mut *(data as *mut Vec<Monitor>) };
    if monitors.len() == 128 { return 0; }
    let Some(info) = monitor_info(handle) else { return 0; };
    let Some(id) = display_id(&info) else { return 0; };
    let bounds = info.bounds;
    let width = bounds.right.saturating_sub(bounds.left);
    let height = bounds.bottom.saturating_sub(bounds.top);
    if width <= 0 || height <= 0 || monitors.iter().any(|m| m.id == id) { return 0; }
    monitors.push(Monitor { id, primary: info.flags & 1 != 0, bounds, width, height, dpi: dpi(handle) });
    1
}

fn monitors() -> Result<Vec<Monitor>> {
    let mut list: Vec<Monitor> = Vec::new();
    let data = std::ptr::addr_of_mut!(list) as isize;
    if unsafe { EnumDisplayMonitors(0, null(), add_monitor, data) } == 0 || list.is_empty() {
        return Err(DISPLAY);
    }
    Ok(list)
}

pub fn displays() -> Result<Value> {
    let entries: Vec<_> = monitors()?.into_iter().enumerate().map(|(index, m)| json!({
        "displayId": m.id, "index": index, "isPrimary": m.primary,
        "logicalBounds": {"x": m.bounds.left, "y": m.bounds.top, "width": m.width, "height": m.height},
        "pixelWidth": m.width, "pixelHeight": m.height, "scale": f64::from(m.dpi) / 96.0,
    })).collect();
    Ok(json!({"ok": true, "displays": entries}))
}

struct Inspection { bounds: Rect, overlays: [isize; 2] }

extern "system" fn inspect(hwnd: isize, data: isize) -> i32 {
    let check = unsafe { &*(data as *const Inspection) };
    if check.overlays.contains(&hwnd) || unsafe { IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 } {
        return 1;
    }
    // Only positive evidence that no pixels are visible can exempt a window.
    unsafe {
        let (mut cloaked, mut alpha, mut flags) = (0, 255, 0);
        if DwmGetWindowAttribute(hwnd, 14, &mut cloaked, 4) == 0 && cloaked != 0 { return 1; }
        if GetWindowLongW(hwnd, -20) as u32 & 0x80000 != 0
            && GetLayeredWindowAttributes(hwnd, null_mut(), &mut alpha, &mut flags) != 0
            && flags & 2 != 0 && alpha == 0 { return 1; }
    }
    let mut r = Rect::default();
    if unsafe { GetWindowRect(hwnd, &mut r) } == 0 { return 0; }
    let b = check.bounds;
    if r.left.max(b.left) >= r.right.min(b.right) || r.top.max(b.top) >= r.bottom.min(b.bottom) {
        return 1;
    }
    let Some(info) = win32_witness::window_info(hwnd) else { return 0; };
    i32::from(info.pid != 0 && !info.exe.trim().is_empty() && !info.high_elevated && !is_sensitive(&info.exe, &info.title))
}

fn inspect_windows(bounds: Rect) -> Result<()> {
    let check = Inspection { bounds, overlays: win32_overlay::overlay_hwnds() };
    if unsafe { EnumWindows(inspect, std::ptr::addr_of!(check) as isize) } == 0 { return Err(BLOCKED); }
    Ok(())
}

fn witness() -> Result<(isize, String)> {
    let w = win32_witness::probe_native(0, true);
    if !w.supported || w.locked || w.secure_input || w.sensitive || !w.blocked_reasons.is_empty()
        || w.focus_generation.is_empty() || w.frontmost_pid.unwrap_or(0) == 0
        || w.frontmost_app.trim().is_empty() || is_sensitive(&w.frontmost_app, &w.frontmost_title) {
        return Err(BLOCKED);
    }
    let hwnd = w.frontmost_window_id.filter(|id| *id != 0).ok_or(BLOCKED)?;
    Ok((hwnd as usize as isize, w.focus_generation))
}

fn check_time(end: Instant) -> Result<()> {
    if Instant::now() >= end { Err("deadline_exceeded") } else { Ok(()) }
}

pub fn capture(display_id: u32, max_edge: u32, quality: f64, budget: u64) -> Result<Value> {
    if !(320..=1920).contains(&max_edge) || !(0.1..=0.95).contains(&quality) { return Err("bad_request"); }
    let end = Instant::now().checked_add(Duration::from_millis(budget)).ok_or("deadline_exceeded")?;
    check_time(end)?;
    let m = monitors()?.into_iter().find(|m| m.id == display_id).ok_or(DISPLAY)?;
    startup()?;
    let before = witness()?;
    inspect_windows(m.bounds)?;
    check_time(end)?;
    let pixels = screen(&m)?;
    inspect_windows(m.bounds)?;
    if before != witness()? || !monitors()?.contains(&m) { return Err("focus_changed"); }
    check_time(end)?;
    let mut reply = encode(&pixels, m.width, m.height, max_edge as i32, quality)?;
    check_time(end)?;
    let (ax, truncated) = win32_witness::elements(before.0);
    if before != witness()? { return Err("focus_changed"); }
    check_time(end)?;
    reply["scale"] = json!(f64::from(m.dpi) / 96.0);
    reply["ax"] = Value::Array(ax);
    reply["axTruncated"] = json!(truncated);
    Ok(reply)
}

struct Desktop(isize);
struct MemoryDc(isize);
struct Bitmap(isize);
impl Drop for Desktop { fn drop(&mut self) { unsafe { ReleaseDC(0, self.0); } } }
impl Drop for MemoryDc { fn drop(&mut self) { unsafe { DeleteDC(self.0); } } }
impl Drop for Bitmap { fn drop(&mut self) { unsafe { DeleteObject(self.0); } } }

fn handle(raw: isize) -> Result<isize> {
    if raw == 0 || raw == -1 { Err(FAILED) } else { Ok(raw) }
}

fn screen(m: &Monitor) -> Result<Image> {
    let (w, h) = (m.width, m.height);
    if w > 32768 || h > 32768 || i64::from(w) * i64::from(h) > 67_108_864 { return Err(FAILED); }
    unsafe {
        let desktop = Desktop(handle(GetDC(0))?);
        let bitmap = Bitmap(handle(CreateCompatibleBitmap(desktop.0, w, h))?);
        {
            let dc = MemoryDc(handle(CreateCompatibleDC(desktop.0))?);
            let old = handle(SelectObject(dc.0, bitmap.0))?;
            let copied = BitBlt(dc.0, 0, 0, w, h, desktop.0, m.bounds.left, m.bounds.top, 0x00cc0020);
            handle(SelectObject(dc.0, old))?;
            if copied == 0 { return Err(FAILED); }
        }
        // GDI+ disallows FromHBITMAP for bitmaps ever selected into a DC.
        // Instead copy top-down BGRX into storage owned for the image's lifetime.
        let mut header = BitmapHeader {
            size: size_of::<BitmapHeader>() as u32, width: w, height: -h, planes: 1, bits: 32,
            ..Default::default()
        };
        let mut bytes = Vec::new();
        let len = (w * h * 4) as usize;
        bytes.try_reserve_exact(len).map_err(|_| FAILED)?;
        bytes.resize(len, 0);
        if GetDIBits(desktop.0, bitmap.0, 0, h as u32, bytes.as_mut_ptr(), &mut header, 0) != h {
            return Err(FAILED);
        }
        Image::new(w, h, bytes)
    }
}

fn status(code: i32) -> Result<()> {
    if code == 0 { Ok(()) } else { Err(FAILED) }
}

fn startup() -> Result<()> {
    // GDI+ is shared across concurrent dispatches for the lifetime of the process.
    static TOKEN: OnceLock<Result<usize>> = OnceLock::new();
    TOKEN.get_or_init(|| {
        let input = StartupInput { version: 1, callback: 0, no_thread: 0, no_codecs: 1 };
        let mut token = 0;
        status(unsafe { GdiplusStartup(&mut token, &input, null_mut()) })?;
        Ok(token)
    }).map(|_| ())
}

struct Image { raw: isize, _storage: Vec<u8> }
struct Graphics(isize);
impl Drop for Image { fn drop(&mut self) { unsafe { GdipDisposeImage(self.raw); } } }
impl Drop for Graphics { fn drop(&mut self) { unsafe { GdipDeleteGraphics(self.0); } } }

impl Image {
    fn new(w: i32, h: i32, mut bytes: Vec<u8>) -> Result<Self> {
        let (stride, ptr) = if bytes.is_empty() { (0, null_mut()) } else { (w * 4, bytes.as_mut_ptr()) };
        let mut raw = 0;
        // PixelFormat32bppRGB: SRCCOPY does not populate an alpha channel.
        status(unsafe { GdipCreateBitmapFromScan0(w, h, stride, 0x22009, ptr, &mut raw) })?;
        Ok(Self { raw: handle(raw)?, _storage: bytes })
    }

    fn graphics(&mut self) -> Result<Graphics> {
        let mut raw = 0;
        status(unsafe { GdipGetImageGraphicsContext(self.raw, &mut raw) })?;
        Ok(Graphics(handle(raw)?))
    }
}

struct Stream(isize);
impl Drop for Stream { fn drop(&mut self) { unsafe { (self.methods().release)(self.0); } } }
impl Stream {
    fn methods(&self) -> &StreamVtable { unsafe { &**(self.0 as *const *const StreamVtable) } }

    fn jpeg(&self) -> Result<Vec<u8>> {
        // GlobalSize includes allocator padding. Seek to obtain the true IStream length.
        let mut len = 0;
        let methods = self.methods();
        unsafe {
            status((methods.seek)(self.0, 0, 2, &mut len))?;
            if !(1..=1_450_000).contains(&len) { return Err(FAILED); }
            status((methods.seek)(self.0, 0, 0, null_mut()))?;
            let mut buf = vec![0; len as usize];
            let mut read = 0;
            status((methods.read)(self.0, buf.as_mut_ptr(), len as u32, &mut read))?;
            if u64::from(read) != len || !buf.starts_with(&[0xff, 0xd8, 0xff]) { return Err(FAILED); }
            Ok(buf)
        }
    }
}

fn encode(src: &Image, w: i32, h: i32, edge: i32, quality: f64) -> Result<Value> {
    let longest = w.max(h).max(edge);
    let (width, height) = ((w * edge / longest).max(1), (h * edge / longest).max(1));
    let mut dst = Image::new(width, height, Vec::new())?;
    unsafe {
        let g = dst.graphics()?;
        status(GdipSetInterpolationMode(g.0, 7))?; // HighQualityBicubic
        status(GdipDrawImageRectI(g.0, src.raw, 0, 0, width, height))?;
    }
    let mut raw = 0;
    status(unsafe { CreateStreamOnHGlobal(0, 1, &mut raw) })?;
    let stream = Stream(handle(raw)?);
    let jpeg = Guid(0x557cf401, 0x1a04, 0x11d3, [0x9a, 0x73, 0, 0, 0xf8, 0x1e, 0xf3, 0x2e]);
    let percent = (quality * 100.0).round() as u32;
    let params = EncoderParameters { count: 1, param: EncoderParameter {
        guid: Guid(0x1d5be4b5, 0xfa4a, 0x452d, [0x9c, 0xdd, 0x5d, 0xb3, 0x51, 0x05, 0xe7, 0xeb]),
        count: 1, kind: 4, value: &percent,
    }};
    status(unsafe { GdipSaveImageToStream(dst.raw, stream.0, &jpeg, &params) })?;
    Ok(json!({"ok": true, "width": width, "height": height, "mimeType": "image/jpeg",
        "imageBase64": base64(&stream.jpeg()?)}))
}

fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for part in bytes.chunks(3) {
        let n = u32::from_be_bytes([0, part[0], part.get(1).copied().unwrap_or(0), part.get(2).copied().unwrap_or(0)]);
        for i in 0..4 {
            let index = ((n >> (18 - 6 * i)) & 63) as usize;
            out.push(if i > part.len() { '=' } else { char::from(TABLE[index]) });
        }
    }
    out
}

pub fn sample_jpeg() -> Result<Value> {
    startup()?;
    let mut image = Image::new(2880, 1800, Vec::new())?;
    {
        let g = image.graphics()?;
        status(unsafe { GdipGraphicsClear(g.0, 0xff3483bd) })?;
    }
    encode(&image, 2880, 1800, 1280, 0.75)
}
