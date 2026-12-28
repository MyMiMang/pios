fn session_locked(on_console: Option<bool>, screen_locked: Result<Option<bool>, ()>) -> bool {
    // Quartz may omit the lock flag while unlocked. A missing console flag or
    // a present lock flag of the wrong type does not establish an unlocked session.
    on_console != Some(true) || !matches!(screen_locked, Ok(None | Some(false)))
}

fn idle_ms(seconds: f64) -> Option<u64> {
    let ms = seconds * 1000.0;
    (ms.is_finite() && ms >= 0.0 && ms < u64::MAX as f64).then_some(ms as u64)
}

fn input_since_sample(start: u64, current: Option<u64>, elapsed: u64, threshold: u64) -> bool {
    // A recent event can occur during a slow AX sample. Compare against the
    // minimum expected idle age with 1 ms margin for integer rounding.
    current.is_none_or(|idle| idle < threshold || idle < start.saturating_add(elapsed.saturating_sub(1)))
}

fn visible_normal_window(layer: i64, alpha: f64) -> Option<bool> {
    (alpha.is_finite() && (0.0..=1.0).contains(&alpha)).then_some(layer == 0 && alpha > 0.0)
}

fn is_secure_ax_role(role: &str, subrole: Option<&str>) -> bool {
    role == "AXSecureTextField" || subrole == Some("AXSecureTextField")
}

#[cfg(target_os = "macos")]
pub(crate) use native::{probe, probe_native, sample_idle};

#[cfg(target_os = "macos")]
mod native {
    use super::{idle_ms, input_since_sample, is_secure_ax_role, session_locked, visible_normal_window};
    use crate::host_witness::{is_sensitive, GuardrailBlockReason, HostWitnessSnapshot};
    use std::{ffi::c_void, marker::PhantomData, ptr, sync::Mutex, time::Instant};

    type CfRef = *const c_void;
    type CfTypeId = usize;
    const UTF8: u32 = 0x0800_0100;
    const ON_SCREEN_EXCLUDING_DESKTOP: u32 = (1 << 0) | (1 << 4);
    const COMBINED_SESSION_STATE: i32 = 0;
    const ANY_INPUT_EVENT: u32 = u32::MAX;
    const AX_NO_VALUE: i32 = -25212;
    const AX_ATTRIBUTE_UNSUPPORTED: i32 = -25205;
    const AX_TIMEOUT_SECONDS: f32 = 0.12;

    extern "C" { fn pios_host_frontmost_pid(windows: CfRef) -> i32; }
    // Serializes only observation. The execution lease belongs to the action adapter.
    static SAMPLING: Mutex<()> = Mutex::new(());

    #[repr(C)]
    struct CfRange {
        location: isize,
        length: isize,
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(value: CfRef);
        fn CFGetTypeID(value: CfRef) -> CfTypeId;
        fn CFEqual(left: CfRef, right: CfRef) -> u8;
        fn CFArrayGetTypeID() -> CfTypeId;
        fn CFArrayGetCount(array: CfRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CfRef, index: isize) -> CfRef;
        fn CFDictionaryGetTypeID() -> CfTypeId;
        fn CFDictionaryGetValue(dict: CfRef, key: CfRef) -> CfRef;
        fn CFBooleanGetTypeID() -> CfTypeId;
        fn CFBooleanGetValue(value: CfRef) -> u8;
        fn CFNumberGetTypeID() -> CfTypeId;
        fn CFNumberGetValue(number: CfRef, kind: isize, value: *mut c_void) -> u8;
        fn CFStringGetTypeID() -> CfTypeId;
        fn CFStringCreateWithBytes(
            allocator: CfRef,
            bytes: *const u8,
            count: isize,
            encoding: u32,
            external: u8,
        ) -> CfRef;
        fn CFStringGetLength(string: CfRef) -> isize;
        fn CFStringGetBytes(
            string: CfRef,
            range: CfRange,
            encoding: u32,
            loss_byte: u8,
            external: u8,
            buffer: *mut u8,
            capacity: isize,
            used: *mut isize,
        ) -> isize;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGSessionCopyCurrentDictionary() -> CfRef;
        fn CGWindowListCopyWindowInfo(options: u32, relative_to_window: u32) -> CfRef;
        fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
        static kCGWindowLayer: CfRef;
        static kCGWindowAlpha: CfRef;
        static kCGWindowOwnerPID: CfRef;
        static kCGWindowNumber: CfRef;
        static kCGWindowOwnerName: CfRef;
        static kCGWindowName: CfRef;
    }

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn IsSecureEventInputEnabled() -> u8;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXUIElementGetTypeID() -> CfTypeId;
        fn AXUIElementCreateApplication(pid: i32) -> CfRef;
        fn AXUIElementGetPid(element: CfRef, pid: *mut i32) -> i32;
        fn AXUIElementSetMessagingTimeout(element: CfRef, timeout: f32) -> i32;
        fn AXUIElementCopyAttributeValue(element: CfRef, attribute: CfRef, out: *mut CfRef) -> i32;
    }

    // CF Create/Copy results carry one retain. Get results borrow their container.
    // Type IDs are checked before calling APIs that expect a particular CF object.
    struct OwnedCf(CfRef);

    #[derive(Clone, Copy)]
    struct BorrowedCf<'a>(CfRef, PhantomData<&'a OwnedCf>);

    impl OwnedCf {
        /// Safety: `ptr` must be null or a valid CF pointer with a retain to transfer.
        unsafe fn from_owned(ptr: CfRef) -> Option<Self> {
            if ptr.is_null() {
                None
            } else {
                Some(Self(ptr))
            }
        }

        fn borrow(&self) -> BorrowedCf<'_> {
            BorrowedCf(self.0, PhantomData)
        }
    }

    impl Drop for OwnedCf {
        fn drop(&mut self) {
            // SAFETY: from_owned takes exactly one retain; borrowed children never release it.
            unsafe { CFRelease(self.0) }
        }
    }

    impl BorrowedCf<'_> {
        fn is_type(self, type_id: CfTypeId) -> bool {
            // SAFETY: self is a live, non-null object owned by the retained parent.
            unsafe { CFGetTypeID(self.0) == type_id }
        }

        /// Safety: `self` must be a CFArray and `index` in range.
        unsafe fn at(self, index: isize) -> Option<Self> {
            let value = unsafe { CFArrayGetValueAtIndex(self.0, index) };
            (!value.is_null()).then_some(Self(value, PhantomData))
        }

        /// Safety: `self` must be a CFDictionary and `key` live and non-null.
        unsafe fn value(self, key: CfRef) -> Option<Self> {
            let value = unsafe { CFDictionaryGetValue(self.0, key) };
            (!value.is_null()).then_some(Self(value, PhantomData))
        }

        fn bool(self) -> Option<bool> {
            unsafe { self.is_type(CFBooleanGetTypeID()).then(|| CFBooleanGetValue(self.0) != 0) }
        }

        fn integer(self) -> Option<i64> {
            let mut value = 0i64;
            unsafe {
                // kCFNumberSInt64Type. CFNumberGetValue can report loss of precision.
                (self.is_type(CFNumberGetTypeID())
                    && CFNumberGetValue(self.0, 4, ptr::from_mut(&mut value).cast()) != 0)
                    .then_some(value)
            }
        }

        fn double(self) -> Option<f64> {
            let mut value = 0f64;
            unsafe {
                // kCFNumberDoubleType.
                (self.is_type(CFNumberGetTypeID())
                    && CFNumberGetValue(self.0, 13, ptr::from_mut(&mut value).cast()) != 0)
                    .then_some(value)
            }
        }

        fn string(self) -> Option<String> {
            // Bounded and lossless, including any embedded NUL. Don't truncate a title
            // before sensitivity checks: incomplete metadata must not appear innocuous.
            let mut bytes = vec![0u8; 8192];
            let mut used = 0;
            unsafe {
                if !self.is_type(CFStringGetTypeID()) {
                    return None;
                }
                let length = CFStringGetLength(self.0);
                if length < 0 {
                    return None;
                }
                let range = CfRange { location: 0, length };
                let converted = CFStringGetBytes(
                    self.0, range, UTF8, 0, 0, bytes.as_mut_ptr(), bytes.len() as isize, &mut used,
                );
                if converted != length || !(0..=bytes.len() as isize).contains(&used) {
                    return None;
                }
            }
            bytes.truncate(used as usize);
            String::from_utf8(bytes).ok()
        }
    }

    fn cf_string(value: &str) -> Option<OwnedCf> {
        // SAFETY: value supplies its exact, valid UTF-8 byte length; default allocator.
        unsafe {
            OwnedCf::from_owned(CFStringCreateWithBytes(
                ptr::null(), value.as_ptr(), value.len().try_into().ok()?, UTF8, 0,
            ))
        }
    }

    fn sample_lock() -> Option<bool> {
        // SAFETY: CG returns an owned dictionary or null; keys remain retained through Get.
        unsafe {
            let session = OwnedCf::from_owned(CGSessionCopyCurrentDictionary())?;
            let session = session.borrow();
            if !session.is_type(CFDictionaryGetTypeID()) {
                return None;
            }
            let console = cf_string("kCGSSessionOnConsoleKey")?;
            let lock = cf_string("CGSSessionScreenIsLocked")?;
            let on_console = session.value(console.0).and_then(BorrowedCf::bool);
            let lock = session.value(lock.0).map(|flag| flag.bool().ok_or(()));
            Some(session_locked(on_console, lock.transpose()))
        }
    }

    #[derive(PartialEq, Eq)]
    struct Foreground {
        pid: u32,
        window: u64,
        app: String,
        title: String,
    }

    fn first_frontmost(windows: impl Iterator<Item = Result<Option<Foreground>, ()>>, expected_pid: u32) -> Option<Foreground> {
        // A menu bar is never a target. Never skip a normal window whose metadata
        // is missing or belongs to another process (e.g. when Finder has no window).
        for window in windows {
            if let Some(window) = window.ok()? {
                return (window.pid == expected_pid).then_some(window);
            }
        }
        None
    }

    fn sample_foreground() -> Result<Foreground, GuardrailBlockReason> {
        use GuardrailBlockReason::{SensitiveWindow, SystemDialogActive, WitnessUnavailable};
        // Check blockers and parse the normal window from one Quartz observation.
        // SAFETY: the owned CFArray stays live across the native call and parsing.
        let list = unsafe { OwnedCf::from_owned(CGWindowListCopyWindowInfo(ON_SCREEN_EXCLUDING_DESKTOP, 0)) };
        let list = list.as_ref().map(OwnedCf::borrow).filter(|list| list.is_type(unsafe { CFArrayGetTypeID() }));
        let pid = match unsafe { pios_host_frontmost_pid(list.map_or(ptr::null(), |list| list.0)) } {
            -2 => return Err(SystemDialogActive),
            -1 => return Err(SensitiveWindow),
            pid if pid > 0 => pid as u32,
            _ => return Err(WitnessUnavailable),
        };
        list.and_then(|list| foreground_window(list, pid)).ok_or(WitnessUnavailable)
    }

    fn foreground_window(list: BorrowedCf<'_>, expected_pid: u32) -> Option<Foreground> {
        // SAFETY: caller has checked the array's type; entries borrow that array,
        // static CG keys have process lifetime, returned strings are owned Rust copies.
        unsafe {
            let windows = (0..CFArrayGetCount(list.0)).map(|i| {
                let window = list.at(i).ok_or(())?;
                if !window.is_type(CFDictionaryGetTypeID()) { return Err(()); }
                if window.value(kCGWindowLayer).and_then(BorrowedCf::integer).ok_or(())? != 0 { return Ok(None); }
                let alpha = window.value(kCGWindowAlpha).and_then(BorrowedCf::double).ok_or(())?;
                if !visible_normal_window(0, alpha).ok_or(())? { return Ok(None); }
                let read = || {
                    let pid = window.value(kCGWindowOwnerPID)?.integer()?.try_into().ok()?;
                    let id = window.value(kCGWindowNumber)?.integer()?.try_into().ok()?;
                    let app = window.value(kCGWindowOwnerName)?.string()?;
                    let title = window.value(kCGWindowName).map(BorrowedCf::string).unwrap_or_else(|| Some(String::new()))?;
                    (id != 0 && !app.trim().is_empty()).then_some(Foreground { pid, window: id, app, title })
                };
                read().map(Some).ok_or(())
            });
            first_frontmost(windows, expected_pid)
        }
    }

    fn ax_attribute(element: &OwnedCf, name: &str) -> Result<Option<OwnedCf>, ()> {
        let name = cf_string(name).ok_or(())?;
        let mut result = ptr::null();
        // SAFETY: element is retained, checked below and the out pointer is valid;
        // a non-null Copy result carries a retain and is dropped even on error.
        unsafe {
            if !element.borrow().is_type(AXUIElementGetTypeID()) {
                return Err(());
            }
            let status = AXUIElementCopyAttributeValue(element.0, name.0, &mut result);
            let result = OwnedCf::from_owned(result);
            match status {
                0 => result.ok_or(()).map(Some),
                AX_NO_VALUE | AX_ATTRIBUTE_UNSUPPORTED if result.is_none() => Ok(None),
                _ => Err(()),
            }
        }
    }

    fn bound_ax_element(element: &OwnedCf, expected_pid: u32) -> Option<()> {
        let mut pid = 0;
        // SAFETY: the retained element is type-checked, and pid is a writable pid_t.
        unsafe {
            (element.borrow().is_type(AXUIElementGetTypeID())
                && AXUIElementGetPid(element.0, &mut pid) == 0
                && u32::try_from(pid).ok() == Some(expected_pid)
                && AXUIElementSetMessagingTimeout(element.0, AX_TIMEOUT_SECONDS) == 0)
                .then_some(())
        }
    }

    fn focused_secure_field(window: &Foreground, allow_missing_ax: bool) -> Option<bool> {
        // Quartz z-order alone does not establish keyboard focus. Bind the AX
        // foreground app/window to the Quartz candidate, then read role metadata only.
        // Never query AXValue, text contents, selection, or clipboard.
        // SAFETY: the checked value fits pid_t, and AX creates a retained application proxy.
        let pid = i32::try_from(window.pid).ok()?;
        let app = unsafe { OwnedCf::from_owned(AXUIElementCreateApplication(pid)) }?;
        bound_ax_element(&app, window.pid)?;
        if allow_missing_ax {
            let bound = |name| ax_attribute(&app, name).ok().flatten()
                .filter(|element| bound_ax_element(element, window.pid).is_some());
            fn ax_text(element: &OwnedCf, name: &str) -> Option<String> {
                ax_attribute(element, name).ok().flatten().and_then(|value| value.borrow().string())
            }
            if let Some(element) = bound("AXFocusedUIElement") {
                let role = ax_text(&element, "AXRole").unwrap_or_default();
                if is_secure_ax_role(&role, None) || ["AXSubrole", "AXTitle", "AXIdentifier"].into_iter().any(|name| {
                    ax_text(&element, name).is_some_and(|value| is_secure_ax_role(&value, None) || is_sensitive("", &value))
                }) { return Some(true); }
            }
            return bound("AXFocusedWindow").and_then(|element| ax_text(&element, "AXTitle"))
                .filter(|title| is_sensitive("", title)).map(|_| true);
        }
        if !ax_attribute(&app, "AXFrontmost").ok()??.borrow().bool()? {
            return None;
        }
        let focused = ax_attribute(&app, "AXFocusedUIElement").ok()??;
        bound_ax_element(&focused, window.pid)?;
        let role = ax_attribute(&focused, "AXRole").ok()??.borrow().string()?;
        if is_secure_ax_role(&role, None) {
            return Some(true);
        }
        let subrole = match ax_attribute(&focused, "AXSubrole").ok()? {
            Some(value) => Some(value.borrow().string()?),
            None => None, // Optional for controls that don't expose a subrole.
        };
        if is_secure_ax_role(&role, subrole.as_deref()) {
            return Some(true);
        }
        for name in ["AXTitle", "AXIdentifier"] {
            if ax_attribute(&focused, name).ok().flatten().and_then(|value| value.borrow().string())
                .is_some_and(|value| is_sensitive("", &value)) { return Some(true); }
        }
        if role.is_empty() {
            return None;
        }
        let focused_window = ax_attribute(&app, "AXFocusedWindow").ok()??;
        bound_ax_element(&focused_window, window.pid)?;
        let title = ax_attribute(&focused_window, "AXTitle").ok()?.and_then(|v| v.borrow().string()).unwrap_or_default();
        if is_sensitive("", &title) { return Some(true); }
        if !window.title.is_empty() && title != window.title {
            return None;
        }
        let confirmed_focus = ax_attribute(&app, "AXFocusedUIElement").ok()??;
        bound_ax_element(&confirmed_focus, window.pid)?;
        if !ax_attribute(&app, "AXFrontmost").ok()??.borrow().bool()? {
            return None;
        }
        // SAFETY: both AX references are retained and type-checked. Check element
        // identity, not pointer identity, since AX may create another proxy for it.
        (unsafe { CFEqual(focused.0, confirmed_focus.0) } != 0).then_some(false)
    }

    fn mark_unavailable(snapshot: &mut HostWitnessSnapshot) {
        snapshot.blocked_reasons.push(GuardrailBlockReason::WitnessUnavailable);
    }

    pub(crate) fn sample_idle() -> Option<u64> {
        crate::host_native::idle().or_else(|| {
            // SAFETY: these are the SDK constants for the combined session and any event.
            idle_ms(unsafe { CGEventSourceSecondsSinceLastEventType(COMBINED_SESSION_STATE, ANY_INPUT_EVENT) })
        })
    }

    pub(crate) fn probe(yield_threshold_ms: u64) -> HostWitnessSnapshot {
        probe_native(yield_threshold_ms, false)
    }

    pub(crate) fn probe_native(yield_threshold_ms: u64, allow_missing_ax: bool) -> HostWitnessSnapshot {
        let mut snapshot = HostWitnessSnapshot::fail_closed("macos", true);
        let Ok(_sampling) = SAMPLING.try_lock() else {
            mark_unavailable(&mut snapshot);
            return snapshot;
        };
        match sample_lock() {
            Some(false) => snapshot.locked = false,
            Some(true) => {
                snapshot.blocked_reasons.push(GuardrailBlockReason::ScreenLocked);
                return snapshot;
            }
            None => {
                mark_unavailable(&mut snapshot);
                return snapshot;
            }
        }
        let initial_idle = sample_idle();
        let idle_sample_at = Instant::now();
        snapshot.human_idle_ms = initial_idle;
        let initial_idle = match initial_idle {
            None => {
                mark_unavailable(&mut snapshot);
                return snapshot;
            }
            Some(idle) if idle < yield_threshold_ms => {
                snapshot.blocked_reasons.push(GuardrailBlockReason::HumanTakeover);
                return snapshot;
            }
            Some(idle) => idle,
        };
        snapshot.human_input_active = false;
        // SAFETY: read-only Carbon query; false does not exclude an AX secure field.
        if unsafe { IsSecureEventInputEnabled() } != 0 {
            snapshot.blocked_reasons.push(GuardrailBlockReason::SecureInput);
            return snapshot;
        }
        let foreground = match sample_foreground() {
            Ok(window) => window,
            Err(reason) => {
                snapshot.blocked_reasons.push(reason);
                return snapshot;
            }
        };
        let permissions = crate::macos_perms::probe_permissions();
        if !permissions.screen_recording || (!allow_missing_ax && !permissions.accessibility) {
            mark_unavailable(&mut snapshot);
            return snapshot;
        }
        if is_sensitive(&foreground.app, &foreground.title) {
            snapshot.blocked_reasons.push(GuardrailBlockReason::SensitiveWindow);
            return snapshot;
        }
        let secure_field = focused_secure_field(&foreground, allow_missing_ax);
        if secure_field == Some(true) {
            snapshot.blocked_reasons.push(GuardrailBlockReason::SecureInput);
            return snapshot;
        }
        match sample_foreground() {
            Ok(confirmed) if confirmed == foreground => (),
            result => {
                use GuardrailBlockReason::{FocusChanged, SensitiveWindow, SystemDialogActive};
                let reason = match result {
                    Err(reason @ (SystemDialogActive | SensitiveWindow)) => reason,
                    _ => FocusChanged,
                };
                snapshot.blocked_reasons.push(reason);
                return snapshot;
            }
        }
        if secure_field.is_none() && !allow_missing_ax {
            mark_unavailable(&mut snapshot);
            return snapshot;
        }
        match sample_lock() {
            Some(locked) => snapshot.locked = locked,
            None => {
                snapshot.locked = true;
                mark_unavailable(&mut snapshot);
            }
        }
        // SAFETY: repeat the read-only Carbon check after sampling the foreground.
        snapshot.secure_input = unsafe { IsSecureEventInputEnabled() } != 0;
        let elapsed = u64::try_from(idle_sample_at.elapsed().as_millis()).unwrap_or(u64::MAX);
        snapshot.human_idle_ms = sample_idle();
        snapshot.human_input_active = input_since_sample(
            initial_idle, snapshot.human_idle_ms, elapsed, yield_threshold_ms,
        );
        if !snapshot.locked && !snapshot.secure_input {
            snapshot.sensitive = false; // Both Quartz observations match the checked metadata.
            snapshot.set_foreground(
                foreground.pid,
                foreground.window,
                foreground.app,
                foreground.title,
            );
        }
        snapshot
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn cf_string_copy_is_lossless_and_type_checked() {
            let text = "普通🔒\0密码";
            let value = cf_string(text).unwrap();
            assert_eq!(value.borrow().string().as_deref(), Some(text));
            assert_eq!(value.borrow().bool(), None);
            assert_eq!(value.borrow().integer(), None);
            let oversized = cf_string(&"a".repeat(8193)).unwrap();
            assert_eq!(oversized.borrow().string(), None);
        }

        #[test]
        fn windowless_finder_never_uses_menu_bar_or_background_window() {
            let window = |pid| Ok(Some(Foreground { pid, window: 77, app: "Example".into(), title: String::new() }));
            assert!(first_frontmost([Ok(None), window(99)].into_iter(), 42).is_none());
            assert!(first_frontmost([Ok(None)].into_iter(), 42).is_none());
            assert!(first_frontmost([Err(()), window(42)].into_iter(), 42).is_none());
            assert_eq!(first_frontmost([Ok(None), window(42), window(99)].into_iter(), 42).unwrap().window, 77);
        }

        #[test]
        fn overlapping_probe_denies_without_reading_os_state() {
            let _sampling = SAMPLING.lock().unwrap();
            let snapshot = crate::host_witness::probe_host_witness(500);
            assert_eq!(snapshot.platform, "darwin");
            assert!(snapshot.locked && snapshot.secure_input && snapshot.sensitive);
            assert!(snapshot.blocked_reasons.contains(&GuardrailBlockReason::WitnessUnavailable));
            assert!(snapshot.frontmost_title.is_empty());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lock_parser_denies_off_console_unknown_or_malformed_state() {
        assert!(session_locked(None, Ok(None)));
        assert!(session_locked(Some(false), Ok(Some(false))));
        assert!(session_locked(Some(true), Ok(Some(true))));
        assert!(session_locked(Some(true), Err(())));
        assert!(!session_locked(Some(true), Ok(None)));
        assert!(!session_locked(Some(true), Ok(Some(false))));
    }

    #[test]
    fn idle_parser_floors_milliseconds_and_rejects_invalid_values() {
        assert_eq!(idle_ms(0.2995), Some(299));
        assert_eq!(idle_ms(0.5), Some(500));
        for invalid in [-0.001, f64::NAN, f64::INFINITY, f64::MAX] {
            assert_eq!(idle_ms(invalid), None);
        }
    }

    #[test]
    fn idle_recheck_detects_input_even_after_threshold_has_elapsed() {
        assert!(input_since_sample(500, Some(499), 1, 500));
        assert!(input_since_sample(500, Some(700), 400, 500));
        assert!(input_since_sample(500, None, 400, 500));
        assert!(!input_since_sample(500, Some(899), 400, 500));
        assert!(!input_since_sample(500, Some(900), 400, 500));
    }

    #[test]
    fn window_filter_requires_normal_layer_and_positive_finite_opacity() {
        assert_eq!(visible_normal_window(0, 0.1), Some(true));
        assert_eq!(visible_normal_window(1, 1.0), Some(false));
        assert_eq!(visible_normal_window(0, 0.0), Some(false));
        assert_eq!(visible_normal_window(0, f64::NAN), None);
        assert_eq!(visible_normal_window(0, -0.1), None);
    }

    #[test]
    fn secure_field_detects_both_ax_role_and_subrole_without_reading_values() {
        assert!(is_secure_ax_role("AXSecureTextField", None));
        assert!(is_secure_ax_role("AXTextField", Some("AXSecureTextField")));
        assert!(!is_secure_ax_role("AXButton", None));
    }
}
