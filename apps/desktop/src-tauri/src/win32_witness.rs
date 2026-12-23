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

fn native_sample() -> Option<Win32ProbeSample> {
    // Phase 1 is preview-only: the adapter must report None until every Win32 signal
    // above can be observed. An absent sample must never be replaced with a safe default.
    None
}

pub(crate) fn probe(yield_threshold_ms: u64) -> HostWitnessSnapshot {
    match native_sample() {
        Some(sample) => snapshot_from_win32_probe(&sample, yield_threshold_ms),
        None => HostWitnessSnapshot::fail_closed("windows", false),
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

    #[test]
    fn native_windows_preview_remains_unsupported() {
        #[cfg(target_os = "windows")]
        let snapshot = crate::host_witness::probe_host_witness(500);
        #[cfg(not(target_os = "windows"))]
        let snapshot = probe(500);
        assert_eq!(snapshot.platform, "win32");
        assert!(!snapshot.supported);
        assert!(snapshot.locked && snapshot.secure_input && snapshot.sensitive);
        assert_eq!(snapshot.blocked_reasons, [UnsupportedPlatform]);
    }
}
