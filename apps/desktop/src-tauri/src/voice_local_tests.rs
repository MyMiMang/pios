use super::*;
use native::SpeechText;
use serde_json::json;
use std::{cell::Cell, rc::Rc};

const WINDOW: &str = "main";
const BOOT: &str = "verified-boot";
const MODE: &str = "12345678-abcd-43ff-a422-123456789abc";

struct Task(Rc<Cell<u8>>);
impl Drop for Task {
    fn drop(&mut self) { self.0.set(self.0.get() + 1); }
}

fn start() -> Value {
    json!({"kind":"voice.mode.start","segmentId":"front","stt":"local_streaming","send":"preview_2s"})
}

fn receipt() -> Value {
    json!({"ok":true,"value":{"modeId":MODE,"generation":1,"bootId":BOOT,"leaseMs":3000}})
}

fn scope() -> Scope { Scope::read(&receipt()["value"]).unwrap() }

fn running(now: Instant) -> Mirror<Task> {
    let mut mirror = Mirror::default();
    mirror.connected(BOOT);
    assert_eq!(mirror.register(mirror.ticket(), WINDOW, true, &start(), &receipt(), now), Ok(()));
    mirror
}

fn capture(mirror: &mut Mirror<Task>, now: Instant, drops: &Rc<Cell<u8>>) -> String {
    let mode = mirror.local_mode(WINDOW, &scope(), now).unwrap();
    let id = mode.begin(|| Ok(Task(Rc::clone(drops)))).unwrap().capture_id;
    assert!(uuid(&id));
    assert!(matches!(mode.begin(|| panic!("single flight")), Err("capture_busy")));
    id
}

#[test]
fn registration_requires_verified_boot_focused_window_and_current_ticket() {
    let now = Instant::now();
    let mut mirror = Mirror::<Task>::default();
    assert_eq!(mirror.register(mirror.ticket(), WINDOW, true, &start(), &receipt(), now), Err(INVALID));
    mirror.connected(BOOT);
    assert_eq!(mirror.register(mirror.ticket(), WINDOW, false, &start(), &receipt(), now), Err(INVALID));
    let before_close = mirror.ticket();
    mirror.invalidate();
    assert_eq!(mirror.register(before_close, WINDOW, true, &start(), &receipt(), now), Err(INVALID));
    for (field, bad) in [("generation", json!(0)), ("generation", json!(1.5)),
                         ("generation", json!(MAX_SAFE_INTEGER + 1)), ("modeId", json!("bad")),
                         ("bootId", json!("other")), ("leaseMs", json!(3001))] {
        let mut reply = receipt();
        reply["value"][field] = bad;
        assert_eq!(mirror.register(mirror.ticket(), WINDOW, true, &start(), &reply, now), Err(INVALID));
    }
    assert_eq!(mirror.register(mirror.ticket(), WINDOW, true, &start(), &receipt(), now), Ok(()));
    let mut wrong = scope();
    wrong.generation += 1;
    assert!(matches!(mirror.local_mode(WINDOW, &wrong, now), Err(INVALID)));
    assert!(matches!(mirror.local_mode("elsewhere", &scope(), now), Err(INVALID)));
    let mut cloud = start();
    cloud["stt"] = json!("local_onnx");
    assert_eq!(mirror.register(mirror.ticket(), WINDOW, true, &cloud, &receipt(), now), Ok(()));
    let mode = mirror.local_mode(WINDOW, &scope(), now).unwrap();
    assert_eq!(mode.engine(None, None), Err(INVALID));
    assert_eq!(mode.engine(Some("local_onnx"), None), Ok(Some("sensevoice-small")));
    assert_eq!(mode.engine(Some("local_onnx"), Some("../model")), Err("bad_request"));
    assert_eq!(mode.final_limit(), Duration::from_secs(6));
    cloud["stt"] = json!("openai_compat");
    assert_eq!(mirror.register(mirror.ticket(), WINDOW, true, &cloud, &receipt(), now), Ok(()));
    assert!(matches!(mirror.local_mode(WINDOW, &scope(), now), Err(INVALID)));
}

#[test]
fn keepalive_renews_only_the_correct_live_scope_and_never_the_wall_limit() {
    let now = Instant::now();
    let ack = json!({"ok":true,"value":{"ok":true}});
    let mut mirror = running(now);
    let drops = Rc::new(Cell::new(0));
    capture(&mut mirror, now, &drops);
    let command = json!({"kind":"voice.mode.keepalive","modeId":MODE,"generation":1});
    for second in (2..600).step_by(2) {
        mirror.keepalive(WINDOW, &command, &ack, now + Duration::from_secs(second));
    }
    assert_eq!(mirror.next_expiry(), Some(now + MODE_LIMIT));
    mirror.expire(now + MODE_LIMIT);
    assert_eq!(drops.get(), 1);
    assert!(matches!(mirror.local_mode(WINDOW, &scope(), now + MODE_LIMIT), Err(INVALID)));

    let mut mirror = running(now);
    capture(&mut mirror, now, &drops);
    mirror.keepalive("other", &command, &ack, now + Duration::from_secs(2));
    mirror.keepalive(WINDOW, &json!({"modeId":MODE,"generation":2}), &ack, now + Duration::from_secs(2));
    mirror.keepalive(WINDOW, &command, &json!({"ok":false,"code":"expired"}), now + Duration::from_secs(2));
    assert_eq!(mirror.next_expiry(), Some(now + LEASE));
    mirror.keepalive(WINDOW, &command, &ack, now + LEASE);
    assert_eq!(drops.get(), 2);
    assert!(mirror.next_expiry().is_none(), "late ack must not resurrect capture");
}

#[test]
fn registered_stream_stays_live_without_a_foreground_window_check() {
    let now = Instant::now();
    let mut mirror = running(now);
    let drops = Rc::new(Cell::new(0));
    let id = capture(&mut mirror, now, &drops);
    // The window lost OS focus: no lifecycle invalidation, and no focused flag
    // is required for a previously registered window's push or finalization.
    let mode = mirror.local_mode(WINDOW, &scope(), now + Duration::from_millis(80)).unwrap();
    let pcm = format!("{}AA==", "A".repeat(3412));
    assert!(mode.push(&id, 1, &pcm, false, now, |_, _, _| Ok(SpeechText::Partial("仍在听".into()))).is_ok());
    assert!(mode.push(&id, 2, "", true, now, |_, _, _| Ok(SpeechText::Final("继续".into()))).unwrap().done);
    assert!(mode.end(&id).unwrap().ok);
    assert_eq!(drops.get(), 1);
}

#[test]
fn voice_resume_requires_the_same_live_window_and_scope() {
    let now = Instant::now();
    let command = json!({"kind":"voice.mode.submit","modeId":MODE,"generation":1});
    let mut mirror = running(now);
    assert!(mirror.matches_live(WINDOW, &command, now));
    assert!(!mirror.matches_live("other", &command, now));
    for (field, value) in [("generation", json!(2)), ("generation", Value::Null),
                           ("modeId", json!("87654321-abcd-43ff-a422-123456789abc")), ("modeId", json!("invalid"))] {
        let mut wrong = command.clone();
        wrong[field] = value;
        assert!(!mirror.matches_live(WINDOW, &wrong, now), "accepted {wrong}");
    }
    assert!(mirror.matches_live(WINDOW, &command, now + LEASE - Duration::from_millis(1)));
    assert!(!mirror.matches_live(WINDOW, &command, now + LEASE));
    assert!(mirror.next_expiry().is_none());

    let mut stopped = running(now);
    stopped.stop(WINDOW, &command);
    assert!(!stopped.matches_live(WINDOW, &command, now));
}

#[test]
fn stop_close_and_disconnect_drop_the_task_synchronously() {
    let now = Instant::now();
    let drops = Rc::new(Cell::new(0));
    let mut mirror = running(now);
    capture(&mut mirror, now, &drops);
    mirror.stop(WINDOW, &json!({"modeId":MODE,"generation":2}));
    assert_eq!(drops.get(), 0);
    mirror.stop(WINDOW, &json!({"modeId":MODE,"generation":1}));
    assert_eq!(drops.get(), 1);
    assert!(matches!(mirror.local_mode(WINDOW, &scope(), now), Err(INVALID)));

    let mut mirror = running(now);
    capture(&mut mirror, now, &drops);
    mirror.invalidate(); // close / destroy
    assert_eq!(drops.get(), 2);

    let mut mirror = running(now);
    capture(&mut mirror, now, &drops);
    mirror.invalidate_connection("previous-boot");
    assert_eq!(drops.get(), 2);
    let old = mirror.ticket();
    mirror.disconnected();
    assert_eq!(drops.get(), 3);
    mirror.connected("replacement-boot");
    assert_eq!(mirror.register(old, WINDOW, true, &start(), &receipt(), now), Err(INVALID));
}

#[test]
fn frames_are_bounded_ordered_and_only_poll_after_finalize() {
    let now = Instant::now();
    let drops = Rc::new(Cell::new(0));
    let mut mirror = running(now);
    let id = capture(&mut mirror, now, &drops);
    let mode = mirror.local_mode(WINDOW, &scope(), now).unwrap();
    let too_big = format!("{}AAA=", "A".repeat(3412)); // 2561 bytes, same wire length as a full frame
    for (seq, data, finalize) in [(0, "", false), (2, "", false), (1, &too_big, false),
                                  (1, "AA==", false), (1, "abc!", false), (1, " \n", false),
                                  (1, "AAA=", true)] {
        assert!(matches!(mode.push(&id, seq, data, finalize, now, |_, _, _| panic!("invalid frame")), Err("bad_request")));
    }
    assert!(matches!(mode.push("wrong", 1, "", false, now, |_, _, _| panic!("wrong id")), Err("invalid_capture")));
    let valid = format!("{}AA==", "A".repeat(3412));
    let partial = mode.push(&id, 1, &valid, false, now, |_, pcm, fin| {
        assert_eq!(pcm.len(), PCM_LIMIT);
        assert!(!fin);
        Ok(SpeechText::Partial("你好".into()))
    }).unwrap();
    assert_eq!(serde_json::to_value(partial).unwrap(), json!({"ackedSeq":1,"partial":"你好","final":null,"done":false}));
    assert!(matches!(mode.push(&id, 1, "", false, now, |_, _, _| panic!("duplicate")), Err("bad_request")));
    assert!(!mode.push(&id, 2, "", true, now, |_, pcm, fin| {
        assert!(pcm.is_empty() && fin);
        Ok(SpeechText::None)
    }).unwrap().done);
    for (data, fin) in [("AAA=", false), ("", true)] {
        assert!(matches!(mode.push(&id, 3, data, fin, now, |_, _, _| panic!("already finalized")), Err("bad_request")));
    }
    assert!(!mode.push(&id, 3, "", false, now, |_, _, _| Ok(SpeechText::None)).unwrap().done);
    let final_reply = mode.push(&id, 4, "", false, now, |_, _, _| Ok(SpeechText::Final("完成".into()))).unwrap();
    assert_eq!(serde_json::to_value(final_reply).unwrap(), json!({"ackedSeq":4,"partial":null,"final":"完成","done":true}));
    assert_eq!(drops.get(), 1);
    assert!(mode.end(&id).unwrap().ok);
    assert!(mode.end(&id).unwrap().ok);
    assert!(matches!(mode.end("wrong"), Err("invalid_capture")));
}

#[test]
fn finalize_deadline_and_bad_recognition_release_native_resources() {
    let now = Instant::now();
    let drops = Rc::new(Cell::new(0));
    let mut mirror = running(now);
    let id = capture(&mut mirror, now, &drops);
    mirror.local_mode(WINDOW, &scope(), now).unwrap()
        .push(&id, 1, "", true, now, |_, _, _| Ok(SpeechText::None)).unwrap();
    assert_eq!(mirror.next_expiry(), Some(now + FINAL_LIMIT));
    mirror.expire(now + FINAL_LIMIT);
    assert_eq!(drops.get(), 1);
    assert!(mirror.local_mode(WINDOW, &scope(), now).unwrap().end(&id).unwrap().ok);
    for text in [SpeechText::Partial("x".repeat(8193)), SpeechText::Final("too early".into())] {
        let id = capture(&mut mirror, now, &drops);
        let mode = mirror.local_mode(WINDOW, &scope(), now).unwrap();
        assert!(matches!(mode.push(&id, 1, "AAA=", false, now, |_, _, _| Ok(text)), Err("stt_failed")));
    }
    let id = capture(&mut mirror, now, &drops);
    let mode = mirror.local_mode(WINDOW, &scope(), now).unwrap();
    assert!(mode.end(&id).unwrap().ok);
    assert!(mode.end(&id).unwrap().ok);
    assert_eq!(drops.get(), 4);
}

#[test]
fn locale_allowlist_and_real_probe_do_not_begin_recognition() {
    for bad in ["zh", "en-GB", "zh-cn", "zh-CN\0en-US", ""] {
        assert_eq!(locale(bad), Err("bad_request"));
    }
    for lang in ["zh-CN", "en-US"] {
        let reply = probe(locale(lang).unwrap());
        assert_eq!(reply.available, reply.reason.is_none());
        #[cfg(target_os = "macos")]
        assert!(matches!(reply.reason, None | Some("local_unavailable" | "speech_permission_denied")));
        #[cfg(not(target_os = "macos"))]
        assert_eq!(reply.reason, Some("unsupported_platform"));
    }
}
