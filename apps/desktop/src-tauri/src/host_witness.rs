#[cfg(any(target_os = "macos", target_os = "windows", test))]
use ring::digest::{Context, SHA256};
use serde::Serialize;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GuardrailBlockReason {
    ScreenLocked,
    SecureInput,
    SystemDialogActive,
    SensitiveWindow,
    FocusChanged,
    HumanTakeover,
    UnsupportedPlatform,
    WitnessUnavailable,
}

// Point-in-time evidence, not an execution capability. The action adapter must
// recheck under its lease at dispatch; a past snapshot can't rule out intervening input.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostWitnessSnapshot {
    pub platform: String,
    pub supported: bool,
    pub locked: bool,
    pub secure_input: bool,
    pub sensitive: bool,
    pub frontmost_pid: Option<u32>,
    pub frontmost_window_id: Option<u64>,
    pub frontmost_app: String,
    pub frontmost_title: String,
    pub focus_generation: String,
    pub human_input_active: bool,
    pub human_idle_ms: Option<u64>,
    pub blocked_reasons: Vec<GuardrailBlockReason>,
    pub sampled_at_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardrailEvaluation {
    pub allowed: bool,
    pub blocked_reasons: Vec<GuardrailBlockReason>,
    pub snapshot: HostWitnessSnapshot,
}

fn platform_name(os: &str) -> &str {
    match os {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

impl HostWitnessSnapshot {
    // No positive assumption about even a single signal until it has been read.
    pub(crate) fn fail_closed(os: &str, supported: bool) -> Self {
        Self {
            platform: platform_name(os).into(),
            supported,
            locked: true,
            secure_input: true,
            sensitive: true,
            frontmost_pid: None,
            frontmost_window_id: None,
            frontmost_app: String::new(),
            frontmost_title: String::new(),
            focus_generation: String::new(),
            human_input_active: true,
            human_idle_ms: None,
            blocked_reasons: if supported {
                Vec::new()
            } else {
                vec![GuardrailBlockReason::UnsupportedPlatform]
            },
            sampled_at_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .ok()
                .and_then(|duration| duration.as_millis().try_into().ok())
                .unwrap_or_default(),
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows", test))]
    pub(crate) fn set_foreground(&mut self, pid: u32, window: u64, app: String, title: String) {
        self.frontmost_pid = Some(pid);
        self.frontmost_window_id = Some(window);
        self.focus_generation = focus_generation(pid, window, &app, &title);
        self.frontmost_app = app;
        self.frontmost_title = title;
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn focus_generation(pid: u32, window: u64, app: &str, title: &str) -> String {
    let mut hash = Context::new(&SHA256);
    hash.update(b"pios-host-focus-v1\0");
    hash.update(&pid.to_be_bytes());
    hash.update(&window.to_be_bytes());
    for value in [app, title] {
        hash.update(&(value.len() as u64).to_be_bytes());
        hash.update(value.as_bytes());
    }
    hex::encode(hash.finish().as_ref())
}

pub(crate) fn is_sensitive(app: &str, title: &str) -> bool {
    const TERMS: &[&str] = &[
        "keychain", "keyring", "1password", "lastpass", "bitwarden", "keepass", "password",
        "passcode", "passkey", "credential", "securityagent", "authorizationhost", "loginwindow",
        "screensaver", "screen saver", "lock screen", "system settings", "system preferences",
        "com.apple.systempreferences", "com.apple.systemsettings", "com.apple.security.",
        "user account control", "consent.exe", "锁屏", "鑰匙圈", "钥匙串", "密码", "密碼", "凭据",
        "憑證", "验证码", "驗證碼", "系统授权", "系統授權", "系统设置", "系統設定", "用户账户控制",
        "使用者帳戶控制", "隐私与安全", "隱私與安全性", "taskmgr.exe", "regedit.exe", "systemsettings.exe",
        "control.exe", "mmc.exe", "secpol.msc", "gpedit.msc", "windows security", "credential manager",
        "windows defender", "凭据管理器", "注册表编辑器", "任务管理器", "安全中心", "windows 设置", "控制面板",
    ];
    [app, title]
        .iter()
        .any(|value| {
            let lower = value.to_lowercase();
            lower.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').any(|word| word == "uac") ||
            TERMS.iter().any(|term| lower.contains(term))
        })
}

pub fn evaluate_guardrails(
    mut snapshot: HostWitnessSnapshot,
    expected_focus_generation: Option<&str>,
    human_yield_threshold_ms: u64,
) -> GuardrailEvaluation {
    use GuardrailBlockReason::*;
    let mut reasons = std::mem::take(&mut snapshot.blocked_reasons);
    let system_dialog = reasons.contains(&SystemDialogActive);
    let mut add = |reason| {
        if !reasons.contains(&reason) {
            reasons.push(reason);
        }
    };
    if !snapshot.supported {
        add(UnsupportedPlatform);
    } else if !system_dialog {
        // A detected dialog already denies the sample. Its missing focus and
        // conservative defaults are not additional observed block reasons.
        if snapshot.locked {
            add(ScreenLocked);
        }
        if snapshot.secure_input {
            add(SecureInput);
        }
        snapshot.sensitive |= is_sensitive(&snapshot.frontmost_app, &snapshot.frontmost_title);
        if snapshot.sensitive {
            add(SensitiveWindow);
        }
        if expected_focus_generation.is_some_and(|expected| expected != snapshot.focus_generation) {
            add(FocusChanged);
        }
        if snapshot.frontmost_pid.unwrap_or_default() == 0
            || snapshot.frontmost_window_id.unwrap_or_default() == 0
            || snapshot.focus_generation.is_empty()
            || snapshot.sampled_at_ms == 0
            || snapshot.human_idle_ms.is_none()
        {
            add(WitnessUnavailable);
        }
        snapshot.human_input_active |= snapshot
            .human_idle_ms
            .is_some_and(|idle| idle < human_yield_threshold_ms);
        if snapshot.human_input_active {
            add(HumanTakeover);
        }
    }
    // Keep the wire shape, but never release the sampled title/app for a denied observation.
    // Even allowed snapshots contain local metadata: never persist them directly to audit logs.
    if !reasons.is_empty() {
        snapshot.frontmost_app.clear();
        snapshot.frontmost_title.clear();
        snapshot.focus_generation.clear();
    }
    snapshot.blocked_reasons.clone_from(&reasons);
    GuardrailEvaluation {
        allowed: reasons.is_empty(),
        blocked_reasons: reasons,
        snapshot,
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn probe_host_witness(human_yield_threshold_ms: u64) -> HostWitnessSnapshot {
    #[cfg(target_os = "macos")]
    let snapshot = crate::macos_witness::probe(human_yield_threshold_ms);
    #[cfg(target_os = "windows")]
    let snapshot = crate::win32_witness::probe(human_yield_threshold_ms);
    evaluate_guardrails(snapshot, None, human_yield_threshold_ms).snapshot
}

#[cfg(any(not(any(target_os = "macos", target_os = "windows")), test))]
fn probe_unsupported(os: &str, threshold_ms: u64) -> HostWitnessSnapshot {
    evaluate_guardrails(HostWitnessSnapshot::fail_closed(os, false), None, threshold_ms).snapshot
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn probe_host_witness(human_yield_threshold_ms: u64) -> HostWitnessSnapshot {
    probe_unsupported(std::env::consts::OS, human_yield_threshold_ms)
}

#[cfg(all(test, target_os = "macos"))]
mod real_machine_diagnostics {
    use super::*;
    use serde_json::json;
    use std::{thread, time::Duration};

    const YIELD_MS: u64 = 350;

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn EnableSecureEventInput() -> i32;
        fn DisableSecureEventInput() -> i32;
        fn IsSecureEventInputEnabled() -> u8;
    }

    // Created only after a successful enable by this process. Carbon maintains
    // a per-process count; never balance an enable we didn't perform.
    struct SecureInputGuard<'a>(&'a mut Option<i32>);

    impl Drop for SecureInputGuard<'_> {
        fn drop(&mut self) {
            // SAFETY: balances the one successful, synchronous Carbon enable on this thread.
            *self.0 = Some(unsafe { DisableSecureEventInput() });
        }
    }

    fn carbon_enabled() -> bool {
        // SAFETY: read-only Carbon query without arguments.
        unsafe { IsSecureEventInputEnabled() != 0 }
    }

    fn print_evidence(phase: &str, payload: serde_json::Value) {
        let sampled_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis();
        println!(
            "{}",
            json!({ "phase": phase, "evidenceAtMs": sampled_at_ms, "payload": payload })
        );
    }

    fn evidence_snapshot(snapshot: &HostWitnessSnapshot) -> serde_json::Value {
        let mut payload = serde_json::to_value(snapshot).unwrap();
        // Redact private foreground metadata before it reaches stdout, even
        // for an allowed observation. Preserve empty fields as sampled.
        for (key, value) in [
            ("frontmostApp", &snapshot.frontmost_app),
            ("frontmostTitle", &snapshot.frontmost_title),
            ("focusGeneration", &snapshot.focus_generation),
        ] {
            if !value.is_empty() {
                payload[key] = json!("[redacted]");
            }
        }
        payload
    }

    fn capture(snapshot: HostWitnessSnapshot, phase: &str, threshold_ms: u64) -> GuardrailEvaluation {
        let evidence = evidence_snapshot(&snapshot);
        let evaluation = evaluate_guardrails(snapshot, None, threshold_ms);
        print_evidence(
            phase,
            json!({
                "thresholdMs": threshold_ms,
                "probe": evidence,
                "evaluation": {
                    "allowed": evaluation.allowed,
                    "blockedReasons": evaluation.blocked_reasons,
                    "snapshot": evidence_snapshot(&evaluation.snapshot),
                },
            }),
        );
        evaluation
    }

    #[test]
    #[ignore = "manual macOS diagnostic; briefly enables Secure Event Input if initially off"]
    fn real_machine_guardrail_probe_evidence() {
        print_evidence("tcc", json!(crate::macos_perms::probe_permissions()));
        capture(probe_host_witness(YIELD_MS), "baseline", YIELD_MS);
        thread::sleep(Duration::from_millis(450));
        let second = capture(probe_host_witness(YIELD_MS), "idle_second", YIELD_MS);
        if let Some(threshold) = second.snapshot.human_idle_ms.and_then(|idle| idle.checked_add(1)) {
            // Retest the same reading, not a later native sample.
            let higher = capture(second.snapshot, "idle_second_higher_threshold", threshold);
            assert!(higher.snapshot.human_input_active && !higher.allowed);
            assert!(higher.blocked_reasons.contains(&GuardrailBlockReason::HumanTakeover));
        } else {
            print_evidence("idle_threshold_skipped", json!({ "reason": "idle_unavailable_or_overflow" }));
        }

        // The wrapper can deny on conservative defaults. The native reason
        // is needed to distinguish a direct Carbon detection.
        let native_before = crate::macos_witness::probe(YIELD_MS);
        print_evidence("carbon_native_before", evidence_snapshot(&native_before));
        capture(probe_host_witness(YIELD_MS), "carbon_public_before", YIELD_MS);
        let initially_enabled = carbon_enabled();
        print_evidence("carbon_before", json!({ "enabled": initially_enabled }));
        if initially_enabled || native_before.locked {
            print_evidence("carbon_skipped", json!({ "lastProbeLocked": native_before.locked }));
            return;
        }
        let mut disable_status = None;
        // SAFETY: explicit ignored test, single thread; no event posting or GUI action.
        let enable_status = unsafe { EnableSecureEventInput() };
        if enable_status != 0 {
            print_evidence("carbon_enable_error", json!({ "enableStatus": enable_status }));
            panic!("Carbon enable did not succeed");
        }
        let guard = SecureInputGuard(&mut disable_status);
        let enabled_during = carbon_enabled();
        let native_during = crate::macos_witness::probe(YIELD_MS);
        let public_during = probe_host_witness(YIELD_MS);
        drop(guard);
        let enabled_after = carbon_enabled();
        print_evidence(
            "carbon_transition",
            json!({
                "enableStatus": enable_status, "enabledDuring": enabled_during,
                "disableStatus": disable_status, "enabledAfter": enabled_after,
            }),
        );
        print_evidence("carbon_native_during", evidence_snapshot(&native_during));
        let during = capture(public_during, "carbon_public_during", YIELD_MS);
        let native_after = crate::macos_witness::probe(YIELD_MS);
        print_evidence("carbon_native_after", evidence_snapshot(&native_after));
        capture(probe_host_witness(YIELD_MS), "carbon_public_after", YIELD_MS);

        let secure = GuardrailBlockReason::SecureInput;
        assert_eq!(disable_status, Some(0), "failed to balance this test's Carbon enable");
        assert!(enabled_during && !enabled_after, "Carbon state did not flip and restore");
        assert!(!native_before.blocked_reasons.contains(&secure));
        assert!(native_during.secure_input && native_during.blocked_reasons.contains(&secure));
        assert!(!native_after.blocked_reasons.contains(&secure));
        assert!(during.snapshot.secure_input && !during.allowed && during.blocked_reasons.contains(&secure));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use GuardrailBlockReason::*;

    fn normal() -> HostWitnessSnapshot {
        let mut snapshot = HostWitnessSnapshot::fail_closed(std::env::consts::OS, true);
        snapshot.sampled_at_ms = 1;
        snapshot.locked = false;
        snapshot.secure_input = false;
        snapshot.sensitive = false;
        snapshot.human_input_active = false;
        snapshot.human_idle_ms = Some(500);
        snapshot.set_foreground(123, 456, "TextEdit".into(), "readme".into());
        snapshot
    }

    fn assert_blocked(snapshot: HostWitnessSnapshot, expected: Option<&str>, reason: GuardrailBlockReason) {
        let result = evaluate_guardrails(snapshot, expected, 500);
        assert!(!result.allowed);
        assert_eq!(result.blocked_reasons, [reason]);
        assert_eq!(result.snapshot.blocked_reasons, [reason]);
        assert!(result.snapshot.frontmost_app.is_empty());
        assert!(result.snapshot.frontmost_title.is_empty());
        assert!(result.snapshot.focus_generation.is_empty());
    }

    #[test]
    fn allows_complete_safe_evidence_at_inclusive_idle_boundary() {
        let snapshot = normal();
        let expected = snapshot.focus_generation.clone();
        let result = evaluate_guardrails(snapshot, Some(&expected), 500);
        assert!(result.allowed);
        assert_eq!(result.snapshot.frontmost_title, "readme");
    }

    #[test]
    fn blocks_locked_screen() {
        let mut snapshot = normal();
        snapshot.locked = true;
        assert_blocked(snapshot, None, ScreenLocked);
    }

    #[test]
    fn blocks_secure_input() {
        let mut snapshot = normal();
        snapshot.secure_input = true;
        assert_blocked(snapshot, None, SecureInput);
    }

    #[test]
    fn blocks_case_insensitive_and_localized_sensitive_metadata_in_either_field() {
        for label in ["KEYCHAIN Access", "BitWaRdEn", "ENTER PASSKEY", "验证码", "系統設定", "Consent.EXE"] {
            let mut snapshot = normal();
            snapshot.frontmost_app = label.into();
            assert_blocked(snapshot, None, SensitiveWindow);
            let mut snapshot = normal();
            snapshot.frontmost_title = label.into();
            assert_blocked(snapshot, None, SensitiveWindow);
        }
        let mut snapshot = normal();
        snapshot.sensitive = true;
        assert_blocked(snapshot, None, SensitiveWindow);
    }

    #[test]
    fn blocks_system_dialog_without_converting_it_to_missing_focus() {
        let mut snapshot = HostWitnessSnapshot::fail_closed("macos", true);
        snapshot.locked = false;
        snapshot.blocked_reasons.push(SystemDialogActive);
        assert_blocked(snapshot, Some("stale"), SystemDialogActive);
    }

    #[test]
    fn blocks_focus_mismatch_and_missing_identity() {
        assert_blocked(normal(), Some("stale"), FocusChanged);
        let mut missing_pid = normal();
        missing_pid.frontmost_pid = None;
        assert_blocked(missing_pid, None, WitnessUnavailable);
        let mut missing_window = normal();
        missing_window.frontmost_window_id = None;
        assert_blocked(missing_window, None, WitnessUnavailable);
        let mut missing_generation = normal();
        missing_generation.focus_generation.clear();
        assert_blocked(missing_generation, None, WitnessUnavailable);
    }

    #[test]
    fn blocks_human_activity_and_unavailable_idle() {
        let mut recent = normal();
        recent.human_idle_ms = Some(499);
        assert_blocked(recent, None, HumanTakeover);
        let mut active = normal();
        active.human_input_active = true;
        assert_blocked(active, None, HumanTakeover);
        let mut unknown = normal();
        unknown.human_idle_ms = None;
        assert_blocked(unknown, None, WitnessUnavailable);
    }

    #[test]
    fn keeps_native_reasons_and_does_not_duplicate_derived_ones() {
        let mut snapshot = normal();
        snapshot.blocked_reasons = vec![WitnessUnavailable, ScreenLocked];
        snapshot.locked = true;
        snapshot.secure_input = true;
        let result = evaluate_guardrails(snapshot, Some("stale"), 500);
        assert!(!result.allowed);
        assert_eq!(result.blocked_reasons, [WitnessUnavailable, ScreenLocked, SecureInput, FocusChanged]);
    }

    #[test]
    fn focus_digest_is_deterministic_and_field_delimited() {
        let baseline = focus_generation(1, 2, "a", "bc");
        assert_eq!(baseline, focus_generation(1, 2, "a", "bc"));
        assert_eq!(baseline.len(), 64);
        for changed in [
            focus_generation(2, 2, "a", "bc"),
            focus_generation(1, 3, "a", "bc"),
            focus_generation(1, 2, "ab", "c"),
            focus_generation(1, 2, "a", "BC"),
        ] {
            assert_ne!(baseline, changed);
        }
    }

    #[test]
    fn wire_shape_and_reason_values_match_camel_and_snake_case_contracts() {
        use serde_json::{json, to_value};
        let snapshot = normal();
        let generation = snapshot.focus_generation.clone();
        let result = evaluate_guardrails(snapshot, None, 500);
        assert_eq!(to_value(&result).unwrap(), json!({
            "allowed": true, "blockedReasons": [], "snapshot": {
                "platform": platform_name(std::env::consts::OS), "supported": true,
                "locked": false, "secureInput": false, "sensitive": false,
                "frontmostPid": 123, "frontmostWindowId": 456, "frontmostApp": "TextEdit",
                "frontmostTitle": "readme", "focusGeneration": generation,
                "humanInputActive": false, "humanIdleMs": 500, "blockedReasons": [], "sampledAtMs": 1
            }
        }));
        assert_eq!(
            to_value([ScreenLocked, SecureInput, SystemDialogActive, SensitiveWindow, FocusChanged,
                HumanTakeover, UnsupportedPlatform, WitnessUnavailable]).unwrap(),
            json!(["screen_locked", "secure_input", "system_dialog_active", "sensitive_window",
                "focus_changed", "human_takeover", "unsupported_platform", "witness_unavailable"])
        );
        let unsupported = to_value(HostWitnessSnapshot::fail_closed("linux", false)).unwrap();
        assert!(unsupported["frontmostPid"].is_null());
        assert!(unsupported["frontmostWindowId"].is_null());
        assert!(unsupported["humanIdleMs"].is_null());
    }

    #[test]
    fn maps_platforms_and_denies_unsupported_without_guessing_specific_reasons() {
        assert_eq!(platform_name("macos"), "darwin");
        assert_eq!(platform_name("windows"), "win32");
        assert_eq!(platform_name("linux"), "linux");
        let unsupported = probe_unsupported("linux", 500);
        assert_eq!(unsupported.platform, "linux");
        assert!(!unsupported.supported);
        assert!(unsupported.locked && unsupported.secure_input && unsupported.sensitive);
        assert_eq!(unsupported.blocked_reasons, [UnsupportedPlatform]);
        assert_blocked(unsupported, None, UnsupportedPlatform);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    #[test]
    fn non_desktop_dispatch_is_fail_closed() {
        let snapshot = probe_host_witness(500);
        assert_eq!(snapshot.platform, std::env::consts::OS);
        assert!(!snapshot.supported);
        assert!(snapshot.locked && snapshot.secure_input && snapshot.sensitive);
        assert_eq!(snapshot.blocked_reasons, [UnsupportedPlatform]);
    }
}
