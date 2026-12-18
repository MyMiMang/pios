use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MacosPermissions {
    pub supported: bool,
    pub platform: &'static str,
    pub accessibility: bool,
    pub screen_recording: bool,
}

const ACCESSIBILITY_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
const SCREEN_RECORDING_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

pub fn privacy_pane_url(pane: &str) -> Result<&'static str, &'static str> {
    match pane {
        "accessibility" => Ok(ACCESSIBILITY_URL),
        "screen_recording" => Ok(SCREEN_RECORDING_URL),
        _ => Err("bad_request"),
    }
}

#[cfg(target_os = "macos")]
pub fn probe_permissions() -> MacosPermissions {
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> u8;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
    }
    // Read-only system TCC preflight APIs; neither prompts nor modifies system state.
    let (accessibility, screen_recording) =
        unsafe { (AXIsProcessTrusted() != 0, CGPreflightScreenCaptureAccess()) };
    MacosPermissions {
        supported: true,
        platform: std::env::consts::OS,
        accessibility,
        screen_recording,
    }
}

#[cfg(not(target_os = "macos"))]
pub fn probe_permissions() -> MacosPermissions {
    MacosPermissions {
        supported: false,
        platform: std::env::consts::OS,
        accessibility: false,
        screen_recording: false,
    }
}

#[cfg(target_os = "macos")]
pub fn open_privacy_pane(pane: &str) -> Result<(), &'static str> {
    let url = privacy_pane_url(pane)?;
    let status = std::process::Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|_| "unavailable")?;
    if status.success() {
        Ok(())
    } else {
        Err("unavailable")
    }
}

#[cfg(not(target_os = "macos"))]
pub fn open_privacy_pane(pane: &str) -> Result<(), &'static str> {
    let _ = privacy_pane_url(pane)?;
    Err("unsupported_platform")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn privacy_pane_allowlist_is_strict() {
        assert_eq!(privacy_pane_url("accessibility"), Ok(ACCESSIBILITY_URL));
        assert_eq!(privacy_pane_url("screen_recording"), Ok(SCREEN_RECORDING_URL));
        for bad in [
            "",
            "camera",
            "microphone",
            "Accessibility",
            "screen-recording",
            "accessibility;rm -rf /",
            "accessibility&foo=bar",
            "../accessibility",
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        ] {
            assert_eq!(privacy_pane_url(bad), Err("bad_request"), "pane={bad}");
            assert_eq!(open_privacy_pane(bad), Err("bad_request"), "open={bad}");
        }
    }

    #[test]
    fn probe_permissions_serializes_expected_camel_case_shape() {
        let state = probe_permissions();
        assert_eq!(state.supported, cfg!(target_os = "macos"));
        assert_eq!(state.platform, std::env::consts::OS);
        let json = serde_json::to_value(&state).expect("serialize MacosPermissions");
        let map = json.as_object().expect("json object");
        assert_eq!(map.len(), 4);
        assert!(map.get("supported").and_then(serde_json::Value::as_bool).is_some());
        assert!(map.get("platform").and_then(serde_json::Value::as_str).is_some());
        assert!(map.get("accessibility").and_then(serde_json::Value::as_bool).is_some());
        assert!(map.get("screenRecording").and_then(serde_json::Value::as_bool).is_some());
    }
}
