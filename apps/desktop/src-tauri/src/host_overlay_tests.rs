use super::*;

#[test]
fn capsule_origin_preserves_valid_positions_and_clamps_all_edges() {
    let primary = [0.0, 0.0, 1000.0, 800.0];
    let external = [-800.0, -200.0, 0.0, 400.0];
    let position = |xy| capsule_origin([200.0, 40.0], primary, Some((xy, external)), 10.0);
    assert_eq!(position([-450.0, 50.0]), [-450.0, 50.0]);
    assert_eq!(position([-900.0, -250.0]), [-800.0, -200.0]);
    assert_eq!(position([25.0, 410.0]), [-200.0, 360.0]);
    // No saved display after unplugging: ignore its old position.
    assert_eq!(capsule_origin([200.0, 40.0], primary, None, 10.0), [400.0, 10.0]);
    assert_eq!(capsule_origin([2000.0, 1000.0], primary, None, 10.0), [0.0, 0.0]);
}

#[test]
fn capsule_labels_are_capped_and_stop_wins() {
    let pending: Phase = serde_json::from_str(r#""awaiting_approval""#).unwrap();
    assert_eq!(pending as i32, 5);
    assert_eq!(presentation(pending, "", false).1, "等待你确认");
    assert_eq!(presentation(pending, "请确认高危操作", false).1, "请确认高危操作");
    assert!(presentation(pending, "", true).0 == Phase::Stopped);
    let long = format!("\0\n{}", "观察🙂".repeat(30));
    let (phase, label) = presentation(Phase::Looking, &long, false);
    assert!(phase == Phase::Looking);
    assert_eq!(label.chars().count(), 40);
    assert!(!label.chars().any(char::is_control));
    let (phase, label) = presentation(Phase::Acting, "继续", true);
    assert!(phase == Phase::Stopped);
    assert_eq!(label, "已停手");
    let (phase, label) = presentation(Phase::Hidden, "discard", true);
    assert!(phase == Phase::Hidden);
    assert!(label.is_empty());
}

#[test]
fn headless_panel_updates_do_not_activate_appkit() {
    let mut panel = Overlay::default();
    panel.update(Phase::Listening, "", false);
    panel.stop();
    panel.update(Phase::Hidden, "", true);
    assert!(!panel.visible);
    assert_eq!(panel.revision, 3);
}
