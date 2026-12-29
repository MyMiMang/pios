use crate::host_witness::{evaluate_guardrails, GuardrailBlockReason, HostWitnessSnapshot};

pub(crate) struct Win32ProbeSample {
    // OpenInputDesktop + GetUserObjectInformationW; never switch to another desktop.
    pub desktop_name: Option<String>,
    pub is_secure_desktop: bool,
    // Detect UAC/elevation and UIPI without elevating or bypassing integrity boundaries.
    pub uac_elevated: bool,
    pub uipi_blocked: bool,
    // Read the UI Automation IsPassword property, never read the control's value.
    pub is_password_field: bool,
    // GetForegroundWindow + GetWindowThreadProcessId. A failed binding isn't evidence.
    pub foreground_hwnd: Option<u64>,
    pub foreground_pid: Option<u32>,
    pub process_name: String,
    pub window_title: String,
    // GetLastInputInfo + Raw Input for physical input take-over.
    pub last_input_idle_ms: Option<u64>,
}

pub(crate) fn snapshot_from_win32_probe(
    sample: &Win32ProbeSample,
    yield_threshold_ms: u64,
) -> HostWitnessSnapshot {
    let mut snapshot = HostWitnessSnapshot::fail_closed("windows", true);
    snapshot.locked = sample.desktop_name.as_deref() != Some("Default")
        || sample.is_secure_desktop
        || sample.uac_elevated;
    snapshot.secure_input = snapshot.locked || sample.uipi_blocked || sample.is_password_field;
    snapshot.sensitive = snapshot.secure_input;
    snapshot.human_idle_ms = sample.last_input_idle_ms;
    snapshot.human_input_active = sample
        .last_input_idle_ms
        .is_none_or(|idle| idle < yield_threshold_ms);
    if sample.desktop_name.is_none() || sample.uipi_blocked {
        snapshot
            .blocked_reasons
            .push(GuardrailBlockReason::WitnessUnavailable);
    }
    if let (Some(pid), Some(hwnd)) = (sample.foreground_pid, sample.foreground_hwnd) {
        if !sample.process_name.trim().is_empty() {
            snapshot.set_foreground(pid, hwnd, sample.process_name.clone(), sample.window_title.clone());
        }
    }
    evaluate_guardrails(snapshot, None, yield_threshold_ms).snapshot
}

#[cfg(windows)]
pub use native::{check_fast, WindowInfo, elements, focused_role, probe_native, sample_idle, window_info};

#[cfg(windows)]
pub(crate) fn probe(threshold_ms: u64) -> HostWitnessSnapshot {
    probe_native(threshold_ms, false)
}

#[cfg(windows)]
mod native {
    use super::*;
    use crate::host_witness::is_sensitive;
    use crate::win32_ffi::witness::*;
    use crate::win32_ffi::{from_wide, HandleGuard};
    use serde_json::{json, Value};
    use std::mem::size_of_val;
    use std::ptr::null_mut;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    pub fn sample_idle() -> Option<u64> {
        crate::win32_input::idle().or_else(|| unsafe {
            let mut info = LastInputInfo { size: 8, tick: 0 };
            (GetLastInputInfo(&mut info) != 0)
                .then(|| u64::from(GetTickCount().wrapping_sub(info.tick)))
        })
    }

    fn desktop() -> Option<String> {
        unsafe {
            let handle = OpenInputDesktop(0, 0, 1); // DESKTOP_READOBJECTS
            if handle == 0 { return None; }
            let mut name = [0; 256];
            let ok = GetUserObjectInformationW(handle, 2, name.as_mut_ptr(), // UOI_NAME
                size_of_val(&name) as u32, &mut 0);
            CloseDesktop(handle);
            (ok != 0).then(|| from_wide(&name))
        }
    }

    fn integrity(process: isize) -> Option<u32> {
        unsafe {
            let mut raw = 0;
            if OpenProcessToken(process, 8, &mut raw) == 0 { return None; } // TOKEN_QUERY
            let token = HandleGuard(raw);
            // TokenIntegrityLevel returns TOKEN_MANDATORY_LABEL followed by its SID.
            let mut label = [0usize; 32];
            if GetTokenInformation(token.0, 25, label.as_mut_ptr(),
                size_of_val(&label) as u32, &mut 0) == 0 { return None; }
            let sid = label[0] as Interface;
            if sid.is_null() { return None; }
            let last = GetSidSubAuthorityCount(sid).as_ref()?.checked_sub(1)?;
            GetSidSubAuthority(sid, last.into()).as_ref().copied()
        }
    }

    fn pid_of(hwnd: isize) -> Option<u32> {
        let mut pid = 0;
        (unsafe { GetWindowThreadProcessId(hwnd, &mut pid) } != 0 && pid != 0).then_some(pid)
    }

    pub struct WindowInfo {
        pub pid: u32, pub exe: String, pub title: String,
        pub higher_uipi: bool, pub high_elevated: bool,
    }
    pub fn window_info(hwnd: isize) -> Option<WindowInfo> {
        let pid = pid_of(hwnd)?;
        unsafe {
            let raw = OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
            if raw == 0 { return None; }
            let process = HandleGuard(raw);
            let rid = integrity(raw)?;
            let higher_uipi = rid > integrity(GetCurrentProcess())?;
            let mut path = vec![0; 32768];
            let mut len = path.len() as u32;
            if QueryFullProcessImageNameW(process.0, 0, path.as_mut_ptr(), &mut len) == 0 {
                return None;
            }
            let path = from_wide(&path[..len as usize]);
            let exe = std::path::Path::new(&path).file_name()?.to_str()?.to_owned();
            let mut title = [0; 4096];
            SetLastError(0);
            let n = GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32);
            if (n == 0 && GetLastError() != 0) || n as usize >= title.len() - 1 || pid_of(hwnd)? != pid {
                return None;
            }
            Some(WindowInfo { pid, exe, title: from_wide(&title[..n as usize]), higher_uipi, high_elevated: rid >= 0x3000 })
        }
    }

    // Each COM reference is owned and released in its originating apartment.
    struct Com<T>(Interface, std::marker::PhantomData<T>);
    impl<T> Com<T> {
        fn new(call: impl FnOnce(*mut Interface) -> i32) -> Option<Self> {
            let mut raw = null_mut();
            (call(&mut raw) >= 0 && !raw.is_null()).then_some(())?;
            Some(Self(raw, std::marker::PhantomData))
        }
        fn table(&self) -> &T { unsafe { &**self.0.cast::<*const T>() } }
        fn get<R: Default>(&self, getter: Getter<R>) -> Option<R> {
            let mut value = R::default();
            (unsafe { getter(self.0, &mut value) } >= 0).then_some(value)
        }
    }
    impl<T> Drop for Com<T> {
        fn drop(&mut self) {
            unsafe { ((**self.0.cast::<*const Unknown>()).release)(self.0); }
        }
    }
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) { unsafe { CoUninitialize() } }
    }

    // Providers may hang inside a synchronous getter. Bound both waiting and live workers.
    fn with_uia<R: Send + 'static>(busy: &'static AtomicBool, budget: Duration,
        run: impl FnOnce(Com<Automation>, Instant) -> Option<R> + Send + 'static) -> Option<R> {
        if busy.swap(true, Ordering::AcqRel) { return None; }
        struct Reset(&'static AtomicBool);
        impl Drop for Reset {
            fn drop(&mut self) { self.0.store(false, Ordering::Release); }
        }
        let reset = Reset(busy);
        let deadline = Instant::now() + budget;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::Builder::new().spawn(move || unsafe {
            if CoInitializeEx(null_mut(), 0) < 0 { return; } // COINIT_MULTITHREADED
            let apartment = Apartment;
            let api = Com::new(|out| CoCreateInstance(&AUTOMATION, null_mut(), 1, &IID_AUTOMATION, out));
            let result = api.and_then(|api| run(api, deadline));
            drop(apartment);
            drop(reset);
            let _ = tx.send(result);
        }).ok()?;
        rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok()?
    }

    impl Com<Element> {
        fn metadata(&self) -> Option<(i32, String)> {
            let role = self.get(self.table().control_type)?;
            let text = self.get(self.table().name)?;
            if text.is_null() { return Some((role, String::new())); }
            unsafe {
                let len = SysStringLen(text) as usize;
                let name = (len <= 4096).then(|| String::from_utf16_lossy(std::slice::from_raw_parts(text, len)));
                SysFreeString(text);
                Some((role, name?))
            }
        }
    }

    fn role_name(role: i32) -> &'static str {
        match role {
            50000 => "Button", 50002 => "CheckBox", 50003 => "ComboBox", 50004 => "Edit", 50005 => "Hyperlink",
            50007 => "ListItem", 50008 => "List", 50011 => "MenuItem", 50019 => "TabItem", 50020 => "Text",
            50024 => "TreeItem", 50030 => "Document", 50032 => "Window", 50033 => "Pane", _ => "Control",
        }
    }

    pub fn focused_role(pid: u32) -> Option<&'static str> {
        static BUSY: AtomicBool = AtomicBool::new(false);
        with_uia(&BUSY, Duration::from_millis(130), move |api, _| unsafe {
            let el = Com::<Element>::new(|out| (api.table().focused)(api.0, out))?;
            if el.get(el.table().password)? != 0 || el.get(el.table().process_id)? as u32 != pid { return None; }
            Some(role_name(el.get(el.table().control_type)?))
        })
    }

    fn trusted_pid(pid: u32) -> Option<bool> {
        unsafe {
            let process = HandleGuard(OpenProcess(0x1000, 0, pid));
            if process.0 == 0 { return None; }
            Some(integrity(process.0)? <= integrity(GetCurrentProcess())?)
        }
    }
    fn gui_password(hwnd: isize, pid: u32) -> Option<bool> {
        use crate::win32_ffi::input::{GetGUIThreadInfo, GetClassNameW, GetWindowLongW, InputGui};
        unsafe {
            let mut owner = 0;
            let tid = GetWindowThreadProcessId(hwnd, &mut owner);
            let mut gui: InputGui = std::mem::zeroed();
            gui.size = size_of_val(&gui) as u32;
            if tid == 0 || owner != pid || GetGUIThreadInfo(tid, &mut gui) == 0 || GetForegroundWindow() != hwnd { return None; }
            if gui.focus == 0 { return Some(false); }
            let child = pid_of(gui.focus)?;
            if child != pid && !trusted_pid(child)? { return None; }
            let mut name = [0; 128];
            if GetClassNameW(gui.focus, name.as_mut_ptr(), 128) <= 0 { return None; }
            if !from_wide(&name).to_ascii_lowercase().contains("edit") { return Some(false); }
            SetLastError(0);
            let style = GetWindowLongW(gui.focus, -16);
            if style == 0 && GetLastError() != 0 { return None; }
            Some(style & 0x20 != 0)
        }
    }
    pub fn check_fast(window: u64, pid: u32) -> Result<(), &'static str> {
        if desktop().as_deref() != Some("Default") { return Err("screen_locked"); }
        let hwnd = window as usize as isize;
        if unsafe { GetForegroundWindow() } != hwnd { return Err("focus_changed"); }
        let info = window_info(hwnd).ok_or("witness_unavailable")?;
        if info.pid != pid { return Err("focus_changed"); }
        if info.higher_uipi || is_sensitive(&info.exe, &info.title) { return Err("blocked_target_window"); }
        if gui_password(hwnd, pid).ok_or("witness_unavailable")? { return Err("secure_input_active"); }
        Ok(())
    }
    fn focus(hwnd: isize, pid: u32) -> Option<bool> {
        static BUSY: AtomicBool = AtomicBool::new(false);
        with_uia(&BUSY, Duration::from_millis(350), move |api, _| unsafe {
            // Never use GUI fallback for a timeout, provider contention or access denial.
            let mut raw = null_mut();
            let hr = (api.table().focused)(api.0, &mut raw);
            if hr as u32 == 0x80040201 || (hr >= 0 && raw.is_null()) { return gui_password(hwnd, pid); }
            if hr < 0 { return None; }
            let el = Com::<Element>(raw, std::marker::PhantomData);
            if el.get(el.table().password)? != 0 { return Some(true); }
            if is_sensitive("", &el.metadata()?.1) { return Some(true); }
            let child = u32::try_from(el.get(el.table().process_id)?).ok()?;
            if child != pid && !trusted_pid(child)? { return None; }
            (GetForegroundWindow() == hwnd).then_some(false)
        })
    }

    fn native_sample(allow_missing_uia: bool) -> Win32ProbeSample {
        let desktop_name = desktop();
        let mut sample = Win32ProbeSample {
            is_secure_desktop: desktop_name.as_deref() != Some("Default"), desktop_name,
            uac_elevated: false, uipi_blocked: false, is_password_field: false,
            foreground_hwnd: None, foreground_pid: None, process_name: String::new(),
            window_title: String::new(), last_input_idle_ms: sample_idle(),
        };
        if sample.is_secure_desktop { return sample; }
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd == 0 { return sample; }
        let Some(WindowInfo { pid, exe: app, title, higher_uipi: higher, .. }) = window_info(hwnd) else {
            sample.uipi_blocked = true;
            sample.uac_elevated = hwnd != 0;
            return sample;
        };
        sample.uac_elevated = higher;
        sample.uipi_blocked = higher;
        if !higher && !is_sensitive(&app, &title) {
            let sensitive = focus(hwnd, pid).or_else(|| {
                if allow_missing_uia { gui_password(hwnd, pid) } else { None }
            });
            match sensitive {
                Some(sensitive) => sample.is_password_field = sensitive,
                None => sample.uipi_blocked = true,
            }
        }
        if unsafe { GetForegroundWindow() } != hwnd || pid_of(hwnd) != Some(pid)
            || desktop().as_deref() != Some("Default") {
            sample.desktop_name = None;
            return sample;
        }
        sample.foreground_hwnd = Some(hwnd as usize as u64);
        sample.foreground_pid = Some(pid);
        sample.process_name = app;
        sample.window_title = title;
        sample.last_input_idle_ms = sample_idle();
        sample
    }

    pub fn probe_native(threshold_ms: u64, allow_missing_uia: bool) -> HostWitnessSnapshot {
        snapshot_from_win32_probe(&native_sample(allow_missing_uia), threshold_ms)
    }

    pub fn elements(hwnd: isize) -> (Vec<Value>, bool) {
        static BUSY: AtomicBool = AtomicBool::new(false);
        with_uia(&BUSY, Duration::from_millis(130), move |api, deadline| unsafe {
            if hwnd == 0 || GetForegroundWindow() != hwnd || desktop().as_deref() != Some("Default") {
                return None;
            }
            let WindowInfo { pid, exe: app, title, higher_uipi: higher, .. } = window_info(hwnd)?;
            if higher || is_sensitive(&app, &title) { return None; }
            let root = Com::<Element>::new(|out| (api.table().from_handle)(api.0, hwnd, out))?;
            let walker = Com::<Walker>::new(|out| (api.table().control_view)(api.0, out))?;
            let mut queue = std::collections::VecDeque::from([root]);
            let mut items = Vec::new();
            let mut seen = 0;
            let end = deadline - Duration::from_millis(5);
            while seen < 80 && Instant::now() < end {
                let Some(el) = queue.pop_front() else { break; };
                seen += 1;
                if el.get(el.table().password) != Some(0) { continue; }
                let Some((role, title)) = el.metadata() else { continue; };
                if is_sensitive("", &title) { continue; }
                if let (Some(b), Some(f)) = (el.get(el.table().bounds), el.get(el.table().has_focus)) {
                    let width = b.right.saturating_sub(b.left);
                    let height = b.bottom.saturating_sub(b.top);
                    if width > 0 && height > 0 {
                        let title = if title.chars().count() <= 120 { &title } else { "" };
                        items.push(json!({"focused": f != 0, "role": role_name(role), "title": title,
                            "x": b.left, "y": b.top, "width": width, "height": height}));
                    }
                }
                let mut child = Com::new(|out| (walker.table().first)(walker.0, el.0, out));
                while let Some(node) = child {
                    if queue.len() + seen >= 81 || Instant::now() >= end { break; }
                    child = Com::new(|out| (walker.table().next)(walker.0, node.0, out));
                    queue.push_back(node);
                }
            }
            if GetForegroundWindow() != hwnd || pid_of(hwnd)? != pid
                || desktop().as_deref() != Some("Default") { return None; }
            Some((items, !queue.is_empty() || Instant::now() >= end))
        }).unwrap_or_else(|| (Vec::new(), true))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use GuardrailBlockReason::*;

    fn desktop() -> Win32ProbeSample {
        Win32ProbeSample {
            desktop_name: Some("Default".into()),
            is_secure_desktop: false,
            uac_elevated: false,
            uipi_blocked: false,
            is_password_field: false,
            foreground_hwnd: Some(100),
            foreground_pid: Some(42),
            process_name: "editor.exe".into(),
            window_title: "readme".into(),
            last_input_idle_ms: Some(501),
        }
    }

    #[test]
    fn default_desktop_maps_foreground_and_idle() {
        let snapshot = snapshot_from_win32_probe(&desktop(), 500);
        assert_eq!(snapshot.platform, "win32");
        assert!(snapshot.supported);
        assert!(snapshot.blocked_reasons.is_empty());
        assert_eq!(snapshot.frontmost_pid, Some(42));
        assert_eq!(snapshot.frontmost_window_id, Some(100));
        assert_eq!(snapshot.frontmost_app, "editor.exe");
        assert_eq!(snapshot.frontmost_title, "readme");
        assert_eq!(snapshot.focus_generation.len(), 64);
        assert_eq!(snapshot.human_idle_ms, Some(501));
    }

    #[test]
    fn absent_non_default_secure_or_elevated_desktop_blocks() {
        for sample in [
            Win32ProbeSample { desktop_name: None, ..desktop() },
            Win32ProbeSample { desktop_name: Some("Winlogon".into()), ..desktop() },
            Win32ProbeSample { is_secure_desktop: true, ..desktop() },
            Win32ProbeSample { uac_elevated: true, ..desktop() },
        ] {
            let snapshot = snapshot_from_win32_probe(&sample, 500);
            assert!(snapshot.locked && snapshot.secure_input && snapshot.sensitive);
            assert!(snapshot.blocked_reasons.contains(&ScreenLocked));
            if sample.desktop_name.is_none() {
                assert!(snapshot.blocked_reasons.contains(&WitnessUnavailable));
            }
        }
    }

    #[test]
    fn uipi_and_password_fields_block_without_leaking_title() {
        for sample in [
            Win32ProbeSample { uipi_blocked: true, ..desktop() },
            Win32ProbeSample { is_password_field: true, ..desktop() },
        ] {
            let snapshot = snapshot_from_win32_probe(&sample, 500);
            assert!(!snapshot.locked);
            assert!(snapshot.secure_input && snapshot.sensitive);
            assert!(snapshot.blocked_reasons.contains(&SecureInput));
            assert!(snapshot.frontmost_title.is_empty());
        }
    }

    #[test]
    fn missing_or_active_input_and_missing_foreground_block() {
        let sample = Win32ProbeSample { last_input_idle_ms: Some(499), ..desktop() };
        assert_eq!(snapshot_from_win32_probe(&sample, 500).blocked_reasons, [HumanTakeover]);
        let sample = Win32ProbeSample { last_input_idle_ms: None, ..desktop() };
        assert!(snapshot_from_win32_probe(&sample, 500).blocked_reasons.contains(&WitnessUnavailable));
        let sample = Win32ProbeSample { foreground_hwnd: None, ..desktop() };
        assert_eq!(snapshot_from_win32_probe(&sample, 500).blocked_reasons, [WitnessUnavailable]);
    }

    #[cfg(windows)]
    #[test]
    fn native_windows_supported_but_headless_fails_closed() {
        let snapshot = crate::host_witness::probe_host_witness(500);
        assert_eq!(snapshot.platform, "win32");
        assert!(snapshot.supported);
        if snapshot.frontmost_window_id.is_none() {
            assert!(snapshot.blocked_reasons.contains(&WitnessUnavailable));
            assert!(snapshot.frontmost_title.is_empty());
        }
    }
}
