use std::sync::Mutex;
use std::time::{Duration, Instant};

static LAST: Mutex<Option<Instant>> = Mutex::new(None);

fn sanitize_notify_text(raw: &str, max_chars: usize) -> String {
    let mut output = String::new();
    let mut space = false;
    for c in raw.chars() {
        if c.is_control() || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') { continue; }
        if c.is_whitespace() { space = !output.is_empty(); continue; }
        if space { output.push(' '); space = false; }
        output.push(c);
    }
    output.chars().take(max_chars).collect::<String>().trim_end().to_owned()
}

fn required(raw: &str, limit: usize) -> Result<String, &'static str> {
    let text = sanitize_notify_text(raw, limit);
    if text.is_empty() { Err("bad_request") } else { Ok(text) }
}

fn reserve(last: &Mutex<Option<Instant>>, now: Instant) -> bool {
    let Ok(mut time) = last.lock() else { return false; };
    if time.is_some_and(|t| now.saturating_duration_since(t) < Duration::from_secs(3)) { return false; }
    *time = Some(now);
    true
}

pub fn set_app_badge(window: &tauri::WebviewWindow, count: u32) -> Result<(), &'static str> {
    let clamped = count.min(999);
    let _ = window.set_badge_count(if clamped > 0 { Some(clamped as i64) } else { None });
    Ok(())
}

pub fn send_native_notification(window: &tauri::WebviewWindow, title: &str, body: &str, subtitle: Option<&str>, urgent: bool) -> Result<bool, &'static str> {
    let title = required(title, 80)?;
    let body = required(body, 240)?;
    let subtitle = sanitize_notify_text(subtitle.unwrap_or_default(), 80);
    if window.is_focused().unwrap_or(false) || !reserve(&LAST, Instant::now()) { return Ok(false); }
    let _ = window.request_user_attention(Some(if urgent { tauri::UserAttentionType::Critical } else { tauri::UserAttentionType::Informational }));
    #[cfg(target_os = "macos")]
    {
        const SCRIPT: &str = "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv)\nend run";
        let _ = std::thread::Builder::new().spawn(move || {
            let _ = std::process::Command::new("/usr/bin/osascript").args(["-e", SCRIPT, "--", &title, &body, &subtitle]).output();
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (title, body, subtitle);
    Ok(cfg!(any(target_os = "macos", target_os = "windows")))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clean_and_bound() {
        assert_eq!(sanitize_notify_text(" \u{200e}甲\r\n\u{202e}乙  \u{2069} 丙  ", 80), "甲乙 丙");
        assert_eq!(sanitize_notify_text("一😀三", 2), "一😀");
        assert_eq!(required(" \n\u{200f}", 80), Err("bad_request"));
        assert_eq!(required("\r\u{2066}", 240), Err("bad_request"));
    }
    #[test]
    fn throttle() {
        let last = Mutex::new(None);
        let now = Instant::now();
        assert!(reserve(&last, now));
        assert!(!reserve(&last, now + Duration::from_millis(2999)));
        assert!(reserve(&last, now + Duration::from_secs(3)));
    }
}
