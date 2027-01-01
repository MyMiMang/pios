#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod host_native;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod host_native_policy;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod host_overlay;
mod host_witness;
mod macos_perms;
#[cfg(any(target_os = "macos", test))]
mod macos_witness;
mod native_ui;
mod native_notify;
mod ipc_policy;
mod ipc_transport;
mod protocol;
#[cfg(target_os = "macos")]
mod release_trial;
mod session;
mod sidecar;
mod sidecar_log;
#[cfg(windows)]
mod win32_job;
mod voice_local;
mod sherpa_ffi;
mod sherpa_voice;
mod sherpa_assets;
mod voice_hotkey;
mod voice_hotkey_parse;
#[cfg(any(target_os = "windows", test))]
mod win32_witness;
#[cfg(target_os = "windows")]
mod win32_ffi;
#[cfg(target_os = "windows")]
mod win32_capture;
#[cfg(target_os = "windows")]
mod win32_input;
#[cfg(target_os = "windows")]
mod win32_overlay;
#[cfg(target_os = "windows")]
mod win32_ui;
mod witness_bridge;

use serde_json::Value;
use session::Session;
use tauri::Manager;

fn require_local(window: &tauri::WebviewWindow) -> Result<(), &'static str> {
    if window.label() != "main" { return Err("origin_denied"); }
    let source = window.url().map_err(|_| "origin_denied")?;
    let origin = format!("{}://{}", source.scheme(), source.host_str().ok_or("origin_denied")?);
    if !protocol::product().local_window(&origin) || source.port().is_some() {
        return Err("origin_denied");
    }
    Ok(())
}

fn reject_internal_webview_command(command: &Value) -> Result<(), &'static str> {
    if command.get("kind").and_then(Value::as_str).is_some_and(|kind| kind.starts_with("internal.")) {
        return Err("denied");
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn can_reset_emergency(command: &Value) -> bool {
    match command["kind"].as_str() {
        Some("chat.send" | "chat.steer" | "chat.follow_up" | "message.submit" | "run.steer" | "run.follow_up") => true,
        Some("decision.respond") => command["response"]["decision"] == "approve",
        Some("chat.approval.respond") => command["decision"] == "approved",
        Some("chat.approvals.respond" | "approval.decide") =>
            matches!(command.get("response").unwrap_or(command)["decision"].as_str(), Some("approve" | "approved")),
        _ => false,
    }
}

#[tauri::command]
async fn company_command(app: tauri::AppHandle, window: tauri::WebviewWindow, command: Value)
    -> Result<Value, &'static str>
{
    require_local(&window)?;
    reject_internal_webview_command(&command)?;
    let voice = command["kind"].as_str().is_some_and(protocol::is_voice_mode);
    let ticket = if voice {
        app.state::<Session>().voice_ingress(window.label(), &command)?
    } else { None };
    let focused = window.is_focused().unwrap_or(false);
    let native_trigger = ticket.is_some() && app.state::<voice_hotkey::HotkeyState>().has_trigger();
    if ticket.is_some() && !focused && !native_trigger { return Err("invalid_scope"); }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if (ticket.is_some() || can_reset_emergency(&command)) && (focused || native_trigger) {
        // The user's command still goes through when an older dispatch is quarantined.
        let _ = host_native::reset_emergency();
    } else if command["kind"] == "voice.mode.submit" && app.state::<Session>().matches_live_voice_scope(window.label(), &command) {
        let _ = host_native::reset_human_takeover();
    }
    // Never hold the lifecycle mutex while waiting for model/sidecar I/O.
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<Session>();
        if voice {
            session.voice_command(window.label(), command, ticket, || {
                require_local(&window).is_ok() && {
                    let focused = window.is_focused().unwrap_or(false);
                    // A hotkey may already have restored focus. Retire its grant either way.
                    app.state::<voice_hotkey::HotkeyState>().consume_trigger() || focused
                }
            })
        } else {
            session.command(command)
        }
    })
    .await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn verify_sidecar(app: tauri::AppHandle, window: tauri::WebviewWindow)
    -> Result<protocol::Identity, &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(debug_assertions)]
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("runtime");
        #[cfg(not(debug_assertions))]
        let dir = app.path().resource_dir().map_err(|_| "unavailable")?.join("runtime");
        app.state::<Session>().verify(&dir)
    }).await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn host_witness_snapshot(
    window: tauri::WebviewWindow,
    human_yield_threshold_ms: Option<u64>,
) -> Result<host_witness::HostWitnessSnapshot, &'static str> {
    require_local(&window)?;
    let threshold = human_yield_threshold_ms.unwrap_or(500).max(1);
    tauri::async_runtime::spawn_blocking(move || host_witness::probe_host_witness(threshold))
        .await
        .map_err(|_| "unavailable")
}

#[tauri::command]
fn host_macos_permissions(window: tauri::WebviewWindow)
    -> Result<macos_perms::MacosPermissions, &'static str>
{
    require_local(&window)?;
    Ok(macos_perms::probe_permissions())
}

#[tauri::command]
async fn open_macos_privacy_pane(window: tauri::WebviewWindow, pane: String)
    -> Result<(), &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || macos_perms::open_privacy_pane(&pane))
        .await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn open_external_url(window: tauri::WebviewWindow, url: String)
    -> Result<(), &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || native_ui::open_external_url(&url))
        .await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn pick_directory(window: tauri::WebviewWindow)
    -> Result<Option<String>, &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(native_ui::pick_directory)
        .await.map_err(|_| "unavailable")?
}

#[tauri::command]
async fn save_base64_file(window: tauri::WebviewWindow, default_name: String, base64: String)
    -> Result<native_ui::SaveFileResult, &'static str>
{
    require_local(&window)?;
    tauri::async_runtime::spawn_blocking(move || native_ui::save_base64_file(&default_name, &base64))
        .await.map_err(|_| "unavailable")?
}

#[tauri::command]
fn set_app_badge(window: tauri::WebviewWindow, count: u32) -> Result<(), &'static str> {
    require_local(&window)?;
    native_notify::set_app_badge(&window, count)
}

#[tauri::command]
fn send_native_notification(window: tauri::WebviewWindow, title: String, body: String, subtitle: Option<String>, urgent: bool)
    -> Result<bool, &'static str>
{
    require_local(&window)?;
    native_notify::send_native_notification(&window, &title, &body, subtitle.as_deref(), urgent)
}

fn main() {
    #[cfg(target_os = "macos")]
    if release_trial::start().is_err() { std::process::exit(1); }
    #[cfg(target_os = "windows")]
    win32_ffi::configure_dpi();
    tauri::Builder::default()
        .manage(Session::default())
        .manage(sherpa_voice::WakeState::default())
        .manage(voice_hotkey::HotkeyState::default())
        .setup(|app| {
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            {
                #[cfg(target_os = "windows")]
                if let Some(window) = app.get_webview_window("main") {
                    win32_overlay::register_main_hwnd(window.hwnd()?.0 as isize);
                }
                let handle = app.handle().clone();
                host_native::on_emergency(move || {
                    let handle = handle.clone();
                    tauri::async_runtime::spawn_blocking(move || handle.state::<Session>().invalidate_voice_window());
                });
            }
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            let _ = app;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed) {
                window.state::<sherpa_voice::WakeState>().stop();
                window.state::<voice_hotkey::HotkeyState>().shutdown();
                window.state::<Session>().invalidate_voice_window();
            }
        })
        .invoke_handler(tauri::generate_handler![
            verify_sidecar, company_command, host_macos_permissions, open_macos_privacy_pane,
            host_witness_snapshot, set_app_badge, send_native_notification,
            voice_hotkey::voice_hotkey_set, voice_hotkey::voice_hotkey_wait, sherpa_voice::voice_wake_probe, sherpa_voice::voice_wake_start,
            sherpa_voice::voice_wake_push, sherpa_voice::voice_wake_stop,
            voice_local::voice_local_probe, voice_local::voice_local_begin,
            voice_local::voice_local_push, voice_local::voice_local_end,
            open_external_url, pick_directory, save_base64_file
        ])
        .build(tauri::generate_context!())
        .expect("desktop initialization failed")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<sherpa_voice::WakeState>().stop();
                app.state::<voice_hotkey::HotkeyState>().shutdown();
                app.state::<Session>().shutdown();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn explicit_chat_input_and_real_approved_commands_can_resume() {
        for kind in ["chat.send", "chat.steer", "chat.follow_up", "message.submit", "run.steer", "run.follow_up"] {
            assert!(can_reset_emergency(&json!({"kind": kind})));
        }
        for approval in [
            json!({"kind": "chat.approval.respond", "id": "a1", "decision": "approved"}),
            json!({"kind": "decision.respond", "response": {"decision": "approve"}}),
            json!({"kind": "chat.approvals.respond", "decision": "approve"}),
            json!({"kind": "approval.decide", "response": {"decision": "approved"}}),
        ] {
            assert!(can_reset_emergency(&approval), "{approval}");
        }
        for denied in [
            json!({"kind": "chat.approval.respond", "id": "a1", "decision": "denied"}),
            json!({"kind": "chat.approval.respond", "decision": "approve"}),
            json!({"kind": "decision.respond", "response": {"decision": "reject"}}),
            json!({"kind": "decision.respond", "decision": "approve"}),
            json!({"kind": "runtime.view"}),
            json!({"kind": "voice.mode.submit"}),
            json!({"op": "emergency_stop_state", "stop": false}),
        ] {
            assert!(!can_reset_emergency(&denied), "{denied}");
        }
    }

    #[test]
    fn webview_cannot_forward_internal_commands() {
        for kind in ["internal.host_witness.bind", "internal.", "internal.future.command"] {
            assert_eq!(reject_internal_webview_command(&json!({"kind": kind, "port": 41234})), Err("denied"));
        }
        for public in [json!({"kind": "runtime.view"}), json!({"kind": 1}), json!({})] {
            assert_eq!(reject_internal_webview_command(&public), Ok(()));
        }
    }
}
