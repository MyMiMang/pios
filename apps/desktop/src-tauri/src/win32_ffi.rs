//! Windows SDK ABI. Only opaque kernel handles are closed with CloseHandle.
#[link(name = "kernel32")]
extern "system" { fn CloseHandle(handle: isize) -> i32; }
pub struct HandleGuard(pub isize);
impl Drop for HandleGuard {
    fn drop(&mut self) {
        if self.0 != -1 && self.0 != 0 { unsafe { CloseHandle(self.0); } }
    }
}

pub fn to_wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }
pub fn from_wide(s: &[u16]) -> String {
    String::from_utf16_lossy(s.split(|&unit| unit == 0).next().unwrap_or_default())
}

pub fn configure_dpi() {
    use capture::{FreeLibrary, GetProcAddress, LoadLibraryExW};
    type SetContext = unsafe extern "system" fn(isize) -> i32;
    unsafe {
        let module = LoadLibraryExW(to_wide("user32.dll").as_ptr(), 0, 0x800);
        if module == 0 { return; }
        let p = GetProcAddress(module, c"SetProcessDpiAwarenessContext".as_ptr().cast());
        if !p.is_null() { std::mem::transmute::<*const std::ffi::c_void, SetContext>(p)(-4); }
        FreeLibrary(module);
    }
}

pub mod witness {
    use std::ffi::c_void;

    #[repr(C)]
    pub struct LastInputInfo {
        pub size: u32,
        pub tick: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    pub struct Bounds {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        pub fn OpenInputDesktop(flags: u32, inherit: i32, access: u32) -> isize;
        pub fn CloseDesktop(desktop: isize) -> i32;
        pub fn GetUserObjectInformationW(object: isize, index: i32, info: *mut u16, len: u32, needed: *mut u32) -> i32;
        pub fn GetLastInputInfo(info: *mut LastInputInfo) -> i32;
        pub fn GetForegroundWindow() -> isize;
        pub fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        pub fn GetWindowTextW(hwnd: isize, text: *mut u16, len: i32) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetTickCount() -> u32;
        pub fn SetLastError(code: u32);
        pub fn GetLastError() -> u32;
        pub fn GetCurrentProcess() -> isize;
        pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        pub fn QueryFullProcessImageNameW(process: isize, flags: u32, path: *mut u16, len: *mut u32) -> i32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        pub fn OpenProcessToken(process: isize, access: u32, token: *mut isize) -> i32;
        pub fn GetTokenInformation(token: isize, class: u32, buffer: *mut usize, len: u32, needed: *mut u32) -> i32;
        pub fn GetSidSubAuthorityCount(sid: *mut c_void) -> *mut u8;
        pub fn GetSidSubAuthority(sid: *mut c_void, index: u32) -> *mut u32;
    }

    #[repr(C)]
    pub struct Guid(pub u32, pub u16, pub u16, pub [u8; 8]);
    pub const AUTOMATION: Guid = Guid(0xff48dba4, 0x60ef, 0x4201, [0xaa, 0x87, 0x54, 0x10, 0x3e, 0xef, 0x59, 0x4e]);
    pub const IID_AUTOMATION: Guid = Guid(0x30cbe57d, 0xd9d0, 0x452a, [0xab, 0x13, 0x7a, 0xc5, 0xac, 0x48, 0x25, 0xee]);

    #[link(name = "ole32")]
    extern "system" {
        pub fn CoInitializeEx(reserved: *mut c_void, mode: u32) -> i32;
        pub fn CoUninitialize();
        pub fn CoCreateInstance(class: *const Guid, outer: *mut c_void, context: u32, iid: *const Guid, out: *mut Interface) -> i32;
    }
    #[link(name = "oleaut32")]
    extern "system" {
        pub fn SysStringLen(text: *const u16) -> u32;
        pub fn SysFreeString(text: *mut u16);
    }

    // UIAutomationClient.h, base interfaces only. Reserved slots preserve ABI order.
    pub type Interface = *mut c_void;
    pub type Getter<T> = unsafe extern "system" fn(Interface, *mut T) -> i32;
    pub type Navigate = unsafe extern "system" fn(Interface, Interface, *mut Interface) -> i32;
    #[repr(C)]
    pub struct Unknown {
        pub reserved: [usize; 2],
        pub release: unsafe extern "system" fn(Interface) -> u32,
    }
    #[repr(C)]
    pub struct Automation {
        pub base: Unknown,
        pub reserved: [usize; 3],
        pub from_handle: unsafe extern "system" fn(Interface, isize, *mut Interface) -> i32,
        pub from_point: usize,
        pub focused: Getter<Interface>,
        pub cache_and_walker: [usize; 5],
        pub control_view: Getter<Interface>,
    }
    #[repr(C)]
    pub struct Walker {
        pub base: Unknown,
        pub parent: usize,
        pub first: Navigate,
        pub last: usize,
        pub next: Navigate,
    }
    #[repr(C)]
    pub struct Element {
        pub base: Unknown,
        pub reserved: [usize; 17],
        pub process_id: Getter<i32>,
        pub control_type: Getter<i32>,
        pub localized_type: usize,
        pub name: Getter<*mut u16>,
        pub keys: [usize; 2],
        pub has_focus: Getter<i32>,
        pub metadata: [usize; 8],
        pub password: Getter<i32>,
        pub properties: [usize; 7],
        pub bounds: Getter<Bounds>,
    }
}

pub mod input {
    #[repr(C)]
    #[derive(Default, Copy, Clone, PartialEq)]
    pub struct InputPoint { pub x: i32, pub y: i32 }
    #[repr(C)]
    pub struct InputMessage {
        pub hwnd: isize, pub msg: u32, pub w: usize, pub l: isize, pub time: u32,
        pub pt: InputPoint, pub private: u32,
    }
    #[repr(C)]
    pub struct KeyHook { pub vk: u32, pub scan: u32, pub flags: u32, pub time: u32, pub extra: usize }
    #[repr(C)]
    pub struct MouseHook { pub pt: InputPoint, pub data: u32, pub flags: u32, pub time: u32, pub extra: usize }
    #[repr(C)]
    #[derive(Copy, Clone)]
    pub struct MouseInput {
        pub dx: i32, pub dy: i32, pub data: u32, pub flags: u32, pub time: u32, pub extra: usize,
    }
    #[repr(C)]
    #[derive(Copy, Clone)]
    pub struct KeyInput { pub vk: u16, pub scan: u16, pub flags: u32, pub time: u32, pub extra: usize }
    #[repr(C)]
    #[derive(Copy, Clone)]
    pub union InputData { pub mouse: MouseInput, pub key: KeyInput }
    #[repr(C)]
    #[derive(Copy, Clone)]
    pub struct Input { pub kind: u32, pub data: InputData }
    #[repr(C)]
    pub struct StartupInfo {
        pub cb: u32, pub reserved: *mut u16, pub desktop: *mut u16, pub title: *mut u16,
        pub x: u32, pub y: u32, pub width: u32, pub height: u32, pub columns: u32, pub rows: u32,
        pub fill: u32, pub flags: u32, pub show: u16, pub size: u16, pub data: *mut u8,
        pub stdin: isize, pub stdout: isize, pub stderr: isize,
    }
    #[repr(C)]
    pub struct ProcessInfo { pub process: isize, pub thread: isize, pub pid: u32, pub tid: u32 }
    #[repr(C)]
    pub struct InputGui {
        pub size: u32, pub flags: u32, pub active: isize, pub focus: isize, pub capture: isize,
        pub menu: isize, pub moving: isize, pub caret: isize, pub rect: [i32; 4],
    }
    pub type InputHook = unsafe extern "system" fn(i32, usize, isize) -> isize;
    #[link(name = "user32")]
    extern "system" {
        pub fn GetGUIThreadInfo(tid: u32, info: *mut InputGui) -> i32;
        pub fn GetClassNameW(hwnd: isize, name: *mut u16, max: i32) -> i32;
        pub fn GetWindowLongW(hwnd: isize, index: i32) -> i32;
        pub fn SetWindowsHookExW(kind: i32, callback: InputHook, module: isize, tid: u32) -> isize;
        pub fn CallNextHookEx(handle: isize, code: i32, w: usize, l: isize) -> isize;
        pub fn UnhookWindowsHookEx(handle: isize) -> i32;
        pub fn PostThreadMessageW(tid: u32, msg: u32, w: usize, l: isize) -> i32;
        pub fn PeekMessageW(msg: *mut InputMessage, hwnd: isize, min: u32, max: u32, remove: u32) -> i32;
        pub fn MsgWaitForMultipleObjects(count: u32, handles: *const isize, all: i32, ms: u32, mask: u32) -> u32;
        pub fn GetCursorPos(pt: *mut InputPoint) -> i32;
        pub fn WindowFromPoint(pt: InputPoint) -> isize;
        pub fn GetAncestor(hwnd: isize, flags: u32) -> isize;
        pub fn GetSystemMetrics(index: i32) -> i32;
        pub fn SendInput(count: u32, inputs: *const Input, size: i32) -> u32;
        pub fn EnumWindows(callback: unsafe extern "system" fn(isize, isize) -> i32, data: isize) -> i32;
        pub fn IsWindowVisible(hwnd: isize) -> i32;
        pub fn IsIconic(hwnd: isize) -> i32;
        pub fn ShowWindowAsync(hwnd: isize, cmd: i32) -> i32;
        pub fn SetForegroundWindow(hwnd: isize) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetTickCount64() -> u64;
        pub fn GetCurrentThreadId() -> u32;
        pub fn GetModuleHandleW(name: *const u16) -> isize;
        pub fn GetSystemDirectoryW(buffer: *mut u16, size: u32) -> u32;
        pub fn CreateProcessW(app: *const u16, command: *mut u16, process_attrs: *const std::ffi::c_void,
            thread_attrs: *const std::ffi::c_void, inherit: i32, flags: u32, env: *const std::ffi::c_void,
            cwd: *const u16, startup: *mut StartupInfo, info: *mut ProcessInfo) -> i32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        pub fn RegGetValueW(key: isize, subkey: *const u16, value: *const u16, flags: u32,
            kind: *mut u32, data: *mut std::ffi::c_void, bytes: *mut u32) -> i32;
    }
}

pub mod capture {
    #[link(name = "dwmapi")]
    extern "system" {
        pub fn DwmGetWindowAttribute(hwnd: isize, attr: u32, value: *mut u32, size: u32) -> i32;
    }
    pub use super::input::GetWindowLongW;
    #[repr(C)]
    #[derive(Default, Clone, Copy, PartialEq, Eq)]
    pub struct Rect { pub left: i32, pub top: i32, pub right: i32, pub bottom: i32 }
    #[repr(C)]
    #[derive(Default)]
    pub struct MonitorInfo {
        pub size: u32, pub bounds: Rect, pub work: Rect, pub flags: u32, pub device: [u16; 32],
    }
    pub type DpiQuery = unsafe extern "system" fn(isize, i32, *mut u32, *mut u32) -> i32;
    #[link(name = "user32")]
    extern "system" {
        pub fn EnumDisplayMonitors(dc: isize, clip: *const Rect, cb: extern "system" fn(isize, isize, *mut Rect, isize) -> i32, data: isize) -> i32;
        pub fn GetMonitorInfoW(monitor: isize, info: *mut MonitorInfo) -> i32;
        pub fn EnumWindows(cb: unsafe extern "system" fn(isize, isize) -> i32, data: isize) -> i32;
        pub fn IsWindowVisible(hwnd: isize) -> i32;
        pub fn IsIconic(hwnd: isize) -> i32;
        pub fn GetLayeredWindowAttributes(hwnd: isize, key: *mut u32, alpha: *mut u8, flags: *mut u32) -> i32;
        pub fn GetWindowRect(hwnd: isize, rect: *mut Rect) -> i32;
        pub fn GetDC(hwnd: isize) -> isize;
        pub fn ReleaseDC(hwnd: isize, dc: isize) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        pub fn LoadLibraryExW(name: *const u16, file: isize, flags: u32) -> isize;
        pub fn GetProcAddress(module: isize, name: *const u8) -> *const std::ffi::c_void;
        pub fn FreeLibrary(module: isize) -> i32;
    }
    #[repr(C)]
    #[derive(Default)]
    pub struct BitmapHeader {
        pub size: u32, pub width: i32, pub height: i32, pub planes: u16, pub bits: u16,
        pub compression: u32, pub bytes: u32, pub xppm: i32, pub yppm: i32, pub used: u32, pub important: u32,
    }
    #[link(name = "gdi32")]
    extern "system" {
        pub fn CreateCompatibleDC(dc: isize) -> isize;
        pub fn DeleteDC(dc: isize) -> i32;
        pub fn CreateCompatibleBitmap(dc: isize, width: i32, height: i32) -> isize;
        pub fn SelectObject(dc: isize, obj: isize) -> isize;
        pub fn DeleteObject(obj: isize) -> i32;
        pub fn GetDIBits(dc: isize, bitmap: isize, start: u32, count: u32, pixels: *mut u8, info: *mut BitmapHeader, usage: u32) -> i32;
        pub fn BitBlt(dst: isize, x: i32, y: i32, w: i32, h: i32, src: isize, sx: i32, sy: i32, rop: u32) -> i32;
    }
    #[repr(C)]
    pub struct StartupInput { pub version: u32, pub callback: usize, pub no_thread: i32, pub no_codecs: i32 }
    #[repr(C)]
    pub struct Guid(pub u32, pub u16, pub u16, pub [u8; 8]);
    #[repr(C)]
    pub struct EncoderParameter { pub guid: Guid, pub count: u32, pub kind: u32, pub value: *const u32 }
    #[repr(C)]
    pub struct EncoderParameters { pub count: u32, pub param: EncoderParameter }
    #[link(name = "gdiplus")]
    extern "system" {
        pub fn GdiplusStartup(token: *mut usize, input: *const StartupInput, output: *mut std::ffi::c_void) -> i32;
        pub fn GdipCreateBitmapFromScan0(w: i32, h: i32, stride: i32, format: i32, data: *mut u8, image: *mut isize) -> i32;
        pub fn GdipDisposeImage(image: isize) -> i32;
        pub fn GdipGetImageGraphicsContext(image: isize, graphics: *mut isize) -> i32;
        pub fn GdipSetInterpolationMode(graphics: isize, mode: i32) -> i32;
        pub fn GdipDrawImageRectI(graphics: isize, image: isize, x: i32, y: i32, w: i32, h: i32) -> i32;
        pub fn GdipGraphicsClear(graphics: isize, color: u32) -> i32;
        pub fn GdipDeleteGraphics(graphics: isize) -> i32;
        pub fn GdipSaveImageToStream(image: isize, stream: isize, encoder: *const Guid, params: *const EncoderParameters) -> i32;
    }
    #[link(name = "ole32")]
    extern "system" {
        pub fn CreateStreamOnHGlobal(memory: isize, delete: i32, stream: *mut isize) -> i32;
    }
    // IUnknown + ISequentialStream + the first IStream method.
    #[repr(C)]
    pub struct StreamVtable {
        pub query: usize, pub add_ref: usize, pub release: unsafe extern "system" fn(isize) -> u32,
        pub read: unsafe extern "system" fn(isize, *mut u8, u32, *mut u32) -> i32, pub write: usize,
        pub seek: unsafe extern "system" fn(isize, i64, u32, *mut u64) -> i32,
    }
}

pub mod overlay {
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Default, Copy, Clone)]
    pub struct Point { pub x: i32, pub y: i32 }
    #[repr(C)]
    #[derive(Default)]
    pub struct Rect { pub left: i32, pub top: i32, pub right: i32, pub bottom: i32 }
    #[repr(C)]
    #[derive(Default)]
    pub struct Msg {
        pub hwnd: isize, pub message: u32, pub wparam: usize, pub lparam: isize,
        pub time: u32, pub pt: Point, pub private: u32,
    }
    #[repr(C)]
    pub struct WindowClass {
        pub style: u32, pub proc: unsafe extern "system" fn(isize, u32, usize, isize) -> isize,
        pub class_extra: i32, pub window_extra: i32, pub instance: isize, pub icon: isize,
        pub cursor: isize, pub background: isize, pub menu: *const u16, pub name: *const u16,
    }
    pub use super::capture::{StartupInput, GdiplusStartup};
    #[repr(C)]
    #[derive(Default)]
    pub struct BitmapInfo {
        pub size: u32, pub width: i32, pub height: i32, pub planes: u16, pub bits: u16,
        pub compression: u32, pub image_size: u32, pub xppm: i32, pub yppm: i32,
        pub used: u32, pub important: u32, pub color: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetModuleHandleW(name: *const u16) -> isize;
    }
    #[link(name = "user32")]
    extern "system" {
        pub fn RegisterClassW(class: *const WindowClass) -> u16;
        pub fn UnregisterClassW(name: *const u16, instance: isize) -> i32;
        pub fn LoadCursorW(instance: isize, name: *const u16) -> isize;
        pub fn CreateWindowExW(ex: u32, class: *const u16, title: *const u16, style: u32,
            x: i32, y: i32, w: i32, h: i32, parent: isize, menu: isize, instance: isize, arg: *mut c_void) -> isize;
        pub fn DestroyWindow(hwnd: isize) -> i32;
        pub fn DefWindowProcW(hwnd: isize, msg: u32, w: usize, l: isize) -> isize;
        pub fn PostMessageW(hwnd: isize, msg: u32, w: usize, l: isize) -> i32;
        pub fn GetMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32) -> i32;
        pub fn DispatchMessageW(msg: *const Msg) -> isize;
        pub fn SetWindowDisplayAffinity(hwnd: isize, affinity: u32) -> i32;
        pub fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
        pub fn SetForegroundWindow(hwnd: isize) -> i32;
        pub fn SystemParametersInfoW(action: u32, param: u32, data: *mut c_void, flags: u32) -> i32;
        pub fn SetTimer(hwnd: isize, id: usize, ms: u32, callback: Option<unsafe extern "system" fn(isize,u32,usize,u32)>) -> usize;
        pub fn KillTimer(hwnd: isize, id: usize) -> i32;
        pub fn UpdateLayeredWindow(hwnd: isize, dest: isize, pos: *const Point, size: *const Point,
            src: isize, origin: *const Point, key: u32, blend: *const [u8; 4], flags: u32) -> i32;
    }
    #[link(name = "gdi32")]
    extern "system" {
        pub fn CreateCompatibleDC(dc: isize) -> isize;
        pub fn DeleteDC(dc: isize) -> i32;
        pub fn CreateDIBSection(dc: isize, info: *const BitmapInfo, usage: u32, bits: *mut *mut c_void, section: isize, offset: u32) -> isize;
        pub fn SelectObject(dc: isize, obj: isize) -> isize;
        pub fn DeleteObject(obj: isize) -> i32;
    }
    #[link(name = "gdiplus")]
    extern "system" {
        pub fn GdiplusShutdown(token: usize);
        pub fn GdipCreateBitmapFromScan0(w: i32, h: i32, stride: i32, format: i32, data: *mut u8, image: *mut isize) -> i32;
        pub fn GdipDisposeImage(image: isize) -> i32;
        pub fn GdipGetImageGraphicsContext(image: isize, graphics: *mut isize) -> i32;
        pub fn GdipDeleteGraphics(graphics: isize) -> i32;
        pub fn GdipSetSmoothingMode(graphics: isize, mode: i32) -> i32;
        pub fn GdipSetTextRenderingHint(graphics: isize, hint: i32) -> i32;
        pub fn GdipCreateSolidFill(color: u32, brush: *mut isize) -> i32;
        pub fn GdipDeleteBrush(brush: isize) -> i32;
        pub fn GdipFillEllipseI(g: isize, brush: isize, x: i32, y: i32, w: i32, h: i32) -> i32;
        pub fn GdipFillPolygonI(g: isize, brush: isize, points: *const Point, count: i32, mode: i32) -> i32;
        pub fn GdipCreatePen1(color: u32, width: f32, unit: i32, pen: *mut isize) -> i32;
        pub fn GdipDrawEllipseI(g: isize, pen: isize, x: i32, y: i32, w: i32, h: i32) -> i32;
        pub fn GdipDeletePen(pen: isize) -> i32;
        pub fn GdipCreateFontFamilyFromName(name: *const u16, collection: isize, family: *mut isize) -> i32;
        pub fn GdipDeleteFontFamily(family: isize) -> i32;
        pub fn GdipCreateFont(family: isize, size: f32, style: i32, unit: i32, font: *mut isize) -> i32;
        pub fn GdipDeleteFont(font: isize) -> i32;
        pub fn GdipDrawString(g: isize, text: *const u16, length: i32, font: isize, rect: *const [f32; 4], format: isize, brush: isize) -> i32;
    }
}

pub mod ui {
    use std::ffi::c_void;

    pub use super::witness::Guid;
    #[repr(C)]
    pub struct DialogVtable {
        pub unknown: [usize; 2],
        pub release: unsafe extern "system" fn(*mut *const Self) -> u32,
        pub show: unsafe extern "system" fn(*mut *const Self, isize) -> i32,
        pub file_types_through_unadvise: [usize; 5],
        pub set_options: unsafe extern "system" fn(*mut *const Self, u32) -> i32,
        pub get_options: unsafe extern "system" fn(*mut *const Self, *mut u32) -> i32,
        pub default_folder_through_file_name_label: [usize; 9],
        pub get_result: unsafe extern "system" fn(*mut *const Self, *mut *mut *const ItemVtable) -> i32,
    }

    #[repr(C)]
    pub struct ItemVtable {
        pub unknown: [usize; 2],
        pub release: unsafe extern "system" fn(*mut *const Self) -> u32,
        pub bind_and_parent: [usize; 2],
        pub display_name: unsafe extern "system" fn(*mut *const Self, u32, *mut *mut u16) -> i32,
    }

    #[cfg_attr(target_pointer_width = "32", repr(C, packed(1)))]
    #[cfg_attr(target_pointer_width = "64", repr(C))]
    pub struct OpenFileNameW {
        pub size: u32,
        pub owner: isize,
        pub instance: isize,
        pub filter: *const u16,
        pub custom_filter: *mut u16,
        pub max_custom_filter: u32,
        pub filter_index: u32,
        pub file: *mut u16,
        pub max_file: u32,
        pub file_title: *mut u16,
        pub max_file_title: u32,
        pub initial_dir: *const u16,
        pub title: *const u16,
        pub flags: u32,
        pub file_offset: u16,
        pub file_extension: u16,
        pub default_extension: *const u16,
        pub custom_data: isize,
        pub hook: usize,
        pub template_name: *const u16,
        pub reserved: *mut c_void,
        pub reserved_word: u32,
        pub flags_ex: u32,
    }

    #[link(name = "ole32")]
    extern "system" {
        pub fn CoInitializeEx(reserved: *mut c_void, flags: u32) -> i32;
        pub fn CoUninitialize();
        pub fn CoTaskMemFree(ptr: *mut c_void);
        pub fn CoCreateInstance(
            class: *const Guid, outer: *mut c_void, context: u32, iid: *const Guid,
            object: *mut *mut c_void,
        ) -> i32;
    }

    #[link(name = "shell32")]
    extern "system" {
        pub fn ShellExecuteW(
            owner: isize, operation: *const u16, file: *const u16, parameters: *const u16,
            directory: *const u16, show: i32,
        ) -> isize;
    }

    #[link(name = "comdlg32")]
    extern "system" {
        pub fn GetSaveFileNameW(data: *mut OpenFileNameW) -> i32;
        pub fn CommDlgExtendedError() -> u32;
    }
}

// Catch ABI drift before invoking COM or passing an input buffer to user32.
#[cfg(target_pointer_width = "64")]
const _: () = {
    use std::mem::{offset_of, size_of};
    assert!(size_of::<input::Input>() == 40);
    assert!(size_of::<input::StartupInfo>() == 104);
    assert!(size_of::<ui::OpenFileNameW>() == 152);
    assert!(offset_of!(witness::Element, password) == 35 * 8);
    assert!(offset_of!(witness::Element, bounds) == 43 * 8);
    assert!(offset_of!(witness::Automation, focused) == 8 * 8);
    assert!(offset_of!(ui::DialogVtable, get_result) == 20 * 8);
};
