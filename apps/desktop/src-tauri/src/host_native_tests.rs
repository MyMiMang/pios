use super::*;

fn parse(value: Value) -> Action {
    let mut action: Action = serde_json::from_value(value).unwrap();
    action.normalize().unwrap();
    action
}

#[test]
fn window_pin_retains_high_bits() {
    let id = u64::from(u32::MAX) + 123;
    let action = parse(json!({"kind":"click", "x":20, "y":10, "expectedWindowId":id}));
    assert_eq!(action.expected_window_id, Some(id));
    assert_eq!(serde_json::to_value(action).unwrap()["expectedWindowId"], id);
}

#[test]
fn retina_mapping_uses_actual_frame_and_negative_global_origin() {
    for _scale in [2, 3] {
        let bounds = Bounds { x: -1920.0, y: -80.0, width: 1920.0, height: 1080.0 };
        for frame in [[1280, 720], [1000, 563]] {
            let logical = [-960.0, 460.0];
            let image = policy::map_point(bounds, frame, logical, Space::Image).unwrap();
            assert_eq!(image, [f64::from(frame[0]) / 2.0, f64::from(frame[1]) / 2.0]);
            assert_eq!(policy::map_point(bounds, frame, image, Space::Logical), Some(logical));
            assert_eq!(policy::map_point(bounds, frame, [-1.0, -1.0], Space::Logical), Some([-1920.0, -80.0]));
            assert!(policy::map_point(bounds, frame, [f64::NAN, 0.0], Space::Logical).is_none());
        }
    }
}

#[test]
fn selected_text_and_hotkeys_are_separate() {
    for app in ["com.apple.TextEdit", "com.apple.Notes", "com.apple.iWork.Pages"] {
        assert!(policy::multiline_allowed("AXTextArea", true, app, false));
        assert!(!policy::multiline_allowed("AXTextField", true, app, true));
        assert!(!policy::multiline_allowed("AXTextArea", false, app, true));
    }
    assert!(!policy::multiline_allowed("AXTextArea", true, "com.microsoft.VSCode", false));
    assert!(policy::multiline_allowed("AXTextArea", true, "com.example.other", true));
    for (keys, direct, approved) in [
        (vec!["Ctrl", "Cmd", "Q"], Err("blocked_hotkey"), Err("blocked_hotkey")),
        (vec!["opt", "cmd", "esc"], Err("blocked_hotkey"), Err("blocked_hotkey")),
        (vec!["shift", "cmd", "delete"], Err("blocked_hotkey"), Err("blocked_hotkey")),
        (vec!["cmd", "enter"], Err("approval_required_submit"), Ok(())),
        (vec!["cmd", "backspace"], Err("approval_required_submit"), Ok(())),
        (vec!["cmd", "v"], Ok(()), Ok(())),
        (vec!["shift", "tab"], Ok(()), Ok(())),
        (vec!["cmd", "s"], Ok(()), Ok(())),
    ] {
        let a = parse(json!({"kind":"hotkey","keys":keys}));
        assert_eq!(policy::hotkey_policy_for_platform(&a.keys, false, "Safari", "Search", false), direct);
        assert_eq!(policy::hotkey_policy_for_platform(&a.keys, true, "Safari", "Search", false), approved);
    }
}

#[test]
fn open_url_validation_and_digest() {
    let action = parse(json!({"kind":"open_url", "url":"https://example.org/a"}));
    assert_eq!(action.action_digest("gen-7"), "4c578979033bccddb4542cdeb60526bf6d2ef42bb790ff5c599cd4d5afedcf35");
    let search = parse(json!({"kind":"open_url", "url":"https://www.google.com/search?q=刘青云"}));
    assert_eq!(search.url.as_deref(), Some("https://www.google.com/search?q=%E5%88%98%E9%9D%92%E4%BA%91"));
    assert_eq!(search.action_digest("gen-7"), "9714b25f5b84ec466b61caa9d86d07902fb3e8759546001f6c67d00ec0c70c2b");
    parse(json!({"kind":"open_url", "url":"http://localhost:8080/a?x=@"}));
    for url in ["file:///tmp/x", "https:///evil", "http:evil", "https://a:b@x", "https://@x", "https://x\\@y",
        &format!("https://x/{}", "界".repeat(230)), "https://x:65536", "https://x/ a", "https://x/\n", "https://x/\0", &format!("https://x/{}", "界".repeat(680))] {
        let mut action: Action = serde_json::from_value(json!({"kind":"open_url", "url":url})).unwrap();
        assert_eq!(action.normalize(), Err("invalid_action"));
    }
    for value in [json!({"kind":"open_url"}), json!({"kind":"type", "text":"x", "url":"https://example.org"})] {
        assert_eq!(serde_json::from_value::<Action>(value).unwrap().normalize(), Err("invalid_action"));
    }
}

#[test]
fn return_depends_on_frontmost_context() {
    for key in ["return", "enter"] {
        let keys = [key.to_owned()];
        for (app, title) in [("Terminal", ""), ("com.apple.ScriptEditor2", ""), ("微信", ""), ("com.tencent.xinWeChat", ""),
            ("Mail", ""), ("飞书", ""), ("Slack", ""), ("Safari", "确认支付"), ("Chrome", "Delete permanently")] {
            assert_eq!(policy::hotkey_policy_with_context(&keys, false, app, title), Err("approval_required_submit"));
            assert_eq!(policy::hotkey_policy_with_context(&keys, true, app, title), Ok(()));
        }
        for app in ["Google Chrome", "Safari", "com.microsoft.VSCode"] {
            assert_eq!(policy::hotkey_policy_with_context(&keys, false, app, "Search"), Ok(()));
            for modifier in ["ctrl", "cmd", "shift", "opt"] {
                let chord = [modifier.to_owned(), key.to_owned()];
                assert_eq!(policy::hotkey_policy_with_context(&chord, false, app, "Search"), Err("approval_required_submit"));
            }
        }
    }
}

#[test]
fn digest_and_approval_are_bound_to_normalized_payload_and_generation() {
    let input = parse(json!({"kind":"type","text":"你好\r\nPiOS\r🌱"}));
    assert_eq!(input.text.as_deref(), Some("你好\nPiOS\n🌱"));
    let mut state = State::default();
    let make = |action_digest| Authorization::Approved { approval_id: "a1".into(), action_digest };
    let hash = input.action_digest("gen-7");
    assert_eq!(hash, "72007d6289617a246830a737fac0a2f7d1fe51a3841a335565436525c83729c7");
    let scroll = parse(json!({"kind":"scroll","displayId":7,"x":-1920.125,"y":-0.0,"deltaX":-24,"deltaY":120}));
    assert_eq!(scroll.action_digest("gen-7"), "da92f23125d39270763330315f59aa0c03e6504d6faaafe721c9ca860a852f49");
    let hotkey = parse(json!({"kind":"hotkey","keys":["CMD","Shift","Enter"]}));
    assert_eq!(hotkey.action_digest("gen-7"), "d4c59dea39043647e4bc4e332acf815095f9c752782d53420f8c4db768049ab5");
    assert_eq!(state.authorize(&input, "gen-8", &make(hash.clone())), Err("approval_digest_mismatch"));
    assert_eq!(state.authorize(&input, "gen-7", &make(hash.clone())), Ok(true));
    assert_eq!(state.authorize(&input, "gen-7", &make(hash)), Err("approval_replayed"));
    assert_eq!(parse(json!({"kind":"type","text":"电脑操作🙂abc".repeat(20)})).text.unwrap().chars().count(), 160);
}

#[test]
fn one_operator_and_stop_survive_attempted_reacquisition() {
    let now = Instant::now();
    let mut state = State::default();
    let first = state.acquire("agent", 5000, now).unwrap();
    let id = first["leaseId"].as_str().unwrap();
    assert_eq!(state.acquire("voice", 5000, now), Err("lease_busy"));
    state.interrupt(Stop::Human);
    assert_eq!(state.lease(id, now).err(), Some("human_takeover"));
    assert_eq!(state.acquire("voice", 5000, now), Err("human_takeover"));
    assert_eq!(state.reset_stop(now), Ok(()));
    assert!(state.acquire("voice", 5000, now).is_ok());
    state.interrupt(Stop::Escape);
    assert_eq!(state.acquire("agent", 5000, now), Err("emergency_stopped"));
    state.active = Some((42, now + Duration::from_secs(1)));
    assert_eq!(state.reset_stop(now), Err("lease_busy"));
    assert_eq!(state.acquire("agent", 5000, now), Err("emergency_stopped"));
    assert_eq!(state.reset_stop(now + Duration::from_secs(1)), Ok(()));
    assert!(state.acquire("agent", 5000, now + Duration::from_secs(1)).is_ok());
}

#[test]
fn voice_resume_clears_only_human_takeover_after_dispatch_ends() {
    let now = Instant::now();
    let deadline = now + Duration::from_secs(1);
    let mut state = State::default();
    state.acquire("voice", 5000, now).unwrap();
    state.active = Some((42, deadline));
    state.interrupt(Stop::Human);
    assert_eq!(state.reset_human_takeover(now), Err("lease_busy"));
    assert_eq!(state.acquire("voice", 5000, now), Err("human_takeover"));
    assert_eq!(state.reset_human_takeover(deadline), Ok(()));
    assert!(state.stop.is_none());
    assert!(state.acquire("voice", 5000, deadline).is_ok());

    for stop in [Stop::Escape, Stop::Overlay, Stop::Requested, Stop::Monitor] {
        let mut state = State { stop: Some(stop), ..State::default() };
        assert_eq!(state.reset_human_takeover(now), Ok(()));
        assert!(state.stop == Some(stop), "cleared {}", stop.name());
    }
}

#[test]
fn human_input_while_waiting_for_approval_is_not_a_takeover() {
    let now = Instant::now();
    let mut state = State { listening: true, ..State::default() };
    assert!(state.reconcile_tap());
    assert!(!state.interrupt(Stop::Human));
    assert!(state.stop.is_none());
    assert!(state.acquire("agent", 5000, now).is_ok());
    assert!(!state.reconcile_tap());
    assert!(!state.interrupt(Stop::Human));
    assert!(state.stop == Some(Stop::Human));
    state.listening = false;
    assert!(state.reconcile_tap());
    assert_eq!(state.tap_ticket & 1, 0);
    assert_eq!(state.acquire("agent", 5000, now), Err("human_takeover"));
    assert_eq!(state.reset_stop(now), Ok(()));
    assert!(state.stop.is_none());
}

#[cfg(target_os = "macos")]
#[test]
fn tap_event_decisions_use_the_production_native_classifier() {
    extern "C" { fn pios_host_input_fixture() -> bool; }
    assert!(unsafe { pios_host_input_fixture() });
}

#[test]
fn only_included_owners_are_screen_capture_exceptions() {
    assert_eq!(policy::window_exception(true, false, None, false), Err("sensitive_window_unowned"));
    assert_eq!(policy::window_exception(true, false, Some(42), false), Ok(false));
    assert_eq!(policy::window_exception(true, false, Some(42), true), Ok(true));
    assert_eq!(policy::window_exception(false, true, Some(42), true), Ok(true));
    assert_eq!(policy::window_exception(false, false, Some(42), true), Ok(false));
}

#[cfg(target_os = "macos")]
#[test]
fn macos_display_geometry() {
    let monitors = displays().unwrap();
    assert!(monitors.iter().any(|d| d.is_primary));
    for d in &monitors {
        eprintln!("display logical={}x{} backing={}x{} scale={}", d.logical_bounds.width, d.logical_bounds.height,
            d.pixel_width, d.pixel_height, f64::from(d.pixel_width) / d.logical_bounds.width);
    }
    assert!(monitors.iter().all(|d| d.pixel_width > 0 && d.pixel_height > 0));
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires an unlocked macOS desktop, non-sensitive foreground window and Screen Recording permission"]
fn live_capture_selects_the_real_foreground_display() {
    let snap = witness(true).expect("unlocked, non-sensitive foreground");
    let window = snap.frontmost_window_id.expect("foreground window ID");
    let expected = platform::display_for_window(window).expect("foreground intersects an active display");
    let reply = dispatch(br#"{"op":"capture","maxEdge":320}"#, Instant::now() + Duration::from_secs(5));
    // Do not print images, window titles or desktop contents, even on failure.
    assert_eq!(reply["ok"].as_bool(), Some(true), "capture failed: {:?}", reply["code"].as_str());
    assert_eq!(reply["displayId"].as_u64(), Some(u64::from(expected)));
    assert!(reply["displays"].as_array().unwrap().iter().any(|d| d["displayId"] == expected));
    assert!(reply["imageBase64"].as_str().unwrap().starts_with("/9j/"));
}

#[test]
fn offscreen_production_jpeg() {
    let jpeg = native(3, &Value::Null, 0).unwrap();
    assert_eq!(jpeg["ok"], true);
    assert_eq!(jpeg["width"], 1280);
    assert_eq!(jpeg["height"], 800);
    assert_eq!(jpeg["mimeType"], "image/jpeg");
    assert!(jpeg["imageBase64"].as_str().unwrap().starts_with("/9j/"));
}

#[cfg(target_os = "macos")]
#[test]
fn missing_recording_permission_denies_capture_before_pixels() {
    let granted = crate::macos_perms::probe_permissions().screen_recording;
    if granted { eprintln!("permission present; negative scenario not executed"); return; }
    let reply = dispatch(br#"{"op":"capture"}"#, Instant::now() + Duration::from_secs(5));
    assert_eq!(reply, json!({"ok":false,"code":"screen_recording_permission_missing"}));
}

#[test]
fn capture_reply_includes_same_generation_foreground_metadata() {
    let display = Display {
        display_id: 7, is_primary: false,
        logical_bounds: Bounds { x: -1920.0, y: 0.0, width: 1920.0, height: 1080.0 },
        pixel_width: 3840, pixel_height: 2160,
    };
    let mut snap = HostWitnessSnapshot::fail_closed("macos", true);
    snap.set_foreground(4242, 9001, "Google Chrome".into(), "Search".into());
    let expected_gen = snap.focus_generation.clone();
    assert!(!expected_gen.is_empty());
    let mut reply = json!({ "ok": true, "width": 1280, "height": 720, "mimeType": "image/jpeg" });
    let entries = json!([{ "displayId": 1, "index": 0, "isPrimary": true },
        { "displayId": 7, "index": 1, "isPrimary": false, "scale": 2.0 }]);
    attach_capture_metadata(&mut reply, &display, &snap, "cap-1", entries.clone());
    assert_eq!(reply["displays"], entries);
    assert_eq!(reply["displayId"], 7);
    assert_eq!(reply["scale"], 2.0);
    assert_eq!(reply["focusGeneration"], expected_gen);
    assert_eq!(reply["captureGeneration"], "cap-1");
    assert_eq!(reply["frontmostApp"], "Google Chrome");
    assert_eq!(reply["frontmostTitle"], "Search");
    assert_eq!(reply["frontmostPid"], 4242);
    assert_eq!(reply["frontmostWindowId"], 9001);
}

#[test]
fn capture_display_respects_explicit_and_frontmost_selection() {
    let display = |id, primary| Display { display_id: id, is_primary: primary,
        logical_bounds: Bounds { x: 0.0, y: 0.0, width: 1.0, height: 1.0 }, pixel_width: 1, pixel_height: 1 };
    let displays = [display(2, false), display(1, true)];
    let selected = |requested, auto: fn() -> Option<u32>| capture_display(&displays, requested, auto).map(|d| d.display_id);
    fn no_lookup() -> Option<u32> { panic!("explicit id must not probe the foreground") }
    assert_eq!(selected(Some(1), no_lookup), Ok(1));
    assert_eq!(selected(Some(3), no_lookup), Err("display_unavailable"));
    assert_eq!(selected(None, || Some(2)), Ok(2));
    assert_eq!(selected(None, || Some(3)), Ok(1));
    assert_eq!(selected(None, || None), Ok(1));
}

#[cfg(target_os = "macos")]
#[test]
fn cross_screen_window_chooses_the_largest_positive_intersection() {
    #[repr(C)]
    struct Rect { origin: [f64; 2], size: [f64; 2] }
    extern "C" {
        fn pios_host_largest_intersection(window: Rect, screens: *const Rect, count: u32) -> u32;
    }
    let rect = |x, w| Rect { origin: [x, 0.0], size: [w, 80.0] };
    let screens = [rect(0.0, 100.0), rect(-100.0, 100.0)];
    let pick = |window| unsafe { pios_host_largest_intersection(window, screens.as_ptr(), 2) };
    assert_eq!(pick(rect(-60.0, 80.0)), 1);
    assert_eq!(pick(rect(-20.0, 80.0)), 0);
    assert_eq!(pick(rect(100.0, 80.0)), u32::MAX);
}

#[test]
fn desktop_shortcuts_pass_without_submit_approval() {
    for base in ["s", "x", "m", "h", "tab", "b", "i", "u", "1", "2", "3", "4", "5", "6", "7", "8", "9"] {
        assert_eq!(policy::hotkey_policy_for_platform(&["cmd".into(), base.into()], false, "Finder", "", false), Ok(()));
    }
    for base in ["n", "t"] {
        let keys = ["cmd".into(), "shift".into(), base.into()];
        assert_eq!(policy::hotkey_policy_for_platform(&keys, false, "Finder", "", false), Ok(()));
    }
}

#[test]
fn windows_risk_parity() {
    let check = |keys: &str, approved, app| policy::hotkey_policy_for_platform(
        &keys.split('+').map(String::from).collect::<Vec<_>>(), approved, app, "Search", true);
    for k in ["cmd+l", "alt+f4", "ctrl+opt+delete", "ctrl+shift+esc", "cmd+q"] {
        assert_eq!(check(k, true, "chrome.exe"), Err("blocked_hotkey"));
    }
    for k in ["ctrl+c", "ctrl+shift+n", "opt+tab", "return"] {
        assert!(check(k, false, "chrome.exe").is_ok());
        assert!(check(k, false, "powershell.exe").is_err());
    }
    for k in ["ctrl+delete", "shift+delete", "return", "ctrl+return"] {
        assert!(check(k, false, "WECHAT.exe").is_err());
        assert!(check(k, true, "WECHAT.exe").is_ok());
    }
    assert!(policy::multiline_allowed("Edit", true, "NOTEPAD.EXE", false));
    assert!(!policy::multiline_allowed("Document", true, "cmd.exe", false));
    assert!(crate::host_witness::is_sensitive("UAC", ""));
    assert!(!crate::host_witness::is_sensitive("quack", "https://example.org/guacamole"));
}

#[test]
fn virtual_screen_axis_preserves_endpoints_and_negative_origins() {
    use policy::axis;
    assert_eq!(axis(0, 0, 1), Ok(0));
    for (origin, size) in [(0, 1920), (-2560, 4480), (-1080, 2160), (-1, 2)] {
        assert_eq!(axis(origin, origin, size), Ok(0));
        assert_eq!(axis(origin + size - 1, origin, size), Ok(65535));
        assert!(axis(origin - 1, origin, size).is_err());
        assert!(axis(origin + size, origin, size).is_err());
        for i in 0..size {
            let unit = axis(origin + i, origin, size).unwrap();
            assert_eq!((unit * (size - 1) + 32767) / 65535, i);
        }
    }
}
